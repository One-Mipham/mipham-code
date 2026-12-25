import { describe, it, expect } from 'vitest'
import {
  FUNNEL_LONG_RUN_MIN_ATTEMPTS,
  GATE_REJECTION_CATEGORIES,
  classifyGateRejectionReason,
  isVisibleOnlyGain,
  summarizeEndToEndCost,
  summarizeProposalFunnel,
  formatEndToEndCostLines,
  renderProposalFunnelReport,
  summarizePolicyAmortization,
  formatPolicyAmortizationLine,
} from '../../src/core/crsi-funnel'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { CascadeSkipRecord } from '../../src/core/crsi-cascade'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { GeneralizationRecord } from '../../src/core/crsi-generalization'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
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
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'gate',
    decision: 'rejected',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function skip(over: Partial<CascadeSkipRecord> = {}): CascadeSkipRecord {
  return {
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
  }
}

function direction(over: Partial<CrsiDirection> = {}): CrsiDirection {
  return {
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
  }
}

function gen(over: Partial<GeneralizationRecord> = {}): GeneralizationRecord {
  return {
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
  }
}

describe('classifyGateRejectionReason', () => {
  it('maps each known gate reason to its funnel category', () => {
    expect(
      classifyGateRejectionReason('blast radius 未声明：自修改必须枚举触及的全部代码路径。'),
    ).toBe('blast-radius')
    expect(classifyGateRejectionReason('合并型提案必须收敛，但脚手架增长了：字节数 1 → 2。')).toBe(
      'convergence',
    )
    expect(classifyGateRejectionReason('Content screen rejected: secret (1)')).toBe(
      'content-screen',
    )
    expect(
      classifyGateRejectionReason(
        "Component mismatch: origin 'rule' targets a.md, but rule proposals must target b.md",
      ),
    ).toBe('origin')
    expect(classifyGateRejectionReason('Sandbox tests failed (2 failed)')).toBe('sandbox-tests')
    expect(classifyGateRejectionReason('Anchor regression: a')).toBe('reward-or-directional')
    expect(classifyGateRejectionReason('Directional regret gate (x): worse')).toBe(
      'reward-or-directional',
    )
    expect(classifyGateRejectionReason('Reward regression (x): score 1 < last 2')).toBe(
      'reward-or-directional',
    )
  })

  it('unknown or missing reason falls into other instead of guessing', () => {
    expect(classifyGateRejectionReason('apply failed: protected path')).toBe('other')
    expect(classifyGateRejectionReason('')).toBe('other')
    expect(classifyGateRejectionReason(undefined)).toBe('other')
  })

  it('exposes all categories', () => {
    expect(GATE_REJECTION_CATEGORIES).toContain('other')
    expect(GATE_REJECTION_CATEGORIES).toHaveLength(7)
  })
})

describe('summarizeProposalFunnel stages', () => {
  it('aggregates gate rejections by category, human decisions, skips and verdicts', () => {
    const decisions: CrsiDecision[] = [
      decision({ id: 'g1', reason: 'blast radius 未声明' }),
      decision({ id: 'g2', reason: 'Content screen rejected: x (1)' }),
      decision({ id: 'g3', reason: 'Sandbox tests failed (1 failed)' }),
      decision({ id: 'g4', source: 'human', decision: 'rejected' }),
      decision({ id: 'g5', source: 'human', decision: 'approved', outcome: 'merged' }),
      decision({ id: 'g6', source: 'human', decision: 'approved', outcome: 'merge-failed' }),
    ]
    const records: ImprovementRecord[] = [
      record({ id: 'r1', verdict: 'improved' }),
      record({ id: 'r2', verdict: 'regressed' }),
      record({ id: 'r3', verdict: 'inconclusive' }),
    ]
    const skips = [skip({ id: 's1', outcome: 'failed' }), skip({ id: 's2', outcome: 'unmeasured' })]
    const s = summarizeProposalFunnel({ decisions, records, cascadeSkips: skips }).stages
    expect(s.gateRejected).toBe(3)
    expect(s.gateRejectedByCategory['blast-radius']).toBe(1)
    expect(s.gateRejectedByCategory['content-screen']).toBe(1)
    expect(s.gateRejectedByCategory['sandbox-tests']).toBe(1)
    expect(s.gateRejectedByCategory['other']).toBe(0)
    expect(s.humanRejected).toBe(1)
    expect(s.humanApproved).toBe(2)
    expect(s.humanMerged).toBe(1)
    expect(s.humanMergeFailed).toBe(1)
    expect(s.cascadeSkippedFailed).toBe(1)
    expect(s.cascadeSkippedUnmeasured).toBe(1)
    expect(s.improved).toBe(1)
    expect(s.regressed).toBe(1)
    expect(s.inconclusive).toBe(1)
  })

  it('dedupes repeated decision ids (latest wins) and reports invalid/no-credit without instrument faults', () => {
    const decisions = [
      decision({ id: 'g1', reason: 'blast radius 未声明' }),
      decision({ id: 'g1', reason: 'Content screen rejected: x (1)' }),
    ]
    const skips = [skip({ id: 's1', outcome: 'failed' }), skip({ id: 's2', outcome: 'unmeasured' })]
    const out = summarizeProposalFunnel({ decisions, records: [], cascadeSkips: skips })
    expect(out.stages.gateRejected).toBe(1)
    expect(out.stages.gateRejectedByCategory['content-screen']).toBe(1)
    expect(out.failures.invalidNoCredit).toEqual({
      gateRejected: 1,
      cascadeScreened: 1,
      cascadeUnmeasured: 1,
      total: 2,
    })
  })
})

describe('failure modes', () => {
  it('classifies ended zero-improved directions into long-run vs early-stop and ignores open/merged/improved', () => {
    const directions: CrsiDirection[] = [
      direction({
        id: 'long',
        attempts: Array.from({ length: FUNNEL_LONG_RUN_MIN_ATTEMPTS }, (_, i) => ({
          proposalId: `p${i}`,
          timestamp: '2026-12-01T00:00:00.000Z',
        })),
        endReason: 'rejection-limit',
        createdAt: '2026-12-01T00:00:00.000Z',
        endedAt: '2026-12-01T00:03:00.000Z',
      }),
      direction({
        id: 'short',
        attempts: [{ proposalId: 'p-x', timestamp: '2026-12-01T00:00:00.000Z' }],
      }),
      direction({
        id: 'open-dir',
        status: 'open',
        attempts: [{ proposalId: 'p-o', timestamp: '2026-12-01T00:00:00.000Z' }],
      }),
      direction({
        id: 'merged-dir',
        endReason: 'merged',
        attempts: [
          { proposalId: 'p-m', verdict: 'inconclusive', timestamp: '2026-12-01T00:00:00.000Z' },
        ],
      }),
      direction({
        id: 'improved-dir',
        attempts: [
          { proposalId: 'p-i', verdict: 'improved', timestamp: '2026-12-01T00:00:00.000Z' },
        ],
      }),
    ]
    const out = summarizeProposalFunnel({ decisions: [], records: [], directions })
    expect(out.failures.noGainAfterLongRun.map((f) => f.id)).toEqual(['long'])
    expect(out.failures.earlyStop.map((f) => f.id)).toEqual(['short'])
    expect(out.failures.openZeroGain).toBe(1)
    const long = out.failures.noGainAfterLongRun[0]!
    expect(long.attempts).toBe(FUNNEL_LONG_RUN_MIN_ATTEMPTS)
    expect(long.elapsedMs).toBe(180_000)
    expect(long.tokensObserved).toBeNull()
    expect(long.tokensUnmeasuredAttempts).toBe(FUNNEL_LONG_RUN_MIN_ATTEMPTS)
  })

  it('also recognises improved verdict from the linked measurement record', () => {
    const directions = [
      direction({
        id: 'd',
        attempts: [{ proposalId: 'r1', timestamp: '2026-12-01T00:00:00.000Z' }],
      }),
    ]
    const records = [record({ id: 'r1', verdict: 'improved' })]
    const out = summarizeProposalFunnel({ decisions: [], records, directions })
    expect(out.failures.earlyStop).toHaveLength(0)
    expect(out.failures.noGainAfterLongRun).toHaveLength(0)
  })

  it('sums observed token spend for attempts and counts unmeasured attempts separately', () => {
    const records = [
      record({
        id: 'r1',
        baselineTokens: [100],
        postTokens: [50],
        screenTokens: 10,
        proposalTokens: 20,
        judgeTokens: 0,
      }),
      record({ id: 'r2' }), // old-style record: all token fields absent
    ]
    const decisions = [
      decision({ id: 'g1', source: 'gate', reason: 'Content screen rejected', proposalTokens: 7 }),
    ]
    const directions = [
      direction({
        id: 'd',
        attempts: [
          { proposalId: 'r1', timestamp: '2026-12-01T00:00:00.000Z' },
          { proposalId: 'g1', timestamp: '2026-12-01T00:00:00.000Z' },
          { proposalId: 'r2', timestamp: '2026-12-01T00:00:00.000Z' },
        ],
      }),
    ]
    const out = summarizeProposalFunnel({ decisions, records, directions })
    const f = out.failures.noGainAfterLongRun[0]!
    expect(f.tokensObserved).toBe(180 + 7)
    expect(f.tokensUnmeasuredAttempts).toBe(1)
  })

  it('detects visible-only gain only when both arms exist and holdout gain <= 0', () => {
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: 0 }))).toBe(true)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: -2 }))).toBe(true)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: 3 }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: 0, holdoutGain: -2 }))).toBe(false)
    expect(isVisibleOnlyGain(gen({ visibleGain: 10, holdoutGain: null, gap: null }))).toBe(false)
    const out = summarizeProposalFunnel({
      decisions: [],
      records: [],
      generalization: [
        gen({ id: 'g1', skillName: 'b', visibleGain: 10, holdoutGain: 0 }),
        gen({ id: 'g2', skillName: 'a', visibleGain: 5, holdoutGain: -1 }),
        gen({ id: 'g3', skillName: 'a', visibleGain: 5, holdoutGain: 4 }),
      ],
    })
    expect(out.failures.visibleOnlyGain.count).toBe(2)
    expect(out.failures.visibleOnlyGain.skills).toEqual([
      { skillName: 'a', count: 1 },
      { skillName: 'b', count: 1 },
    ])
  })
})

describe('end-to-end cost', () => {
  it('sums measurement + screen + proposal + judge and divides by end-to-end improved', () => {
    const records = [
      record({
        id: 'r1',
        verdict: 'improved',
        baselineTokens: [100, 120],
        postTokens: [200, 240],
        screenTokens: 30,
        proposalTokens: 50,
        judgeTokens: 0,
      }),
      record({
        id: 'r2',
        verdict: 'inconclusive',
        baselineTokens: [10],
        postTokens: [20],
        screenTokens: 5,
        proposalTokens: 5,
        judgeTokens: 0,
      }),
    ]
    const c = summarizeEndToEndCost(records)
    // r1: 660 + 30 + 50 + 0 = 740; r2: 30 + 5 + 5 = 40; total 780 / 1 improved
    expect(c.records).toBe(2)
    expect(c.endToEndRecords).toBe(2)
    expect(c.endToEndTotalTokens).toBe(780)
    expect(c.endToEndImproved).toBe(1)
    expect(c.improvedWithoutEndToEnd).toBe(0)
    expect(c.tokensPerImproved).toBe(780)
    expect(c.proposal).toEqual({ tokens: 55, reported: 2, unmeasured: 0 })
    expect(c.judge).toEqual({ tokens: 0, reported: 2, unmeasured: 0 })
  })

  it('old records missing new fields are unmeasured, not zero', () => {
    const c = summarizeEndToEndCost([
      record({ id: 'old', verdict: 'improved', baselineTokens: [100], postTokens: [50] }),
    ])
    expect(c.measurement).toEqual({ tokens: 150, reported: 1, unmeasured: 0 })
    expect(c.screen).toEqual({ tokens: 0, reported: 0, unmeasured: 1 })
    expect(c.proposal).toEqual({ tokens: 0, reported: 0, unmeasured: 1 })
    expect(c.judge).toEqual({ tokens: 0, reported: 0, unmeasured: 1 })
    expect(c.endToEndRecords).toBe(0)
    expect(c.endToEndImproved).toBe(0)
    expect(c.improvedWithoutEndToEnd).toBe(1)
    expect(c.tokensPerImproved).toBeNull()
    const lines = formatEndToEndCostLines(c)
    expect(lines[0]).toContain('未测得（1 次 improved 缺端到端 token 读数）')
    expect(lines[1]).toContain('端到端完整读数 0/1 条')
    expect(lines[1]).toContain('提案产出 未测得（0 条已报 / 1 条未测）')
  })

  it('zero improved yields null ratio and explicit no-cheap line', () => {
    const c = summarizeEndToEndCost([
      record({
        id: 'r1',
        verdict: 'inconclusive',
        baselineTokens: [1],
        postTokens: [1],
        screenTokens: 1,
        proposalTokens: 1,
        judgeTokens: 0,
      }),
    ])
    expect(c.tokensPerImproved).toBeNull()
    expect(c.endToEndRecords).toBe(1)
    expect(formatEndToEndCostLines(c)[0]).toContain('暂无（0 次带端到端读数的 improved')
  })

  it('renderer includes stage counts, gate categories, failure lists and unmeasured disclaimers', () => {
    const summary = summarizeProposalFunnel({
      decisions: [decision({ id: 'g1', reason: 'blast radius 未声明' })],
      records: [record({ id: 'r1', verdict: 'improved' })],
      directions: [direction({ id: 'd', target: 'slow-timeout' })],
      generalization: [gen({ id: 'g1', skillName: 'skill-a', visibleGain: 10, holdoutGain: 0 })],
    })
    const text = renderProposalFunnelReport(summary)
    expect(text).toContain('### 提案漏斗（只读 · 不进任何 verdict / 闸门）')
    expect(text).toContain('闸门拒绝 1')
    expect(text).toContain('blast-radius 1')
    expect(text).toContain('invalid/no-credit: 1')
    expect(text).toContain('visible-only gain: 1 轮（skill-a 1）')
    expect(text).toContain('early-stop（方向台账已结束、< 3 次尝试即放弃、0 improved）: 1 个')
    expect(text).toContain('[slow-timeout] 尝试 1 次 · 耗时 1.0m · token 未测得')
    expect(text).toContain('token 缺席记未测得、不补 0')
  })
})

describe('政策获取成本摊销（RSI-Kernel 2612.33075 等预算记账，只读）', () => {
  it('决定 ∪ 记录按 id 去重求和；除以测量部署数；缺席不补 0', () => {
    const a = summarizePolicyAmortization({
      records: [
        record({ id: 'r1', proposalTokens: 100 }),
        record({ id: 'r2', proposalTokens: 300 }),
      ],
      decisions: [
        decision({ id: 'r1', proposalTokens: 999 }), // 与记录同 id：取记录值、不重复计
        decision({ id: 'g1', proposalTokens: 50 }), // 仅决定上有（被闸门拒绝的获取成本）
        decision({ id: 'g2' }), // 未报 usage ⇒ 未测
      ],
    })
    expect(a.acquisitionTokens).toBe(450)
    expect(a.acquisitionReported).toBe(3)
    expect(a.acquisitionUnmeasured).toBe(1)
    expect(a.deployments).toBe(2)
    expect(a.amortizedPerDeployment).toBe(225)
    const line = formatPolicyAmortizationLine(a)
    expect(line).toContain('政策获取成本摊销')
    expect(line).toContain('450 token')
    expect(line).toContain('每次约 225 token')
    expect(line).toContain('未报按未测得、不补 0')
    expect(line).toContain('不是裁定')
  })

  it('零条已报 ⇒ 未测得（不是 0）；无部署时摊销为 null', () => {
    const none = summarizePolicyAmortization({
      records: [record({ id: 'r1' })],
      decisions: [decision({ id: 'g1' })],
    })
    expect(none.acquisitionReported).toBe(0)
    expect(none.acquisitionUnmeasured).toBe(2)
    expect(none.amortizedPerDeployment).toBeNull()
    expect(formatPolicyAmortizationLine(none)).toContain('未测得')
    expect(formatPolicyAmortizationLine(none)).toContain('未测得 ≠ 免费')

    const noDeploy = summarizePolicyAmortization({
      records: [],
      decisions: [decision({ id: 'g1', proposalTokens: 40 })],
    })
    expect(noDeploy.deployments).toBe(0)
    expect(noDeploy.amortizedPerDeployment).toBeNull()
    expect(formatPolicyAmortizationLine(noDeploy)).toContain('每次约 未测得')
  })
})
