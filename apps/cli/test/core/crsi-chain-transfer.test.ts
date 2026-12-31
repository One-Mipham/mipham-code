import { describe, it, expect } from 'vitest'
import {
  computeChainTransfer,
  renderChainTransferReport,
  type ChainTransferTask,
} from '../../src/core/crsi-chain-transfer'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { TaskEvidence } from '../../src/core/task-performance'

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

const pairTasks: ChainTransferTask[] = [
  { id: 'b', transferSet: 'base', pairedTaskId: 'n', skill: 'tdd' },
  { id: 'n', transferSet: 'near', pairedTaskId: 'b', skill: 'tdd' },
]

const pairEvidence: TaskEvidence[] = [
  { id: 'b', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
  { id: 'n', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
]

describe('crsi-chain-transfer', () => {
  it('无记录或无配对任务 ⇒ measured=false 且渲染未测得', () => {
    const empty = computeChainTransfer({ records: [], tasks: pairTasks })
    expect(empty.measured).toBe(false)
    expect(renderChainTransferReport(empty)).toContain('未测得')

    const noPairs = computeChainTransfer({
      records: [record({ taskEvidence: pairEvidence })],
      tasks: [{ id: 'b' }, { id: 'n' }],
    })
    expect(noPairs.measured).toBe(false)
  })

  it('Base→Near 配对：depth 0 / 1 分别统计 Δpp 与正向占比', () => {
    const report = computeChainTransfer({
      records: [record({ taskEvidence: pairEvidence })],
      tasks: pairTasks,
    })
    expect(report.measured).toBe(true)
    expect(report.chains).toBe(1)
    expect(report.maxDepth).toBe(1)
    const d0 = report.steps.find((s) => s.depth === 0)!
    const d1 = report.steps.find((s) => s.depth === 1)!
    expect(d0.taskCount).toBe(1)
    expect(d0.observations).toBe(1)
    expect(d0.meanDeltaPp).toBeCloseTo(50, 10)
    expect(d0.positiveShare).toBe(1)
    expect(d1.meanDeltaPp).toBeCloseTo(100, 10)
    expect(d1.positiveShare).toBe(1)
  })

  it('链深 >1：沿 pairedTaskId 双向边 BFS 得 depth 2', () => {
    const tasks: ChainTransferTask[] = [
      { id: 'b', transferSet: 'base', pairedTaskId: 'n1' },
      { id: 'n1', transferSet: 'near', pairedTaskId: 'n2' },
      { id: 'n2', transferSet: 'near' },
    ]
    const report = computeChainTransfer({
      records: [
        record({
          taskEvidence: [
            { id: 'b', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 },
            { id: 'n1', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'n2', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          ],
        }),
      ],
      tasks,
    })
    expect(report.maxDepth).toBe(2)
    expect(report.steps.map((s) => s.depth)).toEqual([0, 1, 2])
    const d2 = report.steps.find((s) => s.depth === 2)!
    expect(d2.taskCount).toBe(1)
    expect(d2.observations).toBe(1)
    expect(d2.meanDeltaPp).toBeCloseTo(100, 10)
  })

  it('不可测题（baseSeen=0 或 postSeen=0）剔除、不计入观测', () => {
    const report = computeChainTransfer({
      records: [
        record({
          taskEvidence: [
            { id: 'b', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 },
            { id: 'n', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 },
          ],
        }),
      ],
      tasks: pairTasks,
    })
    expect(report.observations).toBe(1)
    const d0 = report.steps.find((s) => s.depth === 0)
    expect(d0).toBeUndefined()
    const d1 = report.steps.find((s) => s.depth === 1)!
    expect(d1.meanDeltaPp).toBeCloseTo(50, 10)
  })

  it('同 id 记录后写覆盖；渲染含标题、深度提示与只读声明', () => {
    const report = computeChainTransfer({
      records: [
        record({ id: 'r1', taskEvidence: pairEvidence }),
        record({
          id: 'r1',
          taskEvidence: [{ id: 'n', basePass: 1, baseSeen: 1, postPass: 0, postSeen: 1 }],
        }),
      ],
      tasks: pairTasks,
    })
    expect(report.observations).toBe(1)
    const d1 = report.steps.find((s) => s.depth === 1)!
    expect(d1.meanDeltaPp).toBeCloseTo(-100, 10)
    expect(d1.positiveShare).toBe(0)
    const text = renderChainTransferReport(report)
    expect(text).toContain('迁移链位')
    expect(text).toContain('深度仅 1')
    expect(text).toContain('不进闸门')
  })

  it('配对任务的 Δpp 为 0 不计入正向占比', () => {
    const report = computeChainTransfer({
      records: [
        record({
          taskEvidence: [
            { id: 'b', basePass: 1, baseSeen: 2, postPass: 1, postSeen: 2 },
            { id: 'n', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
          ],
        }),
      ],
      tasks: pairTasks,
    })
    const d0 = report.steps.find((s) => s.depth === 0)!
    expect(d0.meanDeltaPp).toBeCloseTo(0, 10)
    expect(d0.positiveShare).toBe(0)
  })
})
