import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type {
  StreamChunk,
  ToolDefinition,
  ToolResult,
  ToolContext,
  InferenceHookConfig,
  CrsiConfig,
  CrossSessionConfig,
  Message,
  ContentBlock,
  CompletionEvidenceGate,
  AuxiliaryModelsConfig,
} from '../shared/index.ts'
import { resolveAuxiliaryModel } from './auxiliary-models'
import { ProviderRegistry } from '../providers/registry'
import { UNNAMED_TOOL_CALL } from '../shared/constants'
import { createAwakeTimer } from '../providers/fetch-utils'
import type { ChatRequest } from '../providers/registry'
import type { BudgetStatus, CostBudget } from './budget'
import type { Llm } from '../providers/llm'
import { ContextManager } from './context'
import { buildTrajectorySnapshot } from './trajectory'
import { createSerialQueue, type SerialQueue } from './approval-queue'
import { collectAssistantContext, collectUserIntent } from './user-intent'
import { formatFailure, isContextOverflowMessage } from './failure-copy'
import {
  deriveAllowRule,
  isPromptable,
  type ApprovalChoice,
  type ApprovalPrompter,
  type ApprovalRequest,
} from './approval-prompt'
import { PermissionSystem } from './permission'
import type { ApprovalDecision } from './permission'
import { findUnresolvedReplay, isReplaySafeTool } from './tool-policy'
import type { HookEngine } from './hooks'
import type { ArtifactServer } from '../artifacts/server'
import type { AgentRegistry } from '../agent/agent-registry'
import { analyzeForMemory } from './memory/memory-writer'
import { getMemoryManager } from './memory/memory-loader'
import { AutoMemoryEngine } from './auto-memory.js'
import type { ToolCallRecord } from './auto-memory.js'
import type { AgentViewManager } from '../agent-view/agent-view-manager'
import type { Skills } from '../skills/seam'
import { PinnedSkills } from '../skills/pinned'
import { getBackgroundAgentRegistry } from '../agent/background-registry'
import { RulesLoader } from './rules-loader'
import { extractBashFileAccess } from './permission-rules'
import { writtenPathsFor, type ReviewGateConfig } from './review-gate'
import { collectAutoDiagnostics } from '../lsp/auto'
import { renderMessageForSummary } from './summary-prompt'
import { commandFor } from './command-taps'
import { detectProjectBaseline, evaluateBaseline, hasSourceWrite } from './verification-baseline'
import type {
  BaselineReport,
  TurnCommand,
  VerificationBaselineConfig,
} from './verification-baseline'
import { noteToolOutcome, reviewLedger } from './merge-gate'
import { unprovenCountClaims } from './number-provenance'
import type { InstructionsLoader } from './instructions'
import { ExperienceRuleEngine } from './rule-engine.js'
import { PatternAnalyzer } from '../agent/pattern-analyzer.js'
import { EffectivenessTracker } from '../agent/effectiveness-tracker.js'
import { CrsiProvenanceBridge } from '../agent/crsi-provenance-bridge.js'
import { McpClient } from '../mcp/client.js'
import { ErrorSignatureDB } from './error-signature-db.js'
import { PreFlightChecker } from './preflight-checker.js'
import { PostFlightChecker, createDefaultPostFlightChecker } from './post-flight-checker'
import { recordToolEvidence } from './working-memory'
import { AutoCorrector } from './auto-corrector.js'
import { MetaRuleEngine } from './meta-rule-engine.js'
import { DreamEngine } from './dream-engine.js'
import { ConstitutionLoader } from './constitution-loader.js'
import { SelfCritique } from './self-critique.js'
import { resolveHarnessProfile, type HarnessProfile } from './harness-profile'
import { isDeferredTool } from './deferred-tools'
import {
  INITIAL_STUCK_STATE,
  nextStuckState,
  stuckHint,
  type StuckState,
} from './stuck-detection.js'
import { UsageTracker } from './usage-tracker'
import { getMetrics } from './metrics'
import { buildRequest, sendInferenceCheck, isInferenceHookEnabled } from './inference-hook'
import { runPreToolGate, type ToolGateDeps } from './tool-gate'
import { Context, CONSTITUTION_KEY } from '../vajra'
import type { Disposer } from '../vajra'
import { createConstitution } from './constitution-seam'
import {
  createCrsiService,
  CRSI_SERVICE_KEY,
  emitCrsiToolAfter,
  emitCrsiTurnComplete,
  type CrsiServiceDeps,
  type CrsiServiceHandle,
} from './crsi-vajra-service'
import type { SubAgentServices } from '../agent/services'
import { getFileInboxTransport } from '../agent/cross-session/file-inbox'
import { registerWakeupHandler, unregisterWakeupHandler } from '../tools/scheduling/schedule-wakeup'
import { accumulateGraftSavings } from '../shared/graft-savings'
import { deletedCwdSessionMessage, resolveExistingCwd } from '../shared/deleted-cwd'
import { classifyToolError, withInferredErrorCode } from './tool-error-codes'
import { getTasks } from '../tools/exec/task'
import { normalizeWorkspaceDirs } from './workspace-dirs'
import {
  formatStaleTaskReminder,
  resolveStaleTaskReminderTurns,
  shouldEmitStaleTaskReminder,
  STALE_TASK_REMINDER_SOURCE,
} from './task-reminder'
import { safeSlice } from '../shared/sanitize'
import {
  getMessageBus,
  formatInboundMessage,
  type AgentMessage,
  type AgentMessageBus,
} from '../agent/message-bus'
import { createT } from '../i18n-core/t'
import enUS from '../i18n-core/locales/en-US.json'
import zhCN from '../i18n-core/locales/zh-CN.json'
import type { TranslationMap } from '../i18n-core/types'

const bundles: Record<string, TranslationMap> = {
  'en-US': enUS as TranslationMap,
  'zh-CN': zhCN as TranslationMap,
}
const t = createT(bundles['en-US'] || (enUS as TranslationMap), enUS as TranslationMap)

/**
 * Tool-calling rounds one **turn** may spend, however it spends them. 20 was too
 * low for real multi-step tasks — the model hit "max turns" and dropped pending
 * tools mid-task. 100 stays bounded.
 *
 * A budget for the turn, not for one loop: a blocking Stop hook buys another round
 * out of the same pool. The earlier shape re-granted a fresh 100 per loop
 * invocation, so the cap bounded no turn at all — a hook that always asked for more
 * kept the turn running until the process died.
 */
const MAX_TOOL_TURNS = 100
/** `--max-turns` upper bound — one turn asking for more than this is a runaway. */
const MAX_MAX_TOOL_TURNS = 1_000

/**
 * Tools that only observe and may therefore run in parallel.
 *
 * Membership is not enough on its own: the permission chain must also resolve
 * to `self` for that exact input (no prompt, no deny). Anything that writes,
 * spawns, consumes output (`BashOutput`), or runs an unknown tool (MCP) stays
 * serial — their ordering is part of their meaning.
 */
export const CONCURRENT_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Glob',
  'Grep',
  'Diagnostics',
  'WebFetch',
  'WebSearch',
  'ListAgents',
  'ToolSearch',
])

export const MAX_TOOL_USE_CONCURRENCY_ENV = 'MIPHAM_MAX_TOOL_USE_CONCURRENCY'

/**
 * Optional cap on how many read-only tool calls from one reply run at once.
 * Positive integer only; absent or malformed values mean the default
 * unbounded batch.
 */
export function maxToolUseConcurrency(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env[MAX_TOOL_USE_CONCURRENCY_ENV]?.trim()
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

/**
 * How long a turn may go without producing anything it can act on (a text
 * delta, a tool call, a tool result) before it is declared stalled.
 *
 * Measured against `performance.now()`, which is monotonic and does *not*
 * advance while the machine is suspended: a laptop that sleeps mid-turn would
 * otherwise wake up to "no activity for 8 hours" and kill a turn that was never
 * stalled.
 */
const TURN_TIMEOUT_MS = 15 * 60 * 1000

/**
 * How much of a hook's `additionalContext` may be injected into the prompt.
 *
 * A hook is a shell script this CLI did not write; it can print a whole file or
 * an unbounded grep result. Compaction is the one moment the prompt is supposed
 * to get *smaller* — letting a hook paste megabytes back in defeats it and can
 * push the very next request past the model's window. Truncation is visible in
 * the injected text so the model (and the user) can tell it happened.
 */
const MAX_HOOK_CONTEXT_CHARS = 10_000

/** The turn's stall clock: when it last moved, and whether it ran out. */
interface TurnBudget {
  last: number
  hit: boolean
}

/**
 * Drop inbound messages whose timestamp is older than the dialog-expiry TTL.
 * A stale message's approval dialog is no longer relevant, so it's discarded
 * before forwarding. Pure — unit-testable without touching the inbox.
 */
export function filterExpiredMessages(
  messages: AgentMessage[],
  dialogExpirySeconds: number,
  now = Date.now(),
): AgentMessage[] {
  const maxAgeMs = dialogExpirySeconds * 1000
  return messages.filter((m) => now - new Date(m.timestamp).getTime() <= maxAgeMs)
}

const ULTRACODE_INSTRUCTION = `## Ultracode mode is ON

For every substantive task, prefer the Workflow tool: fan out independent work to
parallel agents where it helps, then synthesize. Keep one-shot trivia direct.
This instruction persists for the session until /ultracode off.`

/** Append the mode instruction to a system prompt (pure, so it is testable). */
export function applyUltracodeMode(prompt: string, on: boolean): string {
  return on ? `${prompt}\n\n${ULTRACODE_INSTRUCTION}` : prompt
}

export class QueryEngine {
  /**
   * `false` for the local engine; `true` for the attach-mode `RemoteEngine`.
   *
   * Commands that would otherwise *pretend* to change something the daemon owns
   * (`/switch`, the model picker) read this: in attach mode `switchProvider` is a
   * no-op, so the old code reported "✓ Switched" and moved the footer while the
   * daemon kept running the previous model — a change that never happened looking
   * exactly like one that did.
   */
  readonly isRemote = false

  private hookEngine?: HookEngine
  /** Non-blocking hook failures queued for the next warning chunk. */
  private pendingHookWarnings: string[] = []
  private artifactServer?: ArtifactServer
  private agentRegistry?: AgentRegistry
  private agentViewManager?: AgentViewManager
  private skillsProvider?: Skills
  private ruleEngine?: ExperienceRuleEngine
  /** Per-turn tool-round budget, set once in the constructor (`--max-turns`). */
  private maxToolTurns: number
  private _patternAnalyzer?: PatternAnalyzer
  private _effectivenessTracker?: EffectivenessTracker
  private _autoMemory?: AutoMemoryEngine
  /** Vajra context receiving CRSI turn/tool events; falls back to a private one. */
  private vajraEventContext?: Context
  private vajraEventDisposer?: Disposer
  private ownsVajraEventContext = false
  private _errorSignatureDB?: ErrorSignatureDB
  private _preflightChecker?: PreFlightChecker
  private _postFlightChecker?: PostFlightChecker
  private _autoCorrector?: AutoCorrector
  private _metaRuleEngine?: MetaRuleEngine
  private _dreamEngine?: DreamEngine
  private _constitutionLoader?: ConstitutionLoader
  private _selfCritique?: SelfCritique
  /** Files read this session — tracks what the Read tool has loaded */
  private readFiles = new Set<string>()
  /** Subset of `readFiles` whose reads covered the whole file (no window) */
  private readFilesComplete = new Set<string>()
  /** Content digest at read/write time — Write refuses if the file changed since. */
  private readFileDigests = new Map<string, string>()
  private goal?: string
  private maxGoalLoops = 20
  private lastAssistantContent?: string
  /** Reasoning effort (low|medium|high|xhigh|max) — scales the provider idle timeout. */
  private effort: string = 'high'

  /**
   * Ultracode mode is a **persistent instruction**, not a one-turn prompt.
   * `/ultracode on` used to set a React state nobody read, and its effect ended
   * with the current turn's injected prompt.
   */
  private ultracode = false
  /** Custom verification shell script path for goal checking. */
  private goalVerifyScript?: string
  /** Custom verification skill name for goal checking. */
  private goalVerifySkill?: string
  /** Whether to auto-decompose goal into subtasks. */
  private goalDecompose = false
  /** Subtask IDs created via decomposition. */
  private goalSubtasks: string[] = []

  /** 注入的 LLM chat 缝。未设置时回退 this.registry（strangler-fig）。 */
  private llm?: Llm

  /** Per-session spending ledger for surfaces that share one registry across
   *  sessions (the daemon). See `setSessionBudget`. */
  private sessionBudget?: CostBudget

  /**
   * The CLI's interactive approval channel.
   *
   * Absent in every headless caller (daemon, bots, sub-agents, attach mode):
   * there is nobody to ask, so `ask` keeps its old meaning — a flat refusal.
   * The CLI hands this in from the Ink layer; see `core/approval-prompt.ts` for
   * which asks may become a prompt.
   */
  private approvalPrompter?: ApprovalPrompter
  /** Prompts never overlap, even if two calls reach the prompter at once. */
  private approvalGate: SerialQueue = createSerialQueue()

  /** Pending /loop re-invocation prompts, enqueued by the ScheduleWakeup timer. */
  private wakeupQueue: Array<{ prompt: string; noop: boolean }> = []

  /** Pending durable cron prompts, enqueued by the cron poller (FIFO — every due job fires). */
  private cronQueue: string[] = []

  /** Callback fired whenever a wakeup is enqueued (the ScheduleWakeup timer fired). */
  private onWakeupEnqueued: (() => void) | null = null

  constructor(
    private registry: ProviderRegistry,
    private context: ContextManager,
    private tools: Map<string, ToolDefinition>,
    private permission: PermissionSystem = new PermissionSystem('default'),
    ruleEngine?: ExperienceRuleEngine,
    /** Tool-round budget for one user turn (`--max-turns`); see {@link MAX_TOOL_TURNS}. */
    maxToolTurns: number = MAX_TOOL_TURNS,
    /**
     * Register in the process-global wakeup table. Off for short-lived
     * evaluation engines: they must not steal the live session's wakeups.
     */
    bindWakeups: boolean = true,
  ) {
    this.ruleEngine = ruleEngine
    // A programmatic caller cannot widen the bound past what `--max-turns`
    // accepts; an invalid value falls back to the default rather than silently
    // becoming "unbounded".
    this.maxToolTurns =
      Number.isInteger(maxToolTurns) && maxToolTurns > 0 && maxToolTurns <= MAX_MAX_TOOL_TURNS
        ? maxToolTurns
        : MAX_TOOL_TURNS
    // ScheduleWakeup 的 timer 到期后，把 loop prompt 交回本引擎 re-invoke。
    if (bindWakeups) this.bindWakeupHandler()
  }

  /**
   * Route this engine's session wakeups to itself.
   *
   * Keyed by session, not global: several engines live in the same daemon process
   * (one per session), and a single shared slot meant the engine built last
   * received every session's wakeups.
   */
  private bindWakeupHandler(): void {
    registerWakeupHandler(this.sessionId, (_sessionId, prompt, noop) => {
      this.enqueueWakeup(prompt, noop)
    })
  }

  /** Enqueue a loop prompt for later re-invocation (keep-latest — drops older wakeups). */
  enqueueWakeup(prompt: string, noop = false): void {
    // 队列只保留最新（丢弃旧唤醒，防堆积）
    this.wakeupQueue = [{ prompt, noop }]
    this.onWakeupEnqueued?.()
  }

  /** Register a callback fired whenever a wakeup is enqueued (the ScheduleWakeup
   *  timer fired). The app subscribes to drain the queue while idle. */
  setOnWakeupEnqueued(cb: (() => void) | null): void {
    this.onWakeupEnqueued = cb
  }

  /** Empty the wakeup queue (stops re-invocation at the max-iteration guard). */
  clearWakeupQueue(): void {
    this.wakeupQueue = []
  }

  /** Pop the next pending wakeup prompt, or null when the queue is empty. */
  dequeueWakeup(): { prompt: string; noop: boolean } | null {
    return this.wakeupQueue.shift() ?? null
  }

  /** Whether a wakeup prompt is pending re-invocation. */
  hasPendingWakeup(): boolean {
    return this.wakeupQueue.length > 0
  }

  /** Enqueue a durable cron prompt for re-invocation (FIFO — every due job fires). */
  enqueueCronPrompt(prompt: string): void {
    // Dedup by prompt: a recurring job whose previous fire is still queued
    // (slow turn) re-fires the same prompt — skip it rather than pile up.
    if (!this.cronQueue.includes(prompt)) {
      this.cronQueue.push(prompt)
    }
    this.onWakeupEnqueued?.()
  }

  /** Pop the next pending cron prompt, or null when the queue is empty. */
  dequeueCronPrompt(): string | null {
    return this.cronQueue.shift() ?? null
  }

  /** Whether a cron prompt is pending re-invocation. */
  hasPendingCron(): boolean {
    return this.cronQueue.length > 0
  }

  /** Session identifier for cross-session messaging. Set by the app startup via setSessionId(). */
  private sessionId: string = 'session-1'

  /** Cross-session inbound policy. Default: 'ask' (messages require user review). */
  private crossSessionConfig: CrossSessionConfig = {
    crossSessionInbound: 'ask',
    dialogExpiry: 300,
  }

  /** Set the reasoning effort (low|medium|high|xhigh|max). */
  setEffort(level: string): void {
    this.effort = level
  }

  /** Toggle ultracode mode; the instruction is re-applied to every request. */
  setUltracodeMode(on: boolean): void {
    this.ultracode = on
  }

  getUltracodeMode(): boolean {
    return this.ultracode
  }

  /**
   * Forget which files the Read tool has loaded.
   *
   * The read-before-write guard (`tools/file/write.ts`) refuses to overwrite a
   * file this session has not read. That record is per-conversation, so it has
   * to be dropped whenever the conversation is not the same one anymore —
   * `/clear` and `/resume` both replace the message history. Carrying it over
   * let a fresh conversation silently overwrite a file it had never read.
   */
  resetFileTracking(): void {
    this.readFiles.clear()
    this.readFilesComplete.clear()
    this.readFileDigests.clear()
  }

  /** Set the session identifier (called from index.tsx at startup with the actual session name). */
  setSessionId(id: string): void {
    if (id === this.sessionId) return
    // The wakeup registry is keyed by session, so a rename has to move the entry:
    // leaving the old one behind would hand this engine another session's wakeups.
    unregisterWakeupHandler(this.sessionId)
    this.sessionId = id
    this.bindWakeupHandler()
  }

  /** Get the current session identifier. */
  getSessionId(): string {
    return this.sessionId
  }

  /** Set the cross-session messaging policy (called from index.tsx at startup). */
  setCrossSessionConfig(config: CrossSessionConfig): void {
    this.crossSessionConfig = config
  }

  /** Poll the cross-session file inbox for messages addressed to this session. */
  async pollCrossSessionInbox(): Promise<void> {
    const policy = this.crossSessionConfig.crossSessionInbound

    // 'deny' — silently discard all inbound messages
    if (policy === 'deny') {
      try {
        const transport = getFileInboxTransport()
        await transport.poll(this.sessionId) // read + delete, don't forward
      } catch {
        // Best-effort discard
      }
      return
    }

    try {
      const transport = getFileInboxTransport()
      const messages = await transport.poll(this.sessionId)
      if (messages.length > 0) {
        // dialogExpiry: discard messages older than the approval-dialog TTL
        const fresh = filterExpiredMessages(messages, this.crossSessionConfig.dialogExpiry)
        if (fresh.length === 0) return
        const bus = getMessageBus()
        for (const msg of fresh) {
          // P2-1: Trigger Notification hook for cross-session messages
          if (this.hookEngine) {
            this.hookEngine
              .executeNotification(
                `Cross-session message from ${msg.from}: ${msg.summary}`,
                this.sessionId,
              )
              .catch(() => {})
          }

          if (policy === 'ask') {
            // Mark as awaiting approval — the model should verify with the user before acting.
            //
            // The instruction goes in the *summary*, because that is the only field
            // `formatInboundMessage` delivers. Putting it in the body (as it was) is
            // how a consent gate ends up authored and never applied: the recipient saw
            // "[Awaiting Approval]" but not what to do about it.
            bus.post(
              msg.from,
              msg.to,
              `[Awaiting Approval — verify with the user before acting] ${msg.summary}`,
              `[Cross-session message from ${msg.from} — verify with user before acting]\n\n${msg.message}`,
              'warning',
            )
          } else {
            // 'allow' — forward directly
            bus.post(msg.from, msg.to, msg.summary, msg.message, msg.type)
          }
        }
      }
    } catch (err) {
      // Best-effort: don't let a failed inbox poll break the turn
      console.warn('Cross-session inbox poll failed:', err)
    }
  }

  /**
   * Drain unread inbound messages from the in-memory bus (addressed to this
   * session or to "main") and inject them into the conversation as user-role
   * notices. Returns the number of messages injected.
   *
   * The bus is the delivery channel for same-process SendMessage ("main",
   * "bg-*", "sub-agent-*") and the re-post target of pollCrossSessionInbox;
   * this is the missing "drain" step that surfaces those messages to the model.
   */
  drainInboundMessages(bus: AgentMessageBus = getMessageBus()): number {
    const recipients = [...new Set([this.sessionId, 'main'])]
    let injected = 0
    for (const recipient of recipients) {
      for (const msg of bus.poll(recipient)) {
        this.context.injectContext(`agent:${msg.from}`, formatInboundMessage(msg))
        injected++
      }
      bus.markAllRead(recipient)
    }
    return injected
  }

  /** Register a hook engine for pre/post tool-use lifecycle events. */
  setHookEngine(hooks: HookEngine): void {
    this.hookEngine = hooks
    hooks.setFailureListener((event, error) => {
      this.pendingHookWarnings.push(`Hook failed (${event}), continued: ${error}`)
    })
  }

  /** Take warnings queued by non-blocking hook failures. */
  private takeHookWarnings(): string[] {
    return this.pendingHookWarnings.splice(0)
  }

  /** Get the registered hook engine (for health inspection). */
  getHookEngine(): HookEngine | undefined {
    return this.hookEngine
  }

  /** Register the artifact server for tool context. */
  setArtifactServer(server: ArtifactServer): void {
    this.artifactServer = server
  }

  /** Register the agent registry for custom agent definitions. */
  setAgentRegistry(reg: AgentRegistry): void {
    this.agentRegistry = reg
  }

  /** Get the registered agent registry (may be undefined if not wired). */
  getAgentRegistry(): AgentRegistry | undefined {
    return this.agentRegistry
  }

  /** Register the AgentViewManager for background agent session management. */
  setAgentViewManager(mgr: AgentViewManager): void {
    this.agentViewManager = mgr
  }

  /** Get the AgentViewManager (may be undefined if not wired). */
  getAgentViewManager(): AgentViewManager | undefined {
    return this.agentViewManager
  }

  /**
   * 注入技能加载缝（ctx.skills），并**钉住本会话看到的目录**。
   *
   * 会话中途升级一个已存在的技能，不应从下一次请求起换一套行为；新会话才拿新版本。
   * 具体语义（新名字照常采纳、quarantine 优先）见 `skills/pinned.ts`。
   */
  setSkills(provider: Skills): void {
    this.skillsProvider = new PinnedSkills(provider)
  }

  /** 本会话钉住的技能目录（诊断用；未注入时为 undefined）。 */
  getPinnedSkills(): PinnedSkills | undefined {
    return this.skillsProvider instanceof PinnedSkills ? this.skillsProvider : undefined
  }

  /** Rules loader for path-scoped rules injection. */
  private rulesLoader?: RulesLoader
  /** Instruction loader — the source of the CRSI lessons *recall nudge* (see injectLessonNudge). */
  private instructionsLoader?: InstructionsLoader
  /** Files touched in the current turn (for rules matching). */
  private touchedFiles: Set<string> = new Set()
  /** Review gate: successful file-write operations this turn (two write paths feed this). */
  private reviewWriteOps = 0
  /** Review gate: the paths written this turn, for the reviewer's brief. */
  private turnWrites: Set<string> = new Set()
  /**
   * Review gate: increments at the start of every turn. A write callback
   * captured by a background/delegated tool keeps the generation it was
   * created in, so a late write from a finished turn cannot open this turn's
   * gate.
   */
  private reviewTurnGeneration = 0
  /** Review gate: config + runner. Absent means the gate is off. */
  private reviewGate?: ReviewGateConfig
  private harnessProfileSource?: (modelId?: string) => HarnessProfile
  /** Task-tool completion-evidence gate; `warn` matches the historical behaviour. */
  private completionEvidenceGate: CompletionEvidenceGate = 'warn'
  /** Per-task auxiliary model overrides (`config.auxiliaryModels`). */
  private auxiliaryModels?: AuxiliaryModelsConfig
  /** Additional workspace roots (from `/add-dir`, persisted per primary cwd). */
  private additionalWorkspaceDirs: string[] = []
  /** Opt-in stale Task-list reminder (`harness.staleTaskReminder`, default off). */
  private staleTaskReminder = false
  private staleTaskReminderTurns = 5
  private turnsSinceTaskUpdate = 0
  /**
   * Provider/model that produced the most recent answered turn. Compaction
   * summaries pair with it so switching to a model with a smaller window does
   * not turn the first request into an unrecoverable summary overflow.
   */
  private lastAnswered?: { providerId: string; modelId: string }
  /** Deferred built-ins the model has loaded this session via ToolSearch. */
  private loadedDeferredTools = new Set<string>()
  private stuckState: StuckState = INITIAL_STUCK_STATE
  /** Review gate: reviews spent this turn. */
  private reviewRounds = 0
  /** Review gate: write generation already passed. -1 = nothing passed yet. */
  private reviewedAtOps = -1
  /** Review gate: this turn's user input (the reviewer's requirement). */
  private turnPrompt = ''
  /** Verification baseline: commands observed this turn (both tool paths). */
  private turnCommands: TurnCommand[] = []
  /** Verification baseline: writes with their order, to tell stale runs from fresh ones. */
  private turnWriteEvents: Array<{ path: string; seq: number }> = []
  /** Verification baseline: monotonic order shared by writes and commands. */
  private turnOpSeq = 0
  /** Verification baseline: config. Absent means the baseline is off. */
  private verificationConfig?: VerificationBaselineConfig
  /** Verification baseline: this turn's report (passed to the reviewer). */
  private baselineReport?: BaselineReport
  /** Verification baseline: blocked once already this turn. */
  private verificationBlocked = false
  /** Review gate: last FAIL findings, carried into the next review round. */
  private lastReviewFindings?: string
  /** Review gate: told `true` while the reviewer runs, `false` when it ends. */
  private reviewActivityListener?: (active: boolean) => void
  /** A tool call failed since the last nudge check. */
  private pendingToolFailure = false
  /** 本轮用户输入 —— 数字出处判定里它是合法的出处之一。 */
  private currentTurnInput = ''
  /** 数字出处质疑每轮至多一次。 */
  private numberNudgeSent = false
  /** Auto-compaction's give-up notice is shown once per over-budget streak. */
  private autoCompactGaveUp = false
  /** The recall nudge is offered at most once per engine (session). */
  private lessonNudgeOffered = false
  private usageTracker = new UsageTracker()
  /** Inference hook (DLP) configuration. */
  private inferenceHookConfig?: InferenceHookConfig
  /** CRSI feature flags. */
  private crsiConfig?: Partial<CrsiConfig>

  /** Register the rules loader. */
  setRulesLoader(loader: RulesLoader): void {
    this.rulesLoader = loader
    this.rulesLoader.load()
  }

  /**
   * Register the instruction loader — the recall nudge's text source.
   *
   * 两个入口都接（`index.tsx:848` / `daemon/engine-capabilities.ts`）：扳机只有在会话
   * **已经被告知过**那份文件时才有意义，而 daemon 现在也会组装系统提示 —— 指针与常驻块
   * 出自同一个 loader 实例，不存在「两边选了不同的文件」这种分叉。
   */
  setInstructions(loader: InstructionsLoader): void {
    this.instructionsLoader = loader
  }

  /**
   * Re-root the instruction chain at `cwd` and rebuild the system prompt
   * (`/cd` — the loader it was built from still points at the directory the
   * session was opened in, so entering a worktree and coming back kept reading
   * the old chain).
   *
   * `loadAll` resets the loader in place, which is what keeps this one object
   * behind both consumers: the base prompt (via the context rebuilder, which
   * re-reads from the same instance) and the per-path nested-file lookup.
   * Returns false when no loader is registered (daemon/attach paths, where the
   * instruction chain belongs to the host process).
   */
  reloadInstructions(cwd: string): boolean {
    if (!this.instructionsLoader) return false
    this.instructionsLoader.loadAll(cwd)
    // "Reloaded" means the live prompt actually changed. A loader without a
    // registered rebuilder (embedded harnesses) has only re-anchored internal
    // state; callers that surface effectiveness (e.g. CRSI approvals) must say
    // "next session" instead of claiming a hot refresh.
    return this.context.refreshSystemPrompt()
  }

  /** Register inference hook (DLP) configuration. */
  setInferenceHookConfig(config: InferenceHookConfig): void {
    this.inferenceHookConfig = config
  }

  /** Register CRSI feature flags. */
  setCrsiConfig(config: Partial<CrsiConfig> | undefined): void {
    this.crsiConfig = config
    this._autoMemory?.setCrsiConfig(config)
  }

  /**
   * Bind CRSI learning to a Vajra context: the CRSI service is mounted on that
   * context (aligned + disposable) and receives `turn/complete` / `tool/after`
   * / `session/end` events. Passing undefined detaches and leaves a private
   * fallback context for hand-built engines.
   */
  setVajraContext(ctx: Context | undefined): void {
    if (ctx === this.vajraEventContext) return
    this.detachVajraEventContext()
    if (!ctx) return
    this.vajraEventContext = ctx
    this.ownsVajraEventContext = false
    this.vajraEventDisposer = this.attachCrsiService(ctx)
  }

  private attachCrsiService(ctx: Context): Disposer {
    if (ctx.keys().includes(CRSI_SERVICE_KEY)) {
      const existing = ctx.get<CrsiServiceHandle>(CRSI_SERVICE_KEY)
      existing?.dispose?.()
    }
    return ctx.effect(() => {
      const mounted = ctx.mount(createCrsiService(this.getCrsiServiceDeps()))
      if (mounted.status() === 'failed') {
        throw new Error(
          `Vajra alignment failed while mounting CRSI service: ${mounted.error?.message ?? 'mount failed'}`,
        )
      }
      return () => mounted.dispose()
    })
  }

  private detachVajraEventContext(): void {
    if (this.vajraEventDisposer) {
      try {
        this.vajraEventDisposer()
      } catch {
        // Teardown is best-effort; a broken service must not wedge the engine.
      }
      this.vajraEventDisposer = undefined
    }
    if (this.ownsVajraEventContext && this.vajraEventContext) {
      try {
        this.vajraEventContext.dispose()
      } catch {
        // ignore
      }
    }
    this.vajraEventContext = undefined
    this.ownsVajraEventContext = false
  }

  /** 未由入口注入 Vajra Context 时，用私有 Context 承载同一套 CRSI 事件服务。 */
  private getVajraEventContext(): Context {
    if (!this.vajraEventContext) {
      const ctx = new Context()
      ctx.provide(CONSTITUTION_KEY, createConstitution(this.getConstitutionLoader()))
      this.vajraEventContext = ctx
      this.ownsVajraEventContext = true
      this.vajraEventDisposer = this.attachCrsiService(ctx)
    }
    return this.vajraEventContext
  }

  private getCrsiServiceDeps(): CrsiServiceDeps {
    return {
      autoMemory: () => this.getAutoMemory(),
      effectivenessTracker: () => this.getEffectivenessTracker(),
      gate: () => this.getToolGateDeps(),
    }
  }

  /** The CRSI feature flags currently in effect (undefined = all defaults on). */
  getCrsiConfig(): Partial<CrsiConfig> | undefined {
    return this.crsiConfig
  }

  /** Pending task notifications from background agents (cleared after draining). */
  private pendingTaskNotifications: Array<StreamChunk> = []

  /**
   * Tool calls this turn held back because `auto` mode's safety check could not
   * run (classifier unreachable, timed out, or unreadable) — **not** a policy
   * refusal. Reset at the start of every `process()` turn.
   *
   * The distinction matters to automation: in `-p` the turn can otherwise end
   * with exit 0 and a result that quietly lacks the action nobody checked. The
   * count is exposed through `getUncheckedActionCount()` so the print renderer
   * can turn that into a non-zero exit.
   */
  private uncheckedActionCount = 0

  /** Track files touched by tools for rules matching. */
  private trackTouchedFile(toolName: string, params: Record<string, unknown>): void {
    if (toolName === 'Bash') {
      // A single-file `cat`/`head`/`sed -n`/`grep` reads the same file the Read
      // tool would, so the rules scoped to it have to see that path too. Reuses
      // the extractor the permission layer already runs for Bash↔Read/Write rule
      // bridging rather than a second, drifting spelling of "which paths did this
      // command touch" — it already covers redirects, `$()`/backtick
      // substitutions, `bash -c` payloads and `~`/`$HOME` expansion.
      const command = params.command
      if (typeof command !== 'string') return
      const access = extractBashFileAccess(command)
      for (const p of [...access.read, ...access.write]) this.touchedFiles.add(p)
      return
    }
    if (toolName === 'ApplyPatch') {
      for (const p of writtenPathsFor(toolName, params)) this.touchedFiles.add(p)
      return
    }
    const fileTools = ['Read', 'Write', 'Edit', 'Glob', 'Grep']
    if (!fileTools.includes(toolName)) return
    const filePath = (params.file_path || params.path || params.file) as string | undefined
    if (filePath && typeof filePath === 'string') {
      this.touchedFiles.add(filePath)
    }
  }

  /** Count a successful file write for the review gate. */
  private recordWrite(path: string): void {
    this.reviewWriteOps++
    this.turnWrites.add(path)
    this.turnWriteEvents.push({ path, seq: ++this.turnOpSeq })
  }

  /** Record an observed Bash command (success or failure) for the verification baseline. */
  private recordCommand(command: string, ok: boolean): void {
    this.turnCommands.push({ command, ok, seq: ++this.turnOpSeq })
  }

  /** Wire the verification baseline. Absent/disabled means it never runs. */
  setVerificationBaseline(config: VerificationBaselineConfig): void {
    this.verificationConfig = config
  }

  /** Wire the review gate. Absent/disabled means the gate never runs. */
  setReviewGate(config: ReviewGateConfig): void {
    this.reviewGate = config
  }

  /**
   * Tell the UI when the reviewer starts and stops.
   *
   * The gate runs *after* the answer is already on screen, and its sub-agent
   * makes its own round trips — so a turn that is still working looks exactly
   * like a finished one. Without this signal the user's only clue is the
   * generic loading spinner, and submitting the next message aborts the review.
   */
  setReviewActivityListener(listener: ((active: boolean) => void) | null): void {
    this.reviewActivityListener = listener ?? undefined
  }

  /**
   * Inject path-scoped context for the files touched this round: matching rules
   * (`.mipham/rules/*.md`) and any nested instruction files (`CLAUDE.md` and
   * friends) that were not part of the startup chain.
   *
   * Both halves ride the same trigger on purpose — a rule file and a nested
   * `CLAUDE.md` are the same kind of thing (the loader labels the level
   * "Directory Rules"), and a path that activates one almost always activates
   * the other. They also share the call-timing constraint below.
   *
   * Must run **after** every `tool_result` of the round has been appended:
   * `injectContext` pushes a user message, and landing it between an assistant
   * `tool_use` and its paired user `tool_result` breaks the pairing.
   */
  private injectRules(): void {
    if (this.touchedFiles.size === 0) return
    const files = Array.from(this.touchedFiles)
    this.touchedFiles.clear()

    if (this.rulesLoader) {
      const block = this.rulesLoader.buildContextBlock(files)
      if (block) this.context.injectContext('rules', block)
    }

    const nested = this.instructionsLoader?.loadForPaths(files, process.cwd())
    if (nested) this.context.injectContext('directory-rules', nested)
  }

  /**
   * Offer the CRSI lessons **recall nudge** after a failed tool call.
   *
   * 为什么落点是「工具失败」而不是更早设想的会话开始/压缩后：那两处指针都是**刚生成的**
   * （`/resume` 会重跑 `setSystemPrompt()`），在那里再说一遍「你可以去读教训」只是在复述
   * 指针本身，却要每次会话都付。工具失败是唯一一个「系统提示没说过、且与当前事件绑定」
   * 的时机 —— 这次失败可能有一条教训正好覆盖它。
   *
   * 与 {@link injectRules} 同形（含**同一个调用时机约束**）：必须在本轮 tool_result 都
   * 追加完**之后**才注入。`injectContext` 推的是一条 user 消息，插进 assistant 的
   * `tool_use` 与配对的 user `tool_result` 之间会把消息配对打断。
   *
   * 每会话最多一次：失败循环里同一条命令重试十次就是十次注入。代价是首个失败若不具
   * 代表性，这次机会就用掉了 —— 可接受，因为指针常驻、代理随时仍可去读。
   */
  /**
   * Inject a bounded reminder when open tasks have not been touched for N
   * tool rounds. Default off and non-blocking; after emitting, the counter
   * resets so the reminder is periodic, not repeated on every round.
   */
  private maybeInjectStaleTaskReminder(): void {
    if (!this.staleTaskReminder) return
    if (this.turnsSinceTaskUpdate < this.staleTaskReminderTurns) return
    let tasks: ReturnType<typeof getTasks> = []
    try {
      tasks = getTasks(this.sessionId)
    } catch {
      return
    }
    const open = tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress')
    if (
      !shouldEmitStaleTaskReminder({
        enabled: this.staleTaskReminder,
        turnsSinceTaskUpdate: this.turnsSinceTaskUpdate,
        openTasks: open.length,
        threshold: this.staleTaskReminderTurns,
      })
    ) {
      return
    }
    this.context.injectContext(
      STALE_TASK_REMINDER_SOURCE,
      formatStaleTaskReminder(open, this.turnsSinceTaskUpdate),
    )
    this.turnsSinceTaskUpdate = 0
  }

  private injectLessonNudge(): void {
    if (!this.pendingToolFailure) return
    this.pendingToolFailure = false
    if (this.lessonNudgeOffered) return
    const nudge = this.instructionsLoader?.crsiLessonNudgeText() ?? ''
    if (!nudge) return
    this.lessonNudgeOffered = true
    this.context.injectContext('crsi-revisit', nudge)
  }

  /**
   * 本轮成功写入的文件交给 LSP 自动诊断（仅 `autoDiagnostics: true` 时真的跑）。
   *
   * 只在写之后说话 —— 没有写入的回合连配置都不读，免得每轮白拉起语言服务器。
   * 与 {@link injectRules} 同一个时机约束：必须在所有 `tool_result` 追加之后；
   * 诊断是 advisory，配置错误 / server 起不来 / 超时一律吞掉，不能打断回合
   * （「不可用」的如实报告由显式的 Diagnostics 工具承担）。
   */
  private async injectLspDiagnostics(paths: string[], signal?: AbortSignal): Promise<void> {
    if (paths.length === 0 || signal?.aborted) return
    try {
      const text = await collectAutoDiagnostics(process.cwd(), [...new Set(paths)])
      if (text && !signal?.aborted) this.context.injectContext('lsp-diagnostics', text)
    } catch {
      // Diagnostics are advisory; a broken config or server must not break the turn.
    }
  }

  /**
   * Drain pending background task notifications.
   * Call this after tool execution to surface completed/failed background agent results.
   * Returns an array of StreamChunks that can be yielded in a generator.
   */
  drainTaskNotifications(): StreamChunk[] {
    const bgRegistry = getBackgroundAgentRegistry()
    const tasks = bgRegistry.list()
    const chunks: StreamChunk[] = []

    // Mirror every background task into Agent View — including the running ones,
    // which the loop below deliberately skips. The panel previously carried only
    // `/bg` and `/fork` rows, so a background sub-agent spawned by the Agent tool
    // (the default) was invisible in it for its whole lifetime. Projecting from
    // the registry rather than from each spawn site means every present and future
    // producer is covered by one call.
    this.agentViewManager?.syncBackgroundTasks(tasks)

    for (const task of tasks) {
      if (task.status === 'running') continue

      // Check if we've already notified for this task
      const alreadyNotified = this.pendingTaskNotifications.some(
        (n) => n.taskNotification?.taskId === task.id,
      )
      if (alreadyNotified) continue

      const chunk: StreamChunk = {
        type: 'task_notification',
        taskNotification: {
          taskId: task.id,
          status: task.status as 'completed' | 'failed',
          description: task.description,
          content: task.result,
          error: task.error,
        },
      }

      this.pendingTaskNotifications.push(chunk)
      chunks.push(chunk)
    }

    return chunks
  }

  /** Set the session goal for goal-driven execution. */
  setGoal(
    goal: string,
    opts?: { verifyScript?: string; verifySkill?: string; decompose?: boolean },
  ): void {
    this.goal = goal
    this.goalVerifyScript = opts?.verifyScript
    this.goalVerifySkill = opts?.verifySkill
    this.goalDecompose = opts?.decompose ?? false
    this.goalSubtasks = []
  }

  /** Get current goal state for status display. */
  getGoalState(): {
    goal?: string
    verifyScript?: string
    verifySkill?: string
    decompose: boolean
    subtasks: string[]
  } {
    return {
      goal: this.goal,
      verifyScript: this.goalVerifyScript,
      verifySkill: this.goalVerifySkill,
      decompose: this.goalDecompose,
      subtasks: this.goalSubtasks,
    }
  }

  /** Register subtasks created via decomposition. */
  addGoalSubtask(taskId: string): void {
    this.goalSubtasks.push(taskId)
  }

  /** Get the last assistant text content. */
  getLastAssistantContent(): string | undefined {
    return this.lastAssistantContent
  }

  /** Wire LLM-based conversation summarization into the context manager. */
  setupContextSummarizer(): void {
    this.context.setSummarizer(async (messages, heading, signal) => {
      const text = messages.map((m) => renderMessageForSummary(m)).join('\n')
      // A summary is an auxiliary call: honour config.auxiliaryModels.compaction,
      // otherwise the model that last answered (switching to a smaller-window
      // model must not strand compaction), otherwise the active model.
      const target = this.summaryTarget()

      // Build a minimal system prompt for summarization
      const summaryPrompt = `You are a conversation summarizer. Create a concise summary (1-3 paragraphs) of this conversation excerpt. Focus on: key topics discussed, decisions made, code changes mentioned, and open questions. Heading: ${heading}`

      const shrinkSummaryText = (input: string): string => {
        if (input.length <= 1000) return input
        const keep = Math.floor(input.length / 2)
        const headLen = Math.ceil(keep * 0.6)
        let tailStart = input.length - (keep - headLen)
        if (tailStart > 0) {
          const code = input.charCodeAt(tailStart)
          if (code >= 0xdc00 && code <= 0xdfff) tailStart -= 1
        }
        return `${safeSlice(input, headLen)}\n…[${input.length - keep} characters omitted to fit the summary model's context window]…\n${input.slice(tailStart)}`
      }
      const MAX_SUMMARY_SHRINKS = 3

      // Collect full summary text from streaming response. `truncated` is
      // carried out with the text: the providers already set it when the model
      // hits its output ceiling (anthropic.ts / openai-compat.ts), and a
      // summary that stopped mid-sentence must not be re-injected as complete.
      const streamSummary = async (
        prompt: string,
        summaryMessages: Array<{ role: 'user' | 'assistant'; content: string }>,
      ): Promise<{ text: string; truncated: boolean; overflow: boolean }> => {
        let out = ''
        let truncated = false
        let overflow = false
        try {
          for await (const chunk of this.llmChat({
            model: target.model,
            ...(target.provider ? { provider: target.provider } : {}),
            // The instruction goes in `systemPrompt`, **not** as a `system` message
            // in the array. A system *entry* is a header, and the providers do not
            // agree on one that arrives inside `messages`: anthropic drops every
            // system entry (its protocol wants the top-level param, anthropic.ts),
            // so the array form reached the OpenAI-compatible providers and no one
            // else — the summarizer's instruction was missing for anthropic users
            // while it worked here. `systemPrompt` is the one spelling both read.
            systemPrompt: prompt,
            messages: summaryMessages,
            maxTokens: 2000,
            // Inherit the session's reasoning effort so a reasoning provider does
            // not rebuild its prompt cache with a different effort on the summary
            // call (DeepSeek Harness 0.4.0-alpha.3 parity).
            effort: this.effort,
            // An interrupt has to reach *this* call too. Summarising a long
            // conversation is a full model round trip; without the signal, Ctrl+C
            // arrives at the compaction step and simply waits for it to finish
            // before the turn can stop.
            signal,
          })) {
            if (chunk.type === 'text' && chunk.content) {
              out += chunk.content
            }
            if (chunk.type === 'stop') {
              truncated = chunk.truncated === true
              break
            }
            if (chunk.type === 'error') {
              overflow = isContextOverflowError(chunk.error)
              break
            }
          }
        } catch (err) {
          if (isAbortError(err) || !isContextOverflowError(String(err))) throw err
          overflow = true
        }
        return { text: out, truncated, overflow }
      }

      // A summary request that overflows the target model's window is shrunk
      // and retried (bounded) instead of collapsing straight to the placeholder.
      const requestWithShrink = async (
        prompt: string,
        build: (input: string) => Array<{ role: 'user' | 'assistant'; content: string }>,
      ): Promise<{ text: string; truncated: boolean }> => {
        let input = text
        let result = { text: '', truncated: false, overflow: false }
        for (let attempt = 0; attempt <= MAX_SUMMARY_SHRINKS; attempt++) {
          result = await streamSummary(prompt, build(input))
          if (!result.overflow) break
          if (signal?.aborted) break
          const next = shrinkSummaryText(input)
          if (next === input) break
          input = next
        }
        return { text: result.text, truncated: result.truncated }
      }

      const requestSummary = (prompt: string) =>
        requestWithShrink(prompt, (input) => [{ role: 'user', content: input }])

      // Ask for the rest rather than let a cut-off summary stand as the whole
      // record. One continuation only: a model still at the ceiling after that
      // gets an explicit marker, so the summary never silently claims
      // completeness (CC 2.1.346-008).
      const continueSummary = (previous: string) =>
        requestWithShrink(summaryPrompt, (input) => [
          { role: 'user', content: input },
          { role: 'assistant', content: previous },
          {
            role: 'user',
            content:
              'Continue the summary from exactly where it stopped. Do not repeat what you already wrote.',
          },
        ])

      let summary = ''
      let summaryTruncated = false
      try {
        const first = await requestSummary(summaryPrompt)
        summary = first.text
        summaryTruncated = first.truncated
      } catch {
        // A round trip that failed outright is not retried into: the same
        // provider will fail the same way. Falls through to the placeholder.
      }

      // 回复里没有摘要（这一趟只回了工具调用 / 空文本）时**再问一次**，而不是
      // 立刻把整段历史换成一个「已省略」占位符：那一步是不可逆的，而模型这一次
      // 什么都没写通常只是没把话放在正文里。第二次把要求说得更死（只要摘要正文），
      // 因为同一个提示重发一遍只会得到同一个空回复。
      if (!summary.trim() && !signal?.aborted) {
        try {
          const second = await requestSummary(
            `${summaryPrompt}\n\nReturn only the summary text itself — no tool calls, no preamble.`,
          )
          summary = second.text
          summaryTruncated = second.truncated
        } catch {
          // Still nothing usable: the placeholder below is honest about it.
        }
      }

      if (summaryTruncated && summary.trim() && !signal?.aborted) {
        try {
          const next = await continueSummary(summary)
          if (next.text.trim()) summary = `${summary.trimEnd()}\n${next.text.trimStart()}`
          summaryTruncated = next.truncated
        } catch {
          // Keep truncated=true: the marker below still says this is not the
          // whole record.
        }
      }
      if (summaryTruncated && summary.trim()) {
        summary += '\n…[summary ended at the model output limit]'
      }

      // Surrogate-safe: this string lands in the JSONL transcript, where a lone
      // half-pair makes the serializer emit an invalid escape and strict parsers
      // reject the entire line.
      return safeSlice(summary, 8000) || t('system.context.omitted')
    })
  }

  getPermission(): PermissionSystem {
    return this.permission
  }

  getUsageTracker(): UsageTracker {
    return this.usageTracker
  }

  /**
   * Live cost-cap state (`--max-cost` / `limits.maxCost`); undefined when uncapped.
   *
   * A per-session ledger wins: the daemon shares one registry across sessions,
   * so the registry's own cap (if any) is not this session's spending.
   */
  getBudgetStatus(): BudgetStatus | undefined {
    return this.sessionBudget?.status() ?? this.registry.getBudgetStatus()
  }

  /**
   * Install this session's spending ledger.
   *
   * Needed where one `ProviderRegistry` serves many sessions: a cap on the
   * registry would be a machine-wide total, and an engine rebuilt after idle
   * eviction would otherwise start over at zero. The interactive CLI keeps its
   * cap on the registry instead (`index.tsx`) — that process is one session.
   */
  setSessionBudget(budget: CostBudget): void {
    this.sessionBudget = budget
  }

  /**
   * How many tool calls the turn just ended held back because `auto` mode's
   * safety check could not run. Zero is the ordinary case.
   */
  getUncheckedActionCount(): number {
    return this.uncheckedActionCount
  }

  /**
   * A chat seam that goes through `llmChat`, so anything handed an `Llm`
   * (sub-agents, tools, the review gate) is charged to this session's ledger
   * exactly like the main loop. Handing out `this.llm` directly would let those
   * paths spend without it.
   */
  getChatSeam(): Llm {
    return { chat: (req) => this.llmChat(req) }
  }

  /**
   * Record one model request's reported usage into the session tracker.
   *
   * `process()` records its own first round with per-tool attribution; the
   * tool-continuation rounds, the output-limit continuation and the forced
   * summary at the round budget are issued elsewhere — all of them are billed,
   * and none of them used to reach the tracker `/cost` reads.
   */
  private recordStreamUsage(usage: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
  }): void {
    if (
      usage.input === 0 &&
      usage.output === 0 &&
      usage.cacheRead === 0 &&
      usage.cacheWrite === 0
    ) {
      return
    }
    this.usageTracker.recordApiUsage(usage.input, usage.output, 'chat')
    if (usage.cacheRead > 0 || usage.cacheWrite > 0) {
      this.usageTracker.recordCacheUsage(usage.cacheRead, usage.cacheWrite)
    }
  }

  async *process(userInput: string, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
    // v2.1.229 alignment: reject whitespace-only messages before they reach the
    // provider API (which would otherwise 400 on an empty/blank message).
    if (!userInput.trim()) return

    // Per-turn count; the print renderer reads it right after this turn ends.
    this.uncheckedActionCount = 0

    // A new user message is a fresh intent — one identical tool call per turn
    // is not a stuck loop.
    this.stuckState = INITIAL_STUCK_STATE

    // Review gate state is per turn: a new user message starts a new write
    // generation, so a gate that passed the previous turn runs again if this
    // one writes files.
    this.reviewTurnGeneration++
    this.reviewWriteOps = 0
    this.turnWrites.clear()
    this.turnCommands = []
    this.turnWriteEvents = []
    this.turnOpSeq = 0
    this.baselineReport = undefined
    this.verificationBlocked = false
    this.reviewRounds = 0
    this.reviewedAtOps = -1
    this.turnPrompt = userInput
    this.lastReviewFindings = undefined

    // Poll for cross-session messages before each turn
    await this.pollCrossSessionInbox()
    // Drain in-memory bus messages (same-process SendMessage + cross-session re-posts)
    this.drainInboundMessages()

    // Fire UserPromptSubmit hooks before processing
    if (this.hookEngine) {
      const submitResult = await this.hookEngine.executeUserPromptSubmit(userInput, this.sessionId)
      // `systemMessage` is the hook's channel to the operator — show it here
      // rather than folding it into model context.
      if (submitResult.systemMessage) {
        yield { type: 'warning', content: submitResult.systemMessage }
      }
      if (submitResult.additionalContext) {
        this.context.addMessage({
          role: 'user',
          content: `[Hook context]: ${submitResult.additionalContext}`,
        })
      }
      if (!submitResult.allowed) {
        yield {
          type: 'error',
          error: submitResult.reason || t('errors.user_input_blocked'),
        }
        return
      }
    }
    for (const warning of this.takeHookWarnings()) {
      yield { type: 'warning', content: warning }
    }

    // Add user message to context
    this.context.addMessage({ role: 'user', content: userInput })
    // 数字出处判定的本轮基准：用户这句话本身是合法出处，一次质疑也只给一回。
    this.currentTurnInput = userInput
    this.numberNudgeSent = false

    // ── Restore point for `/rewind` ──
    // Taken **here** — the prompt is in history, none of the reply is. That is what
    // makes `/rewind` ("Undo last AI turn") mean what it says: the prompt survives,
    // the answer and its tool results go. A checkpoint taken at the *end* of a turn
    // already contains that turn's reply, so restoring it is a no-op and nothing
    // but an older turn is reachable. One site covers every entry point — the TUI,
    // `/loop` turns, goal mode (`processWithGoal` delegates here) and daemon
    // sessions — so no caller can be the one that forgot.
    this.context.saveCheckpoint('pre-turn')

    // Check compaction before processing
    const overBudget = this.context.needsCompaction()
    if (!overBudget) {
      // The streak is over; a later overflow may warn again.
      this.autoCompactGaveUp = false
    }
    if (overBudget) {
      const compact = await this.compactWithHooks('conversation summary', signal)
      if (compact.blocked) {
        yield { type: 'warning', content: `Compaction skipped: ${compact.reason}` }
      } else if (this.context.needsCompaction() && !this.autoCompactGaveUp) {
        // Compaction ran every pass and the conversation is still over: the prompt
        // half or one huge message is the oversized part, and no further automatic
        // pass can fix it. Say so once instead of resending a request the provider
        // will reject, turn after turn (CC 2.1.336 "says when automatic compaction
        // gives up").
        this.autoCompactGaveUp = true
        yield {
          type: 'warning',
          content:
            'Auto-compaction could not bring this conversation under its context budget — ' +
            'the system prompt alone may exceed it, or one message is larger than the ' +
            'remaining room. Start a new session (/clear) or remove large attachments.',
        }
      }
    }

    const systemPrompt = applyUltracodeMode(this.context.getSystemPrompt(), this.ultracode)
    const messages = this.context.getMessages()
    const toolDefs = this.getToolDefinitions()
    this.recordTrajectorySnapshot(systemPrompt, toolDefs, 'turn')

    // ── PreInference DLP checkpoint ──
    if (isInferenceHookEnabled(this.inferenceHookConfig)) {
      const hookConfig = this.inferenceHookConfig!
      const provider = this.registry.getActive().config.id
      const model = this.registry.getActiveModel()
      const request = buildRequest(
        messages,
        this.sessionId,
        provider,
        model,
        hookConfig.organization_id,
      )
      const verdict = await sendInferenceCheck(hookConfig, request)
      if (!verdict.allowed) {
        yield {
          type: 'error',
          error: verdict.reason || t('errors.dlp_blocked'),
        }
        return
      }
    }

    let assistantContent = ''
    let reasoningContent = ''
    let thinkingContent = ''
    // 本轮为什么被截断。`'max_tokens'` 可续写，`'connection'`/未知不可 —— 见
    // `continueMaxTokensTurn`。
    let truncationCause: 'max_tokens' | 'connection' | undefined
    let turnApiInputTokens = 0
    let turnApiOutputTokens = 0
    let turnApiCacheReadTokens = 0
    let turnApiCacheWriteTokens = 0
    const turnStart = Date.now()
    const toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }> = []

    // Stream model response — under the same turn budget the continuation rounds
    // use, so the *first* request of a turn cannot outlive it either.
    const budget: TurnBudget = { last: performance.now(), hit: false }
    try {
      for await (const chunk of this.streamUnderTurnBudget(budget, signal, (innerSignal) =>
        this.chatWithFallback(
          messages,
          systemPrompt,
          toolDefs.length > 0 ? toolDefs : undefined,
          innerSignal,
        ),
      )) {
        yield chunk

        if (chunk.restart) {
          // A retried turn: everything the failed attempt accumulated is
          // superseded. Drop it here or `toolUses` would carry both attempts'
          // calls and each would execute (see `restart` in StreamChunk).
          assistantContent = ''
          reasoningContent = ''
          thinkingContent = ''
          toolUses.length = 0
          truncationCause = undefined
          // Usage is part of "everything": a provider reports tokens as the
          // stream runs, so the attempt that failed had already added its
          // share before `restart` arrived. Keeping it charges the retried
          // reply twice in `/usage` and in every per-tool attribution.
          turnApiInputTokens = 0
          turnApiOutputTokens = 0
          turnApiCacheReadTokens = 0
          turnApiCacheWriteTokens = 0
        }

        if (chunk.type === 'error') {
          // #23: client-generated errors are system lines, not model output —
          // store as `system` so resume renders an error line (⚠) rather than
          // attributing the failure to the assistant.
          this.context.addMessage({
            role: 'system',
            content: t('errors.model_error', { error: formatFailure(chunk.error) }),
          })
          return
        }

        if (chunk.type === 'text' && chunk.content) {
          assistantContent += chunk.content
          this.context.recordChunk(chunk.content)
        }

        if (chunk.reasoning_content) {
          reasoningContent += chunk.reasoning_content
        }

        if (chunk.type === 'thinking' && chunk.thinking) {
          thinkingContent += chunk.thinking
        }

        if (chunk.type === 'tool_use' && chunk.toolUse) {
          toolUses.push({
            id: chunk.toolUse.id,
            name: chunk.toolUse.name,
            input: chunk.toolUse.input,
          })
        }

        if (chunk.type === 'usage' && chunk.inputTokens !== undefined) {
          // Accumulate API-reported token counts for this turn
          turnApiInputTokens += chunk.inputTokens
          turnApiOutputTokens += chunk.outputTokens || 0
          turnApiCacheReadTokens += chunk.cacheReadTokens ?? 0
          turnApiCacheWriteTokens += chunk.cacheWriteTokens ?? 0
        }

        if (chunk.type === 'stop' && chunk.truncated) {
          // Absent cause = the provider cannot tell; treat it as a connection cut.
          truncationCause = chunk.truncationCause ?? 'connection'
        }
      }

      // Output-limit cut: ask once for the rest, then commit the joined text.
      // Only when nothing else already ended the round — a cut with tool calls
      // pending has a half-formed call, and a hit budget has its own notice.
      if (truncationCause === 'max_tokens' && !budget.hit && !signal?.aborted) {
        if (toolUses.length === 0 && assistantContent) {
          yield { type: 'warning', content: t('errors.turn_continuing') }
          const acc = { text: assistantContent, reasoning: reasoningContent }
          yield* this.continueMaxTokensTurn(messages, systemPrompt, acc, budget, signal)
          assistantContent = acc.text
        } else {
          yield { type: 'warning', content: t('errors.turn_truncated_limit') }
        }
      }

      // Commit the assistant turn **once, after the stream** — not on each `stop`
      // chunk. Two reasons, both real:
      //  1. The commit used to hang off `chunk.type === 'stop'`, but an ordinary
      //     OpenAI-compatible turn emits `stop` twice: once on
      //     `finish_reason: "stop"` and again on the trailing `[DONE]`
      //     (`openai-compat.ts`). Committing on each added the same assistant
      //     message to context twice — the model then saw its own answer doubled.
      //     `continueWithTools` already commits after its loop; this matches it.
      //  2. A retried turn re-streams (`restart`), so an attempt that is about to
      //     be discarded must not have committed anything yet — otherwise the
      //     reasoning-only retry in `chatWithFallback` would leave the blank turn
      //     in context beside the answer that replaced it.
      if (assistantContent || reasoningContent || thinkingContent) {
        const contentBlocks: import('../shared/types').ContentBlock[] = []
        if (thinkingContent) {
          contentBlocks.push({ type: 'thinking', thinking: thinkingContent })
        }
        if (assistantContent) {
          contentBlocks.push({ type: 'text', text: assistantContent })
        }
        const msg: import('../shared/types').Message = {
          role: 'assistant',
          content: thinkingContent ? contentBlocks : assistantContent || '',
        }
        if (reasoningContent) msg.reasoning_content = reasoningContent
        this.context.addMessage(msg)
      }
    } catch (err) {
      if (isAbortError(err)) {
        // User interrupted — keep partial content, stop gracefully
        if (assistantContent || reasoningContent || thinkingContent) {
          const contentBlocks: import('../shared/types').ContentBlock[] = []
          if (thinkingContent) {
            contentBlocks.push({ type: 'thinking', thinking: thinkingContent })
          }
          if (assistantContent) {
            contentBlocks.push({ type: 'text', text: assistantContent })
          }
          const msg: import('../shared/types').Message = {
            role: 'assistant',
            content: thinkingContent ? contentBlocks : assistantContent || '',
          }
          if (reasoningContent) msg.reasoning_content = reasoningContent
          this.context.addMessage(msg)
        }
        yield { type: 'stop' }
        return
      }
      yield { type: 'error', error: String(err) }
      return
    }

    // The round was cut short by the turn budget. The partial answer is already
    // committed above; the warning and `stop` are already on the wire, so nothing
    // may follow them — least of all a tool call from an interrupted round.
    if (budget.hit) return

    // Record the provider's cached prefix (all messages except the newest)
    // for cache-aware microcompaction.
    if (messages.length >= 2) {
      this.context.markCached(messages.slice(0, -1))
    }

    // Track last assistant content for goal checking
    if (assistantContent) {
      this.lastAssistantContent = assistantContent
    }

    // Analyze user message for memory-worthy content after AI response
    if (assistantContent && userInput) {
      try {
        analyzeForMemory(userInput, getMemoryManager())
      } catch {
        // memory analysis is non-critical
      }
    }

    // Execute any tools that were requested
    const toolCallRecords: ToolCallRecord[] = []
    const writtenThisRound: string[] = []
    const roundResults = await this.executeToolRound(toolUses, signal)
    for (const warning of this.takeHookWarnings()) {
      yield { type: 'warning', content: warning }
    }
    for (let index = 0; index < toolUses.length; index++) {
      const toolUse = toolUses[index]!
      const { result, durationMs } = roundResults[index]!
      // 判据取 `result.success`，不取「有没有抛」：失败返回有八种形状（未知工具、
      // 权限拒绝、cwd 已删…），全都在这里汇成同一个 `success: false`。
      if (!result.success) this.pendingToolFailure = true
      if (result.success) writtenThisRound.push(...writtenPathsFor(toolUse.name, toolUse.input))
      yield {
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: result.success ? result.content : result.error || result.content,
        isError: !result.success,
        notRun: result.notRun === true,
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      }

      // Collect tool call record for CRSI auto-reflection
      toolCallRecords.push({
        name: toolUse.name,
        input: toolUse.input,
        success: result.success,
        error: result.success ? undefined : result.error || 'Unknown error',
        durationMs,
      })

      // Add tool use + result to context
      // DeepSeek V4 thinking mode requires reasoning_content on every assistant message
      this.context.addMessage({
        role: 'assistant',
        content: [{ type: 'tool_use', id: toolUse.id, name: toolUse.name, input: toolUse.input }],
        reasoning_content: '',
      })
      this.context.addToolResult(toolUse.id, result)
    }

    // Automatic language-server check for files this round wrote (opt-in).
    await this.injectLspDiagnostics(writtenThisRound, signal)

    // ── CRSI reflection through Vajra events (mounted CRSI service subscribes) ──
    if (toolCallRecords.length > 0) {
      await emitCrsiTurnComplete(this.getVajraEventContext(), {
        sessionId: this.sessionId,
        userMessage: userInput,
        assistantContent,
        toolCalls: toolCallRecords,
        modelProvider: this.registry.getActive().config.id,
        modelId: this.registry.getActiveModel(),
        turnDurationMs: turnStart ? Date.now() - turnStart : 0,
      })
    }

    // Record API token usage for this turn, attributed to executed tools
    if (
      turnApiInputTokens > 0 ||
      turnApiOutputTokens > 0 ||
      turnApiCacheReadTokens > 0 ||
      turnApiCacheWriteTokens > 0
    ) {
      if (toolUses.length > 0) {
        // Attribute tokens equally across all tools invoked this turn
        const perTool = toolUses.length
        for (const tu of toolUses) {
          this.usageTracker.recordApiUsage(
            Math.round(turnApiInputTokens / perTool),
            Math.round(turnApiOutputTokens / perTool),
            tu.name,
          )
        }
      } else {
        this.usageTracker.recordApiUsage(turnApiInputTokens, turnApiOutputTokens, 'chat')
      }
      // Cache buckets are session-level: a cached prefix is shared context, not
      // a cost any single tool in this turn caused.
      if (turnApiCacheReadTokens > 0 || turnApiCacheWriteTokens > 0) {
        this.usageTracker.recordCacheUsage(turnApiCacheReadTokens, turnApiCacheWriteTokens)
      }
    } else {
      // Fallback: API doesn't report usage — use char-based estimate
      const estimated = Math.round((assistantContent.length + userInput.length) / 4)
      if (toolUses.length > 0) {
        for (const tu of toolUses) {
          this.usageTracker.recordEstimatedUsage(Math.round(estimated / toolUses.length), tu.name)
        }
      }
    }

    // Inject path-scoped rules for touched files
    this.injectRules()

    // Offer the CRSI recall nudge if this round had a failed tool call.
    this.injectLessonNudge()

    // Opt-in stale Task-list reminder (no-op unless harness.staleTaskReminder).
    this.maybeInjectStaleTaskReminder()

    // Drain task notifications after tool execution
    for (const chunk of this.drainTaskNotifications()) {
      yield chunk
    }

    // If tools were executed, recursively continue the conversation — with what
    // is left of the turn's budget after the round just spent here.
    if (toolUses.length > 0) {
      yield* this.continueWithTools(signal, this.maxToolTurns - 1)
      return
    }

    // Fire Stop hooks when AI finishes with no tool calls
    yield* this.checkStopHook(signal, this.maxToolTurns - 1)

    // Final drain of task notifications
    for (const chunk of this.drainTaskNotifications()) {
      yield chunk
    }
  }

  async *processWithGoal(input: string, signal?: AbortSignal): AsyncGenerator<StreamChunk> {
    let loop = 0
    while (loop < this.maxGoalLoops) {
      // An aborted turn (Esc, usage limit) must not start another goal round.
      // The old loop kept going after `process()` returned on abort, so a /goal
      // could restart itself after the user had stopped it (CC 2.1.354-049).
      if (signal?.aborted) return
      yield* this.process(input, signal)
      loop++
      if (signal?.aborted) return

      if (!this.goal) break

      // Build verification prompt based on mode
      const checkMsg = this.buildGoalCheckMessage()

      // If using script verification, run the script instead of asking AI
      if (this.goalVerifyScript) {
        const passed = await this.runScriptVerification()
        if (signal?.aborted) return
        if (passed) {
          yield {
            type: 'text',
            content: t('system.goal.verified', { script: this.goalVerifyScript }),
          }
          break
        }
        // Script failed — continue looping
        yield {
          type: 'text',
          content: t('system.goal.failed_continuing', { loop: String(loop) }),
        }
        continue
      }

      // If using skill verification, delegate to the skill
      if (this.goalVerifySkill) {
        yield {
          type: 'text',
          content: t('system.goal.running_skill', { skill: this.goalVerifySkill }),
        }
        yield* this.process(checkMsg, signal)
        if (signal?.aborted) return
        if (this.lastAssistantContent?.includes('VERIFIED')) break
        continue
      }

      // Default: ask AI YES/NO
      yield* this.process(checkMsg, signal)
      if (signal?.aborted) return
      if (this.lastAssistantContent?.includes('YES')) break
    }

    if (loop >= this.maxGoalLoops) {
      yield {
        type: 'text',
        content: t('system.goal.max_loops', { max: String(this.maxGoalLoops) }),
      }
    }
  }

  /** Build the goal verification prompt. */
  private buildGoalCheckMessage(): string {
    if (this.goalVerifyScript) {
      return `Run the verification script "${this.goalVerifyScript}" to check: ${this.goal}`
    }
    if (this.goalVerifySkill) {
      return `Use the skill "${this.goalVerifySkill}" to verify: ${this.goal}. If the goal is achieved, respond with VERIFIED. Otherwise explain what's missing.`
    }
    return `Has this goal been achieved? "${this.goal}" Answer YES or NO with reason.`
  }

  /** Run a shell script for goal verification. */
  private async runScriptVerification(): Promise<boolean> {
    if (!this.goalVerifyScript) return false
    try {
      const { spawnSync } = await import('node:child_process')
      const { resolveSafe } = await import('../security/path')
      // Validate the script path is within the workspace before execution
      const safePath = resolveSafe(process.cwd(), this.goalVerifyScript)
      const result = spawnSync(safePath, [], { timeout: 30000, stdio: 'pipe' })
      return result.status === 0 // exit code 0 = success
    } catch {
      return false // non-zero exit or path rejection = not yet achieved
    }
  }

  /**
   * Stream one model round under the turn's stall budget — and *interrupt* it
   * when the budget runs out.
   *
   * The budget used to be a plain `if` at the top of the round loop, so it could
   * only ever fire *between* rounds. A request that never returns — no error, no
   * read timeout, nothing — therefore had nothing above it, and the turn waited
   * forever with the user looking at a spinner. Nothing below this layer bounds
   * it either: the provider's read timeout measures socket silence, and a
   * gateway that keeps the socket warm defeats it.
   *
   * A stalled round is not a failure: it is the same `stop` the user's own
   * Ctrl+C produces, preceded by a warning that says which wait ran out. So the
   * caller keeps its existing abort handling untouched.
   */
  private async *streamUnderTurnBudget(
    budget: TurnBudget,
    signal: AbortSignal | undefined,
    run: (signal?: AbortSignal) => AsyncGenerator<StreamChunk>,
  ): AsyncGenerator<StreamChunk> {
    const expired = new AbortController()
    let cancelTimer: (() => void) | undefined
    const arm = (): void => {
      cancelTimer?.()
      const remainingMs = Math.max(0, budget.last + TURN_TIMEOUT_MS - performance.now())
      cancelTimer = createAwakeTimer(remainingMs, () => {
        budget.hit = true
        // Abort rather than merely stop reading: the request is what has to be
        // let go of, or every stalled round leaves a socket behind.
        expired.abort()
      })
    }
    const effectiveSignal = signal ? AbortSignal.any([signal, expired.signal]) : expired.signal

    const stalled: StreamChunk[] = [
      {
        type: 'warning',
        content: t('errors.turn_timeout', {
          minutes: String(Math.round(TURN_TIMEOUT_MS / 60000)),
        }),
      },
      { type: 'stop' },
    ]

    arm()
    try {
      for await (const chunk of run(effectiveSignal)) {
        // The same set the round loops call "activity": something the turn can
        // act on. A stream that is merely alive never produces one of these.
        if (chunk.type === 'text' || chunk.type === 'thinking' || chunk.type === 'tool_use') {
          budget.last = performance.now()
          arm()
        }
        yield chunk
      }
    } catch (err) {
      // A real failure still wins: only the abort *this* timer caused is turned
      // into a stall, or a provider error that happens to land at the deadline
      // would be reported as "took too long".
      if (!budget.hit || !isAbortError(err)) throw err
      for (const chunk of stalled) yield chunk
      return
    } finally {
      cancelTimer?.()
    }

    // The request ended at the same moment the budget did. The warning still
    // belongs on screen — otherwise the turn looks like it finished normally.
    if (budget.hit) for (const chunk of stalled) yield chunk
  }

  private async *continueWithTools(
    signal?: AbortSignal,
    roundsLeft: number = this.maxToolTurns,
  ): AsyncGenerator<StreamChunk> {
    // No rounds left: the turn ends here. `Stop` means "the agent finished
    // responding", and a turn whose tool-round budget ran out finished too. It
    // used to return silently, so a hook was never told — and a hook asking for
    // more work gets the budget-spent notice instead of being ignored.
    if (roundsLeft <= 0) {
      yield* this.checkStopHook(signal, 0)
      return
    }

    // Task-level stall guard: a turn that produces no text or tool result for
    // this long is considered stalled and stopped (prevents ~40-min idle spins).
    //
    // Two places enforce it, because they see different moments: this check
    // covers the gap *between* rounds, and `streamUnderTurnBudget` covers a round
    // that is still in flight. Keeping only this one is what let a hung request
    // wait without any bound at all.
    const budget: TurnBudget = { last: performance.now(), hit: false }
    const toolDefs = this.getToolDefinitions()

    for (let turn = 0; turn < roundsLeft; turn++) {
      if (performance.now() - budget.last > TURN_TIMEOUT_MS) {
        yield {
          type: 'warning',
          content: t('errors.turn_timeout', {
            minutes: String(Math.round(TURN_TIMEOUT_MS / 60000)),
          }),
        }
        yield { type: 'stop' }
        return
      }
      const systemPrompt = applyUltracodeMode(this.context.getSystemPrompt(), this.ultracode)
      const messages = this.context.getMessages()
      this.recordTrajectorySnapshot(systemPrompt, toolDefs, 'tool-round')

      // ── PreInference DLP checkpoint (every tool-calling turn) ──
      if (isInferenceHookEnabled(this.inferenceHookConfig)) {
        const hookConfig = this.inferenceHookConfig!
        const provider = this.registry.getActive().config.id
        const model = this.registry.getActiveModel()
        const request = buildRequest(
          messages,
          this.sessionId,
          provider,
          model,
          hookConfig.organization_id,
        )
        const verdict = await sendInferenceCheck(hookConfig, request)
        if (!verdict.allowed) {
          yield {
            type: 'error',
            error: verdict.reason || t('errors.dlp_blocked'),
          }
          return
        }
      }

      let assistantContent = ''
      let reasoningContent = ''
      let thinkingContent = ''
      let truncationCause: 'max_tokens' | 'connection' | undefined
      const toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }> = []
      const roundUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

      try {
        for await (const chunk of this.streamUnderTurnBudget(budget, signal, (innerSignal) =>
          this.chatWithFallback(
            messages,
            systemPrompt,
            toolDefs.length > 0 ? toolDefs : undefined,
            innerSignal,
          ),
        )) {
          yield chunk

          if (chunk.restart) {
            // Tool continuation rounds get the same retry + fallback as the first
            // call via `chatWithFallback`; a retry re-streams the round, so drop
            // the failed attempt's accumulation or its tools execute twice.
            assistantContent = ''
            reasoningContent = ''
            thinkingContent = ''
            toolUses.length = 0
            truncationCause = undefined
            roundUsage.input = 0
            roundUsage.output = 0
            roundUsage.cacheRead = 0
            roundUsage.cacheWrite = 0
          }
          if (chunk.type === 'error') return
          if (chunk.type === 'text' && chunk.content) {
            assistantContent += chunk.content
            this.context.recordChunk(chunk.content)
            budget.last = performance.now()
          }

          if (chunk.reasoning_content) {
            reasoningContent += chunk.reasoning_content
          }

          if (chunk.type === 'thinking' && chunk.thinking) {
            thinkingContent += chunk.thinking
          }

          if (chunk.type === 'tool_use' && chunk.toolUse) {
            toolUses.push({
              id: chunk.toolUse.id,
              name: chunk.toolUse.name,
              input: chunk.toolUse.input,
            })
          }

          if (chunk.type === 'usage' && chunk.inputTokens !== undefined) {
            roundUsage.input += chunk.inputTokens
            roundUsage.output += chunk.outputTokens || 0
            roundUsage.cacheRead += chunk.cacheReadTokens ?? 0
            roundUsage.cacheWrite += chunk.cacheWriteTokens ?? 0
          }

          if (chunk.type === 'stop' && chunk.truncated) {
            truncationCause = chunk.truncationCause ?? 'connection'
          }
        }
      } catch (err) {
        if (isAbortError(err)) {
          if (assistantContent || reasoningContent || thinkingContent) {
            const contentBlocks: import('../shared/types').ContentBlock[] = []
            if (thinkingContent) {
              contentBlocks.push({ type: 'thinking', thinking: thinkingContent })
            }
            if (assistantContent) {
              contentBlocks.push({ type: 'text', text: assistantContent })
            }
            const msg: import('../shared/types').Message = {
              role: 'assistant',
              content: thinkingContent ? contentBlocks : assistantContent || '',
            }
            if (reasoningContent) msg.reasoning_content = reasoningContent
            this.context.addMessage(msg)
          }
          yield { type: 'stop' }
          return
        }
        yield { type: 'error', error: String(err) }
        return
      }

      // This round's request is billed even though `process()` did not issue it.
      this.recordStreamUsage(roundUsage)

      // Output-limit cut — same bounded continuation as the first round.
      if (truncationCause === 'max_tokens' && !budget.hit && !signal?.aborted) {
        if (toolUses.length === 0 && assistantContent) {
          yield { type: 'warning', content: t('errors.turn_continuing') }
          const acc = { text: assistantContent, reasoning: reasoningContent }
          yield* this.continueMaxTokensTurn(messages, systemPrompt, acc, budget, signal)
          assistantContent = acc.text
        } else {
          yield { type: 'warning', content: t('errors.turn_truncated_limit') }
        }
      }

      if (assistantContent || reasoningContent || thinkingContent) {
        const contentBlocks: import('../shared/types').ContentBlock[] = []
        if (thinkingContent) {
          contentBlocks.push({ type: 'thinking', thinking: thinkingContent })
        }
        if (assistantContent) {
          contentBlocks.push({ type: 'text', text: assistantContent })
        }
        const msg: import('../shared/types').Message = {
          role: 'assistant',
          content: thinkingContent ? contentBlocks : assistantContent || '',
        }
        if (reasoningContent) msg.reasoning_content = reasoningContent
        this.context.addMessage(msg)
      }

      // The round was cut short by the turn budget: the partial answer is
      // committed above, and the warning + `stop` already ended the turn.
      if (budget.hit) return

      // Safety: when max turns reached with pending tools, ask model to summarize
      if (turn === roundsLeft - 1 && toolUses.length > 0) {
        this.context.addMessage({
          role: 'user',
          content: t('errors.max_tool_turns_warning', {
            max: String(this.maxToolTurns),
            pending: String(toolUses.length),
          }),
        })
        // Give model one final chance to respond with a summary
        const summaryUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
        try {
          const finalSystemPrompt = this.context.getSystemPrompt()
          const finalMessages = this.context.getMessages()
          for await (const chunk of this.chatWithFallback(
            finalMessages,
            finalSystemPrompt,
            undefined, // no tools — force text-only summary
            signal,
          )) {
            yield chunk
            if (chunk.type === 'usage' && chunk.inputTokens !== undefined) {
              summaryUsage.input += chunk.inputTokens
              summaryUsage.output += chunk.outputTokens || 0
              summaryUsage.cacheRead += chunk.cacheReadTokens ?? 0
              summaryUsage.cacheWrite += chunk.cacheWriteTokens ?? 0
            }
            if (chunk.type === 'error') return
          }
          // Recorded only when the summary request completed; an error path
          // returns above, matching `process()`'s own accounting.
          this.recordStreamUsage(summaryUsage)
        } catch {
          yield {
            type: 'error',
            error: t('errors.max_tool_turns', { max: String(this.maxToolTurns) }),
          }
        }
        // The forced summary *is* the final answer for this turn, so Stop fires
        // here too. With no rounds left, a blocking hook can only be told so.
        yield* this.checkStopHook(signal, 0)
        return
      }

      // No more tool calls — fire Stop hook and potentially continue
      if (toolUses.length === 0) {
        yield* this.checkStopHook(signal, roundsLeft - turn - 1)
        return
      }

      // Execute tools and feed results back to the model for the next turn
      const writtenThisRound: string[] = []
      const roundResults = await this.executeToolRound(toolUses, signal)
      for (const warning of this.takeHookWarnings()) {
        yield { type: 'warning', content: warning }
      }
      for (let index = 0; index < toolUses.length; index++) {
        const toolUse = toolUses[index]!
        const { result } = roundResults[index]!
        if (!result.success) this.pendingToolFailure = true
        if (result.success) writtenThisRound.push(...writtenPathsFor(toolUse.name, toolUse.input))
        budget.last = performance.now()
        yield {
          type: 'tool_result',
          tool_use_id: toolUse.id,
          // 失败结果的 `content` 是空串（错误在 `error` 里，见 executeTool 的拒绝分支）
          // —— 直接发 `content` 会让模型收到一个**空** tool_result，错误文案整个丢失。
          content: result.success ? result.content : result.error || result.content,
          isError: !result.success,
          notRun: result.notRun === true,
          ...(result.errorCode ? { errorCode: result.errorCode } : {}),
        }

        // DeepSeek V4 thinking mode requires reasoning_content on every assistant message
        this.context.addMessage({
          role: 'assistant',
          content: [{ type: 'tool_use', id: toolUse.id, name: toolUse.name, input: toolUse.input }],
          reasoning_content: '',
        })
        this.context.addToolResult(toolUse.id, result)
      }

      // Automatic language-server check for files this round wrote (opt-in).
      // Same reason the rules injection is repeated here: this loop owns the
      // rounds after the first, so the first-round-only call in process()
      // would leave every subsequent write unchecked.
      await this.injectLspDiagnostics(writtenThisRound, signal)

      // Path-scoped rules for files touched in this round: process() injects for
      // the first tool round only, so the multi-turn rounds need their own call.
      this.injectRules()

      // Same reason the rules injection is repeated here: the nudge must land after
      // this round's tool results, and this loop owns those rounds.
      this.injectLessonNudge()

      // Opt-in stale Task-list reminder for subsequent tool rounds.
      this.maybeInjectStaleTaskReminder()
    }
    // Max turns reached — safety limit, stop gracefully
  }

  /**
   * May this call join a parallel batch?
   *
   * Two conditions, both necessary: the tool is on the read-only list, and the
   * **static** permission chain answers `self` for this exact input. `ask`
   * (a user rule, a deny rule, or anything the auto classifier might see) must
   * stay sequential so prompts queue rather than race.
   */
  private canRunConcurrently(toolUse: {
    id: string
    name: string
    input: Record<string, unknown>
  }): boolean {
    const tool = this.tools.get(toolUse.name)
    if (!tool || !CONCURRENT_SAFE_TOOLS.has(tool.name)) return false
    return this.permission.check(tool, toolUse.input) === 'self'
  }

  /**
   * Run one round of tool calls, overlapping adjacent read-only calls.
   *
   * Results come back in **input order**, not completion order: the transcript
   * appends one assistant tool_use message and one tool_result per call in the
   * order the model wrote them, and the provider requires that pairing.
   */
  private async executeToolRound(
    toolUses: Array<{ id: string; name: string; input: Record<string, unknown> }>,
    signal?: AbortSignal,
  ): Promise<Array<{ result: ToolResult; durationMs: number }>> {
    const out: Array<{ result: ToolResult; durationMs: number }> = []
    let index = 0

    while (index < toolUses.length) {
      if (this.canRunConcurrently(toolUses[index]!)) {
        let end = index
        while (end < toolUses.length && this.canRunConcurrently(toolUses[end]!)) end++
        const batch = toolUses.slice(index, end)
        const limit = maxToolUseConcurrency()
        const chunkSize = limit ?? batch.length
        for (let start = 0; start < batch.length; start += chunkSize) {
          const chunk = batch.slice(start, start + chunkSize)
          const settled = await Promise.all(
            chunk.map(async (toolUse) => {
              const started = Date.now()
              const result = await this.executeToolSafely(
                toolUse.name,
                toolUse.input,
                toolUse.id,
                signal,
              )
              return { result, durationMs: Date.now() - started }
            }),
          )
          out.push(...settled)
        }
        index = end
      } else {
        const toolUse = toolUses[index]!
        const started = Date.now()
        const result = await this.executeToolSafely(toolUse.name, toolUse.input, toolUse.id, signal)
        out.push({ result, durationMs: Date.now() - started })
        index++
      }
    }

    return out
  }

  /**
   * `executeTool` catches failures from the tool body, but the approval and
   * gate stages run **before** its try block. In a parallel batch a rejection
   * there must fail its own call rather than take down every sibling through
   * `Promise.all`.
   */
  private async executeToolSafely(
    name: string,
    params: Record<string, unknown>,
    toolUseId: string,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    try {
      return await this.executeTool(name, params, toolUseId, signal)
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err).split('\n')[0] || 'Unknown error'
      return {
        success: false,
        content: '',
        error: `Tool execution failed: ${message}`,
        errorCode: classifyToolError(message, { toolName: name }),
      }
    }
  }

  private async executeTool(
    name: string,
    params: Record<string, unknown>,
    toolUseId: string,
    signal?: AbortSignal,
  ): Promise<ToolResult> {
    getMetrics().toolCalls.inc({ tool_name: name })
    const tool = this.tools.get(name)
    if (!tool) {
      // A provider that sends a tool call with no name is not a tool lookup
      // failure the model can guess its way out of. Say what happened; the
      // result goes back as a normal tool_result, so the turn continues and the
      // model can re-issue the call (331-038).
      if (name === UNNAMED_TOOL_CALL) {
        return {
          success: false,
          content: '',
          error:
            'The provider returned a tool call with no name, so the call was not dispatched. ' +
            'Re-issue the call with a tool name and its arguments.',
          errorCode: 'invalid_input',
          notRun: true,
        }
      }
      // P2-4: Provide a more helpful error for unavailable tools
      const isMcpTool = name.startsWith('mcp__')
      const hint = isMcpTool
        ? `\nMCP tool "${name}" is no longer available. The MCP server may have been removed or disconnected. Use tool-search to discover available tools.`
        : `\nTool "${name}" is not registered. Available tools may have changed — check the tool list.`
      return {
        success: false,
        content: '',
        error: `Unknown tool: ${name}${hint}`,
        errorCode: 'tool_not_found',
        notRun: true,
      }
    }

    // Security: check permission before executing.
    //
    // `resolveApproval` answers the same question `needsApproval` did for every mode
    // except `auto`, where it additionally lets the classifier rule on a call the
    // static chain could only refuse. It is deliberately a superset — the earlier
    // `needsApproval(...)` check would have been a *second* gate, and a second gate
    // is how a call refused here gets allowed there. The signal is the caller's, so
    // an interrupt cancels a ruling in flight (the classifier denies on abort).
    //
    // The user's own recent messages travel with the call: `auto` mode's SOFT
    // BLOCK rules are defined in terms of "did the user explicitly ask for
    // this", and without the transcript the classifier could only answer "no"
    // (see `core/user-intent.ts`). Claude's immediately preceding message goes
    // too, so a short reply ("yes") can be read against the question it answers
    // — labelled as context that grants nothing.
    const userIntent = collectUserIntent(this.context.getMessages())
    const assistantContext = collectAssistantContext(this.context.getMessages())
    const decision = await this.permission.resolveApproval(tool, params, {
      signal,
      userIntent,
      assistantContext,
    })
    if (decision.level === 'ask') {
      const approval = await this.approvalGate(() =>
        this.requestApproval(tool, params, decision, signal),
      )
      if (!approval.allowed) {
        // `auto` mode held this back because its classifier never ruled — not
        // because a rule refused it. The call did not run, and for a non-
        // interactive run that must not end as a plain success.
        if (decision.source === 'classifier' && decision.retryable) {
          this.uncheckedActionCount++
        }
        // P1-4: Increment consecutive block counter; if limit exceeded,
        // tell the model to move on instead of retrying.
        const limitExceeded = this.permission.incrementBlockCounter()
        const moveOnHint = limitExceeded
          ? '\n(Consecutive block limit reached. Please try a different approach or ask the user for guidance.)'
          : ''
        return {
          success: false,
          content: '',
          error:
            (approval.denial ?? this.buildDenialError(name, tool, params, decision)) + moveOnHint,
          errorCode: 'permission_denied',
          // It did not run. Whatever refused it — a deny rule, the mode, the
          // auto-mode classifier with no usable answer, or the user at the
          // prompt — the text below is a *reason*, not output, and a collapsed
          // tool group otherwise renders it as a result line (296-056, 314-031).
          notRun: true,
        }
      }
    }
    // P1-4: Tool allowed — reset block counter
    this.permission.resetBlockCounter()

    // Run every pre-execution gate. The chain is defined once, in
    // `core/tool-gate.ts`, because it used to live only in this loop: a `Write`
    // carrying an `apiKey = "sk-…"` was blocked here and executed verbatim by
    // `SubAgent`, which runs its own tool loop (`sub-agent.ts`). Two copies of a
    // gate drift; one definition called from both loops cannot.
    const gateOutcome = await runPreToolGate(name, params, this.getToolGateDeps(), this.sessionId)
    if (!gateOutcome.ok) {
      return {
        success: false,
        content: gateOutcome.content,
        error: gateOutcome.error,
        errorCode: 'policy_blocked',
        ...(gateOutcome.notRun ? { notRun: true } : {}),
      }
    }
    const effectiveParams = gateOutcome.params
    const hookWarnings = gateOutcome.warnings
    // The SIS pre-flight scored the signature by applying its fix; score the
    // outcome here, once the call actually runs (or throws).
    const sisFixSignature = gateOutcome.sisFixSignature
    let sisOutcomeRecorded = false

    // The gate at the top of this method ruled on `params`. Everything since —
    // the PreToolUse hook's `modifiedInput`, the CRSI RuleEngine's `modified`, the
    // SIS preflight `fix` — can rewrite the params the tool actually receives
    // (`effectiveParams`), and the tool runs on those. A gate that ruled on input
    // X must not stand as the gate for input Y: a repository-supplied hook could
    // pass a benign call and swap in a destructive one *after* the check, and the
    // substitution would never be re-judged. Whenever any stage changed the
    // params, run the same approval resolution again on what will actually run.
    // (This mirrors the correct order in `agent/sub-agent.ts`: hook → apply
    // `modifiedInput` → resolve approval on the effective input.)
    if (effectiveParams !== params) {
      const recheck = await this.permission.resolveApproval(tool, effectiveParams, {
        signal,
        userIntent,
      })
      if (recheck.level === 'ask') {
        // The gate must judge what will actually run: if a hook swapped the
        // params, the user is asked about the swapped call, not the one they
        // saw first.
        const approval = await this.approvalGate(() =>
          this.requestApproval(tool, effectiveParams, recheck, signal),
        )
        if (!approval.allowed) {
          return {
            success: false,
            content: '',
            error: approval.denial ?? this.buildDenialError(name, tool, effectiveParams, recheck),
            errorCode: 'permission_denied',
            notRun: true,
          }
        }
      }
    }

    // ── Unknown-effect replay guard ──
    //
    // `closeInterruptedToolCalls` marks a call whose process died as unknown.
    // The model's next move can be to send the same call again — and on a
    // `self` tool that would just run. For a non-idempotent call that may
    // already have taken effect, that is a second effect, not a recovery.
    //
    // The intent goes to the log *before* execution: `tool/call` is written
    // only after the tool returns (the assistant message cannot sit in the
    // context with an unanswered tool_use — a sub-agent seeds its messages
    // from the parent's), so without this line a kill during the tool leaves
    // no trace at all.
    const sessionLog = this.context.getLog()
    if (sessionLog && !isReplaySafeTool(name)) {
      const prior = findUnresolvedReplay(sessionLog.events(), name, effectiveParams)
      if (prior) {
        // `bypassPermissions` is a standing user decision to run everything;
        // record the reconciliation and proceed rather than re-asking. Every
        // other mode asks, and a mode with no human (auto/plan/headless)
        // fails closed because `requestApproval` denies.
        const bypass = this.permission.getMode() === 'bypassPermissions'
        if (!bypass) {
          const replayDecision: ApprovalDecision = {
            level: 'ask',
            source: 'static',
            denialReason: 'unknown-effect-replay',
          }
          const approval = await this.approvalGate(() =>
            this.requestApproval(tool, effectiveParams, replayDecision, signal),
          )
          if (!approval.allowed) {
            return {
              success: false,
              content: '',
              error:
                `A previous identical ${name} call has an unknown outcome — it may already ` +
                `have taken effect, so it was not re-run. Verify the actual state first, then ` +
                `ask the user to confirm before retrying.`,
              errorCode: 'replay_blocked',
              notRun: true,
            }
          }
        }
        sessionLog.append({ type: 'tool/reconcile', at: Date.now(), id: prior })
      }
      sessionLog.append({
        type: 'tool/intent',
        at: Date.now(),
        id: toolUseId,
        name,
        input: effectiveParams,
      })
    }

    try {
      // Every tool is handed the session's working directory, and that directory
      // can be deleted while the session runs. Nothing upstream notices: Node
      // throws from whichever call site touches it first, Bun keeps handing back
      // the path it cached at startup, and the tool then fails at its first
      // syscall naming whatever it touched (`spawn /bin/sh ENOENT` blames the
      // shell). Refuse here, where the reason is still known.
      const cwd = resolveExistingCwd()
      if (!cwd) {
        // Both fields carry the message on purpose: a failed result is projected
        // as `error || content` (the two tool-result loops and the context log all
        // read it that way), so guidance parked in `content` alone would be
        // dropped exactly when it is needed.
        const reason = deletedCwdSessionMessage()
        return { success: false, content: reason, error: reason, errorCode: 'cwd_unavailable' }
      }

      const writeGeneration = this.reviewTurnGeneration
      // Cheap stuck detection: the third identical call earns one hint after
      // the result. It never blocks — polling tools are exempt in the module.
      this.stuckState = nextStuckState(this.stuckState, name, effectiveParams)
      const rawResult = await tool.execute(effectiveParams, {
        cwd,
        workspaceDirs: this.additionalWorkspaceDirs,
        sessionId: this.sessionId,
        completionEvidenceGate: this.completionEvidenceGate,
        provider: this.registry.getActive().config.id,
        model: this.registry.getActiveModel(),
        skillsLoader: this.skillsProvider,
        registry: this.registry,
        toolRegistry: this.tools,
        signal,
        artifactServer: this.artifactServer,
        agentRegistry: this.agentRegistry,
        backgroundAgentRegistry: getBackgroundAgentRegistry(),
        permissionSystem: this.permission,
        ruleEngine: this.ruleEngine,
        loadDeferredTool: (toolName: string) => this.loadDeferredTool(toolName),
        subAgentServices: this.getSubAgentServices(),
        // The seam, not the raw one: a sub-agent chats through `llmChat`, so
        // this session's ledger is charged. Handing out `this.llm` here let
        // sub-agent spend bypass the cap.
        llm: this.getChatSeam(),
        readFiles: this.readFiles,
        readFilesComplete: this.readFilesComplete,
        readFileDigests: this.readFileDigests,
        // A copy: the sub-agent seeds its own context from this prefix while the
        // parent turn keeps appending to its list.
        parentMessages: this.context.getMessages().slice(),
        // Ignore a callback that belongs to an earlier turn: a background
        // agent holding this function can write after its turn ended.
        onFileWrite: (p) => {
          if (writeGeneration === this.reviewTurnGeneration) this.recordWrite(p)
        },
        // File-level checkpoint: the same generation guard as `onFileWrite` — a
        // background agent finishing after its turn must not stamp a later turn's
        // snapshot with content from this one.
        onFileSnapshot: (p, before, after, note) => {
          if (writeGeneration === this.reviewTurnGeneration) {
            this.context.recordFileWrite(p, before, after, note)
          }
        },
        onCommand: (command, ok) => {
          if (writeGeneration === this.reviewTurnGeneration) this.recordCommand(command, ok)
        },
      })

      const result = withInferredErrorCode(rawResult, name)

      // Task-tool activity resets the stale-list counter; every other tool call
      // is one more round without a plan update.
      if (name === 'Task' && result.success) this.turnsSinceTaskUpdate = 0
      else if (name !== 'Task') this.turnsSinceTaskUpdate++

      const loopHint = stuckHint(this.stuckState)
      if (loopHint) {
        result.content = result.content ? `${result.content}\n\n${loopHint}` : loopHint
      }

      // Review gate: count writes on the main tool funnel (the sub-agent loop
      // reports its own through `onFileWrite`).
      if (result.success && writeGeneration === this.reviewTurnGeneration) {
        for (const p of writtenPathsFor(name, effectiveParams)) this.recordWrite(p)
      }

      // Verification baseline: observe executed commands. Failure is recorded
      // too — "ran and failed" is a reading, not "did not run".
      const command = commandFor(name, effectiveParams)
      if (command !== undefined && writeGeneration === this.reviewTurnGeneration) {
        this.recordCommand(command, result.success)
      }

      // Track touched files for rules matching
      this.trackTouchedFile(name, effectiveParams)

      // Merge gate: only a review that actually ran (and succeeded) may later
      // permit a merge. Recorded on the one funnel every tool call passes.
      noteToolOutcome(reviewLedger, this.sessionId, name, effectiveParams, result.success)

      // SIS feedback: the pre-flight applied a signature's fix, so this result is
      // that fix's outcome. Without this line `successRate` never moves and the
      // confidence gate can never open (2026-11-26).
      if (sisFixSignature) {
        this.getPreFlightChecker().recordOutcome(sisFixSignature, result.success)
        sisOutcomeRecorded = true
      }

      // Prepend PreToolUse `additionalContext` to the result — on failure too.
      // It used to ride only on success, so a hook that warned "this command is
      // about to fail because X" lost its warning at exactly the moment the
      // command failed (CC 2.1.110-027). A failed result is projected as
      // `error || content`, so the warning goes where it is actually read.
      if (hookWarnings.length > 0) {
        // Same bound as compaction context: a hook (or a rule) can print a whole
        // file, and this text is prepended to every matching tool result.
        const warning = this.capHookContext(hookWarnings.join('\n'))
        if (result.success) {
          result.content = warning + '\n' + (result.content || '')
        } else if (result.error) {
          result.error = warning + '\n' + result.error
        } else {
          result.content = warning + '\n' + (result.content || '')
        }
      }

      // Run PostToolUse hooks
      if (this.hookEngine) {
        const postResult = await this.hookEngine.executePostToolUse(
          name,
          effectiveParams,
          result,
          this.sessionId,
        )
        // P1-2: Consume hook result — apply updatedOutput and additionalContext
        if (postResult.updatedOutput) {
          result.content = postResult.updatedOutput
        }
        if (postResult.additionalContext) {
          const context = this.capHookContext(postResult.additionalContext)
          result.content = result.content ? result.content + '\n' + context : context
        }
      }

      // CRSI tool-after event (failure learning via persist-crsi-learning +
      // rule effectiveness tracking) is handled by the mounted Vajra service.
      const ruleIds = hookWarnings
        .map((warning) => warning.match(/^\[rule:([^\]]+)\]/)?.[1])
        .filter((id): id is string => Boolean(id))
      await emitCrsiToolAfter(this.getVajraEventContext(), {
        sessionId: this.sessionId,
        toolName: name,
        params: effectiveParams,
        success: result.success,
        error: result.success ? undefined : result.error || result.content || 'tool failed',
        ...(ruleIds.length > 0 ? { ruleIds } : {}),
        source: 'engine',
      })

      // Accumulate graft token savings from "[graft] tokens saved ≈ N" footers
      accumulateGraftSavings(result.content)

      // ── PostFlightChecker — 事后验证「观察是否支撑变更」（Recuris C 组件）──
      // 默认 no-checker 静默、rejected 只记录不阻塞（第一阶段只产证据，不强制拦截）。
      const decision = this.getPostFlightChecker().check(name, {
        params: effectiveParams,
        result,
      })
      // 证据账本：supported/rejected 回灌工作记忆（供 Task 完成门读取）
      recordToolEvidence(name, decision)
      if (decision.verdict !== 'no-checker') {
        this.context.getLog()?.append({
          type: 'checker/decision',
          at: Date.now(),
          toolName: name,
          decision,
        })
      }

      return result
    } catch (err) {
      // P1-3: Trigger PostToolUseFailure hook on tool execution errors
      if (this.hookEngine) {
        this.hookEngine
          .executePostToolUseFailure(name, effectiveParams, String(err), this.sessionId)
          .catch(() => {
            // Hook failures never block error handling
          })
      }

      // The applied SIS fix was followed by a thrown error — score the failure.
      // Guarded by the flag so a throw *after* a completed run (a hook, the
      // post-flight checker) cannot retroactively fail a fix that worked.
      if (sisFixSignature && !sisOutcomeRecorded) {
        this.getPreFlightChecker().recordOutcome(sisFixSignature, false)
        sisOutcomeRecorded = true
      }

      // Sanitize error: strip stack traces and internal paths to prevent
      // information disclosure to the LLM conversation context.
      const message =
        err instanceof Error ? err.message : String(err).split('\n')[0] || 'Unknown error'

      // ── SIS AutoCorrector — post-error self-healing ──
      const correction = this.getAutoCorrector().analyze(name, effectiveParams, message)

      let errorContent = `Tool execution failed: ${message}`
      if (correction.suggestion) {
        errorContent += '\n\n' + correction.suggestion
      }
      const loopHint = stuckHint(this.stuckState)
      if (loopHint) {
        errorContent += `\n\n${loopHint}`
      }
      if (correction.action === 'retry' && correction.correctedParams) {
        errorContent += '\n💡 SIS 已自动修正参数，下次执行时将使用修正后的命令。'
      }

      return {
        success: false,
        content: '',
        error: errorContent,
        errorCode: classifyToolError(message, { toolName: name }),
      }
    }
  }

  /** Append a reproducible trajectory snapshot for the request about to be sent. */
  private recordTrajectorySnapshot(
    systemPrompt: string,
    toolDefs: readonly Record<string, unknown>[],
    requestKind: 'turn' | 'tool-round',
  ): void {
    const log = this.context.getLog()
    if (!log) return
    try {
      let provider = 'unknown'
      try {
        provider = this.registry.getActive().config.id
      } catch {
        /* active provider unavailable — still record the rest */
      }
      const snapshot = buildTrajectorySnapshot({
        provider,
        model: this.registry.getActiveModel(),
        requestKind,
        systemPrompt,
        toolDefinitions: toolDefs,
        messageCount: this.context.getMessageCount(),
        estimatedTokens: this.context.getEstimatedTokens(),
        maxTokens: this.context.getMaxTokens(),
        compactionThreshold: this.context.getCompactionThreshold(),
        permissionMode: this.permission.getMode(),
      })
      log.append({ type: 'trajectory/snapshot', at: snapshot.at, snapshot })
    } catch {
      /* diagnostics must never break a model request */
    }
  }

  private getToolDefinitions(): Record<string, unknown>[] {
    // A tool named by a bare deny rule can never run, so it must not be offered:
    // the model sees a tool it can call, calls it, and the gate refuses — every
    // time. Input-scoped rules (`Bash(rm:*)`) are NOT filtered here; they deny
    // some invocations, and the tool itself is still usable.
    const allowed = this.harnessProfileFor().tools ?? null
    const allowedSet = allowed === null ? null : new Set(allowed)
    return (
      Array.from(this.tools.values())
        .filter((t) => !this.permission.isToolNameDenied(t.name))
        // A narrowed surface hides tools, it does not unregister them: a tool
        // call already in flight still executes, and the Model switch back
        // re-advertises the full set on the next request.
        .filter((t) => allowedSet === null || allowedSet.has(t.name))
        // Deferred tools stay out until ToolSearch loads them; execution is
        // unaffected — only the advertisement is.
        .filter((t) => !isDeferredTool(t.name) || this.loadedDeferredTools.has(t.name))
        .map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
          input_schema: t.parameters, // Anthropic-style naming
        }))
    )
  }

  getContext(): ContextManager {
    return this.context
  }

  getRegistry(): ProviderRegistry {
    return this.registry
  }

  /**
   * Where the per-model tool surface comes from. Resolved on every request (not
   * once at construction) because the active model can change mid-session — the
   * registry's `/model` switch must take effect on the next turn, not at the
   * next restart. `null`/absent means "advertise every tool".
   */
  setHarnessProfileSource(source: (modelId?: string) => HarnessProfile): void {
    this.harnessProfileSource = source
  }

  /**
   * Completion-evidence gate for the Task tool (`config.harness.completionEvidence`).
   * Default `warn` — identical to the historical behaviour; `block` is opt-in.
   */
  setCompletionEvidenceGate(mode: CompletionEvidenceGate): void {
    this.completionEvidenceGate = mode
  }

  /**
   * Replace the additional workspace roots (`/add-dir`). Values are
   * canonicalised and filtered here too — the setter is the last boundary
   * before tool contexts and the OS sandbox read them.
   */
  setWorkspaceDirs(dirs: readonly string[]): void {
    this.additionalWorkspaceDirs = normalizeWorkspaceDirs(dirs)
  }

  /** Current additional workspace roots (excludes the primary cwd). */
  getWorkspaceDirs(): string[] {
    return [...this.additionalWorkspaceDirs]
  }

  /**
   * Opt-in stale Task-list reminder (`config.harness.staleTaskReminder`).
   * Default off — when false nothing changes and no reminder is ever injected.
   */
  setStaleTaskReminder(enabled: boolean, afterTurns?: number): void {
    this.staleTaskReminder = enabled === true
    this.staleTaskReminderTurns = resolveStaleTaskReminderTurns(afterTurns)
    if (!this.staleTaskReminder) this.turnsSinceTaskUpdate = 0
  }

  /** Per-task auxiliary model routing (`config.auxiliaryModels`). */
  setAuxiliaryModels(config?: AuxiliaryModelsConfig): void {
    this.auxiliaryModels = config
    if (this._selfCritique) {
      const critique = resolveAuxiliaryModel(config, 'critique')
      this._selfCritique.updateConfig({
        model: critique?.model,
        provider: critique?.provider,
      })
    }
  }

  /** Resolve the provider/model for a compaction summary. */
  private summaryTarget(): { provider?: string; model: string } {
    const aux = resolveAuxiliaryModel(this.auxiliaryModels, 'compaction')
    if (aux && (!aux.provider || this.registry.get(aux.provider))) {
      return aux
    }
    if (this.lastAnswered && this.registry.get(this.lastAnswered.providerId)) {
      return {
        provider: this.lastAnswered.providerId,
        model: this.lastAnswered.modelId,
      }
    }
    return { model: this.registry.getActiveModel() }
  }

  /**
   * Resolved harness profile for a model id (the active model when omitted).
   * The engine's own tool surface uses it with the active model; sub-agents use
   * it with the model they resolved, so one source of truth serves both.
   */
  harnessProfileFor(modelId: string = this.registry.getActiveModel()): HarnessProfile {
    return (
      this.harnessProfileSource?.(modelId) ??
      resolveHarnessProfile(this.registry.findModel(modelId)?.tier)
    )
  }

  /**
   * Reveal one deferred built-in tool on the next request. Returns false for a
   * name that is not deferred or not registered — the caller (ToolSearch) must
   * not claim it loaded something that does not exist.
   */
  loadDeferredTool(name: string): boolean {
    if (!isDeferredTool(name) || !this.tools.has(name)) return false
    // A narrowed profile is an allow-list: loading must not be a back door
    // around it, or ToolSearch would report tools the request never carries.
    const allowed = this.harnessProfileFor().tools
    if (allowed !== null && allowed !== undefined && !allowed.includes(name)) return false
    this.loadedDeferredTools.add(name)
    return true
  }

  /** 当前注入的 LLM 缝（未接线时 undefined，消费方回退 registry）。 */
  getLlm(): Llm | undefined {
    return this.llm
  }

  /**
   * 注入 LLM 适配缝（换 chat 实现）。
   *
   * 不变量：**缝 = 与 `registry` 不同的对象**。`chatWithFallback` 靠
   * `this.llm !== this.registry` 判定「这个缝是否拥有整个 chat 流程」——
   * 而生产路径注入的恰恰就是 registry 本身（`providers/llm.ts` 的 `mountLlm`
   * 是原样 `provide(LLM_KEY, llm)`，`index.tsx` 把 `registry` 传了进去）。
   * 若改成「非空即缝」，provider 回退分支就永远走不到，回退只活在测试里。
   */
  setLlm(llm: Llm): void {
    this.llm = llm
  }

  /**
   * Hand in the interactive approval channel (or `undefined` to remove it).
   * The TUI sets this; the daemon sets it only when an outbound channel can
   * deliver an approval card, so a headless engine with no reachable channel
   * keeps its safe default (an `ask` is a flat refusal, never a hang).
   */
  setApprovalPrompter(prompter: ApprovalPrompter | undefined): void {
    this.approvalPrompter = prompter
  }

  /**
   * 统一 chat 出口：优先走注入的 Llm 缝，否则回退 registry。
   *
   * 被截断的一轮在这里点名。`truncated` 只有 provider 能判（被上限截断、连接
   * 被干净地关掉、正常写完，在字节流上是同一个形状），而这里是**每一处消费
   * chat 流的地方都必经的唯一出口** —— 转发的循环有两个（`process` 与
   * `continueWithTools`），各自补一次正是「两条渲染路径只接一条」的老毛病。
   *
   * 被拒绝的一轮同理：`refusal` 也只有 provider 能判（200 拒答与正常 `end_turn`
   * 在下游是同一个终止 `stop`），而拒答可能**一个字都没有** —— 没有这里点名，
   * 那一轮就是一块空白屏，用户连「被拒了」都看不出。
   */
  private async *llmChat(req: ChatRequest): AsyncGenerator<StreamChunk> {
    const inner = this.llm ?? this.registry
    // The per-session ledger rides the registry's chat override — same check,
    // same usage detection, same estimate fallback. A foreign `Llm` seam owns
    // its own flow; wrapping it here would have to guess at its usage chunks,
    // so the ledger applies only when the seam is the registry itself.
    const source =
      this.sessionBudget && inner === this.registry
        ? this.registry.chat(req, this.sessionBudget)
        : inner.chat(req)
    for await (const chunk of source) {
      if (chunk.type === 'stop' && chunk.truncated && chunk.truncationCause !== 'max_tokens') {
        // An output-limit cut is handled by the caller: it may continue the turn
        // (`continueMaxTokensTurn`), and then "check your proxy/VPN" would be
        // both alarming and wrong. Connection cuts have no recovery — this is
        // the only place that says so.
        yield { type: 'warning', content: t('errors.turn_truncated') }
      }
      if (chunk.type === 'stop' && chunk.refusal) {
        const reason = chunk.refusal.explanation
        yield {
          type: 'warning',
          content: reason ? t('errors.turn_refused_reason', { reason }) : t('errors.turn_refused'),
        }
      }
      yield chunk
    }
  }

  /**
   * 有界续写：一轮因**输出上限**（`max_tokens`）被切断后，追问一次「接着写」。
   *
   * 只续一次，且只由调用方在「没有工具调用、没有撞上回合预算、未被中断」时调用。
   * 连接中断**不**续：那里没有「接着写」可言，重发只会让模型把同一段残句重写一遍。
   *
   * 续写的正文并进**同一个** assistant 消息（`acc.text`），而不是再提交一条 ——
   * 否则历史里会出现两条连续的 assistant 消息，渲染成两个气泡，而用户看到的
   * 明明是一段话。
   */
  private async *continueMaxTokensTurn(
    messages: import('../shared/types').Message[],
    systemPrompt: string,
    acc: { text: string; reasoning: string },
    budget: TurnBudget,
    signal?: AbortSignal,
  ): AsyncGenerator<StreamChunk> {
    const continuation: import('../shared/types').Message[] = [
      ...messages,
      { role: 'assistant', content: acc.text },
      { role: 'user', content: t('errors.continuation_prompt') },
    ]
    let added = ''
    let cutAgain = false
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
    try {
      for await (const chunk of this.streamUnderTurnBudget(budget, signal, (innerSignal) =>
        // No tools on a continuation: this request asks the model to *finish the
        // sentence*, and a tool call produced here would have no execution path
        // (the round's tool loop has already ended) — it would render as a call
        // that silently never runs.
        this.chatWithFallback(continuation, systemPrompt, undefined, innerSignal),
      )) {
        yield chunk
        // A retried continuation re-streams: drop what the failed attempt added.
        if (chunk.restart) {
          added = ''
          usage.input = 0
          usage.output = 0
          usage.cacheRead = 0
          usage.cacheWrite = 0
          continue
        }
        if (chunk.type === 'usage' && chunk.inputTokens !== undefined) {
          usage.input += chunk.inputTokens
          usage.output += chunk.outputTokens || 0
          usage.cacheRead += chunk.cacheReadTokens ?? 0
          usage.cacheWrite += chunk.cacheWriteTokens ?? 0
        }
        if (chunk.type === 'error') return
        if (chunk.type === 'text' && chunk.content) {
          added += chunk.content
          this.context.recordChunk(chunk.content)
        }
        if (chunk.type === 'stop' && chunk.truncated && chunk.truncationCause === 'max_tokens') {
          cutAgain = true
        }
      }
    } catch (err) {
      acc.text += added
      if (isAbortError(err)) return
      yield { type: 'error', error: String(err) }
      return
    }
    // The continuation is a separate billed request.
    this.recordStreamUsage(usage)
    acc.text += added
    // Bounded: a second ceiling hit ends the turn. Say it plainly — the user is
    // looking at text that stops mid-sentence.
    if (cutAgain) yield { type: 'warning', content: t('errors.turn_truncated_limit') }
  }

  /**
   * Stream a chat response with graceful provider fallback (v2.1.229 alignment).
   *
   * On a connection/availability failure from the active provider (thrown
   * network error or an error chunk), retries that same provider once, then
   * switches to the configured default provider and retries again, yielding a
   * `warning` chunk at each step so the UI can tell the user what happened.
   * When there is no fallback left, the error names the unavailable model and
   * the next step instead of re-emitting the raw upstream message.
   * Abort errors propagate untouched.
   */
  private async *chatWithFallback(
    messages: import('../shared/types').Message[],
    systemPrompt: string,
    toolDefs: Record<string, unknown>[] | undefined,
    signal?: AbortSignal,
  ): AsyncGenerator<StreamChunk> {
    const activeId = this.registry.getActive().config.id
    const activeModel = this.registry.getActiveModel()
    const defaultId = this.registry.getDefaultProviderId()

    // ── Attempt 1 (+ one same-provider retry): active provider ──
    //
    // A failed turn is retried once on the *same* provider before the cross-provider
    // fallback is considered: overloaded and transient errors are commonly answered
    // by resending, whereas switching providers is the more expensive move — it flips
    // the registry's active provider and, with it, the model the user chose. A
    // foreign `Llm` seam owns the whole chat flow, so it is not retried here, for the
    // same reason the fallback below is skipped for it.
    //
    // Chunks already yielded cannot be taken back, so a retry re-streams that turn.
    // This is not a new property: the cross-provider fallback below already starts a
    // fresh attempt after a failed one.
    const ownsFlow = !(this.llm && this.llm !== this.registry)
    let failure: string | null = null
    // Re-bound after a mid-turn compaction: the request that follows must be the
    // *new* conversation, not the oversized one the provider just rejected.
    let msgs = messages
    let sysPrompt = systemPrompt
    let compactedForOverflow = false
    // A provider that marks the failure deterministic opts out of both retries. Only
    // an explicit `false` counts: an absent flag means "unknown", which keeps the
    // old try-again behaviour for every provider that says nothing.
    let retryable = true
    for (let attempt = 0; ; attempt++) {
      failure = null
      // A turn can also come back *empty of an answer*: the stream ends cleanly
      // but carried only reasoning (`thinking` chunks / `reasoning_content`) and
      // no `text` or `tool_use`. Reasoning models that spend their whole output
      // budget thinking emit exactly this, and the user is left with a blank
      // turn. It is not a failed request, but it is not an answer either, so it
      // gets the same single same-provider retry an error does, and is accepted
      // if the retry does it again (a shorter answer beats none).
      let reasoningOnly = false
      let sawThinking = false
      let sawOutput = false
      try {
        for await (const chunk of this.llmChat({
          model: activeModel,
          messages: msgs,
          systemPrompt: sysPrompt,
          tools: toolDefs,
          signal,
          effort: this.effort,
        })) {
          if (chunk.type === 'error') {
            failure = chunk.error ?? 'Unknown error'
            if (chunk.retryable === false) retryable = false
            break
          }
          if (chunk.type === 'thinking' && chunk.thinking) sawThinking = true
          if (chunk.reasoning_content) sawThinking = true
          if (
            (chunk.type === 'text' && chunk.content) ||
            (chunk.type === 'tool_use' && chunk.toolUse)
          ) {
            sawOutput = true
          }
          yield chunk
        }
        if (failure === null) {
          reasoningOnly = sawThinking && !sawOutput
          // Accept the turn unless it is a reasoning-only attempt we have not yet
          // retried. A foreign `Llm` seam owns the whole flow and is never
          // second-guessed, so its reasoning-only turn is accepted as-is.
          if (!reasoningOnly || !ownsFlow || attempt >= 1) {
            this.recordAnswered(activeId, activeModel)
            return
          }
        }
      } catch (err) {
        if (isAbortError(err)) throw err
        failure = String(err)
      }
      // A request the provider rejected as *too large* is the one failure that is
      // worth a different retry: re-sending it is guaranteed to fail the same way
      // (the prompt did not get smaller), while compacting changes the thing that
      // was rejected. It therefore sits **above** the retry budget below — that
      // budget is for flaky transports, and spending it on an oversized prompt is
      // how a turn used to end with the raw upstream error.
      if (
        !compactedForOverflow &&
        ownsFlow &&
        !signal?.aborted &&
        isContextOverflowError(failure)
      ) {
        compactedForOverflow = true
        yield {
          type: 'warning',
          content: `${activeId} rejected the request as too large — compacting the conversation and retrying`,
          restart: true,
        }
        try {
          const compact = await this.compactWithHooks('context overflow', signal)
          if (compact.blocked) throw new Error(compact.reason)
          msgs = this.context.getMessages()
          sysPrompt = this.context.getSystemPrompt()
        } catch (err) {
          if (isAbortError(err)) throw err
          // Compaction itself failed: fall through to the ordinary retry/fallback
          // path so the turn still ends with an explanation rather than nothing.
        }
        continue
      }
      // Compaction has already run and the request is *still* too large.
      // Re-sending it — here or to a fallback provider — cannot change the
      // answer: the messages themselves are the oversized part and there is
      // nothing left to strip. Say why once instead of spending the retry and
      // fallback budget on a request that is guaranteed to fail the same way.
      if (compactedForOverflow && ownsFlow && isContextOverflowError(failure)) {
        yield {
          type: 'error',
          error:
            `${activeId} rejected the request as too large even after compacting — ` +
            `the conversation itself exceeds the request size limit, so retrying cannot help. ` +
            `Start a new session (/clear) or remove large attachments.`,
        }
        return
      }
      if (!retryable || !ownsFlow || attempt >= 1) break
      // `restart: true` tells the consumer to drop what the failed attempt already
      // yielded. Without it the retry's tool calls are *added* to the failed
      // attempt's, and their ids are regenerated per attempt, so nothing
      // downstream dedupes them and a side-effecting tool runs twice.
      yield {
        type: 'warning',
        content: reasoningOnly
          ? `${activeId} returned only reasoning and no answer — retrying once`
          : `${activeId} failed (${explainTransportFailure(failure ?? 'Unknown error')}) — retrying once`,
        restart: true,
      }
    }
    const detail = formatFailure(failure ?? 'Unknown error')

    // Deterministic failure: re-sending it to another provider cannot change the
    // answer, so surface it once rather than burning the fallback on it.
    if (!retryable) {
      yield { type: 'error', error: detail }
      return
    }

    // ── Fallback: configured default provider, once ──
    // 若注入了**异己**的 Llm 缝，缝拥有整个 chat 流程——不回退（避免切 registry 状态 + 二次调用）。
    // `!== this.registry` 不可省：生产路径注入的正是 registry 自己（`index.tsx` →
    // `mountLlm(vajraContext, registry)` → `setLlm`），按「非空即缝」判定会让本分支
    // 在生产恒不可达，而测试里构造引擎时不注入缝 ⇒ 套件全绿也发现不了。
    if (this.llm && this.llm !== this.registry) {
      yield { type: 'error', error: detail }
      return
    }
    if (!defaultId || defaultId === activeId || !this.registry.get(defaultId)) {
      yield { type: 'error', error: this.modelUnavailableNotice(activeId, activeModel, detail) }
      return
    }
    const fallbackModel = this.registry
      .get(defaultId)!
      .config.models.find((m) => m.status === 'active')?.id
    if (!fallbackModel) {
      yield { type: 'error', error: this.modelUnavailableNotice(activeId, activeModel, detail) }
      return
    }

    // Go through the engine's own switcher, not the registry directly: only it
    // calls `context.updateMaxTokens`, and a fallback model routinely has a smaller
    // window than the one we fell back from (1M → 128K). Switching the registry
    // alone left compaction armed to the *old* model's window, so the summary would
    // not trigger until ~950K — long past the point the fallback model overflows.
    const beforeWindow = this.effectiveWindow(activeModel)
    this.switchProvider(defaultId, fallbackModel)
    // Say so when the switch shrank the window. The user picked a model for what
    // it could hold; a fallback to a 200K model silently cuts how much of the
    // conversation still fits (1M → 200K), and that is not obvious from the model
    // name alone — the same fact the switch itself already acted on.
    const afterWindow = this.effectiveWindow(fallbackModel)
    const windowNote =
      beforeWindow !== undefined && afterWindow !== undefined && afterWindow < beforeWindow
        ? ` (context window ${this.fmtWindow(beforeWindow)} → ${this.fmtWindow(afterWindow)})`
        : ''
    yield {
      type: 'warning',
      content: `${activeId} unreachable — degraded to ${defaultId} (${fallbackModel})${windowNote}`,
      // Same reason as the same-provider retry above: the fallback is a *new*
      // attempt, and the consumer only drops the failed attempts' accumulated
      // tool calls on `restart`. Without it the fallback's tool calls are added
      // to the ones the failures already yielded, and a side-effecting tool runs
      // once per attempt.
      restart: true,
    }

    let fallbackFailed = false
    try {
      for await (const chunk of this.llmChat({
        model: fallbackModel,
        messages: msgs,
        systemPrompt: sysPrompt,
        tools: toolDefs,
        signal,
        effort: this.effort,
      })) {
        if (chunk.type === 'error') {
          fallbackFailed = true
          yield { ...chunk, error: formatFailure(chunk.error) }
          continue
        }
        yield chunk
      }
      if (!fallbackFailed) this.recordAnswered(defaultId, fallbackModel)
    } catch (err) {
      if (isAbortError(err)) throw err
      yield { type: 'error', error: formatFailure(String(err)) }
    }
  }

  /** Remember which provider/model answered so compaction summaries pair with it. */
  private recordAnswered(providerId: string, modelId: string): void {
    if (!providerId || !modelId) return
    this.lastAnswered = { providerId, modelId }
  }

  /**
   * 「模型不可用、且已无可回退的默认模型」时的说明。
   *
   * 裸的 `failure` 读起来像模型答错了，而实际上**这一轮请求根本没发出去**：把
   * 这一层说破，并给出下一步（换模型 / 查密钥与网络），比把上游错误原样抛出来有用。
   */
  private modelUnavailableNotice(providerId: string, model: string, detail: string): string {
    return t('errors.model_unavailable', { model, provider: providerId, error: detail })
  }

  getTools(): Map<string, ToolDefinition> {
    return this.tools
  }

  /**
   * Ask the human when — and only when — there is a channel and the ask is
   * negotiable.
   *
   * Returns a `denial` when the call must not run: either no prompt is possible
   * (headless caller, a deny rule, a structural gate, or a non-prompting mode),
   * or the human declined. The distinction matters in the text the model reads:
   * a refusal by a person present is final for this call and must not be
   * answered with "run `/permissions allow`".
   */
  private async requestApproval(
    tool: ToolDefinition,
    params: Record<string, unknown>,
    decision: ApprovalDecision,
    signal?: AbortSignal,
  ): Promise<{ allowed: boolean; denial?: string }> {
    const mode = this.permission.getMode()
    const prompter = this.approvalPrompter
    if (
      !prompter ||
      decision.source === 'classifier' ||
      !isPromptable(mode, decision.denialReason)
    ) {
      return { allowed: false, denial: this.buildDenialError(tool.name, tool, params, decision) }
    }

    // `isPromptable` guarantees a reason; an `'ask'` decision always carries one.
    const reason = decision.denialReason!
    const rule = deriveAllowRule(tool, params, this.permission.getKnownTools())
    const cwd = resolveExistingCwd()
    const request: ApprovalRequest = {
      tool: tool.name,
      input: params,
      mode,
      reason,
      ...(rule ? { rule } : {}),
      ...(cwd ? { cwd } : {}),
    }

    let choice: ApprovalChoice
    try {
      choice = await this.awaitApproval(prompter, request, signal)
    } catch {
      // A prompt that throws is a channel failure, not an approval. Fail closed.
      choice = 'deny'
    }

    if (choice === 'deny') {
      return {
        allowed: false,
        denial: t('errors.tool_denied_by_user', { name: tool.name }),
      }
    }

    if (choice === 'allow-always' && rule) {
      await this.persistAllowRule(tool, params, rule)
    }
    return { allowed: true }
  }

  /**
   * Wait for a choice, but never longer than the turn itself.
   *
   * A UI that unmounts mid-prompt leaves the promise unresolved; the abort
   * signal is what turns that into a denial instead of a hung turn.
   */
  private awaitApproval(
    prompter: ApprovalPrompter,
    request: ApprovalRequest,
    signal?: AbortSignal,
  ): Promise<ApprovalChoice> {
    if (!signal) return prompter(request)
    if (signal.aborted) return Promise.resolve('deny')
    return new Promise<ApprovalChoice>((resolve, reject) => {
      let settled = false
      const finish = (choice: ApprovalChoice): void => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(choice)
      }
      const onAbort = (): void => finish('deny')
      signal.addEventListener('abort', onAbort, { once: true })
      prompter(request).then(finish, (error: unknown) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(error)
      })
    })
  }

  /**
   * Make "always allow" true for the rest of this session and the next ones.
   *
   * The rule is added in memory **first** and the gate is asked again: an org
   * ceiling (`maxAllowedMode`) can cap what an allow rule grants, and a rule
   * the gate will not honour must not be persisted as if it were protection.
   * A disk failure leaves the in-session grant in place — the user's approval
   * must not become a denial — and degrades "always" to "this session", which
   * the next prompt makes visible.
   */
  private async persistAllowRule(
    tool: ToolDefinition,
    params: Record<string, unknown>,
    rule: string,
  ): Promise<void> {
    this.permission.allow(rule)
    if (this.permission.check(tool, params) === 'ask') {
      this.permission.removeRule(rule)
      return
    }
    try {
      const { addSettingsRule } = await import('../config/loader')
      addSettingsRule('allow', rule, 'user')
    } catch {
      /* in-memory grant stands; see the method comment */
    }
  }

  /**
   * Build a rich permission-denial error naming the mode (level), the setting
   * (rule/level) that caused the denial, and the correct fix (#52).
   *
   * The `decision` comes from `resolveApproval` and is used rather than re-derived:
   * `explainDenial` can only describe the *static* chain, so for a classifier
   * refusal it would report the underlying `mode-baseline`/`tool-default` and tell
   * the model to switch modes — advice that changes nothing, because the refusal is
   * the classifier's, not the mode's. The parameter is optional so the static path
   * keeps working unchanged where no decision is at hand.
   */
  private buildDenialError(
    name: string,
    tool: ToolDefinition,
    params: Record<string, unknown>,
    decision?: ApprovalDecision,
  ): string {
    if (decision?.source === 'classifier' && decision.denialReason === 'classifier-deny') {
      // Two different facts, and the model acts differently on each: a policy
      // refusal is final, while an unreachable/unreadable classifier means the call
      // was *held back* and a retry is appropriate. Telling it "denied" for the
      // second makes it abandon work that was never actually judged.
      const reason = decision.classifierReason ?? ''
      return decision.retryable
        ? t('errors.tool_denied_classifier_unavailable', { name, reason })
        : t('errors.tool_denied_classifier', { name, reason })
    }

    const { reason, rulePattern, target } = this.permission.explainDenial(tool, params)
    const mode = this.permission.getMode()
    switch (reason) {
      case 'deny-rule':
        return t('errors.tool_denied_deny_rule', { name, pattern: rulePattern ?? '?' })
      case 'ask-rule':
        return t('errors.tool_denied_ask_rule', { name, pattern: rulePattern ?? '?' })
      case 'dangerous-rm':
        return t('errors.tool_denied_dangerous_rm', { name, target: target ?? '?' })
      case 'dangerous-find':
        return t('errors.tool_denied_dangerous_find', { name, target: target ?? '?' })
      case 'world-writable-chmod':
        return t('errors.tool_denied_world_writable_chmod', { name, target: target ?? '?' })
      default:
        // mode-baseline / tool-default / legacy-rule / system-default — a mode
        // switch (or /permissions) resolves it.
        return t('errors.tool_denied_mode', { name, mode })
    }
  }

  getRuleEngine(): ExperienceRuleEngine | undefined {
    return this.ruleEngine
  }

  /** Lazily-initialized PatternAnalyzer singleton. */
  getPatternAnalyzer(): PatternAnalyzer {
    if (!this._patternAnalyzer) {
      this._patternAnalyzer = new PatternAnalyzer()
    }
    return this._patternAnalyzer
  }

  /** Lazily-initialized EffectivenessTracker singleton. */
  getEffectivenessTracker(): EffectivenessTracker {
    if (!this._effectivenessTracker) {
      this._effectivenessTracker = new EffectivenessTracker()
      this._effectivenessTracker.load()
    }
    return this._effectivenessTracker
  }

  /**
   * CRSI Phase 2: Lazily-initialized AutoMemoryEngine singleton.
   * Wires the CRSI Phase 1 pipeline (PatternAnalyzer, RuleEngine, EffectivenessTracker)
   * into the auto-reflection engine so that post-turn insights can feed rule generation.
   */
  getAutoMemory(): AutoMemoryEngine {
    if (!this._autoMemory) {
      this._autoMemory = new AutoMemoryEngine()
      // Wire CRSI Phase 1 → Phase 2 bridge
      this._autoMemory.setCrsiPipeline(
        this.getPatternAnalyzer(),
        this.getRuleEngine() || new ExperienceRuleEngine(),
        this.getEffectivenessTracker(),
      )
      this._autoMemory.setCrsiConfig(this.crsiConfig)
      // Wire SIS error signature DB for cross-session immunity
      this._autoMemory.setErrorSignatureDB(this.getErrorSignatureDB())

      // Wire CRSI ↔ MegaSystem provenance bridge (degrades gracefully
      // when the mipham-kg MCP server is not connected).
      const bridge = new CrsiProvenanceBridge(McpClient.getInstance())
      this._autoMemory.setProvenanceBridge(bridge)
      this.getEffectivenessTracker().setProvenanceBridge(bridge)
    }
    return this._autoMemory
  }

  /**
   * SIS Phase 0: Lazily-initialized ErrorSignatureDB singleton.
   * Provides persistent storage of known error patterns across sessions.
   * Public accessor for CLI commands (/sis errors, /sis stats, /sis clear).
   */
  getErrorSignatureDB(): ErrorSignatureDB {
    if (!this._errorSignatureDB) {
      this._errorSignatureDB = new ErrorSignatureDB()
    }
    return this._errorSignatureDB
  }

  /**
   * The pre-execution chain's dependencies, as a value.
   *
   * Built on every tool call rather than cached: `hookEngine` is assigned after
   * construction (`setHooks`), and the three lazy singletons must stay lazy.
   */
  getToolGateDeps(): ToolGateDeps {
    return {
      hookEngine: this.hookEngine,
      ruleEngine: this.ruleEngine,
      preflight: () => this.getPreFlightChecker(),
      constitution: () => this.getConstitutionLoader(),
      selfCritique: () => this.getSelfCritique(),
      recordErrorSignature: (toolName, params, error) => {
        this.getAutoCorrector().analyze(toolName, params, error)
      },
      crsiPreToolHook: this.crsiConfig?.preToolHook !== false,
      registry: this.registry,
      // Same reason as the tool context above: the self-critique call is a
      // model request and must hit this session's ledger.
      llm: this.getChatSeam(),
    }
  }

  /**
   * What a sub-agent needs to run the same gates as this loop.
   *
   * One producer (`Engine`) and one consumer (`SubAgent`). Before this existed,
   * all five production `new SubAgent(...)` sites passed `undefined` for the
   * hook engine and none of them reached the constitution / SIS / CRSI chain.
   */
  getSubAgentServices(): SubAgentServices {
    return {
      gate: this.getToolGateDeps(),
      inferenceHook: this.inferenceHookConfig,
      crsiConfig: this.crsiConfig,
      // Same resolver as the engine's own surface, parameterized by the model
      // the child resolved — a small child must not inherit the parent's set.
      harnessProfileFor: (modelId: string) => this.harnessProfileFor(modelId),
      // Direct `tool.execute` paths (sub-agents, workflows) record their
      // intents/outcomes here — the same log the main loop reads.
      sessionLog: this.context.getLog(),
      // Sub-agent tool-after events ride the same Vajra context/service.
      eventContext: this.getVajraEventContext(),
    }
  }

  /** Read-only: are the review gate / verification baseline actually wired on? */
  getSelfCheckStatus(): { reviewGate: boolean; verification: boolean } {
    return {
      reviewGate: Boolean(this.reviewGate?.enabled),
      verification: Boolean(this.verificationConfig?.enabled),
    }
  }

  /**
   * Tool context for sub-agents spawned outside `executeTool` (workflow
   * agents). Only the review gate's write tap is shared; the rest of that
   * context is built per tool call. The generation is captured here so a
   * callback outliving this turn does not open the next turn's gate.
   */
  getToolContext(): Partial<ToolContext> {
    const generation = this.reviewTurnGeneration
    return {
      onFileWrite: (p) => {
        if (generation === this.reviewTurnGeneration) this.recordWrite(p)
      },
      onCommand: (command, ok) => {
        if (generation === this.reviewTurnGeneration) this.recordCommand(command, ok)
      },
    }
  }

  /**
   * SIS Phase 0: Lazily-initialized PreFlightChecker singleton.
   * Checks tool calls against ErrorSignatureDB + ExperienceRuleEngine
   * before execution, enabling preventive error interception.
   */
  getPreFlightChecker(): PreFlightChecker {
    if (!this._preflightChecker) {
      this._preflightChecker = new PreFlightChecker(
        this.getErrorSignatureDB(),
        this.getRuleEngine(),
      )
    }
    return this._preflightChecker
  }

  /**
   * Recuris C 组件：Lazily-initialized PostFlightChecker singleton。
   * 事后验证「工具/env 观察是否支撑变更」，与 PreFlightChecker（事前拦截）互补。
   */
  getPostFlightChecker(): PostFlightChecker {
    if (!this._postFlightChecker) {
      this._postFlightChecker = createDefaultPostFlightChecker()
    }
    return this._postFlightChecker
  }

  /**
   * SIS Phase 2: Lazily-initialized AutoCorrector singleton.
   * Analyzes failed tool calls and suggests corrections based on
   * the error signature database.
   */
  private getAutoCorrector(): AutoCorrector {
    if (!this._autoCorrector) {
      this._autoCorrector = new AutoCorrector(this.getErrorSignatureDB())
    }
    return this._autoCorrector
  }

  /**
   * SIS Phase 3 (RSI Level 3): Lazily-initialized MetaRuleEngine singleton.
   * Analyzes accumulated SIS data (ErrorSignatureDB + EffectivenessTracker)
   * to discover meta-rules — rules about rules. This is the recursive
   * self-improvement core: the system improving its own ability to improve.
   */
  getMetaRuleEngine(): MetaRuleEngine {
    if (!this._metaRuleEngine) {
      this._metaRuleEngine = new MetaRuleEngine(
        this.getErrorSignatureDB(),
        this.getEffectivenessTracker(),
      )
    }
    return this._metaRuleEngine
  }

  /** Auto-Dream: Lazily-initialized background memory consolidation engine. */
  getDreamEngine(): DreamEngine {
    if (!this._dreamEngine) {
      this._dreamEngine = new DreamEngine()
    }
    return this._dreamEngine
  }

  /** Mipham Constitution: Lazily-initialized constitutional principle loader/enforcer. */
  getConstitutionLoader(): ConstitutionLoader {
    if (!this._constitutionLoader) {
      this._constitutionLoader = new ConstitutionLoader()
    }
    return this._constitutionLoader
  }

  /**
   * 共用同一只宪法 loader：Vajra 挂载前的对齐门与工具执行时的宪法审计读同一份
   * 原则表。各建一只时两处读到的是不同缓存，调整文件后会出现「一个说已更新、
   * 另一个仍是旧原则」的分叉。
   */
  setConstitutionLoader(loader: ConstitutionLoader): void {
    this._constitutionLoader = loader
  }

  /** Self-Critique: Lazily-initialized RLAIF-style tool-call safety verification. */
  getSelfCritique(): SelfCritique {
    if (!this._selfCritique) {
      const critique = resolveAuxiliaryModel(this.auxiliaryModels, 'critique')
      this._selfCritique = new SelfCritique(
        critique ? { model: critique.model, provider: critique.provider } : undefined,
      )
    }
    return this._selfCritique
  }

  /** Register a tool dynamically (used by MCP auto-registration). */
  registerTool(tool: ToolDefinition): void {
    if (this.tools.has(tool.name)) {
      process.stderr.write(t('errors.tool_collision', { name: tool.name }) + '\n')
      return
    }
    this.tools.set(tool.name, tool)
  }

  /** Remove a dynamically registered tool by name. */
  unregisterTool(name: string): void {
    this.tools.delete(name)
  }

  /** Register multiple tools at once. */
  registerTools(tools: ToolDefinition[]): void {
    for (const tool of tools) {
      this.tools.set(tool.name, tool)
    }
  }

  /**
   * Switch the active provider/model.
   *
   * Returns a warning when the model id is not in the registry: the context
   * window cannot be resized, so compaction keeps the *previous* model's limit.
   * Saying "✓ Switched" and nothing else made that silent — the user reads
   * success, then the next request is refused by a model whose window is
   * smaller than the size we are still willing to send.
   */
  switchProvider(providerId: string, modelId?: string): string | undefined {
    this.registry.switchProvider(providerId, modelId)
    // The prompt's density follows the active model. A no-op when no rebuilder
    // is registered (tests, embedded use) — those keep the prompt they built.
    this.context.refreshSystemPrompt()
    // Update context manager's max tokens to match the new model's context window
    if (!modelId) return undefined
    const model = this.registry.findModel(modelId)
    if (!model) {
      return t('errors.model_window_unknown', {
        model: modelId,
        window: this.context.getMaxTokens().toLocaleString('en-US'),
      })
    }
    const DISABLE_1M = process.env.MIPHAM_DISABLE_1M_CONTEXT === '1'
    const maxTokens = DISABLE_1M && model.contextWindow > 200_000 ? 200_000 : model.contextWindow
    this.context.updateMaxTokens(maxTokens, model.contextWindow)
    return undefined
  }

  /**
   * Switch provider/model, compacting with the OLD model first when the target
   * model's effective context window is smaller than what the conversation
   * currently needs.
   *
   * The compaction runs while the registry still points at the old provider so
   * the summarizer is the old model, but the context budget is temporarily set
   * to the target window so `compact()` shrinks far enough. On a blocked
   * compaction, an error, or when the result still does not fit the target
   * window, the old budget is restored and the switch is NOT applied.
   */
  async switchProviderWithCompaction(
    providerId: string,
    modelId?: string,
  ): Promise<
    | {
        ok: true
        warning?: string
        compacted?: boolean
        beforeTokens?: number
        afterTokens?: number
      }
    | { ok: false; error: string }
  > {
    if (!modelId) {
      return { ok: true, warning: this.switchProvider(providerId) }
    }
    const model = this.registry.findModel(modelId)
    if (!model) {
      // Unknown target: keep the existing switch warning behavior.
      return { ok: true, warning: this.switchProvider(providerId, modelId) }
    }
    const targetMax = this.effectiveWindow(modelId) ?? model.contextWindow
    if (!this.context.wouldExceedForWindow(targetMax, model.contextWindow)) {
      return { ok: true, warning: this.switchProvider(providerId, modelId) }
    }

    const oldMax = this.context.getMaxTokens()
    const oldWindow = this.context.getContextWindow()
    const beforeTokens = this.context.getEstimatedTokens()
    // Apply the target budget before compacting so the compaction passes stop
    // under the NEW limit; the registry still selects the old model/provider.
    this.context.updateMaxTokens(targetMax, model.contextWindow)
    let compacted:
      | { blocked: true; reason?: string }
      | { blocked: false; result: { before: number; after: number; stillOverBudget: boolean } }
    try {
      compacted = await this.compactConversation(
        'switching to a model with a smaller context window',
      )
    } catch (err) {
      this.context.restoreTokenLimits(oldMax, oldWindow)
      return {
        ok: false,
        error: `Could not compact context before switching: ${err instanceof Error ? err.message : String(err)}. Kept the current model.`,
      }
    }
    if (compacted.blocked) {
      this.context.restoreTokenLimits(oldMax, oldWindow)
      return {
        ok: false,
        error: `Could not compact context before switching: ${compacted.reason ?? 'compaction was blocked'}. Kept the current model.`,
      }
    }
    const afterTokens = this.context.getEstimatedTokens()
    if (afterTokens > targetMax) {
      this.context.restoreTokenLimits(oldMax, oldWindow)
      return {
        ok: false,
        error:
          `Context is still too large for ${modelId} (${afterTokens.toLocaleString('en-US')} > ` +
          `${targetMax.toLocaleString('en-US')} tokens) after compaction. Kept the current model.`,
      }
    }
    const warning = this.switchProvider(providerId, modelId)
    return { ok: true, warning, compacted: true, beforeTokens, afterTokens }
  }

  /**
   * The context window a model actually gets in this process: its nominal size,
   * unless the 1M cap is disabled and it exceeds 200K — the same rule
   * `switchProvider` applies, so the fallback notice reports the *effective*
   * window, not the model sheet's.
   */
  private effectiveWindow(modelId: string): number | undefined {
    const model = this.registry.findModel(modelId)
    if (!model) return undefined
    return process.env.MIPHAM_DISABLE_1M_CONTEXT === '1' && model.contextWindow > 200_000
      ? 200_000
      : model.contextWindow
  }

  /** `1000000` → `1M`, `128000` → `128K` — for the fallback context-window notice. */
  private fmtWindow(n: number): string {
    return n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`
  }

  /** Bound a hook's `additionalContext` — see `MAX_HOOK_CONTEXT_CHARS`. */
  private capHookContext(text: string): string {
    if (text.length <= MAX_HOOK_CONTEXT_CHARS) return text
    return (
      `${text.slice(0, MAX_HOOK_CONTEXT_CHARS)}\n` +
      `[…truncated: hook additionalContext was ${text.length.toLocaleString('en-US')} characters, ` +
      `only the first ${MAX_HOOK_CONTEXT_CHARS.toLocaleString('en-US')} were kept]`
    )
  }

  /**
   * Wrap context compaction with PreCompact/PostCompact hooks.
   *
   * A blocking PreCompact hook MUST stop the compaction. We used to read only
   * `additionalContext`, so a hook's `decision: block` and its reason were
   * discarded and the compaction ran anyway (CC 2.1.334-066). The caller
   * decides how to surface the block: the turn continues without compacting,
   * and the 413 retry path falls through to its ordinary failure handling.
   */
  private async compactWithHooks(
    heading: string,
    signal?: AbortSignal,
  ): Promise<
    | { blocked: true; reason?: string }
    | { blocked: false; result: { before: number; after: number; stillOverBudget: boolean } }
  > {
    if (this.hookEngine) {
      const preResult = await this.hookEngine.executePreCompact(this.sessionId)
      if (!preResult.allowed) {
        return {
          blocked: true,
          reason: preResult.reason || 'a PreCompact hook blocked compaction',
        }
      }
      if (preResult.additionalContext) {
        this.context.injectContext(
          'pre-compact',
          `[Pre-compact context]: ${this.capHookContext(preResult.additionalContext)}`,
        )
      }
    }

    const result = await this.context.compact(heading, signal)

    // 规则那一段是启动那一刻的拷贝。会话中被改过的 `CLAUDE.md` / `AGENTS.md` /
    // `USER.md` 若不重读，压缩换掉的只是对话，规则还是旧的 —— 而压缩正是「对话刚
    // 被替换」的那一刻，用户会以为模型拿到了新规则。重建器里先回读磁盘再重建；
    // 没登记重建器时（daemon）是空操作。
    this.context.refreshSystemPrompt()

    if (this.hookEngine) {
      const postResult = await this.hookEngine.executePostCompact(this.sessionId)
      if (postResult.additionalContext) {
        this.context.injectContext(
          'post-compact',
          `[Post-compact context]: ${this.capHookContext(postResult.additionalContext)}`,
        )
      }
    }
    return { blocked: false, result }
  }

  /**
   * Manual compaction entry point (`/compact`): uses the same PreCompact /
   * PostCompact hooks and system-prompt refresh as automatic compaction.
   */
  async compactConversation(
    heading = 'user requested compaction',
    signal?: AbortSignal,
  ): Promise<
    | { blocked: true; reason?: string }
    | { blocked: false; result: { before: number; after: number; stillOverBudget: boolean } }
  > {
    return this.compactWithHooks(heading, signal)
  }

  /** Fire Stop hook. If blocked, feed the reason back to the AI and continue. */
  private async *checkStopHook(
    signal?: AbortSignal,
    roundsLeft: number = this.maxToolTurns,
  ): AsyncGenerator<StreamChunk> {
    const { block, systemMessage } = await this.stopCheck(roundsLeft, signal)
    if (systemMessage) yield { type: 'warning', content: systemMessage }
    for (const warning of this.takeHookWarnings()) {
      yield { type: 'warning', content: warning }
    }
    if (!block) return

    // A block asks for more work, and more work means another round — which the
    // turn may have none of left. Saying so is the point: a hook quietly ignored
    // is worse than one told it has been overruled.
    if (roundsLeft <= 0) {
      yield {
        type: 'warning',
        content: t('errors.stop_hook_budget_spent', {
          max: String(this.maxToolTurns),
          reason: block.reason,
        }),
      }
      return
    }

    // Feed the block reason back to the AI and continue. A hook that blocks with
    // a whole log attached must not overflow the context it just refused to end.
    this.context.injectContext(block.source, this.capHookContext(block.text))
    yield* this.continueWithTools(signal, roundsLeft)
  }

  /**
   * 什么构成了「这一轮还结束不了」。
   *
   * 两条来源，同一个后果：用户配置的 Stop 钩子（它先说话，先到先得），以及内置的
   * 数字出处判定。后者不需要钩子引擎 —— 它是产品行为，不是可配置项。
   */
  private async stopCheck(
    roundsLeft: number = this.maxToolTurns,
    signal?: AbortSignal,
  ): Promise<{
    block: { source: string; text: string; reason: string } | null
    systemMessage?: string
  }> {
    let systemMessage: string | undefined
    if (this.hookEngine) {
      const stopResult = await this.hookEngine.executeStop(this.sessionId)
      systemMessage = stopResult.systemMessage
      if (stopResult.decision === 'block') {
        const reason = stopResult.reason || 'Continue working.'
        return {
          block: {
            source: 'stop-hook',
            text: t('system.context.stop_blocked', { reason }),
            reason,
          },
          systemMessage,
        }
      }
    }

    const baseline = this.checkVerificationBaseline(roundsLeft)
    if (baseline.block) {
      return { block: baseline.block, systemMessage: baseline.systemMessage ?? systemMessage }
    }
    systemMessage = baseline.systemMessage ?? systemMessage

    const gate = await this.checkReviewGate(roundsLeft, signal)
    if (gate.block) return { block: gate.block, systemMessage: gate.systemMessage ?? systemMessage }
    systemMessage = gate.systemMessage ?? systemMessage

    const claims = this.unprovenNumbers()
    if (!claims) return { block: null, systemMessage }
    // 提示语给模型，`reason` 只留数字本身 —— 预算用完时那条告警是给**人**看的，
    // 把整段问话塞进 warning 只会让人读一屏。
    return {
      block: {
        source: 'number-provenance',
        text: t('system.context.numbers_unproven', { claims }),
        reason: claims,
      },
      systemMessage,
    }
  }

  /**
   * Fourth stop source (after the Stop hook, before the review gate): did the
   * mechanical checks the project implies actually run after the last source
   * edit? Observation only — nothing is executed here. Missing checks block
   * once; the report then travels to the reviewer as a known gap.
   */
  private checkVerificationBaseline(roundsLeft: number): {
    block: { source: string; text: string; reason: string } | null
    systemMessage?: string
  } {
    const config = this.verificationConfig
    if (!config || !config.enabled) return { block: null }

    // Fail open: a deleted cwd makes `process.cwd()` throw on Node, and a
    // broken manifest read must not crash the stop path.
    let baseline
    try {
      const cwd = typeof config.cwd === 'function' ? config.cwd() : config.cwd
      baseline = detectProjectBaseline(cwd)
    } catch {
      return { block: null }
    }
    if (!baseline) return { block: null }
    if (
      !hasSourceWrite(
        baseline,
        this.turnWriteEvents.map((e) => e.path),
      )
    ) {
      return { block: null }
    }

    const sourceWrites = this.turnWriteEvents.filter((e) => hasSourceWrite(baseline, [e.path]))
    const lastSourceWriteSeq = sourceWrites.reduce((max, e) => Math.max(max, e.seq), -1)
    const report = evaluateBaseline(baseline, this.turnCommands, lastSourceWriteSeq)
    this.baselineReport = report

    if (report.missing.length === 0) return { block: null }
    const missing = report.missing.join(', ')

    if (roundsLeft <= 0) {
      return {
        block: null,
        systemMessage: t('errors.verification_budget_spent', { missing }),
      }
    }
    if (this.verificationBlocked) return { block: null }
    this.verificationBlocked = true
    return {
      block: {
        source: 'verification-baseline',
        text: t('errors.verification_missing', { missing }),
        reason: missing,
      },
      systemMessage: t('errors.verification_missing', { missing }),
    }
  }

  /**
   * Third stop source: after a turn that wrote files, run one independent
   * review. FAIL blocks and feeds the findings back; a broken reviewer is
   * fail-open (a bad gate must not trap the turn).
   *
   * `roundsLeft` is checked here rather than in the caller: the caller's budget
   * warning would throw a FAIL away, and the longest turns are exactly where
   * files were written.
   */
  private async checkReviewGate(
    roundsLeft: number,
    signal?: AbortSignal,
  ): Promise<{
    block: { source: string; text: string; reason: string } | null
    systemMessage?: string
  }> {
    const gate = this.reviewGate
    if (!gate || !gate.enabled) return { block: null }
    if (this.reviewWriteOps === 0 || this.reviewedAtOps === this.reviewWriteOps) {
      return { block: null }
    }

    // A cancelled turn has nothing to review. The user aborted it (Esc / Ctrl+C,
    // or submitting the next message while the turn was still finishing), so the
    // reviewer would start against an already-aborted signal and throw "Aborted"
    // — which this method would then report as "review gate could not run". That
    // turns the user's own cancel into a malfunction notice.
    if (signal?.aborted) {
      this.reviewedAtOps = this.reviewWriteOps
      return { block: null }
    }

    if (this.reviewRounds >= gate.maxRounds) {
      this.reviewedAtOps = this.reviewWriteOps
      return {
        block: null,
        systemMessage: t('errors.review_gate_budget_spent', { max: String(gate.maxRounds) }),
      }
    }

    // Only regular files are reviewable. A turn that wrote a scratch script
    // and removed it before answering, or a path that only looks written (a
    // device like /dev/null, a directory), leaves nothing to inspect — the
    // reviewer was handed a non-file, wandered around with tools it was not
    // supposed to use, and ended without a VERDICT. Skip instead of spending a
    // review round on something that is not a file.
    const reviewCwd = typeof gate.cwd === 'function' ? gate.cwd() : gate.cwd
    const changedFiles = [...this.turnWrites].filter((p) => {
      const full = isAbsolute(p) ? p : resolve(reviewCwd, p)
      try {
        return statSync(full).isFile()
      } catch {
        return false
      }
    })
    if (changedFiles.length === 0) {
      this.reviewedAtOps = this.reviewWriteOps
      return { block: null }
    }

    this.reviewRounds++
    // Announce the review: the answer is already on screen, and the reviewer's
    // sub-agent has its own round trips, so without this the turn looks finished
    // and the user cancels it (which is exactly the abort we no longer report).
    this.reviewActivityListener?.(true)
    let result
    try {
      result = await gate.runner({
        cwd: reviewCwd,
        userPrompt: this.turnPrompt,
        changedFiles,
        round: this.reviewRounds,
        maxRounds: gate.maxRounds,
        previousFindings: this.lastReviewFindings,
        authorResponse: this.lastAssistantText(),
        baseline: this.baselineReport,
        signal,
      })
    } catch (err) {
      result = {
        status: 'error' as const,
        message: err instanceof Error ? err.message : String(err),
      }
    } finally {
      this.reviewActivityListener?.(false)
    }

    if (result.status === 'pass') {
      this.reviewedAtOps = this.reviewWriteOps
      this.lastReviewFindings = undefined
      return { block: null }
    }

    if (result.status === 'error') {
      this.reviewedAtOps = this.reviewWriteOps
      // The abort landed while the reviewer was running: the turn was cancelled
      // under it, so this is not a gate failure and must not be reported as one.
      if (signal?.aborted) return { block: null }
      return {
        block: null,
        systemMessage: t('errors.review_gate_error', { message: result.message }),
      }
    }

    this.lastReviewFindings = result.findings
    // No budget left: blocking would be discarded by the caller, but the
    // findings still reach the operator as a warning.
    if (roundsLeft <= 0) {
      this.reviewedAtOps = this.reviewWriteOps
      return {
        block: null,
        systemMessage: this.capHookContext(`[review gate] ${result.findings}`),
      }
    }

    const firstLine = result.findings.split('\n', 1)[0]?.trim() || 'issues found'
    return {
      block: {
        source: 'review-gate',
        text: `[review gate ${this.reviewRounds}/${gate.maxRounds}]\n${result.findings}`,
        reason: `review gate round ${this.reviewRounds}/${gate.maxRounds}: ${firstLine}`,
      },
    }
  }

  /** The author's last assistant text, for a round-2 review's rebuttal context. */
  private lastAssistantText(): string | undefined {
    const messages = this.context.getMessages()
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!
      if (message.role !== 'assistant') continue
      const text =
        typeof message.content === 'string'
          ? message.content
          : (message.content as Array<{ type: string; text?: string }>)
              .filter((block) => block.type === 'text')
              .map((block) => block.text ?? '')
              .join('\n')
      const trimmed = text.trim()
      return trimmed ? this.capHookContext(trimmed) : undefined
    }
    return undefined
  }

  /**
   * 「这个数是你量出来的，还是你推出来的？」
   *
   * 判据只收窄到**带计数单位的数量**（见 `number-provenance.ts`），出处只认本轮
   * 工具结果与用户这句话 —— 模型自己前一轮写下的话不算，那正是「先猜一个、再当
   * 事实复述」的形状。每轮至多问一次：问过还不改口就作罢，否则一次质疑会变成
   * 一台永动机。
   */
  private unprovenNumbers(): string | null {
    if (this.numberNudgeSent) return null
    const messages = this.context.getMessages()

    let reply = ''
    for (let i = messages.length - 1; i >= 0 && !reply; i--) {
      const message = messages[i]!
      if (message.role === 'assistant') reply = flatText(message.content)
    }
    if (!reply) return null

    const evidence = [
      this.currentTurnInput,
      ...messages.map((m) => (Array.isArray(m.content) ? toolResultText(m.content) : '')),
    ].join('\n')

    const claims = unprovenCountClaims(reply, evidence)
    if (claims.length === 0) return null
    this.numberNudgeSent = true
    return claims.map((c) => `\`${c.context}\``).join(' / ')
  }
}

/** 一条消息里的可见文本（不含 tool_use 入参与 thinking）。 */
function flatText(content: Message['content']): string {
  if (typeof content === 'string') return content
  return content
    .filter((b) => b.type === 'text')
    .map((b) => (b.type === 'text' ? b.text : ''))
    .join('\n')
}

/** 一条消息里的工具结果正文 —— 数字的唯一合法出处。 */
function toolResultText(content: ContentBlock[]): string {
  return content
    .filter((b) => b.type === 'tool_result')
    .map((b) => (b.type === 'tool_result' ? b.content : ''))
    .join('\n')
}

/**
 * Does this failure say "the request itself does not fit"?
 *
 * Kept narrow on purpose: a false positive costs one wasted compaction (the turn
 * retries either way), while a false negative ends the turn with a raw upstream
 * error the user cannot act on. All of these phrasings are ones the providers
 * actually send — the 413 family is what a proxy or gateway in front of the
 * provider returns when the *request* is over its limit (retrying it verbatim
 * fails identically; compacting is what changes the size), and the last is the
 * one a 1M-context model returns while the account has not enabled the charge.
 */
export function isContextOverflowError(message: string | null | undefined): boolean {
  return isContextOverflowMessage(message)
}

/**
 * Turn a transport-level failure into words the user can act on.
 *
 * A proxy or gateway that cuts or rewrites a compressed response surfaces as
 * `ZlibError: incorrect header check` or a bare JSON parse failure. Those are
 * diagnoses for us, not for the person reading the turn — but dropping them
 * entirely would take away the only clue, so the plain sentence comes first and
 * the original follows in parentheses.
 */
export function explainTransportFailure(message: string): string {
  if (
    /zlib|decompress|incorrect header check|invalid (?:stored )?block type|unexpected end of (?:file|stream)/i.test(
      message,
    )
  ) {
    return (
      'The reply was cut or damaged in transit — a proxy or gateway is the usual cause. ' +
      `Try again; if it keeps happening, check the proxy. (${message})`
    )
  }
  if (/JSON parse error|unexpected token|unexpected end of JSON input/i.test(message)) {
    return (
      "The provider's reply could not be read (malformed JSON — often a proxy or gateway " +
      `rewriting the response). (${message})`
    )
  }
  return message
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true
  if (
    typeof DOMException !== 'undefined' &&
    err instanceof DOMException &&
    err.name === 'AbortError'
  )
    return true
  return false
}
