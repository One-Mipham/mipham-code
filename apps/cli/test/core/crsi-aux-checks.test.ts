import { describe, it, expect } from 'vitest'
import { computeAuxChecks, renderAuxChecksReport } from '../../src/core/crsi-aux-checks'
import type { ImprovementRecord } from '../../src/core/improvement-track'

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

describe('crsi-aux-checks', () => {
  it('空记录 ⇒ measured=false 且渲染未测得', () => {
    const report = computeAuxChecks([])
    expect(report.measured).toBe(false)
    expect(report.divergences).toBe(0)
    expect(renderAuxChecksReport(report)).toContain('未测得')
  })

  it('improved 但 brokenTasks 非空 ⇒ 指标–质量背离', () => {
    const report = computeAuxChecks([record({ brokenTasks: ['t1'] })])
    expect(report.divergences).toBe(1)
    expect(report.failuresByCheck['broken-tasks']).toBe(1)
    expect(report.rows[0]!.failedChecks).toContain('broken-tasks')
    expect(report.rows[0]!.metricDivergence).toBe(true)
  })

  it('无 brokenTasks 时有 taskEvidence 则回退计算弄坏题', () => {
    const report = computeAuxChecks([
      record({
        taskEvidence: [
          { id: 't1', basePass: 1, baseSeen: 2, postPass: 0, postSeen: 2 },
          { id: 't2', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 },
        ],
      }),
    ])
    expect(report.failuresByCheck['broken-tasks']).toBe(1)
    expect(report.divergences).toBe(1)
  })

  it('postComposition 的 judgeErrors / judgeTimeouts 与 nullModelGate 失败各自记辅检失败', () => {
    const report = computeAuxChecks([
      record({
        id: 'a',
        postComposition: {
          passed: 1,
          wrong: 0,
          truncated: 0,
          uncertain: 1,
          seen: 1,
          judgeErrors: 1,
        },
      }),
      record({
        id: 'b',
        postComposition: {
          passed: 1,
          wrong: 1,
          truncated: 0,
          uncertain: 0,
          seen: 2,
          judgeTimeouts: 1,
        },
      }),
      record({ id: 'c', nullModelGate: 'failed' }),
    ])
    expect(report.failuresByCheck['judge-errors']).toBe(1)
    expect(report.failuresByCheck['judge-timeouts']).toBe(1)
    expect(report.failuresByCheck['null-model']).toBe(1)
    expect(report.divergences).toBe(3)
  })

  it('token 膨胀超过 20% ⇒ token-inflation；未超则通过；基线 0 不评估', () => {
    const fail = computeAuxChecks([record({ baselineTokens: [100, 100], postTokens: [130, 130] })])
    expect(fail.failuresByCheck['token-inflation']).toBe(1)
    expect(fail.divergences).toBe(1)

    const pass = computeAuxChecks([record({ baselineTokens: [100, 100], postTokens: [110, 110] })])
    expect(pass.failuresByCheck['token-inflation']).toBe(0)
    expect(pass.divergences).toBe(0)

    const zeroBase = computeAuxChecks([record({ baselineTokens: [0, 0], postTokens: [50, 50] })])
    expect(zeroBase.failuresByCheck['token-inflation']).toBe(0)
  })

  it('耗时膨胀超过 50% ⇒ duration-inflation；未超则通过', () => {
    const fail = computeAuxChecks([record({ baselineDurations: [100], postDurations: [200] })])
    expect(fail.failuresByCheck['duration-inflation']).toBe(1)
    const pass = computeAuxChecks([record({ baselineDurations: [100], postDurations: [140] })])
    expect(pass.failuresByCheck['duration-inflation']).toBe(0)
  })

  it('非 improved 记录的辅检失败计入 failuresByCheck 但不算背离', () => {
    const report = computeAuxChecks([
      record({
        verdict: 'inconclusive',
        deltaMean: 5,
        brokenTasks: ['t1'],
        nullModelGate: 'failed',
      }),
    ])
    expect(report.failuresByCheck['broken-tasks']).toBe(1)
    expect(report.failuresByCheck['null-model']).toBe(1)
    expect(report.divergences).toBe(0)
    expect(report.rows[0]!.metricDivergence).toBe(false)
  })

  it('渲染含标题、背离计数与只读声明', () => {
    const report = computeAuxChecks([record({ brokenTasks: ['t1'] })])
    const text = renderAuxChecksReport(report)
    expect(text).toContain('补充质量检验')
    expect(text).toContain('指标–质量背离')
    expect(text).toContain('不进闸门')
  })
})
