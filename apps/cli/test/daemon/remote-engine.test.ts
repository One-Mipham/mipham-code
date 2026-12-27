/**
 * RemoteEngine — 权限档位这一条线上**出网**的那一半。
 *
 * `mipham attach` 的页脚在本地，闸门在 daemon 上。缺口的形状是「页脚变了、daemon 没变」：
 * 按键有反应而世界不变。所以这里的观测点不是「有没有调用 setMode」，而是**WS 上出现
 * 了什么帧、以什么顺序** —— 那是 daemon 唯一读得到的东西。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { RemoteEngine } from '../../src/daemon/remote-engine'

const PORT = 45998

/** 假 WebSocket：记下每一帧，并允许测试回灌 daemon 的帧。 */
class FakeWebSocket {
  static OPEN = 1
  static CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null

  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this)
    // 与真实现同形：open 发生在构造**之后**（`ensureConnected` 先 new、后挂 handler，
    // 所以这里必须让出一个微任务，否则 onopen 是在 null 上调用）。
    queueMicrotask(() => {
      this.readyState = FakeWebSocket.OPEN
      this.onopen?.()
    })
  }

  send(raw: string): void {
    this.sent.push(raw)
  }
  close(): void {
    this.readyState = FakeWebSocket.CLOSED
  }

  /** 回灌一帧 daemon → client 的消息。 */
  deliver(msg: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(msg) })
  }

  frames(): Array<Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)
  }
  types(): string[] {
    return this.frames().map((f) => f.type as string)
  }
}

/** 等一轮宏任务：清掉连接与发送链上的全部微任务。 */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const makeEngine = () => new RemoteEngine({ sessionId: 'sess-1', port: PORT, token: 'tok' })

/** 起一轮 prompt 并推进到「帧都发出去了」，返回停在等待块上的生成器。 */
async function startPrompt(engine: RemoteEngine, prompt: string) {
  const gen = engine.process(prompt)
  const pending = gen.next()
  await tick()
  return { gen, pending }
}

const done = () => ({ type: 'done', sessionId: 'sess-1', stopReason: 'end_turn' })

beforeEach(() => {
  FakeWebSocket.instances = []
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('RemoteEngine — daemon 统计帧', () => {
  it('stats 帧成为 context 的读数，而不是一排 0', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()
    const ws = FakeWebSocket.instances[0]!

    ws.deliver({
      type: 'stats',
      sessionId: 'sess-1',
      estimatedTokens: 1234,
      maxTokens: 200_000,
      compactionThreshold: 190_000,
      messageCount: 42,
      checkpointCount: 3,
      cachedTokens: 800,
    })

    const c = engine.getContext()
    expect(c.getEstimatedTokens()).toBe(1234)
    expect(c.getMaxTokens()).toBe(200_000)
    expect(c.getMessageCount()).toBe(42)
    expect(c.getCompactionThreshold()).toBe(190_000)
    expect(c.getCheckpoints()).toHaveLength(3)
    expect(c.getCacheStatus().cachedTokens).toBe(800)
    engine.close()
  })

  it('session_state 的消息可读：一条 JSON 记录还原成 role/content', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()
    FakeWebSocket.instances[0]!.deliver({
      type: 'session_state',
      sessionId: 'sess-1',
      provider: 'deepseek',
      model: 'deepseek-v4-pro',
      turnCount: 1,
      mode: 'default',
      messages: [
        {
          id: 1,
          sessionId: 'sess-1',
          role: 'user',
          content: JSON.stringify({ role: 'user', content: '你好' }),
          createdAt: '',
        },
        {
          id: 2,
          sessionId: 'sess-1',
          role: 'assistant',
          content: JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: '在' }] }),
          createdAt: '',
        },
      ],
    })

    expect(engine.getContext().getMessages()).toEqual([
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '在' },
    ])
    engine.close()
  })

  it('四桶用量成为 tracker 的 summary；帧来之前不编 0', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()

    // 正对照：还没有任何用量帧 → 不提供 getSummary，`/cost` 因此省略整个账单段。
    expect(engine.getUsageTracker().getSummary).toBeUndefined()

    FakeWebSocket.instances[0]!.deliver({
      type: 'stats',
      sessionId: 'sess-1',
      estimatedTokens: 0,
      maxTokens: 0,
      compactionThreshold: 0,
      messageCount: 0,
      checkpointCount: 0,
      cachedTokens: 0,
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1 },
    })

    const summary = engine.getUsageTracker().getSummary?.()
    expect(summary).toMatchObject({
      apiInputTokens: 10,
      apiOutputTokens: 5,
      apiCacheReadTokens: 2,
      apiCacheWriteTokens: 1,
    })
    engine.close()
  })

  it('usage 形状不对时整体忽略（不拼出半个账本）', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()

    FakeWebSocket.instances[0]!.deliver({
      type: 'stats',
      sessionId: 'sess-1',
      estimatedTokens: 0,
      maxTokens: 0,
      compactionThreshold: 0,
      messageCount: 0,
      checkpointCount: 0,
      cachedTokens: 0,
      usage: { inputTokens: 'lots', outputTokens: 5 },
    })

    expect(engine.getUsageTracker().getSummary).toBeUndefined()
    engine.close()
  })

  it('字段形状不对时原样忽略（daemon 与客户端各版本独立）', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()
    const ws = FakeWebSocket.instances[0]!

    ws.deliver({
      type: 'stats',
      sessionId: 'sess-1',
      estimatedTokens: 'lots',
      maxTokens: null,
      messageCount: -1,
    })

    const c = engine.getContext()
    expect(c.getEstimatedTokens()).toBe(0)
    expect(c.getMaxTokens()).toBe(0)
    expect(c.getMessageCount()).toBe(0)
    engine.close()
  })
})

describe('RemoteEngine — registry 桩', () => {
  it('带 healthMap：`/status` 会 await 它，缺了就整条命令崩', async () => {
    const engine = makeEngine()
    const health = await engine.getRegistry().healthMap()
    expect(health).toBeInstanceOf(Map)
    engine.close()
  })
})

describe('RemoteEngine — 权限档位', () => {
  it('门面是**同一个对象**：每次现造一个闭包 = 按键之间什么都记不住', () => {
    const engine = makeEngine()
    // 旧实现每次 `getPermission()` 都新建闭包，于是这两条都红：读回来的是全新的
    // 'default'，请求本身也随闭包一起丢掉。这就是「页脚在自说自话」的机制。
    expect(engine.getPermission()).toBe(engine.getPermission())
    engine.getPermission().setMode('plan')
    expect(engine.getPermission().getMode()).toBe('plan')
    engine.close()
  })

  it('Shift+Tab 出网：档位真的发给 daemon，不是只改本地页脚', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()

    const ws = FakeWebSocket.instances[0]
    if (!ws) throw new Error('连都没连：键按了、世界没变')
    expect(ws.types()).toEqual(['set_mode'])
    expect(ws.frames()[0]).toMatchObject({ type: 'set_mode', sessionId: 'sess-1', mode: 'plan' })
    engine.close()
  })

  it('daemon 的答复是权威：被钳制时页脚退回去，且下一轮钉的是钳后值', async () => {
    const engine = makeEngine()
    const seen: string[] = []
    engine.onPermissionModeChange((mode) => seen.push(mode))

    engine.getPermission().setMode('bypassPermissions')
    // 乐观：转盘必须先动（`cyclePermissionMode` 拿 `getMode()` 的回读当结果）
    expect(engine.getPermission().getMode()).toBe('bypassPermissions')
    await tick()

    FakeWebSocket.instances[0]!.deliver({ type: 'mode', sessionId: 'sess-1', mode: 'auto' })
    expect(engine.getPermission().getMode()).toBe('auto')
    expect(seen).toEqual(['auto'])

    // 每轮都重钉 ⇒ 钉的必须是钳后值。留着原请求会让页脚与闸门每轮撞一次钳制、来回跳。
    const { pending } = await startPrompt(engine, 'hi')
    const frames = FakeWebSocket.instances[0]!.frames()
    expect(frames[frames.length - 2]).toMatchObject({ type: 'set_mode', mode: 'auto' })
    FakeWebSocket.instances[0]!.deliver(done())
    await pending
    engine.close()
  })

  it('prompt 之前必重钉，且排在 prompt **之前**（顺序 = 闸门先动）', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()

    const { pending } = await startPrompt(engine, 'hi')
    const ws = FakeWebSocket.instances[0]!
    const types = ws.types()
    expect(types[types.length - 1]).toBe('prompt')
    expect(types.slice(0, -1).every((t) => t === 'set_mode')).toBe(true)
    expect(ws.frames()[ws.frames().length - 2]).toMatchObject({ mode: 'plan' })

    ws.deliver(done())
    expect((await pending).value).toEqual({ type: 'stop' })
    engine.close()
  })

  it('没选过档就一帧都不发：旁观者不得覆盖 daemon 的 env 档', async () => {
    const engine = makeEngine()
    const { pending } = await startPrompt(engine, 'hi')
    // 只发 prompt。多发一帧 'default' 就会把运维写进 MIPHAM_DAEMON_PERMISSION 的那一档
    // 挤掉 —— 一个从没表达过意图的客户端在**静默改写**闸门。
    expect(FakeWebSocket.instances[0]!.types()).toEqual(['prompt'])
    FakeWebSocket.instances[0]!.deliver(done())
    await pending
    engine.close()
  })

  it('attach 快照里的档只用于**显示**：照它初始化页脚，但不据此改 daemon', async () => {
    const engine = makeEngine()
    const { pending } = await startPrompt(engine, 'hi')
    const ws = FakeWebSocket.instances[0]!

    ws.deliver({
      type: 'session_state',
      sessionId: 'sess-1',
      messages: [],
      provider: 'anthropic',
      model: 'claude-sonnet-5',
      turnCount: 3,
      mode: 'acceptEdits',
    })
    // 页脚学到了 daemon 的档（而不是猜 default）
    expect(engine.getPermission().getMode()).toBe('acceptEdits')
    // 而它仍然是**非块**消息：不进提示流
    ws.deliver(done())
    expect((await pending).value).toEqual({ type: 'stop' })

    const second = await startPrompt(engine, 'again')
    expect(ws.types().filter((t) => t === 'set_mode')).toHaveLength(0)
    ws.deliver(done())
    await second.pending
    engine.close()
  })

  it('attach 快照不得**撤回**本客户端已发出的请求（它早于那条请求）', async () => {
    // 时序是 daemon 定的：`addClient` 一挂上就 `sendState`，而 `--permission plan` 是在
    // TUI 起来**之前**就记下的请求 —— 即快照描述的是「我们那条 set_mode 还没被处理」时的闸门。
    // 若它覆盖 modeChosen，下一轮重钉会把刚拿到的旧值推回去：用户的 flag 被**静默取消**
    // （不是被钳制）。这条与上一条的区别正是判据本身：快照**没有** mode 字段时没人会错，
    // 只有在它带着一个旧档回来时，两种读法才分道扬镳。
    const engine = makeEngine()
    const seen: string[] = []
    engine.onPermissionModeChange((mode) => seen.push(mode))
    engine.getPermission().setMode('plan')
    await tick()
    const ws = FakeWebSocket.instances[0]!

    ws.deliver({
      type: 'session_state',
      sessionId: 'sess-1',
      messages: [],
      provider: 'p',
      model: 'm',
      turnCount: 0,
      mode: 'default',
    })
    expect(engine.getPermission().getMode()).toBe('plan') // 请求还在
    expect(seen).toEqual([]) // 也不值得显示：它已被在途的请求取代

    // 而 daemon 的**答复**（钳制后的）照样改写请求 —— 那是另一条通道
    ws.deliver({ type: 'mode', sessionId: 'sess-1', mode: 'acceptEdits' })
    expect(engine.getPermission().getMode()).toBe('acceptEdits')
    expect(seen).toEqual(['acceptEdits'])

    // 下一轮重钉的是答复后的值，不是快照里那个旧档
    const { pending } = await startPrompt(engine, 'hi')
    const frames = ws.frames()
    expect(frames[frames.length - 2]).toMatchObject({ type: 'set_mode', mode: 'acceptEdits' })
    ws.deliver(done())
    await pending
    engine.close()
  })

  it('不认识的档位帧一概不采纳（跨进程边界，且两侧版本各自演进）', async () => {
    const engine = makeEngine()
    engine.getPermission().setMode('plan')
    await tick()
    const ws = FakeWebSocket.instances[0]!

    // 老 daemon 的 session_state 不带 mode；坏的/未来的值也一样
    ws.deliver({
      type: 'session_state',
      sessionId: 'sess-1',
      messages: [],
      provider: 'p',
      model: 'm',
      turnCount: 0,
    })
    expect(engine.getPermission().getMode()).toBe('plan')
    ws.deliver({ type: 'mode', sessionId: 'sess-1', mode: 'yolo' })
    expect(engine.getPermission().getMode()).toBe('plan')
    engine.close()
  })
})

// ═══════════════════════════════════════════════════════════════
// 会话进程没了 —— 这一轮还在等
//
// 修复前 `ws.onclose` 只回一个裸 `stop`：一次**中断**在屏幕上与一次**正常写完**
// 完全同形，用户拿到半截回答、没有任何提示，也不知道下一步该做什么。
// 判据分两半：等待中掉线必须报错（且带下一步动作）；已经结束的一轮掉线不许
// 冒出假错误 —— 少了后一半，「连接一关就报错」也能让前一半全绿。
// ═══════════════════════════════════════════════════════════════

describe('RemoteEngine — 会话进程没了', () => {
  it('等流时连接断开 ⇒ 报错并给出下一步，不伪装成正常结束', async () => {
    const engine = makeEngine()
    const { pending } = await startPrompt(engine, 'hi')
    const ws = FakeWebSocket.instances[0]!

    // 服务端进程退出：WS 关闭，且这一轮还在等
    ws.onclose?.()

    const chunk = await pending
    expect(chunk.value).toMatchObject({ type: 'error' })
    expect(chunk.value.error).toContain('did not finish')
    expect(chunk.value.error).toContain('mipham daemon start')
    expect(chunk.value.error).toContain('mipham attach sess-1')
    engine.close()
  })

  it('这一轮已经结束后才断开 ⇒ 不追加一条假错误', async () => {
    const engine = makeEngine()
    const { gen, pending } = await startPrompt(engine, 'hi')
    const ws = FakeWebSocket.instances[0]!

    ws.deliver(done())
    const afterDone = await pending
    expect(afterDone.value).toMatchObject({ type: 'stop' })

    ws.onclose?.() // 空闲时掉线：这一轮早就结束了

    const next = await gen.next()
    expect(next.done).toBe(true)
    engine.close()
  })
})

// ============================================================
// fetchAuditReport —— `/audit export` 在 attach 模式下读 daemon 留下的审计
//
// 传输是 REST（审计是只读快照，不需要 WS）；Authorization 是唯一鉴权，
// 本机回环也不例外。响应是**网络上来的数据**：形状不对就报「没有报告」，
// 不能把 {} 当报告拿去写盘。
// ============================================================

describe('RemoteEngine.fetchAuditReport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('请求本会话的 audit 端点并带上 token', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return new Response(
        JSON.stringify({
          ok: true,
          data: { available: true, scope: 'disk', audit: { format: 'x' } },
        }),
        { status: 200 },
      )
    })

    const res = await makeEngine().fetchAuditReport()
    expect(res.ok).toBe(true)
    if (!res.ok) throw new Error('unreachable')
    expect(res.data).toMatchObject({ available: true, scope: 'disk' })
    expect(calls[0]!.url).toBe(`http://127.0.0.1:${PORT}/api/v1/sessions/sess-1/audit`)
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe('Bearer tok')
  })

  it('非 200：ok=false 带状态码', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 404 }))
    const res = await makeEngine().fetchAuditReport()
    expect(res.ok).toBe(false)
    if (res.ok) throw new Error('unreachable')
    expect(res.error).toContain('404')
  })

  it('网络失败：ok=false 带原因，不抛', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('boom')
    })
    const res = await makeEngine().fetchAuditReport()
    expect(res).toEqual({ ok: false, error: 'boom' })
  })

  it('形状不对（没有 data.available）：报「没有报告」', async () => {
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify({ ok: true, data: {} }), { status: 200 }),
    )
    const res = await makeEngine().fetchAuditReport()
    expect(res.ok).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════════════
// CRSI 命令远程可达性 —— attach 的 `/crsi` 必须在 daemon 执行
// ═══════════════════════════════════════════════════════════════

describe('RemoteEngine — CRSI command forwarding', () => {
  it('sends crsi_command with requestId and resolves the matching crsi_result', async () => {
    const engine = makeEngine()
    const pending = engine.runCrsiCommand(['rules'])
    await tick()
    const ws = FakeWebSocket.instances[0]!
    const sent = ws.frames().find((f) => f.type === 'crsi_command')
    expect(sent).toMatchObject({ type: 'crsi_command', sessionId: 'sess-1', args: ['rules'] })
    const requestId = sent!.requestId as string

    // A result for a different request must not resolve this one.
    ws.deliver({
      type: 'crsi_result',
      sessionId: 'sess-1',
      requestId: 'other',
      ok: true,
      content: 'wrong',
    })
    ws.deliver({
      type: 'crsi_result',
      sessionId: 'sess-1',
      requestId,
      ok: true,
      content: 'RULE LIST',
    })
    await expect(pending).resolves.toEqual({ content: 'RULE LIST' })
    engine.close()
  })

  it('rejects when the daemon returns an error result', async () => {
    const engine = makeEngine()
    const pending = engine.runCrsiCommand(['modify', '--approve'])
    await tick()
    const ws = FakeWebSocket.instances[0]!
    const requestId = ws.frames().find((f) => f.type === 'crsi_command')!.requestId as string
    ws.deliver({
      type: 'crsi_result',
      sessionId: 'sess-1',
      requestId,
      ok: false,
      error: 'no pending modification',
    })
    await expect(pending).rejects.toThrow('no pending modification')
    engine.close()
  })

  it('rejects pending requests when the daemon connection closes', async () => {
    const engine = makeEngine()
    const pending = engine.runCrsiCommand(['stats'])
    await tick()
    FakeWebSocket.instances[0]!.onclose?.()
    await expect(pending).rejects.toThrow(/daemon stopped/)
    engine.close()
  })
})
