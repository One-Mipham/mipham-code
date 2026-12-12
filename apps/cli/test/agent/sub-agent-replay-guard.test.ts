/**
 * 子代理直路（`tool.execute`）也要过未知副作用闸。
 *
 * 主循环的重放闸在 `Engine.executeTool`；子代理与 workflow 绕过它直接执行工具，
 * 于是崩溃后「同一条 Bash 可能已经跑过」这件事在子代理路径上无人记录、也无人拦。
 * 本组钉住：同一会话日志里的未结算 intent 必须拦住子代理的自动重放（它没法问人，
 * 所以是 fail-closed），已执行的调用必须结算（`tool/outcome`），只读工具不落账。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SubAgent } from '../../src/agent/sub-agent'
import { SessionLog, type SessionEvent } from '../../src/core/session-log'
import { findUnresolvedReplay } from '../../src/core/tool-policy'
import type { SubAgentServices } from '../../src/agent/services'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'

const CONFIG = {
  id: 'mock',
  name: 'Mock',
  protocol: 'openai-compatible' as const,
  apiKey: '',
  models: [
    {
      id: 'mock-model',
      name: 'Mock Model',
      providerId: 'mock',
      contextWindow: 128000,
      maxOutput: 4096,
      vision: false,
      status: 'active' as const,
    },
  ],
}

/** 每次 chat 调用取下一段脚本；最后一段重复使用。 */
function sequenceProvider(sequences: StreamChunk[][]): ProviderInstance {
  let call = 0
  return {
    config: CONFIG,
    async *chat(_req: ChatRequest): AsyncGenerator<StreamChunk> {
      const seq = sequences[Math.min(call, sequences.length - 1)]!
      call++
      for (const chunk of seq) yield chunk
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
  return {
    getActive: () => provider,
    getActiveModel: () => 'mock-model',
    listModels: () => CONFIG.models,
    findModel: (id: string) => CONFIG.models.find((m) => m.id === id),
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry
}

const TOOL_USE_CHUNK = (id: string, name: string, input: Record<string, unknown>): StreamChunk => ({
  type: 'tool_use',
  toolUse: { type: 'tool_use', id, name, input },
})

const DONE: StreamChunk[] = [{ type: 'text', content: 'done' }, { type: 'stop' }]

function calledOnce(id: string, name: string, input: Record<string, unknown>): StreamChunk[][] {
  return [[TOOL_USE_CHUNK(id, name, input), { type: 'text', content: '' }, { type: 'stop' }], DONE]
}

function countingTool(
  name: string,
  result: { success: boolean; content?: string; error?: string; outcome?: 'unknown' },
  counter: { calls: number },
): ToolDefinition {
  return {
    name,
    description: 'counting tool',
    category: 'exec',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      counter.calls++
      return { content: '', ...result }
    },
  }
}

describe('sub-agent unknown-effect replay guard', () => {
  let dir: string
  let log: SessionLog
  let registry: ProviderRegistry

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mipham-agent-guard-'))
    log = new SessionLog('guard-' + Math.random().toString(36).slice(2, 8), dir)
    const provider = sequenceProvider(calledOnce('call_1', 'Bash', { command: 'rm -rf build' }))
    registry = mockRegistry(provider)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function services(): SubAgentServices {
    return { gate: { registry, crsiPreToolHook: false }, sessionLog: log }
  }

  function events(type: SessionEvent['type']): SessionEvent[] {
    return log.events().filter((e) => e.type === type)
  }

  it('refuses an identical non-idempotent call with an unresolved intent', async () => {
    log.append({
      type: 'tool/intent',
      at: 1,
      id: 'old',
      name: 'Bash',
      input: { command: 'rm -rf build' },
    })
    const counter = { calls: 0 }
    const tools = new Map([['Bash', countingTool('Bash', { success: true }, counter)]])
    const sub = new SubAgent(
      registry,
      tools,
      undefined,
      undefined,
      undefined,
      undefined,
      services(),
    )

    await sub.execute('do it', 'delegated', {})

    expect(counter.calls).toBe(0)
    // 被拒的调用不留新 intent：它根本没被允许执行。
    expect(events('tool/intent')).toHaveLength(1)
    expect(events('tool/outcome')).toHaveLength(0)
  })

  it('records intent before executing and settles with tool/outcome after', async () => {
    const counter = { calls: 0 }
    const tools = new Map([['Bash', countingTool('Bash', { success: true }, counter)]])
    const sub = new SubAgent(
      registry,
      tools,
      undefined,
      undefined,
      undefined,
      undefined,
      services(),
    )

    await sub.execute('do it', 'delegated', {})

    expect(counter.calls).toBe(1)
    const intents = events('tool/intent')
    expect(intents).toHaveLength(1)
    const intent = intents[0]!
    expect(intent.type === 'tool/intent' && intent.id.startsWith('sub:')).toBe(true)

    const outcomes = events('tool/outcome')
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]!.type === 'tool/outcome' && outcomes[0]!.success).toBe(true)

    // 结算之后，同一调用不再被当作「未结算的重放」。
    expect(findUnresolvedReplay(log.events(), 'Bash', { command: 'rm -rf build' })).toBeUndefined()
  })

  it('a failed execution still settles (the effect question is answered)', async () => {
    const counter = { calls: 0 }
    const tools = new Map([
      ['Bash', countingTool('Bash', { success: false, error: 'exit 1' }, counter)],
    ])
    const sub = new SubAgent(
      registry,
      tools,
      undefined,
      undefined,
      undefined,
      undefined,
      services(),
    )

    await sub.execute('do it', 'delegated', {})

    const outcomes = events('tool/outcome')
    expect(outcomes).toHaveLength(1)
    expect(outcomes[0]!.type === 'tool/outcome' && outcomes[0]!.success).toBe(false)
    expect(findUnresolvedReplay(log.events(), 'Bash', { command: 'rm -rf build' })).toBeUndefined()
  })

  it('an explicitly unknown result stays unresolved', async () => {
    const counter = { calls: 0 }
    const unknown = countingTool('Bash', { success: false, outcome: 'unknown' }, counter)
    const provider = sequenceProvider(calledOnce('call_u', 'Bash', { command: 'deploy' }))
    const sub = new SubAgent(
      mockRegistry(provider),
      new Map([['Bash', unknown]]),
      undefined,
      undefined,
      undefined,
      undefined,
      services(),
    )

    await sub.execute('do it', 'delegated', {})

    const outcomes = events('tool/outcome')
    expect(outcomes[0]!.type === 'tool/outcome' && outcomes[0]!.outcome).toBe('unknown')
    expect(findUnresolvedReplay(log.events(), 'Bash', { command: 'deploy' })).toBe(
      outcomes[0]!.type === 'tool/outcome' ? outcomes[0]!.id : '',
    )
  })

  it('replay-safe tools neither log an intent nor an outcome', async () => {
    const counter = { calls: 0 }
    const provider = sequenceProvider(calledOnce('call_r', 'Read', { file_path: '/tmp/x' }))
    const tools = new Map([['Read', countingTool('Read', { success: true }, counter)]])
    const sub = new SubAgent(
      mockRegistry(provider),
      tools,
      undefined,
      undefined,
      undefined,
      undefined,
      services(),
    )

    await sub.execute('do it', 'delegated', {})

    expect(counter.calls).toBe(1)
    expect(events('tool/intent')).toHaveLength(0)
    expect(events('tool/outcome')).toHaveLength(0)
  })

  it('without a session log the loop keeps its old behaviour (no crash, tool runs)', async () => {
    const counter = { calls: 0 }
    const tools = new Map([['Bash', countingTool('Bash', { success: true }, counter)]])
    const sub = new SubAgent(registry, tools)

    await sub.execute('do it', 'delegated', {})

    expect(counter.calls).toBe(1)
  })
})
