import { describe, it, expect } from 'vitest'
import {
  TRANSFER_ATTENUATION_MAX_RETENTION,
  computeTransferEnvelope,
  renderTransferEnvelopeReport,
} from '../../src/core/crsi-transfer-envelope'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { PerformanceTask } from '../../src/core/task-performance'

function task(over: Partial<PerformanceTask> & { id: string }): PerformanceTask {
  return {
    category: 'bug-fix',
    prompt: 'p',
    testCode: 't',
    oracleCode: 'o',
    ...over,
  } as PerformanceTask
}

const TASKS: PerformanceTask[] = [
  task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1', skill: 'tdd' }),
  task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1', skill: 'tdd' }),
]

function record(
  over: Partial<ImprovementRecord> & { base?: [number, number]; near?: [number, number] },
): ImprovementRecord {
  const { base, near, ...rest } = over
  const taskEvidence = [
    ...(base
      ? [{ id: 'b1', basePass: base[0], baseSeen: base[1], postPass: base[1], postSeen: base[1] }]
      : []),
    ...(near
      ? [{ id: 'n1', basePass: near[0], baseSeen: near[1], postPass: near[1], postSeen: near[1] }]
      : []),
  ]
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(taskEvidence.length > 0 ? { taskEvidence } : {}),
    ...rest,
  }
}

describe('crsi-transfer-envelope', () => {
  it('无 Base→Near 配对任务时未测得（reason 说明）', () => {
    const report = computeTransferEnvelope([record({ id: 'r1' })], [])
    expect(report.measured).toBe(false)
    expect(report.taskPairs).toBe(0)
    expect(report.reason).toMatch(/未测得|未标注/)
  })

  it('分类：负迁移 / 衰减 / 保留 / 放大 / Δself≤0 / 未测得', () => {
    // base: 0/2→2/2 = +100pp；near: 2/2→1/2 = −50pp ⇒ negative-transfer, retention −0.5
    const neg = computeTransferEnvelope(
      [record({ id: 'neg', base: [0, 2], near: [2, 2] })].map((r) => ({
        ...r,
        taskEvidence: [
          { id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'n1', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 2 },
        ],
      })),
      TASKS,
    )
    expect(neg.readings[0]!.classification).toBe('negative-transfer')
    expect(neg.counts['negative-transfer']).toBe(1)
    expect(neg.readings[0]!.retention).toBeCloseTo(-0.5, 6)

    // self +100pp, near +10pp ⇒ retention 0.1 ≤ 0.2 ⇒ attenuated
    const att = computeTransferEnvelope(
      [
        {
          ...record({ id: 'att' }),
          taskEvidence: [
            { id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'n1', basePass: 0, baseSeen: 20, postPass: 2, postSeen: 20 },
          ],
        },
      ],
      TASKS,
    )
    expect(att.readings[0]!.classification).toBe('attenuated')
    expect(att.readings[0]!.retention).toBeCloseTo(0.1, 6)

    // self +100pp, near +50pp ⇒ retention 0.5 ⇒ retained
    const ret = computeTransferEnvelope(
      [
        {
          ...record({ id: 'ret' }),
          taskEvidence: [
            { id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'n1', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 },
          ],
        },
      ],
      TASKS,
    )
    expect(ret.readings[0]!.classification).toBe('retained')

    // self +50pp, near +100pp ⇒ retention 2 ⇒ amplified
    const amp = computeTransferEnvelope(
      [
        {
          ...record({ id: 'amp' }),
          taskEvidence: [
            { id: 'b1', basePass: 0, baseSeen: 4, postPass: 2, postSeen: 4 },
            { id: 'n1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          ],
        },
      ],
      TASKS,
    )
    expect(amp.readings[0]!.classification).toBe('amplified')

    // self 0pp ⇒ self-not-improved（不可归一化）
    const flat = computeTransferEnvelope(
      [
        {
          ...record({ id: 'flat' }),
          taskEvidence: [
            { id: 'b1', basePass: 1, baseSeen: 2, postPass: 1, postSeen: 2 },
            { id: 'n1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          ],
        },
      ],
      TASKS,
    )
    expect(flat.readings[0]!.classification).toBe('self-not-improved')
    expect(flat.readings[0]!.retention).toBeNull()

    // 只有 base 题读数、缺 near ⇒ unmeasured
    const unm = computeTransferEnvelope(
      [
        {
          ...record({ id: 'unm' }),
          taskEvidence: [{ id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }],
        },
      ],
      TASKS,
    )
    expect(unm.measured).toBe(true)
    expect(unm.readings[0]!.classification).toBe('unmeasured')
    expect(unm.readings[0]!.deltaNear).toBeNull()
  })

  it('阈值常量 0.2；按 skill 汇总与计数正确', () => {
    expect(TRANSFER_ATTENUATION_MAX_RETENTION).toBe(0.2)
    const report = computeTransferEnvelope(
      [
        {
          ...record({ id: 'r1', skillName: 'tdd' }),
          taskEvidence: [
            { id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'n1', basePass: 0, baseSeen: 20, postPass: 2, postSeen: 20 },
          ],
        },
        {
          ...record({ id: 'r2', skillName: 'safe-coding' }),
          taskEvidence: [
            { id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 'n1', basePass: 2, baseSeen: 2, postPass: 1, postSeen: 2 },
          ],
        },
      ],
      TASKS,
    )
    expect(report.taskPairs).toBe(1)
    expect(report.readings).toHaveLength(2)
    expect(report.bySkill).toHaveLength(2)
    const tdd = report.bySkill.find((s) => s.skillName === 'tdd')!
    expect(tdd.attenuated).toBe(1)
    const sc = report.bySkill.find((s) => s.skillName === 'safe-coding')!
    expect(sc.negativeTransfer).toBe(1)
    const text = renderTransferEnvelopeReport(report)
    expect(text).toContain('迁移包络分类')
    expect(text).toContain('负迁移 1 · 衰减 1')
    expect(text).toContain('不进闸门')
  })

  it('没有带 taskEvidence 的记录时 measured=false 且渲染未测得', () => {
    const report = computeTransferEnvelope([record({ id: 'r1' })], TASKS)
    expect(report.measured).toBe(false)
    expect(report.readings).toHaveLength(0)
    expect(report.reason).toMatch(/未测得/)
    expect(renderTransferEnvelopeReport(report)).toContain('未测得')
  })
})
