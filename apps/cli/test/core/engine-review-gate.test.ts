import { describe, it, expect, vi, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextManager } from '../../src/core/context'
import { QueryEngine } from '../../src/core/engine'
import type { ReviewRunner } from '../../src/core/review-gate'
import { ProviderRegistry } from '../../src/providers/registry'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'

const TMP_DIR = mkdtempSync(join(tmpdir(), 'mipham-review-gate-'))
const TEST_FILE = join(TMP_DIR, 'a.ts')
writeFileSync(TEST_FILE, 'export const a = 1\n')

const CONFIG = {
  id: 'test',
  name: 'Test',
  protocol: 'openai-compatible' as const,
  apiKey: 'key',
  models: [],
}

function newRegistry(): ProviderRegistry {
  return new ProviderRegistry([CONFIG], 'test', 'test-model')
}

function writeTool(): ToolDefinition {
  return {
    name: 'Write',
    description: 'stub write',
    category: 'file',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: 'ok' }),
  }
}

function bashTool(): ToolDefinition {
  return {
    name: 'Bash',
    description: 'stub bash',
    category: 'exec',
    permission: 'self',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: 'ok' }),
  }
}

/** A turn that runs one read-only shell command, then answers. */
function bashTurnChats(command: string): StreamChunk[][] {
  return [
    [
      {
        type: 'tool_use',
        toolUse: { type: 'tool_use', id: 'c1', name: 'Bash', input: { command } },
      },
      { type: 'stop' },
    ],
    [{ type: 'text', content: 'done' }, { type: 'stop' }],
  ]
}

/** A turn that writes once, then answers twice (room for one gate round-trip). */
function writeTurnChats(): StreamChunk[][] {
  return [
    [
      {
        type: 'tool_use',
        toolUse: { type: 'tool_use', id: 'c1', name: 'Write', input: { file_path: TEST_FILE } },
      },
      { type: 'stop' },
    ],
    [{ type: 'text', content: 'done' }, { type: 'stop' }],
    [{ type: 'text', content: 'fixed' }, { type: 'stop' }],
    [{ type: 'text', content: 'done again' }, { type: 'stop' }],
    [{ type: 'text', content: 'more' }, { type: 'stop' }],
  ]
}

function chatOnlyTurn(): StreamChunk[][] {
  return [[{ type: 'text', content: 'hello' }, { type: 'stop' }]]
}

function buildEngine(
  chats: StreamChunk[][],
  runner: ReviewRunner,
  opts: { enabled?: boolean; cwd?: string | (() => string); tools?: ToolDefinition[] } = {},
): { engine: QueryEngine; chats: () => number } {
  const counter = { n: 0 }
  const registry = newRegistry()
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

  const tools = new Map<string, ToolDefinition>([['Write', writeTool()]])
  for (const tool of opts.tools ?? []) tools.set(tool.name, tool)

  const engine = new QueryEngine(
    registry,
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    tools,
  )
  engine.setReviewGate({
    enabled: opts.enabled ?? true,
    maxRounds: 2,
    cwd: opts.cwd ?? '/repo',
    runner,
  })
  return { engine, chats: () => counter.n }
}

async function collect(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of gen) chunks.push(chunk)
  return chunks
}

describe('engine review gate', () => {
  afterAll(() => {
    rmSync(TMP_DIR, { recursive: true, force: true })
  })

  it('does not call the runner when disabled', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(writeTurnChats(), runner, { enabled: false })
    await collect(engine.process('build it'))
    expect(runner).not.toHaveBeenCalled()
  })

  it('does not call the runner when the turn wrote nothing', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(chatOnlyTurn(), runner)
    await collect(engine.process('hello'))
    expect(runner).not.toHaveBeenCalled()
  })

  it('read-only Bash with 2>/dev/null does not trigger the review gate', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(bashTurnChats('ls -la 2>/dev/null'), runner, {
      tools: [bashTool()],
    })
    await collect(engine.process('check startup'))
    expect(runner).not.toHaveBeenCalled()
  })

  it('a directory in turn writes is not passed to the reviewer', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(chatOnlyTurn(), runner)
    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      stopCheck: (
        roundsLeft: number,
        signal?: AbortSignal,
      ) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(TMP_DIR) // a directory, not a reviewable file
    state.turnPrompt = 'check startup'
    const result = await state.stopCheck(1)
    expect(runner).not.toHaveBeenCalled()
    expect(result.block).toBeNull()
  })

  it('passes once and does not block', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine, chats } = buildEngine(writeTurnChats(), runner)
    const chunks = await collect(engine.process('build it'))

    expect(runner).toHaveBeenCalledTimes(1)
    expect(chats()).toBe(2) // tool round + final answer, no continuation
    expect(chunks.filter((c) => c.type === 'warning')).toHaveLength(0)
    expect(runner.mock.calls[0]![0].changedFiles).toEqual([TEST_FILE])
    expect(runner.mock.calls[0]![0].userPrompt).toBe('build it')
  })

  it('FAIL → fix → PASS: calls twice and injects one block', async () => {
    const runner = vi
      .fn<ReviewRunner>()
      .mockResolvedValueOnce({ status: 'fail', findings: 'P1 collision in a.ts:1' })
      .mockResolvedValueOnce({ status: 'pass' })
    const { engine, chats } = buildEngine(writeTurnChats(), runner)
    await collect(engine.process('build it'))

    expect(runner).toHaveBeenCalledTimes(2)
    expect(runner.mock.calls[1]![0].round).toBe(2)
    expect(runner.mock.calls[1]![0].previousFindings).toContain('P1 collision')

    const injected = JSON.stringify(engine.getContext().getMessages())
    expect(injected).toContain('P1 collision')
    expect(chats()).toBe(3) // tool round + final + one continuation
  })

  it('stops after maxRounds with a budget warning', async () => {
    const runner = vi
      .fn<ReviewRunner>()
      .mockResolvedValue({ status: 'fail', findings: 'still broken' })
    const { engine } = buildEngine(writeTurnChats(), runner)
    const chunks = await collect(engine.process('build it'))

    expect(runner).toHaveBeenCalledTimes(2)
    const warnings = chunks.filter((c) => c.type === 'warning')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.content).toContain('2')
  })

  it('runner error: warns once and does not retry', async () => {
    const runner = vi.fn<ReviewRunner>().mockResolvedValue({ status: 'error', message: 'boom' })
    const { engine, chats } = buildEngine(writeTurnChats(), runner)
    const chunks = await collect(engine.process('build it'))

    expect(runner).toHaveBeenCalledTimes(1)
    expect(chats()).toBe(2)
    const warnings = chunks.filter((c) => c.type === 'warning')
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.content).toContain('boom')
  })

  it('turn already aborted: never calls the runner and stays silent', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(writeTurnChats(), runner)

    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      stopCheck: (
        roundsLeft: number,
        signal?: AbortSignal,
      ) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(TEST_FILE)
    state.turnPrompt = 'build it'

    const controller = new AbortController()
    controller.abort()
    const result = await state.stopCheck(1, controller.signal)

    // The user cancelled the turn: no review, and no "could not run" notice —
    // the reviewer would only throw "Aborted" at an already-aborted signal.
    expect(runner).not.toHaveBeenCalled()
    expect(result.block).toBeNull()
    expect(result.systemMessage).toBeUndefined()
  })

  it('aborted mid-review: the runner error is not reported as a gate failure', async () => {
    const controller = new AbortController()
    const runner = vi.fn<ReviewRunner>(async () => {
      controller.abort()
      return { status: 'error' as const, message: 'Aborted' }
    })
    const { engine } = buildEngine(writeTurnChats(), runner)

    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      stopCheck: (
        roundsLeft: number,
        signal?: AbortSignal,
      ) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(TEST_FILE)
    state.turnPrompt = 'build it'

    const result = await state.stopCheck(1, controller.signal)

    expect(runner).toHaveBeenCalledTimes(1)
    expect(result.block).toBeNull()
    expect(result.systemMessage).toBeUndefined()
  })

  it('announces review activity while the reviewer runs', async () => {
    const phases: boolean[] = []
    let release!: () => void
    const runner = vi.fn<ReviewRunner>(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ status: 'pass' })
        }),
    )
    const { engine } = buildEngine(writeTurnChats(), runner)
    engine.setReviewActivityListener((active) => phases.push(active))

    const done = collect(engine.process('build it'))
    await vi.waitFor(() => expect(runner).toHaveBeenCalled())

    // The answer is already on screen at this point; the UI needs its own
    // signal, or the turn looks finished while the reviewer is still working.
    expect(phases).toEqual([true])

    release()
    await done
    expect(phases).toEqual([true, false])
  })

  it('roundsLeft <= 0: FAIL surfaces a warning instead of a block', async () => {
    const runner = vi
      .fn<ReviewRunner>()
      .mockResolvedValue({ status: 'fail', findings: 'collision' })
    const { engine } = buildEngine(writeTurnChats(), runner)

    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      stopCheck: (
        roundsLeft: number,
        signal?: AbortSignal,
      ) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(TEST_FILE)
    state.turnPrompt = 'build it'

    const result = await state.stopCheck(0)
    expect(result.block).toBeNull()
    expect(result.systemMessage).toContain('collision')
  })

  it('resolves the reviewer cwd at review time (so /cd is followed)', async () => {
    let dir = '/first'
    const seen: string[] = []
    const runner: ReviewRunner = async (req) => {
      seen.push(req.cwd)
      return { status: 'pass' }
    }
    const { engine } = buildEngine(writeTurnChats(), runner, { cwd: () => dir })

    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      reviewedAtOps: number
      stopCheck: (roundsLeft: number, signal?: AbortSignal) => Promise<unknown>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(TEST_FILE)
    state.turnPrompt = 'x'

    await state.stopCheck(1)
    dir = '/second'
    state.reviewedAtOps = -1
    await state.stopCheck(1)

    expect(seen).toEqual(['/first', '/second'])
  })

  it('ignores a write callback that fires after its turn ended', async () => {
    let stale: ((path: string) => void) | undefined
    const spawn: ToolDefinition = {
      name: 'Spawn',
      description: 'captures onFileWrite',
      category: 'exec',
      permission: 'self',
      parameters: { type: 'object', properties: {} },
      execute: async (_params, ctx) => {
        stale = ctx.onFileWrite
        return { success: true, content: 'ok' }
      },
    }
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const chats: StreamChunk[][] = [
      [
        {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 'c1', name: 'Spawn', input: {} },
        },
        { type: 'stop' },
      ],
      [{ type: 'text', content: 'done' }, { type: 'stop' }],
      [{ type: 'text', content: 'hello' }, { type: 'stop' }],
    ]
    const { engine } = buildEngine(chats, runner, { tools: [spawn] })

    await collect(engine.process('spawn it'))
    expect(stale).toBeDefined()
    expect(runner).not.toHaveBeenCalled()

    // Start the next turn (which resets the gate state), then let the stale
    // background callback fire. It belongs to the previous turn.
    const next = engine.process('hello')
    await next.next()
    stale!('/tmp/late.txt')
    for await (const _ of next) {
      // drain
    }

    expect(runner).not.toHaveBeenCalled()
  })

  it('forwards the turn signal to the runner', async () => {
    const controller = new AbortController()
    let seen: AbortSignal | undefined
    const runner: ReviewRunner = async (req) => {
      seen = req.signal
      return { status: 'pass' }
    }
    const { engine } = buildEngine(writeTurnChats(), runner)
    await collect(engine.process('build it', controller.signal))
    expect(seen).toBe(controller.signal)
  })

  it('skips the reviewer when every written file was removed before the turn ended', async () => {
    const runner = vi.fn<ReviewRunner>(async () => ({ status: 'pass' as const }))
    const { engine } = buildEngine(writeTurnChats(), runner)

    const state = engine as unknown as {
      reviewWriteOps: number
      turnWrites: Set<string>
      turnPrompt: string
      stopCheck: (
        roundsLeft: number,
        signal?: AbortSignal,
      ) => Promise<{ block: unknown; systemMessage?: string }>
    }
    state.reviewWriteOps = 1
    state.turnWrites.add(join(TMP_DIR, 'scratch-removed.ts'))
    state.turnPrompt = 'x'

    const result = await state.stopCheck(1)

    expect(runner).not.toHaveBeenCalled()
    expect(result.block).toBeNull()
    expect(result.systemMessage).toBeUndefined()
  })
})
