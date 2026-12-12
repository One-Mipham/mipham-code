import { describe, it, expect } from 'vitest'
import { SubAgent } from '../../src/agent/sub-agent'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { AgentDefinition } from '../../src/agent/types'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'

/**
 * A sub-agent's tool surface follows the model it actually runs on:
 * `small` gets the core file/exec set, deferred built-ins stay hidden, and an
 * agent definition that names a tool explicitly keeps it (definition wins over
 * both rules). The prompt is untouched — it is agent-authored or one line.
 */

function tool(name: string): ToolDefinition {
  return {
    name,
    description: `${name} stub`,
    category: 'system',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: 'ok' }),
  }
}

const TOOLS = new Map(['Read', 'Bash', 'ToolSearch', 'Artifact'].map((name) => [name, tool(name)]))

const MODELS = [
  {
    id: 'small-model',
    name: 'Small',
    providerId: 'mock',
    contextWindow: 64_000,
    maxOutput: 4096,
    tier: 'small' as const,
  },
  { id: 'big-model', name: 'Big', providerId: 'mock', contextWindow: 128_000, maxOutput: 4096 },
]

function buildSubAgent(seen: string[][], services?: unknown): SubAgent {
  const provider: ProviderInstance = {
    config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      seen.push((req.tools ?? []).map((t) => String((t as { name: unknown }).name)))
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
  const registry = {
    getActive: () => provider,
    getActiveModel: () => 'big-model',
    listModels: () => MODELS,
    findModel: (id: string) => MODELS.find((m) => m.id === id),
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry
  return new SubAgent(
    registry,
    TOOLS,
    undefined,
    undefined,
    undefined,
    undefined,
    services as never,
  )
}

const DEFINITION: AgentDefinition = {
  name: 'probe',
  description: '',
  systemPrompt: 'do the task',
  model: 'inherit',
  permissionMode: 'inherit',
  background: false,
  source: 'builtin',
}

describe('SubAgent harness tool surface', () => {
  it('a small model gets only the core tools (no deferred built-ins)', async () => {
    const seen: string[][] = []
    await buildSubAgent(seen).execute('task', 'probe', {
      type: 'general',
      agentDef: DEFINITION,
      modelOverride: 'small-model',
    })
    expect(seen[0]).toContain('Read')
    expect(seen[0]).toContain('Bash')
    expect(seen[0]).not.toContain('Artifact')
  })

  it('a standard model gets the full set minus deferred built-ins', async () => {
    const seen: string[][] = []
    await buildSubAgent(seen).execute('task', 'probe', {
      type: 'general',
      agentDef: DEFINITION,
      modelOverride: 'big-model',
    })
    expect(seen[0]).toContain('Read')
    expect(seen[0]).toContain('ToolSearch')
    expect(seen[0]).not.toContain('Artifact')
  })

  it('an agent definition that names a deferred tool explicitly keeps it', async () => {
    const seen: string[][] = []
    await buildSubAgent(seen).execute('task', 'probe', {
      type: 'general',
      agentDef: { ...DEFINITION, tools: 'Artifact,Read' },
      modelOverride: 'big-model',
    })
    expect(seen[0]).toContain('Artifact')
    expect(seen[0]).toEqual(expect.arrayContaining(['Read']))
  })
})

describe('SubAgent harness profile from the parent engine', () => {
  it('a parent-provided resolver wins over the tier fallback', async () => {
    const seen: string[][] = []
    const services = {
      gate: {},
      harnessProfileFor: () => ({ tier: 'small', prompt: 'compact', tools: ['Read'] }),
    }

    await buildSubAgent(seen, services).execute('task', 'probe', {
      type: 'general',
      agentDef: DEFINITION,
      modelOverride: 'big-model',
    })

    // big-model on its own would advertise the standard set; the resolver the
    // parent engine hands down is the one that decides.
    expect(seen[0]).toEqual(['Read'])
  })
})
