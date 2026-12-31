import { describe, it, expect } from 'vitest'
import {
  computeFeedbackProvenance,
  renderFeedbackProvenanceReport,
} from '../../src/core/crsi-feedback-provenance'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['skills/tdd/SKILL.md'],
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

describe('crsi-feedback-provenance', () => {
  it('What=harness 按组件细分；Who 把 human 记 F1、gate 与测量记 F2', () => {
    const report = computeFeedbackProvenance({
      decisions: [
        decision({ id: 'r1', filePath: 'skills/tdd/SKILL.md', origin: 'prose' }),
        decision({ id: 'r2', source: 'human', decision: 'rejected', outcome: undefined }),
        decision({ id: 'g1', source: 'gate', decision: 'rejected', origin: 'lessons' }),
        decision({
          id: 'm1',
          filePath: 'x',
          origin: 'lessons',
        }),
      ],
      records: [
        record({
          id: 'r1',
          changeSet: ['skills/tdd/SKILL.md'],
          taskEvidence: [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }],
        }),
        record({ id: 'm1', changeSet: ['crsi-lessons.md'], verdict: 'regressed', deltaMean: -10 }),
      ],
    })
    expect(report.measured).toBe(true)
    expect(report.decisionCounts).toEqual({
      total: 4,
      humanApproved: 2,
      humanRejected: 1,
      gateRejected: 1,
    })
    expect(report.recordCounts).toEqual({ total: 2, improved: 1, regressed: 1, inconclusive: 0 })
    expect(report.whatByComponent.skill).toBe(1)
    expect(report.whatByComponent.prompt).toBe(1)
    expect(report.whatByComponent.mixed).toBe(1)
    expect(report.whatByComponent.unknown).toBe(1)
    // 决定: 2 human approved → F1；1 human rejected → F1；1 gate → F2；2 测量 verdict → F2
    expect(report.whoCounts['F1-human']).toBe(3)
    expect(report.whoCounts['F2-environment']).toBe(3)
    expect(report.whoCounts['F3-ai-judge']).toBe(0)
    expect(report.whoCounts['F4-evolving-feedback']).toBe(0)
    expect(report.matrix.harness['F1-human']).toBe(3)
    expect(report.matrix.harness['F2-environment']).toBe(3)
    expect(report.matrix.model['F1-human']).toBe(0)
    // F2 验收证据 = improved+regressed = 2；F1 验收 = humanApproved = 2 ⇒ share 0.5
    expect(report.f2AcceptanceEvidence).toBe(2)
    expect(report.f1AcceptanceEvidence).toBe(2)
    expect(report.f2AcceptanceShare).toBeCloseTo(0.5, 6)
  })

  it('已合并但无 taskEvidence 的清单：有测量无逐题证据 / 无测量记录', () => {
    const report = computeFeedbackProvenance({
      decisions: [
        decision({ id: 'd1', filePath: 'crsi-lessons.md' }), // 有记录有 taskEvidence
        decision({ id: 'd2', filePath: 'crsi-lessons.md' }), // 有记录无 taskEvidence
        decision({ id: 'd3', filePath: 'crsi-lessons.md' }), // 无记录
      ],
      records: [
        record({
          id: 'd1',
          taskEvidence: [{ id: 't', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }],
        }),
        record({ id: 'd2', taskEvidence: undefined }),
      ],
    })
    expect(report.merged).toEqual({
      total: 3,
      withTaskEvidence: 1,
      withMeasurementNoTaskEvidence: 1,
      withoutMeasurement: 1,
    })
    expect(report.mergedWithoutTaskEvidence.map((g) => g.decisionId)).toEqual(['d2', 'd3'])
    expect(report.mergedWithoutTaskEvidence[0]!.hasMeasurement).toBe(true)
    expect(report.mergedWithoutTaskEvidence[1]!.hasMeasurement).toBe(false)
  })

  it('空台账：measured=false，渲染明说未测得', () => {
    const report = computeFeedbackProvenance({ decisions: [], records: [] })
    expect(report.measured).toBe(false)
    expect(report.f2AcceptanceShare).toBeNull()
    expect(report.reason).toMatch(/未测得/)
    const text = renderFeedbackProvenanceReport(report)
    expect(text).toContain('反馈来源图')
    expect(text).toContain('未测得')
  })

  it('渲染包含两轴、矩阵与只读声明', () => {
    const text = renderFeedbackProvenanceReport(
      computeFeedbackProvenance({
        decisions: [decision({ id: 'r1', filePath: 'skills/tdd/SKILL.md' })],
        records: [record({ id: 'r1' })],
      }),
    )
    expect(text).toContain('What × Who')
    expect(text).toContain('What = harness')
    expect(text).toContain('结构性不适用')
    expect(text).toContain('F2 验收证据占比')
    expect(text).toContain('不进闸门')
  })
})
