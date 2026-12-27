import { describe, it, expect } from 'vitest'
import {
  renderZeroEffectReport,
  summarizeZeroEffect,
  type ZeroEffectSummary,
} from '../../src/core/crsi-zero-effect'
import type {
  ClauseEffect,
  CrsiDecision,
  ImprovementRecord,
} from '../../src/core/improvement-track'

const effect = (over: Partial<ClauseEffect> = {}): ClauseEffect => ({
  clauseLines: 1,
  clauseChars: 8,
  clauseHash: 'hash1',
  activated: true,
  baselineWrongSeen: 0.2,
  postWrongSeen: 0.2,
  wrongSeenDelta: 0,
  benefit: 'unchanged',
  ...over,
})

const record = (
  id: string,
  clauseEffect: ClauseEffect | undefined,
  over: Partial<ImprovementRecord> = {},
): ImprovementRecord => ({
  id,
  timestamp: '2026-12-01T00:00:00.000Z',
  skillName: 'tdd',
  changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
  causal: true,
  baselineScores: [50],
  postScores: [50],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  origin: 'prose',
  ...(clauseEffect ? { clauseEffect } : {}),
  ...over,
})

const decision = (id: string, over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id,
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  timestamp: '2026-12-02T00:00:00.000Z',
  ...over,
})

describe('summarizeZeroEffect', () => {
  it('空输入：已合并 0 条且报表明确未测得，不把未测得当零效果', () => {
    const summary = summarizeZeroEffect([], [])
    expect(summary).toMatchObject({
      mergedDecisions: 0,
      mergedWithRecord: 0,
      mergedWithoutRecord: 0,
      zeroEffect: 0,
      notActivated: 0,
      unchanged: 0,
    })
    const out = renderZeroEffectReport(summary)
    expect(out).toContain('### 零效果统计')
    expect(out).toContain('暂无已合并决定')
    expect(out).toContain('未测得')
  })

  it('已合并决定按 clauseEffect 分类：未激活 + 已激活未变 = 零效果，其余分开', () => {
    const records = [
      record('r1', effect({ activated: false })), // 未激活 → 零效果
      record('r2', effect({ benefit: 'unchanged' })), // 已激活未变 → 零效果
      record('r3', effect({ benefit: 'benefited' })),
      record('r4', effect({ benefit: 'worsened', wrongSeenDelta: 0.1 })),
      record('r5', effect({ benefit: 'unmeasured', wrongSeenDelta: null })),
      record('r6', undefined), // 无 clauseEffect → 未测得
      record('r8', effect({ benefit: 'benefited' })), // 被拒：不计
      record('r9', effect({ benefit: 'benefited' })), // 合并失败：不计
    ]
    const decisions = [
      decision('r1'),
      decision('r2'),
      decision('r3'),
      decision('r4'),
      decision('r5'),
      decision('r6'),
      decision('r7'), // 已合并但无测量记录
      decision('r8', { decision: 'rejected', outcome: undefined }),
      decision('r9', { outcome: 'merge-failed' }),
    ]
    const summary = summarizeZeroEffect(records, decisions)
    expect(summary).toMatchObject({
      mergedDecisions: 7,
      mergedWithRecord: 6,
      mergedWithoutRecord: 1,
      zeroEffect: 2,
      notActivated: 1,
      unchanged: 1,
      benefited: 1,
      worsened: 1,
      unmeasured: 1,
      noClauseEffect: 1,
    })
    expect(summary.zeroRows.map((r) => [r.id, r.kind])).toEqual([
      ['r1', 'not-activated'],
      ['r2', 'unchanged'],
    ])
    const out = renderZeroEffectReport(summary)
    expect(out).toContain('零效果 2 条（未激活 1 · 已激活但未变 1）')
    expect(out).toContain('benefited 1 · worsened 1 · unmeasured 1 · 无 clauseEffect 1')
    expect(out).toContain('r1 [tdd] kind=not-activated')
    expect(out).toContain('r2 [tdd] kind=unchanged')
    expect(out).not.toContain('r3 [tdd]')
  })

  it('未激活优先于 benefit；最新决定与最新记录胜出；未合并记录不算 accepted', () => {
    const records = [
      record('a', effect({ activated: false, benefit: 'benefited' }), {
        timestamp: '2026-12-01T00:00:00.000Z',
      }),
      record('b', effect({ benefit: 'unchanged' }), {
        timestamp: '2026-12-01T00:00:00.000Z',
      }),
      record('b', effect({ benefit: 'benefited' }), {
        timestamp: '2026-12-02T00:00:00.000Z',
      }),
      record('c', effect({ benefit: 'benefited' })),
      record('d', effect({ benefit: 'benefited' })),
    ]
    const decisions = [
      decision('a'),
      decision('b'),
      decision('c'),
      decision('c', { decision: 'rejected', outcome: undefined }), // 后来被拒 → 最新决定不是批准合并
      decision('d', { decision: 'rejected', outcome: undefined }),
      decision('d'), // 后来批准合并 → 最新是 accepted
    ]
    const summary = summarizeZeroEffect(records, decisions)
    expect(summary.zeroRows.map((r) => [r.id, r.kind])).toEqual([['a', 'not-activated']])
    expect(summary.mergedDecisions).toBe(3) // a, b, d
    expect(summary.benefited).toBe(2) // b（最新记录 benefited）, d
    expect(summary.unchanged).toBe(0)
  })

  it('零效果明细超过 5 条时显式省略计数', () => {
    const records = Array.from({ length: 7 }, (_, i) =>
      record(`r${i}`, effect({ benefit: 'unchanged' })),
    )
    const decisions = records.map((r) => decision(r.id))
    const summary: ZeroEffectSummary = summarizeZeroEffect(records, decisions)
    const out = renderZeroEffectReport(summary)
    expect(out).toContain('… 另有 2 条零效果未列出')
  })
})
