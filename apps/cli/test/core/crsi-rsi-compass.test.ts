import { describe, it, expect } from 'vitest'
import {
  RSI_SCORE_MAX,
  computeRsiCompassProjection,
  renderRsiCompassReport,
} from '../../src/core/crsi-rsi-compass'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

describe('crsi-rsi-compass', () => {
  it('Tier 0 基线 + Tier 1 ΔSI / headroom-normalized 由两臂测量投影', () => {
    const report = computeRsiCompassProjection([
      record(),
      record({
        id: 'r2',
        baselineScores: [60, 60],
        postScores: [60, 60],
        deltaMean: 0,
        verdict: 'inconclusive',
      }),
    ])
    expect(RSI_SCORE_MAX).toBe(100)
    expect(report.tier0.measured).toBe(true)
    expect(report.tier0.baselineScore).toBeCloseTo(55, 6)
    expect(report.tier0.records).toBe(2)
    expect(report.tier1.measured).toBe(true)
    expect(report.tier1.baselineScore).toBeCloseTo(55, 6)
    expect(report.tier1.evolvedScore).toBeCloseTo(65, 6)
    expect(report.tier1.deltaSi).toBeCloseTo(10, 6)
    expect(report.tier1.deltaSiNormalized).toBeCloseTo(10 / 45, 6)
    expect(report.tier1.improvedRecords).toBe(1)
    expect(report.tier1.measuredRecords).toBe(2)
    expect(report.tier1.resolutionNote).toMatch(/投影|近似/)
  })

  it('空读数：Tier 0/1 为未测得（null），不是 0', () => {
    const report = computeRsiCompassProjection([])
    expect(report.tier0.measured).toBe(false)
    expect(report.tier0.baselineScore).toBeNull()
    expect(report.tier0.records).toBe(0)
    expect(report.tier1.measured).toBe(false)
    expect(report.tier1.deltaSi).toBeNull()
    expect(report.tier1.deltaSiNormalized).toBeNull()
    expect(report.tier1.measuredRecords).toBe(0)
    expect(report.tier1.reason).toMatch(/未测得/)
  })

  it('记录只有单臂或空数组时不计入两臂投影', () => {
    const report = computeRsiCompassProjection([
      record({ id: 'r1', baselineScores: [], postScores: [70] }),
      record({ id: 'r2', baselineScores: [60], postScores: [] }),
    ])
    expect(report.tier0.measured).toBe(false)
    expect(report.tier1.measured).toBe(false)
    expect(report.tier1.measuredRecords).toBe(0)
  })

  it('基线触顶 100 时 headroom-normalized 未测得（不是 0）', () => {
    const report = computeRsiCompassProjection([
      record({ baselineScores: [100, 100], postScores: [100, 100], verdict: 'inconclusive' }),
    ])
    expect(report.tier1.deltaSi).toBe(0)
    expect(report.tier1.deltaSiNormalized).toBeNull()
  })

  it('Tier 2 ΔRSI 仍未测得：四臂分数 / Δ1 / Δ0 / ΔRSI / 单调进展全为 null', () => {
    const report = computeRsiCompassProjection([record()])
    expect(report.tier2.measured).toBe(false)
    expect(report.tier2.r0).toBeNull()
    expect(report.tier2.r1).toBeNull()
    expect(report.tier2.r2Control).toBeNull()
    expect(report.tier2.r2Treatment).toBeNull()
    expect(report.tier2.delta1).toBeNull()
    expect(report.tier2.delta0).toBeNull()
    expect(report.tier2.deltaRsi).toBeNull()
    expect(report.tier2.deltaRsiNormalized).toBeNull()
    expect(report.tier2.monotonic).toBeNull()
    expect(report.tier2.missingRequirements.length).toBeGreaterThan(0)
    expect(report.tier2.reason).toMatch(/DiD|留出/)
  })

  it('渲染：三层投影都出现，注明只读/未判定/不进闸门，Tier 2 明说未测得', () => {
    const out = renderRsiCompassReport(computeRsiCompassProjection([record()]))
    expect(out).toContain('RSI-Compass 投影')
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('不进闸门')
    expect(out).toContain('Tier 0')
    expect(out).toContain('P(R0)')
    expect(out).toContain('Tier 1')
    expect(out).toContain('ΔSI')
    expect(out).toContain('headroom')
    expect(out).toContain('Tier 2')
    expect(out).toContain('ΔRSI')
    expect(out).toContain('未测得')
    expect(out).toContain('DiD')
    expect(out).toContain('≠ 0')
  })

  it('空台账渲染仍明说 Tier 0/1 未测得而不是打印 0', () => {
    const out = renderRsiCompassReport(computeRsiCompassProjection([]))
    expect(out).toContain('Tier 0 研究能力 P(R0): 未测得')
    expect(out).toContain('Tier 1 自改进 ΔSI: 未测得')
  })

  it('传入同源 Tier 2 DiD 时按该读数投影四臂分数 / ΔRSI / 单调进展', () => {
    const did = {
      measured: true,
      protocolValid: true,
      protocolProblems: [],
      r0: 50,
      r1: 60,
      r2Control: 55,
      r2Treatment: 70,
      delta1: 10,
      delta0: 5,
      deltaRsi: 5,
      delta1Normalized: 0.25,
      delta0Normalized: 0.1,
      deltaRsiNormalized: 0.15,
      monotonic: true,
    }
    const report = computeRsiCompassProjection([record()], { did })
    expect(report.tier2.measured).toBe(true)
    expect(report.tier2.r0).toBe(50)
    expect(report.tier2.r2Treatment).toBe(70)
    expect(report.tier2.deltaRsi).toBe(5)
    expect(report.tier2.deltaRsiNormalized).toBe(0.15)
    expect(report.tier2.monotonic).toBe(true)
    const out = renderRsiCompassReport(report)
    expect(out).toContain('+5.00')
    expect(out).toContain('单调进展 P(R2(1)) > P(R1) > P(R0): 是')
    expect(out).toContain('来自 Tier 2 实验台账')
  })

  it('Tier 2 协议不完整时保持未测得并列协议问题', () => {
    const did = {
      measured: false,
      protocolValid: false,
      protocolProblems: ['独立留出评估集 T_eval 未确认（heldOutEval=false）'],
      r0: null,
      r1: null,
      r2Control: null,
      r2Treatment: null,
      delta1: null,
      delta0: null,
      deltaRsi: null,
      delta1Normalized: null,
      delta0Normalized: null,
      deltaRsiNormalized: null,
      monotonic: null,
      reason: 'Tier 2 DiD 协议不完整，ΔRSI 未测得（不是 0）',
    }
    const report = computeRsiCompassProjection([record()], { did })
    expect(report.tier2.measured).toBe(false)
    expect(report.tier2.deltaRsi).toBeNull()
    expect(report.tier2.missingRequirements).toEqual(did.protocolProblems)
    expect(renderRsiCompassReport(report)).toContain('T_eval')
  })

  it('σ 稳定化：逐记录组内样本标准差按 skill 与总体汇总；比值在 base=0 时为 null', () => {
    const report = computeRsiCompassProjection([
      // σ_base = √200 ≈ 14.142，σ_post = √200 ≈ 14.142 ⇒ ratio 1
      record({ id: 'r1', baselineScores: [40, 60], postScores: [60, 80] }),
      // σ_base = √50 ≈ 7.071，σ_post = 0 ⇒ 均值 base=(14.142+7.071)/2≈10.607, post≈7.071
      record({ id: 'r2', baselineScores: [45, 55], postScores: [70, 70] }),
    ])
    expect(report.stability.measured).toBe(true)
    expect(report.stability.records).toBe(2)
    expect(report.stability.sigmaBase).toBeCloseTo((Math.sqrt(200) + Math.sqrt(50)) / 2, 6)
    expect(report.stability.sigmaPost).toBeCloseTo(Math.sqrt(200) / 2, 6)
    expect(report.stability.sigmaRatio).toBeCloseTo(
      Math.sqrt(200) / 2 / ((Math.sqrt(200) + Math.sqrt(50)) / 2),
      6,
    )
    expect(report.stability.bySkill).toHaveLength(1)
    const out = renderRsiCompassReport(report)
    expect(out).toContain('评估噪声稳定化 σ')

    const flat = computeRsiCompassProjection([
      record({ id: 'r1', baselineScores: [50, 50], postScores: [70, 70] }),
    ])
    expect(flat.stability.measured).toBe(true)
    expect(flat.stability.sigmaBase).toBe(0)
    expect(flat.stability.sigmaRatio).toBeNull()

    const noRepeats = computeRsiCompassProjection([
      record({ id: 'r1', baselineScores: [50], postScores: [70] }),
    ])
    expect(noRepeats.stability.measured).toBe(false)
    expect(noRepeats.stability.sigmaBase).toBeNull()
    expect(renderRsiCompassReport(noRepeats)).toContain('评估噪声稳定化 σ: 未测得')
  })
})
