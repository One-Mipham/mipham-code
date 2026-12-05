import { describe, it, expect } from 'vitest'
import { CostBudget } from '../../src/core/budget'
import type { PriceBook } from '../../src/providers/pricing'

/**
 * 会话费用闸。
 *
 * 设计判据是「算不出钱就不放行」：设了帽子却无法计价的请求一律拒绝并说明原因，
 * 而不是按 0 计、让帽子永远不触发。四桶里任何一桶缺单价都算计价不完整。
 */

const completeEntry = {
  currency: 'USD' as const,
  inputPerM: 10,
  outputPerM: 20,
  cacheReadPerM: 1,
  cacheWritePerM: 12.5,
}

function bookWith(entry: Record<string, unknown>): PriceBook {
  return { providers: { test: { model: entry as never } } }
}

const BOOK = bookWith(completeEntry)
const ZERO = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }

describe('CostBudget.check', () => {
  it('帽子以下、可计价 ⇒ 放行', () => {
    const budget = new CostBudget(5, BOOK)
    expect(budget.check('test', 'model')).toBeNull()
  })

  it('已花到帽子 ⇒ 拒绝，并说明上限与已花', () => {
    const budget = new CostBudget(5, BOOK)
    budget.record('test', 'model', { ...ZERO, inputTokens: 500_000 }) // $5
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('5')
    expect(block!.message).toContain('cap')
  })

  it('没有该模型单价 ⇒ 拒绝（帽子无法执行），并指向 pricing.json', () => {
    const budget = new CostBudget(5, BOOK)
    const block = budget.check('test', 'unknown-model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('test/unknown-model')
    expect(block!.message).toContain('pricing.json')
  })

  it('价格是 CNY ⇒ 拒绝（不做静默汇率换算）', () => {
    const budget = new CostBudget(5, bookWith({ ...completeEntry, currency: 'CNY' }))
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('CNY')
    expect(block!.message).toContain('USD')
  })

  it('缓存单价缺失 ⇒ 拒绝，并点名缺哪几项', () => {
    const { cacheReadPerM: _r, cacheWritePerM: _w, ...noCache } = completeEntry
    const budget = new CostBudget(5, bookWith(noCache))
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('cacheReadPerM')
    expect(block!.message).toContain('cacheWritePerM')
  })

  it('价格文件本身读不出 ⇒ 拒绝信息带上文件错误', () => {
    const budget = new CostBudget(5, { providers: {} }, '~/.mipham/pricing.json: bad JSON')
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('bad JSON')
  })
})

describe('CostBudget.record / status', () => {
  it('按四桶累计；status 给出剩余额度', () => {
    const budget = new CostBudget(5, BOOK)
    budget.record('test', 'model', {
      inputTokens: 100_000, // $1
      outputTokens: 100_000, // $2
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
    const status = budget.status()
    expect(status.spentUsd).toBe(3)
    expect(status.remainingUsd).toBe(2)
    expect(status.exceeded).toBe(false)
  })

  it('超支后 remaining 归零、exceeded 为真', () => {
    const budget = new CostBudget(1, BOOK)
    budget.record('test', 'model', { ...ZERO, inputTokens: 200_000 }) // $2
    const status = budget.status()
    expect(status.spentUsd).toBe(2)
    expect(status.remainingUsd).toBe(0)
    expect(status.exceeded).toBe(true)
  })

  it('没有单价的记录不计入（check 已挡住，这里是不变量）', () => {
    const budget = new CostBudget(5, BOOK)
    budget.record('test', 'unknown-model', { ...ZERO, inputTokens: 1_000_000 })
    expect(budget.status().spentUsd).toBe(0)
  })
})
