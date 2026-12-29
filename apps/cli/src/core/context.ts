import type {
  ContentBlock,
  Message,
  TextContent,
  ToolResult,
  ToolResultContent,
} from '../shared/index.ts'
import { safeSlice } from '../shared/sanitize'
import {
  mergeSnapshot,
  restoreSnapshots,
  snapshotFromWrite,
  type RestoreReport,
} from './file-checkpoints'
import { snipMessages } from './context-snip'
import { microcompact, shouldMicrocompact, isToolResultUserMessage } from './context-microcompact'
import {
  IMAGE_TOKEN_ESTIMATE,
  estimateMessageTokens,
  estimateStringTokens,
  NoopCacheTracker,
  type CacheTracker,
  type CacheStatus,
} from './context-token'
import {
  SessionLog,
  messageToEvents,
  deriveMessages,
  assertModelVisible,
  isAssertModelVisibleDebug,
  closeInterruptedToolCalls,
} from './session-log'

export type Summarizer = (
  messages: Message[],
  heading: string,
  signal?: AbortSignal,
) => Promise<string>

/**
 * 削一段文本直到估计值落进预算：对半切、逐次复估 —— 与脚本文种无关的收敛法
 * （`estimateMessageTokens` 对 CJK / emoji 的换算和拉丁文不同，按字符数硬算会切多或切少）。
 * 够小就原样返回；削过则**说出削了多少**，悄悄截断会让模型把自己的半条证据当成全文。
 */
function shrinkText(text: string, maxTokens: number): string {
  const estimate = (t: string): number => estimateMessageTokens({ role: 'user', content: t })
  if (estimate(text) <= maxTokens) return text

  let out = text
  for (let guard = 0; guard < 32 && out.length > 0 && estimate(out) > maxTokens; guard++) {
    out = safeSlice(out, Math.floor(out.length / 2))
  }
  return `${out}\n… [truncated to fit the context budget; ${text.length - out.length} characters omitted]`
}

/** 把单条消息里可削的文本削进 `maxTokens`；结构（角色、块类型、`tool_use_id`）一律不动。 */
function truncateToBudget(msg: Message, maxTokens: number): Message {
  if (typeof msg.content === 'string') {
    const text = shrinkText(msg.content, maxTokens)
    return text === msg.content ? msg : { ...msg, content: text }
  }
  if (!Array.isArray(msg.content)) return msg

  const blocks = msg.content.map((b): ContentBlock => {
    if (!b || typeof b !== 'object') return b
    const block = b as unknown as Record<string, unknown>
    if (block.type === 'text' && typeof block.text === 'string') {
      return { ...(b as TextContent), text: shrinkText(block.text, maxTokens) }
    }
    if (block.type === 'tool_result' && typeof block.content === 'string') {
      return { ...(b as ToolResultContent), content: shrinkText(block.content, maxTokens) }
    }
    return b
  })
  return { ...msg, content: blocks }
}

interface ContextConfig {
  maxTokens: number
  compactionThreshold: number // e.g. 0.9 → compact at 90% usage
  contextWindow?: number // model's declared context window (for adaptive thresholds)
}

export interface CompactionStats {
  snipCount: number
  snipMessagesRemoved: number
  microcompactCount: number
  microcompactTokensSaved: number
  lastCompaction: Date | null
}

interface Checkpoint {
  id: number
  messages: Message[]
  /** Files written this turn — restored alongside the messages by `/rewind`. */
  files: import('./file-checkpoints').FileSnapshot[]
  timestamp: Date
  label: string
}

/**
 * 一次 `compact()` 的调度表 —— 「压完再判一次，仍超预算就再压、且压得更狠」。
 *
 * 存在的理由：**触发尺与削减尺不是同一把**。`needsCompaction()` 按 token 判，而一趟压缩
 * 只按条数削，于是**一条超大消息（大文本 / 图片 / 长工具结果）可以同时穿过两把尺** ——
 * 判着要压，压完却仍超预算，此后每一轮都带着超长请求打上游，直到用户手动 `/compact`
 * 或上游报错。只压一趟且从不复查，就是那个缺口。
 *
 * - 第一趟 `{keep: 20, minLength: 30}` 与历史行为**逐字等价**（`minLength` 就是原来那条
 *   `messages.length <= 30` 的 no-op）。
 * - 第二趟的闸取 `keep` 本身而不是 `keep + 10`：第一趟之后只剩 20 条（截断回落）或 21 条
 *   （有 summarizer 时多一条摘要），沿用 `keep + 10 = 20` 会让截断那条路命中 `20 <= 20`
 *   而**永不跑第二趟**，整个改动自我抵消。此时唯一要问的是「还有没有可丢的」。
 * - 表是常量、无 `while` ⇒ 有界，不可能死循环。
 *
 * `recountMessageTokens()` 随每趟一起跑（见 `compactOnce`）—— 它是第二趟那道「仍超预算吗」
 * 的**闸所读的那个数**。放在循环外只算一次，闸读到的就是压缩前的旧值，永远为真 ⇒
 * 第二趟变成无条件跑，「复查」就名存实亡。
 */
const COMPACTION_PASSES: ReadonlyArray<{ keep: number; minLength: number }> = [
  { keep: 20, minLength: 30 },
  { keep: 10, minLength: 10 },
]

export class ContextManager {
  private messages: Message[] = []
  private systemPrompt = ''
  /**
   * 系统提示里的**权限段**是读时派生的，不是组装时烘进 `systemPrompt` 的一份拷贝。
   *
   * 烘进去的那份拷贝会与执行分叉：Shift+Tab 之后闸门与页脚都变了，模型手里还是旧指令
   * —— 往窄切是自纠正的（模型比闸门更保守），**往宽切**则让模型拒绝做它已经被允许做的事。
   * `index.tsx` 把它接到 live `PermissionSystem.getMode()` 上，于是切一次档，下一次请求就变。
   */
  private permissionContextSource: (() => string) | null = null
  /**
   * 系统提示里的 **MCP instructions 段**同样是读时派生的，理由比权限段更硬：
   * MCP server 是**启动后异步连上**的，而提示在 `setSystemPrompt()` 那一刻就建好了。
   * 组装时烘进去的话，本次会话里后连上的 server 永远进不了提示 —— 用户只能重启。
   */
  private mcpInstructionsSource: (() => string) | null = null
  /**
   * 重建整个系统提示的方式，由 `index.tsx` 在装提示的同时登记。
   *
   * 提示是启动那一刻的快照，而其中最大的那一段 —— 指令文件（`CLAUDE.md` /
   * `AGENTS.md` / `USER.md`）—— 在会话中会被改。压缩之后由引擎调一次
   * `refreshSystemPrompt()`，让规则按磁盘现状生效。**重建方式必须与首次组装
   * 同一条路径**，否则刷新会悄悄丢掉启动时拼进去的那些段（技能提醒、记忆召回…）。
   */
  private systemPromptRebuilder: (() => string) | null = null
  /**
   * **消息那部分**的估值，增量累加（提示那部分见 `promptTokens()`，读时派生）。
   *
   * 两份分开是因为它们的变化条件不同：消息只在本类里变（每次 push 顺手加一笔就够了），
   * 而提示里的两段是**读时闭包**、变点不在这条类里（见上面两个 source 的注释）。
   * 把两者混在一个累加器里，闭包那半就必然滞后 —— 这正是本类此前的缺陷。
   */
  private messageTokens = 0
  /**
   * `promptTokens()` 的记忆化。键**就是**那份拼好的提示本身，所以不存在失效问题：
   * 「键没变而值该变」需要的恰恰是「输入没变而输出该变」，不可能发生。
   *
   * 记忆化只是别在每次 `addMessage` 里把同一份四万字符的系统提示重扫一遍
   * （`checkCompression()` 会读估值，它在每条消息上都被调一次）。
   */
  private promptTokensCache: { text: string; tokens: number } | null = null
  private checkpoints: Checkpoint[] = []
  private checkpointCounter = 0
  private summarizer?: Summarizer

  // ── Compression state ──
  private cacheTracker: CacheTracker = new NoopCacheTracker()
  private compactionStats: CompactionStats = {
    snipCount: 0,
    snipMessagesRemoved: 0,
    microcompactCount: 0,
    microcompactTokensSaved: 0,
    lastCompaction: null,
  }
  private compressionPending = false

  constructor(private config: ContextConfig) {
    this.calculateThresholds()
  }

  /** User-chosen hard-compaction threshold; `null` = derive from the window. */
  private compactionThresholdOverride: number | null = null

  private log?: SessionLog

  /**
   * 这份日志是不是**完整历史**（默认是；CLI 的 `--resume` 语义依赖它为真）。
   *
   * `false` 只有一个场景：daemon 的会话日志是**审计增量** —— 历史的真源在 SQLite，
   * 日志只记本进程窗口内发生的事。此时「model-visible means logged」这条不变量
   * **按构造不成立**（回灌的旧消息从来没进过日志），故运行时断言必须跟着关掉，
   * 否则它会在每次 `addMessage` 上抛一条「有消息没被记录」的错，而那不是缺陷。
   *
   * 关掉的是**断言**，不是写通：新事件照常落盘。两者不要混为一谈 ——
   * 断言的价值是「能发现漏记」，而在一个从不记录历史投影的日志上，
   * 它对每一行历史都会报警，于是报警这件事本身失效。
   */
  private logAuthoritative = true

  /** 附加一个 append-only 会话日志；addMessage/seedMessages 将写通镜像到日志。 */
  setLog(log?: SessionLog, opts?: { authoritative?: boolean }): void {
    this.log = log
    this.logAuthoritative = opts?.authoritative ?? true
  }

  getLog(): SessionLog | undefined {
    return this.log
  }

  /** 从已持久化的日志恢复：设 log 为源，messages 为投影（不重复写通）。 */
  restoreLog(log: SessionLog): void {
    this.log = log
    // 恢复出来的这份**就是完整历史**（`messages` 正是由它派生的），故断言重新生效。
    this.logAuthoritative = true
    // 盘上那份历史可能以一条**没有结果**的调用收尾（写盘写到一半被打断，末尾那行半截
    // 结果被 `open()` 静默丢掉 —— 引擎自己的日志顺序到不了这个形状，见下面那个函数的
    // 注释）。挂着 `tool_calls` 却没有结果回应的请求会被 provider 整条拒收，用户看到的
    // 是「恢复之后第一句话就报协议错」。恢复的这一刻把它补**进日志**（不是补进投影，
    // 否则「模型看得见的必须已记录」这条不变量当场破），见 `closeInterruptedToolCalls`。
    closeInterruptedToolCalls(log)
    this.messages = deriveMessages(log.events())
    this.recountMessageTokens()
  }

  /**
   * Calculate adaptive compaction thresholds based on the model's context window.
   *
   * compaction:  200K→0.75(→clamped 0.90), 500K→0.90, 1M→0.95
   * microcompact: 200K→0.70(→clamped 0.70), 500K→0.80, 1M→0.85
   */
  calculateThresholds(): void {
    // An explicit user override wins over the window formula — including on
    // model switches, which re-enter here through `updateMaxTokens()`. It must
    // be applied before the `!w` early return: a session with adaptive
    // thresholds off still has a context window value of undefined.
    if (this.compactionThresholdOverride !== null) {
      this.config.compactionThreshold = this.compactionThresholdOverride
      return
    }

    const w = this.config.contextWindow
    if (!w) return

    // compaction: window越大越晚compact，floor at 0.90
    this.config.compactionThreshold = Math.max(0.9, 1 - 50000 / w)

    // microcompact threshold is computed inline in checkCompression()
    // using this.config.contextWindow directly
  }

  getCompactionThreshold(): number {
    return this.config.compactionThreshold
  }

  /**
   * Set (or clear, with `null`) a user-chosen hard-compaction threshold.
   * Microcompaction keeps its own earlier window-derived schedule.
   */
  setCompactionThresholdOverride(threshold: number | null): void {
    this.compactionThresholdOverride = threshold
    this.calculateThresholds()
  }

  /** Dynamically update the max token limit (e.g., when switching models). */
  updateMaxTokens(maxTokens: number, contextWindow?: number): void {
    this.config.maxTokens = maxTokens
    if (contextWindow) {
      this.config.contextWindow = contextWindow
    }
    this.calculateThresholds()
  }

  getMaxTokens(): number {
    return this.config.maxTokens
  }

  /** Current context-window value (undefined until the model declares one). */
  getContextWindow(): number | undefined {
    return this.config.contextWindow
  }

  /**
   * Would the current estimate exceed a candidate model's compaction budget?
   * Uses the same threshold rule `calculateThresholds()` applies, including an
   * explicit `/autocompact` override. Read-only: callers decide what to do.
   */
  wouldExceedForWindow(maxTokens: number, contextWindow?: number): boolean {
    const threshold =
      this.compactionThresholdOverride !== null
        ? this.compactionThresholdOverride
        : contextWindow
          ? Math.max(0.9, 1 - 50000 / contextWindow)
          : this.config.compactionThreshold
    return this.getEstimatedTokens() > maxTokens * threshold
  }

  /**
   * Restore the pre-switch token limits exactly (including an undefined window).
   * Used when a pre-switch compaction attempt is aborted or fails.
   */
  restoreTokenLimits(maxTokens: number, contextWindow: number | undefined): void {
    this.config.maxTokens = maxTokens
    this.config.contextWindow = contextWindow
    this.calculateThresholds()
  }

  /** Set an optional LLM summarizer for intelligent compaction. */
  setSummarizer(fn: Summarizer): void {
    this.summarizer = fn
  }

  setSystemPrompt(prompt: string): void {
    this.systemPrompt = prompt
    // 这里**故意什么都不算**。提示那部分由 `promptTokens()` 读时派生，消息那部分由
    // `messageTokens` 自己带着 —— 所以「设提示」这件事对估值**没有可出错的空间**。
    //
    // 从前这里要重算一次，且必须记得「重算要含消息」：`--resume` 路径
    // （`index.tsx:584-585`）先 `restoreLog()` 得出含消息的估值、紧接着设提示，只按
    // 提示重算就会把它覆盖成偏低值。那是个**要靠注释守住的契约**；现在它不可能被违反
    // —— 没有任何一条路径能在这里把消息那半丢掉。
  }

  /**
   * 接线点（`index.tsx`）：把权限段接到 live `PermissionSystem.getMode()` 上。
   *
   * 传 `null` 撤销。**不接**时系统提示里没有权限段（这里是唯一的施加点，故
   * `test/integrity/permission-status-parity.test.ts` 从源码侧断这一行在场）。
   */
  setPermissionContextSource(fn: (() => string) | null): void {
    this.permissionContextSource = fn
  }

  /**
   * 接线点（`index.tsx`）：把已连 MCP server 自带的 `instructions` 接到提示上。
   *
   * 传 `null` 撤销。空串（无 server / 都没写 instructions）不产生空段。
   */
  setMcpInstructionsSource(fn: (() => string) | null): void {
    this.mcpInstructionsSource = fn
  }

  /**
   * 接线点（`index.tsx`）：重建系统提示的方式。
   *
   * 传 `null` 撤销。**不接**时 `refreshSystemPrompt()` 是空操作 —— daemon 等路径
   * 从不设置系统提示，凭空造一份出来会改变它们每个请求的形状。
   */
  setSystemPromptRebuilder(fn: (() => string) | null): void {
    this.systemPromptRebuilder = fn
  }

  /**
   * 用登记好的重建器重刷系统提示。返回是否真的重刷了。
   *
   * 调用点是压缩之后（`Engine.compactWithHooks`）：对话刚被换成摘要，而指令文件
   * 那一段还是启动那一刻的拷贝。重建器在里面先回读磁盘（`InstructionsLoader.refresh`），
   * 所以这里拿到的是当前磁盘上的规则。
   */
  refreshSystemPrompt(): boolean {
    if (!this.systemPromptRebuilder) return false
    this.systemPrompt = this.systemPromptRebuilder()
    return true
  }

  /**
   * 存储的提示 + 读时派生的段（权限 / MCP instructions）。
   *
   * 段尾追加（而非插回原来的中段位置）是刻意的：只切档、只连一个新 server 时
   * **前缀保持不变**，提供方的 prefix cache 仍能命中到这些段之前的部分。
   */
  private composedSystemPrompt(): string {
    const blocks = [
      this.permissionContextSource?.() ?? '',
      this.mcpInstructionsSource?.() ?? '',
    ].filter((b) => b !== '')
    return blocks.length > 0
      ? [this.systemPrompt, ...blocks].join('\n\n---\n\n')
      : this.systemPrompt
  }

  getSystemPrompt(): string {
    return this.composedSystemPrompt()
  }

  /**
   * JSON-based message estimate. Keeps the pre-image numbers for text-only
   * messages (other code's thresholds were tuned against them), while image
   * payloads count as {@link IMAGE_TOKEN_ESTIMATE} each instead of their
   * base64 — a single screenshot would otherwise read as ~250k tokens and
   * compact the conversation on the spot.
   */
  private estimateMessageTokens(msg: Message): number {
    if (typeof msg.content === 'string') return this.estimateTokens(msg.content)
    let images = 0
    const stripped = msg.content.map((block) => {
      if (block.type === 'image_url') {
        images++
        return { ...block, image_url: { url: '' } }
      }
      if (block.type === 'tool_result' && block.images && block.images.length > 0) {
        images += block.images.length
        return { ...block, images: [] }
      }
      return block
    })
    return this.estimateTokens(JSON.stringify(stripped)) + images * IMAGE_TOKEN_ESTIMATE
  }

  addMessage(msg: Message): void {
    this.messages.push(msg)
    this.messageTokens += this.estimateMessageTokens(msg)

    if (this.log) {
      for (const e of messageToEvents(msg, Date.now())) this.log.append(e)
    }

    if (this.log && this.logAuthoritative && isAssertModelVisibleDebug()) {
      assertModelVisible(this.log.events(), this.messages)
    }

    // Auto-trigger compression checks (fire-and-forget, don't await)
    this.checkCompression()
  }

  /**
   * 注入一段**模型可见的上下文**（规则块 / compact 前后的 hook 提示 / stop hook 交回的话 /
   * 后台 agent 的来件）。
   *
   * 为什么不复用 addMessage：那会把注入记成 `user/message`，在日志里与**用户真说过的话**
   * 完全同形 —— 事后翻 session log 分不出哪一句是用户敲的、哪一句是我们塞进去的。记成
   * `context/inject`（带 `source`）就带得出来源；而 `deriveMessages` 仍把它还原成同一个
   * user 消息，所以**投影逐字节不变**，「model-visible means logged」照样成立。
   */
  injectContext(source: string, text: string): void {
    this.messages.push({ role: 'user', content: text })
    this.messageTokens += this.estimateTokens(text)

    if (this.log) {
      this.log.append({ type: 'context/inject', at: Date.now(), source, text })
    }

    if (this.log && this.logAuthoritative && isAssertModelVisibleDebug()) {
      assertModelVisible(this.log.events(), this.messages)
    }

    this.checkCompression()
  }

  /** 记录工具执行结果（全量 ToolResult 含 success/error）到日志，并写投影消息（不重复走 messageToEvents 拆分）。 */
  addToolResult(toolUseId: string, result: ToolResult): void {
    const content = result.success ? result.content : result.error || result.content
    const msg: Message = {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: toolUseId,
          content,
          // 没有图片时不写该键 —— 文本结果的字节形状与加图片通道前逐字相同
          ...(result.images && result.images.length > 0 ? { images: result.images } : {}),
          // 成功不写该键 —— 与 session-log.deriveMessages 的展平式对称（保字节级互逆）
          ...(result.success ? {} : { is_error: true }),
          ...(!result.success && result.errorCode ? { errorCode: result.errorCode } : {}),
        },
      ],
    }
    this.messages.push(msg)
    this.messageTokens += this.estimateMessageTokens(msg)
    if (this.log) this.log.append({ type: 'tool/result', at: Date.now(), id: toolUseId, result })
    this.checkCompression()
  }

  /** 记录原始 assistant 流块（保 replay 保真）；不写入投影 messages。 */
  recordChunk(chunk: string): void {
    if (this.log) this.log.append({ type: 'assistant/chunk', at: Date.now(), chunk })
  }

  /**
   * Seed a batch of pre-existing messages (e.g., an inherited parent
   * conversation). Unlike addMessage, this does not trigger compaction so the
   * byte-identical prefix is preserved for prompt-cache hits.
   */
  seedMessages(messages: Message[]): void {
    if (messages.length === 0) return
    this.messages.push(...messages)
    if (this.log) {
      for (const m of messages) for (const e of messageToEvents(m, Date.now())) this.log.append(e)
    }
    this.recountMessageTokens()

    if (this.log && this.logAuthoritative && isAssertModelVisibleDebug()) {
      assertModelVisible(this.log.events(), this.messages)
    }
  }

  getMessages(): Message[] {
    return [...this.messages]
  }

  needsCompaction(): boolean {
    return this.getEstimatedTokens() > this.config.maxTokens * this.config.compactionThreshold
  }

  async compact(
    heading: string,
    signal?: AbortSignal,
  ): Promise<{ before: number; after: number; stillOverBudget: boolean }> {
    const beforeTokens = this.getEstimatedTokens()

    for (let i = 0; i < COMPACTION_PASSES.length; i++) {
      const pass = COMPACTION_PASSES[i]!
      // 第一趟无条件跑（手动 `/compact` 即使未超预算也必须动）；之后**只**在复查
      // 仍超预算时继续 —— 这一句就是「压完再判一次」。
      if (i > 0 && !this.needsCompaction()) break
      if (this.messages.length <= pass.minLength) continue
      await this.compactOnce(heading, pass.keep, signal)
    }

    // 终端一趟：尺是**预算**，不是条数。
    //
    // 上面两趟都按条数削，而触发尺按 token —— 一段十来条消息、里头几个几十万字符的
    // 工具结果 / 长文档的会话，两趟的 `minLength` 闸都会 `continue`，一次也不压。
    // 于是 `needsCompaction()` 恒真、每轮都重试同一个空操作，直到上游拒收。
    // 这里按预算从尾部往前留，留不下的**数清楚**再丢掉，并把这件事写进上下文。
    if (this.needsCompaction()) this.enforceBudget()

    // `stillOverBudget` is what lets the caller say so. Compaction can run to its
    // last, most aggressive pass and still be over: the prompt half (system
    // prompt, permissions, MCP instructions) is not ours to shrink, and a single
    // enormous message can exceed everything left. Silence here is how a session
    // keeps sending a request the provider will reject, turn after turn.
    return {
      before: beforeTokens,
      after: this.getEstimatedTokens(),
      stillOverBudget: this.needsCompaction(),
    }
  }

  /**
   * 把消息列表削到预算之内，且**只**在按条数的两趟都够不着时才会走到这里。
   *
   * 两点都是判据本身：
   * - **从尾部往前留**，因为最新的一轮才是模型接下来要接着做的；
   * - 丢弃要留痕。`compactOnce` 的两条路都靠一句话交代「前面被压过」，而这里丢掉的
   *   东西没经摘要器，模型若不被告知，会把自己没见过的早期决定当成从未发生过。
   */
  private enforceBudget(): void {
    // 消息那半能用的额度 = 总预算 − 提示那半。提示段（系统提示、权限段、MCP
    // instructions）不归这里管：它们本来就每轮重派生，而按整份总额度削消息的话，
    // 一段很长的系统提示会让这里把好好的对话截碎，且**削完照样超**。
    const target = Math.max(
      1,
      this.config.maxTokens * this.config.compactionThreshold - this.promptTokens(),
    )
    const est = (m: Message): number => this.estimateTokensForMessages([m])

    let cut = this.messages.length
    let used = 0
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const t = est(this.messages[i]!)
      // 最后一条无条件留下：全丢光就没有可回复的上下文了。
      if (cut < this.messages.length && used + t > target) break
      cut = i
      used += t
    }

    // 幸存窗口不能以一条 `tool_result` 开头 —— 它的 `tool_use` 落在被丢的那半里，
    // 上游会拒收「没有对应调用的结果」。往前多带一条，代价是多一点预算。
    while (cut > 0 && isToolResultUserMessage(this.messages[cut]!)) {
      cut--
      used += est(this.messages[cut]!)
    }

    const dropped = this.messages.slice(0, cut)
    let kept = this.messages.slice(cut)

    const omittedNotice = (n: number): Message => ({
      role: 'user',
      content:
        `[${n} earlier message${n === 1 ? '' : 's'} omitted — the context budget ` +
        `could not hold them. They were not summarized; ask before assuming what ` +
        `they said.]`,
    })

    // 幸存的那半自己就超预算（单条巨型结果 / 整篇文档）⇒ 没有可再丢的，只能截内容。
    //
    // 判据必须是**量出来的**「这份超没超」，不能是 `dropped.length === 0`：
    // 只要有**一条**前面的消息被丢掉，那个条件就为假，而超额的恰恰可以是最后那条
    // （丢弃循环对最后一条无条件保留）—— 于是「削完还超」，下一轮再进这里做同一个
    // 空操作。通知自己也要占预算，所以按去掉通知后的额度分。
    // 每条分到的是它自己那份，不是整份额度 —— 否则几条各占三分之一的消息谁也没超，
    // 削完还是超。
    const noticeTokens = dropped.length > 0 ? est(omittedNotice(dropped.length)) : 0
    const bodyTarget = Math.max(1, target - noticeTokens)
    if (kept.length > 0 && this.estimateTokensForMessages(kept) > bodyTarget) {
      const perMessage = Math.max(1, Math.floor(bodyTarget / kept.length))
      kept = kept.map((m) => truncateToBudget(m, perMessage))
    }

    // 通知自己也占预算，所以头部再补削，直到**含通知**的整份落进预算。少了这一步，
    // 「刚好削到线内」的会话会因多出这一条而重新超线 —— 下一轮再削一次，逐轮掉消息。
    // 顺带保住配对：若补削后的第一条是 `tool_result`，它的调用已在被丢的那半里，
    // 一起丢，别留一个没有调用的结果给上游。
    while (kept.length > 1) {
      const withNotice = [omittedNotice(dropped.length), ...kept]
      if (this.estimateTokensForMessages(withNotice) <= target) break
      dropped.push(kept[0]!)
      kept = kept.slice(1)
      while (kept.length > 1 && isToolResultUserMessage(kept[0]!)) {
        dropped.push(kept[0]!)
        kept = kept.slice(1)
      }
    }

    const notice: Message | null = dropped.length > 0 ? omittedNotice(dropped.length) : null
    const next = notice ? [notice, ...kept] : kept

    if (this.log) {
      this.log.append({ type: 'compaction/rewrite', at: Date.now(), messages: next })
      this.messages = deriveMessages(this.log.events())
    } else {
      this.messages = next
    }

    this.recountMessageTokens()
  }

  /**
   * 压缩一趟：把消息削到最近 `keep` 条。
   *
   * body（除 `keep` 外）逐行取自旧 `compact()`，两种分支原样保留：LLM 摘要（失败回落截断）
   * 与纯截断。`recountMessageTokens()` 留在**这里**而不是调用方 —— 下一趟的闸要读它。
   */
  private async compactOnce(heading: string, keep: number, signal?: AbortSignal): Promise<void> {
    const toDrop = this.messages.slice(0, -keep)

    if (this.summarizer && toDrop.length >= 4) {
      // LLM-based summarization of truncated messages
      try {
        const summary = await this.summarizer(toDrop, heading, signal)
        // 摘要**替换**了这些东西，而不是它们被逐字保留：摘要器只读到每条前 2000 字符
        // （见 `Engine.setupContextSummarizer`），写得再详细也回不到原文。把量说在
        // 摘要后面，读的人才知道自己手里是一份缩写，不是完整历史 —— 前缀
        // `[Earlier conversation summary]:` 是 `session-log` 的投影标记，不能改。
        const annotated =
          `${summary}\n\n(${toDrop.length} earlier message` +
          `${toDrop.length === 1 ? '' : 's'} condensed into this summary.)`
        const summaryMsg: Message = {
          role: 'user',
          content: `[Earlier conversation summary]: ${annotated}`,
        }
        this.messages = [summaryMsg, ...this.messages.slice(-keep)]
        if (this.log) {
          const derivedCount = deriveMessages(this.log.events()).length
          const replacedCount = Math.max(0, derivedCount - keep)
          // 记 `annotated` 而不是裸 `summary`：日志是消息投影的唯一真源，
          // 两条路径拼出的字节必须一致（见 session-log 的 SUMMARY_PREFIX）。
          this.log.append({
            type: 'compaction/summary',
            at: Date.now(),
            summary: annotated,
            replacedCount,
          })
        }
      } catch {
        // Fall back to truncation on summarizer failure
        const kept = this.messages.slice(-keep)
        if (this.log) {
          this.log.append({ type: 'compaction/rewrite', at: Date.now(), messages: kept })
          this.messages = deriveMessages(this.log.events())
        } else {
          this.messages = kept
        }
      }
    } else {
      // Simple truncation fallback
      const kept = this.messages.slice(-keep)
      if (this.log) {
        this.log.append({ type: 'compaction/rewrite', at: Date.now(), messages: kept })
        this.messages = deriveMessages(this.log.events())
      } else {
        this.messages = kept
      }
    }

    // Re-estimate the message half (the prompt half is derived on read).
    this.recountMessageTokens()
  }

  /**
   * 当前会话的估算 token 数 = **消息那半（累加）+ 提示那半（读时派生）**。
   *
   * 提示那半必须在读数这一刻才拼：`systemPrompt`、权限段、MCP instructions 段三者任一
   * 变了都该反映出来，而其中两段的变点在调用方（见字段注释）—— 派生就没有变点要枚举。
   */
  getEstimatedTokens(): number {
    return this.messageTokens + this.promptTokens()
  }

  clear(): void {
    this.messages = []
    this.checkpoints = []
    this.checkpointCounter = 0
    this.messageTokens = 0
  }

  getMessageCount(): number {
    return this.messages.length
  }

  /**
   * Replace all messages atomically, bypassing the session log.
   * Kept as a drift seam for the session-log invariant tests (the
   * "model-visible means logged" assertion) — no production caller.
   * Preserves system prompt. Does NOT trigger compaction checks.
   */
  replaceMessages(messages: Message[]): void {
    this.messages = messages
    // Re-estimate the message half (the prompt half is derived on read).
    this.recountMessageTokens()
  }

  // ── Checkpoint / Rewind ──

  saveCheckpoint(label = 'auto'): number {
    this.checkpointCounter++
    const checkpoint: Checkpoint = {
      id: this.checkpointCounter,
      messages: structuredClone(this.messages),
      files: [],
      timestamp: new Date(),
      label,
    }
    this.checkpoints.push(checkpoint)
    // Keep only last 10 checkpoints
    if (this.checkpoints.length > 10) {
      this.checkpoints = this.checkpoints.slice(-10)
    }
    return checkpoint.id
  }

  /**
   * Record a file's pre-write content against the current checkpoint.
   *
   * Called by `Write` / `Edit` through the engine's `onFileSnapshot` hook. The
   * first write of a turn wins for `before`; later writes only refresh the
   * after-hash, so `/rewind` goes back to how the file looked when the prompt
   * arrived. No checkpoint (a tool run outside a turn) → no-op, not an error.
   */
  recordFileWrite(path: string, before: string | null, after: string, note?: string): void {
    const checkpoint = this.checkpoints.at(-1)
    if (!checkpoint) return
    mergeSnapshot(checkpoint.files, snapshotFromWrite(path, before, after, note))
  }

  restoreCheckpoint(checkpointId?: number): {
    restored: boolean
    messageCount: number
    label: string
    files: RestoreReport
  } {
    // If no id given, restore the most recent checkpoint
    const target = checkpointId
      ? this.checkpoints.find((cp) => cp.id === checkpointId)
      : this.checkpoints.at(-1)

    if (!target) {
      return {
        restored: false,
        messageCount: this.messages.length,
        label: '',
        files: { restored: [], skipped: [] },
      }
    }

    // Files first: if a write fails, the messages still describe a state the
    // user can inspect, and the report names what was left behind.
    const files = restoreSnapshots(target.files)
    this.messages = structuredClone(target.messages)
    // 估值从**刚恢复出来的这份消息**重算，而不是从快照里存的一个数还原：存下来的数
    // 是「同一件事的第二份拷贝」，它会与消息各自漂移，而消息本身就是唯一真源。
    this.recountMessageTokens()
    // 回退改写的是**投影的整份内容**，所以它必须落成事件：日志是 `--resume` / `/resume`
    // 重建历史的唯一来源，不记这一次改写，被回退掉的那一轮会在下次恢复时原样回来。
    // 走与 `addMessage` 同一条写通路径（先入日志、再断言）—— 断言因此也从「前缀匹配」
    // 变成「逐条相等」，回退不再是断言的一个盲区。
    // 传快照副本：`append` 只按引用入 buf，序列化推迟到 `save()`，共用同一个数组会让
    // 之后对 `this.messages` 的原地修改回写进已入队的事件里。
    if (this.log) {
      this.log.append({ type: 'rewind', at: Date.now(), messages: structuredClone(this.messages) })
      if (this.logAuthoritative && isAssertModelVisibleDebug()) {
        assertModelVisible(this.log.events(), this.messages)
      }
    }
    return { restored: true, messageCount: this.messages.length, label: target.label, files }
  }

  getCheckpoints(): Array<{ id: number; messageCount: number; timestamp: Date; label: string }> {
    return this.checkpoints.map((cp) => ({
      id: cp.id,
      messageCount: cp.messages.length,
      timestamp: cp.timestamp,
      label: cp.label,
    }))
  }

  getLastCheckpointId(): number | undefined {
    return this.checkpoints.at(-1)?.id
  }

  // ── Cache tracker integration ──

  /** Register a cache tracker for cache-aware microcompaction decisions. */
  setCacheTracker(tracker: CacheTracker): void {
    this.cacheTracker = tracker
  }

  /** Mark a set of messages as cached by the provider (called after a request). */
  markCached(messages: Message[]): void {
    this.cacheTracker.markCached?.(messages)
  }

  /** Get a snapshot of the provider prompt-cache state. */
  getCacheStatus(): CacheStatus {
    return this.cacheTracker.getStatus()
  }

  // ── Compression stats ──

  /** Return a copy of the current compaction statistics. */
  getCompactionStats(): CompactionStats {
    return { ...this.compactionStats }
  }

  // ── Private compression helpers ──

  /**
   * Check estimated token usage and auto-trigger compression.
   *
   * - At 70%: run microcompact (fire-and-forget)
   * - At 85%: the existing needsCompaction() serves as a compact hint
   */
  private checkCompression(): void {
    if (this.compressionPending) return

    const usage = this.getEstimatedTokens() / this.config.maxTokens

    if (usage > this.microcompactThreshold()) {
      this.compressionPending = true
      // Schedule microcompact asynchronously (fire-and-forget)
      void Promise.resolve().then(() => {
        this.runMicrocompact()
        this.compressionPending = false
      })
    }
  }

  /** Adaptive microcompact threshold: 200K→0.70, 500K→0.80, 1M→0.85 */
  private microcompactThreshold(): number {
    return this.config.contextWindow ? Math.max(0.7, 1 - 150000 / this.config.contextWindow) : 0.7
  }

  /** Run snip + microcompact inline and update stats. */
  private runMicrocompact(): void {
    const { messages: snipped, removed } = snipMessages(this.messages)

    if (removed > 0) {
      this.compactionStats.snipCount++
      this.compactionStats.snipMessagesRemoved += removed
    }

    // Microcompact: compress tool_results not needed for recent context.
    // 先问 `shouldMicrocompact` —— 它比的是「省下的」与「因缓存失效赔掉的」：压掉一条消息会让
    // 它**之后**的整段前缀缓存失效，赔的常常比省的多。不闸这一道的话，这次压在有缓存时纯属白跑
    // （实测：带 PrefixCacheTracker 时 `microcompact` 的 tokensSaved 恒为 0 —— 它能碰的只有最新
    // 那条，而那条被下面这个 keepRecent 护着）。**只闸这一步**：上面的 snip 是另一层（零成本裁剪
    // 空 tool_result），与缓存经济无关，照跑。
    const keepRecent = 3
    const worthCompacting = shouldMicrocompact(snipped, this.cacheTracker)
    const { messages: compacted, tokensSaved } = worthCompacting
      ? microcompact(snipped, this.cacheTracker, { keepRecent })
      : { messages: snipped, tokensSaved: 0 }

    if (tokensSaved > 0) {
      this.compactionStats.microcompactCount++
      this.compactionStats.microcompactTokensSaved += tokensSaved
      this.compactionStats.lastCompaction = new Date()
    }

    // 仅当内容真变时写日志并重建投影（model-visible means logged 不变量）。
    // 用 deriveMessages(log) 而非直接赋值 compacted，避免与日志事件共享 messages 引用被 addMessage.push 污染。
    if (this.log && (removed > 0 || tokensSaved > 0)) {
      this.log.append({ type: 'compaction/rewrite', at: Date.now(), messages: compacted })
      this.messages = deriveMessages(this.log.events())
    } else {
      this.messages = compacted
    }
    this.recountMessageTokens()
  }

  /** 从当前消息**重算消息那半**的估值（提示那半不在这里 —— 它是读时派生的）。 */
  private recountMessageTokens(): void {
    this.messageTokens = this.estimateTokensForMessages(this.messages)
  }

  /**
   * 任意消息列表的 token 估值，用的就是 `recountMessageTokens` 那套逐条估计器 ——
   * 纯函数、不碰实例状态。
   *
   * 存在的理由：`ContextManager` 之外的调用方（子代理循环的 `autoCompactWindow`
   * 收缩）要**按 manager 自己会报的那个数**设闸，而不是另养一份会漂移的估计。
   */
  estimateTokensForMessages(messages: Message[]): number {
    let total = 0
    for (const msg of messages) {
      total += this.estimateMessageTokens(msg)
    }
    return total
  }

  /** 提示那半的估值 —— 每次读数现拼现算，见 `getEstimatedTokens()`。 */
  private promptTokens(): number {
    const text = this.composedSystemPrompt()
    const cached = this.promptTokensCache
    if (cached && cached.text === text) return cached.tokens

    const tokens = this.estimateTokens(text)
    this.promptTokensCache = { text, tokens }
    return tokens
  }

  /**
   * Estimate token count for a text string.
   *
   * Delegates to `estimateStringTokens` — the same function the message counter
   * uses. Two copies of the formula are two chances for the budget and the
   * compaction trigger to disagree about the same text.
   */
  private estimateTokens(text: string): number {
    return estimateStringTokens(text)
  }
}
