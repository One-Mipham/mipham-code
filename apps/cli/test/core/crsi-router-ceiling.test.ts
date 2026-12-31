import { describe, it, expect } from 'vitest'
import {
  ROUTER_CEILING_MIN_CONFIGS,
  computeRouterCeiling,
  renderRouterCeilingReport,
} from '../../src/core/crsi-router-ceiling'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { PerformanceTask } from '../../src/core/task-performance'

function task(over: Partial<PerformanceTask> & { id: string }): PerformanceTask {
  return {
    category: 'test-driven',
    prompt: 'p',
    testCode: 't',
    oracleCode: 'o',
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
    ...over,
  }
}

const TASKS = [
  task({ id: 't1', category: 'test-driven', skill: 'tdd' }),
  task({ id: 't2', category: 'test-driven', skill: 'tdd' }),
  task({ id: 't3', category: 'bug-fix', skill: 'tdd' }),
]

const R1_TASKS = [
  { id: 't1', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 }, // 50
  { id: 't2', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }, // 100
  { id: 't3', basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 }, // 0
]
const R2_TASKS = [
  { id: 't1', basePass: 0, baseSeen: 4, postPass: 3, postSeen: 4 }, // 75
  { id: 't2', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 }, // 50
  { id: 't3', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }, // 100
]

describe('crsi-router-ceiling', () => {
  it('actual / router / random / oracle 四读数与汇总缺口', () => {
    expect(ROUTER_CEILING_MIN_CONFIGS).toBe(2)
    const report = computeRouterCeiling({
      records: [
        record({ id: 'r1', timestamp: '2026-12-01T00:00:00.000Z', taskEvidence: R1_TASKS }),
        record({ id: 'r2', timestamp: '2026-12-02T00:00:00.000Z', taskEvidence: R2_TASKS }),
      ],
      tasks: TASKS,
    })
    expect(report.measured).toBe(true)
    const byTask = new Map(report.readings.map((r) => [r.taskId, r]))
    // t1: configs r1=50, r2=75 → actual=75, random=62.5, oracle=75；router 用 t2 选 r1（100 > 50）⇒ 50
    expect(byTask.get('t1')).toMatchObject({
      actual: 75,
      router: 50,
      random: 62.5,
      oracle: 75,
      routerRecordId: 'r1',
    })
    // t2: actual=50, random=75, oracle=100；router 用 t1 选 r2（75 > 50）⇒ 50
    expect(byTask.get('t2')).toMatchObject({
      actual: 50,
      router: 50,
      random: 75,
      oracle: 100,
      routerRecordId: 'r2',
    })
    // t3 bug-fix 无同类别其他题 ⇒ router 未测得，不进聚合
    expect(byTask.get('t3')!.router).toBeNull()
    expect(report.overall.eligibleTasks).toBe(2)
    expect(report.overall.actual).toBeCloseTo(62.5, 6)
    expect(report.overall.router).toBeCloseTo(50, 6)
    expect(report.overall.random).toBeCloseTo(68.75, 6)
    expect(report.overall.oracle).toBeCloseTo(87.5, 6)
    expect(report.overall.oracleMinusRouter).toBeCloseTo(37.5, 6)
    expect(report.overall.routerMinusRandom).toBeCloseTo(-18.75, 6)
    expect(report.bySkill).toHaveLength(1)
  })

  it('配置不足 2 个的题计 insufficientTasks，不进入读数；全部不足 ⇒ 未测得', () => {
    const report = computeRouterCeiling({
      records: [record({ id: 'r1', taskEvidence: R1_TASKS })],
      tasks: TASKS,
    })
    expect(report.measured).toBe(false)
    expect(report.tasksSeen).toBe(3)
    expect(report.insufficientTasks).toBe(3)
    expect(report.readings).toHaveLength(0)
    expect(report.reason).toMatch(/配置/)
    expect(renderRouterCeilingReport(report)).toContain('未测得')
  })

  it('空记录 ⇒ 未测得；渲染包含四读数与只读声明', () => {
    const empty = computeRouterCeiling({ records: [], tasks: TASKS })
    expect(empty.measured).toBe(false)
    expect(empty.reason).toMatch(/未测得/)

    const report = computeRouterCeiling({
      records: [
        record({ id: 'r1', timestamp: '2026-12-01T00:00:00.000Z', taskEvidence: R1_TASKS }),
        record({ id: 'r2', timestamp: '2026-12-02T00:00:00.000Z', taskEvidence: R2_TASKS }),
      ],
      tasks: TASKS,
    })
    const text = renderRouterCeilingReport(report)
    expect(text).toContain('路由天花板读数')
    expect(text).toContain('actual 62.5')
    expect(text).toContain('router 50.0')
    expect(text).toContain('oracle−router +37.5pp')
    expect(text).toContain('回溯上界')
    expect(text).toContain('不进闸门')
  })

  it('同类别其他题没有该配置读数时该配置不参与 router 选择', () => {
    // r2 只在 t1 有读数（没有 t2 读数）⇒ router 在 t1 上只有 r1 可选
    const onlyT1 = [{ id: 't1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }]
    const report = computeRouterCeiling({
      records: [
        record({ id: 'r1', timestamp: '2026-12-01T00:00:00.000Z', taskEvidence: R1_TASKS }),
        record({
          id: 'r2',
          timestamp: '2026-12-02T00:00:00.000Z',
          taskEvidence: onlyT1,
        }),
      ],
      tasks: TASKS,
    })
    const t1 = report.readings.find((r) => r.taskId === 't1')!
    expect(t1.actual).toBe(100)
    expect(t1.routerRecordId).toBe('r1')
    // t2 只有 r1 一个配置（r2 无读数）⇒ 配置不足被跳过
    expect(report.readings.find((r) => r.taskId === 't2')).toBeUndefined()
    expect(report.insufficientTasks).toBeGreaterThanOrEqual(1)
  })
})
