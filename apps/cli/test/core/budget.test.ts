import { describe, it, expect } from 'vitest'
import { CostBudget } from '../../src/core/budget'
import type { PriceBook } from '../../src/providers/pricing'

/**
 * 会话费用闸。
 *
 * 设计判据是「算不出钱就不放行」：设了帽子却无法计价的请求一律拒绝并说明原因，
 * 而不是按 0 计、让帽子永远不触发。四桶里任何一桶缺单价都算计价不完整。
 *
 * 币种不做换算：价格表的币种由用户决定（CNY 是国内平台账单口径），帽子必须
 * 指明同一币种；对不上就拒绝，而不是按某个汇率硬比。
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
const cap = (amount: number, currency: 'USD' | 'CNY' = 'USD') => ({ amount, currency })

describe('CostBudget.check', () => {
  it('帽子以下、可计价 ⇒ 放行', () => {
    const budget = new CostBudget(cap(5), BOOK)
    expect(budget.check('test', 'model')).toBeNull()
  })

  it('已花到帽子 ⇒ 拒绝，并说明上限与已花', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.record('test', 'model', { ...ZERO, inputTokens: 500_000 }) // $5
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('$5')
    expect(block!.message).toContain('cap')
  })

  it('没有该模型单价 ⇒ 拒绝（帽子无法执行），并指向 pricing.json', () => {
    const budget = new CostBudget(cap(5), BOOK)
    const block = budget.check('test', 'unknown-model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('test/unknown-model')
    expect(block!.message).toContain('pricing.json')
  })

  it('价格币种与帽子不一致 ⇒ 拒绝（两个方向都不做汇率换算）', () => {
    const usdCap = new CostBudget(cap(5, 'USD'), bookWith({ ...completeEntry, currency: 'CNY' }))
    expect(usdCap.check('test', 'model')!.message).toContain('CNY')

    const cnyCap = new CostBudget(cap(70, 'CNY'), bookWith({ ...completeEntry, currency: 'USD' }))
    expect(cnyCap.check('test', 'model')!.message).toContain('USD')
  })

  it('CNY 价格表 + CNY 帽子 ⇒ 正常放行并记账', () => {
    const budget = new CostBudget(cap(70, 'CNY'), bookWith({ ...completeEntry, currency: 'CNY' }))
    expect(budget.check('test', 'model')).toBeNull()
    budget.record('test', 'model', { ...ZERO, inputTokens: 1_000_000 }) // ¥10
    expect(budget.status().spent).toBe(10)
    expect(budget.status().currency).toBe('CNY')
  })

  it('缓存单价缺失 ⇒ 拒绝，并点名缺哪几项', () => {
    const { cacheReadPerM: _r, cacheWritePerM: _w, ...noCache } = completeEntry
    const budget = new CostBudget(cap(5), bookWith(noCache))
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('cacheReadPerM')
    expect(block!.message).toContain('cacheWritePerM')
  })

  it('价格文件本身读不出 ⇒ 拒绝信息带上文件错误', () => {
    const budget = new CostBudget(cap(5), { providers: {} }, '~/.mipham/pricing.json: bad JSON')
    const block = budget.check('test', 'model')
    expect(block).not.toBeNull()
    expect(block!.message).toContain('bad JSON')
  })
})

describe('CostBudget.record / status', () => {
  it('按四桶累计；status 给出剩余额度', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.record('test', 'model', {
      inputTokens: 100_000, // $1
      outputTokens: 100_000, // $2
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
    const status = budget.status()
    expect(status.spent).toBe(3)
    expect(status.remaining).toBe(2)
    expect(status.exceeded).toBe(false)
  })

  it('超支后 remaining 归零、exceeded 为真', () => {
    const budget = new CostBudget(cap(1), BOOK)
    budget.record('test', 'model', { ...ZERO, inputTokens: 200_000 }) // $2
    const status = budget.status()
    expect(status.spent).toBe(2)
    expect(status.remaining).toBe(0)
    expect(status.exceeded).toBe(true)
  })

  it('没有单价的记录不计入（check 已挡住，这里是不变量）', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.record('test', 'unknown-model', { ...ZERO, inputTokens: 1_000_000 })
    expect(budget.status().spent).toBe(0)
  })

  it('币种不同的记录不计入（不受 check 之外调用方的影响）', () => {
    const budget = new CostBudget(cap(5, 'USD'), bookWith({ ...completeEntry, currency: 'CNY' }))
    budget.record('test', 'model', { ...ZERO, inputTokens: 1_000_000 })
    expect(budget.status().spent).toBe(0)
  })
})

describe('CostBudget 结转（上一个 daemon 进程的花费）', () => {
  it('结转金额进 status 并参与闸门：跨进程的帽子不是从 0 开始', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.seed(4)
    expect(budget.status()).toMatchObject({ spent: 4, remaining: 1, exceeded: false })

    budget.record('test', 'model', {
      inputTokens: 100_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })
    // 结转 4 + 本轮 1（10 USD/M × 0.1M）= 5 ⇒ 到达帽子
    expect(budget.status().exceeded).toBe(true)
    expect(budget.check('test', 'model')).not.toBeNull()
  })

  it('负数 / 非数不结转（坏账本不许给帽子注水或减负）', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.seed(Number.NaN)
    budget.seed(-3)
    expect(budget.status().spent).toBe(0)
  })

  it('正对照：不结转时 spent 仍是 0（上述断言不是恒真）', () => {
    const budget = new CostBudget(cap(5), BOOK)
    budget.seed(0)
    expect(budget.status()).toMatchObject({ spent: 0, exceeded: false })
  })
})
