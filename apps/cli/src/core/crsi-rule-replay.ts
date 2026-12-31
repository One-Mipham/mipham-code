/**
 * 规则离线回放：Reopen / Protect（Anydev-Auto 论文 arXiv:2612.10445v2 的离线配对
 * 回放协议在 Mipham 上的只读类比）—— measure-only，永不进任何 verdict / 闸门 /
 * 试用期；规则改动仍走沙箱 + 人类批准。
 *
 * 论文用「两版 verifier 规则在保存的历史输入上确定性重跑」：**Reopen** = 修订后
 * 新抓到的历史漏检，**Protect** = 原本正确的旧决定仍未被破坏。Mipham 的对应读法：
 *   - 规则 = 当前受管理规则（`MANAGED_RULES`，确定性 `match(toolParams)`）；
 *   - 保存的历史输入 = `~/.mipham/sessions` 会话日志里成对的 `tool/call`（input）与
 *     `tool/result`（success）；
 *   - 逐条启用规则在该工具的历史调用上重放：
 *       `reopen`     = 命中**历史上失败**的调用（规则会提前给出警告/拦下 = 抓到漏检）；
 *       `falseAlarms`= 命中**历史上成功**的调用（规则会对正常调用误报）；
 *       `protectUnaffected` = 未被任何启用规则命中的成功调用（原行为不受影响）；
 *       `failedMissed`      = 未被任何启用规则命中的失败调用（仍漏检）。
 * 已知边界：规则只做 warning/参数修正、从不阻断，所以 `reopen` 是「会提前警告」而不是
 * 「会阻止」；`notRun` / `outcome: 'unknown'` 的调用不计入失败或成功（单列未知）。
 * 无成对调用 ⇒ 未测得（null / 0 不算数）。
 */
import type { SessionEvent } from './session-log'
import type { SessionInsightsInput } from './session-insights'
import { loadSessionLogs } from './session-insights'
import { MANAGED_RULES } from './crsi-managed-rules'

export interface ReplayRule {
  id: string
  toolName: string
  enabled: boolean
  match: (params: Record<string, unknown>) => boolean
}

export interface RuleReplayRuleReading {
  ruleId: string
  toolName: string
  matched: number
  /** 命中历史失败调用（Reopen）。 */
  reopen: number
  /** 命中历史成功调用（潜在误报）。 */
  falseAlarms: number
}

export interface RuleReplayReport {
  measured: boolean
  totalCalls: number
  failedCalls: number
  succeededCalls: number
  /** 未知结果（notRun / outcome unknown）调用，不计入失败或成功。 */
  unknownOutcomeCalls: number
  rules: RuleReplayRuleReading[]
  failedMatchedByAnyRule: number
  failedMissedByRules: number
  protectUnaffected: number
  reason?: string
}

interface PairedCall {
  name: string
  input: Record<string, unknown>
  status: 'succeeded' | 'failed' | 'unknown'
}

function pairsFromEvents(events: SessionEvent[]): PairedCall[] {
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>()
  const results = new Map<string, { success: boolean; unknown: boolean }>()
  for (const e of events) {
    if (e.type === 'tool/call') {
      calls.set(e.id, { name: e.name, input: e.input ?? {} })
    } else if (e.type === 'tool/result') {
      const r = e.result as {
        success?: boolean
        notRun?: boolean
        outcome?: string
      }
      const unknown = r.notRun === true || r.outcome === 'unknown'
      results.set(e.id, { success: r.success === true, unknown })
    }
  }
  const out: PairedCall[] = []
  for (const [id, call] of calls) {
    const result = results.get(id)
    if (!result) continue
    const status: PairedCall['status'] = result.unknown
      ? 'unknown'
      : result.success
        ? 'succeeded'
        : 'failed'
    out.push({ name: call.name, input: call.input, status })
  }
  return out
}

function safeMatch(rule: ReplayRule, input: Record<string, unknown>): boolean {
  try {
    return rule.match(input) === true
  } catch {
    return false
  }
}

/** 纯函数：在成对历史工具调用上回放规则，统计 Reopen / 误报 / 保护面。 */
export function replayRulesOnSessions(
  inputs: SessionInsightsInput[],
  rules: ReplayRule[],
): RuleReplayReport {
  const paired: PairedCall[] = []
  for (const input of inputs) paired.push(...pairsFromEvents(input.events))

  const failedCalls = paired.filter((c) => c.status === 'failed')
  const succeededCalls = paired.filter((c) => c.status === 'succeeded')
  const unknownOutcomeCalls = paired.filter((c) => c.status === 'unknown').length
  const enabledRules = rules.filter((r) => r.enabled)

  const readings: RuleReplayRuleReading[] = rules.map((rule) => {
    if (!rule.enabled) {
      return { ruleId: rule.id, toolName: rule.toolName, matched: 0, reopen: 0, falseAlarms: 0 }
    }
    let matched = 0
    let reopen = 0
    let falseAlarms = 0
    for (const call of paired) {
      if (call.name !== rule.toolName) continue
      if (!safeMatch(rule, call.input)) continue
      matched++
      if (call.status === 'failed') reopen++
      else if (call.status === 'succeeded') falseAlarms++
    }
    return { ruleId: rule.id, toolName: rule.toolName, matched, reopen, falseAlarms }
  })

  let failedMatchedByAnyRule = 0
  let protectUnaffected = 0
  for (const call of paired) {
    const anyMatch = enabledRules.some((r) => r.toolName === call.name && safeMatch(r, call.input))
    if (call.status === 'failed' && anyMatch) failedMatchedByAnyRule++
    if (call.status === 'succeeded' && !anyMatch) protectUnaffected++
  }

  const measured = paired.length > 0
  return {
    measured,
    totalCalls: paired.length,
    failedCalls: failedCalls.length,
    succeededCalls: succeededCalls.length,
    unknownOutcomeCalls,
    rules: readings,
    failedMatchedByAnyRule,
    failedMissedByRules: failedCalls.length - failedMatchedByAnyRule,
    protectUnaffected,
    ...(measured ? {} : { reason: '会话日志中没有成对的 tool/call + tool/result（未测得）' }),
  }
}

export interface RuleReplayCollection {
  report: RuleReplayReport
  skippedFiles: number
  skippedLines: number
}

/** 从真实会话日志收集并回放（默认 `~/.mipham/sessions`，经 loadSessionLogs 预算约束）。 */
export function collectRuleReplay(
  loaded = loadSessionLogs(),
  rules: ReplayRule[] = MANAGED_RULES,
): RuleReplayCollection {
  return {
    report: replayRulesOnSessions(loaded.inputs, rules),
    skippedFiles: loaded.skippedFiles,
    skippedLines: loaded.skippedLines,
  }
}

export function renderRuleReplayReport(collection: RuleReplayCollection): string {
  const report = collection.report
  const lines: string[] = ['', '### 规则离线回放：Reopen / Protect（Anydev-Auto，只读 · 不进闸门）']
  lines.push(
    '说明: 在会话日志里成对的历史工具调用上重放当前受管理规则（确定性 match）：Reopen = 命中历史失败调用（规则会提前警告/拦下 = 抓到漏检）；误报 = 命中历史成功调用；protectUnaffected = 未被任何启用规则命中的成功调用。规则只做 warning/参数修正、不阻断；只读回放，不是安全证明，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无可回放调用'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 历史调用: ${report.totalCalls} 次成对调用（成功 ${report.succeededCalls} · 失败 ${report.failedCalls} · 未知结果 ${report.unknownOutcomeCalls}）`,
  )
  lines.push(
    `- 总体: Reopen（失败调用被任一启用规则命中）${report.failedMatchedByAnyRule} · 仍漏检失败 ${report.failedMissedByRules} · Protect 面（未命中规则的成功调用）${report.protectUnaffected}`,
  )
  for (const r of report.rules) {
    lines.push(
      `  - ${r.ruleId} [${r.toolName}]: 匹配 ${r.matched} · Reopen ${r.reopen} · 误报 ${r.falseAlarms}`,
    )
  }
  const skipped = collection.skippedFiles + collection.skippedLines
  if (skipped > 0) {
    lines.push(
      `- 跳过: ${collection.skippedFiles} 个文件、${collection.skippedLines} 行无法解析（未计入）`,
    )
  }
  return lines.join('\n')
}
