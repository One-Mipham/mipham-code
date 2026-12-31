import { describe, it, expect } from 'vitest'
import {
  computeGainDecomposition,
  renderGainDecompositionReport,
} from '../../src/core/crsi-gain-decomposition'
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

describe('crsi-gain-decomposition', () => {
  it('按 basePass>0 / =0 把逐题 Δ 分成放大与导入两桶', () => {
    const report = computeGainDecomposition([
      record({
        id: 'r1',
        taskEvidence: [
          { id: 'a', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }, // +50pp 放大
          { id: 'b', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 }, // +50pp 导入
          { id: 'c', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 2 }, // −50pp 放大
        ],
      }),
    ])
    expect(report.measured).toBe(true)
    expect(report.totals.amplification.tasks).toBe(2)
    expect(report.totals.amplification.deltaSumPp).toBeCloseTo(0, 6)
    expect(report.totals.amplification.meanDeltaPp).toBeCloseTo(0, 6)
    expect(report.totals.amplification.improvedTasks).toBe(1)
    expect(report.totals.import.tasks).toBe(1)
    expect(report.totals.import.deltaSumPp).toBeCloseTo(50, 6)
    expect(report.totals.import.meanDeltaPp).toBeCloseTo(50, 6)
    expect(report.totals.import.improvedTasks).toBe(1)
    expect(report.totals.totalDeltaSumPp).toBeCloseTo(50, 6)
    expect(report.totals.importShare).toBeCloseTo(1, 6)
    expect(report.bySkill).toHaveLength(1)
    expect(report.bySkill[0]!.importShare).toBeCloseTo(1, 6)
  })

  it('缺读数（seen<=0 / 非有限）计未测得，不补 0；只有未测得题的记录单列', () => {
    const report = computeGainDecomposition([
      record({
        id: 'r1',
        taskEvidence: [
          { id: 'a', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'b', basePass: 0, baseSeen: 0, postPass: 1, postSeen: 2 },
          { id: 'c', basePass: 0, baseSeen: 2, postPass: Number.NaN, postSeen: 2 },
        ],
      }),
      record({
        id: 'r2',
        taskEvidence: [{ id: 'd', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 }],
      }),
      record({ id: 'r3' }),
    ])
    expect(report.measured).toBe(true)
    expect(report.readings).toHaveLength(1)
    expect(report.totals.amplification.tasks).toBe(1)
    expect(report.totals.unmeasuredTasks).toBe(2)
    expect(report.recordsWithOnlyUnmeasuredTasks).toBe(1)
    expect(report.recordsWithoutTaskEvidence).toBe(1)
  })

  it('总 Δ 合计 ≤ 0 时导入份额未测得（null），空桶均值为 null', () => {
    const report = computeGainDecomposition([
      record({
        id: 'r1',
        taskEvidence: [{ id: 'a', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 2 }],
      }),
    ])
    expect(report.totals.import.tasks).toBe(0)
    expect(report.totals.import.meanDeltaPp).toBeNull()
    expect(report.totals.totalDeltaSumPp).toBeCloseTo(-50, 6)
    expect(report.totals.importShare).toBeNull()
  })

  it('同一 id 后写覆盖先写；按 skill 汇总', () => {
    const report = computeGainDecomposition([
      record({
        id: 'r1',
        skillName: 'tdd',
        taskEvidence: [{ id: 'a', basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 }],
      }),
      record({
        id: 'r1',
        skillName: 'tdd',
        taskEvidence: [{ id: 'a', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 }],
      }),
      record({
        id: 'r2',
        skillName: 'safe-coding',
        taskEvidence: [{ id: 'z', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }],
      }),
    ])
    expect(report.readings).toHaveLength(2)
    expect(report.bySkill.map((s) => s.skillName)).toEqual(['safe-coding', 'tdd'])
    const tdd = report.bySkill.find((s) => s.skillName === 'tdd')!
    expect(tdd.import.deltaSumPp).toBeCloseTo(50, 6)
  })

  it('空台账：measured=false 且理由为未测得', () => {
    const report = computeGainDecomposition([])
    expect(report.measured).toBe(false)
    expect(report.totals.totalDeltaSumPp).toBeNull()
    expect(report.totals.importShare).toBeNull()
    expect(report.reason).toMatch(/未测得/)
    const text = renderGainDecompositionReport(report)
    expect(text).toContain('增益分解：放大 vs 导入')
    expect(text).toContain('未测得')
  })

  it('渲染包含总体/按 skill 与份额', () => {
    const text = renderGainDecompositionReport(
      computeGainDecomposition([
        record({
          id: 'r1',
          taskEvidence: [
            { id: 'a', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'b', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          ],
        }),
      ]),
    )
    expect(text).toContain('放大: 1 题')
    expect(text).toContain('导入: 1 题')
    expect(text).toContain('导入份额: 66.7%')
    expect(text).toContain('不进闸门')
  })
})
