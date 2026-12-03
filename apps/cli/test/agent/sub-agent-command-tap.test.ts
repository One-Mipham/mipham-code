import { describe, it, expect } from 'vitest'
import { SubAgent } from '../../src/agent/sub-agent'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { ToolDefinition, StreamChunk } from '../../src/shared/index.ts'

/**
 * The verification baseline observes commands from both tool paths. A sub-agent
 * calls `tool.execute` directly, so the engine's own funnel never sees it.
 * Unlike the write tap, a **failed** command is still recorded — the failure is
 * the reading, not evidence that the check never ran.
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

function bashTool(success: boolean): ToolDefinition {
  return {
    name: 'Bash',
    description: 'stub bash',
    category: 'exec',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({
      success,
      content: success ? 'ok' : '',
      error: success ? undefined : 'failed',
    }),
  }
}

function bashThenDone(): ProviderInstance {
  return mockProvider([
    [
      {
        type: 'tool_use',
        toolUse: {
          type: 'tool_use',
          id: '1',
          name: 'Bash',
          input: { command: 'cargo test' },
        },
      },
      { type: 'text', content: '' },
      { type: 'stop' },
    ],
    [{ type: 'text', content: 'done' }, { type: 'stop' }],
  ])
}

describe('sub-agent command tap', () => {
  it('reports a successful Bash command', async () => {
    const commands: Array<[string, boolean]> = []
    const tools = new Map([['Bash', bashTool(true)]])
    const sub = new SubAgent(mockRegistry(bashThenDone()), tools)

    await sub.execute('run it', 'task', {
      toolContext: { onCommand: (command, ok) => commands.push([command, ok]) },
    })

    expect(commands).toEqual([['cargo test', true]])
  })

  it('reports a failed Bash command', async () => {
    const commands: Array<[string, boolean]> = []
    const tools = new Map([['Bash', bashTool(false)]])
    const sub = new SubAgent(mockRegistry(bashThenDone()), tools)

    await sub.execute('run it', 'task', {
      toolContext: { onCommand: (command, ok) => commands.push([command, ok]) },
    })

    expect(commands).toEqual([['cargo test', false]])
  })
})
