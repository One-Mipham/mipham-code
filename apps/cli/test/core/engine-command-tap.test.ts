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

function buildEngine(chats: StreamChunk[][], tools: ToolDefinition[]): QueryEngine {
  const counter = { n: 0 }
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    chat: async function* () {
      const chunks = chats[Math.min(counter.n, chats.length - 1)] ?? []
      counter.n++
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })

  return new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    new Map(tools.map((t) => [t.name, t])),
  )
}

function bashTool(success = true): ToolDefinition {
  return {
    name: 'Bash',
    description: 'stub bash',
    category: 'exec',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success, content: success ? 'ok' : '' }),
  }
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of gen) chunks.push(chunk)
  return chunks
}

describe('engine command tap', () => {
  it('records a Bash command in the turn', async () => {
    const chats: StreamChunk[][] = [
      [
        {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'cargo test' } },
        },
        { type: 'stop' },
      ],
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ]
    const engine = buildEngine(chats, [bashTool()])

    await collect(engine.process('run it'))

    const state = engine as unknown as {
      turnCommands: Array<{ command: string; ok: boolean; seq: number }>
    }
    expect(state.turnCommands).toHaveLength(1)
    expect(state.turnCommands[0]!.command).toBe('cargo test')
    expect(state.turnCommands[0]!.ok).toBe(true)
    expect(state.turnCommands[0]!.seq).toBeGreaterThan(0)
  })

  it('ignores a command callback from a previous turn', async () => {
    let stale: ((command: string, ok: boolean) => void) | undefined
    const spawn: ToolDefinition = {
      name: 'Spawn',
      description: 'captures onCommand',
      category: 'exec',
      permission: 'self',
      parameters: { type: 'object', properties: {} },
      execute: async (_params, ctx) => {
        stale = ctx.onCommand
        return { success: true, content: 'ok' }
      },
    }
    const chats: StreamChunk[][] = [
      [
        {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 's1', name: 'Spawn', input: {} },
        },
        { type: 'stop' },
      ],
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
      [{ type: 'text', content: 'hello' }, { type: 'stop' }],
    ]
    const engine = buildEngine(chats, [spawn])

    await collect(engine.process('spawn it'))
    expect(stale).toBeDefined()

    const next = engine.process('hello')
    await next.next()
    stale!('cargo test', true)
    for await (const _ of next) {
      // drain
    }

    const state = engine as unknown as { turnCommands: unknown[] }
    expect(state.turnCommands).toEqual([])
  })
})
