import { describe, it, expect } from 'vitest'
import {
  RESOLUTION_Z_ALPHA,
  RESOLUTION_Z_BETA,
  computeResolutionReport,
  renderResolutionReport,
  summarizeArmOrder,
} from '../../src/core/crsi-resolution'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { FreshConfirmationRecord } from '../../src/core/improvement-track'
import type { ProbationRecord } from '../../src/core/probation'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'skill-a',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [60, 70, 80],
    postScores: [70, 80, 90],
    deltaMean: 10,
    noise: 10,
    minEffect: 20,
    verdict: 'inconclusive',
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

function freshPair(over: Partial<FreshConfirmationRecord> = {}): FreshConfirmationRecord {
  return {
    filePath: 'f.md',
    timestamp: '2026-12-01T00:00:00.000Z',
    initial: { verdict: 'inconclusive', deltaMean: 15 },
    fresh: {
      verdict: 'inconclusive',
      deltaMean: 5,
      noise: 10,
      minEffect: 20,
      baselineScores: [60, 70, 80],
      postScores: [65, 75, 85],
    },
    ...over,
  }
}

function probation(over: Partial<ProbationRecord> = {}): ProbationRecord {
  return {
    id: 'p1',
    filePath: 'f.md',
    skillName: 'skill-a',
    commitHash: 'abc1234',
    baselineScores: [80, 90, 100],
    checks: [70, 80, 80],
    poolSize: 10,
    verdict: 'inconclusive',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

describe('crsi-resolution', () => {
  it('分解 σ² / τ² 并计算 MDE（重复测量 + 运行间方差）', () => {
    const report = computeResolutionReport({
      records: [
        record({ id: 'r1', postScores: [70, 80, 90], deltaMean: 10 }),
        record({ id: 'r2', postScores: [90, 100, 110], deltaMean: 30, verdict: 'improved' }),
      ],
      decisions: [],
    })
    expect(report.skills).toHaveLength(1)
    const s = report.skills[0]!
    expect(s.skillName).toBe('skill-a')
    expect(s.records).toBe(2)
    expect(s.sigmaSquared).toBeCloseTo(100, 6)
    expect(s.sigma).toBeCloseTo(10, 6)
    // 观测运行间方差 200，扣除 σ²/k = 33.33 ⇒ τ² ≈ 166.67
    expect(s.tauSquared).toBeCloseTo(166.6667, 3)
    expect(s.tau).toBeCloseTo(Math.sqrt(166.6667), 3)
    expect(s.typicalRepeats).toBe(3)
    const expectedMde =
      (RESOLUTION_Z_ALPHA + RESOLUTION_Z_BETA) * Math.sqrt(2 * (166.6666666667 + 100 / 3))
    expect(s.mde).toBeCloseTo(expectedMde, 3)
    expect(s.belowResolutionCount).toBe(2)
    expect(s.minEffectBelowMdeCount).toBe(2)
  })

  it('记录不足时 σ² / τ² / MDE 为 null，不补 0', () => {
    const report = computeResolutionReport({
      records: [
        record({ id: 'r1', baselineScores: [70], postScores: [80] }),
        record({ id: 'r2', baselineScores: [], postScores: [] }),
      ],
      decisions: [],
    })
    const s = report.skills[0]!
    expect(s.sigmaSquared).toBeNull()
    expect(s.sigma).toBeNull()
    expect(s.tauSquared).toBeNull()
    expect(s.mde).toBeNull()
    expect(s.belowResolutionCount).toBe(0)
    expect(s.minEffectBelowMdeCount).toBe(0)
  })

  it('单个记录能估 σ² 但无法估 τ² / MDE（未测得 ≠ 0）', () => {
    const report = computeResolutionReport({
      records: [record({ id: 'r1' })],
      decisions: [],
    })
    const s = report.skills[0]!
    expect(s.sigmaSquared).toBeCloseTo(100, 6)
    expect(s.tauSquared).toBeNull()
    expect(s.mde).toBeNull()
  })

  it('按 skill 分组且只统计有重复读数的记录', () => {
    const report = computeResolutionReport({
      records: [
        record({ id: 'r1', skillName: 'skill-a' }),
        record({ id: 'r2', skillName: 'skill-a', postScores: [90, 100, 110], deltaMean: 30 }),
        record({
          id: 'r3',
          skillName: 'skill-b',
          baselineScores: [0, 0, 0],
          postScores: [20, 20, 20],
        }),
      ],
      decisions: [],
    })
    expect(report.skills.map((s) => s.skillName)).toEqual(['skill-a', 'skill-b'])
    const b = report.skills[1]!
    expect(b.sigmaSquared).toBe(0)
    expect(b.tauSquared).toBeNull()
    expect(b.mde).toBeNull()
  })

  it('selector false-accept / false-reject 只统计有测量记录的决定', () => {
    const records = [
      record({ id: 'a1', verdict: 'improved' }),
      record({ id: 'a2', verdict: 'regressed' }),
      record({ id: 'a3', verdict: 'improved' }),
      record({ id: 'a4', verdict: 'inconclusive' }),
      record({ id: 'j1', verdict: 'improved' }),
      record({ id: 'j2', verdict: 'regressed' }),
      record({ id: 'j3', verdict: 'inconclusive' }),
    ]
    const decisions = [
      decision({ id: 'a1' }),
      decision({ id: 'a2' }),
      decision({ id: 'a3' }),
      decision({ id: 'a4' }),
      decision({ id: 'a5' }), // approved but never measured
      decision({ id: 'j1', decision: 'rejected', outcome: undefined }),
      decision({ id: 'j2', decision: 'rejected', outcome: undefined }),
      decision({ id: 'j3', decision: 'rejected', outcome: undefined }),
      decision({ id: 'g1', source: 'gate', decision: 'rejected', outcome: undefined }),
      decision({ id: 'mf', outcome: 'merge-failed' }),
    ]
    const report = computeResolutionReport({ records, decisions })
    expect(report.selector.approvedMeasured).toBe(4)
    expect(report.selector.approvedImproved).toBe(2)
    expect(report.selector.approvedRegressed).toBe(1)
    expect(report.selector.approvedInconclusive).toBe(1)
    expect(report.selector.falseAcceptRate).toBeCloseTo(1 / 3, 6)
    expect(report.selector.rejectedMeasured).toBe(3)
    expect(report.selector.rejectedImproved).toBe(1)
    expect(report.selector.rejectedRegressed).toBe(1)
    expect(report.selector.rejectedInconclusive).toBe(1)
    expect(report.selector.falseRejectRate).toBeCloseTo(1 / 2, 6)
    expect(report.selector.pairwiseAccuracy).toBeNull()
    expect(report.selector.pairwiseUnavailableReason).toMatch(/未测得/)
  })

  it('无 approved/regressed 时误接收率为 null（不是 0）', () => {
    const report = computeResolutionReport({
      records: [record({ id: 'a1', verdict: 'inconclusive' })],
      decisions: [decision({ id: 'a1' })],
    })
    expect(report.selector.approvedMeasured).toBe(1)
    expect(report.selector.falseAcceptRate).toBeNull()
    expect(report.selector.falseRejectRate).toBeNull()
  })

  it('in-loop vs 重评：新鲜确认与试用期重测的偏差', () => {
    const report = computeResolutionReport({
      records: [],
      decisions: [],
      freshConfirmations: [
        freshPair(),
        freshPair({
          initial: { verdict: 'inconclusive', deltaMean: 12 },
          fresh: {
            verdict: 'regressed',
            deltaMean: 2,
            noise: 10,
            minEffect: 20,
            baselineScores: [60, 70, 80],
            postScores: [55, 60, 70],
          },
        }),
      ],
      probations: [probation()],
    })
    expect(report.reevaluation.freshPairs).toBe(2)
    expect(report.reevaluation.inLoopMeanDelta).toBeCloseTo(13.5, 6)
    expect(report.reevaluation.freshMeanDelta).toBeCloseTo(3.5, 6)
    expect(report.reevaluation.deltaGap).toBeCloseTo(-10, 6)
    expect(report.reevaluation.verdictMismatches).toBe(1)
    expect(report.reevaluation.probationRecords).toBe(1)
    expect(report.reevaluation.probationInLoopMean).toBeCloseTo(90, 6)
    expect(report.reevaluation.probationRemeasuredMean).toBeCloseTo(76.6667, 3)
    expect(report.reevaluation.probationGap).toBeCloseTo(-13.3333, 3)
  })

  it('没有重评数据时读数为 null 且渲染明说未测得', () => {
    const report = computeResolutionReport({ records: [], decisions: [] })
    expect(report.reevaluation.freshPairs).toBe(0)
    expect(report.reevaluation.deltaGap).toBeNull()
    expect(report.reevaluation.probationGap).toBeNull()
    const out = renderResolutionReport(report)
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('未测得')
    expect(out).toContain('不进闸门')
  })

  it('渲染包含 skill 读数和选择器读数，且恒带只读标签', () => {
    const report = computeResolutionReport({
      records: [
        record({ id: 'r1' }),
        record({ id: 'r2', postScores: [90, 100, 110], deltaMean: 30, verdict: 'improved' }),
      ],
      decisions: [
        decision({ id: 'r1', decision: 'rejected', outcome: undefined }),
        decision({ id: 'r2' }),
      ],
      freshConfirmations: [freshPair()],
      probations: [probation()],
    })
    const out = renderResolutionReport(report)
    expect(out).toContain('评估分辨率诊断')
    expect(out).toContain('只读')
    expect(out).toContain('未判定')
    expect(out).toContain('skill-a')
    expect(out).toContain('σ²')
    expect(out).toContain('τ²')
    expect(out).toContain('MDE')
    expect(out).toContain('误接收率')
    expect(out).toContain('新鲜确认重评')
    expect(out).toContain('试用期重评')
    expect(out).toContain('不进闸门')
  })

  it('新鲜确认初始 delta 缺失时整对跳过而非补 0', () => {
    const report = computeResolutionReport({
      records: [],
      decisions: [],
      freshConfirmations: [freshPair({ initial: { verdict: 'inconclusive' } }), freshPair()],
    })
    expect(report.reevaluation.freshPairs).toBe(1)
    expect(report.reevaluation.inLoopMeanDelta).toBeCloseTo(15, 6)
  })
})

describe('臂序平衡读数（RSI-Kernel 2612.33075 ABBA 配对，只读）', () => {
  it('旧记录 / 单次测量无臂序标识 ⇒ 记 legacy，序效应未测得（null 不是 0）', () => {
    const s = summarizeArmOrder([record({ id: 'old-1' }), record({ id: 'old-2' })])
    expect(s.abbaRecords).toBe(0)
    expect(s.legacyRecords).toBe(2)
    expect(s.pairedRecords).toBe(0)
    expect(s.baseFirstMeanDelta).toBeNull()
    expect(s.postFirstMeanDelta).toBeNull()
    expect(s.orderGap).toBeNull()
    const out = renderResolutionReport(
      computeResolutionReport({ records: [record({ id: 'old-1' })], decisions: [] }),
    )
    expect(out).toContain('臂序平衡（ABBA 配对，只读）')
    expect(out).toContain('可配对 0 条 ⇒ 序效应未测得')
  })

  it('ABBA 记录：偶数重复为 base-first、奇数重复为 post-first；序差 = 两组均值之差', () => {
    const s = summarizeArmOrder([
      record({
        id: 'abba-1',
        armOrder: 'abba',
        baselineScores: [50, 50, 50, 50],
        postScores: [60, 52, 54, 58],
      }),
    ])
    expect(s.abbaRecords).toBe(1)
    expect(s.legacyRecords).toBe(0)
    expect(s.pairedRecords).toBe(1)
    // base-first: (10 + 4) / 2 = 7；post-first: (2 + 8) / 2 = 5
    expect(s.baseFirstMeanDelta).toBeCloseTo(7, 6)
    expect(s.postFirstMeanDelta).toBeCloseTo(5, 6)
    expect(s.orderGap).toBeCloseTo(2, 6)
    expect(s.bothPositive).toBe(1)
    expect(s.bothNegative).toBe(0)
    expect(s.mixedSigns).toBe(0)
  })

  it('两序异号 ⇒ mixedSigns 计数；k=1 的 abba 记录无配对不入序效应', () => {
    const s = summarizeArmOrder([
      record({ id: 'mix', armOrder: 'abba', baselineScores: [50, 50], postScores: [60, 40] }),
      record({ id: 'single', armOrder: 'abba', baselineScores: [50], postScores: [100] }),
    ])
    expect(s.abbaRecords).toBe(2)
    expect(s.pairedRecords).toBe(1)
    expect(s.mixedSigns).toBe(1)
    expect(s.bothPositive).toBe(0)
    expect(s.baseFirstMeanDelta).toBeCloseTo(10, 6)
    expect(s.postFirstMeanDelta).toBeCloseTo(-10, 6)
    expect(s.orderGap).toBeCloseTo(20, 6)
  })

  it('多记录聚合按记录等权；重复 id 取最新一条', () => {
    const s = summarizeArmOrder([
      record({ id: 'r', armOrder: 'abba', baselineScores: [50, 50], postScores: [60, 60] }),
      record({ id: 'r', armOrder: 'abba', baselineScores: [50, 50], postScores: [50, 50] }),
      record({
        id: 'r2',
        armOrder: 'abba',
        baselineScores: [50, 50, 50, 50],
        postScores: [60, 52, 54, 58],
      }),
    ])
    expect(s.abbaRecords).toBe(2)
    expect(s.pairedRecords).toBe(2)
    // r 取最新为 0/0；r2 为 7/5 ⇒ base-first 均值 3.5、post-first 2.5
    expect(s.baseFirstMeanDelta).toBeCloseTo(3.5, 6)
    expect(s.postFirstMeanDelta).toBeCloseTo(2.5, 6)
    expect(s.orderGap).toBeCloseTo(1, 6)
  })
})
