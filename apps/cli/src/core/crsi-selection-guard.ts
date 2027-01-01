/**
 * 多维选择护栏回放（Reelvolve arXiv:2612.45391 §3.4 Eq.4–5 / 设计原则 4 的只读落点）——
 * measure-only，永不进任何 verdict / 闸门 / 试用期，不写任何台账。
 *
 * 论文的跨任务选择准则（Eq.5）：候选接受当且仅当
 *   ① 综合分 D(C) > D(F)；
 *   ② 任一维度下滑不超过 ε_d（论文取 3 分）；
 *   ③ 严重失败题数不增（V(C,F)=1）。
 * 另保留每个维度最多一个「维度冠军」程序作为后续备选父本（非现任也可）。
 * Mipham 的对应读法：逐条记录用确定性数据回放这套护栏 ——
 *   - pass：taskEvidence 两臂通过率差均值（百分点，只计两臂都量到的题）；
 *   - duration / tokens：baselineDurations/postDurations 与 tokens 的均值相对变化（%）；
 *   - severe-failure：brokenTasks 数（基线过、改动后全败的题）；字段缺席 = 未测得。
 * 阈值 ε：通过率跌超 3pp / 耗时或 token 涨超 3% / 弄坏题数 > 0（论文取 3 分与计数不增）。
 * 分类：
 *   - passes：verdict=improved 且全部可测维度未越界；
 *   - masked：verdict=improved 但至少一个可测维度越界（整体增益掩盖单维下滑）；
 *   - not-improved：verdict 非 improved（只读记录，不做护栏判定）；
 *   - unmeasured：没有任何可测维度（缺席不补 0）。
 * 维度冠军：pass 最大 Δpp / duration 最小 Δ% / tokens 最小 Δ% / severe-failure 最少
 * 弄坏题，各至多一条。只读回放，不改 verdict、不进闸门。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import type { TaskEvidence } from './task-performance'

export const SELECTION_PASS_EPSILON_PP = 3
export const SELECTION_COST_EPSILON_PCT = 3
export const SELECTION_SEVERE_FAILURE_BOUND = 0
export const SELECTION_GUARD_MAX_LISTED = 10

export type SelectionDimension = 'pass' | 'duration' | 'tokens' | 'severe-failure'
export const SELECTION_DIMENSIONS: readonly SelectionDimension[] = [
  'pass',
  'duration',
  'tokens',
  'severe-failure',
]

export type SelectionGuardStatus = 'passes' | 'masked' | 'not-improved' | 'unmeasured'

export interface SelectionDimensionReading {
  dimension: SelectionDimension
  delta: number
  unit: 'pp' | 'pct' | 'count'
  beyondEpsilon: boolean
}

export interface SelectionGuardRow {
  recordId: string
  skillName: string
  timestamp: string
  verdict: ImprovementVerdict
  deltaMean: number
  status: SelectionGuardStatus
  readings: SelectionDimensionReading[]
}

export interface DimensionChampion {
  dimension: SelectionDimension
  recordId: string
  skillName: string
  value: number
  unit: 'pp' | 'pct' | 'count'
}

export interface SelectionGuardReport {
  measured: boolean
  totalRecords: number
  /** 有任一可测维度的记录数。 */
  measurableRecords: number
  statusCounts: Record<SelectionGuardStatus, number>
  /** 整体 improved 但有维度越界的记录（至多列 10 条）。 */
  maskedRecords: SelectionGuardRow[]
  maskedTotal: number
  champions: DimensionChampion[]
  reason?: string
}

function meanPassDeltaPp(evidence?: TaskEvidence[]): number | null {
  if (!Array.isArray(evidence) || evidence.length === 0) return null
  let sum = 0
  let n = 0
  for (const t of evidence) {
    if (!t || !(t.baseSeen > 0) || !(t.postSeen > 0)) continue
    if (!Number.isFinite(t.basePass) || !Number.isFinite(t.postPass)) continue
    const base = Math.min(Math.max(t.basePass, 0), t.baseSeen)
    const post = Math.min(Math.max(t.postPass, 0), t.postSeen)
    sum += (post / t.postSeen - base / t.baseSeen) * 100
    n++
  }
  return n > 0 ? sum / n : null
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length
}

function relativeDeltaPct(base?: number[], post?: number[]): number | null {
  if (!Array.isArray(base) || !Array.isArray(post) || base.length === 0 || post.length === 0) {
    return null
  }
  if (!base.every(Number.isFinite) || !post.every(Number.isFinite)) return null
  const b = mean(base)
  const p = mean(post)
  if (!(b > 0) || !Number.isFinite(p)) return null
  return ((p - b) / b) * 100
}

function readingsFor(record: ImprovementRecord): SelectionDimensionReading[] {
  const readings: SelectionDimensionReading[] = []
  const pass = meanPassDeltaPp(record.taskEvidence)
  if (pass !== null) {
    readings.push({
      dimension: 'pass',
      delta: pass,
      unit: 'pp',
      beyondEpsilon: pass < -SELECTION_PASS_EPSILON_PP,
    })
  }
  const duration = relativeDeltaPct(record.baselineDurations, record.postDurations)
  if (duration !== null) {
    readings.push({
      dimension: 'duration',
      delta: duration,
      unit: 'pct',
      beyondEpsilon: duration > SELECTION_COST_EPSILON_PCT,
    })
  }
  const tokens = relativeDeltaPct(record.baselineTokens, record.postTokens)
  if (tokens !== null) {
    readings.push({
      dimension: 'tokens',
      delta: tokens,
      unit: 'pct',
      beyondEpsilon: tokens > SELECTION_COST_EPSILON_PCT,
    })
  }
  if (Array.isArray(record.brokenTasks)) {
    const count = record.brokenTasks.length
    readings.push({
      dimension: 'severe-failure',
      delta: count,
      unit: 'count',
      beyondEpsilon: count > SELECTION_SEVERE_FAILURE_BOUND,
    })
  }
  return readings
}

function statusFor(
  verdict: ImprovementVerdict,
  readings: SelectionDimensionReading[],
): SelectionGuardStatus {
  if (readings.length === 0) return 'unmeasured'
  if (verdict !== 'improved') return 'not-improved'
  return readings.some((r) => r.beyondEpsilon) ? 'masked' : 'passes'
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

/** 冠军方向：pass 越大越好，其余三个维度越小越好。 */
function isBetter(dimension: SelectionDimension, value: number, incumbent: number): boolean {
  return dimension === 'pass' ? value > incumbent : value < incumbent
}

export function computeSelectionGuard(records: ImprovementRecord[]): SelectionGuardReport {
  const rows = dedupeLatestById(records).sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
  )
  const statusCounts: Record<SelectionGuardStatus, number> = {
    passes: 0,
    masked: 0,
    'not-improved': 0,
    unmeasured: 0,
  }
  const challenged: SelectionGuardRow[] = []
  let measurableRecords = 0
  const best = new Map<
    SelectionDimension,
    { value: number; recordId: string; skillName: string; unit: 'pp' | 'pct' | 'count' }
  >()

  for (const r of rows) {
    const readings = readingsFor(r)
    const status = statusFor(r.verdict, readings)
    statusCounts[status]++
    if (readings.length > 0) measurableRecords++
    const row: SelectionGuardRow = {
      recordId: r.id,
      skillName: r.skillName,
      timestamp: r.timestamp,
      verdict: r.verdict,
      deltaMean: r.deltaMean,
      status,
      readings,
    }
    if (status === 'masked') challenged.push(row)

    for (const reading of readings) {
      const current = best.get(reading.dimension)
      if (!current || isBetter(reading.dimension, reading.delta, current.value)) {
        best.set(reading.dimension, {
          value: reading.delta,
          recordId: r.id,
          skillName: r.skillName,
          unit: reading.unit,
        })
      }
    }
  }

  challenged.sort(
    (a, b) => b.timestamp.localeCompare(a.timestamp) || b.recordId.localeCompare(a.recordId),
  )
  const champions: DimensionChampion[] = []
  for (const dimension of SELECTION_DIMENSIONS) {
    const b = best.get(dimension)
    if (b) {
      champions.push({
        dimension,
        recordId: b.recordId,
        skillName: b.skillName,
        value: b.value,
        unit: b.unit,
      })
    }
  }

  const measured = measurableRecords > 0
  return {
    measured,
    totalRecords: rows.length,
    measurableRecords,
    statusCounts,
    maskedRecords: challenged.slice(0, SELECTION_GUARD_MAX_LISTED),
    maskedTotal: challenged.length,
    champions,
    ...(measured
      ? {}
      : {
          reason:
            rows.length === 0
              ? '改进台账为空（未测得 ≠ 0）'
              : '记录均缺逐题/耗时/token/弄坏题维度（未测得 ≠ 0）',
        }),
  }
}

function fmtReading(r: SelectionDimensionReading): string {
  if (r.unit === 'count') return `${r.dimension} ${r.delta} 题`
  const sign = r.delta >= 0 ? '+' : ''
  return `${r.dimension} ${sign}${r.delta.toFixed(1)}${r.unit === 'pp' ? 'pp' : '%'}`
}

function fmtChampion(c: DimensionChampion): string {
  if (c.unit === 'count') return `${c.dimension} ${c.recordId}（${c.skillName}，${c.value} 题）`
  const sign = c.value >= 0 ? '+' : ''
  return `${c.dimension} ${c.recordId}（${c.skillName}，${sign}${c.value.toFixed(1)}${c.unit === 'pp' ? 'pp' : '%'}）`
}

export function renderSelectionGuardReport(report: SelectionGuardReport): string {
  const lines: string[] = [
    '### 多维选择护栏回放（Reelvolve 2612.45391 Eq.5，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    '说明: 回放 Eq.5 护栏 —— 综合 improved 之外，单维下滑不得超过 ε（通过率 3pp / 耗时·token 涨 3%）、严重失败（brokenTasks）不得新增；每维保留至多一条维度冠军作备选父本。只读回放，不改 verdict、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无可测维度'}`)
    return lines.join('\n')
  }
  const s = report.statusCounts
  lines.push(
    `- 可测记录 ${report.measurableRecords} / ${report.totalRecords} 条: passes ${s.passes} · masked ${s.masked} · not-improved ${s['not-improved']} · unmeasured ${s.unmeasured}`,
  )
  if (report.maskedTotal > 0) {
    lines.push(`- ⚠️ 整体 improved 但维度越界（整体增益掩盖单维下滑）: ${report.maskedTotal} 条`)
    for (const m of report.maskedRecords) {
      const beyond = m.readings
        .filter((r) => r.beyondEpsilon)
        .map(fmtReading)
        .join(' · ')
      lines.push(
        `  - ${m.timestamp.slice(0, 16).replace('T', ' ')} · skill「${m.skillName}」· ${m.recordId} · Δ ${m.deltaMean >= 0 ? '+' : ''}${m.deltaMean.toFixed(1)} — 越界: ${beyond}`,
      )
    }
    if (report.maskedTotal > report.maskedRecords.length) {
      lines.push(`  … 另有 ${report.maskedTotal - report.maskedRecords.length} 条未列出`)
    }
  } else {
    lines.push('- 无整体 improved 但维度越界的记录')
  }
  if (report.champions.length > 0) {
    lines.push(`- 维度冠军（至多一条/维）: ${report.champions.map(fmtChampion).join(' · ')}`)
  } else {
    lines.push('- 维度冠军: 未测得')
  }
  lines.push(
    '只读提示：护栏是回放不是门禁 —— 越界记录提示复核，不改判定；缺席一律未测得、不补 0；不进任何 verdict / 闸门 / 试用期。',
  )
  return lines.join('\n')
}
