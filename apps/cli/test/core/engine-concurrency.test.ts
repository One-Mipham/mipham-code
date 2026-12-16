import { describe, it, expect } from 'vitest'
import type { StreamChunk, ToolDefinition, ToolResult } from '../../src/shared/index.ts'
import { CONCURRENT_SAFE_TOOLS, QueryEngine } from '../../src/core/engine'
import { createToolRegistry } from '../../src/tools/index'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { createSerialQueue } from '../../src/core/approval-queue'

/**
 * 工具并发：只读且静态判定为 `self` 的调用可以并行，其余仍是串行。
 * 结果按 tool_use 原序交回 —— 上下文里 tool_use/tool_result 的顺序是协议要求，
 * 不是完成顺序。
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function mockProviderRegistry(chatImpl: () => AsyncGenerator<StreamChunk>) {
  const registry = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'test-model',
  )
  registry.register('test', {
    config: {
      id: 'test',
      name: 'Test',
      protocol: 'openai-compatible' as const,
      apiKey: 'key',
      models: [],
    },
    chat: chatImpl,
    listModels: async () => [],
    healthCheck: async () => true,
  })
  return registry
}

function mockContext(): ContextManager {
  return new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
}

function tool(name: string, impl: (params: Record<string, unknown>) => Promise<ToolResult>) {
  const definition: ToolDefinition = {
    name,
    description: name,
    category: 'system',
    permission: 'self',
    parameters: {},
    execute: impl,
  }
  return definition
}

function makeToolMap(tools: ToolDefinition[]): Map<string, ToolDefinition> {
  const map = new Map<string, ToolDefinition>()
  for (const t of tools) map.set(t.name, t)
  return map
}

/** First chat call emits the given tool calls; later calls stop. */
function callsThenStop(calls: Array<{ id: string; name: string; input: Record<string, unknown> }>) {
  let turn = 0
  return async function* (): AsyncGenerator<StreamChunk> {
    if (turn++ === 0) {
      for (const call of calls) {
        yield {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: call.id, name: call.name, input: call.input },
        }
      }
    }
    yield { type: 'stop' }
  }
}

async function run(engine: QueryEngine) {
  const results: Array<{
    tool_use_id: string | undefined
    content: string | undefined
    isError: boolean | undefined
  }> = []
  for await (const chunk of engine.process('go')) {
    if (chunk.type === 'tool_result') {
      results.push({
        tool_use_id: chunk.tool_use_id,
        content: chunk.content,
        isError: chunk.isError,
      })
    }
  }
  return results
}

describe('工具并发 — 白名单与注册表一致', () => {
  it('每个并发白名单名字都是已注册的 self 工具，写类工具不在其中', () => {
    const registry = createToolRegistry()
    for (const name of CONCURRENT_SAFE_TOOLS) {
      const tool = registry.get(name)
      expect(tool, `allowlisted tool "${name}" is not registered`).toBeDefined()
      expect(tool!.permission).toBe('self')
    }
    for (const serial of ['Bash', 'Write', 'Edit', 'Git', 'BashOutput', 'Agent']) {
      expect(CONCURRENT_SAFE_TOOLS.has(serial)).toBe(false)
    }
  })
})

describe('工具并发 — 只读工具', () => {
  it('两个 Read 确实同时在跑（不是先读完一个再读下一个）', async () => {
    const started: string[] = []
    let release!: () => void
    const bothStarted = new Promise<void>((resolve) => {
      release = resolve
    })

    const read = tool('Read', async (params) => {
      started.push(params.file_path as string)
      if (started.length === 2) release()
      await Promise.race([
        bothStarted,
        sleep(1500).then(() => {
          throw new Error('tools ran serially')
        }),
      ])
      return { success: true, content: `read ${params.file_path}` }
    })

    const engine = new QueryEngine(
      mockProviderRegistry(
        callsThenStop([
          { id: 'call_a', name: 'Read', input: { file_path: 'a' } },
          { id: 'call_b', name: 'Read', input: { file_path: 'b' } },
        ]),
      ),
      mockContext(),
      makeToolMap([read]),
    )

    const results = await run(engine)

    expect(started).toEqual(['a', 'b'])
    expect(results.map((r) => r.isError)).toEqual([false, false])
  })

  it('结果按 tool_use 原序交出 —— 先发起的即使后完成也排在前面', async () => {
    const read = tool('Read', async (params) => {
      if (params.file_path === 'slow') await sleep(60)
      return { success: true, content: `read ${params.file_path}` }
    })

    const engine = new QueryEngine(
      mockProviderRegistry(
        callsThenStop([
          { id: 'call_slow', name: 'Read', input: { file_path: 'slow' } },
          { id: 'call_fast', name: 'Read', input: { file_path: 'fast' } },
        ]),
      ),
      mockContext(),
      makeToolMap([read]),
    )

    const results = await run(engine)

    expect(results.map((r) => r.tool_use_id)).toEqual(['call_slow', 'call_fast'])
    expect(results[0]!.content).toContain('slow')
    expect(results[1]!.content).toContain('fast')
  })

  it('写类工具不进入并发批：Read · Write · Read 全程同一时刻只有一个在跑', async () => {
    let active = 0
    let maxActive = 0
    const exec = (label: string) => async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await sleep(20)
      active--
      return { success: true, content: label }
    }

    const engine = new QueryEngine(
      mockProviderRegistry(
        callsThenStop([
          { id: 'call_r1', name: 'Read', input: { file_path: 'a' } },
          { id: 'call_w', name: 'Write', input: { file_path: 'b', content: 'x' } },
          { id: 'call_r2', name: 'Read', input: { file_path: 'c' } },
        ]),
      ),
      mockContext(),
      makeToolMap([tool('Read', exec('read')), tool('Write', exec('write'))]),
    )

    const results = await run(engine)

    expect(maxActive).toBe(1)
    expect(results.map((r) => r.isError)).toEqual([false, false, false])
  })

  it('失败隔离：一个抛出，另一个照常完成，两个结果都交回', async () => {
    const throwing = tool('Read', async () => {
      throw new Error('disk on fire')
    })
    const ok = tool('Grep', async () => ({ success: true, content: 'matched' }))

    const engine = new QueryEngine(
      mockProviderRegistry(
        callsThenStop([
          { id: 'call_bad', name: 'Read', input: { file_path: 'a' } },
          { id: 'call_ok', name: 'Grep', input: { pattern: 'x' } },
        ]),
      ),
      mockContext(),
      makeToolMap([throwing, ok]),
    )

    const results = await run(engine)

    expect(results).toHaveLength(2)
    expect(results[0]!.isError).toBe(true)
    expect(results[0]!.content).toContain('disk on fire')
    expect(results[1]!.isError).toBe(false)
    expect(results[1]!.content).toBe('matched')
  })
})

describe('工具并发 — 需要审批时不并发', () => {
  it('Read 被 ask 规则覆盖时，两次调用串行且两个提示不重叠', async () => {
    let activePrompts = 0
    let maxPrompts = 0
    let asked = 0

    const read = tool('Read', async (params) => ({
      success: true,
      content: `read ${params.file_path}`,
    }))
    const permission = new PermissionSystem('default')
    permission.setRule('Read', 'ask')

    const engine = new QueryEngine(
      mockProviderRegistry(
        callsThenStop([
          { id: 'call_1', name: 'Read', input: { file_path: 'a' } },
          { id: 'call_2', name: 'Read', input: { file_path: 'b' } },
        ]),
      ),
      mockContext(),
      makeToolMap([read]),
      permission,
    )
    engine.setApprovalPrompter(async () => {
      asked++
      activePrompts++
      maxPrompts = Math.max(maxPrompts, activePrompts)
      await sleep(20)
      activePrompts--
      return 'allow-once'
    })

    const results = await run(engine)

    expect(asked).toBe(2)
    expect(maxPrompts).toBe(1)
    expect(results.map((r) => r.isError)).toEqual([false, false])
  })
})

describe('审批串行队列', () => {
  it('任务按调用顺序执行，任何时刻只有一个在跑', async () => {
    const enqueue = createSerialQueue()
    let active = 0
    let maxActive = 0
    const order: number[] = []
    const task = (n: number) => async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await sleep(10)
      active--
      order.push(n)
      return n
    }

    const results = await Promise.all([enqueue(task(1)), enqueue(task(2)), enqueue(task(3))])

    expect(results).toEqual([1, 2, 3])
    expect(order).toEqual([1, 2, 3])
    expect(maxActive).toBe(1)
  })

  it('前一个失败不会卡住后一个', async () => {
    const enqueue = createSerialQueue()
    const failed = enqueue(async () => {
      throw new Error('boom')
    })
    const next = enqueue(async () => 'ok')

    await expect(failed).rejects.toThrow('boom')
    await expect(next).resolves.toBe('ok')
  })
})

describe('工具并发 — MIPHAM_MAX_TOOL_USE_CONCURRENCY 上限', () => {
  it('限制一条回复内同时运行的只读工具数，结果仍按原序', async () => {
    const prev = process.env.MIPHAM_MAX_TOOL_USE_CONCURRENCY
    process.env.MIPHAM_MAX_TOOL_USE_CONCURRENCY = '1'
    try {
      let active = 0
      let maxActive = 0
      const read = tool('Read', async (params) => {
        active++
        maxActive = Math.max(maxActive, active)
        await sleep(10)
        active--
        return { success: true, content: `read ${params.file_path}` }
      })
      const engine = new QueryEngine(
        mockProviderRegistry(
          callsThenStop([
            { id: 'call_a', name: 'Read', input: { file_path: 'a' } },
            { id: 'call_b', name: 'Read', input: { file_path: 'b' } },
            { id: 'call_c', name: 'Read', input: { file_path: 'c' } },
          ]),
        ),
        mockContext(),
        makeToolMap([read]),
      )
      const results = await run(engine)
      expect(maxActive).toBe(1)
      expect(results.map((r) => r.tool_use_id)).toEqual(['call_a', 'call_b', 'call_c'])
    } finally {
      if (prev === undefined) delete process.env.MIPHAM_MAX_TOOL_USE_CONCURRENCY
      else process.env.MIPHAM_MAX_TOOL_USE_CONCURRENCY = prev
    }
  })
})
