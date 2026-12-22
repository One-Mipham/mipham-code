/**
 * RSI-Compass（2612.18769）三层能力投影 —— 只读、未判定、不进任何 verdict /
 * 闸门 / 试用期。
 *
 *   - Tier 0 研究能力 P(R0)：未进化快照的基线分数（从两臂测量的 baselineScores 投影）；
 *   - Tier 1 自改进 ΔSI = P(R1) − P(R0)：进化后的两臂增益（同时给 headroom-normalized
 *     增益 Δ/(Pmax−P(R0))；基线触顶时归一化读数为未测得，不是 0）；
 *   - Tier 2 递归能力 ΔRSI = Δ1 − Δ0：需要匹配预算的两分支 DiD 协议（R0→R2(0) 与
 *     R1→R2(1)）加独立留出集 T_eval；当前台账没有这套仪器 ⇒ 四臂分数 / Δ1 / Δ0 /
 *     ΔRSI / 单调进展一律显式未测得（null），不把单步 ΔSI 冒充 ΔRSI。
 *
 * P(R0) / P(R1) 是跨记录等权平均的台账投影，不是同一冻结快照的配对复测。
 */
import type { ImprovementRecord } from './improvement-track'

export const RSI_SCORE_MAX = 100

export interface RsiTier0Projection {
  measured: boolean
  baselineScore: number | null
  records: number
}

export interface RsiTier1Projection {
  measured: boolean
  baselineScore: number | null
  evolvedScore: number | null
  deltaSi: number | null
  deltaSiNormalized: number | null
  improvedRecords: number
  measuredRecords: number
  resolutionNote: string
  reason?: string
}

export interface RsiTier2Projection {
  measured: false
  r0: null
  r1: null
  r2Control: null
  r2Treatment: null
  delta1: null
  delta0: null
  deltaRsi: null
  deltaRsiNormalized: null
  monotonic: null
  missingRequirements: string[]
  reason: string
}

export interface RsiCompassReport {
  tier0: RsiTier0Projection
  tier1: RsiTier1Projection
  tier2: RsiTier2Projection
}

const RESOLUTION_NOTE =
  '投影口径：每条记录的两臂各自取均值、再跨记录等权平均；不是同一冻结快照的配对复测，属台账近似（只读）。'

const TIER2_MISSING = [
  '两分支受控协议：匹配预算下 R0→R2(0) 与 R1→R2(1) 四快照',
  '与进化任务池正交的独立留出集 T_eval（不进选择/裁定）',
  '冻结检查点与单调进展读数 P(R2(1)) > P(R1) > P(R0)',
]

function armMean(scores: number[]): number | null {
  if (scores.length === 0 || !scores.every((s) => Number.isFinite(s))) return null
  return scores.reduce((a, b) => a + b, 0) / scores.length
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

export function computeRsiCompassProjection(records: ImprovementRecord[]): RsiCompassReport {
  const eligible = records
    .map((r) => ({ record: r, base: armMean(r.baselineScores), post: armMean(r.postScores) }))
    .filter(
      (x): x is { record: ImprovementRecord; base: number; post: number } =>
        x.base !== null && x.post !== null,
    )

  const baselineScore = mean(eligible.map((x) => x.base))
  const evolvedScore = mean(eligible.map((x) => x.post))
  const measured = eligible.length > 0 && baselineScore !== null && evolvedScore !== null
  const deltaSi = measured ? evolvedScore - baselineScore : null
  const headroom = measured ? RSI_SCORE_MAX - baselineScore : null
  const deltaSiNormalized =
    deltaSi !== null && headroom !== null && headroom > 0 ? deltaSi / headroom : null

  const tier0: RsiTier0Projection = {
    measured,
    baselineScore,
    records: eligible.length,
  }
  const tier1: RsiTier1Projection = {
    measured,
    baselineScore,
    evolvedScore,
    deltaSi,
    deltaSiNormalized,
    improvedRecords: eligible.filter((x) => x.record.verdict === 'improved').length,
    measuredRecords: eligible.length,
    resolutionNote: RESOLUTION_NOTE,
    ...(measured
      ? {}
      : {
          reason: '暂无同时含 baselineScores 与 postScores 的有效两臂测量记录（Tier 1 未测得）',
        }),
  }
  const tier2: RsiTier2Projection = {
    measured: false,
    r0: null,
    r1: null,
    r2Control: null,
    r2Treatment: null,
    delta1: null,
    delta0: null,
    deltaRsi: null,
    deltaRsiNormalized: null,
    monotonic: null,
    missingRequirements: TIER2_MISSING,
    reason:
      '当前台账只有单步两臂测量，没有匹配预算的两分支 DiD 协议与独立留出集 T_eval；Tier 2 ΔRSI 未测得（不是 0）。',
  }
  return { tier0, tier1, tier2 }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function signed(value: number, digits = 2): string {
  return value > 0 ? `+${value.toFixed(digits)}` : value.toFixed(digits)
}

export function renderRsiCompassReport(report: RsiCompassReport): string {
  const lines: string[] = []
  lines.push('### RSI-Compass 投影（只读 · 未判定 · 不进闸门）')
  const t0 = report.tier0
  if (!t0.measured || t0.baselineScore === null) {
    lines.push('- Tier 0 研究能力 P(R0): 未测得（无有效两臂基线读数）')
  } else {
    lines.push(`- Tier 0 研究能力 P(R0): ${fmt(t0.baselineScore)}（${t0.records} 条两臂测量投影）`)
  }
  const t1 = report.tier1
  if (!t1.measured || t1.deltaSi === null) {
    lines.push(`- Tier 1 自改进 ΔSI: 未测得（${t1.reason ?? '无有效两臂读数'}）`)
  } else {
    lines.push(
      `- Tier 1 自改进 ΔSI = P(R1) − P(R0): ${signed(t1.deltaSi)}` +
        `（P(R0)=${fmt(t1.baselineScore)} → P(R1)=${fmt(t1.evolvedScore)}；` +
        `headroom-normalized ${t1.deltaSiNormalized === null ? '未测得' : signed(t1.deltaSiNormalized, 3)}；` +
        `improved ${t1.improvedRecords}/${t1.measuredRecords}）`,
    )
  }
  lines.push(
    `- Tier 2 递归 ΔRSI: 未测得 —— ${report.tier2.reason} 缺失：${report.tier2.missingRequirements.join('；')}。`,
  )
  lines.push('- 单调进展 P(R2(1)) > P(R1) > P(R0): 未测得（尚无两轮冻结快照读数）')
  lines.push(`- ${t1.resolutionNote}`)
  lines.push(
    '- 纪律：只读投影，不改 verdict / 闸门 / 试用期；Tier 2 未测得 ≠ 0，单步 ΔSI 不冒充 ΔRSI。',
  )
  return lines.join('\n')
}
