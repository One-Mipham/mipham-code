import { describe, it, expect } from 'vitest'
import {
  computeExactPairs,
  computeExactPairsRecords,
  exactPairedSignTest,
  formatExactPairsLine,
  renderExactPairsReport,
} from '../../src/core/crsi-onus-pairs'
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
    timestamp: '2026-12-28T00:00:00Z',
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

describe('exactPairedSignTest（双侧精确配对符号检验）', () => {
  it('d=6 全修好 ⇒ p=0.03125；d=5 全修好 ⇒ p=0.0625（到不了 0.05）', () => {
    expect(exactPairedSignTest(6, 0)).toBeCloseTo(0.03125)
    expect(exactPairedSignTest(5, 0)).toBeCloseTo(0.0625)
    expect(exactPairedSignTest(10, 0)).toBeCloseTo(2 / 1024)
  })

  it('双向差异对与饱和', () => {
    expect(exactPairedSignTest(6, 1)).toBeCloseTo(0.125)
    expect(exactPairedSignTest(5, 5)).toBe(1)
    expect(exactPairedSignTest(0, 0)).toBe(1)
    expect(exactPairedSignTest(4, 1)).toBeGreaterThan(0.05)
  })
})

describe('computeExactPairs（Onus 证据充分性读数）', () => {
  it('6 题修好、0 题弄坏 ⇒ d=6 精确检验支持增益', () => {
    const s = computeExactPairs(Array.from({ length: 6 }, (_, i) => ev(`t${i}`, [0, 1], [1, 1])))
    expect(s.eligibleTasks).toBe(6)
    expect(s.improvedTasks).toBe(6)
    expect(s.worsenedTasks).toBe(0)
    expect(s.discordantPairs).toBe(6)
    expect(s.exactPairedP).toBeCloseTo(0.03125)
    expect(s.minReachableP).toBeCloseTo(0.03125)
    expect(s.sufficientForExactTest).toBe(true)
    expect(s.supportedGain).toBe(true)
    expect(s.negativeControlsBroken).toBe(0)
  })

  it('只有 5 个差异对 ⇒ 不足以精确检验、即使全修好也不支持', () => {
    const s = computeExactPairs(Array.from({ length: 5 }, (_, i) => ev(`t${i}`, [0, 1], [1, 1])))
    expect(s.discordantPairs).toBe(5)
    expect(s.exactPairedP).toBeCloseTo(0.0625)
    expect(s.minReachableP).toBeCloseTo(0.0625)
    expect(s.sufficientForExactTest).toBe(false)
    expect(s.supportedGain).toBe(false)
  })

  it('同分题不计差异对；弄坏题计负对照破坏；不足 6 差异对带上弄坏更不能支持', () => {
    const s = computeExactPairs([
      ev('tie1', [2, 4], [2, 4]),
      ev('tie2', [0, 1], [0, 1]),
      ev('fix1', [0, 1], [1, 1]),
      ev('fix2', [0, 1], [1, 1]),
      ev('fix3', [0, 1], [1, 1]),
      ev('break', [1, 1], [0, 1]),
    ])
    expect(s.eligibleTasks).toBe(6)
    expect(s.improvedTasks).toBe(3)
    expect(s.worsenedTasks).toBe(1)
    expect(s.discordantPairs).toBe(4)
    expect(s.negativeControlsBroken).toBe(1)
    expect(s.sufficientForExactTest).toBe(false)
    expect(s.supportedGain).toBe(false)
  })

  it('不可计任务排除；全不可计 ⇒ null 读数、回执返回 null', () => {
    const s = computeExactPairs([ev('bad', [1, 0], [1, 1]), ev('bad2', [NaN, 1], [1, 1])])
    expect(s.eligibleTasks).toBe(0)
    expect(s.excludedTasks).toBe(2)
    expect(s.exactPairedP).toBeNull()
    expect(s.sufficientForExactTest).toBeNull()
    expect(s.supportedGain).toBeNull()
    expect(formatExactPairsLine([ev('bad', [1, 0], [1, 1])])).toBeNull()
  })
})

describe('computeExactPairsRecords / 回执与报告', () => {
  it('报告正增益但差异对 <6 ⇒ 标脆弱正增益；支持增益不标', () => {
    const records = [
      rec({
        id: 'fragile',
        deltaMean: 11.1,
        taskEvidence: [ev('t1', [0, 1], [1, 1]), ev('t2', [0, 1], [1, 1])],
      }),
      rec({
        id: 'supported',
        deltaMean: 40,
        verdict: 'improved',
        taskEvidence: Array.from({ length: 6 }, (_, i) => ev(`s${i}`, [0, 1], [1, 1])),
      }),
      rec({ id: 'no-evidence' }),
    ]
    const rows = computeExactPairsRecords(records)
    expect(rows.map((r) => r.recordId).sort()).toEqual(['fragile', 'supported'])
    expect(rows.find((r) => r.recordId === 'fragile')!.fragilePositive).toBe(true)
    expect(rows.find((r) => r.recordId === 'supported')!.fragilePositive).toBe(false)
    expect(rows.find((r) => r.recordId === 'supported')!.supportedGain).toBe(true)
  })

  it('回执单行与报告渲染', () => {
    const line = formatExactPairsLine(
      Array.from({ length: 6 }, (_, i) => ev(`t${i}`, [0, 1], [1, 1])),
    )!
    expect(line).toContain('精确配对联检验（Onus，只读）')
    expect(line).toContain('差异对 d=6')
    expect(line).toContain('支持增益 ✅')
    const fragileLine = formatExactPairsLine([ev('t1', [0, 1], [1, 1])])!
    expect(fragileLine).toContain('不足以精确检验')

    const out = renderExactPairsReport([
      rec({ id: 'fragile', deltaMean: 11.1, taskEvidence: [ev('t1', [0, 1], [1, 1])] }),
      rec({
        id: 'supported',
        deltaMean: 40,
        taskEvidence: Array.from({ length: 6 }, (_, i) => ev(`s${i}`, [0, 1], [1, 1])),
      }),
    ])
    expect(out).toContain('### ⚖️ 精确配对联检验与证据充分性')
    expect(out).toContain('报告正增益: 2/2 条可计记录')
    expect(out).toContain('精确检验支持: 1')
    expect(out).toContain('脆弱正增益（d<6）: 1')
    expect(out).toContain('⚠️ 脆弱正增益')
  })

  it('空输入明说未测得', () => {
    expect(renderExactPairsReport([])).toContain('暂无带 taskEvidence 的可计记录')
  })
})
