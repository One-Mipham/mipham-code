import { describe, it, expect } from 'vitest'
import {
  computeTransferMatrix,
  renderTransferMatrixReport,
  TRANSFER_MATRIX_CATEGORIES,
} from '../../src/core/crsi-transfer-matrix'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { PerformanceTaskCategory, TaskEvidence } from '../../src/core/task-performance'

const ev = (id: string, base: [number, number], post: [number, number]): TaskEvidence => ({
  id,
  basePass: base[0],
  baseSeen: base[1],
  postPass: post[0],
  postSeen: post[1],
})

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-27T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [80],
    postScores: [85],
    deltaMean: 5,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

const tasks: Array<{ id: string; category: PerformanceTaskCategory }> = [
  { id: 'a1', category: 'test-driven' },
  { id: 'a2', category: 'bug-fix' },
  { id: 'b1', category: 'test-driven' },
]

describe('computeTransferMatrix（RSIBench 源域 × 目标域）', () => {
  it('按源 skill × 目标类别聚合两臂通过率差；缺格为 null、不补 0', () => {
    const records = [
      rec({
        id: 'r1',
        taskEvidence: [ev('a1', [0, 5], [5, 5]), ev('a2', [5, 5], [4, 5])],
      }),
      rec({
        id: 'r2',
        taskEvidence: [ev('a1', [2, 4], [4, 4])],
      }),
      rec({
        id: 'r3',
        skillName: 'tdd',
        taskEvidence: [ev('b1', [5, 5], [5, 5])],
      }),
      rec({ id: 'ignored-unknown-task', taskEvidence: [ev('zzz', [0, 5], [5, 5])] }),
      rec({ id: 'ignored-no-post', taskEvidence: [ev('a1', [2, 2], [0, 0])] }),
    ]
    const report = computeTransferMatrix(records, tasks)
    expect(report.rows.map((r) => r.sourceSkill)).toEqual(['safe-coding', 'tdd'])
    const safe = report.rows[0]!
    expect(safe.cells['test-driven']).toEqual({
      deltaMean: 75,
      observations: 2,
      records: 2,
    })
    expect(safe.cells['bug-fix'].deltaMean).toBeCloseTo(-20)
    expect(safe.cells['bug-fix'].observations).toBe(1)
    expect(safe.cells['bug-fix'].records).toBe(1)
    expect(safe.cells.judgment.deltaMean).toBeNull()
    expect(safe.coveredCategories).toBe(2)
    expect(safe.rowMean).toBeCloseTo((75 + -20) / 2)
    const tdd = report.rows[1]!
    expect(tdd.cells['test-driven'].deltaMean).toBe(0)
    expect(tdd.cells['bug-fix'].deltaMean).toBeNull()
    expect(report.measuredCells).toBe(3)
    expect(report.overallMean).toBeCloseTo((75 - 20 + 0) / 3)
  })

  it('未标 skill 归入（未标 skill）；渲染表格与未测得提示', () => {
    const records = [
      rec({
        id: 'r1',
        skillName: undefined,
        taskEvidence: [ev('a1', [1, 2], [2, 2])],
      }),
    ]
    const report = computeTransferMatrix(records, tasks)
    expect(report.rows[0]!.sourceSkill).toBe('（未标 skill）')
    const out = renderTransferMatrixReport(report)
    expect(out).toContain('### 跨域迁移矩阵（RSIBench，只读 · 未判定）')
    expect(out).toContain('| 源域 \\ 目标域 |')
    expect(out).toContain('（未标 skill）')
    expect(out).toContain('+50.0')
    expect(out).toContain('—')
    expect(out).toContain('覆盖 1/3')
    expect(TRANSFER_MATRIX_CATEGORIES).toEqual(['test-driven', 'bug-fix', 'judgment'])
  })

  it('空输入 ⇒ 未测得', () => {
    const report = computeTransferMatrix([], tasks)
    expect(report.rows).toEqual([])
    expect(report.overallMean).toBeNull()
    expect(renderTransferMatrixReport(report)).toContain('暂无带 taskEvidence 的可计记录')
  })
})
