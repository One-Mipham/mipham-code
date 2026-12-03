import { describe, it, expect } from 'vitest'
import { SubAgent } from '../../src/agent/sub-agent'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { ToolDefinition, StreamChunk } from '../../src/shared/index.ts'

/**
 * The review gate's second write path: a sub-agent calls `tool.execute`
 * directly, so `Engine.executeTool` never sees the write. The sub-agent must
 * forward successful writes through the inherited `ToolContext.onFileWrite`.
 */

function mockProvider(chunksPerCall: StreamChunk[][]): ProviderInstance {
  let call = 0
  return {
    config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
    async *chat(_req: ChatRequest): AsyncGenerator<StreamChunk> {
      const chunks = chunksPerCall[Math.min(call, chunksPerCall.length - 1)] ?? []
      call++
      for (const chunk of chunks) yield chunk
    },
    async listModels() {
      return []
    },
    async healthCheck() {
      return true
    },
  }
}

function mockRegistry(provider: ProviderInstance): ProviderRegistry {
  const models = [
    {
      id: 'mock-model',
      name: 'Mock Model',
      providerId: 'mock',
      contextWindow: 128000,
      maxOutput: 4096,
    },
  ]
  return {
    getActive: () => provider,
    getActiveModel: () => 'mock-model',
    listModels: () => models,
    findModel: (id: string) => models.find((m) => m.id === id),
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry
}

function writeTool(success: boolean): ToolDefinition {
  return {
    name: 'Write',
    description: 'stub write',
    category: 'file',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({
      success,
      content: success ? 'ok' : '',
      error: success ? undefined : 'failed',
    }),
  }
}

function writeThenDone(): ProviderInstance {
  return mockProvider([
    [
      {
        type: 'tool_use',
        toolUse: { type: 'tool_use', id: '1', name: 'Write', input: { file_path: '/tmp/w.txt' } },
      },
      { type: 'text', content: '' },
      { type: 'stop' },
    ],
    [{ type: 'text', content: 'done' }, { type: 'stop' }],
  ])
}

describe('sub-agent write tap', () => {
  it('invokes the inherited onFileWrite for a successful Write', async () => {
    const writes: string[] = []
    const tools = new Map([['Write', writeTool(true)]])
    const sub = new SubAgent(mockRegistry(writeThenDone()), tools)

    await sub.execute('write it', 'task', { toolContext: { onFileWrite: (p) => writes.push(p) } })

    expect(writes).toEqual(['/tmp/w.txt'])
  })

  it('does not invoke onFileWrite for a failed Write', async () => {
    const writes: string[] = []
    const tools = new Map([['Write', writeTool(false)]])
    const sub = new SubAgent(mockRegistry(writeThenDone()), tools)

    await sub.execute('write it', 'task', { toolContext: { onFileWrite: (p) => writes.push(p) } })

    expect(writes).toEqual([])
  })
})
