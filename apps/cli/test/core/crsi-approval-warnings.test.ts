import { describe, it, expect } from 'vitest'
import {
  approvalAdvisoryWarnings,
  approvalAdvisoryWarningsForId,
  formatApprovalWarnings,
} from '../../src/core/crsi-approval-warnings'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-31T00:00:00Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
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

describe('crsi-approval-warnings', () => {
  it('no record / empty dims ⇒ no warnings (unmeasured is not a violation)', () => {
    expect(approvalAdvisoryWarnings(undefined)).toEqual([])
    expect(approvalAdvisoryWarnings(record())).toEqual([])
    expect(formatApprovalWarnings([])).toBe('')
  })

  it('flags selection-guard masked records with the beyond-epsilon dimension', () => {
    const warnings = approvalAdvisoryWarnings(
      record({
        id: 'masked',
        taskEvidence: [{ id: 't1', basePass: 5, baseSeen: 10, postPass: 2, postSeen: 10 }],
      }),
    )
    const masked = warnings.find((w) => w.kind === 'selection-masked')
    expect(masked).toBeDefined()
    expect(masked!.message).toContain('pass')
    expect(masked!.message).toContain('-30.0pp')
  })

  it('flags aux-checks metric–quality divergence with failed checks', () => {
    const warnings = approvalAdvisoryWarnings(record({ id: 'aux', brokenTasks: ['t1'] }))
    const aux = warnings.find((w) => w.kind === 'aux-divergence')
    expect(aux).toBeDefined()
    expect(aux!.message).toContain('broken-tasks')
  })

  it('flags fragile positive gains with d < 6', () => {
    const warnings = approvalAdvisoryWarnings(
      record({
        id: 'fragile',
        deltaMean: 5,
        baselineScores: [50],
        postScores: [55],
        taskEvidence: [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }],
      }),
    )
    const fragile = warnings.find((w) => w.kind === 'onus-fragile')
    expect(fragile).toBeDefined()
    expect(fragile!.message).toContain('d=1')
    expect(fragile!.message).toContain('< 6')
  })

  it('clean record with ≥6 supported discordant pairs yields no warnings', () => {
    const evidence = Array.from({ length: 6 }, (_, i) => ({
      id: `t${i}`,
      basePass: 0,
      baseSeen: 1,
      postPass: 1,
      postSeen: 1,
    }))
    const warnings = approvalAdvisoryWarnings(
      record({
        id: 'clean',
        taskEvidence: evidence,
        baselineDurations: [100],
        postDurations: [100],
        baselineTokens: [100],
        postTokens: [100],
        brokenTasks: [],
      }),
    )
    expect(warnings).toEqual([])
  })

  it('lookup by id ignores missing id / missing record', () => {
    const rec = record({ id: 'target' })
    expect(approvalAdvisoryWarningsForId([rec], undefined)).toEqual([])
    expect(approvalAdvisoryWarningsForId([rec], 'other')).toEqual([])
    const text = formatApprovalWarnings(
      approvalAdvisoryWarningsForId([record({ id: 'target', brokenTasks: ['t1'] })], 'target'),
    )
    expect(text).toContain('  - ⚠️')
    expect(text).toContain('broken-tasks')
  })
})
