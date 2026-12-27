import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const home = vi.hoisted(() => ({ current: '' }))
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => home.current }
})

await vi.importActual('../../src/core/engine')
const { ContextManager } = await import('../../src/core/context')
const { QueryEngine } = await import('../../src/core/engine')
const { PermissionSystem } = await import('../../src/core/permission')
const { ProviderRegistry } = await import('../../src/providers/registry')
const { runEngineEval, formatEngineEvalReport } = await import('../../src/core/crsi-engine-eval')
import type { StreamChunk, ToolDefinition } from '../../src/shared/types'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'crsi-engine-eval-'))
  home.current = join(root, 'home')
  mkdirSync(home.current, { recursive: true })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const writeTool: ToolDefinition = {
  name: 'Write',
  description: 'Write a file',
  category: 'file',
  permission: 'ask',
  parameters: { type: 'object', properties: {} },
  async execute(params: Record<string, unknown>) {
    const filePath = String(params.file_path)
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, String(params.content), 'utf-8')
    return { success: true, content: 'written' }
  },
}

function makeRegistry(
  turns: Array<(prompt: string) => AsyncGenerator<StreamChunk>>,
): InstanceType<typeof ProviderRegistry> {
  let turn = 0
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
    chat: (req: { messages: Array<{ content: unknown }> }) => {
      const prompt = req.messages
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n')
      const pick = turns[Math.min(turn, turns.length - 1)]!
      turn++
      return pick(prompt)
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  return registry
}

const task = {
  id: 'engine-add',
  category: 'test-driven' as const,
  prompt: '写一个导出 add(a,b) 函数的 TypeScript 模块，返回两数之和。',
  testCode:
    "import { test, expect } from 'bun:test'\nimport { add } from './solution'\ntest('adds', () => expect(add(2, 3)).toBe(5))\n",
  oracleCode: 'export function add(a: number, b: number): number { return a + b }\n',
}

function engineFactory(
  registry: InstanceType<typeof ProviderRegistry>,
  systemPrompt = 'host prompt',
) {
  return () => {
    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    context.setSystemPrompt(systemPrompt)
    return new QueryEngine(
      registry,
      context,
      new Map<string, ToolDefinition>([['Write', writeTool]]),
      new PermissionSystem('bypassPermissions'),
      undefined,
      10,
      false,
    )
  }
}

describe('runEngineEval — coding loop chain', () => {
  it('runs the real tool loop, writes the workspace file, and judges it', async () => {
    let sawSystemPrompt = ''
    const registry = makeRegistry([
      (prompt) =>
        (async function* () {
          const match = prompt.match(/写入文件：([^\n]+)/)
          const filePath = match?.[1]?.trim()
          if (!filePath) throw new Error('prompt did not carry the solution path')
          yield {
            type: 'tool_use',
            toolUse: {
              type: 'tool_use',
              id: 'w1',
              name: 'Write',
              input: {
                file_path: filePath,
                content: 'export function add(a: number, b: number): number { return a + b }\n',
              },
            },
          }
          yield { type: 'stop' }
        })(),
      () =>
        (async function* () {
          yield { type: 'text', content: 'done' }
          yield { type: 'stop' }
        })(),
    ])
    const build = engineFactory(registry)
    const wrapped = () => {
      const engine = build()
      sawSystemPrompt = engine.getContext().getSystemPrompt()
      return engine
    }

    const report = await runEngineEval({
      tasks: [task],
      createEngine: wrapped,
      workspaceRoot: root,
    })
    expect(report.measurable).toBe(true)
    expect(report.score).toBe(100)
    expect(report.passed).toBe(1)
    expect(report.toolCalls).toBeGreaterThan(0)
    expect(report.results[0]?.toolCalls).toBeGreaterThan(0)
    expect(report.results[0]?.usedFile).toBe(true)
    expect(sawSystemPrompt).toContain('host prompt')
    const text = formatEngineEvalReport(report, 'on 臂').join('\n')
    expect(text).toContain('100/100')
    expect(text).toContain('文件作答')
  })

  it('does not fabricate a pass: no tool call + wrong answer scores 0 with 0 tool calls', async () => {
    const registry = makeRegistry([
      () =>
        (async function* () {
          yield { type: 'text', content: 'export function add() { return 0 }\n' }
          yield { type: 'stop' }
        })(),
    ])
    const report = await runEngineEval({
      tasks: [task],
      createEngine: engineFactory(registry),
      workspaceRoot: root,
    })
    expect(report.measurable).toBe(true)
    expect(report.score).toBe(0)
    expect(report.toolCalls).toBe(0)
    expect(report.results[0]?.usedFile).toBeUndefined()
  })

  it('marks a traversal solutionPath as unmeasured instead of writing outside the workspace', async () => {
    const registry = makeRegistry([
      () =>
        (async function* () {
          yield {
            type: 'text',
            content: 'export function add(a: number, b: number) { return a + b }',
          }
          yield { type: 'stop' }
        })(),
    ])
    const report = await runEngineEval({
      tasks: [{ ...task, solutionPath: '../escape.ts' }],
      createEngine: engineFactory(registry),
      workspaceRoot: root,
    })
    expect(report.measurable).toBe(false)
    expect(report.results[0]?.uncertain).toBe(true)
  })

  it('createEngineLoopFactory builds isolated engines with skill text included', async () => {
    const { createEngineLoopFactory } = await import('../../src/core/crsi-engine-eval')
    const registry = makeRegistry([
      () =>
        (async function* () {
          yield { type: 'text', content: 'ok' }
          yield { type: 'stop' }
        })(),
    ])
    const build = createEngineLoopFactory({
      baseSystemPrompt: 'BASE PROMPT',
      skillText: 'SKILL RULES',
      tools: new Map(),
      registry,
    })
    const a = build()
    const b = build()
    expect(a).not.toBe(b)
    expect(a.getContext().getSystemPrompt()).toContain('BASE PROMPT')
    expect(a.getContext().getSystemPrompt()).toContain('SKILL RULES')
  })
})
