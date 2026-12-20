import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import type { ApprovalRequest } from '../../src/core/approval-prompt'

/**
 * The engine half of the interactive approval prompt.
 *
 * The whole point of the seam is that **headless callers are unchanged**: with no
 * prompter attached (daemon, bots, sub-agents, attach mode) every `ask` still
 * becomes the same flat refusal as before. The prompt only exists where a human
 * is on the other end, so these tests pin both sides of that boundary.
 */

// `vi.hoisted`, not a plain const: `engine.ts` pulls `memory-loader.ts`, which
// calls `homedir()` at import time. A plain const is still in the temporal dead
// zone when that import runs — the mock would throw before the first test.
const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-engine-approval-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

// ── Test doubles ──

function registryWithBashCall(
  input: Record<string, unknown> = { command: 'ls' },
): ProviderRegistry {
  const registry = new ProviderRegistry(
    [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
    'test',
    'test-model',
  )
  let turn = 0
  registry.register('test', {
    config: {
      id: 'test',
      name: 'Test',
      protocol: 'openai-compatible' as const,
      apiKey: 'key',
      models: [],
    },
    chat: async function* () {
      if (turn++ === 0) {
        yield {
          type: 'tool_use' as const,
          toolUse: { type: 'tool_use' as const, id: 'call_1', name: 'Bash', input },
        }
      } else {
        yield { type: 'text' as const, content: 'done' }
      }
      yield { type: 'stop' as const }
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  return registry
}

function bashTool(onRun: () => void): ToolDefinition {
  return {
    name: 'Bash',
    description: 'run',
    category: 'exec',
    permission: 'ask',
    parameters: {},
    execute: async () => {
      onRun()
      return { success: true, content: 'ran' }
    },
  }
}

function makeEngine(
  permission: PermissionSystem,
  onRun: () => void,
  input: Record<string, unknown> = { command: 'ls' },
): QueryEngine {
  return new QueryEngine(
    registryWithBashCall(input),
    new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
    new Map([['Bash', bashTool(onRun)]]),
    permission,
  )
}

async function run(engine: QueryEngine, signal?: AbortSignal): Promise<StreamChunk | undefined> {
  const chunks: StreamChunk[] = []
  for await (const chunk of engine.process('run it', signal)) chunks.push(chunk)
  return chunks.find((c) => c.type === 'tool_result')
}

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
})

afterEach(() => {
  rmSync(HOME, { recursive: true, force: true })
})

describe('interactive approval prompt', () => {
  it('no prompter ⇒ the old flat refusal, byte for byte (headless callers unchanged)', async () => {
    let ran = 0
    const engine = makeEngine(new PermissionSystem('default'), () => ran++)

    const result = await run(engine)

    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
    expect(result?.content).toContain('requires approval under "default" mode')
  })

  it('allow once ⇒ the tool runs and nothing is persisted', async () => {
    let ran = 0
    const permission = new PermissionSystem('default')
    const engine = makeEngine(permission, () => ran++)
    const asked: ApprovalRequest[] = []
    engine.setApprovalPrompter(async (req) => {
      asked.push(req)
      return 'allow-once'
    })

    const result = await run(engine)

    expect(ran).toBe(1)
    expect(result?.content).toBe('ran')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.tool).toBe('Bash')
    expect(asked[0]!.mode).toBe('default')
    expect(asked[0]!.rule).toBe('Bash(ls)')
    expect(asked[0]!.cwd).toBe(process.cwd())
    // "Once" must not become a standing grant.
    expect(existsSync(join(HOME, '.mipham', 'settings.json'))).toBe(false)
    expect(
      permission.check(
        bashTool(() => {}),
        { command: 'ls' },
      ),
    ).toBe('ask')
  })

  it('allow always ⇒ the tool runs, the rule is persisted at user level, later calls skip the prompt', async () => {
    let ran = 0
    const permission = new PermissionSystem('default')
    const engine = makeEngine(permission, () => ran++)
    let asked = 0
    engine.setApprovalPrompter(async () => {
      asked++
      return 'allow-always'
    })

    const result = await run(engine)

    expect(ran).toBe(1)
    expect(result?.content).toBe('ran')

    const settingsPath = join(HOME, '.mipham', 'settings.json')
    expect(existsSync(settingsPath)).toBe(true)
    const saved = JSON.parse(readFileSync(settingsPath, 'utf-8')) as {
      permissions: { allow: string[] }
    }
    expect(saved.permissions.allow).toContain('Bash(ls)')

    // The in-memory gate must agree with what was written: a second identical
    // call is allowed without asking again.
    expect(
      permission.check(
        bashTool(() => {}),
        { command: 'ls' },
      ),
    ).not.toBe('ask')

    let ranAgain = 0
    const engineAgain = makeEngine(permission, () => ranAgain++)
    engineAgain.setApprovalPrompter(async () => {
      asked++
      return 'deny'
    })
    const second = await run(engineAgain)
    expect(ranAgain).toBe(1)
    expect(second?.content).toBe('ran')
    expect(asked).toBe(1)
  })

  it('deny ⇒ the tool does not run, and the model is told the user declined (not to self-grant)', async () => {
    let ran = 0
    const engine = makeEngine(new PermissionSystem('default'), () => ran++)
    engine.setApprovalPrompter(async () => 'deny')

    const result = await run(engine)

    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
    expect(result?.content).toContain('user declined')
    // The old remedy told the model to run `/permissions allow`; a denial by a
    // human present is final for this call and must not be talked around.
    expect(result?.content).not.toContain('/permissions allow')
  })

  it('acceptEdits still prompts for a non-verification Bash command', async () => {
    let ran = 0
    // `ls` is on acceptEdits' verification whitelist (auto-approved); a package
    // install is not, and is exactly the case the prompt exists for.
    const engine = makeEngine(new PermissionSystem('acceptEdits'), () => ran++, {
      command: 'npm install',
    })
    let asked = 0
    engine.setApprovalPrompter(async () => {
      asked++
      return 'allow-once'
    })

    await run(engine)

    expect(asked).toBe(1)
    expect(ran).toBe(1)
  })

  it('plan mode never prompts — it is a read-only mode, not a question', async () => {
    let ran = 0
    const engine = makeEngine(new PermissionSystem('plan'), () => ran++)
    let asked = 0
    engine.setApprovalPrompter(async () => {
      asked++
      return 'allow-once'
    })

    const result = await run(engine)

    expect(asked).toBe(0)
    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
  })

  it('auto mode never prompts — the classifier is that mode’s gate', async () => {
    let ran = 0
    const engine = makeEngine(new PermissionSystem('auto'), () => ran++)
    let asked = 0
    engine.setApprovalPrompter(async () => {
      asked++
      return 'allow-once'
    })

    const result = await run(engine)

    expect(asked).toBe(0)
    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
  })

  it('a deny rule is never negotiable from the prompt', async () => {
    let ran = 0
    const permission = new PermissionSystem('default')
    permission.deny('Bash')
    const engine = makeEngine(permission, () => ran++)
    let asked = 0
    engine.setApprovalPrompter(async () => {
      asked++
      return 'allow-once'
    })

    const result = await run(engine)

    expect(asked).toBe(0)
    expect(ran).toBe(0)
    expect(result?.content).toContain('deny rule')
  })

  it('aborting the turn while the prompt is open ⇒ deny, not a hang', async () => {
    let ran = 0
    const engine = makeEngine(new PermissionSystem('default'), () => ran++)
    let asked = 0
    engine.setApprovalPrompter(() => {
      asked++
      // A human who walked away: the UI never resolves this on its own.
      return new Promise(() => {})
    })

    const controller = new AbortController()
    setTimeout(() => controller.abort(), 10)
    const result = await run(engine, controller.signal)

    expect(asked).toBe(1)
    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
    expect(result?.content).toContain('user declined')
  })
})
