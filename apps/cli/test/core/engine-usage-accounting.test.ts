import { describe, it, expect } from 'vitest'
import type { ProviderConfig, StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'

/**
 * `/cost` 记账必须覆盖**每一个**模型请求，不只每个用户回合的第一次。
 *
 * 工具续轮（`continueWithTools`）、输出上限续写（`continueMaxTokensTurn`）、
 * 轮次耗尽后的强制总结，都是真实计费的请求。此前只有 `process()` 的首轮把
 * `usage` chunk 累加进 tracker —— 于是最烧钱的长工具回合恰好记不到，费用闸若
 * 依赖这份账就永远触发不了。
 */

const CONFIG: ProviderConfig = {
  id: 'test',
  name: 'Test',
  protocol: 'openai-compatible',
  apiKey: 'key',
  models: [],
}

function usage(inputTokens: number, outputTokens: number): StreamChunk {
  return { type: 'usage', inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function toolUse(id: string): StreamChunk {
  return { type: 'tool_use', toolUse: { type: 'tool_use', id, name: 'noop', input: {} } }
}

function makeEngine(
  responses: StreamChunk[][],
  maxTurns?: number,
): { engine: QueryEngine; chats: () => number } {
  let chats = 0
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    async *chat() {
      const chunks = responses[chats] ?? [{ type: 'stop' } as StreamChunk]
      chats++
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  } as never)

  const noop: ToolDefinition = {
    name: 'noop',
    description: 'does nothing',
    category: 'system',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    async execute() {
      return { success: true, content: 'ok' }
    },
  }

  const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
  const engine = new QueryEngine(
    registry,
    context,
    new Map([['noop', noop]]),
    new PermissionSystem('bypassPermissions'),
    undefined,
    maxTurns,
  )
  return { engine, chats: () => chats }
}

async function drain(engine: QueryEngine): Promise<void> {
  for await (const _chunk of engine.process('go')) {
    /* consume */
  }
}

describe('UsageTracker 覆盖工具续轮', () => {
  it('首轮 + 续轮的 usage 都入账', async () => {
    const { engine, chats } = makeEngine([
      [usage(100, 10), toolUse('t1'), { type: 'stop' }],
      [usage(200, 20), { type: 'text', content: 'done' }, { type: 'stop' }],
    ])

    await drain(engine)

    expect(chats()).toBe(2)
    const summary = engine.getUsageTracker().getSummary()
    expect(summary.apiInputTokens).toBe(300)
    expect(summary.apiOutputTokens).toBe(30)
  })
})

describe('UsageTracker 覆盖输出上限续写', () => {
  it('被 max_tokens 截断后的续写也算钱', async () => {
    const { engine, chats } = makeEngine([
      [
        usage(100, 10),
        { type: 'text', content: 'part' },
        { type: 'stop', truncated: true, truncationCause: 'max_tokens' },
      ],
      [usage(200, 20), { type: 'text', content: 'rest' }, { type: 'stop' }],
    ])

    await drain(engine)

    expect(chats()).toBe(2)
    const summary = engine.getUsageTracker().getSummary()
    expect(summary.apiInputTokens).toBe(300)
    expect(summary.apiOutputTokens).toBe(30)
  })
})

describe('UsageTracker 覆盖轮次耗尽后的强制总结', () => {
  it('最后一次强制总结调用的 usage 也入账', async () => {
    const { engine, chats } = makeEngine(
      [
        [usage(100, 10), toolUse('t1'), { type: 'stop' }],
        [usage(200, 20), toolUse('t2'), { type: 'stop' }],
        [usage(300, 30), { type: 'text', content: 'summary' }, { type: 'stop' }],
      ],
      2,
    )

    await drain(engine)

    expect(chats()).toBe(3)
    const summary = engine.getUsageTracker().getSummary()
    expect(summary.apiInputTokens).toBe(600)
    expect(summary.apiOutputTokens).toBe(60)
  })
})
