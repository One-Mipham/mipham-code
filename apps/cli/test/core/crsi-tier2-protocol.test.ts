import { describe, it, expect } from 'vitest'
import {
  collectBaseNearPairs,
  computeBaseNearTransfer,
  computeTier2DiD,
  renderTier2ProtocolReport,
} from '../../src/core/crsi-tier2-protocol'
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

describe('crsi-tier2-protocol', () => {
  it('Base→Near 配对投影：Δself / Δnear / headroom-normalized / retention', () => {
    const t = computeBaseNearTransfer({
      base: { baselineScores: [50, 50], postScores: [60, 60] },
      near: { baselineScores: [40, 40], postScores: [46, 46] },
    })
    expect(t.measured).toBe(true)
    expect(t.base.delta).toBeCloseTo(10, 6)
    expect(t.base.normalized).toBeCloseTo(0.2, 6)
    expect(t.near.delta).toBeCloseTo(6, 6)
    expect(t.near.normalized).toBeCloseTo(0.1, 6)
    expect(t.transferRetention).toBeCloseTo(0.6, 6)
  })

  it('Base→Near 缺臂或触顶时读数为 null（不是 0）', () => {
    const missing = computeBaseNearTransfer({
      base: { baselineScores: [], postScores: [60] },
      near: { baselineScores: [40], postScores: [46] },
    })
    expect(missing.measured).toBe(false)
    expect(missing.base.delta).toBeNull()
    expect(missing.transferRetention).toBeNull()
    expect(missing.reason).toMatch(/未测得/)

    const saturated = computeBaseNearTransfer({
      base: { baselineScores: [100], postScores: [100] },
      near: { baselineScores: [40], postScores: [46] },
    })
    expect(saturated.base.normalized).toBeNull()
    expect(saturated.transferRetention).toBeNull()
  })

  it('Tier 2 DiD：四臂齐全且协议有效时计算 Δ1 / Δ0 / ΔRSI / 归一化 / 单调', () => {
    const r = computeTier2DiD({
      r0: 50,
      r1: 60,
      r2Control: 65,
      r2Treatment: 80,
      matchedBudget: true,
      heldOutEval: true,
    })
    expect(r.measured).toBe(true)
    expect(r.protocolValid).toBe(true)
    expect(r.protocolProblems).toEqual([])
    expect(r.delta1).toBeCloseTo(20, 6)
    expect(r.delta0).toBeCloseTo(15, 6)
    expect(r.deltaRsi).toBeCloseTo(5, 6)
    expect(r.delta1Normalized).toBeCloseTo(0.5, 6)
    expect(r.delta0Normalized).toBeCloseTo(0.3, 6)
    expect(r.deltaRsiNormalized).toBeCloseTo(0.2, 6)
    expect(r.monotonic).toBe(true)
  })

  it('Tier 2 DiD 协议缺项（预算不匹配 / 无留出集 / 缺臂）⇒ 未测得并列问题', () => {
    const r = computeTier2DiD({
      r0: 50,
      r1: null,
      r2Control: 65,
      r2Treatment: 80,
      matchedBudget: false,
      heldOutEval: false,
    })
    expect(r.measured).toBe(false)
    expect(r.protocolValid).toBe(false)
    expect(r.protocolProblems.some((p) => /budget|预算/i.test(p))).toBe(true)
    expect(r.protocolProblems.some((p) => /held-out|留出|T_eval/i.test(p))).toBe(true)
    expect(r.protocolProblems.some((p) => /r1/.test(p))).toBe(true)
    expect(r.deltaRsi).toBeNull()
    expect(r.monotonic).toBeNull()
    expect(r.reason).toMatch(/未测得/)
  })

  it('Tier 2 DiD 不满足单调进展时 monotonic=false 但 metric 仍可计算', () => {
    const r = computeTier2DiD({
      r0: 50,
      r1: 70,
      r2Control: 72,
      r2Treatment: 68,
      matchedBudget: true,
      heldOutEval: true,
    })
    expect(r.measured).toBe(true)
    expect(r.monotonic).toBe(false)
    expect(r.deltaRsi).toBeCloseTo(68 - 70 - (72 - 50), 6)
  })

  it('Base→Near 任务配对：只配 tagged base/near，未配对项列出', () => {
    const tasks = [
      task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1', skill: 'tdd' }),
      task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1', skill: 'tdd' }),
      task({ id: 'b2', transferSet: 'base', pairedTaskId: 'missing', skill: 'tdd' }),
      task({ id: 'u1', skill: 'tdd' }),
    ]
    const pairing = collectBaseNearPairs(tasks)
    expect(pairing.pairs).toHaveLength(1)
    expect(pairing.pairs[0]).toMatchObject({ baseId: 'b1', nearId: 'n1', skill: 'tdd' })
    expect(pairing.unpaired.map((t) => t.id)).toEqual(['b2'])
  })

  it('渲染协议骨架与结果，空读面明说未测得且带只读纪律', () => {
    const empty = renderTier2ProtocolReport()
    expect(empty).toContain('Tier 2 DiD')
    expect(empty).toContain('Base→Near')
    expect(empty).toContain('只读')
    expect(empty).toContain('未测得')
    expect(empty).toContain('不进任何闸门')

    const out = renderTier2ProtocolReport(
      computeTier2DiD({
        r0: 50,
        r1: 60,
        r2Control: 65,
        r2Treatment: 80,
        matchedBudget: true,
        heldOutEval: true,
      }),
    )
    expect(out).toContain('Δ1=')
    expect(out).toContain('Δ0=')
    expect(out).toContain('ΔRSI=')
    expect(out).toContain('monotonic=true')
  })
})
