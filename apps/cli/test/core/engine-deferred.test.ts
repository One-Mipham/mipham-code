import { describe, it, expect } from 'vitest'
import { ContextManager } from '../../src/core/context'
import { QueryEngine } from '../../src/core/engine'
import { ProviderRegistry } from '../../src/providers/registry'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'

const CONFIG = {
  id: 'test',
  name: 'Test',
  protocol: 'openai-compatible' as const,
  apiKey: 'key',
  models: [],
}

const tool = (name: string): ToolDefinition => ({
  name,
  description: `${name} stub`,
  category: 'system',
  permission: 'self',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ success: true, content: 'ok' }),
})

function buildEngine(seen: string[][]): QueryEngine {
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    chat: async function* (req) {
      seen.push((req.tools ?? []).map((t) => String((t as { name: unknown }).name)))
      yield { type: 'text', content: 'ok' } as StreamChunk
      yield { type: 'stop' } as StreamChunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  const tools = new Map(
    [tool('Read'), tool('Artifact'), tool('ToolSearch')].map((t) => [t.name, t]),
  )
  return new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    tools,
  )
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<void> {
  for await (const _ of gen) {
    // drain
  }
}

describe('engine deferred built-in tools', () => {
  it('deferred tools are not advertised until loaded; ToolSearch is', async () => {
    const seen: string[][] = []
    const engine = buildEngine(seen)
    await collect(engine.process('hi'))
    expect(seen[0]).toContain('Read')
    expect(seen[0]).toContain('ToolSearch')
    expect(seen[0]).not.toContain('Artifact')
  })

  it('loadDeferredTool reveals it on the next request', async () => {
    const seen: string[][] = []
    const engine = buildEngine(seen)
    await collect(engine.process('one'))
    expect(engine.loadDeferredTool('Artifact')).toBe(true)
    await collect(engine.process('two'))
    expect(seen[0]).not.toContain('Artifact')
    expect(seen[1]).toContain('Artifact')
  })

  it('loading cannot bypass a narrowed profile allow-list', () => {
    const engine = buildEngine([])
    engine.setHarnessProfileSource(() => ({ tier: 'small', prompt: 'compact', tools: ['Read'] }))
    expect(engine.loadDeferredTool('Artifact')).toBe(false)
  })

  it('only registered deferred names can be loaded', () => {
    const engine = buildEngine([])
    expect(engine.loadDeferredTool('Read')).toBe(false)
    expect(engine.loadDeferredTool('NotARealTool')).toBe(false)
  })
})
