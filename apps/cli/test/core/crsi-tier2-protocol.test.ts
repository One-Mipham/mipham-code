import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectBaseNearPairs,
  computeBaseNearTransfer,
  computeTier2DiD,
  computeTier2Uncertainty,
  deltaRsiInGridUnits,
  readTier2Experiments,
  readTier2Resolution,
  renderTier2ProtocolReport,
  computeBaseNearTransferFromRecords,
  latestTier2Experiment,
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

  it('从最新覆盖 Base/Near 的逐题测量记录投影 Δself / Δnear / retention', () => {
    const tasks = [
      task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1', skill: 'tdd' }),
      task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1', skill: 'tdd' }),
    ]
    const records = [
      {
        id: 'older',
        timestamp: '2026-12-01T00:00:00.000Z',
        taskEvidence: [{ id: 'b1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }],
      },
      {
        id: 'latest',
        timestamp: '2026-12-02T00:00:00.000Z',
        taskEvidence: [
          { id: 'b1', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'n1', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 },
        ],
      },
    ] as any
    const transfer = computeBaseNearTransferFromRecords(records, tasks)
    expect(transfer.measured).toBe(true)
    expect(transfer.base.delta).toBeCloseTo(50, 6)
    expect(transfer.near.delta).toBeCloseTo(50, 6)
    expect(transfer.transferRetention).toBeCloseTo(1, 6)

    const none = computeBaseNearTransferFromRecords([records[0]], tasks)
    expect(none.measured).toBe(false)
    expect(none.transferRetention).toBeNull()
    expect(none.reason).toMatch(/未测得/)
  })

  it('渲染配对数量与迁移读数；无选项时保持原空读面', () => {
    const tasks = [
      task({ id: 'b1', transferSet: 'base', pairedTaskId: 'n1', skill: 'tdd' }),
      task({ id: 'n1', transferSet: 'near', pairedTaskId: 'b1', skill: 'tdd' }),
    ]
    const pairing = collectBaseNearPairs(tasks)
    const out = renderTier2ProtocolReport(undefined, {
      pairing,
      transfer: computeBaseNearTransfer({
        base: { baselineScores: [50], postScores: [60] },
        near: { baselineScores: [40], postScores: [46] },
      }),
    })
    expect(out).toContain('Base→Near 配对: 1 对')
    expect(out).toContain('Base→Near 迁移读数')
    expect(out).toContain('Δself=+10.00')
    expect(out).toContain('Δnear=+6.00')
    expect(out).toContain('retention=0.60')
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

  it('读取 Tier 2 实验台账：坏行跳过、缺文件为空数组、取最新带 did 的记录', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tier2-experiments-'))
    const path = join(dir, 'tier2-experiments.jsonl')
    expect(readTier2Experiments(path)).toEqual([])
    const did = computeTier2DiD({
      r0: 100,
      r1: 100,
      r2Control: 96.67,
      r2Treatment: 96.67,
      matchedBudget: true,
      heldOutEval: true,
    })
    writeFileSync(
      path,
      [
        'not-json',
        JSON.stringify({ id: 'old', did }),
        JSON.stringify({ id: 'no-did' }),
        JSON.stringify({ id: 'latest', evolutionApplied: false, did }),
      ].join('\n') + '\n',
    )
    const records = readTier2Experiments(path)
    expect(records.map((r) => r.id)).toEqual(['old', 'no-did', 'latest'])
    expect(latestTier2Experiment(records)?.id).toBe('latest')
    expect(latestTier2Experiment(records)?.evolutionApplied).toBe(false)
    expect(latestTier2Experiment([])).toBeUndefined()
  })

  it('ΔRSI 网格格数：1 格 = 100/(tasks×k)，复算 2.78 分 = 1 格、13.89 分 = 5 格', () => {
    expect(deltaRsiInGridUnits(2.7777777777777573, 12, 3)).toBeCloseTo(1, 2)
    expect(deltaRsiInGridUnits(13.888888888888886, 12, 3)).toBeCloseTo(5, 2)
    expect(deltaRsiInGridUnits(-5.555555555555557, 12, 3)).toBeCloseTo(-2, 2)
    expect(deltaRsiInGridUnits(0, 12, 3)).toBe(0)
    expect(deltaRsiInGridUnits(null, 12, 3)).toBeNull()
    expect(deltaRsiInGridUnits(2.78, 0, 3)).toBeNull()
    expect(deltaRsiInGridUnits(2.78, 12, 0)).toBeNull()
    expect(deltaRsiInGridUnits(Number.NaN, 12, 3)).toBeNull()
  })

  it('Tier 2 不确定性：按各臂逐轮样本方差合成近似 95% CI；缺轮次不补 0', () => {
    const u = computeTier2Uncertainty(0, {
      r0: [100, 100, 100],
      r1: [100, 100, 100],
      r2Control: [100, 100, 90],
      r2Treatment: [90, 100, 100],
    })
    expect(u.se).toBeCloseTo(4.714, 3)
    expect(u.ci95Low).toBeCloseTo(-9.2395, 3)
    expect(u.ci95High).toBeCloseTo(9.2395, 3)

    const oneRound = computeTier2Uncertainty(0, {
      r0: [100],
      r1: [100, 100],
      r2Control: [100, 100],
      r2Treatment: [100, 100],
    })
    expect(oneRound.se).toBeNull()
    expect(oneRound.ci95Low).toBeNull()
    expect(oneRound.reason).toMatch(/未测得|轮/)

    expect(computeTier2Uncertainty(null, undefined).ci95Low).toBeNull()
    expect(computeTier2Uncertainty(3, null).se).toBeNull()
  })

  it('读取结果文件的网格与逐轮分数：优先 passed/total，缺文件或坏 JSON 为 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tier2-resolution-'))
    const path = join(dir, 'results.json')
    const armReport = (scores: number[]) =>
      scores.map((s) => ({ total: 12, passed: (s / 100) * 12, score: Math.round(s) }))
    writeFileSync(
      path,
      JSON.stringify({
        pre: { tEval: Array.from({ length: 12 }, (_, i) => `t${i}`), validRoundsPerArm: 3 },
        armReports: {
          R0: armReport([91.6667, 91.6667, 100]),
          R1: armReport([100, 83.3333, 91.6667]),
          R2_control: armReport([91.6667, 100, 91.6667]),
          R2_treatment: armReport([91.6667, 91.6667, 100]),
        },
      }),
    )
    const r = readTier2Resolution(path)
    expect(r?.taskCount).toBe(12)
    expect(r?.roundsPerTask).toBe(3)
    expect(r?.roundScores?.r0[0]).toBeCloseTo(91.6667, 3)
    // 用精确 passed/total 而不是四舍五入后的 score
    expect(r?.roundScores?.r0[0]).not.toBe(92)

    expect(readTier2Resolution(join(dir, 'missing.json'))).toBeNull()
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, 'not-json')
    expect(readTier2Resolution(bad)).toBeNull()
    expect(readTier2Resolution(undefined)).toBeNull()
  })

  it('渲染 ΔRSI 网格格数与 95% CI；缺输入时明说未测得', () => {
    const did = computeTier2DiD({
      r0: 94.4444,
      r1: 91.6667,
      r2Control: 94.4444,
      r2Treatment: 94.4444,
      matchedBudget: true,
      heldOutEval: true,
    })
    const out = renderTier2ProtocolReport(did, {
      resolution: {
        taskCount: 12,
        roundsPerTask: 3,
        roundScores: {
          r0: [92, 92, 100],
          r1: [100, 83, 92],
          r2Control: [92, 100, 92],
          r2Treatment: [92, 92, 100],
        },
      },
    })
    expect(out).toContain('网格=+1.00 格（1 格=2.78 分）')
    expect(out).toContain('95% CI=[')
    expect(out).toContain('SE=')
    expect(out).toContain('未判定')

    const bare = renderTier2ProtocolReport(did)
    expect(bare).toContain('网格=未测得')
    expect(bare).toContain('95% CI=未测得')
  })

  it('零演化步实验的渲染明说 ΔRSI=0 为结构性恒等、不是二阶增益估计', () => {
    const did = computeTier2DiD({
      r0: 100,
      r1: 100,
      r2Control: 96.67,
      r2Treatment: 96.67,
      matchedBudget: true,
      heldOutEval: true,
    })
    const out = renderTier2ProtocolReport(did, {
      experiment: { id: 'exp-zero', evolutionApplied: false },
    })
    expect(out).toContain('零演化步')
    expect(out).toContain('结构性恒等')
    expect(out).toContain('不是二阶增益估计')
    expect(out).toContain('exp-zero')
    expect(out).toContain('ΔRSI=0.00')

    const evolved = renderTier2ProtocolReport(did, {
      experiment: { id: 'exp-real', evolutionApplied: true },
    })
    expect(evolved).not.toContain('零演化步')
  })
})
