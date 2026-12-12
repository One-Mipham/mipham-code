import { describe, it, expect } from 'vitest'
import { ContextManager } from '../../src/core/context'
import { SessionLog } from '../../src/core/session-log'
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

function tool(name: string): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    category: 'file',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: 'ok' }),
  }
}

function buildEngine(tools: ToolDefinition[], seen: string[][]): QueryEngine {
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
  const map = new Map(tools.map((t) => [t.name, t]))
  return new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    map,
  )
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<void> {
  for await (const _ of gen) {
    // drain
  }
}

describe('engine harness tool surface', () => {
  it('with no profile source every registered tool is advertised', async () => {
    const seen: string[][] = []
    const engine = buildEngine([tool('Read'), tool('WebFetch')], seen)
    await collect(engine.process('hi'))
    expect(seen[0]).toEqual(['Read', 'WebFetch'])
  })

  it('a profile with an allow-list narrows the advertised set', async () => {
    const seen: string[][] = []
    const engine = buildEngine([tool('Read'), tool('WebFetch')], seen)
    engine.setHarnessProfileSource(() => ({ tier: 'small', prompt: 'compact', tools: ['Read'] }))
    await collect(engine.process('hi'))
    expect(seen[0]).toEqual(['Read'])
  })

  it('resolves per request, so a model switch takes effect on the next turn', async () => {
    const seen: string[][] = []
    const engine = buildEngine([tool('Read'), tool('WebFetch')], seen)
    let allow: string[] | null = null
    engine.setHarnessProfileSource(() => ({ tier: 'standard', prompt: 'full', tools: allow }))
    await collect(engine.process('one'))
    allow = ['Read']
    await collect(engine.process('two'))
    expect(seen[0]).toEqual(['Read', 'WebFetch'])
    expect(seen[1]).toEqual(['Read'])
  })
})

describe('engine prompt density follows the active model', () => {
  it('getSubAgentServices exposes the same resolver, parameterized by model id', () => {
    const engine = buildEngine([], [])
    engine.setHarnessProfileSource((modelId) => ({
      tier: 'standard',
      prompt: 'full',
      tools: [String(modelId)],
    }))
    expect(engine.getSubAgentServices().harnessProfileFor?.('child-model').tools).toEqual([
      'child-model',
    ])
  })

  it('hands the sub-agent the session log (direct tool.execute paths record intents there)', () => {
    const engine = buildEngine([], [])
    const log = new SessionLog('engine-subagent-services-' + Date.now())
    engine.getContext().setLog(log)
    expect(engine.getSubAgentServices().sessionLog).toBe(log)
  })

  it('without a source, the profile falls back to the model tier (standard = all tools)', () => {
    const engine = buildEngine([], [])
    expect(engine.harnessProfileFor('unknown-model')).toEqual({
      tier: 'standard',
      prompt: 'full',
      tools: null,
    })
  })

  it('switchProvider rebuilds the system prompt through the registered rebuilder', () => {
    const seen: string[][] = []
    const engine = buildEngine([], seen)
    let rebuilds = 0
    engine.getContext().setSystemPromptRebuilder(() => {
      rebuilds++
      return 'prompt'
    })

    engine.switchProvider('test', 'test-model')

    expect(rebuilds).toBe(1)
  })
})
