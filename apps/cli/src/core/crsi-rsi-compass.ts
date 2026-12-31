/**
 * RSI-Compass（2612.18769）三层能力投影 + 评估噪声稳定化 —— 只读、未判定、
 * 不进任何 verdict / 闸门 / 试用期。
 *
 *   - Tier 0 研究能力 P(R0)：未进化快照的基线分数（从两臂测量的 baselineScores 投影）；
 *   - Tier 1 自改进 ΔSI = P(R1) − P(R0)：进化后的两臂增益（同时给 headroom-normalized
 *     增益 Δ/(Pmax−P(R0))；基线触顶时归一化读数为未测得，不是 0）；
 *   - Tier 2 递归能力 ΔRSI = Δ1 − Δ0：需要匹配预算的两分支 DiD 协议（R0→R2(0) 与
 *     R1→R2(1)）加独立留出集 T_eval。传入 `tier2.did`（与 `/crsi stats` 的 Tier 2
 *     协议段同源的实验台账读数）时按该读数投影四臂分数 / Δ1 / Δ0 / ΔRSI / 单调进展；
 *     不传或协议不完整 ⇒ 全部显式未测得（null），不把单步 ΔSI 冒充 ΔRSI。
 *   - 稳定化读数（论文发现：演化后评估离散度 σ 收窄）：逐记录算两臂组内样本标准差
 *     （≥2 次重复才有定义）→ 逐 skill 与总体报 σ_base → σ_post 与比值；缺重复采样
 *     记未测得（null），不补 0。
 *
 * P(R0) / P(R1) 是跨记录等权平均的台账投影，不是同一冻结快照的配对复测。
 */
import type { ImprovementRecord } from './improvement-track'
import type { Tier2DiDResult } from './crsi-tier2-protocol'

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
  measured: boolean
  r0: number | null
  r1: number | null
  r2Control: number | null
  r2Treatment: number | null
  delta1: number | null
  delta0: number | null
  deltaRsi: number | null
  deltaRsiNormalized: number | null
  monotonic: boolean | null
  missingRequirements: string[]
  reason: string
}

export interface RsiCompassTier2Input {
  /** 与 `/crsi stats` 的 Tier 2 协议段同源的 DiD 结果。 */
  did: Tier2DiDResult
}

export interface RsiStabilitySkillReading {
  skillName: string
  /** 有 ≥1 臂含 ≥2 次重复采样的记录数。 */
  records: number
  sigmaBase: number | null
  sigmaPost: number | null
  /** σ_post / σ_base（base ≤ 0 或缺失 ⇒ null）。 */
  sigmaRatio: number | null
}

export interface RsiStabilityProjection {
  measured: boolean
  /** 进入读数的记录数（至少一臂有 ≥2 次重复采样）。 */
  records: number
  sigmaBase: number | null
  sigmaPost: number | null
  sigmaRatio: number | null
  bySkill: RsiStabilitySkillReading[]
  reason?: string
}

export interface RsiCompassReport {
  tier0: RsiTier0Projection
  tier1: RsiTier1Projection
  tier2: RsiTier2Projection
  stability: RsiStabilityProjection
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

function sampleSd(scores: number[]): number | null {
  if (!Array.isArray(scores) || scores.length < 2) return null
  if (!scores.every((s) => Number.isFinite(s))) return null
  const m = scores.reduce((a, b) => a + b, 0) / scores.length
  let ss = 0
  for (const s of scores) ss += (s - m) ** 2
  return Math.sqrt(ss / (scores.length - 1))
}

function projectStability(records: ImprovementRecord[]): RsiStabilityProjection {
  const bySkillAcc = new Map<string, { records: number; base: number[]; post: number[] }>()
  const allBase: number[] = []
  const allPost: number[] = []
  let counted = 0
  for (const r of records) {
    const sdBase = sampleSd(r.baselineScores)
    const sdPost = sampleSd(r.postScores)
    if (sdBase === null && sdPost === null) continue
    counted++
    const skill = (r.skillName ?? '').trim() || '（未标 skill）'
    let acc = bySkillAcc.get(skill)
    if (!acc) {
      acc = { records: 0, base: [], post: [] }
      bySkillAcc.set(skill, acc)
    }
    acc.records++
    if (sdBase !== null) {
      acc.base.push(sdBase)
      allBase.push(sdBase)
    }
    if (sdPost !== null) {
      acc.post.push(sdPost)
      allPost.push(sdPost)
    }
  }
  const ratioOf = (base: number | null, post: number | null): number | null =>
    base !== null && post !== null && base > 0 ? post / base : null
  const bySkill: RsiStabilitySkillReading[] = [...bySkillAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([skillName, acc]) => {
      const sigmaBase = mean(acc.base)
      const sigmaPost = mean(acc.post)
      return {
        skillName,
        records: acc.records,
        sigmaBase,
        sigmaPost,
        sigmaRatio: ratioOf(sigmaBase, sigmaPost),
      }
    })
  const sigmaBase = mean(allBase)
  const sigmaPost = mean(allPost)
  const measured = counted > 0 && (sigmaBase !== null || sigmaPost !== null)
  return {
    measured,
    records: counted,
    sigmaBase,
    sigmaPost,
    sigmaRatio: ratioOf(sigmaBase, sigmaPost),
    bySkill,
    ...(measured ? {} : { reason: '暂无含 ≥2 次重复采样的两臂记录（σ 未测得）' }),
  }
}

function projectTier2(tier2?: RsiCompassTier2Input): RsiTier2Projection {
  if (!tier2) {
    return {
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
  }
  const did = tier2.did
  if (!did.measured || !did.protocolValid) {
    return {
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
      missingRequirements: did.protocolProblems.length > 0 ? did.protocolProblems : TIER2_MISSING,
      reason:
        did.reason ??
        'Tier 2 DiD 协议不完整（缺匹配预算 / 独立留出集 / 四臂分数），ΔRSI 未测得（不是 0）。',
    }
  }
  return {
    measured: true,
    r0: did.r0,
    r1: did.r1,
    r2Control: did.r2Control,
    r2Treatment: did.r2Treatment,
    delta1: did.delta1,
    delta0: did.delta0,
    deltaRsi: did.deltaRsi,
    deltaRsiNormalized: did.deltaRsiNormalized,
    monotonic: did.monotonic,
    missingRequirements: [],
    reason: '来自 Tier 2 实验台账（与 Tier 2 协议段同源）；只读投影，不是本段自算。',
  }
}

export function computeRsiCompassProjection(
  records: ImprovementRecord[],
  tier2?: RsiCompassTier2Input,
): RsiCompassReport {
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
  return {
    tier0,
    tier1,
    tier2: projectTier2(tier2),
    stability: projectStability(records),
  }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function signed(value: number | null, digits = 2): string {
  if (value === null) return '未测得'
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
  const t2 = report.tier2
  if (!t2.measured || t2.deltaRsi === null) {
    lines.push(
      `- Tier 2 递归 ΔRSI: 未测得 —— ${t2.reason} 缺失：${t2.missingRequirements.join('；')}。`,
    )
    lines.push('- 单调进展 P(R2(1)) > P(R1) > P(R0): 未测得（尚无两轮冻结快照读数）')
  } else {
    lines.push(
      `- Tier 2 递归 ΔRSI = Δ1 − Δ0: ${signed(t2.deltaRsi)}` +
        `（R0=${fmt(t2.r0)} → R1=${fmt(t2.r1)} → R2(0)=${fmt(t2.r2Control)} / R2(1)=${fmt(t2.r2Treatment)}；` +
        `Δ1=${signed(t2.delta1)} · Δ0=${signed(t2.delta0)}；` +
        `normalized ${t2.deltaRsiNormalized === null ? '未测得' : signed(t2.deltaRsiNormalized, 3)}）`,
    )
    lines.push(
      `- 单调进展 P(R2(1)) > P(R1) > P(R0): ${t2.monotonic === null ? '未测得' : t2.monotonic ? '是' : '否'}（来自 Tier 2 实验台账）`,
    )
  }
  const st = report.stability
  if (!st.measured) {
    lines.push(`- 评估噪声稳定化 σ: 未测得（${st.reason ?? '无重复采样记录'}）`)
  } else {
    lines.push(
      `- 评估噪声稳定化 σ（RSI-Compass：演化后离散度收窄）: baseline σ=${fmt(st.sigmaBase)} → post σ=${fmt(st.sigmaPost)}` +
        `（ratio=${st.sigmaRatio === null ? '未测得' : st.sigmaRatio.toFixed(2)}，${st.records} 条含重复采样的记录）`,
    )
    for (const s of st.bySkill) {
      lines.push(
        `  - ${s.skillName}（${s.records} 条）: σ_base=${fmt(s.sigmaBase)} → σ_post=${fmt(s.sigmaPost)} · ratio=${s.sigmaRatio === null ? '未测得' : s.sigmaRatio.toFixed(2)}`,
      )
    }
  }
  lines.push(`- ${t1.resolutionNote}`)
  lines.push(
    '- 纪律：只读投影，不改 verdict / 闸门 / 试用期；Tier 2 未测得 ≠ 0，单步 ΔSI 不冒充 ΔRSI。',
  )
  return lines.join('\n')
}
