import { describe, it, expect } from 'vitest'
import {
  computeSignalFreshness,
  renderSignalFreshnessReport,
} from '../../src/core/crsi-signal-freshness'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-02T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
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

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
    timestamp: '2026-12-01T00:00:00.000Z',
    candidateContentHash: 'h1',
    ...over,
  }
}

describe('crsi-signal-freshness', () => {
  it('无记录 ⇒ measured=false；无先前合并 ⇒ fresh（no-prior-merge）', () => {
    const empty = computeSignalFreshness({ records: [], decisions: [] })
    expect(empty.measured).toBe(false)
    expect(renderSignalFreshnessReport(empty)).toContain('未测得')

    const root = computeSignalFreshness({ records: [record()], decisions: [] })
    expect(root.fresh).toBe(1)
    expect(root.events[0]!.reason).toBe('no-prior-merge')
  })

  it('同文件先合并后测量且 baseContentHash == candidateContentHash ⇒ fresh', () => {
    const report = computeSignalFreshness({
      records: [record({ baseContentHash: 'h1' })],
      decisions: [decision()],
    })
    expect(report.fresh).toBe(1)
    expect(report.stale).toBe(0)
    expect(report.events[0]).toMatchObject({
      status: 'fresh',
      reason: 'hash-match',
      priorMergeDecisionId: 'd1',
    })
  })

  it('哈希不匹配 ⇒ stale；对应决定计入 decisionsWithStaleEvidence', () => {
    const report = computeSignalFreshness({
      records: [record({ id: 'd1', baseContentHash: 'h-old' })],
      decisions: [decision()],
    })
    expect(report.stale).toBe(1)
    expect(report.events[0]!.reason).toBe('hash-mismatch')
    expect(report.decisionsWithStaleEvidence).toBe(1)
    expect(report.staleDecisionIds).toEqual(['d1'])
    expect(renderSignalFreshnessReport(report)).toContain('stale')
  })

  it('有先前合并但哈希缺席 ⇒ unmeasured（不当 fresh）', () => {
    const report = computeSignalFreshness({
      records: [record()],
      decisions: [decision()],
    })
    expect(report.unmeasured).toBe(1)
    expect(report.events[0]!.reason).toBe('missing-hash')
  })

  it('parentId 指向已合并决定也构成先前改能力变更', () => {
    const report = computeSignalFreshness({
      records: [
        record({
          changeSet: ['apps/cli/skills/standard/other.SKILL.md'],
          parentId: 'd1',
          baseContentHash: 'h1',
        }),
      ],
      decisions: [decision()],
    })
    expect(report.fresh).toBe(1)
    expect(report.events[0]!.priorMergeDecisionId).toBe('d1')
  })

  it('同 id 记录后写覆盖；渲染含摘要与只读声明', () => {
    const report = computeSignalFreshness({
      records: [
        record({ id: 'r1', baseContentHash: 'h-old' }),
        record({ id: 'r1', baseContentHash: 'h1' }),
      ],
      decisions: [decision()],
    })
    expect(report.records).toBe(1)
    expect(report.fresh).toBe(1)
    const text = renderSignalFreshnessReport(report)
    expect(text).toContain('信号新鲜度')
    expect(text).toContain('不进闸门')
  })
})
