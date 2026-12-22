import { describe, it, expect } from 'vitest'
import {
  classifyCarrierCommitment,
  classifyCarrierFamily,
  renderCarrierCommitmentReport,
} from '../../src/core/crsi-carrier-commitment'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { HandoffRecord } from '../../src/core/crsi-handoff'
import type { PerformanceTask } from '../../src/core/task-performance'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    origin: 'prose',
    ...over,
  }
}

function task(id: string, over: Partial<PerformanceTask> = {}): PerformanceTask {
  return {
    id,
    kind: 'generate',
    skill: 'tdd',
    split: 'gate',
    prompt: 'p',
    testCode: 't',
    oracleCode: 'o',
    ...over,
  } as PerformanceTask
}

describe('carrier-layer commitment–adaptivity', () => {
  it('把 carrier 归为 advisory / committed / unknown（路径与 origin 两轴）', () => {
    expect(classifyCarrierFamily({ origin: 'lessons', changeSet: [] })).toBe('advisory')
    expect(classifyCarrierFamily({ origin: 'prose', changeSet: [] })).toBe('advisory')
    expect(classifyCarrierFamily({ origin: 'crossover', changeSet: [] })).toBe('advisory')
    expect(classifyCarrierFamily({ origin: 'rule', changeSet: [] })).toBe('committed')
    expect(
      classifyCarrierFamily({
        origin: 'manual',
        changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
      }),
    ).toBe('advisory')
    expect(
      classifyCarrierFamily({
        origin: 'manual',
        changeSet: ['apps/cli/crsi-lessons.md'],
      }),
    ).toBe('advisory')
    expect(
      classifyCarrierFamily({ origin: 'integrate', changeSet: ['apps/cli/src/core/rule.ts'] }),
    ).toBe('committed')
    expect(classifyCarrierFamily({ origin: 'manual', changeSet: ['apps/cli/src/a.ts'] })).toBe(
      'committed',
    )
    expect(classifyCarrierFamily({ changeSet: [] })).toBe('unknown')
    expect(classifyCarrierFamily({ origin: 'manual', changeSet: [] })).toBe('unknown')
  })

  it('按 skill 序列统计失败后同载体（commit）与换载体（adapt）及其成功率', () => {
    const report = classifyCarrierCommitment({
      records: [
        record({ id: 'r1', timestamp: '2026-12-01T01:00:00.000Z', verdict: 'inconclusive' }),
        record({
          id: 'r2',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'rule',
          verdict: 'improved',
        }),
        record({
          id: 'r3',
          timestamp: '2026-12-01T03:00:00.000Z',
          verdict: 'regressed',
        }),
        record({
          id: 'r4',
          timestamp: '2026-12-01T04:00:00.000Z',
          verdict: 'improved',
        }),
      ],
      tasks: [],
    })
    expect(report.regime).toBe('mixed')
    expect(report.commitEvents).toBe(1)
    expect(report.adaptEvents).toBe(1)
    expect(report.commitSuccessRate).toBe(1)
    expect(report.adaptSuccessRate).toBe(1)
    expect(report.byCarrier.advisory.attempts).toBe(3)
    expect(report.byCarrier.committed.attempts).toBe(1)
    expect(report.byCarrier.committed.improved).toBe(1)
  })

  it('不同 skill 之间不构成 commit/adapt 转移；全 improved 记 neither', () => {
    const report = classifyCarrierCommitment({
      records: [
        record({ id: 'r1', skillName: 'tdd', verdict: 'inconclusive' }),
        record({ id: 'r2', skillName: 'safe-coding', origin: 'rule', verdict: 'improved' }),
        record({ id: 'r3', skillName: 'tdd', verdict: 'improved' }),
      ],
      tasks: [],
    })
    expect(report.commitEvents).toBe(1)
    expect(report.adaptEvents).toBe(0)
    const none = classifyCarrierCommitment({
      records: [record({ verdict: 'improved' })],
      tasks: [],
    })
    expect(none.regime).toBe('neither')
    expect(none.commitSuccessRate).toBeNull()
  })

  it('near 读数只用 transferSet=near 的逐题证据，平均百分点变化；无证据未测得', () => {
    const tasks = [
      task('n1', { transferSet: 'near', pairedTaskId: 'b1' }),
      task('n2', { transferSet: 'near', pairedTaskId: 'b2' }),
      task('b1', { transferSet: 'base', pairedTaskId: 'n1' }),
      task('g1'),
    ]
    const report = classifyCarrierCommitment({
      records: [
        record({
          id: 'r1',
          taskEvidence: [
            { id: 'n1', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 },
            { id: 'n2', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 2 },
            { id: 'b1', basePass: 0, baseSeen: 3, postPass: 3, postSeen: 3 },
            { id: 'g1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          ],
        }),
      ],
      tasks,
    })
    expect(report.rows[0]!.nearTasks).toBe(2)
    expect(report.rows[0]!.nearDeltaPp).toBeCloseTo(8.3333, 3)
    expect(report.byCarrier.advisory.nearDeltaPp).toBeCloseTo(8.3333, 3)
    const none = classifyCarrierCommitment({ records: [record()], tasks })
    expect(none.rows[0]!.nearTasks).toBe(0)
    expect(none.rows[0]!.nearDeltaPp).toBeNull()
    expect(none.byCarrier.advisory.sealedDeltaPp).toBeNull()
    expect(none.byCarrier.advisory.oodDeltaPp).toBeNull()
  })

  it('handoff 按 commitHash 精确链接到对应载体并汇总 meanDiff', () => {
    const decisions: CrsiDecision[] = [
      {
        id: 'r2',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        origin: 'rule',
        commitHash: 'abc123',
        timestamp: '2026-12-01T02:00:00.000Z',
      },
    ]
    const handoffs = [
      {
        skillName: 'tdd',
        sinceCommit: 'abc123',
        aggregate: { meanDiff: 12.5 },
      } as HandoffRecord,
    ]
    const report = classifyCarrierCommitment({
      records: [record({ id: 'r2', origin: 'rule', verdict: 'improved' })],
      tasks: [],
      decisions,
      handoffs,
    })
    expect(report.byCarrier.committed.handoffCount).toBe(1)
    expect(report.byCarrier.committed.handoffMeanDiff).toBe(12.5)
    expect(report.byCarrier.advisory.handoffCount).toBe(0)
    expect(report.byCarrier.advisory.handoffMeanDiff).toBeNull()
  })

  it('空台账与全 unknown 载体均显式未测得；渲染标出 sealed/ood 未测得', () => {
    const empty = classifyCarrierCommitment({ records: [], tasks: [] })
    expect(empty.regime).toBe('unmeasured')
    expect(empty.reason).toMatch(/未测得/)
    const unknown = classifyCarrierCommitment({
      records: [record({ origin: undefined, changeSet: [] })],
      tasks: [],
    })
    expect(unknown.regime).toBe('unmeasured')
    expect(unknown.byCarrier.unknown.attempts).toBe(1)
    const out = renderCarrierCommitmentReport(
      classifyCarrierCommitment({ records: [record()], tasks: [] }),
    )
    expect(out).toContain('载体层承诺–适应')
    expect(out).toContain('advisory')
    expect(out).toContain('sealed')
    expect(out).toContain('未测得')
    expect(out).toContain('不进任何闸门')
  })
})
