/**
 * CRSI 真实会话失败信号（只读）。
 *
 * 合成任务电池饱和（P4/P5/P6 负结果）后，CRSI 的另一条信号来源是真实会话日志。
 * 本模块从 `~/.mipham/sessions/*.jsonl` 读取最近会话（经 `loadSessionLogs` 的
 * 文件/字节预算），把工具失败按**固定规则**分成类别并跨会话聚合。
 *
 * 边界（刻意保持只读）：
 *   - 不打印消息正文、工具输入或原始错误文本（隐私 + 避免污染报告）；聚合行只含
 *     工具名、类别、计数与会话数。
 *   - 默认不写入信号收件箱、不进任何自动闸门、不改判定或路由；permission /
 *     path-boundary / safety-block 可能是策略拦截而非模型缺陷，报告里明说。
 *   - 显式 `/crsi propose --session-failures` 才把过滤后的信号转成 insights 送进
 *     既有 producer → 沙箱 → 人类批准流程（不自动执行）。
 *   - 退出时仍在途的 synthetic unknown 结果不算失败（与 session-insights 同口径）。
 */

import { interruptedCallNotice, interruptedEffectNotice } from './session-log'
import {
  loadSessionLogs,
  type SessionInsightsInput,
  type LoadedSessionLogs,
} from './session-insights'
import type { CrsiInsight } from './auto-memory'
import type { CrsiSignal } from './crsi-producer'
import { upsertObservedSignals } from './crsi-inbox'

export type SessionFailureClass =
  | 'permission'
  | 'classifier-unreachable'
  | 'path-boundary'
  | 'timeout'
  | 'safety-block'
  | 'file-not-found'
  | 'command-failed'
  | 'network'
  | 'git'
  | 'missing-tool'
  | 'tool-error'

export interface SessionFailureSignal {
  failureClass: SessionFailureClass
  toolName: string
  count: number
  sessionCount: number
  problemKey: string
  title: string
  suggestion: string
  evidence: string[]
}

export interface SessionFailureReport {
  /** 本次读取的会话数（含无失败的会话）。 */
  sessions: number
  /** 至少有一次失败信号的会话数。 */
  affectedSessions: number
  failures: number
  unknownOutcomes: number
  signals: SessionFailureSignal[]
}

/**
 * 默认不进入 `/crsi propose --session-failures` 的类别：多为策略拦截或正常非零退出，
 * 不是可直接固化成教训的 harness/模型缺陷。显式 `--class` 仍可选择它们。
 */
const NON_ACTIONABLE_FAILURE_CLASSES: ReadonlySet<SessionFailureClass> = new Set([
  'permission',
  'path-boundary',
  'safety-block',
  'command-failed',
])

export function isNonActionableSessionFailureClass(failureClass: SessionFailureClass): boolean {
  return NON_ACTIONABLE_FAILURE_CLASSES.has(failureClass)
}

const SUGGESTIONS: Record<SessionFailureClass, string> = {
  permission: '检查权限模式/审批策略；常用只读工具可配置 allow 规则',
  'classifier-unreachable': '检查 auto 模式分类器端点与模型配置',
  'path-boundary': '检查工作区边界与允许目录；优先使用工作区内路径',
  timeout: '为慢调用设置显式超时或拆分任务',
  'safety-block': '确认命令意图；安全拦截通常需人工执行',
  'file-not-found': '确认文件/路径存在，或先 Glob/Read 定位',
  'command-failed': '命令非零退出可能是预期（测试/搜索）；先看输出再决定是否改命令',
  network: '检查网络/证书/远端服务状态；必要时重试或换来源',
  git: '检查 git 参数与仓库目录',
  'missing-tool': '确认工具/MCP 服务已连接并注册',
  'tool-error': '人工检查该工具失败模式',
}

/**
 * 把工具失败文本归入固定类别（顺序即优先级）。
 * 只读、确定性；文本先截断再匹配，避免超长错误串放大开销。
 */
export function classifySessionFailure(toolName: string, errorText: string): SessionFailureClass {
  const text = errorText.slice(0, 4000).toLowerCase()
  if (
    /auto-mode classifier could not be reached|could not be reached or its answer could not be read/.test(
      text,
    )
  ) {
    return 'classifier-unreachable'
  }
  if (
    /path rejected|outside the project workspace|outside the allowed workspace|outside workspace|search scope is the home directory/.test(
      text,
    )
  ) {
    return 'path-boundary'
  }
  if (
    /dangerous .* blocked|command rejected by security policy|rejected by security policy|blocked:|command blocked|constitution blocked|constitutional principle .* blocked/.test(
      text,
    )
  ) {
    return 'safety-block'
  }
  if (
    /requires approval|requires permission|requires user approval|permission denied|not permitted|approval under|not allowed|blocked in auto mode by the permission classifier|permission: ask/.test(
      text,
    )
  ) {
    return 'permission'
  }
  if (/timed out|timeout|etimedout/.test(text)) return 'timeout'
  if (
    /fetch failed|tls\/certificate failure|http \d{3}\b|socket connection was closed|econnreset|enotfound/.test(
      text,
    )
  ) {
    return 'network'
  }
  if (/enoent|file not found|no such file or directory/.test(text)) return 'file-not-found'
  if (/^exit code \d+\b/.test(text)) return 'command-failed'
  if (toolName === 'Git' || /^git error\b/.test(text)) return 'git'
  if (/unknown tool|no such tool|command not found|tool .* not found/.test(text)) {
    return 'missing-tool'
  }
  return 'tool-error'
}

function safeToolName(name: unknown): string {
  if (typeof name !== 'string' || name.length === 0) return '(unknown tool)'
  // 控制字符剥掉再截断；工具名来自日志，不能让它破坏单行报告。
  return name.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80)
}

function isUnknownNotice(content: string): boolean {
  return content === interruptedCallNotice() || content === interruptedEffectNotice()
}

interface RawFailure {
  session: string
  toolName: string
  errorText: string
}

function extractRawFailures(inputs: SessionInsightsInput[]): {
  failures: RawFailure[]
  unknownOutcomes: number
  affectedSessions: number
} {
  const failures: RawFailure[] = []
  const affected = new Set<string>()
  let unknownOutcomes = 0

  const record = (session: string, toolName: string, errorText: string) => {
    failures.push({ session, toolName: safeToolName(toolName), errorText })
    affected.add(session)
  }

  for (const input of inputs) {
    // 工具名先按 id 建索引：`tool/result` 只带 id；多块消息里的 tool_use 也可能
    // 与 tool_result 分属两条消息（与 session-insights 的双形状计数同口径）。
    const names = new Map<string, string>()
    for (const event of input.events) {
      if (event.type === 'tool/call') {
        names.set(event.id, safeToolName(event.name))
      } else if (event.type === 'assistant/message' && Array.isArray(event.message.content)) {
        for (const block of event.message.content) {
          if (block.type === 'tool_use') names.set(block.id, safeToolName(block.name))
        }
      }
    }

    for (const event of input.events) {
      if (event.type === 'tool/result') {
        if (event.result.success !== false) continue
        if (isUnknownNotice(event.result.content)) {
          unknownOutcomes += 1
          continue
        }
        const errorText = event.result.error || event.result.content || ''
        record(input.name, names.get(event.id) ?? '(unknown tool)', errorText)
      } else if (event.type === 'user/message' && Array.isArray(event.message.content)) {
        for (const block of event.message.content) {
          if (block.type !== 'tool_result' || block.is_error !== true) continue
          if (isUnknownNotice(block.content)) {
            unknownOutcomes += 1
            continue
          }
          record(input.name, names.get(block.tool_use_id) ?? '(unknown tool)', block.content)
        }
      } else if (event.type === 'tool/outcome') {
        if (event.success !== false) continue
        if (event.outcome === 'unknown') {
          unknownOutcomes += 1
          continue
        }
        record(input.name, event.name, '')
      }
    }
  }

  return { failures, unknownOutcomes, affectedSessions: affected.size }
}

/** 从已解析的会话事件中提取真实失败信号（纯函数，无 I/O）。 */
export function extractSessionFailureSignals(inputs: SessionInsightsInput[]): SessionFailureReport {
  const { failures, unknownOutcomes, affectedSessions } = extractRawFailures(inputs)
  const byKey = new Map<
    string,
    { failureClass: SessionFailureClass; toolName: string; count: number; sessions: Set<string> }
  >()

  for (const f of failures) {
    const failureClass = classifySessionFailure(f.toolName, f.errorText)
    const key = `${failureClass}\u0000${f.toolName}`
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
      existing.sessions.add(f.session)
    } else {
      byKey.set(key, {
        failureClass,
        toolName: f.toolName,
        count: 1,
        sessions: new Set([f.session]),
      })
    }
  }

  const signals: SessionFailureSignal[] = [...byKey.values()]
    .map((entry) => {
      const sessionCount = entry.sessions.size
      return {
        failureClass: entry.failureClass,
        toolName: entry.toolName,
        count: entry.count,
        sessionCount,
        problemKey: `session-failure:${entry.failureClass}:${entry.toolName}`,
        title: `会话工具失败：${entry.toolName}（${entry.failureClass}）`,
        suggestion: SUGGESTIONS[entry.failureClass],
        evidence: [`${entry.count} 次失败 / ${sessionCount} 个会话`],
      }
    })
    .sort(
      (a, b) =>
        b.count - a.count ||
        b.sessionCount - a.sessionCount ||
        a.failureClass.localeCompare(b.failureClass) ||
        a.toolName.localeCompare(b.toolName),
    )

  return {
    sessions: inputs.length,
    affectedSessions,
    failures: failures.length,
    unknownOutcomes,
    signals,
  }
}

export interface SessionFailureLoadMeta {
  skippedFiles?: number
  skippedLines?: number
}

export const MAX_SESSION_FAILURE_ROWS = 12

/** `/crsi stats` 的只读段：只含类别/工具/计数，不回显任何原始错误文本。 */
export function renderSessionFailureReport(
  report: SessionFailureReport,
  loaded: SessionFailureLoadMeta = {},
): string {
  const lines: string[] = ['### 真实会话失败信号（只读 · 来自 session logs）']
  if (report.sessions === 0) {
    lines.push('未找到会话日志（或没有可读日志）。')
  } else if (report.failures === 0) {
    lines.push(
      `读取 ${report.sessions} 个会话：0 次失败信号（未知结果 ${report.unknownOutcomes} 不计）。`,
    )
  } else {
    const toolCount = new Set(report.signals.map((s) => s.toolName)).size
    const classCount = new Set(report.signals.map((s) => s.failureClass)).size
    lines.push(
      `读取 ${report.sessions} 个会话：${report.failures} 次失败信号（涉及 ${report.affectedSessions} 个会话；未知结果 ${report.unknownOutcomes} 不计）· ${toolCount} 个工具 · ${classCount} 类`,
    )
    for (const s of report.signals.slice(0, MAX_SESSION_FAILURE_ROWS)) {
      lines.push(
        `- [${s.failureClass}] ${s.toolName}: ${s.count} 次 / ${s.sessionCount} 会话 — ${s.suggestion}`,
      )
    }
    if (report.signals.length > MAX_SESSION_FAILURE_ROWS) {
      lines.push(`另有 ${report.signals.length - MAX_SESSION_FAILURE_ROWS} 条信号未列出`)
    }
  }
  const skippedFiles = loaded.skippedFiles ?? 0
  const skippedLines = loaded.skippedLines ?? 0
  if (skippedFiles > 0 || skippedLines > 0) {
    lines.push(`跳过: ${skippedFiles} 个文件、${skippedLines} 行无法解析`)
  }
  lines.push(
    '只读：不写入信号收件箱、不进任何闸门；permission / path-boundary / safety-block / command-failed 可能是策略拦截或正常非零退出而非 harness 缺陷。',
  )
  return lines.join('\n')
}

/** 从真实会话日志收集（默认 `~/.mipham/sessions`，经 loadSessionLogs 的预算约束）。 */
export function collectSessionFailureSignals(loaded: LoadedSessionLogs = loadSessionLogs()): {
  report: SessionFailureReport
  skippedFiles: number
  skippedLines: number
} {
  return {
    report: extractSessionFailureSignals(loaded.inputs),
    skippedFiles: loaded.skippedFiles,
    skippedLines: loaded.skippedLines,
  }
}

/**
 * 真实会话失败信号 → `/crsi propose` 的 insight 形状（显式 opt-in 时使用）。
 * category 固定为 `session-failure`：与任务电池/收件箱信号区分来源，且不会误触
 * `--rule` 的 timeout/tool-params 受管理规则生成路径。
 */
export function sessionFailureSignalsToInsights(signals: SessionFailureSignal[]): CrsiInsight[] {
  return signals.map((signal) => ({
    category: 'session-failure',
    description: signal.title,
    severity: 'warning',
    suggestion: signal.suggestion,
    evidence: signal.evidence,
    autoApplicable: true,
    problemKey: signal.problemKey,
  }))
}

/**
 * 会话失败信号 → 收件箱形状（P0-2：默认纳入收件箱，策略/预期类仍默认跳过）。
 * `occurrences` 取 `sessionCount`：同一失败跨 2 个会话复现即达入库门槛；
 * 用 `upsertObservedSignals` 幂等写入，反复重启不会把一次失败数成多次。
 */
export function sessionFailureSignalsToCrsiSignals(signals: SessionFailureSignal[]): CrsiSignal[] {
  return signals.map((signal) => ({
    category: 'session-failure',
    title: signal.title,
    severity: signal.sessionCount >= 2 ? 'critical' : 'warning',
    suggestion: signal.suggestion,
    evidence: signal.evidence,
    problemKey: signal.problemKey,
    occurrences: Math.max(1, signal.sessionCount),
    taskIds: [signal.problemKey],
  }))
}

/** 把真实会话失败信号（默认跳过策略/预期类）写入收件箱；返回新增键数。 */
export function ingestSessionFailureSignals(
  opts: {
    path?: string
    onlyActionable?: boolean
  } = {},
): { added: number; matched: number } {
  const { report } = collectSessionFailureSignals()
  const matched =
    opts.onlyActionable === false
      ? report.signals
      : report.signals.filter((s) => !isNonActionableSessionFailureClass(s.failureClass))
  if (matched.length === 0) return { added: 0, matched: 0 }
  const added = upsertObservedSignals(sessionFailureSignalsToCrsiSignals(matched), opts.path)
  return { added, matched: matched.length }
}
