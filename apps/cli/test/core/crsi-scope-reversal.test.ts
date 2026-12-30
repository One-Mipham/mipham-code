import { describe, it, expect } from 'vitest'
import {
  detectScopeReversals,
  renderScopeReversalReport,
  SCOPE_REVERSAL_MAX_LISTED,
} from '../../src/core/crsi-scope-reversal'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { PerformanceTaskCategory, TaskEvidence } from '../../src/core/task-performance'

const ev = (id: string, base: [number, number], post: [number, number]): TaskEvidence => ({
  id,
  basePass: base[0],
  baseSeen: base[1],
  postPass: post[0],
  postSeen: post[1],
})

const tasks: Array<{ id: string; category: PerformanceTaskCategory }> = [
  { id: 'td1', category: 'test-driven' },
  { id: 'bf1', category: 'bug-fix' },
  { id: 'jd1', category: 'judgment' },
]

let seq = 0
function rec(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  seq++
  return {
    id: `s-${seq}`,
    timestamp: `2026-12-28T00:${String(seq).padStart(2, '0')}:00.000Z`,
    skillName: 'safe-coding',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [70],
    postScores: [70],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }
}

describe('detectScopeReversals（RedRSI-Serve 作用域符号反转只读类比）', () => {
  it('一类别正、另一类别负 ⇒ 记一次范围符号反转', () => {
    const r = rec({
      taskEvidence: [ev('td1', [0, 5], [5, 5]), ev('bf1', [5, 5], [0, 5])],
    })
    const s = detectScopeReversals([r], tasks)
    expect(s.recordsWithEvidence).toBe(1)
    expect(s.measurableRecords).toBe(1)
    expect(s.reversalRecords).toBe(1)
    const e = s.reversals[0]!
    expect(e.recordId).toBe(r.id)
    expect(e.positiveCategories).toEqual(['test-driven'])
    expect(e.negativeCategories).toEqual(['bug-fix'])
    expect(e.categories).toHaveLength(2)
  })

  it('所有类别同号（全正 / 全负 / 含 0 无正号）⇒ 不算反转', () => {
    const allPos = rec({
      taskEvidence: [ev('td1', [0, 5], [5, 5]), ev('bf1', [2, 5], [5, 5])],
    })
    const zeroAndNeg = rec({
      taskEvidence: [ev('td1', [5, 5], [5, 5]), ev('bf1', [5, 5], [0, 5])],
    })
    const s = detectScopeReversals([allPos, zeroAndNeg], tasks)
    expect(s.measurableRecords).toBe(2)
    expect(s.reversalRecords).toBe(0)
  })

  it('单类别可计 ⇒ 无法比较符号（singleCategoryRecords）；无 taskEvidence / 未知题不计', () => {
    const single = rec({ taskEvidence: [ev('td1', [0, 5], [5, 5])] })
    const unknown = rec({ taskEvidence: [ev('zzz', [0, 5], [5, 5])] })
    const noSeen = rec({ taskEvidence: [ev('bf1', [0, 0], [0, 0])] })
    const noEvidence = rec({})
    const s = detectScopeReversals([single, unknown, noSeen, noEvidence], tasks)
    expect(s.recordsWithEvidence).toBe(3)
    expect(s.measurableRecords).toBe(1)
    expect(s.singleCategoryRecords).toBe(1)
    expect(s.reversalRecords).toBe(0)
    expect(s.reversals).toEqual([])
  })

  it('反转记录按时间倒序排列，渲染至多列出 10 条并注明省略数', () => {
    const reversals = Array.from({ length: SCOPE_REVERSAL_MAX_LISTED + 2 }, () =>
      rec({
        taskEvidence: [ev('td1', [0, 5], [5, 5]), ev('bf1', [5, 5], [0, 5])],
      }),
    )
    const s = detectScopeReversals(reversals, tasks)
    expect(s.reversalRecords).toBe(SCOPE_REVERSAL_MAX_LISTED + 2)
    for (let i = 1; i < s.reversals.length; i++) {
      expect(s.reversals[i - 1]!.timestamp >= s.reversals[i]!.timestamp).toBe(true)
    }
    const out = renderScopeReversalReport(s)
    expect(out).toContain('只读 · 未判定 · 不进闸门')
    const listed = out.split('\n').filter((l) => l.startsWith('  - '))
    expect(listed).toHaveLength(SCOPE_REVERSAL_MAX_LISTED)
    expect(out).toContain('另有 2 条反转记录未列出')
  })

  it('无可计记录 ⇒ 渲染明示未测得，而不是「无反转」', () => {
    const s = detectScopeReversals([rec({})], tasks)
    const out = renderScopeReversalReport(s)
    expect(s.recordsWithEvidence).toBe(0)
    expect(out).toContain('未测得')
    expect(out).toContain('不补 0')
  })

  it('渲染列出每类 delta 与题数，并给收窄作用域的只读提示', () => {
    const r = rec({
      taskEvidence: [
        ev('td1', [0, 5], [5, 5]),
        ev('bf1', [5, 5], [4, 5]),
        ev('jd1', [5, 5], [5, 5]),
      ],
    })
    const out = renderScopeReversalReport(detectScopeReversals([r], tasks))
    expect(out).toContain('test-driven')
    expect(out).toContain('bug-fix')
    expect(out).toContain('applicableContext')
    expect(out).toContain('不进任何闸门')
  })
})
