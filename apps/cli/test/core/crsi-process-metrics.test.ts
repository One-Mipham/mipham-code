import { describe, it, expect } from 'vitest'
import {
  computeLowVarianceProcessMetrics,
  renderProcessMetricsReport,
} from '../../src/core/crsi-process-metrics'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { CrsiDirection } from '../../src/core/crsi-direction'
import type { CascadeSkipRecord } from '../../src/core/crsi-cascade'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50],
    postScores: [70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function direction(over: Partial<CrsiDirection> = {}): CrsiDirection {
  return {
    id: 'dir1',
    target: 't: x',
    correction: 'fix',
    status: 'open',
    consecutiveRejections: 0,
    attempts: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

function skip(over: Partial<CascadeSkipRecord> = {}): CascadeSkipRecord {
  return {
    id: 's1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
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

describe('crsi-process-metrics', () => {
  it('从记录计算编辑过程确定性指标（移动率/净行/条款）', () => {
    const m = computeLowVarianceProcessMetrics({
      records: [
        record({
          id: 'r1',
          netLines: 4,
          attemptDiff: '+a',
          clauseEffect: {
            clauseLines: 2,
            clauseChars: 20,
            clauseHash: 'h',
            activated: true,
            baselineWrongSeen: 0.5,
            postWrongSeen: 0.25,
            wrongSeenDelta: -0.25,
            benefit: 'benefited',
          },
        }),
        record({ id: 'r2', netLines: 0, verdict: 'inconclusive' }),
        record({ id: 'r3', netLines: -2 }),
        record({ id: 'r4', netLines: undefined }),
      ],
      decisions: [],
      directions: [],
      cascadeSkips: [],
    })
    expect(m.measuredRecords).toBe(4)
    expect(m.netLinesKnown).toBe(3)
    expect(m.movedRecords).toBe(2)
    expect(m.movedRate).toBeCloseTo(2 / 3, 6)
    expect(m.meanAbsNetLines).toBeCloseTo(2, 6)
    expect(m.medianAbsNetLines).toBeCloseTo(2, 6)
    expect(m.netLinesSum).toBe(2)
    expect(m.clauseEffectRecords).toBe(1)
    expect(m.meanClauseLines).toBe(2)
  })

  it('聚合 pipeline 决策与级联/方向过程计数，空分母为 null', () => {
    const m = computeLowVarianceProcessMetrics({
      records: [],
      decisions: [
        decision({ id: 'd1' }),
        decision({ id: 'd2', source: 'gate', decision: 'rejected', outcome: undefined }),
        decision({ id: 'd3', outcome: 'merge-failed' }),
        decision({ id: 'd4', decision: 'rejected', outcome: undefined }),
      ],
      directions: [
        direction({
          attempts: [
            {
              proposalId: 'p1',
              verdict: 'improved',
              diagnosis: 'realized-unused',
              timestamp: 't1',
            },
            { proposalId: 'p2', verdict: 'inconclusive', diagnosis: 'unrealized', timestamp: 't2' },
            {
              proposalId: 'p3',
              verdict: 'regressed',
              diagnosis: 'realized-harmful',
              timestamp: 't3',
            },
          ],
        }),
      ],
      cascadeSkips: [
        skip({ id: 's1', outcome: 'failed' }),
        skip({ id: 's2', outcome: 'unmeasured', reason: 'all-uncertain' }),
      ],
    })
    expect(m.decisions).toBe(4)
    expect(m.merged).toBe(1)
    expect(m.mergeFailed).toBe(1)
    expect(m.gateRejected).toBe(1)
    expect(m.humanRejected).toBe(1)
    expect(m.mergedRate).toBeCloseTo(0.25, 6)
    expect(m.cascadeSkips).toBe(2)
    expect(m.cascadeSkippedFailed).toBe(1)
    expect(m.cascadeSkippedUnmeasured).toBe(1)
    expect(m.directionAttempts).toBe(3)
    expect(m.directionImprovedAttempts).toBe(1)
    expect(m.attemptsPerImproved).toBe(3)
    expect(m.diagnosis.unrealized).toBe(1)
    expect(m.diagnosis['realized-harmful']).toBe(1)
  })

  it('空台账全部计数为 0、比率为 null（未测得 ≠ 0）', () => {
    const m = computeLowVarianceProcessMetrics({
      records: [],
      decisions: [],
      directions: [],
      cascadeSkips: [],
    })
    expect(m.mergedRate).toBeNull()
    expect(m.movedRate).toBeNull()
    expect(m.meanAbsNetLines).toBeNull()
    expect(m.medianAbsNetLines).toBeNull()
    expect(m.meanClauseLines).toBeNull()
    expect(m.attemptsPerImproved).toBeNull()
    expect(m.diagnosis.unrealized).toBe(0)
  })

  it('只有 attemptDiff 无 netLines 也算移动但 netLines 统计未测得', () => {
    const m = computeLowVarianceProcessMetrics({
      records: [record({ attemptDiff: '+x' }), record({ id: 'r2', attemptDiff: '' })],
      decisions: [],
      directions: [],
      cascadeSkips: [],
    })
    expect(m.netLinesKnown).toBe(0)
    expect(m.movedRecords).toBe(1)
    expect(m.movedRate).toBe(0.5)
    expect(m.meanAbsNetLines).toBeNull()
  })

  it('渲染包含确定性过程指标、未测得与只读纪律标签', () => {
    const out = renderProcessMetricsReport(
      computeLowVarianceProcessMetrics({
        records: [record({ netLines: 4 })],
        decisions: [decision()],
        directions: [],
        cascadeSkips: [],
      }),
    )
    expect(out).toContain('低方差过程指标')
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('不进任何闸门')
    expect(out).toContain('移动率')
    expect(out).toContain('attempts/improved')

    const empty = renderProcessMetricsReport(
      computeLowVarianceProcessMetrics({
        records: [],
        decisions: [],
        directions: [],
        cascadeSkips: [],
      }),
    )
    expect(empty).toContain('未测得')
  })
})
