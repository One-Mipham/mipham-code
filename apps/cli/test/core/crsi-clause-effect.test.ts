import { describe, it, expect } from 'vitest'
import {
  CLAUSE_EFFECT_LIST_LIMIT,
  computeClauseEffect,
  extractChangedClauseLines,
  renderClauseEffectReport,
  summarizeClauseEffects,
} from '../../src/core/crsi-clause-effect'
import { buildImprovementReport } from '../../src/core/improvement-track'
import type { ClauseEffect, ImprovementRecord } from '../../src/core/improvement-track'
import type { FailureComposition } from '../../src/core/task-performance'

function comp(over: Partial<FailureComposition> = {}): FailureComposition {
  const base: FailureComposition = { passed: 8, wrong: 2, truncated: 0, uncertain: 0, seen: 10 }
  const merged = { ...base, ...over }
  if (over.seen === undefined) merged.seen = merged.passed + merged.wrong
  return merged
}

function effect(over: Partial<ClauseEffect> = {}): ClauseEffect {
  return {
    clauseLines: 1,
    clauseChars: 10,
    clauseHash: 'abcdef0123456789',
    activated: true,
    baselineWrongSeen: 0.2,
    postWrongSeen: 0.1,
    wrongSeenDelta: -0.1,
    benefit: 'benefited',
    ...over,
  }
}

let seq = 0
function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  seq += 1
  const n = String(seq).padStart(2, '0')
  return {
    id: `ce-${n}`,
    timestamp: `2026-12-18T05:${n}:00.000Z`,
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
    causal: true,
    baselineScores: [40, 40, 40],
    postScores: [60, 60, 60],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

describe('extractChangedClauseLines', () => {
  it('extracts added lines, ignores unchanged/removed/blank lines, trims and handles CRLF', () => {
    const old = '---\nname: x\n---\n\n老条款\n保留行\n'
    const next = '---\r\nname: x\r\n---\r\n\r\n  新条款  \r\n保留行\r\n另一条新增\r\n'
    expect(extractChangedClauseLines(old, next)).toEqual(['新条款', '另一条新增'])
  })

  it('uses multiset counts so duplicated lines are only counted when added', () => {
    expect(extractChangedClauseLines('dup\nkeep', 'dup\nkeep\ndup')).toEqual(['dup'])
    expect(extractChangedClauseLines('dup\ndup', 'dup')).toEqual([])
  })

  it('returns empty array for identical content or deletions only', () => {
    expect(extractChangedClauseLines('a\nb', 'a\nb')).toEqual([])
    expect(extractChangedClauseLines('a\nb', 'a')).toEqual([])
    expect(extractChangedClauseLines('', '   \n  ')).toEqual([])
  })

  it('treats an empty original as all-added', () => {
    expect(extractChangedClauseLines('', '第一条\n第二条')).toEqual(['第一条', '第二条'])
  })
})

describe('computeClauseEffect', () => {
  it('returns null when there is no added/changed clause line', () => {
    expect(
      computeClauseEffect({
        originalContent: '同一段',
        newContent: '同一段',
      }),
    ).toBeNull()
    expect(
      computeClauseEffect({
        originalContent: '保留\n删掉',
        newContent: '保留',
      }),
    ).toBeNull()
  })

  it('records clause size/hash, activation, and a benefited wrong-seen delta', () => {
    const e = computeClauseEffect({
      originalContent: '旧正文\n保留行\n',
      newContent: '新条款：读回交付物\n保留行\n',
      baselineComposition: comp({ passed: 8, wrong: 2 }),
      postComposition: comp({ passed: 9, wrong: 1 }),
    })!
    expect(e).not.toBeNull()
    expect(e.clauseLines).toBe(1)
    expect(e.clauseChars).toBe('新条款：读回交付物'.length)
    expect(e.clauseHash).toHaveLength(16)
    expect(e.activated).toBe(true)
    expect(e.baselineWrongSeen).toBeCloseTo(0.2)
    expect(e.postWrongSeen).toBeCloseTo(0.1)
    expect(e.wrongSeenDelta).toBeCloseTo(-0.1)
    expect(e.benefit).toBe('benefited')
  })

  it('classifies worsened, unchanged, and unmeasured deterministically', () => {
    const base = '旧条款\n'
    const next = '新条款\n'
    expect(
      computeClauseEffect({
        originalContent: base,
        newContent: next,
        baselineComposition: comp({ passed: 9, wrong: 1 }),
        postComposition: comp({ passed: 7, wrong: 3 }),
      })!.benefit,
    ).toBe('worsened')
    expect(
      computeClauseEffect({
        originalContent: base,
        newContent: next,
        baselineComposition: comp({ passed: 8, wrong: 2 }),
        postComposition: comp({ passed: 8, wrong: 2 }),
      })!.benefit,
    ).toBe('unchanged')
    // 任一臂缺席 / 零观测 ⇒ 未测得，不补 0
    const missing = computeClauseEffect({
      originalContent: base,
      newContent: next,
      baselineComposition: comp({ passed: 8, wrong: 2 }),
    })!
    expect(missing.postWrongSeen).toBeNull()
    expect(missing.wrongSeenDelta).toBeNull()
    expect(missing.benefit).toBe('unmeasured')
    const unseen = computeClauseEffect({
      originalContent: base,
      newContent: next,
      baselineComposition: comp({ passed: 0, wrong: 0, seen: 0 }),
      postComposition: comp({ passed: 0, wrong: 0, seen: 0 }),
    })!
    expect(unseen.baselineWrongSeen).toBeNull()
    expect(unseen.postWrongSeen).toBeNull()
    expect(unseen.wrongSeenDelta).toBeNull()
    expect(unseen.benefit).toBe('unmeasured')
  })

  it('works with undefined originalContent (new file → all non-empty lines are clause)', () => {
    const e = computeClauseEffect({
      newContent: '第一行\n\n第二行\n',
      baselineComposition: comp({ passed: 8, wrong: 2 }),
      postComposition: comp({ passed: 9, wrong: 1 }),
    })!
    expect(e.clauseLines).toBe(2)
    expect(e.activated).toBe(true)
  })

  it('is copied onto the improvement report when supplied in context', () => {
    const clauseEffect = effect()
    const report = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [40, 40, 40],
        postScores: [60, 60, 60],
        baselineComposition: comp({ passed: 8, wrong: 2 }),
        postComposition: comp({ passed: 9, wrong: 1 }),
      },
      ['apps/cli/skills/standard/safe-coding/SKILL.md'],
      undefined,
      { clauseEffect },
    )
    expect(report.clauseEffect).toEqual(clauseEffect)

    const without = buildImprovementReport(
      { skillName: 'safe-coding', baselineScores: [40, 40, 40], postScores: [60, 60, 60] },
      ['apps/cli/skills/standard/safe-coding/SKILL.md'],
    )
    expect('clauseEffect' in without).toBe(false)
  })
})

describe('summarizeClauseEffects', () => {
  it('counts records with and without clauseEffect, activation vs benefit, and sorts latest first', () => {
    const summary = summarizeClauseEffects([
      record({
        id: 'a',
        timestamp: '2026-12-18T05:01:00.000Z',
        clauseEffect: effect({ benefit: 'benefited', activated: true }),
      }),
      record({
        id: 'b',
        timestamp: '2026-12-18T05:03:00.000Z',
        clauseEffect: effect({
          activated: false,
          baselineWrongSeen: null,
          postWrongSeen: null,
          wrongSeenDelta: null,
          benefit: 'unmeasured',
        }),
      }),
      record({
        id: 'c',
        timestamp: '2026-12-18T05:02:00.000Z',
        clauseEffect: effect({
          benefit: 'worsened',
          baselineWrongSeen: 0.1,
          postWrongSeen: 0.3,
          wrongSeenDelta: 0.2,
        }),
      }),
      record({ id: 'd', timestamp: '2026-12-18T05:04:00.000Z' }),
    ])
    expect(summary.records).toBe(3)
    expect(summary.withoutClauseEffect).toBe(1)
    expect(summary.activated).toBe(2)
    expect(summary.notActivated).toBe(1)
    expect(summary.benefited).toBe(1)
    expect(summary.worsened).toBe(1)
    expect(summary.unchanged).toBe(0)
    expect(summary.unmeasured).toBe(1)
    // activated 但未 benefited：c（worsened）+ b 未 activated 不算
    expect(summary.activatedNotBenefited).toBe(1)
    expect(summary.rows.map((r) => r.id)).toEqual(['b', 'c', 'a'])
  })

  it('dedupes repeated record ids keeping the latest row', () => {
    const summary = summarizeClauseEffects([
      record({
        id: 'x',
        timestamp: '2026-12-18T05:01:00.000Z',
        clauseEffect: effect({ benefit: 'benefited' }),
      }),
      record({
        id: 'x',
        timestamp: '2026-12-18T05:02:00.000Z',
        clauseEffect: effect({ benefit: 'worsened', baselineWrongSeen: 0.1, postWrongSeen: 0.2 }),
      }),
    ])
    expect(summary.records).toBe(1)
    expect(summary.benefited).toBe(0)
    expect(summary.worsened).toBe(1)
    expect(summary.rows[0]!.effect.benefit).toBe('worsened')
  })
})

describe('renderClauseEffectReport', () => {
  it('renders empty state and notes that absence is not "not activated"', () => {
    const out = renderClauseEffectReport(summarizeClauseEffects([record()]))
    expect(out).toContain('### 技能散文激活 / 如实用法（只读）')
    expect(out).toContain('暂无 clauseEffect 读数')
    expect(out).toContain('缺席 ≠ 未激活')
    expect(out).toContain('不判定、不进闸门')
  })

  it('renders activation and benefit lines, row details, and activated-but-not-benefited count', () => {
    const out = renderClauseEffectReport(
      summarizeClauseEffects([
        record({
          id: 'a',
          timestamp: '2026-12-18T05:01:00.000Z',
          clauseEffect: effect({ benefit: 'benefited' }),
        }),
        record({
          id: 'b',
          timestamp: '2026-12-18T05:02:00.000Z',
          clauseEffect: effect({
            benefit: 'worsened',
            baselineWrongSeen: 0.1,
            postWrongSeen: 0.3,
            wrongSeenDelta: 0.2,
          }),
        }),
        record({
          id: 'c',
          timestamp: '2026-12-18T05:03:00.000Z',
          clauseEffect: effect({
            benefit: 'unmeasured',
            baselineWrongSeen: null,
            postWrongSeen: null,
            wrongSeenDelta: null,
          }),
        }),
      ]),
    )
    expect(out).toContain('激活: activated 3 / not-activated 0')
    expect(out).toContain('benefited 1 · worsened 1 · unchanged 0 · unmeasured 1')
    expect(out).toContain('activated 但未 benefited: 2 条')
    expect(out).toContain('clause 1 行 / 10 字符（#abcdef0123456789）')
    expect(out).toContain('activated=true')
    expect(out).toContain('wrong/seen 20.0% → 10.0%（Δ -10.0pp）· benefited')
    expect(out).toContain('wrong/seen 10.0% → 30.0%（Δ +20.0pp）· worsened')
    expect(out).toContain('wrong/seen 未测得 → 未测得（Δ 未测得）· unmeasured')
    expect(out).toContain('无 LLM 判断')
  })

  it('caps listed rows and reports the remainder', () => {
    const records = Array.from({ length: CLAUSE_EFFECT_LIST_LIMIT + 2 }, (_, i) =>
      record({
        id: `row-${i}`,
        timestamp: `2026-12-18T05:${String(i).padStart(2, '0')}:00.000Z`,
        clauseEffect: effect(),
      }),
    )
    const out = renderClauseEffectReport(summarizeClauseEffects(records))
    expect(out).toContain(`另有 2 条未列出`)
    expect(out.match(/^- skill「/gm)).toHaveLength(CLAUSE_EFFECT_LIST_LIMIT)
  })
})
