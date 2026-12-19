import { describe, it, expect } from 'vitest'
import {
  computeParetoFrontier,
  dominates,
  renderParetoReport,
  type ParetoGroup,
  type ParetoPoint,
} from '../../src/core/crsi-pareto'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const rec = (
  id: string,
  over: Partial<ImprovementRecord> & { deltaMean: number },
): ImprovementRecord => ({
  id,
  timestamp: '2026-12-17T00:00:00Z',
  skillName: 'research',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [50],
  postScores: [50 + over.deltaMean],
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  ...over,
})

const pt = (over: Partial<ParetoPoint> = {}): ParetoPoint => ({
  id: 'p',
  timestamp: '2026-12-17T00:00:00Z',
  skillName: 'research',
  verdict: 'improved',
  deltaMean: 10,
  totalTokens: null,
  totalDuration: null,
  brokenTasks: null,
  nondominated: true,
  ...over,
})

describe('dominates 逐轴边界', () => {
  it('全相等不构成严格支配', () => {
    const a = pt({ totalTokens: 10, totalDuration: 10, brokenTasks: 1 })
    const b = pt({ totalTokens: 10, totalDuration: 10, brokenTasks: 1 })
    expect(dominates(a, b)).toBe(false)
    expect(dominates(b, a)).toBe(false)
  })

  it('delta 更低直接不支配；delta 相等时任一已知轴更差即不支配', () => {
    const base = pt({ deltaMean: 20, totalTokens: 10, totalDuration: 10, brokenTasks: 1 })
    expect(dominates(pt({ deltaMean: 19 }), base)).toBe(false)
    expect(dominates(pt({ deltaMean: 20, totalTokens: 11 }), base)).toBe(false)
    expect(dominates(pt({ deltaMean: 20, totalDuration: 11 }), base)).toBe(false)
    expect(dominates(pt({ deltaMean: 20, brokenTasks: 2 }), base)).toBe(false)
  })

  it('delta 严格更高且其他已知轴全相等 ⇒ 支配；仅某一轴严格更低也 ⇒ 支配', () => {
    const base = pt({ deltaMean: 20, totalTokens: 10, totalDuration: 10, brokenTasks: 1 })
    expect(
      dominates(pt({ deltaMean: 21, totalTokens: 10, totalDuration: 10, brokenTasks: 1 }), base),
    ).toBe(true)
    expect(
      dominates(pt({ deltaMean: 20, totalTokens: 9, totalDuration: 10, brokenTasks: 1 }), base),
    ).toBe(true)
    expect(
      dominates(pt({ deltaMean: 20, totalTokens: 10, totalDuration: 9, brokenTasks: 1 }), base),
    ).toBe(true)
    expect(
      dominates(pt({ deltaMean: 20, totalTokens: 10, totalDuration: 10, brokenTasks: 0 }), base),
    ).toBe(true)
  })

  it('某轴任一为 null 即跳过：单独 null 与 null 不产生严格优势', () => {
    const withNull = pt({ deltaMean: 20 })
    const withKnown = pt({ deltaMean: 20, totalTokens: 10, totalDuration: 10, brokenTasks: 1 })
    expect(dominates(withNull, withKnown)).toBe(false)
    expect(dominates(withKnown, withNull)).toBe(false)
    // 但 delta 严格更高时，跳过 null 轴仍支配
    expect(dominates(pt({ deltaMean: 21 }), withKnown)).toBe(true)
    // 一侧已知更优、另一侧 null ⇒ 无严格轴
    expect(
      dominates(pt({ deltaMean: 20, totalTokens: 5 }), pt({ deltaMean: 20, totalTokens: 10 })),
    ).toBe(true)
    expect(
      dominates(
        pt({ deltaMean: 20, totalTokens: 10 }),
        pt({ deltaMean: 20, totalTokens: 5, totalDuration: 100 }),
      ),
    ).toBe(false)
  })
})

describe('computeParetoFrontier 边界', () => {
  it('空数组一侧的求和为 0（已定义 ≠ 缺席）', () => {
    const p = computeParetoFrontier([
      rec('empty', {
        deltaMean: 10,
        baselineTokens: [],
        postTokens: [],
        baselineDurations: [],
        postDurations: [],
        brokenTasks: [],
      }),
    ]).groups[0]!.points[0]!
    expect(p.totalTokens).toBe(0)
    expect(p.totalDuration).toBe(0)
    expect(p.brokenTasks).toBe(0)
  })

  it('同 id 去重保留首次出现位置但采用最后一条的值', () => {
    const g = computeParetoFrontier([
      rec('a', { deltaMean: 10 }),
      rec('b', { deltaMean: 20 }),
      rec('a', { deltaMean: 99 }),
    ]).groups[0]!
    expect(g.points.map((p) => p.id)).toEqual(['a', 'b'])
    expect(g.points[0]!.deltaMean).toBe(99)
  })

  it('完全相同的两点互为非支配（相等不支配）', () => {
    const g = computeParetoFrontier([
      rec('x', { deltaMean: 30, baselineTokens: [1], postTokens: [1] }),
      rec('y', { deltaMean: 30, baselineTokens: [1], postTokens: [1] }),
    ]).groups[0]!
    expect(g.frontier.map((p) => p.id).sort()).toEqual(['x', 'y'])
  })

  it('bestScore 同分：token 已知优先于缺失，再比更新时间，再比 id', () => {
    const tied = (id: string, over: Partial<ImprovementRecord>) =>
      computeParetoFrontier([rec(id, { deltaMean: 30, ...over })]).groups[0]!
    // 同分同 token → 较新时间
    const byTime = computeParetoFrontier([
      rec('new', {
        deltaMean: 30,
        timestamp: '2026-12-18T00:00:00Z',
        baselineTokens: [1],
        postTokens: [1],
      }),
      rec('old', {
        deltaMean: 30,
        timestamp: '2026-12-17T00:00:00Z',
        baselineTokens: [1],
        postTokens: [1],
      }),
    ]).groups[0]!
    expect(byTime.bestScore!.id).toBe('new')
    // 同分同 token 同时间 → id 升序
    const byId = computeParetoFrontier([
      rec('z', { deltaMean: 30, baselineTokens: [1], postTokens: [1] }),
      rec('a', { deltaMean: 30, baselineTokens: [1], postTokens: [1] }),
    ]).groups[0]!
    expect(byId.bestScore!.id).toBe('a')
    // token 已知优先于缺失（null 排后）
    const knownWins = computeParetoFrontier([
      rec('unknown', { deltaMean: 30 }),
      rec('known', { deltaMean: 30, baselineTokens: [1], postTokens: [1] }),
    ]).groups[0]!
    expect(knownWins.bestScore!.id).toBe('known')
    expect(tied('single', {}).bestScore!.id).toBe('single')
  })

  it('bestCost 同 token：耗时已知优先、再比 delta 高、再比时间新、再比 id', () => {
    const mk = (id: string, over: Partial<ImprovementRecord> & { deltaMean: number }) =>
      rec(id, { baselineTokens: [10], postTokens: [10], ...over })
    const byDuration = computeParetoFrontier([
      mk('slow', { deltaMean: 50, baselineDurations: [50], postDurations: [50] }),
      mk('fast', { deltaMean: 10, baselineDurations: [5], postDurations: [5] }),
    ]).groups[0]!
    expect(byDuration.bestCost!.id).toBe('fast')
    const nullDurationLoses = computeParetoFrontier([
      mk('none', { deltaMean: 99 }),
      mk('has', { deltaMean: 1, baselineDurations: [7], postDurations: [7] }),
    ]).groups[0]!
    expect(nullDurationLoses.bestCost!.id).toBe('has')
    const byDelta = computeParetoFrontier([
      mk('low', { deltaMean: 10 }),
      mk('high', { deltaMean: 20 }),
    ]).groups[0]!
    expect(byDelta.bestCost!.id).toBe('high')
    const byTime = computeParetoFrontier([
      mk('old', { deltaMean: 10, timestamp: '2026-12-17T00:00:00Z' }),
      mk('new', { deltaMean: 10, timestamp: '2026-12-18T00:00:00Z' }),
    ]).groups[0]!
    expect(byTime.bestCost!.id).toBe('new')
    const byId = computeParetoFrontier([mk('z', { deltaMean: 10 }), mk('a', { deltaMean: 10 })])
      .groups[0]!
    expect(byId.bestCost!.id).toBe('a')
  })

  it('costInvisible 排序：delta 降序、时间新、id 升序，且仅 improved 且两轴均缺', () => {
    const g = computeParetoFrontier([
      rec('old', { deltaMean: 10, verdict: 'improved', timestamp: '2026-12-17T00:00:00Z' }),
      rec('new', { deltaMean: 10, verdict: 'improved', timestamp: '2026-12-18T00:00:00Z' }),
      rec('hi', { deltaMean: 30, verdict: 'improved' }),
      rec('inconclusive', { deltaMean: 99, verdict: 'inconclusive' }),
      rec('regressed', { deltaMean: 98, verdict: 'regressed' }),
      rec('hasDuration', { deltaMean: 97, baselineDurations: [], postDurations: [] }),
      rec('hasTokens', { deltaMean: 96, baselineTokens: [], postTokens: [] }),
    ]).groups[0]!
    expect(g.costInvisible.map((p) => p.id)).toEqual(['hi', 'new', 'old'])
  })

  it('前沿按 delta 降序、缺失 token 排后、时间新、id 升序；groups 按 skill 字典序', () => {
    const g = computeParetoFrontier([
      rec('beta', { skillName: 'zeta', deltaMean: 10 }),
      rec('n1', { skillName: 'alpha', deltaMean: 20, timestamp: '2026-12-18T00:00:00Z' }),
      rec('n2', { skillName: 'alpha', deltaMean: 20, timestamp: '2026-12-17T00:00:00Z' }),
      rec('tok', {
        skillName: 'alpha',
        deltaMean: 20,
        baselineTokens: [1],
        postTokens: [1],
      }),
    ])
    expect(g.groups.map((x) => x.skillName)).toEqual(['alpha', 'zeta'])
    // 三条 alpha 均非支配（不同轴）？ tok 的 delta 相等且 token 更少但 n1/n2 缺 token ⇒ 不支配
    expect(g.groups[0]!.frontier.map((p) => p.id)).toEqual(['tok', 'n1', 'n2'])
  })
})

describe('renderParetoReport 截断与缺省读数', () => {
  it('前沿超过 8 条截断，成本不可见超过 5 条带「等 N 条」', () => {
    const points = Array.from({ length: 10 }, (_, i) =>
      pt({
        id: `p${i}`,
        deltaMean: 10 - i,
        totalTokens: null,
        totalDuration: null,
        verdict: 'improved',
      }),
    )
    const group: ParetoGroup = {
      skillName: 's',
      points,
      frontier: points,
      bestScore: points[0]!,
      bestCost: null,
      costInvisible: points,
    }
    const text = renderParetoReport({ groups: [group] })
    expect(text).toContain('前沿 10/10 条')
    expect(text).toContain('最佳成本 未测得（无 token 读数）')
    expect(text).toContain('… 另 2 条前沿记录未展示')
    expect(text).toContain(
      '成本不可见（improved 但 token 与耗时均缺席，缺席 ≠ 免费）: p0、p1、p2、p3、p4 等 10 条',
    )
    expect(text).not.toContain('（同一条）')
  })

  it('缺失指标显示未测；负 delta 无加号；0 显示 +0.0', () => {
    const p = pt({
      id: 'neg',
      deltaMean: -5,
      totalTokens: null,
      totalDuration: null,
      brokenTasks: null,
    })
    const p2 = pt({
      id: 'zero',
      deltaMean: 0,
      totalTokens: 0,
      totalDuration: 0,
      brokenTasks: 0,
      verdict: 'inconclusive',
    })
    const text = renderParetoReport({
      groups: [
        {
          skillName: 's',
          points: [p, p2],
          frontier: [p, p2],
          bestScore: p,
          bestCost: p2,
          costInvisible: [],
        },
      ],
    })
    expect(text).toContain('前沿 [improved] neg · Δ-5.0 · token 未测 · 耗时 未测 · 弄坏 未测')
    expect(text).toContain('前沿 [inconclusive] zero · Δ+0.0 · token 0 · 耗时 0ms · 弄坏 0')
    expect(text).toContain('最佳分 neg（Δ-5.0；token 未测 · 耗时 未测 · 弄坏 未测）')
    expect(text).toContain('最佳成本 zero（Δ+0.0；token 0 · 耗时 0ms · 弄坏 0）')
  })

  it('合成空组（无点）显示未测得 / 未测得（无 token 读数）', () => {
    const text = renderParetoReport({
      groups: [
        {
          skillName: 'empty',
          points: [],
          frontier: [],
          bestScore: null,
          bestCost: null,
          costInvisible: [],
        },
      ],
    })
    expect(text).toContain(
      '- skill「empty」: 前沿 0/0 条 · 最佳分 未测得 · 最佳成本 未测得（无 token 读数）',
    )
  })
})
