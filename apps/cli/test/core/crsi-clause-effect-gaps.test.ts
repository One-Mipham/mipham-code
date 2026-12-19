import { describe, it, expect } from 'vitest'
import {
  CLAUSE_EFFECT_LIST_LIMIT,
  computeClauseEffect,
  extractChangedClauseLines,
  renderClauseEffectReport,
  summarizeClauseEffects,
} from '../../src/core/crsi-clause-effect'
import { contentHash } from '../../src/core/improvement-track'
import type { ClauseEffect, ImprovementRecord } from '../../src/core/improvement-track'
import type { FailureComposition } from '../../src/core/task-performance'

const comp = (over: Partial<FailureComposition> = {}): FailureComposition => ({
  passed: 8,
  wrong: 2,
  truncated: 0,
  uncertain: 0,
  seen: 10,
  ...over,
})

const effect = (over: Partial<ClauseEffect> = {}): ClauseEffect => ({
  clauseLines: 1,
  clauseChars: 10,
  clauseHash: 'abcdef0123456789',
  activated: true,
  baselineWrongSeen: 0.2,
  postWrongSeen: 0.1,
  wrongSeenDelta: -0.1,
  benefit: 'benefited',
  ...over,
})

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T05:00:00.000Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [40],
  postScores: [60],
  deltaMean: 20,
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  ...over,
})

describe('computeClauseEffect 细项', () => {
  it('多行条款：clauseLines/Chars 求和；hash = contentHash(行以 \\n 连接)；original 缺省按全新增', () => {
    const e = computeClauseEffect({
      newContent: '  第一条  \n\n第二条\n第三条\n',
    })!
    expect(e.clauseLines).toBe(3)
    expect(e.clauseChars).toBe('第一条'.length + '第二条'.length + '第三条'.length)
    expect(e.clauseHash).toBe(contentHash('第一条\n第二条\n第三条'))
    expect(e.activated).toBe(true)
    expect(e.baselineWrongSeen).toBeNull()
    expect(e.postWrongSeen).toBeNull()
    expect(e.wrongSeenDelta).toBeNull()
    expect(e.benefit).toBe('unmeasured')
  })

  it('seen <= 0 视作未测得；一侧已知一侧缺失仍 unmeasured（不补 0）', () => {
    const zeroSeen = computeClauseEffect({
      newContent: 'new',
      baselineComposition: comp({ seen: 0, passed: 0, wrong: 0 }),
      postComposition: comp({ passed: 5, wrong: 5 }),
    })!
    expect(zeroSeen.baselineWrongSeen).toBeNull()
    expect(zeroSeen.postWrongSeen).toBe(0.5)
    expect(zeroSeen.wrongSeenDelta).toBeNull()
    expect(zeroSeen.benefit).toBe('unmeasured')

    const noPost = computeClauseEffect({
      newContent: 'new',
      baselineComposition: comp(),
    })!
    expect(noPost.baselineWrongSeen).toBe(0.2)
    expect(noPost.postWrongSeen).toBeNull()
    expect(noPost.benefit).toBe('unmeasured')
  })

  it('delta 正/负/零对应 worsened/benefited/unchanged', () => {
    const delta = (baseWrong: number, postWrong: number) =>
      computeClauseEffect({
        newContent: 'new',
        baselineComposition: comp({ passed: 10 - baseWrong, wrong: baseWrong }),
        postComposition: comp({ passed: 10 - postWrong, wrong: postWrong }),
      })!
    expect(delta(3, 5).benefit).toBe('worsened')
    expect(delta(5, 3).benefit).toBe('benefited')
    const same = delta(4, 4)
    expect(same.wrongSeenDelta).toBe(0)
    expect(same.benefit).toBe('unchanged')
  })

  it('original 与 new 仅换行/尾随空白变化 ⇒ 无新增条款返回 null', () => {
    expect(
      computeClauseEffect({
        originalContent: 'line a   \r\nline b\r\n',
        newContent: 'line a\nline b\n',
      }),
    ).toBeNull()
  })
})

describe('extractChangedClauseLines 细项', () => {
  it('空白行不计；重复行按出现次数消耗；新内容行序保留', () => {
    expect(extractChangedClauseLines('a\nb\nb', 'a\n \nb\nb\nb\nc\nc')).toEqual(['b', 'c', 'c'])
    expect(extractChangedClauseLines('  a  ', 'a\n  a  ')).toEqual(['a'])
  })
})

describe('summarizeClauseEffects 细项', () => {
  it('同 id 最新记录无 clauseEffect ⇒ 覆盖掉旧的有读数记录并计入 without', () => {
    const s = summarizeClauseEffects([
      record({ id: 'x', clauseEffect: effect() }),
      record({ id: 'x', clauseEffect: undefined }),
    ])
    expect(s.records).toBe(0)
    expect(s.withoutClauseEffect).toBe(1)
    expect(s.rows).toEqual([])
  })

  it('同时间戳按 id 升序；未激活但 benefited 不计 activatedNotBenefited；unchanged 计入', () => {
    const s = summarizeClauseEffects([
      record({
        id: 'z',
        timestamp: '2026-12-18T05:00:00.000Z',
        clauseEffect: effect({ activated: false, benefit: 'benefited', wrongSeenDelta: -0.1 }),
      }),
      record({
        id: 'a',
        timestamp: '2026-12-18T05:00:00.000Z',
        clauseEffect: effect({ activated: true, benefit: 'unchanged', wrongSeenDelta: 0 }),
      }),
      record({
        id: 'm',
        timestamp: '2026-12-18T05:00:00.000Z',
        clauseEffect: effect({ activated: false, benefit: 'unmeasured', wrongSeenDelta: null }),
      }),
    ])
    expect(s.rows.map((r) => r.id)).toEqual(['a', 'm', 'z'])
    expect(s.activated).toBe(1)
    expect(s.notActivated).toBe(2)
    expect(s.benefited).toBe(1)
    expect(s.unchanged).toBe(1)
    expect(s.unmeasured).toBe(1)
    expect(s.activatedNotBenefited).toBe(1)
  })

  it('行字段透传 skillName/timestamp/effect；空输入全 0', () => {
    const eff = effect({ clauseLines: 2 })
    const s = summarizeClauseEffects([
      record({ id: 'q', skillName: 'sk', timestamp: 't', clauseEffect: eff }),
    ])
    expect(s.rows[0]).toEqual({ id: 'q', skillName: 'sk', timestamp: 't', effect: eff })
    expect(summarizeClauseEffects([])).toEqual({
      records: 0,
      withoutClauseEffect: 0,
      activated: 0,
      notActivated: 0,
      benefited: 0,
      worsened: 0,
      unchanged: 0,
      unmeasured: 0,
      activatedNotBenefited: 0,
      rows: [],
    })
  })
})

describe('renderClauseEffectReport 细项', () => {
  it('空态：0 条缺字段与 N 条缺字段；脚注总在', () => {
    const zero = renderClauseEffectReport(summarizeClauseEffects([]))
    expect(zero).toContain('暂无 clauseEffect 读数（0 条记录缺字段')
    const some = renderClauseEffectReport(
      summarizeClauseEffects([record({ id: 'a' }), record({ id: 'b' })]),
    )
    expect(some).toContain('暂无 clauseEffect 读数（2 条记录缺字段')
    expect(some).toContain(
      '只读：不判定、不进闸门，无 LLM 判断；失败签名 = wrong/seen 全测量代理（不是逐条款因果）；未测得的两臂不补 0。',
    )
    expect(some.trimEnd().endsWith('未测得的两臂不补 0。')).toBe(true)
  })

  it('有读数：缺字段计数行、零 delta 格式化、恰好 10 条不追加省略', () => {
    const records = Array.from({ length: CLAUSE_EFFECT_LIST_LIMIT }, (_, i) =>
      record({
        id: `r${String(i).padStart(2, '0')}`,
        timestamp: `2026-12-18T05:${String(i).padStart(2, '0')}:00.000Z`,
        clauseEffect: effect({
          activated: true,
          benefit: i === 0 ? 'unchanged' : 'benefited',
          baselineWrongSeen: 0.2,
          postWrongSeen: 0.2,
          wrongSeenDelta: 0,
        }),
      }),
    ).concat([record({ id: 'no-effect' })])
    const out = renderClauseEffectReport(summarizeClauseEffects(records))
    expect(out).toContain(
      '激活: activated 10 / not-activated 0（共 10 条带读数，另有 1 条缺字段 —— 未测得）',
    )
    expect(out).toContain(
      '如实用法（失败签名 wrong/seen 变化）: benefited 9 · worsened 0 · unchanged 1 · unmeasured 0',
    )
    expect(out).toContain('activated 但未 benefited: 1 条')
    expect(out).toContain('wrong/seen 20.0% → 20.0%（Δ 0.0pp）· unchanged')
    expect(out).toContain('· benefited')
    expect(out).not.toContain('未列出')
  })
})
