import { describe, it, expect } from 'vitest'
import {
  computeFlipRecords,
  computeFlipSkills,
  computeFlips,
  formatFlipsLine,
  renderFlipsReport,
} from '../../src/core/crsi-flips'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { TaskEvidence } from '../../src/core/task-performance'

const ev = (id: string, base: [number, number], post: [number, number]): TaskEvidence => ({
  id,
  basePass: base[0],
  baseSeen: base[1],
  postPass: post[0],
  postSeen: post[1],
})

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-27T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [80],
    postScores: [85],
    deltaMean: 5,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

describe('computeFlips（CLS-RSI 配对翻转与两速门）', () => {
  it('全部修好 ⇒ fixes=n、efficacy=1、locality 未测得、唤醒/睡眠强门通过', () => {
    const s = computeFlips([
      ev('t1', [0, 1], [1, 1]),
      ev('t2', [0, 1], [1, 1]),
      ev('t3', [0, 1], [1, 1]),
      ev('t4', [0, 1], [1, 1]),
    ])
    expect(s.eligibleTasks).toBe(4)
    expect(s.fixes).toBe(4)
    expect(s.breaks).toBe(0)
    expect(s.netGain).toBe(4)
    expect(s.failedMass).toBe(4)
    expect(s.solvedMass).toBe(0)
    expect(s.efficacy).toBe(1)
    expect(s.locality).toBeNull()
    expect(s.negativeFlipRate).toBe(0)
    expect(s.estimatedNoise).toBe(0)
    expect(s.noiseMargin).toBe(0)
    expect(s.sleepWithinNoise).toBe(true)
    expect(s.wakeAdmissible).toBe(true)
    expect(s.sleepGateStrong).toBe(true)
  })

  it('修一个也坏一个 ⇒ g=0、locality 下降、唤醒门不过', () => {
    const s = computeFlips([ev('t1', [0, 1], [1, 1]), ev('t2', [1, 1], [0, 1])])
    expect(s.fixes).toBe(1)
    expect(s.breaks).toBe(1)
    expect(s.netGain).toBe(0)
    expect(s.efficacy).toBe(1)
    expect(s.locality).toBe(0)
    expect(s.negativeFlipRate).toBeCloseTo(0.5)
    expect(s.wakeAdmissible).toBe(false)
    expect(s.sleepGateStrong).toBe(false)
    expect(s.sleepWithinNoise).toBe(true) // g=0 ≥ -m(0)
  })

  it('质量加权近似：0.5 → 0.75 的 4 题 ⇒ fixes=1、ρ̂=0.5、m(n)=2', () => {
    const s = computeFlips([
      ev('t1', [1, 2], [3, 4]),
      ev('t2', [1, 2], [3, 4]),
      ev('t3', [1, 2], [3, 4]),
      ev('t4', [1, 2], [3, 4]),
    ])
    expect(s.fixes).toBeCloseTo(1)
    expect(s.breaks).toBe(0)
    expect(s.netGain).toBeCloseTo(1)
    expect(s.failedMass).toBeCloseTo(2)
    expect(s.solvedMass).toBeCloseTo(2)
    expect(s.efficacy).toBeCloseTo(0.5)
    expect(s.locality).toBe(1)
    expect(s.estimatedNoise).toBeCloseTo(0.5)
    expect(s.noiseMargin).toBe(2)
    expect(s.wakeAdmissible).toBe(true) // g = 1 ≥ g_min = 1
  })

  it('不可计任务排除；全不可计 ⇒ 各读数 null、回执返回 null', () => {
    const s = computeFlips([ev('bad', [1, 0], [1, 1]), ev('bad2', [NaN, 1], [1, 1])])
    expect(s.eligibleTasks).toBe(0)
    expect(s.excludedTasks).toBe(2)
    expect(s.efficacy).toBeNull()
    expect(s.wakeAdmissible).toBeNull()
    expect(s.noiseMargin).toBeNull()
    expect(formatFlipsLine([ev('bad', [1, 0], [1, 1])])).toBeNull()
  })

  it('gMin 可显式放宽', () => {
    const s = computeFlips(
      [ev('t1', [0, 1], [1, 1]), ev('t2', [1, 1], [0, 1]), ev('t3', [0, 1], [1, 1])],
      { gMin: 0.5 },
    )
    expect(s.netGain).toBeCloseTo(1)
    expect(s.wakeAdmissible).toBe(true)
    const zero = computeFlips([ev('t1', [0, 1], [1, 1]), ev('t2', [1, 1], [0, 1])], {
      gMin: 1,
    })
    expect(zero.wakeAdmissible).toBe(false)
  })
})

describe('computeFlipRecords / computeFlipSkills（两速门与 token 成本）', () => {
  it('token 缺失不当作不增；token 不增且 g≥0 才放行弱睡眠门', () => {
    const neutral = [ev('t1', [0, 1], [1, 1]), ev('t2', [1, 1], [0, 1])]
    const noTokens = computeFlipRecords([rec({ id: 'r1', taskEvidence: neutral })])[0]!
    expect(noTokens.tokenCostNonIncreasing).toBeNull()
    expect(noTokens.sleepGate).toBe(false)
    const cheaper = computeFlipRecords([
      rec({ id: 'r2', baselineTokens: [100], postTokens: [80], taskEvidence: neutral }),
    ])[0]!
    expect(cheaper.tokenCostNonIncreasing).toBe(true)
    expect(cheaper.sleepGate).toBe(true)
    const pricier = computeFlipRecords([
      rec({ id: 'r3', baselineTokens: [100], postTokens: [120], taskEvidence: neutral }),
    ])[0]!
    expect(pricier.tokenCostNonIncreasing).toBe(false)
    expect(pricier.sleepGate).toBe(false)
  })

  it('按 skill 汇总并渲染报告', () => {
    const records = [
      rec({
        id: 'a',
        skillName: 'safe-coding',
        timestamp: '2026-12-27T01:00:00Z',
        taskEvidence: [ev('t1', [0, 1], [1, 1]), ev('t2', [0, 1], [1, 1])],
      }),
      rec({
        id: 'b',
        skillName: 'safe-coding',
        timestamp: '2026-12-27T02:00:00Z',
        taskEvidence: [ev('t1', [0, 1], [1, 1])],
      }),
      rec({ id: 'c', skillName: 'tdd', taskEvidence: [ev('x', [1, 1], [0, 1])] }),
    ]
    const skills = computeFlipSkills(records)
    expect(skills.find((s) => s.skillName === 'safe-coding')!.records).toBe(2)
    expect(skills.find((s) => s.skillName === 'safe-coding')!.fixes).toBe(3)
    const out = renderFlipsReport(records)
    expect(out).toContain('### 🔁 配对翻转与两速准入')
    expect(out).toContain('逐记录（最近 10 条）')
    expect(out).toContain('按 skill 汇总')
    expect(out).toContain('唤醒准入: 2/3 条可计记录')
    expect(formatFlipsLine([ev('t1', [0, 1], [1, 1])])).toContain('配对翻转与局部性')
  })

  it('渲染空输入明说未测得', () => {
    expect(renderFlipsReport([])).toContain('暂无带 taskEvidence 的可计记录')
  })
})
