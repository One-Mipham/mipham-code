import { describe, it, expect } from 'vitest'
import {
  evaluateProtocolIntegrity,
  renderProtocolIntegrityReport,
} from '../../src/core/crsi-protocol-integrity'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { ExposureRecord } from '../../src/core/crsi-exposure'
import type { HandoffRecord } from '../../src/core/crsi-handoff'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    taskEvidence: [{ id: 'g1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }],
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'r1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function exposure(over: Partial<ExposureRecord> = {}): ExposureRecord {
  return {
    id: 'e1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    pool: 'sealed',
    source: 'bench-sealed',
    taskIds: ['s1'],
    k: 1,
    disclosed: true,
    returnedToProposer: false,
    ...over,
  }
}

function handoff(over: Partial<HandoffRecord> = {}): HandoffRecord {
  return {
    id: 'h1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    sinceCommit: 'abc1234',
    oldLessons: { count: 1, chars: 10 },
    newLessons: { count: 1, chars: 12, dirty: false },
    requested: 2,
    eligible: 2,
    measured: 2,
    k: 1,
    budgetExhausted: false,
    headroom: 'ok',
    pairs: [],
    aggregate: {
      meanDiff: null,
      noise: null,
      noiseUnestimated: true,
      minEffect: null,
      verdict: 'inconclusive',
      tokensOld: 100,
      tokensNew: 100,
      tokenAccounting: 'full',
      damageOld: null,
      damageNew: null,
      damageDiff: null,
    },
    ...over,
  }
}

describe('crsi-protocol-integrity', () => {
  it('全部协议证据齐备且无违例 ⇒ 每项 pass / overall pass', () => {
    const report = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
      tier2Runs: [{ protocolValid: true, matchedBudget: true, heldOutEval: true }],
    })
    expect(report.checks.every((c) => c.status === 'pass')).toBe(true)
    expect(report.overall).toBe('pass')
    expect(report.counts.pass).toBe(report.checks.length)
  })

  it('留出集读数回灌提议者 / sealed 题进入裁定证据 ⇒ fail', () => {
    const leak = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure({ returnedToProposer: true })],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(leak.overall).toBe('fail')
    expect(leak.checks.find((c) => c.id === 'held-out-blindness')!.status).toBe('fail')

    const sealedInVerdict = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [
        record({
          taskEvidence: [{ id: 's1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }],
        }),
      ],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(sealedInVerdict.checks.find((c) => c.id === 'sealed-never-in-verdict')!.status).toBe(
      'fail',
    )
    expect(sealedInVerdict.overall).toBe('fail')
  })

  it('失败语义违例（空模型闸失败仍 improved / 批准合并已 regressed）⇒ fail', () => {
    const nullModel = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record({ nullModelGate: 'failed' })],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(nullModel.checks.find((c) => c.id === 'failure-semantics')!.status).toBe('fail')

    const regressedMerged = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record({ verdict: 'regressed' })],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(regressedMerged.checks.find((c) => c.id === 'failure-semantics')!.status).toBe('fail')
  })

  it('handoff 预算/token 记账不完整 ⇒ warn（overall warn）', () => {
    const report = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure()],
      handoffs: [
        handoff({
          aggregate: {
            ...handoff().aggregate,
            tokenAccounting: 'partial',
          },
        }),
      ],
      sealedTaskIds: ['s1'],
      tier2Runs: [{ protocolValid: true, matchedBudget: true, heldOutEval: true }],
    })
    expect(report.checks.find((c) => c.id === 'handoff-budget-accounting')!.status).toBe('warn')
    expect(report.overall).toBe('warn')
  })

  it('tier2 协议无效 ⇒ fail；无读数 ⇒ unmeasured', () => {
    const invalid = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
      tier2Runs: [{ protocolValid: false, matchedBudget: false, heldOutEval: true }],
    })
    expect(invalid.checks.find((c) => c.id === 'matched-budget-controls')!.status).toBe('fail')
    expect(invalid.overall).toBe('fail')

    const none = evaluateProtocolIntegrity({
      decisions: [decision()],
      records: [record()],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(none.checks.find((c) => c.id === 'matched-budget-controls')!.status).toBe('unmeasured')
  })

  it('合并决定缺测量记录 ⇒ traceability warn', () => {
    const report = evaluateProtocolIntegrity({
      decisions: [decision({ id: 'missing' })],
      records: [record()],
      exposures: [exposure()],
      handoffs: [handoff()],
      sealedTaskIds: ['s1'],
    })
    expect(report.checks.find((c) => c.id === 'traceability')!.status).toBe('warn')
  })

  it('空输入：全部 unmeasured，overall unmeasured（不是 pass 也不是 0）', () => {
    const report = evaluateProtocolIntegrity({
      decisions: [],
      records: [],
      exposures: [],
      handoffs: [],
    })
    expect(report.checks.every((c) => c.status === 'unmeasured')).toBe(true)
    expect(report.overall).toBe('unmeasured')
    expect(report.counts.unmeasured).toBe(report.checks.length)
  })

  it('渲染：分类状态、计数、只读纪律都出现，空账明说未测得', () => {
    const out = renderProtocolIntegrityReport(
      evaluateProtocolIntegrity({
        decisions: [],
        records: [],
        exposures: [],
        handoffs: [],
      }),
    )
    expect(out).toContain('协议完整性状态')
    expect(out).toContain('Protocol Integrity')
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('不进闸门')
    expect(out).toContain('unmeasured')
    expect(out).toContain('未测得')
  })
})
