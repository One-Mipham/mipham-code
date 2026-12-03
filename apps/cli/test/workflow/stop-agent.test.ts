/**
 * `stopAgent(id)` —— 停掉一个，其余的继续（333-002）。
 *
 * 判据三条，缺一条都不算「停了一个」：
 *   ① 被停的那次调用以 AbortError 拒绝（不是静默消失、也不是整次 run 失败）；
 *   ② 同一 run 里其他 agent 正常完成（「一个」不是「全部」）；
 *   ③ `stopAgent` 的返回值区分「停掉了」与「早就跑完了」。
 */
import { describe, it, expect } from 'vitest'
import type { QueryEngine } from '../../src/core/engine'
import type { ProviderRegistry, ProviderInstance, ChatRequest } from '../../src/providers/registry'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { runWorkflow } from '../../src/workflow/runtime'
import { loadJournal } from '../../src/workflow/journal'
import { PermissionSystem } from '../../src/core/permission'

function promptText(req: ChatRequest): string {
  return req.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join(' ')
}

function createProvider(): ProviderInstance {
  return {
    config: {
      id: 'mock',
      name: 'Mock',
      protocol: 'openai-compatible',
      apiKey: '',
      models: [],
    },
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      if (promptText(req).includes('slow task')) {
        // 给脚本留出调用 stopAgent 的时间；abort 在下一个 chunk 处被看见。
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      yield { type: 'text', content: 'mock answer' }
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

function createEngine(provider: ProviderInstance): QueryEngine {
  const registry = {
    getActive: () => provider,
    getActiveModel: () => 'mock-model',
    findModel: () => undefined,
    switchProvider: () => {},
    async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
      yield* provider.chat(req)
    },
  } as unknown as ProviderRegistry

  return {
    getRegistry: () => registry,
    getTools: () => new Map<string, ToolDefinition>(),
    getPermission: () => new PermissionSystem('self'),
    getLlm: () => undefined,
    getSubAgentServices: () => undefined,
  } as unknown as QueryEngine
}

describe('workflow stopAgent', () => {
  it('停掉一个 agent，另一个照常完成', async () => {
    const script = `
      const slow = agent('slow task', { label: 'slow' })
      const fast = agent('fast task', { label: 'fast' })
      const stopped = stopAgent('slow')
      const fastText = await fast
      let slowErr = 'none'
      try { await slow } catch (e) { slowErr = e.name }
      return { stopped, fastText, slowErr }
    `

    const result = await runWorkflow(script, createEngine(createProvider()), {}, null)

    expect(result.result).toEqual({ stopped: 1, fastText: 'mock answer', slowErr: 'AbortError' })
  })

  it('被停的调用在 journal 里可归因（error，而不是结果）', async () => {
    const script = `
      const slow = agent('slow task', { label: 'slow' })
      stopAgent('slow')
      try { await slow } catch {}
      return 'done'
    `

    const result = await runWorkflow(script, createEngine(createProvider()), {}, null)
    const agentEntries = loadJournal(result.runId).filter((e) => e.type === 'agent')

    expect(agentEntries).toHaveLength(1)
    expect((agentEntries[0] as { opts?: { label?: string } }).opts?.label).toBe('slow')
    expect((agentEntries[0] as { error?: string }).error).toContain('Aborted')
  })

  it('对已完成的 id 返回 0 —— 「停掉了」与「早跑完了」不同形', async () => {
    const script = `
      await agent('fast task', { label: 'done' })
      return stopAgent('done')
    `

    const result = await runWorkflow(script, createEngine(createProvider()), {}, null)
    expect(result.result).toBe(0)
  })
})
