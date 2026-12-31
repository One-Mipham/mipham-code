import { describe, it, expect } from 'vitest'
import {
  computeApprovalConcordance,
  renderApprovalConcordanceReport,
} from '../../src/core/crsi-approval-concordance'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['crsi-lessons.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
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

describe('crsi-approval-concordance', () => {
  it('无人类决定 ⇒ measured=false；闸门决定不计入', () => {
    const empty = computeApprovalConcordance({ decisions: [], records: [] })
    expect(empty.measured).toBe(false)
    expect(renderApprovalConcordanceReport(empty)).toContain('未测得')

    const gateOnly = computeApprovalConcordance({
      decisions: [decision({ id: 'g1', source: 'gate', decision: 'rejected' })],
      records: [record({ id: 'g1' })],
    })
    expect(gateOnly.measured).toBe(false)
    expect(gateOnly.humanDecisions).toBe(0)
  })

  it('四类交叉计数与一致率 / 精确率', () => {
    const report = computeApprovalConcordance({
      decisions: [
        decision({ id: 'a1', decision: 'approved' }),
        decision({ id: 'a2', decision: 'approved' }),
        decision({ id: 'r1', decision: 'rejected' }),
        decision({ id: 'r2', decision: 'rejected' }),
      ],
      records: [
        record({ id: 'a1', verdict: 'improved' }),
        record({ id: 'a2', verdict: 'inconclusive' }),
        record({ id: 'r1', verdict: 'regressed' }),
        record({ id: 'r2', verdict: 'improved' }),
      ],
    })
    expect(report.humanDecisions).toBe(4)
    expect(report.joined).toBe(4)
    expect(report.matrix).toMatchObject({
      approvedImproved: 1,
      approvedRegressed: 0,
      approvedInconclusive: 1,
      rejectedImproved: 1,
      rejectedRegressed: 1,
      rejectedInconclusive: 0,
    })
    expect(report.concordant).toBe(2)
    expect(report.discordant).toBe(2)
    expect(report.concordanceRate).toBeCloseTo(0.5, 10)
    expect(report.approvalPrecision).toBeCloseTo(0.5, 10)
    expect(report.rejectionPrecision).toBeCloseTo(0.5, 10)
    expect(report.rejectedButImproved).toBe(1)
    expect(report.approvedButRegressed).toBe(0)
  })

  it('批准但 regressed 单独提示', () => {
    const report = computeApprovalConcordance({
      decisions: [decision({ id: 'a1', decision: 'approved' })],
      records: [record({ id: 'a1', verdict: 'regressed' })],
    })
    expect(report.matrix.approvedRegressed).toBe(1)
    expect(report.approvedButRegressed).toBe(1)
    expect(report.concordanceRate).toBe(0)
    expect(renderApprovalConcordanceReport(report)).toContain('批准但 regressed')
  })

  it('无测量记录的人类决定单列 unmeasured，不进一致率分母', () => {
    const report = computeApprovalConcordance({
      decisions: [
        decision({ id: 'a1', decision: 'approved' }),
        decision({ id: 'a2', decision: 'approved' }),
        decision({ id: 'r1', decision: 'rejected' }),
      ],
      records: [record({ id: 'a1', verdict: 'improved' })],
    })
    expect(report.joined).toBe(1)
    expect(report.unmeasuredApproved).toBe(1)
    expect(report.unmeasuredRejected).toBe(1)
    expect(report.concordanceRate).toBe(1)
  })

  it('同 id 决定后写覆盖；渲染含 2×3 交叉与只读声明', () => {
    const report = computeApprovalConcordance({
      decisions: [
        decision({ id: 'd1', decision: 'approved' }),
        decision({ id: 'd1', decision: 'rejected' }),
      ],
      records: [record({ id: 'd1', verdict: 'improved' })],
    })
    expect(report.humanDecisions).toBe(1)
    expect(report.matrix.rejectedImproved).toBe(1)
    const text = renderApprovalConcordanceReport(report)
    expect(text).toContain('人裁')
    expect(text).toContain('不进闸门')
  })
})
