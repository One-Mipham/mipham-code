import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync } from 'node:fs'
import type { StreamChunk, ToolDefinition } from '../../src/shared/index.ts'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'
import { SessionLog, type SessionEvent } from '../../src/core/session-log'

/**
 * 未知副作用契约的运行时半边。
 *
 * 一条 intent 落盘后进程死掉，恢复时会补一条「结果未知」。这还不够：
 * 模型下一步完全可能原样再发一次同样的调用，而在 `self` 工具上它会直接跑。
 * 这条闸把「再跑一次」变成一次人的决定 —— 没有人在场时就是拒绝。
 */

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-replay-guard-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

function registryWithCall(name: string, input: Record<string, unknown>): ProviderRegistry {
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
          toolUse: { type: 'tool_use' as const, id: 'call_1', name, input },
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

function tool(
  name: string,
  category: ToolDefinition['category'],
  onRun: () => void,
): ToolDefinition {
  return {
    name,
    description: name,
    category,
    permission: 'self',
    parameters: {},
    execute: async () => {
      onRun()
      return { success: true, content: `${name} ran` }
    },
  }
}

function makeEngine(
  tools: ToolDefinition[],
  log: SessionLog,
  permission = new PermissionSystem('default'),
): QueryEngine {
  const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
  context.setLog(log)
  const map = new Map(tools.map((t) => [t.name, t]))
  return new QueryEngine(
    registryWithCall(tools[0]!.name, { file_path: 'x', content: 'y' }),
    context,
    map,
    permission,
  )
}

async function run(engine: QueryEngine): Promise<StreamChunk | undefined> {
  const chunks: StreamChunk[] = []
  for await (const chunk of engine.process('run it')) chunks.push(chunk)
  return chunks.find((c) => c.type === 'tool_result')
}

const PRIOR: SessionEvent = {
  type: 'tool/intent',
  at: 1,
  id: 'prior',
  name: 'Write',
  input: { file_path: 'x', content: 'y' },
}

function priorLog(event: SessionEvent = PRIOR): SessionLog {
  const log = new SessionLog(`replay-${Math.random().toString(36).slice(2)}`)
  log.append(event)
  return log
}

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
})

afterEach(() => {
  rmSync(HOME, { recursive: true, force: true })
})

describe('unknown-effect replay guard', () => {
  it('headless: an identical call with an unknown outcome is refused, not re-run', async () => {
    let ran = 0
    const log = priorLog()
    const engine = makeEngine([tool('Write', 'file', () => ran++)], log)

    const result = await run(engine)

    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
    expect(result?.content).toMatch(/unknown outcome/i)
    expect(result?.content).toMatch(/confirm|reconcil/i)
    // The refused retry must not leave a second intent behind.
    expect(log.events().filter((e) => e.type === 'tool/intent')).toHaveLength(1)
  })

  it('with a human: allow-once runs it and records the reconciliation', async () => {
    let ran = 0
    const log = priorLog()
    const engine = makeEngine([tool('Write', 'file', () => ran++)], log)
    engine.setApprovalPrompter(async () => 'allow-once')

    const result = await run(engine)

    expect(ran).toBe(1)
    expect(result?.isError).toBeFalsy()
    expect(log.events()).toContainEqual(
      expect.objectContaining({ type: 'tool/reconcile', id: 'prior' }),
    )
    // The replay itself also gets an intent before it runs.
    expect(log.events()).toContainEqual(
      expect.objectContaining({ type: 'tool/intent', id: 'call_1', name: 'Write' }),
    )
  })

  it('deny leaves the world untouched and says nothing ran', async () => {
    let ran = 0
    const log = priorLog()
    const engine = makeEngine([tool('Write', 'file', () => ran++)], log)
    engine.setApprovalPrompter(async () => 'deny')

    const result = await run(engine)

    expect(ran).toBe(0)
    expect(result?.isError).toBe(true)
    expect(result?.content).toMatch(/unknown outcome/i)
    expect(log.events().some((e) => e.type === 'tool/reconcile')).toBe(false)
  })

  it('does not gate a call whose previous result is definitive', async () => {
    let ran = 0
    const log = priorLog(PRIOR)
    log.append({
      type: 'tool/result',
      at: 2,
      id: 'prior',
      result: { success: true, content: 'done' },
    })
    const engine = makeEngine([tool('Write', 'file', () => ran++)], log)

    expect((await run(engine))?.isError).toBeFalsy()
    expect(ran).toBe(1)
  })

  it('does not gate read-only tools', async () => {
    let ran = 0
    const log = priorLog({
      type: 'tool/intent',
      at: 1,
      id: 'prior',
      name: 'Read',
      input: { file_path: 'x' },
    })
    const engine = makeEngine([tool('Read', 'file', () => ran++)], log)

    expect((await run(engine))?.isError).toBeFalsy()
    expect(ran).toBe(1)
  })
})
