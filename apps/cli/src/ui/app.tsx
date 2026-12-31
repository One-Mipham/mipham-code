import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { Box, Text, useInput } from 'ink'
import { basename } from 'node:path'
import TextInput from 'ink-text-input'
import { ErrorBoundary } from './error-boundary'
import { useCtrlCConfirm } from './ctrl-c-confirm'
import { formatThinking } from './thinking'
import { startTurn } from './goal-turn'
import type { QueryEngine } from '../core/engine'
import type { RemoteEngine } from '../daemon/remote-engine'
import type { MiphamConfig } from '../shared/index.ts'
import type { Llm } from '../providers/llm'
import { AUTOCOMPLETE_MAX_CONTEXT, type RecentMessage } from '../core/autocomplete'
import { MODE_CYCLE } from '../core/permission-config'
import { readGitBranch, resolveGitPr, prColor, type GitPr } from '../core/git-pr'
import type { SkillsLoader } from '../skills/loader'
import type { PluginManager } from '../plugin/plugin-manager'
import {
  getFocusModePreference,
  getPreference,
  setFocusModePreference,
  setPreference,
} from '../config/preferences'
import { saveProviderApiKey } from '../config/loader'
import { recordCommand } from '../telemetry/index'
import { recordCrash } from '../telemetry/crash'
import { AgentRegistry } from '../agent/agent-registry'
import { getBackgroundAgentRegistry } from '../agent/background-registry'
import { getMessageRouter, parseMention, resolveRecipientSession } from '../agent/message-router'
import {
  discoverSessions,
  renameActiveSession,
  deriveSessionTitle,
  isDefaultSessionName,
} from '../agent/cross-session/discovery'
import { ChatPanel } from './chat'
import { InputBar } from './input'
import { recordKeyEvent, recordRenderCommit } from './input-debug'
import { ModelPicker } from './picker'
import { CopyPicker, type CopyPickerItem } from './copy-picker'
import { ApprovalPrompt } from './approval-prompt'
import type { ApprovalChoice, ApprovalRequest } from '../core/approval-prompt'
import { AgentFooter, type AgentEntry } from './agent-footer'
import type { ThinkingTiming } from './turn-status'
import { GraftStatusLine } from './graft-status'
import { TerminalWindowBar } from './terminal-window-bar'
import { checkForUpdatesAsync, type UpdateStatus } from '../shared/update'
import { collapseNoopTicks } from './loop-noop'

/** Current context-window usage % — undefined when unknown (remote stub). */
function contextUsagePct(engine: QueryEngine | RemoteEngine): number | undefined {
  const ctx = engine.getContext() as {
    getEstimatedTokens(): number
    getMaxTokens?(): number
  }
  const max = ctx.getMaxTokens?.()
  if (!max || max <= 0) return undefined
  return Math.round((ctx.getEstimatedTokens() / max) * 100)
}

/**
 * 本会话的计费 token 合计（四桶），给页脚用。
 *
 * 远端 attach 的 tracker 只有 `getStats()`、没有本地账 —— 那类会话返回 undefined，
 * 让页脚省略这一段，而不是编一个 0 出来。
 */
export function sessionTokens(engine: QueryEngine | RemoteEngine): number | undefined {
  const tracker = engine.getUsageTracker?.() as { totalApiTokens?: unknown } | undefined
  const total = tracker?.totalApiTokens
  return typeof total === 'number' && total > 0 ? total : undefined
}
import { AgentViewDashboard } from '../agent-view/dashboard'
import { AgentSessionView } from '../agent-view/session-view'
import type { AgentViewManager } from '../agent-view/agent-view-manager'
import { WorkflowProgress } from './workflow-progress.js'
import { GoalProgress } from './goal-progress.js'
import {
  commandLabelFor,
  getCommand,
  looksLikeSlashCommand,
  parseSlashCommand,
  unknownCommandMessage,
  handleSwitch,
  runCommandHandler,
  statuslineVisibility,
  type CommandContext,
  type StatuslineMode,
} from './commands'
import { useI18n } from '../i18n-context'
import type { PermissionMode } from '../shared/index.ts'
import { safeSlice, sanitizeForDisplay } from '../shared/sanitize.ts'
import { recordLoopTurn, readAutoloopJournal } from '../commands/autoloop-journal.js'
import {
  cancelAllSessionTimers,
  missedWakeupNotice,
  resumeWakeups,
} from '../tools/scheduling/schedule-wakeup.js'
import { startCronPoller } from '../core/cron-poller'
import { exitSession } from '../core/session-exit'

interface AppProps {
  engine: QueryEngine | RemoteEngine
  config: MiphamConfig
  initialProvider?: string
  initialModel?: string
  lang?: string
  skillsLoader?: SkillsLoader
  pluginManager?: PluginManager
  version?: string
  sessionId?: string
  agentViewManager?: AgentViewManager
  reloadPlugins?: () => { plugins: number; skills: number; commands?: number }
}

export interface ToolMeta {
  name: string
  input: string
  output?: string
  collapsed: boolean
  /** Original tool name before Claude Code display renaming (e.g. Write→Update). */
  originalName?: string
  /** Held back by the auto-mode classifier — rendered as a dim "Not run" row (296-056). */
  notRun?: boolean
  /**
   * The call finished without producing output (stopped, or a tool that returns
   * nothing). Rendered as "No result recorded" — without it the collapsed group
   * keeps the call row and says nothing about how it ended, which reads as a
   * call still running.
   */
  noResult?: boolean
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  toolMeta?: ToolMeta
}

/**
 * Compose the transcript line for a background-task notification.
 *
 * `chat.tsx` renders `toolMeta.output` *before* `msg.content`, so a completed
 * task that carried the raw output preview made its own composed line
 * (`◼ <desc> · finished`) unreachable — the user saw a truncated raw-output row
 * and no completion statement. Running/failed tasks keep the preview (that is
 * the live signal); a completed one reports cleanly.
 */
export function taskNotificationMessage(tn: {
  status: 'started' | 'completed' | 'failed'
  description: string
  content?: string
  error?: string
}): ChatMessage {
  const isDone = tn.status === 'completed'
  const symbol = isDone ? '◼' : '✳'
  const preview = tn.content
    ? tn.content.slice(0, 120) + (tn.content.length > 120 ? '...' : '')
    : tn.error
      ? `Error: ${tn.error.slice(0, 120)}`
      : '(no output)'
  return {
    role: 'system',
    content: `${symbol} ${tn.description}${isDone ? ` · finished` : ''}`,
    toolMeta: {
      name: isDone ? '' : 'task',
      input: tn.description || '',
      ...(isDone ? {} : { output: preview }),
      collapsed: false,
    },
  }
}

interface AgentProgress {
  name: string
  description: string
  startTime: number
  tokensUsed?: number
  isTask?: boolean
  /** Unique identifier for multi-agent tracking. */
  id?: string
}

// Version is read fresh from package.json at startup via runApp prop
// (bypasses Bun module caching after npm update)

// The wheel is `MODE_CYCLE` — imported, not copied. This file used to hold its own
// array, which is how a help screen and a footer come to advertise a mode the wheel
// cannot reach: two lists that agree on the day they are written and drift after.
// Labels aligned with Claude Code terminology: describe behavior, not capability.
const PERMISSION_COLORS: Record<PermissionMode, string> = {
  default: 'white',
  acceptEdits: 'blue',
  plan: 'yellow',
  auto: 'magenta',
  bypassPermissions: 'red',
}

// 页脚那一行的**字形**，取值与 Claude Code 二进制里那四个格逐字对齐（`$Pe="⏸"` /
// `Ije="⏵⏵"`）：`default` **什么都不显示**、`acceptEdits` 与 `auto` 都是 `⏵⏵`、`plan` 是 `⏸`。
// 这本是设计文档决策 9 的一半，Step 6/7 只做了标签派生、漏了字形，此处补上。
// `bypassPermissions` 在 CC 的转盘上没有对应格（它的转盘 4 格、我们这张是 5 档），
// 无从对照 ⇒ **保留既有渲染** `⏵⏵`，是最小的选择而不是新决定。
// 穷尽 `Record` 与 `PERMISSION_COLORS` 同形：将来加档位忘了字形是**编译错**，不是静默空串。
const PERMISSION_GLYPHS: Record<PermissionMode, string> = {
  default: '',
  acceptEdits: '⏵⏵',
  plan: '⏸',
  auto: '⏵⏵',
  bypassPermissions: '⏵⏵',
}

/**
 * 页脚前缀 = `<字形> `，**没有字形时连那个空格都不留**（否则 `default` 那一行会以空格起头）。
 *
 * 与 `PERMISSION_LABELS` 合成**单独一个**文本节点交给 Ink：分两处写时，中间那点缩进是否
 * 落成空格取决于 JSX 的空白折叠规则 —— 一件与权限无关、却会改变用户读到的东西的巧合。
 */
export function permissionGlyphPrefix(mode: PermissionMode): string {
  const glyph = PERMISSION_GLYPHS[mode]
  return glyph ? `${glyph} ` : ''
}

/** 页脚读模式所需的最小面 —— `QueryEngine` 与 `RemoteEngine` 都满足。 */
export type PermissionSource = {
  setMode(mode: PermissionMode): void
  getMode(): PermissionMode
}

/**
 * 页脚那一行是**执行的镜像，不是本地猜的值**。
 *
 * 组织级限制（`maxAllowedMode` / `forbiddenModes`）会在 `setMode` 里**静默改写**你请求的
 * 那一档，所以页脚存「请求值」就会报出一个引擎不会给你的权限 —— 说放行、实际审批。
 * 初始值与每次 Shift+Tab 都从这里回读。
 */
export function livePermissionMode(permission: PermissionSource): PermissionMode {
  return permission.getMode()
}

/** 走一档 Shift+Tab 循环，然后**回读**真正生效的模式（上限可能把这一档压回去）。 */
export function cyclePermissionMode(
  permission: PermissionSource,
  current: PermissionMode,
): PermissionMode {
  // An off-wheel *current* mode is reachable, not hypothetical: `bypassPermissions`
  // is legal (`ALL_MODES`) without being cyclable, so `permission: bypassPermissions`
  // in config puts the user in a state the wheel has no slot for. `indexOf` then
  // answers `-1`, and `(-1 + 1) % length` lands on slot 0 by arithmetic accident.
  // Spelled out here so it is a decision rather than an accident: off-wheel goes to
  // the wheel's first slot, the same answer `nextMode` gives. That slot is `default`,
  // which is **not** the narrowest mode (`plan` is) — the wheel is not a permissiveness
  // order — but it *is* narrower than the only off-wheel state you can reach,
  // `bypassPermissions`, so the step still points away from wider.
  const idx = MODE_CYCLE.indexOf(current)
  const next = idx === -1 ? MODE_CYCLE[0]! : MODE_CYCLE[(idx + 1) % MODE_CYCLE.length]!
  permission.setMode(next)
  return permission.getMode()
}

/**
 * A retried turn (`chunk.restart`) supersedes the attempt before it.
 *
 * The engine drops that attempt's accumulated text and tool calls — but the
 * engine's accumulator is not the screen. The bubble the attempt opened stays
 * in the message list, and the retry's text appends to it, so the user reads a
 * reply the model never finished as the beginning of the answer that replaced
 * it. Same class as a stale line left by any retry: what was discarded is still
 * on display.
 *
 * `bubble` is the assistant message *object* this attempt pushed, or `null` if
 * it never got to text (a failure during reasoning has nothing to remove).
 * Identity, not position: tool-result rows can sit after the bubble within the
 * same turn, and a previous answer with identical text must not be the one that
 * disappears.
 */
export function dropSupersededAttempt<T extends { role: string }>(
  messages: T[],
  bubble: T | null,
): T[] {
  if (!bubble || bubble.role !== 'assistant') return messages
  const idx = messages.indexOf(bubble)
  return idx === -1 ? messages : messages.filter((_, i) => i !== idx)
}

/** 预览截断按 UTF-16 码元计数，落点若正好夹在一个代理对中间，切完就留下
 *  **半个** emoji（终端渲染成 U+FFFD）。落点是高代理时后退一个码元即可。 */
export function truncateForDisplay(text: string, max: number): string {
  return safeSlice(text, max)
}

/**
 * Collapse a tool result to the one-line preview shown under its call row.
 *
 * Shared with the stream handler so a short result (≤ 20 chars) is still
 * displayed as output instead of falling into the "no result recorded" row.
 */
export function formatToolResultPreview(
  toolName: string | undefined,
  input: Record<string, unknown> | undefined,
  output: string,
): string {
  const isFileOp = toolName === 'Write' || toolName === 'Edit'
  if (isFileOp && input?.file_path) {
    const filePath = String(input.file_path)
    const newContent = String(input.content || input.new_string || '')
    const lineCount = newContent.split('\n').length
    return `Updated ${filePath} · ${lineCount} lines`
  }
  const firstLine = safeSlice(output.split('\n')[0]!, 200)
  return firstLine.length < output.length ? `${firstLine}...` : firstLine
}

/** Format a tool's input parameters into a compact one-line detail string.
 *  Tool display names follow Claude Code convention: Write/Edit → Update. */
export function formatToolDetail(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'Bash':
      return sanitizeForDisplay((input.command as string) || '')
    case 'Read':
      return (input.file_path as string) || ''
    case 'Write':
      return (input.file_path as string) || '' // displayed as "Update" in chat
    case 'Edit':
      return `${(input.file_path as string) || ''}: ${truncateForDisplay((input.old_string as string) || '', 60)}` // displayed as "Update" in chat
    case 'Grep':
      return (input.pattern as string) || ''
    case 'Glob':
      return (input.pattern as string) || ''
    case 'Agent':
      return `${(input.subagent_type as string) || 'general'}, "${truncateForDisplay((input.description as string) || (input.prompt as string) || '', 80)}"`
    case 'WebSearch':
      return (input.query as string) || ''
    case 'WebFetch':
      return (input.url as string) || ''
    case 'Task':
      return `"${(input.subject as string) || ''}"`
    default:
      return truncateForDisplay(JSON.stringify(input), 80)
  }
}

/** Claude Code display name: maps Write/Edit → Update for parity. */
/**
 * Put text on the system clipboard. macOS/Windows only; Linux is left alone to
 * avoid a hard dependency on xclip/wl-copy. Failures are swallowed — the content
 * was still shown on screen, and a clipboard miss is not worth an error frame.
 */
async function writeClipboard(text: string): Promise<void> {
  try {
    const { execSync } = await import('node:child_process')
    if (process.platform === 'darwin') {
      execSync('pbcopy', { input: text })
    } else if (process.platform === 'win32') {
      execSync('clip', { input: text })
    }
  } catch {
    /* content is still displayed */
  }
}

function toolDisplayName(name: string): string {
  if (name === 'Write' || name === 'Edit') return 'Update'
  return name
}

export function App({
  engine,
  config,
  initialProvider,
  initialModel,
  lang: _lang,
  skillsLoader,
  pluginManager,
  version,
  sessionId,
  agentViewManager,
  reloadPlugins,
}: AppProps) {
  const { t, locale } = useI18n()
  const PERMISSION_LABELS = useMemo<Record<PermissionMode, string>>(
    () => ({
      default: t('ui.permission.manual'),
      acceptEdits: t('ui.permission.accept_edits'),
      plan: t('ui.permission.plan_mode'),
      auto: t('ui.permission.auto_mode'),
      bypassPermissions: t('ui.permission.bypass'),
    }),
    [t],
  )
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const autocompleteLlm = useMemo<Llm | undefined>(() => {
    // RemoteEngine（daemon 远程）无本地 LLM → 补全禁用；QueryEngine 取注入 LLM 或回退 registry。
    if (!('getLlm' in engine)) return undefined
    return engine.getLlm() ?? engine.getRegistry()
  }, [engine])

  const recentMessages = useMemo<RecentMessage[]>(
    () =>
      messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-AUTOCOMPLETE_MAX_CONTEXT)
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    [messages],
  )
  const [isLoading, setIsLoading] = useState(false)
  /**
   * An open permission prompt. The engine is awaiting `resolve` for this entry,
   * so the turn is paused until the user answers (or aborts).
   *
   * Only `QueryEngine` can produce one — attach mode's `RemoteEngine` never
   * hands in a prompter, so its denial path is unchanged.
   */
  const [pendingApproval, setPendingApproval] = useState<{
    request: ApprovalRequest
    resolve: (choice: ApprovalChoice) => void
  } | null>(null)
  /** Idle-drain tick — bumped by the engine's onEnqueue callback whenever the
   *  ScheduleWakeup timer fires while the engine is idle. Drives the idle-drain
   *  effect so a queued /loop wakeup re-invokes without waiting for user input. */
  const [wakeupTick, setWakeupTick] = useState(0)
  const [providerId, setProviderId] = useState(initialProvider || config.defaultProvider)
  const [modelId, setModelId] = useState(initialModel || config.defaultModel)
  const [pickerOpen, setPickerOpen] = useState(false)
  /** `/copy` with no argument — candidates for the interactive copy picker. */
  const [copyPicker, setCopyPicker] = useState<{ items: CopyPickerItem[] } | null>(null)
  // ↑/↓ 翻历史用的已提交输入。**必须住在这里而不是 InputBar 里** —— InputBar 会被
  // 卸载（pickerOpen 三元 / apiKeyPrompt 早退 / Ctrl+G），组件内 state 随之清零，
  // 于是「开一次模型选择器，历史就没了」（ROADMAP D7）。
  const [inputHistory, setInputHistory] = useState<string[]>([])
  // The draft lives here for the same reason history does (see the note above):
  // InputBar is unmounted by the picker / API-key prompt / agent view.
  const [inputDraft, setInputDraft] = useState('')
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null)
  // Current git branch. Read on demand rather than frozen at mount: `/cd`
  // moves the session into another repository and the footer used to keep
  // naming the previous one's branch (CC 2.1.176-012).
  const [gitBranch, setGitBranch] = useState<string | null>(() => readGitBranch())
  // Current branch's PR (head = branch) — async detect; gh unavailable / no PR → null.
  const [gitPr, setGitPr] = useState<GitPr | null>(null)
  useEffect(() => {
    if (!gitBranch) return
    let cancelled = false
    resolveGitPr(gitBranch)
      .then((pr) => {
        if (!cancelled) setGitPr(pr)
      })
      .catch(() => {
        /* best effort — the PR badge is decoration, never worth surfacing */
      })
    return () => {
      cancelled = true
    }
  }, [gitBranch])

  // 启动后台查新版（非阻塞；离线静默失败）
  useEffect(() => {
    let cancelled = false
    checkForUpdatesAsync()
      .then((update) => {
        if (!cancelled && update.available) {
          setUpdateStatus({ state: 'available', latest: update.latest })
        }
      })
      .catch(() => {
        /* offline — silent, per the comment above */
      })
    return () => {
      cancelled = true
    }
  }, [])

  const [agentViewOpen, setAgentViewOpen] = useState(false)
  // Non-null when the dashboard's Enter ("attach") picked a session to read.
  // It replaces the chat panel — the transcript on screen is the session's, not
  // this conversation's, so leaving the input bar visible would invite typing
  // into a buffer that goes somewhere else entirely.
  const [attachedSessionId, setAttachedSessionId] = useState<string | null>(null)
  const [apiKeyPrompt, setApiKeyPrompt] = useState<{
    providerId: string
    modelId: string
    providerName: string
  } | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [sessionTitle, setSessionTitle] = useState('')
  const [windowBarVisible, setWindowBarVisible] = useState(
    process.env.MIPHAM_TERMINAL_WINDOW === '1',
  )
  const [_effort, setEffort] = useState('high')
  const [focusMode, setFocusMode] = useState(() => getFocusModePreference())
  // Ctrl+O expands auto-folded tool runs in the default view; toggles back to
  // the folded summary. Session-only — it is an inspection gesture, not a pref.
  const [toolsExpanded, setToolsExpanded] = useState(false)
  const [statuslineMode, setStatuslineMode] = useState<StatuslineMode>(() => {
    const saved = getPreference('statuslineMode', 'full')
    return saved === 'compact' || saved === 'off' ? saved : 'full'
  })
  const [_ultracodeMode, setUltracodeMode] = useState(false)
  const [goalText, setGoalText] = useState('')
  // 初始值取自 live 权限系统 —— 启动时 config 的模式可能已被组织级限制钳到别处
  // （页脚写死 'default' 时会与执行不一致，且偏差方向是「报得比实际宽」）。
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() =>
    livePermissionMode(engine.getPermission()),
  )
  // 远端 attach：闸门在 daemon 上，而它的答案是**异步**来的（组织级限制会在那边把请求
  // 静默钳小）。按键不等于渲染，所以只靠上行的 `useState` 初始化 + 按键回读，页脚会永远
  // 停在钳制前的那一档 —— 报得比实际宽。本地引擎没有这条订阅：它的 `getMode()` 在
  // `setMode` 返回时就已经是钳后值。
  useEffect(() => {
    if (!('onPermissionModeChange' in engine)) return
    return engine.onPermissionModeChange((mode) => setPermissionMode(mode))
  }, [engine])
  const abortRef = useRef<AbortController | null>(null)
  // Monotonic turn id — lets a stale turn's finally() skip resetting shared UI
  // state (isLoading/abortRef/progress) after a newer turn has already started.
  const turnIdRef = useRef(0)
  // Consecutive /loop noop wakeup count — used to fold repeated idle turns (#53).
  const noopStreakRef = useRef(0)
  // Stream buffer: accumulate text chunks and throttle state updates to ~16fps.
  // Without this, every SSE chunk triggers setMessages → copies full array →
  // re-renders ChatPanel → re-runs compactToolGroups O(n). At 20-50 chunks/sec
  // with 200+ messages, this saturates the event loop and freezes the UI.
  const streamBufferRef = useRef<{
    turnContent: string
    isFirst: boolean
    timer: ReturnType<typeof setTimeout> | null
  }>({ turnContent: '', isFirst: true, timer: null })
  // Reasoning/thinking transparency: accumulate reasoning tokens and surface them
  // as a live "thinking" indicator instead of silently dropping them.
  const [thinkingText, setThinkingText] = useState('')
  // True while the end-of-turn reviewer runs. The answer is already on screen,
  // so this is the only sign the turn has not finished yet.
  const [reviewActive, setReviewActive] = useState(false)
  const thinkingRef = useRef('')
  const thinkingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const thinkingTimingActiveRef = useRef(false)
  const [thinkingTiming, setThinkingTiming] = useState<ThinkingTiming>({
    startedAt: null,
    finishedMs: 0,
  })
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null)
  const [turnTokens, setTurnTokens] = useState(0)
  const [agentProgress, setAgentProgress] = useState<AgentProgress | null>(null)
  // Multi-agent tracking: keyed by agent/task ID, shows all running + recently completed agents
  const [runningAgents, setRunningAgents] = useState<Record<string, AgentEntry>>({})
  const [agentTick, setAgentTick] = useState(0)
  /** Active foreground tool indicator: [Bash command...], [Update file.ts...], etc. */
  const [activeTool, setActiveTool] = useState<{
    name: string
    detail: string
    startTime: number
  } | null>(null)
  // Refs for immediate state (bypasses React batching so footer renders between rapid chunks)
  const activeToolRef = useRef<{ name: string; detail: string; startTime: number } | null>(null)
  const agentProgressRef = useRef<AgentProgress | null>(null)

  // Tick timer for agent elapsed displays (re-renders every second while agents are running).
  // Uses refs so the timer doesn't stop between state batches.
  useEffect(() => {
    const hasRunning =
      isLoading ||
      Object.values(runningAgents).some((a) => a.status === 'running') ||
      agentProgressRef.current !== null ||
      activeToolRef.current !== null
    if (!hasRunning) return
    const i = setInterval(() => {
      setAgentTick((t) => t + 1)
      // Refresh live token counts for running background agents.
      setRunningAgents((prev) => {
        const bg = getBackgroundAgentRegistry()
        let changed = false
        const next = { ...prev }
        for (const task of bg.list()) {
          const cur = next[task.id]
          if (cur && cur.status === 'running' && cur.tokensUsed !== task.tokensUsed) {
            next[task.id] = { ...cur, tokensUsed: task.tokensUsed }
            changed = true
          }
        }
        return changed ? next : prev
      })
    }, 1000)
    return () => clearInterval(i)
  }, [runningAgents, agentProgress, activeTool, isLoading])

  // Sync running agents from BackgroundAgentRegistry into React state.
  // Called after Agent tool results and task notifications to keep the footer current.
  const syncBgAgents = useCallback(() => {
    const bgRegistry = getBackgroundAgentRegistry()
    const all = bgRegistry.list()
    setRunningAgents((prev) => {
      const next: Record<string, AgentEntry> = {}
      for (const task of all) {
        // Preserve existing entry for metadata; tokens come from the registry task.
        const existing = prev[task.id]
        next[task.id] = {
          id: task.id,
          name: existing?.name || task.agentType.charAt(0).toUpperCase() + task.agentType.slice(1),
          description: existing?.description || task.description,
          startTime: existing?.startTime || task.startedAt.getTime(),
          tokensUsed: task.tokensUsed ?? 0,
          status: task.status === 'running' ? 'running' : 'completed',
        }
      }
      return next
    })

    // Register onComplete for running tasks to auto-dismiss them
    for (const task of all) {
      if (task.status === 'running') {
        bgRegistry.onComplete(task.id, () => {
          setRunningAgents((prev) => {
            const next = { ...prev }
            if (next[task.id]) {
              next[task.id] = { ...next[task.id], status: 'completed' } as AgentEntry
            }
            return next
          })
          // Auto-dismiss after 5 seconds
          setTimeout(() => {
            setRunningAgents((prev) => {
              const next = { ...prev }
              delete next[task.id]
              return next
            })
          }, 5000)
        })
      }
    }
  }, [])

  // Initialize agent registry (one-time, on mount)
  useMemo(() => {
    // Agent registry may already be initialized in index.tsx (for plugin loading).
    // Only create a fresh one if not already set on the engine.
    if (!engine.getAgentRegistry()) {
      const agentRegistry = new AgentRegistry()
      agentRegistry.loadUserAgents()
      agentRegistry.loadProjectAgents(process.cwd())
      engine.setAgentRegistry(agentRegistry)
    }
  }, [])

  const mkCtx = useCallback(
    (): CommandContext => ({
      // In remote attach mode, RemoteEngine provides stub methods for all the
      // QueryEngine APIs that slash commands need. The cast is safe because
      // stubs cover every method that CommandContext consumers call.
      engine: engine as QueryEngine,
      config,
      providerId,
      modelId,
      version: version || '0.0.0',
      sessionId: sessionId || '',
      setSessionTitle: (title: string) => setSessionTitle(title),
      setTerminalWindowBar: (visible: boolean) => setWindowBarVisible(visible),
      setGitBranch: (branch: string | null) => setGitBranch(branch),
      setEffort: (level: string) => {
        setEffort(level)
        setPreference('lastCodeReviewEffort', level)
        engine.setEffort(level)
      },
      setFocusMode: (on: boolean) => setFocusMode(on),
      getFocusMode: () => focusMode,
      setGoal: (text: string) => setGoalText(text),
      setUltracodeMode: (on: boolean) => {
        setUltracodeMode(on)
        // The mode must reach the engine: the React state is display-only, and
        // the previous wiring left the instruction alive for exactly one turn.
        // Attached sessions have no local engine to configure (the command
        // refuses there); the guard keeps that a runtime no-op, not a crash.
        if ('setUltracodeMode' in engine) engine.setUltracodeMode(on)
      },
      setUpdateStatus: (s: UpdateStatus) => setUpdateStatus(s),
      setStatuslineMode: (mode: StatuslineMode) => setStatuslineMode(mode),
      // Same read-back as Shift+Tab: `setMode` may clamp the request (org
      // `maxAllowedMode` / `forbiddenModes`), so the footer and the gate must
      // both read the mode that took effect, not the one we asked for.
      setPermissionMode: (mode: PermissionMode) => {
        const permission = engine.getPermission() as PermissionSource
        permission.setMode(mode)
        setPermissionMode(permission.getMode())
      },
      skillsLoader,
      pluginManager,
      reloadPlugins,
      t,
      locale,
    }),
    [
      engine,
      config,
      providerId,
      modelId,
      skillsLoader,
      pluginManager,
      reloadPlugins,
      sessionId,
      t,
      locale,
      setPermissionMode,
      // `/focus` reads the live value through `getFocusMode`; without the dep
      // the memoised ctx would keep returning the state it was born with.
      focusMode,
    ],
  )

  const applyModelSwitch = useCallback(
    async (
      providerId: string,
      modelId: string,
    ): Promise<{ ok: true; note: string } | { ok: false; note: string }> => {
      const candidate = engine as typeof engine & {
        switchProviderWithCompaction?: (
          providerId: string,
          modelId?: string,
        ) => Promise<
          | {
              ok: true
              warning?: string
              compacted?: boolean
              beforeTokens?: number
              afterTokens?: number
            }
          | { ok: false; error: string }
        >
      }
      const result: Awaited<
        ReturnType<NonNullable<typeof candidate.switchProviderWithCompaction>>
      > =
        typeof candidate.switchProviderWithCompaction === 'function'
          ? await candidate.switchProviderWithCompaction(providerId, modelId)
          : { ok: true as const, warning: engine.switchProvider(providerId, modelId) ?? undefined }
      if (!result.ok) return { ok: false, note: `✗ ${result.error}` }
      const compactedNote = result.compacted
        ? ` (compacted: ${(result.beforeTokens ?? 0).toLocaleString('en-US')} → ${(result.afterTokens ?? 0).toLocaleString('en-US')} tokens)`
        : ''
      return {
        ok: true,
        note:
          `✓ Switched to ${providerId}/${modelId}${compactedNote}` +
          (result.warning ? `\n${result.warning}` : ''),
      }
    },
    [engine],
  )

  const handleApiKeySubmit = useCallback(
    (submittedKey: string) => {
      if (!apiKeyPrompt || !submittedKey.trim()) return

      const trimmed = submittedKey.trim()
      const saved = saveProviderApiKey(apiKeyPrompt.providerId, trimmed)

      // Update the in-memory provider's apiKey so subsequent checks pass
      const provider = config.providers.find((p) => p.id === apiKeyPrompt.providerId)
      if (provider) {
        provider.apiKey = trimmed
      }

      const target = { ...apiKeyPrompt }
      void (async () => {
        const result = await applyModelSwitch(target.providerId, target.modelId)
        setApiKeyPrompt(null)
        setApiKeyInput('')
        if (!result.ok) {
          setMessages((prev) => [...prev, { role: 'system', content: result.note }])
          return
        }
        setProviderId(target.providerId)
        setModelId(target.modelId)
        setMessages((prev) => [
          ...prev,
          {
            role: 'system',
            content: saved
              ? `✓ API Key saved for ${target.providerName}. Switched to ${target.providerId}/${target.modelId}.`
              : `⚠ Could not persist API Key to config, but switched to ${target.providerId}/${target.modelId} for this session.`,
          },
        ])
      })()
    },
    [apiKeyPrompt, config, applyModelSwitch],
  )

  // ── runTurn: renders a single AI turn (user-submitted or /loop re-invoked) ──
  // Extracted from handleSubmit so scheduled /loop wakeups re-enter the same streaming
  // path. `source` marks user vs loop turns (currently identical rendering — loop turns
  // skip handleSubmit's user-message/emotion/session-setup prelude). `controller` is
  // supplied by user turns (already stored in abortRef); loop turns pass none and runTurn
  // creates one so Escape/abort still works mid-loop-turn.
  const runTurn = useCallback(
    async (input: string, source: 'user' | 'loop', controller?: AbortController, noop = false) => {
      void source // reserved for future user-vs-loop divergence; both paths share this body
      const turnId = ++turnIdRef.current
      // Loop turns set loading state here (user turns already do it in handleSubmit;
      // the duplicate is idempotent). Without this, the idle-drain effect can't tell
      // a loop turn is running and would drain the queue mid-turn.
      setIsLoading(true)
      setTurnStartedAt(Date.now())
      setTurnTokens(0)
      thinkingTimingActiveRef.current = false
      setThinkingTiming({ startedAt: null, finishedMs: 0 })
      const loopStartTokens =
        source === 'loop' && 'hasPendingWakeup' in engine
          ? engine.getUsageTracker().totalApiTokens
          : 0
      const ctrl = controller ?? new AbortController()
      if (!controller) abortRef.current = ctrl

      // ── /loop idle folding (#53) ──
      // Count consecutive noop wakeups; any non-noop loop turn or user turn resets.
      if (source === 'loop' && noop) {
        noopStreakRef.current++
      } else {
        noopStreakRef.current = 0
      }
      // The first noop tick renders normally; the 2nd+ fold into one idle line.
      const foldIdle = source === 'loop' && noop && noopStreakRef.current >= 2
      if (foldIdle) {
        const ticks = Array.from({ length: noopStreakRef.current }, () => ({ noop: true }))
        const folded = collapseNoopTicks(ticks)
        setMessages((prev) => {
          const updated = [...prev]
          const last = updated[updated.length - 1]
          if (last?.role === 'system' && last.content.startsWith('💤 idle ×')) {
            last.content = folded
          } else {
            updated.push({ role: 'system', content: folded })
          }
          return updated
        })
      }

      const finishThinkingTiming = () => {
        if (!thinkingTimingActiveRef.current) return
        thinkingTimingActiveRef.current = false
        setThinkingTiming((prev) =>
          prev.startedAt === null
            ? prev
            : {
                startedAt: null,
                finishedMs: prev.finishedMs + Math.max(0, Date.now() - prev.startedAt),
              },
        )
      }

      let assistantContent = ''
      // Track whether we've started a new assistant turn — reset accumulator per turn
      let turnContent = ''
      let isNewTurn = true

      // Flush any pending stream buffer to state
      const flushStreamBuffer = () => {
        if (streamBufferRef.current.timer) {
          clearTimeout(streamBufferRef.current.timer)
          streamBufferRef.current.timer = null
        }
        const latest = streamBufferRef.current.turnContent
        if (latest && !streamBufferRef.current.isFirst) {
          setMessages((prev) => {
            const updated = [...prev]
            const last = updated[updated.length - 1]
            if (last?.role === 'assistant') {
              last.content = latest
            }
            return updated
          })
        }
      }

      // The assistant message object the current attempt pushed, so a retry can
      // remove exactly that one (see `dropSupersededAttempt`). Cleared whenever
      // `isNewTurn` flips, because the next text run opens a fresh bubble.
      let turnBubble: ChatMessage | null = null

      try {
        for await (const chunk of startTurn(engine, input, ctrl.signal)) {
          if (chunk.restart) {
            // A retried turn: the engine drops what the failed attempt
            // accumulated, and the screen has to drop its bubble too — otherwise
            // the retry's answer is appended to a reply the model never
            // finished and the user reads the two as one.
            const superseded = turnBubble
            turnBubble = null
            assistantContent = ''
            turnContent = ''
            isNewTurn = true
            thinkingRef.current = ''
            if (thinkingTimerRef.current) {
              clearTimeout(thinkingTimerRef.current)
              thinkingTimerRef.current = null
            }
            setThinkingText('')
            thinkingTimingActiveRef.current = false
            setThinkingTiming({ startedAt: null, finishedMs: 0 })
            if (streamBufferRef.current.timer) {
              clearTimeout(streamBufferRef.current.timer)
            }
            streamBufferRef.current = { turnContent: '', isFirst: false, timer: null }
            setMessages((prev) => dropSupersededAttempt(prev, superseded))
          }

          // Reasoning content (DeepSeek V4 thinking mode) — surface as a live
          // "thinking" indicator so long reasoning passes don't look like a stall.
          if (chunk.reasoning_content) {
            if (foldIdle) continue // folded idle turns never surface reasoning
            if (!thinkingTimingActiveRef.current) {
              thinkingTimingActiveRef.current = true
              setThinkingTiming((prev) =>
                prev.startedAt === null ? { ...prev, startedAt: Date.now() } : prev,
              )
            }
            thinkingRef.current += chunk.reasoning_content
            if (!thinkingTimerRef.current) {
              thinkingTimerRef.current = setTimeout(() => {
                thinkingTimerRef.current = null
                setThinkingText(thinkingRef.current)
              }, 60)
            }
            continue
          }

          if (chunk.type === 'text' && chunk.content) {
            assistantContent += chunk.content
            finishThinkingTiming()
            if (foldIdle) continue // suppress per-turn idle output; folded line already shown
            // New turn: push fresh assistant message, reset stream buffer
            if (isNewTurn) {
              // Flush any accumulated reasoning as a collapsed history line
              if (thinkingRef.current) {
                const thought = thinkingRef.current
                thinkingRef.current = ''
                setThinkingText('')
                if (thinkingTimerRef.current) {
                  clearTimeout(thinkingTimerRef.current)
                  thinkingTimerRef.current = null
                }
                const thinkingLine = formatThinking(
                  config.showThinking ?? 'off',
                  thought,
                  t('ui.loading.thinking'),
                )
                if (thinkingLine) {
                  setMessages((prev) => [
                    ...prev,
                    { role: 'system' as const, content: thinkingLine },
                  ])
                }
              }
              turnContent = chunk.content
              isNewTurn = false
              streamBufferRef.current = { turnContent: chunk.content, isFirst: false, timer: null }
              // Keep the object: a retry removes *this* message, by identity.
              const bubble: ChatMessage = {
                role: 'assistant' as const,
                content: chunk.content || '',
              }
              turnBubble = bubble
              setMessages((prev) => [...prev, bubble])
            } else {
              turnContent += chunk.content
              streamBufferRef.current.turnContent = turnContent
              // Throttle: flush to state at most every 60ms (~16 fps for text).
              // The ref holds the latest text; state update copies the ref value.
              if (!streamBufferRef.current.timer) {
                streamBufferRef.current.timer = setTimeout(() => {
                  streamBufferRef.current.timer = null
                  const latest = streamBufferRef.current.turnContent
                  setMessages((prev) => {
                    const updated = [...prev]
                    const last = updated[updated.length - 1]
                    if (last?.role === 'assistant') {
                      last.content = latest
                    }
                    return updated
                  })
                }, 60)
              }
            }
          }

          if (chunk.type === 'tool_use' && chunk.toolUse) {
            finishThinkingTiming()
            const toolName = chunk.toolUse.name
            const isAgent = toolName === 'Agent' || toolName === 'Task'
            const detail = formatToolDetail(toolName, chunk.toolUse.input)

            // Show [ToolName detail...] activity indicator for ALL tools (via ref for immediate render)
            const toolEntry = { name: toolDisplayName(toolName), detail, startTime: Date.now() }
            activeToolRef.current = toolEntry
            setActiveTool(toolEntry)
            setAgentTick((t) => t + 1)

            if (isAgent) {
              const ap: AgentProgress = {
                name: detail || (chunk.toolUse.input.subagent_type as string) || 'General-purpose',
                description:
                  (chunk.toolUse.input.description as string) ||
                  (chunk.toolUse.input.prompt as string) ||
                  '',
                startTime: Date.now(),
              }
              agentProgressRef.current = ap
              setAgentProgress(ap)
              setAgentTick((t) => t + 1)
            }

            // Show tool call as a visible, collapsed message
            setMessages((prev) => [
              ...prev,
              {
                role: 'system' as const,
                content: detail,
                toolMeta: {
                  name: toolDisplayName(toolName),
                  input: detail,
                  collapsed: true,
                  originalName: toolName,
                },
              },
            ])
            // Flush stream buffer before showing tool card
            flushStreamBuffer()
            // Mark that next text chunk starts a new turn
            isNewTurn = true
            // The run that bubble held is finished; the next text opens a new one.
            turnBubble = null
          }

          if (chunk.type === 'tool_result') {
            // Clear tool indicator but keep agent progress (AI is still processing)
            activeToolRef.current = null
            setActiveTool(null)
            setAgentTick((t) => t + 1)
            // Sync background agents (e.g. Agent tool may have spawned them)
            syncBgAgents()
            const output = chunk.content ? String(chunk.content).trim() : ''
            if (chunk.notRun) {
              // Held back by the classifier — it never ran. Row shape is owned by
              // `chat.tsx` (`toolMeta.notRun`), which labels it "Not run" instead
              // of letting it read as the tool's output (296-056). Shown even when
              // the reason is short: the whole point is that this row exists.
              setMessages((prev) => [
                ...prev,
                {
                  role: 'system' as const,
                  content: output,
                  toolMeta: {
                    name: '',
                    input: '',
                    output,
                    collapsed: true,
                    originalName: chunk.toolUse?.name,
                    notRun: true,
                  },
                },
              ])
            } else if (output) {
              // Generate diff-style summary for file operations (Claude Code parity)
              const preview = formatToolResultPreview(
                chunk.toolUse?.name,
                chunk.toolUse?.input,
                output,
              )
              setMessages((prev) => [
                ...prev,
                {
                  role: 'system' as const,
                  content: preview,
                  toolMeta: {
                    name: '',
                    input: '',
                    output: preview,
                    collapsed: true,
                    originalName: chunk.toolUse?.name,
                  },
                },
              ])
            } else {
              // No output at all — a stopped call, or a tool that returns
              // nothing. The call row above stays, and without this row nothing
              // says how it ended, so a finished call reads as one still
              // running. The input is already on the call line; this row only
              // has to record the ending.
              setMessages((prev) => [
                ...prev,
                {
                  role: 'system' as const,
                  content: '',
                  toolMeta: {
                    name: '',
                    input: '',
                    output: '',
                    collapsed: true,
                    originalName: chunk.toolUse?.name,
                    noResult: true,
                  },
                },
              ])
            }
          }

          if (chunk.type === 'usage') {
            const totalTokens = (chunk.inputTokens || 0) + (chunk.outputTokens || 0)
            if (totalTokens > 0) {
              setTurnTokens((prev) => prev + totalTokens)
            }
            if (totalTokens > 0 && agentProgressRef.current) {
              agentProgressRef.current = {
                ...agentProgressRef.current,
                tokensUsed: (agentProgressRef.current.tokensUsed || 0) + totalTokens,
              }
              setAgentProgress({ ...agentProgressRef.current })
            }
          }

          if (chunk.type === 'error') {
            setMessages((prev) => [
              ...prev,
              { role: 'system', content: `❌ Error: ${chunk.error}` },
            ])
          }

          if (chunk.type === 'warning' && chunk.content) {
            setMessages((prev) => [...prev, { role: 'system', content: `⚠ ${chunk.content}` }])
            // Keep the footer's provider/model in sync after an automatic fallback
            // switch. RemoteEngine's registry is a stub without getActive.
            const registry = engine.getRegistry()
            if ('getActive' in registry) {
              setProviderId(registry.getActive().config.id)
              setModelId(registry.getActiveModel())
            }
          }

          if (chunk.type === 'task_notification' && chunk.taskNotification) {
            const notification = chunk.taskNotification
            setMessages((prev) => [...prev, taskNotificationMessage(notification)])
            // Sync agent footer — mark completed background agents
            syncBgAgents()
          }
        }
      } catch (err) {
        setMessages((prev) => [...prev, { role: 'system', content: `Error: ${String(err)}` }])
      } finally {
        // Only the latest turn resets shared UI state — a stale turn's finally
        // must not clobber a newer turn's isLoading/abortRef/progress.
        if (turnIdRef.current === turnId) {
          // Flush any remaining stream buffer before finishing
          flushStreamBuffer()
          setIsLoading(false)
          // Safety net: the engine clears this in a finally, but a turn that
          // ends without the listener firing must not leave the line stuck.
          setReviewActive(false)
          abortRef.current = null
          // Clear all progress/tool indicators
          agentProgressRef.current = null
          setAgentProgress(null)
          activeToolRef.current = null
          setActiveTool(null)
          setTurnStartedAt(null)
          setTurnTokens(0)
          thinkingTimingActiveRef.current = false
          setThinkingTiming({ startedAt: null, finishedMs: 0 })
          setAgentTick((t) => t + 1)
        }
        // No checkpoint here. The automatic one is taken in `engine.process`, right
        // after the prompt lands and before the reply does — so the newest
        // checkpoint is the state `/rewind` is supposed to return to. Saving a
        // second time at the end of the turn would put a snapshot *containing* that
        // reply on top, and `/rewind` would restore what is already on screen.
        // Final sync of background agents after the turn completes
        syncBgAgents()
      }

      // End-of-loop-turn accounting: log iteration + token delta, and stop at the
      // max-iteration guard. `input` is the loop id for /loop auto (ScheduleWakeup
      // re-invokes runTurn(loopId, 'loop')); fixed-interval loops have no journal and skip.
      if (source === 'loop' && 'hasPendingWakeup' in engine) {
        const journal = readAutoloopJournal(input)
        if (journal && journal.status === 'active') {
          const delta = engine.getUsageTracker().totalApiTokens - loopStartTokens
          recordLoopTurn(input, assistantContent.slice(0, 200), delta)
          // max-iteration guard: recordLoopTurn flips the journal to 'stopped' when
          // iterations hit maxIterations. Stop re-invocation so the loop doesn't wake
          // again after hitting the cap.
          const after = readAutoloopJournal(input)
          if (after && after.status !== 'active') {
            if (sessionId) cancelAllSessionTimers(sessionId)
            engine.clearWakeupQueue()
          }
        }
      }

      // Turn finished — drain any /loop wakeup queued while we were running.
      void drainLoopQueueRef.current?.(turnId)
    },
    [engine, syncBgAgents, config, t],
  )

  // Ref-held drain breaks the runTurn ↔ drain circular useCallback dependency: runTurn
  // calls drainLoopQueueRef.current (a stable ref object), and the drain closure captures
  // the latest runTurn. Reassigned each render so it never holds a stale runTurn.
  const drainLoopQueueRef = useRef<((turnId: number) => Promise<void>) | null>(null)
  drainLoopQueueRef.current = async (turnId: number) => {
    // User turn wins: if a user submitted meanwhile, turnId advanced and this loop wakeup
    // yields (the next timer fire re-enqueues). Spec §六 — do not force it to run anyway.
    if (turnIdRef.current !== turnId) return
    // RemoteEngine (remote attach mode) has no wakeup queue — /loop + cron are CLI-local.
    if (!('hasPendingWakeup' in engine)) return
    // Cron first (absolute-time scheduled, FIFO — every due job fires), then /loop.
    const cronPrompt = engine.hasPendingCron() ? engine.dequeueCronPrompt() : null
    const next =
      cronPrompt !== null
        ? { prompt: cronPrompt, noop: false }
        : engine.hasPendingWakeup()
          ? engine.dequeueWakeup()
          : null
    if (next) await runTurn(next.prompt, 'loop', undefined, next.noop)
  }

  // ── /loop idle-drain trigger ──
  // The ScheduleWakeup timer fires 60–3600s after the turn that scheduled it, while
  // the engine is idle. At that moment enqueueWakeup only mutates the queue (no React
  // state change, no poller), so the queue would sit undrained forever. Subscribe the
  // engine's onEnqueue callback to a state bump; the idle-drain effect below then
  // drains the queue and re-invokes runTurn.
  useEffect(() => {
    if (!('setOnWakeupEnqueued' in engine)) return
    const qe = engine // narrow to QueryEngine for the cleanup closure
    qe.setOnWakeupEnqueued(() => setWakeupTick((t) => t + 1))
    return () => qe.setOnWakeupEnqueued(null)
  }, [engine])

  // The end-of-turn reviewer runs after the answer is already rendered. Show it,
  // so a turn that is still working does not look finished.
  useEffect(() => {
    if (!('setReviewActivityListener' in engine)) return
    const qe = engine // narrow to QueryEngine for the cleanup closure
    qe.setReviewActivityListener((active) => setReviewActive(active))
    return () => qe.setReviewActivityListener(null)
  }, [engine])

  // ── /loop wakeup restore after a restart ──
  // The timer is in memory, so an exit (or an idle daemon worker being recycled at
  // 30 min, against a wakeup that may be 3600s out) used to drop a pending wakeup
  // without a word — the model went on believing a loop iteration was coming.
  // A wakeup still in the future is re-armed from disk here; one that came due
  // while we were gone is handed to the model as the loop turn it is, so IT decides
  // whether to re-time or end it. Declared *after* the subscription above: the
  // enqueue below only mutates the queue, and it is that subscription that turns
  // the mutation into the state bump the idle-drain effect reacts to.
  useEffect(() => {
    if (!('hasPendingWakeup' in engine)) return
    const qe = engine
    // `?? ''` and not a guard: the ToolContext this app builds writes
    // `sessionId: sessionId || ''`, so that is the key a wakeup from here was
    // stored under — looking it up under anything else would miss our own file.
    for (const lost of resumeWakeups({ sessionId: sessionId ?? '' })) {
      qe.enqueueWakeup(missedWakeupNotice(lost), false)
    }
  }, [engine, sessionId])

  // When a wakeup is enqueued and the engine is idle, drain it now (the running turn's
  // end-drain handles the busy case). `wakeupTick === 0` skips the mount-time run.
  useEffect(() => {
    if (wakeupTick === 0) return
    if (isLoading) return
    void drainLoopQueueRef.current?.(turnIdRef.current)
  }, [wakeupTick, isLoading])

  // ── cron poller ──
  // Start the durable-cron poller so CronCreate jobs actually fire into this session.
  // It enqueues due prompts into the engine's cron queue; the drain above re-invokes
  // them. Cron is CLI-local (RemoteEngine has no cron queue), like /loop.
  useEffect(() => {
    if (!('hasPendingWakeup' in engine)) return
    const qe = engine // narrow to QueryEngine for the cleanup closure
    const stop = startCronPoller((prompt) => qe.enqueueCronPrompt(prompt))
    return stop
  }, [engine])

  const handleSubmit = useCallback(
    async (input: string) => {
      if (!input.trim()) return

      // 用户真正敲的那串。转发型斜杠命令会把 `input` 换成给模型的指令正文
      // （`input = forwardToAI`），而会话名取自**用户**的话 —— 否则第一条命令就能
      // 把会话命名成一段内部指令（314-025）。
      const typedInput = input

      // ── @mention: direct cross-session message — only when the name resolves
      // to a live session; otherwise fall through to normal AI processing so a
      // leading `@word` (e.g. "@bob please review") isn't hijacked as a send. ──
      const mention = parseMention(input)
      if (mention && resolveRecipientSession(discoverSessions(), mention.name).session) {
        if (!mention.message) {
          setMessages((prev) => [
            ...prev,
            { role: 'user', content: input },
            { role: 'system', content: 'Usage: @session-name <message>' },
          ])
          return
        }
        const mentionSummary =
          mention.message.length > 50 ? mention.message.slice(0, 47) + '...' : mention.message
        const result = await getMessageRouter().route(
          sessionId || 'main',
          mention.name,
          mentionSummary,
          mention.message,
        )
        setMessages((prev) => [
          ...prev,
          { role: 'user', content: input },
          {
            role: 'system',
            content: result.success
              ? `── Message sent to ${mention.name} ──${result.messageId ? `\nID: ${result.messageId}` : ''}`
              : `❌ Failed to send to ${mention.name}: ${result.error}`,
          },
        ])
        return
      }

      // ── Slash command dispatch ──
      if (looksLikeSlashCommand(input)) {
        const { command, args } = parseSlashCommand(input)

        // Counted here rather than at the registry lookup below: /switch, /pick,
        // /model-picker, /exit and /quit are special-cased and return before
        // ever reaching it, so counting there would silently under-report five
        // of the most-used commands.
        //
        // `commandLabelFor` collapses unrecognised names into `/unknown` — see it
        // for why an unbounded `command_name` is not a cosmetic problem.
        recordCommand(commandLabelFor(command))

        // /switch takes args, handled separately
        if (command === '/switch') {
          const result = await handleSwitch(mkCtx(), args)
          if (result.needsApiKey) {
            setApiKeyPrompt(result.needsApiKey)
            setApiKeyInput('')
            setMessages((prev) => [
              ...prev,
              { role: 'user', content: input },
              { role: 'system', content: result.content },
            ])
          } else {
            setMessages((prev) => [
              ...prev,
              { role: 'user', content: input },
              { role: 'system', content: result.content },
            ])
            if (result.nextProvider) setProviderId(result.nextProvider)
            if (result.nextModel) setModelId(result.nextModel)
          }
          if (result.exit) void exitSession(0)
          return
        }

        // /pick → open interactive model picker
        if (command === '/pick' || command === '/model-picker') {
          setPickerOpen(true)
          return
        }

        // /quit and /exit are special
        if (command === '/exit' || command === '/quit') {
          void exitSession(0)
        }

        let forwardToAI: string | undefined

        const handler = getCommand(command)
        if (!handler) {
          // An unrecognised command used to fall through to `return` without
          // pushing a message — the input vanished and nothing explained it.
          setMessages((prev) => [
            ...prev,
            { role: 'user', content: input },
            { role: 'system', content: unknownCommandMessage(command) },
          ])
          return
        }
        if (handler) {
          // A handler that throws is not a crash of the session — see
          // `runCommandHandler`: the failure is reported as that command's
          // answer and the session continues.
          const outcome = await runCommandHandler(handler, mkCtx(), args)
          if (!outcome.ok) {
            setMessages((prev) => [
              ...prev,
              { role: 'user', content: input },
              { role: 'system', content: `❌ ${command} failed: ${outcome.message}` },
            ])
            return
          }
          const result = outcome.result
          forwardToAI = result.forwardToAI
          // Handle API key prompt from command result
          if (result.needsApiKey) {
            setApiKeyPrompt(result.needsApiKey)
            setApiKeyInput('')
          }
          setMessages((prev) => {
            const next: ChatMessage[] = [...prev, { role: 'user', content: input }]
            if (result.content) next.push({ role: 'system', content: result.content })
            return next
          })
          if (result.needsApiKey) {
            // Don't process nextProvider/model when waiting for API key
            if (result.exit) void exitSession(0)
            return
          }
          if (result.clearMessages) setMessages([])
          if (result.nextProvider) setProviderId(result.nextProvider)
          if (result.nextModel) setModelId(result.nextModel)
          if (result.exit) void exitSession(0)
          if (result.clearMessages || (result.forwardedMessages?.length ?? 0) > 0) {
            // The conversation this session is looking at just changed (/clear,
            // /resume) — the read-before-write record belongs to the old one.
            // Clearing is the fail-closed direction: an unread file must be
            // re-read rather than silently overwritten.
            engine.resetFileTracking()
          }
          if (result.forwardedMessages && result.forwardedMessages.length > 0) {
            const restored: ChatMessage[] = result.forwardedMessages.map((msg) => ({
              role: msg.role,
              content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
            }))
            if (result.resumeWarning) {
              // Fix 7: Session isolation — add a visual separator between current session
              // and restored history to prevent accidental leakage/confusion
              const separator: ChatMessage = {
                role: 'assistant' as const,
                content: '── Restored session history below ──',
              }
              setMessages((prev) => [...prev, separator, ...restored])
            } else {
              setMessages((prev) => [...prev, ...restored])
            }
          }
          if (result.copyContent) {
            await writeClipboard(result.copyContent)
          }
          if (result.openCopyPicker) {
            setCopyPicker({ items: result.openCopyPicker })
          }
        }

        // Bridge: if command set forwardToAI, route the message to AI processing
        if (forwardToAI) {
          input = forwardToAI
          // fall through to normal AI processing below
        } else {
          // No handler matched or handler didn't request AI routing — stop here
          return
        }
      }

      // ── Emotion detection: adjust behavior based on user's emotional state ──
      // Uses regex heuristics (zero-latency) to detect frustration/impatience/confusion.
      // When frustrated, prepends a terseness instruction to the user input so the
      // AI model skips explanations and gets straight to the fix.
      let emotionPrefix = ''
      try {
        const { EmotionDetector } = await import('../core/emotion-detector.js')
        const detector = new EmotionDetector()
        const result = detector.detect(input)
        if (result.emotion === 'frustrated' || result.emotion === 'impatient') {
          emotionPrefix = `[SYSTEM NOTE: The user is ${result.emotion}. Be extremely concise. Skip all explanations, preambles, and summaries. Output only the fix/result. No "here's what I did" or "let me explain". One sentence maximum before code.]\n\n`
        } else if (result.emotion === 'confused') {
          emotionPrefix = `[SYSTEM NOTE: The user seems confused. Explain more thoroughly, break down complex steps, and offer clarifying questions rather than assuming understanding.]\n\n`
        }
      } catch {
        // Emotion detection is non-critical — fail silently
      }

      // ── Normal message processing (AI chat) ──
      // First user message: auto-name the session if it still carries the
      // default cwd-basename name (respecting any manual /rename).
      if (
        engine
          .getContext()
          .getMessages()
          .every((m) => m.role !== 'user')
      ) {
        const currentName = discoverSessions().find((s) => s.id === sessionId)?.name
        if (isDefaultSessionName(currentName, process.cwd())) {
          const title = deriveSessionTitle(typedInput)
          if (title && sessionId) renameActiveSession(sessionId, title)
          if (title) setSessionTitle(title)
        }
      }

      setMessages((prev) => [...prev, { role: 'user', content: input }])
      setIsLoading(true)

      // Start agent progress indicator immediately for ALL processing
      const progressStart = Date.now()
      const progress: AgentProgress = {
        name: '',
        description: '',
        startTime: progressStart,
        tokensUsed: 0,
      }
      agentProgressRef.current = progress
      setAgentProgress(progress)
      setAgentTick((t) => t + 1)

      const controller = new AbortController()
      abortRef.current = controller

      await runTurn(emotionPrefix ? emotionPrefix + input : input, 'user', controller)
    },
    [engine, mkCtx, runTurn],
  )

  /**
   * 关掉「最上面那一层」—— 密钥提示框 / 选择器 / 正在跑的回合。关掉了返回 true。
   *
   * Esc 与 Ctrl+C 共用这一份：在用户心里这两个键是同一件事（「停」），分成两套
   * 判断迟早会漂移。没有可关的东西 ⇒ false，由调用方决定下一步。
   */
  const dismissTopmost = (): boolean => {
    if (apiKeyPrompt) {
      setApiKeyPrompt(null)
      setApiKeyInput('')
      return true
    }
    if (pickerOpen) {
      setPickerOpen(false)
      return true
    }
    if (copyPicker) {
      setCopyPicker(null)
      return true
    }
    if (isLoading && abortRef.current) {
      abortRef.current.abort()
      return true
    }
    return false
  }

  // Ctrl+C 的「再按一次才退」，语义与计时器见 ui/ctrl-c-confirm.ts
  const ctrlC = useCtrlCConfirm()

  // 诊断（`MIPHAM_DEBUG_INPUT=1`）：冻结时区分「输入没送达」与「送达但没渲染」。
  // 默认关闭时只是一次缓存布尔判断，见 ui/input-debug.ts。
  useEffect(() => {
    recordRenderCommit()
  })

  // The engine's approval channel: it awaits this promise while the tool call
  // is held, and the modal resolves it. Attach mode (`RemoteEngine`) has no
  // setter — the daemon owns approvals (channel cards when configured) — so
  // the guard keeps this client's denial path exactly as it was.
  useEffect(() => {
    if (!('setApprovalPrompter' in engine)) return
    engine.setApprovalPrompter(
      (request) =>
        new Promise<ApprovalChoice>((resolve) => {
          setPendingApproval({ request, resolve })
        }),
    )
    return () => engine.setApprovalPrompter(undefined)
  }, [engine])

  useInput((input, key) => {
    recordKeyEvent(input, key)
    // A permission prompt is modal: every other key belongs to
    // `ApprovalPrompt`, and Escape must deny the call rather than abort the
    // whole turn. Ctrl+C still cancels — a human present wants to stop, not to
    // exit — so it resolves the prompt as a denial in place.
    if (pendingApproval) {
      if (key.ctrl && input === 'c') {
        pendingApproval.resolve('deny')
        setPendingApproval(null)
        ctrlC.reset()
      }
      return
    }
    // Ctrl+C：先关最上面那一层；没得关时**不退出**，只提示「再按一次」。
    //
    // 从前这里没有这个分支，而 Ink 自己的 Ctrl+C 处理（`exitOnCtrlC`，默认
    // true）在按键**到达任何 handler 之前**就把进程退了 —— 于是对话框里一次
    // 误按就把整个会话带走。`render()` 三处均已传 `exitOnCtrlC: false`，
    // 否则这个分支永远不会被调用（见 src/index.tsx 的注释）。
    if (key.ctrl && input === 'c') {
      if (dismissTopmost()) {
        // 这一按被「关掉最上面一层」消费掉了 —— 用户想的是「停」，不是「退」，
        // 所以待确认窗口要一并撤掉，免得下一次误按直接退出。
        ctrlC.reset()
        return
      }
      if (ctrlC.isArmed()) {
        void exitSession(0)
      }
      ctrlC.arm()
      return
    }
    // Escape: close apiKeyPrompt → close picker → abort loading (does NOT exit app)
    if (key.escape) {
      // 面板开着时 Esc 归面板（关看板 / 从会话视图退回）。Ink 把同一个按键派发给
      // **所有**挂载的 `useInput`，所以这里若再跑一遍 `dismissTopmost()`，关面板的
      // 那一下会顺带 abort 正在跑的主回合 —— 用户想关的是面板，不是停掉对话（314-056）。
      if (agentViewOpen || attachedSessionId) return
      if (dismissTopmost()) return
      // Otherwise let InputBar handle Escape (clear draft)
      return
    }
    // All other global hotkeys (Shift+Tab, Ctrl+P, Ctrl+F, Ctrl+O)
    // are handled in InputBar to avoid ink-text-input conflicts
  })

  // ── API Key prompt modal ──
  if (apiKeyPrompt) {
    return (
      <Box flexDirection="column" padding={1} height="100%">
        {/* Chat panel — show existing messages */}
        <ChatPanel messages={messages} focusMode={false} version={version} />

        {/* API Key input prompt */}
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>──────────────────────────────</Text>
          <Box
            flexDirection="column"
            marginY={1}
            borderStyle="round"
            borderColor="yellow"
            padding={1}
          >
            <Text bold color="yellow">
              {t('ui.picker.needs_api_key', { provider: apiKeyPrompt.providerName })}
            </Text>
            <Text dimColor>
              {apiKeyPrompt.providerId}/{apiKeyPrompt.modelId}
            </Text>
            <Box marginTop={1}>
              <TextInput
                value={apiKeyInput}
                onChange={setApiKeyInput}
                onSubmit={handleApiKeySubmit}
                placeholder={t('ui.picker.api_key_placeholder')}
              />
            </Box>
            <Box marginTop={1}>
              <Text dimColor>Esc {t('ui.status.esc_to_interrupt')}</Text>
            </Box>
          </Box>
          <Text dimColor>──────────────────────────────</Text>
        </Box>
      </Box>
    )
  }

  const statuslineSegments = statuslineVisibility(statuslineMode)

  return (
    <ErrorBoundary
      onError={(error) => {
        // The boundary's own job is *surviving* a render error — it renders a
        // fallback and the session continues. But this is the exact failure the
        // boundary was written for (a frozen layout with a live process, i.e. a
        // silent hang), so record it as a crash signal rather than letting it
        // vanish once the fallback paints over the evidence.
        recordCrash(error, 'render')
      }}
    >
      <Box flexDirection="column" padding={1} height="100%">
        {/* Terminal window bar — shown after `/window` (terminal window +) in original and new windows */}
        {windowBarVisible && (
          <TerminalWindowBar
            title={sessionTitle.trim() || basename(process.cwd())}
            cwd={process.cwd()}
            working={isLoading}
          />
        )}

        {/* Workflow progress — auto-detects active workflows, renders nothing when idle */}
        <WorkflowProgress />

        {/* Goal progress — live goal + subtasks + done/total · elapsed · tokens (auto-hides when no goal) */}
        <GoalProgress
          goal={goalText}
          getTokens={() => {
            const tracker = engine.getUsageTracker()
            if (!tracker) return 0
            if ('totalApiTokens' in tracker) return tracker.totalApiTokens
            return Object.values(tracker.getStats()).reduce((a, b) => a + b, 0)
          }}
        />

        {/* Agent View Dashboard — Ctrl+G overlay (replaces chat + input) */}
        {agentViewOpen && agentViewManager ? (
          <AgentViewDashboard
            manager={agentViewManager}
            // Enter used to be wired to a no-op here, so `attach` — the key the
            // footer advertises — did nothing observable. It now hands the
            // session to the read-only view below; Esc there comes back here.
            onAttach={(session) => {
              setAttachedSessionId(session.id)
              setAgentViewOpen(false)
            }}
            onExit={() => setAgentViewOpen(false)}
          />
        ) : attachedSessionId && agentViewManager ? (
          <AgentSessionView
            manager={agentViewManager}
            sessionId={attachedSessionId}
            onDetach={() => {
              setAttachedSessionId(null)
              setAgentViewOpen(true)
            }}
          />
        ) : (
          <>
            {/* Chat panel */}
            <ChatPanel
              messages={messages}
              focusMode={focusMode}
              autoFold={!toolsExpanded}
              turnActive={isLoading}
              version={version}
              updateStatus={updateStatus}
            />
            {(() => {
              const indicator = formatThinking(
                config.showThinking ?? 'off',
                thinkingText,
                t('ui.loading.thinking'),
              )
              return indicator ? <Text dimColor>{indicator}</Text> : null
            })()}
            {reviewActive ? <Text dimColor>{t('ui.status.reviewing')}</Text> : null}

            {/* Input with separator lines */}
            {pendingApproval ? (
              <ApprovalPrompt
                request={pendingApproval.request}
                onChoose={(choice) => {
                  pendingApproval.resolve(choice)
                  setPendingApproval(null)
                }}
              />
            ) : copyPicker ? (
              <CopyPicker
                items={copyPicker.items}
                onSelect={(item) => {
                  void writeClipboard(item.text)
                  setCopyPicker(null)
                  setMessages((prev) => [
                    ...prev,
                    { role: 'system', content: t('commands.copy.confirmed', { count: '1' }) },
                  ])
                }}
                onClose={() => setCopyPicker(null)}
              />
            ) : pickerOpen ? (
              <ModelPicker
                config={config}
                currentProvider={providerId}
                currentModel={modelId}
                onSelect={(newProvider, newModel) => {
                  // 远程 attach：`switchProvider` 是 no-op，而页脚状态是本地的 ——
                  // 照旧改会得到「页脚说 A、daemon 跑 B」。宁可不改，也要说清楚。
                  if (engine.isRemote) {
                    setPickerOpen(false)
                    setMessages((prev) => [
                      ...prev,
                      {
                        role: 'system',
                        content:
                          `Model is chosen by the daemon in an attached session — ` +
                          `${newProvider}/${newModel} was not applied.`,
                      },
                    ])
                    return
                  }
                  void (async () => {
                    const result = await applyModelSwitch(newProvider, newModel)
                    setPickerOpen(false)
                    if (!result.ok) {
                      setMessages((prev) => [...prev, { role: 'system', content: result.note }])
                      return
                    }
                    setProviderId(newProvider)
                    setModelId(newModel)
                    setMessages((prev) => [...prev, { role: 'system', content: result.note }])
                  })()
                }}
                onNeedsApiKey={(providerId, modelId, providerName) => {
                  setApiKeyPrompt({ providerId, modelId, providerName })
                  setApiKeyInput('')
                  setPickerOpen(false)
                  setMessages((prev) => [
                    ...prev,
                    {
                      role: 'system',
                      content: t('ui.picker.needs_api_key', { provider: providerName }),
                    },
                  ])
                }}
                onClose={() => setPickerOpen(false)}
              />
            ) : (
              /* Input bar (hidden when picker is open) */
              <Box flexDirection="column">
                <Text dimColor>──────────────────────────────</Text>
                <InputBar
                  onSubmit={handleSubmit}
                  isLoading={isLoading}
                  workspaceDirs={(
                    engine as typeof engine & { getWorkspaceDirs?: () => string[] }
                  ).getWorkspaceDirs?.()}
                  history={inputHistory}
                  onHistoryAppend={(v) => setInputHistory((prev) => [...prev, v])}
                  draft={inputDraft}
                  onDraftChange={setInputDraft}
                  llm={autocompleteLlm}
                  recentMessages={recentMessages}
                  autocompleteEnabled={
                    !process.env.MIPHAM_DISABLE_AUTOCOMPLETE &&
                    (config.autocomplete?.enabled ?? true)
                  }
                  autocompleteDebounceMs={config.autocomplete?.debounceMs ?? 400}
                  showCommandPicker={config.showCommandPicker ?? false}
                  onTogglePicker={() => setPickerOpen((prev) => !prev)}
                  onToggleFocus={() => {
                    const next = !focusMode
                    setFocusMode(next)
                    setFocusModePreference(next)
                  }}
                  onToggleExpand={() => {
                    setToolsExpanded((prev) => !prev)
                    setMessages((prev) => {
                      const msgs = [...prev]
                      for (let i = msgs.length - 1; i >= 0; i--) {
                        if (msgs[i]?.toolMeta) {
                          const meta = msgs[i]!.toolMeta!
                          if (meta.collapsed) {
                            msgs[i] = {
                              ...msgs[i]!,
                              content: `🔧 ${meta.name}: ${meta.input}\n📋 Result: ${meta.output || '(pending)'}`,
                              toolMeta: { ...meta, collapsed: false },
                            }
                          } else {
                            const short =
                              meta.input.length > 50 ? meta.input.slice(0, 50) + '...' : meta.input
                            msgs[i] = {
                              ...msgs[i]!,
                              content: `⏺ ${meta.name} · ${short} (Ctrl+O to expand)`,
                              toolMeta: { ...meta, collapsed: true },
                            }
                          }
                          break
                        }
                      }
                      return msgs
                    })
                  }}
                  onCyclePermission={() => {
                    setPermissionMode((prev) => cyclePermissionMode(engine.getPermission(), prev))
                  }}
                  onCancel={() => {
                    if (abortRef.current) {
                      abortRef.current.abort()
                    }
                  }}
                  onToggleAgentView={() => setAgentViewOpen((prev) => !prev)}
                />
                <Text dimColor>──────────────────────────────</Text>
              </Box>
            )}

            {/* Agent status footer — shows active tool indicator + inline agent progress + running background agents */}
            <AgentFooter
              agents={Object.values(runningAgents)}
              tick={agentTick}
              activeTool={activeTool}
              turnStatus={
                isLoading && turnStartedAt !== null
                  ? {
                      startTime: turnStartedAt,
                      tokens: turnTokens,
                      thinking: thinkingTiming,
                    }
                  : null
              }
              showTip={statuslineSegments.hints}
            />

            {/* graft status line — mirrors graft's own "◤ graft · …" bar */}
            {statuslineSegments.graft && (
              <GraftStatusLine
                cwd={process.cwd()}
                ctxPct={contextUsagePct(engine)}
                tokens={sessionTokens(engine)}
              />
            )}

            {/* Update notification — green, right-aligned, mirrors Claude Code's "Update installed · Restart to apply".
                While the startup banner is showing it already carries this line, so the footer copy is suppressed to avoid a duplicate. */}
            {updateStatus && messages.length > 0 && (
              <Box marginTop={1} flexDirection="row" justifyContent="flex-end" width="100%">
                <Text color="green">
                  {updateStatus.state === 'installed'
                    ? `✔ ${t('ui.status.update_installed_restart')}`
                    : `✔ ${t('ui.status.update_available', { version: updateStatus.latest })}`}
                </Text>
              </Box>
            )}

            {/* Status line — Claude Code style */}
            <Box flexDirection="column">
              <Box flexDirection="row">
                <Text color={PERMISSION_COLORS[permissionMode]}>
                  {permissionGlyphPrefix(permissionMode) + PERMISSION_LABELS[permissionMode]}
                </Text>
                {statuslineSegments.hints && (
                  <Text dimColor>
                    {' '}
                    ({t('ui.status.shift_tab_cycle')}:{' '}
                    {MODE_CYCLE.map((m) => PERMISSION_LABELS[m]).join(' · ')}){' · '}
                    {t('ui.status.esc_to_interrupt')}
                    {' · '}
                    {t('ui.status.left_for_agents')}
                  </Text>
                )}
                {ctrlC.armed && <Text color="yellow"> {t('ui.status.ctrl_c_again')}</Text>}
              </Box>
            </Box>

            {/* Git branch — dim, bottom-most, mirrors Claude Code's "⏺ main" */}
            {statuslineSegments.git && gitBranch && (
              <Box>
                <Text dimColor>⏺ {gitBranch}</Text>
                {gitPr && <Text color={prColor(gitPr)}> · PR #{gitPr.number}</Text>}
              </Box>
            )}
          </>
        )}
      </Box>
    </ErrorBoundary>
  )
}
