import { describe, it, expect } from 'vitest'
import {
  FUNNEL_LONG_RUN_MIN_ATTEMPTS,
  classifyGateRejectionReason,
  formatEndToEndCostLines,
  isVisibleOnlyGain,
  renderProposalFunnelReport,
  summarizeEndToEndCost,
  summarizeProposalFunnel,
} from '../../src/core/crsi-funnel'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { CascadeSkipRecord } from '../../src/core/crsi-cascade'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { GeneralizationRecord } from '../../src/core/crsi-generalization'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-01T00:00:00.000Z',
  skillName: 'skill-a',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'd1',
  source: 'gate',
  decision: 'rejected',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...over,
})

const skip = (over: Partial<CascadeSkipRecord> = {}): CascadeSkipRecord => ({
  id: 's1',
  timestamp: '2026-12-01T00:00:00.000Z',
  skillName: 'skill-a',
  filePath: 'f.md',
  reason: 'all-no-output',
  outcome: 'failed',
  screenSeed: 0,
  screenTaskIds: ['t1'],
  taskOutcomes: [],
  skipped: true,
  durationMs: 10,
  ...over,
})

const direction = (over: Partial<CrsiDirection> = {}): CrsiDirection =>
  ({
    id: 'dir-1',
    target: 'target-key',
    correction: 'fix it',
    status: 'ended',
    endReason: 'explicit',
    consecutiveRejections: 0,
    attempts: [{ proposalId: 'p1', timestamp: '2026-12-01T00:00:00.000Z' }],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:01:00.000Z',
    endedAt: '2026-12-01T00:01:00.000Z',
    ...over,
  }) as CrsiDirection

const gen = (over: Partial<GeneralizationRecord> = {}): GeneralizationRecord => ({
  id: 'g1',
  timestamp: '2026-12-01T00:00:00.000Z',
  skillName: 'skill-a',
  k: 5,
  holdoutPool: 'sealed',
  visibleGain: 10,
  holdoutGain: 2,
  gap: 0.8,
  reason: null,
  visibleTasks: 2,
  holdoutTasks: 2,
  ...over,
})

describe('classifyGateRejectionReason 细项', () => {
  it('大小写不敏感、优先级按顺序、空/未知识别为 other', () => {
    expect(classifyGateRejectionReason('BLAST RADIUS missing')).toBe('blast-radius')
    expect(classifyGateRejectionReason('Blast radius + merge convergence')).toBe('blast-radius')
    expect(classifyGateRejectionReason('必须收敛')).toBe('convergence')
    expect(classifyGateRejectionReason('MERGE CONVERGENCE x')).toBe('convergence')
    expect(classifyGateRejectionReason('content screen private match')).toBe('content-screen')
    expect(classifyGateRejectionReason('Component Mismatch')).toBe('origin')
    expect(classifyGateRejectionReason('sandbox tests failed (1)')).toBe('sandbox-tests')
    expect(classifyGateRejectionReason('anchor regression')).toBe('reward-or-directional')
    expect(classifyGateRejectionReason('directional regret gate')).toBe('reward-or-directional')
    expect(classifyGateRejectionReason('reward regression')).toBe('reward-or-directional')
    expect(classifyGateRejectionReason(undefined)).toBe('other')
    expect(classifyGateRejectionReason('')).toBe('other')
    expect(classifyGateRejectionReason('some unknown gate')).toBe('other')
    expect(classifyGateRejectionReason('content screen + blast radius')).toBe('blast-radius')
    expect(classifyGateRejectionReason('component mismatch + sandbox tests failed')).toBe('origin')
  })
})

describe('isVisibleOnlyGain 细项', () => {
  it('可见 >0 且留出 ≤0 才为真（0 与负均可）；任一 null 不判', () => {
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: 0 }))).toBe(true)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: -5 }))).toBe(true)
    expect(isVisibleOnlyGain(gen({ visibleGain: 0, holdoutGain: 0 }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: -1, holdoutGain: -5 }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: null, holdoutGain: 0 }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: null }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: 0.1 }))).toBe(false)
  })
})

describe('summarizeProposalFunnel 细项', () => {
  it('gate 来源只计 rejected；gate approved 既不计拒绝也不计人类批准', () => {
    const s = summarizeProposalFunnel({
      decisions: [
        decision({ id: 'g1', source: 'gate', decision: 'rejected', reason: 'blast radius' }),
        decision({ id: 'g2', source: 'gate', decision: 'approved', outcome: 'merged' }),
        decision({ id: 'h1', source: 'human', decision: 'rejected' }),
        decision({ id: 'h2', source: undefined as never, decision: 'rejected' }),
        decision({ id: 'h3', source: 'human', decision: 'approved', outcome: 'merged' }),
        decision({ id: 'h4', source: 'human', decision: 'approved', outcome: 'merge-failed' }),
        decision({ id: 'h5', source: 'human', decision: 'approved' }),
      ],
      records: [],
    })
    expect(s.stages.gateRejected).toBe(1)
    expect(s.stages.gateRejectedByCategory['blast-radius']).toBe(1)
    expect(s.stages.humanRejected).toBe(2)
    expect(s.stages.humanApproved).toBe(3)
    expect(s.stages.humanMerged).toBe(1)
    expect(s.stages.humanMergeFailed).toBe(1)
  })

  it('去重最新：决定/记录/跳过/泛化同 id 取最后一条', () => {
    const s = summarizeProposalFunnel({
      decisions: [
        decision({ id: 'd', decision: 'rejected' }),
        decision({ id: 'd', source: 'human', decision: 'approved', outcome: 'merged' }),
      ],
      records: [
        record({ id: 'r', verdict: 'improved' }),
        record({ id: 'r', verdict: 'regressed' }),
      ],
      cascadeSkips: [
        skip({ id: 's', outcome: 'failed' }),
        skip({ id: 's', outcome: 'unmeasured' }),
      ],
      generalization: [
        gen({ id: 'g', visibleGain: 10, holdoutGain: 0 }),
        gen({ id: 'g', visibleGain: 10, holdoutGain: 5 }),
      ],
    })
    expect(s.stages.humanRejected).toBe(0)
    expect(s.stages.humanMerged).toBe(1)
    expect(s.stages.improved).toBe(0)
    expect(s.stages.regressed).toBe(1)
    expect(s.stages.cascadeSkippedFailed).toBe(0)
    expect(s.stages.cascadeSkippedUnmeasured).toBe(1)
    expect(s.failures.visibleOnlyGain.count).toBe(0)
    expect(s.endToEndCost.records).toBe(1)
  })

  it('invalidNoCredit：total 只含闸门拒 + 预筛判废；预筛未测单列不进 total', () => {
    const s = summarizeProposalFunnel({
      decisions: [decision({ id: 'g', reason: 'blast radius' })],
      records: [],
      cascadeSkips: [
        skip({ id: 's1', outcome: 'failed' }),
        skip({ id: 's2', outcome: 'unmeasured' }),
        skip({ id: 's3', outcome: 'weird' as never }),
      ],
    })
    expect(s.failures.invalidNoCredit).toEqual({
      gateRejected: 1,
      cascadeScreened: 2,
      cascadeUnmeasured: 1,
      total: 3,
    })
  })

  it('方向：open 计在途、merged 跳过、按阈值 3 分 long-run / early-stop；空 endReason 省略', () => {
    const d = (id: string, attempts: number, over: Partial<CrsiDirection> = {}) =>
      direction({
        id,
        attempts: Array.from({ length: attempts }, (_, i) => ({
          proposalId: `${id}-p${i}`,
          timestamp: '2026-12-01T00:00:00.000Z',
        })),
        ...over,
      })
    const s = summarizeProposalFunnel({
      decisions: [],
      records: [],
      directions: [
        d('open', 4, { status: 'open', endReason: 'explicit' }),
        d('merged', 4, { endReason: 'merged' }),
        d('long', 3, { endReason: 'attempt-limit' }),
        d('early', 2, { endReason: undefined }),
        d('imp-attempt', 1, {
          status: 'ended',
          attempts: [{ proposalId: 'x', verdict: 'improved' } as never],
        }),
        d('imp-record', 1, { endReason: 'explicit' }),
        d('exact2', 2),
      ],
    })
    expect(s.failures.openZeroGain).toBe(1)
    expect(s.failures.noGainAfterLongRun.map((f) => f.id)).toEqual(['long'])
    expect(s.failures.earlyStop.map((f) => f.id)).toEqual(['early', 'imp-record', 'exact2'])
    expect(s.failures.noGainAfterLongRun[0]!.endReason).toBe('attempt-limit')
    expect('endReason' in s.failures.earlyStop[0]!).toBe(false)
    // imp-record 通过测量台账的 verdict 视作 improved（不在失败列表）
    expect(s.failures.earlyStop.some((f) => f.id === 'imp-record')).toBe(true)
    const withRecord = summarizeProposalFunnel({
      decisions: [],
      records: [record({ id: 'imp-record-p0', verdict: 'improved' })],
      directions: [d('imp-record', 1)],
    })
    expect(withRecord.failures.earlyStop).toEqual([])
    expect(FUNNEL_LONG_RUN_MIN_ATTEMPTS).toBe(3)
  })

  it('attemptTokens：无记录时取决定的 proposalTokens；各分量累加与未测计数', () => {
    const mk = (
      id: string,
      recOver: Partial<ImprovementRecord> | null,
      decOver: Partial<CrsiDecision> = {},
    ) =>
      summarizeProposalFunnel({
        decisions: [{ ...decision({ id, source: 'human' }), ...decOver }],
        records: recOver ? [{ ...record({ id }), ...recOver }] : [],
        directions: [
          direction({
            id: `dir-${id}`,
            target: id,
            attempts: [{ proposalId: id, timestamp: '2026-12-01T00:00:00.000Z' }],
          }),
        ],
      }).failures.earlyStop[0]!

    // 无记录，决定带 proposalTokens
    const f1 = mk('p1', null, { proposalTokens: 7 })
    expect(f1.tokensObserved).toBe(7)
    expect(f1.tokensUnmeasuredAttempts).toBe(0)
    // 无记录，决定不带 proposalTokens
    const f2 = mk('p2', null)
    expect(f2.tokensObserved).toBeNull()
    expect(f2.tokensUnmeasuredAttempts).toBe(1)
    // 完整记录：四分量全齐，proposal 优先取记录上的
    const f3 = mk(
      'p3',
      {
        baselineTokens: [1, 2],
        postTokens: [3],
        screenTokens: 10,
        proposalTokens: 20,
        judgeTokens: 0,
      },
      { proposalTokens: 999 },
    )
    expect(f3.tokensObserved).toBe(36)
    expect(f3.tokensUnmeasuredAttempts).toBe(0)
    // 部分：缺 screen/judge，proposal 回退决定的，measurement 缺 post
    const f4 = mk(
      'p4',
      { baselineTokens: [5], postTokens: [], proposalTokens: undefined },
      { proposalTokens: 4 },
    )
    expect(f4.tokensObserved).toBe(9)
    expect(f4.tokensUnmeasuredAttempts).toBe(1)
    // 空基线/后测数组算已知 0；缺 screen/judge/proposal 各导致不完整但 anyKnown
    const f5 = mk('p5', { baselineTokens: [], postTokens: [] })
    expect(f5.tokensObserved).toBe(0)
    expect(f5.tokensUnmeasuredAttempts).toBe(1)
    // 多尝试累加：一条已知一条未知，unmeasuredAttempts 只计不完整那条
    const f6 = summarizeProposalFunnel({
      decisions: [],
      records: [
        record({
          id: 'a',
          baselineTokens: [10],
          postTokens: [10],
          screenTokens: 0,
          proposalTokens: 0,
          judgeTokens: 0,
        }),
      ],
      directions: [
        direction({
          id: 'multi',
          attempts: [
            { proposalId: 'a', timestamp: '2026-12-01T00:00:00.000Z' },
            { proposalId: 'missing', timestamp: '2026-12-01T00:00:00.000Z' },
          ],
        }),
      ],
    }).failures.earlyStop[0]!
    expect(f6.tokensObserved).toBe(20)
    expect(f6.tokensUnmeasuredAttempts).toBe(1)
  })

  it('方向耗时：endedAt 优先、缺 endedAt 回落 updatedAt、不可解析 null、负值归 0', () => {
    const f = (over: Partial<CrsiDirection>) =>
      summarizeProposalFunnel({
        decisions: [],
        records: [],
        directions: [
          direction({
            attempts: [{ proposalId: 'x', timestamp: '2026-12-01T00:00:00.000Z' }],
            ...over,
          }),
        ],
      }).failures.earlyStop[0]!.elapsedMs

    expect(
      f({
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:10Z',
        endedAt: '2026-01-01T00:00:20Z',
      }),
    ).toBe(20_000)
    expect(
      f({
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:30Z',
        endedAt: undefined,
      }),
    ).toBe(30_000)
    expect(f({ createdAt: 'bad', updatedAt: '2026-01-01T00:00:30Z' })).toBeNull()
    expect(
      f({ createdAt: '2026-01-01T00:00:00Z', updatedAt: 'bad', endedAt: undefined }),
    ).toBeNull()
    expect(
      f({
        createdAt: '2026-01-01T00:00:30Z',
        updatedAt: '2026-01-01T00:00:00Z',
        endedAt: '2026-01-01T00:00:00Z',
      }),
    ).toBe(0)
  })

  it('visible-only skills 按次数降序、同数按 skillName 升序；记录可对应多 skill', () => {
    const s = summarizeProposalFunnel({
      decisions: [],
      records: [],
      generalization: [
        gen({ id: '1', skillName: 'beta', visibleGain: 10, holdoutGain: 0 }),
        gen({ id: '2', skillName: 'alpha', visibleGain: 10, holdoutGain: 0 }),
        gen({ id: '3', skillName: 'beta', visibleGain: 5, holdoutGain: -1 }),
        gen({ id: '4', skillName: 'gamma', visibleGain: 10, holdoutGain: 1 }),
      ],
    })
    expect(s.failures.visibleOnlyGain).toEqual({
      count: 3,
      skills: [
        { skillName: 'beta', count: 2 },
        { skillName: 'alpha', count: 1 },
      ],
    })
  })
})

describe('summarizeEndToEndCost 细项', () => {
  it('空记录：全 0 计数，ratio null；重复 id 取最新', () => {
    const empty = summarizeEndToEndCost([])
    expect(empty).toEqual({
      records: 0,
      measurement: { tokens: 0, reported: 0, unmeasured: 0 },
      screen: { tokens: 0, reported: 0, unmeasured: 0 },
      proposal: { tokens: 0, reported: 0, unmeasured: 0 },
      judge: { tokens: 0, reported: 0, unmeasured: 0 },
      endToEndRecords: 0,
      endToEndTotalTokens: 0,
      endToEndImproved: 0,
      improvedWithoutEndToEnd: 0,
      tokensPerImproved: null,
    })
    const dup = summarizeEndToEndCost([
      record({
        id: 'r',
        verdict: 'improved',
        baselineTokens: [100],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'r',
        verdict: 'improved',
        baselineTokens: [],
        postTokens: [],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
    ])
    expect(dup.records).toBe(1)
    expect(dup.measurement).toEqual({ tokens: 0, reported: 1, unmeasured: 0 })
  })

  it('四分量齐全才计入端到端；单侧 measurement 缺席不算；0 是合法读数', () => {
    const c = summarizeEndToEndCost([
      // 只有 baselineTokens，缺 postTokens ⇒ measurement 未测得
      record({
        id: 'half',
        verdict: 'improved',
        baselineTokens: [10],
        screenTokens: 1,
        proposalTokens: 1,
        judgeTokens: 1,
      }),
      // 完整零读数
      record({
        id: 'zero',
        verdict: 'improved',
        baselineTokens: [],
        postTokens: [],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      // 非 improved 完整
      record({
        id: 'other',
        verdict: 'inconclusive',
        baselineTokens: [5],
        postTokens: [5],
        screenTokens: 2,
        proposalTokens: 3,
        judgeTokens: 4,
      }),
    ])
    expect(c.measurement).toEqual({ tokens: 10, reported: 2, unmeasured: 1 })
    expect(c.screen).toEqual({ tokens: 3, reported: 3, unmeasured: 0 })
    expect(c.endToEndRecords).toBe(2)
    expect(c.endToEndTotalTokens).toBe(19)
    expect(c.endToEndImproved).toBe(1)
    expect(c.improvedWithoutEndToEnd).toBe(1)
    expect(c.tokensPerImproved).toBe(19)
  })

  it('tokensPerImproved 四舍五入到整数，分母只算完整 improved', () => {
    const mk = (id: string) =>
      record({
        id,
        verdict: 'improved' as const,
        baselineTokens: [10],
        postTokens: [11],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      })
    expect(summarizeEndToEndCost([mk('a'), mk('b'), mk('c')]).tokensPerImproved).toBe(21) // 63/3
    const two = summarizeEndToEndCost([
      record({
        id: 'a',
        verdict: 'improved',
        baselineTokens: [5],
        postTokens: [1],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'b',
        verdict: 'improved',
        baselineTokens: [4],
        postTokens: [1],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'c',
        verdict: 'inconclusive',
        baselineTokens: [],
        postTokens: [],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
    ])
    // 11/2 = 5.5 → Math.round 6
    expect(two.tokensPerImproved).toBe(6)
    const thirds = summarizeEndToEndCost([
      record({
        id: 'a',
        verdict: 'improved',
        baselineTokens: [1],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'b',
        verdict: 'improved',
        baselineTokens: [1],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'c',
        verdict: 'improved',
        baselineTokens: [1],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
    ])
    // 3/3=1
    expect(thirds.tokensPerImproved).toBe(1)
    const twoThirds = summarizeEndToEndCost([
      record({
        id: 'a',
        verdict: 'improved',
        baselineTokens: [4],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'b',
        verdict: 'improved',
        baselineTokens: [4],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
      record({
        id: 'c',
        verdict: 'improved',
        baselineTokens: [3],
        postTokens: [0],
        screenTokens: 0,
        proposalTokens: 0,
        judgeTokens: 0,
      }),
    ])
    // 11/3 = 3.67 → 4
    expect(twoThirds.tokensPerImproved).toBe(4)
  })
})

describe('formatEndToEndCostLines 细项', () => {
  it('records=0 ⇒ 空数组', () => {
    expect(formatEndToEndCostLines(summarizeEndToEndCost([]))).toEqual([])
  })

  it('有 ratio 且无缺读数不追加缺读数注记；有缺读数追加；含千分位', () => {
    const full = formatEndToEndCostLines(
      summarizeEndToEndCost([
        record({
          id: 'a',
          verdict: 'improved',
          baselineTokens: [600],
          postTokens: [400],
          screenTokens: 10,
          proposalTokens: 20,
          judgeTokens: 0,
        }),
      ]),
    )
    expect(full[0]).toBe(
      '💸 端到端每次 improved 的 token: 1,030（合计 1,030 ÷ 1 次带端到端读数的 improved；测量两臂 + 预筛 + 提案产出 + 判题）',
    )
    expect(full).toHaveLength(2)
    const missing = formatEndToEndCostLines(
      summarizeEndToEndCost([
        record({
          id: 'a',
          verdict: 'improved',
          baselineTokens: [1],
          postTokens: [0],
          screenTokens: 0,
          proposalTokens: 0,
          judgeTokens: 0,
        }),
        record({ id: 'b', verdict: 'improved' }),
      ]),
    )
    expect(missing[0]).toContain('另有 1 次 improved 缺端到端读数，未计入')
  })

  it('无分母且无缺端到端 improved ⇒ 「暂无」line（未测得 ≠ 便宜）', () => {
    const lines = formatEndToEndCostLines(
      summarizeEndToEndCost([record({ id: 'a', verdict: 'inconclusive' })]),
    )
    expect(lines[0]).toBe(
      '💸 端到端每次 improved 的 token: 暂无（0 次带端到端读数的 improved —— 未测得 ≠ 便宜）',
    )
    expect(lines[1]).toBe(
      '   分量（缺席按未测得、不补 0；端到端完整读数 0/1 条）: 测量两臂 未测得（0 条已报 / 1 条未测） · 预筛 未测得（0 条已报 / 1 条未测） · 提案产出 未测得（0 条已报 / 1 条未测） · 判题 未测得（0 条已报 / 1 条未测）',
    )
  })

  it('formatTally：reported 0 即使 tokens 非 0（合成）也显示未测得；reported >0 显示千分位', () => {
    const lines = formatEndToEndCostLines({
      records: 2,
      measurement: { tokens: 1234, reported: 1, unmeasured: 1 },
      screen: { tokens: 99, reported: 0, unmeasured: 2 },
      proposal: { tokens: 0, reported: 2, unmeasured: 0 },
      judge: { tokens: 0, reported: 0, unmeasured: 2 },
      endToEndRecords: 0,
      endToEndTotalTokens: 0,
      endToEndImproved: 0,
      improvedWithoutEndToEnd: 0,
      tokensPerImproved: null,
    })
    expect(lines[1]).toContain('测量两臂 1,234（1 条已报 / 1 条未测）')
    expect(lines[1]).toContain('预筛 未测得（0 条已报 / 2 条未测）')
    expect(lines[1]).toContain('提案产出 0（2 条已报 / 0 条未测）')
  })
})

describe('renderProposalFunnelReport 细项', () => {
  const baseSummary = () => summarizeProposalFunnel({ decisions: [], records: [] })

  it('空摘要：闸门拒绝分类为「无」、visible-only 说明行、两个失败列表 0、端到端计数、只读脚注', () => {
    const text = renderProposalFunnelReport(baseSummary())
    expect(text.split('\n')[0]).toBe('### 提案漏斗（只读 · 不进任何 verdict / 闸门）')
    expect(text).toContain(
      '阶段: 闸门拒绝 0 · 人类拒绝 0 · 人类批准 0（已合并 0 · 合并失败 0）· 预筛跳过 0 · inconclusive 0 · regressed 0 · improved 0',
    )
    expect(text).toContain('闸门拒绝分类: 无')
    expect(text).toContain('- invalid/no-credit: 0（闸门拒绝 0 + 预筛判废 0）')
    expect(text).toContain(
      '- visible-only gain: 0 轮（泛化台账里没有「可见池增益 > 0 且留出池增益 ≤ 0」的读数 —— 缺 holdout 读数不判）',
    )
    expect(text).toContain(
      '- no-gain-after-long-run（方向台账已结束、≥ 3 次尝试、0 improved）: 0 个\n',
    )
    expect(text).toContain('- early-stop（方向台账已结束、< 3 次尝试即放弃、0 improved）: 0 个\n')
    expect(text).toContain('端到端成本：0/0 条测量有完整读数（见 RSI Tax 段）。')
    expect(text).toContain('只读说明：失败模式只描述台账里已发生的事')
  })

  it('闸门分类按闭集顺序过滤 >0；invalid/no-credit 带预筛未测得注记', () => {
    const s = summarizeProposalFunnel({
      decisions: [
        decision({ id: 'a', reason: 'sandbox tests failed' }),
        decision({ id: 'b', reason: 'blast radius' }),
        decision({ id: 'c', reason: 'reward regression' }),
        decision({ id: 'd', reason: 'unknown reason' }),
      ],
      records: [],
      cascadeSkips: [
        skip({ id: 's1', outcome: 'failed' }),
        skip({ id: 's2', outcome: 'unmeasured' }),
      ],
    })
    const text = renderProposalFunnelReport(s)
    expect(text).toContain(
      '闸门拒绝分类: blast-radius 1 · sandbox-tests 1 · reward-or-directional 1 · other 1',
    )
    expect(text).toContain(
      '- invalid/no-credit: 5（闸门拒绝 4 + 预筛判废 1；另有预筛未测得/仪器故障 1 未计入）',
    )
  })

  it('open 在途注记只在 >0 时出现；可见-only 超过 10 个 skill 截断', () => {
    const s = summarizeProposalFunnel({
      decisions: [],
      records: [],
      directions: [
        direction({ id: 'o1', status: 'open' }),
        direction({ id: 'o2', status: 'open' }),
      ],
      generalization: Array.from({ length: 12 }, (_, i) =>
        gen({
          id: `g${i}`,
          skillName: `s${String(i).padStart(2, '0')}`,
          visibleGain: 5,
          holdoutGain: 0,
        }),
      ),
    })
    const text = renderProposalFunnelReport(s)
    expect(text).toContain('（另有 2 个在途 open 方向，不算失败）')
    expect(text).toContain(
      '- visible-only gain: 12 轮（s00 1 · s01 1 · s02 1 · s03 1 · s04 1 · s05 1 · s06 1 · s07 1 · s08 1 · s09 1 … 另有 2 个 skill）',
    )

    const noOpen = renderProposalFunnelReport(baseSummary())
    expect(noOpen).not.toContain('open 方向')
    expect(noOpen).not.toContain('另有')
  })

  it('失败行：耗时 ms/s/m/h 格式化、token 未测得与已报及未测尝试后缀、endReason 后缀', () => {
    const base = '2026-01-01T00:00:00.000Z'
    const at = (ms: number) => new Date(Date.parse(base) + ms).toISOString()
    const mkDir = (id: string, ms: number, over: Partial<CrsiDirection> = {}) =>
      direction({
        id,
        target: id,
        attempts: [{ proposalId: id, timestamp: '2026-12-01T00:00:00.000Z' }],
        createdAt: base,
        endedAt: at(ms),
        updatedAt: at(ms),
        ...over,
      })
    const s = summarizeProposalFunnel({
      decisions: [],
      records: [
        record({
          id: 'withtok',
          baselineTokens: [1000],
          postTokens: [234],
          screenTokens: 0,
          proposalTokens: 0,
          judgeTokens: 0,
        }),
        record({ id: 'partial', baselineTokens: [2], postTokens: [3] }),
      ],
      directions: [
        mkDir('ms', 999, { endReason: 'attempt-limit' }),
        mkDir('sec', 1500),
        mkDir('min', 90_000),
        mkDir('hour', 3_600_000 * 1.5),
        mkDir('withtok', 1000),
        mkDir('partial', 1000),
      ],
    })
    const text = renderProposalFunnelReport(s)
    expect(text).toContain('  - [ms] 尝试 1 次 · 耗时 999ms · token 未测得 · 结束 attempt-limit')
    expect(text).toContain('  - [sec] 尝试 1 次 · 耗时 1.5s · token 未测得')
    expect(text).toContain('  - [min] 尝试 1 次 · 耗时 1.5m · token 未测得')
    expect(text).toContain('  - [hour] 尝试 1 次 · 耗时 1.5h · token 未测得')
    expect(text).toContain('  - [withtok] 尝试 1 次 · 耗时 1.0s · token 已报 1,234')
    expect(text).toContain('  - [partial] 尝试 1 次 · 耗时 1.0s · token 已报 5（1 次尝试未测得）')
  })

  it('耗时未测得显示「耗时未测得」；失败列表超过 10 条截断并计数余量；恰好 10 条不追加', () => {
    const bad = direction({
      id: 'bad',
      target: 'bad',
      createdAt: 'nope',
      endedAt: 'nope',
      attempts: [{ proposalId: 'x', timestamp: '2026-12-01T00:00:00.000Z' }],
    })
    const single = renderProposalFunnelReport(
      summarizeProposalFunnel({ decisions: [], records: [], directions: [bad] }),
    )
    expect(single).toContain('  - [bad] 尝试 1 次 · 耗时未测得 · token 未测得')

    const many = Array.from({ length: 12 }, (_, i) =>
      direction({
        id: `d${i}`,
        target: `t${i}`,
        attempts: [{ proposalId: 'x', timestamp: '2026-12-01T00:00:00.000Z' }],
      }),
    )
    const early = many
    const long = Array.from({ length: 12 }, (_, i) =>
      direction({
        id: `l${i}`,
        target: `lt${i}`,
        attempts: [
          { proposalId: 'x', timestamp: '2026-12-01T00:00:00.000Z' },
          { proposalId: 'y', timestamp: '2026-12-01T00:00:00.000Z' },
          { proposalId: 'z', timestamp: '2026-12-01T00:00:00.000Z' },
        ],
      }),
    )
    const text = renderProposalFunnelReport(
      summarizeProposalFunnel({ decisions: [], records: [], directions: [...early, ...long] }),
    )
    // early-stop 与 long-run 各 12 条 ⇒ 各截断，各多 2 条
    expect(text.match(/… 另有 2 个未列出/g)).toHaveLength(2)
    const exactly = renderProposalFunnelReport(
      summarizeProposalFunnel({
        decisions: [],
        records: [],
        directions: many.slice(0, 10),
      }),
    )
    expect(exactly).not.toContain('未列出')
  })
})
