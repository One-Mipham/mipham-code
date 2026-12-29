import { describe, it, expect } from 'vitest'
import { ContextManager } from '../../src/core/context'
import { QueryEngine } from '../../src/core/engine'
import { resolveAuxiliaryModel } from '../../src/core/auxiliary-models'
import {
  ProviderRegistry,
  type ChatRequest,
  type ProviderInstance,
} from '../../src/providers/registry'
import type { StreamChunk } from '../../src/shared/index.ts'

function provider(id: string, models: string[]): ProviderInstance {
  return {
    config: {
      id,
      name: id,
      protocol: 'openai-compatible' as const,
      apiKey: 'key',
      models: models.map((m) => ({
        id: m,
        name: m,
        providerId: id,
        contextWindow: 128_000,
        maxOutput: 8_000,
        vision: false,
        status: 'active' as const,
      })),
    },
    chat: async function* () {
      yield { type: 'text', content: 'ok' } satisfies StreamChunk
      yield { type: 'stop' } satisfies StreamChunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  }
}

function registry(): ProviderRegistry {
  const reg = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'model-a',
  )
  reg.register('test', provider('test', ['model-a', 'model-b']))
  reg.register('other', provider('other', ['small-model']))
  return reg
}

function longContext(): ContextManager {
  const ctx = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
  for (let i = 0; i < 31; i++) {
    ctx.addMessage({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `message ${i} ${'x'.repeat(80)}`,
    })
  }
  return ctx
}

describe('resolveAuxiliaryModel', () => {
  it('returns trimmed provider/model and ignores malformed entries', () => {
    expect(
      resolveAuxiliaryModel(
        { compaction: { provider: ' other ', model: ' small ' } },
        'compaction',
      ),
    ).toEqual({ provider: 'other', model: 'small' })
    expect(resolveAuxiliaryModel({ critique: { model: 'm' } }, 'critique')).toEqual({ model: 'm' })
    expect(resolveAuxiliaryModel({ compaction: { model: '   ' } }, 'compaction')).toBeUndefined()
    expect(resolveAuxiliaryModel(undefined, 'compaction')).toBeUndefined()
    expect(
      resolveAuxiliaryModel({ compaction: 'not-an-object' as never }, 'compaction'),
    ).toBeUndefined()
  })
})

describe('ProviderRegistry explicit provider targeting', () => {
  it('routes a request to the named provider without changing the active selection', async () => {
    const reg = registry()
    const seen: Array<{ provider: string; req: ChatRequest }> = []
    for (const id of ['test', 'other'] as const) {
      const p = reg.get(id)!
      p.chat = async function* (req) {
        seen.push({ provider: id, req })
        yield { type: 'text', content: `${id}:${req.model}` }
        yield { type: 'stop' }
      }
    }
    const chunks: StreamChunk[] = []
    for await (const c of reg.chat({ provider: 'other', model: 'small-model', messages: [] })) {
      chunks.push(c)
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]!.provider).toBe('other')
    expect(chunks.some((c) => c.type === 'text' && c.content === 'other:small-model')).toBe(true)
    expect(reg.getActive().config.id).toBe('test')
    expect(reg.getActiveModel()).toBe('model-a')
  })

  it('yields an error for an unregistered provider instead of falling back silently', async () => {
    const reg = registry()
    const chunks: StreamChunk[] = []
    for await (const c of reg.chat({ provider: 'missing', model: 'x', messages: [] }))
      chunks.push(c)
    expect(
      chunks.some((c) => c.type === 'error' && /missing.*not registered/i.test(c.error ?? '')),
    ).toBe(true)
  })
})

describe('engine auxiliary model routing and compaction hardening', () => {
  function engineWithSeam(
    records: ChatRequest[],
    summaryResponder?: (req: ChatRequest, summaryCall: number) => AsyncGenerator<StreamChunk>,
  ): { engine: QueryEngine; registry: ProviderRegistry; context: ContextManager } {
    const reg = registry()
    const context = longContext()
    const engine = new QueryEngine(reg, context, new Map())
    let summaryCalls = 0
    engine.setLlm({
      chat: (req) => {
        records.push(req)
        if (req.systemPrompt?.includes('conversation summarizer')) {
          summaryCalls += 1
          if (summaryResponder) return summaryResponder(req, summaryCalls)
        }
        return (async function* () {
          yield { type: 'text', content: 'answer' } satisfies StreamChunk
          yield { type: 'stop' } satisfies StreamChunk
        })()
      },
    })
    engine.setupContextSummarizer()
    return { engine, registry: reg, context }
  }

  it('inherits the session reasoning effort on summary requests', async () => {
    const records: ChatRequest[] = []
    const { engine, context } = engineWithSeam(records)
    engine.setEffort('low')
    await context.compact('test')
    const summary = records.find((r) => r.systemPrompt?.includes('conversation summarizer'))
    expect(summary).toBeDefined()
    expect(summary!.effort).toBe('low')
  })

  it('uses config.auxiliaryModels.compaction provider/model when configured', async () => {
    const records: ChatRequest[] = []
    const { engine, context } = engineWithSeam(records)
    engine.setAuxiliaryModels({ compaction: { provider: 'other', model: 'small-model' } })
    await context.compact('test')
    const summary = records.find((r) => r.systemPrompt?.includes('conversation summarizer'))
    expect(summary?.provider).toBe('other')
    expect(summary?.model).toBe('small-model')
  })

  it('falls back to the last answered model after a model switch', async () => {
    const records: ChatRequest[] = []
    const { engine, registry, context } = engineWithSeam(records)
    // Complete one turn on model-a, then switch the session to model-b.
    for await (const _ of engine.process('hello')) {
      // drain
    }
    registry.switchProvider('test', 'model-b')
    records.length = 0
    await context.compact('test')
    const summary = records.find((r) => r.systemPrompt?.includes('conversation summarizer'))
    expect(summary?.provider).toBe('test')
    expect(summary?.model).toBe('model-a')
  })

  it('shrinks and retries a summary request that overflows the model context', async () => {
    const records: ChatRequest[] = []
    const { context } = engineWithSeam(records, (_req, call) => {
      if (call === 1) {
        return (async function* () {
          yield {
            type: 'error',
            error: 'prompt is too long: 250000 tokens > 200000 maximum',
          } satisfies StreamChunk
        })()
      }
      return (async function* () {
        yield { type: 'text', content: 'SHRUNK-SUMMARY' } satisfies StreamChunk
        yield { type: 'stop' } satisfies StreamChunk
      })()
    })
    await context.compact('test')
    const summaryCalls = records.filter((r) => r.systemPrompt?.includes('conversation summarizer'))
    expect(summaryCalls).toHaveLength(2)
    const firstInput = String(summaryCalls[0]!.messages[0]!.content)
    const secondInput = String(summaryCalls[1]!.messages[0]!.content)
    expect(secondInput.length).toBeLessThan(firstInput.length)
    expect(secondInput).toContain('omitted to fit')
    expect(JSON.stringify(context.getMessages()[0]!.content)).toContain('SHRUNK-SUMMARY')
  })

  it('bounds shrink-and-retry attempts when the summary keeps overflowing', async () => {
    const records: ChatRequest[] = []
    const { context } = engineWithSeam(records, () =>
      (async function* () {
        yield {
          type: 'error',
          error: 'context_length_exceeded',
        } satisfies StreamChunk
      })(),
    )
    await context.compact('test')
    const summaryCalls = records.filter((r) => r.systemPrompt?.includes('conversation summarizer'))
    // Initial attempt + 3 shrinks, no unbounded retry loop.
    expect(summaryCalls.length).toBeLessThanOrEqual(4)
    expect(summaryCalls.length).toBeGreaterThan(1)
    expect(JSON.stringify(context.getMessages()[0]!.content)).toContain(
      'Prior conversation context omitted.',
    )
  })

  it('applies auxiliary critique config to the engine self-critique instance', () => {
    const { engine } = engineWithSeam([])
    engine.setAuxiliaryModels({ critique: { provider: 'other', model: 'small-model' } })
    expect(engine.getSelfCritique().getConfig()).toMatchObject({
      provider: 'other',
      model: 'small-model',
    })
  })
})
