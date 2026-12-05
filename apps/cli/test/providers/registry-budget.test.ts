import { describe, it, expect, vi } from 'vitest'
import type { ModelInfo, ProviderConfig, StreamChunk } from '@mipham/shared'
import { ProviderRegistry } from '../../src/providers/registry'
import type { ChatRequest, ProviderInstance } from '../../src/providers/registry'
import { CostBudget } from '../../src/core/budget'
import type { PriceBook } from '../../src/providers/pricing'

/**
 * 费用闸接在 registry 的 chat 出口上 —— 主线、子代理、daemon 会话都走这里。
 * 判据是「挡在请求之前」：被拒时 provider.chat 一次都不能被调用。
 */

function makeConfig(): ProviderConfig {
  return {
    id: 'test',
    name: 'Test',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.test.com/v1',
    apiKey: '${TEST_API_KEY}',
    models: [
      {
        id: 'model',
        name: 'Model',
        providerId: 'test',
        contextWindow: 128_000,
        maxOutput: 8_000,
        vision: false,
        status: 'active',
      },
    ],
  }
}

const BOOK: PriceBook = {
  providers: {
    test: {
      model: {
        currency: 'USD',
        inputPerM: 1,
        outputPerM: 2,
        cacheReadPerM: 0.1,
        cacheWritePerM: 1.25,
      },
    },
  },
}

function makeProvider(chunks: StreamChunk[]): { provider: ProviderInstance; calls: () => number } {
  const chat = vi.fn(async function* (_req: ChatRequest) {
    for (const chunk of chunks) yield chunk
  })
  return {
    provider: {
      config: makeConfig(),
      chat,
      listModels: vi.fn().mockResolvedValue([] as ModelInfo[]),
      healthCheck: vi.fn().mockResolvedValue(true),
    },
    calls: () => chat.mock.calls.length,
  }
}

async function drain(registry: ProviderRegistry, req: ChatRequest): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of registry.chat(req)) out.push(chunk)
  return out
}

const usage = (inputTokens: number, outputTokens = 0, cacheReadTokens = 0): StreamChunk => ({
  type: 'usage',
  inputTokens,
  outputTokens,
  cacheReadTokens,
  cacheWriteTokens: 0,
})

function setup(chunks: StreamChunk[], budget?: CostBudget) {
  const { provider, calls } = makeProvider(chunks)
  const registry = new ProviderRegistry([makeConfig()], 'test', 'model')
  registry.register('test', provider)
  if (budget) registry.setBudget(budget)
  return { registry, calls }
}

describe('ProviderRegistry — 没有费用闸时行为不变', () => {
  it('正常转发 chunk', async () => {
    const { registry, calls } = setup([{ type: 'text', content: 'hi' }, { type: 'stop' }])
    const chunks = await drain(registry, { model: 'model', messages: [] })
    expect(chunks.map((c) => c.type)).toEqual(['text', 'stop'])
    expect(calls()).toBe(1)
  })
})

describe('ProviderRegistry — 费用闸', () => {
  it('花到上限后，下一次请求根本不发出', async () => {
    const budget = new CostBudget({ amount: 1, currency: 'USD' }, BOOK)
    const { registry, calls } = setup(
      [usage(1_000_000), { type: 'text', content: 'hi' }, { type: 'stop' }],
      budget,
    )
    await drain(registry, { model: 'model', messages: [] })
    expect(calls()).toBe(1)
    expect(budget.status().spent).toBe(1)

    const blocked = await drain(registry, { model: 'model', messages: [] })
    expect(calls(), '被拒的请求仍然打到了 provider').toBe(1)
    expect(blocked).toHaveLength(1)
    expect(blocked[0]!.type).toBe('error')
    expect(blocked[0]!.error).toContain('cap')
  })

  it('没有单价的模型：报错且不发请求', async () => {
    const { registry, calls } = setup(
      [{ type: 'text', content: 'hi' }],
      new CostBudget({ amount: 1, currency: 'USD' }, BOOK),
    )
    const chunks = await drain(registry, { model: 'unknown-model', messages: [] })
    expect(calls()).toBe(0)
    expect(chunks[0]!.type).toBe('error')
    expect(chunks[0]!.error).toContain('test/unknown-model')
  })

  it('provider 不上报 usage 时用字符估算计价（否则帽子形同虚设）', async () => {
    const budget = new CostBudget({ amount: 0.0005, currency: 'USD' }, BOOK)
    const { registry, calls } = setup([{ type: 'text', content: 'ok' }, { type: 'stop' }], budget)
    // 4000 字符 ≈ 1000 input token ⇒ $0.001，已越过 0.0005 的帽子。
    await drain(registry, {
      model: 'model',
      messages: [{ role: 'user', content: 'x'.repeat(4000) }],
    })
    expect(budget.status().spent).toBeGreaterThan(0)

    const blocked = await drain(registry, { model: 'model', messages: [] })
    expect(calls()).toBe(1)
    expect(blocked[0]!.type).toBe('error')
  })

  it('估算不计图片 base64（否则一张截图就能撞穿帽子）', async () => {
    const budget = new CostBudget({ amount: 10, currency: 'USD' }, BOOK)
    const { registry } = setup([{ type: 'text', content: 'ok' }, { type: 'stop' }], budget)
    await drain(registry, {
      model: 'model',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'what is this?' },
            {
              type: 'image_url',
              image_url: { url: `data:image/png;base64,${'A'.repeat(1_000_000)}` },
            },
          ],
        },
      ],
    })
    // 13 字符文本 ≈ 3 token ⇒ ≈ $0.000003。按整段 JSON 估会变成 $0.25。
    expect(budget.status().spent).toBeLessThan(0.001)
  })

  it('缓存读按缓存单价入账（不按输入价顶替）', async () => {
    const budget = new CostBudget({ amount: 10, currency: 'USD' }, BOOK)
    const { registry } = setup([usage(0, 0, 1_000_000), { type: 'stop' }], budget)
    await drain(registry, { model: 'model', messages: [] })
    expect(budget.status().spent).toBeCloseTo(0.1, 6)
  })
})

describe('ProviderRegistry — 按调用的预算覆盖（daemon 按会话计）', () => {
  it('覆盖预算独立入账、独立拒绝；registry 自己那份完全不动', async () => {
    const installed = new CostBudget({ amount: 100, currency: 'USD' }, BOOK)
    const { registry, calls } = setup(
      [usage(1_000_000), { type: 'text', content: 'hi' }, { type: 'stop' }],
      installed,
    )
    const session = new CostBudget({ amount: 1, currency: 'USD' }, BOOK)

    const forward = async (budget: CostBudget): Promise<StreamChunk[]> => {
      const out: StreamChunk[] = []
      for await (const chunk of registry.chat({ model: 'model', messages: [] }, budget))
        out.push(chunk)
      return out
    }

    await forward(session)
    expect(session.status().spent).toBe(1)
    expect(installed.status().spent, '按会话的账不能记进 registry 的全局预算').toBe(0)

    const blocked = await forward(session)
    expect(calls(), '超出会话帽子后仍打到了 provider').toBe(1)
    expect(blocked).toHaveLength(1)
    expect(blocked[0]!.type).toBe('error')
    expect(blocked[0]!.error).toContain('Session cost cap')
  })

  it('不给覆盖时仍用 registry 自己那份（既有行为不变）', async () => {
    const installed = new CostBudget({ amount: 1, currency: 'USD' }, BOOK)
    const { registry } = setup(
      [usage(1_000_000), { type: 'text', content: 'hi' }, { type: 'stop' }],
      installed,
    )
    await drain(registry, { model: 'model', messages: [] })
    expect(installed.status().spent).toBe(1)
  })
})
