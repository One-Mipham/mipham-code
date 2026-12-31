import { describe, it, expect } from 'vitest'
import { computeStyleConfound, renderStyleConfoundReport } from '../../src/core/crsi-style-confound'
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

describe('crsi-style-confound', () => {
  it('无长度 / 耗时读数 ⇒ measured=false 且渲染未测得', () => {
    const report = computeStyleConfound([record()])
    expect(report.measured).toBe(false)
    expect(report.tokenRecords).toBe(0)
    expect(renderStyleConfoundReport(report)).toContain('未测得')
  })

  it('token 比值、improved vs 非 improved 均值、与 deltaMean 的相关', () => {
    const report = computeStyleConfound([
      record({
        id: 'a',
        baselineTokens: [100, 100],
        postTokens: [150, 150],
        deltaMean: 20,
        verdict: 'improved',
      }),
      record({
        id: 'b',
        baselineTokens: [100],
        postTokens: [50],
        deltaMean: -10,
        verdict: 'regressed',
      }),
      record({
        id: 'c',
        baselineTokens: [100],
        postTokens: [100],
        deltaMean: 0,
        verdict: 'inconclusive',
      }),
    ])
    expect(report.measured).toBe(true)
    expect(report.tokenRecords).toBe(3)
    expect(report.meanTokenRatio).toBeCloseTo(1, 10)
    expect(report.improvedMeanTokenRatio).toBeCloseTo(1.5, 10)
    expect(report.nonImprovedMeanTokenRatio).toBeCloseTo(0.75, 10)
    expect(report.tokenDeltaCorrelation).toBeCloseTo(1, 5)
    const rowA = report.rows.find((r) => r.recordId === 'a')!
    expect(rowA.tokenRatio).toBeCloseTo(1.5, 10)
    expect(rowA.tokenDelta).toBe(100)
  })

  it('只有耗时数组也可计：durationRecords 计数与 durationRatio；样本 <3 相关未测得', () => {
    const report = computeStyleConfound([
      record({ baselineDurations: [1000], postDurations: [2000] }),
      record({
        id: 'r2',
        baselineDurations: [1000, 1000],
        postDurations: [500, 500],
        deltaMean: -10,
        verdict: 'regressed',
      }),
    ])
    expect(report.measured).toBe(true)
    expect(report.durationRecords).toBe(2)
    expect(report.rows.find((r) => r.recordId === 'r1')!.durationRatio).toBeCloseTo(2, 10)
    expect(report.rows.find((r) => r.recordId === 'r2')!.durationRatio).toBeCloseTo(0.5, 10)
    expect(report.durationDeltaCorrelation).toBeNull()
  })

  it('同 id 记录后写覆盖', () => {
    const report = computeStyleConfound([
      record({ id: 'a', baselineTokens: [100], postTokens: [50], deltaMean: 20 }),
      record({ id: 'a', baselineTokens: [100], postTokens: [200], deltaMean: 20 }),
    ])
    expect(report.tokenRecords).toBe(1)
    expect(report.rows[0]!.tokenRatio).toBeCloseTo(2, 10)
  })

  it('渲染含标题、无人类偏好票源说明与只读声明', () => {
    const report = computeStyleConfound([record({ baselineTokens: [100], postTokens: [150] })])
    const text = renderStyleConfoundReport(report)
    expect(text).toContain('风格混杂')
    expect(text).toContain('无人类偏好')
    expect(text).toContain('不进闸门')
  })
})
