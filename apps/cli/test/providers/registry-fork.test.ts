import { describe, it, expect, vi } from 'vitest'
import type { StreamChunk } from '@mipham/shared'
import { ProviderRegistry } from '../../src/providers/registry'
import type { ChatRequest, ProviderInstance } from '../../src/providers/registry'
import { CostBudget } from '../../src/core/budget'
import type { PriceBook } from '../../src/providers/pricing'

/**
 * `fork()` 的存在理由：daemon 一个进程服务多个会话，而 registry 的「当前
 * provider/model」是**每会话**状态。共享它时，建第二个会话（或 B 会话里的一次
 * provider 回退）会把 A 会话下一次请求的模型静默换掉 —— 服务端不会有任何报错。
 *
 * fork 只分叉选择；provider 实例、默认 provider、registry 级预算都共享（那些
 * 本来就该是进程级的）。
 */

function provider(id: string, calls: { n: number }): ProviderInstance {
  return {
    config: {
      id,
      name: id,
      protocol: 'openai-compatible',
      apiKey: 'key',
      models: [
        {
          id: `${id}-model`,
          name: `${id} model`,
          providerId: id,
          contextWindow: 1000,
          maxOutput: 100,
          vision: false,
          status: 'active',
        },
      ],
    },
    chat: vi.fn(async function* (_req: ChatRequest) {
      calls.n++
      yield { type: 'text', content: `hello from ${id}` } as StreamChunk
      yield { type: 'stop' } as StreamChunk
    }),
    listModels: async () => [],
    healthCheck: async () => true,
  }
}

function makeTemplate() {
  const alphaCalls = { n: 0 }
  const betaCalls = { n: 0 }
  const template = new ProviderRegistry([], 'alpha', 'alpha-model')
  template.register('alpha', provider('alpha', alphaCalls))
  template.register('beta', provider('beta', betaCalls))
  return { template, alphaCalls, betaCalls }
}

async function textOf(registry: ProviderRegistry): Promise<string> {
  let out = ''
  for await (const chunk of registry.chat({ model: 'ignored', messages: [] })) {
    if (chunk.type === 'text') out += chunk.content ?? ''
  }
  return out
}

describe('ProviderRegistry.fork', () => {
  it('每个 fork 有自己的选择：建第二个会话不会改掉第一个的 provider', async () => {
    const { template, alphaCalls, betaCalls } = makeTemplate()

    const a = template.fork('alpha', 'alpha-model')
    // Building the second session used to move the *shared* registry's active
    // provider; `a`'s next request then left from beta.
    const b = template.fork('beta', 'beta-model')

    expect(a.getActive().config.id).toBe('alpha')
    expect(b.getActive().config.id).toBe('beta')
    expect(await textOf(a)).toBe('hello from alpha')
    expect(await textOf(b)).toBe('hello from beta')
    expect(alphaCalls.n).toBe(1)
    expect(betaCalls.n).toBe(1)
  })

  it('switchProvider 只动自己，不动兄弟与模板', () => {
    const { template } = makeTemplate()
    const a = template.fork('alpha', 'alpha-model')
    const b = template.fork('beta', 'beta-model')

    a.switchProvider('beta', 'beta-model')
    b.switchProvider('alpha', 'alpha-model')

    expect(a.getActive().config.id).toBe('beta')
    expect(b.getActive().config.id).toBe('alpha')
    // The template still holds the value it was constructed with.
    expect(template.getActive().config.id).toBe('alpha')
    expect(template.getActiveModel()).toBe('alpha-model')
  })

  it('provider 实例与默认 provider 共享（不是复制）', () => {
    const { template } = makeTemplate()
    const fork = template.fork('beta', 'beta-model')
    expect(fork.get('alpha')).toBe(template.get('alpha'))
    expect(fork.getDefaultProviderId()).toBe(template.getDefaultProviderId())
    expect(fork.listIds().sort()).toEqual(template.listIds().sort())
  })

  it('registry 级预算随 fork 继承（总额是进程级，不是每会话一份）', async () => {
    const { template } = makeTemplate()
    const book: PriceBook = {
      providers: {
        alpha: {
          'alpha-model': {
            currency: 'USD',
            inputPerM: 1,
            outputPerM: 1,
            cacheReadPerM: 0,
            cacheWritePerM: 0,
          },
        },
      },
    }
    const budget = new CostBudget({ amount: 10, currency: 'USD' }, book)
    template.setBudget(budget)

    const fork = template.fork('beta', 'beta-model')
    // The fork's selection is beta, which has no price — so price it via alpha
    // first: switch the fork, then chat.
    fork.switchProvider('alpha', 'alpha-model')
    for await (const chunk of fork.chat({
      model: 'alpha-model',
      messages: [],
    })) {
      if (chunk.type === 'usage') break
    }

    // The provider above streams no usage; the estimate path still charges.
    expect(budget.status().spent).toBeGreaterThan(0)
  })
})
