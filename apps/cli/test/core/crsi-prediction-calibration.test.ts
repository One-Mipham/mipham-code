import { describe, it, expect } from 'vitest'
import {
  computePredictionCalibration,
  renderPredictionCalibrationReport,
} from '../../src/core/crsi-prediction-calibration'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['crsi-lessons.md'],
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

describe('crsi-prediction-calibration', () => {
  it('无预测记录 ⇒ measured=false 且渲染未测得', () => {
    const report = computePredictionCalibration([record({ predictedDelta: undefined })])
    expect(report.measured).toBe(false)
    expect(report.brier).toBeNull()
    expect(report.mae).toBeNull()
    expect(renderPredictionCalibrationReport(report)).toContain('未测得')
  })

  it('Brier / MAE / bias / 命中率 从预测与实际成对计算', () => {
    const report = computePredictionCalibration([
      record({
        id: 'a',
        predictedDelta: 10,
        deltaMean: 20,
        verdict: 'improved',
        predictionHit: true,
      }),
      record({
        id: 'b',
        predictedDelta: 10,
        deltaMean: -5,
        verdict: 'regressed',
        predictionHit: false,
      }),
    ])
    expect(report.measured).toBe(true)
    expect(report.predictedRecords).toBe(2)
    expect(report.pairedRecords).toBe(2)
    expect(report.brier).toBeCloseTo(0.5, 10)
    expect(report.mae).toBeCloseTo(12.5, 10)
    expect(report.bias).toBeCloseTo(-2.5, 10)
    expect(report.hitJudged).toBe(2)
    expect(report.hitRate).toBeCloseTo(0.5, 10)
    const mid = report.buckets.find((b) => b.label === '(0,20)')!
    expect(mid.n).toBe(2)
    expect(mid.meanPredicted).toBeCloseTo(10, 10)
    expect(mid.meanActual).toBeCloseTo(7.5, 10)
    expect(mid.improvedRate).toBeCloseTo(0.5, 10)
    expect(mid.brier).toBeCloseTo(0.5, 10)
  })

  it('按预测幅度分桶：≤0 / (0,20) / ≥20', () => {
    const report = computePredictionCalibration([
      record({ id: 'a', predictedDelta: 0, deltaMean: 1, verdict: 'inconclusive' }),
      record({ id: 'b', predictedDelta: 5, deltaMean: 10, verdict: 'improved' }),
      record({ id: 'c', predictedDelta: 20, deltaMean: 18, verdict: 'improved' }),
    ])
    expect(report.buckets.map((b) => b.label)).toEqual(['≤0', '(0,20)', '≥20'])
    expect(report.buckets.map((b) => b.n)).toEqual([1, 1, 1])
    expect(report.buckets[0]!.brier).toBeCloseTo(0, 10) // p=0, y=0
    expect(report.buckets[2]!.brier).toBeCloseTo(0, 10) // p=1, y=1
  })

  it('同 id 后写覆盖；deltaMean 非有限数不进入可计分母', () => {
    const report = computePredictionCalibration([
      record({ id: 'a', predictedDelta: 5, deltaMean: 5, verdict: 'improved' }),
      record({ id: 'a', predictedDelta: 30, deltaMean: 30, verdict: 'improved' }),
      record({ id: 'b', predictedDelta: 5, deltaMean: Number.NaN, verdict: 'improved' }),
    ])
    expect(report.predictedRecords).toBe(2)
    expect(report.pairedRecords).toBe(1)
    expect(report.mae).toBeCloseTo(0, 10)
    const high = report.buckets.find((b) => b.label === '≥20')!
    expect(high.n).toBe(1)
  })

  it('渲染含标题、读数和只读声明', () => {
    const report = computePredictionCalibration([
      record({ predictedDelta: 10, deltaMean: 20, verdict: 'improved', predictionHit: true }),
    ])
    const text = renderPredictionCalibrationReport(report)
    expect(text).toContain('预测校准')
    expect(text).toContain('Brier')
    expect(text).toContain('不进闸门')
  })
})
