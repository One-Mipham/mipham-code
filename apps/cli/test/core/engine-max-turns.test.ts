import { describe, it, expect } from 'vitest'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'

/**
 * `--max-turns`：工具轮次上限从写死的 100 变成可配置。
 *
 * 计数语义由引擎现有行为决定：预算是 N 轮，**最后一轮**若有待执行的工具调用，
 * 它不再执行工具，而是把这一轮让给一次「总结」模型调用。所以 `maxTurns = N`
 * 最多对应 N+1 次模型调用、N−1 次工具执行（N=1 时没有总结那一轮）。
 * 测试把三件事都钉住，避免以后改成「多给一轮」时无人发现。
 */

function registryThatAlwaysCallsTool(): {
  registry: ProviderRegistry
  chats: () => number
} {
  let chats = 0
  const registry = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'test-model',
  )
  registry.register('test', {
    config: { id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] },
    async *chat() {
      chats++
      yield {
        type: 'tool_use',
        toolUse: { type: 'tool_use', id: `t${chats}`, name: 'noop', input: {} },
      } satisfies StreamChunk
      yield { type: 'stop' } satisfies StreamChunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  } as never)
  return { registry, chats: () => chats }
}

function makeTools(): { tools: Map<string, ToolDefinition>; executions: () => number } {
  let executions = 0
  const noop: ToolDefinition = {
    name: 'noop',
    description: 'does nothing',
    category: 'system',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    async execute() {
      executions++
      return { success: true, content: 'ok' }
    },
  }
  return { tools: new Map([['noop', noop]]), executions: () => executions }
}

function engineWith(maxTurns: number): {
  engine: QueryEngine
  context: ContextManager
  executions: () => number
  chats: () => number
} {
  const { registry, chats } = registryThatAlwaysCallsTool()
  const { tools, executions } = makeTools()
  const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
  const engine = new QueryEngine(
    registry,
    context,
    tools,
    new PermissionSystem('bypassPermissions'),
    undefined,
    maxTurns,
  )
  return { engine, context, executions, chats }
}

async function drain(engine: QueryEngine): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of engine.process('go')) chunks.push(chunk)
  return chunks
}

describe('QueryEngine 的 maxToolTurns 构造参数', () => {
  it('上限 1：只有初始回合，执行一次工具', async () => {
    const { engine, executions, chats } = engineWith(1)

    const chunks = await drain(engine)

    expect(chats()).toBe(1)
    expect(executions()).toBe(1)
    expect(chunks.some((c) => c.type === 'error')).toBe(false)
  })

  it('上限 2：最后一轮让给总结（一次工具执行 + 一次总结调用）', async () => {
    const { engine, executions, chats } = engineWith(2)

    await drain(engine)

    expect(chats()).toBe(3)
    expect(executions()).toBe(1)
  })

  it('上限 3：配置真的生效，不是固定在 2', async () => {
    const { engine, executions, chats } = engineWith(3)

    await drain(engine)

    expect(chats()).toBe(4)
    expect(executions()).toBe(2)
  })

  it('耗尽预算的提示写的是实际配置的上限，不是永远写 100', async () => {
    const { engine, context } = engineWith(2)

    await drain(engine)

    const text = context
      .getMessages()
      .map((m) => (typeof m.content === 'string' ? m.content : ''))
      .join('\n')
    expect(text).toContain('maximum of 2 tool-calling rounds')
    expect(text).not.toContain('maximum of 100 tool-calling rounds')
  })
})
