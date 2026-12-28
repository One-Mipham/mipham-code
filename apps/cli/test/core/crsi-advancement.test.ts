import { describe, it, expect } from 'vitest'
import {
  attemptProgress,
  computeAdvancement,
  formatAdvancementLine,
  latestPriorAttempt,
  renderAdvancementReport,
} from '../../src/core/crsi-advancement'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { CrsiDirection } from '../../src/core/crsi-direction'

const rec = (id: string, over: Partial<ImprovementRecord> = {}): ImprovementRecord =>
  ({
    timestamp: '2026-12-28T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [60],
    postScores: [60],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    id,
    ...over,
  }) as ImprovementRecord

const dir = (id: string, proposalIds: string[]): CrsiDirection => ({
  id,
  target: 'sig',
  correction: 'fix',
  status: 'open',
  consecutiveRejections: 0,
  createdAt: '2026-12-28T00:00:00Z',
  updatedAt: '2026-12-28T00:00:00Z',
  attempts: proposalIds.map((proposalId, i) => ({
    proposalId,
    verdict: 'inconclusive',
    deltaMean: 0,
    timestamp: `2026-12-28T0${i}:00:00Z`,
  })),
})

describe('attemptProgress（VAS 类进度）', () => {
  it('取 postScores 均值 / 100 并 clamp 到 [0,1]', () => {
    expect(attemptProgress({ postScores: [80, 90] })).toBeCloseTo(0.85)
    expect(attemptProgress({ postScores: [120] })).toBe(1)
    expect(attemptProgress({ postScores: [-5] })).toBe(0)
  })

  it('无可用分时退回逐题 post 通过率均值；不可测 ⇒ null', () => {
    const p = attemptProgress({
      postScores: [],
      taskEvidence: [
        { id: 'a', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 2 },
        { id: 'b', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
        { id: 'bad', basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 },
      ],
    })
    expect(p).toBeCloseTo((0.5 + 1) / 2)
    expect(attemptProgress({})).toBeNull()
    expect(attemptProgress({ postScores: [NaN] })).toBeNull()
  })
})

describe('computeAdvancement（EGAR 与转场位置标准化）', () => {
  it('skill 序列按时间序算 EGAR；单个位置组 <2 条 ⇒ 优势未测得', () => {
    const records = [
      rec('r1', { timestamp: '2026-01-01T00:00:00Z', postScores: [60] }),
      rec('r2', { timestamp: '2026-01-02T00:00:00Z', postScores: [70] }),
      rec('r3', { timestamp: '2026-01-03T00:00:00Z', postScores: [50] }),
    ]
    const report = computeAdvancement(records)
    expect(report.measurableRecords).toBe(3)
    expect(report.excludedRecords).toBe(0)
    expect(report.skill.transitions).toBe(2)
    expect(report.skill.rows[0]!.egar).toBeCloseTo(0.1)
    expect(report.skill.rows[1]!.egar).toBeCloseTo(-0.2)
    expect(report.skill.rows[0]!.position).toBe(0)
    expect(report.skill.rows[1]!.position).toBe(1)
    expect(report.skill.rows[0]!.transitionAdvantage).toBeNull()
    expect(report.skill.meanEgar).toBeCloseTo(-0.05)
    expect(report.skill.effectiveRatio).toBeCloseTo(0.5)
    const p0 = report.skill.positions.find((p) => p.position === 0)!
    expect(p0.count).toBe(1)
    expect(p0.meanEgar).toBeCloseTo(0.1)
    expect(p0.stdEgar).toBeNull() // 单样本方差未测得（不补 0）
    expect(p0.positiveRatio).toBe(1)
  })

  it('同一转场位置跨 trial 组内标准化优势 (EGAR−μ)/(σ+ε)', () => {
    const records = [
      rec('a1', { skillName: 's1', timestamp: '2026-01-01T00:00:00Z', postScores: [60] }),
      rec('a2', { skillName: 's1', timestamp: '2026-01-02T00:00:00Z', postScores: [70] }),
      rec('b1', { skillName: 's2', timestamp: '2026-01-01T00:00:00Z', postScores: [60] }),
      rec('b2', { skillName: 's2', timestamp: '2026-01-02T00:00:00Z', postScores: [90] }),
    ]
    const report = computeAdvancement(records)
    expect(report.skill.trials).toBe(2)
    expect(report.skill.positions).toHaveLength(1)
    expect(report.skill.positions[0]!.count).toBe(2)
    expect(report.skill.positions[0]!.meanEgar).toBeCloseTo(0.2)
    expect(report.skill.positions[0]!.stdEgar).toBeCloseTo(0.1)
    const advantages = report.skill.rows.map((r) => r.transitionAdvantage!)
    expect(advantages[0]).toBeCloseTo(-1, 5)
    expect(advantages[1]).toBeCloseTo(1, 5)
  })

  it('方向序列按 proposalId 精确 join；未匹配计数不推断', () => {
    const records = [
      rec('r1', { timestamp: '2026-01-05T00:00:00Z', postScores: [40] }),
      rec('r2', { timestamp: '2026-01-01T00:00:00Z', postScores: [55] }),
    ]
    const report = computeAdvancement(records, [dir('d1', ['r1', 'missing', 'r2'])])
    expect(report.direction.transitions).toBe(1)
    expect(report.direction.rows[0]!.egar).toBeCloseTo(0.15)
    expect(report.direction.rows[0]!.trialId).toBe('direction:d1')
    expect(report.unmatchedDirectionAttempts).toBe(1)
  })

  it('重复 id 去重；不可测记录排除并计数', () => {
    const records = [
      rec('r1', { postScores: [50] }),
      rec('r1', { postScores: [90] }),
      rec('r2', { postScores: [] }),
    ]
    const report = computeAdvancement(records)
    expect(report.measurableRecords).toBe(1)
    expect(report.excludedRecords).toBe(1)
    expect(report.skill.transitions).toBe(0)
  })
})

describe('formatAdvancementLine / latestPriorAttempt / 报告渲染', () => {
  it('回执单行：正 / 负进展与未测得', () => {
    const pos = formatAdvancementLine({ postScores: [60] }, { postScores: [75] })!
    expect(pos).toContain('经验引导进展（VEL，只读）')
    expect(pos).toContain('EGAR +0.150')
    expect(pos).toContain('正进展 ✅')
    const neg = formatAdvancementLine({ postScores: [80] }, { postScores: [70] })!
    expect(neg).toContain('EGAR -0.100')
    expect(neg).toContain('负进展 ⚠️')
    expect(formatAdvancementLine(null, { postScores: [70] })).toBeNull()
    expect(formatAdvancementLine({ postScores: [60] }, {})).toBeNull()
  })

  it('latestPriorAttempt 取同 skill 上一次可测尝试，排除自身与更晚记录', () => {
    const records = [
      rec('old', { timestamp: '2026-01-01T00:00:00Z', postScores: [50] }),
      rec('prev', { timestamp: '2026-01-02T00:00:00Z', postScores: [60] }),
      rec('self', { timestamp: '2026-01-03T00:00:00Z', postScores: [70] }),
      rec('later', { timestamp: '2026-01-04T00:00:00Z', postScores: [80] }),
      rec('other', { skillName: 'tdd', timestamp: '2026-01-02T12:00:00Z', postScores: [99] }),
      rec('unmeasured', { timestamp: '2026-01-02T18:00:00Z', postScores: [] }),
    ]
    const prior = latestPriorAttempt(records, {
      id: 'self',
      skillName: 'safe-coding',
      timestamp: '2026-01-03T00:00:00Z',
    })
    expect(prior?.id).toBe('prev')
    expect(latestPriorAttempt([], { skillName: 'safe-coding' })).toBeNull()
  })

  it('报告渲染：空输入与正常输出', () => {
    const empty = renderAdvancementReport(computeAdvancement([]))
    expect(empty).toContain('### 📈 经验引导进展（VEL，只读 · 未判定）')
    expect(empty).toContain('暂无可测进度的记录')

    const report = computeAdvancement([
      rec('r1', { timestamp: '2026-01-01T00:00:00Z', postScores: [60] }),
      rec('r2', { timestamp: '2026-01-02T00:00:00Z', postScores: [70] }),
    ])
    const out = renderAdvancementReport(report)
    expect(out).toContain('skill 序列: 1 个 trial')
    expect(out).toContain('EGAR +0.100')
    expect(out).toContain('| 位置 n→n+1 |')
    expect(out).toContain('经验有效率 100%')
  })
})
