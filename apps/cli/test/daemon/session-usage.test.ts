import { describe, it, expect } from 'vitest'
import type { UsageSummary } from '../../src/core/usage-tracker'
import type { BudgetStatus } from '../../src/core/budget'
import { sessionUsage } from '../../src/daemon/session-usage'

/**
 * 远程运维要能回答「这个会话花了多少、离帽子还有多远」。数据只在活引擎的内存
 * 里 —— 没建引擎就不该编一个 0 出来，`available: false` 加原因才是诚实的读法。
 */

const SUMMARY: UsageSummary = {
  apiInputTokens: 1000,
  apiOutputTokens: 500,
  apiCacheReadTokens: 2000,
  apiCacheWriteTokens: 100,
  estimatedTokens: 1300,
  tools: { Read: { inputTokens: 600, outputTokens: 100, calls: 2 } },
}

const BUDGET: BudgetStatus = {
  limit: 5,
  currency: 'USD',
  spent: 1.5,
  remaining: 3.5,
  exceeded: false,
}

function engine(budget?: BudgetStatus) {
  return {
    getUsageTracker: () => ({ getSummary: () => SUMMARY }),
    getBudgetStatus: () => budget,
  }
}

describe('sessionUsage', () => {
  it('没有活引擎：available=false 并说清原因，不编造 0', () => {
    const usage = sessionUsage(undefined)
    expect(usage.available).toBe(false)
    expect(usage.reason).toContain('in memory')
    expect(usage.tokens).toBeUndefined()
    expect(usage.budget).toBeUndefined()
  })

  it('有引擎：四个桶 + 估算 + 按工具明细原样带出', () => {
    const usage = sessionUsage(engine())
    expect(usage.available).toBe(true)
    expect(usage.tokens).toEqual({
      input: 1000,
      output: 500,
      cacheRead: 2000,
      cacheWrite: 100,
      estimated: 1300,
    })
    expect(usage.tools).toEqual(SUMMARY.tools)
  })

  it('没配帽子时报 null（与「漏字段」区分开）', () => {
    expect(sessionUsage(engine()).budget).toBeNull()
  })

  it('配了帽子时把状态原样带出', () => {
    expect(sessionUsage(engine(BUDGET)).budget).toEqual(BUDGET)
  })

  it('scope 点名这是内存读数（重建/重启即清零）', () => {
    expect(sessionUsage(engine()).scope).toContain('in-memory')
    expect(sessionUsage(engine()).scope).toContain('restart')
  })
})
