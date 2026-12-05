import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { writeTool } from '../../src/tools/file/write'

// The engine calls this module after every tool round. Mocking it here keeps the
// test on the wiring (which paths, when, and whether a failure is swallowed)
// without spawning a language server.
const { collect } = vi.hoisted(() => ({ collect: vi.fn() }))
vi.mock('../../src/lsp/auto', () => ({ collectAutoDiagnostics: collect }))

function registryWith(turns: Array<() => StreamChunk[]>): ProviderRegistry {
  let turn = 0
  const registry = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'test-model',
  )
  registry.register('test', {
    config: { id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] },
    async *chat() {
      const chunks = turns[Math.min(turn++, turns.length - 1)]!()
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  } as never)
  return registry
}

function toolMap(tools: ToolDefinition[]): Map<string, ToolDefinition> {
  return new Map(tools.map((t) => [t.name, t]))
}

describe('QueryEngine — 写文件后自动注入 LSP 诊断', () => {
  beforeEach(() => {
    collect.mockReset()
  })

  it('写成功后按写入路径检查，并把诊断作为一条消息注入上下文', async () => {
    const dir = realpathSync(mkdtempSync(join(process.cwd(), '.tmp-lsp-auto-')))
    const target = join(dir, 'a.ts')
    collect.mockResolvedValue('[LSP diagnostics] a.ts:1:1 error boom')

    const registry = registryWith([
      () => [
        {
          type: 'tool_use',
          toolUse: {
            type: 'tool_use',
            id: 'w1',
            name: 'Write',
            input: { file_path: target, content: 'const a = 1\n' },
          },
        },
        { type: 'stop' },
      ],
      () => [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ])
    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    const engine = new QueryEngine(
      registry,
      context,
      toolMap([writeTool]),
      new PermissionSystem('bypassPermissions'),
    )

    for await (const _ of engine.process('write it')) {
      /* drain */
    }

    expect(collect).toHaveBeenCalledTimes(1)
    expect(collect).toHaveBeenCalledWith(process.cwd(), [target])
    const injected = context
      .getMessages()
      .filter((m) => m.role === 'user' && typeof m.content === 'string')
      .map((m) => m.content as string)
    expect(injected.some((text) => text.includes('[LSP diagnostics] a.ts:1:1 error boom'))).toBe(
      true,
    )

    rmSync(dir, { recursive: true, force: true })
  })

  it('没有写文件的回合不触发检查', async () => {
    const registry = registryWith([() => [{ type: 'text', content: 'done' }, { type: 'stop' }]])
    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    const engine = new QueryEngine(
      registry,
      context,
      toolMap([writeTool]),
      new PermissionSystem('bypassPermissions'),
    )

    for await (const _ of engine.process('just answer')) {
      /* drain */
    }

    expect(collect).not.toHaveBeenCalled()
  })

  it('诊断失败不打断回合', async () => {
    const dir = realpathSync(mkdtempSync(join(process.cwd(), '.tmp-lsp-auto-')))
    const target = join(dir, 'a.ts')
    collect.mockRejectedValue(new Error('boom'))

    const registry = registryWith([
      () => [
        {
          type: 'tool_use',
          toolUse: {
            type: 'tool_use',
            id: 'w1',
            name: 'Write',
            input: { file_path: target, content: 'const a = 1\n' },
          },
        },
        { type: 'stop' },
      ],
      () => [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ])
    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    const engine = new QueryEngine(
      registry,
      context,
      toolMap([writeTool]),
      new PermissionSystem('bypassPermissions'),
    )

    const chunks: StreamChunk[] = []
    for await (const chunk of engine.process('write it')) chunks.push(chunk)

    expect(chunks.some((c) => c.type === 'text' && c.content === 'done')).toBe(true)
    rmSync(dir, { recursive: true, force: true })
  })
})
