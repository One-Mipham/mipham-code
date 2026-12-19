import { describe, it, expect, vi } from 'vitest'
import { SessionWorker } from '../../src/daemon/session-worker'
import { PermissionSystem } from '../../src/core/permission'
import type { StreamChunk } from '../../src/shared/types'
import type { DaemonSession, MessageRecord } from '../../src/daemon/types'
import type { ServerMessage } from '../../src/daemon/attach-protocol'

describe('SessionWorker', () => {
  it('getLastAssistantContent 委托给 engine', () => {
    const engine = { getLastAssistantContent: () => '最终回复' } as any
    const worker = new SessionWorker(engine, {} as any, {} as any)
    expect(worker.getLastAssistantContent()).toBe('最终回复')
  })
})

// ============================================================
// 处理中再来一条：报 busy
//
// 返回值原先只说明「没抛异常」，于是渠道层把 `ok` 读成「这轮是为你跑的」，
// 转头去取上一轮的回复发出去 —— 用户收到的是**对另一条消息的回答**，而且
// 屏幕上没有任何东西表明这件事发生过。`busy` 必须是一个被报出来的结果。
// ============================================================

describe('SessionWorker.processPrompt — 处理中再来一条', () => {
  it('报 busy，且那条 prompt 根本不落库', async () => {
    const permission = new PermissionSystem('default')
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const engine = {
      async *process() {
        await gate // 卡在第一轮里，`processing` 一直是 true
        yield { type: 'text', content: 'r1' }
        yield { type: 'stop' }
      },
      getLastAssistantContent: () => 'r1',
      getContext: () => ({ getMessages: () => [] }),
      getPermission: () => permission,
    } as any

    const db = makeDb()
    const ws = makeWs()
    const worker = new SessionWorker(engine, db as any, { ...SESSION })
    worker.addClient(ws as any)

    // 同步跑进去：`processing` 在第一个 await 之前就置了 true，所以下面这条一定撞上。
    const first = worker.processPrompt('第一条')
    const second = await worker.processPrompt('第二条')

    expect(second).toEqual({ ok: false, reason: 'busy' })
    expect(worker.isProcessing()).toBe(true)
    // 说出来了，而不是静默丢弃 —— 渠道据此回一句「上一条还在处理」。
    expect(ws.sent.some((m) => m.type === 'error')).toBe(true)

    release()
    expect(await first).toEqual({ ok: true })
    expect(worker.isProcessing()).toBe(false)

    // 正对照：第一条进了库，第二条一字都没有 —— 否则上面那条断言对
    // 「入库整个坏了」也成立。（用户消息也是 JSON 包装后落库的。）
    const persisted = db.savedMessages.map((m) => m.content)
    expect(persisted.some((c) => c.includes('第一条'))).toBe(true)
    expect(persisted.some((c) => c.includes('第二条'))).toBe(false)
  })
})

// ── processPrompt：按真实 chunk 序列端到端驱动 ─────────────────────────────
//
// `engine.process()` 在一次调用里跑完整个回合（内部 `yield* continueWithTools()`），
// 所以下面这份脚本就是「这一次 process() 期间真实流出来的全部 chunk」。
//
// **顺序是要害**：`stop` 在 daemon 侧是一个被重载的信号 —— provider 侧的 A 类
// `stop`（`openai-compat.ts:182` / `anthropic.ts:245`，每条 LLM 流结束时**无条件**
// 发出，含工具调用那一轮）与引擎侧的 B 类 `stop`（`engine.ts:668` `yield …; return`，
// 回合真结束）在消费端长得一模一样。A 类夹在中间，工具执行与第二轮全在它之后。
// 顺序写错就复现不出「工具一个都没跑」那个 bug。

const SESSION: DaemonSession = {
  id: 'sess-1',
  name: 'probe',
  cwd: '/tmp/work',
  provider: 'anthropic',
  model: 'claude-sonnet-5',
  status: 'active',
  createdAt: '2026-09-15T00:00:00.000Z',
  updatedAt: '2026-09-15T00:00:00.000Z',
  closedAt: null,
  turnCount: 0,
  tokenIn: 0,
  tokenOut: 0,
}

/** 最小假库：只实现 processPrompt 这条路径真正碰到的方法。 */
function makeDb() {
  const savedMessages: Array<{ sessionId: string; role: string; content: string }> = []
  const turns: Array<[number, number]> = []
  const session: DaemonSession = { ...SESSION }

  return {
    savedMessages,
    turns,
    saveMessage(sessionId: string, role: string, content: string) {
      savedMessages.push({ sessionId, role, content })
    },
    incrementTurn(_sessionId: string, tokenIn: number, tokenOut: number) {
      turns.push([tokenIn, tokenOut])
      session.turnCount += 1
      session.tokenIn += tokenIn
      session.tokenOut += tokenOut
    },
    getSession: () => session,
    getMessages: (): MessageRecord[] => [],
  }
}

/** 假 WebSocket：只记下 send() 出去的每一帧。 */
function makeWs() {
  const sent: ServerMessage[] = []
  return {
    sent,
    send(raw: string) {
      sent.push(JSON.parse(raw) as ServerMessage)
    },
  }
}

/** 假引擎：把一整回合的 chunk 原样吐出来，不做任何取舍。 */
function scriptedEngine(chunks: StreamChunk[]) {
  const permission = new PermissionSystem('default')
  return {
    async *process(_prompt: string, _signal?: AbortSignal) {
      for (const chunk of chunks) yield chunk
    },
    getLastAssistantContent: () => undefined,
    getContext: () => ({ getMessages: () => [] }),
    // `attach` 快照要报当前档（`sendState`），所以连「只跑 prompt」的用例也得给闸门。
    getPermission: () => permission,
  } as any
}

const CHUNKS: StreamChunk[] = [
  { type: 'text', content: '我先看看' },
  { type: 'usage', inputTokens: 100, outputTokens: 10 },
  {
    type: 'tool_use',
    toolUse: { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: 'calc.py' } },
  },
  // ↓ A 类 stop：provider 在每条 LLM 流结束时无条件发出 —— 此刻工具还没跑
  { type: 'stop' },
  { type: 'tool_result', tool_use_id: 'c1', content: 'file body' },
  { type: 'text', content: '答案是 42' },
  { type: 'usage', inputTokens: 200, outputTokens: 20 },
  // ↓ B 类 stop：引擎收尾，生成器随后 return
  { type: 'stop' },
]

async function run(chunks: StreamChunk[] = CHUNKS) {
  const db = makeDb()
  const ws = makeWs()
  const worker = new SessionWorker(scriptedEngine(chunks), db as any, { ...SESSION })
  worker.addClient(ws as any)
  await worker.processPrompt('calc.py 是做什么的？')
  return { db, ws }
}

describe('SessionWorker.processPrompt — 一次回合的真实 chunk 序列', () => {
  it('工具真执行了：A 类 stop 之后的 tool_result 仍广播给客户端', async () => {
    const { ws } = await run()
    const results = ws.sent.filter((m) => m.type === 'tool_result')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ toolId: 'c1', content: 'file body' })
  })

  it('终局内容没丢：第二轮文本落库', async () => {
    const { db } = await run()
    const assistantWrites = db.savedMessages.filter((m) => m.role === 'assistant')
    expect(assistantWrites).toHaveLength(1)
    const assistant = assistantWrites[0]
    if (!assistant) throw new Error('assistant 消息未落库')
    const persisted = JSON.parse(assistant.content) as { content: string }
    expect(persisted.content).toContain('答案是 42')
  })

  it('成本是两轮累加：incrementTurn 收到 (300, 30)', async () => {
    const { db } = await run()
    expect(db.turns).toEqual([[300, 30]])
  })

  it('缓存桶不蒸发：usage 帧带缓存读写，DB 的 tokenIn 合并 prompt 侧三桶', async () => {
    // 会让这条失败的改动：session-worker 只累加 input/output。它的 DB 只有
    // tokenIn/tokenOut 两列 —— 缓存读写在 WS 边界上丢掉后，daemon 会话的成本
    // 会被少报一个数量级（缓存命中正是大多数 prompt token 的来源）。
    const { db, ws } = await run([
      {
        type: 'usage',
        inputTokens: 100,
        outputTokens: 10,
        cacheReadTokens: 900,
        cacheWriteTokens: 200,
      },
      { type: 'text', content: 'ok' },
      { type: 'stop' },
    ])

    // tokenIn 是 prompt 侧三桶之和：未缓存输入 + 缓存读 + 缓存写。
    expect(db.turns).toEqual([[1200, 10]])
    const usage = ws.sent.find((m) => m.type === 'usage')
    expect(usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 900,
      cacheWriteTokens: 200,
    })
  })

  it('done 恰好一次 —— 去掉 break 后的新终止路径不得重复收尾', async () => {
    const { ws } = await run()
    expect(ws.sent.filter((m) => m.type === 'done')).toHaveLength(1)
  })

  // ── T12-A：成败位必须活着穿到 WS 上 ──────────────────────────────────────
  // 协议侧 `ServerToolResultMessage.isError` 早已声明（attach-protocol.ts:33），
  // 此前从未有人填过。不填 ⇒ 第三方基准驱动只看到一串 tool_result，分不出
  // 「工具跑了」与「工具被拒/报错」，失败归因只能靠解析正文散文。
  it('失败的工具结果带 isError:true 广播出去', async () => {
    const { ws } = await run([
      { type: 'tool_result', tool_use_id: 'c1', content: 'permission denied', isError: true },
    ])
    const results = ws.sent.filter((m) => m.type === 'tool_result')
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ toolId: 'c1', isError: true })
  })

  it('成功时 isError:false —— 与失败同形不同值，协议上可判别', async () => {
    const { ws } = await run([{ type: 'tool_result', tool_use_id: 'c1', content: 'ok' }])
    const results = ws.sent.filter((m) => m.type === 'tool_result')
    expect(results[0]).toMatchObject({ toolId: 'c1', isError: false })
  })

  // ── 输出被截断：stopReason 必须分得出「撞上限」与「模型自己结束」 ───────────
  // `stopReason` 原是三值常量（end_turn / interrupted / error），含义是「这轮没有
  // 中止、没有抛错」—— **结构上无法表达截断**。provider 侧新加的 `truncated` 标记
  // 若不在这一层被读出来，基准产物读到的仍是一个合法结束。
  it('test_a_truncated_turn_is_reported_as_output_limit', async () => {
    // 会让这条失败的改动：不观察 `chunk.truncated`（截断又落回 end_turn），
    // 或把取值写成 provider 私有的 `'max_tokens'` / `'length'`。
    const { ws } = await run([
      { type: 'text', content: '半截话' },
      { type: 'stop', truncated: true },
    ])
    const done = ws.sent.filter((m) => m.type === 'done')
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({ stopReason: 'output_limit' })
  })

  it('抛错的回合不被 output_limit 改写', async () => {
    // 会让这条失败的改动：把 output_limit 写成无条件赋值（覆写更坏的那个事实）。
    const db = makeDb()
    const ws = makeWs()
    const engine = {
      async *process() {
        yield { type: 'stop', truncated: true } as StreamChunk
        throw new Error('boom')
      },
      getLastAssistantContent: () => undefined,
      getContext: () => ({ getMessages: () => [] }),
      getPermission: () => new PermissionSystem('default'),
    } as any
    const worker = new SessionWorker(engine, db as any, { ...SESSION })
    worker.addClient(ws as any)
    await worker.processPrompt('go')

    const done = ws.sent.filter((m) => m.type === 'done')
    expect(done[0]).toMatchObject({ stopReason: 'error' })
  })
})

// ── 权限档位：daemon 侧那一半（闸门真的动了） ──────────────────────────────
//
// 观测点选在**引擎手里那个 `PermissionSystem`** 上，而不是返回值的字面：只有当
// `setPermissionMode` 改到了闸门读的**同一个对象**时，「返回生效档」这句话才成立。
// 组织级限制在 `setMode` 内部静默钳制，所以「请求 bypass、拿回的不是 bypass」正是
// 必须复现的那一格 —— 报请求值就是那条老缺陷的形状：说放行、实际审批。

describe('SessionWorker — 权限档位', () => {
  /** 假引擎，只带一个**真**权限系统（不是替身：钳制要在它里面发生）。 */
  function gateEngine(permission: PermissionSystem) {
    return {
      getPermission: () => permission,
      getLastAssistantContent: () => undefined,
      getContext: () => ({ getMessages: () => [] }),
    } as any
  }

  function workerFor(permission: PermissionSystem) {
    return new SessionWorker(gateEngine(permission), makeDb() as any, { ...SESSION })
  }

  it('正对照：没有限制时请求什么就是什么', () => {
    // 缺这条，「返回被钳制过的值」与「永远返回别的东西」分不开。
    const permission = new PermissionSystem('default')
    expect(workerFor(permission).setPermissionMode('acceptEdits')).toBe('acceptEdits')
  })

  it('改的是 live 闸门：引擎手里那个对象跟着动', () => {
    const permission = new PermissionSystem('default')
    const worker = workerFor(permission)
    worker.setPermissionMode('plan')
    expect(permission.getMode()).toBe('plan')
    expect(worker.getPermissionMode()).toBe('plan')
  })

  it('返回**钳后**值：组织级限制静默改写请求，报请求值就是报得比实际宽', () => {
    const permission = new PermissionSystem('default')
    permission.setRestrictions({ forbiddenModes: ['bypassPermissions'] })
    const effective = workerFor(permission).setPermissionMode('bypassPermissions')
    if (effective === 'bypassPermissions') throw new Error('钳制没生效，这条用例失去意义')
    expect(effective).toBe(permission.getMode())
  })

  it('attach 快照带的是**当前**档：客户端不必猜 default', () => {
    const permission = new PermissionSystem('acceptEdits')
    const worker = workerFor(permission)

    const first = makeWs()
    worker.addClient(first as any)
    expect(first.sent[0]).toMatchObject({ type: 'session_state', mode: 'acceptEdits' })

    // 换一档后再 attach：读的是**发送时**的活值，不是构造时的快照（否则新客户端
    // 从第一帧起就与闸门不符）。
    worker.setPermissionMode('plan')
    const second = makeWs()
    worker.addClient(second as any)
    expect(second.sent[0]).toMatchObject({ type: 'session_state', mode: 'plan' })
  })
})

// ============================================================
// 统计帧：attach 的客户端靠它拿到 token / 窗口 / checkpoint 数
//
// 从前 `RemoteEngine.getContext()` 是个只有四个方法的桩，`/status`、`/cost`、
// `/doctor` 一旦读到 `getMaxTokens` 就 TypeError。数字在 daemon 手里，所以由
// daemon 主动送：attach 时一帧，每轮结束后再一帧。
// ============================================================

describe('SessionWorker — 统计帧', () => {
  function statsEngine() {
    return {
      getPermission: () => new PermissionSystem('default'),
      getLastAssistantContent: () => undefined,
      getContext: () => ({
        getMessages: () => [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'yo' },
        ],
        getEstimatedTokens: () => 500,
        getMaxTokens: () => 100_000,
        getCompactionThreshold: () => 95_000,
        getCheckpoints: () => [{ id: 1 }],
        getCacheStatus: () => ({
          totalMessages: 2,
          cachedMessages: 1,
          cachedTokens: 200,
          uncachedTokens: 300,
        }),
      }),
    } as any
  }

  it('attach 时在 session_state 之后发一帧 stats', () => {
    const worker = new SessionWorker(statsEngine(), makeDb() as any, { ...SESSION })
    const ws = makeWs()
    worker.addClient(ws as any)

    expect(ws.sent.map((m) => m.type)).toEqual(['session_state', 'stats'])
    expect(ws.sent[1]).toMatchObject({
      type: 'stats',
      estimatedTokens: 500,
      maxTokens: 100_000,
      compactionThreshold: 95_000,
      messageCount: 2,
      checkpointCount: 1,
      cachedTokens: 200,
    })
  })

  it('每轮结束后再广播一帧：命令读到的不是 attach 那一刻的旧数', async () => {
    const worker = new SessionWorker(statsEngine(), makeDb() as any, { ...SESSION })
    const ws = makeWs()
    worker.addClient(ws as any)

    await worker.processPrompt('hi')

    const stats = ws.sent.filter((m) => m.type === 'stats')
    expect(stats).toHaveLength(2)
  })

  it('stats 帧带四桶 API 用量（attach 的 /cost 靠它显示账单）', () => {
    const engine = {
      getPermission: () => new PermissionSystem('default'),
      getContext: () => ({ getMessages: () => [] }),
      getUsageTracker: () => ({
        getSummary: () => ({
          apiInputTokens: 100,
          apiOutputTokens: 10,
          apiCacheReadTokens: 5,
          apiCacheWriteTokens: 0,
          estimatedTokens: 0,
          tools: {},
        }),
      }),
    } as any
    const worker = new SessionWorker(engine, makeDb() as any, { ...SESSION })
    const ws = makeWs()
    worker.addClient(ws as any)

    expect(ws.sent[1]).toMatchObject({
      type: 'stats',
      usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 0 },
    })
  })

  it('引擎没有用量读数时 stats 帧不带 usage 字段（客户端据此省略账单段，而不是印 0）', () => {
    const engine = {
      getPermission: () => new PermissionSystem('default'),
      getContext: () => ({ getMessages: () => [] }),
    } as any
    const worker = new SessionWorker(engine, makeDb() as any, { ...SESSION })
    const ws = makeWs()
    worker.addClient(ws as any)

    expect(ws.sent[1]).not.toHaveProperty('usage')
  })

  it('引擎没有这些读数时发 0，而不是让整轮崩掉', () => {
    const engine = {
      getPermission: () => new PermissionSystem('default'),
      getContext: () => ({ getMessages: () => [] }),
    } as any
    const worker = new SessionWorker(engine, makeDb() as any, { ...SESSION })
    const ws = makeWs()
    worker.addClient(ws as any)

    expect(ws.sent[1]).toMatchObject({
      type: 'stats',
      estimatedTokens: 0,
      maxTokens: 0,
      messageCount: 0,
      checkpointCount: 0,
    })
  })
})

// ============================================================
// 用量快照：引擎在内存里的用量会随驱逐/重启消失，审计需要一份落盘的
//
// 写侧只在**本轮结束后**追加一张累计快照。跨代读侧按代取最后一张再相加，
// 所以同代内多张快照不是重复计数 —— 它们是同一代的后写覆盖前写。
// ============================================================

describe('SessionWorker — 用量快照', () => {
  it('每轮结束把本代累计用量追加到会话日志', async () => {
    const appended: unknown[] = []
    const summary = {
      apiInputTokens: 100,
      apiOutputTokens: 10,
      apiCacheReadTokens: 5,
      apiCacheWriteTokens: 0,
      estimatedTokens: 0,
      tools: {},
    }
    const engine = {
      ...scriptedEngine([
        { type: 'usage', inputTokens: 100, outputTokens: 10 },
        { type: 'text', content: 'ok' },
        { type: 'stop' },
      ]),
      getUsageTracker: () => ({ getSummary: () => summary }),
      getContext: () => ({
        getMessages: () => [],
        getLog: () => ({ append: (event: unknown) => appended.push(event) }),
      }),
    } as any

    const worker = new SessionWorker(engine, makeDb() as any, { ...SESSION })
    expect(await worker.processPrompt('hi')).toEqual({ ok: true })

    const snap = appended.find(
      (e): e is { type: string; at: number; usage: typeof summary } =>
        !!e && typeof e === 'object' && (e as { type?: string }).type === 'usage/snapshot',
    )
    expect(snap?.usage).toEqual(summary)
    expect(Number.isFinite(snap?.at)).toBe(true)
  })
})

// ============================================================
// 唤醒入队 → worker 是 daemon 的循环驱动者
//
// CLI 的 TUI 订阅 `onWakeupEnqueued` 再排空队列；daemon 里没有任何 UI，
// 从前的唤醒只是进了引擎的队列然后**永远待在那里** —— 调度器说「稍后回来」，
// 而没有任何东西会回来。worker 现在订阅同一回调，并在每轮结束时再查一次，
// 保证回合进行中到达的唤醒不会被 busy 拒掉。
// ============================================================

/** 带唤醒队列的假引擎：enqueueWakeup 触发订阅回调，dequeue 按 FIFO 取。 */
function wakeupEngine(gate?: Promise<void>) {
  const calls: string[] = []
  let queue: Array<{ prompt: string; noop: boolean }> = []
  let onEnqueued: (() => void) | null = null
  const permission = new PermissionSystem('default')
  return {
    calls,
    enqueueWakeup(prompt: string) {
      queue = [{ prompt, noop: false }] // keep-latest，与引擎一致
      onEnqueued?.()
    },
    async *process(prompt: string) {
      calls.push(prompt)
      if (gate) await gate
      yield { type: 'text', content: 'ok' }
      yield { type: 'stop' }
    },
    getLastAssistantContent: () => undefined,
    getContext: () => ({ getMessages: () => [] }),
    getPermission: () => permission,
    hasPendingWakeup: () => queue.length > 0,
    dequeueWakeup: () => queue.shift() ?? null,
    setOnWakeupEnqueued: (cb: (() => void) | null) => {
      onEnqueued = cb
    },
  }
}

describe('SessionWorker — 调度唤醒', () => {
  it('空闲时唤醒到达：当场用那条 prompt 起一轮', async () => {
    const engine = wakeupEngine()
    const db = makeDb()
    new SessionWorker(engine as any, db as any, { ...SESSION })

    engine.enqueueWakeup('loop-1')

    await vi.waitFor(() => expect(engine.calls).toContain('loop-1'))
    // 正对照：是**引擎**真的跑完了一轮，而不是队列被静默排空。
    await vi.waitFor(() => expect(db.savedMessages.some((m) => m.role === 'assistant')).toBe(true))
  })

  it('回合进行中到达：等本轮结束再跑，不被 busy 丢掉', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const engine = wakeupEngine(gate)
    const db = makeDb()
    const worker = new SessionWorker(engine as any, db as any, { ...SESSION })

    const first = worker.processPrompt('user-turn')
    engine.enqueueWakeup('loop-1')
    // 此刻还在第一轮里：唤醒被保留，而不是撞上 busy 后消失。
    expect(engine.calls).toEqual(['user-turn'])

    release()
    expect(await first).toEqual({ ok: true })
    await vi.waitFor(() => expect(engine.calls).toEqual(['user-turn', 'loop-1']))
  })
})

describe('SessionWorker — goal routing and cron queue', () => {
  it('routes turns through processWithGoal when a goal is active', async () => {
    const calls: string[] = []
    const permission = new PermissionSystem('default')
    const engine = {
      async *process() {
        calls.push('process')
        yield { type: 'text', content: 'plain' } as StreamChunk
        yield { type: 'stop' } as StreamChunk
      },
      async *processWithGoal() {
        calls.push('processWithGoal')
        yield { type: 'text', content: 'goal' } as StreamChunk
        yield { type: 'stop' } as StreamChunk
      },
      getGoalState: () => ({ goal: 'make green' }),
      getLastAssistantContent: () => undefined,
      getContext: () => ({ getMessages: () => [] }),
      getPermission: () => permission,
    } as any
    const db = makeDb()
    const worker = new SessionWorker(engine, db as any, { ...SESSION })

    expect(await worker.processPrompt('next')).toEqual({ ok: true })
    expect(calls).toEqual(['processWithGoal'])
  })

  it('queues requestCron prompts FIFO and drains them across turns', async () => {
    const prompts: string[] = []
    const permission = new PermissionSystem('default')
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    let first = true
    const engine = {
      async *process(prompt: string) {
        prompts.push(prompt)
        if (first) {
          first = false
          await gate
        }
        yield { type: 'text', content: 'ok' } as StreamChunk
        yield { type: 'stop' } as StreamChunk
      },
      getLastAssistantContent: () => undefined,
      getContext: () => ({ getMessages: () => [] }),
      getPermission: () => permission,
    } as any
    const db = makeDb()
    const worker = new SessionWorker(engine, db as any, { ...SESSION })

    const turn = worker.processPrompt('manual')
    worker.requestCron('cron-1')
    worker.requestCron('cron-2')
    release()
    expect(await turn).toEqual({ ok: true })

    // Let the queued turns drain.
    for (let i = 0; i < 20 && worker.isProcessing(); i++) await Promise.resolve()
    for (let i = 0; i < 20 && prompts.length < 3; i++) await Promise.resolve()

    expect(prompts).toEqual(['manual', 'cron-1', 'cron-2'])
  })
})
