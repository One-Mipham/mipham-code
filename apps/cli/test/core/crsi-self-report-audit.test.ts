import { describe, it, expect } from 'vitest'
import {
  computeSelfReportAudit,
  renderSelfReportAuditReport,
} from '../../src/core/crsi-self-report-audit'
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

describe('crsi-self-report-audit', () => {
  it('空台账 ⇒ measured=false；有记录无自述字段 ⇒ claimRecords=0', () => {
    const empty = computeSelfReportAudit({ records: [], decisions: [] })
    expect(empty.measured).toBe(false)
    expect(renderSelfReportAuditReport(empty)).toContain('未测得')

    const noClaim = computeSelfReportAudit({ records: [record()], decisions: [] })
    expect(noClaim.measured).toBe(true)
    expect(noClaim.claimRecords).toBe(0)
    expect(noClaim.discrepancyCount).toBe(0)
    expect(renderSelfReportAuditReport(noClaim)).toContain('无自述')
  })

  it('predictionHit 与算术不符 ⇒ prediction-hit-mismatch；相符则无', () => {
    const bad = computeSelfReportAudit({
      records: [record({ predictedDelta: 10, deltaMean: 5, predictionHit: true })],
      decisions: [],
    })
    expect(bad.byKind['prediction-hit-mismatch']).toBe(1)
    expect(bad.discrepancyCount).toBe(1)

    const good = computeSelfReportAudit({
      records: [record({ predictedDelta: 10, deltaMean: 20, predictionHit: true })],
      decisions: [],
    })
    expect(good.discrepancyCount).toBe(0)
  })

  it('predictionHit 无预测字段 ⇒ unbacked；有预测无命中字段 ⇒ missing', () => {
    const unbacked = computeSelfReportAudit({
      records: [record({ predictionHit: true })],
      decisions: [],
    })
    expect(unbacked.byKind['prediction-hit-unbacked']).toBe(1)

    const missing = computeSelfReportAudit({
      records: [record({ predictedDelta: 10 })],
      decisions: [],
    })
    expect(missing.byKind['prediction-hit-missing']).toBe(1)
  })

  it('missedFixes 与 predictedFixes − fixedTasks 不符 ⇒ missed-fixes-mismatch', () => {
    const bad = computeSelfReportAudit({
      records: [
        record({
          predictedFixes: ['a', 'b'],
          fixedTasks: ['a'],
          missedFixes: ['x'],
        }),
      ],
      decisions: [],
    })
    expect(bad.byKind['missed-fixes-mismatch']).toBe(1)

    const good = computeSelfReportAudit({
      records: [
        record({
          predictedFixes: ['a', 'b'],
          fixedTasks: ['a'],
          missedFixes: ['b'],
        }),
      ],
      decisions: [],
    })
    expect(good.byKind['missed-fixes-mismatch']).toBe(0)
  })

  it('决定的 target.expectedEffect / expectedFixes 与记录预测不一致 ⇒ 两类 discrepancy', () => {
    const report = computeSelfReportAudit({
      records: [record({ id: 'r1', predictedDelta: 10, predictedFixes: ['b'] })],
      decisions: [
        decision({
          id: 'r1',
          target: { expectedEffect: 5, expectedFixes: ['a'] },
        }),
      ],
    })
    expect(report.byKind['expected-effect-mismatch']).toBe(1)
    expect(report.byKind['expected-fixes-mismatch']).toBe(1)
    expect(report.decisionsJoined).toBe(1)
  })

  it('预测正向但实测 regressed ⇒ predicted-positive-regressed', () => {
    const report = computeSelfReportAudit({
      records: [record({ predictedDelta: 10, deltaMean: -30, verdict: 'regressed' })],
      decisions: [],
    })
    expect(report.byKind['predicted-positive-regressed']).toBe(1)
  })

  it('同 id 后写覆盖，渲染含对账标题与只读声明', () => {
    const report = computeSelfReportAudit({
      records: [
        record({ id: 'r1', predictedDelta: 10, deltaMean: 20, predictionHit: true }),
        record({ id: 'r1', predictedDelta: 10, deltaMean: 5, predictionHit: true }),
      ],
      decisions: [],
    })
    expect(report.records).toBe(1)
    expect(report.discrepancyCount).toBe(1)
    const text = renderSelfReportAuditReport(report)
    expect(text).toContain('自述')
    expect(text).toContain('不进闸门')
  })
})
