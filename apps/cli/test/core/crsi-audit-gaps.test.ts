import { describe, it, expect } from 'vitest'
import {
  AUDIT_STAGES,
  buildAuditChains,
  renderAuditReport,
  type AuditInput,
} from '../../src/core/crsi-audit'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ProbationRecord } from '../../src/core/probation'
import type { HandoffRecord } from '../../src/core/crsi-handoff'
import type { CrsiDirection } from '../../src/core/crsi-direction'

const rec = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [0, 0],
  postScores: [10, 10],
  deltaMean: 10,
  noise: 0,
  minEffect: 20,
  verdict: 'improved',
  ...over,
})

const dec = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'r1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  filePath: 'f.md',
  timestamp: '2026-12-18T00:00:00Z',
  ...over,
})

const pro = (over: Partial<ProbationRecord> = {}): ProbationRecord =>
  ({
    id: 'p1',
    proposalId: 'r1',
    commitHash: 'abc123',
    checks: [],
    ...over,
  }) as ProbationRecord

const hand = (over: Partial<HandoffRecord> = {}): HandoffRecord =>
  ({
    id: 'h1',
    sinceCommit: 'abc123',
    skillName: 'safe-coding',
    k: 3,
    aggregate: { verdict: 'better' },
    ...over,
  }) as HandoffRecord

describe('buildAuditChains 边界', () => {
  it('重复 id 取最后一条决定/记录；record 优先提供 timestamp/skillName，origin/filePath 决定优先', () => {
    const chains = buildAuditChains({
      decisions: [
        dec({
          id: 'x',
          origin: 'prose',
          filePath: 'dec.md',
          timestamp: '2026-12-19T00:00:00Z',
          description: 'old',
        }),
        dec({
          id: 'x',
          origin: 'rule',
          filePath: 'dec2.md',
          timestamp: '2026-12-19T00:00:00Z',
          description: 'new',
        }),
      ],
      records: [
        rec({
          id: 'x',
          origin: 'manual',
          changeSet: ['rec.md'],
          timestamp: '2026-12-18T00:00:00Z',
          skillName: 'sk',
        }),
        rec({
          id: 'x',
          origin: 'manual',
          changeSet: ['rec2.md'],
          timestamp: '2026-12-18T00:00:00Z',
          skillName: 'sk2',
        }),
      ],
    })
    expect(chains.total).toBe(1)
    const c = chains.chains[0]!
    expect(c.timestamp).toBe('2026-12-18T00:00:00Z')
    expect(c.skillName).toBe('sk2')
    expect(c.origin).toBe('rule')
    expect(c.filePath).toBe('dec2.md')
    expect(c.signal).toContain('rationale new')
    expect(c.measurement).toContain('k=2×2')
  })

  it('record-only：无 origin/filePath 键时省略；changeSet 空也不带 filePath；reason 缺省', () => {
    const c = buildAuditChains({
      decisions: [],
      records: [rec({ id: 'r', changeSet: [], origin: undefined, rationale: '' })],
    }).chains[0]!
    expect('origin' in c).toBe(false)
    expect('filePath' in c).toBe(false)
    expect('skillName' in c).toBe(true)
    expect(c.diff).toBeNull()
    expect(c.measurement).toBe('improved（Δ +10.0，k=2×2）')
    expect(c.signal).toBeNull()
  })

  it('measurement 负值与零的符号；decision 无 outcome / 空 reason 格式', () => {
    const neg = buildAuditChains({
      decisions: [],
      records: [rec({ id: 'n', deltaMean: -3.45, baselineScores: [0] })],
    })
    expect(neg.chains[0]!.measurement).toBe('improved（Δ -3.5，k=1×2）')
    const zero = buildAuditChains({ decisions: [], records: [rec({ id: 'z', deltaMean: 0 })] })
    expect(zero.chains[0]!.measurement).toBe('improved（Δ +0.0，k=2×2）')
    const d = buildAuditChains({
      decisions: [dec({ id: 'd', outcome: undefined, reason: '', source: 'gate' })],
      records: [],
    }).chains[0]!
    expect(d.decision).toBe('gate approved')
    expect(d.timestamp).toBe('2026-12-18T00:00:00Z')
  })

  it('truncateText：60 / 50 边界不截断，超 1 字符截断为 max-1 + 省略号', () => {
    const exact60 = 'a'.repeat(60)
    const long61 = 'b'.repeat(61)
    const exact50 = 'c'.repeat(50)
    const long51 = 'd'.repeat(51)
    const c60 = buildAuditChains({ decisions: [], records: [rec({ id: 'r', rationale: exact60 })] })
      .chains[0]!
    expect(c60.signal).toBe(`rationale ${exact60}`)
    const c61 = buildAuditChains({ decisions: [], records: [rec({ id: 'r', rationale: long61 })] })
      .chains[0]!
    expect(c61.signal).toBe(`rationale ${'b'.repeat(59)}…`)
    const d50 = buildAuditChains({
      decisions: [dec({ id: 'd', reason: exact50 })],
      records: [],
    }).chains[0]!
    expect(d50.decision).toBe(`human approved → merged：${exact50}`)
    const d51 = buildAuditChains({
      decisions: [dec({ id: 'd', reason: long51 })],
      records: [],
    }).chains[0]!
    expect(d51.decision).toBe(`human approved → merged：${'d'.repeat(49)}…`)
  })

  it('signal 拼接顺序：方向 → problemKey → rationale；record rationale 压过 decision description', () => {
    const dir = {
      id: 'dir-1',
      target: 'skill',
      correction: 'fix',
      attempts: [{ proposalId: 'r1', id: 'a1' }],
    } as unknown as CrsiDirection
    const c = buildAuditChains({
      decisions: [dec({ id: 'r1', problemKey: 'pk-dec', description: 'dec rationale' })],
      records: [rec({ id: 'r1', problemKey: 'pk-rec', rationale: 'rec rationale' })],
      directions: [dir],
    }).chains[0]!
    expect(c.signal).toBe(
      '方向 dir-1（target skill / fix）；problemKey pk-rec；rationale rec rationale',
    )
    const onlyDec = buildAuditChains({
      decisions: [dec({ id: 'd', problemKey: '', description: 'desc only' })],
      records: [],
    }).chains[0]!
    expect(onlyDec.signal).toBe('rationale desc only')
  })

  it('multiple attempts in a direction and duplicate proposalId: last direction wins', () => {
    const dirs: CrsiDirection[] = [
      {
        id: 'old',
        target: 't-old',
        correction: 'c-old',
        attempts: [{ proposalId: 'r1' }],
      } as unknown as CrsiDirection,
      {
        id: 'new',
        target: 't-new',
        correction: 'c-new',
        attempts: [{ proposalId: 'r1' }, { proposalId: 'r1' }],
      } as unknown as CrsiDirection,
    ]
    const c = buildAuditChains({
      decisions: [],
      records: [rec({ id: 'r1' })],
      directions: dirs,
    }).chains[0]!
    expect(c.signal).toBe('方向 new（target t-new / c-new）')
  })

  it('probation 状态四种分支；noInstrument 优先于 invalidated', () => {
    const chains = buildAuditChains({
      decisions: [],
      records: [
        rec({ id: 'r1' }),
        rec({ id: 'r2' }),
        rec({ id: 'r3' }),
        rec({ id: 'r4' }),
        rec({ id: 'r5' }),
      ],
      probations: [
        pro({ id: 'p1', proposalId: 'r1', checks: [{} as never] }),
        pro({ id: 'p2', proposalId: 'r2', noInstrument: true, checks: [] }),
        pro({
          id: 'p3',
          proposalId: 'r3',
          noInstrument: true,
          invalidated: 'judge-changed',
          checks: [{}, {}] as never[],
        }),
        pro({ id: 'p4', proposalId: 'r4', verdict: 'improved', checks: [{}, {}, {}] as never[] }),
        pro({ id: 'p5', proposalId: 'r5', checks: [] }),
      ],
    })
    const byId = new Map(chains.chains.map((c) => [c.id, c.probation]))
    expect(byId.get('r1')).toBe('观察中（1 次检查）')
    expect(byId.get('r2')).toBe('noInstrument（0 次检查）')
    expect(byId.get('r3')).toBe('noInstrument（2 次检查）')
    expect(byId.get('r4')).toBe('improved（3 次检查）')
    expect(byId.get('r5')).toBe('观察中（0 次检查）')
  })

  it('probation 状态 invalidated 不带 noInstrument 时优先于 verdict', () => {
    const c = buildAuditChains({
      decisions: [],
      records: [rec({ id: 'r1' })],
      probations: [pro({ invalidated: 'judge-changed', verdict: 'improved', checks: [] })],
    }).chains[0]!
    expect(c.probation).toBe('invalidated（judge-changed；0 次检查）')
  })

  it('同一 probation 同时经 proposalId 与 commitHash 命中只列一次；不同 probation 均列出', () => {
    const c = buildAuditChains({
      decisions: [dec({ id: 'r1', commitHash: 'abc' })],
      records: [],
      probations: [
        pro({ id: 'p1', proposalId: 'r1', commitHash: 'abc', verdict: 'improved' }),
        pro({ id: 'p2', proposalId: 'other', commitHash: 'abc', verdict: 'regressed' }),
      ],
    }).chains[0]!
    expect(c.probation).toBe('improved（0 次检查）；regressed（0 次检查）')
  })

  it('handoff 按 commitHash join：决定无 commitHash 时用首个 probation 的 commitHash；带 ablation 后缀', () => {
    const viaProb = buildAuditChains({
      decisions: [dec({ id: 'r1', commitHash: undefined })],
      records: [],
      probations: [pro({ commitHash: 'abc' })],
      handoffs: [
        hand({ id: 'h1', sinceCommit: 'abc', ablation: 'lessons-on-vs-off' }),
        hand({
          id: 'h2',
          sinceCommit: 'abc',
          aggregate: { verdict: 'inconclusive' } as never,
          k: 1,
          skillName: 's2',
        }),
      ],
    }).chains[0]!
    expect(viaProb.handoff).toBe(
      'better/lessons-on-vs-off（skill safe-coding，k=3）；inconclusive（skill s2，k=1）',
    )

    const decHashWins = buildAuditChains({
      decisions: [dec({ id: 'r1', commitHash: 'dec-commit' })],
      records: [],
      probations: [pro({ commitHash: 'prob-commit' })],
      handoffs: [
        hand({ id: 'h1', sinceCommit: 'prob-commit', skillName: 'prob' }),
        hand({ id: 'h2', sinceCommit: 'dec-commit', skillName: 'dec' }),
      ],
    }).chains[0]!
    expect(decHashWins.handoff).toBe('better（skill dec，k=3）')

    const noCommit = buildAuditChains({
      decisions: [dec({ id: 'r1', commitHash: undefined })],
      records: [],
      probations: [pro({ commitHash: undefined as never })],
      handoffs: [hand({ sinceCommit: 'abc' })],
    }).chains[0]!
    expect(noCommit.handoff).toBeNull()
  })

  it('记录 attemptDiff：空串也给 0 字符；undefined 为 missing', () => {
    const empty = buildAuditChains({ decisions: [], records: [rec({ id: 'a', attemptDiff: '' })] })
      .chains[0]!
    expect(empty.diff).toBe('diff 已记（0 字符）')
    const absent = buildAuditChains({ decisions: [], records: [rec({ id: 'a' })] }).chains[0]!
    expect(absent.diff).toBeNull()
  })

  it('links 覆盖计数与链条同源；排序同时间戳按 id 升序', () => {
    const s = buildAuditChains({
      decisions: [dec({ id: 'b', commitHash: 'abc' }), dec({ id: 'a', commitHash: 'zzz' })],
      records: [rec({ id: 'c', attemptDiff: 'x' })],
      probations: [pro({ proposalId: 'b', commitHash: 'abc' })],
      handoffs: [hand({ sinceCommit: 'abc' })],
    })
    expect(s.chains.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(s.links.decision).toEqual({ present: 2, missing: 1 })
    expect(s.links.probation).toEqual({ present: 1, missing: 2 })
    expect(s.links.handoff).toEqual({ present: 1, missing: 2 })
    expect(s.links.measurement).toEqual({ present: 1, missing: 2 })
    expect(AUDIT_STAGES).toEqual([
      'signal',
      'diff',
      'measurement',
      'decision',
      'probation',
      'handoff',
    ])
  })
})

describe('renderAuditReport 细项', () => {
  it('短 id 格式：gate / proposal / 其他 8 字符', () => {
    const input: AuditInput = {
      decisions: [
        dec({ id: 'gate:0123456789abcdef', timestamp: '', filePath: undefined as never }),
        dec({ id: 'proposal:fedcba9876543210', timestamp: '' }),
        dec({ id: 'regular-identifier', timestamp: '' }),
        dec({ id: 'short', timestamp: '' }),
      ],
      records: [],
    }
    const text = renderAuditReport(input)
    expect(text).toContain('[gate:01234567] 时间未测得 · origin missing · file missing')
    expect(text).toContain('[proposal:fedcba98]')
    expect(text).toContain('[regular-]')
    expect(text).toContain('[short]')
    expect(text).toContain('origin missing · file missing')
  })

  it('空输入阶段覆盖全为 0/total 且列空态提示', () => {
    const text = renderAuditReport({ decisions: [], records: [] })
    expect(text).toContain(
      '阶段覆盖: 总 0 链 · signal 0/0 · diff 0/0 · 测量 0/0 · 决定 0/0 · 试用期 0/0 · handoff 0/0',
    )
    expect(text).toContain('暂无审计链（决定台账与测量台账都为空）。')
  })

  it('阶段覆盖计数、skill 后缀与 missing 渲染', () => {
    const text = renderAuditReport({
      decisions: [dec({ id: 'd1' })],
      records: [rec({ id: 'd1', attemptDiff: 'd' })],
    })
    expect(text).toContain(
      '阶段覆盖: 总 1 链 · signal 0/1 · diff 1/1 · 测量 1/1 · 决定 1/1 · 试用期 0/1 · handoff 0/1',
    )
    expect(text).toContain('（skill safe-coding）')
    expect(text).toContain('signal: missing → diff: diff 已记（1 字符）')
    expect(text).toContain('→ 试用期: missing → handoff: missing')
  })

  it('恰好 10 条链不追加省略；11 条追加 1 条未列出；id 同时间排序', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        dec({ id: `id-${String(i).padStart(2, '0')}`, timestamp: '2026-12-18T00:00:00Z' }),
      )
    const ten = renderAuditReport({ decisions: many(10), records: [] })
    expect(ten).not.toContain('未列出')
    const eleven = renderAuditReport({ decisions: many(11), records: [] })
    expect(eleven).toContain('… 另有 1 条链未列出')
    const firstIdx = eleven.indexOf('[id-00')
    const lastIdx = eleven.indexOf('[id-09')
    expect(firstIdx).toBeGreaterThan(-1)
    expect(lastIdx).toBeGreaterThan(firstIdx)
  })
})
