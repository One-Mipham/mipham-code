import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'node:os'
import { rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-improvement-track` }
})

import {
  computeMinEffect,
  classifyDelta,
  buildImprovementReport,
  formatCostLine,
  formatNullModelLine,
  formatRsiTaxLine,
  normalizeProblemKey,
  groupImprovementsByProblem,
  renderSimBlock,
  renderProblemHistory,
  latestFailureTraces,
  renderFailureTracesBlock,
  FAILURE_TRACES_BLOCK_MAX_CHARS,
  contentHash,
  resolveParentDecisionId,
  fixedSummary,
  brokenSummary,
  attributionVerdict,
  attributionSummary,
  measurementTaxSummary,
  formatTaxPerImproved,
  wilsonInterval,
  improvementRate,
  improvementSignalStrong,
  predictionHit,
  predictionHitRate,
  appendImprovement,
  readImprovements,
  setPendingVerdict,
  getPendingVerdict,
  getPendingMeasurement,
  pendingVerdictPath,
  formatPendingCostBenefit,
  formatPendingComputeAttribution,
  formatPendingSelectionReuse,
  formatPendingComposition,
  shouldBlockApproval,
  formatCompositionLine,
  formatCompositionHint,
  classifySimplicity,
  formatSimplicityReadout,
  computeTokenEfficiency,
  formatTokenEfficiencyLine,
  formatFreshConfirmationLine,
  recordPendingFreshConfirmation,
  appendFreshConfirmation,
  readFreshConfirmations,
  freshConfirmationsPath,
  appendDecision,
  readDecisions,
  latestDecision,
  detectOriginStall,
  categoryTransfer,
  formatCategoryTransferLine,
  taskPredictionCalibration,
  detectPostPeakRegressions,
  POST_PEAK_MIN_STREAK,
  MIN_EFFECT_FLOOR,
  NOISE_K,
} from '../../src/core/improvement-track'
import type { ImprovementRecord } from '../../src/core/improvement-track'

beforeEach(() => {
  rmSync(join(homedir(), '.mipham', 'crsi', 'improvements.jsonl'), { force: true })
  rmSync(join(homedir(), '.mipham', 'crsi', 'decisions.jsonl'), { force: true })
  rmSync(join(homedir(), '.mipham', 'crsi', 'fresh-confirmations.jsonl'), { force: true })
  setPendingVerdict(null)
})

describe('computeMinEffect', () => {
  it('噪声 0 → 固定下限', () => {
    expect(computeMinEffect(0)).toBe(MIN_EFFECT_FLOOR)
  })
  it('噪声大 → NOISE_K × noise', () => {
    expect(computeMinEffect(50)).toBe(NOISE_K * 50)
  })
})

describe('classifyDelta', () => {
  it('三分支边界（含等号）', () => {
    expect(classifyDelta(-21, 20)).toBe('regressed')
    expect(classifyDelta(-20, 20)).toBe('regressed')
    expect(classifyDelta(0, 20)).toBe('inconclusive')
    expect(classifyDelta(19, 20)).toBe('inconclusive')
    expect(classifyDelta(20, 20)).toBe('improved')
    expect(classifyDelta(30, 20)).toBe('improved')
  })
})

describe('buildImprovementReport', () => {
  it('强 skill 单组件 → delta 正、improved、causal true', () => {
    const report = buildImprovementReport(
      { skillName: 'safe-coding', baselineScores: [0, 0, 0], postScores: [100, 100, 100] },
      ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    )
    expect(report.deltaMean).toBe(100)
    expect(report.noise).toBe(0)
    expect(report.minEffect).toBe(MIN_EFFECT_FLOOR)
    expect(report.verdict).toBe('improved')
    expect(report.causal).toBe(true)
  })
  it('多组件 → causal false；零位移 → inconclusive', () => {
    const report = buildImprovementReport(
      { skillName: 'safe-coding', baselineScores: [50, 50, 50], postScores: [50, 50, 50] },
      ['apps/cli/skills/standard/safe-coding.SKILL.md', 'apps/cli/src/foo.ts'],
    )
    expect(report.causal).toBe(false)
    expect(report.verdict).toBe('inconclusive')
  })
})

describe('代价维（B2）：只记录，不进闸', () => {
  const withCost = {
    skillName: 's',
    baselineScores: [50, 50],
    postScores: [70, 70],
    baselineDurations: [100, 120],
    postDurations: [300, 340],
  }

  it('耗时数组原样进报告', () => {
    const r = buildImprovementReport(withCost, ['f.md'])
    expect(r.baselineDurations).toEqual([100, 120])
    expect(r.postDurations).toEqual([300, 340])
  })

  it('判定与统计量完全不受耗时影响 —— 同一组分数，有无耗时逐字相同', () => {
    // 这是「不进闸」的机械判据：代价维一旦渗进 verdict / deltaMean / noise / minEffect，
    // 两条报告就不再相等。注意断言比的是**这些量本身**，不是整对象
    // ——整对象当然不等（耗时数组必然不同），那会把这个判据变成永远为真的仪式。
    const without = buildImprovementReport(
      { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] },
      ['f.md'],
    )
    const with_ = buildImprovementReport(withCost, ['f.md'])
    expect(with_.verdict).toBe(without.verdict)
    expect(with_.deltaMean).toBe(without.deltaMean)
    expect(with_.noise).toBe(without.noise)
    expect(with_.minEffect).toBe(without.minEffect)
    expect(with_.causal).toBe(without.causal)
  })

  it('样本没有耗时 → 报告里两个键都不出现（缺席，而非空数组）', () => {
    // 与 B1 的 results 键同一条承重判据：写成 [] 会让「本次没测代价」与
    // 「本次测了、代价为零次采样」不可区分。旧记录本就没有这两个键。
    const r = buildImprovementReport(
      { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] },
      ['f.md'],
    )
    expect('baselineDurations' in r).toBe(false)
    expect('postDurations' in r).toBe(false)
  })
})

describe('formatCostLine（代价维的只读展示）', () => {
  const base = { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] }

  it('有代价 → 打印前/后均值，并给出倍数', () => {
    const r = buildImprovementReport(
      { ...base, baselineDurations: [1000, 1200], postDurations: [3000, 3400] },
      ['f.md'],
    )
    expect(formatCostLine(r)).toBe('⏱️ 代价: 均值 1100ms → 3200ms（×2.9）')
  })

  it('缺席 → null（调用方据此整行不打印，而不是打一行空/NaN）', () => {
    expect(formatCostLine(buildImprovementReport(base, ['f.md']))).toBeNull()
  })

  it('基线均值为 0 → 不给倍数，不出现 Infinity/NaN', () => {
    const r = buildImprovementReport(
      { ...base, baselineDurations: [0, 0], postDurations: [100, 100] },
      ['f.md'],
    )
    const line = formatCostLine(r)!
    expect(line).toBe('⏱️ 代价: 均值 0ms → 100ms')
    expect(line).not.toMatch(/Infinity|NaN|×/)
  })
})

describe('predictionHit', () => {
  it('真值表：达到预测算命中、未达不算、缺席恒 false', () => {
    expect(predictionHit(10, 20)).toBe(true) // 实际 20 ≥ 预测 10
    expect(predictionHit(50, 20)).toBe(false) // 实际 20 < 预测 50
    expect(predictionHit(20, 20)).toBe(true) // 等号算命中（贴线达成）
    expect(predictionHit(undefined, 20)).toBe(false)
  })

  it('不叠加 minEffect：负 delta 对上负预测照样算命中', () => {
    // ε 是提交者自己写下的数，判据就是「达到没达到」。
    // 若这里叠一层 minEffect(20)，(−5, −10) 会被判 false —— 那是把两个数打架。
    expect(predictionHit(-10, -5)).toBe(true)
  })
})

describe('predictionHitRate', () => {
  function rec(predictedDelta?: number, hit?: boolean): ImprovementRecord {
    return {
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [50],
      postScores: [70],
      deltaMean: 20,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      id: 'x',
      timestamp: '2026-09-20T00:00:00.000Z',
      ...(predictedDelta !== undefined ? { predictedDelta, predictionHit: hit } : {}),
    }
  }

  it('分母只数有预测的记录，缺席既不入分子也不入分母', () => {
    const r = predictionHitRate([rec(10, true), rec(50, false), rec()])
    expect(r.total).toBe(2)
    expect(r.hits).toBe(1)
    expect(r.rate).toBe(0.5)
  })

  it('全部缺席 → total 0、rate 0，不除零', () => {
    const r = predictionHitRate([rec(), rec()])
    expect(r.total).toBe(0)
    expect(r.rate).toBe(0)
    expect(r.lo).toBe(0)
  })
})

describe('buildImprovementReport 带预测', () => {
  const SAMPLE = { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] }

  it('给了预测 → 两个字段都写上', () => {
    const r = buildImprovementReport(SAMPLE, ['f.md'], 10)
    expect(r.deltaMean).toBe(20)
    expect(r.predictedDelta).toBe(10)
    expect(r.predictionHit).toBe(true) // 20 ≥ 10
  })

  it('没给预测 → 两个字段都不出现（而非 false）', () => {
    const r = buildImprovementReport(SAMPLE, ['f.md'])
    // 关键：缺席必须缺席。写成 predictionHit: false 会让「无预测」被算进分母，
    // 命中率就被「我们没预测」稀释成 0。
    expect('predictedDelta' in r).toBe(false)
    expect('predictionHit' in r).toBe(false)
  })
})

describe('wilsonInterval', () => {
  it('n=0 → 不除零，返回 0', () => {
    expect(wilsonInterval(0, 0)).toEqual({ lo: 0, hi: 0 })
  })
  it('全 improved → lo > 0', () => {
    const { lo, hi } = wilsonInterval(5, 5)
    expect(lo).toBeGreaterThan(0)
    expect(hi).toBeGreaterThanOrEqual(lo)
  })
})

describe('improvementRate / improvementSignalStrong', () => {
  it('空台账 → total 0', () => {
    expect(improvementRate([]).total).toBe(0)
  })
  it('全 inconclusive → signal 弱', () => {
    expect(improvementSignalStrong([mkRecord('inconclusive'), mkRecord('inconclusive')])).toBe(
      false,
    )
  })
  it('全 improved → signal 强', () => {
    expect(
      improvementSignalStrong([mkRecord('improved'), mkRecord('improved'), mkRecord('improved')]),
    ).toBe(true)
  })
})

describe('台账 append/read', () => {
  it('append → read 往返一致', () => {
    const rec = mkRecord('improved')
    appendImprovement(rec)
    const all = readImprovements()
    expect(all).toHaveLength(1)
    expect(all[0]!.id).toBe(rec.id)
    expect(all[0]!.verdict).toBe('improved')
  })
  it('append-only：追加后旧记录不变', () => {
    const r1 = mkRecord('improved')
    appendImprovement(r1)
    appendImprovement(mkRecord('regressed'))
    const all = readImprovements()
    expect(all).toHaveLength(2)
    expect(all[0]!.id).toBe(r1.id)
  })
})

describe('pending 闸', () => {
  it('set → get 往返', () => {
    setPendingVerdict('regressed')
    expect(getPendingVerdict()).toBe('regressed')
  })
  it('shouldBlockApproval 只拦 regressed', () => {
    expect(shouldBlockApproval('regressed')).toBe(true)
    expect(shouldBlockApproval('improved')).toBe(false)
    expect(shouldBlockApproval('inconclusive')).toBe(false)
  })

  it('set 带区间支持计数 → getPendingMeasurement 原样读回', () => {
    setPendingVerdict('improved', { fixedSeparated: 3, brokenSeparated: 1 })
    expect(getPendingMeasurement()).toEqual({
      verdict: 'improved',
      fixedSeparated: 3,
      brokenSeparated: 1,
    })
    // 旧读侧不破：getPendingVerdict 仍只回 verdict。
    expect(getPendingVerdict()).toBe('improved')
  })

  it('set 带成本-收益读数 → get 原样读回（批准时的人类读面）', () => {
    setPendingVerdict('improved', {
      deltaMean: 12.5,
      noise: 4,
      tokenBefore: 120,
      tokenAfter: 240,
    })
    expect(getPendingMeasurement()).toEqual({
      verdict: 'improved',
      deltaMean: 12.5,
      noise: 4,
      tokenBefore: 120,
      tokenAfter: 240,
    })
  })

  it('set 带 skillName 与两臂构成 → get 原样读回', () => {
    const composition = { passed: 1, wrong: 2, truncated: 3, uncertain: 0, seen: 3 }
    setPendingVerdict('improved', {
      skillName: 'tdd',
      baselineComposition: composition,
      postComposition: composition,
    })
    expect(getPendingMeasurement()).toEqual({
      verdict: 'improved',
      skillName: 'tdd',
      baselineComposition: composition,
      postComposition: composition,
    })
  })

  it('成本-收益行：收益高于噪声带只报读数，不加警告', () => {
    expect(
      formatPendingCostBenefit({
        verdict: 'improved',
        deltaMean: 12.5,
        noise: 4,
        tokenBefore: 120,
        tokenAfter: 240,
      }),
    ).toBe('💰 成本-收益: +12.5 分 / 验证 token 360 · 29 token/分')
  })

  it('成本-收益行：收益落在噪声带内 → warn 级（仍不拦合并）', () => {
    const line = formatPendingCostBenefit({
      verdict: 'inconclusive',
      deltaMean: 3,
      noise: 5,
      tokenBefore: 100,
      tokenAfter: 200,
    })
    expect(line).toContain('⚠️')
    expect(line).toContain('噪声带')
  })

  it('成本-收益行：没换来正收益时明说', () => {
    const line = formatPendingCostBenefit({
      verdict: 'inconclusive',
      deltaMean: 0,
      noise: 5,
      tokenBefore: 100,
      tokenAfter: 200,
    })
    expect(line).toContain('未换来可测收益')
  })

  it('成本-收益行：读数缺席 → null（未测 ≠ 免费）', () => {
    expect(formatPendingCostBenefit({ verdict: 'improved' })).toBeNull()
    expect(formatPendingCostBenefit(null)).toBeNull()
  })

  it('算力归因：改动臂多烧 token → 明说多出的算力不算 harness 收益', () => {
    expect(
      formatPendingComputeAttribution({
        verdict: 'improved',
        tokenBefore: 10000,
        tokenAfter: 12000,
      }),
    ).toBe(
      '🔬 算力归因: 改动臂 12,000 vs 基线 10,000 tokens（+20.0%）；按生成 token 计，多出的算力不算 harness 收益',
    )
  })

  it('算力归因：改动臂不增反降 → 收益不能用更多算力解释', () => {
    const line = formatPendingComputeAttribution({
      verdict: 'improved',
      tokenBefore: 10000,
      tokenAfter: 9800,
    })
    expect(line).toContain('-2.0%')
    expect(line).toContain('不能用更多算力解释')
  })

  it('算力归因：两臂相同 → 明说算力相同', () => {
    const line = formatPendingComputeAttribution({
      verdict: 'improved',
      tokenBefore: 10000,
      tokenAfter: 10000,
    })
    expect(line).toContain('0.0%')
    expect(line).toContain('两臂算力相同')
  })

  it('算力归因：读数缺席 → 明说未测，不把 0 当默认', () => {
    const expected = '🔬 算力归因: 未测（provider 未报 usage）——不是 0'
    expect(formatPendingComputeAttribution({ verdict: 'improved' })).toBe(expected)
    expect(formatPendingComputeAttribution(null)).toBe(expected)
  })

  it('算力归因：基线 token 为 0 → 不除零，明说无法计算比例', () => {
    const line = formatPendingComputeAttribution({
      verdict: 'improved',
      tokenBefore: 0,
      tokenAfter: 500,
    })
    expect(line).toContain('无法计算比例')
    expect(line).not.toContain('NaN')
    expect(line).not.toContain('Infinity')
  })

  it('选择集复用：给出已测次数、池大小与 sealed 不足', () => {
    const line = formatPendingSelectionReuse(
      { verdict: 'improved', skillName: 'tdd' },
      { measurements: 4, poolSize: 5, sealedCount: 1 },
    )
    expect(line).toContain('skill「tdd」')
    expect(line).toContain('gate 池（5 题）')
    expect(line).toContain('已用于 4 次测量')
    expect(line).toContain('Winner')
    expect(line).toContain('sealed 仅 1 题')
  })

  it('选择集复用：没有 skillName / 没测过 / 池为空 → 不打（缺席不是 0 次复用）', () => {
    expect(
      formatPendingSelectionReuse(
        { verdict: 'improved' },
        { measurements: 4, poolSize: 5, sealedCount: 1 },
      ),
    ).toBeNull()
    expect(
      formatPendingSelectionReuse(
        { verdict: 'improved', skillName: 'tdd' },
        { measurements: 0, poolSize: 5, sealedCount: 1 },
      ),
    ).toBeNull()
    expect(
      formatPendingSelectionReuse(
        { verdict: 'improved', skillName: 'tdd' },
        { measurements: 4, poolSize: 0, sealedCount: 0 },
      ),
    ).toBeNull()
  })

  it('失败构成：批准回执复述两臂构成与过程失败提示', () => {
    const line = formatPendingComposition({
      verdict: 'improved',
      baselineComposition: { passed: 1, wrong: 2, truncated: 3, uncertain: 0, seen: 3 },
      postComposition: { passed: 1, wrong: 2, truncated: 3, uncertain: 0, seen: 3 },
    })
    expect(line).toContain('🧩 构成:')
    expect(line).toContain('截断未减少')
  })

  it('失败路由：model-bound 追加一行（report-only）', () => {
    const line = formatPendingComposition({
      verdict: 'improved',
      baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
    })
    expect(line).toContain('📍 路由: model-bound')
  })

  it('失败路由：churn（逐题修好/弄坏）不标 model-bound', () => {
    const line = formatPendingComposition({
      verdict: 'inconclusive',
      baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      brokenSeparated: 1,
    })
    expect(line ?? '').not.toContain('📍 路由')
  })

  it('失败路由：空模型闸失败的测量经 manifest 读回后仍不标 model-bound（生产路径）', () => {
    setPendingVerdict('inconclusive', {
      baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      nullModelGate: 'failed',
    })
    expect(formatPendingComposition(getPendingMeasurement()) ?? '').not.toContain('model-bound')
  })

  it('失败构成：缺席时整行不打（旧 manifest 不伪造构成）', () => {
    expect(formatPendingComposition({ verdict: 'improved' })).toBeNull()
    expect(formatPendingComposition(null)).toBeNull()
  })

  it('方向性闸：弄坏的题多于修好的题即拦，即使 verdict 不是 regressed', () => {
    expect(
      shouldBlockApproval({ verdict: 'improved', fixedSeparated: 1, brokenSeparated: 2 }),
    ).toBe(true)
    expect(
      shouldBlockApproval({ verdict: 'inconclusive', fixedSeparated: 0, brokenSeparated: 1 }),
    ).toBe(true)
  })

  it('方向性闸不拦「修好 ≥ 弄坏」—— 相等是净零，不是倒退', () => {
    expect(
      shouldBlockApproval({ verdict: 'improved', fixedSeparated: 2, brokenSeparated: 2 }),
    ).toBe(false)
    expect(
      shouldBlockApproval({ verdict: 'inconclusive', fixedSeparated: 3, brokenSeparated: 1 }),
    ).toBe(false)
  })

  it('没有逐题读数（计数键缺席）不拦 —— 未测量 ≠ 零', () => {
    expect(shouldBlockApproval({ verdict: 'improved' })).toBe(false)
    expect(shouldBlockApproval({ verdict: 'improved', brokenSeparated: 0 })).toBe(false)
  })

  it('regressed 仍拦，计数再好看也不改变这条', () => {
    expect(
      shouldBlockApproval({ verdict: 'regressed', fixedSeparated: 9, brokenSeparated: 0 }),
    ).toBe(true)
  })

  it('旧 manifest（无计数键）读回时计数缺席，不伪造 0', () => {
    const dir = join(homedir(), '.mipham', 'crsi')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'pending-verdict.json'),
      JSON.stringify({ verdict: 'improved' }),
      'utf-8',
    )
    expect(getPendingMeasurement()).toEqual({ verdict: 'improved' })
  })

  it('manifest 坏内容 → getPendingMeasurement 返回 null 不抛', () => {
    const dir = join(homedir(), '.mipham', 'crsi')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'pending-verdict.json'), '{broken', 'utf-8')
    expect(getPendingMeasurement()).toBeNull()
  })
})

describe('④ 原子激活 — 台账原子写', () => {
  it('撕裂/坏行被 readImprovements 跳过，不抛', () => {
    const dir = join(homedir(), '.mipham', 'crsi')
    mkdirSync(dir, { recursive: true })
    const good = mkRecord('improved')
    writeFileSync(
      join(dir, 'improvements.jsonl'),
      JSON.stringify(good) + '\n{"torn": tru\n',
      'utf-8',
    )
    const all = readImprovements()
    expect(all).toHaveLength(1)
    expect(all[0]!.id).toBe(good.id)
  })

  it('append 走 temp+rename，无 .tmp 残留', () => {
    appendImprovement(mkRecord('improved'))
    expect(existsSync(join(homedir(), '.mipham', 'crsi', 'improvements.jsonl.tmp'))).toBe(false)
  })

  it('append 后账本自愈：坏行被重写剔除', () => {
    const dir = join(homedir(), '.mipham', 'crsi')
    mkdirSync(dir, { recursive: true })
    const good = mkRecord('improved')
    writeFileSync(join(dir, 'improvements.jsonl'), JSON.stringify(good) + '\n{bad\n', 'utf-8')
    appendImprovement(mkRecord('regressed'))
    const all = readImprovements()
    expect(all).toHaveLength(2)
    expect(all.every((r) => r.id && r.verdict)).toBe(true)
  })
})

describe('④ 原子激活 — pending 指针 manifest', () => {
  it('set 写入 manifest 文件，get 从文件读回', () => {
    setPendingVerdict('regressed')
    expect(existsSync(join(homedir(), '.mipham', 'crsi', 'pending-verdict.json'))).toBe(true)
    expect(getPendingVerdict()).toBe('regressed')
  })

  it('set(null) 原子清除 manifest', () => {
    setPendingVerdict('regressed')
    setPendingVerdict(null)
    expect(existsSync(join(homedir(), '.mipham', 'crsi', 'pending-verdict.json'))).toBe(false)
    expect(getPendingVerdict()).toBeNull()
  })

  it('manifest 坏内容 → get 返回 null 不抛', () => {
    const dir = join(homedir(), '.mipham', 'crsi')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'pending-verdict.json'), '{broken', 'utf-8')
    expect(getPendingVerdict()).toBeNull()
  })
})

function mkRecord(verdict: ImprovementRecord['verdict']): ImprovementRecord {
  return {
    id: Math.random().toString(36).slice(2),
    timestamp: new Date().toISOString(),
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [0, 0, 0],
    postScores: [100, 100, 100],
    deltaMean: 100,
    noise: 0,
    minEffect: 20,
    verdict,
  }
}

describe('空模型闸：空程序能过的题，不能算作模型的改进', () => {
  const base = { skillName: 'safe-coding', baselineScores: [0, 0, 0], postScores: [100, 100, 100] }

  it('claimed improved + 空模型有通过 → 降级为 inconclusive，并留读数', () => {
    const r = buildImprovementReport({ ...base, nullModelPassed: 1, nullModelTotal: 1 }, [
      'apps/cli/skills/standard/safe-coding.SKILL.md',
    ])
    expect(r.verdict).toBe('inconclusive')
    expect(r.nullModelPassed).toBe(1)
    expect(r.nullModelTotal).toBe(1)
    expect(r.nullModelGate).toBe('failed')
  })

  it('空模型 0 通过 → improved 保留，闸记为 passed', () => {
    const r = buildImprovementReport({ ...base, nullModelPassed: 0, nullModelTotal: 1 }, [
      'apps/cli/skills/standard/safe-coding.SKILL.md',
    ])
    expect(r.verdict).toBe('improved')
    expect(r.nullModelGate).toBe('passed')
  })

  it('regressed 不被空模型闸洗白 —— 闸只拦「假赢」，不改写真输', () => {
    const r = buildImprovementReport(
      {
        skillName: 's',
        baselineScores: [100, 100, 100],
        postScores: [0, 0, 0],
        nullModelPassed: 1,
        nullModelTotal: 1,
      },
      ['f.md'],
    )
    expect(r.verdict).toBe('regressed')
    expect(r.nullModelGate).toBe('failed')
  })

  it('样本未带空模型读数 → 报告里三个键都不出现（旧记录兼容）', () => {
    const r = buildImprovementReport(base, ['f.md'])
    expect('nullModelPassed' in r).toBe(false)
    expect('nullModelTotal' in r).toBe(false)
    expect('nullModelGate' in r).toBe(false)
  })
})

describe('formatNullModelLine', () => {
  it('闸失败时点明「空程序也能过」的题数', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [0, 0, 0],
        postScores: [100, 100, 100],
        nullModelPassed: 2,
        nullModelTotal: 3,
      },
      ['f.md'],
    )
    const line = formatNullModelLine(r)
    expect(line).toContain('空模型')
    expect(line).toContain('2/3')
  })

  it('闸通过时不出声（不占一行）', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [0, 0, 0],
        postScores: [100, 100, 100],
        nullModelPassed: 0,
        nullModelTotal: 1,
      },
      ['f.md'],
    )
    expect(formatNullModelLine(r)).toBeNull()
  })
})

describe('SIM：问题分组与理由（只记录，不进判定）', () => {
  const base = { skillName: 'safe-coding', baselineScores: [50, 50], postScores: [70, 70] }

  it('context 两键原样进报告；判定不受影响', () => {
    const plain = buildImprovementReport(base, ['f.md'])
    const tagged = buildImprovementReport(base, ['f.md'], undefined, {
      problemKey: normalizeProblemKey('  Tool  Timeout  '),
      rationale: 'tool timeout 反复出现',
    })
    expect(tagged.problemKey).toBe('tool timeout')
    expect(tagged.rationale).toBe('tool timeout 反复出现')
    expect(tagged.verdict).toBe(plain.verdict)
    expect(tagged.deltaMean).toBe(plain.deltaMean)
  })

  it('缺席 → 键不出现（旧记录形态不变）', () => {
    const r = buildImprovementReport(base, ['f.md'])
    expect('problemKey' in r).toBe(false)
    expect('rationale' in r).toBe(false)
  })

  it('两键各自独立：只有理由也能写', () => {
    const r = buildImprovementReport(base, ['f.md'], undefined, { rationale: 'why' })
    expect(r.rationale).toBe('why')
    expect('problemKey' in r).toBe(false)
  })

  it('按问题聚合：无键记录不进组，但仍留在总台账', () => {
    const rec = (
      problemKey: string | undefined,
      verdict: 'improved' | 'regressed' | 'inconclusive',
      deltaMean: number,
    ): ImprovementRecord => ({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [deltaMean],
      deltaMean,
      noise: 0,
      minEffect: 20,
      verdict,
      ...(problemKey ? { problemKey } : {}),
    })
    const records = [
      rec('a', 'improved', 30),
      rec('a', 'regressed', -25),
      rec('b', 'improved', 40),
      rec(undefined, 'improved', 50),
    ]
    const groups = groupImprovementsByProblem(records)
    expect(groups.map((g) => [g.key, g.total, g.improved])).toEqual([
      ['a', 2, 1],
      ['b', 1, 1],
    ])
    expect(groups[0]!.meanDelta).toBe(2.5)
  })
})

describe('RSI Tax：测量 token（只记录，不进闸）', () => {
  const base = { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] }

  it('两个数组同生同灭地进报告', () => {
    const r = buildImprovementReport(
      { ...base, baselineTokens: [100, 120], postTokens: [200, 240] },
      ['f.md'],
    )
    expect(r.baselineTokens).toEqual([100, 120])
    expect(r.postTokens).toEqual([200, 240])
    expect(formatRsiTaxLine(r)).toBe('💸 验证 token（RSI Tax）: 前 220 → 后 440（合计 660）')
  })

  it('缺席 → 键不出现、展示行 null（不打 0 或 NaN）', () => {
    const r = buildImprovementReport(base, ['f.md'])
    expect('baselineTokens' in r).toBe(false)
    expect(formatRsiTaxLine(r)).toBeNull()
  })

  it('汇总只统计带 token 的记录，均值四舍五入', () => {
    const mk = (b?: number[], p?: number[]): ImprovementRecord => ({
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [0],
      deltaMean: 0,
      noise: 0,
      minEffect: 20,
      verdict: 'inconclusive',
      ...(b && p ? { baselineTokens: b, postTokens: p } : {}),
    })
    const s = measurementTaxSummary([mk([100], [50]), mk([10], [10]), mk()])
    expect(s.records).toBe(2)
    expect(s.totalTokens).toBe(170)
    expect(s.meanTokens).toBe(85)
  })
})

describe('每次 improved 的验证 token（成本记到结果上）', () => {
  const mk = (
    verdict: ImprovementRecord['verdict'],
    tokens?: [number[], number[]],
  ): ImprovementRecord => ({
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [0],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict,
    ...(tokens ? { baselineTokens: tokens[0], postTokens: tokens[1] } : {}),
  })

  it('分母只算带 token 的 improved；未报 token 的 improved 单独计数', () => {
    const s = measurementTaxSummary([
      mk('improved', [[100], [50]]),
      mk('improved', [[40], [10]]),
      mk('inconclusive', [[10], [10]]),
      mk('improved'),
    ])
    expect(s.records).toBe(3)
    expect(s.totalTokens).toBe(220)
    expect(s.improved).toBe(2)
    expect(s.improvedWithoutTokens).toBe(1)
    expect(s.tokensPerImproved).toBe(110)
    expect(formatTaxPerImproved(s)).toBe(
      '每次 improved 的验证 token: 110（合计 220 ÷ 2 次带 token 的 improved；另有 1 次 improved 未报 token，未计入；只计测量两臂，不含 propose/modify 的生成调用）',
    )
  })

  it('0 次 improved ⇒ 不算比值，明说未测得而不是便宜', () => {
    const s = measurementTaxSummary([mk('inconclusive', [[10], [10]])])
    expect(s.tokensPerImproved).toBeNull()
    expect(formatTaxPerImproved(s)).toBe(
      '每次 improved 的验证 token: 暂无（0 次 improved —— 未测得 ≠ 便宜）',
    )
  })

  it('只有未报 token 的 improved ⇒ 未测得，不拿 0 当分母', () => {
    const s = measurementTaxSummary([mk('improved')])
    expect(s.records).toBe(0)
    expect(s.tokensPerImproved).toBeNull()
    expect(formatTaxPerImproved(s)).toBe(
      '每次 improved 的验证 token: 未测得（1 次 improved 未报 token）',
    )
  })

  it('连记录都没有 ⇒ 不打这一行（整段由「暂无带 token 量的记录」负责）', () => {
    expect(formatTaxPerImproved(measurementTaxSummary([]))).toBeNull()
  })
})

describe('命令面：两条渲染路径都接了空模型闸', () => {
  it('commands.ts 至少两处调用（手工路径 + prose 路径）', () => {
    // 只接一条就是本仓库记过的「局部正确全局遗漏」：另一条路径照旧把降级判定
    // 当普通结果展示，用户看不到它为什么变 inconclusive。
    const src = readFileSync(
      join(import.meta.dirname, '..', '..', 'src', 'ui', 'commands.ts'),
      'utf8',
    )
    const hits = src.match(/formatNullModelLine\(report\)/g) ?? []
    expect(hits.length).toBeGreaterThanOrEqual(2)
  })
})

describe('SIM 读侧：renderSimBlock（注入给提议者）', () => {
  const rec = (
    problemKey: string | undefined,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    deltaMean: number,
    timestamp: string,
    extra: { rationale?: string; predictedDelta?: number; predictionHit?: boolean } = {},
  ): ImprovementRecord => ({
    id: randomUUID(),
    timestamp,
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [deltaMean],
    deltaMean,
    noise: 0,
    minEffect: 20,
    verdict,
    ...(problemKey ? { problemKey } : {}),
    ...extra,
  })

  it('空台账 → 空串（不注入只有标题的空块）', () => {
    expect(renderSimBlock([])).toBe('')
  })

  it('只有无问题键的旧记录 → 空串（分组是视图，但没有组可写）', () => {
    expect(renderSimBlock([rec(undefined, 'improved', 30, '2026-11-20T00:00:00Z')])).toBe('')
  })

  it('按问题分组：组按最近尝试倒序，组内最近在前，含理由/预测/实测/结论', () => {
    const block = renderSimBlock([
      rec('完成门', 'regressed', -8, '2026-11-19T00:00:00Z', { rationale: '再加一层完成检查' }),
      rec('解析器', 'improved', 30, '2026-11-18T00:00:00Z', { rationale: '旧' }),
      rec('完成门', 'improved', 12.5, '2026-11-20T00:00:00Z', {
        rationale: '完成前须验执行证据',
        predictedDelta: 20,
        predictionHit: true,
      }),
    ])
    const lines = block.split('\n')
    expect(lines[0]).toBe('## SIM（Self-Improvement Memory）')
    expect(lines[2]).toBe('- 完成门（2 次，1 improved）')
    expect(lines[3]).toBe(
      '  - [improved] 2026-11-20 · 理由: 完成前须验执行证据 · 预测 20 → 实测 +12.5（命中）',
    )
    expect(lines[4]).toBe('  - [regressed] 2026-11-19 · 理由: 再加一层完成检查 · 实测 -8.0')
    expect(lines[5]).toBe('- 解析器（1 次，1 improved）')
    expect(lines[6]).toBe('  - [improved] 2026-11-18 · 理由: 旧 · 实测 +30.0')
  })

  it('预测未命中照实打印（预测与实测并列，不掩盖）', () => {
    const block = renderSimBlock([
      rec('x', 'inconclusive', 2, '2026-11-20T00:00:00Z', {
        predictedDelta: 20,
        predictionHit: false,
      }),
    ])
    expect(block).toContain('预测 20 → 实测 +2.0（未命中）')
  })

  it('超出组上限 → 显式写「另有 K 组未注入」', () => {
    const records = Array.from({ length: 11 }, (_, i) =>
      rec(`p${i}`, 'improved', 30, `2026-11-${String(i + 10).padStart(2, '0')}T00:00:00Z`),
    )
    const block = renderSimBlock(records)
    expect(block).toContain(`… 另有 3 组未注入（共 11 组）`)
  })

  it('超出次数上限 → 显式写「该组另有 K 次更早尝试未列出」', () => {
    const records = Array.from({ length: 5 }, (_, i) =>
      rec('same', 'improved', 30, `2026-11-${String(i + 10).padStart(2, '0')}T00:00:00Z`),
    )
    const block = renderSimBlock(records)
    expect(block).toContain('… 该组另有 2 次尝试未列出')
    // 最近的在前：5 号（11-14）必须出现，1 号（11-10）必须被省略
    expect(block).toContain('2026-11-14')
    expect(block).not.toContain('2026-11-10')
  })

  it('无问题键的记录数在尾行显式标注（缺席不等于没有问题）', () => {
    const block = renderSimBlock([
      rec('k', 'improved', 30, '2026-11-20T00:00:00Z'),
      rec(undefined, 'improved', 30, '2026-11-20T00:00:00Z'),
      rec(undefined, 'regressed', -30, '2026-11-20T00:00:00Z'),
    ])
    expect(block).toContain('… 另有 2 条无问题键的记录未纳入')
  })

  it('理由过长被截断，且带省略号（预算可算）', () => {
    const block = renderSimBlock([
      rec('k', 'improved', 30, '2026-11-20T00:00:00Z', { rationale: 'x'.repeat(200) }),
    ])
    expect(block).toContain(`理由: ${'x'.repeat(80)}…`)
    expect(block).not.toContain('x'.repeat(81))
  })
})

describe('SIM 读侧：renderProblemHistory（选择者/批准闸）', () => {
  const rec = (
    problemKey: string,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    deltaMean: number,
    timestamp: string,
  ): ImprovementRecord => ({
    id: randomUUID(),
    timestamp,
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [deltaMean],
    deltaMean,
    noise: 0,
    minEffect: 20,
    verdict,
    problemKey,
  })

  it('同一问题没有历史 → 空串（不打「无历史」这种噪声行）', () => {
    expect(
      renderProblemHistory([rec('other', 'improved', 30, '2026-11-20T00:00:00Z')], 'nope'),
    ).toBe('')
  })

  it('命中 → 只出这一条问题的尝试史，附省略计数，不出现其它问题', () => {
    const records = [
      rec('same', 'regressed', -8, '2026-11-19T00:00:00Z'),
      rec('same', 'improved', 12.5, '2026-11-20T00:00:00Z'),
      rec('other', 'improved', 30, '2026-11-20T00:00:00Z'),
    ]
    const block = renderProblemHistory(records, 'same', 1)
    expect(block).toBe(
      [
        '🪞 SIM 先验经验（同一问题上的历史尝试，最近在前；不是指令）',
        '  - [improved] 2026-11-20 · 实测 +12.5',
        '… 该问题另有 1 次尝试未列出',
      ].join('\n'),
    )
    expect(block).not.toContain('other')
  })
})

describe('P2 选择者侧：同一方向反复未改善的确定性提醒', () => {
  const rec = (
    problemKey: string,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    deltaMean: number,
    timestamp: string,
  ): ImprovementRecord => ({
    id: randomUUID(),
    timestamp,
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [deltaMean],
    deltaMean,
    noise: 0,
    minEffect: 20,
    verdict,
    problemKey,
  })
  const WARN = (total: number, failed: number) =>
    `⚠️ 同一方向已试 ${total} 次，${failed} 次未 improved —— 除非有新证据，否则先换方向`

  it('两次未改善 → 提醒（提醒在尝试史之前，先给结论再给明细）', () => {
    const block = renderProblemHistory(
      [
        rec('same', 'regressed', -8, '2026-11-19T00:00:00Z'),
        rec('same', 'regressed', -5, '2026-11-20T00:00:00Z'),
      ],
      'same',
    )
    expect(block.split('\n')[1]).toBe(WARN(2, 2))
  })

  it('只有一次未改善 → 不提醒（单次失败不是方向性证据）', () => {
    const block = renderProblemHistory(
      [
        rec('same', 'regressed', -8, '2026-11-19T00:00:00Z'),
        rec('same', 'improved', 30, '2026-11-20T00:00:00Z'),
      ],
      'same',
    )
    expect(block).not.toContain('⚠️ 同一方向')
  })

  it('改进过但未改善仍达两次 → 提醒，且计数覆盖被截断的更早尝试', () => {
    const block = renderProblemHistory(
      [
        rec('same', 'regressed', -8, '2026-11-17T00:00:00Z'),
        rec('same', 'regressed', -5, '2026-11-18T00:00:00Z'),
        rec('same', 'improved', 30, '2026-11-19T00:00:00Z'),
        rec('same', 'inconclusive', 2, '2026-11-20T00:00:00Z'),
      ],
      'same',
      1,
    )
    expect(block).toContain(WARN(4, 3))
  })

  it('inconclusive 不计为改善（未判定 ≠ 有证据）', () => {
    const block = renderProblemHistory(
      [
        rec('same', 'inconclusive', 2, '2026-11-19T00:00:00Z'),
        rec('same', 'inconclusive', 3, '2026-11-20T00:00:00Z'),
      ],
      'same',
    )
    expect(block).toContain(WARN(2, 2))
  })
})

describe('P3 出处：实测用的真实模型 id（只记录、不进判定）', () => {
  const base = { skillName: 's', baselineScores: [50, 50], postScores: [70, 70] }

  it('给了就记（真实 id，不是档位标签）', () => {
    const r = buildImprovementReport(base, ['f.md'], undefined, { model: 'deepseek-flash' })
    expect(r.model).toBe('deepseek-flash')
  })

  it('不知道就不写（缺席，不是空串）—— 且与其它键各自独立', () => {
    const r = buildImprovementReport(base, ['f.md'], undefined, { rationale: 'why' })
    expect('model' in r).toBe(false)
  })

  it('渲染进尝试史：紧贴日期（表明「这条读数是在哪个模型上量的」）', () => {
    const record: ImprovementRecord = {
      id: 'r-1',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [12.5],
      deltaMean: 12.5,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      rationale: 'why',
      model: 'deepseek-flash',
    }
    const block = renderProblemHistory([record], 'k')
    expect(block.split('\n')[1]).toBe(
      '  - [improved] 2026-11-20 · 模型 deepseek-flash · 理由: why · 实测 +12.5',
    )
  })

  it('没有模型时这一节不出现（不留空壳）', () => {
    const block = renderProblemHistory(
      [
        {
          id: 'r-2',
          timestamp: '2026-11-20T00:00:00Z',
          skillName: 's',
          changeSet: ['f.md'],
          causal: true,
          baselineScores: [0],
          postScores: [12.5],
          deltaMean: 12.5,
          noise: 0,
          minEffect: 20,
          verdict: 'improved',
          problemKey: 'k',
        },
      ],
      'k',
    )
    expect(block).not.toContain('模型')
  })
})

describe('规则 8 读侧：同设置证据加权、双异降权（纯算术）', () => {
  const rec = (
    id: string,
    model: string | undefined,
    skillName: string,
    timestamp: string,
    problemKey = 'k',
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName,
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey,
    ...(model ? { model } : {}),
  })

  const SETTING = { model: 'deepseek-flash', skill: 'research' }

  it('同设置排在异设置之前（即使异设置更新）', () => {
    const block = renderProblemHistory(
      [
        rec('a', 'deepseek-flash', 'research', '2026-11-10T00:00:00Z'),
        rec('b', 'other-model', 'research', '2026-11-20T00:00:00Z'),
      ],
      'k',
      3,
      SETTING,
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-11-10') // 同设置在前
    expect(lines[2]).toContain('2026-11-20')
    expect(lines[2]).toContain('⚠️ 异设置：模型')
  })

  it('模型与电池都变 ⇒ 两个轴都点出来，排最后', () => {
    const block = renderProblemHistory(
      [
        rec('a', 'other', 'elsewhere', '2026-11-20T00:00:00Z'),
        rec('b', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z'),
      ],
      'k',
      3,
      SETTING,
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-11-01')
    expect(lines[2]).toContain('⚠️ 异设置：模型+skill')
  })

  it('旧记录没有模型 ⇒ 不当作「不同」（缺席 ≠ 不匹配）：按最近排，且不打标记', () => {
    // 判据的选择：**降权需要证据**。旧记录缺 model 是「我们的出处没记」，不是
    // 「它在别的模型上量的」—— 按「不同」处理会把自家缺字段的账算在证据头上。
    const block = renderProblemHistory(
      [
        rec('a', undefined, 'research', '2026-11-05T00:00:00Z'),
        rec('b', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z'),
      ],
      'k',
      3,
      SETTING,
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-11-05')
    expect(lines[2]).toContain('2026-11-01')
    expect(block).not.toContain('异设置')
  })

  it('不给 setting ⇒ 与从前一致：纯最近在前、无标记', () => {
    const block = renderProblemHistory(
      [rec('a', 'x', 's', '2026-11-10T00:00:00Z'), rec('b', 'y', 's', '2026-11-20T00:00:00Z')],
      'k',
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-11-20')
    expect(block).not.toContain('异设置')
  })

  it('次数上限优先保留同设置的，省略计数用中性措辞（省略的不一定更早）', () => {
    const block = renderProblemHistory(
      [
        rec('a', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z'),
        rec('b', 'other', 'research', '2026-11-20T00:00:00Z'),
      ],
      'k',
      1,
      SETTING,
    )
    expect(block).toContain('2026-11-01')
    expect(block).not.toContain('2026-11-20')
    expect(block).toContain('… 该问题另有 1 次尝试未列出')
  })

  it('renderSimBlock 的组内次序同样按设置加权，并说明排序口径', () => {
    const block = renderSimBlock(
      [
        rec('a', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z'),
        rec('b', 'other', 'research', '2026-11-20T00:00:00Z'),
      ],
      undefined,
      SETTING,
    )
    expect(block).toContain('同设置优先')
    const lines = block.split('\n')
    expect(lines[2]).toContain('2 次，2 improved') // 组头
    expect(lines[3]).toContain('2026-11-01') // 同设置在前
    expect(lines[4]).toContain('⚠️ 异设置：模型')
  })
})

describe('P4 任务级预测：预测修好哪些题 / 实际修好哪些 / 漏了哪些', () => {
  const base = {
    skillName: 's',
    baselineScores: [50, 50],
    postScores: [70, 70],
    fixedTasks: ['perf-a', 'perf-b'],
  }

  it('三键同生：有预测 + 有实测 ⇒ 预测/实际/漏判都进记录', () => {
    const r = buildImprovementReport(base, ['f.md'], undefined, {
      expectedFixes: ['perf-a', 'perf-c'],
    })
    expect(r.predictedFixes).toEqual(['perf-a', 'perf-c'])
    expect(r.fixedTasks).toEqual(['perf-a', 'perf-b'])
    expect(r.missedFixes).toEqual(['perf-c'])
  })

  it('只有实测（没预测）⇒ 只记 fixedTasks；漏判缺席（不可判，不是空数组）', () => {
    const r = buildImprovementReport(base, ['f.md'])
    expect(r.fixedTasks).toEqual(['perf-a', 'perf-b'])
    expect('predictedFixes' in r).toBe(false)
    expect('missedFixes' in r).toBe(false)
  })

  it('只有预测（旧样本没有逐题读数）⇒ 只记预测；漏判缺席', () => {
    const noFixed = { skillName: 's', baselineScores: [50], postScores: [70] }
    const r = buildImprovementReport(noFixed, ['f.md'], undefined, { expectedFixes: ['perf-a'] })
    expect(r.predictedFixes).toEqual(['perf-a'])
    expect('fixedTasks' in r).toBe(false)
    expect('missedFixes' in r).toBe(false)
  })

  it('预测空数组 ≠ 未预测：写 [] 且漏判为空', () => {
    const r = buildImprovementReport(base, ['f.md'], undefined, { expectedFixes: [] })
    expect(r.predictedFixes).toEqual([])
    expect(r.missedFixes).toEqual([])
  })

  it('渲染：预测与实际的配对（漏判点名，最多两个）', () => {
    const rec: ImprovementRecord = {
      id: 'r-1',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [10],
      deltaMean: 10,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      predictedFixes: ['perf-a', 'perf-c', 'perf-d'],
      fixedTasks: ['perf-a'],
      missedFixes: ['perf-c', 'perf-d'],
    }
    const line = renderProblemHistory([rec], 'k').split('\n')[1]!
    expect(line).toContain('预测修好 3 题 → 实际 1 题（漏 perf-c、perf-d）')
  })

  it('渲染：没有预测时只报修好几题（不点 id，省预算）', () => {
    const rec: ImprovementRecord = {
      id: 'r-2',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [10],
      deltaMean: 10,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      fixedTasks: ['perf-a', 'perf-b'],
    }
    const line = renderProblemHistory([rec], 'k').split('\n')[1]!
    expect(line).toContain('修好 2 题')
    expect(line).not.toContain('perf-a')
  })
})

describe('P4+ 区间：fixed 不是点断言，给两臂 Wilson 区间', () => {
  const ev = (
    id: string,
    basePass: number,
    baseSeen: number,
    postPass: number,
    postSeen: number,
  ) => ({ id, basePass, baseSeen, postPass, postSeen })
  const sample = (evidence: ReturnType<typeof ev>[], fixedTasks: string[]) => ({
    skillName: 's',
    baselineScores: [0],
    postScores: [100],
    fixedTasks,
    taskEvidence: evidence,
  })

  it('k=3 全翻转（0/3 → 3/3）**不**算区间分离 —— 区间仍然相交', () => {
    // Wilson：0/3 上界 ≈ 0.561，3/3 下界 ≈ 0.439 ⇒ 相交。这正是「k 小时不能下结论」的读数。
    const r = buildImprovementReport(sample([ev('perf-a', 0, 3, 3, 3)], ['perf-a']), ['f.md'])
    expect(r.fixedTasks).toEqual(['perf-a']) // 方向性仍算修好
    expect(r.fixedSeparated).toEqual([]) // 但区间不支持「分得开」
  })

  it('k=8 全翻转才算分离（0/8 上界 ≈ 0.487 < 8/8 下界 ≈ 0.513）', () => {
    const r = buildImprovementReport(sample([ev('perf-a', 0, 8, 8, 8)], ['perf-a']), ['f.md'])
    expect(r.fixedSeparated).toEqual(['perf-a'])
  })

  it('没有逐题计数 ⇒ 整键缺席（旧样本算不出区间，不是「零题分离」）', () => {
    const r = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [100], fixedTasks: ['perf-a'] },
      ['f.md'],
    )
    expect('fixedSeparated' in r).toBe(false)
  })

  it('渲染：配了预测时带上区间分离数', () => {
    const rec: ImprovementRecord = {
      id: 'r-1',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [10],
      deltaMean: 10,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      predictedFixes: ['perf-a'],
      fixedTasks: ['perf-a'],
      missedFixes: [],
      fixedSeparated: [],
    }
    const line = renderProblemHistory([rec], 'k').split('\n')[1]!
    expect(line).toContain('预测修好 1 题 → 实际 1 题（区间分离 0 题）')
  })

  it('渲染：没有预测时同样报区间分离数', () => {
    const rec: ImprovementRecord = {
      id: 'r-2',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [10],
      deltaMean: 10,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      fixedTasks: ['perf-a', 'perf-b'],
      fixedSeparated: ['perf-a'],
    }
    const line = renderProblemHistory([rec], 'k').split('\n')[1]!
    expect(line).toContain('修好 2 题（区间分离 1 题）')
  })

  it('渲染：旧记录没有区间字段 ⇒ 不出现「区间分离」', () => {
    const rec: ImprovementRecord = {
      id: 'r-3',
      timestamp: '2026-11-20T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [0],
      postScores: [10],
      deltaMean: 10,
      noise: 0,
      minEffect: 20,
      verdict: 'improved',
      problemKey: 'k',
      fixedTasks: ['perf-a'],
    }
    const line = renderProblemHistory([rec], 'k').split('\n')[1]!
    expect(line).toContain('修好 1 题')
    expect(line).not.toContain('区间分离')
  })
})

describe('fixedSummary —— /crsi stats 的逐题修复汇总', () => {
  const rec = (
    id: string,
    fixedTasks: string[] | undefined,
    fixedSeparated: string[] | undefined,
  ): ImprovementRecord => ({
    id,
    timestamp: '2026-11-20T00:00:00Z',
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
    ...(fixedSeparated !== undefined ? { fixedSeparated } : {}),
  })

  it('三个桶各自计数：有区间 / 有修复集无区间 / 连修复集都没有', () => {
    const s = fixedSummary([
      rec('a', ['x', 'y'], ['x']),
      rec('b', ['z'], []),
      rec('c', ['w'], undefined),
      rec('d', undefined, undefined),
    ])
    expect(s).toEqual({
      recordsWithFixed: 3,
      fixed: 4,
      recordsWithInterval: 2,
      separated: 1,
      noInterval: 1,
      noFixed: 1,
    })
  })

  it('空台账 ⇒ 全零（不是 null、不是 NaN）', () => {
    expect(fixedSummary([])).toEqual({
      recordsWithFixed: 0,
      fixed: 0,
      recordsWithInterval: 0,
      separated: 0,
      noInterval: 0,
      noFixed: 0,
    })
  })
})

describe('P1 逐题回归：brokenTasks / brokenSeparated（只记录、不进判定）', () => {
  const ev = (
    id: string,
    basePass: number,
    baseSeen: number,
    postPass: number,
    postSeen: number,
  ) => ({ id, basePass, baseSeen, postPass, postSeen })

  it('brokenTasks 原样进记录；与 fixedTasks 各自独立', () => {
    const r = buildImprovementReport(
      {
        skillName: 's',
        baselineScores: [100],
        postScores: [0],
        fixedTasks: [],
        brokenTasks: ['perf-a'],
      },
      ['f.md'],
    )
    expect(r.brokenTasks).toEqual(['perf-a'])
    expect(r.fixedTasks).toEqual([])
    expect(r.verdict).toBe('regressed') // 只记录不拦：verdict 仍是原来的确定性算术
  })

  it('brokenTasks 缺席 ⇒ 键不存在（旧样本不是「零回归」）', () => {
    const r = buildImprovementReport({ skillName: 's', baselineScores: [0], postScores: [100] }, [
      'f.md',
    ])
    expect('brokenTasks' in r).toBe(false)
    expect('brokenSeparated' in r).toBe(false)
  })

  it('k=3 全翻转（3/3 → 0/3）不算区间分离；k=8 才算', () => {
    const s3 = buildImprovementReport(
      {
        skillName: 's',
        baselineScores: [100],
        postScores: [0],
        brokenTasks: ['perf-a'],
        taskEvidence: [ev('perf-a', 3, 3, 0, 3)],
      },
      ['f.md'],
    )
    expect(s3.brokenSeparated).toEqual([])
    const s8 = buildImprovementReport(
      {
        skillName: 's',
        baselineScores: [100],
        postScores: [0],
        brokenTasks: ['perf-a'],
        taskEvidence: [ev('perf-a', 8, 8, 0, 8)],
      },
      ['f.md'],
    )
    expect(s8.brokenSeparated).toEqual(['perf-a'])
  })

  it('没有逐题计数 ⇒ brokenSeparated 缺席（算不出区间 ≠ 零题分离）', () => {
    const r = buildImprovementReport(
      { skillName: 's', baselineScores: [100], postScores: [0], brokenTasks: ['perf-a'] },
      ['f.md'],
    )
    expect('brokenSeparated' in r).toBe(false)
  })

  it('渲染：弄坏几题 + 区间分离数；旧记录不出现「弄坏」', () => {
    const base = {
      id: 'r-1',
      timestamp: '2026-12-12T00:00:00Z',
      skillName: 's',
      changeSet: ['f.md'],
      causal: true,
      baselineScores: [100],
      postScores: [0],
      deltaMean: -100,
      noise: 0,
      minEffect: 20,
      verdict: 'regressed' as const,
      problemKey: 'k',
    }
    const withBroken: ImprovementRecord = {
      ...base,
      brokenTasks: ['perf-a', 'perf-b'],
      brokenSeparated: ['perf-a'],
    }
    const line = renderProblemHistory([withBroken], 'k').split('\n')[1]!
    expect(line).toContain('弄坏 2 题（区间分离 1 题）')

    const old: ImprovementRecord = { ...base, fixedTasks: [] }
    const oldLine = renderProblemHistory([old], 'k').split('\n')[1]!
    expect(oldLine).not.toContain('弄坏')
  })
})

describe('brokenSummary —— /crsi stats 的逐题回归汇总', () => {
  const rec = (
    id: string,
    brokenTasks: string[] | undefined,
    brokenSeparated: string[] | undefined,
  ): ImprovementRecord => ({
    id,
    timestamp: '2026-11-20T00:00:00Z',
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(brokenTasks !== undefined ? { brokenTasks } : {}),
    ...(brokenSeparated !== undefined ? { brokenSeparated } : {}),
  })

  it('三个桶各自计数：有区间 / 有回归集无区间 / 连回归集都没有', () => {
    const s = brokenSummary([
      rec('a', ['x', 'y'], ['x']),
      rec('b', ['z'], []),
      rec('c', ['w'], undefined),
      rec('d', undefined, undefined),
    ])
    expect(s).toEqual({
      recordsWithBroken: 3,
      broken: 4,
      recordsWithInterval: 2,
      separated: 1,
      noInterval: 1,
      noBroken: 1,
    })
  })

  it('空台账 ⇒ 全零（不是 null、不是 NaN）', () => {
    expect(brokenSummary([])).toEqual({
      recordsWithBroken: 0,
      broken: 0,
      recordsWithInterval: 0,
      separated: 0,
      noInterval: 0,
      noBroken: 0,
    })
  })
})

describe('规则 8 组级排序：同设置证据的组整体靠前', () => {
  const rec = (
    id: string,
    model: string | undefined,
    skillName: string,
    timestamp: string,
    problemKey: string,
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName,
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey,
    ...(model ? { model } : {}),
  })
  const SETTING = { model: 'deepseek-flash', skill: 'research' }
  const groupHeaders = (block: string) => block.split('\n').filter((l) => l.startsWith('- '))

  it('同设置但更旧的组，排在新但异设置的组之前', () => {
    // 残留风险（如实记下）：这条次序意味着一个很久没动、但当时是同设置量出来的组，
    // 会压住一个正在复发、却在别的模型上量过的组。取「证据相关度优先」是有意的取舍 ——
    // 被挤掉的组数在块尾显式计数，不静默丢。
    const block = renderSimBlock(
      [
        rec('a', 'other', 'research', '2026-11-20T00:00:00Z', 'hot-problem'),
        rec('b', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z', 'old-problem'),
      ],
      undefined,
      SETTING,
    )
    const headers = groupHeaders(block)
    expect(headers[0]).toContain('old-problem')
    expect(headers[1]).toContain('hot-problem')
  })

  it('都给不出同设置证据时，组间按最近活动排（次序不变）', () => {
    const block = renderSimBlock(
      [
        rec('a', 'other', 'research', '2026-11-01T00:00:00Z', 'old'),
        rec('b', 'other', 'research', '2026-11-20T00:00:00Z', 'hot'),
      ],
      undefined,
      SETTING,
    )
    expect(groupHeaders(block)[0]).toContain('hot')
  })

  it('没有 setting ⇒ 纯按最近活动（与加组级排序之前逐字相同）', () => {
    const block = renderSimBlock(
      [
        rec('a', 'deepseek-flash', 'research', '2026-11-01T00:00:00Z', 'old'),
        rec('b', 'other', 'research', '2026-11-20T00:00:00Z', 'hot'),
      ],
      undefined,
      undefined,
    )
    expect(groupHeaders(block)[0]).toContain('hot')
  })
})

describe('失败构成与尝试记忆（A+B）', () => {
  const BASE = { skillName: 's', baselineScores: [0, 0, 0], postScores: [100, 100, 100] }

  const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
    id: 'r1',
    timestamp: '2026-12-11T00:00:00Z',
    skillName: 's',
    changeSet: ['f'],
    causal: true,
    baselineScores: [0],
    postScores: [100],
    deltaMean: 100,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey: 'p',
    ...over,
  })

  it('构成与摘要进记录；缺席保持缺席', () => {
    const baselineComposition = { passed: 0, wrong: 1, truncated: 1, uncertain: 0, seen: 1 }
    const postComposition = { passed: 1, wrong: 0, truncated: 1, uncertain: 0, seen: 1 }
    const withAll = buildImprovementReport(
      {
        ...BASE,
        baselineComposition,
        postComposition,
        baselineFailureDigest: 't: boom',
      },
      ['f'],
    )
    expect(withAll.baselineComposition).toEqual(baselineComposition)
    expect(withAll.postComposition).toEqual(postComposition)
    expect(withAll.baselineFailureDigest).toBe('t: boom')
    expect(withAll.postFailureDigest).toBeUndefined()

    const legacy = buildImprovementReport(BASE, ['f'])
    expect(legacy.baselineComposition).toBeUndefined()
    expect(legacy.postComposition).toBeUndefined()
  })

  it('构成展示与确定性提醒（截断未减少 / 减少）', () => {
    const same = buildImprovementReport(
      {
        ...BASE,
        baselineComposition: { passed: 0, wrong: 1, truncated: 1, uncertain: 0, seen: 1 },
        postComposition: { passed: 1, wrong: 0, truncated: 1, uncertain: 0, seen: 1 },
      },
      ['f'],
    )
    expect(formatCompositionLine(same)).toBe(
      '构成: 基线 通过 0 / 答错 1 / 截断 1 / 未测 0 → 改动后 通过 1 / 答错 0 / 截断 1 / 未测 0',
    )
    const judged = buildImprovementReport(
      {
        ...BASE,
        baselineComposition: {
          passed: 0,
          wrong: 1,
          truncated: 0,
          uncertain: 1,
          seen: 1,
          judgeErrors: 1,
          judgeTimeouts: 1,
        },
        postComposition: { passed: 1, wrong: 0, truncated: 0, uncertain: 0, seen: 1 },
      },
      ['f'],
    )
    expect(formatCompositionLine(judged)).toBe(
      '构成: 基线 通过 0 / 答错 1 / 截断 0 / 未测 1（判题故障 1 / 判题超时 1） → 改动后 通过 1 / 答错 0 / 截断 0 / 未测 0',
    )
    expect(formatCompositionHint(same)).toContain('截断未减少')

    const fewer = buildImprovementReport(
      {
        ...BASE,
        baselineComposition: { passed: 0, wrong: 2, truncated: 2, uncertain: 0, seen: 2 },
        postComposition: { passed: 2, wrong: 0, truncated: 0, uncertain: 0, seen: 2 },
      },
      ['f'],
    )
    expect(formatCompositionHint(fewer)).toContain('减少 2 次')
    expect(formatCompositionHint(buildImprovementReport(BASE, ['f']))).toBeNull()
  })

  it('决定台账：append / read / 同 id 后写覆盖先写', () => {
    appendDecision({
      id: 'r1',
      source: 'human',
      decision: 'rejected',
      reason: '方向不对',
      timestamp: '2026-12-11T00:00:00Z',
    })
    appendDecision({
      id: 'r1',
      source: 'human',
      decision: 'approved',
      outcome: 'merged',
      timestamp: '2026-12-12T00:00:00Z',
    })
    expect(readDecisions()).toHaveLength(2)
    expect(latestDecision('r1')?.decision).toBe('approved')
    expect(latestDecision('missing')).toBeUndefined()
  })

  it('SIM 渲染最近一次改动、决定与失败题', () => {
    const rec = record({
      attemptDiff: '--- a\n+++ b\n+new line',
      baselineFailureDigest: 't1: boom',
      postFailureDigest: 't2: still',
    })
    appendDecision({
      id: 'r1',
      source: 'human',
      decision: 'rejected',
      reason: '方向不对',
      timestamp: '2026-12-12T00:00:00Z',
    })
    const block = renderSimBlock([rec], undefined, undefined, readDecisions())
    expect(block).toContain('决定: 拒绝（方向不对）')
    expect(block).toContain('失败题: 基线 t1: boom → 改动后 t2: still')
    expect(block).toContain('改动摘要:')
    expect(block).toContain('+new line')
  })

  it('闸门拒绝没有记录时单独成段', () => {
    appendDecision({
      id: 'gate:abc',
      source: 'gate',
      decision: 'rejected',
      reason: 'blast radius 未声明',
      filePath: 'apps/cli/skills/x.SKILL.md',
      timestamp: '2026-12-12T00:00:00Z',
    })
    const block = renderSimBlock([record()], undefined, undefined, readDecisions())
    expect(block).toContain('最近闸门拒绝')
    expect(block).toContain('blast radius 未声明')
  })

  it('旧记录（无新字段）不出现新增段落', () => {
    const block = renderSimBlock([record()], undefined, undefined, [])
    expect(block).not.toContain('改动摘要:')
    expect(block).not.toContain('决定:')
    expect(block).not.toContain('失败题:')
    expect(block).not.toContain('最近闸门拒绝')
  })

  it('过长的 diff 在渲染侧显式截断', () => {
    const rec = record({ attemptDiff: 'x'.repeat(5000) })
    const block = renderSimBlock([rec], undefined, undefined, [])
    expect(block).toContain('diff 摘要已截断')
  })
})

describe('停滞检测（origin 轴）：同源连续零改进 → 指向未试过的机制族', () => {
  const mk = (
    n: number,
    origin: ImprovementRecord['origin'],
    verdict: ImprovementRecord['verdict'] = 'inconclusive',
  ): ImprovementRecord => ({
    ...mkRecord(verdict),
    id: `stall-${n}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
    origin,
  })

  it('window 内同源且零改进 → 指出未试过的机制族', () => {
    const records = [1, 2, 3, 4, 5].map((n) => mk(n, 'lessons'))
    expect(detectOriginStall([], records)).toEqual({
      origin: 'lessons',
      measured: 5,
      untried: ['rule', 'prose', 'crossover'],
    })
  })

  it('样本不足 window → null（不拿 3 次冒充停滞）', () => {
    expect(detectOriginStall([], [mk(1, 'lessons'), mk(2, 'lessons')])).toBeNull()
  })

  it('window 内混源 → null（不是停滞，是没聚焦）', () => {
    const records = [
      mk(1, 'lessons'),
      mk(2, 'lessons'),
      mk(3, 'rule'),
      mk(4, 'lessons'),
      mk(5, 'lessons'),
    ]
    expect(detectOriginStall([], records)).toBeNull()
  })

  it('window 内有 improved → null（还在产出）', () => {
    const records = [1, 2, 3, 4].map((n) => mk(n, 'lessons')).concat(mk(5, 'lessons', 'improved'))
    expect(detectOriginStall([], records)).toBeNull()
  })

  it('已试过的族不再建议；全试过 → null', () => {
    const records = [
      ...[1, 2, 3, 4, 5].map((n) => mk(n, 'lessons')),
      mk(6, 'rule'),
      mk(7, 'prose'),
      mk(8, 'crossover'),
    ]
    expect(detectOriginStall([], records)).toBeNull()
  })

  it('决定台账里的尝试也算「试过」（被拒的提案仍是一次尝试）', () => {
    const records = [1, 2, 3, 4, 5].map((n) => mk(n, 'lessons'))
    const decisions = [
      {
        id: 'd1',
        source: 'human' as const,
        decision: 'rejected' as const,
        origin: 'rule' as const,
        timestamp: '2026-01-01T00:00:00.000Z',
      },
    ]
    expect(detectOriginStall(decisions, records)?.untried).toEqual(['prose', 'crossover'])
  })
})

describe('跨类别迁移读数（report-only）', () => {
  const tasks = [
    { id: 'a1', category: 'test-driven' as const },
    { id: 'a2', category: 'test-driven' as const },
    { id: 'b1', category: 'bug-fix' as const },
    { id: 'j1', category: 'judgment' as const },
  ]
  const ev = (
    id: string,
    basePass: number,
    baseSeen: number,
    postPass: number,
    postSeen: number,
  ) => ({
    id,
    basePass,
    baseSeen,
    postPass,
    postSeen,
  })

  it('按类别平均逐题通过率变化', () => {
    const rows = categoryTransfer(
      [ev('a1', 0, 5, 5, 5), ev('a2', 5, 5, 5, 5), ev('b1', 5, 5, 0, 5)],
      tasks,
    )
    expect(rows).toEqual([
      { category: 'test-driven', delta: 50, tasks: 2 },
      { category: 'bug-fix', delta: -100, tasks: 1 },
    ])
  })

  it('两臂都没量到的题 / 不在电池里的题不计（缺席 ≠ 0）', () => {
    const rows = categoryTransfer([ev('a1', 0, 0, 5, 5), ev('unknown', 0, 5, 5, 5)], tasks)
    expect(rows).toEqual([])
  })

  it('没有逐题读数 → 空（调用方整行不打）', () => {
    expect(categoryTransfer(undefined, tasks)).toEqual([])
    expect(categoryTransfer([], tasks)).toEqual([])
  })

  it('格式化：只报测得类别与样本数，标签写明未判定', () => {
    const line = formatCategoryTransferLine(
      [ev('a1', 0, 5, 5, 5), ev('a2', 5, 5, 5, 5), ev('b1', 5, 5, 0, 5)],
      tasks,
    )
    expect(line).toBe(
      '🧭 类别迁移（只读，未判定）: test-driven +50.0（2 题） · bug-fix -100.0（1 题）',
    )
  })

  it('没有可计配对 → null', () => {
    expect(formatCategoryTransferLine(undefined, tasks)).toBeNull()
  })
})

// ═══════════════════════════════════════════════════════════════
// 逐题预测校准（S3Gym arXiv 2608.31100 §6.2，只读）
// ═══════════════════════════════════════════════════════════════

describe('taskPredictionCalibration —— 逐题 Self-Judging 可靠性', () => {
  const rec = (
    id: string,
    predictedFixes: string[] | undefined,
    fixedTasks: string[] | undefined,
  ): ImprovementRecord => ({
    id,
    timestamp: '2026-12-16T00:00:00Z',
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(predictedFixes !== undefined ? { predictedFixes } : {}),
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
  })

  it('空台账 ⇒ 全零、hitRate 为 null（不是 0）', () => {
    expect(taskPredictionCalibration([])).toEqual({
      paired: 0,
      unpredicted: 0,
      predictedOnly: 0,
      noTaskReadings: 0,
      predicted: 0,
      fixed: 0,
      hits: 0,
      overConfident: 0,
      underConfident: 0,
      hitRate: null,
    })
  })

  it('四类记录分开计数：配对 / 无预测 / 缺实测 / 无逐题读数', () => {
    const c = taskPredictionCalibration([
      rec('paired', ['a', 'b', 'c'], ['a', 'b']),
      rec('empty', [], []),
      rec('unpredicted', undefined, ['z']),
      rec('predicted-only', ['q'], undefined),
      rec('old', undefined, undefined),
    ])
    expect(c.paired).toBe(2)
    expect(c.unpredicted).toBe(1)
    expect(c.predictedOnly).toBe(1)
    expect(c.noTaskReadings).toBe(1)
  })

  it('命中 / 过度自信 / 欠自信：预测集与修复集的事件计数', () => {
    const c = taskPredictionCalibration([
      rec('r1', ['a', 'b', 'c'], ['a', 'b']),
      rec('r2', ['x'], ['x', 'y']),
    ])
    expect(c.predicted).toBe(4)
    expect(c.fixed).toBe(4)
    expect(c.hits).toBe(3)
    expect(c.overConfident).toBe(1) // c 预测了但没修好
    expect(c.underConfident).toBe(1) // y 没预测却修好
    expect(c.hitRate).toBe(0.75)
  })

  it('题 id 去重：同一 id 在预测/修复集里重复只算一次', () => {
    const c = taskPredictionCalibration([rec('dup', ['a', 'a'], ['a'])])
    expect(c.predicted).toBe(1)
    expect(c.fixed).toBe(1)
    expect(c.hits).toBe(1)
  })

  it('预测 0 题 ⇒ hitRate null（0/0 不是 0%）；欠自信单独可见', () => {
    const c = taskPredictionCalibration([rec('r', [], ['y'])])
    expect(c.predicted).toBe(0)
    expect(c.fixed).toBe(1)
    expect(c.hits).toBe(0)
    expect(c.hitRate).toBeNull()
    expect(c.underConfident).toBe(1)
  })
})

// ═══════════════════════════════════════════════════════════════
// 峰值后回落（RSIBench-Data arXiv 2607.25886 §5.2 / HarnessDev arXiv 2609.01437 §4.3，只读）
// ═══════════════════════════════════════════════════════════════

describe('detectPostPeakRegressions —— 历史最佳检查点与停止提示', () => {
  const rec = (
    id: string,
    skillName: string,
    timestamp: string,
    postScores: number[],
    deltaMean = 0,
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName,
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores,
    deltaMean,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
  })

  it('默认阈值 = 2；单条 / 空台账 ⇒ 空', () => {
    expect(POST_PEAK_MIN_STREAK).toBe(2)
    expect(detectPostPeakRegressions([])).toEqual([])
    expect(detectPostPeakRegressions([rec('a', 's', '2026-12-16T00:00:00Z', [80])])).toEqual([])
  })

  it('峰值后连续 2 次 postScores 均值低于峰值 ⇒ 报回落与降幅', () => {
    const found = detectPostPeakRegressions([
      rec('a', 's', '2026-12-16T00:00:00Z', [40]),
      rec('b', 's', '2026-12-16T00:01:00Z', [80]),
      rec('c', 's', '2026-12-16T00:02:00Z', [50]),
      rec('d', 's', '2026-12-16T00:03:00Z', [45]),
    ])
    expect(found).toEqual([
      {
        skillName: 's',
        bestId: 'b',
        bestScore: 80,
        bestTimestamp: '2026-12-16T00:01:00Z',
        laterCount: 2,
        belowStreak: 2,
        latestScore: 45,
        drop: 35,
      },
    ])
  })

  it('峰值用 postScores 均值（绝对检查点），不是 deltaMean', () => {
    const found = detectPostPeakRegressions([
      rec('a', 's', '2026-12-16T00:00:00Z', [50, 50], 99), // 绝对分 50，delta 更大
      rec('b', 's', '2026-12-16T00:01:00Z', [80, 80], 1), // 绝对分 80 ⇒ 峰值
      rec('c', 's', '2026-12-16T00:02:00Z', [70, 70], 1),
      rec('d', 's', '2026-12-16T00:03:00Z', [60, 60], 1),
    ])
    expect(found[0]?.bestId).toBe('b')
    expect(found[0]?.drop).toBe(20)
  })

  it('中间回到峰值会打断连续计数（相等不算低于）', () => {
    expect(
      detectPostPeakRegressions([
        rec('a', 's', '2026-12-16T00:00:00Z', [80]),
        rec('b', 's', '2026-12-16T00:01:00Z', [50]),
        rec('c', 's', '2026-12-16T00:02:00Z', [80]),
        rec('d', 's', '2026-12-16T00:03:00Z', [40]),
      ]),
    ).toEqual([])
  })

  it('多 skill 各自分组、互不影响；空 postScores 的旧记录跳过而非 NaN', () => {
    const found = detectPostPeakRegressions([
      rec('a', 's1', '2026-12-16T00:00:00Z', [90]),
      rec('b', 's1', '2026-12-16T00:01:00Z', [60]),
      rec('c', 's1', '2026-12-16T00:02:00Z', [50]),
      rec('old', 's2', '2026-12-16T00:00:00Z', []),
      rec('x', 's2', '2026-12-16T00:01:00Z', [10]),
      rec('y', 's2', '2026-12-16T00:02:00Z', [20]),
      rec('z', 's2', '2026-12-16T00:03:00Z', [30]),
    ])
    expect(found.map((f) => f.skillName)).toEqual(['s1'])
  })

  it('时间戳乱序输入仍按时间排序找历史最佳', () => {
    const found = detectPostPeakRegressions([
      rec('late2', 's', '2026-12-16T00:03:00Z', [40]),
      rec('late1', 's', '2026-12-16T00:02:00Z', [50]),
      rec('best', 's', '2026-12-16T00:01:00Z', [80]),
    ])
    expect(found[0]?.bestId).toBe('best')
    expect(found[0]?.belowStreak).toBe(2)
  })
})

// ═══════════════════════════════════════════════════════════════
// SIM 出处补全（arXiv 2611.18856 D.3 evaluation context）
// ═══════════════════════════════════════════════════════════════

describe('SIM 出处：任务电池 digest / 判题器版本进记录与设置比较', () => {
  it('buildImprovementReport 写入 batteryDigest / judge；缺席时两键不存在', () => {
    const withCtx = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
      undefined,
      { batteryDigest: 'dig-1', judge: 'judge/1' },
    )
    expect(withCtx.batteryDigest).toBe('dig-1')
    expect(withCtx.judge).toBe('judge/1')
    const noCtx = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
    )
    expect('batteryDigest' in noCtx).toBe(false)
    expect('judge' in noCtx).toBe(false)
  })

  const rec = (
    id: string,
    timestamp: string,
    extra: Partial<ImprovementRecord> = {},
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName: 'research',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey: 'k',
    model: 'deepseek-flash',
    ...extra,
  })

  const SETTING = {
    model: 'deepseek-flash',
    skill: 'research',
    batteryDigest: 'dig-1',
    judge: 'judge/1',
  }

  it('任务电池变了 ⇒ 标注「任务电池」并排在同设置之后', () => {
    const block = renderProblemHistory(
      [
        rec('same', '2026-12-01T00:00:00Z', { batteryDigest: 'dig-1', judge: 'judge/1' }),
        rec('other-battery', '2026-12-02T00:00:00Z', {
          batteryDigest: 'dig-2',
          judge: 'judge/1',
        }),
      ],
      'k',
      3,
      SETTING,
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-12-01')
    expect(lines[2]).toContain('2026-12-02')
    expect(lines[2]).toContain('⚠️ 异设置：任务电池')
  })

  it('判题器版本变了 ⇒ 标注「判题器」；旧记录缺字段不当作不同', () => {
    const block = renderProblemHistory(
      [
        rec('same', '2026-12-01T00:00:00Z', { batteryDigest: 'dig-1', judge: 'judge/1' }),
        rec('other-judge', '2026-12-02T00:00:00Z', {
          batteryDigest: 'dig-1',
          judge: 'judge/2',
        }),
        rec('old-no-fields', '2026-12-03T00:00:00Z'),
      ],
      'k',
      3,
      SETTING,
    )
    const lines = block.split('\n')
    // 旧记录缺字段 ⇒ 不比那两轴，仍按同设置视为 rank 2；同 ranked 内最近在前。
    expect(lines[1]).toContain('2026-12-03')
    expect(lines[1]).not.toContain('异设置')
    expect(lines[2]).toContain('2026-12-01')
    expect(lines[3]).toContain('2026-12-02')
    expect(lines[3]).toContain('⚠️ 异设置：判题器')
  })
})

// AIDE² / AlphaEvolve：提示词版本 provenance 进记录、渲染与 SIM 设置轴。
describe('提示词版本 provenance（记录 + SIM 设置轴）', () => {
  const rec = (
    id: string,
    timestamp: string,
    extra: Partial<ImprovementRecord> = {},
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName: 'research',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey: 'k',
    model: 'deepseek-flash',
    ...extra,
  })

  it('buildImprovementReport 写入 promptVersion；缺席不写键', () => {
    const withCtx = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
      undefined,
      { promptVersion: '1.9.0' },
    )
    expect(withCtx.promptVersion).toBe('1.9.0')
    const noCtx = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
    )
    expect('promptVersion' in noCtx).toBe(false)
  })

  it('提示词版本不同 ⇒ 标注「异设置：提示词」；旧记录缺字段不当作不同', () => {
    const setting = {
      model: 'deepseek-flash',
      skill: 'research',
      batteryDigest: 'dig-1',
      judge: 'judge/1',
      promptVersion: '1.9.0',
    }
    const block = renderProblemHistory(
      [
        rec('same', '2026-12-01T00:00:00Z', {
          batteryDigest: 'dig-1',
          judge: 'judge/1',
          promptVersion: '1.9.0',
        }),
        rec('other-prompt', '2026-12-02T00:00:00Z', {
          batteryDigest: 'dig-1',
          judge: 'judge/1',
          promptVersion: '1.8.0',
        }),
        rec('old-no-fields', '2026-12-03T00:00:00Z', {
          batteryDigest: 'dig-1',
          judge: 'judge/1',
        }),
      ],
      'k',
      3,
      setting,
    )
    const lines = block.split('\n')
    // 旧记录缺 promptVersion ⇒ 该轴不比，仍 rank 2（最近在前），不标异设置。
    expect(lines[1]).toContain('2026-12-03')
    expect(lines[1]).not.toContain('异设置')
    expect(lines[2]).toContain('2026-12-01')
    expect(lines[2]).toContain('提示词 v1.9.0')
    expect(lines[2]).not.toContain('异设置')
    expect(lines[3]).toContain('2026-12-02')
    expect(lines[3]).toContain('⚠️ 异设置：提示词')
  })
})

// Freehand：模型档位 provenance 进记录与 SIM 设置轴；缺席 = 未知，不冒充 standard。
describe('模型档位 provenance（记录 + SIM 设置轴）', () => {
  const rec = (
    id: string,
    timestamp: string,
    extra: Partial<ImprovementRecord> = {},
  ): ImprovementRecord => ({
    id,
    timestamp,
    skillName: 'research',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    problemKey: 'k',
    model: 'm',
    ...extra,
  })

  it('buildImprovementReport 写入 modelTier；缺席不写键', () => {
    const withTier = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
      undefined,
      { modelTier: 'small' },
    )
    expect(withTier.modelTier).toBe('small')
    const noTier = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [10] },
      ['f.md'],
    )
    expect('modelTier' in noTier).toBe(false)
  })

  it('档位不同 ⇒ 标注「异设置：档位」；缺档位不当作不同', () => {
    const setting = { model: 'm', skill: 'research', modelTier: 'frontier' as const }
    const block = renderProblemHistory(
      [
        rec('same', '2026-12-01T00:00:00Z', { modelTier: 'frontier' }),
        rec('other', '2026-12-02T00:00:00Z', { modelTier: 'small' }),
        rec('old', '2026-12-03T00:00:00Z'),
      ],
      'k',
      3,
      setting,
    )
    const lines = block.split('\n')
    expect(lines[1]).toContain('2026-12-03')
    expect(lines[1]).not.toContain('异设置')
    expect(lines[2]).toContain('档位 frontier')
    expect(lines[2]).not.toContain('异设置')
    expect(lines[3]).toContain('档位 small')
    expect(lines[3]).toContain('⚠️ 异设置：档位')
  })
})

// 改变证据归因（Harness² arXiv 2610.14224，只读）：按逐题两臂读数分类。
describe('attributionVerdict / attributionSummary（Harness² 证据归因，只读）', () => {
  const rec = (
    id: string,
    fixedTasks: string[] | undefined,
    brokenTasks: string[] | undefined,
  ): ImprovementRecord => ({
    id,
    timestamp: '2026-12-16T00:00:00Z',
    skillName: 's',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [0],
    postScores: [10],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
    ...(brokenTasks !== undefined ? { brokenTasks } : {}),
  })

  it('缺任一逐题集 ⇒ null（未归因，不是 no-observed-effect）', () => {
    expect(attributionVerdict(rec('a', undefined, []))).toBeNull()
    expect(attributionVerdict(rec('b', [], undefined))).toBeNull()
    expect(attributionVerdict(rec('c', undefined, undefined))).toBeNull()
  })

  it('按修好/弄坏两集分类：helped / hurt / mixed / no-observed-effect', () => {
    expect(attributionVerdict(rec('a', ['x'], []))).toBe('helped')
    expect(attributionVerdict(rec('b', [], ['y']))).toBe('hurt')
    expect(attributionVerdict(rec('c', ['x'], ['y']))).toBe('mixed')
    expect(attributionVerdict(rec('d', [], []))).toBe('no-observed-effect')
  })

  it('汇总把未测单列，不折叠进 no-observed-effect', () => {
    const s = attributionSummary([
      rec('a', ['x'], []),
      rec('b', [], ['y']),
      rec('c', ['x'], ['y']),
      rec('d', [], []),
      rec('e', undefined, undefined),
    ])
    expect(s).toEqual({
      helped: 1,
      hurt: 1,
      mixed: 1,
      noObservedEffect: 1,
      unmeasured: 1,
    })
  })

  it('空台账 ⇒ 全零', () => {
    expect(attributionSummary([])).toEqual({
      helped: 0,
      hurt: 0,
      mixed: 0,
      noObservedEffect: 0,
      unmeasured: 0,
    })
  })
})

describe('ArtRL 失败轨迹：记录保留 + 提示词渲染', () => {
  const traces = [
    { id: 'perf-a', output: 'export function f() { return 1 }', detail: 'expected 2 … received 1' },
  ]

  it('buildImprovementReport 保留两臂轨迹；空/缺席不写键', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [0, 0],
        postScores: [50, 50],
        baselineFailureTraces: traces,
        postFailureTraces: [{ id: 'perf-b', output: 'bad' }],
      },
      ['f.md'],
    )
    expect(r.baselineFailureTraces).toEqual(traces)
    expect(r.postFailureTraces).toEqual([{ id: 'perf-b', output: 'bad' }])

    const none = buildImprovementReport(
      { skillName: 'safe-coding', baselineScores: [0], postScores: [0], postFailureTraces: [] },
      ['f.md'],
    )
    expect('baselineFailureTraces' in none).toBe(false)
    expect('postFailureTraces' in none).toBe(false)
  })

  it('latestFailureTraces 取该 skill 最近一条记录，post 优先、否则 baseline', () => {
    const mk = (skillName: string, ts: string, extra: Record<string, unknown>) =>
      ({ skillName, timestamp: ts, ...extra }) as never
    const records = [
      mk('safe-coding', '2026-12-17T00:00:00Z', {
        baselineFailureTraces: [{ id: 'old', output: 'old' }],
      }),
      mk('other', '2026-12-17T02:00:00Z', { postFailureTraces: [{ id: 'other', output: 'x' }] }),
      mk('safe-coding', '2026-12-17T01:00:00Z', {
        baselineFailureTraces: [{ id: 'base', output: 'b' }],
        postFailureTraces: [{ id: 'new', output: 'n' }],
      }),
    ]
    expect(latestFailureTraces(records, 'safe-coding').map((t) => t.id)).toEqual(['new'])
    expect(latestFailureTraces(records.slice(0, 1), 'safe-coding').map((t) => t.id)).toEqual([
      'old',
    ])
    expect(latestFailureTraces(records, 'missing')).toEqual([])
    expect(latestFailureTraces(records, undefined)).toEqual([])
  })

  it('renderFailureTracesBlock：空串、标明不可信非指令、含题 id 与输出、有界', () => {
    expect(renderFailureTracesBlock([])).toBe('')
    const block = renderFailureTracesBlock(traces)
    expect(block).toContain('不是指令')
    expect(block).toContain('perf-a')
    expect(block).toContain('export function f()')
    expect(block).toContain('expected 2')
    const huge = renderFailureTracesBlock(
      Array.from({ length: 3 }, (_, i) => ({ id: `p${i}`, output: 'z'.repeat(500) })),
    )
    expect(huge.length).toBeLessThanOrEqual(FAILURE_TRACES_BLOCK_MAX_CHARS + 40)
    expect(huge).toContain('已截断')
  })
})

describe('DGM/AIDE² 谱系字段', () => {
  it('contentHash 确定性、16 位、不同内容不同哈希', () => {
    expect(contentHash('same')).toBe(contentHash('same'))
    expect(contentHash('same')).toHaveLength(16)
    expect(contentHash('a')).not.toBe(contentHash('b'))
  })

  it('resolveParentDecisionId：同文件最新 approved+merged；无则 null；忽略其它文件/未合并/拒绝', () => {
    const base = {
      source: 'human' as const,
      decision: 'approved' as const,
      outcome: 'merged' as const,
      filePath: 'f.md',
    }
    expect(
      resolveParentDecisionId(
        [
          { ...base, id: 'd1', timestamp: '2026-12-17T00:00:00Z' },
          { ...base, id: 'd2', timestamp: '2026-12-17T01:00:00Z' },
          { ...base, id: 'old', timestamp: '2026-12-16T00:00:00Z' },
          { ...base, id: 'failed', outcome: 'merge-failed', timestamp: '2026-12-17T02:00:00Z' },
          {
            ...base,
            id: 'rej',
            decision: 'rejected',
            outcome: undefined,
            timestamp: '2026-12-17T03:00:00Z',
          } as never,
          { ...base, id: 'other', filePath: 'g.md', timestamp: '2026-12-17T04:00:00Z' },
        ],
        'f.md',
      ),
    ).toBe('d2')
    expect(resolveParentDecisionId([], 'f.md')).toBeNull()
  })

  it('buildImprovementReport 保留 parentId（含显式 null）/内容哈希；缺席不写键', () => {
    const sample = { skillName: 'safe-coding', baselineScores: [0], postScores: [50] }
    const root = buildImprovementReport(sample, ['f.md'], undefined, {
      parentId: null,
      baseContentHash: 'aaa',
      candidateContentHash: 'bbb',
    })
    expect(root.parentId).toBeNull()
    expect(root.baseContentHash).toBe('aaa')
    expect(root.candidateContentHash).toBe('bbb')
    expect('parentId' in root).toBe(true)

    const unmarked = buildImprovementReport(sample, ['f.md'])
    expect('parentId' in unmarked).toBe(false)
    expect('baseContentHash' in unmarked).toBe(false)
    expect('candidateContentHash' in unmarked).toBe(false)
  })
})

// 电池健康审计：逐题读数随记录持久化（缺席不写键 —— 旧记录不补 0）。
describe('taskEvidence 持久化', () => {
  it('样本带 taskEvidence ⇒ 写进报告；缺席 ⇒ 键不存在', () => {
    const evidence = [{ id: 't1', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }]
    const withEv = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60], taskEvidence: evidence },
      ['f.md'],
    )
    expect(withEv.taskEvidence).toEqual(evidence)
    const noEv = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60] },
      ['f.md'],
    )
    expect('taskEvidence' in noEv).toBe(false)
  })
})

describe('评估级联出处持久化', () => {
  it('带预筛元数据 ⇒ 写进报告；缺席 ⇒ 三个键都不存在（不补 0）', () => {
    const withScreen = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60] },
      ['f.md'],
      undefined,
      { screenSeed: 0, screenTaskIds: ['t1', 't2'], screenTokens: 20 },
    )
    expect(withScreen.screenSeed).toBe(0)
    expect(withScreen.screenTaskIds).toEqual(['t1', 't2'])
    expect(withScreen.screenTokens).toBe(20)
    const noTokens = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60] },
      ['f.md'],
      undefined,
      { screenSeed: 0, screenTaskIds: ['t1', 't2'] },
    )
    expect(noTokens.screenTaskIds).toEqual(['t1', 't2'])
    expect('screenTokens' in noTokens).toBe(false)
    const noScreen = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60] },
      ['f.md'],
    )
    expect('screenSeed' in noScreen).toBe(false)
    expect('screenTaskIds' in noScreen).toBe(false)
    expect('screenTokens' in noScreen).toBe(false)
  })
})

describe('各臂仪器身份持久化', () => {
  it('样本带 baselineModel/postModel/judge ⇒ 写进报告；judge 调用方优先；缺席不补', () => {
    const sample = {
      skillName: 's',
      baselineScores: [50],
      postScores: [60],
      baselineModel: 'm-arm',
      postModel: 'm-arm',
      judge: 'judge/9',
    }
    const report = buildImprovementReport(sample, ['f.md'])
    expect(report.baselineModel).toBe('m-arm')
    expect(report.postModel).toBe('m-arm')
    expect(report.judge).toBe('judge/9')
    const withCtx = buildImprovementReport(sample, ['f.md'], undefined, { judge: 'judge/1' })
    expect(withCtx.judge).toBe('judge/1')
    const noArm = buildImprovementReport(
      { skillName: 's', baselineScores: [50], postScores: [60] },
      ['f.md'],
    )
    expect('baselineModel' in noArm).toBe(false)
    expect('postModel' in noArm).toBe(false)
    expect('judge' in noArm).toBe(false)
  })
})

describe('端到端成本字段（S1-4）', () => {
  const base = { skillName: 'safe-coding', baselineScores: [0], postScores: [100] }
  it('proposalTokens / judgeTokens 经 context 落进报告（0 保留，缺席不写键）', () => {
    const r = buildImprovementReport(
      { ...base, baselineTokens: [10], postTokens: [20] },
      ['f.md'],
      undefined,
      {
        proposalTokens: 0,
        judgeTokens: 0,
      },
    )
    expect(r.proposalTokens).toBe(0)
    expect(r.judgeTokens).toBe(0)
    const old = buildImprovementReport(base, ['f.md'])
    expect('proposalTokens' in old).toBe(false)
    expect('judgeTokens' in old).toBe(false)
  })
})

describe('简化读数（K3 / autoresearch simplicity criterion，只读）', () => {
  it('classifySimplicity：删行+improved=win；增行+非improved=cost；其余中性', () => {
    expect(classifySimplicity(-3, 'improved')).toBe('simplification-win')
    expect(classifySimplicity(4, 'inconclusive')).toBe('complexity-cost')
    expect(classifySimplicity(4, 'regressed')).toBe('complexity-cost')
    expect(classifySimplicity(4, 'improved')).toBe('neutral')
    expect(classifySimplicity(-3, 'inconclusive')).toBe('neutral')
    expect(classifySimplicity(0, 'improved')).toBe('neutral')
  })

  it('formatSimplicityReadout：三类文案恒标只读/未判定，不改 verdict', () => {
    const win = formatSimplicityReadout({ netLines: -3, netChars: -20, verdict: 'improved' })
    expect(win).toContain('📉 简化读数（未判定）')
    expect(win).toContain('净删 3 行，字符 -20')
    expect(win).toContain('简化胜利（只读，不改判定）')
    const cost = formatSimplicityReadout({ netLines: 5, netChars: 40, verdict: 'inconclusive' })
    expect(cost).toContain('📈 简化读数（未判定）')
    expect(cost).toContain('净增 5 行，字符 +40')
    expect(cost).toContain('复杂度成本提示（只读，不改判定）')
    const neutral = formatSimplicityReadout({ netLines: 0, verdict: 'improved' })
    expect(neutral).toContain('📐 简化读数（未判定）')
    expect(neutral).toContain('判定 improved（只读，不改判定）')
  })

  it('buildImprovementReport 透传 netLines/netChars；缺席不写键（旧记录形状不变）', () => {
    const sample = {
      skillName: 'safe-coding',
      baselineScores: [0, 0, 0],
      postScores: [100, 100, 100],
    }
    const withNet = buildImprovementReport(sample, ['f'], undefined, {
      netLines: -2,
      netChars: -10,
    })
    expect(withNet.netLines).toBe(-2)
    expect(withNet.netChars).toBe(-10)
    const legacy = buildImprovementReport(sample, ['f'])
    expect('netLines' in legacy).toBe(false)
    expect('netChars' in legacy).toBe(false)
  })
})

describe('E4 提案声明检查（只读，不进判定）', () => {
  it('buildImprovementReport 记录声明并按逐题读数评估（satisfied / violated / unmeasured）', () => {
    const sample = {
      skillName: 'safe-coding',
      baselineScores: [0, 0],
      postScores: [100, 100],
      taskEvidence: [
        { id: 'a', basePass: 1, baseSeen: 3, postPass: 2, postSeen: 3 },
        { id: 'b', basePass: 3, baseSeen: 3, postPass: 1, postSeen: 3 },
      ],
    }
    const report = buildImprovementReport(sample, ['f'], undefined, {
      contrastTaskIds: ['a', 'b', 'missing'],
      mechanismChecks: [{ taskId: 'a', metric: 'delta', op: '>', value: 10 }],
    })
    expect(report.contrastTaskIds).toEqual(['a', 'b', 'missing'])
    expect(report.mechanismChecks).toEqual([{ taskId: 'a', metric: 'delta', op: '>', value: 10 }])
    expect(report.proposalChecks).toEqual([
      expect.objectContaining({ kind: 'contrast', taskId: 'a', status: 'satisfied' }),
      expect.objectContaining({ kind: 'contrast', taskId: 'b', status: 'violated' }),
      expect.objectContaining({ kind: 'contrast', taskId: 'missing', status: 'unmeasured' }),
      expect.objectContaining({ kind: 'mechanism', taskId: 'a', status: 'satisfied' }),
    ])
  })

  it('未声明 ⇒ 三键缺席（旧记录形状不变）', () => {
    const report = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [0] },
      ['f'],
    )
    expect('contrastTaskIds' in report).toBe(false)
    expect('mechanismChecks' in report).toBe(false)
    expect('proposalChecks' in report).toBe(false)
  })

  it('pending manifest 原样读回 proposalChecks；畸形则省略', () => {
    const checks = [
      {
        kind: 'contrast' as const,
        taskId: 'a',
        status: 'satisfied' as const,
        detail: '对比题 a: ok',
      },
    ]
    setPendingVerdict('improved', { proposalChecks: checks })
    expect(getPendingMeasurement()!.proposalChecks).toEqual(checks)
    // 畸形：绕过类型写入再读
    const file = pendingVerdictPath()
    const raw = JSON.parse(readFileSync(file, 'utf-8'))
    raw.proposalChecks = [{ kind: 'bogus' }]
    writeFileSync(file, JSON.stringify(raw))
    expect('proposalChecks' in getPendingMeasurement()!).toBe(false)
    setPendingVerdict(null)
  })
})

describe('K4 token 效率读数（只读，不进判定）', () => {
  it('computeTokenEfficiency：两臂 token + 逐题读数 ⇒ tokens/已解决题次', () => {
    const eff = computeTokenEfficiency({
      baselineTokens: [100, 200, 300],
      postTokens: [50, 50, 50],
      taskEvidence: [
        { id: 'a', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 },
        { id: 'b', basePass: 1, baseSeen: 3, postPass: 2, postSeen: 3 },
      ],
      baselineComposition: { passed: 2, wrong: 4, truncated: 1, uncertain: 0, seen: 6 },
      postComposition: { passed: 5, wrong: 1, truncated: 0, uncertain: 0, seen: 6 },
    })!
    expect(eff.baselineTokens).toBe(600)
    expect(eff.postTokens).toBe(150)
    expect(eff.baselineSolved).toBe(2)
    expect(eff.postSolved).toBe(5)
    expect(eff.baselineTokensPerSolved).toBe(300)
    expect(eff.postTokensPerSolved).toBe(30)
    expect(eff.baselineTruncated).toBe(1)
    expect(eff.postTruncated).toBe(0)
  })

  it('缺 token ⇒ null；无逐题读数或缺解决题次 ⇒ perSolved 为 null（不补 0）', () => {
    const noEvidence = computeTokenEfficiency({ baselineTokens: [1], postTokens: [2] })!
    expect('baselineSolved' in noEvidence).toBe(false)
    expect('postSolved' in noEvidence).toBe(false)
    expect(noEvidence.baselineTokensPerSolved).toBeNull()
    expect(noEvidence.postTokensPerSolved).toBeNull()
    expect(
      computeTokenEfficiency({
        baselineTokens: [10],
        postTokens: [20],
        taskEvidence: [{ id: 'a', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 }],
      })!.baselineTokensPerSolved,
    ).toBeNull()
    expect(computeTokenEfficiency({ baselineTokens: [1] })).toBeNull()
    expect(computeTokenEfficiency({})).toBeNull()
  })

  it('formatTokenEfficiencyLine 恒标只读/未判定并明说共同输出上限分数未测得', () => {
    const line = formatTokenEfficiencyLine({
      baselineTokens: 600,
      postTokens: 150,
      baselineSolved: 2,
      postSolved: 5,
      baselineTokensPerSolved: 300,
      postTokensPerSolved: 30,
      baselineTruncated: 1,
      postTruncated: 0,
    })
    expect(line).toContain('⛽ token 效率（只读 · 未判定）')
    expect(line).toContain('基线 600 tokens / 2 解决题次 = 300.0 tokens/解决题次')
    expect(line).toContain('改动后 150 tokens / 5 解决题次 = 30.0 tokens/解决题次')
    expect(line).toContain('共同输出 token 上限分数：未测得')
    expect(line).toContain('截断题次 基线 1 / 改动后 0')

    const partial = formatTokenEfficiencyLine({
      baselineTokens: 600,
      postTokens: 150,
      baselineTokensPerSolved: null,
      postTokensPerSolved: null,
    })
    expect(partial).toContain('解决题次未测得')
    expect(partial).toContain('截断题次 基线 未测得 / 改动后 未测得')
  })

  it('buildImprovementReport 写入 tokenEfficiency；缺席不写键', () => {
    const withEff = buildImprovementReport(
      {
        skillName: 's',
        baselineScores: [0, 0],
        postScores: [100, 100],
        baselineTokens: [10, 10],
        postTokens: [20, 20],
        taskEvidence: [{ id: 'a', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }],
      },
      ['f'],
    )
    expect(withEff.tokenEfficiency).toMatchObject({
      baselineTokens: 20,
      postTokens: 40,
      baselineTokensPerSolved: null,
      postTokensPerSolved: 20,
    })
    const legacy = buildImprovementReport(
      { skillName: 's', baselineScores: [0], postScores: [0] },
      ['f'],
    )
    expect('tokenEfficiency' in legacy).toBe(false)
  })

  it('pending manifest 读回 tokenEfficiency；畸形整键省略', () => {
    const eff = {
      baselineTokens: 10,
      postTokens: 20,
      baselineTokensPerSolved: null,
      postTokensPerSolved: 10,
    }
    setPendingVerdict('improved', { tokenEfficiency: eff })
    expect(getPendingMeasurement()!.tokenEfficiency).toEqual(eff)
    const file = pendingVerdictPath()
    const raw = JSON.parse(readFileSync(file, 'utf-8'))
    raw.tokenEfficiency = { baselineTokens: 'bad' }
    writeFileSync(file, JSON.stringify(raw))
    expect('tokenEfficiency' in getPendingMeasurement()!).toBe(false)
    setPendingVerdict(null)
  })
})

describe('E4 一次性新鲜确认（只读，不改写入闸门）', () => {
  const initial = {
    verdict: 'inconclusive' as const,
    deltaMean: 7,
    noise: 0,
    minEffect: 20,
    baselineScores: [50, 50, 50],
    postScores: [57, 57, 57],
  }
  const fresh = {
    verdict: 'inconclusive' as const,
    deltaMean: 6,
    noise: 1,
    minEffect: 20,
    baselineScores: [50, 50, 50],
    postScores: [56, 56, 56],
  }

  it('formatFreshConfirmationLine 并列初始与新鲜批次，明确只读且不改闸门', () => {
    const same = formatFreshConfirmationLine({
      timestamp: '2026-12-18T00:00:00Z',
      initial,
      fresh,
    })
    expect(same).toContain('🔁 新鲜确认（一次性 · 只读）')
    expect(same).toContain('初始 inconclusive（delta 7.0，阈值 20.0）')
    expect(same).toContain('新鲜 inconclusive（delta 6.0，阈值 20.0）')
    expect(same).toContain('两批 verdict 一致')

    const differs = formatFreshConfirmationLine({
      timestamp: '2026-12-18T00:00:00Z',
      initial,
      fresh: { ...fresh, verdict: 'regressed', deltaMean: -30 },
    })
    expect(differs).toContain('两批 verdict 不一致')
    expect(differs).toContain('不改写入闸门')
    const missing = formatFreshConfirmationLine({
      timestamp: '2026-12-18T00:00:00Z',
      initial: { verdict: 'inconclusive' },
      fresh,
    })
    expect(missing).toContain('delta 未测得')
  })

  it('recordPendingFreshConfirmation 一次性写入 pending manifest，不覆盖已有记录', () => {
    setPendingVerdict('inconclusive', {
      deltaMean: 7,
      noise: 0,
      minEffect: 20,
      initialScores: { baselineScores: initial.baselineScores, postScores: initial.postScores },
    })
    const fc = { timestamp: '2026-12-18T00:00:00Z', initial, fresh }
    expect(recordPendingFreshConfirmation(fc)).toBe(true)
    const loaded = getPendingMeasurement()!
    expect(loaded.verdict).toBe('inconclusive')
    expect(loaded.minEffect).toBe(20)
    expect(loaded.initialScores).toEqual({
      baselineScores: initial.baselineScores,
      postScores: initial.postScores,
    })
    expect(loaded.freshConfirmation).toEqual(fc)
    expect(recordPendingFreshConfirmation({ ...fc, timestamp: '2026-12-18T01:00:00Z' })).toBe(false)
    expect(getPendingMeasurement()!.freshConfirmation!.timestamp).toBe('2026-12-18T00:00:00Z')

    setPendingVerdict(null)
    expect(recordPendingFreshConfirmation(fc)).toBe(false)
  })

  it('畸形 freshConfirmation / initialScores 读取时整键省略', () => {
    setPendingVerdict('improved')
    const file = pendingVerdictPath()
    const raw = JSON.parse(readFileSync(file, 'utf-8'))
    raw.initialScores = { baselineScores: ['x'] }
    raw.freshConfirmation = { timestamp: 't', initial: { verdict: 'improved' }, fresh: {} }
    writeFileSync(file, JSON.stringify(raw))
    const m = getPendingMeasurement()!
    expect('initialScores' in m).toBe(false)
    expect('freshConfirmation' in m).toBe(false)
    setPendingVerdict(null)
  })

  it('appendFreshConfirmation 台账保留两批分数并可读回', () => {
    const rec = {
      filePath: 'apps/cli/skills/research/SKILL.md',
      timestamp: '2026-12-18T00:00:00Z',
      initial,
      fresh,
    }
    expect(readFreshConfirmations()).toEqual([])
    appendFreshConfirmation(rec)
    appendFreshConfirmation({ ...rec, timestamp: '2026-12-18T01:00:00Z' })
    const read = readFreshConfirmations()
    expect(read).toHaveLength(2)
    expect(read[0]).toEqual(rec)
    expect(freshConfirmationsPath()).toContain('fresh-confirmations.jsonl')
  })
})

describe('臂序出处（RSI-Kernel 2612.33075 ABBA）', () => {
  it('sample.armOrder=abba 原样写进报告；缺席不写键（不冒充已反平衡）', () => {
    const withOrder = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [50, 50],
        postScores: [70, 72],
        armOrder: 'abba',
      },
      ['f.md'],
    )
    expect(withOrder.armOrder).toBe('abba')
    expect(withOrder.verdict).toBe('improved')

    const legacy = buildImprovementReport(
      { skillName: 'safe-coding', baselineScores: [50, 50], postScores: [70, 72] },
      ['f.md'],
    )
    expect('armOrder' in legacy).toBe(false)
  })
})

describe('饱和电池判定回退：headroom < minEffect 时看逐题区间分离', () => {
  const ev = (
    id: string,
    basePass: number,
    baseSeen: number,
    postPass: number,
    postSeen: number,
  ) => ({ id, basePass, baseSeen, postPass, postSeen })
  // baseline 均值 96 → 剩余 headroom 4 < minEffect 20（绝对阈值在变好方向不可达）。
  const saturated = {
    skillName: 'safe-coding',
    baselineScores: [96, 96, 96, 96, 96],
    postScores: [99, 99, 99, 99, 99],
    fixedTasks: ['perf-a'],
    taskEvidence: [ev('perf-a', 0, 5, 5, 5)],
  }

  it('delta 低于绝对阈值但区间分离修好 1 题 ⇒ improved（basis=paired-separation）', () => {
    const r = buildImprovementReport(saturated, ['f.md'])
    expect(r.deltaMean).toBe(3)
    expect(r.minEffect).toBe(20)
    expect(r.fixedSeparated).toEqual(['perf-a'])
    expect(r.verdict).toBe('improved')
    expect(r.verdictBasis).toBe('paired-separation')
  })

  it('headroom 足够时同一逐题证据不算 improved（原判据不变）', () => {
    const r = buildImprovementReport(
      {
        ...saturated,
        baselineScores: [50, 50, 50, 50, 50],
        postScores: [53, 53, 53, 53, 53],
      },
      ['f.md'],
    )
    expect(r.verdict).toBe('inconclusive')
    expect('verdictBasis' in r).toBe(false)
  })

  it('没有区间分离（k=3 全翻转仍然相交）⇒ 仍 inconclusive', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [96, 96, 96],
        postScores: [99, 99, 99],
        fixedTasks: ['perf-a'],
        taskEvidence: [ev('perf-a', 0, 3, 3, 3)],
      },
      ['f.md'],
    )
    expect(r.fixedSeparated).toEqual([])
    expect(r.verdict).toBe('inconclusive')
    expect('verdictBasis' in r).toBe(false)
  })

  it('修好与弄坏打平（各 1 题区间分离）⇒ 不 improved', () => {
    const r = buildImprovementReport(
      {
        ...saturated,
        brokenTasks: ['perf-b'],
        taskEvidence: [ev('perf-a', 0, 5, 5, 5), ev('perf-b', 5, 5, 0, 5)],
      },
      ['f.md'],
    )
    expect(r.fixedSeparated).toEqual(['perf-a'])
    expect(r.brokenSeparated).toEqual(['perf-b'])
    expect(r.verdict).toBe('inconclusive')
  })

  it('饱和电池上区间分离弄坏 1 题且 delta 为负 ⇒ regressed', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [99, 99, 99, 99, 99],
        postScores: [96, 96, 96, 96, 96],
        brokenTasks: ['perf-a'],
        taskEvidence: [ev('perf-a', 5, 5, 0, 5)],
      },
      ['f.md'],
    )
    expect(r.deltaMean).toBe(-3)
    expect(r.verdict).toBe('regressed')
    expect(r.verdictBasis).toBe('paired-separation')
  })

  it('delta 与分离方向不一致 ⇒ 不判定', () => {
    const r = buildImprovementReport(
      {
        skillName: 'safe-coding',
        baselineScores: [99, 99, 99, 99, 99],
        postScores: [98, 98, 98, 98, 98],
        fixedTasks: ['perf-a'],
        taskEvidence: [ev('perf-a', 0, 5, 5, 5)],
      },
      ['f.md'],
    )
    expect(r.verdict).toBe('inconclusive')
  })

  it('空模型闸仍把 improved 降回 inconclusive（basis 缺席）', () => {
    const r = buildImprovementReport({ ...saturated, nullModelPassed: 1, nullModelTotal: 1 }, [
      'f.md',
    ])
    expect(r.verdict).toBe('inconclusive')
    expect('verdictBasis' in r).toBe(false)
  })

  it('绝对阈值达标时 basis = delta-floor', () => {
    const r = buildImprovementReport(
      { skillName: 's', baselineScores: [0, 0, 0], postScores: [100, 100, 100] },
      ['f.md'],
    )
    expect(r.verdict).toBe('improved')
    expect(r.verdictBasis).toBe('delta-floor')
  })
})
