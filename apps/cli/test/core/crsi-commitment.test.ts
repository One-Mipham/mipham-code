import { describe, it, expect } from 'vitest'
import {
  classifyCommitmentAdaptivity,
  renderCommitmentAdaptivityReport,
} from '../../src/core/crsi-commitment'
import type { CrsiDirection } from '../../src/core/crsi-direction'

function direction(over: Partial<CrsiDirection> = {}): CrsiDirection {
  return {
    id: 'd1',
    target: 'timeout: npm',
    correction: 'add retry',
    filePath: 'apps/cli/skills/standard/implement.SKILL.md',
    status: 'open',
    consecutiveRejections: 0,
    attempts: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

describe('crsi-commitment', () => {
  it('统计方向内失败后继续（commit）与结束失败后换方向（adapt）', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        createdAt: '2026-12-01T00:00:00.000Z',
        attempts: [
          { proposalId: 'p1', verdict: 'inconclusive', timestamp: '2026-12-01T01:00:00.000Z' },
          { proposalId: 'p2', verdict: 'improved', timestamp: '2026-12-01T02:00:00.000Z' },
        ],
      }),
      direction({
        id: 'd2',
        createdAt: '2026-12-01T03:00:00.000Z',
        status: 'ended',
        endReason: 'rejection-limit',
        attempts: [
          { proposalId: 'p3', verdict: 'regressed', timestamp: '2026-12-01T04:00:00.000Z' },
        ],
      }),
      direction({
        id: 'd3',
        createdAt: '2026-12-01T05:00:00.000Z',
        attempts: [
          { proposalId: 'p4', verdict: 'improved', timestamp: '2026-12-01T06:00:00.000Z' },
        ],
      }),
    ])
    expect(report.directions).toHaveLength(3)
    const d1 = report.directions.find((r) => r.directionId === 'd1')!
    expect(d1.attempts).toBe(2)
    expect(d1.failures).toBe(1)
    expect(d1.continuedAfterFailure).toBe(1)
    expect(d1.outcome).toBe('improved')
    expect(report.commitEvents).toBe(1)
    expect(report.committedDirections).toBe(1)
    expect(report.adaptEvents).toBe(1)
    expect(report.adaptedDirections).toBe(1)
    expect(report.regime).toBe('mixed')
    expect(report.commitSuccessRate).toBe(1)
    expect(report.adaptSuccessRate).toBe(1)
  })

  it('连续失败后只有继续才算 commit；无事件为 neither', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        attempts: [{ proposalId: 'p1', verdict: 'inconclusive', timestamp: 't' }],
      }),
    ])
    expect(report.commitEvents).toBe(0)
    expect(report.adaptEvents).toBe(0)
    expect(report.regime).toBe('neither')
    expect(report.commitSuccessRate).toBeNull()
    expect(report.adaptSuccessRate).toBeNull()
  })

  it('空方向台账明确未测得（不是 neither）', () => {
    const report = classifyCommitmentAdaptivity([])
    expect(report.directions).toHaveLength(0)
    expect(report.regime).toBe('unmeasured')
    expect(report.reason).toMatch(/未测得/)
  })

  it('已结束的未改善方向之后无同键新方向时不计 adapt', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        status: 'ended',
        endReason: 'explicit',
        attempts: [{ proposalId: 'p1', verdict: 'regressed', timestamp: 't' }],
      }),
    ])
    expect(report.adaptEvents).toBe(0)
    expect(report.regime).toBe('neither')
  })

  it('按 filePath/target 匹配同键，异键不算 adapt', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        status: 'ended',
        endReason: 'explicit',
        filePath: 'a.md',
        attempts: [{ proposalId: 'p1', verdict: 'regressed', timestamp: 't' }],
      }),
      direction({
        id: 'd2',
        filePath: 'b.md',
        createdAt: '2026-12-02T00:00:00.000Z',
        attempts: [{ proposalId: 'p2', verdict: 'improved', timestamp: 't2' }],
      }),
    ])
    expect(report.adaptEvents).toBe(0)
    expect(report.adaptSuccessRate).toBeNull()
  })

  it('提交/切换成功率只按各自分母计算，分母为 0 时 null', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        status: 'ended',
        endReason: 'rejection-limit',
        filePath: 'a.md',
        attempts: [
          { proposalId: 'p1', verdict: 'inconclusive', timestamp: 't1' },
          { proposalId: 'p2', verdict: 'regressed', timestamp: 't2' },
        ],
      }),
    ])
    expect(report.commitEvents).toBe(1)
    expect(report.committedDirections).toBe(1)
    expect(report.commitSuccessRate).toBe(0)
    expect(report.adaptSuccessRate).toBeNull()
  })

  it('渲染包含 regime、计数、成功率与只读纪律', () => {
    const report = classifyCommitmentAdaptivity([
      direction({
        id: 'd1',
        attempts: [
          { proposalId: 'p1', verdict: 'inconclusive', timestamp: 't1' },
          { proposalId: 'p2', verdict: 'improved', timestamp: 't2' },
        ],
      }),
    ])
    const out = renderCommitmentAdaptivityReport(report)
    expect(out).toContain('承诺–适应分类')
    expect(out).toContain('只读')
    expect(out).toContain('commit')
    expect(out).toContain('adapt')
    expect(out).toContain('不进任何闸门')
  })
})
