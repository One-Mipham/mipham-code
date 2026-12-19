// apps/cli/src/daemon/session-worker.ts — Phase 2 Core: Headless Prompt Processing
//
// SessionWorker wraps a QueryEngine and provides headless prompt processing
// with WebSocket streaming to attached clients. It is the central bridge
// between the HTTP/WS server and the AI query engine.
//
// Architecture:
//   SessionWorker
//     owns QueryEngine (AI processing — async generator)
//     owns DaemonDatabase reference (persistence — SQLite)
//     owns DaemonSession record (session metadata)
//     tracks WebSocket clients (real-time streaming to N viewers)
//
// Lifecycle:
//   1. Created when a session becomes active (on first attach or first prompt)
//   2. processPrompt() streams engine output to all WS clients
//   3. interrupt() aborts in-progress generation
//   4. getSessionState() serves attaching clients with full context
//   5. saveToDatabase() persists full conversation on close/checkpoint

import type { ServerWebSocket } from 'bun'
import type { QueryEngine } from '../core/engine'
import type { DaemonDatabase } from './database'
import type { DaemonSession, MessageRecord } from './types'
import type { PermissionMode, StreamChunk } from '../shared/types'
import { logger } from './logger'
import type {
  ClientInterruptMessage,
  ServerMessage,
  ServerTextMessage,
  ServerToolUseMessage,
  ServerToolResultMessage,
  ServerUsageMessage,
  ServerTaskNotificationMessage,
  ServerDoneMessage,
  ServerErrorMessage,
  ServerSessionStateMessage,
  ServerStatsMessage,
} from './attach-protocol'

// ── Session State Snapshot ────────────────────────────────────────────────

export interface SessionStateSnapshot {
  sessionId: string
  name: string
  provider: string
  model: string
  turnCount: number
  status: string
  /** Last N messages for context restoration on attach. */
  messages: MessageRecord[]
  /** 本会话闸门当前生效的档位 —— attach 的客户端据此初始化页脚。 */
  permissionMode: PermissionMode
}

// ── Prompt-processing outcome ─────────────────────────────────────────────

/**
 * Result of a `processPrompt` call.
 *
 * `busy` is *reported*, not swallowed. A second message arriving mid-turn used to
 * fall out of the concurrency guard — which only broadcasts to WS viewers — and
 * then be answered by the caller with `getLastAssistantContent()`, i.e. the
 * *previous* turn's reply. The user got an answer to a question they had not
 * asked. Naming the refusal lets the channel say "still working" instead.
 */
export type ProcessPromptResult = { ok: true } | { ok: false; reason: 'busy' }

// ── SessionWorker ─────────────────────────────────────────────────────────

export class SessionWorker {
  private engine: QueryEngine
  private db: DaemonDatabase
  private session: DaemonSession
  private clients: Set<ServerWebSocket<unknown>> = new Set()
  private currentController: AbortController | null = null
  private processing = false

  /**
   * The latest scheduled wakeup that could not run yet (a turn was in flight).
   * Keep-latest, matching the engine's own queue: a second wakeup replaces the
   * first rather than piling up.
   */
  private pendingWakePrompt: string | null = null
  /** Durable cron prompts routed here while a turn is in flight — FIFO. */
  private pendingCronPrompts: string[] = []

  constructor(engine: QueryEngine, db: DaemonDatabase, session: DaemonSession) {
    this.engine = engine
    this.db = db
    this.session = session

    // The daemon has no UI to drain the engine's wakeup queue: the TUI subscribes
    // in `app.tsx`, but here the worker *is* the loop driver. Without this, a
    // `ScheduleWakeup` timer fired, enqueued its prompt, and nothing ever ran it.
    // Guarded: test engines implement only the surface a test needs.
    const wakeupEngine = this.engine as QueryEngine & {
      setOnWakeupEnqueued?: (cb: (() => void) | null) => void
    }
    wakeupEngine.setOnWakeupEnqueued?.(() => this.pumpWakeups())
  }

  /**
   * Hand a scheduled wakeup to this worker.
   *
   * Called by the daemon's session wakeup handler (the one that survives engine
   * eviction), so it must work whether or not a turn is currently running: the
   * prompt is kept and the turn's end drains it — rejecting it as `busy` would
   * drop the only copy.
   */
  requestWake(prompt: string): void {
    this.pendingWakePrompt = prompt
    this.pumpWakeups()
  }

  /**
   * Hand a due durable cron prompt to this worker. Queued FIFO so every due
   * occurrence runs even if one arrives while a turn is in flight.
   */
  requestCron(prompt: string): void {
    this.pendingCronPrompts.push(prompt)
    this.pumpWakeups()
  }

  /**
   * Run the next pending wakeup / cron prompt if the worker is idle.
   *
   * Four sources, drained one at a time: a wakeup handed straight to the worker
   * (`requestWake`, used after an engine was evicted), a wakeup the engine queued
   * (`ScheduleWakeup`), a durable cron prompt routed to this worker (`requestCron`),
   * or one the engine queued itself. Only the selected source is dequeued — pulling
   * both up front would drop whichever queue lost the race. A running turn returns
   * early; `processPrompt` calls this again when it finishes.
   */
  private pumpWakeups(): void {
    if (this.processing) return
    const engine = this.engine as QueryEngine & {
      hasPendingWakeup?: () => boolean
      dequeueWakeup?: () => { prompt: string } | null
      hasPendingCron?: () => boolean
      dequeueCronPrompt?: () => string | null
    }
    let prompt: string | null = null
    if (this.pendingWakePrompt !== null) {
      prompt = this.pendingWakePrompt
      this.pendingWakePrompt = null
    } else if (typeof engine.hasPendingWakeup === 'function' && engine.hasPendingWakeup()) {
      prompt = engine.dequeueWakeup?.()?.prompt ?? null
    } else if (this.pendingCronPrompts.length > 0) {
      prompt = this.pendingCronPrompts.shift() ?? null
    } else if (typeof engine.hasPendingCron === 'function' && engine.hasPendingCron()) {
      prompt = engine.dequeueCronPrompt?.() ?? null
    }
    if (prompt === null) return

    void this.processPrompt(prompt).catch((err: unknown) => {
      logger.error('error processing wakeup prompt', { sessionId: this.session.id, error: err })
    })
  }

  // ── Client Management ──────────────────────────────────────────────────

  /**
   * Add a WebSocket client to this session's broadcast set.
   * Sends a session_state snapshot to the newly attached client immediately.
   */
  addClient(ws: ServerWebSocket<unknown>): void {
    this.clients.add(ws)
    this.sendState(ws)
    this.sendStats(ws)
  }

  /** Remove a WebSocket client from this session's broadcast set. */
  removeClient(ws: ServerWebSocket<unknown>): void {
    this.clients.delete(ws)
  }

  /** Number of currently attached WebSocket clients. */
  getClientCount(): number {
    return this.clients.size
  }

  /** Whether a prompt is currently being processed. */
  isProcessing(): boolean {
    return this.processing
  }

  // ── Prompt Processing ──────────────────────────────────────────────────

  /**
   * Process a user prompt through the QueryEngine, streaming results to all
   * attached WebSocket clients and persisting messages to the database.
   *
   * Flow:
   *   1. Guard: reject if already processing
   *   2. Save user message to DB
   *   3. Call engine.process(prompt, signal) — async generator
   *   4. Map each StreamChunk → ServerMessage and broadcast to all clients
   *   5. On natural completion: save assistant content to DB, increment turn,
   *      broadcast `done`
   *   6. On error: broadcast `error` to clients, still increment turn
   *   7. On interrupt: save partial content, broadcast `done` with stop_reason
   *      'interrupted'
   */
  async processPrompt(prompt: string): Promise<ProcessPromptResult> {
    if (this.processing) {
      this.broadcast(this.errorMessage('A prompt is already being processed'))
      return { ok: false, reason: 'busy' }
    }

    this.processing = true
    this.currentController = new AbortController()
    const signal = this.currentController.signal

    // Step 1: Persist the user message immediately
    this.db.saveMessage(this.session.id, 'user', JSON.stringify({ role: 'user', content: prompt }))

    // Step 2-3: Stream engine output to clients
    let assistantContent = ''
    let totalInputTokens = 0
    let totalOutputTokens = 0
    let totalCacheReadTokens = 0
    let totalCacheWriteTokens = 0
    let stopReason: string = 'end_turn'
    // The provider hit its output ceiling at least once in this turn. Reported only
    // when nothing worse happened — the three original values keep their precedence.
    let truncated = false

    try {
      // Goal mode is a property of the session: when a goal is active, route the
      // turn through the same execute→verify loop the interactive CLI uses.
      const goalEngine = this.engine as QueryEngine & {
        getGoalState?: () => { goal?: string }
        processWithGoal?: (input: string, signal?: AbortSignal) => AsyncGenerator<StreamChunk>
      }
      const stream =
        goalEngine.getGoalState?.().goal && goalEngine.processWithGoal
          ? goalEngine.processWithGoal(prompt, signal)
          : this.engine.process(prompt, signal)
      for await (const chunk of stream) {
        // Check for abort between chunks
        if (signal.aborted) {
          stopReason = 'interrupted'
          break
        }

        // Map the engine StreamChunk to the appropriate ServerMessage and broadcast
        const serverMsg = this.mapChunkToMessage(chunk)
        if (serverMsg) {
          this.broadcast(serverMsg)
        }

        // Accumulate assistant text content (used for final DB write)
        if (chunk.type === 'text' && chunk.content) {
          assistantContent += chunk.content
        }

        // Accumulate API-reported token usage (used for DB incrementTurn)
        if (chunk.type === 'usage') {
          if (chunk.inputTokens) totalInputTokens += chunk.inputTokens
          if (chunk.outputTokens) totalOutputTokens += chunk.outputTokens
          if (chunk.cacheReadTokens) totalCacheReadTokens += chunk.cacheReadTokens
          if (chunk.cacheWriteTokens) totalCacheWriteTokens += chunk.cacheWriteTokens
        }

        // A turn cut off at the provider's output ceiling must not be reported as a
        // clean finish — downstream (the benchmark driver reads stopReason) would
        // read a truncated trial as a legitimate ending.
        if (chunk.type === 'stop' && chunk.truncated) {
          truncated = true
        }

        // Deliberately NO break on 'stop' — the chunk type is overloaded here.
        // Providers emit a provider-level 'stop' unconditionally at the end of
        // EVERY LLM stream, including tool-call turns; the engine still has to
        // execute those tools and run the continuation turns after it. The
        // engine's own terminal 'stop' is always followed by `return`, so
        // letting the generator run out is the only correct termination.
      }
    } catch (err) {
      stopReason = 'error'
      this.broadcast(this.errorMessage(err instanceof Error ? err.message : String(err)))
    }

    // ── Check interrupt after catch (catch won't fire for AbortError in async generators) ──
    if (signal.aborted && stopReason !== 'error') {
      stopReason = 'interrupted'
    }

    // ── Truncation is the weakest signal: interrupted / error still win ──
    if (truncated && stopReason === 'end_turn') {
      stopReason = 'output_limit'
    }

    // Step 4: Persist assistant response and finalize
    if (assistantContent) {
      // Save the final (or partial) assistant message
      this.db.saveMessage(
        this.session.id,
        'assistant',
        JSON.stringify({ role: 'assistant', content: assistantContent }),
      )
    }

    // Increment turn count with accumulated token usage. The sessions table has
    // only tokenIn/tokenOut, so the three prompt-side buckets fold into tokenIn —
    // dropping cache reads here would under-report a daemon session's cost by
    // roughly the cache-hit share of every prompt.
    this.db.incrementTurn(
      this.session.id,
      totalInputTokens + totalCacheReadTokens + totalCacheWriteTokens,
      totalOutputTokens,
    )

    // Persist this generation's cumulative usage. The tracker is in-memory and
    // dies with the engine (idle eviction, restart), while the audit log lives
    // on — without this line an audit of an evicted session can price nothing.
    // Written once per turn, after the turn finished either way (usage already
    // accrued when a turn errors or is interrupted). Readers take the LAST
    // snapshot of each engine generation and sum generations, so one line per
    // turn is not double counting.
    const sessionLog = this.engine.getContext().getLog?.()
    const tracker = this.engine.getUsageTracker?.()
    if (sessionLog && tracker) {
      sessionLog.append({
        type: 'usage/snapshot',
        at: Date.now(),
        usage: tracker.getSummary(),
      })
    }

    // Refresh session metadata from DB so turnCount/tokenIn/tokenOut are up to date
    const refreshed = this.db.getSession(this.session.id)
    if (refreshed) {
      this.session = refreshed
    }

    // Broadcast completion
    const doneMsg: ServerDoneMessage = {
      type: 'done',
      sessionId: this.session.id,
      stopReason,
    }
    this.broadcast(doneMsg)
    // 一轮之后读数变了（消息、token、checkpoint）。命令在客户端本地跑，
    // 它们读到的是**最近一帧**；不补这一帧，用户在下一轮前看到的永远是 attach 时的旧数。
    this.broadcastStats()

    this.currentController = null
    this.processing = false

    // A wakeup that landed mid-turn was kept, not refused; run it now.
    this.pumpWakeups()

    return { ok: true }
  }

  // ── Interrupt ──────────────────────────────────────────────────────────

  /**
   * Abort the current prompt processing (if any).
   * Called when a client sends an interrupt message or when the session
   * is being force-closed.
   */
  interrupt(): void {
    if (this.currentController) {
      this.currentController.abort()
      this.currentController = null
    }
  }

  /** Handle an interrupt message from a WebSocket client. */
  handleClientInterrupt(_msg: ClientInterruptMessage): void {
    this.interrupt()
  }

  // ── Permission Mode ────────────────────────────────────────────────────

  /**
   * Apply a permission mode to this session's live gate and return the mode that
   * actually took effect.
   *
   * Through `engine.getPermission()` — the very object the engine's tool gate reads
   * (`engine.ts` `this.permission.resolveApproval(…)`), so this is not a copy that
   * the gate never sees.
   *
   * **Returns the effective mode, never the requested one.** Org-level
   * `permissionRestrictions` silently rewrite what you ask for inside `setMode`, so
   * echoing the request back would tell the attaching client's footer it has a
   * permission the daemon will not grant — "says allowed, actually asks". The
   * daemon is the only authority on this value; the client displays what it is told.
   */
  setPermissionMode(mode: PermissionMode): PermissionMode {
    const permission = this.engine.getPermission()
    permission.setMode(mode)
    return permission.getMode()
  }

  /** The mode currently in effect for this session's gate. */
  getPermissionMode(): PermissionMode {
    return this.engine.getPermission().getMode()
  }

  // ── Session State ──────────────────────────────────────────────────────

  /**
   * Return session state including messages, provider, model, and turn count.
   * Used by attaching clients to restore their conversation context.
   */
  getSessionState(): SessionStateSnapshot {
    const messages = this.db.getMessages(this.session.id, 100)
    return {
      sessionId: this.session.id,
      name: this.session.name,
      provider: this.session.provider,
      model: this.session.model,
      turnCount: this.session.turnCount,
      status: this.session.status,
      messages,
      permissionMode: this.getPermissionMode(),
    }
  }

  /**
   * Return the session metadata record, refreshed from the database
   * to ensure turn count and token totals are current.
   */
  getSession(): DaemonSession {
    const fresh = this.db.getSession(this.session.id)
    if (fresh) {
      this.session = fresh
    }
    return this.session
  }

  /** Return the session ID for routing. */
  getSessionId(): string {
    return this.session.id
  }

  /** Get the last assistant text content from the underlying engine. */
  getLastAssistantContent(): string | undefined {
    return this.engine.getLastAssistantContent()
  }

  // ── Persistence ────────────────────────────────────────────────────────

  /**
   * Persist the full conversation state to the database.
   *
   * Syncs messages from the engine's ContextManager into the messages table,
   * avoiding duplicates by comparing message content hashes. Also updates
   * the session status in the sessions table.
   *
   * Called on session close or periodic checkpoint.
   */
  saveToDatabase(): void {
    const ctxMessages = this.engine.getContext().getMessages()
    const dbMessages = this.db.getMessages(this.session.id, 10000)

    // Build a set of already-persisted message keys
    const existingContents = new Set(dbMessages.map((m) => this.messageKey(m.role, m.content)))

    for (const msg of ctxMessages) {
      const role = msg.role
      const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
      const key = this.messageKey(role, content)
      if (!existingContents.has(key)) {
        this.db.saveMessage(this.session.id, role, content)
        existingContents.add(key)
      }
    }

    // Sync session status
    this.db.updateSessionStatus(this.session.id, this.session.status)
  }

  // ── StreamChunk → ServerMessage Mapping ────────────────────────────────

  /**
   * Map an engine StreamChunk to the corresponding typed ServerMessage
   * from the attach protocol. Returns null for chunk types that don't
   * need to be broadcast (e.g., intermediate internal signals).
   */
  private mapChunkToMessage(chunk: StreamChunk): ServerMessage | null {
    switch (chunk.type) {
      case 'text': {
        const msg: ServerTextMessage = {
          type: 'text',
          sessionId: this.session.id,
          content: chunk.content ?? '',
        }
        return msg
      }

      case 'tool_use': {
        if (!chunk.toolUse) return null
        const msg: ServerToolUseMessage = {
          type: 'tool_use',
          sessionId: this.session.id,
          toolName: chunk.toolUse.name,
          toolInput: chunk.toolUse.input,
          toolId: chunk.toolUse.id,
        }
        return msg
      }

      case 'tool_result': {
        const msg: ServerToolResultMessage = {
          type: 'tool_result',
          sessionId: this.session.id,
          toolId: chunk.tool_use_id ?? 'unknown',
          content: chunk.content ?? '',
          isError: chunk.isError ?? false,
        }
        return msg
      }

      case 'usage': {
        const msg: ServerUsageMessage = {
          type: 'usage',
          sessionId: this.session.id,
          inputTokens: chunk.inputTokens ?? 0,
          outputTokens: chunk.outputTokens ?? 0,
          ...(chunk.cacheReadTokens !== undefined
            ? { cacheReadTokens: chunk.cacheReadTokens }
            : {}),
          ...(chunk.cacheWriteTokens !== undefined
            ? { cacheWriteTokens: chunk.cacheWriteTokens }
            : {}),
        }
        return msg
      }

      case 'task_notification': {
        if (!chunk.taskNotification) return null
        const msg: ServerTaskNotificationMessage = {
          type: 'task_notification',
          sessionId: this.session.id,
          taskId: chunk.taskNotification.taskId,
          status: chunk.taskNotification.status,
        }
        return msg
      }

      case 'error': {
        const msg: ServerErrorMessage = {
          type: 'error',
          sessionId: this.session.id,
          message: chunk.error ?? 'Unknown error',
        }
        return msg
      }

      // 'stop' is handled by processPrompt() which sends ServerDoneMessage
      // 'thinking' is internal — model reasoning, not broadcast separately
      case 'stop':
      case 'thinking':
      default:
        return null
    }
  }

  // ── Internal Helpers ───────────────────────────────────────────────────

  /** Broadcast a ServerMessage to all attached WebSocket clients. */
  private broadcast(msg: ServerMessage): void {
    const raw = JSON.stringify(msg)
    for (const ws of this.clients) {
      try {
        ws.send(raw)
      } catch {
        // Client disconnected — eager cleanup (the server's WS close handler
        // will also remove it properly, this just avoids future send attempts).
        this.clients.delete(ws)
      }
    }
  }

  /** Send the current session state snapshot to a single WebSocket client. */
  private sendState(ws: ServerWebSocket<unknown>): void {
    const state = this.getSessionState()
    const msg: ServerSessionStateMessage = {
      type: 'session_state',
      sessionId: this.session.id,
      messages: state.messages,
      provider: state.provider,
      model: state.model,
      turnCount: state.turnCount,
      // 带上生效档，否则新 attach 的客户端只能猜 `default` —— 在 `MIPHAM_DAEMON_PERMISSION`
      // 或上一次 `set_mode` 把 daemon 定在别处时，页脚从第一帧起就与闸门不符。
      mode: state.permissionMode,
    }
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      this.clients.delete(ws)
    }
  }

  /**
   * Read the engine's context numbers for a stats frame. Every reader is optional
   * and guarded: the frame is advisory, and one engine (or one older checkout of
   * the context) missing a reader must not take the whole turn down with it.
   */
  private buildStats(): Omit<ServerStatsMessage, 'type' | 'sessionId'> {
    const ctx = this.engine.getContext()
    const read = (fn: (() => number | undefined) | undefined): number => {
      if (typeof fn !== 'function') return 0
      try {
        const value = fn()
        return typeof value === 'number' && Number.isFinite(value) ? value : 0
      } catch {
        return 0
      }
    }
    const usage = this.usageBuckets()
    return {
      estimatedTokens: read(() => ctx.getEstimatedTokens?.()),
      maxTokens: read(() => ctx.getMaxTokens?.()),
      compactionThreshold: read(() => ctx.getCompactionThreshold?.()),
      messageCount: read(() => ctx.getMessages?.().length),
      checkpointCount: read(() => ctx.getCheckpoints?.().length),
      cachedTokens: read(() => ctx.getCacheStatus?.().cachedTokens),
      ...(usage ? { usage } : {}),
    }
  }

  /**
   * This engine generation's four API token buckets, for attached clients.
   *
   * Omitted when the engine cannot report them: an attached `/cost` then leaves
   * the billing section out rather than printing zeroes nobody measured. All four
   * must be valid — a partial bucket set would be a franken-ledger.
   */
  private usageBuckets(): ServerStatsMessage['usage'] | undefined {
    const engine = this.engine as QueryEngine & {
      getUsageTracker?: () => {
        getSummary?: () => {
          apiInputTokens?: unknown
          apiOutputTokens?: unknown
          apiCacheReadTokens?: unknown
          apiCacheWriteTokens?: unknown
        }
      }
    }
    const num = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
    try {
      const summary = engine.getUsageTracker?.().getSummary?.()
      if (!summary) return undefined
      const buckets = {
        inputTokens: num(summary.apiInputTokens),
        outputTokens: num(summary.apiOutputTokens),
        cacheReadTokens: num(summary.apiCacheReadTokens),
        cacheWriteTokens: num(summary.apiCacheWriteTokens),
      }
      if (Object.values(buckets).some((value) => value === undefined)) return undefined
      return buckets as NonNullable<ServerStatsMessage['usage']>
    } catch {
      return undefined
    }
  }

  /** Send the current stats to one client (used right after its snapshot). */
  private sendStats(ws: ServerWebSocket<unknown>): void {
    const msg: ServerStatsMessage = {
      type: 'stats',
      sessionId: this.session.id,
      ...this.buildStats(),
    }
    try {
      ws.send(JSON.stringify(msg))
    } catch {
      this.clients.delete(ws)
    }
  }

  /** Broadcast the current stats to every attached client. */
  private broadcastStats(): void {
    this.broadcast({ type: 'stats', sessionId: this.session.id, ...this.buildStats() })
  }

  /** Build an error ServerMessage for the current session. */
  private errorMessage(message: string): ServerErrorMessage {
    return {
      type: 'error',
      sessionId: this.session.id,
      message,
    }
  }

  /**
   * Generate a stable key for message deduplication.
   * Uses role + first 200 chars of content to avoid storing duplicate messages
   * while being tolerant of minor content variation.
   */
  private messageKey(role: string, content: string): string {
    return `${role}:${content.slice(0, 200)}`
  }
}
