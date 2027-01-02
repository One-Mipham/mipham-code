import { describe, it, expect, beforeEach } from 'vitest'
import { rmSync } from 'node:fs'
import {
  sampleFromEngineReports,
  recordEngineMeasurement,
} from '../../src/core/crsi-engine-measure'
import type { EngineEvalReport } from '../../src/core/crsi-engine-eval'
import { improvementPath, readImprovements } from '../../src/core/improvement-track'

function report(
  results: Array<{ id: string; passed: boolean; truncated?: boolean; uncertain?: boolean }>,
  opts: { measurable?: boolean; score?: number } = {},
): EngineEvalReport {
  return {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    score: opts.score ?? 50,
    measurable: opts.measurable ?? true,
    results: results as unknown as EngineEvalReport['results'],
    toolCalls: 0,
    durationMs: 1,
  }
}

describe('sampleFromEngineReports', () => {
  it('aggregates per-task evidence, excludes truncated/uncertain, tracks fixed/broken', () => {
    const baseline = [
      report([
        { id: 'a', passed: false },
        { id: 'b', passed: true },
        { id: 'c', passed: false, truncated: true },
        { id: 'd', passed: false, uncertain: true },
      ]),
    ]
    const post = [
      report([
        { id: 'a', passed: true },
        { id: 'b', passed: false },
        { id: 'c', passed: true },
        { id: 'd', passed: true },
      ]),
    ]
    const sample = sampleFromEngineReports({
      skillName: 'safe-coding',
      baselineReports: baseline,
      postReports: post,
    })
    expect(sample).not.toBeNull()
    expect(sample!.fixedTasks).toEqual(['a'])
    expect(sample!.brokenTasks).toEqual(['b'])
    expect(sample!.taskEvidence).toEqual([
      { id: 'a', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
      { id: 'b', basePass: 1, baseSeen: 1, postPass: 0, postSeen: 1 },
    ])
  })

  it('returns null for empty / non-measurable / unequal arm counts', () => {
    expect(
      sampleFromEngineReports({ skillName: 's', baselineReports: [], postReports: [] }),
    ).toBeNull()
    expect(
      sampleFromEngineReports({
        skillName: 's',
        baselineReports: [report([{ id: 'a', passed: true }], { measurable: false })],
        postReports: [report([{ id: 'a', passed: true }])],
      }),
    ).toBeNull()
    expect(
      sampleFromEngineReports({
        skillName: 's',
        baselineReports: [report([{ id: 'a', passed: true }])],
        postReports: [report([{ id: 'a', passed: true }]), report([{ id: 'a', passed: true }])],
      }),
    ).toBeNull()
  })
})

describe('recordEngineMeasurement', () => {
  beforeEach(() => {
    rmSync(improvementPath(), { force: true })
  })

  it('appends a same-shape ImprovementRecord to the improvement ledger', () => {
    const baselineReports = [report([{ id: 'a', passed: false }], { score: 0 })]
    const postReports = [report([{ id: 'a', passed: true }], { score: 100 })]
    const rec = recordEngineMeasurement(
      { skillName: 'tdd', baselineReports, postReports },
      { model: 'test-model' },
    )
    expect(rec).not.toBeNull()
    expect(rec!.skillName).toBe('tdd')
    expect(rec!.changeSet).toEqual([])
    expect(rec!.baselineScores).toEqual([0])
    expect(rec!.postScores).toEqual([100])
    expect(rec!.model).toBe('test-model')
    expect(readImprovements().some((r) => r.id === rec!.id)).toBe(true)
  })

  it('writes nothing when unmeasurable', () => {
    const rec = recordEngineMeasurement({
      skillName: 'tdd',
      baselineReports: [report([{ id: 'a', passed: true }], { measurable: false })],
      postReports: [report([{ id: 'a', passed: true }])],
    })
    expect(rec).toBeNull()
    expect(readImprovements()).toEqual([])
  })
})
