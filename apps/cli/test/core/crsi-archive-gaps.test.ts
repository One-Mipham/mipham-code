import { describe, it, expect } from 'vitest'
import {
  computeArchiveWeights,
  findBestBranch,
  findSteppingStones,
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

describe('computeArchiveWeights —— postScore 过滤与排序', () => {
  it('过滤非数值/NaN/Infinity，只对有限数字求均分', () => {
    const w = computeArchiveWeights([
      rec({
        id: 'x',
        postScores: [10, 'bad' as never, null as never, Number.NaN, Number.POSITIVE_INFINITY],
      }),
    ])[0]!
    expect(w.score).toBe(10)
    expect(w.weight).toBe(10)
  })

  it('非数组或全无效 postScores 得 null；负数分数按 max(1, score) 取 1', () => {
    const w = computeArchiveWeights([
      rec({ id: 'a', postScores: 'nope' as never }),
      rec({ id: 'b', postScores: [Number.NaN] }),
      rec({ id: 'c', postScores: [-5] }),
    ])
    const by = Object.fromEntries(w.map((x) => [x.id, x]))
    expect(by.a!.score).toBeNull()
    expect(by.b!.score).toBeNull()
    expect(by.c!.score).toBe(-5)
    expect(by.c!.weight).toBe(1)
  })

  it('children 只统计字符串 parentId；空 changeSet/无 skillName 不写可选键', () => {
    const w = computeArchiveWeights([
      rec({ id: 'root', parentId: null }),
      rec({ id: 'child', parentId: 'root', skillName: undefined, changeSet: [] }),
    ])
    const by = Object.fromEntries(w.map((x) => [x.id, x]))
    expect(by.root!.children).toBe(1)
    expect(by.child!.children).toBe(0)
    expect(by.child).not.toHaveProperty('skillName')
    expect(by.child).not.toHaveProperty('filePath')
  })

  it('按权重降序，同权重按 id；无权重节点排在最后并按 id 排序', () => {
    const w = computeArchiveWeights([
      rec({ id: 'z', postScores: [10] }),
      rec({ id: 'a', postScores: [10] }),
      rec({ id: 'n2', postScores: [] }),
      rec({ id: 'n1', postScores: [] }),
      rec({ id: 'high', postScores: [50] }),
    ])
    expect(w.map((x) => x.id)).toEqual(['high', 'a', 'z', 'n1', 'n2'])
  })
})

describe('findSteppingStones —— 谱系与 problemKey 回退细节', () => {
  it('沿多代谱系收集后续 improved，去重排序；忽略同时间/更早时间', () => {
    const records = [
      rec({ id: 'root', verdict: 'regressed', timestamp: '2026-12-17T00:00:00Z' }),
      rec({
        id: 'mid',
        parentId: 'root',
        verdict: 'inconclusive',
        timestamp: '2026-12-17T01:00:00Z',
      }),
      rec({ id: 'b', parentId: 'mid', verdict: 'improved', timestamp: '2026-12-17T02:00:00Z' }),
      rec({ id: 'a', parentId: 'root', verdict: 'improved', timestamp: '2026-12-17T03:00:00Z' }),
      rec({ id: 'same', parentId: 'root', verdict: 'improved', timestamp: '2026-12-17T00:00:00Z' }),
    ]
    const stones = findSteppingStones(records)
    const rootStone = stones.find((s) => s.recordId === 'root')!
    expect(rootStone.reason).toBe('lineage')
    expect(rootStone.laterImprovedIds).toEqual(['a', 'b'])
    const midStone = stones.find((s) => s.recordId === 'mid')!
    expect(midStone.laterImprovedIds).toEqual(['b'])
  })

  it('谱系后代没有后续 improved 时仍可走 problemKey 回退', () => {
    const records = [
      rec({
        id: 'r',
        parentId: null,
        verdict: 'regressed',
        problemKey: 'k',
        timestamp: '2026-12-17T02:00:00Z',
      }),
      rec({
        id: 'child',
        parentId: 'r',
        verdict: 'improved',
        timestamp: '2026-12-17T01:00:00Z',
      }),
      rec({
        id: 'later',
        verdict: 'improved',
        problemKey: 'k',
        timestamp: '2026-12-17T03:00:00Z',
      }),
    ]
    const stone = findSteppingStones(records).find((s) => s.recordId === 'r')!
    expect(stone.reason).toBe('problemKey')
    expect(stone.laterImprovedIds).toEqual(['later'])
  })

  it('有谱系后续 improved 时不再走 problemKey；记录字段缺席时不写可选键', () => {
    const records = [
      rec({
        id: 'r',
        verdict: 'inconclusive',
        problemKey: 'k',
        skillName: undefined,
        changeSet: [],
        timestamp: '2026-12-17T00:00:00Z',
      }),
      rec({ id: 'lin', parentId: 'r', verdict: 'improved', timestamp: '2026-12-17T01:00:00Z' }),
      rec({ id: 'pk', verdict: 'improved', problemKey: 'k', timestamp: '2026-12-17T02:00:00Z' }),
    ]
    const stone = findSteppingStones(records).find((s) => s.recordId === 'r')!
    expect(stone.reason).toBe('lineage')
    expect(stone.laterImprovedIds).toEqual(['lin'])
    expect(stone).not.toHaveProperty('skillName')
    expect(stone).not.toHaveProperty('filePath')
  })

  it('没有 problemKey 的记录不参与回退；无后续 improved 不产出', () => {
    expect(
      findSteppingStones([
        rec({ id: 'a', verdict: 'regressed' }),
        rec({ id: 'b', verdict: 'improved' }),
      ]),
    ).toEqual([])
  })

  it('结果按后续 improved 数量降序、同数量按 recordId', () => {
    const records = [
      rec({ id: 'z', verdict: 'regressed', problemKey: 'k1', timestamp: '2020-01-01T00:00:00Z' }),
      rec({ id: 'a', verdict: 'regressed', problemKey: 'k2', timestamp: '2020-01-01T00:00:00Z' }),
      rec({ id: 'b', verdict: 'improved', problemKey: 'k1', timestamp: '2021-01-01T00:00:00Z' }),
      rec({ id: 'c', verdict: 'improved', problemKey: 'k2', timestamp: '2021-01-01T00:00:00Z' }),
      rec({ id: 'd', verdict: 'improved', problemKey: 'k1', timestamp: '2022-01-01T00:00:00Z' }),
    ]
    expect(findSteppingStones(records).map((s) => [s.recordId, s.laterImprovedIds.length])).toEqual(
      [
        ['z', 2],
        ['a', 1],
      ],
    )
  })
})

describe('findBestBranch —— 平局、链与上限', () => {
  it('分数并列时时间晚者优先，再按 id 升序', () => {
    const a = findBestBranch(
      [
        rec({ id: 'b', postScores: [80], timestamp: '2026-01-01T00:00:00Z' }),
        rec({ id: 'a', postScores: [80], timestamp: '2026-01-02T00:00:00Z' }),
      ],
      [],
    )!
    expect(a.id).toBe('a')
    const b = findBestBranch(
      [
        rec({ id: 'b', postScores: [80], timestamp: '2026-01-01T00:00:00Z' }),
        rec({ id: 'a', postScores: [80], timestamp: '2026-01-01T00:00:00Z' }),
      ],
      [],
    )!
    expect(b.id).toBe('a')
  })

  it('沿 record → decision → record 回溯，父 record 的 score 可为 null', () => {
    const records = [
      rec({ id: 'root', parentId: 'd2', postScores: [] }),
      rec({ id: 'child', parentId: 'root', postScores: [95] }),
    ]
    const decisions = [dec({ id: 'd2', parentId: null })]
    const best = findBestBranch(records, decisions)!
    expect(best.chain.map((n) => [n.id, n.kind, n.score])).toEqual([
      ['child', 'record', 95],
      ['root', 'record', null],
      ['d2', 'decision', null],
    ])
  })

  it('链在环路处停止，且长度上限为 50', () => {
    const cyc = findBestBranch(
      [
        rec({ id: 'a', parentId: 'b', postScores: [60] }),
        rec({ id: 'b', parentId: 'a', postScores: [] }),
      ],
      [],
    )!
    expect(cyc.chain.map((n) => n.id)).toEqual(['a', 'b'])

    const records: ImprovementRecord[] = []
    for (let i = 0; i < 60; i++) {
      records.push(
        rec({
          id: `r${i}`,
          parentId: i === 0 ? null : `r${i - 1}`,
          postScores: i === 59 ? [100] : [],
          timestamp: '',
        }),
      )
    }
    const long = findBestBranch(records, [])!
    expect(long.chain).toHaveLength(50)
    expect(long.timestamp).toBe('')
  })

  it('无 skillName/verdict 时不写可选键，返回节点不含它们', () => {
    const best = findBestBranch(
      [rec({ id: 'x', postScores: [70], skillName: undefined, verdict: undefined as never })],
      [],
    )!
    expect(best).not.toHaveProperty('skillName')
    expect(best.chain[0]).not.toHaveProperty('skillName')
    expect(best.chain[0]).not.toHaveProperty('verdict')
  })
})

describe('renderArchiveReport —— 分支覆盖', () => {
  it('只有决定台账时仍渲染，并为无记录的 skill 建行', () => {
    const out = renderArchiveReport(
      [],
      [
        dec({
          id: 'd1',
          source: 'human',
          decision: 'approved',
          outcome: 'merge-failed',
          filePath: undefined,
        }),
        dec({ id: 'd2', source: 'gate', decision: 'approved', filePath: undefined }),
      ],
    )
    expect(out).toContain('测量节点 0 · 决定 2')
    expect(out).toContain('（未标 skill）: 测量 0')
    expect(out).toContain('批准 1（merged 0）')
    expect(out).toContain('闸拒 0')
    expect(out).toContain('暂无可评分分支')
    expect(out).toContain('暂无目标记录')
    expect(out).toContain('未发现（按 parentId 谱系 / problemKey 回退）')
    expect(out).toContain('暂无可计算权重')
  })

  it('决定按 id 关联记录的 skillName，其次按 filePath 关联', () => {
    const records = [
      rec({ id: 'r1', skillName: 'alpha', changeSet: ['f/a'] }),
      rec({ id: 'r2', skillName: 'beta', changeSet: ['f/b'] }),
    ]
    const decisions = [
      dec({ id: 'r1', filePath: 'f/b' }),
      dec({ id: 'd-by-file', filePath: 'f/b', source: 'human', decision: 'rejected' }),
      dec({ id: 'd-gate', filePath: 'f/a', source: 'gate', decision: 'rejected' }),
    ]
    const out = renderArchiveReport(records, decisions)
    expect(out).toContain(
      'alpha: 测量 1（improved 0 / regressed 0 / inconclusive 1）· 批准 1（merged 1）· 拒绝 0 · 闸拒 1',
    )
    expect(out).toContain(
      'beta: 测量 1（improved 0 / regressed 0 / inconclusive 1）· 批准 0（merged 0）· 拒绝 1 · 闸拒 0',
    )
  })

  it('gate 来源的 approved 不计入人类批准；human rejected 不计 merged', () => {
    const out = renderArchiveReport(
      [],
      [
        dec({ id: 'g', source: 'gate', decision: 'approved' }),
        dec({ id: 'h', source: 'human', decision: 'rejected', outcome: 'merged' }),
      ],
    )
    expect(out).toContain(
      '（未标 skill）: 测量 0（improved 0 / regressed 0 / inconclusive 0）· 批准 0（merged 0）· 拒绝 1 · 闸拒 0',
    )
  })

  it('目标读数按次数降序，fmt 带 skillName，最多列 3 个', () => {
    const records = [
      rec({ id: 'r1', changeSet: ['f/most'], skillName: 's1' }),
      rec({ id: 'r2', changeSet: ['f/most'], skillName: 's2' }),
      rec({ id: 'r3', changeSet: ['f/least'], skillName: undefined }),
      rec({ id: 'r4', changeSet: ['f/zero'], skillName: 's4' }),
    ]
    const decisions = [
      dec({ id: 'd1', filePath: 'f/most' }),
      dec({ id: 'd2', filePath: 'f/most' }),
      dec({ id: 'd3', filePath: 'f/least' }),
    ]
    const out = renderArchiveReport(records, decisions)
    expect(out).toContain('探索最多: f/most（s1）：2 次测量 / 2 次决定')
    // 无 skillName 的目标不显示括号
    expect(out).toMatch(/探索最少: .*f\/least：1 次测量 \/ 1 次决定/)
  })

  it('最佳分支渲染 record(score) 链、decision/unknown 节点与时间未标', () => {
    const records = [
      rec({ id: 'base', parentId: 'dec1', postScores: [], timestamp: '' }),
      rec({
        id: 'best',
        parentId: 'base',
        postScores: [88],
        skillName: 'sk',
        timestamp: '',
        verdict: 'improved',
      }),
    ]
    const decisions = [dec({ id: 'dec1', parentId: 'ghost' })]
    const out = renderArchiveReport(records, decisions)
    expect(out).toContain('best（sk） post 均分 88.0 · 时间未标')
    expect(out).toContain(
      '谱系: best（post 88.0） ← base（record） ← dec1（decision） ← ghost（unknown）',
    )
  })

  it('踏脚石与权重的省略与格式', () => {
    const records: ImprovementRecord[] = []
    for (let i = 0; i < 12; i++) {
      records.push(
        rec({
          id: `s${String(i).padStart(2, '0')}`,
          verdict: 'regressed',
          problemKey: 'k',
          skillName: i % 2 === 0 ? 'sk' : undefined,
          changeSet: [],
        }),
      )
    }
    records.push(
      rec({
        id: 'imp',
        verdict: 'improved',
        problemKey: 'k',
        timestamp: '2099-01-01T00:00:00Z',
        postScores: [90],
        skillName: undefined,
      }),
    )
    const out = renderArchiveReport(records, [])
    // 只列前 10 个踏脚石
    expect(out).toContain('s00 [regressed] · sk → 后续 improved: imp（problemKey 回退）')
    expect(out).toContain('s01 [regressed] → 后续 improved: imp（problemKey 回退）')
    expect(out).not.toContain('s10 [regressed]')
    expect(out).toContain('· post 均分 90.0 · 子代 0 · 权重 90.00')
  })

  it('多个有 weight 节点最多列 5 个', () => {
    const records = Array.from({ length: 7 }, (_, i) =>
      rec({ id: `n${i}`, postScores: [i + 1], skillName: `s${i}` }),
    )
    const out = renderArchiveReport(records, [])
    expect(out).toContain('n6 · s6')
    expect(out).not.toContain('n1 · s1')
  })

  it('记录谱系计数：null 显式根 / string 已标 / undefined 未标，决定 parentId 单列', () => {
    const records = [
      rec({ id: 'a', parentId: null }),
      rec({ id: 'b', parentId: 'a' }),
      rec({ id: 'c', parentId: undefined }),
    ]
    const decisions = [dec({ id: 'd', parentId: undefined }), dec({ id: 'e', parentId: 'a' })]
    const out = renderArchiveReport(records, decisions)
    expect(out).toContain('记录谱系已标 2（显式根 1）· 未标 1')
    expect(out).toContain('决定带谱系 1')
  })
})
