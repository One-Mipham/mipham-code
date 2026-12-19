import { describe, it, expect } from 'vitest'
import {
  ARM_LOW_SAMPLE_THRESHOLD,
  computeArmDiagnostics,
  renderArmDiagnostics,
} from '../../src/core/crsi-arms'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (
  id: string,
  origin: ImprovementRecord['origin'],
  verdict: ImprovementRecord['verdict'],
): ImprovementRecord => ({
  id,
  timestamp: '2026-12-17T00:00:00Z',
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

describe('computeArmDiagnostics 边界', () => {
  it('同 id 决定去重取最新；gate approved 不计任何裁定，human rejected 进 humanRejected', () => {
    const decisions = [
      dec('d1', 'lessons', 'human', 'rejected'),
      dec('d1', 'lessons', 'human', 'approved'),
      dec('g1', 'lessons', 'gate', 'approved'),
      dec('g2', 'lessons', 'gate', 'rejected'),
      dec('h1', 'lessons', 'human', 'rejected'),
    ]
    const arm = computeArmDiagnostics(decisions, []).arms.find((a) => a.origin === 'lessons')!
    expect(arm.humanApproved).toBe(1)
    expect(arm.humanRejected).toBe(1)
    expect(arm.gateRejected).toBe(1)
    expect(arm.tries).toBe(0)
  })

  it('重复 id 记录只有最后一条归属臂生效', () => {
    const d = computeArmDiagnostics(
      [],
      [
        rec('x', 'lessons', 'improved'),
        rec('x', 'prose', 'regressed'),
        rec('x', 'manual', 'inconclusive'),
      ],
    )
    expect(d.arms.find((a) => a.origin === 'lessons')!.tries).toBe(0)
    expect(d.arms.find((a) => a.origin === 'prose')!.tries).toBe(0)
    expect(d.nonStrategy.records).toBe(1)
  })

  it('只有一次总尝试时 UCB 探索奖励为 0（ucb === meanReward）', () => {
    const d = computeArmDiagnostics([], [rec('a', 'rule', 'improved')])
    const rule = d.arms.find((a) => a.origin === 'rule')!
    expect(rule.meanReward).toBe(1)
    expect(rule.ucb).toBe(1)
    expect(rule.explorationShare).toBe(1)
    expect(rule.lowSample).toBe(true)
  })

  it('低样本阈值边界：4 次标 lowSample，5 次不标', () => {
    const four = Array.from({ length: 4 }, (_, i) => rec(`a${i}`, 'prose', 'improved'))
    const five = Array.from({ length: 5 }, (_, i) => rec(`a${i}`, 'prose', 'improved'))
    expect(computeArmDiagnostics([], four).arms.find((a) => a.origin === 'prose')!.lowSample).toBe(
      true,
    )
    expect(computeArmDiagnostics([], five).arms.find((a) => a.origin === 'prose')!.lowSample).toBe(
      false,
    )
    expect(ARM_LOW_SAMPLE_THRESHOLD).toBe(5)
  })

  it('保守最高平局时样本多者胜；样本也相同保持先出现（lessons 先于 rule）', () => {
    const moreTries = computeArmDiagnostics(
      [],
      [
        rec('l1', 'lessons', 'improved'),
        rec('l2', 'lessons', 'regressed'),
        ...Array.from({ length: 4 }, (_, i) =>
          rec(`r${i}`, 'rule', i < 2 ? 'improved' : 'regressed'),
        ),
      ],
    )
    expect(moreTries.conservativeTop!.origin).toBe('rule')

    const same = computeArmDiagnostics(
      [],
      [
        rec('l1', 'lessons', 'improved'),
        rec('l2', 'lessons', 'regressed'),
        rec('r1', 'rule', 'improved'),
        rec('r2', 'rule', 'regressed'),
      ],
    )
    expect(same.conservativeTop!.origin).toBe('lessons')
  })

  it('非策略来源全部单列，不计入 totalTries', () => {
    const d = computeArmDiagnostics(
      [dec('p', 'pending', 'human', 'approved'), dec('i', 'integrate', 'gate', 'rejected')],
      [rec('m', 'manual', 'improved'), rec('c', 'crossover', 'improved')],
    )
    expect(d.nonStrategy).toEqual({ decisions: 2, records: 1 })
    expect(d.totalTries).toBe(1)
    expect(d.totalImproved).toBe(1)
    expect(d.overallImprovedRate).toBe(1)
  })
})

describe('renderArmDiagnostics 边界', () => {
  it('未试臂仍显示人类/闸门计数，尝试与区间为 —', () => {
    const d = computeArmDiagnostics(
      [dec('d1', 'prose', 'human', 'approved'), dec('d2', 'prose', 'gate', 'rejected')],
      [],
    )
    const text = renderArmDiagnostics(d)
    expect(text).toContain('| prose | 0（未试） | — | — | — | — | — | — | — | 1/0 | 1 |')
    expect(text).toContain('尚无策略臂实测记录（未测得；缺席 ≠ 0，不自动推荐）。')
  })

  it('已试臂数值三位小数，阈值边界不误标低样本', () => {
    const records = Array.from({ length: 5 }, (_, i) =>
      rec(`a${i}`, 'crossover', i < 2 ? 'improved' : 'regressed'),
    )
    const text = renderArmDiagnostics(computeArmDiagnostics([], records))
    expect(text).toContain('| crossover | 5 | 2 | 3 | 0 | 0.400 | 1.000 |')
    expect(text).not.toContain('crossover | 5 ⚠️低样本')
    expect(text).toContain('总体改进率 0.400')
  })

  it('无来源/非策略计数逐条打印', () => {
    const text = renderArmDiagnostics(
      computeArmDiagnostics(
        [dec('a', undefined, 'human', 'approved'), dec('b', 'manual', 'human', 'approved')],
        [
          rec('r1', undefined, 'improved'),
          rec('r2', 'pending', 'improved'),
          rec('r3', 'integrate', 'improved'),
        ],
      ),
    )
    expect(text).toContain(
      '无来源记录：决定 1 条、测量 1 条（不并入任何臂）；非策略臂（pending/manual/integrate）：决定 1 条、测量 2 条（不计入 UCB）',
    )
  })
})
