/**
 * 反馈来源图：What × Who（综述「What Improves, Who Drives It」arXiv:2611.37168 的
 * 两轴分类法在 Mipham 台账上的只读落点）—— measure-only，永不进任何 verdict /
 * 闸门 / 试用期。
 *
 * 两轴：**What Improves**（output / model / harness / environment / improver）×
 * **Who Drives Improve**（F1 人类 / F2 环境接地确定性验证 / F3 AI 评委 / F4 演化反馈）。
 * 确定性映射：
 *   - CRSI 的编辑对象都是 Harness 层（skill 散文 / 常驻教训 / 记忆 / 受管理规则 / 代码），
 *     按组件细分 prompt / memory / skill / harness / mixed / unknown（沿用
 *     `classifyComponents`）；output / model / environment / improver 结构性不适用
 *     （权重冻结、评测器与改进器在保护域内）—— 记 0 并注明不是测得 0。
 *   - Who：决定记录 source=human ⇒ F1；source=gate ⇒ F2（确定性闸门）；测量记录 verdict
 *     由冻结测试给出 ⇒ F2。F3（AI 评委）/ F4（演化反馈）当前未接入。
 *   - 验收证据：F2 验收证据占比 = 决定性测量 verdict（improved/regressed）÷
 *     （人类批准 + 决定性测量 verdict）；另列已合并但**没有 taskEvidence 逐题证据**的清单
 *     （已合并 ∧ 有测量但无逐题证据 / 无测量记录）。
 * 缺失 = 未测得（不补 0）。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import { classifyComponents, type ComponentKind } from './crsi-component-attribution'

export type FeedbackWho = 'F1-human' | 'F2-environment' | 'F3-ai-judge' | 'F4-evolving-feedback'
export type WhatImproves = 'output' | 'model' | 'harness' | 'environment' | 'improver'
export type HarnessComponentBucket = ComponentKind | 'mixed' | 'unknown'

export const WHAT_AXIS: readonly WhatImproves[] = [
  'output',
  'model',
  'harness',
  'environment',
  'improver',
]
export const WHO_AXIS: readonly FeedbackWho[] = [
  'F1-human',
  'F2-environment',
  'F3-ai-judge',
  'F4-evolving-feedback',
]

export interface MergedEvidenceGap {
  decisionId: string
  skillName?: string
  filePath?: string
  /** 能按 id 关联到测量记录？ */
  hasMeasurement: boolean
}

export interface FeedbackProvenanceReport {
  measured: boolean
  decisionCounts: {
    total: number
    humanApproved: number
    humanRejected: number
    gateRejected: number
  }
  recordCounts: { total: number; improved: number; regressed: number; inconclusive: number }
  /** 决策的 Harness 组件细分（按 classifyComponents 归桶）。 */
  whatByComponent: Record<HarnessComponentBucket, number>
  /** 两轴矩阵（5×4）——CRSI 只会落在 harness 行。 */
  matrix: Record<WhatImproves, Record<FeedbackWho, number>>
  whoCounts: Record<FeedbackWho, number>
  /** F2 验收证据占比；分母 0 或不可定义 = null。 */
  f2AcceptanceShare: number | null
  f2AcceptanceEvidence: number
  f1AcceptanceEvidence: number
  merged: {
    total: number
    withTaskEvidence: number
    withMeasurementNoTaskEvidence: number
    withoutMeasurement: number
  }
  mergedWithoutTaskEvidence: MergedEvidenceGap[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function emptyMatrix(): Record<WhatImproves, Record<FeedbackWho, number>> {
  const out = {} as Record<WhatImproves, Record<FeedbackWho, number>>
  for (const what of WHAT_AXIS) {
    out[what] = {} as Record<FeedbackWho, number>
    for (const who of WHO_AXIS) out[what][who] = 0
  }
  return out
}

export function computeFeedbackProvenance(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
}): FeedbackProvenanceReport {
  const decisions = dedupeLatestById(input.decisions)
  const records = dedupeLatestById(input.records)
  const recordById = new Map(records.map((r) => [r.id, r]))

  const matrix = emptyMatrix()
  const whoCounts: Record<FeedbackWho, number> = {
    'F1-human': 0,
    'F2-environment': 0,
    'F3-ai-judge': 0,
    'F4-evolving-feedback': 0,
  }
  const whatByComponent: Record<HarnessComponentBucket, number> = {
    prompt: 0,
    memory: 0,
    skill: 0,
    harness: 0,
    mixed: 0,
    unknown: 0,
  }

  const decisionCounts = {
    total: decisions.length,
    humanApproved: 0,
    humanRejected: 0,
    gateRejected: 0,
  }
  for (const d of decisions) {
    if (d.source === 'gate') {
      decisionCounts.gateRejected++
      matrix.harness['F2-environment']++
      whoCounts['F2-environment']++
    } else if (d.decision === 'approved') {
      decisionCounts.humanApproved++
      matrix.harness['F1-human']++
      whoCounts['F1-human']++
    } else {
      decisionCounts.humanRejected++
      matrix.harness['F1-human']++
      whoCounts['F1-human']++
    }
    const record = recordById.get(d.id)
    const components = classifyComponents({
      ...(record?.changeSet ? { changeSet: record.changeSet } : {}),
      ...(d.filePath ? { filePath: d.filePath } : {}),
      ...(d.origin ? { origin: d.origin } : record?.origin ? { origin: record.origin } : {}),
    })
    const bucket: HarnessComponentBucket =
      components.length === 0 ? 'unknown' : components.length === 1 ? components[0]! : 'mixed'
    whatByComponent[bucket]++
  }

  const recordCounts = { total: records.length, improved: 0, regressed: 0, inconclusive: 0 }
  for (const r of records) {
    if (r.verdict === 'improved') recordCounts.improved++
    else if (r.verdict === 'regressed') recordCounts.regressed++
    else recordCounts.inconclusive++
    matrix.harness['F2-environment']++
    whoCounts['F2-environment']++
  }

  const f2AcceptanceEvidence = recordCounts.improved + recordCounts.regressed
  const f1AcceptanceEvidence = decisionCounts.humanApproved
  const denom = f1AcceptanceEvidence + f2AcceptanceEvidence
  const f2AcceptanceShare = denom > 0 ? f2AcceptanceEvidence / denom : null

  const merged = {
    total: 0,
    withTaskEvidence: 0,
    withMeasurementNoTaskEvidence: 0,
    withoutMeasurement: 0,
  }
  const gaps: MergedEvidenceGap[] = []
  for (const d of decisions) {
    if (!(d.source === 'human' && d.decision === 'approved' && d.outcome === 'merged')) continue
    merged.total++
    const record = recordById.get(d.id)
    const hasTaskEvidence = Boolean(
      record && Array.isArray(record.taskEvidence) && record.taskEvidence.length > 0,
    )
    if (record && hasTaskEvidence) {
      merged.withTaskEvidence++
      continue
    }
    if (record) merged.withMeasurementNoTaskEvidence++
    else merged.withoutMeasurement++
    gaps.push({
      decisionId: d.id,
      ...(record?.skillName ? { skillName: record.skillName } : {}),
      ...(d.filePath ? { filePath: d.filePath } : {}),
      hasMeasurement: Boolean(record),
    })
  }

  const measured = decisions.length > 0 || records.length > 0
  return {
    measured,
    decisionCounts,
    recordCounts,
    whatByComponent,
    matrix,
    whoCounts,
    f2AcceptanceShare,
    f2AcceptanceEvidence,
    f1AcceptanceEvidence,
    merged,
    mergedWithoutTaskEvidence: gaps.slice(0, 10),
    ...(measured ? {} : { reason: '决定与测量台账均为空（未测得 ≠ 0）' }),
  }
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${(x * 100).toFixed(1)}%`
}

export function renderFeedbackProvenanceReport(report: FeedbackProvenanceReport): string {
  const lines: string[] = [
    '',
    '### 反馈来源图：What × Who（survey 2611.37168，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    '说明: 两轴分类法 — What（output/model/harness/environment/improver）× Who（F1 人类 / F2 环境接地确定性验证 / F3 AI 评委 / F4 演化反馈）。CRSI 编辑对象均为 Harness 层（按组件细分）；模型权重冻结、评测器与改进器在保护域内 ⇒ 其余 What 桶结构性不适用（记 0，不是测得 0）；F3/F4 未接入。只读计数，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无台账记录'}`)
    return lines.join('\n')
  }
  const c = report.whatByComponent
  lines.push(
    `- What = harness（决策 ${report.decisionCounts.total} 条的组件细分）: prompt ${c.prompt} · memory ${c.memory} · skill ${c.skill} · harness ${c.harness} · mixed ${c.mixed} · unknown ${c.unknown}`,
  )
  lines.push(`- What 其余四桶（结构性不适用）: output 0 · model 0 · environment 0 · improver 0`)
  const w = report.whoCounts
  lines.push(
    `- Who 事件: F1 人类 ${w['F1-human']} · F2 环境接地 ${w['F2-environment']} · F3 AI 评委 ${w['F3-ai-judge']}（未接入）· F4 演化反馈 ${w['F4-evolving-feedback']}（未接入）`,
  )
  lines.push(
    `- 矩阵（harness 行）: F1 ${report.matrix.harness['F1-human']} · F2 ${report.matrix.harness['F2-environment']} · F3 ${report.matrix.harness['F3-ai-judge']} · F4 ${report.matrix.harness['F4-evolving-feedback']}`,
  )
  lines.push(
    `- 决定: 人类批准 ${report.decisionCounts.humanApproved} · 人类拒绝 ${report.decisionCounts.humanRejected} · 闸门拒绝 ${report.decisionCounts.gateRejected}；测量: improved ${report.recordCounts.improved} · regressed ${report.recordCounts.regressed} · inconclusive ${report.recordCounts.inconclusive}`,
  )
  lines.push(
    `- F2 验收证据占比: ${pct(report.f2AcceptanceShare)}（F2 决定性 verdict ${report.f2AcceptanceEvidence} ÷ 人类批准+决定性 verdict ${report.f1AcceptanceEvidence + report.f2AcceptanceEvidence}）`,
  )
  const m = report.merged
  lines.push(
    `- 已合并决定 ${m.total} 条: 有 taskEvidence 逐题证据 ${m.withTaskEvidence} · 有测量无逐题证据 ${m.withMeasurementNoTaskEvidence} · 无测量记录 ${m.withoutMeasurement}`,
  )
  if (report.mergedWithoutTaskEvidence.length > 0) {
    lines.push('- ⚠️ 已合并但无 taskEvidence 逐题证据（供审计，不自动处置）:')
    for (const g of report.mergedWithoutTaskEvidence) {
      lines.push(
        `  - ${g.decisionId}${g.skillName ? ` [${g.skillName}]` : ''}${g.filePath ? ` ${g.filePath}` : ''} · ${g.hasMeasurement ? '有测量无逐题证据' : '无测量记录'}`,
      )
    }
    if (
      m.withMeasurementNoTaskEvidence + m.withoutMeasurement >
      report.mergedWithoutTaskEvidence.length
    ) {
      lines.push(
        `  - … 另有 ${m.withMeasurementNoTaskEvidence + m.withoutMeasurement - report.mergedWithoutTaskEvidence.length} 条未列出`,
      )
    }
  }
  return lines.join('\n')
}
