import { describe, it, expect } from 'vitest'
import {
  computeSelectionGuard,
  renderSelectionGuardReport,
  SELECTION_GUARD_MAX_LISTED,
} from '../../src/core/crsi-selection-guard'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { TaskEvidence } from '../../src/core/task-performance'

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

function evidence(basePass: number, postPass: number, seen = 10): TaskEvidence[] {
  return [{ id: 't1', basePass, baseSeen: seen, postPass, postSeen: seen }]
}

describe('crsi-selection-guard', () => {
  it('passes a record whose measured dimensions stay within epsilon', () => {
    const report = computeSelectionGuard([
      record({
        id: 'ok',
        taskEvidence: evidence(5, 8), // +30pp
        baselineDurations: [100],
        postDurations: [101], // +1%
        baselineTokens: [1000],
        postTokens: [1020], // +2%
        brokenTasks: [],
      }),
    ])
    expect(report.measured).toBe(true)
    expect(report.statusCounts.passes).toBe(1)
    expect(report.statusCounts.masked).toBe(0)
    expect(report.maskedTotal).toBe(0)
    expect(report.champions.map((c) => c.dimension)).toEqual([
      'pass',
      'duration',
      'tokens',
      'severe-failure',
    ])
  })

  it('flags improved overall when pass rate drops beyond epsilon', () => {
    const report = computeSelectionGuard([
      record({ id: 'masked-pass', taskEvidence: evidence(5, 2) }), // −30pp
    ])
    expect(report.statusCounts.masked).toBe(1)
    expect(report.maskedTotal).toBe(1)
    expect(report.maskedRecords[0]!.recordId).toBe('masked-pass')
    expect(report.maskedRecords[0]!.readings[0]).toMatchObject({
      dimension: 'pass',
      beyondEpsilon: true,
    })
    const text = renderSelectionGuardReport(report)
    expect(text).toContain('整体 improved 但维度越界')
    expect(text).toContain('masked-pass')
  })

  it('flags improved overall when duration or token cost grows beyond epsilon', () => {
    const report = computeSelectionGuard([
      record({
        id: 'slow',
        baselineDurations: [100, 100],
        postDurations: [110, 110], // +10%
        baselineTokens: [100],
        postTokens: [120], // +20%
      }),
    ])
    expect(report.statusCounts.masked).toBe(1)
    const beyond = report.maskedRecords[0]!.readings.filter((r) => r.beyondEpsilon).map(
      (r) => r.dimension,
    )
    expect(beyond).toEqual(['duration', 'tokens'])
  })

  it('flags improved overall when broken tasks are introduced', () => {
    const report = computeSelectionGuard([
      record({ id: 'broke', brokenTasks: ['t9'], taskEvidence: evidence(5, 8) }),
    ])
    expect(report.statusCounts.masked).toBe(1)
    const severe = report.maskedRecords[0]!.readings.find((r) => r.dimension === 'severe-failure')
    expect(severe).toMatchObject({ delta: 1, beyondEpsilon: true })
  })

  it('classifies non-improved verdicts without a guard claim', () => {
    const report = computeSelectionGuard([
      record({ id: 'reg', verdict: 'regressed', deltaMean: -10, taskEvidence: evidence(5, 2) }),
    ])
    expect(report.statusCounts['not-improved']).toBe(1)
    expect(report.maskedTotal).toBe(0)
  })

  it('reports unmeasured when no dimension data exists', () => {
    const report = computeSelectionGuard([record({ id: 'bare' })])
    expect(report.measured).toBe(false)
    expect(report.statusCounts.unmeasured).toBe(1)
    expect(report.champions).toEqual([])
    const text = renderSelectionGuardReport(report)
    expect(text).toContain('未测得')
  })

  it('keeps at most one champion per dimension, including non-improved candidates', () => {
    const report = computeSelectionGuard([
      record({ id: 'a', timestamp: '2026-12-01T00:00:00.000Z', taskEvidence: evidence(5, 6) }),
      record({
        id: 'b',
        timestamp: '2026-12-02T00:00:00.000Z',
        verdict: 'regressed',
        deltaMean: -3,
        taskEvidence: evidence(5, 9),
        baselineDurations: [100],
        postDurations: [80],
        baselineTokens: [100],
        postTokens: [90],
        brokenTasks: ['t1'],
      }),
      record({
        id: 'c',
        timestamp: '2026-12-03T00:00:00.000Z',
        baselineDurations: [100],
        postDurations: [95],
        baselineTokens: [100],
        postTokens: [80],
        brokenTasks: [],
      }),
    ])
    const byDim = Object.fromEntries(report.champions.map((c) => [c.dimension, c]))
    expect(byDim.pass!.recordId).toBe('b') // +40pp
    expect(byDim.duration!.recordId).toBe('b') // −20%
    expect(byDim.tokens!.recordId).toBe('c') // −20%
    expect(byDim['severe-failure']!.recordId).toBe('c') // 0 broken tasks
    expect(report.champions).toHaveLength(4)
  })

  it('dedupes latest entry by id and caps the masked list', () => {
    const many = Array.from({ length: SELECTION_GUARD_MAX_LISTED + 2 }, (_, i) =>
      record({
        id: `m${i}`,
        timestamp: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
        taskEvidence: evidence(5, 2),
      }),
    )
    const report = computeSelectionGuard([
      record({ id: 'dup', verdict: 'regressed', deltaMean: -1, taskEvidence: evidence(5, 2) }),
      record({ id: 'dup', verdict: 'improved', deltaMean: 20, taskEvidence: evidence(5, 8) }),
      ...many,
    ])
    expect(report.totalRecords).toBe(SELECTION_GUARD_MAX_LISTED + 3)
    expect(report.maskedTotal).toBe(SELECTION_GUARD_MAX_LISTED + 2)
    expect(report.maskedRecords).toHaveLength(SELECTION_GUARD_MAX_LISTED)
    expect(report.statusCounts.passes).toBe(1)
    expect(renderSelectionGuardReport(report)).toContain('另有 2 条未列出')
  })
})
