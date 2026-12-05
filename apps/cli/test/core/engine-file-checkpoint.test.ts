import { describe, it, expect } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { writeTool } from '../../src/tools/file/write'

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

// The engine's tool funnel is where `onFileSnapshot` is wired to the live
// context. The tool and context halves are tested separately; this covers the
// single line that joins them — the shape this repo has broken before
// (`onFileWrite` had two write paths and one of them was missing).
describe('QueryEngine — 文件快照接到当前 checkpoint', () => {
  it('Write 成功后 /rewind 把文件恢复到回合开始', async () => {
    // The engine hands every tool `process.cwd()` as its workspace, so the file
    // must live inside it (a tmpdir is rejected by `resolveSafe`).
    const dir = realpathSync(mkdtempSync(join(process.cwd(), '.tmp-snap-test-')))
    const file = join(dir, 'a.ts')

    const registry = registryWith([
      () => [
        {
          type: 'tool_use',
          toolUse: {
            type: 'tool_use',
            id: 'w1',
            name: 'Write',
            input: { file_path: file, content: 'after' },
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

    for await (const _ of engine.process('rewrite it')) {
      /* drain */
    }
    expect(readFileSync(file, 'utf8')).toBe('after')

    const result = context.restoreCheckpoint()

    expect(result.files.restored).toEqual([file])
    expect(existsSync(file)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})
