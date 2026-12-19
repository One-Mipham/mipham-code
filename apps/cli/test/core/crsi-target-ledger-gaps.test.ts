import { describe, it, expect } from 'vitest'
import {
  buildTargetLedger,
  renderTargetLedgerReport,
  TARGET_LEDGER_MAX_ENTRIES_PER_GROUP,
  TARGET_LEDGER_MAX_GROUPS,
  TARGET_LEDGER_STATUSES,
} from '../../src/core/crsi-target-ledger'
import { normalizeProblemKey } from '../../src/core/improvement-track'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ProbationRecord } from '../../src/core/probation'
import type { HandoffRecord } from '../../src/core/crsi-handoff'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
  causal: true,
  baselineScores: [0],
  postScores: [100],
  deltaMean: 100,
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  problemKey: 'pk1',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'r1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  problemKey: 'pk1',
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  timestamp: '2026-12-18T01:00:00Z',
  ...over,
})

const probation = (over: Partial<ProbationRecord> = {}): ProbationRecord => ({
  id: 'p1',
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  skillName: 'safe-coding',
  commitHash: 'abc1234',
  proposalId: 'r1',
  baselineScores: [100],
  checks: [100, 100, 100],
  poolSize: 3,
  verdict: 'improved',
  timestamp: '2026-12-18T02:00:00Z',
  ...over,
})

const handoff = (over: Partial<HandoffRecord> = {}): HandoffRecord => ({
  id: 'h1',
  timestamp: '2026-12-18T03:00:00Z',
  skillName: 'safe-coding',
  sinceCommit: 'abc1234',
  oldLessons: { count: 0, chars: 0 },
  newLessons: { count: 0, chars: 0, dirty: false },
  requested: 3,
  eligible: 3,
  measured: 3,
  k: 1,
  headroom: 'ok',
  budgetExhausted: false,
  pairs: [],
  aggregate: {
    meanDiff: 10,
    noise: 0,
    noiseUnestimated: false,
    minEffect: 20,
    verdict: 'inconclusive',
    tokensOld: null,
    tokensNew: null,
    tokenAccounting: 'none',
    damageOld: null,
    damageNew: null,
    damageDiff: null,
  },
  ...over,
})

describe('buildTargetLedger —— 状态优先级与 target 回填', () => {
  it('空输入给出全零计数与空分组', () => {
    const l = buildTargetLedger({ decisions: [], records: [] })
    expect(l).toEqual({
      entries: [],
      groups: [],
      counts: {
        planned: 0,
        rejected: 0,
        'approved-unmeasured': 0,
        'approved-merge-failed': 0,
        'merged-improved': 0,
        'merged-regressed': 0,
        'merged-inconclusive': 0,
        orphan: 0,
      },
      total: 0,
      warnings: [],
    })
  })

  it('rejected 优先于一切；merge-failed 优先于已有记录；判决为 merged-<verdict>', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'rej', decision: 'rejected', outcome: 'merged', problemKey: 'a' }),
        decision({ id: 'mf', outcome: 'merge-failed', problemKey: 'b' }),
        decision({ id: 'reg', outcome: 'merged', problemKey: 'c' }),
        decision({ id: 'inc', outcome: 'merged', problemKey: 'd' }),
      ],
      records: [
        record({ id: 'rej', verdict: 'improved' }),
        record({ id: 'mf', verdict: 'improved' }),
        record({ id: 'reg', verdict: 'regressed', deltaMean: -3 }),
        record({ id: 'inc', verdict: 'inconclusive', deltaMean: 0 }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by.rej!.status).toBe('rejected')
    expect(by.rej!.recordId).toBe('rej')
    expect(by.mf!.status).toBe('approved-merge-failed')
    expect(by.reg!.status).toBe('merged-regressed')
    expect(by.reg!.verdict).toBe('regressed')
    expect(by.inc!.status).toBe('merged-inconclusive')
    expect(l.entries.some((e) => e.status === 'planned')).toBe(false)
    expect(l.counts).toMatchObject({
      rejected: 1,
      'approved-merge-failed': 1,
      'merged-regressed': 1,
      'merged-inconclusive': 1,
    })
  })

  it('approved-unmeasured 认 proposal:/gate: 前缀；其它无记录 id 成孤儿并告警', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'proposal:x', problemKey: 'a' }),
        decision({ id: 'gate:y', problemKey: 'b' }),
        decision({ id: 'mystery', problemKey: 'c' }),
        decision({ id: 'mystery2', problemKey: 'd' }),
      ],
      records: [],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by['proposal:x']!.status).toBe('approved-unmeasured')
    expect(by['gate:y']!.status).toBe('approved-unmeasured')
    expect(by.mystery!.status).toBe('orphan')
    expect(l.warnings).toEqual([
      '决定 mystery 批准且声明 merged 但找不到测量记录（孤儿）',
      '决定 mystery2 批准且声明 merged 但找不到测量记录（孤儿）',
    ])
  })

  it('targetFromRecord 各字段有值才写，空 taskEvidence 不写 relevantTaskIds', () => {
    const l = buildTargetLedger({
      decisions: [],
      records: [
        record({
          id: 'a',
          problemKey: 'a',
          rationale: 'why',
          predictedDelta: 0,
          predictedFixes: [],
          taskEvidence: [],
        }),
        record({
          id: 'b',
          problemKey: 'b',
          taskEvidence: undefined,
          rationale: undefined,
          predictedDelta: undefined,
          predictedFixes: undefined,
        }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by.a!.target).toEqual({ targetFailure: 'why', expectedEffect: 0, expectedFixes: [] })
    expect('target' in by.b!).toBe(false)
  })

  it('targetFromRecord 从 taskEvidence 提取 relevantTaskIds，并支持多题', () => {
    const l = buildTargetLedger({
      decisions: [],
      records: [
        record({
          id: 'a',
          problemKey: 'a',
          rationale: undefined,
          taskEvidence: [
            { id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
            { id: 't2', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
          ],
        }),
      ],
    })
    expect(l.entries[0]!.target).toEqual({ relevantTaskIds: ['t1', 't2'] })
  })

  it('分组键优先级：decision.problemKey → record.problemKey → targetRequirement → targetFailure → description → rationale', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'a', problemKey: 'Dec Key', target: { targetRequirement: 'req' } }),
        decision({
          id: 'b',
          problemKey: undefined,
          target: { targetRequirement: '  Req Two! ', targetFailure: 'f' },
        }),
        decision({
          id: 'c',
          problemKey: undefined,
          target: { targetFailure: 'Failure X', targetRequirement: '   ' },
        }),
        decision({ id: 'c2', problemKey: undefined, target: { targetFailure: 'Failure X' } }),
        decision({ id: 'd', problemKey: undefined, target: undefined, description: 'Desc Y' }),
        decision({ id: 'd2', problemKey: undefined, target: undefined, description: 'Desc Y2' }),
        decision({ id: 'e', problemKey: undefined, target: undefined, description: undefined }),
      ],
      records: [
        record({ id: 'b', problemKey: 'record key ignored' }),
        record({ id: 'd', problemKey: undefined, rationale: 'Rationale Z' }),
        record({ id: 'd2', problemKey: undefined, rationale: undefined }),
        record({ id: 'e', problemKey: undefined, rationale: '  ' }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by.a!.problemKey).toBe(normalizeProblemKey('Dec Key'))
    // decision.problemKey 缺席、record.problemKey 存在时用 record 的
    expect(by.b!.problemKey).toBe(normalizeProblemKey('record key ignored'))
    // targetRequirement 是「存在的空串」时不会回落到 targetFailure（?? 只看 null/undefined）
    expect(by.c!.problemKey).toBeUndefined()
    expect(by.c2!.problemKey).toBe(normalizeProblemKey('Failure X'))
    // record 的 rationale 被 targetFromRecord 提成 targetFailure，先于 decision.description 命中
    expect(by.d!.problemKey).toBe(normalizeProblemKey('Rationale Z'))
    expect(by.d2!.problemKey).toBe(normalizeProblemKey('Desc Y2'))
    expect(by.e!.problemKey === undefined || by.e!.problemKey === '').toBe(true)
  })

  it('无任何键时以 unkeyed:<id> 单独成组', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'x', problemKey: undefined, target: undefined, description: undefined }),
      ],
      records: [],
    })
    expect(l.groups).toEqual([
      { key: 'unkeyed:x', entries: [expect.objectContaining({ id: 'x' })] },
    ])
    expect(l.entries[0]!.problemKey).toBeUndefined()
  })

  it('组内按时间降序、同时间按 id；组间按条目数降序、同数按 key', () => {
    const l = buildTargetLedger({
      decisions: [],
      records: [
        record({ id: 'b', problemKey: 'k', timestamp: '2026-01-01T00:00:00Z' }),
        record({ id: 'a', problemKey: 'k', timestamp: '2026-01-01T00:00:00Z' }),
        record({ id: 'c', problemKey: 'k', timestamp: '2026-02-01T00:00:00Z' }),
        record({ id: 'z', problemKey: 'k2', timestamp: '2026-01-01T00:00:00Z' }),
        record({ id: 'y', problemKey: 'k2', timestamp: '2026-01-02T00:00:00Z' }),
        record({ id: 'x', problemKey: 'k3', timestamp: '2026-01-01T00:00:00Z' }),
      ],
    })
    expect(l.groups.map((g) => g.key)).toEqual(['k', 'k2', 'k3'])
    expect(l.groups[0]!.entries.map((e) => e.id)).toEqual(['c', 'a', 'b'])
    expect(l.groups[1]!.entries.map((e) => e.id)).toEqual(['y', 'z'])
  })

  it('probation 按 proposalId 或 commitHash 关联并取最新时间；字段缺席不写', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'r1', commitHash: 'hash1', problemKey: 'a' }),
        decision({ id: 'r2', problemKey: 'b' }),
      ],
      records: [record({ id: 'r1', problemKey: 'a' }), record({ id: 'r2', problemKey: 'b' })],
      probations: [
        probation({
          id: 'old',
          proposalId: 'r1',
          timestamp: '2026-01-01T00:00:00Z',
          verdict: 'regressed',
          commitHash: 'hash1',
        }),
        probation({
          id: 'new',
          proposalId: 'other',
          timestamp: '2026-02-01T00:00:00Z',
          verdict: 'improved',
          invalidated: 'model-changed',
          commitHash: 'hash1',
        }),
        probation({
          id: 'no-comment',
          proposalId: 'r2',
          timestamp: '2026-01-01T00:00:00Z',
          verdict: undefined,
          invalidated: undefined,
          commitHash: undefined,
        }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by.r1!.probation).toEqual({
      verdict: 'improved',
      invalidated: 'model-changed',
      commitHash: 'hash1',
    })
    expect(by.r2!.probation).toEqual({})
  })

  it('handoff 只在 commitHash 存在且 sinceCommit 相等时关联，取最新时间', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'r1', commitHash: 'h1', problemKey: 'a' }),
        decision({ id: 'r2', commitHash: undefined, problemKey: 'b' }),
        decision({ id: 'r3', commitHash: 'h3', problemKey: 'c' }),
      ],
      records: [
        record({ id: 'r1', problemKey: 'a' }),
        record({ id: 'r2', problemKey: 'b' }),
        record({ id: 'r3', problemKey: 'c' }),
      ],
      handoffs: [
        handoff({
          id: 'old',
          sinceCommit: 'h1',
          timestamp: '2026-01-01T00:00:00Z',
          aggregate: { ...handoff().aggregate, verdict: 'not-better' },
        }),
        handoff({
          id: 'new',
          sinceCommit: 'h1',
          timestamp: '2026-02-01T00:00:00Z',
          aggregate: { ...handoff().aggregate, verdict: 'better' },
        }),
        handoff({
          id: 'undef',
          sinceCommit: undefined as never,
          timestamp: '2026-01-01T00:00:00Z',
        }),
        handoff({ id: 'other', sinceCommit: 'h2', timestamp: '2026-01-01T00:00:00Z' }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(by.r1!.handoff).toEqual({ id: 'new', verdict: 'better' })
    expect('handoff' in by.r2!).toBe(false)
    expect('handoff' in by.r3!).toBe(false)
  })

  it('planned 条目保留 origin / verdict / deltaMean / timestamp；未决定记录不被重复列出', () => {
    const l = buildTargetLedger({
      decisions: [decision({ id: 'done', origin: 'prose', reason: 'why' })],
      records: [
        record({ id: 'done', origin: 'manual' }),
        record({
          id: 'plan',
          verdict: 'inconclusive',
          deltaMean: 2,
          origin: 'rule',
          problemKey: 'plan-key',
          timestamp: '2026-03-01T00:00:00Z',
          rationale: undefined,
          predictedDelta: undefined,
          predictedFixes: undefined,
          taskEvidence: undefined,
        }),
      ],
    })
    const by = Object.fromEntries(l.entries.map((e) => [e.id, e]))
    expect(l.entries.filter((e) => e.id === 'done')).toHaveLength(1)
    expect(by.done!.origin).toBe('prose')
    expect(by.done!.reason).toBe('why')
    expect(by.plan).toMatchObject({
      status: 'planned',
      recordId: 'plan',
      verdict: 'inconclusive',
      deltaMean: 2,
      origin: 'rule',
      timestamp: '2026-03-01T00:00:00Z',
    })
    expect(by.plan!.decisionId).toBeUndefined()
  })
})

describe('renderTargetLedgerReport —— 格式与截断', () => {
  it('空台账精确说明未测得', () => {
    const out = renderTargetLedgerReport(buildTargetLedger({ decisions: [], records: [] }))
    expect(out).toBe(
      '### 目标台账（只读 · planned → accepted → measured）\n\n暂无目标记录（decisions / improvements 台账为空 —— 未测得，不是「没有目标」）。',
    )
  })

  it('头两行列出全部状态计数与 join 键说明', () => {
    const out = renderTargetLedgerReport(
      buildTargetLedger({
        decisions: [decision({ id: 'r1', problemKey: 'k' })],
        records: [record({ id: 'r1', problemKey: 'k' })],
      }),
    )
    expect(out).toContain(
      `目标 1 组 · 条目 1：${TARGET_LEDGER_STATUSES.map((s) => `${s} ${s === 'merged-improved' ? 1 : 0}`).join(' · ')}`,
    )
    expect(out).toContain('join 键: decision.id ↔ improvement.id')
  })

  it('告警最多列 3 条，超出显示另有 N 条', () => {
    const decisions = Array.from({ length: 5 }, (_, i) =>
      decision({ id: `orphan${i}`, problemKey: `k${i}`, outcome: 'merged' }),
    )
    const out = renderTargetLedgerReport(buildTargetLedger({ decisions, records: [] }))
    expect(out).toContain('决定 orphan0 批准且声明 merged 但找不到测量记录（孤儿）')
    expect(out).toContain('决定 orphan2 批准且声明 merged 但找不到测量记录（孤儿）')
    expect(out).not.toContain('决定 orphan3 批准')
    expect(out).toContain('（另有 2 条）')
  })

  it('组内条目超过上限时截断并报未显示数；组内摘要只列非零状态', () => {
    const decisions = Array.from({ length: TARGET_LEDGER_MAX_ENTRIES_PER_GROUP + 2 }, (_, i) =>
      decision({
        id: `d${i}`,
        problemKey: 'same',
        decision: i === 0 ? 'rejected' : 'approved',
        outcome: i === 0 ? undefined : 'merge-failed',
        timestamp: `2026-01-0${i + 1}T00:00:00Z`,
      }),
    )
    const out = renderTargetLedgerReport(buildTargetLedger({ decisions, records: [] }))
    expect(out).toContain(
      `- [same] ${TARGET_LEDGER_MAX_ENTRIES_PER_GROUP + 2} 条（rejected 1 · approved-merge-failed ${TARGET_LEDGER_MAX_ENTRIES_PER_GROUP + 1}）`,
    )
    expect(out).toContain(
      `  …该目标另有 ${TARGET_LEDGER_MAX_ENTRIES_PER_GROUP + 2 - TARGET_LEDGER_MAX_ENTRIES_PER_GROUP} 条未显示`,
    )
  })

  it('组数超过上限时显示其余组数量', () => {
    const decisions = Array.from({ length: TARGET_LEDGER_MAX_GROUPS + 2 }, (_, i) =>
      decision({ id: `d${i}`, problemKey: `k${String(i).padStart(2, '0')}` }),
    )
    const out = renderTargetLedgerReport(buildTargetLedger({ decisions, records: [] }))
    expect(out).toContain(
      `（仅列前 ${TARGET_LEDGER_MAX_GROUPS} / ${TARGET_LEDGER_MAX_GROUPS + 2} 组；其余 2 组未显示，不静默丢弃计数）`,
    )
  })

  it('formatEntry：缺 decision/record 写 —，verdict 差分带符号、probation/handoff/origin/理由齐全', () => {
    const out = renderTargetLedgerReport(
      buildTargetLedger({
        decisions: [
          decision({
            id: 'r1',
            commitHash: 'h1',
            problemKey: 'k',
            origin: 'prose',
            reason: 'r'.repeat(80),
          }),
        ],
        records: [record({ id: 'r1', problemKey: 'k', deltaMean: -2.5, verdict: 'regressed' })],
        probations: [
          probation({
            proposalId: 'r1',
            verdict: 'improved',
            invalidated: undefined,
            commitHash: 'h1',
          }),
        ],
        handoffs: [
          handoff({ sinceCommit: 'h1', aggregate: { ...handoff().aggregate, verdict: 'better' } }),
        ],
      }),
    )
    expect(out).toContain('  - merged-regressed · decision:r1 · record:r1')
    expect(out).toContain('verdict:regressed(-2.5)')
    expect(out).toContain('origin:prose')
    expect(out).toContain('probation:improved')
    expect(out).toContain('handoff:better')
    expect(out).toContain('理由:' + 'r'.repeat(60))
    expect(out).not.toContain('r'.repeat(61))
  })

  it('formatEntry：probation 无效化优先于 verdict；观察中兜底；无 verdict 不写', () => {
    const l = buildTargetLedger({
      decisions: [
        decision({ id: 'a', problemKey: 'a' }),
        decision({ id: 'b', problemKey: 'b' }),
        decision({ id: 'c', problemKey: 'c' }),
      ],
      records: [
        record({ id: 'a', problemKey: 'a' }),
        record({ id: 'b', problemKey: 'b' }),
        record({ id: 'c', problemKey: 'c' }),
      ],
      probations: [
        probation({
          proposalId: 'a',
          verdict: 'improved',
          invalidated: 'judge-changed',
          commitHash: undefined,
        }),
        probation({
          proposalId: 'b',
          verdict: undefined,
          invalidated: undefined,
          commitHash: undefined,
        }),
      ],
    })
    const out = renderTargetLedgerReport(l)
    expect(out).toContain('probation:invalidated:judge-changed')
    expect(out).toContain('probation:观察中')
    const lines = out.split('\n').filter((x) => x.trim().startsWith('- '))
    expect(lines.filter((x) => x.includes('verdict:'))).toHaveLength(3)
  })

  it('targetSummary：截断 80/60、模型题 >3 报等 N 个、空数组也显示字段', () => {
    const out = renderTargetLedgerReport(
      buildTargetLedger({
        decisions: [
          decision({
            id: 'a',
            problemKey: 'a',
            reason: 'x'.repeat(70),
            target: {
              targetFailure: 'f'.repeat(100),
              expectedEffect: 0,
              expectedFixes: ['t1', 't2'],
              relevantTaskIds: ['t1', 't2', 't3', 't4'],
            },
          }),
          decision({
            id: 'b',
            problemKey: 'b',
            target: { expectedFixes: [], relevantTaskIds: [] },
          }),
        ],
        records: [],
      }),
    )
    expect(out).toContain(
      `目标=${'f'.repeat(80)} · 预期=0 · 预期修好=t1,t2 · 相关题=t1,t2,t3 等 4 个`,
    )
    expect(out).not.toContain('f'.repeat(81))
    expect(out).toContain('预期修好= · 相关题=')
  })
})
