import { describe, it, expect } from 'vitest'
import {
  routeFailure,
  formatFailureRouting,
  formatRoutingAdvice,
} from '../../src/core/failure-routing'
import type { FailureComposition } from '../../src/core/task-performance'

const c = (passed: number, wrong: number, truncated = 0, uncertain = 0): FailureComposition => ({
  passed,
  wrong,
  truncated,
  uncertain,
  seen: passed + wrong,
})

describe('routeFailure', () => {
  it('returns null when either arm is absent (absent ≠ flat)', () => {
    expect(routeFailure(undefined, c(3, 1))).toBeNull()
    expect(routeFailure(c(3, 1), undefined)).toBeNull()
  })

  it('routes instrument when any uncertain present', () => {
    expect(routeFailure(c(3, 1), c(3, 1, 0, 1))?.route).toBe('instrument')
  })

  it('routes instrument when truncation did not decrease', () => {
    expect(routeFailure(c(3, 1, 2), c(3, 1, 2))?.route).toBe('instrument')
    expect(routeFailure(c(3, 1, 2), c(3, 1, 3))?.route).toBe('instrument')
  })

  it('routes harness-fixable when wrong decreased without shrinking the pool', () => {
    const r = routeFailure(c(3, 4), c(5, 2))
    expect(r?.route).toBe('harness-fixable')
    expect(r?.source).toBe('rule')
    expect(r?.behavioral.wrongDelta).toBe(-2)
  })

  it('does NOT call harness-fixable when the pool shrank', () => {
    // seen 12 → 9（分母缩水），wrong 5 → 4 不算「修好」
    expect(routeFailure(c(4, 5), c(5, 3))?.route).not.toBe('harness-fixable')
  })

  it('clean arm (0/0) is null — must not fall into model-bound', () => {
    expect(routeFailure(c(5, 0), c(5, 0))).toBeNull()
  })

  it('regression is null — must not be labeled model-bound', () => {
    expect(routeFailure(c(3, 1), c(3, 3))).toBeNull()
  })

  it('all-truncated and not decreasing → instrument (process failure)', () => {
    // 设计 §4.2 规则 3：截断未减少 ⇒ 先修输出上限。
    expect(routeFailure(c(0, 0, 4), c(0, 0, 4))?.route).toBe('instrument')
  })

  it('all-truncated but decreasing → null (process improved, no content signal)', () => {
    expect(routeFailure(c(0, 0, 4), c(0, 0, 2))).toBeNull()
  })

  it('churn (wrong equal but separated counts) is null', () => {
    expect(routeFailure(c(3, 2), c(3, 2), { brokenSeparated: 1 })).toBeNull()
    expect(routeFailure(c(3, 2), c(3, 2), { fixedSeparated: 1 })).toBeNull()
  })

  it('routes model-bound only for strict equal wrong > 0 with measured pool', () => {
    const r = routeFailure(c(3, 2), c(3, 2))
    expect(r?.route).toBe('model-bound')
    expect(r?.behavioral.wrongDelta).toBe(0)
  })

  it('truncation decreased while wrong unchanged → null (process improved, not "no movement")', () => {
    // baseline 4 pass / 4 wrong / 8 truncated → post 12 pass / 4 wrong / 0 truncated
    // 截断被解决，分数可能真提升；不能仅凭 wrong 不变就判 model-bound。
    expect(routeFailure(c(4, 4, 8), c(12, 4, 0))).toBeNull()
  })

  it('null-model gate failure suppresses routing', () => {
    expect(routeFailure(c(3, 2), c(3, 2), { nullModelGateFailed: true })).toBeNull()
  })
})

describe('formatFailureRouting', () => {
  it('returns null for null routing', () => {
    expect(formatFailureRouting(null)).toBeNull()
  })
  it('renders each route with a distinct marker', () => {
    const mk = (route: 'harness-fixable' | 'model-bound' | 'instrument') => ({
      route,
      behavioral: { wrongDelta: 0, truncatedDelta: 0, seenDelta: 0 },
      source: 'rule' as const,
      reason: 'r',
    })
    expect(formatFailureRouting(mk('harness-fixable'))).toContain('harness')
    expect(formatFailureRouting(mk('model-bound'))).toContain('model')
    expect(formatFailureRouting(mk('instrument'))).toContain('instrument')
  })
})

describe('formatRoutingAdvice', () => {
  const mk = (route: 'harness-fixable' | 'model-bound' | 'instrument') => ({
    route,
    behavioral: { wrongDelta: 0, truncatedDelta: 0, seenDelta: 0 },
    source: 'rule' as const,
    reason: 'r',
  })
  it('model-bound → 建议人工 reject', () => {
    expect(formatRoutingAdvice(mk('model-bound'))).toContain('建议人工 reject')
  })
  it('其他 route → null', () => {
    expect(formatRoutingAdvice(mk('harness-fixable'))).toBeNull()
    expect(formatRoutingAdvice(mk('instrument'))).toBeNull()
  })
  it('null → null', () => {
    expect(formatRoutingAdvice(null)).toBeNull()
  })
})
