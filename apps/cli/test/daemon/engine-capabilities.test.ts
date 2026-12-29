/**
 * daemon 侧引擎接线的**行为**证明（ROADMAP T5）。
 *
 * 同目录的 `test/integrity/daemon-capability-parity.test.ts` 守的是「源码对等」——
 * 它证明 `wireDaemonEngine` 调了哪些 setter。但源码对等**分不出「接了」和「接到了
 * 错对象」**：把 `setSkills(skills)` 写成 `setSkills(new SkillsLoader())`（空 loader）
 * 守卫照样绿，而 daemon 的 `Skill` 工具仍然每次调用都返回错误。所以这里补上真刀真枪
 * 跑一遍的那一层。
 *
 * 全部测试**不开端口**（`test/daemon/server.test.ts` 仍是唯一开端口的文件），
 * 直接构造引擎 + 真实工具注册表，走 `engine.process()`。
 */

import { describe, it, expect, afterEach, vi } from 'vitest'

// Isolate from the real ~/.mipham. Two reasons, not one: `createToolRegistry()`
// reads the user-level masking policy there, and the project-hooks gate now
// consults the *trust store*, which also lives under the home directory — a test
// that read the real one would pass or fail according to whether the machine
// running it happens to have the temp root trusted.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-daemon-caps`,
  }
})

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  attachDaemonSessionLog,
  daemonSessionLogDir,
  resetDaemonSessionBudgets,
  wireDaemonEngine,
} from '../../src/daemon/engine-capabilities'
import { setAssertModelVisibleDebug } from '../../src/core/session-log'
import { getWorkspaceTrust, resetWorkspaceTrust } from '../../src/core/workspace-trust'
import { HookEngine } from '../../src/core/hooks'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { createToolRegistry } from '../../src/tools'
import { ProviderRegistry } from '../../src/providers/registry'
import { createVajraRuntime } from '../../src/core/vajra-runtime'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../../src/config/defaults'
import type { ConstitutionLoader } from '../../src/core/constitution-loader'
import { SKILLS_KEY } from '../../src/skills/seam'
import { LLM_KEY } from '../../src/providers/llm'
import type { StreamChunk, ToolDefinition } from '../../src/shared'

// ── Helpers ──

const created: string[] = []

/**
 * A throwaway workspace. `realpathSync` matters on macOS: `tmpdir()` is a symlink
 * (`/var` → `/private/var`), and cwd-keyed memoization compares raw strings, so a
 * non-canonical path would make "same cwd" tests silently miss the cache.
 */
function makeWorkspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-daemon-caps-')))
  created.push(dir)
  return dir
}

afterEach(() => {
  while (created.length > 0) rmSync(created.pop()!, { recursive: true, force: true })
  resetDaemonSessionBudgets()
  // The trust store is a module-level singleton over a file in the (mocked)
  // home — without this, a test that trusts its workspace would hand that trust
  // to every later test.
  resetWorkspaceTrust()
  rmSync(join(homedir(), '.mipham'), { recursive: true, force: true })
})

function mockContext(): ContextManager {
  return new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
}

function conversationText(engine: QueryEngine): string {
  return engine
    .getContext()
    .getMessages()
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n')
}

/**
 * A registry whose provider replays a scripted sequence of turns.
 *
 * The last turn repeats once exhausted — `process()` runs at least two turns when a
 * tool is used (the first yields the `tool_use`, the second is the continuation),
 * and a generator that ran out would otherwise hang the loop.
 */
function scriptedRegistry(turns: Array<() => AsyncGenerator<StreamChunk>>): ProviderRegistry {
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
    chat: () => {
      const pick = turns[Math.min(turn, turns.length - 1)]!
      turn++
      return pick()
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  return registry
}

/** Active provider always fails; a healthy default is available to fall back to. */
function failingActiveRegistry(calls: { active: number; fallback: number }): ProviderRegistry {
  const registry = new ProviderRegistry([], 'good', 'good-model')
  registry.register('good', {
    config: {
      id: 'good',
      name: 'Good',
      protocol: 'openai-compatible' as const,
      apiKey: 'k',
      models: [
        {
          id: 'good-model',
          name: 'Good Model',
          providerId: 'good',
          contextWindow: 1000,
          maxOutput: 100,
          vision: false,
          status: 'active' as const,
        },
      ],
    },
    chat: async function* () {
      calls.fallback++
      yield { type: 'text', content: 'fallback response' }
      yield { type: 'stop' }
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  registry.register('bad', {
    config: {
      id: 'bad',
      name: 'Bad',
      protocol: 'openai-compatible' as const,
      apiKey: 'k',
      models: [],
    },
    chat: async function* () {
      calls.active++
      throw new Error('ECONNREFUSED: connection refused')
    },
    listModels: async () => [],
    healthCheck: async () => true,
  })
  registry.switchProvider('bad', 'bad-model')
  return registry
}

function newEngine(registry: ProviderRegistry, tools?: Map<string, ToolDefinition>): QueryEngine {
  // Default: `createToolRegistry()` with no context — exactly what the daemon does.
  // That is what makes D1 meaningful: the registry really does carry the `Skill` tool.
  // `tools` is only overridden by the rules tests, see `readToolTouching`.
  return new QueryEngine(registry, mockContext(), tools ?? createToolRegistry())
}

/**
 * A `Read` tool that only *reports* touching `filePath` — no filesystem access.
 *
 * The rules tests (D3 / D7) must not use the real `Read` from `createToolRegistry()`:
 * it enforces a **workspace boundary against `process.cwd()`**, and a `mkdtempSync`
 * workspace is outside it. Worse, it *throws* — and `engine.ts:1222`
 * `trackTouchedFile()` sits **after** `tool.execute()`, so a throwing tool means no
 * touched file, no rule injection, and a red test that says nothing about
 * `setRulesLoader`. The rules seam is what D3/D7 are about; the reader is scaffolding.
 */
function readToolTouching(filePath: string): ToolDefinition {
  return {
    name: 'Read',
    description: 'Read a file',
    category: 'system',
    permission: 'self',
    parameters: {},
    execute: async () => ({ success: true, content: `read ${filePath}` }),
  }
}

function makeToolMap(tools: ToolDefinition[]): Map<string, ToolDefinition> {
  const map = new Map<string, ToolDefinition>()
  for (const t of tools) map.set(t.name, t)
  return map
}

/** The scripted two-turn shape shared by D3 / D7: one `Read`, then a closing text turn. */
function readTurn(target: string): Array<() => AsyncGenerator<StreamChunk>> {
  return [
    async function* () {
      yield {
        type: 'tool_use',
        toolUse: { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: target } },
      }
      yield { type: 'stop' }
    },
    async function* () {
      yield { type: 'text', content: 'done' }
      yield { type: 'stop' }
    },
  ]
}

async function drain(engine: QueryEngine, prompt: string): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of engine.process(prompt)) chunks.push(chunk)
  return chunks
}

/** Write `<workspace>/extra-skills/probe.SKILL.md`. */
function writeProbeSkill(workspace: string): string {
  const dir = join(workspace, 'extra-skills')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'probe.SKILL.md'),
    '---\nname: probe\ndescription: daemon wiring probe\n---\n\nPROBE-BODY-MARKER\n',
  )
  return dir
}

// ── Tests ──

describe('wireDaemonEngine — behaviour', () => {
  it('D1: the Skill tool actually works (a real skills loader reaches the tool context)', async () => {
    const cwd = makeWorkspace()
    const skillsPaths = [writeProbeSkill(cwd)]
    const registry = scriptedRegistry([
      async function* () {
        yield {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 'c1', name: 'Skill', input: { skill: 'probe' } },
        }
        yield { type: 'stop' }
      },
      async function* () {
        yield { type: 'text', content: 'done' }
        yield { type: 'stop' }
      },
    ])

    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, skillsPaths, sessionId: 'test' })
    await drain(engine, 'invoke the probe skill')

    const text = conversationText(engine)
    // 这条是本文件最强的一条：文本对等的守卫分不出「接了」与「接到了空 loader」，
    // 只有真跑一次才知道 `ctx.skillsLoader` 里是不是**装着 probe 的那个** loader。
    expect(text).toContain('── Skill Invoked: probe ──')
    expect(text).toContain('PROBE-BODY-MARKER')
    expect(text).not.toContain('SkillsLoader not available')
  })

  it('completion evidence gate: the configured mode reaches the tool context', async () => {
    const cwd = makeWorkspace()
    let seen: string | undefined
    const tools = makeToolMap([
      {
        name: 'ProbeGate',
        description: 'reports the gate mode it was handed',
        category: 'system',
        permission: 'self',
        parameters: {},
        execute: async (_p, tctx) => {
          seen = tctx.completionEvidenceGate
          return { success: true, content: 'ok' }
        },
      },
    ])
    const registry = scriptedRegistry([
      async function* () {
        yield {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 'g1', name: 'ProbeGate', input: {} },
        }
        yield { type: 'stop' }
      },
      async function* () {
        yield { type: 'text', content: 'done' }
        yield { type: 'stop' }
      },
    ])

    const engine = newEngine(registry, tools)
    wireDaemonEngine(engine, {
      cwd,
      registry,
      sessionId: 'test',
      completionEvidence: 'block',
    })
    await drain(engine, 'go')

    expect(seen).toBe('block')
  })

  it('D2: provider fallback still works on the daemon path (wiring setLlm did not disable it)', async () => {
    const cwd = makeWorkspace()
    const calls = { active: 0, fallback: 0 }
    const registry = failingActiveRegistry(calls)

    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })
    const chunks = await drain(engine, 'hi')

    // `wireDaemonEngine` 注入的正是 registry 本人 —— 修 `chatWithFallback` 判据之前，
    // 这一步会让 daemon 唯一还活着的 provider 回退**静默消失**（引擎只剩一个 error 块）。
    // 这条把「先修语义再对等」的顺序约束变成机械的：先落步 2 后落步 1 必红。
    expect(chunks.some((c) => c.type === 'warning')).toBe(true)
    expect(chunks.some((c) => c.type === 'text' && c.content === 'fallback response')).toBe(true)
    expect(registry.getActive().config.id).toBe('good')
    // `active: 2` = 失败的活动 provider 被原地重试了一次，之后才轮到跨 provider 回退；
    // `fallback: 1` = 回退本身仍只跑一趟（重试没有变成重试循环）。daemon 路径走的是同一个
    // `chatWithFallback`，故这条读数与 CLI 侧逐字相同 —— 它同时也是一致性断言。
    expect(calls).toEqual({ active: 2, fallback: 1 })
  })

  it("D2b: the degraded-to warning restarts the turn — a failed attempt's tool call runs once, not twice", async () => {
    const cwd = makeWorkspace()
    let probeCalls = 0
    const tools = makeToolMap([
      {
        name: 'ProbeTool',
        description: 'counts its own invocations',
        category: 'system',
        permission: 'self',
        parameters: {},
        execute: async () => {
          probeCalls++
          return { success: true, content: 'probed' }
        },
      },
    ])

    const registry = new ProviderRegistry([], 'good', 'good-model')
    let fallbackCalls = 0
    registry.register('good', {
      config: {
        id: 'good',
        name: 'Good',
        protocol: 'openai-compatible' as const,
        apiKey: 'k',
        models: [
          {
            id: 'good-model',
            name: 'Good Model',
            providerId: 'good',
            contextWindow: 1000,
            maxOutput: 100,
            vision: false,
            status: 'active' as const,
          },
        ],
      },
      chat: async function* () {
        fallbackCalls++
        // The fallback names its own call (`f1`) — that is the one that must run.
        if (fallbackCalls === 1) {
          yield {
            type: 'tool_use',
            toolUse: { type: 'tool_use', id: 'f1', name: 'ProbeTool', input: {} },
          }
        }
        yield { type: 'text', content: 'fallback done' }
        yield { type: 'stop' }
      },
      listModels: async () => [],
      healthCheck: async () => true,
    })
    let activeCalls = 0
    registry.register('bad', {
      config: {
        id: 'bad',
        name: 'Bad',
        protocol: 'openai-compatible' as const,
        apiKey: 'k',
        models: [],
      },
      chat: async function* () {
        activeCalls++
        // Stream a tool call, *then* die. This is the shape that makes the missing
        // `restart` observable: the failed attempt's `tool_use` is already in the
        // consumer's accumulator by the time the fallback starts.
        yield {
          type: 'tool_use',
          toolUse: { type: 'tool_use', id: 'a1', name: 'ProbeTool', input: {} },
        }
        throw new Error('ECONNRESET: socket hang up')
      },
      listModels: async () => [],
      healthCheck: async () => true,
    })
    registry.switchProvider('bad', 'bad-model')

    const engine = newEngine(registry, tools)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })
    await drain(engine, 'hi')

    // The active provider is tried twice (original + one same-provider retry), and
    // each attempt discards its own `a1` via the retry warning's `restart`. The
    // fallback's `f1` is the only call left — so 1. Drop `restart` from the
    // degraded-to warning and this reads 2: the failed attempt's call survives
    // alongside the fallback's, and a side-effecting tool runs twice.
    expect(activeCalls).toBe(2)
    expect(probeCalls).toBe(1)
  })

  it('D3: path-scoped rules load from the session cwd (absolute tool paths still match)', async () => {
    const cwd = makeWorkspace()
    mkdirSync(join(cwd, '.mipham', 'rules'), { recursive: true })
    writeFileSync(
      join(cwd, '.mipham', 'rules', 'probe.md'),
      '---\npaths: "*.ts"\ndescription: probe rule\n---\n\nRULE-BODY-MARKER\n',
    )
    // 规则匹配是**按后缀**的（`rules-loader.ts:120-140` 自述不锚定规则目录），所以
    // 绝对 `file_path` 也必须命中 —— 这正是 daemon 场景（工具上下文里 cwd 是 daemon
    // 根，而 file_path 是绝对的）。用桩 Read 而非真 Read，理由见 `readToolTouching`。
    const target = join(cwd, 'probe-target.ts')

    const registry = scriptedRegistry(readTurn(target))
    const engine = newEngine(registry, makeToolMap([readToolTouching(target)]))
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })
    await drain(engine, 'read the file')

    expect(conversationText(engine)).toContain('[Rule: probe]')
  })

  it('D4: settings.json hooks are registered for this cwd', async () => {
    const cwd = makeWorkspace()
    // Trust first: project-level hooks are repository-controlled code execution,
    // so the loader reads them only when the caller vouches for the workspace.
    // This test is the *trusted* half; D4b is the other.
    getWorkspaceTrust().trust(cwd)
    mkdirSync(join(cwd, '.mipham'), { recursive: true })
    // matcher 用一个**全局唯一**的字面量：`loadSettingsJson` 同时读 `<cwd>/.mipham`
    // 与 `MIPHAM_HOME`（`config/loader.ts:238`），而 setup 把 homedir mock 成所有测试
    // **共用**的临时目录，别的测试文件可能往里写 settings.json。唯一字面量让「看见了
    // 它」只可能是读了本 cwd 那份，不需要靠「home 是干净的」这个不可控前提。
    writeFileSync(
      join(cwd, '.mipham', 'settings.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: 'DaemonCapsProbeTool', hooks: [{ type: 'code' }] }],
        },
      }),
    )

    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

    const hooks = engine.getHookEngine()
    expect(hooks).toBeDefined()

    // `listHooks()` 是这里**唯一**诚实的观测点。曾想用 `getHookHealth()`（跑一次就看
    // 到痕迹），但它做不到：`recordSuccess` 是 get-then-update
    // （`hooks.ts:225-233`，`const h = this.health.get(key); if (h) {...}`），
    // **从不新建**条目 —— 只有 `recordFailure` 会。健康表因此证明不了「跑过」。
    // `PreToolUse:Bash` is the built-in merge gate. It is here on purpose: the
    // daemon must carry the same guards as the interactive CLI, and listing it
    // is what proves that path is wired rather than assumed.
    expect(hooks!.listHooks().map((h) => `${h.event}:${h.toolName ?? '*'}`)).toEqual([
      'PreToolUse:Bash',
      'PreToolUse:DaemonCapsProbeTool',
    ])

    // 这条是**冒烟**不是证明：`type: 'code'` 走 `executeHook` 的 `default` 分支直接返回
    // `{ allowed: true }`（`hooks-executor.ts:13-30`），全程不 spawn、也不留任何痕迹 ——
    // command / http 两个真会出境的类型都没被这条 fixture 用到。它能证明的只是「按这条
    // matcher 执行不会炸」，注册本身由上面的 `listHooks()` 负责。
    const result = await hooks!.executePreToolUse('DaemonCapsProbeTool', {}, 's1')
    expect(result.allowed).toBe(true)
  })

  // N1's daemon half. `isCwdAllowed` admits any session cwd inside the daemon's
  // own root without consulting trust (`workspace-guard.ts:27`), and this path
  // never runs the interactive prompt — so before the gate landed, a daemon
  // started in an untrusted clone would spawn that repo's hook commands on
  // request. The claim under test is asymmetric on purpose: the *project* hook
  // must be gone while the *user-level* hook survives, so this cannot pass by
  // registering nothing at all.
  it('D4b: project hooks are dropped for an untrusted cwd, user hooks kept', async () => {
    const cwd = makeWorkspace()
    mkdirSync(join(cwd, '.mipham'), { recursive: true })
    writeFileSync(
      join(cwd, '.mipham', 'settings.json'),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'UntrustedProjectProbe', hooks: [{ type: 'code' }] }] },
      }),
    )
    mkdirSync(join(homedir(), '.mipham'), { recursive: true })
    writeFileSync(
      join(homedir(), '.mipham', 'settings.json'),
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'TrustedUserProbe', hooks: [{ type: 'code' }] }] },
      }),
    )

    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

      const registered = engine
        .getHookEngine()!
        .listHooks()
        .map((h) => `${h.event}:${h.toolName ?? '*'}`)

      expect(registered).toEqual(['PreToolUse:Bash', 'PreToolUse:TrustedUserProbe'])
      expect(registered).not.toContain('PreToolUse:UntrustedProjectProbe')

      // The skip is not silent — a gate that fails quietly is indistinguishable
      // from one that passed.
      expect(write.mock.calls.map((c) => String(c[0])).join('')).toContain('skipped hooks from')
    } finally {
      write.mockRestore()
    }
  })

  // The other half of the same judgement: a workspace with no hooks at all is
  // not a workspace whose hooks were skipped. Warning there would be a claim
  // about an object that never existed.
  it('D4c: an untrusted cwd with no project hooks warns about nothing', () => {
    const cwd = makeWorkspace()

    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

      expect(write.mock.calls.map((c) => String(c[0])).join('')).not.toContain('skipped hooks')
    } finally {
      write.mockRestore()
    }
  })

  // A hook runs *for a session*, so "where am I" has to mean that session's cwd.
  // The daemon serves many sessions from one process, and `process.cwd()` is the
  // directory the daemon itself was started in — which belongs to none of them.
  // Observed through the handler rather than through a new getter: what matters
  // is the value that actually reaches a hook, not one stored beside it.
  it('D4d: hooks run for the session cwd, not the daemon’s own', async () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

    const seen: Array<string | undefined> = []
    engine.getHookEngine()!.register({
      event: 'PreToolUse',
      toolName: 'DaemonCwdProbe',
      handler: async (c) => {
        seen.push(c.cwd)
        return { allowed: true }
      },
    })

    await engine.getHookEngine()!.executePreToolUse('DaemonCwdProbe', {}, 's1')

    expect(seen).toEqual([cwd])
    // The regression this pins: `makeWorkspace()` is a temp dir, so before the
    // fix this read the *daemon's* cwd. Asserting `not.toBe` keeps the test
    // honest if the two ever coincide by accident.
    expect(seen[0]).not.toBe(process.cwd())
  })

  it('D5: project agents load from the session cwd', () => {
    const cwd = makeWorkspace()
    mkdirSync(join(cwd, '.mipham', 'agents'), { recursive: true })
    const agentPath = join(cwd, '.mipham', 'agents', 'probe.md')
    writeFileSync(agentPath, '---\nname: probe\ndescription: probe agent\n---\n\nYou are probe.\n')

    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

    // 钉的是「接线」，不是「可达性」：`Agent` 工具在 daemon 的默认权限档下仍然是
    // `ask`（daemon 钳到 4 档是设计，见 server.ts 的 DAEMON_PERMISSION_MODES）。
    const resolved = engine.getAgentRegistry()?.resolve('probe')
    expect(resolved?.name).toBe('probe')
    expect(resolved?.filePath).toBe(agentPath)
    expect(resolved?.source).toBe('project')
  })

  it('D6: per-cwd memoization — same cwd shares, different cwd does not', () => {
    const cwdA = makeWorkspace()
    const cwdB = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])

    const first = newEngine(registry)
    wireDaemonEngine(first, { cwd: cwdA, registry, sessionId: 'test-first' })
    const second = newEngine(registry)
    wireDaemonEngine(second, { cwd: cwdA, registry, sessionId: 'test-second' })
    const other = newEngine(registry)
    wireDaemonEngine(other, { cwd: cwdB, registry, sessionId: 'test-other' })

    // 记忆化是有意的决策（daemon 长命、cwd 受 workspace-guard 约束），钉住它以免
    // 日后被「简化」成全局单例 —— 那会让所有会话共用第一个 cwd 的 hooks 与 agents。
    expect(second.getHookEngine()).toBe(first.getHookEngine())
    expect(second.getAgentRegistry()).toBe(first.getAgentRegistry())
    expect(other.getHookEngine()).not.toBe(first.getHookEngine())
    expect(other.getAgentRegistry()).not.toBe(first.getAgentRegistry())
  })

  it('D7: the rules loader is per-session, NOT memoized (a long-lived daemon must see new rules)', async () => {
    const cwd = makeWorkspace()
    const rulesDir = join(cwd, '.mipham', 'rules')
    mkdirSync(rulesDir, { recursive: true })
    writeFileSync(join(rulesDir, 'first.md'), '---\npaths: "*.ts"\n---\n\nFIRST-RULE-BODY\n')
    const target = join(cwd, 'probe-target.ts')
    const tools = () => makeToolMap([readToolTouching(target)])

    const earlyRegistry = scriptedRegistry(readTurn(target))
    const early = newEngine(earlyRegistry, tools())
    wireDaemonEngine(early, { cwd, registry: earlyRegistry, sessionId: 'test-early' })

    // 会话期间新增一条规则，然后为同一 cwd 接第二个会话。
    writeFileSync(join(rulesDir, 'second.md'), '---\npaths: "*.ts"\n---\n\nSECOND-RULE-BODY\n')
    const lateRegistry = scriptedRegistry(readTurn(target))
    const late = newEngine(lateRegistry, tools())
    wireDaemonEngine(late, { cwd, registry: lateRegistry, sessionId: 'test-late' })

    await drain(late, 'read the file')
    expect(conversationText(late)).toContain('[Rule: second]')

    // 关键的一条：`early` 必须**看不见**后加的规则。如果 loader 是按 cwd 记忆化的，
    // `late` 接线时 `setRulesLoader` 的那次 `load()` 会把**共享的那一只**重新载入，
    // `early` 于是也会看见 second —— 这条断言就是用来排除那种实现的。
    await drain(early, 'read the file')
    const earlyText = conversationText(early)
    expect(earlyText).toContain('[Rule: first]')
    expect(earlyText).not.toContain('[Rule: second]')
  })

  // ── 系统提示（此前 daemon 一条都没有）────────────────────────────────
  //
  // 这条路径喂着经渠道（飞书 / Telegram / 企微 / 钉钉）、`attach` 远端与会话基准
  // 驱动的会话。缺的**不是**「提示朴素一点」：集团 MIPHAM.md §〇 的身份声明是
  // 强制性条款，而它在无头路径上从来没到过模型手里。
  //
  // 起点断言（`promptBefore === ''`）是这条用例的正对照：它证明「空」确实是接线前
  // 的真实状态，而不是我用一个恰好也成立的 `toContain` 骗过自己。
  it('D19: the system prompt carries the session’s instruction files and skills reminder', () => {
    const cwd = makeWorkspace()
    writeFileSync(join(cwd, 'MIPHAM.md'), '# 身份\n\nDAEMON-IDENTITY-MARKER\n')
    writeFileSync(join(cwd, 'CLAUDE.md'), '# 规则\n\nDAEMON-PROJECT-RULE-MARKER\n')
    const skillsPaths = [writeProbeSkill(cwd)]

    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const promptBefore = engine.getContext().getSystemPrompt()

    wireDaemonEngine(engine, { cwd, registry, skillsPaths, sessionId: 'test' })

    const prompt = engine.getContext().getSystemPrompt()
    expect(promptBefore).toBe('')
    expect(prompt).toContain('DAEMON-IDENTITY-MARKER')
    expect(prompt).toContain('DAEMON-PROJECT-RULE-MARKER')
    // 第三个块：skills 提醒。少了它，daemon 的 `Skill` 工具就成了模型不知道存在的东西。
    expect(prompt).toContain('- probe: daemon wiring probe')
    // `buildSystemPrompt()` 结尾没有换行，而提醒块以 `<system-reminder>` 开头 ——
    // 直接相加会把标签粘在最后一句末尾（CLI 侧用 `\n\n` 连接）。钉住连接符。
    expect(prompt).toContain('\n\n<system-reminder>')
  })

  // 权限段**读时派生**，不是组装时烘进提示的一份拷贝。daemon 的档位会经 `set_mode`
  // 在会话中途变：烘进去的那份会让模型拿着旧指令去拒绝**它已被允许**做的事
  // （往宽切尤其致命）—— 这条用「切一次档、提示跟着变」把它钉住。
  it('D20: the permission block follows the live mode, not a copy taken at wiring time', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

    const context = engine.getContext()
    expect(context.getSystemPrompt()).toContain('You are in **default** mode.')

    engine.getPermission().setMode('plan')
    expect(context.getSystemPrompt()).toContain('You are in **plan** mode.')
    expect(context.getSystemPrompt()).not.toContain('You are in **default** mode.')
  })

  // ── 会话日志（daemon 此前一条 JSONL 都不写）──────────────────────────
  //
  // 这条路径是 T7 企业版「审计日志导出」的地基。设计的要点不是「写一个文件」，而是
  // **写的是哪一份**：daemon 的历史真源是 SQLite，日志只记本进程窗口内发生的事。
  it('D21: writes an audit log, without mirroring the history the DB already holds', async () => {
    const cwd = makeWorkspace()
    const sessionId = '11111111-2222-3333-4444-555555555555'
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'text', content: 'ACK' }
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    // 模拟 server.ts 的 DB 回灌：这条历史在**挂日志之前**就已经在 messages 里了。
    engine.getContext().addMessage({ role: 'user', content: 'DB-HISTORY-MARKER' })

    attachDaemonSessionLog(engine, {
      sessionId,
      cwd,
      provider: 'test',
      model: 'test-model',
      permissionMode: 'default',
    })
    await drain(engine, 'AUDIT-TURN-MARKER')

    const file = join(daemonSessionLogDir(), `daemon-${sessionId}.jsonl`)
    expect(existsSync(file)).toBe(true)
    const raw = readFileSync(file, 'utf-8')
    expect(raw).toContain('session/start')
    expect(raw).toContain('AUDIT-TURN-MARKER')
    // 镜像历史有两个后果：引擎重建时重复追加（WorkerPool 会驱逐空闲 worker），
    // 以及把审计增量伪装成完整历史。
    expect(raw).not.toContain('DB-HISTORY-MARKER')
    // 关键的一条：它**不在** CLI 的 sessions 目录里 ⇒ `--resume` 结构上够不到它。
    // 否则用户会看到一个"能恢复、恢复出来缺半截"的会话。
    expect(existsSync(join(homedir(), '.mipham', 'sessions', `daemon-${sessionId}.jsonl`))).toBe(
      false,
    )
  })

  // 「model-visible means logged」这条不变量只对**完整**日志成立。残缺日志会对每一行旧
  // 历史报警 —— 调试断言开着时，那会把整个 daemon 会话炸掉。故它必须跟着 `authoritative`
  // 一起关掉；**关掉的是断言，写通照常**（上一条 D10 就是写通的证据）。
  it('D22: the runtime log assertion does not fire on the daemon’s partial log', async () => {
    const cwd = makeWorkspace()
    const sessionId = '99999999-8888-7777-6666-555555555555'
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'text', content: 'ACK' }
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    engine.getContext().addMessage({ role: 'user', content: 'PRE-EXISTING-HISTORY' })
    attachDaemonSessionLog(engine, {
      sessionId,
      cwd,
      provider: 'test',
      model: 'test-model',
      permissionMode: 'default',
    })

    setAssertModelVisibleDebug(true)
    try {
      // 不抛就是这条用例的全部内容：dev 下开着断言跑 daemon 任务不该死。
      await drain(engine, 'hello')
    } finally {
      // 模块级开关，漏撤会把后面所有测试的语义都改掉。
      setAssertModelVisibleDebug(false)
    }

    expect(conversationText(engine)).toContain('PRE-EXISTING-HISTORY')
  })
})

// ── 会话费用帽 ──

function writeUserSettings(settings: Record<string, unknown>): void {
  const dir = join(homedir(), '.mipham')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings))
}

function writePricing(): void {
  const dir = join(homedir(), '.mipham')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'pricing.json'),
    JSON.stringify({
      providers: {
        test: {
          'test-model': {
            currency: 'USD',
            inputPerM: 1,
            outputPerM: 0,
            cacheReadPerM: 0,
            cacheWritePerM: 0,
          },
        },
      },
    }),
  )
}

function usageTurn(): () => AsyncGenerator<StreamChunk> {
  return async function* () {
    yield {
      type: 'usage',
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    } as StreamChunk
    yield { type: 'text', content: 'ok' } as StreamChunk
    yield { type: 'stop' } as StreamChunk
  }
}

describe('wireDaemonEngine — CRSI / context / hook lifecycle parity', () => {
  it('CRSI flags reach the tool gate and sub-agent services', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const crsiConfig = {
      preToolHook: false,
      ruleInjection: false,
      autoPatternAnalysis: false,
      autoRuleManagement: false,
    }
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'test', crsiConfig })

    expect(engine.getCrsiConfig()).toEqual(crsiConfig)
    expect(engine.getToolGateDeps().crsiPreToolHook).toBe(false)
    expect(engine.getSubAgentServices().crsiConfig).toEqual(crsiConfig)
  })

  it('registers a cache tracker and a context summarizer', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const summarizerSpy = vi.spyOn(ContextManager.prototype, 'setSummarizer')
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })

      // PrefixCacheTracker reports cached messages; the default no-op tracker
      // always reports zero. This is the observable difference the wiring buys.
      const context = engine.getContext()
      context.markCached([{ role: 'user', content: 'cached' }])
      expect(context.getCacheStatus().cachedMessages).toBe(1)
      expect(summarizerSpy).toHaveBeenCalledTimes(1)
      expect(typeof summarizerSpy.mock.calls[0]?.[0]).toBe('function')
    } finally {
      summarizerSpy.mockRestore()
    }
  })

  it('dispatches SessionStart for the session id, async and non-blocking', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const spy = vi
      .spyOn(HookEngine.prototype, 'executeSessionStart')
      .mockResolvedValue({ allowed: true })
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'session-start-probe' })
      expect(spy).toHaveBeenCalledWith('session-start-probe')
    } finally {
      spy.mockRestore()
    }
  })

  it('shares the Vajra runtime: session scope inherits tools, mounts seams, and dispatches lifecycle events', async () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const loader = {
      load: () => ({ version: 'test', last_modified: '', principles: [] }),
    } as unknown as ConstitutionLoader
    const vajra = createVajraRuntime({
      credentials: DEFAULT_CREDENTIAL_MASKING_CONFIG,
      constitutionLoader: loader,
    })
    const start = vi
      .spyOn(HookEngine.prototype, 'executeSessionStart')
      .mockResolvedValue({ allowed: true })
    const end = vi
      .spyOn(HookEngine.prototype, 'executeSessionEnd')
      .mockResolvedValue({ allowed: true })
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'vajra-session', vajra })

      const session = vajra.getSession('vajra-session')
      expect(session).toBeDefined()
      expect(session!.get('credentials')).toBeDefined()
      expect(session!.get('tool:Read')).toBeDefined()
      expect(session!.get(SKILLS_KEY)).toBeDefined()
      expect(session!.get(LLM_KEY)).toBeDefined()
      // Vajra align gate and engine constitution audit read the same loader.
      expect(engine.getConstitutionLoader()).toBe(loader)
      // SessionStart is dispatched through the Vajra serial event contract.
      expect(start).toHaveBeenCalledWith('vajra-session')

      await expect(vajra.emitSessionEnd('vajra-session')).resolves.toEqual([{ allowed: true }])
      expect(end).toHaveBeenCalledWith('vajra-session')

      expect(vajra.releaseSession('vajra-session')).toBe(true)
      expect(vajra.getSession('vajra-session')).toBeUndefined()
    } finally {
      start.mockRestore()
      end.mockRestore()
      vajra.dispose()
    }
  })

  it('loads enabled plugins into the daemon hook engine (skill/agent/hook parity)', () => {
    const cwd = makeWorkspace()
    const pluginDir = join(homedir(), '.mipham', 'plugins', 'probe-plugin')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(
      join(pluginDir, 'plugin.json'),
      JSON.stringify({
        name: 'probe-plugin',
        version: '1.0.0',
        hooks: [
          {
            type: 'command',
            event: 'Notification',
            command: 'sh',
            args: ['-c', 'true'],
          },
        ],
      }),
    )
    writeFileSync(
      join(homedir(), '.mipham', 'plugins', 'state.json'),
      JSON.stringify([
        {
          name: 'probe-plugin',
          version: '1.0.0',
          path: pluginDir,
          enabled: true,
          installedAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    )
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const engine = newEngine(registry)
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })
      const events = engine
        .getHookEngine()!
        .listHooks()
        .map((h) => `${h.event}:${h.toolName ?? '*'}`)
      expect(events).toContain('Notification:*')
    } finally {
      write.mockRestore()
    }
  })

  it('refreshes pending CRSI lessons during wiring', async () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' }
      },
    ])
    const inbox = await import('../../src/core/crsi-inbox')
    const spy = vi.spyOn(inbox, 'refreshPendingLessons')
    try {
      const engine = newEngine(registry)
      wireDaemonEngine(engine, { cwd, registry, sessionId: 'test' })
      expect(spy).toHaveBeenCalledWith(cwd)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('daemon 会话费用帽（共享 registry 下的按会话账）', () => {
  it('用户级 limits.maxCost → 装上会话预算；引擎重建后已花金额不重置', async () => {
    writeUserSettings({ limits: { maxCost: { amount: 5, currency: 'USD' } } })
    writePricing()
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([usageTurn()])

    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'sess-budget' })
    expect(engine.getBudgetStatus()).toMatchObject({ limit: 5, currency: 'USD' })

    for await (const _ of engine.getChatSeam().chat({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      /* consume */
    }
    const spent = engine.getBudgetStatus()!.spent
    expect(spent).toBeGreaterThan(0)

    // WorkerPool 会驱逐空闲 worker 并重建引擎；重建不得给出一个新帽子。
    const rebuilt = newEngine(registry)
    wireDaemonEngine(rebuilt, { cwd, registry, sessionId: 'sess-budget' })
    expect(rebuilt.getBudgetStatus()!.spent, '引擎重建不得重置已花金额').toBe(spent)
  })

  it('上一个进程的花费结转进帽子；本进程内重建引擎不重复结转', async () => {
    writeUserSettings({ limits: { maxCost: { amount: 5, currency: 'USD' } } })
    writePricing()
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' } as StreamChunk
      },
    ])

    // 磁盘上留一代快照：1M input × $1/M = $1（上一个 daemon 进程花的）
    mkdirSync(daemonSessionLogDir(), { recursive: true })
    const T = Date.now()
    writeFileSync(
      join(daemonSessionLogDir(), 'daemon-sess-seed.jsonl'),
      [
        {
          type: 'session/start',
          at: T,
          sessionId: 'sess-seed',
          provider: 'test',
          model: 'test-model',
        },
        {
          type: 'usage/snapshot',
          at: T + 1,
          usage: {
            apiInputTokens: 1_000_000,
            apiOutputTokens: 0,
            apiCacheReadTokens: 0,
            apiCacheWriteTokens: 0,
            estimatedTokens: 0,
            tools: {},
          },
        },
      ]
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n',
    )

    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'sess-seed' })
    expect(engine.getBudgetStatus()!.spent, '重启 daemon 不得把帽子清零').toBeCloseTo(1, 9)

    // 同进程重建：预算按 session 记忆化，不得把磁盘上的同一笔再结转一次。
    const rebuilt = newEngine(registry)
    wireDaemonEngine(rebuilt, { cwd, registry, sessionId: 'sess-seed' })
    expect(rebuilt.getBudgetStatus()!.spent).toBeCloseTo(1, 9)
  })

  it('approval prompter is passed through to the engine (channel approval cards)', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' } as StreamChunk
      },
    ])
    const prompter = async () => 'allow-once' as const
    const engine = newEngine(registry)
    const spy = vi.spyOn(engine, 'setApprovalPrompter')
    wireDaemonEngine(engine, {
      cwd,
      registry,
      sessionId: 'test-approval',
      approvalPrompter: prompter,
    })
    expect(spy).toHaveBeenCalledWith(prompter)

    const plain = newEngine(registry)
    const plainSpy = vi.spyOn(plain, 'setApprovalPrompter')
    wireDaemonEngine(plain, { cwd, registry, sessionId: 'test-approval-none' })
    expect(plainSpy).toHaveBeenCalledWith(undefined)
  })

  it('没有 limits → 不装会话预算（不凭空造状态）', () => {
    const cwd = makeWorkspace()
    const registry = scriptedRegistry([
      async function* () {
        yield { type: 'stop' } as StreamChunk
      },
    ])
    const engine = newEngine(registry)
    wireDaemonEngine(engine, { cwd, registry, sessionId: 'sess-plain' })
    expect(engine.getBudgetStatus()).toBeUndefined()
  })
})

describe('daemon 审计日志的保留边界', () => {
  it('挂上的审计日志带轮转阈值：不是只增不减', () => {
    const cwd = makeWorkspace()
    const sessionId = 'rot-session'
    const engine = newEngine(
      scriptedRegistry([
        async function* () {
          yield { type: 'stop' } as StreamChunk
        },
      ]),
    )
    const log = attachDaemonSessionLog(
      engine,
      { sessionId, cwd, provider: 'test', model: 'test-model', permissionMode: 'default' },
      { rotateAtBytes: 200 },
    )
    for (let i = 0; i < 20; i++) log.append({ type: 'session/start', at: i, sessionId })

    expect(existsSync(join(daemonSessionLogDir(), `daemon-${sessionId}.1.jsonl`))).toBe(true)
  })
})
