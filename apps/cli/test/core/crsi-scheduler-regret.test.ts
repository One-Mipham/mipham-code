import { describe, it, expect } from 'vitest'
import {
  computeSchedulerRegret,
  renderSchedulerRegretReport,
} from '../../src/core/crsi-scheduler-regret'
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
    origin: 'lessons',
    ...over,
  }
}

describe('crsi-scheduler-regret', () => {
  it('空记录 ⇒ measured=false 且渲染未测得', () => {
    const report = computeSchedulerRegret([])
    expect(report.measured).toBe(false)
    expect(report.overall.weightedRegretPct).toBeNull()
    expect(renderSchedulerRegretReport(report)).toContain('未测得')
  })

  it('事后最佳臂 vs 实际臂序列：realized 均值、oracle 臂、regret', () => {
    const report = computeSchedulerRegret([
      record({ id: 'a', origin: 'lessons', deltaMean: 10 }),
      record({ id: 'b', origin: 'prose', deltaMean: 20 }),
      record({ id: 'c', origin: 'prose', deltaMean: 20 }),
    ])
    expect(report.measured).toBe(true)
    const tdd = report.bySkill[0]!
    expect(tdd.skillName).toBe('tdd')
    expect(tdd.attempts).toBe(3)
    expect(tdd.realizedMeanDelta).toBeCloseTo(50 / 3, 10)
    expect(tdd.oracleArm).toBe('prose')
    expect(tdd.oracleMeanDelta).toBeCloseTo(20, 10)
    expect(tdd.regretPoints).toBeCloseTo(20 - 50 / 3, 10)
    expect(tdd.regretPct).toBeCloseTo(((20 - 50 / 3) / 20) * 100, 10)
  })

  it('非策略臂与无 origin 记录单列，不并入统计', () => {
    const report = computeSchedulerRegret([
      record({ id: 'a', origin: 'prose', deltaMean: 20 }),
      record({ id: 'b', origin: 'pending', deltaMean: -100 }),
      record({ id: 'c', origin: 'manual', deltaMean: -100 }),
      record({ id: 'd', origin: undefined }),
    ])
    expect(report.excludedNonStrategy).toBe(2)
    expect(report.missingOrigin).toBe(1)
    const tdd = report.bySkill[0]!
    expect(tdd.attempts).toBe(1)
    expect(tdd.realizedMeanDelta).toBeCloseTo(20, 10)
  })

  it('oracle 均值 ≤ 0 ⇒ regretPct 未测得（不可归一化）', () => {
    const report = computeSchedulerRegret([
      record({ id: 'a', origin: 'lessons', deltaMean: -5 }),
      record({ id: 'b', origin: 'prose', deltaMean: -10 }),
    ])
    const tdd = report.bySkill[0]!
    expect(tdd.oracleArm).toBe('lessons')
    expect(tdd.oracleMeanDelta).toBeCloseTo(-5, 10)
    expect(tdd.regretPct).toBeNull()
    expect(tdd.reason).toContain('不可归一化')
  })

  it('并列最佳臂按固定顺序选择（lessons 先于 prose）', () => {
    const report = computeSchedulerRegret([
      record({ id: 'a', origin: 'lessons', deltaMean: 10 }),
      record({ id: 'b', origin: 'prose', deltaMean: 10 }),
    ])
    expect(report.bySkill[0]!.oracleArm).toBe('lessons')
    expect(report.bySkill[0]!.regretPct).toBeCloseTo(0, 10)
  })

  it('跨 skill 汇总：可归一化 skill 按尝试数加权', () => {
    const report = computeSchedulerRegret([
      // skill A：实际 (10+20)/2=15，oracle 20 ⇒ regret 25%，attempts 2
      record({ id: 'a1', skillName: 'A', origin: 'lessons', deltaMean: 10 }),
      record({ id: 'a2', skillName: 'A', origin: 'prose', deltaMean: 20 }),
      // skill B：单一臂 oracle=realized ⇒ regret 0%，attempts 1
      record({ id: 'b1', skillName: 'B', origin: 'rule', deltaMean: 5 }),
      // skill C：oracle ≤0 ⇒ 不可归一化，不进加权
      record({ id: 'c1', skillName: 'C', origin: 'lessons', deltaMean: -1 }),
    ])
    expect(report.bySkill.map((s) => s.skillName)).toEqual(['A', 'B', 'C'])
    expect(report.overall.measurableSkills).toBe(2)
    expect(report.overall.weightedRegretPct).toBeCloseTo((2 * 25 + 1 * 0) / 3, 10)
    expect(report.overall.meanRegretPct).toBeCloseTo(12.5, 10)
  })

  it('渲染含标题、oracle 回溯上界说明与只读声明', () => {
    const report = computeSchedulerRegret([
      record({ id: 'a', origin: 'lessons', deltaMean: 10 }),
      record({ id: 'b', origin: 'prose', deltaMean: 20 }),
    ])
    const text = renderSchedulerRegretReport(report)
    expect(text).toContain('调度悔值')
    expect(text).toContain('回溯上界')
    expect(text).toContain('不进闸门')
  })
})
