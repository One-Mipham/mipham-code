import {
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  statSync,
  existsSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Message, ToolUseContent, ToolResultContent, ToolResult } from '../shared/types'
import type { CheckerDecision } from './post-flight-checker'
import type { UsageSummary } from './usage-tracker'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import { miphamHome } from './paths.ts'
import { isReplaySafeTool } from './tool-policy'

export type SessionEvent =
  | {
      type: 'session/start'
      at: number
      sessionId: string
      provider?: string
      model?: string
      cwd?: string
      /**
       * The permission mode this session started in.
       *
       * Not reconstructible from the transcript: the same tool call appears in
       * the log whether it was auto-approved or approved by hand, so a resumed
       * session could not tell which gate it was running under. Recorded here so
       * `--resume` can put the mode back instead of silently dropping to the
       * config default (plan mode in particular was lost on every resume).
       */
      permissionMode?: string
      /** Source session name when this log is a `/side` branch. */
      branchedFrom?: string
    }
  | { type: 'user/message'; at: number; message: Message }
  | { type: 'assistant/message'; at: number; message: Message }
  | { type: 'tool/call'; at: number; id: string; name: string; input: Record<string, unknown> }
  /**
   * 执行**前**落盘的意图。`tool/call` 是执行完之后才写的（引擎先把调用和结果
   * 凑齐再进上下文），所以进程死在工具中间时盘上什么也没有。这条事件补的正是
   * 那个空档：有意图、没结果 = 效果未知，恢复时补一条 unknown 结果，并禁止
   * 非幂等调用自动重放（见 `closeInterruptedToolCalls` / `tool-policy.ts`）。
   */
  | { type: 'tool/intent'; at: number; id: string; name: string; input: Record<string, unknown> }
  /** 人工核对后同意重放一条「结果未知」的调用；此后同一 intent 不再拦。 */
  | { type: 'tool/reconcile'; at: number; id: string }
  /**
   * 由**非投影路径**（子代理、workflow）执行的工具结算。
   *
   * 那些调用没有 `tool/call` / `tool/result` —— 它们的 tool_use 属于子代理
   * 自己的对话，不该出现在主会话的投影里。但「效果有没有发生」必须能结算，
   * 否则子代理留下的 intent 会让同一调用在主循环里永远被判为未结算。
   * `outcome: 'unknown'` 与 ToolResult 同义：仍算未结算。
   */
  | {
      type: 'tool/outcome'
      at: number
      id: string
      name: string
      success: boolean
      outcome?: 'unknown'
    }
  | { type: 'assistant/chunk'; at: number; chunk: string }
  | { type: 'tool/result'; at: number; id: string; result: ToolResult }
  | { type: 'context/inject'; at: number; source: string; text: string }
  | { type: 'compaction/summary'; at: number; summary: string; replacedCount: number }
  | { type: 'compaction/rewrite'; at: number; messages: Message[] }
  // 回退（`/rewind`）。投影语义与 `compaction/rewrite` 相同（整份快照替换），但**不是压缩**：
  // 合用一个类型会让「这份日志里哪些轮被摘要过」的答案变成错的。
  | { type: 'rewind'; at: number; messages: Message[] }
  | { type: 'checker/decision'; at: number; toolName: string; decision: CheckerDecision }
  /**
   * 本代引擎的**累计**用量，每个回合结束写一张。
   *
   * 用量在内存里按引擎代累计，引擎被驱逐/重启后随进程消失 —— 而磁盘日志活得更久。
   * 快照让「引擎已经没了」的会话仍能被审计计价。读侧**按代取最后一张再相加**：
   * 同代内后写的覆盖先写的（累计值），跨代相加；同代内直接相加会重复计数。
   * 它记的是读数而不是发生过的事，故不计入审计的 `session.events`。
   */
  | { type: 'usage/snapshot'; at: number; usage: UsageSummary }
  /**
   * 可复现调试快照：每次模型请求前记录有效提示词摘要/工具面/上下文规模。
   * 只记摘要与计数，不记提示词/工具正文（可能含秘密）。
   */
  | {
      type: 'trajectory/snapshot'
      at: number
      snapshot: import('./trajectory').TrajectorySnapshot
    }

export function messageToEvents(msg: Message, at = 0): SessionEvent[] {
  if (msg.role === 'user') {
    if (Array.isArray(msg.content)) {
      const results = msg.content.filter((b) => b.type === 'tool_result') as ToolResultContent[]
      // 仅当内容是「单个 tool_result 块」才拆分为 tool/result，保证 deriveMessages 字节级还原
      if (results.length === 1 && results.length === msg.content.length) {
        const r = results[0]!
        return [
          {
            type: 'tool/result',
            at,
            id: r.tool_use_id,
            // 读真值：旧消息无 is_error ⇒ 视为成功（向后兼容，无需迁移）
            result: {
              success: !(r.is_error === true),
              content: r.content,
              // 没有图片时不写该键，与投影消息侧对称（保字节级互逆）
              ...(r.images && r.images.length > 0 ? { images: r.images } : {}),
              ...(r.is_error === true && r.errorCode ? { errorCode: r.errorCode } : {}),
            },
          },
        ]
      }
      return [{ type: 'user/message', at, message: msg }]
    }
    return [{ type: 'user/message', at, message: msg }]
  }
  if (msg.role === 'assistant') {
    if (Array.isArray(msg.content)) {
      const uses = msg.content.filter((b) => b.type === 'tool_use') as ToolUseContent[]
      // 仅当内容是「单个 tool_use 块」且 reasoning_content === '' 才拆分为 tool/call（引擎约定），
      // 否则整条嵌入 assistant/message，保证 reasoning_content 存在性与多块边界字节级还原
      if (uses.length === 1 && uses.length === msg.content.length && msg.reasoning_content === '') {
        const u = uses[0]!
        return [{ type: 'tool/call', at, id: u.id, name: u.name, input: u.input }]
      }
      return [{ type: 'assistant/message', at, message: msg }]
    }
    return [{ type: 'assistant/message', at, message: msg }]
  }
  return [] // system 消息不产事件（引擎 system prompt 走独立通道）
}

export function deriveMessages(events: SessionEvent[]): Message[] {
  let out: Message[] = []
  for (const e of events) {
    if (e.type === 'user/message' || e.type === 'assistant/message') {
      out.push(e.message)
    } else if (e.type === 'assistant/chunk') {
      // 无消息：原始块由 assistant/message 汇总，chunk 仅供 replayChunks 流级回放
    } else if (e.type === 'tool/call') {
      out.push({
        role: 'assistant',
        content: [{ type: 'tool_use', id: e.id, name: e.name, input: e.input }],
        reasoning_content: '',
      })
    } else if (e.type === 'tool/result') {
      // 兼容旧 JSONL（存 content:string）；新格式存 result:ToolResult（含 success/error）
      const eo = e as unknown as { id: string; result?: ToolResult; content?: string }
      const result: ToolResult = eo.result ?? { success: true, content: eo.content ?? '' }
      // `?? ''`：成功但没记下 content 的事件（`JSON.stringify` 会把 `undefined` 的键整个
      // 抹掉，所以它在盘上长这样：`{"success":true}`）投影出来必须是**字符串**。
      // 投影负责形状、provider 负责出网合法（`tool_result.content` 是 `string`）；
      // 这里留 `undefined` 会让 `JSON.stringify` 同样抹掉该键，把问题送到线上。
      const content = (result.success ? result.content : result.error || result.content) ?? ''
      out.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: e.id,
            content,
            // 展平式的对称边：没有图片 / 成功都不写该键（与 messageToEvents 侧对称）
            ...(result.images && result.images.length > 0 ? { images: result.images } : {}),
            ...(result.success ? {} : { is_error: true }),
            ...(!result.success && result.errorCode ? { errorCode: result.errorCode } : {}),
          },
        ],
      })
    } else if (e.type === 'context/inject') {
      out.push({ role: 'user', content: e.text })
    } else if (e.type === 'compaction/summary') {
      // replacedCount = 被摘要替换的前缀消息数；旧 JSONL 无此字段则退回「追加末尾」
      const n = (e as { replacedCount?: number }).replacedCount ?? 0
      if (n > 0) {
        out.splice(0, n)
        out.unshift({ role: 'user', content: `[Earlier conversation summary]: ${e.summary}` })
      } else {
        out.push({ role: 'user', content: `[Earlier conversation summary]: ${e.summary}` })
      }
    } else if (e.type === 'compaction/rewrite') {
      // 快照替换：整个投影重建（微压缩/截断等结构性编辑的字节级复现）
      out = structuredClone(e.messages)
    } else if (e.type === 'rewind') {
      // 回退同样是快照替换：整份投影重建为回退到的那一点
      out = structuredClone(e.messages)
    }
    // 'session/start' / 'checker/decision' → 无消息（决策仅记录证据，不进投影，保字节级可逆）
  }
  return out
}

const LOG_DIR = miphamHome('sessions')

/**
 * `open()` 读到「结尾没有换行」的一段，就是撞上了并发写入。
 *
 * 写入方（`save()`）逐行 append，每一行都以 `\n` 收尾 ⇒ 文件末尾那段没有换行的
 * 字节**只可能是还没写完的一行**。按损坏行跳过它，等于把这一条**静默丢掉**，于是
 * 同一个会话在它自己保存的同时被 resume，读回来的对话少一轮。等写入方写完再读一次
 * 即可 —— 它只差一次 `write` 的距离。
 */
const OPEN_TAIL_RETRIES = 5
const OPEN_TAIL_RETRY_MS = 20

/** 同步睡眠：`open()` 是同步 API，`Atomics.wait` 是 Node 上不借子进程的唯一写法。 */
function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Does the log end on a complete line (or not exist yet)?
 *
 * Uses stat + a one-byte read instead of `readFileSync`: the repair gate runs
 * on every save, and a session log can be large. Non-regular paths answer
 * `true` here — `appendRegularFileSync` is the gate that refuses those, and
 * opening a FIFO for repair would block.
 */
function endsWithNewline(path: string): boolean {
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size === 0) return true
    const fd = openSync(path, 'r')
    try {
      const last = Buffer.alloc(1)
      return readSync(fd, last, 0, 1, st.size - 1) === 1 && last[0] === 0x0a
    } finally {
      closeSync(fd)
    }
  } catch {
    // Missing (append creates it) or unreadable (append will refuse) — either
    // way there is no partial line to close.
    return true
  }
}

/**
 * 只读调用的收尾：结果没记下来，但重跑一次不会改变世界。
 * 所以给出「先查证、真没生效再发一次」这条下一步。
 */
export function interruptedCallNotice(): string {
  return (
    `This tool call was in flight when the session ended, so its outcome is unknown — ` +
    `the result was never recorded.\n` +
    `Do not assume it succeeded or failed: check the actual state (read the files, ` +
    `re-run the command) and re-issue the call if it did not take effect.`
  )
}

/**
 * 非幂等调用的收尾：**不能**说「再发一次」。
 *
 * 这条调用可能已经把文件写了、把命令跑了。再发一次是又一次副作用，不是恢复。
 * 下一步只能是核对实际状态，然后由人决定要不要重放 —— 运行时那道闸
 * （`findUnresolvedReplay`）会把自动重放变成一次审批。
 */
export function interruptedEffectNotice(): string {
  return (
    `This tool call was in progress when the session ended, so its outcome is unknown — ` +
    `the result was never recorded, and the call may already have taken effect.\n` +
    `Do not re-run it automatically. First verify the actual state, then ask the user to ` +
    `confirm before retrying.`
  )
}

/**
 * 恢复会话时收尾：给日志里**没有结果**的调用补一条「结果未知」的 `tool/result`
 * 事件，返回补了几条。
 *
 * 为什么非补不可：助手消息里挂着 `tool_calls` 而没有任何结果回应，OpenAI / DeepSeek
 * 会整条请求拒收，Anthropic 还要求 `tool_result` 紧跟在那条 `tool_use` 之后。于是
 * 「这次的调用没收尾」在用户那里表现成「恢复之后说的第一句话就报协议错」。
 *
 * 两种未收尾的形状：
 *
 * 1. **执行前落了 intent、结果没落盘**（`tool/intent`，运行时主路径）。引擎不先写
 *    `tool/call`：那条消息要等工具跑完才进上下文（子代理会读父消息，挂着一条没有
 *    结果的 tool_use 会让它整条请求被拒收）。所以进程死在工具中间时，盘上唯一的痕迹
 *    就是执行前写下的 intent。
 * 2. **call 写了、结果只写了一半**（升级前的历史形状）。`save()` 逐行追加，`open()`
 *    把读不动的行静默丢掉（半截 JSON 过不了 `JSON.parse`），于是末尾那条结果被丢、
 *    调用留在盘上。
 *
 * 两种都修在恢复这一步，因为读侧的入口只有 `ContextManager.restoreLog`。
 *
 * 为什么补成**事件**而不是往投影里塞一条消息：本仓库的不变量是「模型看得见的必须已
 * 记录」（`assertModelVisible`），凭空出现的消息正好违反它；`messageToEvents` /
 * `deriveMessages` 的字节级互逆也不能被动过。补事件两边都成立 —— 模型**看得见那次
 * 调用**（intent / call 本来就是记录），也知道**结果未知**，于是它先去查证，而不是
 * 当成没发生过、也不是猜成功或失败。
 *
 * 幂等：已经有结果的 id 不会再补第二条；已 reconcile 的 intent 也不再补。
 */
export function closeInterruptedToolCalls(log: SessionLog): number {
  const events = log.events()
  const answered = new Set<string>()
  const calls = new Set<string>()
  const reconciled = new Set<string>()

  for (const e of events) {
    if (e.type === 'tool/result') answered.add(e.id)
    else if (e.type === 'tool/outcome' && e.outcome !== 'unknown') answered.add(e.id)
    else if (e.type === 'tool/call') calls.add(e.id)
    else if (e.type === 'tool/reconcile') reconciled.add(e.id)
    else if (e.type === 'user/message' && Array.isArray(e.message.content)) {
      // 结果也可能整条嵌在 user/message 里（多块消息不拆事件），一样算「已回答」。
      for (const b of e.message.content) {
        if (b.type === 'tool_result') answered.add(b.tool_use_id)
      }
    }
  }

  // 两种未收尾的形状合并成一张表：
  // - 有 intent、没结果：进程死在执行中间 —— 运行时的主路径；
  // - 有 call、没结果：结果那一行写了一半被读侧丢掉 —— 升级前的历史形状。
  // 按**事件顺序**取第一次见到的形状：补出来的结果因此与原来的调用同序，
  // 不会把先发生的调用排到后发生的后面（tool_result 必须紧跟它的 tool_use）。
  // 一条 intent 可能已经有一条 call（执行完、结果没落盘），此时只补结果，不重复补调用。
  const pending: Array<{ id: string; name: string; input: Record<string, unknown> }> = []
  const seen = new Set<string>()
  for (const e of events) {
    if (e.type !== 'tool/intent' && e.type !== 'tool/call') continue
    if (seen.has(e.id)) continue
    seen.add(e.id)
    if (answered.has(e.id) || reconciled.has(e.id)) continue
    pending.push({ id: e.id, name: e.name, input: e.input })
  }

  const at = Date.now()
  for (const call of pending) {
    // 调用本身也要在投影里：intent 是执行前的记录，`tool/call` 才是模型看得见的
    // 「我发过这次调用」。已经有 call 的（结果没落盘）不重复补。
    if (!calls.has(call.id)) {
      log.append({ type: 'tool/call', at, id: call.id, name: call.name, input: call.input })
    }
    // 失败结果在投影里被读成 `error || content`（见 `deriveMessages`），两个字段同写；
    // 这一段与 `deleted-cwd` 那次是同一个教训。
    // 非幂等调用用另一段文案：这条调用**可能已经生效**，再发一次不是恢复。
    const content = isReplaySafeTool(call.name)
      ? interruptedCallNotice()
      : interruptedEffectNotice()
    log.append({
      type: 'tool/result',
      at,
      id: call.id,
      result: {
        success: false,
        content,
        error: content,
        outcome: 'unknown',
        errorCode: 'unknown_outcome',
      },
    })
  }
  return pending.length
}

/** 一次性告警：日志路径不是普通文件（写不进去），每个进程只说一句。 */
let warnedNotAppendable = false

/** 将会话名消毒为安全文件名（与 SessionStore 共用；防路径穿越）。 */
export function sanitizeSessionName(name: string): string {
  const safe = name.replace(/[^a-zA-Z0-9_-]/g, '_')
  if (safe.length > 100) {
    const hash = createHash('sha256').update(safe).digest('hex').slice(0, 16)
    return `${safe.slice(0, 80)}-${hash}`
  }
  return safe
}

export class SessionLog {
  private buf: SessionEvent[] = []
  private flushed = 0
  private warnedSaveFailure = false

  /**
   * @param dir 落盘目录，**默认 `~/.mipham/sessions`**（CLI 的历史真源）。
   *   daemon 传自己的目录：它的日志是**审计增量**而不是可恢复历史（真源是 SQLite），
   *   落进 `sessions/` 会被 `--resume` 当成一个"历史不全"的会话列出来。
   */
  constructor(
    private name: string,
    private dir: string = LOG_DIR,
    /**
     * `rotateAtBytes` — when the current file reaches this size, move it to
     * `<name>.1.jsonl` (one previous generation) before the next append.
     *
     * Off by default: the CLI's session file is the resume source and must stay
     * a single file. The daemon opts in, so a long-lived session's audit log
     * cannot grow without bound — but its previous window is never deleted
     * arbitrarily; exactly one generation is kept, and the reader merges both.
     */
    private readonly opts: { rotateAtBytes?: number } = {},
  ) {}

  /**
   * Append one event — in memory *and* on disk.
   *
   * Persisting here rather than only at exit is the difference between "the
   * last turn survived" and "it survived if the process happened to shut down
   * cleanly". `save()` writes only the events added since the last call, so
   * this is one line per event; the alternative — a save at exit — never runs
   * under SIGKILL, a crash, or a closed terminal, and the resumed session then
   * ends one or more turns early.
   */
  append(event: SessionEvent): void {
    this.buf.push(event)
    this.save()
  }

  /** 当前会话名（`/rename` 之后是**新**名字 —— 落盘路径按它推导）。 */
  getName(): string {
    return this.name
  }

  /**
   * 把会话日志改名 —— 让 `/rename` 与 `/resume <name>` 落在**同一个命名空间**。
   *
   * 从前 `/rename` 只改内存标题与跨会话登记表，`<旧名>.jsonl` 原封不动：用户
   * `/rename Bug Fix` 之后 `/resume Bug Fix` 找不到任何东西，而 `/resume <旧名>`
   * 又读得到 —— 两个名字指向同一段对话，却只有一个是活的。
   *
   * 必须改 `this.name` 而不是只搬文件：`save()` 每次都按名字重算路径，文件搬走了
   * 而字段没变，下一次 `append` 会**新建一个旧名字的空文件**，历史当场分叉。
   *
   * 返回 `'conflict'` 时什么都没动（目标名已有别的会话），调用方必须如实说出来：
   * 静默覆盖别人的会话，或静默假称已改名，都是把「失败」渲染成「成功」。
   */
  rename(newName: string): 'renamed' | 'unchanged' | 'conflict' {
    if (newName === this.name) return 'unchanged'
    const oldPath = join(this.dir, `${sanitizeSessionName(this.name)}.jsonl`)
    const newPath = join(this.dir, `${sanitizeSessionName(newName)}.jsonl`)
    // 两个不同名字可能消毒到同一个文件名（`a/b` 与 `a_b`）：此时文件已经是
    // 目标路径，不需要也不能 rename。
    if (oldPath !== newPath) {
      if (existsSync(newPath)) return 'conflict'
      if (existsSync(oldPath)) {
        try {
          renameSync(oldPath, newPath)
        } catch {
          return 'conflict'
        }
      }
    }
    this.name = newName
    return 'renamed'
  }

  /** 不可变快照（浅拷贝，事件本身视为不可变）。 */
  events(): SessionEvent[] {
    return [...this.buf]
  }

  /**
   * Warn once, naming the folder, when a save cannot reach disk (a broken
   * link, a file where the directory should be, ENOSPC, EACCES). The
   * conversation keeps working; unflushed events stay buffered and the next
   * save retries them.
   */
  private warnSaveFailure(path: string, err: unknown): void {
    if (this.warnedSaveFailure) return
    this.warnedSaveFailure = true
    const message = err instanceof Error ? err.message : String(err)
    process.stderr.write(
      `⚠ Mipham Code: could not save conversation to ${this.dir} (${path}): ${message}. ` +
        `The session is still open; unsaved events will retry on the next save.\n`,
    )
  }

  /** 追加写入 JSONL（只写上次 save 之后新增的事件，幂等）。 */
  save(): void {
    // Session logs contain full conversation + tool results (possibly credentials):
    // restrict to owner-only (dir 0700, file 0600).
    const path = join(this.dir, `${sanitizeSessionName(this.name)}.jsonl`)
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    } catch (err) {
      this.warnSaveFailure(path, err)
      return
    }
    this.rotateIfOversize(path)

    // A writer killed mid-append can leave a partial line with no trailing
    // newline. `open()` skips that line, but the next append would glue the new
    // event onto it — corrupting both, and losing the first event after resume.
    // Close the partial line before appending (it stays a skippable bad line).
    if (this.buf.length > this.flushed && !endsWithNewline(path)) {
      try {
        appendRegularFileSync(path, '\n', { mode: 0o600 })
      } catch (err) {
        this.warnSaveFailure(path, err)
        return
      }
    }

    let wrote = 0
    for (const e of this.buf.slice(this.flushed)) {
      // FIFO/socket 路径上「写不进去」而不是**干等**（`appendFileSync` 会打开目标写）。
      // 写失败时**不推进** flushed：这些事件还算未落盘，路径恢复后下一次 save 会补上。
      let appended: boolean
      try {
        appended = appendRegularFileSync(path, JSON.stringify(e) + '\n', { mode: 0o600 })
      } catch (err) {
        this.warnSaveFailure(path, err)
        break
      }
      if (!appended) {
        if (!warnedNotAppendable) {
          warnedNotAppendable = true
          process.stderr.write(
            `⚠ Mipham Code: ${path} is not a regular file — session log events were not written.\n`,
          )
        }
        break
      }
      wrote++
    }
    this.flushed += wrote
  }

  /**
   * Move the current file aside when it reached the configured size. Retention
   * is one previous generation: the oldest window is what gives way.
   *
   * Rotation must never turn a write into a failure — on any error the log keeps
   * appending to the current file.
   */
  private rotateIfOversize(path: string): void {
    const limit = this.opts.rotateAtBytes
    if (!limit || this.buf.length <= this.flushed) return
    let size: number
    try {
      size = statSync(path).size
    } catch {
      return // nothing written yet
    }
    if (size < limit) return
    const previous = path.replace(/\.jsonl$/, '.1.jsonl')
    try {
      if (existsSync(previous)) unlinkSync(previous)
      renameSync(path, previous)
    } catch {
      /* keep appending to the current file */
    }
  }

  /** 从既有 JSONL 打开，逐行解析为事件（已落盘事件标记为已 flush）。 */
  static open(name: string, dir: string = LOG_DIR): SessionLog {
    const log = new SessionLog(name, dir)
    const path = join(dir, `${sanitizeSessionName(name)}.jsonl`)
    // 类型闸在读取之前：`SessionStore.load` 在快照读不出来时**回落到这里**，所以路径上
    // 是个 FIFO 时不能在这里换个函数继续等 —— 读不动就当空日志（见 shared/regular-file.ts）。
    let raw = readRegularFileSync(path)
    if (raw === null) return log
    // 并发 append：写入方每行都以 `\n` 收尾，所以「末尾无换行」= 那一行还在写。
    // 直接把它当损坏行跳过，就是**静默丢一轮对话**（保存中的会话被 resume 时命中）。
    // 等一小会再读，只在这一段上重试。
    // `raw !== ''`：空文件末尾也没有换行，但它没有「半行」可等 —— 不空转一个重试窗口。
    for (
      let attempt = 0;
      attempt < OPEN_TAIL_RETRIES && raw !== '' && !raw.endsWith('\n');
      attempt++
    ) {
      sleepSyncMs(OPEN_TAIL_RETRY_MS)
      const reread = readRegularFileSync(path)
      if (reread === null) break
      raw = reread
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (!isValidEvent(parsed)) continue
        log.buf.push(parsed)
      } catch {
        // 跳过损坏行
      }
    }
    log.flushed = log.buf.length
    return log
  }
}

/**
 * 消息形状闸 —— 投影与**出网**两侧都会解引用的字段的最低门槛，不是 schema 校验。
 *
 * 从前这里只查「`message` 是个对象」，于是 `{"type":"user/message","message":{}}`
 * 一路活到线上：投影照原样收下它，provider 侧读到 `content` 为 `undefined` 走
 * 「非字符串即 `ContentBlock[]`」那条分支，`.filter` 当场 TypeError（实测）。
 * `content` 数组里的块同理 —— provider 会 `b.type` 逐个读。
 */
export function isValidMessage(m: unknown): boolean {
  if (!m || typeof m !== 'object') return false
  const msg = m as Record<string, unknown>
  if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'system') return false
  const content = msg.content
  if (typeof content === 'string') return true
  return Array.isArray(content) && content.every((b) => !!b && typeof b === 'object')
}

/**
 * 事件结构校验 —— 磁盘→内存的**唯一**入口（`open()`）用它挡掉坏行。
 *
 * 只校验 `deriveMessages` 会解引用的字段：这不是 schema 校验，是「投影不许崩」的
 * 最低门槛。**合法 JSON 不等于合法事件** —— `null`、`{"type":"user/message"}`（无
 * message）、`{"type":"compaction/rewrite"}`（无 messages）都过得了 `JSON.parse`，
 * 却让投影抛 TypeError（rewrite 那条更狠：`out` 直接变 `undefined`，下一条就炸），
 * 而 `/resume` 那条链上没有 try 兜它。坏行来自手写/拼接/半截重排，不是本进程写的。
 *
 * 带 message 的事件还要过 `isValidMessage`：投影只把它 `push` 进数组、自己不碰字段，
 * 所以「投影不许崩」在这里**不够** —— 崩点在下游（provider 分支、UI 的 `msg.role`）。
 *
 * 不校验 `session/start`、`assistant/chunk`、`checker/decision`：投影对它们无分支；
 * 未知类型一律放行（前向兼容 —— 认不出来不等于要销毁它）。
 */
export function isValidEvent(e: unknown): e is SessionEvent {
  if (!e || typeof e !== 'object') return false
  const ev = e as Record<string, unknown>
  if (typeof ev.type !== 'string') return false
  switch (ev.type) {
    case 'user/message':
    case 'assistant/message':
      return isValidMessage(ev.message)
    case 'tool/call':
      return (
        typeof ev.id === 'string' &&
        typeof ev.name === 'string' &&
        !!ev.input &&
        typeof ev.input === 'object'
      )
    case 'tool/result':
      // 只要求 id：`result`（新格式）与 `content`（旧 JSONL）都可缺省，派生侧已兜底
      return typeof ev.id === 'string'
    case 'tool/intent':
      return (
        typeof ev.id === 'string' &&
        typeof ev.name === 'string' &&
        !!ev.input &&
        typeof ev.input === 'object'
      )
    case 'tool/reconcile':
      return typeof ev.id === 'string'
    case 'tool/outcome':
      return (
        typeof ev.id === 'string' && typeof ev.name === 'string' && typeof ev.success === 'boolean'
      )
    case 'context/inject':
      return typeof ev.text === 'string'
    case 'compaction/summary':
      return typeof ev.summary === 'string'
    case 'compaction/rewrite':
      // 快照替换：整份投影由它重建 ⇒ 元素形状与 message 事件同罪
      return Array.isArray(ev.messages) && ev.messages.every(isValidMessage)
    case 'rewind':
      // 同上：回退也是整份投影替换，坏元素同样会让投影崩
      return Array.isArray(ev.messages) && ev.messages.every(isValidMessage)
    case 'usage/snapshot':
      // 折叠侧会读 `usage` 的四个桶：缺了它，读取会崩，而不是少算一轮
      return !!ev.usage && typeof ev.usage === 'object'
    default:
      return true
  }
}

const SUMMARY_PREFIX = '[Earlier conversation summary]:'

export function isCompactionSummary(m: Message): boolean {
  return m.role === 'user' && typeof m.content === 'string' && m.content.startsWith(SUMMARY_PREFIX)
}

function messagesEqual(a: Message, b: Message): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** 断言 messages 是 deriveMessages(log) 的子序列（压缩摘要豁免）。失败即抛错（fail-loud）。
 *  纯工具 + 测试断言；运行时接线见 ContextManager（debug 门控，默认关闭）。 */
export function assertModelVisible(log: SessionEvent[], messages: Message[]): void {
  const derived = deriveMessages(log)
  let di = 0
  for (const m of messages) {
    if (isCompactionSummary(m)) continue
    while (di < derived.length && !messagesEqual(derived[di]!, m)) di++
    if (di >= derived.length) {
      throw new Error(`Model-visible message not logged: ${JSON.stringify(m).slice(0, 200)}`)
    }
    di++
  }
}

// ── 运行时断言门控 ──
let debugAssertModelVisible = false

/** 开启/关闭运行时「model-visible means logged」断言（默认关闭；hot-path 成本）。 */
export function setAssertModelVisibleDebug(enabled: boolean): void {
  debugAssertModelVisible = enabled
}

/** 运行时断言当前是否开启。 */
export function isAssertModelVisibleDebug(): boolean {
  return debugAssertModelVisible
}

/** replay：从日志派生完整消息历史（回归测试可断言其确定性）。 */
export function replayMessages(log: SessionLog): Message[] {
  return deriveMessages(log.events())
}

/** fork：截取日志前 uptoIndex 个事件（half-open，不含 uptoIndex）作为子会话继承的基。 */
export function forkEvents(events: SessionEvent[], uptoIndex: number): SessionEvent[] {
  return events.slice(0, uptoIndex)
}

/** resume：从日志恢复消息历史（与 replay 同源；独立命名便于语义区分）。 */
export function resumeMessages(log: SessionLog): Message[] {
  return deriveMessages(log.events())
}

/** replay：从日志抽取原始 assistant 流块（保 replay 保真）。 */
export function replayChunks(log: SessionLog): string[] {
  return log
    .events()
    .filter(
      (e): e is Extract<SessionEvent, { type: 'assistant/chunk' }> => e.type === 'assistant/chunk',
    )
    .map((e) => e.chunk)
}
