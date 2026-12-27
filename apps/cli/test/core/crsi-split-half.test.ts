import { describe, it, expect } from 'vitest'
import {
  computeSplitHalf,
  computeSplitHalfRecords,
  formatSplitHalfLine,
  renderSplitHalfReport,
} from '../../src/core/crsi-split-half'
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

describe("computeSplitHalf（Winner's Curse 双重核对只读诊断）", () => {
  it('按 id 排序交替确定性分到 A/B，两半都为正 ⇒ 双半一致', () => {
    const input = [
      ev('t4', [4, 5], [5, 5]),
      ev('t1', [4, 5], [5, 5]),
      ev('t3', [4, 5], [5, 5]),
      ev('t2', [4, 5], [5, 5]),
    ]
    const s = computeSplitHalf(input)
    expect(s.eligibleTasks).toBe(4)
    expect(s.halfA!.tasks).toBe(2)
    expect(s.halfA!.deltaMean).toBeCloseTo(20)
    expect(s.halfB!.tasks).toBe(2)
    expect(s.halfB!.deltaMean).toBeCloseTo(20)
    expect(s.overallDelta).toBeCloseTo(20)
    expect(s.bothHalvesPositive).toBe(true)
    expect(s.halvesDisagree).toBe(false)
    expect(s.winnerCurseRisk).toBe(false)
    // 输入顺序不影响分半结果（按 id 排序）
    expect(computeSplitHalf([...input].reverse())).toEqual(s)
  })

  it('整体为正但一半 ≤ 0 ⇒ 标单半驱动（赢家诅咒风险）', () => {
    const s = computeSplitHalf([
      ev('a', [3, 5], [5, 5]),
      ev('b', [5, 5], [4, 5]),
      ev('c', [3, 5], [5, 5]),
      ev('d', [5, 5], [4, 5]),
    ])
    expect(s.overallDelta!).toBeGreaterThan(0)
    expect(s.bothHalvesPositive).toBe(false)
    expect(s.winnerCurseRisk).toBe(true)
    expect(s.halvesDisagree).toBe(true)
  })

  it('不足 2 题可计 ⇒ 各读数 null，回执行返回 null', () => {
    const s = computeSplitHalf([ev('only', [5, 5], [5, 5]), ev('bad', [1, 0], [0, 0])])
    expect(s.eligibleTasks).toBe(1)
    expect(s.excludedTasks).toBe(1)
    expect(s.halfA).toBeNull()
    expect(s.overallDelta).toBeNull()
    expect(s.winnerCurseRisk).toBeNull()
    expect(formatSplitHalfLine([ev('only', [5, 5], [5, 5])])).toBeNull()
  })
})

describe('split-half 回执行与报告', () => {
  it('formatSplitHalfLine 标出整体/两半/判断标签', () => {
    const line = formatSplitHalfLine([
      ev('a', [3, 5], [5, 5]),
      ev('b', [5, 5], [4, 5]),
      ev('c', [3, 5], [5, 5]),
      ev('d', [5, 5], [4, 5]),
    ])!
    expect(line).toContain('双重核对接受')
    expect(line).toContain('A 半')
    expect(line).toContain('B 半')
    expect(line).toContain('单半驱动（赢家诅咒风险）')
  })

  it('报告只列 ≥2 题记录并汇总一致/风险/相反计数', () => {
    const records = [
      rec({
        id: 'confirm',
        timestamp: '2026-12-27T01:00:00Z',
        taskEvidence: [
          ev('t1', [4, 5], [5, 5]),
          ev('t2', [4, 5], [5, 5]),
          ev('t3', [4, 5], [5, 5]),
          ev('t4', [4, 5], [5, 5]),
        ],
      }),
      rec({
        id: 'risk',
        timestamp: '2026-12-27T02:00:00Z',
        taskEvidence: [
          ev('a', [3, 5], [5, 5]),
          ev('b', [5, 5], [4, 5]),
          ev('c', [3, 5], [5, 5]),
          ev('d', [5, 5], [4, 5]),
        ],
      }),
      rec({ id: 'too-few', taskEvidence: [ev('only', [5, 5], [4, 5])] }),
      rec({ id: 'no-evidence' }),
    ]
    const rows = computeSplitHalfRecords(records)
    expect(rows.map((r) => r.recordId).sort()).toEqual(['confirm', 'risk'])
    const out = renderSplitHalfReport(records)
    expect(out).toContain('### 双重核对接受')
    expect(out).toContain('双半一致为正: 1/2 条可分记录')
    expect(out).toContain('单半驱动风险: 1')
    expect(out).toContain('两半方向相反: 1')
    expect(out).toContain('⚠️ 单半驱动')
  })

  it('报告空输入明说未测得', () => {
    expect(renderSplitHalfReport([])).toContain('暂无可分半（≥2 题）')
  })
})
