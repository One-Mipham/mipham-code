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

function probeTool(calls: string[]): ToolDefinition {
  return {
    name: 'Probe',
    description: 'stub read-only probe',
    category: 'file',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async (params) => {
      calls.push(JSON.stringify(params))
      return { success: true, content: 'probe-ok' }
    },
  }
}

function toolTurn(id: string, input: Record<string, unknown>): StreamChunk[] {
  return [
    { type: 'tool_use', toolUse: { type: 'tool_use', id, name: 'Probe', input } },
    { type: 'stop' },
  ]
}

function buildEngine(chats: StreamChunk[][], calls: string[]): QueryEngine {
  let n = 0
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    chat: async function* () {
      const chunks = chats[Math.min(n, chats.length - 1)] ?? []
      n++
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  const tools = new Map<string, ToolDefinition>([['Probe', probeTool(calls)]])
  return new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    tools,
  )
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of gen) chunks.push(chunk)
  return chunks
}

function toolResultContents(chunks: StreamChunk[]): string[] {
  const out: string[] = []
  for (const chunk of chunks) {
    if (chunk.type === 'tool_result') out.push(chunk.content ?? '')
  }
  return out
}

describe('engine stuck detection', () => {
  it('appends the loop hint to the third identical tool result only', async () => {
    const calls: string[] = []
    const engine = buildEngine(
      [
        toolTurn('p1', { file_path: '/repo/same.ts' }),
        toolTurn('p2', { file_path: '/repo/same.ts' }),
        toolTurn('p3', { file_path: '/repo/same.ts' }),
        [{ type: 'text', content: 'done' }, { type: 'stop' }],
      ],
      calls,
    )

    const contents = toolResultContents(await collect(engine.process('probe it')))

    expect(contents).toHaveLength(3)
    expect(contents[0]).toBe('probe-ok')
    expect(contents[1]).toBe('probe-ok')
    expect(contents[2]).toContain('Stuck-loop check')
    expect(contents[2]).toContain('repeated 3 times')
  })

  it('resets between user turns — one repeated call per turn is not a stuck loop', async () => {
    const calls: string[] = []
    const engine = buildEngine(
      [
        toolTurn('p1', { file_path: '/repo/same.ts' }),
        [{ type: 'text', content: 'ok 1' }, { type: 'stop' }],
        toolTurn('p2', { file_path: '/repo/same.ts' }),
        [{ type: 'text', content: 'ok 2' }, { type: 'stop' }],
        toolTurn('p3', { file_path: '/repo/same.ts' }),
        [{ type: 'text', content: 'ok 3' }, { type: 'stop' }],
      ],
      calls,
    )

    const first = toolResultContents(await collect(engine.process('one')))
    const second = toolResultContents(await collect(engine.process('two')))
    const third = toolResultContents(await collect(engine.process('three')))

    const all = [...first, ...second, ...third]
    expect(all).toEqual(['probe-ok', 'probe-ok', 'probe-ok'])
  })

  it('does not fire when the same tool gets different parameters each time', async () => {
    const calls: string[] = []
    const engine = buildEngine(
      [
        toolTurn('p1', { file_path: '/repo/a.ts' }),
        toolTurn('p2', { file_path: '/repo/b.ts' }),
        toolTurn('p3', { file_path: '/repo/c.ts' }),
        [{ type: 'text', content: 'done' }, { type: 'stop' }],
      ],
      calls,
    )

    const contents = toolResultContents(await collect(engine.process('probe it')))

    expect(contents).toHaveLength(3)
    expect(contents.every((c) => c === 'probe-ok')).toBe(true)
  })
})
