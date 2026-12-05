import { describe, it, expect } from 'vitest'
import type { ProviderConfig, StreamChunk } from '../../src/shared/index.ts'
import type { PriceBook } from '../../src/providers/pricing'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { CostBudget } from '../../src/core/budget'

/**
 * daemon 共享一个 ProviderRegistry 服务多个会话 —— 全局 registry 预算没法按会话记。
 * 会话预算装在**引擎**上，由 `llmChat` 在调用 registry.chat 时按次传入；任何拿到
 * `getChatSeam()` 的组件（子代理 / 工具 / 评审者）都走同一条缝，所以帽子不会因为
 * 请求从哪个入口发起而漏记。
 */

const CONFIG: ProviderConfig = {
  id: 'test',
  name: 'Test',
  protocol: 'openai-compatible',
  apiKey: 'key',
  models: [],
}

const BOOK: PriceBook = {
  providers: {
    test: {
      'test-model': {
        currency: 'USD',
        inputPerM: 1,
        outputPerM: 0,
        cacheReadPerM: 0,
        cacheWritePerM: 0,
      },
    },
  },
}

const usage = (inputTokens = 1_000_000): StreamChunk => ({
  type: 'usage',
  inputTokens,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
})

function makeEngine(): { engine: QueryEngine; chats: () => number } {
  let chats = 0
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    async *chat() {
      chats++
      yield usage()
      yield { type: 'text', content: 'ok' }
      yield { type: 'stop' }
    },
    listModels: async () => [],
    healthCheck: async () => true,
  } as never)

  const engine = new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    new Map(),
    new PermissionSystem('bypassPermissions'),
  )
  return { engine, chats: () => chats }
}

async function collect(engine: QueryEngine): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of engine.process('go')) out.push(chunk)
  return out
}

describe('引擎会话预算', () => {
  it('一回合的用量记进会话预算，`/cost` 读到的也是它', async () => {
    const { engine } = makeEngine()
    const budget = new CostBudget({ amount: 100, currency: 'USD' }, BOOK)
    engine.setSessionBudget(budget)

    await collect(engine)

    expect(engine.getBudgetStatus()).toMatchObject({
      limit: 100,
      currency: 'USD',
      spent: 1,
      exceeded: false,
    })
  })

  it('花到上限后下一次回合不再发出请求，并说明原因', async () => {
    const { engine, chats } = makeEngine()
    engine.setSessionBudget(new CostBudget({ amount: 1, currency: 'USD' }, BOOK))

    await collect(engine)
    expect(chats()).toBe(1)

    const chunks = await collect(engine)
    expect(chats(), '超出帽子后仍打到了 provider').toBe(1)
    expect(
      chunks.some((c) => c.type === 'error' && (c.error ?? '').includes('Session cost cap')),
    ).toBe(true)
  })

  it('交给子代理/工具的 chat 缝走同一条预算（不是另一条无帽子的路）', async () => {
    const { engine, chats } = makeEngine()
    const budget = new CostBudget({ amount: 100, currency: 'USD' }, BOOK)
    engine.setSessionBudget(budget)

    for await (const _ of engine.getChatSeam().chat({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      /* consume */
    }

    expect(chats()).toBe(1)
    expect(budget.status().spent).toBe(1)
  })

  it('没有会话预算时不凭空造一个状态', async () => {
    const { engine } = makeEngine()
    expect(engine.getBudgetStatus()).toBeUndefined()
  })
})
