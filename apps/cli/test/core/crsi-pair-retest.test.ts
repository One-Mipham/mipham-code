import { describe, it, expect } from 'vitest'
import { computePairRetest, renderPairRetestReport } from '../../src/core/crsi-pair-retest'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['crsi-lessons.md'],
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
    id: 'r1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

describe('crsi-pair-retest', () => {
  it('无已合并决定 ⇒ measured=false；无跨组件/跨载体 ⇒ 无事件', () => {
    const empty = computePairRetest({ decisions: [], records: [] })
    expect(empty.measured).toBe(false)
    expect(renderPairRetestReport(empty)).toContain('未测得')

    const none = computePairRetest({
      decisions: [decision({ id: 'd1', filePath: 'crsi-lessons.md', origin: 'lessons' })],
      records: [record({ id: 'd1', changeSet: ['crsi-lessons.md'] })],
    })
    expect(none.measured).toBe(true)
    expect(none.pairEvents).toBe(0)
    expect(renderPairRetestReport(none)).toContain('无需配对复测')
  })

  it('跨组件装配：有测量 improved ⇒ pair-checked；regressed ⇒ pair-conflict', () => {
    const mixedChangeSet = ['crsi-lessons.md', 'src/core/x.ts'] // prompt + harness
    const checked = computePairRetest({
      decisions: [decision({ id: 'd1', filePath: 'crsi-lessons.md' })],
      records: [record({ id: 'd1', changeSet: mixedChangeSet, verdict: 'improved' })],
    })
    expect(checked.pairEvents).toBe(1)
    expect(checked.events[0]!.crossComponent).toBe(true)
    expect(checked.events[0]!.status).toBe('pair-checked')
    expect(checked.checked).toBe(1)

    const conflict = computePairRetest({
      decisions: [decision({ id: 'd1', filePath: 'crsi-lessons.md' })],
      records: [record({ id: 'd1', changeSet: mixedChangeSet, verdict: 'regressed' })],
    })
    expect(conflict.events[0]!.status).toBe('pair-conflict')
    expect(conflict.conflict).toBe(1)
  })

  it('跨载体相邻合并（advisory → committed）且无测量 ⇒ pair-unchecked', () => {
    const report = computePairRetest({
      decisions: [
        decision({ id: 'd1', filePath: 'crsi-lessons.md', timestamp: '2026-12-01T00:00:00.000Z' }),
        decision({ id: 'd2', filePath: 'src/core/x.ts', timestamp: '2026-12-02T00:00:00.000Z' }),
      ],
      records: [
        record({ id: 'd1', changeSet: ['crsi-lessons.md'] }),
        record({ id: 'd2-other', changeSet: ['src/core/x.ts'] }),
      ],
    })
    expect(report.pairEvents).toBe(1)
    expect(report.events[0]!.decisionId).toBe('d2')
    expect(report.events[0]!.crossCarrier).toBe(true)
    expect(report.events[0]!.status).toBe('pair-unchecked')
    expect(report.unchecked).toBe(1)
  })

  it('无直接测量记录但有同 filePath 的后续测量 ⇒ pair-checked', () => {
    const report = computePairRetest({
      decisions: [
        decision({ id: 'd1', filePath: 'crsi-lessons.md', timestamp: '2026-12-01T00:00:00.000Z' }),
        decision({ id: 'd2', filePath: 'src/core/x.ts', timestamp: '2026-12-02T00:00:00.000Z' }),
      ],
      records: [
        record({
          id: 'r-other',
          timestamp: '2026-12-03T00:00:00.000Z',
          changeSet: ['src/core/x.ts'],
        }),
      ],
    })
    expect(report.events).toHaveLength(1)
    expect(report.events[0]!.decisionId).toBe('d2')
    expect(report.events[0]!.status).toBe('pair-checked')
    expect(report.events[0]!.reason).toMatch(/后续测量/)
  })

  it('渲染包含统计与只读声明', () => {
    const report = computePairRetest({
      decisions: [decision({ id: 'd1', filePath: 'crsi-lessons.md' })],
      records: [
        record({ id: 'd1', changeSet: ['crsi-lessons.md', 'src/core/x.ts'], verdict: 'regressed' }),
      ],
    })
    const text = renderPairRetestReport(report)
    expect(text).toContain('pair 复测标记')
    expect(text).toContain('pair-conflict 1')
    expect(text).toContain('不进闸门')
  })
})
