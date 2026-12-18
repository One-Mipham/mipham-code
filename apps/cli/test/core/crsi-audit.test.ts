import { describe, it, expect } from 'vitest'
import { buildAuditChains, renderAuditReport } from '../../src/core/crsi-audit'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ProbationRecord } from '../../src/core/probation'
import type { HandoffRecord } from '../../src/core/crsi-handoff'
import type { CrsiDirection } from '../../src/core/crsi-direction'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'm1',
    timestamp: '2026-12-18T00:00:00.000Z',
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

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'm1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-18T00:01:00.000Z',
    ...over,
  }
}

function probation(over: Partial<ProbationRecord> = {}): ProbationRecord {
  return {
    id: 'p1',
    filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
    skillName: 'safe-coding',
    commitHash: 'abc1234',
    baselineScores: [60, 60, 60],
    checks: [60, 60, 60],
    poolSize: 17,
    verdict: 'improved',
    timestamp: '2026-12-18T00:02:00.000Z',
    ...over,
  }
}

function handoff(over: Partial<HandoffRecord> = {}): HandoffRecord {
  return {
    id: 'h1',
    timestamp: '2026-12-18T00:03:00.000Z',
    skillName: 'safe-coding',
    sinceCommit: 'abc1234',
    oldLessons: { count: 2, chars: 100 },
    newLessons: { count: 3, chars: 180, dirty: false },
    requested: 3,
    eligible: 3,
    measured: 6,
    k: 1,
    budgetExhausted: false,
    headroom: 'ok',
    pairs: [],
    aggregate: {
      meanDiff: 15,
      noise: 5,
      noiseUnestimated: false,
      minEffect: 20,
      verdict: 'not-better',
      tokensOld: 100,
      tokensNew: 120,
      tokenAccounting: 'full',
      damageOld: 0,
      damageNew: 0,
      damageDiff: 0,
    },
    ...over,
  }
}

function direction(over: Partial<CrsiDirection> = {}): CrsiDirection {
  return {
    id: 'dir1',
    target: 'safe-coding: missing source value',
    correction: 'read back deliverables',
    status: 'open',
    consecutiveRejections: 0,
    attempts: [{ proposalId: 'm1', timestamp: '2026-12-18T00:00:40.000Z' }],
    createdAt: '2026-12-18T00:00:30.000Z',
    updatedAt: '2026-12-18T00:01:00.000Z',
    ...over,
  }
}

describe('buildAuditChains', () => {
  it('empty input yields zero chains and zero coverage', () => {
    const s = buildAuditChains({ decisions: [], records: [] })
    expect(s.total).toBe(0)
    for (const st of [
      'signal',
      'diff',
      'measurement',
      'decision',
      'probation',
      'handoff',
    ] as const) {
      expect(s.links[st]).toEqual({ present: 0, missing: 0 })
    }
  })

  it('joins the whole chain by exact keys (id, proposalId, commitHash/sinceCommit)', () => {
    const s = buildAuditChains({
      decisions: [
        decision({
          id: 'm1',
          commitHash: 'abc1234',
          origin: 'prose',
          filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
          reason: 'net positive',
        }),
      ],
      records: [
        record({
          id: 'm1',
          origin: 'prose',
          problemKey: 'safe-coding: stale value',
          rationale: 'deliverable was not read back',
          attemptDiff: 'x'.repeat(120),
        }),
      ],
      probations: [probation({ proposalId: 'm1' })],
      handoffs: [handoff({ sinceCommit: 'abc1234' })],
      directions: [
        direction({
          attempts: [{ proposalId: 'm1', timestamp: '2026-12-18T00:00:40.000Z' }],
        }),
      ],
    })
    expect(s.total).toBe(1)
    const c = s.chains[0]!
    expect(c.id).toBe('m1')
    expect(c.origin).toBe('prose')
    expect(c.skillName).toBe('safe-coding')
    expect(c.signal).toContain('方向 dir1')
    expect(c.signal).toContain('problemKey safe-coding: stale value')
    expect(c.signal).toContain('rationale deliverable was not read back')
    expect(c.diff).toBe('diff 已记（120 字符）')
    expect(c.measurement).toContain('improved')
    expect(c.measurement).toContain('+20.0')
    expect(c.decision).toContain('human approved → merged')
    expect(c.decision).toContain('net positive')
    expect(c.probation).toContain('improved')
    expect(c.handoff).toContain('not-better')
    expect(s.links.signal).toEqual({ present: 1, missing: 0 })
    expect(s.links.diff).toEqual({ present: 1, missing: 0 })
    expect(s.links.measurement).toEqual({ present: 1, missing: 0 })
    expect(s.links.decision).toEqual({ present: 1, missing: 0 })
    expect(s.links.probation).toEqual({ present: 1, missing: 0 })
    expect(s.links.handoff).toEqual({ present: 1, missing: 0 })
  })

  it('joins probation by commitHash when proposalId is absent, and handoff via the same commitHash', () => {
    const s = buildAuditChains({
      decisions: [decision({ id: 'm1', commitHash: 'abc1234' })],
      records: [],
      probations: [probation({ commitHash: 'abc1234' })],
      handoffs: [handoff({ sinceCommit: 'abc1234' })],
    })
    const c = s.chains[0]!
    expect(c.probation).toContain('improved')
    expect(c.handoff).toContain('not-better')
  })

  it('does not infer missing links from filePath, time proximity, or other IDs', () => {
    const s = buildAuditChains({
      decisions: [
        decision({
          id: 'gate:aaaa',
          source: 'gate',
          decision: 'rejected',
          outcome: undefined,
          reason: 'blast radius empty',
          filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
        }),
      ],
      records: [],
      probations: [
        probation({
          proposalId: 'm2',
          commitHash: 'deadbeef',
          filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
        }),
      ],
      handoffs: [handoff({ sinceCommit: 'deadbeef' })],
    })
    const c = s.chains[0]!
    expect(c.measurement).toBeNull()
    expect(c.diff).toBeNull()
    expect(c.probation).toBeNull()
    expect(c.handoff).toBeNull()
    expect(s.links.probation).toEqual({ present: 0, missing: 1 })
    expect(s.links.handoff).toEqual({ present: 0, missing: 1 })
  })

  it('record-only chain: measurement and diff present, decision/probation/handoff missing', () => {
    const s = buildAuditChains({
      decisions: [],
      records: [
        record({
          id: 'r1',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
          attemptDiff: 'diff',
          timestamp: '2026-12-18T00:00:00.000Z',
        }),
      ],
    })
    const c = s.chains[0]!
    expect(c.origin).toBe('lessons')
    expect(c.filePath).toBe('apps/cli/crsi-lessons.md')
    expect(c.diff).toBe('diff 已记（4 字符）')
    expect(c.measurement).not.toBeNull()
    expect(c.decision).toBeNull()
    expect(c.probation).toBeNull()
    expect(c.handoff).toBeNull()
  })

  it('decision-only chain has everything else missing and still shows gate origin', () => {
    const s = buildAuditChains({
      decisions: [
        decision({
          id: 'proposal:bbbb',
          source: 'gate',
          decision: 'rejected',
          outcome: undefined,
          origin: 'rule',
          description: 'manual rule',
        }),
      ],
      records: [],
    })
    const c = s.chains[0]!
    expect(c.origin).toBe('rule')
    expect(c.signal).toContain('rationale manual rule')
    expect(c.diff).toBeNull()
    expect(c.measurement).toBeNull()
    expect(c.decision).toContain('gate rejected')
    expect(c.decision).not.toContain('→')
    expect(c.probation).toBeNull()
  })

  it('summarizes probation states (open / noInstrument / invalidated) and handoff ablation', () => {
    const s = buildAuditChains({
      decisions: [
        decision({ id: 'd1', commitHash: 'c1' }),
        decision({ id: 'd2', commitHash: 'c2' }),
        decision({ id: 'd3', commitHash: 'c3' }),
      ],
      records: [],
      probations: [
        probation({ id: 'p1', proposalId: 'd1', commitHash: 'c1', checks: [], verdict: undefined }),
        probation({ id: 'p2', proposalId: 'd2', commitHash: 'c2', noInstrument: true, checks: [] }),
      ],
      handoffs: [handoff({ sinceCommit: 'c2', ablation: 'lessons-on-vs-off' })],
    })
    const byId = new Map(s.chains.map((c) => [c.id, c]))
    expect(byId.get('d1')!.probation).toBe('观察中（0 次检查）')
    expect(byId.get('d2')!.probation).toContain('noInstrument')
    expect(byId.get('d2')!.handoff).toContain('lessons-on-vs-off')
    // d3 has no probation and no commit-linked probation → handoff missing
    expect(byId.get('d3')!.probation).toBeNull()
    expect(byId.get('d3')!.handoff).toBeNull()
  })

  it('dedupes repeated ids keeping the latest row and sorts newest first', () => {
    const s = buildAuditChains({
      decisions: [
        decision({ id: 'm1', timestamp: '2026-12-18T00:00:00.000Z', reason: 'old' }),
        decision({ id: 'm1', timestamp: '2026-12-18T00:05:00.000Z', reason: 'latest reason' }),
        decision({ id: 'm2', timestamp: '2026-12-18T00:02:00.000Z' }),
      ],
      records: [],
    })
    expect(s.total).toBe(2)
    expect(s.chains[0]!.id).toBe('m1')
    expect(s.chains[0]!.decision).toContain('latest reason')
    expect(s.chains[1]!.id).toBe('m2')
  })
})

describe('renderAuditReport', () => {
  it('renders empty state with heading and read-only footer', () => {
    const out = renderAuditReport({ decisions: [], records: [] })
    expect(out).toContain('### 机制审计链（只读')
    expect(out).toContain('阶段覆盖: 总 0 链')
    expect(out).toContain('暂无审计链')
    expect(out).toContain('不推断')
  })

  it('renders missing links literally as missing', () => {
    const out = renderAuditReport({
      decisions: [decision({ id: 'proposal:1234567890', source: 'gate', decision: 'rejected' })],
      records: [],
    })
    expect(out).toContain('signal: missing')
    expect(out).toContain('diff: missing')
    expect(out).toContain('测量: missing')
    expect(out).toContain('试用期: missing')
    expect(out).toContain('handoff: missing')
    expect(out).toContain('决定: gate rejected')
  })

  it('caps listed chains at 10 and reports the remainder', () => {
    const decisions = Array.from({ length: 12 }, (_, i) =>
      decision({
        id: `id-${String(i).padStart(2, '0')}`,
        timestamp: `2026-12-18T00:${String(i).padStart(2, '0')}:00.000Z`,
      }),
    )
    const out = renderAuditReport({ decisions, records: [] })
    expect(out).toContain('总 12 链')
    expect(out).toContain('另有 2 条链未列出')
    expect(out.match(/^  signal:/gm)).toHaveLength(10)
  })

  it('stage coverage counts present/total per stage', () => {
    const out = renderAuditReport({
      decisions: [decision({ id: 'm1', commitHash: 'abc1234' })],
      records: [record({ id: 'm1', attemptDiff: 'x' })],
    })
    expect(out).toContain('signal 0/1')
    expect(out).toContain('diff 1/1')
    expect(out).toContain('测量 1/1')
    expect(out).toContain('决定 1/1')
    expect(out).toContain('试用期 0/1')
    expect(out).toContain('handoff 0/1')
  })
})
