import { describe, it, expect } from 'vitest'
import {
  buildTargetLedger,
  renderTargetLedgerReport,
  TARGET_LEDGER_STATUSES,
  TARGET_LEDGER_MAX_GROUPS,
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
  problemKey: normalizeProblemKey('timeout: Bash 超时'),
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'r1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  problemKey: normalizeProblemKey('timeout: Bash 超时'),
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

describe('buildTargetLedger：planned → accepted → measured 全生命周期与 join', () => {
  const input = () => ({
    decisions: [
      decision({
        id: 'r1',
        commitHash: 'abc1234',
        target: {
          targetFailure: '修 Bash 超时',
          expectedEffect: 5,
          expectedFixes: ['t1'],
          relevantTaskIds: ['t1', 't2'],
        },
      }),
      decision({
        id: 'proposal:abc',
        decision: 'approved',
        outcome: 'merged',
        problemKey: 'p2',
        timestamp: '2026-12-18T01:10:00Z',
      }),
      decision({
        id: 'gate:xyz',
        source: 'gate',
        decision: 'rejected',
        outcome: undefined,
        reason: 'blast radius',
        problemKey: normalizeProblemKey('timeout: Bash 超时'),
        timestamp: '2026-12-18T01:20:00Z',
      }),
      decision({
        id: 'proposal:def',
        decision: 'approved',
        outcome: 'merge-failed',
        problemKey: 'p3',
        timestamp: '2026-12-18T01:30:00Z',
      }),
      decision({
        id: 'deadbeef',
        decision: 'approved',
        outcome: 'merged',
        problemKey: 'p4',
        timestamp: '2026-12-18T01:40:00Z',
      }),
    ],
    records: [
      record({ id: 'r1' }),
      record({
        id: 'r-planned',
        verdict: 'inconclusive',
        problemKey: 'p5',
        rationale: '还没决定的计划',
        predictedDelta: 3,
        predictedFixes: ['t5'],
        taskEvidence: [{ id: 't5', basePass: 0, baseSeen: 3, postPass: 0, postSeen: 3 }],
        timestamp: '2026-12-18T00:30:00Z',
      }),
    ],
    probations: [probation()],
    handoffs: [handoff()],
  })

  it('各状态按精确键归类；planned / rejected / approved-unmeasured / merge-failed / orphan', () => {
    const ledger = buildTargetLedger(input())
    expect(ledger.total).toBe(6)
    expect(ledger.counts).toEqual({
      planned: 1,
      rejected: 1,
      'approved-unmeasured': 1,
      'approved-merge-failed': 1,
      'merged-improved': 1,
      'merged-regressed': 0,
      'merged-inconclusive': 0,
      orphan: 1,
    })
    expect(ledger.warnings.some((w) => w.includes('孤儿'))).toBe(true)
    const planned = ledger.entries.find((e) => e.status === 'planned')!
    expect(planned.recordId).toBe('r-planned')
    expect(planned.decisionId).toBeUndefined()
    expect(planned.target?.targetFailure).toBe('还没决定的计划')
    expect(planned.target?.expectedFixes).toEqual(['t5'])
    const rejected = ledger.entries.find((e) => e.id === 'gate:xyz')!
    expect(rejected.status).toBe('rejected')
    expect(rejected.reason).toBe('blast radius')
  })

  it('merged 条目 join record / probation / handoff，并携带 target 与 verdict', () => {
    const ledger = buildTargetLedger(input())
    const merged = ledger.entries.find((e) => e.id === 'r1')!
    expect(merged.status).toBe('merged-improved')
    expect(merged.decisionId).toBe('r1')
    expect(merged.recordId).toBe('r1')
    expect(merged.verdict).toBe('improved')
    expect(merged.deltaMean).toBe(100)
    expect(merged.target).toEqual({
      targetFailure: '修 Bash 超时',
      expectedEffect: 5,
      expectedFixes: ['t1'],
      relevantTaskIds: ['t1', 't2'],
    })
    expect(merged.probation).toEqual({
      verdict: 'improved',
      commitHash: 'abc1234',
    })
    expect(merged.handoff).toEqual({ id: 'h1', verdict: 'inconclusive' })
  })

  it('按问题/目标文本归组；无键条目归 unkeyed:<id>', () => {
    const ledger = buildTargetLedger(input())
    const timeoutKey = normalizeProblemKey('timeout: Bash 超时')
    const group = ledger.groups.find((g) => g.key === timeoutKey)!
    expect(group.entries.map((e) => e.id).sort()).toEqual(['gate:xyz', 'r1'])
    expect(ledger.groups.some((g) => g.key.startsWith('unkeyed:'))).toBe(false)
    const unkeyed = buildTargetLedger({
      decisions: [decision({ id: 'd-solo', problemKey: undefined, description: undefined })],
      records: [],
    })
    expect(unkeyed.groups[0]!.key).toBe('unkeyed:d-solo')
  })

  it('记录没有 decision.target 时从测量记录补目标字段（缺席保持缺席）', () => {
    const ledger = buildTargetLedger({
      decisions: [decision({ id: 'r-planned', target: undefined })],
      records: [
        record({
          id: 'r-planned',
          rationale: '来自记录',
          predictedDelta: 3,
          predictedFixes: ['t5'],
          taskEvidence: [{ id: 't5', basePass: 0, baseSeen: 3, postPass: 0, postSeen: 3 }],
        }),
      ],
    })
    const e = ledger.entries[0]!
    expect(e.target).toEqual({
      targetFailure: '来自记录',
      expectedEffect: 3,
      expectedFixes: ['t5'],
      relevantTaskIds: ['t5'],
    })
  })
})

describe('renderTargetLedgerReport：只读段、链接与显式截断', () => {
  it('空台账明说未测得', () => {
    const line = renderTargetLedgerReport(buildTargetLedger({ decisions: [], records: [] }))
    expect(line).toContain('### 目标台账（只读 · planned → accepted → measured）')
    expect(line).toContain('暂无目标记录')
    expect(line).toContain('未测得')
  })

  it('渲染计数、join 链接、目标字段与 probation/handoff', () => {
    const ledger = buildTargetLedger({
      decisions: [
        decision({
          id: 'r1',
          commitHash: 'abc1234',
          target: { targetFailure: '修超时', expectedEffect: 5 },
        }),
      ],
      records: [record({ id: 'r1' })],
      probations: [probation()],
      handoffs: [handoff()],
    })
    const text = renderTargetLedgerReport(ledger)
    expect(text).toContain('目标 1 组 · 条目 1：')
    expect(text).toContain('merged-improved 1')
    expect(text).toContain('join 键: decision.id ↔ improvement.id')
    expect(text).toContain('decision:r1 · record:r1')
    expect(text).toContain('verdict:improved(+100.0)')
    expect(text).toContain('probation:improved')
    expect(text).toContain('handoff:inconclusive')
    expect(text).toContain('目标=修超时 · 预期=5')
  })

  it('组数超上限时显式标省略数量；每组条目超上限也显式计数', () => {
    const decisions = Array.from({ length: TARGET_LEDGER_MAX_GROUPS + 3 }, (_, i) =>
      decision({
        id: `proposal:${i}`,
        outcome: 'merged',
        problemKey: `p-${i}`,
        timestamp: `2026-12-18T01:${String(i).padStart(2, '0')}:00Z`,
      }),
    )
    const more = Array.from({ length: 4 }, (_, i) =>
      decision({ id: `proposal:extra-${i}`, outcome: 'merged', problemKey: 'p-0' }),
    )
    const text = renderTargetLedgerReport(
      buildTargetLedger({ decisions: [...decisions, ...more], records: [] }),
    )
    expect(text).toContain(
      `仅列前 ${TARGET_LEDGER_MAX_GROUPS} / ${TARGET_LEDGER_MAX_GROUPS + 3} 组；其余 3 组未显示，不静默丢弃计数`,
    )
    expect(text).toContain('该目标另有 3 条未显示')
  })

  it('状态集合固定', () => {
    expect(TARGET_LEDGER_STATUSES).toHaveLength(8)
  })
})
