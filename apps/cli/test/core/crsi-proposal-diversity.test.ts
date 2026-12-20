import { describe, it, expect } from 'vitest'
import {
  PROPOSAL_SIMILARITY_THRESHOLD,
  PROPOSAL_SATURATION_WINDOW,
  computeProposalDiversity,
  renderProposalDiversityReport,
} from '../../src/core/crsi-proposal-diversity'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const dec = (over: Partial<CrsiDecision> & { id: string }): CrsiDecision =>
  ({
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    timestamp: '2026-12-20T00:00:00Z',
    ...over,
  }) as CrsiDecision

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-20T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

describe('computeProposalDiversity（只读 · Execution-Grounded / Agent0 启发式）', () => {
  it('同 skill 近重复描述计数并按最近窗口判饱和候选', () => {
    const desc = 'add structural probe to read back deliverable'
    const decisions = Array.from({ length: PROPOSAL_SATURATION_WINDOW }, (_, i) =>
      dec({ id: `d${i}`, description: desc, timestamp: `2026-12-20T00:0${i}:00Z` }),
    )
    const report = computeProposalDiversity(decisions, [])
    const row = report.rows[0]!
    expect(row.group).toBe('safe-coding')
    expect(row.proposals).toBe(PROPOSAL_SATURATION_WINDOW)
    expect(row.nearDuplicatePairs).toBeGreaterThan(0)
    expect(row.recentWindow).toBe(PROPOSAL_SATURATION_WINDOW)
    expect(row.recentDuplicates).toBe(PROPOSAL_SATURATION_WINDOW - 1)
    expect(row.saturationHint).toBe(true)
  })

  it('互不相同的提案不算重复、不标饱和', () => {
    const descriptions = [
      'read back the produced artifact before declaring done',
      'expand arithmetic shorthand in the final answer',
      'copy missing source values from the input table',
      'verify file path exists before writing it',
      'check exit code and surface stderr summary',
    ]
    const decisions = descriptions.map((d, i) =>
      dec({ id: `d${i}`, description: d, timestamp: `2026-12-20T00:0${i}:00Z` }),
    )
    const report = computeProposalDiversity(decisions, [])
    const row = report.rows[0]!
    expect(row.nearDuplicatePairs).toBe(0)
    expect(row.recentDuplicates).toBe(0)
    expect(row.saturationHint).toBe(false)
  })

  it('无描述的决定计入 decisionsWithoutDescription，不冒充未重复', () => {
    const report = computeProposalDiversity([dec({ id: 'a' }), dec({ id: 'b' })], [])
    expect(report.rows).toHaveLength(0)
    expect(report.decisionsWithoutDescription).toBe(2)
  })

  it('按 filePath 回退推断 skill（决定没有对应测量记录时）', () => {
    const report = computeProposalDiversity(
      [
        dec({
          id: 'd1',
          filePath: 'apps/cli/skills/standard/research.SKILL.md',
          description: 'abc',
        }),
        dec({
          id: 'd2',
          filePath: 'apps/cli/skills/standard/research.SKILL.md',
          description: 'abd',
        }),
      ],
      [],
    )
    expect(report.rows).toHaveLength(1)
    expect(report.rows[0]!.group).toBe('research')
  })

  it('并列 best vs mean Δ 与判定计数（缺失 deltaMean 的记录计未测得）', () => {
    const decisions = [
      dec({ id: 'd1', description: 'first distinct proposal one' }),
      dec({ id: 'd2', description: 'second distinct proposal two' }),
    ]
    const records = [
      rec({ id: 'd1', deltaMean: 10, verdict: 'inconclusive' }),
      rec({ id: 'd2', deltaMean: 30, verdict: 'improved' }),
      rec({ id: 'd3', deltaMean: Number.NaN, verdict: 'inconclusive' }),
    ]
    const report = computeProposalDiversity(decisions, records)
    const row = report.rows.find((r) => r.group === 'safe-coding')!
    expect(row.measured).toBe(2)
    expect(row.improved).toBe(1)
    expect(row.inconclusive).toBe(1)
    expect(row.meanDelta).toBeCloseTo(20)
    expect(row.bestDelta).toBeCloseTo(30)
    expect(row.bestVsMeanGap).toBeCloseTo(10)
    expect(report.recordsWithoutDelta).toBe(1)
  })

  it('阈值常量：>= 阈值才算近重复', () => {
    expect(PROPOSAL_SIMILARITY_THRESHOLD).toBeGreaterThan(0)
    expect(PROPOSAL_SIMILARITY_THRESHOLD).toBeLessThanOrEqual(1)
  })
})

describe('renderProposalDiversityReport', () => {
  it('渲染行并标明只读与不改判定', () => {
    const decisions = [
      dec({ id: 'd1', description: '第一版提案：读回交付物再声明完成' }),
      dec({ id: 'd2', description: '第二版提案：补齐缺失的源值并核对' }),
    ]
    const text = renderProposalDiversityReport(
      computeProposalDiversity(decisions, [rec({ id: 'd1', deltaMean: 20, verdict: 'improved' })]),
    )
    expect(text).toContain('### 提案多样性与饱和读数（只读 · Execution-Grounded / Agent0 启发式）')
    expect(text).toContain('safe-coding')
    expect(text).toContain('不改判定')
  })

  it('空输入明说未测得', () => {
    const text = renderProposalDiversityReport(computeProposalDiversity([], []))
    expect(text).toContain('未测得')
  })
})
