import { describe, it, expect } from 'vitest'
import {
  PRIOR_MIN_FRESH_OBSERVATIONS,
  PRIOR_UNRELIABLE_ERROR_RATE,
  computePriorReliability,
  renderPriorReliabilityReport,
} from '../../src/core/crsi-prior-reliability'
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
    model: 'm1',
    batteryDigest: 'b1',
    judge: 'j4',
    ...over,
  }
}

const CURRENT = { model: 'm1', batteryDigest: 'b1', judge: 'j4' }

describe('crsi-prior-reliability', () => {
  it('常量阈值：minFresh=3、maxError=0.5', () => {
    expect(PRIOR_MIN_FRESH_OBSERVATIONS).toBe(3)
    expect(PRIOR_UNRELIABLE_ERROR_RATE).toBe(0.5)
  })

  it('新鲜观测 ≥3 且未命中率 ≤ 阈值 ⇒ reliable', () => {
    const report = computePriorReliability({
      records: [
        record({ id: 'r1', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r2', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r3', predictedDelta: 10, predictionHit: false }),
      ],
      current: CURRENT,
    })
    expect(report.bySkill[0]!.state).toBe('reliable')
    expect(report.bySkill[0]!.freshRecords).toBe(3)
    expect(report.bySkill[0]!.predictedRecords).toBe(3)
    expect(report.bySkill[0]!.missedPredictions).toBe(1)
    expect(report.bySkill[0]!.errorRate).toBeCloseTo(1 / 3, 6)
  })

  it('未命中率 > 阈值 ⇒ unreliable；新鲜观测不足 ⇒ insufficient；无预测 ⇒ insufficient', () => {
    const unreliable = computePriorReliability({
      records: [
        record({ id: 'r1', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r2', predictedDelta: 10, predictionHit: false }),
        record({ id: 'r3', predictedDelta: 10, predictionHit: false }),
      ],
      current: CURRENT,
    })
    expect(unreliable.bySkill[0]!.state).toBe('unreliable')

    const insufficient = computePriorReliability({
      records: [
        record({ id: 'r1', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r2', predictedDelta: 10, predictionHit: true }),
      ],
      current: CURRENT,
    })
    expect(insufficient.bySkill[0]!.state).toBe('insufficient')
    expect(insufficient.bySkill[0]!.reason).toMatch(/覆盖不足|新鲜观测 2/)

    const noPrediction = computePriorReliability({
      records: [record({ id: 'r1' }), record({ id: 'r2' }), record({ id: 'r3' })],
      current: CURRENT,
    })
    expect(noPrediction.bySkill[0]!.state).toBe('insufficient')
    expect(noPrediction.bySkill[0]!.errorRate).toBeNull()
  })

  it('旧仪器观测计 stale 不进入新鲜样本；无可比轴计 unknown', () => {
    const report = computePriorReliability({
      records: [
        record({ id: 'r1', judge: 'j3', predictedDelta: 10, predictionHit: false }),
        record({ id: 'r2', judge: 'j3', predictedDelta: 10, predictionHit: false }),
        record({ id: 'r3', model: undefined, batteryDigest: undefined, judge: undefined }),
        record({ id: 'r4', predictedDelta: 10, predictionHit: true }),
      ],
      current: CURRENT,
    })
    const tdd = report.bySkill[0]!
    expect(tdd.staleRecords).toBe(2)
    expect(tdd.freshRecords).toBe(1)
    expect(tdd.unknownRecords).toBe(1)
    expect(tdd.state).toBe('insufficient')
  })

  it('空记录 ⇒ measured=false；渲染含三态与只读声明', () => {
    const empty = computePriorReliability({ records: [], current: CURRENT })
    expect(empty.measured).toBe(false)
    expect(renderPriorReliabilityReport(empty)).toContain('未测得')

    const report = computePriorReliability({
      records: [
        record({ id: 'r1', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r2', predictedDelta: 10, predictionHit: true }),
        record({ id: 'r3', predictedDelta: 10, predictionHit: true }),
      ],
      current: CURRENT,
    })
    const text = renderPriorReliabilityReport(report)
    expect(text).toContain('先验可靠性三态')
    expect(text).toContain('tdd: reliable')
    expect(text).toContain('不进提示词')
    expect(text).toContain('不进闸门')
  })
})
