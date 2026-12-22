import { describe, it, expect } from 'vitest'
import {
  evaluateBatteryAdmission,
  renderBatteryAdmissionReport,
} from '../../src/core/crsi-battery-admission'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { PerformanceTask } from '../../src/core/task-performance'

function task(over: Partial<PerformanceTask> & { id: string }): PerformanceTask {
  return {
    category: 'bug-fix',
    prompt: `prompt-${over.id}`,
    testCode: `test-${over.id}`,
    oracleCode: `oracle-${over.id}`,
    ...over,
  } as PerformanceTask
}

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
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
    taskEvidence: [{ id: 'b1', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 }],
    postComposition: { passed: 1, wrong: 1, truncated: 0, uncertain: 0, seen: 2 },
    ...over,
  }
}

const PAIRED_TASKS = [
  task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1' }),
  task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1' }),
]

describe('crsi-battery-admission', () => {
  it('四道准入闸全部 pass ⇒ admitted true', () => {
    const report = evaluateBatteryAdmission({ tasks: PAIRED_TASKS, records: [record()] })
    expect(report.gates).toHaveLength(4)
    expect(report.gates.map((g) => g.id)).toEqual([
      'non-saturation',
      'signal-to-noise',
      'cross-tier-isolation',
      'failure-semantics',
    ])
    expect(report.gates.every((g) => g.status === 'pass')).toBe(true)
    expect(report.overall).toBe('pass')
    expect(report.admitted).toBe(true)
  })

  it('基线饱和（basePass=baseSeen）⇒ non-saturation fail，不准入', () => {
    const report = evaluateBatteryAdmission({
      tasks: PAIRED_TASKS,
      records: [
        record({
          taskEvidence: [{ id: 'b1', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 }],
        }),
      ],
    })
    expect(report.gates.find((g) => g.id === 'non-saturation')!.status).toBe('fail')
    expect(report.admitted).toBe(false)
  })

  it('重复次数不足（< minRepeats）⇒ signal-to-noise warn，不准入', () => {
    const report = evaluateBatteryAdmission({
      tasks: PAIRED_TASKS,
      records: [record({ baselineScores: [50], postScores: [70] })],
    })
    expect(report.gates.find((g) => g.id === 'signal-to-noise')!.status).toBe('warn')
    expect(report.admitted).toBe(false)
  })

  it('Base/Near 共享测试代码或缺少配对 ⇒ 隔离不通过', () => {
    const shared = [
      task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1', testCode: 'same' }),
      task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1', testCode: 'same' }),
    ]
    const fail = evaluateBatteryAdmission({ tasks: shared, records: [record()] })
    expect(fail.gates.find((g) => g.id === 'cross-tier-isolation')!.status).toBe('fail')

    const none = evaluateBatteryAdmission({
      tasks: [task({ id: 'b1' })],
      records: [record()],
    })
    expect(none.gates.find((g) => g.id === 'cross-tier-isolation')!.status).toBe('unmeasured')
    expect(none.admitted).toBe(false)
  })

  it('失败语义构成不一致（seen ≠ passed + wrong）⇒ fail', () => {
    const report = evaluateBatteryAdmission({
      tasks: PAIRED_TASKS,
      records: [
        record({
          postComposition: { passed: 1, wrong: 1, truncated: 0, uncertain: 0, seen: 3 },
        }),
      ],
    })
    expect(report.gates.find((g) => g.id === 'failure-semantics')!.status).toBe('fail')
    expect(report.admitted).toBe(false)
  })

  it('空读数 ⇒ 四闸未测得，admitted false（fail-closed）', () => {
    const report = evaluateBatteryAdmission({ tasks: [], records: [] })
    expect(report.gates.every((g) => g.status === 'unmeasured')).toBe(true)
    expect(report.overall).toBe('unmeasured')
    expect(report.admitted).toBe(false)
  })

  it('渲染包含四闸、准入状态、按闸门名的只读纪律', () => {
    const out = renderBatteryAdmissionReport(
      evaluateBatteryAdmission({ tasks: PAIRED_TASKS, records: [record()] }),
    )
    expect(out).toContain('电池准入闸')
    expect(out).toContain('Battery Admission Gates')
    expect(out).toContain('admitted=true')
    expect(out).toContain('非饱和')
    expect(out).toContain('信噪比')
    expect(out).toContain('跨层隔离')
    expect(out).toContain('失败语义')
    expect(out).toContain('只读')
    expect(out).toContain('不进任何闸门')
  })
})
