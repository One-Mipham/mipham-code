/**
 * 低方差过程指标（Resolution Hypothesis 的低方差读面对应，只读 · 未判定）——
 * 永不进任何 verdict / 闸门 / 试用期。
 *
 * 性能分数受评估噪声影响；过程量（决策合并率、编辑移动率、净行数、条款数、
 * 级联跳过、方向尝试/改善比、诊断分布）是台账里的确定性计数，方差更低。
 * 全部为纯算术；空分母一律 null（未测得），不补 0。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { AttemptDiagnosis, CrsiDirection } from './crsi-direction'
import type { CascadeSkipRecord } from './crsi-cascade'

export type ProcessDiagnosisCounts = Record<AttemptDiagnosis, number>

export interface ProcessMetricsSummary {
  decisions: number
  merged: number
  mergeFailed: number
  gateRejected: number
  humanRejected: number
  mergedRate: number | null

  measuredRecords: number
  netLinesKnown: number
  editSignalRecords: number
  movedRecords: number
  movedRate: number | null
  meanAbsNetLines: number | null
  medianAbsNetLines: number | null
  netLinesSum: number | null
  clauseEffectRecords: number
  meanClauseLines: number | null

  cascadeSkips: number
  cascadeSkippedFailed: number
  cascadeSkippedUnmeasured: number

  directionAttempts: number
  directionImprovedAttempts: number
  attemptsPerImproved: number | null
  diagnosis: ProcessDiagnosisCounts
}

const DIAGNOSES: AttemptDiagnosis[] = [
  'unrealized',
  'realized-unused',
  'realized-harmful',
  'instrument',
  'screened',
]

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return (sorted[mid - 1]! + sorted[mid]!) / 2
}

export function computeLowVarianceProcessMetrics(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  directions: CrsiDirection[]
  cascadeSkips: CascadeSkipRecord[]
}): ProcessMetricsSummary {
  const decisions = input.decisions.length
  const merged = input.decisions.filter(
    (d) => d.decision === 'approved' && d.outcome === 'merged',
  ).length
  const mergeFailed = input.decisions.filter(
    (d) => d.decision === 'approved' && d.outcome === 'merge-failed',
  ).length
  const gateRejected = input.decisions.filter(
    (d) => d.source === 'gate' && d.decision === 'rejected',
  ).length
  const humanRejected = input.decisions.filter(
    (d) => d.source === 'human' && d.decision === 'rejected',
  ).length

  const netLinesValues = input.records
    .map((r) => r.netLines)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
  const editSignalRecords = input.records.filter(
    (r) => typeof r.netLines === 'number' || r.attemptDiff !== undefined,
  )
  const movedRecords = input.records.filter((r) => {
    if (typeof r.netLines === 'number') return r.netLines !== 0
    if (typeof r.attemptDiff === 'string') return r.attemptDiff.length > 0
    return false
  }).length
  const absNetLines = netLinesValues.map((n) => Math.abs(n))
  const clauseRows = input.records.filter((r) => r.clauseEffect !== undefined)

  const cascadeSkippedFailed = input.cascadeSkips.filter((s) => s.outcome === 'failed').length
  const cascadeSkippedUnmeasured = input.cascadeSkips.filter(
    (s) => s.outcome === 'unmeasured',
  ).length

  const diagnosis = Object.fromEntries(DIAGNOSES.map((k) => [k, 0])) as ProcessDiagnosisCounts
  let directionAttempts = 0
  let directionImprovedAttempts = 0
  for (const d of input.directions) {
    for (const a of d.attempts) {
      directionAttempts += 1
      if (a.verdict === 'improved') directionImprovedAttempts += 1
      if (a.diagnosis) diagnosis[a.diagnosis] += 1
    }
  }

  return {
    decisions,
    merged,
    mergeFailed,
    gateRejected,
    humanRejected,
    mergedRate: decisions > 0 ? merged / decisions : null,
    measuredRecords: input.records.length,
    netLinesKnown: netLinesValues.length,
    editSignalRecords: editSignalRecords.length,
    movedRecords,
    movedRate: editSignalRecords.length > 0 ? movedRecords / editSignalRecords.length : null,
    meanAbsNetLines: mean(absNetLines),
    medianAbsNetLines: median(absNetLines),
    netLinesSum: netLinesValues.length > 0 ? netLinesValues.reduce((a, b) => a + b, 0) : null,
    clauseEffectRecords: clauseRows.length,
    meanClauseLines:
      clauseRows.length > 0
        ? clauseRows.reduce((sum, r) => sum + (r.clauseEffect?.clauseLines ?? 0), 0) /
          clauseRows.length
        : null,
    cascadeSkips: input.cascadeSkips.length,
    cascadeSkippedFailed,
    cascadeSkippedUnmeasured,
    directionAttempts,
    directionImprovedAttempts,
    attemptsPerImproved:
      directionImprovedAttempts > 0 ? directionAttempts / directionImprovedAttempts : null,
    diagnosis,
  }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function pct(rate: number | null): string {
  return rate === null ? '未测得' : `${(rate * 100).toFixed(1)}%`
}

export function renderProcessMetricsReport(m: ProcessMetricsSummary): string {
  const lines = [
    '### 低方差过程指标（确定性 · 只读 · 未判定 · 不进任何闸门）',
    `- 决策 ${m.decisions} · merged ${m.merged} · merge-failed ${m.mergeFailed} · gate 拒绝 ${m.gateRejected} · 人类拒绝 ${m.humanRejected} · 合并率 ${pct(m.mergedRate)}`,
    `- 测量 ${m.measuredRecords} 条 · 可观测编辑 ${m.editSignalRecords} 条 · 移动 ${m.movedRecords}（移动率 ${pct(m.movedRate)}）· ` +
      `净行均值 |Δ| ${fmt(m.meanAbsNetLines)} · 中位 ${fmt(m.medianAbsNetLines)} · 净行合计 ${fmt(m.netLinesSum, 0)} · ` +
      `条款效应 ${m.clauseEffectRecords} 条（均值行数 ${fmt(m.meanClauseLines)}）`,
    `- 级联跳过 ${m.cascadeSkips}（failed ${m.cascadeSkippedFailed} · unmeasured ${m.cascadeSkippedUnmeasured}）· ` +
      `方向尝试 ${m.directionAttempts} · improved ${m.directionImprovedAttempts} · attempts/improved ${fmt(m.attemptsPerImproved)} · ` +
      `诊断: ${DIAGNOSES.map((k) => `${k} ${m.diagnosis[k]}`).join(' / ')}`,
    '只读确定性过程读数：不改判定、不进任何闸门；空分母比率记未测得，不补 0。',
  ]
  return lines.join('\n')
}
