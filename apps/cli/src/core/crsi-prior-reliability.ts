/**
 * 先验可靠性三态 ρ：reliable / unreliable / insufficient（RSI-Anything 论文
 * arXiv:2610.13912 的可靠性三态 + 「误差估计只用当前模型版本预测」版本规则在
 * Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期；
 * 不自动注入提示词。
 *
 * 论文的版本规则：误差估计只统计**当前版本**的预测，旧版本预测只作分析；覆盖不足
 * （样本低于 minCov）判 `insufficient`（不触发适配，不是 reliable）。Mipham 的对应读法：
 *   - 逐 skill 把测量记录按仪器三元组（model / batteryDigest / judge）与**当前仪器**
 *     比较（两侧都已知的轴才比）：有轴不同 ⇒ stale（旧仪器，只作分析）；无可比轴 ⇒
 *     unknown；至少一轴可比且无不同 ⇒ fresh（当前仪器下的新鲜观测）；
 *   - n = fresh 记录数；误差 e = fresh 且带预测（`predictedDelta` / `predictionHit`）
 *     记录里未命中的占比（无预测记录 ⇒ e 未测得）；
 *   - n < minFresh ⇒ insufficient；e 未测得 ⇒ insufficient；e > maxError ⇒ unreliable；
 *     否则 reliable。
 * 阈值（minFresh=3、maxError=0.5）是本仓设定的启发式，不是论文原始数值。
 */
import type { ImprovementRecord } from './improvement-track'
import { evidenceInstrument, INSTRUMENT_AXES, type InstrumentTuple } from './crsi-instrument'

/** 新鲜观测数下限（低于此判 insufficient）。 */
export const PRIOR_MIN_FRESH_OBSERVATIONS = 3
/** 预测未命中率上限（严格大于此判 unreliable）。 */
export const PRIOR_UNRELIABLE_ERROR_RATE = 0.5

export type PriorReliabilityState = 'reliable' | 'unreliable' | 'insufficient'

export interface PriorReliabilitySkillReading {
  skillName: string
  state: PriorReliabilityState
  freshRecords: number
  staleRecords: number
  unknownRecords: number
  predictedRecords: number
  missedPredictions: number
  /** 未命中率：missed / predicted；无预测记录 ⇒ null（未测得）。 */
  errorRate: number | null
  reason: string
}

export interface PriorReliabilityReport {
  measured: boolean
  current: InstrumentTuple
  minFreshObservations: number
  maxErrorRate: number
  bySkill: PriorReliabilitySkillReading[]
  reason?: string
}

function freshnessOf(
  recorded: InstrumentTuple,
  current: InstrumentTuple,
): 'fresh' | 'stale' | 'unknown' {
  let comparable = 0
  for (const axis of INSTRUMENT_AXES) {
    const before = recorded[axis]
    const after = current[axis]
    if (before === undefined || after === undefined) continue
    comparable++
    if (before !== after) return 'stale'
  }
  return comparable > 0 ? 'fresh' : 'unknown'
}

export function computePriorReliability(input: {
  records: ImprovementRecord[]
  current: InstrumentTuple
  minFresh?: number
  maxErrorRate?: number
}): PriorReliabilityReport {
  const minFresh = input.minFresh ?? PRIOR_MIN_FRESH_OBSERVATIONS
  const maxErrorRate = input.maxErrorRate ?? PRIOR_UNRELIABLE_ERROR_RATE
  const byId = new Map<string, ImprovementRecord>()
  for (const r of input.records) byId.set(r.id, r)

  const skillAcc = new Map<
    string,
    { fresh: number; stale: number; unknown: number; predicted: number; missed: number }
  >()
  for (const r of byId.values()) {
    const skillName = (r.skillName ?? '').trim() || '（未标 skill）'
    let acc = skillAcc.get(skillName)
    if (!acc) {
      acc = { fresh: 0, stale: 0, unknown: 0, predicted: 0, missed: 0 }
      skillAcc.set(skillName, acc)
    }
    const freshness = freshnessOf(evidenceInstrument(r), input.current)
    if (freshness === 'fresh') {
      acc.fresh++
      if (typeof r.predictedDelta === 'number' && Number.isFinite(r.predictedDelta)) {
        acc.predicted++
        if (r.predictionHit !== true) acc.missed++
      }
    } else if (freshness === 'stale') {
      acc.stale++
    } else {
      acc.unknown++
    }
  }

  const bySkill: PriorReliabilitySkillReading[] = [...skillAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([skillName, acc]) => {
      const errorRate = acc.predicted > 0 ? acc.missed / acc.predicted : null
      let state: PriorReliabilityState
      let reason: string
      if (acc.fresh < minFresh) {
        state = 'insufficient'
        reason = `新鲜观测 ${acc.fresh} < ${minFresh}（覆盖不足 ⇒ 不判 reliable）`
      } else if (errorRate === null) {
        state = 'insufficient'
        reason = '有新鲜观测但无预测读数（errorRate 未测得）'
      } else if (errorRate > maxErrorRate) {
        state = 'unreliable'
        reason = `预测未命中率 ${(errorRate * 100).toFixed(0)}% > ${(maxErrorRate * 100).toFixed(0)}%`
      } else {
        state = 'reliable'
        reason = `新鲜观测 ${acc.fresh} · 预测未命中率 ${(errorRate * 100).toFixed(0)}% ≤ ${(maxErrorRate * 100).toFixed(0)}%`
      }
      return {
        skillName,
        state,
        freshRecords: acc.fresh,
        staleRecords: acc.stale,
        unknownRecords: acc.unknown,
        predictedRecords: acc.predicted,
        missedPredictions: acc.missed,
        errorRate,
        reason,
      }
    })

  const measured = bySkill.length > 0
  return {
    measured,
    current: input.current,
    minFreshObservations: minFresh,
    maxErrorRate,
    bySkill,
    ...(measured ? {} : { reason: '暂无测量记录（未测得 ≠ 0）' }),
  }
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${(x * 100).toFixed(0)}%`
}

export function renderPriorReliabilityReport(report: PriorReliabilityReport): string {
  const lines: string[] = ['', '### 先验可靠性三态 ρ（RSI-Anything，只读 · 不进提示词/闸门）']
  lines.push(
    `说明: 只用与当前仪器（model/batteryDigest/judge 三轴，两侧都已知才比）一致的**新鲜**观测；旧仪器观测只作分析（stale）。n < ${report.minFreshObservations} 或无预测读数 ⇒ insufficient（不判 reliable）；预测未命中率 > ${(report.maxErrorRate * 100).toFixed(0)}% ⇒ unreliable；否则 reliable。阈值是本仓启发式、不是论文原始数值；只读，不注入提示词，不改判定、不进闸门。`,
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  for (const s of report.bySkill) {
    lines.push(
      `- ${s.skillName}: ${s.state} · 新鲜 ${s.freshRecords} / 旧仪器 ${s.staleRecords} / 未知 ${s.unknownRecords} · 带预测 ${s.predictedRecords} 未命中 ${s.missedPredictions}（errorRate ${pct(s.errorRate)}）— ${s.reason}`,
    )
  }
  return lines.join('\n')
}
