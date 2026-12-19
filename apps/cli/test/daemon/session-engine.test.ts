import { describe, it, expect } from 'vitest'
import type { StreamChunk, ToolDefinition } from '../../src/shared'
import type { ProviderInstance } from '../../src/providers/registry'
import { ProviderRegistry } from '../../src/providers/registry'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import type { QueryEngine } from '../../src/core/engine'
import { createDaemonEngine } from '../../src/daemon/session-engine'

/**
 * daemon 每个会话一个引擎，共用一只 provider registry。registry 的「当前
 * provider/model」是每会话选择 —— 上一次它被共享，建第二个会话就把第一个会话
 * 下一次请求的模型悄悄换掉了。这个工厂把「引擎必须拿到 fork」变成一处可测的装配。
 */

function provider(id: string, calls: { n: number }): ProviderInstance {
  return {
    config: {
      id,
      name: id,
      protocol: 'openai-compatible',
      apiKey: 'key',
      models: [
        {
          id: `${id}-model`,
          name: `${id} model`,
          providerId: id,
          contextWindow: 1000,
          maxOutput: 100,
          vision: false,
          status: 'active',
        },
      ],
    },
    chat: async function* () {
      calls.n++
      yield { type: 'text', content: `hello from ${id}` } as StreamChunk
      yield { type: 'stop' } as StreamChunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  }
}

const TOOLS = new Map<string, ToolDefinition>()

function makeTemplate() {
  const alphaCalls = { n: 0 }
  const betaCalls = { n: 0 }
  const template = new ProviderRegistry([], 'alpha', 'alpha-model')
  template.register('alpha', provider('alpha', alphaCalls))
  template.register('beta', provider('beta', betaCalls))
  return { template, alphaCalls, betaCalls }
}

function build(template: ProviderRegistry, id: string): QueryEngine {
  return createDaemonEngine({
    template,
    provider: id,
    model: `${id}-model`,
    context: new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    tools: TOOLS,
    permission: new PermissionSystem('bypassPermissions'),
  })
}

async function drainText(engine: QueryEngine): Promise<string> {
  let text = ''
  for await (const chunk of engine.process('go')) {
    if (chunk.type === 'text') text += chunk.content ?? ''
  }
  return text
}

describe('createDaemonEngine', () => {
  it('引擎拿到的是 fork（不是共享模板本身）', () => {
    const { template } = makeTemplate()
    const engine = build(template, 'alpha')
    expect(engine.getRegistry()).not.toBe(template)
    expect(engine.getRegistry().getActive().config.id).toBe('alpha')
  })

  it('建第二个会话不会改掉第一个会话的 provider（共享选择即静默错模型）', async () => {
    const { template, alphaCalls, betaCalls } = makeTemplate()
    const engineA = build(template, 'alpha')
    // Building the second session used to switch the shared registry to beta.
    build(template, 'beta')

    const text = await drainText(engineA)
    expect(text).toContain('hello from alpha')
    expect(alphaCalls.n).toBe(1)
    expect(betaCalls.n, 'A 的请求被 B 的选择带到了 beta').toBe(0)
  })

  it('两个会话各自从自己的 provider 出发', async () => {
    const { template, alphaCalls, betaCalls } = makeTemplate()
    const engineA = build(template, 'alpha')
    const engineB = build(template, 'beta')

    expect(await drainText(engineA)).toContain('hello from alpha')
    expect(await drainText(engineB)).toContain('hello from beta')
    expect(alphaCalls.n).toBe(1)
    expect(betaCalls.n).toBe(1)
  })
})

describe('createDaemonEngine — CRSI rule engine', () => {
  it('constructs an ExperienceRuleEngine so CRSI rules intercept daemon tool params', () => {
    const { template } = makeTemplate()
    const engine = build(template, 'alpha')
    const ruleEngine = engine.getRuleEngine()
    expect(ruleEngine).toBeDefined()
    const result = ruleEngine!.intercept('Bash', { command: 'npm install' })
    expect(result.modified.timeout).toBe(300_000)
    expect(result.warnings.length).toBeGreaterThan(0)
  })
})
