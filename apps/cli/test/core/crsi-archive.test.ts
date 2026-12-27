import { describe, it, expect } from 'vitest'
import {
  computeArchiveWeights,
  computeCladeProductivity,
  findSteppingStones,
  findBestBranch,
  renderArchiveReport,
} from '../../src/core/crsi-archive'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-17T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

const dec = (over: Partial<CrsiDecision> & { id: string }): CrsiDecision =>
  ({
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    timestamp: '2026-12-17T00:00:00Z',
    ...over,
  }) as CrsiDecision

describe('computeArchiveWeights（DGM 性能 × 1/(1+子代)）', () => {
  it('分数越高权重越大；子代越多权重越低；无 postScores 为 null', () => {
    const records = [
      rec({ id: 'root', parentId: null, postScores: [80] }),
      rec({ id: 'c1', parentId: 'root', postScores: [90] }),
      rec({ id: 'c2', parentId: 'root', postScores: [70] }),
      rec({ id: 'old', postScores: [] }),
    ]
    const w = computeArchiveWeights(records)
    const byId = Object.fromEntries(w.map((x) => [x.id, x]))
    expect(byId.c1?.weight).toBe(90)
    expect(byId.c2?.weight).toBe(70)
    expect(byId.root?.children).toBe(2)
    expect(byId.root?.weight).toBeCloseTo(80 / 3)
    expect(byId.old?.score).toBeNull()
    expect(byId.old?.weight).toBeNull()
    expect(w.findIndex((x) => x.id === 'c1')).toBeLessThan(w.findIndex((x) => x.id === 'c2'))
    expect(w[w.length - 1]!.id).toBe('old')
  })

  it('零分节点仍有最低性能项 1（不会永远无机会）', () => {
    const w = computeArchiveWeights([rec({ id: 'zero', postScores: [0] })]).find(
      (x) => x.id === 'zero',
    )!
    expect(w.score).toBe(0)
    expect(w.weight).toBe(1)
  })
})

describe('findSteppingStones（只提示，不删不批）', () => {
  it('无收益但是后续 improved 的谱系祖先 ⇒ lineage', () => {
    const records = [
      rec({ id: 'a', verdict: 'inconclusive', timestamp: '2026-12-17T00:00:00Z' }),
      rec({
        id: 'b',
        parentId: 'a',
        verdict: 'improved',
        timestamp: '2026-12-17T01:00:00Z',
      }),
    ]
    const stones = findSteppingStones(records)
    expect(stones).toHaveLength(1)
    expect(stones[0]).toMatchObject({
      recordId: 'a',
      reason: 'lineage',
      laterImprovedIds: ['b'],
    })
  })

  it('无谱系时按 problemKey 回退；没有后续 improved 则不算', () => {
    const records = [
      rec({ id: 'c', verdict: 'regressed', problemKey: 'k1', timestamp: '2026-12-17T00:00:00Z' }),
      rec({
        id: 'd',
        verdict: 'improved',
        problemKey: 'k1',
        timestamp: '2026-12-17T01:00:00Z',
      }),
      rec({ id: 'e', verdict: 'inconclusive', problemKey: 'k2' }),
    ]
    const stones = findSteppingStones(records)
    expect(stones.map((s) => [s.recordId, s.reason])).toEqual([['c', 'problemKey']])
  })
})

describe('findBestBranch / renderArchiveReport', () => {
  it('最佳分支沿 parentId 回溯（record → decision → 未知）', () => {
    const records = [
      rec({ id: 'base', postScores: [60] }),
      rec({ id: 'best', parentId: 'd1', postScores: [95] }),
    ]
    const decisions = [dec({ id: 'd1', parentId: 'p0' })]
    const best = findBestBranch(records, decisions)!
    expect(best.id).toBe('best')
    expect(best.score).toBe(95)
    expect(best.chain.map((n) => [n.id, n.kind])).toEqual([
      ['best', 'record'],
      ['d1', 'decision'],
      ['p0', 'unknown'],
    ])
  })

  it('没有带 postScores 的记录 ⇒ 不出最佳分支', () => {
    expect(findBestBranch([rec({ id: 'x', postScores: [] })], [])).toBeNull()
  })

  it('报告：空台账明说没有记录', () => {
    expect(renderArchiveReport([], [])).toContain('暂无改进或决定台账记录')
  })

  it('报告：按 skill 接受/拒绝、探索目标、最佳分支、踏脚石与权重', () => {
    const records = [
      rec({
        id: 'r-root',
        parentId: null,
        postScores: [70],
        verdict: 'inconclusive',
      }),
      rec({
        id: 'r-child',
        parentId: 'r-root',
        postScores: [90],
        verdict: 'improved',
        timestamp: '2026-12-17T02:00:00Z',
      }),
      rec({ id: 'legacy', skillName: 'tdd', changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'] }),
    ]
    const decisions = [
      dec({ id: 'r-child' }),
      dec({
        id: 'rej',
        decision: 'rejected',
        outcome: undefined,
        filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
      }),
      dec({ id: 'g', source: 'gate', decision: 'rejected', outcome: undefined }),
    ]
    const out = renderArchiveReport(records, decisions)
    expect(out).toContain('### Archive（只读 · DGM/AIDE² 谱系）')
    expect(out).toContain('未标 1（旧记录/未标，不等于根）')
    expect(out).toContain('safe-coding: 测量 2')
    expect(out).toContain('批准 1（merged 1）')
    expect(out).toContain('闸拒 1')
    expect(out).toContain('探索最多')
    expect(out).toContain('r-child（post 90.0）')
    expect(out).toContain('谱系: r-child')
    expect(out).toContain('踏脚石候选')
    expect(out).toContain('r-root')
    expect(out).toContain('谱系权重建议')
    expect(out).toContain('子代 1')
  })
})

describe('computeCladeProductivity（ClinEvolve–Lineage 支系生产力，只读）', () => {
  it('支系均值 Δ 汇总自身与全部后代；自身非 improved 但支系有 improved 可辨', () => {
    const records = [
      rec({
        id: 'root',
        parentId: null,
        deltaMean: 10,
        verdict: 'inconclusive',
      }),
      rec({
        id: 'child',
        parentId: 'root',
        deltaMean: 30,
        verdict: 'improved',
        timestamp: '2026-12-17T01:00:00Z',
      }),
      rec({
        id: 'grand',
        parentId: 'child',
        deltaMean: 20,
        verdict: 'inconclusive',
        timestamp: '2026-12-17T02:00:00Z',
      }),
    ]
    const rows = computeCladeProductivity(records)
    const root = rows.find((x) => x.id === 'root')!
    expect(root.cladeSize).toBe(3)
    expect(root.measured).toBe(3)
    expect(root.improved).toBe(1)
    expect(root.regressed).toBe(0)
    expect(root.inconclusive).toBe(2)
    expect(root.descendantMeasured).toBe(2)
    expect(root.descendantImproved).toBe(1)
    expect(root.meanDeltaMean).toBeCloseTo(20)
    const child = rows.find((x) => x.id === 'child')!
    expect(child.measured).toBe(2)
    expect(child.descendantMeasured).toBe(1)
    expect(child.descendantImproved).toBe(0)
    expect(child.meanDeltaMean).toBeCloseTo(25)
    const out = renderArchiveReport(records, [])
    expect(out).toContain('支系生产力')
    expect(out).toContain('自身非 improved 但支系有 improved')
  })

  it('选择对比：自身最高但拖累支系的节点 vs 支系最高；只读不改选', () => {
    const records = [
      rec({
        id: 'A',
        parentId: null,
        deltaMean: 50,
        verdict: 'improved',
        timestamp: '2026-12-17T00:00:00Z',
      }),
      rec({
        id: 'a1',
        parentId: 'A',
        deltaMean: -50,
        verdict: 'inconclusive',
        timestamp: '2026-12-17T01:00:00Z',
      }),
      rec({
        id: 'a2',
        parentId: 'A',
        deltaMean: -50,
        verdict: 'inconclusive',
        timestamp: '2026-12-17T02:00:00Z',
      }),
      rec({
        id: 'B',
        parentId: null,
        deltaMean: 20,
        verdict: 'improved',
        timestamp: '2026-12-17T03:00:00Z',
      }),
      rec({
        id: 'b1',
        parentId: 'B',
        deltaMean: 18,
        verdict: 'improved',
        timestamp: '2026-12-17T04:00:00Z',
      }),
    ]
    const out = renderArchiveReport(records, [])
    expect(out).toContain('贪心最高自身 Δ = A（50.0）')
    expect(out).toContain('支系最高均值 Δ = B（19.0）')
    expect(out).toContain('不同；只读，不自动改选父代')
  })

  it('决定节点可作支系祖先；未标谱系不冒充支系', () => {
    const records = [
      rec({
        id: 'r1',
        parentId: 'd1',
        deltaMean: 30,
        verdict: 'improved',
      }),
    ]
    const decisions = [dec({ id: 'd1', parentId: null })]
    const rows = computeCladeProductivity(records, decisions)
    const d = rows.find((x) => x.id === 'd1')!
    expect(d.kind).toBe('decision')
    expect(d.ownDeltaMean).toBeNull()
    expect(d.cladeSize).toBe(2)
    expect(d.measured).toBe(1)
    expect(d.improved).toBe(1)
    const out = renderArchiveReport([rec({ id: 'old' })], [])
    expect(out).toContain('暂无带 parentId 的谱系链接')
  })
})
