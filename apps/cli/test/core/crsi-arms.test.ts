import { describe, it, expect } from 'vitest'
import {
  ARM_LOW_SAMPLE_THRESHOLD,
  UCB_EXPLORATION_SCALE,
  computeArmDiagnostics,
  rankExploreArms,
  renderArmDiagnostics,
} from '../../src/core/crsi-arms'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (
  id: string,
  origin: ImprovementRecord['origin'],
  verdict: ImprovementRecord['verdict'],
  timestamp = '2026-12-17T00:00:00Z',
): ImprovementRecord => ({
  id,
  timestamp,
  skillName: 'research',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [50],
  postScores: [verdict === 'improved' ? 80 : 40],
  deltaMean: verdict === 'improved' ? 30 : -10,
  noise: 0,
  minEffect: 20,
  verdict,
  ...(origin ? { origin } : {}),
})

const dec = (
  id: string,
  origin: CrsiDecision['origin'],
  source: CrsiDecision['source'],
  decision: CrsiDecision['decision'],
): CrsiDecision => ({
  id,
  source,
  decision,
  timestamp: '2026-12-17T00:00:00Z',
  ...(origin ? { origin } : {}),
})

describe('computeArmDiagnostics', () => {
  it('空台账：四臂齐列但全为未试，率/份额/区间均 null（缺席 ≠ 0）', () => {
    const d = computeArmDiagnostics([], [])
    expect(d.arms.map((a) => a.origin)).toEqual(['lessons', 'rule', 'prose', 'crossover'])
    expect(d.totalTries).toBe(0)
    expect(d.overallImprovedRate).toBeNull()
    expect(d.conservativeTop).toBeNull()
    for (const a of d.arms) {
      expect(a.tries).toBe(0)
      expect(a.meanReward).toBeNull()
      expect(a.explorationShare).toBeNull()
      expect(a.wilsonLo).toBeNull()
      expect(a.ucb).toBeNull()
      expect(a.lowSample).toBe(false)
    }
  })

  it('按来源统计 attempts / improved / regressed / inconclusive 与探索份额', () => {
    const records = [
      rec('a', 'lessons', 'improved'),
      rec('b', 'lessons', 'regressed'),
      rec('c', 'prose', 'improved'),
      rec('d', 'prose', 'inconclusive'),
      rec('e', 'rule', 'improved'),
    ]
    const d = computeArmDiagnostics([], records)
    const arm = (o: string) => d.arms.find((a) => a.origin === o)!
    expect(arm('lessons')).toMatchObject({ tries: 2, improved: 1, regressed: 1, inconclusive: 0 })
    expect(arm('lessons').meanReward).toBe(0.5)
    expect(arm('lessons').explorationShare).toBeCloseTo(2 / 5)
    expect(arm('prose')).toMatchObject({ tries: 2, improved: 1, regressed: 0, inconclusive: 1 })
    expect(arm('rule')).toMatchObject({ tries: 1, improved: 1 })
    expect(arm('crossover')).toMatchObject({ tries: 0 })
    expect(d.totalTries).toBe(5)
    expect(d.totalImproved).toBe(3)
    expect(d.overallImprovedRate).toBeCloseTo(3 / 5)
    const shareSum = d.arms.reduce((s, a) => s + (a.explorationShare ?? 0), 0)
    expect(shareSum).toBeCloseTo(1)
  })

  it('同 id 多行取最新（去重）；无 origin 与非策略来源分别单列不并入', () => {
    const records = [
      rec('dup', 'lessons', 'regressed', '2026-12-17T00:00:00Z'),
      rec('dup', 'lessons', 'improved', '2026-12-17T01:00:00Z'),
      rec('old', undefined, 'improved'),
      rec('manual', 'manual', 'improved'),
      rec('pending', 'pending', 'improved'),
    ]
    const decisions = [
      dec('old-dec', undefined, 'human', 'approved'),
      dec('manual-dec', 'manual', 'human', 'approved'),
      dec('prose-gate', 'prose', 'gate', 'rejected'),
    ]
    const d = computeArmDiagnostics(decisions, records)
    const lessons = d.arms.find((a) => a.origin === 'lessons')!
    expect(lessons).toMatchObject({ tries: 1, improved: 1, regressed: 0 })
    const prose = d.arms.find((a) => a.origin === 'prose')!
    expect(prose.gateRejected).toBe(1)
    expect(prose.tries).toBe(0) // 闸门拒绝不并入尝试
    expect(d.missing).toEqual({ decisions: 1, records: 1 })
    expect(d.nonStrategy).toEqual({ decisions: 1, records: 2 })
  })

  it('人类批准/拒绝与闸门拒绝单列，不折进 tries', () => {
    const decisions = [
      dec('d1', 'prose', 'human', 'approved'),
      dec('d2', 'prose', 'human', 'rejected'),
      dec('d3', 'prose', 'gate', 'rejected'),
      dec('d4', 'prose', 'gate', 'rejected'),
    ]
    const d = computeArmDiagnostics(decisions, [])
    const prose = d.arms.find((a) => a.origin === 'prose')!
    expect(prose.tries).toBe(0)
    expect(prose.humanApproved).toBe(1)
    expect(prose.humanRejected).toBe(1)
    expect(prose.gateRejected).toBe(2)
  })

  it('UCB1 上界公式与低样本标记；均值 0 也给出真实数值而非 null', () => {
    const records = [
      rec('a', 'lessons', 'improved'),
      rec('b', 'lessons', 'regressed'),
      rec('c', 'prose', 'regressed'),
      ...Array.from({ length: 7 }, (_, i) => rec(`x${i}`, 'rule', 'regressed')),
    ]
    const d = computeArmDiagnostics([], records)
    const lessons = d.arms.find((a) => a.origin === 'lessons')!
    expect(lessons.ucb).toBeCloseTo(0.5 + Math.sqrt((UCB_EXPLORATION_SCALE * Math.log(10)) / 2))
    expect(lessons.lowSample).toBe(true) // 2 < 5
    const rule = d.arms.find((a) => a.origin === 'rule')!
    expect(rule.meanReward).toBe(0)
    expect(rule.ucb).not.toBeNull()
    expect(rule.lowSample).toBe(false)
    expect(ARM_LOW_SAMPLE_THRESHOLD).toBe(5)
  })

  it('保守排序按 Wilson 下界：1/1 高均值低样本不压过稳定臂', () => {
    const records = [
      ...Array.from({ length: 20 }, (_, i) =>
        rec(`l${i}`, 'lessons', i < 12 ? 'improved' : 'regressed'),
      ),
      rec('p0', 'prose', 'improved'), // 1/1 = 100%，但 Wilson 下界低于 12/20
    ]
    const d = computeArmDiagnostics([], records)
    const lessons = d.arms.find((a) => a.origin === 'lessons')!
    const prose = d.arms.find((a) => a.origin === 'prose')!
    expect(prose.meanReward).toBe(1)
    expect(lessons.meanReward).toBeCloseTo(0.6)
    expect(prose.wilsonLo!).toBeLessThan(lessons.wilsonLo!)
    expect(d.conservativeTop).toEqual({ origin: 'lessons', wilsonLo: lessons.wilsonLo })
  })
})

describe('renderArmDiagnostics', () => {
  it('空台账：四臂标未试、明说未测得、含只读说明与无来源/非策略计数', () => {
    const text = renderArmDiagnostics(computeArmDiagnostics([], []))
    expect(text).toContain('策略臂 UCB 诊断（只读 · 不进闸）')
    expect(text).toContain('| lessons | 0（未试） |')
    expect(text).toContain('尚无策略臂实测记录')
    expect(text).toContain('不改判定或闸门；--explore 用同一读数排序可行臂')
    expect(text).toContain('无来源记录：决定 0 条、测量 0 条')
    expect(text).toContain('非策略臂')
  })

  it('有实测：打印低样本标记、合计与保守读数最高', () => {
    const records = [
      ...Array.from({ length: 20 }, (_, i) =>
        rec(`l${i}`, 'lessons', i < 12 ? 'improved' : 'regressed'),
      ),
      rec('p0', 'prose', 'improved'),
    ]
    const text = renderArmDiagnostics(computeArmDiagnostics([], records))
    expect(text).toContain('⚠️低样本')
    expect(text).toContain('策略臂合计实测 21 次 · improved 13')
    expect(text).toContain('保守读数最高（Wilson 下界）: lessons')
  })
})

describe('rankExploreArms', () => {
  it('ranks by Wilson lower bound descending, then exploration share ascending, then input order', () => {
    const records = [
      ...Array.from({ length: 20 }, (_, i) =>
        rec(`l${i}`, 'lessons', i < 12 ? 'improved' : 'regressed'),
      ),
      rec('p0', 'prose', 'improved'),
    ]
    const d = computeArmDiagnostics([], records)
    const ranked = rankExploreArms(['crossover', 'rule', 'prose', 'lessons'], d)
    expect(ranked.map((r) => r.origin)).toEqual(['lessons', 'prose', 'crossover', 'rule'])
    expect(ranked[0]!.wilsonLo!).toBeGreaterThan(ranked[1]!.wilsonLo!)
    expect(ranked[2]!.wilsonLo).toBeNull()
    expect(ranked[3]!.wilsonLo).toBeNull()
  })

  it('untried arms keep the passed input order after measured arms', () => {
    const d = computeArmDiagnostics([], [rec('l1', 'lessons', 'improved')])
    const ranked = rankExploreArms(['rule', 'crossover', 'lessons', 'prose'], d)
    expect(ranked.map((r) => r.origin)).toEqual(['lessons', 'rule', 'crossover', 'prose'])
  })
})
