import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync } from 'node:fs'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { taskTool, clearTasks } from '../../src/tools/exec/task'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-engine-backlog-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

function registryWithTurns(turns: StreamChunk[][]): ProviderRegistry {
  const registry = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'test-model',
  )
  let index = 0
  registry.register('test', {
    config: {
      id: 'test',
      name: 'Test',
      protocol: 'openai-compatible' as const,
      apiKey: 'key',
      models: [],
    },
    chat: async function* () {
      const chunks = turns[Math.min(index++, turns.length - 1)] ?? []
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  return registry
}

function toolCall(id: string, name: string): StreamChunk[] {
  return [
    { type: 'tool_use', toolUse: { type: 'tool_use', id, name, input: {} } },
    { type: 'stop' },
  ]
}

function doneTurn(): StreamChunk[] {
  return [{ type: 'text', content: 'done' }, { type: 'stop' }]
}

function tool(
  name: string,
  result: Awaited<ReturnType<ToolDefinition['execute']>>,
): ToolDefinition {
  return {
    name,
    description: name,
    category: 'exec',
    permission: 'self',
    parameters: {},
    execute: async () => result,
  }
}

function makeEngine(responses: StreamChunk[][], tools: ToolDefinition[]): QueryEngine {
  const map = new Map(tools.map((t) => [t.name, t]))
  return new QueryEngine(
    registryWithTurns(responses),
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    map,
    new PermissionSystem('bypassPermissions'),
  )
}

async function collect(engine: QueryEngine): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of engine.process('do it')) chunks.push(chunk)
  return chunks
}

beforeEach(() => rmSync(HOME, { recursive: true, force: true }))
afterEach(() => rmSync(HOME, { recursive: true, force: true }))

describe('engine structured tool errors and stale task reminder', () => {
  it('sets errorCode on unknown-tool and failed-tool results', async () => {
    const engine = makeEngine([toolCall('c1', 'MissingTool'), doneTurn()], [])
    engine.setSessionId(`backlog-unknown-${Date.now()}`)
    const chunks = await collect(engine)
    const result = chunks.find((c) => c.type === 'tool_result')
    expect(result?.isError).toBe(true)
    expect(result?.errorCode).toBe('tool_not_found')

    const failingEngine = makeEngine(
      [toolCall('c2', 'Boom'), doneTurn()],
      [tool('Boom', { success: false, content: '', error: 'File not found: /tmp/x' })],
    )
    failingEngine.setSessionId(`backlog-fail-${Date.now()}`)
    const failingChunks = await collect(failingEngine)
    const failing = failingChunks.find((c) => c.type === 'tool_result')
    expect(failing?.isError).toBe(true)
    expect(failing?.errorCode).toBe('not_found')
  })

  it('injects a stale task reminder only when enabled, and resets after emitting', async () => {
    const sessionId = `backlog-task-${Date.now()}`
    await taskTool.execute({ action: 'create', subject: 'open item' }, {
      sessionId,
      provider: 'test',
      model: 'm',
    } as never)
    const engine = makeEngine(
      [toolCall('e1', 'Echo'), toolCall('e2', 'Echo'), doneTurn()],
      [tool('Echo', { success: true, content: 'ok' })],
    )
    engine.setSessionId(sessionId)
    engine.setStaleTaskReminder(true, 2)
    await collect(engine)
    const texts = engine
      .getContext()
      .getMessages()
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    expect(texts.some((t) => t.includes('[Task list reminder]') && t.includes('open item'))).toBe(
      true,
    )

    const offEngine = makeEngine(
      [toolCall('e3', 'Echo'), toolCall('e4', 'Echo'), doneTurn()],
      [tool('Echo', { success: true, content: 'ok' })],
    )
    offEngine.setSessionId(sessionId)
    await collect(offEngine)
    const offTexts = offEngine
      .getContext()
      .getMessages()
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    expect(offTexts.some((t) => t.includes('[Task list reminder]'))).toBe(false)
    clearTasks(sessionId)
  })
})
