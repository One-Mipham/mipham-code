import { describe, it, expect, vi } from 'vitest'

// The neutral cwd must NOT enter the worktree branch, which is the only place
// that reads (and can persist) workspace trust.
vi.mock('../../src/core/workspace-trust', () => ({
  getWorkspaceTrust: vi.fn(() => ({ isTrusted: () => false, trust: () => {} })),
}))

import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { StreamChunk, ToolContext, ToolDefinition } from '../../src/shared/index.ts'
import { SubAgent } from '../../src/agent/sub-agent'
import { getWorkspaceTrust } from '../../src/core/workspace-trust'

function provider(): ProviderInstance {
  let call = 0
  return {
    config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
    async *chat(_req: ChatRequest): AsyncGenerator<StreamChunk> {
      if (call++ === 0) {
        yield {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: '1', name: 'Capture', input: {} },
        }
        yield { type: 'stop' }
        return
      }
      yield { type: 'text', content: 'done' }
      yield { type: 'stop' }
    },
    async listModels() {
      return []
    },
    async healthCheck() {
      return true
    },
  }
}

function registry(p: ProviderInstance): ProviderRegistry {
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
    getActive: () => p,
    getActiveModel: () => 'mock-model',
    listModels: () => models,
    findModel: (id: string) => models.find((m) => m.id === id),
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* p.chat(req)
    },
  } as unknown as ProviderRegistry
}

describe('SubAgentOptions.cwd', () => {
  it('uses the neutral cwd for tool execution without writing workspace trust', async () => {
    let seenCwd: string | undefined
    const capture: ToolDefinition = {
      name: 'Capture',
      description: 'captures cwd',
      category: 'exec',
      permission: 'self',
      parameters: { type: 'object', properties: {} },
      execute: async (_params, ctx: ToolContext) => {
        seenCwd = ctx.cwd
        return { success: true, content: 'ok' }
      },
    }

    const sub = new SubAgent(registry(provider()), new Map([['Capture', capture]]))
    await sub.execute('go', 'task', { cwd: '/tmp/session-cwd' })

    expect(seenCwd).toBe('/tmp/session-cwd')
    expect(vi.mocked(getWorkspaceTrust)).not.toHaveBeenCalled()
  })
})
