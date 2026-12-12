import { describe, it, expect } from 'vitest'
import { loadPerformanceTasks, judgeGeneratedCode } from '../../src/core/task-performance'

/**
 * 任务电池完整性守卫。
 *
 * 两条都是「仪器自证」：题数不对 ⇒ 捕获率的分母变了；参考解过不了自己的冻结测试
 * ⇒ 上界不是 100，`(on−off)/(100−off)` 悄悄变成一个错的数。
 */
describe('任务电池完整性', () => {
  const tasks = loadPerformanceTasks({ pool: 'all' })

  it('共 20 题，id 唯一', () => {
    expect(tasks).toHaveLength(20)
    expect(new Set(tasks.map((t) => t.id)).size).toBe(20)
  })

  it('每组题数（untagged 5 / safe-coding 9 / tdd 6）', () => {
    const counts = new Map<string, number>()
    for (const t of tasks) {
      const key = t.skill ?? 'untagged'
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    expect(Object.fromEntries(counts)).toEqual({ untagged: 5, 'safe-coding': 9, tdd: 6 })
  })

  it('按 kind 自证：generate 参考解过冻结测试；select 恰好一个候选过隐藏套件', () => {
    for (const t of tasks) {
      if (t.kind === 'select') {
        const labels = t.options.map((o) => o.label)
        expect(new Set(labels).size, t.id).toBe(labels.length)
        expect(labels, t.id).toContain(t.correct)
        for (const o of t.options) {
          const visible = judgeGeneratedCode(t.visibleTestCode, o.code)
          expect(visible.passed, `${t.id}/${o.label} visible: ${visible.detail ?? ''}`).toBe(true)
        }
        const passing = t.options
          .filter((o) => judgeGeneratedCode(t.testCode, o.code).passed)
          .map((o) => o.label)
        expect(passing, t.id).toEqual([t.correct])
      } else {
        expect(typeof t.oracleCode, t.id).toBe('string')
        expect(t.oracleCode.length, t.id).toBeGreaterThan(0)
        const verdict = judgeGeneratedCode(t.testCode, t.oracleCode)
        expect(verdict.passed, `${t.id}: ${verdict.detail ?? ''}`).toBe(true)
      }
    }
  })

  it('select 的正确 label 至少覆盖 A 与 B 各一次', () => {
    const labels = new Set(
      tasks.filter((t) => t.kind === 'select').map((t) => (t.kind === 'select' ? t.correct : '')),
    )
    expect(labels.has('A')).toBe(true)
    expect(labels.has('B')).toBe(true)
  })
})

describe('sealed 池与选择路径隔离', () => {
  it('缺省只返回 gate 池；sealed 不在其中', () => {
    const gate = loadPerformanceTasks()
    const sealed = loadPerformanceTasks({ pool: 'sealed' })
    expect(sealed.length).toBeGreaterThanOrEqual(1)
    const gateIds = new Set(gate.map((t) => t.id))
    expect(sealed.some((t) => gateIds.has(t.id))).toBe(false)
  })

  it('每题显式声明 split（缺省即隐式，不做猜测）', () => {
    for (const t of loadPerformanceTasks({ pool: 'all' })) {
      expect(t.split === 'gate' || t.split === 'sealed', t.id).toBe(true)
    }
  })

  it('分组池形（safe-coding 8 gate + 1 sealed，其余 4/5 + 1）', () => {
    const gateCounts: Array<[string | undefined, number]> = [
      [undefined, 4],
      ['safe-coding', 8],
      ['tdd', 5],
    ]
    for (const [group, gateCount] of gateCounts) {
      const gate = loadPerformanceTasks().filter((t) => t.skill === group)
      const sealed = loadPerformanceTasks({ pool: 'sealed' }).filter((t) => t.skill === group)
      expect(gate, String(group)).toHaveLength(gateCount)
      expect(sealed, String(group)).toHaveLength(1)
    }
  })
})
