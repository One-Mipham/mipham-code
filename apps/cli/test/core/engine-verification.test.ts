import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ContextManager } from '../../src/core/context'
import { QueryEngine } from '../../src/core/engine'
import type { ReviewRunner } from '../../src/core/review-gate'
import { ProviderRegistry } from '../../src/providers/registry'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'

const CONFIG = {
  id: 'test',
  name: 'Test',
  protocol: 'openai-compatible' as const,
  apiKey: 'key',
  models: [],
}

const dirs: string[] = []
function tempProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vbe-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname="x"\n')
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function writeTool(): ToolDefinition {
  return {
    name: 'Write',
    description: 'stub write',
    category: 'file',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    // Materialize the target so the review gate's existence filter sees the
    // file a real Write would have produced.
    execute: async (params) => {
      const filePath = typeof params.file_path === 'string' ? params.file_path : ''
      if (filePath) {
        mkdirSync(dirname(filePath), { recursive: true })
        writeFileSync(filePath, '')
      }
      return { success: true, content: 'ok' }
    },
  }
}

function bashTool(okFor: (command: string) => boolean = () => true): ToolDefinition {
  return {
    name: 'Bash',
    description: 'stub bash',
    category: 'exec',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async (params) => ({
      success: okFor(String(params.command)),
      content: 'ok',
    }),
  }
}

function toolTurn(
  calls: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): StreamChunk[] {
  return [
    ...calls.map((call): StreamChunk => ({
      type: 'tool_use',
      toolUse: { type: 'tool_use', id: call.id, name: call.name, input: call.input },
    })),
    { type: 'stop' },
  ]
}

function buildEngine(
  chats: StreamChunk[][],
  runner: ReviewRunner,
  cwd: string,
  opts: {
    review?: boolean
    verification?: boolean
    verificationCwd?: string | (() => string)
  } = {},
): { engine: QueryEngine; chats: () => number } {
  const counter = { n: 0 }
  const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
  registry.register('test', {
    config: CONFIG,
    chat: async function* () {
      const chunks = chats[Math.min(counter.n, chats.length - 1)] ?? []
      counter.n++
      for (const chunk of chunks) yield chunk
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })

  const tools = new Map<string, ToolDefinition>([
    ['Write', writeTool()],
    ['Bash', bashTool()],
  ])
  const engine = new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    tools,
  )
  engine.setReviewGate({
    enabled: opts.review ?? true,
    maxRounds: 2,
    cwd,
    runner,
  })
  engine.setVerificationBaseline({
    enabled: opts.verification ?? true,
    cwd: opts.verificationCwd ?? cwd,
  })
  return { engine, chats: () => counter.n }
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of gen) chunks.push(chunk)
  return chunks
}

function warnings(chunks: StreamChunk[]): string[] {
  return chunks.filter((c) => c.type === 'warning').map((c) => c.content ?? '')
}

describe('verification baseline stop source', () => {
  it('blocks once when checks are missing', async () => {
    const dir = tempProject()
    const chats: StreamChunk[][] = [
      toolTurn([{ id: 'w1', name: 'Write', input: { file_path: join(dir, 'src/main.rs') } }]),
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
      [{ type: 'text', content: 'fixed' }, { type: 'stop' }],
    ]
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine, chats: chatCount } = buildEngine(chats, runner, dir)

    const chunks = await collect(engine.process('build it'))

    expect(warnings(chunks).filter((w) => w.includes('cargo test'))).toHaveLength(1)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0]![0].baseline?.missing).toContain('cargo test')
    expect(chatCount()).toBe(3)
  })

  it('does not block when every check ran after the write', async () => {
    const dir = tempProject()
    const chats: StreamChunk[][] = [
      toolTurn([
        { id: 'w1', name: 'Write', input: { file_path: join(dir, 'src/main.rs') } },
        { id: 'b1', name: 'Bash', input: { command: 'cargo fmt --check' } },
        { id: 'b2', name: 'Bash', input: { command: 'cargo clippy' } },
        { id: 'b3', name: 'Bash', input: { command: 'cargo test' } },
      ]),
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ]
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(chats, runner, dir)

    const chunks = await collect(engine.process('build it'))

    expect(warnings(chunks)).toHaveLength(0)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0]![0].baseline?.missing).toEqual([])
  })

  it('does not block when only non-source files were written', async () => {
    const dir = tempProject()
    const chats: StreamChunk[][] = [
      toolTurn([{ id: 'w1', name: 'Write', input: { file_path: join(dir, 'README.md') } }]),
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ]
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(chats, runner, dir)

    const chunks = await collect(engine.process('write docs'))

    expect(warnings(chunks)).toHaveLength(0)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(runner.mock.calls[0]![0].baseline).toBeUndefined()
  })

  it('warns instead of blocking when roundsLeft is spent', async () => {
    const dir = tempProject()
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine([], runner, dir, { review: false })

    const state = engine as unknown as {
      turnWriteEvents: Array<{ path: string; seq: number }>
      turnPrompt: string
      stopCheck: (roundsLeft: number) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.turnWriteEvents = [{ path: join(dir, 'src/main.rs'), seq: 1 }]
    state.turnPrompt = 'build it'

    const result = await state.stopCheck(0)

    expect(result.block).toBeNull()
    expect(result.systemMessage).toContain('cargo test')
  })

  it('reports both gates from the wired config', () => {
    const dir = tempProject()
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine([], runner, dir)
    expect(engine.getSelfCheckStatus()).toEqual({ reviewGate: true, verification: true })
  })

  it('reports a disabled gate as false', () => {
    const dir = tempProject()
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine([], runner, dir, { review: false, verification: false })
    expect(engine.getSelfCheckStatus()).toEqual({ reviewGate: false, verification: false })
  })

  it('skips silently when the cwd getter throws', async () => {
    const dir = tempProject()
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine([], runner, dir, {
      review: false,
      verificationCwd: () => {
        throw new Error('ENOENT')
      },
    })

    const state = engine as unknown as {
      turnWriteEvents: Array<{ path: string; seq: number }>
      turnPrompt: string
      stopCheck: (roundsLeft: number) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.turnWriteEvents = [{ path: join(dir, 'src/main.rs'), seq: 1 }]
    state.turnPrompt = 'build it'

    await expect(state.stopCheck(0)).resolves.toEqual({
      block: null,
      systemMessage: undefined,
    })
  })

  it('failed check is reported but not missing', async () => {
    const dir = tempProject()
    const chats: StreamChunk[][] = [
      toolTurn([
        { id: 'w1', name: 'Write', input: { file_path: join(dir, 'src/main.rs') } },
        { id: 'b1', name: 'Bash', input: { command: 'cargo fmt --check' } },
        { id: 'b2', name: 'Bash', input: { command: 'cargo clippy' } },
        { id: 'b3', name: 'Bash', input: { command: 'cargo test' } },
      ]),
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
    ]
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const counter = { n: 0 }
    const registry = new ProviderRegistry([CONFIG], 'test', 'test-model')
    registry.register('test', {
      config: CONFIG,
      chat: async function* () {
        const chunks = chats[Math.min(counter.n, chats.length - 1)] ?? []
        counter.n++
        for (const chunk of chunks) yield chunk
      },
      listModels: async () => [],
      healthCheck: async () => true,
    })
    const engine = new QueryEngine(
      registry,
      new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
      new Map<string, ToolDefinition>([
        ['Write', writeTool()],
        ['Bash', bashTool((cmd) => !cmd.includes('cargo test'))],
      ]),
    )
    engine.setReviewGate({ enabled: true, maxRounds: 2, cwd: dir, runner })
    engine.setVerificationBaseline({ enabled: true, cwd: dir })

    const chunks = await collect(engine.process('build it'))

    expect(warnings(chunks)).toHaveLength(0)
    const baseline = runner.mock.calls[0]![0].baseline!
    expect(baseline.missing).toEqual([])
    expect(baseline.ran).toContainEqual({ command: 'cargo test', ok: false, stale: false })
  })
})
