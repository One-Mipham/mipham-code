import { describe, it, expect } from 'vitest'
import {
  computeCaptureByCategory,
  assessCategoryCapture,
  type CategoryCapture,
} from '../../src/core/capture-rate'

const tasks = [
  { id: 'g1', category: 'test-driven' as const },
  { id: 'g2', category: 'test-driven' as const },
  { id: 'j1', category: 'judgment' as const },
]
const r = (id: string, passed: boolean) => ({ id, passed })

describe('computeCaptureByCategory', () => {
  it('按类别分组并复用捕获率；n = 可计配对', () => {
    const off = [r('g1', false), r('g2', false), r('j1', false)]
    const on = [r('g1', false), r('g2', false), r('j1', true)]
    const cats = computeCaptureByCategory(tasks, off, on, 1)
    const td = cats.find((c) => c.category === 'test-driven')!
    const jd = cats.find((c) => c.category === 'judgment')!
    expect(td.capture.rate).toBe(0)
    expect(td.capture.tasksUsed).toBe(2)
    expect(jd.capture.rate).toBe(1)
    expect(jd.capture.tasksUsed).toBe(1)
  })
  it('无 headroom 的题不冒充样本：tasksUsed < tasksTotal', () => {
    const off = [r('g1', true), r('g2', false), r('j1', false)]
    const on = [r('g1', true), r('g2', true), r('j1', true)]
    const td = computeCaptureByCategory(tasks, off, on, 1).find(
      (c) => c.category === 'test-driven',
    )!
    expect(td.capture.tasksUsed).toBe(1)
    expect(td.capture.tasksTotal).toBe(2)
    expect(td.capture.noHeadroom).toEqual(['g1'])
  })
})

describe('assessCategoryCapture', () => {
  const cat = (
    category: 'test-driven' | 'judgment',
    rate: number | null,
    used: number,
  ): CategoryCapture => ({
    category,
    tasksTotal: used,
    capture: {
      rate,
      tasksUsed: used,
      tasksTotal: used,
      noHeadroom: [],
      dropped: [],
      allFail: [],
      numerator: 0,
      denominator: 0,
      ci: null,
    },
    offMean: null,
    onMean: null,
  })

  it('全部可计且样本足 ⇒ 指出最低类，underpowered=false', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', 0.5, 6)])
    expect(a.lowest).toEqual(['test-driven'])
    expect(a.underpowered).toBe(false)
    expect(a.unreadable).toEqual([])
  })
  it('并列 ⇒ 两个都列', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.4, 5), cat('judgment', 0.4, 5)])
    expect(a.lowest.sort()).toEqual(['judgment', 'test-driven'])
  })
  it('任一类 n<5 ⇒ underpowered=true（仍给 lowest）', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', 0.5, 2)])
    expect(a.lowest).toEqual(['test-driven'])
    expect(a.underpowered).toBe(true)
  })
  it('任一类无率 ⇒ unreadable，且不出 lowest', () => {
    const a = assessCategoryCapture([cat('test-driven', 0.2, 5), cat('judgment', null, 2)])
    expect(a.unreadable).toEqual(['judgment'])
    expect(a.lowest).toEqual([])
  })
})
