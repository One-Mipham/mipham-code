import { describe, it, expect } from 'vitest'
import {
  computeRejectedReentry,
  renderRejectedReentryReport,
} from '../../src/core/crsi-rejected-reentry'
import type { CrsiDecision } from '../../src/core/improvement-track'

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'human',
    decision: 'rejected',
    origin: 'prose',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

describe('crsi-rejected-reentry', () => {
  it('无拒绝决定或无已合并决定 ⇒ measured=false', () => {
    const noRejected = computeRejectedReentry({
      decisions: [decision({ id: 'm1', decision: 'approved', outcome: 'merged' })],
    })
    expect(noRejected.measured).toBe(false)
    expect(renderRejectedReentryReport(noRejected)).toContain('未测得')

    const noMerged = computeRejectedReentry({ decisions: [decision({ id: 'r1' })] })
    expect(noMerged.measured).toBe(false)
  })

  it('拒绝描述逐字出现在后续已合并决定 ⇒ exact 命中', () => {
    const report = computeRejectedReentry({
      decisions: [
        decision({ id: 'r1', description: 'add-headroom-check-lesson' }),
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: 'add-headroom-check-lesson',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(report.measured).toBe(true)
    expect(report.reentryEvents).toBe(1)
    expect(report.events[0]).toMatchObject({
      rejectedId: 'r1',
      mergedId: 'm1',
      match: 'exact',
      similarity: 1,
    })
  })

  it('字符二元组 Jaccard ≥ 0.8 且非逐字 ⇒ jaccard 命中', () => {
    const report = computeRejectedReentry({
      decisions: [
        decision({
          id: 'r1',
          description: '修复测试驱动开发技能在单文件生成任务里重复生成测试文件的问题',
        }),
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: '修复测试驱动开发技能在单文件生成任务里重复声明测试文件的问题',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(report.reentryEvents).toBe(1)
    expect(report.events[0]!.match).toBe('jaccard')
    expect(report.events[0]!.similarity).toBeGreaterThanOrEqual(0.8)
  })

  it('更早的已合并决定不算再进入；不同文本不命中', () => {
    const earlier = computeRejectedReentry({
      decisions: [
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: 'same text here',
        }),
        decision({
          id: 'r1',
          description: 'same text here',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(earlier.reentryEvents).toBe(0)

    const unrelated = computeRejectedReentry({
      decisions: [
        decision({ id: 'r1', description: '修复重复测试文件生成' }),
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: '调整代码审查提示词的分段顺序',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(unrelated.reentryEvents).toBe(0)
    expect(renderRejectedReentryReport(unrelated)).toContain('0 命中')
  })

  it('拒绝决定无文本 ⇒ rejectedWithText 计数为 0（未测得，不编造）', () => {
    const report = computeRejectedReentry({
      decisions: [
        decision({ id: 'r1' }),
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: 'some merged description',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(report.rejectedTotal).toBe(1)
    expect(report.rejectedWithText).toBe(0)
    expect(report.reentryEvents).toBe(0)
    expect(renderRejectedReentryReport(report)).toContain('无文本')
  })

  it('同 id 后写覆盖，渲染含标题与只读声明', () => {
    const report = computeRejectedReentry({
      decisions: [
        decision({ id: 'r1', description: 'old description text' }),
        decision({
          id: 'r1',
          description: 'add-headroom-check-lesson',
          timestamp: '2026-12-01T00:00:00.000Z',
        }),
        decision({
          id: 'm1',
          decision: 'approved',
          outcome: 'merged',
          description: 'add-headroom-check-lesson',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
    })
    expect(report.rejectedTotal).toBe(1)
    expect(report.reentryEvents).toBe(1)
    const text = renderRejectedReentryReport(report)
    expect(text).toContain('再进入')
    expect(text).toContain('不进闸门')
  })
})
