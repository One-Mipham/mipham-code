import { describe, it, expect } from 'vitest'
import { executeForkedSkill } from '../../src/skills/fork-executor'
import type { SkillDefinition } from '../../src/shared/index.ts'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { ToolDefinition } from '../../src/shared/index.ts'

function createMockRegistry(): ProviderRegistry {
  const provider: ProviderInstance = {
    config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
    async *chat(_req) {
      yield { type: 'text', content: 'Skill executed successfully.' }
      yield { type: 'stop' }
    },
    async listModels() {
      return []
    },
    async healthCheck() {
      return true
    },
  }
  return {
    getActive: () => provider,
    getActiveModel: () => 'mock-model',
    findModel: () => undefined,
    async *chat(req: ChatRequest) {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry
}

describe('executeForkedSkill', () => {
  it('executes a skill in isolated subagent context', async () => {
    const skill: SkillDefinition = {
      name: 'test-skill',
      description: 'A test skill',
      version: '1.0.0',
      type: 'standard',
    }
    const registry = createMockRegistry()
    const tools = new Map<string, ToolDefinition>()

    const result = await executeForkedSkill(skill, 'some args', registry, tools)
    expect(result).toContain('Skill executed successfully.')
  })

  it('passes skill name in subagent prompt', async () => {
    let capturedPrompt = ''
    const provider: ProviderInstance = {
      config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
      async *chat(req) {
        capturedPrompt = (req.messages[0]?.content as string) || ''
        yield { type: 'text', content: 'ok' }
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
      getActiveModel: () => 'mock-model',
      findModel: () => undefined,
      async *chat(req: ChatRequest) {
        yield* provider.chat(req)
      },
    } as unknown as ProviderRegistry

    const skill: SkillDefinition = {
      name: 'my-skill',
      description: 'My custom skill',
      version: '1.0.0',
      type: 'standard',
    }

    await executeForkedSkill(skill, 'file.ts', registry, new Map())
    expect(capturedPrompt).toContain('my-skill')
    expect(capturedPrompt).toContain('file.ts')
  })

  it('reports writes from the forked subagent to the caller tool context', async () => {
    let call = 0
    const provider: ProviderInstance = {
      config: { id: 'mock', name: 'Mock', protocol: 'openai-compatible', apiKey: '', models: [] },
      async *chat(_req) {
        const chunks =
          call++ === 0
            ? [
                {
                  type: 'tool_use' as const,
                  toolUse: {
                    type: 'tool_use' as const,
                    id: 'w1',
                    name: 'Write',
                    input: { file_path: '/tmp/fork.txt' },
                  },
                },
                { type: 'stop' as const },
              ]
            : [{ type: 'text' as const, content: 'done' }, { type: 'stop' as const }]
        for (const chunk of chunks) yield chunk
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
      getActiveModel: () => 'mock-model',
      findModel: () => undefined,
      async *chat(req: ChatRequest) {
        yield* provider.chat(req)
      },
    } as unknown as ProviderRegistry

    const tools = new Map<string, ToolDefinition>([
      [
        'Write',
        {
          name: 'Write',
          description: 'stub write',
          category: 'file',
          permission: 'self',
          parameters: { type: 'object', properties: {} },
          execute: async () => ({ success: true, content: 'ok' }),
        },
      ],
    ])
    const written: string[] = []
    const skill: SkillDefinition = {
      name: 'writer',
      description: 'Writes a file',
      version: '1.0.0',
      type: 'standard',
      allowedTools: ['Write'],
    }

    await executeForkedSkill(skill, '', registry, tools, undefined, undefined, undefined, {
      onFileWrite: (p) => written.push(p),
    })
    expect(written).toEqual(['/tmp/fork.txt'])
  })
})
