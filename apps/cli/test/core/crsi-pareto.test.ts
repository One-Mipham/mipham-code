import { describe, it, expect } from 'vitest'
import { computeParetoFrontier, dominates, renderParetoReport } from '../../src/core/crsi-pareto'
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

describe('dominates / computeParetoFrontier', () => {
  it('分数更高且 token / 耗时 / 弄坏题都不差 ⇒ 支配', () => {
    const a = computeParetoFrontier([
      rec('a', {
        deltaMean: 40,
        baselineTokens: [40],
        postTokens: [60],
        baselineDurations: [500],
        postDurations: [500],
        brokenTasks: [],
      }),
      rec('b', {
        deltaMean: 30,
        baselineTokens: [50],
        postTokens: [80],
        baselineDurations: [700],
        postDurations: [700],
        brokenTasks: ['t1'],
      }),
    ]).groups[0]!
    const pa = a.points.find((p) => p.id === 'a')!
    const pb = a.points.find((p) => p.id === 'b')!
    expect(dominates(pa, pb)).toBe(true)
    expect(dominates(pb, pa)).toBe(false)
    expect(a.frontier.map((p) => p.id)).toEqual(['a'])
  })

  it('分数更高但 token 更多 ⇒ 互不支配，都在前沿', () => {
    const g = computeParetoFrontier([
      rec('fast', { deltaMean: 40, baselineTokens: [50], postTokens: [50] }),
      rec('cheap', { deltaMean: 30, baselineTokens: [20], postTokens: [30] }),
    ]).groups[0]!
    expect(g.frontier.map((p) => p.id).sort()).toEqual(['cheap', 'fast'])
  })

  it('缺席不作为 0：缺 token 的旧记录不会因「0 成本」支配有成本的记录', () => {
    const g = computeParetoFrontier([
      rec('old', { deltaMean: 30 }),
      rec('new', { deltaMean: 30, baselineTokens: [100], postTokens: [100] }),
    ]).groups[0]!
    expect(g.points.find((p) => p.id === 'old')!.totalTokens).toBeNull()
    expect(g.points.find((p) => p.id === 'new')!.totalTokens).toBe(200)
    expect(g.frontier.map((p) => p.id).sort()).toEqual(['new', 'old'])
  })

  it('token 一侧数组缺席 ⇒ 总量 null（不是把现有那侧当总量）', () => {
    const rec1 = rec('partial', { deltaMean: 10, postTokens: [100] })
    const p = computeParetoFrontier([rec1]).groups[0]!.points[0]!
    expect(p.totalTokens).toBeNull()
    expect(p.totalDuration).toBeNull()
    expect(p.brokenTasks).toBeNull()
  })

  it('弄坏题少者在等分数时支配多者', () => {
    const g = computeParetoFrontier([
      rec('broken', { deltaMean: 20, brokenTasks: ['t1', 't2'] }),
      rec('clean', { deltaMean: 20, brokenTasks: [] }),
    ]).groups[0]!
    expect(g.frontier.map((p) => p.id)).toEqual(['clean'])
  })

  it('同一份台账按 skill 分组，跨 skill 不互相支配', () => {
    const report = computeParetoFrontier([
      rec('a', { skillName: 'alpha', deltaMean: 50 }),
      rec('b', { skillName: 'beta', deltaMean: 10 }),
    ])
    expect(report.groups.map((g) => g.skillName)).toEqual(['alpha', 'beta'])
    expect(report.groups[0]!.frontier.map((p) => p.id)).toEqual(['a'])
    expect(report.groups[1]!.frontier.map((p) => p.id)).toEqual(['b'])
  })

  it('同 id 多行取最新（去重）', () => {
    const g = computeParetoFrontier([
      rec('dup', { deltaMean: 10, timestamp: '2026-12-17T00:00:00Z' }),
      rec('dup', { deltaMean: 90, timestamp: '2026-12-17T01:00:00Z' }),
    ]).groups[0]!
    expect(g.points).toHaveLength(1)
    expect(g.points[0]!.deltaMean).toBe(90)
  })
})

describe('computeParetoFrontier 汇总读数', () => {
  it('最佳分 / 最佳成本 / 成本不可见的 improved', () => {
    const report = computeParetoFrontier([
      rec('best-score', {
        deltaMean: 60,
        verdict: 'improved',
        baselineTokens: [100],
        postTokens: [100],
        baselineDurations: [1000],
        postDurations: [1000],
      }),
      rec('best-cost', {
        deltaMean: 15,
        verdict: 'inconclusive',
        baselineTokens: [10],
        postTokens: [10],
      }),
      rec('invisible', { deltaMean: 25, verdict: 'improved' }),
      rec('half-cost', {
        deltaMean: 20,
        verdict: 'improved',
        baselineDurations: [100],
        postDurations: [100],
      }),
    ]).groups[0]!
    expect(report.bestScore!.id).toBe('best-score')
    expect(report.bestCost!.id).toBe('best-cost')
    expect(report.bestCost!.totalTokens).toBe(20)
    // 只缺 token/耗时两项都缺才算成本不可见；half-cost 有耗时 ⇒ 不在列表。
    expect(report.costInvisible.map((p) => p.id)).toEqual(['invisible'])
  })

  it('无 token 读数 ⇒ bestCost null；无记录 ⇒ 空 groups', () => {
    const g = computeParetoFrontier([rec('x', { deltaMean: 30 })]).groups[0]!
    expect(g.bestCost).toBeNull()
    expect(g.bestScore!.id).toBe('x')
    expect(computeParetoFrontier([]).groups).toEqual([])
  })
})

describe('renderParetoReport', () => {
  it('空台账明说未测得，仍带只读声明', () => {
    const text = renderParetoReport(computeParetoFrontier([]))
    expect(text).toContain('### 多指标 Pareto 视图（只读 · AlphaEvolve）')
    expect(text).toContain('暂无改进记录（未测得）')
    expect(text).toContain('缺席不补 0')
  })

  it('渲染前沿、最佳分/最佳成本、成本不可见与「同一条」', () => {
    const report = computeParetoFrontier([
      rec('same', {
        deltaMean: 50,
        baselineTokens: [50],
        postTokens: [50],
        baselineDurations: [100],
        postDurations: [100],
        brokenTasks: [],
        origin: 'prose',
      }),
      rec('slow', {
        deltaMean: 30,
        baselineTokens: [10],
        postTokens: [10],
      }),
      rec('inv', { deltaMean: 20 }),
    ])
    const text = renderParetoReport(report)
    expect(text).toContain('skill「research」: 前沿 2/3 条')
    expect(text).toContain('最佳分 same')
    expect(text).toContain('最佳成本 slow')
    expect(text).toContain(
      '前沿 [improved] same · Δ+50.0 · token 100 · 耗时 200ms · 弄坏 0 · origin prose',
    )
    expect(text).toContain('成本不可见')
    expect(text).toContain('inv')
    // 最佳分与最佳成本是同一条时明确标注
    const sameText = renderParetoReport(
      computeParetoFrontier([
        rec('only', {
          deltaMean: 50,
          baselineTokens: [10],
          postTokens: [10],
          baselineDurations: [100],
          postDurations: [100],
        }),
      ]),
    )
    expect(sameText).toContain('（同一条）')
  })
})
