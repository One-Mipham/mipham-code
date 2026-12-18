/**
 * 提案声明检查（E4 / EvalOpt contrast cases + mechanism checks）—— 只读、确定性、
 * 报告用，不进任何闸门。
 *
 * 提议者可在首行 JSON 里事前声明（执行前落账、执行后评估）：
 *   - `contrastTaskIds`：对比题（预期不被弄坏的题），核对改动后通过率不低于基线；
 *   - `mechanismChecks`：机制预期（`{taskId, metric, op, value}`），核对某题的
 *     基线/改动后通过率或差值是否满足声明。
 * 评估只用冻结的逐题读数 `taskEvidence`；缺读数 ⇒ `unmeasured`（不补 0）。
 * 结果只呈现，不改变 verdict / 闸门 / 合并。
 */
import type { TaskEvidence } from './task-performance'

export type MechanismMetric = 'basePassRate' | 'postPassRate' | 'delta'
export type MechanismOp = '>=' | '<=' | '==' | '>' | '<'

export interface MechanismCheck {
  taskId: string
  metric: MechanismMetric
  op: MechanismOp
  /** 阈值：通过率/差值单位均为百分点（0..100）。 */
  value: number
}

export interface ProposalCheckOutcome {
  kind: 'contrast' | 'mechanism'
  taskId: string
  status: 'satisfied' | 'violated' | 'unmeasured'
  detail: string
}

export const PROPOSAL_CHECK_MAX_CONTRAST = 10
export const PROPOSAL_CHECK_MAX_MECHANISM = 8
export const PROPOSAL_CHECK_MAX_VALUE = 100

function ratePct(pass: number, seen: number): number | null {
  if (seen <= 0) return null
  return (pass / seen) * 100
}

function fmtPct(n: number): string {
  return `${n.toFixed(1)}%`
}

function compare(actual: number, op: MechanismOp, expected: number): boolean {
  switch (op) {
    case '>=':
      return actual >= expected
    case '<=':
      return actual <= expected
    case '==':
      return actual === expected
    case '>':
      return actual > expected
    case '<':
      return actual < expected
  }
}

/** 只接受结构完整的机制声明（op/metric 闭集、value 有限数字、taskId 非空）。 */
export function sanitizeMechanismChecks(value: unknown): MechanismCheck[] | undefined {
  if (!Array.isArray(value)) return undefined
  const metrics: MechanismMetric[] = ['basePassRate', 'postPassRate', 'delta']
  const ops: MechanismOp[] = ['>=', '<=', '==', '>', '<']
  const out: MechanismCheck[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const taskId = typeof rec.taskId === 'string' ? rec.taskId.trim() : ''
    if (!taskId) continue
    const metric =
      typeof rec.metric === 'string' && (metrics as string[]).includes(rec.metric)
        ? (rec.metric as MechanismMetric)
        : undefined
    const op =
      typeof rec.op === 'string' && (ops as string[]).includes(rec.op)
        ? (rec.op as MechanismOp)
        : undefined
    const value =
      typeof rec.value === 'number' && Number.isFinite(rec.value)
        ? Math.max(-PROPOSAL_CHECK_MAX_VALUE, Math.min(PROPOSAL_CHECK_MAX_VALUE, rec.value))
        : undefined
    if (!metric || !op || value === undefined) continue
    out.push({ taskId, metric, op, value })
    if (out.length >= PROPOSAL_CHECK_MAX_MECHANISM) break
  }
  return out.length > 0 ? out : undefined
}

/** 把声明按允许的题清单过滤（fail-closed：只认目标 skill 可测题 id）。 */
export function filterProposalChecksToAllowed(
  allowedTaskIds: Iterable<string>,
  contrastTaskIds: string[] | undefined,
  mechanismChecks: MechanismCheck[] | undefined,
): { contrastTaskIds?: string[]; mechanismChecks?: MechanismCheck[] } {
  const allowed = new Set(allowedTaskIds)
  const contrast = contrastTaskIds
    ? [...new Set(contrastTaskIds.filter((id) => allowed.has(id)))].slice(
        0,
        PROPOSAL_CHECK_MAX_CONTRAST,
      )
    : undefined
  const checks = mechanismChecks
    ? mechanismChecks.filter((c) => allowed.has(c.taskId)).slice(0, PROPOSAL_CHECK_MAX_MECHANISM)
    : undefined
  return {
    ...(contrast !== undefined && contrast.length > 0 ? { contrastTaskIds: contrast } : {}),
    ...(checks !== undefined && checks.length > 0 ? { mechanismChecks: checks } : {}),
  }
}

/** 读侧校验（pending manifest）：逐项认合法形状，任一破损 ⇒ 整键省略（不补空）。 */
export function isProposalCheckOutcomeArray(value: unknown): value is ProposalCheckOutcome[] {
  if (!Array.isArray(value)) return false
  return value.every((item) => {
    if (typeof item !== 'object' || item === null) return false
    const o = item as Record<string, unknown>
    return (
      (o.kind === 'contrast' || o.kind === 'mechanism') &&
      typeof o.taskId === 'string' &&
      (o.status === 'satisfied' || o.status === 'violated' || o.status === 'unmeasured') &&
      typeof o.detail === 'string'
    )
  })
}

/** 评估提案声明（只读、确定性、报告用）。缺逐题读数 ⇒ unmeasured（不补 0）。 */
export function evaluateProposalChecks(input: {
  contrastTaskIds?: string[]
  mechanismChecks?: MechanismCheck[]
  taskEvidence?: TaskEvidence[]
}): ProposalCheckOutcome[] {
  const byId = new Map((input.taskEvidence ?? []).map((e) => [e.id, e]))
  const outcomes: ProposalCheckOutcome[] = []
  for (const taskId of input.contrastTaskIds ?? []) {
    const e = byId.get(taskId)
    const base = e ? ratePct(e.basePass, e.baseSeen) : null
    const post = e ? ratePct(e.postPass, e.postSeen) : null
    if (base === null || post === null) {
      outcomes.push({
        kind: 'contrast',
        taskId,
        status: 'unmeasured',
        detail: `对比题 ${taskId}: 无逐题读数（未测得）`,
      })
      continue
    }
    const violated = post < base
    outcomes.push({
      kind: 'contrast',
      taskId,
      status: violated ? 'violated' : 'satisfied',
      detail: `对比题 ${taskId}: 基线 ${fmtPct(base)} → 改动后 ${fmtPct(post)}（${violated ? '下降' : '未下降'}）`,
    })
  }
  for (const check of input.mechanismChecks ?? []) {
    const e = byId.get(check.taskId)
    const base = e ? ratePct(e.basePass, e.baseSeen) : null
    const post = e ? ratePct(e.postPass, e.postSeen) : null
    const actual =
      check.metric === 'basePassRate'
        ? base
        : check.metric === 'postPassRate'
          ? post
          : base !== null && post !== null
            ? post - base
            : null
    const label = `机制检查 ${check.taskId} ${check.metric} ${check.op} ${check.value}`
    if (actual === null) {
      outcomes.push({
        kind: 'mechanism',
        taskId: check.taskId,
        status: 'unmeasured',
        detail: `${label}: 无逐题读数（未测得）`,
      })
      continue
    }
    const ok = compare(actual, check.op, check.value)
    outcomes.push({
      kind: 'mechanism',
      taskId: check.taskId,
      status: ok ? 'satisfied' : 'violated',
      detail: `${label}: 实际 ${actual.toFixed(1)}（${ok ? '满足' : '违反'}）`,
    })
  }
  return outcomes
}

/** 渲染提案声明检查块（只读，未判定）；无结果返回 null（回执不变）。 */
export function formatProposalChecksBlock(
  outcomes: ProposalCheckOutcome[] | undefined,
): string | null {
  if (!outcomes || outcomes.length === 0) return null
  const count = (kind: 'contrast' | 'mechanism', status: ProposalCheckOutcome['status']) =>
    outcomes.filter((o) => o.kind === kind && o.status === status).length
  const lines = [
    `🧪 提案声明检查（只读 · 未判定，不进闸门）: ` +
      `对比题 satisfied ${count('contrast', 'satisfied')} / violated ${count('contrast', 'violated')} / unmeasured ${count('contrast', 'unmeasured')} · ` +
      `机制检查 satisfied ${count('mechanism', 'satisfied')} / violated ${count('mechanism', 'violated')} / unmeasured ${count('mechanism', 'unmeasured')}`,
    ...outcomes.slice(0, 12).map((o) => `- ${o.detail}`),
  ]
  if (outcomes.length > 12) lines.push(`- …另有 ${outcomes.length - 12} 条未显示`)
  return lines.join('\n')
}
