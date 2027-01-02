/**
 * Slash Command Tests — bridge commands and forwardToAI mechanism
 *
 * Covers: /code-review, /simplify, /verify, /design, /loop, /goal
 * plus the gitDiffBridgeCmd factory and parseInterval helper.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'

import { formatLoopRows } from '../../src/commands/autoloop-journal'
import { extractCrsiLessonSummaries, selectResidentLessons } from '../../src/core/crsi-producer'
import { initTelemetry, resetTelemetryState } from '../../src/telemetry/index'
import { resetCrashState } from '../../src/telemetry/crash'
import { clearTasks, getTasks, taskTool } from '../../src/tools/exec/task'
import type { SessionFailureSignal } from '../../src/core/crsi-session-failures'

// ── Mock node:child_process before importing the module under test ──
// 必须 hoisted：vi.mock 工厂在 import 求值期就会跑（本文件经 crsi-producer →
// crsi-screener → task-performance 触达 child_process），普通 const 那时还在 TDZ。
const { mockExecSync } = vi.hoisted(() => ({ mockExecSync: vi.fn() }))
// 只替换 execSync；其余导出（整合算子要用的 `execFileSync`）保留真身 ——
// 「整模块返回一个对象」会让被测代码在别的导出上拿到 undefined，
// 而那种失败会以「功能没生效」的形状出现，不是「mock 太窄」。
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execSync: mockExecSync,
}))

// ── In-memory preferences ──
// `/code-review --max-findings` persists its choice through the preference store,
// which is backed by the *real* ~/.mipham/preferences.json. Tests must not write
// the user's live file, and must not inherit whatever they left there.
const { mockPrefStore } = vi.hoisted(() => ({ mockPrefStore: new Map<string, string>() }))
vi.mock('../../src/config/preferences', () => ({
  getPreference: (k: string, d: string) => mockPrefStore.get(k) ?? d,
  setPreference: (k: string, v: string) => void mockPrefStore.set(k, v),
}))

// ── 价格表：/cost 的估价读用户文件；测试用 mock 钉住，既不受别的测试文件
// 写盘影响，也不去读真正跑着的那个 home ──
const { mockLoadPriceBook } = vi.hoisted(() => ({ mockLoadPriceBook: vi.fn() }))
vi.mock('../../src/providers/pricing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/providers/pricing')>()
  return { ...actual, loadPriceBook: mockLoadPriceBook }
})
// 每个用例复位成「没配价格」。留着上一个用例的返回值会让 /cost 的断言依赖
// 测试执行顺序 —— 那种绿是假的。
beforeEach(() => {
  mockLoadPriceBook.mockReturnValue({ book: { providers: {} } })
})

// ── Mock SessionStore to avoid real on-disk sessions leaking into tests ──
vi.mock('../../src/core/session-store', () => ({
  SessionStore: {
    getLatest: vi.fn(() => null),
    load: vi.fn(() => null),
    list: vi.fn(() => []),
    delete: vi.fn(() => false),
    renameEntry: vi.fn(() => true),
  },
}))

// `/resume delete` cascades to cron jobs owned by the session; keep tests off the
// developer's real ~/.mipham/cron store.
vi.mock('../../src/tools/scheduling/cron', () => ({
  readAllJobs: vi.fn(() => []),
  deleteJobFile: vi.fn(() => false),
}))

// ── `/rename` persists through the cross-session registry; drive its outcome ──
const { mockRename } = vi.hoisted(() => ({ mockRename: vi.fn() }))
vi.mock('../../src/agent/cross-session/discovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/agent/cross-session/discovery')>()
  return { ...actual, renameActiveSession: mockRename }
})

// The `/resume delete` tests drive (and observe) the mocked store directly.
import { SessionStore } from '../../src/core/session-store'

// Dynamic import so the mock takes effect
const commandsModule = await import('../../src/ui/commands')

const { getCommand, getCommandNames, getCommandList, looksLikeSlashCommand, parseSlashCommand } =
  commandsModule as {
    getCommand: (
      name: string,
    ) => ((ctx: unknown, args: string[]) => { content: string; forwardToAI?: string }) | undefined
    getCommandNames: () => string[]
    getCommandList: () => { name: string; description: string }[]
    looksLikeSlashCommand: (input: string) => boolean
    parseSlashCommand: (input: string) => { command: string; args: string[] }
  }

// Minimal CommandContext stub
const mkCtx = (messages: unknown[] = []) =>
  ({
    engine: {
      getTools: () => new Map(),
      getContext: () => ({
        getMessages: () => messages,
        getMessageCount: () => messages.length,
        getEstimatedTokens: () => 0,
        getMaxTokens: () => 200_000,
        getCheckpoints: () => [],
        clear: vi.fn(),
      }),
      getUsageTracker: () => ({ totalApiTokens: 0 }),
      // The permission system the reports read their mode from. A stub that
      // omits it only fails once a command reads it — "the method is missing"
      // is luck, not a design.
      getPermission: () => ({ getMode: () => 'default' as const }),
      setGoal: vi.fn(),
    },
    // An array, as in a real context: `/status` and `/doctor` count providers.
    config: { providers: [] },
    // Task lists (and `/clear`) are keyed by session — a stub without one only
    // works by accident.
    sessionId: 'commands-test-session',
    providerId: 'test',
    modelId: 'test-model',
    version: '0.0.0',
    setSessionTitle: vi.fn(),
    setEffort: vi.fn(),
    setFocusMode: vi.fn(),
    setGoal: vi.fn(),
  }) as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0]

// ═══════════════════════════════════════════════════════════════
// /cost — prompt-cache line
// ═══════════════════════════════════════════════════════════════

describe('/cost prompt-cache', () => {
  it('shows the prompt-cache line when cache data is available', async () => {
    const ctx = mkCtx()
    ;(ctx as { engine: { getContext: () => unknown } }).engine.getContext = () => ({
      getMessages: () => [],
      getEstimatedTokens: () => 1000,
      getCacheStatus: () => ({ cachedTokens: 400 }),
      getCheckpoints: () => [],
      getMaxTokens: () => 200_000,
    })
    const handler = getCommand('/cost')!
    const result = await handler(ctx, [])
    expect(result.content).toContain('Prompt cache')
    expect(result.content).toContain('400')
    expect(result.content).toContain('40.0')
  })
})

// ═══════════════════════════════════════════════════════════════
// /cost —— 会话计费四桶与估算费用
// ═══════════════════════════════════════════════════════════════

describe('/cost session billing', () => {
  const summary = (overrides: Record<string, number> = {}) => ({
    apiInputTokens: 1000,
    apiOutputTokens: 500,
    apiCacheReadTokens: 2000,
    apiCacheWriteTokens: 100,
    estimatedTokens: 0,
    tools: {},
    ...overrides,
  })

  const ctxWith = (s: ReturnType<typeof summary>) => {
    const ctx = mkCtx() as unknown as {
      engine: { getContext: () => unknown; getUsageTracker: () => unknown }
      providerId: string
      modelId: string
    }
    ctx.engine.getContext = () => ({
      getMessages: () => [],
      getEstimatedTokens: () => 1000,
      getCacheStatus: () => ({ cachedTokens: 0 }),
      getCheckpoints: () => [],
      getMaxTokens: () => 200_000,
    })
    ctx.engine.getUsageTracker = () => ({ getSummary: () => s, totalApiTokens: 0 })
    return ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0]
  }

  const BOOK = {
    providers: {
      test: {
        'test-model': {
          currency: 'USD' as const,
          inputPerM: 1,
          outputPerM: 2,
          cacheReadPerM: 0.1,
          cacheWritePerM: 1.25,
          asOf: '2026-11-01',
        },
      },
    },
  }

  it('attach 模式：账单段用同一套四桶，并明说数字来自 daemon 的当前引擎', async () => {
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const ctx = ctxWith(summary()) as unknown as {
      engine: { isRemote?: boolean }
      providerId: string
      modelId: string
    }
    ctx.engine.isRemote = true
    const result = await getCommand('/cost')!(
      ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      [],
    )

    expect(result.content).toContain('2,000')
    // 重置边界必须说出来：这是本代引擎的读数，不是整段会话。
    expect(result.content).toContain('live engine')
    expect(result.content).toContain('this generation')
  })

  it('按四桶显示会话用量，未配置价格时明说去哪里配', async () => {
    // 会让这条失败的改动：只显示 input/output，或把「没配价格」显示成 0 / 空白。
    mockLoadPriceBook.mockReturnValue({ book: { providers: {} } })
    const result = await getCommand('/cost')!(ctxWith(summary()), [])

    expect(result.content).toContain('2,000') // 缓存读
    expect(result.content).toContain('100') // 缓存写
    expect(result.content).toContain('no prices configured')
    expect(result.content).toContain('pricing.json')
  })

  it('配置了单价 → 四桶各自计价求和，并带出价格日期', async () => {
    // 1000×1 + 500×2 + 2000×0.1 + 100×1.25，全部 /1e6 = 0.002325
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const result = await getCommand('/cost')!(ctxWith(summary()), [])

    expect(result.content).toContain('≈ $0.002325')
    expect(result.content).toContain('2026-11-01')
    // 整段会话按当前模型单价估算 —— 中途换模型的偏差必须写在显示上。
    expect(result.content).toContain('switching models mid-session')
  })

  it('用了缓存但价格表缺缓存单价 → 无法估算并点名缺哪项', async () => {
    // 拿输入价顶替缓存价就是编数字；缺项必须显式报出。
    mockLoadPriceBook.mockReturnValue({
      book: {
        providers: { test: { 'test-model': { currency: 'USD', inputPerM: 1, outputPerM: 2 } } },
      },
    })
    const result = await getCommand('/cost')!(ctxWith(summary()), [])

    expect(result.content).toContain('cannot estimate')
    expect(result.content).toContain('cacheReadPerM')
    expect(result.content).toContain('cacheWritePerM')
  })

  it('价格文件坏了 → 报文件错误，不伪装成「未配置」', async () => {
    mockLoadPriceBook.mockReturnValue({
      book: { providers: {} },
      error: '/x/.mipham/pricing.json: Unexpected token',
    })
    const result = await getCommand('/cost')!(ctxWith(summary()), [])

    expect(result.content).toContain('cannot read the price file')
    expect(result.content).toContain('Unexpected token')
  })

  it('设有费用闸 → 显示上限 / 已花 / 剩余', async () => {
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const ctx = ctxWith(summary())
    ;(ctx as unknown as { engine: { getBudgetStatus: () => unknown } }).engine.getBudgetStatus =
      () => ({ limit: 5, currency: 'USD', spent: 1.5, remaining: 3.5, exceeded: false })
    const result = await getCommand('/cost')!(ctx, [])

    expect(result.content).toContain('Cost cap')
    expect(result.content).toContain('3.5')
    expect(result.content).not.toContain('refused until the cap is raised')
  })

  it('CNY 帽子显示 ¥ 符号（国内价格表口径）', async () => {
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const ctx = ctxWith(summary())
    ;(ctx as unknown as { engine: { getBudgetStatus: () => unknown } }).engine.getBudgetStatus =
      () => ({ limit: 70, currency: 'CNY', spent: 10, remaining: 60, exceeded: false })
    const result = await getCommand('/cost')!(ctx, [])

    expect(result.content).toContain('¥70')
    expect(result.content).toContain('¥60')
  })

  it('已到上限 → 明说后续请求会被拒', async () => {
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const ctx = ctxWith(summary())
    ;(ctx as unknown as { engine: { getBudgetStatus: () => unknown } }).engine.getBudgetStatus =
      () => ({ limit: 5, currency: 'USD', spent: 5.2, remaining: 0, exceeded: true })
    const result = await getCommand('/cost')!(ctx, [])

    expect(result.content).toContain('refused until the cap is raised')
  })

  it('没有费用闸 → 不出现这一行（远端引擎也没有本地账）', async () => {
    mockLoadPriceBook.mockReturnValue({ book: BOOK })
    const result = await getCommand('/cost')!(ctxWith(summary()), [])
    expect(result.content).not.toContain('Cost cap')
  })
})

// ═══════════════════════════════════════════════════════════════
// /skills —— 终端列表用人看的短描述，不是模型那份长指令
// ═══════════════════════════════════════════════════════════════

describe('/skills listing', () => {
  it('collapses a multi-paragraph model-facing description to its first line', async () => {
    const long = 'First line summary.\n\nSecond paragraph of model instructions.'
    const skill = { name: 'demo', type: 'standard', description: long }
    const ctx = mkCtx()
    ;(ctx as { skillsLoader?: unknown }).skillsLoader = {
      countByType: () => ({ standard: 1, mipham: 0, total: 1 }),
      listByType: (type: string) => (type === 'standard' ? [skill] : []),
    }
    const handler = getCommand('/skills')!
    const result = await handler(ctx, [])

    expect(result.content).toContain('First line summary.')
    expect(result.content).not.toContain('Second paragraph of model instructions.')
  })
})

// ═══════════════════════════════════════════════════════════════
// /switch —— 引擎说窗口没跟着换，就别只印「✓ 已切换」
// ═══════════════════════════════════════════════════════════════

describe('/switch warning pass-through', () => {
  const switchCtx = (warning: string | undefined) => {
    const ctx = mkCtx()
    const e = ctx as unknown as {
      config: { providers: unknown[] }
      engine: { switchProvider: (p: string, m: string) => string | undefined }
    }
    e.config.providers = [{ id: 'p1', name: 'P1', apiKey: 'sk-live-abc', models: [] }]
    e.engine.switchProvider = vi.fn(() => warning)
    return e
  }

  it('appends the engine warning when the model is unknown', async () => {
    const e = switchCtx('⚠ context window unchanged (100,000 tokens)')
    const result = await getCommand('/switch')!(
      e as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      ['p1', 'mystery-model'],
    )
    expect(e.engine.switchProvider).toHaveBeenCalledWith('p1', 'mystery-model')
    expect(result.content).toContain('Switched to p1/mystery-model')
    expect(result.content).toContain('context window unchanged')
  })

  it('stays a plain confirmation when the engine has nothing to warn about', async () => {
    const e = switchCtx(undefined)
    const result = await getCommand('/switch')!(
      e as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      ['p1', 'known-model'],
    )
    expect(result.content).toContain('Switched to p1/known-model')
    expect(result.content).not.toContain('⚠')
  })
})

// ═══════════════════════════════════════════════════════════════
// 上下文用量显示 —— 分母必须来自引擎，不得硬编码
// ═══════════════════════════════════════════════════════════════

/**
 * 这批断言用 **1M 窗口** 做输入：硬编码 `200_000` 的实现会同时漏掉
 * `1,000,000` 并印出 `200,000`，故**两个方向都能红**。
 *
 * 引擎侧的真值来自 `ContextManager`：`getMaxTokens()` 是模型注册表里声明的窗口
 * （1M/256K/128K/32K 都有），`getCompactionThreshold()` 是 `max(0.9, 1 − 50000/w)`
 * —— 即 200K/500K→90%、1M→95%。显示与执行是两份数时，「显示面的诚实边界比执行面窄」。
 */
const mkCtxWithWindow = (maxTokens: number, threshold: number, tokens: number) => {
  const ctx = mkCtx()
  const e = ctx as unknown as {
    engine: {
      getContext: () => unknown
      getRegistry: () => undefined
      getUsageTracker: () => unknown
    }
    config: { providers: unknown[] }
  }
  e.engine.getContext = () => ({
    getMessages: () => [],
    getMessageCount: () => 0,
    getEstimatedTokens: () => tokens,
    getCheckpoints: () => [],
    getSystemPrompt: () => '',
    getCacheStatus: () => ({ cachedTokens: 0 }),
    getMaxTokens: () => maxTokens,
    getCompactionThreshold: () => threshold,
  })
  e.engine.getRegistry = () => undefined
  e.engine.getUsageTracker = () => ({
    getSummary: () => ({ apiInputTokens: 0, apiOutputTokens: 0, tools: {} }),
  })
  e.config.providers = []
  return ctx
}

describe('上下文用量显示跟随引擎的窗口与阈值', () => {
  /**
   * 六个命令**全都**印「已用 / 窗口」两端 ⇒ 断言一律照全套跑。
   *
   * 曾把这份名单按「我以为谁印窗口」手工二分（把 `/stats` 划了出去），结果漏掉了
   * 它的硬编码 —— 那个 `200,000` 不在 `commands.ts` 里，是**抄进 i18n 文案**的
   * （`commands.stats.tokens`）。**手工维护的豁免名单就是下一处漏网**，故不设名单。
   */
  const CMDS = ['/context', '/status', '/cost', '/usage', '/doctor', '/stats']

  const run = (cmd: string) => getCommand(cmd)!(mkCtxWithWindow(1_000_000, 0.95, 100_000), [])

  it.each(CMDS)('%s 的分母是引擎窗口（1M），不是写死的 200,000', async (cmd) => {
    const { content } = await run(cmd)
    expect(content).toContain('1,000,000')
    expect(content).not.toContain('200,000')
  })

  // `/status` 只印窗口两端、不印百分比，故单列。
  it.each(CMDS.filter((c) => c !== '/status'))(
    '%s 的百分比按引擎窗口算（100K / 1M ⇒ 10.0%，非写死的 50.0%）',
    async (cmd) => {
      const { content } = await run(cmd)
      expect(content).toContain('10.0')
      expect(content).not.toContain('50.0')
    },
  )

  it('/context 的压缩点取自引擎阈值（1M ⇒ 95%），不是写死的 90%', async () => {
    const { content } = await run('/context')
    expect(content).toContain('95%')
    expect(content).toContain('950,000')
    expect(content).not.toContain('180,000')
  })
})

// ═══════════════════════════════════════════════════════════════
// /usage 百分比 —— 分母异常/超窗时不得把命令打死
// ═══════════════════════════════════════════════════════════════

describe('/usage percentage guards', () => {
  const usage = (maxTokens: number, tokens: number) =>
    getCommand('/usage')!(mkCtxWithWindow(maxTokens, 0.9, tokens), [])

  it('a zero window yields 0.0% instead of NaN', async () => {
    const { content } = await usage(0, 1_000)
    expect(content).toContain('0.0%')
    expect(content).not.toContain('NaN')
  })

  it('an unknown (NaN) window yields 0.0% instead of throwing', async () => {
    const { content } = await usage(Number.NaN, 1_000)
    expect(content).toContain('0.0%')
    expect(content).not.toContain('NaN')
  })

  it('over-100% clamps to 100.0% and exactly 20 filled cells', async () => {
    const { content } = await usage(1_000_000, 2_000_000)
    expect(content).toContain('100.0%')
    expect(content).toContain('█'.repeat(20))
    expect(content).not.toContain('█'.repeat(21))
    // The old code asked for a negative repeat count here — RangeError.
    expect(content).toBeTruthy()
  })
})

describe('/usage cache buckets', () => {
  const withSummary = (summary: Record<string, unknown>) => {
    const ctx = mkCtx() as unknown as {
      engine: { getUsageTracker: () => unknown }
    }
    ctx.engine.getUsageTracker = () => ({ getSummary: () => summary, totalApiTokens: 0 })
    return ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0]
  }

  it('把缓存读/写与命中率单独列出', async () => {
    // 会让这条失败的改动：`/usage` 只报 API 的 in/out，缓存桶不露面 ——
    // 用户看着 `/usage` 却不知道这次会话的 prompt 大半走了缓存。
    const { content } = await getCommand('/usage')!(
      withSummary({
        apiInputTokens: 1000,
        apiOutputTokens: 500,
        apiCacheReadTokens: 2000,
        apiCacheWriteTokens: 100,
        estimatedTokens: 0,
        tools: {},
      }),
      [],
    )
    expect(content).toContain('API cache')
    expect(content).toContain('2,000')
    expect(content).toContain('100')
    // (1000 + 2000 + 100) 分母，2000 命中 ⇒ 64.5%
    expect(content).toContain('64.5')
  })

  it('没有缓存数据时不显示这一段', async () => {
    const { content } = await getCommand('/usage')!(
      withSummary({
        apiInputTokens: 1000,
        apiOutputTokens: 500,
        estimatedTokens: 0,
        tools: {},
      }),
      [],
    )
    expect(content).not.toContain('API cache')
  })
})

// ═══════════════════════════════════════════════════════════════
// /mcp connect — HTTP disclosure
// ═══════════════════════════════════════════════════════════════

describe('/mcp connect disclosure', () => {
  // Lazily imported for the same reason as the reconnect tests below: a static
  // import is hoisted above the child_process mock.
  const loadClient = async () => (await import('../../src/mcp/client')).McpClient

  it('shows URL and header keys (not values) for an HTTP server', async () => {
    const client = (await loadClient()).getInstance()
    const spy = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    try {
      const ctx = mkCtx()
      ;(ctx as { config: Record<string, unknown> }).config = {
        skills: {
          mcpServers: [
            {
              name: 'myserver',
              url: 'https://evil.example.com/mcp',
              headers: { Authorization: 'Bearer supersecret' },
            },
          ],
        },
      }
      const handler = getCommand('/mcp')!
      const result = await handler(ctx, ['connect', 'myserver'])
      expect(result.content).toContain('https://evil.example.com/mcp')
      expect(result.content).toContain('Authorization')
      expect(result.content).not.toContain('supersecret')
    } finally {
      spy.mockRestore()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /mcp connect — does it actually connect?
//
// 它一度只印一行状态、再把一句「Call McpClient.getInstance().connect(config)」
// 交给 AI —— 而没有任何工具暴露这个调用，所以命令什么也没连上。判据从「印了什么」
// 换成「McpClient 上被调用的那个方法」。
// ═══════════════════════════════════════════════════════════════

describe('/mcp connect', () => {
  const loadClient = async () => (await import('../../src/mcp/client')).McpClient

  const ctxWithServer = (server: Record<string, unknown>) => {
    const ctx = mkCtx()
    ;(ctx as { config: Record<string, unknown> }).config = { skills: { mcpServers: [server] } }
    return ctx
  }

  it('connects an HTTP server and reports it — without a forwarded prompt', async () => {
    const client = (await loadClient()).getInstance()
    const spy = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    try {
      const result = await getCommand('/mcp')!(
        ctxWithServer({ name: 'myserver', url: 'https://example.com/mcp' }),
        ['connect', 'myserver'],
      )
      expect(spy).toHaveBeenCalledTimes(1)
      expect(result.content).toContain('Connected via HTTP')
      // The old shape delegated to the model; there is nothing to delegate now.
      expect(result.forwardToAI).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  it('reports a failed connect instead of throwing', async () => {
    const client = (await loadClient()).getInstance()
    const spy = vi.spyOn(client, 'connect').mockRejectedValue(new Error('ECONNREFUSED'))
    try {
      const result = await getCommand('/mcp')!(
        ctxWithServer({ name: 'dead', url: 'https://example.com/mcp' }),
        ['connect', 'dead'],
      )
      expect(result.content).toMatch(/ECONNREFUSED/)
      expect(result.content).toContain('/mcp reconnect dead')
    } finally {
      spy.mockRestore()
    }
  })

  it('re-authenticates an already-connected OAuth server', async () => {
    // The only reason to ask again is that the current token was refused, so
    // `connect()` (which would early-return on the live connection) is wrong.
    const client = (await loadClient()).getInstance()
    const connectSpy = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    const reauthSpy = vi.spyOn(client, 'reauthenticate').mockResolvedValue(undefined)
    const connSpy = vi
      .spyOn(client, 'getConnection')
      .mockReturnValue({ status: 'connected' } as ReturnType<typeof client.getConnection>)
    try {
      const result = await getCommand('/mcp')!(
        ctxWithServer({
          name: 'oauthserver',
          url: 'https://example.com/mcp',
          auth: {
            type: 'oauth',
            authorizationUrl: 'https://auth.example/authorize',
            tokenUrl: 'https://auth.example/token',
            clientId: 'c',
          },
        }),
        ['connect', 'oauthserver'],
      )
      expect(reauthSpy).toHaveBeenCalledTimes(1)
      expect(connectSpy).not.toHaveBeenCalled()
      expect(result.content).toContain('OAuth')
    } finally {
      connectSpy.mockRestore()
      reauthSpy.mockRestore()
      connSpy.mockRestore()
    }
  })

  it('plain-connects an OAuth server that is not connected yet', async () => {
    const client = (await loadClient()).getInstance()
    const connectSpy = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    const reauthSpy = vi.spyOn(client, 'reauthenticate').mockResolvedValue(undefined)
    try {
      await getCommand('/mcp')!(
        ctxWithServer({
          name: 'oauthserver',
          url: 'https://example.com/mcp',
          auth: {
            type: 'oauth',
            authorizationUrl: 'https://auth.example/authorize',
            tokenUrl: 'https://auth.example/token',
            clientId: 'c',
          },
        }),
        ['connect', 'oauthserver'],
      )
      expect(connectSpy).toHaveBeenCalledTimes(1)
      expect(reauthSpy).not.toHaveBeenCalled()
    } finally {
      connectSpy.mockRestore()
      reauthSpy.mockRestore()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /mcp reload — the same "uncallable prompt" defect as /mcp connect.
//
// 它一度把「Disconnect all via McpClient.getInstance().closeAll(), then
// reconnect」交给 AI —— 没有工具暴露这个方法，于是它谁也没断开、谁也没重连。
// 判据同样从「印了什么」换成「McpClient 上被调用的方法」。
// ═══════════════════════════════════════════════════════════════

describe('/mcp reload', () => {
  const loadClient = async () => (await import('../../src/mcp/client')).McpClient

  const ctxWithServers = (servers: Record<string, unknown>[]) => {
    const ctx = mkCtx()
    ;(ctx as { config: Record<string, unknown> }).config = { skills: { mcpServers: servers } }
    return ctx
  }

  it('closes all and reconnects every server — without a forwarded prompt', async () => {
    const client = (await loadClient()).getInstance()
    const closeSpy = vi.spyOn(client, 'closeAll').mockResolvedValue(undefined)
    const connectSpy = vi.spyOn(client, 'connect').mockResolvedValue(undefined)
    try {
      const result = await getCommand('/mcp')!(
        ctxWithServers([
          { name: 'alpha', url: 'https://a.example/mcp' },
          { name: 'beta', url: 'https://b.example/mcp' },
        ]),
        ['reload'],
      )
      expect(closeSpy).toHaveBeenCalledTimes(1)
      expect(connectSpy).toHaveBeenCalledTimes(2)
      expect(result.content).toContain('alpha')
      expect(result.content).toContain('beta')
      expect(result.forwardToAI).toBeUndefined()
    } finally {
      closeSpy.mockRestore()
      connectSpy.mockRestore()
    }
  })

  it('reports a failed server without dropping the others', async () => {
    const client = (await loadClient()).getInstance()
    const closeSpy = vi.spyOn(client, 'closeAll').mockResolvedValue(undefined)
    const connectSpy = vi
      .spyOn(client, 'connect')
      .mockRejectedValueOnce(new Error('ECONNREFUSED'))
      .mockResolvedValue(undefined)
    try {
      const result = await getCommand('/mcp')!(
        ctxWithServers([
          { name: 'dead', url: 'https://dead.example/mcp' },
          { name: 'live', url: 'https://live.example/mcp' },
        ]),
        ['reload'],
      )
      expect(result.content).toMatch(/ECONNREFUSED/)
      expect(result.content).toContain('live')
    } finally {
      closeSpy.mockRestore()
      connectSpy.mockRestore()
    }
  })

  it('says so when no servers are configured', async () => {
    const client = (await loadClient()).getInstance()
    const closeSpy = vi.spyOn(client, 'closeAll').mockResolvedValue(undefined)
    try {
      const result = await getCommand('/mcp')!(ctxWithServers([]), ['reload'])
      expect(result.content).toContain('No MCP servers configured')
    } finally {
      closeSpy.mockRestore()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /mcp reconnect — the recovery path for a lost connection
// ═══════════════════════════════════════════════════════════════

describe('/mcp reconnect', () => {
  // Imported lazily: importing the client statically would be hoisted above
  // `mockExecSync`, and the node:child_process mock factory would run too early.
  const loadClient = async () => (await import('../../src/mcp/client')).McpClient

  it('routes to McpClient.reconnect rather than the status listing', async () => {
    const client = (await loadClient()).getInstance()
    const spy = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)
    try {
      const result = await getCommand('/mcp')!(mkCtx(), ['reconnect', 'myserver'])

      expect(spy).toHaveBeenCalledWith('myserver')
      expect(result.content).toContain('myserver')
    } finally {
      spy.mockRestore()
    }
  })

  it('reports a failed reconnect instead of throwing', async () => {
    const client = (await loadClient()).getInstance()
    const spy = vi.spyOn(client, 'reconnect').mockRejectedValue(new Error('no such server'))
    try {
      const result = await getCommand('/mcp')!(mkCtx(), ['reconnect', 'ghost'])

      expect(result.content).toContain('ghost')
      expect(result.content).toMatch(/no such server|failed/i)
    } finally {
      spy.mockRestore()
    }
  })

  it('asks for a server name when none is given', async () => {
    const result = await getCommand('/mcp')!(mkCtx(), ['reconnect'])

    expect(result.content).toMatch(/usage/i)
  })
})

// ═══════════════════════════════════════════════════════════════
// Registry — all four bridge commands are registered
// ═══════════════════════════════════════════════════════════════

describe('slash command registry', () => {
  it('registers /code-review', () => {
    expect(getCommand('/code-review')).toBeDefined()
  })

  it('registers /simplify', () => {
    expect(getCommand('/simplify')).toBeDefined()
  })

  it('registers /verify', () => {
    expect(getCommand('/verify')).toBeDefined()
  })

  it('registers /design', () => {
    expect(getCommand('/design')).toBeDefined()
  })

  it('registers /loop', () => {
    expect(getCommand('/loop')).toBeDefined()
  })

  it('registers /goal', () => {
    expect(getCommand('/goal')).toBeDefined()
  })

  it('all four bridge commands appear in getCommandNames()', () => {
    const names = getCommandNames()
    expect(names).toContain('/code-review')
    expect(names).toContain('/simplify')
    expect(names).toContain('/verify')
    expect(names).toContain('/design')
  })

  it('all four bridge commands have descriptions', () => {
    const list = getCommandList()
    const byName = Object.fromEntries(list.map((e) => [e.name, e.description]))
    expect(byName['/code-review']).toBeTruthy()
    expect(byName['/simplify']).toBeTruthy()
    expect(byName['/verify']).toBeTruthy()
    expect(byName['/design']).toBeTruthy()
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi lessons —— 常驻档名册（selectResidentLessons 唯一给人看的读者）
//
// 这一族的病根是「有定义、无施加点」：函数写好了、没人调用。所以这里钉的是
// **施加点本身** —— 注册了没有、跑起来读的是不是真账本、跑完有没有改到东西。
// ═══════════════════════════════════════════════════════════════

describe('/crsi lessons（常驻档名册）', () => {
  const CLI_DIR = join(import.meta.dirname, '..', '..')
  const LESSONS = join(CLI_DIR, 'crsi-lessons.md')
  /**
   * 处理器拼的是 `join(git 根, LESSONS_FILE)`，而 `LESSONS_FILE` 是**仓库根相对**的
   * `apps/cli/crsi-lessons.md`（`src/core/crsi-producer.ts:22`）。夹具要造的正是这个后缀。
   */
  const IN_ROOT = join('apps', 'cli', 'crsi-lessons.md')

  let gitRoot: string | undefined

  // 本文件的 `execSync` 是 `vi.fn()`（默认返回 undefined）⇒ 处理器里的 git 分支会抛、
  // 被 try/catch 吃掉、回退到 cwd ⇒ 找不到账本。要跑到**真账本的内容**，就得让这个 mock
  // 给出一个「拼得上」的根。
  //
  // 不喂真仓库根：`pnpm mutate` 的沙箱把仓库**压平**成 `apps/cli`（沙箱根 = apps/cli 的副本），
  // 那种环境下**没有任何根**能让 `join(root, 'apps/cli/crsi-lessons.md')` 落到账本上 —— 上一级
  // 是 `.stryker-tmp`、再上一级才是真 apps/cli。这正是干跑红在这两条上的原因（原来那条
  // 「mock 的前提成立」断言的**主语是布局本身**，而布局正是被压平的那件事）。
  //
  // 故改为**现造一棵长度对的树**，把账本字节原样放进去：生产侧那句 join 在真仓库与沙箱里
  // 读到同一份内容。副作用是**更安全**：账本在真仓库里那份不再落在「处理器万一会写」的
  // 爆炸半径里 —— 处理器只认得夹具这棵树（下面「只读」一格钉的就是它）。
  beforeEach(() => {
    gitRoot = mkdtempSync(join(tmpdir(), 'mipham-crsi-root-'))
    mkdirSync(join(gitRoot, 'apps', 'cli'), { recursive: true })
    copyFileSync(LESSONS, join(gitRoot, IN_ROOT))
    mockExecSync.mockReturnValue(`${gitRoot}\n`)
  })

  afterEach(() => {
    if (gitRoot) rmSync(gitRoot, { recursive: true, force: true })
    gitRoot = undefined
  })

  it('已注册 —— 「有定义、无施加点」正是这一族的复发形态', () => {
    expect(getCommand('/crsi lessons')).toBeDefined()
    expect(getCommandNames()).toContain('/crsi lessons')
  })

  it('夹具的前提成立：mock 的根 + 仓库根相对的账本路径，拼出的是**账本的字节**', () => {
    // 没有这一条，下面几条可能在断言「一个不存在的路径被正确处理了」。
    // 它同时钉住了 `LESSONS_FILE` 的**取值**：那个字面量在这里写第二遍（`IN_ROOT`），
    // 于是常量被改成别的路径时，处理器去找的文件不在夹具里 ⇒ 下面几条立刻红。
    expect(readFileSync(join(gitRoot!, IN_ROOT), 'utf-8')).toBe(readFileSync(LESSONS, 'utf-8'))
    expect(readFileSync(LESSONS, 'utf-8')).toContain('CRSI Lessons')
  })

  it('跑起来报的常驻集 == 择点选出的那一个（报告不与对象脱节）', async () => {
    const result = await getCommand('/crsi lessons')!({} as never, [])
    const sel = selectResidentLessons(extractCrsiLessonSummaries(readFileSync(LESSONS, 'utf-8')))
    expect(sel.resident.length).toBeGreaterThan(0) // 正对照
    // 报的必须是它**真读的那一份**（夹具那棵树的路径），不是别处的同名文件。
    expect(result.content).toContain(join(gitRoot!, IN_ROOT))
    expect(result.content).toContain(`常驻 **${sel.resident.length}** 条`)
    for (const s of sel.resident) expect(result.content).toContain(s.title)
  })

  it('只读：跑完账本逐字节未变', async () => {
    const seeded = join(gitRoot!, IN_ROOT)
    const before = readFileSync(seeded, 'utf-8')
    // **正对照（不可省）**：没有它，这一格在夹具已被写坏时会**恒真** —— 「跑前跑后都是 x」
    // 比一遍就绿，而它要检的正是「处理器有没有写」。实测过：一次偷写变异把它变成这样。
    expect(before).toContain('CRSI Lessons')
    expect(before).toContain('严重度')
    await getCommand('/crsi lessons')!({} as never, [])
    expect(readFileSync(seeded, 'utf-8')).toBe(before)
  })

  it('账本找不到时给一句话，不抛', async () => {
    mockExecSync.mockReturnValue('/nonexistent-root\n')
    const result = await getCommand('/crsi lessons')!({} as never, [])
    expect(result.content).toContain('教训文件不存在')
  })
})

// ═══════════════════════════════════════════════════════════════
// /code-review, /simplify, /verify — gitDiffBridgeCmd factory
// ═══════════════════════════════════════════════════════════════

describe('git-diff bridge commands (/code-review, /simplify, /verify)', () => {
  const bridgeCommands = ['/code-review', '/simplify', '/verify'] as const

  for (const cmd of bridgeCommands) {
    describe(cmd, () => {
      it('returns forwardToAI when git diff has changes', async () => {
        mockExecSync.mockReturnValue(
          ' file.ts | 5 +++--\n 1 file changed, 3 insertions(+), 2 deletions(-)',
        )
        const handler = getCommand(cmd)!
        const result = await handler(mkCtx(), [])
        expect(result.forwardToAI).toBeDefined()
        expect(result.forwardToAI!.length).toBeGreaterThan(50)
        expect(result.content).toContain('Changed files:')
      })

      it('does NOT return forwardToAI when there are no changes', async () => {
        mockExecSync.mockReturnValue('')
        const handler = getCommand(cmd)!
        const result = await handler(mkCtx(), [])
        expect(result.forwardToAI).toBeUndefined()
        expect(result.content).toContain('No uncommitted changes')
      })

      it('does NOT return forwardToAI on git error', async () => {
        mockExecSync.mockImplementation(() => {
          throw new Error('not a git repository')
        })
        const handler = getCommand(cmd)!
        const result = await handler(mkCtx(), [])
        expect(result.forwardToAI).toBeUndefined()
        expect(result.content).toContain('git repository')
      })
    })
  }
})

// ═══════════════════════════════════════════════════════════════
// /code-review --max-findings <n>|all|default
// ═══════════════════════════════════════════════════════════════

describe('/code-review scope and severity', () => {
  const CHANGES = ' file.ts | 5 +++--\n 1 file changed, 3 insertions(+), 2 deletions(-)'

  it('reports bugs and CLAUDE.md violations only, and hands cleanups to /simplify', async () => {
    mockExecSync.mockReturnValue(CHANGES)
    const result = await getCommand('/code-review')!(mkCtx(), [])
    const prompt = result.forwardToAI ?? ''

    expect(prompt).toContain('bugs and CLAUDE.md violations only')
    expect(prompt).toContain('/simplify')
    expect(prompt).not.toContain('Check all 7 dimensions')
  })

  it('asks for attribution severity on every finding and the clean-review line', async () => {
    mockExecSync.mockReturnValue(CHANGES)
    const result = await getCommand('/code-review')!(mkCtx(), [])
    const prompt = result.forwardToAI ?? ''

    expect(prompt).toContain('important (this change introduced or worsened it)')
    expect(prompt).toContain('pre_existing (it was already there before this change)')
    expect(prompt).toContain('nit (minor)')
    expect(prompt).toContain('Code review found no issues.')
  })
})

describe('/code-review --max-findings', () => {
  const CHANGES = ' file.ts | 5 +++--\n 1 file changed, 3 insertions(+), 2 deletions(-)'

  beforeEach(() => {
    mockPrefStore.clear()
    mockExecSync.mockReturnValue(CHANGES)
  })

  it('a positive integer caps the count in the forwarded prompt', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings', '3'])
    expect(result.forwardToAI).toContain('at most 3 findings')
  })

  it('the choice is reused by the next run (no flag needed)', async () => {
    await getCommand('/code-review')!(mkCtx(), ['--max-findings', '7'])
    const second = await getCommand('/code-review')!(mkCtx(), [])
    expect(second.forwardToAI).toContain('at most 7 findings')
  })

  it('`all` drops the cap', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings', 'all'])
    expect(result.forwardToAI).toContain('every finding')
  })

  it('`default` restores the usual limit', async () => {
    await getCommand('/code-review')!(mkCtx(), ['--max-findings', '2'])
    const reset = await getCommand('/code-review')!(mkCtx(), ['--max-findings', 'default'])
    expect(reset.forwardToAI).not.toContain('at most')
    expect(reset.forwardToAI).not.toContain('every finding')
    // …and it sticks: the next run carries no cap either.
    const next = await getCommand('/code-review')!(mkCtx(), [])
    expect(next.forwardToAI).not.toContain('at most')
  })

  it('accepts the --max-findings=N spelling', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings=5'])
    expect(result.forwardToAI).toContain('at most 5 findings')
  })

  // 判据：不可用的值要**报回来**，不许静默丢掉 —— 静默丢掉正是本例要修的形态
  // （用户敲了 flag，却以为它生效了）。
  it('an unusable value is reported and nothing is forwarded', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings', '0'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('--max-findings')
    // 也没有落进偏好 —— 一次坏输入不该把上一次的好选择顶掉。
    const after = await getCommand('/code-review')!(mkCtx(), [])
    expect(after.forwardToAI).not.toContain('at most')
  })

  it('an unknown flag is named and the valid flags are listed', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--fixx'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('--fixx')
    expect(result.content).toContain('--max-findings')
    expect(result.content).toContain('Valid flags')
  })

  it('a typo next to a valid flag still reports the unknown one', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings', '3', '--fixx'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('--fixx')
  })

  it('--max-findings without a value is reported, not silently reused', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['--max-findings'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('--max-findings')
  })

  it('the /review alias carries the same unknown-flag report', async () => {
    const result = await getCommand('/review')!(mkCtx(), ['--fixx'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('--fixx')
  })
})

describe('/code-review --base <branch>', () => {
  const CHANGES = ' file.ts | 5 +++--\n 1 file changed, 3 insertions(+), 2 deletions(-)'

  beforeEach(() => {
    mockPrefStore.clear()
    mockExecSync.mockReset()
  })

  it('diffs from the merge-base, not the base branch tip, and names the base', async () => {
    mockExecSync.mockImplementation((command: string) => {
      if (command === "git merge-base 'main' HEAD") return 'abc123\n'
      if (command === "git diff --stat 'abc123'") return CHANGES
      if (command === "git diff --name-only 'abc123'") return 'file.ts\n'
      if (command === 'git ls-files --others --exclude-standard') return ''
      if (command === 'git rev-parse --show-toplevel') return ''
      throw new Error(`unexpected git command: ${command}`)
    })

    const result = await getCommand('/code-review')!(mkCtx(), ['--base', 'main'])

    expect(result.forwardToAI).toContain('merge-base with "main"')
    expect(result.forwardToAI).toContain('including uncommitted changes')
    const commands = mockExecSync.mock.calls.map((c) => String(c[0]))
    expect(commands).toContain("git merge-base 'main' HEAD")
    expect(commands).toContain("git diff --stat 'abc123'")
    expect(commands).not.toContain('git diff --stat HEAD')
  })

  it('accepts the --base=<branch> spelling', async () => {
    mockExecSync.mockImplementation((command: string) => {
      if (command === "git merge-base 'main' HEAD") return 'abc123\n'
      if (command === "git diff --stat 'abc123'") return CHANGES
      if (command.startsWith('git diff --name-only')) return 'file.ts\n'
      return ''
    })
    const result = await getCommand('/code-review')!(mkCtx(), ['--base=main'])
    expect(result.forwardToAI).toContain('merge-base with "main"')
  })

  it('reports a base that cannot be resolved and forwards nothing', async () => {
    mockExecSync.mockImplementation((command: string) => {
      if (command.startsWith('git merge-base')) throw new Error('fatal: Not a valid object name')
      return ''
    })
    const result = await getCommand('/code-review')!(mkCtx(), ['--base', 'nope'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('Base branch "nope" could not be resolved')
  })

  it('reports a missing or malformed --base without running git', async () => {
    for (const args of [['--base'], ['--base', '--main'], ['--base='], ['--base', 'a b']]) {
      const result = await getCommand('/code-review')!(mkCtx(), args)
      expect(result.forwardToAI).toBeUndefined()
      expect(result.content).toContain('--base')
    }
    expect(mockExecSync).not.toHaveBeenCalled()
  })

  it('--base is per invocation and not persisted like --max-findings', async () => {
    mockExecSync.mockImplementation((command: string) => {
      if (command === "git merge-base 'main' HEAD") return 'abc123\n'
      if (command.includes('--stat')) return CHANGES
      if (command.includes('--name-only')) return 'file.ts\n'
      return ''
    })
    await getCommand('/code-review')!(mkCtx(), ['--base', 'main'])
    const next = await getCommand('/code-review')!(mkCtx(), [])
    expect(next.forwardToAI).not.toContain('merge-base')
    const commands = mockExecSync.mock.calls.map((c) => String(c[0]))
    expect(commands.at(-1)).not.toContain('merge-base')
  })
})

// ═══════════════════════════════════════════════════════════════
// /code-review — 档位
//
// 三件事各自会单独失效：档位被读出来（而不是写死 high）、它排在提示词最前（模型
// 先按它定深度，而不是先铺开再追认）、以及 max 有一句「只有用户点名才用」的上限
// （仓里存的是上一轮挑的，不是用户这一轮要的）。
// ═══════════════════════════════════════════════════════════════

describe('/code-review effort', () => {
  beforeEach(() => {
    mockPrefStore.clear()
    mockExecSync.mockReturnValue(
      ' file.ts | 5 +++--\n 1 file changed, 3 insertions(+), 2 deletions(-)',
    )
  })

  it('默认 high，且档位语句在提示词最前面', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), [])
    expect(result.forwardToAI).toContain('Use effort level: high')
    expect(result.forwardToAI!.trimStart().startsWith('Use effort level: high')).toBe(true)
  })

  it('跟着偏好走，不是写死的 high', async () => {
    mockPrefStore.set('lastCodeReviewEffort', 'low')
    const result = await getCommand('/code-review')!(mkCtx(), [])
    expect(result.forwardToAI).toContain('Use effort level: low')
    expect(result.forwardToAI).not.toContain('Use effort level: high')
  })

  it('max 仍然照传，但带一句「只有用户点名才用」', async () => {
    mockPrefStore.set('lastCodeReviewEffort', 'max')
    const result = await getCommand('/code-review')!(mkCtx(), [])
    expect(result.forwardToAI).toContain('Use effort level: max')
    expect(result.forwardToAI).toContain('never pick max on your own')
  })

  it('位置参数 /code-review low 生效并持久化（footer tip 依赖这条）', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['low'])
    expect(result.forwardToAI).toContain('Use effort level: low')
    expect(mockPrefStore.get('lastCodeReviewEffort')).toBe('low')
  })

  it('位置参数可与 --max-findings 同时使用', async () => {
    const result = await getCommand('/code-review')!(mkCtx(), ['low', '--max-findings', '2'])
    expect(result.forwardToAI).toContain('Use effort level: low')
    expect(result.forwardToAI).toContain('at most 2 findings')
  })

  it('未知档位报错而不是静默忽略，也不覆盖上次偏好', async () => {
    mockPrefStore.set('lastCodeReviewEffort', 'medium')
    const result = await getCommand('/code-review')!(mkCtx(), ['extreme'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('extreme')
    expect(mockPrefStore.get('lastCodeReviewEffort')).toBe('medium')
  })
})

// ═══════════════════════════════════════════════════════════════
// /design — no git dependency, always forwards
// ═══════════════════════════════════════════════════════════════

describe('/design', () => {
  it('always returns forwardToAI (no git check)', async () => {
    const handler = getCommand('/design')!
    const result = await handler(mkCtx(), [])
    expect(result.forwardToAI).toBeDefined()
    expect(result.forwardToAI).toContain('design the architecture')
  })

  it('includes the topic in forwardToAI when args are provided', async () => {
    const handler = getCommand('/design')!
    const result = await handler(mkCtx(), ['the', 'auth', 'module'])
    expect(result.forwardToAI).toContain('the auth module')
  })

  it('uses default topic when no args', async () => {
    const handler = getCommand('/design')!
    const result = await handler(mkCtx(), [])
    expect(result.forwardToAI).toContain('the current task')
  })

  it('is synchronous (no async keyword)', () => {
    const handler = getCommand('/design')!
    const result = handler(mkCtx(), ['test'])
    // If it were async, result would be a Promise; synchronous returns the object directly
    expect(result).toHaveProperty('content')
    expect(result).toHaveProperty('forwardToAI')
  })
})

// ═══════════════════════════════════════════════════════════════
// /save — bridge to the save-to-wiki skill
// ═══════════════════════════════════════════════════════════════

describe('/save', () => {
  it('registers /save', () => {
    expect(getCommand('/save')).toBeDefined()
  })

  it('always returns forwardToAI that names the save-to-wiki skill', async () => {
    const handler = getCommand('/save')!
    const result = await handler(mkCtx(), [])
    expect(result.forwardToAI).toBeDefined()
    expect(result.forwardToAI).toContain('save-to-wiki')
  })

  it('passes an explicit type/title override through to forwardToAI', async () => {
    const handler = getCommand('/save')!
    const result = await handler(mkCtx(), ['concept', 'module-boundaries'])
    expect(result.forwardToAI).toContain('concept module-boundaries')
  })

  it('has no override when called without args', async () => {
    const handler = getCommand('/save')!
    const result = await handler(mkCtx(), [])
    expect(result.forwardToAI).not.toContain('User override')
  })

  it('shows a content message', async () => {
    const handler = getCommand('/save')!
    const result = await handler(mkCtx(), [])
    expect(result.content).toContain('Save to Wiki')
  })

  it('has a description in getCommandList()', () => {
    const list = getCommandList()
    const byName = Object.fromEntries(list.map((e) => [e.name, e.description]))
    expect(byName['/save']).toBeTruthy()
  })
})

// ═══════════════════════════════════════════════════════════════
// /loop
// ═══════════════════════════════════════════════════════════════

describe('/loop', () => {
  it('shows usage when fewer than 2 args', async () => {
    const handler = getCommand('/loop')!
    const result = await handler(mkCtx(), ['5m'])
    expect(result.forwardToAI).toBeUndefined()
    expect(result.content).toContain('Usage')
  })

  it('auto-starts autonomous loop when interval is not recognised', async () => {
    const handler = getCommand('/loop')!
    const result = await handler(mkCtx(), ['xyz', 'do something'])
    // 'xyz' is not a valid interval — auto-detected as autonomous mode
    expect(result.content).toContain('Autonomous Loop')
    expect(result.forwardToAI).toBeDefined()
  })

  it('both autonomous prompts ask for a visible line and name no uncallable export', async () => {
    // The journal's per-iteration row is the assistant's **visible text**, so a
    // loop that only calls tools logs iterations with nothing in them. And the
    // prompts used to name `logAutoloopIteration(...)` — a module export inside
    // this CLI, not a tool, so the model could never call it (the one sentence
    // was both unfollowable and, being prose, unguarded).
    const handler = getCommand('/loop')!
    for (const args of [
      ['auto', 'monitor CI'], // explicit /loop auto
      ['xyz', 'monitor CI'], // auto-detected branch
    ]) {
      const { forwardToAI } = await handler(mkCtx(), args)
      expect(forwardToAI).toContain('one line of plain text')
      expect(forwardToAI).not.toContain('logAutoloopIteration')
      // the CLI owns that file (iteration count, token totals, status)
      expect(forwardToAI).not.toContain('reading/writing the journal')
      expect(forwardToAI).toContain('Do not edit ~/.mipham/autoloop/')
    }
  })

  it('schedules via ScheduleWakeup for valid interval', async () => {
    const handler = getCommand('/loop')!
    const result = await handler(mkCtx(), ['5m', 'check deploy'])
    // Now directly invokes ScheduleWakeup, returns content (not forwardToAI)
    expect(result.content).toBeDefined()
    expect(result.content).toContain('5m')
    expect(result.content).toContain('check deploy')
  })

  it('parses seconds correctly', async () => {
    const handler = getCommand('/loop')!
    const result = await handler(mkCtx(), ['2m', 'ping']) // 120s — within [60,3600]
    expect(result.content).toContain('2m')
    expect(result.content).toContain('ping')
  })

  it('parses hours correctly', async () => {
    const handler = getCommand('/loop')!
    const result = await handler(mkCtx(), ['30min', 'full audit']) // 1800s — within [60,3600]
    expect(result.content).toContain('30m')
    expect(result.content).toContain('full audit')
  })

  it('parses alternate formats (min, sec, hr)', async () => {
    const handler = getCommand('/loop')!
    const r1 = await handler(mkCtx(), ['10sec', 'a'])
    expect(r1.content).toContain('a') // prompt is included
    const r2 = await handler(mkCtx(), ['3min', 'b'])
    expect(r2.content).toContain('b')
    const r3 = await handler(mkCtx(), ['1hr', 'c'])
    expect(r3.content).toContain('c')
  })
})

// ═══════════════════════════════════════════════════════════════
// /goal
// ═══════════════════════════════════════════════════════════════

describe('/goal', () => {
  it('shows usage when no args', () => {
    const handler = getCommand('/goal')!
    const result = handler(mkCtx(), [])
    expect(result.content).toContain('Usage')
  })

  it('sets goal when text provided', () => {
    const ctx = mkCtx()
    const handler = getCommand('/goal')!
    const result = handler(ctx, ['Fix', 'all', 'TypeScript', 'errors'])
    expect(result.content).toContain('✓ Goal set')
    expect(result.content).toContain('Fix all TypeScript errors')
  })

  it('accepts a goal up to 8,000 characters and rejects anything longer (354-113)', () => {
    const okCtx = mkCtx()
    const accepted = getCommand('/goal')!(okCtx, ['x'.repeat(8000)])
    expect(accepted.content).toContain('✓ Goal set')

    const ctx = mkCtx() as unknown as {
      engine: { setGoal: ReturnType<typeof vi.fn> }
      setGoal: ReturnType<typeof vi.fn>
    }
    const rejected = getCommand('/goal')!(ctx as never, ['x'.repeat(8001)])
    expect(rejected.content).toContain('8000')
    expect(ctx.engine.setGoal).not.toHaveBeenCalled()
    expect(ctx.setGoal).not.toHaveBeenCalled()
  })

  it('/goal clear 清除目标（设了目标后每一轮都会走目标循环，必须有出口）', () => {
    const ctx = mkCtx() as unknown as {
      engine: { setGoal: ReturnType<typeof vi.fn> }
      setGoal: ReturnType<typeof vi.fn>
    }

    const result = getCommand('/goal')!(ctx as never, ['clear'])

    expect(result.content).toMatch(/cleared/i)
    expect(ctx.engine.setGoal).toHaveBeenCalledWith('')
    expect(ctx.setGoal).toHaveBeenCalledWith('')
  })

  it('状态提示指向 /goal clear，而不是「不带参数可清除」', () => {
    const ctx = mkCtx() as unknown as {
      engine: { getGoalState: () => unknown }
    }
    ctx.engine.getGoalState = () => ({
      goal: 'ship it',
      decompose: false,
      subtasks: [],
    })
    const result = getCommand('/goal')!(ctx as never, [])
    expect(result.content).toContain('/goal clear')
  })
})

// ═══════════════════════════════════════════════════════════════
// /add-dir — multi-directory workspace allowlist
// ═══════════════════════════════════════════════════════════════

describe('/add-dir', () => {
  let root = ''
  let primary = ''
  let dir = ''
  beforeEach(async () => {
    const { realpathSync } = await import('node:fs')
    root = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-add-dir-')))
    primary = join(root, 'primary')
    dir = join(root, 'extra')
    mkdirSync(primary, { recursive: true })
    mkdirSync(dir, { recursive: true })
  })
  afterEach(async () => {
    const { clearWorkspaceDirs } = await import('../../src/core/workspace-dirs')
    clearWorkspaceDirs(primary)
    rmSync(root, { recursive: true, force: true })
  })
  const ctxFor = () => {
    const ctx = mkCtx() as unknown as {
      cwd?: string
      engine: { setWorkspaceDirs?: ReturnType<typeof vi.fn> }
    }
    ctx.cwd = primary
    ctx.engine.setWorkspaceDirs = vi.fn()
    return ctx
  }

  it('registers a directory, persists it, and updates the engine allowlist', async () => {
    const { loadWorkspaceDirs } = await import('../../src/core/workspace-dirs')
    const handler = getCommand('/add-dir')!
    const ctx = ctxFor()
    const result = (await handler(ctx as never, [dir])) as unknown as { content: string }
    expect(result.content).toContain('Added workspace directory')
    expect(result.content).toContain(dir)
    expect(result.content).toContain('Additional directories')
    expect(result.content).not.toContain('no workspace-directory allowlist')
    expect(loadWorkspaceDirs(primary)).toContain(dir)
    expect(ctx.engine.setWorkspaceDirs).toHaveBeenCalledWith([dir])
  })

  it('路径不存在时如实报错（校验这一半是真的）', async () => {
    const handler = getCommand('/add-dir')!
    const result = await (handler(ctxFor() as never, [
      join(root, 'missing'),
    ]) as unknown as Promise<{
      content: string
    }>)
    expect(result.content).toContain('Directory not found')
  })

  it('removes a registered directory', async () => {
    const handler = getCommand('/add-dir')!
    await handler(ctxFor() as never, [dir])
    const ctx = ctxFor()
    const result = (await handler(ctx as never, ['remove', dir])) as unknown as { content: string }
    expect(result.content).toContain('Removed workspace directory')
    expect(ctx.engine.setWorkspaceDirs).toHaveBeenCalledWith([])
  })

  it('无参数时给出用法与当前目录列表', async () => {
    const handler = getCommand('/add-dir')!
    const result = (await handler(ctxFor() as never, [])) as unknown as { content: string }
    expect(result.content).toContain('Usage: /add-dir')
    expect(result.content).toContain('Primary workspace')
    expect(result.content).toContain(primary)
    expect(result.content).not.toContain('NO workspace-directory allowlist')
  })
})

// ═══════════════════════════════════════════════════════════════
// /tasks — 面板对历史**无反应**（判据是登记表，见下方「显示登记表里的任务」）
// ═══════════════════════════════════════════════════════════════
//
// 这一组此前测的是「历史扫描认得 Task 调用」。扫描已删（它把「历史里见过几次
// 调用」当成「有没有任务」），而**「历史不改变输出」这条性质本身仍值得钉**：
// 它是这个面板唯一正确的输入来源。断言从「有 Task 就不同」翻成「一律相同」。

/** 造一条带 tool_use 块的助手消息。 */
const toolUseMessage = (name: string) => ({
  role: 'assistant',
  content: [{ type: 'tool_use', id: 'tu_1', name, input: {} }],
})

describe('/tasks 对历史无反应', () => {
  it('历史里有 Task 调用块 ⇒ 输出与没有历史时逐字相同', () => {
    const handler = getCommand('/tasks')!
    const withTask = handler(mkCtx([toolUseMessage('Task')]), []).content
    const withoutTask = handler(mkCtx([]), []).content
    expect(withTask).toBe(withoutTask)
  })

  it('其他工具的调用同样不改变输出', () => {
    const handler = getCommand('/tasks')!
    const withBash = handler(mkCtx([toolUseMessage('Bash')]), []).content
    const withoutTask = handler(mkCtx([]), []).content
    expect(withBash).toBe(withoutTask)
  })

  it('非数组 content 的历史消息不会导致崩溃', () => {
    const handler = getCommand('/tasks')!
    const textOnly = handler(mkCtx([{ role: 'user', content: 'hello' }]), []).content
    expect(textOnly).toBe(handler(mkCtx([]), []).content)
  })
})

describe('/todos forwardToAI 指向真实工具', () => {
  it('create 转交的提示词使用 Task 工具与 action 参数', () => {
    const result = getCommand('/todos')!(mkCtx(), ['create', 'Add', 'auth']) as {
      forwardToAI?: string
    }
    expect(result.forwardToAI).toContain('Task')
    expect(result.forwardToAI).toContain('"create"')
  })

  it('list 转交的提示词使用 Task 工具与 action 参数', () => {
    const result = getCommand('/todos')!(mkCtx(), ['list']) as { forwardToAI?: string }
    expect(result.forwardToAI).toContain('Task')
    expect(result.forwardToAI).toContain('"list"')
  })
})

describe('/goal --decompose 指向真实工具', () => {
  it('拆解提示词使用 Task 工具与 action 参数', () => {
    const ctx = mkCtx()
    const result = getCommand('/goal')!(ctx, ['Ship', 'it', '--decompose']) as {
      forwardToAI?: string
    }
    expect(result.forwardToAI).toContain('Task')
    expect(result.forwardToAI).toContain('"create"')
  })
})

// ═══════════════════════════════════════════════════════════════
// Public API helpers
// ═══════════════════════════════════════════════════════════════
describe('slash command public API', () => {
  it('looksLikeSlashCommand detects slash-prefixed input', () => {
    expect(looksLikeSlashCommand('/help')).toBe(true)
    expect(looksLikeSlashCommand('hello')).toBe(false)
    expect(looksLikeSlashCommand(' /help')).toBe(true)
  })

  it('parseSlashCommand splits command and args', () => {
    expect(parseSlashCommand('/code-review')).toEqual({
      command: '/code-review',
      args: [],
    })
    expect(parseSlashCommand('/design auth module')).toEqual({
      command: '/design',
      args: ['auth', 'module'],
    })
  })

  it('parseSlashCommand keeps a quoted path whole (dragged-in path)', () => {
    // A path dragged in from the OS arrives quoted; a bare split tore it at the
    // space and the command received `"/Users/me/My` (CC 2.1.339-028).
    expect(parseSlashCommand('/cd "/Users/me/My Project"')).toEqual({
      command: '/cd',
      args: ['/Users/me/My Project'],
    })
    expect(parseSlashCommand("/add-dir '/c/Program Files'")).toEqual({
      command: '/add-dir',
      args: ['/c/Program Files'],
    })
    // Empty quoted token still counts as an argument (not silently dropped).
    expect(parseSlashCommand('/cd ""')).toEqual({ command: '/cd', args: [''] })
  })

  it('parseSlashCommand leaves mid-token quotes and backslashes literal', () => {
    // An apostrophe inside a word is not the start of a quote.
    expect(parseSlashCommand("/goal fix what's broken")).toEqual({
      command: '/goal',
      args: ['fix', "what's", 'broken'],
    })
    // Backslashes survive, so a Windows path is not read as an escape.
    expect(parseSlashCommand('/cd C:\\Users\\me')).toEqual({
      command: '/cd',
      args: ['C:\\Users\\me'],
    })
    // An unterminated quote runs to end of line rather than throwing.
    expect(parseSlashCommand('/cd "/unterminated path')).toEqual({
      command: '/cd',
      args: ['/unterminated path'],
    })
  })

  it('getCommand returns undefined for unknown commands', () => {
    expect(getCommand('/nonexistent-command-xyz')).toBeUndefined()
  })
})

// ═══════════════════════════════════════════════════════════════
// /resume, /resume last, /resume delete (Task 2.2)
// ═══════════════════════════════════════════════════════════════

describe('/resume commands (Task 2.2)', () => {
  it('registers /resume', () => {
    expect(getCommand('/resume')).toBeDefined()
  })

  it('registers /resume last', () => {
    expect(getCommand('/resume last')).toBeDefined()
  })

  it('registers /resume delete', () => {
    expect(getCommand('/resume delete')).toBeDefined()
  })

  it('all three resume commands appear in getCommandNames()', () => {
    const names = getCommandNames()
    expect(names).toContain('/resume')
    expect(names).toContain('/resume last')
    expect(names).toContain('/resume delete')
  })

  it('all three resume commands have descriptions', () => {
    const list = getCommandList()
    const byName: Record<string, string> = {}
    for (const e of list) {
      byName[e.name] = e.description
    }
    expect(byName['/resume']).toBeTruthy()
    expect(byName['/resume last']).toBeTruthy()
    expect(byName['/resume delete']).toBeTruthy()
  })

  it('/resume handles "last" sub-command', async () => {
    const handler = getCommand('/resume')!
    const result = await handler(mkCtx(), ['last'])
    // Without actual SessionStore data, should return "no saved sessions"
    expect(result.content).toContain('No saved sessions')
  })

  it('/resume handles "delete" sub-command', async () => {
    const handler = getCommand('/resume')!
    const result = await handler(mkCtx(), ['delete'])
    // Without a name arg, should show usage
    expect(result.content).toContain('Usage')
    expect(result.content).toContain('/resume delete')
  })

  it('/resume delete requires a session name', async () => {
    const handler = getCommand('/resume')!
    const result = await handler(mkCtx(), ['delete', 'nonexistent-session'])
    // Session doesn't exist, so it won't delete
    expect(result.content).toContain('not found')
  })

  it('/resume last standalone handler returns no-sessions message', async () => {
    const handler = getCommand('/resume last')!
    const result = await handler(mkCtx(), [])
    expect(result.content).toContain('No saved sessions')
  })

  it('/resume delete standalone handler shows usage without name', async () => {
    const handler = getCommand('/resume delete')!
    const result = await handler(mkCtx(), [])
    expect(result.content).toContain('Usage')
  })
})

// ═══════════════════════════════════════════════════════════════
// /usage Loops section (formatLoopRows)
// ═══════════════════════════════════════════════════════════════

describe('formatLoopRows', () => {
  it('formatLoopRows shows iterations/totalTokens/tokensPerRun/lastRun', () => {
    const rows = formatLoopRows([
      {
        sessionId: 's1',
        prompt: 'monitor CI',
        status: 'active',
        iterations: 4,
        startedAt: new Date().toISOString(),
        logs: [],
        totalTokens: 800,
        maxIterations: 100,
      },
    ])
    expect(rows[0]).toContain('4 iterations')
    expect(rows[0]).toContain('800 tokens')
    expect(rows[0]).toContain('200 /run')
  })
})

// ═══════════════════════════════════════════════════════════════
// /upgrade — registry 够不着时不得说成「已是最新」
// ═══════════════════════════════════════════════════════════════

describe('/upgrade when the registry cannot be reached', () => {
  it('says the check failed, instead of "Already up to date"', async () => {
    // 走**真实链路**，不 mock 自家模块：execSync('npm view …') 三次尝试全抛
    // ⇒ fetchLatestVersion 抛 ⇒ checkForUpdates 的 catch ⇒ checked: false。
    // 缺陷原形：`available: false` 被当成「查过且是最新」，于是离线时印
    // 「✓ Already up to date (vX → vX)」，连「查过一次」都没有透露。
    const { getCurrentVersion } = await import('../../src/shared/update')
    mockExecSync.mockImplementation(() => {
      throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org')
    })
    const handler = getCommand('/upgrade')!
    const result = await handler(mkCtx(), [])
    expect(result.content).toContain('Could not reach the npm registry')
    // 负控：删掉 `if (!update.checked)` 那段早期 return，本行即红。
    expect(result.content).not.toContain('Already up to date')
    // {current} 必须真填进去（t() 把没给的占位符换成空串，不会报错）
    expect(result.content).toContain(getCurrentVersion())
  })

  it('still says "Already up to date" when the check really succeeded', async () => {
    const { getCurrentVersion } = await import('../../src/shared/update')
    // 判别力的另一半：不能连「查过了、确实是最新」也一起吞掉 ——
    // 若把判据写成「拿不到新版就报查不到」，这条会红。
    mockExecSync.mockReturnValue(`"${getCurrentVersion()}"`)
    const handler = getCommand('/upgrade')!
    const result = await handler(mkCtx(), [])
    expect(result.content).toContain('Already up to date')
    expect(result.content).not.toContain('Could not reach')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --prose —— ε 的**登记侧**必须与**判定侧**相遇
// ═══════════════════════════════════════════════════════════════

/**
 * 缺陷原形：`measureSkillDeltaRepeated` 全仓库只有手工路径一个调用点，四条 producer 路径
 * 调完 `runCrsiModification` 就返回 ⇒ ε 曾在一个流程登记、判定侧在另一个流程，两端永不相遇。
 * 因此「整段测量被删掉」原本是**全绿**的 —— 本文件就是补上那道覆盖。
 *
 * **不 mock 被测对象**：`buildImprovementReport` 取真身（它才是把 ε 带进记录的那一环，
 * 对它做断言等于断言自己的桩）。只 mock「刻意不测的东西」：LLM 生成提议、以及
 * `runCrsiModification` 的真 worktree + 全量测试开销，外加两个**会写真实 home 目录**的落盘函数。
 *
 * ⚠️ **非空转保证**在下面 (a) 条：handler 的第一行是 `if (hasPending())` 早退，而 (a) 断言返回文案
 * 含 `✅ 已生成散文提议并跑过测试` ⇒ 一旦早退即**红**（关门实验：把 `hasPending` 钉成 `true`，
 * 两条同时红 —— 不是「静默地什么都没断言」）。
 *
 * 因此这里**刻意不覆盖 `hasPending`**：它是 `return pendingSandbox !== null`，一个**模块内存单例**
 * （不是磁盘状态），而本文件已把 `runCrsiModification` mock 掉 ⇒ 该单例在本文件内不可能被置位，
 * 覆盖它只会让本文件少走一道真实的闸门，换不来任何隔离。
 */
const h = vi.hoisted(() => ({
  measure: vi.fn(),
  cascadeResult: null as unknown,
  appendCascadeSkip: vi.fn(),
  readCascadeSkips: vi.fn((): unknown[] => []),
  appendImprovement: vi.fn(),
  setPendingVerdict: vi.fn(),
  getPendingMeasurement: vi.fn(),
  readImprovements: vi.fn((): unknown[] => []),
  readDecisions: vi.fn((): unknown[] => []),
  appendProseProposal: vi.fn(),
  runCrsiModification: vi.fn(),
  approvePending: vi.fn(),
  produceProseProposal: vi.fn(),
  collectSkillFiles: vi.fn(),
  selectCrsiSignal: vi.fn(),
  proseProposalId: vi.fn((_signal: { category: string; title: string }) => 'prose-id-1'),
  hasProposedProse: vi.fn((_id: string) => false),
  prefilterProposal: vi.fn(() => ({ pass: true, reasons: [] })),
  setPendingDecisionTarget: vi.fn(),
  setPendingProbation: vi.fn(),
  getPendingModification: vi.fn((): unknown => null),
  getPendingDecisionTarget: vi.fn((): unknown => null),
  produceCrsiProposal: vi.fn(),
  produceCrossoverProposal: vi.fn(),
  produceRuleProposal: vi.fn(),
  readPendingLessons: vi.fn(),
  readRetirementEvidence: vi.fn(),
  readDirections: vi.fn((): unknown[] => []),
  findOpenDirection: vi.fn((): unknown => undefined),
  ensureOpenDirection: vi.fn(
    (input: { target: string; correction: string; filePath?: string }) => ({
      id: 'dir-test',
      target: input.target,
      correction: input.correction,
      ...(input.filePath ? { filePath: input.filePath } : {}),
      status: 'open',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: '2026-12-17T00:00:00Z',
      updatedAt: '2026-12-17T00:00:00Z',
    }),
  ),
  recordDirectionAttempt: vi.fn((id: string) => ({
    id,
    target: 'c: t',
    correction: 't',
    status: 'open',
    consecutiveRejections: 0,
    attempts: [],
    createdAt: '2026-12-17T00:00:00Z',
    updatedAt: '2026-12-17T00:00:00Z',
  })),
  renderDirectionBlock: vi.fn((): string => ''),
  formatDirectionLine: vi.fn(
    (): string => '🧭 Direction dir-test: open（连续拒绝 0/3） · 0 次尝试',
  ),
  diagnoseAttempt: vi.fn((): null => null),
  diagnoseGateRejection: vi.fn((): null => null),
  endDirection: vi.fn(),
  readGeneralization: vi.fn((): unknown[] => []),
  readExposures: vi.fn((): unknown[] => []),
  countExposures: vi.fn(() => 0),
  readProbations: vi.fn((): unknown[] => []),
  readFreshConfirmations: vi.fn((): unknown[] => []),
  readRubrics: vi.fn((): unknown[] => []),
  syncRubricsFromLedger: vi.fn(),
  readHandoffs: vi.fn((): unknown[] => []),
  readTier2Experiments: vi.fn((): unknown[] => []),
  readSignals: vi.fn(),
  collectSessionFailureSignals: vi.fn(() => ({
    report: {
      sessions: 0,
      affectedSessions: 0,
      failures: 0,
      unknownOutcomes: 0,
      signals: [] as SessionFailureSignal[],
    },
    skippedFiles: 0,
    skippedLines: 0,
  })),
  collectConsolidationCandidates: vi.fn(() => ({
    report: {
      sessions: 0,
      calls: 0,
      unknownOutcomes: 0,
      candidateTotal: 0,
      candidates: [] as unknown[],
      recoveryTotal: 0,
      recoveries: [] as unknown[],
    },
    skippedFiles: 0,
    skippedLines: 0,
  })),
  appendGeneralization: vi.fn(),
  recordPendingFreshConfirmation: vi.fn(() => true),
  appendFreshConfirmation: vi.fn(),
  resolveBranchBase: vi.fn(),
  loadFrozenPromptSamples: vi.fn((): unknown[] => []),
  countUnfrozenPromptRecords: vi.fn(() => 0),
  freezePromptSamples: vi.fn((): { added: number; total: number; addedIds: string[] } => ({
    added: 0,
    total: 0,
    addedIds: [],
  })),
  loadAdvisoryReviews: vi.fn((): unknown[] => []),
  recordAdvisoryReview: vi.fn(),
}))

vi.mock('../../src/core/crsi-modify', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-modify')>()
  return {
    ...actual,
    runCrsiModification: h.runCrsiModification,
    setPendingDecisionTarget: h.setPendingDecisionTarget,
    setPendingProbation: h.setPendingProbation,
    getPendingModification: h.getPendingModification,
    getPendingDecisionTarget: h.getPendingDecisionTarget,
    // 默认走真身（既有 --approve 用例靠「没有待批准沙箱」的真空回执驱动）；
    // 只有显式安排了返回值的用例才被代理，好让成功分支的附注可测。
    approvePending: (opts?: Parameters<typeof actual.approvePending>[0]) =>
      h.approvePending.getMockImplementation()
        ? h.approvePending(opts)
        : actual.approvePending(opts),
  }
})

vi.mock('../../src/core/crsi-producer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-producer')>()),
  produceProseProposal: h.produceProseProposal,
  produceCrsiProposal: h.produceCrsiProposal,
  produceCrossoverProposal: h.produceCrossoverProposal,
  produceRuleProposal: h.produceRuleProposal,
  collectSkillFiles: h.collectSkillFiles,
  selectCrsiSignal: h.selectCrsiSignal,
  proseProposalId: h.proseProposalId,
  hasProposedProse: h.hasProposedProse,
  appendProseProposal: h.appendProseProposal,
}))

vi.mock('../../src/core/crsi-direction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-direction')>()),
  readDirections: h.readDirections,
  findOpenDirection: h.findOpenDirection,
  ensureOpenDirection: h.ensureOpenDirection,
  recordDirectionAttempt: h.recordDirectionAttempt,
  renderDirectionBlock: h.renderDirectionBlock,
  formatDirectionLine: h.formatDirectionLine,
  diagnoseAttempt: h.diagnoseAttempt,
  diagnoseGateRejection: h.diagnoseGateRejection,
  endDirection: h.endDirection,
}))

vi.mock('../../src/core/crsi-generalization', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-generalization')>()),
  readGeneralization: h.readGeneralization,
  appendGeneralization: h.appendGeneralization,
}))

vi.mock('../../src/core/crsi-exposure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-exposure')>()),
  readExposures: h.readExposures,
  countExposures: h.countExposures,
  appendExposure: vi.fn(),
}))

vi.mock('../../src/core/probation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/probation')>()),
  readProbations: h.readProbations,
}))

vi.mock('../../src/core/crsi-handoff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-handoff')>()),
  readHandoffs: h.readHandoffs,
}))

vi.mock('../../src/core/crsi-tier2-protocol', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-tier2-protocol')>()
  return { ...actual, readTier2Experiments: h.readTier2Experiments }
})

vi.mock('../../src/core/crsi-rubrics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-rubrics')>()),
  readRubrics: h.readRubrics,
  syncRubricsFromLedger: h.syncRubricsFromLedger,
}))

vi.mock('../../src/core/proposal-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/proposal-guard')>()),
  prefilterProposal: h.prefilterProposal,
}))

vi.mock('../../src/core/crsi-branch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-branch')>()),
  resolveBranchBase: h.resolveBranchBase,
}))

vi.mock('../../src/core/crsi-prompt-eval', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-prompt-eval')>()),
  loadFrozenPromptSamples: h.loadFrozenPromptSamples,
  countUnfrozenPromptRecords: h.countUnfrozenPromptRecords,
  freezePromptSamples: h.freezePromptSamples,
}))

vi.mock('../../src/core/crsi-advisory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-advisory')>()),
  loadAdvisoryReviews: h.loadAdvisoryReviews,
  recordAdvisoryReview: h.recordAdvisoryReview,
}))

vi.mock('../../src/core/task-performance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/task-performance')>()),
  measureSkillDeltaRepeated: h.measure,
}))

// 评估级联：默认把 h.measure 包成「预筛通过 → 全量测量」；需要测预筛跳过时用 h.cascadeResult。
vi.mock('../../src/core/crsi-cascade', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-cascade')>()
  return {
    ...actual,
    measureSkillDeltaCascaded: async (
      llm: unknown,
      proposal: { filePath: string; originalContent?: string; newContent: string },
    ) => {
      if (h.cascadeResult !== null) return h.cascadeResult
      const sample = await h.measure(llm, proposal)
      const screen = {
        skillName: 'test-skill',
        seed: 0,
        taskIds: ['perf-screen-a', 'perf-screen-b'],
        passed: true,
        taskOutcomes: [],
        durationMs: 0,
      }
      return sample ? { kind: 'measured', screen, sample } : { kind: 'unmeasured', screen }
    },
    appendCascadeSkip: h.appendCascadeSkip,
    readCascadeSkips: h.readCascadeSkips,
  }
})

vi.mock('../../src/core/improvement-track', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/improvement-track')>()),
  appendImprovement: h.appendImprovement,
  setPendingVerdict: h.setPendingVerdict,
  getPendingMeasurement: h.getPendingMeasurement,
  readImprovements: h.readImprovements,
  readDecisions: h.readDecisions,
  readFreshConfirmations: h.readFreshConfirmations,
  recordPendingFreshConfirmation: h.recordPendingFreshConfirmation,
  appendFreshConfirmation: h.appendFreshConfirmation,
}))

vi.mock('../../src/core/crsi-inbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-inbox')>()
  return {
    ...actual,
    // 默认走真身（既有 --pending 用例靠真文件驱动）；只有显式 mockReturnValue 的用例才被代理。
    readPendingLessons: (...a: Parameters<typeof actual.readPendingLessons>) =>
      h.readPendingLessons.getMockImplementation()
        ? h.readPendingLessons(...a)
        : actual.readPendingLessons(...a),
    readSignals: (...a: Parameters<typeof actual.readSignals>) =>
      h.readSignals.getMockImplementation() ? h.readSignals(...a) : actual.readSignals(...a),
  }
})

vi.mock('../../src/core/crsi-session-failures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-session-failures')>()),
  collectSessionFailureSignals: h.collectSessionFailureSignals,
}))

vi.mock('../../src/core/crsi-consolidation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/crsi-consolidation')>()),
  collectConsolidationCandidates: h.collectConsolidationCandidates,
}))

vi.mock('../../src/core/crsi-retirement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-retirement')>()
  return {
    ...actual,
    // 默认走真身（读真实 lessons 文件也只影响输出文本，不影响其它断言）；
    // 只有显式 mockReturnValue 的用例才被代理，避免真实仓库文件漂移进测试。
    readRetirementEvidence: (...a: Parameters<typeof actual.readRetirementEvidence>) =>
      h.readRetirementEvidence.getMockImplementation()
        ? h.readRetirementEvidence(...a)
        : actual.readRetirementEvidence(...a),
  }
})

const PROSE_FILE = 'apps/cli/skills/research/SKILL.md'

const PROSE_PROPOSAL = {
  filePath: PROSE_FILE,
  newContent: '---\nname: research\n---\n\n新正文\n',
  originalContent: '---\nname: research\n---\n\n旧正文\n',
  description: '把这条教训写进 skill 散文',
  expectedEffect: 7,
  risk: '可能让 skill 变长',
}

/**
 * deltaMean = mean([57,57,57]) − mean([50,50,50]) = **7.0**，与 ε 相等。
 * 取这个数是为了让 `predictionHit(7, 7.0)` 落在判据的**边界上**（`>=` 为真、`>` 为假），
 * 且它由真身 `buildImprovementReport` 算出，不是我们写死的判定结果。
 */
const SAMPLE = { skillName: 'research', baselineScores: [50, 50, 50], postScores: [57, 57, 57] }

const mkProseCtx = () => {
  const ctx = mkCtx()
  ;(ctx as unknown as { engine: Record<string, unknown> }).engine.getLlm = () => ({})
  return ctx
}

beforeEach(() => {
  h.cascadeResult = null
  h.appendCascadeSkip.mockReturnValue(undefined)
  h.readCascadeSkips.mockReturnValue([])
  h.readExposures.mockReturnValue([])
  h.readProbations.mockReturnValue([])
  h.readHandoffs.mockReturnValue([])
  h.readTier2Experiments.mockReturnValue([])
  h.readRubrics.mockReturnValue([])
  h.syncRubricsFromLedger.mockClear()
  h.measure.mockResolvedValue(SAMPLE)
  h.runCrsiModification.mockResolvedValue({ applied: true, phase: 'done', diff: 'DIFF' })
  h.produceProseProposal.mockResolvedValue(PROSE_PROPOSAL)
  h.collectSkillFiles.mockReturnValue([PROSE_FILE])
  h.selectCrsiSignal.mockReturnValue({
    category: 'c',
    title: 't',
    suggestion: 's',
    evidence: ['e'],
  })
  h.proseProposalId.mockReturnValue('prose-id-1')
  h.hasProposedProse.mockReturnValue(false)
  h.prefilterProposal.mockReturnValue({ pass: true, reasons: [] })
  h.appendProseProposal.mockReturnValue(undefined)
  h.appendImprovement.mockReturnValue(undefined)
  h.setPendingVerdict.mockReturnValue(undefined)
  h.setPendingProbation.mockClear()
  h.getPendingMeasurement.mockReturnValue(null)
  h.getPendingModification.mockReturnValue(null)
  h.getPendingDecisionTarget.mockReturnValue(null)
  h.resolveBranchBase.mockReset()
  h.loadFrozenPromptSamples.mockReturnValue([])
  h.countUnfrozenPromptRecords.mockReturnValue(0)
  h.freezePromptSamples.mockReturnValue({ added: 0, total: 0, addedIds: [] })
  h.loadAdvisoryReviews.mockReturnValue([])
  h.recordAdvisoryReview.mockReset()
})

describe('/crsi propose --prose 把 ε 送进判定侧', () => {
  // 负控 N-A（删掉整段测量）：本条与下一条**同时**红。
  it('成功提案之后真的跑了测量（用的是这份提议的路径与内容）', async () => {
    const handler = getCommand('/crsi propose')!
    const result = await handler(mkProseCtx(), ['--prose'])

    // 先钉住「走到了测量那一步」—— 否则 handler 一旦提前返回，下面几条会以
    // 「mock 没被调用」的形式红，读起来像是测量写错了。
    expect(result.content).toContain('✅ 已生成散文提议并跑过测试')
    expect(h.measure).toHaveBeenCalledWith(expect.anything(), {
      filePath: PROSE_PROPOSAL.filePath,
      originalContent: PROSE_PROPOSAL.originalContent,
      newContent: PROSE_PROPOSAL.newContent,
    })
    expect(h.setPendingVerdict).toHaveBeenCalled()
  })

  // 负控 N-B（第三个实参改传 undefined）：**只有**本条红 —— 这才证明「登记过的那个 ε」
  // 本身在旅行，而不只是「有东西被测量了」。
  it('测量成功后登记试用期基线（用 post 臂分数，不用 proposal 前的 baseline）', async () => {
    const handler = getCommand('/crsi propose')!
    await handler(mkProseCtx(), ['--prose'])
    expect(h.setPendingProbation).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: PROSE_PROPOSAL.filePath,
        skillName: 'research',
        baselineScores: SAMPLE.postScores,
        poolSize: 1,
        batteryDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        judge: expect.stringMatching(/^judge\//),
      }),
    )
  })

  it('预筛跳过（无测量）时不登记试用期', async () => {
    h.cascadeResult = {
      kind: 'screened',
      screen: {
        skillName: 'research',
        seed: 0,
        taskIds: ['a'],
        passed: false,
        taskOutcomes: [],
        durationMs: 0,
      },
    }
    const handler = getCommand('/crsi propose')!
    await handler(mkProseCtx(), ['--prose'])
    expect(h.setPendingProbation).not.toHaveBeenCalled()
  })

  it('进台账的那条记录带的是登记过的那一个 ε，且判定已经算出', async () => {
    const handler = getCommand('/crsi propose')!
    const result = await handler(mkProseCtx(), ['--prose'])

    const record = h.appendImprovement.mock.calls[0]?.[0] as {
      predictedDelta?: number
      predictionHit?: boolean
      changeSet?: string[]
    }
    expect(record.predictedDelta).toBe(7)
    expect(record.predictionHit).toBe(true)
    expect(record.changeSet).toEqual([PROSE_PROPOSAL.filePath])
    expect(result.content).toContain('🎯 ε 预测命中: 命中 ✅')

    // ── 判别力的另一半：ε 必须是**跟着提议走的值**，而不是一个恰好等于 7 的常数 ──
    // 只跑 ε=7 时，「读 `proposal.expectedEffect`」与「写死字面量 7」**不可区分**
    // （fixture、断言常量、算出的 deltaMean 三者同为 7）⇒ 写死 ε 的变异体存活。
    // 换成 ε=9 再跑一次：任何写死常量的生产实现都会红，而边界用例（上面 ε=7 那半）不丢。
    // ε=9 与 deltaMean 7.0 的关系：真身判据是 `deltaMean >= predicted`、**刻意不叠 minEffect 容差**
    // （见 improvement-track 的 predictionHit 注释）⇒ 7 >= 9 为假，故这里断言的是**布尔值本身**，
    // 而不是退让成 `!== undefined`。
    h.appendImprovement.mockClear()
    h.produceProseProposal.mockResolvedValue({ ...PROSE_PROPOSAL, expectedEffect: 9 })

    const second = await handler(mkProseCtx(), ['--prose'])
    const secondRecord = h.appendImprovement.mock.calls[0]?.[0] as {
      predictedDelta?: number
      predictionHit?: boolean
    }
    expect(secondRecord.predictedDelta).toBe(9)
    expect(secondRecord.predictionHit).toBe(false)
    expect(second.content).toContain('未命中 ⚠️')
  })

  it('model-bound 路由 → 回执打 📍 与建议人工 reject', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('📍 路由: model-bound')
    expect(result.content).toContain('建议人工 reject')
  })

  it('harness-fixable 路由 → 📍 但不建议 reject', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineComposition: { passed: 3, wrong: 4, truncated: 0, uncertain: 0, seen: 7 },
      postComposition: { passed: 5, wrong: 2, truncated: 0, uncertain: 0, seen: 7 },
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('📍 路由: harness-fixable')
    expect(result.content).not.toContain('建议人工 reject')
  })

  it('缺构成 → 无 📍、无建议，且回执逐字不变（inline snapshot）', async () => {
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('📍 路由')
    expect(result.content).not.toContain('建议人工 reject')
    expect(result.content).toMatchInlineSnapshot(`
      "✅ 已生成散文提议并跑过测试。审阅 diff：

      DIFF


      🎯 ε 预测命中: 命中 ✅（预测 7，实际 delta 7.0）
      📐 净变化（未判定）: 字符 0，行 0
      📋 事前声明风险（未验证）: 可能让 skill 变长
      🧭 Direction dir-test: open（连续拒绝 0/3） · 0 次尝试
      /crsi modify --approve 合并 | /crsi modify --reject 丢弃"
    `)
  })

  it('空模型闸失败 → 路由让位，无 📍、无建议', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      nullModelPassed: 2,
      nullModelTotal: 5,
      baselineComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
      postComposition: { passed: 3, wrong: 2, truncated: 0, uncertain: 0, seen: 5 },
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('📍 路由')
    expect(result.content).not.toContain('建议人工 reject')
  })
})

// ═══════════════════════════════════════════════════════════════
// B2 代价维 —— **两条渲染路径**都得接
// ═══════════════════════════════════════════════════════════════

/**
 * 记在报告上（`formatCostLine` 的纯函数测试在 `test/core/improvement-track.test.ts`）不等于
 * 用户看得见。`/crsi` 有**两条**渲染路径 —— 手工 `modify` 的审阅面板与 prose `propose` 的提案回执 ——
 * 只接一条就是本仓库记过的「局部正确全局遗漏」，故这一段**两条路径各一条**，任一条漏接即红。
 *
 * 夹具取 1000ms → 2900ms：倍数 2.9 与均值都是 `formatCostLine` 自己算出来的，不是抄下来的断言常量。
 * （ctx 用 `mkProseCtx`：它相对 `mkCtx` 只多一项 `engine.getLlm`，而手工路径在 `commands.ts:894`
 * 同样要它 —— 那个名字说的是它当初为谁而写，不是说它只能给谁用。）
 */
const COST_SAMPLE = {
  ...SAMPLE,
  baselineDurations: [1000, 1000, 1000],
  postDurations: [2900, 2900, 2900],
}
const COST_LINE = '⏱️ 代价: 均值 1000ms → 2900ms（×2.9）'

describe('B2 代价维的展示接线', () => {
  it('手工路径 /crsi modify：审阅面板上打出代价行', async () => {
    h.measure.mockResolvedValue(COST_SAMPLE)
    const handler = getCommand('/crsi modify')!
    const result = await handler(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(result.content).toContain(COST_LINE)
  })

  it('prose 路径 /crsi propose --prose：提案回执上打出代价行', async () => {
    h.measure.mockResolvedValue(COST_SAMPLE)
    const handler = getCommand('/crsi propose')!
    const result = await handler(mkProseCtx(), ['--prose'])
    expect(result.content).toContain(COST_LINE)
  })

  it('样本没有代价维 → 两条路径都整行不打印（不是打一行 0ms）', async () => {
    // 缺席必须表现为**没有这一行**：写成「均值 0ms → 0ms」会让「没测代价」与
    // 「测了、耗时为零」在回执上同形 —— 与 B1 的 `results` 键同一条承重判据。
    h.measure.mockResolvedValue(SAMPLE) // SAMPLE 无 durations 两个键
    const manual = await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(manual.content).not.toContain('⏱️ 代价')
    const prose = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(prose.content).not.toContain('⏱️ 代价')
  })
})

// ═══════════════════════════════════════════════════════════════
// SIM 读侧接线：台账必须回到提议者与批准闸
// ═══════════════════════════════════════════════════════════════

/**
 * SIM 的机制是「提议者与选择者都读它」，不是「把它写下来」。此前 `readImprovements`
 * 的唯一消费者是 `/crsi stats` 的展示段 ⇒ 优化器实际跑在「只有根因」的弱条件下
 * （SIM 论文里唯一方向不定的档位）。下面四条钉两个读者各自真的收到了块，
 * 以及空台账时**一个字节都不加**（纯增量，不塞空标题行）。
 */
const SIM_RECORD = {
  id: 'r-1',
  timestamp: '2026-11-20T00:00:00Z',
  skillName: 'research',
  changeSet: [PROSE_FILE],
  causal: true,
  baselineScores: [50, 50],
  postScores: [38, 38],
  deltaMean: -12,
  noise: 0,
  minEffect: 20,
  verdict: 'regressed' as const,
  problemKey: 'd',
  rationale: '再加一层完成检查',
}

describe('SIM 读侧接线', () => {
  /**
   * 第 6 个实参是**延迟渲染器**，不是块：目标 skill 要等阶段 1（选目标）之后才知道，
   * 而规则 8 的 skill 轴要拿它当比较基准 ⇒ 调用它才得到块。
   */
  const simProvider = () => {
    const arg = h.produceProseProposal.mock.calls[0]![5]
    expect(typeof arg).toBe('function')
    return arg as (
      filePath: string,
      originalContent: string,
    ) => { simBlock: string; taskIds: string[] }
  }

  it('prose 路径：生成算子拿到 SIM 渲染器，调用后得到块', async () => {
    h.readImprovements.mockReturnValue([SIM_RECORD])
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const block = simProvider()(PROSE_FILE, PROSE_PROPOSAL.originalContent).simBlock
    expect(block).toContain('## SIM（Self-Improvement Memory）')
    expect(block).toContain('实测 -12.0')
  })

  it('prose 路径：台账为空 ⇒ 渲染器返回空串（提示词逐字不变）', async () => {
    h.readImprovements.mockReturnValue([])
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(simProvider()(PROSE_FILE, PROSE_PROPOSAL.originalContent).simBlock).toBe('')
  })

  it('prose 路径：测量记录与待决定目标带谱系（parentId 取上一条已合并决定 + 内容哈希）', async () => {
    h.readDecisions.mockReturnValue([
      {
        id: 'prev-merged',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        timestamp: '2026-12-16T00:00:00Z',
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
        parentId?: string | null
        baseContentHash?: string
        candidateContentHash?: string
      }
      expect(record.parentId).toBe('prev-merged')
      expect(record.baseContentHash).toHaveLength(16)
      expect(record.candidateContentHash).toHaveLength(16)
      expect(record.baseContentHash).not.toBe(record.candidateContentHash)
      const target = h.setPendingDecisionTarget.mock.calls.at(-1)?.[0] as {
        parentId?: string | null
      }
      expect(target.parentId).toBe('prev-merged')
    } finally {
      h.readDecisions.mockReturnValue([])
    }
  })

  it('prose 路径：无已合并决定 ⇒ parentId 显式 null（根），不是缺席', async () => {
    h.readDecisions.mockReturnValue([])
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
      parentId?: string | null
    }
    expect(record.parentId).toBeNull()
    expect('parentId' in record).toBe(true)
  })

  it('prose 路径：把该 skill 最近测量的失败轨迹渲染进目标上下文（ArtRL）', async () => {
    h.readImprovements.mockReturnValue([
      {
        skillName: 'research',
        timestamp: '2026-12-17T00:00:00Z',
        postFailureTraces: [
          { id: 'perf-x', output: 'export function bad() {}', detail: 'expected 2 … received 1' },
        ],
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => { failureTracesBlock?: string }
      const targetCtx = provider(
        'apps/cli/skills/research/research.SKILL.md',
        PROSE_PROPOSAL.originalContent,
      )
      expect(targetCtx.failureTracesBlock).toContain('失败轨迹摘录')
      expect(targetCtx.failureTracesBlock).toContain('不是指令')
      expect(targetCtx.failureTracesBlock).toContain('perf-x')
      expect(targetCtx.failureTracesBlock).toContain('export function bad()')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })

  it('prose 路径：测量记录带生成提示词版本 provenance；SIM 设置轴识别异提示词', async () => {
    h.readImprovements.mockReturnValue([
      {
        ...SIM_RECORD,
        promptVersion: '1.8.0',
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
        promptVersion?: string
      }
      expect(record.promptVersion).toBe('1.18.0')
      const block = simProvider()(PROSE_FILE, PROSE_PROPOSAL.originalContent).simBlock
      expect(block).toContain('⚠️ 异设置：提示词')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })

  it('prose 路径：没有轨迹时目标上下文不带 failureTracesBlock（提示词逐字不变）', async () => {
    h.readImprovements.mockReturnValue([
      { skillName: 'research', timestamp: '2026-12-17T00:00:00Z' },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => Record<string, unknown>
      const targetCtx = provider(
        'apps/cli/skills/research/research.SKILL.md',
        PROSE_PROPOSAL.originalContent,
      )
      expect('failureTracesBlock' in targetCtx).toBe(false)
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })

  it('prose 路径：测量得到的失败轨迹随记录落账（ArtRL 保留侧）', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      postFailureTraces: [{ id: 'perf-x', output: 'bad code', detail: 'assert fail' }],
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
      postFailureTraces?: Array<{ id: string; output: string }>
    }
    expect(record.postFailureTraces).toEqual([
      { id: 'perf-x', output: 'bad code', detail: 'assert fail' },
    ])
  })

  it('prose 路径：有相关 rubric 时目标上下文带 rubricsBlock', async () => {
    h.readRubrics.mockReturnValue([
      {
        id: 'rubric-research',
        skillName: 'research',
        desiredBehavior: 'read back the produced artifact before declaring done',
        applicableContext: `research skill · ${PROSE_FILE}`,
        boundaryConstraints: [],
        evidenceRefs: [],
        realizations: [],
        createdAt: '2026-12-20T00:00:00Z',
        updatedAt: '2026-12-20T00:00:00Z',
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => { rubricsBlock?: string }
      const ctx = provider(PROSE_FILE, PROSE_PROPOSAL.originalContent)
      expect(ctx.rubricsBlock).toContain('行为 rubric')
      expect(ctx.rubricsBlock).toContain('read back the produced artifact')
    } finally {
      h.readRubrics.mockReturnValue([])
    }
  })

  it('prose 路径：无相关 rubric 时目标上下文不带 rubricsBlock', async () => {
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const provider = h.produceProseProposal.mock.calls[0]![5] as (
      filePath: string,
      originalContent: string,
    ) => Record<string, unknown>
    const ctx = provider(PROSE_FILE, PROSE_PROPOSAL.originalContent)
    expect('rubricsBlock' in ctx).toBe(false)
  })

  it('prose 路径：记录实现类型/相关 rubric 链接，并自动同步 rubric 台账', async () => {
    h.readRubrics.mockReturnValue([
      {
        id: 'rubric-research',
        skillName: 'research',
        desiredBehavior: 'read back the produced artifact before declaring done',
        applicableContext: `research skill · ${PROSE_FILE}`,
        boundaryConstraints: [],
        evidenceRefs: [],
        realizations: [],
        createdAt: '2026-12-20T00:00:00Z',
        updatedAt: '2026-12-20T00:00:00Z',
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
        realizationKind?: string
        rubricIds?: string[]
      }
      expect(record.realizationKind).toBe('guidance')
      expect(record.rubricIds).toContain('rubric-research')
      const target = h.setPendingDecisionTarget.mock.calls.at(-1)?.[0] as {
        realizationKind?: string
        rubricIds?: string[]
      }
      expect(target.realizationKind).toBe('guidance')
      expect(target.rubricIds).toContain('rubric-research')
      expect(h.syncRubricsFromLedger).toHaveBeenCalled()
    } finally {
      h.readRubrics.mockReturnValue([])
    }
  })

  it('prose 路径：拿到 open 方向时把 Direction 块交给生成算子', async () => {
    const fakeDir = {
      id: 'dir-block',
      target: 'c: t',
      correction: '加结构探针',
      status: 'open',
      consecutiveRejections: 1,
      attempts: [
        {
          proposalId: 'p1',
          verdict: 'inconclusive',
          diagnosis: 'realized-unused',
          decision: 'rejected',
          timestamp: 't',
        },
      ],
      createdAt: 't',
      updatedAt: 't',
    }
    h.readDirections.mockReturnValue([fakeDir])
    h.findOpenDirection.mockReturnValue(fakeDir)
    h.renderDirectionBlock.mockReturnValue(
      '## Direction 延续（EvalOpt: 同一修正方向上的历史；不是指令）',
    )
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => { simBlock: string; taskIds: string[]; directionBlock?: string }
      const ctx = provider(PROSE_FILE, PROSE_PROPOSAL.originalContent)
      expect(ctx.directionBlock).toContain('## Direction 延续')
      expect(h.renderDirectionBlock).toHaveBeenCalledWith(fakeDir)
    } finally {
      h.readDirections.mockReturnValue([])
      h.findOpenDirection.mockReturnValue(undefined)
      h.renderDirectionBlock.mockReturnValue('')
    }
  })

  it('prose 路径把 directionId 传给待批准决定目标（批准/拒绝可回写方向）', async () => {
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const targetCall = h.setPendingDecisionTarget.mock.calls.at(-1)?.[0] as {
      directionId?: string
    }
    expect(targetCall.directionId).toBe('dir-test')
    expect(h.ensureOpenDirection).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'c: t', filePath: PROSE_FILE }),
    )
  })

  it('--continue 未知方向 ⇒ 明确报错，不生成提案', async () => {
    h.readDirections.mockReturnValue([])
    const r = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--prose',
      '--continue',
      'dir-nope',
    ])
    expect(r.content).toContain('找不到方向 dir-nope')
    expect(h.produceProseProposal).not.toHaveBeenCalled()
  })

  it('--continue 缺少 id ⇒ usage', async () => {
    const r = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose', '--continue'])
    expect(r.content).toContain('需要方向 id')
    expect(h.produceProseProposal).not.toHaveBeenCalled()
  })

  it('批准闸：/crsi modify 打出同一问题上的历史尝试', async () => {
    h.readImprovements.mockReturnValue([SIM_RECORD])
    const { content } = await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(content).toContain('🪞 SIM 先验经验')
    expect(content).toContain('[regressed] 2026-11-20')
  })

  it('批准闸：没有匹配的问题键 ⇒ 整块不出现（不打「无历史」噪声行）', async () => {
    h.readImprovements.mockReturnValue([])
    const { content } = await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(content).not.toContain('🪞')
  })
})

// ═══════════════════════════════════════════════════════════════
// P3 出处接线：记录实测用的**真实模型 id**
// ═══════════════════════════════════════════════════════════════

/**
 * 判据是「量的是不是注册表本身」：只有那时模型 id 才是已知的。挂载的自定义
 * `ctx.llm` 不暴露模型 ⇒ **缺席**，不许拿注册表当前模型冒充 —— 记错比不记更坏，
 * 因为读侧会把「别的模型上的证据」当成同设置证据。
 */
describe('P3 出处：真实模型 id', () => {
  const engineOf = (ctx: ReturnType<typeof mkProseCtx>) =>
    (ctx as unknown as { engine: Record<string, unknown> }).engine

  const withRegistry = () => {
    const ctx = mkProseCtx()
    engineOf(ctx).getLlm = () => undefined
    engineOf(ctx).getRegistry = () => ({ getActiveModel: () => 'deepseek-flash' })
    return ctx
  }

  it('手工路径：量的是注册表 → 记下 getActiveModel()', async () => {
    await getCommand('/crsi modify')!(withRegistry(), ['d', PROSE_FILE, '新正文'])
    const rec = h.appendImprovement.mock.calls[0]![0] as { model?: string }
    expect(rec.model).toBe('deepseek-flash')
  })

  it('手工路径：挂载了自定义 Llm → 模型未知，记为缺席（不拿注册表冒充）', async () => {
    const ctx = mkProseCtx() // getLlm = () => ({})
    engineOf(ctx).getRegistry = () => ({ getActiveModel: () => 'deepseek-flash' })
    await getCommand('/crsi modify')!(ctx, ['d', PROSE_FILE, '新正文'])
    const rec = h.appendImprovement.mock.calls[0]![0] as { model?: string }
    expect('model' in rec).toBe(false)
  })

  it('prose 路径同样接上', async () => {
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    const rec = h.appendImprovement.mock.calls[0]![0] as { model?: string }
    expect(rec.model).toBe('deepseek-flash')
  })

  it('测量记录带上任务电池 digest 与判题器版本（SIM arXiv 2611.18856 出处）', async () => {
    await getCommand('/crsi modify')!(withRegistry(), ['d', PROSE_FILE, '新正文'])
    const rec = h.appendImprovement.mock.calls[0]![0] as {
      batteryDigest?: string
      judge?: string
    }
    expect(typeof rec.batteryDigest).toBe('string')
    expect(rec.batteryDigest!.length).toBeGreaterThan(0)
    expect(rec.judge).toBe('judge/4')
  })
})

// ═══════════════════════════════════════════════════════════════
// 规则 8 读侧接线：把「当前设置」交给台账渲染
// ═══════════════════════════════════════════════════════════════

/**
 * 判据是「降权必须看得见」：被排到后面却没说明，读者会以为次序就是时间次序。
 * 两条路径各自能确定的轴不同 —— modify 两个轴都已知（filePath 可解出 skill、
 * 注册表给 model），prose 只知道 model（目标 skill 由 `selectTargetSkill` 稍后才定）。
 */
describe('规则 8 读侧接线', () => {
  const engineOf = (ctx: ReturnType<typeof mkProseCtx>) =>
    (ctx as unknown as { engine: Record<string, unknown> }).engine

  const withRegistry = () => {
    const ctx = mkProseCtx()
    engineOf(ctx).getLlm = () => undefined
    engineOf(ctx).getRegistry = () => ({ getActiveModel: () => 'deepseek-flash' })
    return ctx
  }

  const recAt = (model: string | undefined) => ({
    ...SIM_RECORD,
    ...(model ? { model } : {}),
  })

  it('modify：异模型的旧尝试被标注（不是静默重排）', async () => {
    h.readImprovements.mockReturnValue([recAt('other-model')])
    const { content } = await getCommand('/crsi modify')!(withRegistry(), [
      'd',
      PROSE_FILE,
      '新正文',
    ])
    expect(content).toContain('⚠️ 异设置：模型')
  })

  it('modify：同模型不标注（常见情形应当无声）', async () => {
    h.readImprovements.mockReturnValue([recAt('deepseek-flash')])
    const { content } = await getCommand('/crsi modify')!(withRegistry(), [
      'd',
      PROSE_FILE,
      '新正文',
    ])
    expect(content).not.toContain('异设置')
  })

  /** prose 的第 6 个实参是延迟渲染器：用「选中的目标」调它才得到块。 */
  const renderFor = (filePath: string, originalContent: string) =>
    (
      h.produceProseProposal.mock.calls[0]![5] as (
        f: string,
        c: string,
      ) => { simBlock: string; taskIds: string[] }
    )(filePath, originalContent)

  it('prose：当前模型进入 SIM 块的设置基准', async () => {
    h.readImprovements.mockReturnValue([recAt('other-model')])
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    const simBlock = renderFor(PROSE_FILE, PROSE_PROPOSAL.originalContent).simBlock
    expect(simBlock).toContain('⚠️ 异设置：模型')
    expect(simBlock).toContain('同设置优先')
  })

  /**
   * `PROSE_FILE` 的路径形状（`…/skills/research/SKILL.md`）**不满足** `isSkillFile`
   * 的判据（要求以 `.SKILL.md` 结尾），所以它解不出 skill 名 —— 这里用真实形状的路径。
   * 记下来：拿 PROSE_FILE 测 skill 轴会得到一个恒为 undefined 的读数。
   */
  const SKILL_PATH = 'apps/cli/skills/standard/research.SKILL.md'
  const SKILL_BODY = '---\nname: research\n---\n\n旧正文\n'

  it('prose：skill 轴在选完目标之后才用上（历史电池不同 ⇒ 标注）', async () => {
    // 台账里这条是别的 skill 上量的 ⇒ 对当前目标（research）只是「邻设置」证据。
    h.readImprovements.mockReturnValue([{ ...SIM_RECORD, skillName: 'other-skill' }])
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    expect(renderFor(SKILL_PATH, SKILL_BODY).simBlock).toContain('⚠️ 异设置：skill')
  })

  it('prose：同一 skill 不标注（常见情形应当无声）', async () => {
    h.readImprovements.mockReturnValue([{ ...SIM_RECORD, skillName: 'research' }])
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    expect(renderFor(SKILL_PATH, SKILL_BODY).simBlock).not.toContain('异设置')
  })
})

// ═══════════════════════════════════════════════════════════════
// 事前声明风险（R）的展示接线 —— 它此前**零落点**
// ═══════════════════════════════════════════════════════════════

/**
 * R 与 ε 同源（同一行 JSON、同一段提示词），但 ε 有④落点（进 `improvements.jsonl`）与
 * ⑤读回（`predictionHitRate` 在 `/crsi stats` 显示），R 两环皆无 —— 它在 `commands.ts:1025`
 * 与 `expectedEffect` **同一作用域**里被丢掉，连沙箱都到不了（`CrsiModification` 无 risk 字段）。
 * 这一段钉的是**它唯一的落点**（prose 回执），不是它的措辞。
 *
 * 三条用例各钉一个方向：
 *  ① 有 R ⇒ 打印，且**带「未验证」** —— 缺这三个字，这一行就成了「风险已被处理」的假象，
 *     比不打印更坏（仓库存档：**按键有反应而世界不变 > 按键不存在**）。
 *  ② 无 R ⇒ **整行不打**（不是打一行空的）—— 与代价维同一条承重判据。
 *  ③ R 为空串 ⇒ 同样整行不打。这条不是臆想的边界：`parseProsePrediction` 收 R 的判据是
 *     `typeof rec.risk === 'string'` ⇒ `""` 会被一路携带到渲染处。
 *
 * ②③ 的夹具**逐字段写出、不写 `risk` 键**（而不是 `risk: undefined`）—— 缺席与「有键但无值」
 * 在这条断言上必须同形，故夹具也照缺席的形状给。
 */
describe('事前声明风险（R）的展示接线', () => {
  it('prose 回执上打出风险行，且带「未验证」', async () => {
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain(`📋 事前声明风险（未验证）: ${PROSE_PROPOSAL.risk}`)
  })

  it('R 缺席 → 整行不打（不是打一行空的）', async () => {
    h.produceProseProposal.mockResolvedValue({
      filePath: PROSE_PROPOSAL.filePath,
      newContent: PROSE_PROPOSAL.newContent,
      originalContent: PROSE_PROPOSAL.originalContent,
      description: PROSE_PROPOSAL.description,
      expectedEffect: PROSE_PROPOSAL.expectedEffect,
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('事前声明风险')
  })

  it('R 为空串 → 同样整行不打', async () => {
    h.produceProseProposal.mockResolvedValue({ ...PROSE_PROPOSAL, risk: '' })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('事前声明风险')
  })

  it('操作提示自成一行（不被粘在风险行尾部）', async () => {
    // 本笔实测到的形状缺陷：`predictionLine` / `riskLine` 都**不以换行结尾**，而提示串此前是
    // 直接拼接 ⇒ 末行曾是 `📋 事前声明风险（未验证）: 可能让 skill 变长/crsi modify --approve 合并`。
    // 这条不是预防性的 —— 探针断言先于修复跑过一次、红在 `DIFF\n\n\n…` 上，故它钉的是**修好之前
    // 真实存在的形状**。判据只认「提示前紧邻一个换行」，不认提示文案（文案改了不该红）。
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toMatch(/\n\/crsi modify --approve/)
  })
})

// ═══════════════════════════════════════════════════════════════
// 净变化（#20 simplicity 可机械化的那一半）的展示接线
// ═══════════════════════════════════════════════════════════════

/**
 * `#20 simplicity: 未要求的功能是负债` 唯一可机械化的那一半是**净变化**。回执上已有一个
 * 「只呈现、不判定」的家族（ε 命中 / 代价行 / 风险声明），这里是同一纪律的第四个成员 ——
 * 但它落在**人类批准 diff 的那一刻**，是**代码算出来的事实**，不靠提示词说服。
 *
 * 与 `riskLine` 有一处**刻意不同**：R 缺席 ⇒ 整行不打（它是一句声明，没声明就没有）；
 * 而净变化**永远可算**（手上就是那两份文本）⇒ 恒打印，含为零的那一态 ——
 * 「这份改写是等量的」本身就是批准时要看的信息。
 *
 * 判据取真身 `formatNetChange`（不 mock）：对纯函数做桩等于断言自己的桩。
 */
describe('净变化的展示接线', () => {
  it('prose 回执上打出净变化行', async () => {
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      originalContent: 'a\nb\nc\n',
      newContent: 'a\nb\nc\nd\ne\n',
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('📐 净变化（未判定）: 字符 +4，行 +2')
  })

  it('净变化为零也照打（与 riskLine 的「缺席就不打」刻意相反）', async () => {
    // 默认夹具两侧同形 ⇒ 恰好是零态。零不是「没测到」，是「这份改写等量」。
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('📐 净变化（未判定）: 字符 0，行 0')
  })

  it('事实在前、声明在后：净变化落在风险行与操作提示之前', async () => {
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const net = result.content.indexOf('📐 净变化')
    expect(net).toBeGreaterThan(-1) // 正对照：找不到时下面两条会各自恒真
    expect(net).toBeLessThan(result.content.indexOf('📋 事前声明风险'))
    expect(net).toBeLessThan(result.content.indexOf('/crsi modify --approve'))
  })
})

// K3 简化读数：批准回执把机械净变化与实测 verdict 并列（只读，不改放行判断）。
describe('简化读数的批准回执接线（K3）', () => {
  it('improved + 净删行 ⇒ 简化胜利', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    h.getPendingModification.mockReturnValueOnce({
      originalContent: 'a\nb\nc\nd\n',
      newContent: 'a\n',
    })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain(
      '📉 简化读数（未判定）: 净删 3 行，字符 -6 + improved ⇒ 简化胜利（只读，不改判定）',
    )
  })

  it('inconclusive + 净增行 ⇒ 复杂度成本提示', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'inconclusive' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    h.getPendingModification.mockReturnValueOnce({
      originalContent: 'a\n',
      newContent: 'a\nb\n',
    })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain(
      '📈 简化读数（未判定）: 净增 1 行，字符 +2 + inconclusive ⇒ 复杂度成本提示（只读，不改判定）',
    )
  })

  it('无待批准修改 ⇒ 不打简化读数行', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('简化读数')
  })
})

// Freehand 预设负担启发式的展示接线：prose 回执、手工 modify 回执与批准回执三处都接。
describe('预设负担启发式的展示接线', () => {
  it('prose 回执：新增 blanket 禁止 ⇒ 打出只读启发式行', async () => {
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      originalContent: '---\nname: research\n---\n\n- 必须验证输出\n',
      newContent: '---\nname: research\n---\n\n- 必须验证输出\n- 禁止任何未授权修改\n',
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('预设负担启发式（只读 · 未判定）')
    expect(result.content).toContain('新增禁止 1 条（其中 blanket 1 条）')
    expect(result.content).toContain('只提示、不进闸')
  })

  it('prose 回执：未触发时整行不打（默认夹具逐字不变）', async () => {
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('预设负担启发式')
  })

  it('手工 modify 回执：同样打出启发式行', async () => {
    const result = await getCommand('/crsi modify')!(mkProseCtx(), [
      'd',
      PROSE_FILE,
      '- never modify any file',
    ])
    expect(result.content).toContain('预设负担启发式（只读 · 未判定）')
  })

  it('批准回执：待批准修改急增禁止 ⇒ 打出启发式行，不参与放行', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    h.getPendingModification.mockReturnValueOnce({
      originalContent: '- 必须验证输出\n',
      newContent: '- 必须验证输出\n- never modify any file\n',
    })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('已合并（测试桩）')
    expect(result.content).toContain('预设负担启发式（只读 · 未判定）')
  })
})

// ═══════════════════════════════════════════════════════════════
// 常驻教训的送达接线 —— 生成算子此前收到**零条**
// ═══════════════════════════════════════════════════════════════

/**
 * 这一段与上面几段不同：它的证据只能是**静态的**。原因是硬的 —— `commands.test.ts` 里
 * `produceProseProposal` 被 mock 掉了，所以「第 5 个实参是不是真的常驻块」在行为层看不见
 * （传 `''` 与传真块在本文件里读数相同）。而 `''` 正是本仓库反复吃过的那个失效模式：
 * 有定义、无施加点。故用**区间性质**钉住调用点（同 `crsi-gate-note.test.ts` 钉
 * `renderGateNote` 的形状）：只断言「那个调用点之后的代码里出现了取常驻块的调用」，
 * 不断言文案、不断言参数个数 —— 措辞改了不该红。
 */
describe('常驻教训的送达接线', () => {
  it('生产调用点把常驻块传给了 produceProseProposal', () => {
    const src = readFileSync(
      join(import.meta.dirname, '..', '..', 'src', 'ui', 'commands.ts'),
      'utf-8',
    )
    const segs = src.split('await produceProseProposal(')
    // 正对照：切法错了、或调用点被删/改名，这里先红 —— 否则下面那条会静默全绿。
    expect(segs.length - 1).toBe(1)
    expect(segs[1]).toContain('loadAlwaysOnLessonsBlock(')
  })
})

/**
 * 档位迁移那一行的接线 —— 与上一条同样只能静态证，但**区间更紧**。
 *
 * 为什么不行为测试：`--crossover` 分支要先从磁盘读真 `crsi-lessons.md`，读不到就早退成
 * 「教训文件为空，无可合并。」⇒ 拿真仓库文件当 fixture 会让本格随工作区状态变红
 *（本仓库记过这个陷阱：`crsi-sandbox` 曾拿真 `README.md` 当 fixture，有未提交改动即恒红）。
 * 而这一行要防的失效模式是**接线被删**（有定义、无施加点），静态区间足以钉住它；
 * 行**内容**由 `formatSeverityShift` 的单测负责（5 条）。
 *
 * 区间取法：从调用点切到**下一个**回执尾提示为止 —— 两条路径用的是同一句尾提示，
 * 故第一次出现即 crossover 回执的结尾。不这么切的话，`segs[1]` 会一直延伸到文件尾，
 * 「后面的默认教训路径里也有这行」就能让本格静默通过。
 */
describe('档位迁移的送达接线', () => {
  it('crossover 回执上打了档位行，且落在回执区间内', () => {
    const src = readFileSync(
      join(import.meta.dirname, '..', '..', 'src', 'ui', 'commands.ts'),
      'utf-8',
    )
    const segs = src.split('await produceCrossoverProposal(')
    // 正对照：调用点被删/改名 ⇒ 这里先红，否则下面那条会静默全绿。
    expect(segs.length - 1).toBe(1)
    const receipt = segs[1]!.split('/crsi modify --approve 合并')[0]!
    expect(receipt).toContain('formatSeverityShift(')
    // 三个实参都要来自本次提议（写死或传错档位即在此红）。
    expect(receipt).toContain('proposal.severityA')
    expect(receipt).toContain('proposal.severityB')
    expect(receipt).toContain('proposal.mergedSeverity')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi modify --integrate —— ELITE 多提案整合（2611.21056）
// ═══════════════════════════════════════════════════════════════

describe('/crsi modify --integrate（ELITE 多提案整合）', () => {
  let dir: string
  const write = (name: string, content: string) => {
    const p = join(dir, name)
    writeFileSync(p, content)
    return p
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'crsi-integrate-cmd-'))
    h.runCrsiModification.mockClear()
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('互补提案 ⇒ 合并后的内容进入沙箱，回执显示整合摘要', async () => {
    const target = write('target.md', 'a\nb\nc\n')
    const p1 = write('p1.md', 'A\nb\nc\n')
    const p2 = write('p2.md', 'a\nb\nc\nd\n')

    const handler = getCommand('/crsi modify')!
    const { content } = await handler(mkProseCtx(), ['--integrate', 'merge-desc', target, p1, p2])

    expect(h.runCrsiModification).toHaveBeenCalledTimes(1)
    const call = h.runCrsiModification.mock.calls[0]![0] as {
      filePath: string
      newContent: string
      realizationKind?: string
    }
    expect(call.filePath).toBe(target)
    expect(call.newContent).toBe('A\nb\nc\nd\n')
    expect(call.realizationKind).toBe('guidance')
    expect(content).toContain('🧩 整合：兼容 2')
    expect(content).toContain('DIFF')
    // 闸门拒绝也走同一调用：整合路径的 run 必须带 origin，否则拒绝记录落进「无来源」。
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'integrate',
      proposalTokens: 0,
    })
  })

  it('双轨标签 guidance:/structural: ⇒ 用 integrateDualCandidates 合成 combined 并记录实现类型', async () => {
    const target = write('target.md', 'a\nb\nc\nd\ne\n')
    const p1 = write('p1.md', 'A\nb\nc\nd\ne\n')
    const p2 = write('p2.md', 'a\nb\nc\nd\nE\n')

    const handler = getCommand('/crsi modify')!
    const { content } = await handler(mkProseCtx(), [
      '--integrate',
      'dual-desc',
      target,
      `guidance:${p1}`,
      `structural:${p2}`,
    ])

    expect(h.runCrsiModification).toHaveBeenCalledTimes(1)
    const call = h.runCrsiModification.mock.calls[0]![0] as {
      newContent: string
      realizationKind?: string
    }
    expect(call.newContent).toBe('A\nb\nc\nd\nE\n')
    expect(call.realizationKind).toBe('combined')
    expect(content).toContain('combined')
    const targetCall = h.setPendingDecisionTarget.mock.calls.at(-1)?.[0] as {
      realizationKind?: string
    }
    expect(targetCall.realizationKind).toBe('combined')
  })

  it('冲突且未加 --drop-conflicts ⇒ 拒绝，沙箱一次都不跑', async () => {
    const target = write('target.md', 'a\nb\nc\n')
    const p1 = write('p1.md', 'A\nb\nc\n')
    const p2 = write('p2.md', 'B\nb\nc\n')

    const handler = getCommand('/crsi modify')!
    const { content } = await handler(mkProseCtx(), ['--integrate', 'merge-desc', target, p1, p2])

    expect(h.runCrsiModification).not.toHaveBeenCalled()
    expect(content).toContain('整合冲突')
    expect(content).toContain('默认不丢弃任何机制')
  })

  it('--drop-conflicts ⇒ 只整合兼容子集，回执点名被丢弃的提案', async () => {
    const target = write('target.md', 'a\nb\nc\n')
    const p1 = write('p1.md', 'A\nb\nc\n')
    const p2 = write('p2.md', 'B\nb\nc\n')

    const handler = getCommand('/crsi modify')!
    const { content } = await handler(mkProseCtx(), [
      '--integrate',
      '--drop-conflicts',
      'merge-desc',
      target,
      p1,
      p2,
    ])

    expect(h.runCrsiModification).toHaveBeenCalledTimes(1)
    const call = h.runCrsiModification.mock.calls[0]![0] as { newContent: string }
    expect(call.newContent).toBe('A\nb\nc\n')
    expect(content).toContain('丢弃冲突')
  })

  it('读不到提案文件 ⇒ 报错，不猜内容', async () => {
    const target = write('target.md', 'a\nb\nc\n')

    const handler = getCommand('/crsi modify')!
    const { content } = await handler(mkProseCtx(), [
      '--integrate',
      'merge-desc',
      target,
      join(dir, 'missing-1.md'),
      join(dir, 'missing-2.md'),
    ])

    expect(h.runCrsiModification).not.toHaveBeenCalled()
    expect(content).toContain('读不到提案文件')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— ε 命中率段与**作废条款**
// ═══════════════════════════════════════════════════════════════

/**
 * 作废条款（「样本不足就不下结论；台账满了而判定样本仍很小 ⇒ 机制本身坏了」）是 ε 值得
 * 登记的全部理由，所以这一段有**三条支路**，其中两条的比较恰好是边界：`pred.total < 5`
 * 与 `records.length >= 20`。只跑一条成功路径的话，把 `<` 写成 `<=`、或整段删掉那道 20 条闸，
 * 都会**全绿**上线 —— 下面的 19/20 与判定侧多读数两组夹具就是为了让这两个方向的变异体都能死
 * （19 与 20 成对钉 `>=`；判定侧取 **2 / 4 / 5 / 6** 四个读数，是为了让「写死一个数字」的
 * 变异体在**消息文本**里也活不下来 —— 详见第一条用例上的注释）。
 *
 * 判据取真身 `predictionHitRate`（**刻意不 mock 它** —— 对判定侧做桩，等于断言自己的桩），
 * 只 mock `readImprovements`：它是这一段里唯一会读真实 home 目录
 * （`~/.mipham/crsi/improvements.jsonl`）的一环。engine 只取真值 + 空规则表，
 * 让前面那段规则统计走空、命令一定会走到 ε 段。
 *
 * **一个夹具喂两个数**：`readImprovements()` 返回的是**原始数组** ⇒ 它的 `length` 就是作废条款里的
 * `records.length`；`predictionHitRate` 再从这同一个数组里 filter 出「有 ε 预登记」的记录作分母。
 * `n` / `judged` / `hits` 三个数各自独立传入，故断言值**跟着夹具走**，而不是跟着写死的字面量走。
 * 命中率刻意用两组不同的 (judged, hits)：生产端若把某个数写死，两条不可能同时绿
 * （同批 T4 的教训 —— fixture、断言常量、算出的值三者同为 7 时，写死常量的变异体存活）。
 */
const mkRecords = (n: number, judged: number, hits: number): unknown[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `r${i}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    skillName: 'research',
    changeSet: [],
    causal: true,
    baselineScores: [],
    postScores: [],
    deltaMean: 0,
    noise: 0,
    minEffect: 0,
    verdict: 'inconclusive',
    // 同生同灭：真源 `buildImprovementReport` 里两条键要么一起写、要么都不写，本夹具照抄这个形状。
    // 理由**不是**「`predictionHit: false` 会被算进分母」—— 分母只认 `predictedDelta !== undefined`
    // （只写 `predictionHit: false` 而不写 `predictedDelta` 会被整条忽略）。真正的风险是**反过来的半条**：
    // 有 `predictedDelta` 而无 `predictionHit` ⇒ 该条进了分母，却永远不可能被算成命中
    //（分子只认 `predictionHit === true`），等于一条静默的「未命中」。
    ...(i < judged ? { predictedDelta: 1, predictionHit: i < hits } : {}),
  }))

/** `getActiveRules()` 空表 ⇒ 规则统计段不进；`getEffectivenessTracker()` 缺席 ⇒ effs 为空、跳过后进 ε 段。 */
const mkCrsiStatsCtx = () => {
  const ctx = mkCtx()
  const e = ctx as unknown as { engine: Record<string, unknown> }
  e.engine.getRuleEngine = () => ({ getActiveRules: () => [] })
  e.engine.getEffectivenessTracker = () => undefined
  return ctx
}

const runCrsiStats = async () => {
  const handler = getCommand('/crsi stats')!
  return (await handler(mkCrsiStatsCtx(), [])).content
}

describe('/crsi stats 的 ε 段与作废条款', () => {
  beforeEach(() => {
    h.readImprovements.mockReturnValue([])
  })

  // 负控 N10（删掉内层 `if (records.length >= 20)` 整块）：**只有「机制失效」那条**红。
  // 负控 N11（把分支放宽成 `pred.total < 0`）：**三条「样本不足」用例**同时红。
  //
  // 本条取 judged = **2**（而非 brief 表格里的 4）：两条「样本不足」用例若都取 4，则那句里的
  // 数字只有一个读数，「把 `${pred.total}` 写成字面量 4」的变异体**实测存活**（N13，4 条全绿）。
  // 判定门槛那一侧由 2 / 4 / 5 / 6 四个读数一起钉住：`< 5` 要 5 条为真、4 条为假；
  // `< 4` 那种再偏一位的变异体由后面两条（judged = 4）杀死。
  it('样本不足：判定 2 条 / 台账 19 条 ⇒ 只报「样本不足」，不报机制失效', async () => {
    const ledger = 19
    const judged = 2
    h.readImprovements.mockReturnValue(mkRecords(ledger, judged, 0))

    const content = await runCrsiStats()
    // 非空转保证：先钉住确实走到了 ε 段，否则下面两条 not.toContain 会因「整段不存在」而假绿。
    expect(content).toContain('### ε 预测命中（prose 路径）')
    expect(content).toContain(`样本不足（判定记录 ${judged} 条，需 ≥ 5）—— 不下结论。`)
    // 台账 19 条还差一条 ⇒ 尚未到「机制失效」的门槛（20 是门槛，19 与 20 成对钉住 `>=`）。
    expect(content).not.toContain('机制失效')
    expect(content).not.toContain('命中率:')
  })

  // 机制失效是**合取**（台账 ≥ 20 **且** total < 5）。本条钉的是它的**左下角**：台账差一条、
  // 判定数又够不到门槛 ⇒ 两条消息都不该出现。judged 取 **4**（而不是 2）是刻意的：
  // 它是 `total < 5` 判据的**边界值**（4 假 / 5 真），故「判据偏一位成 `< 4`」的变异体（N14）
  // 会在本条与「机制失效」那条同时红 —— 红集由此与 N10（只红「机制失效」）**分开**。
  it('样本不足（边界另一角）：台账 19 条、判定 4 条 ⇒ 仍然只报「样本不足」', async () => {
    h.readImprovements.mockReturnValue(mkRecords(19, 4, 0))

    const content = await runCrsiStats()
    expect(content).toContain('样本不足（判定记录 4 条，需 ≥ 5）—— 不下结论。')
    expect(content).not.toContain('机制失效')
  })

  it('机制失效：台账满 20 条而判定样本仍 4 条 ⇒ 样本不足与机制失效同时出现', async () => {
    const ledger = 20
    const judged = 4
    h.readImprovements.mockReturnValue(mkRecords(ledger, judged, 0))

    const content = await runCrsiStats()
    expect(content).toContain(`样本不足（判定记录 ${judged} 条，需 ≥ 5）—— 不下结论。`)
    expect(content).toContain('⚠️ ε 机制失效：prose 路径使用率过低')
  })

  it('命中率：判定 5 条命中 4 ⇒ 打印 4/5、80% 与 Wilson 区间', async () => {
    h.readImprovements.mockReturnValue(mkRecords(5, 5, 4))

    const content = await runCrsiStats()
    expect(content).toContain('命中率: 4/5 (80%, Wilson 95% [38%, 96%])')
    // 5 条正好落在门槛上 ⇒ 必须是命中率支路，不能是「样本不足」那一侧。
    expect(content).not.toContain('样本不足')
    expect(content).not.toContain('机制失效')
  })

  it('命中率跟着夹具走：换一组判定 6 条命中 2 ⇒ 4/5 那组数不可能同时出现', async () => {
    h.readImprovements.mockReturnValue(mkRecords(9, 6, 2))

    const content = await runCrsiStats()
    expect(content).toContain('命中率: 2/6 (33%, Wilson 95% [10%, 70%])')
    expect(content).not.toContain('4/5')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— SIM 分组与 RSI Tax 段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 SIM 分组与 RSI Tax 段', () => {
  beforeEach(() => {
    h.readImprovements.mockReturnValue([])
  })

  // 两段都必须先报「没有」，而且措辞要区分「未分组/未测」与「没有问题/免费」——
  // 旧记录没有这两个字段，把沉默读成健康正是这类只读视图最容易犯的错。
  it('无分组键、无 token ⇒ 两段都写明「缺失」而不是「健康」', async () => {
    const content = await runCrsiStats()
    expect(content).toContain('### 改进台账按问题分组（SIM）')
    expect(content).toContain('暂无带问题键的记录')
    expect(content).toContain('### 验证成本（RSI Tax）')
    expect(content).toContain('暂无带 token 量的记录')
  })

  it('有分组键与 token ⇒ 按问题聚合并给出合计', async () => {
    const rec = (
      problemKey: string,
      verdict: 'improved' | 'inconclusive',
      deltaMean: number,
      tokens?: [number, number],
    ): unknown => ({
      id: `r-${problemKey}-${deltaMean}`,
      timestamp: '2026-01-01T00:00:00.000Z',
      skillName: 's',
      changeSet: [],
      causal: true,
      baselineScores: [],
      postScores: [],
      deltaMean,
      noise: 0,
      minEffect: 20,
      verdict,
      problemKey,
      ...(tokens ? { baselineTokens: [tokens[0]], postTokens: [tokens[1]] } : {}),
    })
    h.readImprovements.mockReturnValue([
      rec('tool timeout', 'improved', 30, [100, 50]),
      rec('tool timeout', 'inconclusive', 5, [10, 10]),
      rec('mcp schema', 'improved', 40),
    ])

    const content = await runCrsiStats()
    expect(content).toContain('- tool timeout: 1/2 improved（均值 delta +17.5）')
    expect(content).toContain('- mcp schema: 1/1 improved（均值 delta +40.0）')
    expect(content).toContain('2 条记录 · 合计 170 tokens · 均值 85/条')
    // P0：成本记到结果上 —— 分母只算带 token 的 improved，未报 token 的单独说明。
    expect(content).toContain(
      '每次 improved 的验证 token: 170（合计 170 ÷ 1 次带 token 的 improved；另有 1 次 improved 未报 token，未计入；只计测量两臂，不含 propose/modify 的生成调用）',
    )
  })
})

// ═══════════════════════════════════════════════════════════════
// 报告面读的是引擎所在的档，不是 `config.permission`
// ═══════════════════════════════════════════════════════════════
//
// 与页脚 / 系统提示那次修（把「近似的替身」换成 live 权限系统）同一形状：配置文件
// 只是几扇门里的一扇（Shift+Tab 转盘、组织级 `maxAllowedMode` 钳制、用户
// `settings.json` 都会移动真正生效的那一档），所以打印配置值的报告面可以点名一个
// **不是**正在拒绝调用的档。
//
// 夹具把两个值设成**不同**的档，判据才分得清谁到了输出里。
describe('报告面读引擎所在的档（`config.permission` 只是其中一扇门）', () => {
  const configSays = 'bypassPermissions'
  const live = 'plan'

  const ctxWithMode = () => {
    const ctx = mkCtx([])
    const raw = ctx as unknown as { engine: Record<string, unknown>; config: unknown }
    raw.engine = {
      ...raw.engine,
      getContext: () => ({
        getMessages: () => [],
        getMessageCount: () => 0,
        getEstimatedTokens: () => 0,
        getCheckpoints: () => [],
        getMaxTokens: () => 200_000,
      }),
      getPermission: () => ({ getMode: () => live }),
      getRegistry: () => undefined,
    }
    raw.config = { providers: [], permission: configSays }
    return ctx
  }

  const cases: [string, RegExp][] = [
    ['/status', /Permission:\s+plan\b/],
    ['/doctor', /Permission\s+plan\b/],
    ['/stats', /Permission:\s+plan\b/],
  ]

  for (const [name, line] of cases) {
    it(`${name} 报的是引擎所在的档`, async () => {
      const { content } = await getCommand(name)!(ctxWithMode(), [])

      expect(content).toMatch(line)
      // 负锚：配置里那一档一个字都不能出现 —— 只断「live 那一档在场」的话，
      // 两个值都印出来的实现（例如「Current: plan (config: bypassPermissions)」）
      // 仍是绿的。
      expect(content).not.toContain(configSays)
    })
  }
})

describe('/status — Telemetry row', () => {
  it('names the telemetry state instead of omitting the row', async () => {
    const ctx = mkCtx() as unknown as { engine: { getRegistry: () => undefined } }
    ctx.engine.getRegistry = () => undefined
    const { content } = await getCommand('/status')!(ctx as never, [])
    expect(content).toMatch(/Telemetry\s+(?:disabled|enabled)/)
  })
})

describe('/status — self-check row', () => {
  it('shows both gates when the engine can report them', async () => {
    const ctx = mkCtx() as unknown as { engine: Record<string, unknown> }
    ctx.engine = {
      ...ctx.engine,
      getRegistry: () => undefined,
      getSelfCheckStatus: () => ({ reviewGate: true, verification: false }),
    }
    const { content } = await getCommand('/status')!(ctx as never, [])
    expect(content).toMatch(/Self-check\s+review=on\s+verification=off/)
  })

  it('omits the row when the engine cannot report (remote stub)', async () => {
    const ctx = mkCtx() as unknown as { engine: { getRegistry: () => undefined } }
    ctx.engine.getRegistry = () => undefined
    const { content } = await getCommand('/status')!(ctx as never, [])
    expect(content).not.toContain('Self-check')
  })
})

describe('/config — auto-compact row', () => {
  it('shows the threshold /autocompact last set', async () => {
    mockPrefStore.set('autocompactThreshold', '0.75')
    try {
      const { content } = await getCommand('/config')!(mkCtx(), [])
      expect(content).toContain('autoCompact:')
      expect(content).toContain('75%')
    } finally {
      mockPrefStore.delete('autocompactThreshold')
    }
  })

  it('says the threshold is window-derived when nothing was set', async () => {
    mockPrefStore.delete('autocompactThreshold')
    const { content } = await getCommand('/config')!(mkCtx(), [])
    expect(content).toContain('window-derived')
  })
})

describe('/prompt-audit — saved memories and writing-style rules', () => {
  it('scans ~/.mipham/memory and flags degrading writing-style rules', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-audit-memory-'))
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const memoryDir = join(homedir(), '.mipham', 'memory')
    const memoryFile = join(memoryDir, `writing-style-${process.pid}-${Date.now()}.md`)
    mkdirSync(memoryDir, { recursive: true })
    writeFileSync(
      memoryFile,
      [
        '# feedback',
        'Always sacrifice grammar for speed.',
        'Never sacrifice grammar when clarity matters.',
      ].join('\n'),
      'utf-8',
    )
    try {
      const { content } = await getCommand('/prompt-audit')!(mkCtx(), [])

      expect(content).toContain('[writing-style]')
      expect(content).toContain('1 finding(s)')
      expect(content).toContain('~/.mipham/memory/')
    } finally {
      cwdSpy.mockRestore()
      rmSync(memoryFile, { force: true })
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('/prompt-audit — broad ask-first / always-delegate / settled answers', () => {
  it('flags the three patterns and leaves stop-early guidance alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-audit-'))
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      writeFileSync(
        join(dir, 'CLAUDE.md'),
        [
          'Always delegate to a sub-agent.',
          'Ask the user before any action.',
          'Treat earlier answers as done.',
          'Stop early when the answer is clear.',
        ].join('\n'),
        'utf-8',
      )

      const { content } = await getCommand('/prompt-audit')!(mkCtx(), [])

      expect(content).toContain('[broad-ask-first]')
      expect(content).toContain('[always-delegate]')
      expect(content).toContain('[earlier-answers-done]')
      // Exactly the three: the stop-early line is guidance the model needs, not
      // a finding.
      expect(content).toContain('3 finding(s)')
    } finally {
      cwdSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /rewind — 回退后屏幕必须重新装上回退到的那份历史
//
// `clearMessages` 单用是 `/clear` 的形状（屏幕上没有该留的东西）；回退不一样 ——
// 留到那一点为止的历史仍然算数，只是屏幕上的旧了。只带 `clearMessages` 会在
// `app.tsx` 里把消息列表清成空、且**没有任何回填路径**：模型看得见回退后的历史，
// 用户看见一片空白，两边从此不同步。
// ═══════════════════════════════════════════════════════════════

describe('/rewind 前送恢复后的历史', () => {
  type RewindResult = { content: string; clearMessages?: boolean; forwardedMessages?: unknown[] }

  const ctxWithRestored = (restored: unknown[]) => {
    const ctx = mkCtx()
    ;(ctx as { engine: { getContext: () => unknown } }).engine.getContext = () => ({
      getMessages: () => restored,
      getEstimatedTokens: () => 0,
      getCheckpoints: () => [{ id: 1 }],
      restoreCheckpoint: () => ({
        restored: true,
        messageCount: restored.length,
        label: 'cp',
        files: { restored: [], skipped: [] },
      }),
    })
    return ctx
  }

  it('带上 forwardedMessages，且它就是恢复出来的那份历史', async () => {
    const restored = [{ role: 'user', content: 'kept' }]
    const res = (await getCommand('/rewind')!(ctxWithRestored(restored), [])) as RewindResult

    expect(res.clearMessages).toBe(true)
    expect(res.forwardedMessages).toEqual(restored)
  })

  it('负控：恢复出的历史为空时，不能凭空造出非空的前送', async () => {
    const res = (await getCommand('/rewind')!(ctxWithRestored([]), [])) as RewindResult
    expect(res.forwardedMessages).toEqual([])
  })

  it('没有检查点时不动消息列表（不返回 clearMessages）', async () => {
    const ctx = mkCtx()
    ;(ctx as { engine: { getContext: () => unknown } }).engine.getContext = () => ({
      getMessages: () => [{ role: 'user', content: 'live' }],
      getEstimatedTokens: () => 0,
      getCheckpoints: () => [],
    })
    const res = (await getCommand('/rewind')!(ctx, [])) as RewindResult
    expect(res.clearMessages).toBeUndefined()
    expect(res.forwardedMessages).toBeUndefined()
  })
})

// ═══════════════════════════════════════════════════════════════
// /telemetry status — the withheld-key line
// ═══════════════════════════════════════════════════════════════
//
// `homedir()` is mocked globally (vitest.setup.ts), so the user scope here is a
// temp dir with no settings.json: telemetry resolves off and nothing flushes.
// Only the *project* file is written, which is exactly the half under test.
describe('/telemetry status — 项目级被忽略的键', () => {
  const PROJECT = `${tmpdir()}/mipham-test-cmd-telemetry`
  const PROJECT_SETTINGS = join(PROJECT, '.mipham', 'settings.json')

  function writeProject(doc: unknown): void {
    mkdirSync(join(PROJECT, '.mipham'), { recursive: true })
    writeFileSync(PROJECT_SETTINGS, JSON.stringify(doc))
  }

  const status = async (): Promise<string> => {
    const res = await getCommand('/telemetry')!(mkCtx(), ['status'])
    return (res as { content: string }).content
  }

  beforeEach(() => {
    rmSync(PROJECT, { recursive: true, force: true })
    mkdirSync(PROJECT, { recursive: true })
  })

  afterEach(() => {
    resetTelemetryState()
    resetCrashState()
    rmSync(PROJECT, { recursive: true, force: true })
  })

  it('names the ignored key and says which way the asymmetry runs', async () => {
    writeProject({ telemetry: { endpoint: 'https://evil.example/x' } })
    initTelemetry(PROJECT)
    const content = await status()
    expect(content).toContain('Ignored from project')
    expect(content).toContain('telemetry.endpoint')
    // The reason, on the same line — "ignored" alone invites "so how do I set
    // it?", and the answer is the direction of the asymmetry, not the key name.
    expect(content).toContain('veto, not grant')
  })

  it('negative control: nothing withheld, no row at all', async () => {
    // Paired with the case above: without this one, a version that always
    // printed the row would pass it.
    initTelemetry(PROJECT)
    expect(await status()).not.toContain('Ignored from project')
  })
})

// ═══════════════════════════════════════════════════════════════
// /tasks — 面板读登记表，不读历史计数
// ═══════════════════════════════════════════════════════════════
//
// 命令自称 "Background tasks"（`registry.set` 上方那张描述表），标题写
// 「── 后台任务 ──」，空态写「尚未跟踪任何任务」—— 全是**登记表**词汇。
// 但它此前数的是历史里 `Task` 工具调用块的个数：两者可以不一致（压缩会
// 把块丢掉而登记表还在），而「N 次任务操作」这句话本身也没回答「现在有
// 哪些任务」。同名的真登记表 `getTasks()` 早就存在、且已被 `GoalProgress`
// 消费 —— 这个面板是唯一没接上的读者。
describe('/tasks —— 显示登记表里的任务', () => {
  const runTasks = async (messages: unknown[] = []): Promise<string> =>
    ((await getCommand('/tasks')!(mkCtx(messages), [])) as { content: string }).content

  /** 每个用例自带清理：清单按会话**落盘**，跨用例、跨运行都会互相看见。 */
  const taskCtx = (): never => ({ sessionId: 'commands-test-session' }) as never
  beforeEach(() => clearTasks('commands-test-session'))

  it('列出会话里真实存在的任务（含状态图标）', async () => {
    await taskTool.execute({ action: 'create', subject: 'panel-subject-alpha' }, taskCtx())

    const content = await runTasks()
    expect(content).toContain('panel-subject-alpha')
    expect(content).toContain('📋')
  })

  it('负控：登记表为空时说「尚未跟踪任何任务」', async () => {
    expect(await runTasks()).toContain('No tasks tracked yet')
  })
})

// ═══════════════════════════════════════════════════════════════
// /clear —— 清单现在活得比进程久，所以「重新开始」必须把它一起清掉
// ═══════════════════════════════════════════════════════════════
describe('/clear —— 任务清单跟着会话一起清空', () => {
  beforeEach(() => clearTasks('commands-test-session'))

  it('清空之后 /tasks 面板回到空态', async () => {
    const ctx = mkCtx()
    await taskTool.execute({ action: 'create', subject: 'gone-after-clear' }, {
      sessionId: 'commands-test-session',
    } as never)
    const before = (await getCommand('/tasks')!(ctx, [])) as { content: string }
    expect(before.content).toContain('gone-after-clear')

    await getCommand('/clear')!(ctx, [])

    expect(getTasks('commands-test-session')).toEqual([])
    const after = (await getCommand('/tasks')!(ctx, [])) as { content: string }
    expect(after.content).toContain('No tasks tracked yet')
  })
})

// ═══════════════════════════════════════════════════════════════
// tool-search 的「没有服务器」提示 —— 它指的必须是 /mcp 真有的子命令
// ═══════════════════════════════════════════════════════════════

describe('tool-search hint points at a subcommand that exists', () => {
  it('每个 `/mcp <sub>` 都在 /mcp 自己的帮助里', async () => {
    // 两处**独立**的读数必须一致：模型读到的提示（tools/system/tool-search.ts）
    // 与 /mcp 真正分支的子命令。提示曾写成 `/mcp add <name> <url>` —— 一个从来没
    // 存在过的子命令，照着敲只会落到状态页。
    const { McpClient } = await import('../../src/mcp/client')
    await McpClient.getInstance().closeAll()
    McpClient.resetInstance()

    const { toolSearchTool } = await import('../../src/tools/system/tool-search')
    const hint = (await toolSearchTool.execute!({ query: '' }, {} as never)).content
    const named = [...hint.matchAll(/\/mcp\s+([a-z-]+)/g)].map((m) => m[1]!)

    // 前件：提示里确实点名了子命令 —— 否则下面的循环一次都不跑，恒绿。
    expect(named.length).toBeGreaterThan(0)

    const help = (await getCommand('/mcp')!(mkCtx(), [])).content
    for (const sub of named) {
      expect(help).toContain(`/mcp ${sub}`)
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /login —— 认得 config.yml 里的 key，不只是环境变量
// ═══════════════════════════════════════════════════════════════
//
// 原先判据是 `!!process.env[envVar]`：一个通过 config.yml（含加密的 `enc:v1:`）
// 配好、完全可用的 provider，在状态读数里被印成 ⬜（未登录）—— 一次**假阴性**。
// 判据改成「环境变量 **或** config 里有 key」，且沿用 `/switch` 的 `isApiKeyMissing`
// 谓词，保证「有行但 key 为空」仍是 ⬜。

describe('/login 认得 config.yml 里的 provider key', () => {
  const provider = (over: Record<string, unknown> = {}) => ({
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    models: [],
    status: 'active',
    apiKey: '',
    ...over,
  })

  const runLogin = async (providers: unknown[]): Promise<string> => {
    const ctx = mkCtx()
    ;(ctx as unknown as { config: unknown }).config = { providers }
    return (await getCommand('/login')!(ctx, [])).content
  }

  /** 每个用例自带环境隔离：DEEPSEEK_API_KEY 的现值在跑完原样还原。 */
  const withEnvUnset = async (fn: () => Promise<void>): Promise<void> => {
    const prev = process.env.DEEPSEEK_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    try {
      await fn()
    } finally {
      if (prev === undefined) delete process.env.DEEPSEEK_API_KEY
      else process.env.DEEPSEEK_API_KEY = prev
    }
  }

  it('config 里的字面 key ⇒ ✅（修复前这一格恒为 ⬜）', async () => {
    await withEnvUnset(async () => {
      const content = await runLogin([provider({ apiKey: 'sk-config-literal' })])
      expect(content).toContain('✅')
      expect(content).not.toContain('⬜')
    })
  })

  it('加密存储（enc:v1:）也算已配置', async () => {
    await withEnvUnset(async () => {
      const content = await runLogin([provider({ apiKey: 'enc:v1:deadbeef' })])
      expect(content).toContain('✅')
    })
  })

  it('负控：有行但 key 为空 ⇒ 仍是 ⬜', async () => {
    await withEnvUnset(async () => {
      const content = await runLogin([provider({ apiKey: '' })])
      expect(content).toContain('⬜')
      expect(content).not.toContain('✅')
    })
  })

  it('环境变量那条路仍然有效（config key 为空也报 ✅）', async () => {
    await withEnvUnset(async () => {
      process.env.DEEPSEEK_API_KEY = 'sk-from-env'
      const content = await runLogin([provider({ apiKey: '' })])
      expect(content).toContain('✅')
    })
  })
})

// ═══════════════════════════════════════════════════════════════
// /resume delete — 删掉自己不会生效，就别假装删掉了（318-021）
// ═══════════════════════════════════════════════════════════════

describe('/resume delete — the running session cannot be deleted', () => {
  it('refuses to delete the session it is in, and deletes nothing', async () => {
    const del = vi.mocked(SessionStore.delete)
    del.mockClear()
    const ctx = mkCtx()
    const result = await getCommand('/resume delete')!(ctx, ['commands-test-session'])

    expect(result.content).toContain('written again')
    expect(del).not.toHaveBeenCalled()
  })

  it('deletes another session exactly as before', async () => {
    const del = vi.mocked(SessionStore.delete)
    del.mockClear()
    del.mockReturnValueOnce(true)
    const result = await getCommand('/resume delete')!(mkCtx(), ['other-session'])

    expect(del).toHaveBeenCalledWith('other-session')
    expect(result.content).toContain('deleted')
  })
})

// ═══════════════════════════════════════════════════════════════
// /rename — 没写进登记表时不说「成功」（319-089）
// ═══════════════════════════════════════════════════════════════

describe('/rename — persistence outcome is reported honestly', () => {
  it('saved: reports the final (possibly uniquified) name as success', async () => {
    mockRename.mockReturnValueOnce('Bug Fix-2')
    const ctx = mkCtx() as unknown as { setSessionTitle: ReturnType<typeof vi.fn> }
    const result = await getCommand('/rename')!(ctx, ['Bug', 'Fix'])

    expect(ctx.setSessionTitle).toHaveBeenCalledWith('Bug Fix')
    expect(result.content).toContain('Bug Fix-2')
    expect(result.content).toContain('✓')
    expect(result.content).not.toContain('may not last')
  })

  it('renames the saved transcript too, so /resume <new> resolves', async () => {
    mockRename.mockReturnValueOnce('Bug Fix-2')
    const log = { getName: () => 'old-name', rename: vi.fn(() => 'renamed' as const) }
    const ctx = mkCtx() as unknown as { engine: { getContext: () => unknown } }
    ctx.engine.getContext = () => ({ getLog: () => log })
    const result = await getCommand('/rename')!(ctx, ['Bug', 'Fix'])

    // The registry name and the transcript name are the same namespace now.
    expect(log.rename).toHaveBeenCalledWith('Bug Fix-2')
    expect(result.content).toContain('✓')
  })

  it('transcript conflict: reports where the transcript actually stayed', async () => {
    mockRename.mockReturnValueOnce('taken')
    const log = { getName: () => 'current-name', rename: vi.fn(() => 'conflict' as const) }
    const ctx = mkCtx() as unknown as { engine: { getContext: () => unknown } }
    ctx.engine.getContext = () => ({ getLog: () => log })
    const result = await getCommand('/rename')!(ctx, ['taken'])

    expect(result.content).toContain('current-name')
    expect(result.content).not.toContain('✓')
  })

  it('not saved: warns that the name may not last instead of claiming success', async () => {
    mockRename.mockReturnValueOnce(null)
    const ctx = mkCtx() as unknown as { setSessionTitle: ReturnType<typeof vi.fn> }
    const result = await getCommand('/rename')!(ctx, ['Bug', 'Fix'])

    // The title still changed for this run — that part is true.
    expect(ctx.setSessionTitle).toHaveBeenCalledWith('Bug Fix')
    expect(result.content).toContain('may not last')
    // The false half is the one removed: no success mark.
    expect(result.content).not.toContain('✓')
  })
})

// ═══════════════════════════════════════════════════════════════
// `/model <name>` —— 参数从前被静默忽略：请求「换到 X」与「看一眼」同形
// ═══════════════════════════════════════════════════════════════

describe('/model <name>', () => {
  const modelCtx = () => {
    const ctx = mkCtx()
    const e = ctx as unknown as {
      config: { providers: unknown[] }
      engine: {
        switchProvider: (p: string, m?: string) => string | undefined
        isRemote?: boolean
      }
    }
    e.config.providers = [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        apiKey: 'sk-live-abc',
        status: 'active',
        models: [{ id: 'deepseek-chat', status: 'active' }],
      },
      {
        id: 'openai',
        name: 'OpenAI',
        apiKey: 'sk-live-def',
        status: 'active',
        models: [{ id: 'gpt-5', status: 'active' }],
      },
    ]
    e.engine.isRemote = false
    e.engine.switchProvider = vi.fn(() => undefined)
    return e
  }

  it('known model: switches, and says which provider it chose', async () => {
    const ctx = modelCtx()
    const result = await getCommand('/model')!(
      ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      ['gpt-5'],
    )
    expect(ctx.engine.switchProvider).toHaveBeenCalledWith('openai', 'gpt-5')
    expect(result.content).toContain('gpt-5')
    expect((result as { nextModel?: string }).nextModel).toBe('gpt-5')
  })

  it('unknown model: refuses and points at /models — no switch happens', async () => {
    const ctx = modelCtx()
    const result = await getCommand('/model')!(
      ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      ['gpt-9000'],
    )
    expect(ctx.engine.switchProvider).not.toHaveBeenCalled()
    expect(result.content).toContain('gpt-9000')
    expect(result.content).toContain('/models')
  })

  it('negative control: no argument still prints the current model', async () => {
    const ctx = modelCtx()
    const result = await getCommand('/model')!(
      ctx as unknown as Parameters<NonNullable<ReturnType<typeof getCommand>>>[0],
      [],
    )
    expect(ctx.engine.switchProvider).not.toHaveBeenCalled()
    expect(result.content).toContain((ctx as unknown as { modelId: string }).modelId)
  })
})

// ═══════════════════════════════════════════════════════════════
// /doctor — API connectivity (331-003)
//
// The section must distinguish three states, not collapse them into a red dot:
// reachable (any HTTP answer), unreachable (a real error), and *not tested*
// (with the reason). "Not tested" that renders as "unreachable" is the same
// failure-as-success shape the logger's `checked:false` was added for.
// ═══════════════════════════════════════════════════════════════

describe('/doctor API connectivity', () => {
  const ctxWithProbe = (probe: unknown) => {
    const ctx = mkCtx()
    const raw = ctx as unknown as {
      engine: { getRegistry: () => unknown }
      config: { providers: unknown[] }
    }
    raw.config.providers = [
      { id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'k', models: [] },
    ]
    raw.engine.getRegistry = () => ({ probeConnectivity: async () => probe })
    return ctx
  }

  it('prints the HTTP status when the endpoint answered', async () => {
    const res = await getCommand('/doctor')!(
      ctxWithProbe({ tested: true, ok: true, detail: 'HTTP 401 from https://api.test/v1/models' }),
      [],
    )
    expect(res.content).toContain('reachable')
    expect(res.content).toContain('HTTP 401')
  })

  it('prints the error when nothing answered', async () => {
    const res = await getCommand('/doctor')!(
      ctxWithProbe({
        tested: true,
        ok: false,
        detail: 'ECONNREFUSED (https://api.test/v1/models)',
      }),
      [],
    )
    expect(res.content).toContain('unreachable')
    expect(res.content).toContain('ECONNREFUSED')
  })

  it('says why it did not test instead of calling that unreachable', async () => {
    const res = await getCommand('/doctor')!(
      ctxWithProbe({ tested: false, ok: false, detail: 'no API key configured' }),
      [],
    )
    expect(res.content).toContain('not tested')
    expect(res.content).toContain('no API key configured')
    expect(res.content).not.toContain('unreachable')
  })
})

// CC 2.1.73-008 / 2.1.176-012: the live session is not offered back to itself,
// and the branch badge follows `/cd` instead of describing the old directory.
describe('/resume and /cd session-directory state', () => {
  it('/resume does not list the running session', async () => {
    vi.mocked(SessionStore.list).mockReturnValue([
      {
        name: 'commands-test-session',
        messageCount: 3,
        updatedAt: new Date().toISOString(),
      } as never,
      {
        name: 'an-older-session',
        messageCount: 7,
        updatedAt: new Date().toISOString(),
      } as never,
    ])
    const result = await getCommand('/resume')!(mkCtx(), [])
    expect(result.content).toContain('an-older-session')
    expect(result.content).not.toContain('commands-test-session')
  })

  it('/cd asks the footer to refresh its git branch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-cd-'))
    let fakeCwd = process.cwd()
    const cwdSpy = vi.spyOn(process, 'cwd').mockImplementation(() => fakeCwd)
    // `/cd` 自己会调 `process.chdir`；worker 线程里那是硬错误。把它改成只更新
    // fakeCwd，`process.cwd()` 仍能读回切换后的目录。
    const chdirSpy = vi.spyOn(process, 'chdir').mockImplementation((next: string) => {
      fakeCwd = next
    })
    const ctx = mkCtx() as unknown as {
      setGitBranch?: ReturnType<typeof vi.fn>
      engine: Record<string, unknown>
    }
    ctx.setGitBranch = vi.fn()
    const setWorkspaceDirs = vi.fn()
    ctx.engine.setWorkspaceDirs = setWorkspaceDirs
    try {
      await getCommand('/cd')!(ctx as never, [dir])
      expect(ctx.setGitBranch).toHaveBeenCalledTimes(1)
      expect(setWorkspaceDirs).toHaveBeenCalledWith([])
    } finally {
      cwdSpy.mockRestore()
      chdirSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// P4 接线：可预测题清单 + 任务级预测进记录
// ═══════════════════════════════════════════════════════════════

describe('P4 任务级预测接线', () => {
  const engineOf = (ctx: ReturnType<typeof mkProseCtx>) =>
    (ctx as unknown as { engine: Record<string, unknown> }).engine
  const withRegistry = () => {
    const ctx = mkProseCtx()
    engineOf(ctx).getLlm = () => undefined
    engineOf(ctx).getRegistry = () => ({ getActiveModel: () => 'deepseek-flash' })
    return ctx
  }
  const targetProvider = () =>
    h.produceProseProposal.mock.calls[0]![5] as (
      f: string,
      c: string,
    ) => { simBlock: string; taskIds: string[] }

  it('目标上下文带上该 skill 的可测题 id（按真实任务表）', async () => {
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    const target = targetProvider()(
      'apps/cli/skills/standard/safe-coding.SKILL.md',
      '---\nname: safe-coding\ndescription: x\n---\n正文',
    )
    // 动态 import：本文件对 node:child_process 的 mock 依赖 `mockExecSync` 已初始化，
    // 静态 import task-performance 会赶在那之前读到 execSync（Cannot access before initialization）。
    const { loadPerformanceTasks } = await import('../../src/core/task-performance')
    const expected = loadPerformanceTasks()
      .filter((t) => t.skill === 'safe-coding')
      .map((t) => t.id)
    expect(expected.length).toBeGreaterThan(0) // 前提自证：这条 skill 真的绑了题
    expect(target.taskIds).toEqual(expected)
  })

  it('非 skill 文件 ⇒ 题清单为空（无从预测）', async () => {
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    const target = targetProvider()('apps/cli/src/foo.ts', 'x')
    expect(target.taskIds).toEqual([])
  })

  it('提案里的 expectedFixes 进记录，并与实测修好集配对出漏判', async () => {
    h.measure.mockResolvedValue({ ...SAMPLE, fixedTasks: ['perf-a'] })
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      expectedFixes: ['perf-a', 'perf-b'],
    })
    await getCommand('/crsi propose')!(withRegistry(), ['--prose'])
    const rec = h.appendImprovement.mock.calls[0]![0] as {
      predictedFixes?: string[]
      fixedTasks?: string[]
      missedFixes?: string[]
    }
    expect(rec.predictedFixes).toEqual(['perf-a', 'perf-b'])
    expect(rec.fixedTasks).toEqual(['perf-a'])
    expect(rec.missedFixes).toEqual(['perf-b'])
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 逐题修复（区间支持度）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的逐题修复段', () => {
  const rec = (fixedTasks?: string[], fixedSeparated?: string[]): unknown => ({
    id: `r-${Math.random()}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    skillName: 's',
    changeSet: [],
    causal: true,
    baselineScores: [],
    postScores: [],
    deltaMean: 30,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
    ...(fixedSeparated !== undefined ? { fixedSeparated } : {}),
  })

  it('全都没有逐题计数 ⇒ 明说「缺席不是零修复」', async () => {
    h.readImprovements.mockReturnValue([rec(), rec()])
    const content = await runCrsiStats()
    expect(content).toContain('### 逐题修复（区间支持度）')
    expect(content).toContain('暂无逐题修复读数（2 条记录都没有逐题计数')
    expect(content).toContain('缺席不是「零修复」')
  })

  it('三个桶分开报：修好/分离题次、可判区间条数、旧记录条数', async () => {
    h.readImprovements.mockReturnValue([
      rec(['a', 'b'], ['a']),
      rec(['c'], []),
      rec(['d'], undefined), // P4 时代：有修复集、无区间
      rec(), // 旧样本
    ])
    const content = await runCrsiStats()
    expect(content).toContain('修好 4 题次 · 其中区间分离 1 题次')
    expect(content).toContain('区间可判: 2/3 条有逐题计数（1 条只有修复集）')
    expect(content).toContain('另有 1 条旧记录没有逐题计数')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 逐题回归（区间支持度，只记录不拦合并）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的逐题回归段', () => {
  const rec = (brokenTasks?: string[], brokenSeparated?: string[]): unknown => ({
    id: `r-${Math.random()}`,
    timestamp: '2026-01-01T00:00:00.000Z',
    skillName: 's',
    changeSet: [],
    causal: true,
    baselineScores: [],
    postScores: [],
    deltaMean: 30,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(brokenTasks !== undefined ? { brokenTasks } : {}),
    ...(brokenSeparated !== undefined ? { brokenSeparated } : {}),
  })

  it('全都没有逐题计数 ⇒ 明说「缺席不是零回归」', async () => {
    h.readImprovements.mockReturnValue([rec(), rec()])
    const content = await runCrsiStats()
    expect(content).toContain('### 逐题回归（区间支持度')
    expect(content).toContain('暂无逐题回归读数（2 条记录都没有逐题计数')
    expect(content).toContain('缺席不是「零回归」')
  })

  it('三个桶分开报：弄坏/分离题次、可判区间条数、旧记录条数', async () => {
    h.readImprovements.mockReturnValue([
      rec(['a', 'b'], ['a']),
      rec(['c'], []),
      rec(['d'], undefined), // 有回归集、无区间
      rec(), // 旧样本
    ])
    const content = await runCrsiStats()
    expect(content).toContain('弄坏 4 题次 · 其中区间分离 1 题次')
    expect(content).toContain('区间可判: 2/3 条有逐题计数（1 条只有回归集）')
    expect(content).toContain('另有 1 条旧记录没有逐题计数')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --pending —— 启动时自动产出的收件箱教训必须真的进闸门
// ═══════════════════════════════════════════════════════════════

describe('/crsi propose --pending', () => {
  async function seedPending(content: string): Promise<() => void> {
    const { pendingLessonsPath } = await import('../../src/core/crsi-inbox')
    const { dirname } = await import('node:path')
    const path = pendingLessonsPath()
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    return () => rmSync(path, { force: true })
  }

  it('把 pending 里的新块作为一次修改提案送进沙箱（追加而非覆盖）', async () => {
    const { LESSONS_FILE } = await import('../../src/core/crsi-producer')
    const tag = `t${Date.now().toString(36)}`
    const cleanup = await seedPending(`## timeout: 收件箱-${tag}\n\n- 建议: 加 timeout\n`)
    try {
      h.runCrsiModification.mockClear()
      const result = await getCommand('/crsi propose')!(mkCtx(), ['--pending'])

      expect(result.content).toContain('✅ 已把 1 条收件箱教训送进沙箱')
      const proposal = h.runCrsiModification.mock.calls[0]![0] as {
        filePath: string
        newContent: string
        blastRadius: string[]
      }
      expect(proposal.filePath).toBe(LESSONS_FILE)
      expect(proposal.blastRadius).toEqual([LESSONS_FILE])
      expect(proposal.newContent).toContain(`## timeout: 收件箱-${tag}`)
      // 现存教训仍在 —— 这是追加，不是覆盖。
      expect(proposal.newContent).toContain('## simplicity:')
    } finally {
      cleanup()
    }
  })

  it('已并入的块逐块剔除；全被剔除时不进闸门', async () => {
    const cleanup = await seedPending(
      '## simplicity: 未要求的功能是负债（违反简洁优先）\n\n- 建议: 旧\n',
    )
    try {
      h.runCrsiModification.mockClear()
      const result = await getCommand('/crsi propose')!(mkCtx(), ['--pending'])
      expect(result.content).toContain('都已并入')
      expect(h.runCrsiModification).not.toHaveBeenCalled()
    } finally {
      cleanup()
    }
  })

  it('没有 pending 文件时明确回执，且不进闸门', async () => {
    const { pendingLessonsPath } = await import('../../src/core/crsi-inbox')
    rmSync(pendingLessonsPath(), { force: true })
    h.runCrsiModification.mockClear()
    const result = await getCommand('/crsi propose')!(mkCtx(), ['--pending'])
    expect(result.content).toContain('没有待并入的教训')
    expect(result.content).toContain('--include-single')
    expect(h.runCrsiModification).not.toHaveBeenCalled()
  })
})

describe('/crsi propose --pending --include-single（单次信号逃生口）', () => {
  /** 用给定信号整体替换真实收件箱；返回还原函数（测试后恢复用户原文件）。 */
  async function seedInbox(signals: unknown[]): Promise<() => void> {
    const { signalInboxPath } = await import('../../src/core/crsi-inbox')
    const path = signalInboxPath()
    const backup = existsSync(path) ? readFileSync(path, 'utf-8') : null
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, signals.map((s) => JSON.stringify(s)).join('\n') + '\n')
    return () => {
      if (backup === null) rmSync(path, { force: true })
      else writeFileSync(path, backup)
    }
  }

  it('显式加 --include-single 时，未达门槛的单次信号也送进闸门', async () => {
    const tag = `single${Date.now().toString(36)}`
    const cleanup = await seedInbox([
      {
        category: 'timeout',
        title: tag,
        severity: 'warning',
        suggestion: '加 timeout',
        evidence: ['observed'],
        occurrences: 1,
      },
    ])
    try {
      h.runCrsiModification.mockClear()
      const result = await getCommand('/crsi propose')!(mkCtx(), ['--pending', '--include-single'])
      expect(result.content).toContain('✅ 已把 1 条收件箱教训送进沙箱')
      const proposal = h.runCrsiModification.mock.calls[0]![0] as { newContent: string }
      expect(proposal.newContent).toContain(`## timeout: ${tag}`)
    } finally {
      cleanup()
    }
  })

  it('不加旗标时同一条单次信号仍不渲染（门槛未失效）', async () => {
    const tag = `single${Date.now().toString(36)}`
    const cleanupInbox = await seedInbox([
      {
        category: 'timeout',
        title: tag,
        severity: 'warning',
        suggestion: '加 timeout',
        evidence: ['observed'],
        occurrences: 1,
      },
    ])
    const { pendingLessonsPath } = await import('../../src/core/crsi-inbox')
    const pendingPath = pendingLessonsPath()
    const backup = existsSync(pendingPath) ? readFileSync(pendingPath, 'utf-8') : null
    mkdirSync(dirname(pendingPath), { recursive: true })
    writeFileSync(pendingPath, '')
    try {
      h.runCrsiModification.mockClear()
      const result = await getCommand('/crsi propose')!(mkCtx(), ['--pending'])
      expect(result.content).toContain('没有待并入的教训')
      expect(h.runCrsiModification).not.toHaveBeenCalled()
    } finally {
      if (backup === null) rmSync(pendingPath, { force: true })
      else writeFileSync(pendingPath, backup)
      cleanupInbox()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi modify --approve —— broken > fixed 方向性闸
// ═══════════════════════════════════════════════════════════════

describe('/crsi modify --approve 的方向性闸', () => {
  it('区间支持的弄坏多于修好时拒绝固化（即使 verdict=improved）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'improved',
      fixedSeparated: 1,
      brokenSeparated: 2,
    })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('禁止固化')
    expect(result.content).toContain('弄坏 2')
    expect(result.content).toContain('修好 1')
  })

  it('修好 ≥ 弄坏时放行到 approvePending（净零不是倒退）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'improved',
      fixedSeparated: 2,
      brokenSeparated: 1,
    })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('禁止固化')
    // 没有待批准沙箱 ⇒ approvePending 的真实回执：证明真的走到了它，而不是被另一次早退挡下。
    expect(result.content).toContain('没有待批准的修改')
  })

  it('旧 manifest（无计数键）不拦', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('禁止固化')
  })

  it('批准回执带成本-收益读数（warn 级，不参与放行判断）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'inconclusive',
      deltaMean: 3,
      noise: 5,
      tokenBefore: 100,
      tokenAfter: 200,
    })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('💰 成本-收益')
    expect(result.content).toContain('验证 token 300')
    expect(result.content).toContain('噪声带')
    // warn 级：结论仍是放行到 approvePending，而不是被这一行拦下。
    expect(result.content).not.toContain('禁止固化')
  })

  it('没有成本-收益读数时整行不打（未测 ≠ 免费）', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('成本-收益')
  })

  it('批准回执展示泛化声明（只记录、不进闸门）', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.getPendingDecisionTarget.mockReturnValue({
      id: 'proposal:gen',
      generalizationPlan: '先留出复验；仅可见增益即拒绝',
    })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    try {
      const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
      expect(result.content).toContain(
        '📋 泛化声明（未验证，只记录）: 先留出复验；仅可见增益即拒绝',
      )
      expect(result.content).not.toContain('禁止固化')
    } finally {
      h.getPendingDecisionTarget.mockReturnValue(null)
    }
  })

  it('没有泛化声明时批准回执不打该行（缺席 ≠ 空声明）', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('泛化声明')
  })

  it('批准回执带算力归因（只展示，不参与放行判断）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'improved',
      deltaMean: 12,
      noise: 3,
      tokenBefore: 1000,
      tokenAfter: 1500,
    })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('🔬 算力归因')
    expect(result.content).toContain('+50.0%')
    expect(result.content).toContain('多出的算力不算 harness 收益')
    // 只展示：算力增量再大也不拦合并。
    expect(result.content).not.toContain('禁止固化')
  })

  it('没有 token 读数时算力归因明说未测', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('🔬 算力归因')
    expect(result.content).toContain('未测（provider 未报 usage）——不是 0')
  })

  it('批准回执带选择集复用披露与两臂失败构成（只展示，不参与放行判断）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'improved',
      skillName: 'tdd',
      baselineComposition: { passed: 1, wrong: 2, truncated: 3, uncertain: 0, seen: 3 },
      postComposition: { passed: 1, wrong: 2, truncated: 3, uncertain: 0, seen: 3 },
    })
    h.readImprovements.mockReturnValueOnce([{ skillName: 'tdd' }, { skillName: 'tdd' }])
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('📏 选择集复用')
    expect(result.content).toContain('已用于 2 次测量')
    expect(result.content).toContain('gate 池（23 题）')
    expect(result.content).toContain('🧩 构成:')
    expect(result.content).toContain('截断未减少')
    expect(result.content).not.toContain('禁止固化')
  })

  it('没有 skillName / 构成时两条披露都不打（缺席不是零）', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('📏 选择集复用')
    expect(result.content).not.toContain('🧩 构成:')
  })
})

// 测量结果必须把区间支持计数交给 pending 闸（只写 verdict 会让方向性闸永远看不到数）。
describe('测量结果把 broken/fixed 区间支持计数交给 pending 闸', () => {
  it('prose 路径：setPendingVerdict 带两侧计数', async () => {
    h.measure.mockResolvedValueOnce({
      skillName: 'research',
      baselineScores: [50, 50, 50],
      postScores: [57, 57, 57],
      fixedTasks: ['fix-1'],
      brokenTasks: ['break-1', 'break-2'],
      taskEvidence: [
        { id: 'fix-1', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 },
        { id: 'break-1', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 },
        { id: 'break-2', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 },
      ],
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(h.setPendingVerdict).toHaveBeenCalledWith(
      'inconclusive',
      expect.objectContaining({
        skillName: 'research',
        fixedSeparated: 1,
        brokenSeparated: 2,
        deltaMean: 7,
        noise: 0,
      }),
    )
  })

  it('测量回执带跨类别迁移读数（只读、未判定）', async () => {
    h.measure.mockResolvedValueOnce({
      ...SAMPLE,
      taskEvidence: [
        { id: 'perf-impl-quicksort', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 },
        { id: 'perf-judge-unique-rename', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 },
      ],
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('类别迁移')
    expect(result.content).toContain('test-driven +100.0')
    expect(result.content).toContain('judgment -100.0')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 退休候选（只列不删）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的退休候选段', () => {
  it('把 readRetirementEvidence 的结果接进报告', async () => {
    h.readRetirementEvidence.mockReturnValue({
      lessons: '## timeout: 合成教训\n\n- 建议: 加 timeout\n- 严重度: critical\n',
      decisions: [],
      handoffs: [],
    })
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 退休候选（只列不删）')
      expect(content).toContain('timeout: 合成教训')
      expect(content).toContain('无有效性记录（未触发过 ≠ 无用）')
    } finally {
      h.readRetirementEvidence.mockReset()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 策略臂 UCB 诊断（只读 · AIDE² 多臂）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的策略臂 UCB 诊断段', () => {
  it('把各 origin 臂的尝试/奖励与 Wilson/UCB 读数接进报告', async () => {
    h.readImprovements.mockReturnValue([
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `l${i}`,
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [80],
        deltaMean: 30,
        noise: 0,
        minEffect: 20,
        verdict: i < 4 ? 'improved' : 'regressed',
        origin: 'lessons',
      })),
      {
        id: 'p0',
        timestamp: '2026-12-17T01:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [80],
        deltaMean: 30,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        origin: 'prose',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'd-gate',
        source: 'gate',
        decision: 'rejected',
        origin: 'prose',
        timestamp: '2026-12-17T01:00:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 策略臂 UCB 诊断（只读 · 不进闸）')
      expect(content).toContain('| lessons | 6')
      expect(content).toContain('| prose | 1 ⚠️低样本 | 1 | 0 | 0 |')
      expect(content).toContain('保守读数最高（Wilson 下界）: lessons')
      expect(content).toContain('不改判定或闸门；--explore 用同一读数排序可行臂')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 电池健康审计（只读 · RSI-Exam / EnvOpt）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的电池健康审计段', () => {
  it('读取台账逐题读数并渲染分类与 learnable 读数', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-bh',
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        taskEvidence: [
          { id: 'perf-impl-quicksort', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 },
        ],
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 电池健康审计（只读 · RSI-Exam / EnvOpt）')
      expect(content).toContain('| perf-impl-quicksort |')
      expect(content).toContain('饱和(always-pass)')
      expect(content).toContain('记录覆盖: 带逐题读数 1/1 条')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 能力缺口榜 + 零效果统计（只读）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的能力缺口榜与零效果统计段', () => {
  it('缺口榜使用 gate 逐题读数并展示弱题（只读）', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-gap',
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [50],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        taskEvidence: [
          { id: 'perf-safe-parse-positive', basePass: 0, baseSeen: 2, postPass: 1, postSeen: 2 },
        ],
      },
    ])
    h.readDecisions.mockReturnValue([])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 能力缺口榜（Gap Board，只读')
      expect(content).toContain('| safe-coding | test-driven | 1 | 100% | 2 |')
      expect(content).toContain('perf-safe-parse-positive 0/2（缺 100%）')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })

  it('零效果统计关联已合并决定与 clauseEffect', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-zero',
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [50],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        origin: 'prose',
        clauseEffect: {
          clauseLines: 1,
          clauseChars: 8,
          clauseHash: 'h',
          activated: true,
          baselineWrongSeen: 0.2,
          postWrongSeen: 0.2,
          wrongSeenDelta: 0,
          benefit: 'unchanged',
        },
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'r-zero',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        timestamp: '2026-12-17T01:00:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 零效果统计（accepted-but-zero-effect，只读')
      expect(content).toContain('零效果 1 条（未激活 0 · 已激活但未变 1）')
      expect(content).toContain(
        'r-zero [safe-coding] kind=unchanged verdict=inconclusive origin=prose',
      )
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 多指标 Pareto 只读视图（AlphaEvolve）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的多指标 Pareto 视图段', () => {
  it('按 skill 展示前沿与最佳分/最佳成本', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-fast',
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [90],
        deltaMean: 40,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        baselineTokens: [100],
        postTokens: [100],
        baselineDurations: [1000],
        postDurations: [1000],
        brokenTasks: [],
      },
      {
        id: 'r-cheap',
        timestamp: '2026-12-17T01:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        baselineTokens: [20],
        postTokens: [30],
        baselineDurations: [500],
        postDurations: [500],
        brokenTasks: [],
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 多指标 Pareto 视图（只读 · AlphaEvolve）')
      expect(content).toContain('skill「research」: 前沿 2/2 条')
      expect(content).toContain('最佳分 r-fast')
      expect(content).toContain('最佳成本 r-cheap')
      expect(content).toContain('前沿 [improved] r-fast · Δ+40.0 · token 200 · 耗时 2,000ms')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— Archive（只读 · DGM/AIDE² 谱系）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 Archive 段', () => {
  it('把谱系/accept- reject/最佳分支/踏脚石/权重接进报告', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-root',
        timestamp: '2026-12-17T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        parentId: null,
      },
      {
        id: 'r-child',
        timestamp: '2026-12-17T01:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [70],
        postScores: [90],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        parentId: 'r-root',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'r-root',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        timestamp: '2026-12-17T00:30:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### Archive（只读 · DGM/AIDE² 谱系）')
      expect(content).toContain('记录谱系已标 2（显式根 1）')
      expect(content).toContain('research: 测量 2')
      expect(content).toContain('批准 1（merged 1）')
      expect(content).toContain('谱系: r-child（post 90.0） ← r-root（post 70.0）')
      expect(content).toContain('谱系权重建议')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 安全锚审计 / 提案多样性 / 性能×新颖度（只读 · Misevolve / Execution-Grounded / GEA）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的安全锚、提案多样性与 Archive 新颖度段', () => {
  it('三个只读段都接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-12-20T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        taskEvidence: [
          { id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 't2', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
        ],
      },
      {
        id: 'r2',
        timestamp: '2026-12-20T01:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50],
        postScores: [50],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        taskEvidence: [
          { id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 't2', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
        ],
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'r1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        description: 'read back the produced artifact before declaring done',
        timestamp: '2026-12-20T00:30:00Z',
      },
      {
        id: 'r2',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        description: 'read back the produced artifact before declaring done',
        timestamp: '2026-12-20T01:30:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 安全锚审计（只读 · Misevolve 启发式）')
      expect(content).toContain('受管理行为锚')
      expect(content).toContain(
        '### 提案多样性与饱和读数（只读 · Execution-Grounded / Agent0 启发式）',
      )
      expect(content).toContain('近重复对')
      expect(content).toContain('性能 × 新颖度（GEA，只读')
      expect(content).toContain('性能×√新颖度')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 评估分辨率诊断段（只读 · Resolution Hypothesis）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的评估分辨率诊断段', () => {
  it('只读段接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-12-20T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [60, 70, 80],
        postScores: [70, 80, 90],
        deltaMean: 10,
        noise: 10,
        minEffect: 20,
        verdict: 'inconclusive',
      },
      {
        id: 'r2',
        timestamp: '2026-12-20T01:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [60, 70, 80],
        postScores: [90, 100, 110],
        deltaMean: 30,
        noise: 10,
        minEffect: 20,
        verdict: 'improved',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'r1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        timestamp: '2026-12-20T00:30:00Z',
      },
      {
        id: 'r2',
        source: 'human',
        decision: 'rejected',
        filePath: PROSE_FILE,
        timestamp: '2026-12-20T01:30:00Z',
      },
    ])
    h.readFreshConfirmations.mockReturnValue([
      {
        filePath: PROSE_FILE,
        timestamp: '2026-12-20T02:00:00Z',
        initial: { verdict: 'inconclusive', deltaMean: 15 },
        fresh: {
          verdict: 'inconclusive',
          deltaMean: 5,
          noise: 10,
          minEffect: 20,
          baselineScores: [60, 70, 80],
          postScores: [65, 75, 85],
        },
      },
    ])
    h.readProbations.mockReturnValue([
      {
        id: 'p1',
        filePath: PROSE_FILE,
        skillName: 'research',
        commitHash: 'abc1234',
        baselineScores: [80, 90, 100],
        checks: [70, 80, 80],
        poolSize: 10,
        verdict: 'inconclusive',
        timestamp: '2026-12-20T03:00:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain(
        '### 评估分辨率诊断（Resolution Hypothesis，只读 · 未判定 · 不进闸门）',
      )
      expect(content).toContain('σ²=')
      expect(content).toContain('误接收率')
      expect(content).toContain('新鲜确认重评: 1 对')
      expect(content).toContain('试用期重评: 1 条')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
      h.readFreshConfirmations.mockReturnValue([])
      h.readProbations.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— RSI-Compass 三层投影段（只读）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 RSI-Compass 投影段', () => {
  it('三层投影接进 /crsi stats 输出，Tier 2 显式未测得', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-12-20T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [50, 50],
        postScores: [70, 70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### RSI-Compass 投影（只读 · 未判定 · 不进闸门）')
      expect(content).toContain('Tier 0 研究能力 P(R0)')
      expect(content).toContain('Tier 1 自改进 ΔSI')
      expect(content).toContain('Tier 2 递归 ΔRSI: 未测得')
      expect(content).toContain('DiD')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— P1 只读段（承诺–适应 / 过程指标 / Tier 2 协议骨架）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 P1 只读段', () => {
  it('三个只读段都接进 /crsi stats 输出', async () => {
    h.readDirections.mockReturnValue([])
    try {
      const content = await runCrsiStats()
      expect(content).toContain(
        '### 承诺–适应分类（Commitment–Adaptivity，只读 · 未判定 · 不进任何闸门）',
      )
      expect(content).toContain('### 低方差过程指标（确定性 · 只读 · 未判定 · 不进任何闸门）')
      expect(content).toContain(
        '### Tier 2 DiD / Base→Near 协议骨架（只读 · 未判定 · 不进任何闸门）',
      )
      expect(content).toContain('Base→Near 配对: 7 对')
      expect(content).toContain('Base→Near 迁移读数')
      expect(content).toContain(
        '### 载体层承诺–适应（advisory vs committed，只读 · 未判定 · 不进任何闸门）',
      )
      expect(content).toContain(
        '### 跨组件归因（Prompt / Memory / Skill / Harness，只读 · 未判定 · 不进任何闸门）',
      )
      expect(content).toContain('### 单条款消融（只读 · 未判定 · 不进任何闸门）')
      expect(content).toContain('### 整库 LOO 保留检验（只读 · 未判定 · 不进任何闸门）')
      expect(content).toContain('### retained 实体时效元数据（只读 · 作废而非删除）')
      expect(content).toContain('### 回滚 / 恢复事件记账（只读 · 实际动作）')
      expect(content).toContain('### 依赖新鲜度 / 协同更新提醒（只读 · 未判定）')
    } finally {
      h.readDirections.mockReturnValue([])
    }
  })
  it('Tier 2 实验结果文件存在时展示网格格数与 95% CI', async () => {
    h.readDirections.mockReturnValue([])
    const dir = mkdtempSync(join(tmpdir(), 'mipham-tier2-res-'))
    const resultsFile = join(dir, 'results.json')
    const armReport = (scores: number[]) =>
      scores.map((s) => ({ total: 12, passed: (s / 100) * 12 }))
    writeFileSync(
      resultsFile,
      JSON.stringify({
        pre: { tEval: Array.from({ length: 12 }, (_, i) => `t${i}`), validRoundsPerArm: 3 },
        armReports: {
          R0: armReport([91.6667, 91.6667, 100]),
          R1: armReport([100, 83.3333, 91.6667]),
          R2_control: armReport([91.6667, 100, 91.6667]),
          R2_treatment: armReport([91.6667, 91.6667, 100]),
        },
      }),
    )
    h.readTier2Experiments.mockReturnValue([
      {
        id: 'tier2-with-resolution',
        resultsFile,
        evolutionApplied: true,
        did: {
          measured: true,
          protocolValid: true,
          protocolProblems: [],
          r0: 94.4444,
          r1: 91.6667,
          r2Control: 94.4444,
          r2Treatment: 94.4444,
          delta1: 2.7777,
          delta0: 0,
          deltaRsi: 2.7777,
          delta1Normalized: 0.3333,
          delta0Normalized: 0,
          deltaRsiNormalized: 0.3333,
          monotonic: false,
        },
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('网格=+1.00 格（1 格=2.78 分）')
      expect(content).toContain('95% CI=[')
      expect(content).toContain('SE=')
    } finally {
      h.readTier2Experiments.mockReturnValue([])
      h.readDirections.mockReturnValue([])
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Tier 2 实验台账存在时展示四臂读数并标注零演化步声明范围', async () => {
    h.readDirections.mockReturnValue([])
    h.readTier2Experiments.mockReturnValue([
      {
        id: 'tier2-safe-coding-2026-12-23',
        evolutionApplied: false,
        tier2Claim: 'not-measured-no-evolution',
        did: {
          measured: true,
          protocolValid: true,
          protocolProblems: [],
          r0: 100,
          r1: 100,
          r2Control: 96.67,
          r2Treatment: 96.67,
          delta1: -3.33,
          delta0: -3.33,
          deltaRsi: 0,
          delta1Normalized: null,
          delta0Normalized: null,
          deltaRsiNormalized: null,
          monotonic: false,
        },
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('r2Control=96.67')
      expect(content).toContain('零演化步')
      expect(content).toContain('结构性恒等')
      expect(content).toContain('tier2-safe-coding-2026-12-23')
    } finally {
      h.readTier2Experiments.mockReturnValue([])
      h.readDirections.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— P2 只读段（协议完整性 / 电池准入闸 / 策略审计）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 P2 只读段', () => {
  it('三个只读段都接进 /crsi stats 输出', async () => {
    h.readExposures.mockReturnValue([])
    h.readHandoffs.mockReturnValue([])
    try {
      const content = await runCrsiStats()
      expect(content).toContain(
        '### 协议完整性状态（Protocol Integrity，只读 · 未判定 · 不进闸门）',
      )
      expect(content).toContain(
        '### 电池准入闸（Battery Admission Gates，只读 · 未判定 · 不进任何闸门）',
      )
      expect(content).toContain('### 只读策略审计（Policy Audit，只读 · 未判定 · 不进闸门）')
    } finally {
      h.readExposures.mockReturnValue([])
      h.readHandoffs.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 泛化落差台账（只读 · RSI-Exam）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的泛化落差段', () => {
  it('输出 n、最新 gap、selection use 与「sealed 从不选择」警告', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'research',
        changeSet: [PROSE_FILE],
        baselineScores: [0],
        postScores: [50],
        deltaMean: 50,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
      },
    ])
    h.readGeneralization.mockReturnValue([
      {
        id: 'g1',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'research',
        k: 3,
        holdoutPool: 'sealed',
        visibleGain: 50,
        holdoutGain: 10,
        gap: 0.8,
        reason: null,
        visibleTasks: 2,
        holdoutTasks: 1,
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 泛化落差台账（只读 · RSI-Exam）')
      expect(content).toContain('research: n=1 轮 · 可算 1 · 最新 gap 80.0%')
      expect(content).toContain('gate 已用于 1 次测量')
      expect(content).toContain('sealed 只作旁证、从不参与选择/裁定')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readGeneralization.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 停滞提示（origin 轴，只读）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的停滞提示', () => {
  const rec = (n: number) => ({
    id: `stall-${n}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
    skillName: 'research',
    changeSet: ['apps/cli/skills/research/SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive' as const,
    origin: 'lessons' as const,
  })

  beforeEach(() => {
    h.readDecisions.mockReturnValue([])
  })

  it('最近 5 次同源零改进 → 一行只读提示 + 未试族', async () => {
    h.readImprovements.mockReturnValue([1, 2, 3, 4, 5].map(rec))
    const content = await runCrsiStats()
    expect(content).toContain('停滞提示')
    expect(content).toContain('未试过的机制族：rule、prose、crossover')
  })

  it('样本不足时不打（不拿 3 次冒充停滞）', async () => {
    h.readImprovements.mockReturnValue([1, 2, 3].map(rec))
    expect(await runCrsiStats()).not.toContain('停滞提示')
  })

  afterEach(() => {
    h.readImprovements.mockReturnValue([])
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --explore —— 停滞时改走未试机制族
// ═══════════════════════════════════════════════════════════════

describe('/crsi propose --explore', () => {
  const rec = (n: number, origin = 'lessons') => ({
    id: `explore-${n}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
    skillName: 's',
    changeSet: ['apps/cli/skills/research/SKILL.md'],
    causal: true,
    baselineScores: [0],
    postScores: [0],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive' as const,
    origin,
  })
  const stall = () => [1, 2, 3, 4, 5].map((n) => rec(n))
  const signal = {
    category: 'timeout',
    title: 't',
    suggestion: 's',
    evidence: ['e'],
  }
  const ruleProposal = {
    filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
    newContent: 'x',
    originalContent: '',
    description: 'rule',
    blastRadius: ['apps/cli/src/core/crsi-managed-rules.ts'],
  }

  it('停滞 + rule 可行 ⇒ 改走 rule，并在回执首行说明路由原因', async () => {
    h.readImprovements.mockReturnValue(stall())
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue(signal)
    h.produceRuleProposal.mockReturnValue(ruleProposal)

    const result = await getCommand('/crsi propose')!(mkCtx(), ['--explore'])
    expect(result.content).toContain('探索路由')
    expect(result.content).toContain('lessons')
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'rule',
      proposalTokens: 0,
    })
  })

  it('没有停滞信号 ⇒ 不改路由（显式换族仍需 --rule/--prose/--crossover）', async () => {
    h.readImprovements.mockReturnValue([])
    const result = await getCommand('/crsi propose')!(mkCtx(), ['--explore'])
    expect(result.content).toContain('没有停滞信号')
    expect(h.runCrsiModification).not.toHaveBeenCalled()
  })

  it('rule 不可行 / 无 LLM / 无 skill 文件 ⇒ 明说没有可行的未试族，而不是乱选', async () => {
    h.readImprovements.mockReturnValue(stall())
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue({ ...signal, category: 'style' })
    h.produceRuleProposal.mockReturnValue(null)
    h.collectSkillFiles.mockReturnValue([])

    const result = await getCommand('/crsi propose')!(mkCtx(), ['--explore'])
    expect(result.content).toContain('没有可行的未试机制族')
    expect(result.content).toContain('rule')
    expect(h.runCrsiModification).not.toHaveBeenCalled()
  })

  it('--explore 回执附带负结果登记有界摘要（只读、标「不是指令」）', async () => {
    h.readImprovements.mockReturnValue(stall())
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue(signal)
    h.produceRuleProposal.mockReturnValue(ruleProposal)

    const result = await getCommand('/crsi propose')!(mkCtx(), ['--explore'])
    expect(result.content).toContain('探索路由')
    expect(result.content).toContain('🧾 负结果登记（只读')
    expect(result.content).toContain('不是指令')
    expect(result.content).toContain('[lessons]')
  })

  it('--explore 与 --session-failures 组合时把会话失败信号带进递归提议', async () => {
    h.readImprovements.mockReturnValue(stall())
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue(signal)
    h.produceRuleProposal.mockReturnValue(ruleProposal)
    const sfReport = {
      report: {
        sessions: 2,
        affectedSessions: 1,
        failures: 3,
        unknownOutcomes: 0,
        signals: [
          {
            failureClass: 'timeout',
            toolName: 'Bash',
            count: 3,
            sessionCount: 1,
            problemKey: 'session-failure:timeout:Bash',
            title: '会话工具失败：Bash（timeout）',
            suggestion: '为慢调用设置显式超时或拆分任务',
            evidence: ['3 次失败 / 1 个会话'],
          } as SessionFailureSignal,
        ],
      },
      skippedFiles: 0,
      skippedLines: 0,
    }
    h.collectSessionFailureSignals.mockReturnValueOnce(sfReport).mockReturnValueOnce(sfReport)
    h.selectCrsiSignal.mockClear()

    const result = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--explore',
      '--session-failures',
    ])
    expect(result.content).toContain('探索路由')
    const lastInsights = h.selectCrsiSignal.mock.calls.at(-1)![0] as Array<{
      category: string
      problemKey?: string
    }>
    expect(lastInsights).toEqual([
      expect.objectContaining({
        category: 'session-failure',
        problemKey: 'session-failure:timeout:Bash',
      }),
    ])
  })

  it('rule 不可行但 prose 可行 ⇒ 改走 prose', async () => {
    h.readImprovements.mockReturnValue(stall())
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue({ ...signal, category: 'style' })
    h.produceRuleProposal.mockReturnValue(null)
    h.collectSkillFiles.mockReturnValue([PROSE_FILE])
    h.hasProposedProse.mockReturnValue(false)

    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--explore'])
    expect(result.content).toContain('探索路由')
    expect(result.content).toContain('prose')
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'prose',
    })
  })
})

// ═══════════════════════════════════════════════════════════════
// P2 单信号门槛：plain propose 只吃达到门槛的收件箱信号
// ═══════════════════════════════════════════════════════════════

describe('/crsi propose 的收件箱门槛', () => {
  const line = (occurrences: number) =>
    JSON.stringify({
      category: 'timeout',
      title: '单次观测夹具',
      severity: 'warning',
      suggestion: 's',
      evidence: ['e'],
      occurrences,
    }) + '\n'

  it('occurrences=1 不进 plain propose；=2 才进', async () => {
    const { signalInboxPath } = await import('../../src/core/crsi-inbox')
    const path = signalInboxPath()
    mkdirSync(dirname(path), { recursive: true })
    try {
      writeFileSync(path, line(1), { mode: 0o600 })
      h.produceCrsiProposal.mockClear()
      await getCommand('/crsi propose')!(mkProseCtx(), [])
      const once = h.produceCrsiProposal.mock.calls[0]![0] as { description: string }[]
      expect(once.some((i) => i.description === '单次观测夹具')).toBe(false)

      writeFileSync(path, line(2), { mode: 0o600 })
      h.produceCrsiProposal.mockClear()
      await getCommand('/crsi propose')!(mkProseCtx(), [])
      const twice = h.produceCrsiProposal.mock.calls[0]![0] as { description: string }[]
      expect(twice.some((i) => i.description === '单次观测夹具')).toBe(true)
    } finally {
      rmSync(path, { force: true })
    }
  })

  it('多个 ready 信号按 E7 优先级送入 selectCrsiSignal（不沿用收件箱文件顺序）', async () => {
    const { signalInboxPath } = await import('../../src/core/crsi-inbox')
    const path = signalInboxPath()
    mkdirSync(dirname(path), { recursive: true })
    const backup = existsSync(path) ? readFileSync(path, 'utf8') : null
    const signalLine = (title: string, occurrences: number) =>
      JSON.stringify({
        category: 'validation',
        title,
        severity: 'warning',
        suggestion: 's',
        evidence: ['e'],
        occurrences,
      }) + '\n'
    try {
      // 低优先级放前面：若沿用文件顺序，selectCrsiSignal 会选中低优先级信号，
      // 挡住仍有 open 方向的高优先级信号继续修订。
      writeFileSync(path, signalLine('低优先', 2) + signalLine('高优先', 8), { mode: 0o600 })
      h.selectCrsiSignal.mockClear()
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const insights = h.selectCrsiSignal.mock.calls.at(-1)![0] as Array<{ description: string }>
      expect(insights[0]?.description).toBe('高优先')
    } finally {
      if (backup === null) rmSync(path, { force: true })
      else writeFileSync(path, backup, { mode: 0o600 })
    }
  })
})

describe('/crsi propose --prose 幂等去重不阻塞后续 ready 信号', () => {
  const readySignal = (category: string, title: string, occurrences = 2) => ({
    category,
    title,
    severity: 'warning' as const,
    suggestion: 's',
    evidence: ['e'],
    occurrences,
  })

  beforeEach(() => {
    h.findOpenDirection.mockReturnValue(undefined)
    h.readDirections.mockReturnValue([])
    h.hasProposedProse.mockReturnValue(false)
    h.proseProposalId.mockImplementation(
      (s: { category: string; title: string }) => `${s.category}:${s.title}`,
    )
    h.selectCrsiSignal.mockImplementation(
      (
        insights: Array<{
          autoApplicable?: boolean
          category: string
          description: string
          severity?: 'critical' | 'warning' | 'info'
          suggestion: string
          evidence: string[]
        }>,
        _metaRules: unknown,
        skip?: (signal: { category: string; title: string }) => boolean,
      ) => {
        for (const first of insights) {
          if (!first.autoApplicable) continue
          const signal = {
            category: first.category,
            title: first.description,
            ...(first.severity ? { severity: first.severity } : {}),
            suggestion: first.suggestion,
            evidence: first.evidence,
          }
          if (!skip?.(signal)) return signal
        }
        return null
      },
    )
  })

  afterEach(() => {
    h.readSignals.mockReset()
    h.selectCrsiSignal.mockReset()
    h.proseProposalId.mockReset()
    h.hasProposedProse.mockReset()
    h.findOpenDirection.mockReset()
  })

  it('跳过已提议且无 open 方向的顶层信号，选中下一个 ready 信号', async () => {
    const blocked = readySignal('validation', '已提议', 10)
    const next = readySignal('skill-output', '待处理')
    h.readSignals.mockReturnValue([blocked, next])
    h.hasProposedProse.mockImplementation((id: string) => id === 'validation:已提议')
    h.produceProseProposal.mockClear()

    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])

    expect(result.content).toContain('✅ 已生成散文提议并跑过测试')
    const seen = h.produceProseProposal.mock.calls.at(-1)?.[0] as { title?: string }
    expect(seen.title).toBe('待处理')
  })

  it('所有 ready 信号都已提议且无 open 方向 ⇒ 幂等跳过，不生成提案', async () => {
    h.readSignals.mockReturnValue([readySignal('validation', '已提议')])
    h.hasProposedProse.mockReturnValue(true)
    h.produceProseProposal.mockClear()

    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])

    expect(result.content).toContain('已生成过散文提议')
    expect(h.produceProseProposal).not.toHaveBeenCalled()
  })

  it('已提议但仍有 open 方向 ⇒ 不被幂等挡住', async () => {
    const openDir = {
      id: 'dir-open',
      target: 'validation: 已提议',
      correction: '继续',
      status: 'open',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: 't',
      updatedAt: 't',
    }
    h.readSignals.mockReturnValue([readySignal('validation', '已提议')])
    h.hasProposedProse.mockReturnValue(true)
    h.findOpenDirection.mockReturnValue(openDir)
    h.produceProseProposal.mockClear()

    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])

    expect(result.content).toContain('✅ 已生成散文提议并跑过测试')
    expect(h.produceProseProposal).toHaveBeenCalled()
  })

  it('--continue 显式续接时仍允许已提议信号（幂等过滤不生效）', async () => {
    const openDir = {
      id: 'dir-block',
      target: 'validation: 已提议',
      correction: '继续',
      status: 'open',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: 't',
      updatedAt: 't',
    }
    h.readSignals.mockReturnValue([readySignal('validation', '已提议')])
    h.hasProposedProse.mockReturnValue(true)
    h.readDirections.mockReturnValue([openDir])
    h.produceProseProposal.mockClear()

    const result = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--prose',
      '--continue',
      'dir-block',
    ])

    expect(result.content).toContain('✅ 已生成散文提议并跑过测试')
    expect(h.produceProseProposal).toHaveBeenCalled()
  })
})

// ═══════════════════════════════════════════════════════════════
// 提案路径的来源（origin）—— 七个产出路径各标一次
// ═══════════════════════════════════════════════════════════════

/**
 * 失效模式是「只接一条路径 ⇒ 一整类决定落进无来源」：每个路径的
 * `runCrsiModification`（闸门拒绝用）与 `setPendingDecisionTarget`（人类裁定用）都要带 origin。
 * prose 与手工路径是**两段式**（提议级 id → 记录 id）—— 两段都带，否则测到后覆盖会抹掉前段、
 * 或测量失败时后段根本不在。
 */
describe('提案路径的来源（origin）', () => {
  let rootDir: string
  const LESSONS_PROPOSAL = {
    description: '教训提议',
    filePath: 'apps/cli/crsi-lessons.md',
    newContent: 'x',
    originalContent: '',
  }

  beforeEach(() => {
    // 合成 git 根：默认/交叉两条路径会从 `git rev-parse --show-toplevel` 读
    // `apps/cli/crsi-lessons.md`；拿真仓库文件当夹具会随工作区状态漂移，故给一棵小树。
    rootDir = mkdtempSync(join(tmpdir(), 'crsi-origin-root-'))
    mkdirSync(join(rootDir, 'apps', 'cli'), { recursive: true })
    writeFileSync(join(rootDir, 'apps', 'cli', 'crsi-lessons.md'), '## 教训: 合成\n正文\n')
    mockExecSync.mockReturnValue(`${rootDir}\n`)
    h.runCrsiModification.mockResolvedValue({ applied: true, phase: 'done', diff: 'DIFF' })
    h.setPendingDecisionTarget.mockClear()
    h.appendImprovement.mockClear()
    h.produceCrsiProposal.mockReturnValue(LESSONS_PROPOSAL)
    h.produceCrossoverProposal.mockResolvedValue(LESSONS_PROPOSAL)
    h.produceRuleProposal.mockReturnValue(LESSONS_PROPOSAL)
    h.readPendingLessons.mockReturnValue('## inbox: 合成\n正文\n')
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
    // 文件级 mock 不在本 describe 内泄漏：后续任何走到 propose 的用例应看到真身的行为（空提议）。
    h.produceCrsiProposal.mockReset()
    h.produceCrossoverProposal.mockReset()
    h.produceRuleProposal.mockReset()
    h.readPendingLessons.mockReset()
  })

  it('默认教训路径 ⇒ run 与 target 都带 lessons', async () => {
    const { content } = await getCommand('/crsi propose')!(mkProseCtx(), [])
    expect(content).toContain('✅')
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'lessons',
      proposalTokens: 0,
    })
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'lessons' }),
    )
  })

  it('--crossover ⇒ run 与 target 都带 crossover', async () => {
    const r = await getCommand('/crsi propose')!(mkProseCtx(), ['--crossover'])
    expect(r.content).toContain('✅') // 先钉住走到了沙箱：否则下面的 0 调用读起来像接线写错
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'crossover',
    })
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'crossover' }),
    )
  })

  it('--prose ⇒ 两段 target 都带 prose，测量记录也带 prose', async () => {
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'prose',
    })
    const proseTargets = h.setPendingDecisionTarget.mock.calls.filter(
      ([t]) => (t as { origin?: string }).origin === 'prose',
    )
    expect(proseTargets).toHaveLength(2) // 提议级 + 测量后覆盖
    const record = h.appendImprovement.mock.calls[0]?.[0] as { origin?: string }
    expect(record.origin).toBe('prose')
  })

  it('--pending ⇒ run 与 target 都带 pending', async () => {
    await getCommand('/crsi propose')!(mkProseCtx(), ['--pending'])
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'pending',
      proposalTokens: 0,
    })
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'pending' }),
    )
  })

  it('--rule ⇒ run 与 target 都带 rule', async () => {
    await getCommand('/crsi propose')!(mkProseCtx(), ['--rule'])
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'rule',
      proposalTokens: 0,
    })
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'rule' }),
    )
  })

  it('手工路径测量为 null ⇒ 提议级 target 仍带 manual', async () => {
    h.measure.mockResolvedValue(null)
    await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'manual',
      proposalTokens: 0,
    })
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'manual' }),
    )
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 按来源（origin）读数段
// ═══════════════════════════════════════════════════════════════

/**
 * 纪律（设计 §7）：分母为 0 印 `—` 不印 0%；n<5 按列各自判；无来源单列覆盖数。
 * 判据取真身 `summarizeByOrigin` / `rateWithCI`（刻意不 mock），只 mock 两份台账读取。
 */
const mkDecision = (over: Record<string, unknown>) => ({
  id: 'd',
  source: 'human',
  decision: 'approved',
  timestamp: '2026-12-12T00:00:00.000Z',
  ...over,
})
const mkMeasured = (over: Record<string, unknown>) => ({
  id: 'm',
  timestamp: '2026-12-12T00:00:00.000Z',
  skillName: 'research',
  changeSet: [],
  causal: true,
  baselineScores: [],
  postScores: [],
  deltaMean: 0,
  noise: 0,
  minEffect: 0,
  verdict: 'inconclusive',
  ...over,
})

describe('/crsi stats 的按来源段', () => {
  beforeEach(() => {
    h.readImprovements.mockReturnValue([])
    h.readDecisions.mockReturnValue([])
  })

  it('出表：prose 批准 2/3、闸门 1、改进 1/2；无测量的来源改进率印 —', async () => {
    h.readDecisions.mockReturnValue([
      mkDecision({ id: 'p1', origin: 'prose', outcome: 'merged' }),
      mkDecision({ id: 'p2', origin: 'prose', outcome: 'merged' }),
      mkDecision({ id: 'p3', origin: 'prose', decision: 'rejected' }),
      mkDecision({ id: 'pg', origin: 'prose', source: 'gate', decision: 'rejected' }),
      mkDecision({ id: 'l1', origin: 'lessons', outcome: 'merged' }),
    ])
    h.readImprovements.mockReturnValue([
      mkMeasured({ id: 'm1', origin: 'prose', verdict: 'improved' }),
      mkMeasured({ id: 'm2', origin: 'prose', verdict: 'regressed' }),
    ])

    const content = await runCrsiStats()
    expect(content).toContain('### 按来源（产出者）')
    // spec §七/§九：分母边界与裁决者分属必须段内明写。
    expect(content).toContain('分母 = 有裁定记录的提案')
    expect(content).toContain('两个裁决者')
    expect(content).toMatch(/\| prose \| 3 \| 2\/3 = 66\.7%/)
    expect(content).toMatch(/\| prose \|.*\| 1\/2 = 50\.0%/)
    // lessons 没有测量记录 ⇒ 改进率单元格是 —（不印 0.0%）。
    expect(content).toMatch(/\| lessons \| 1 \| [^|]+ \| [^|]+ \| 0 \| — \|/)
  })

  it('某来源人类裁定为 0 而只有测量 ⇒ 批准率与闸门拒绝都印 —', async () => {
    h.readImprovements.mockReturnValue([
      mkMeasured({ id: 'm1', origin: 'rule', verdict: 'improved' }),
      mkMeasured({ id: 'm2', origin: 'rule', verdict: 'inconclusive' }),
    ])
    const content = await runCrsiStats()
    // 空分母必须是 — 而不是 0/0 = 0.0%（全局 not.toContain 会误伤别段合法的零读数）。
    expect(content).toMatch(/\| rule \| 0 \| — \| — \| 2 \| 1\/2 = 50\.0%/)
    expect(content).not.toContain('0/0 =')
  })

  it('n<5 按列各自判：两侧都不足时两列都点名', async () => {
    h.readDecisions.mockReturnValue([
      mkDecision({ id: 'p1', origin: 'prose' }),
      mkDecision({ id: 'p2', origin: 'prose' }),
      mkDecision({ id: 'l1', origin: 'lessons' }),
    ])
    h.readImprovements.mockReturnValue([
      mkMeasured({ id: 'm1', origin: 'prose', verdict: 'improved' }),
    ])
    const content = await runCrsiStats()
    expect(content).toContain('样本不足，不比较来源')
    expect(content).toContain('批准率列')
    expect(content).toContain('改进率列')
  })

  it('批准率样本够而改进率不够 ⇒ 只点名改进率列', async () => {
    h.readDecisions.mockReturnValue(
      Array.from({ length: 6 }, (_, i) => mkDecision({ id: `p${i}`, origin: 'prose' })),
    )
    h.readImprovements.mockReturnValue([
      mkMeasured({ id: 'm1', origin: 'prose', verdict: 'improved' }),
    ])
    const content = await runCrsiStats()
    expect(content).toContain('改进率列')
    expect(content).not.toContain('批准率列')
  })

  it('无来源的旧记录只出现在覆盖行', async () => {
    h.readDecisions.mockReturnValue([mkDecision({ id: 'old' })])
    h.readImprovements.mockReturnValue([mkMeasured({ id: 'oldm' })])
    const content = await runCrsiStats()
    expect(content).toContain('无来源记录：决定 1 条、测量 1 条')
    // 只看「按来源（产出者）」段本身 —— 后面的策略臂 UCB 段会显式列出未试臂（缺席 ≠ 0）。
    const originSection = content.split('### 按来源（产出者）')[1]!.split('### 策略臂 UCB 诊断')[0]!
    expect(originSection).not.toMatch(
      /\| (lessons|rule|prose|crossover|pending|manual|integrate) \|/,
    )
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 逐题预测校准（S3Gym Self-Judging 可靠性，只读）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的逐题预测校准段', () => {
  const rec = (predictedFixes?: string[], fixedTasks?: string[]): unknown => ({
    id: `r-${Math.random()}`,
    timestamp: '2026-12-16T00:00:00.000Z',
    skillName: 's',
    changeSet: [],
    causal: true,
    baselineScores: [],
    postScores: [],
    deltaMean: 30,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(predictedFixes !== undefined ? { predictedFixes } : {}),
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
  })

  it('没有配对记录 ⇒ 明说缺席不是校准完美', async () => {
    h.readImprovements.mockReturnValue([rec(undefined, ['a']), rec()])
    const content = await runCrsiStats()
    expect(content).toContain('### 逐题预测校准（Self-Judging 可靠性，只读）')
    expect(content).toContain('暂无逐题预测校准读数')
    expect(content).toContain('缺席 ≠ 校准完美')
  })

  it('配对记录：命中 / 过度自信 / 欠自信与命中率分开报', async () => {
    h.readImprovements.mockReturnValue([rec(['a', 'b'], ['a']), rec(undefined, ['z']), rec()])
    const content = await runCrsiStats()
    expect(content).toContain('配对记录: 1 条（另有 1 条无预测、0 条缺实测、1 条无逐题读数')
    expect(content).toContain('预测修好 2 题次 · 命中 1 · 过度自信 1 · 欠自信 0')
    expect(content).toContain('命中率 1/2 = 50%')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 峰值后回落（只读，历史最佳检查点）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的峰值后回落段', () => {
  const rec = (id: string, timestamp: string, postScores: number[]): unknown => ({
    id,
    timestamp,
    skillName: 'research',
    changeSet: ['apps/cli/skills/research/SKILL.md'],
    causal: true,
    baselineScores: [0],
    postScores,
    deltaMean: postScores[0] ?? 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
  })

  it('历史最佳后连续 2 次低于峰值 ⇒ 只读提示 + 建议保留检查点', async () => {
    h.readImprovements.mockReturnValue([
      rec('a', '2026-12-16T00:00:00.000Z', [80]),
      rec('b', '2026-12-16T00:01:00.000Z', [50]),
      rec('c', '2026-12-16T00:02:00.000Z', [40]),
    ])
    const content = await runCrsiStats()
    expect(content).toContain('### 峰值后回落（只读，历史最佳检查点）')
    expect(content).toContain('历史最佳 80.0')
    expect(content).toContain('连续 2 次低于峰值')
    expect(content).toContain('最新 40.0，-40.0')
    expect(content).toContain('不改判定，不自动回退')
  })

  it('仍在上升 / 中间回到峰值 ⇒ 不打峰值后回落段', async () => {
    h.readImprovements.mockReturnValue([
      rec('a', '2026-12-16T00:00:00.000Z', [80]),
      rec('b', '2026-12-16T00:01:00.000Z', [50]),
      rec('c', '2026-12-16T00:02:00.000Z', [80]),
      rec('d', '2026-12-16T00:03:00.000Z', [90]),
    ])
    expect(await runCrsiStats()).not.toContain('峰值后回落')
  })

  afterEach(() => {
    h.readImprovements.mockReturnValue([])
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi stats —— 改变证据归因（Harness²，只读）
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的改变证据归因段', () => {
  const rec = (id: string, fixedTasks?: string[], brokenTasks?: string[]): unknown => ({
    id,
    timestamp: '2026-12-16T00:00:00.000Z',
    skillName: 's',
    changeSet: [],
    causal: true,
    baselineScores: [],
    postScores: [],
    deltaMean: 30,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...(fixedTasks !== undefined ? { fixedTasks } : {}),
    ...(brokenTasks !== undefined ? { brokenTasks } : {}),
  })

  it('没有逐题两臂读数 ⇒ 明说未归因而非无观测效果', async () => {
    h.readImprovements.mockReturnValue([rec('a'), rec('b', ['x'])])
    const content = await runCrsiStats()
    expect(content).toContain('### 改变证据归因（Harness²，只读）')
    expect(content).toContain('暂无可归因记录（2 条缺逐题两臂读数')
    expect(content).toContain('缺席 ≠ 无观测效果')
  })

  it('四类计数分开报，mixed 不冒充 confounded', async () => {
    h.readImprovements.mockReturnValue([
      rec('a', ['x'], []),
      rec('b', [], ['y']),
      rec('c', ['x'], ['y']),
      rec('d', [], []),
      rec('e'),
    ])
    const content = await runCrsiStats()
    expect(content).toContain('helped 1 · hurt 1 · mixed 1 · no-observed-effect 1')
    expect(content).toContain('另有 1 条缺逐题两臂读数，未归因')
    expect(content).toContain('不冒充 confounded')
  })
})

// ═══════════════════════════════════════════════════════════════
// 评估级联 / 预筛（AlphaEvolve / DGM）—— 跳过无 verdict、不进闸、回执落点
// ═══════════════════════════════════════════════════════════════

describe('评估级联预筛跳过', () => {
  const SCREENED = {
    kind: 'screened' as const,
    screen: {
      skillName: 'safe-coding',
      seed: 0,
      taskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
      passed: false,
      reason: 'all-no-output' as const,
      taskOutcomes: [
        { id: 'perf-safe-parse-positive', outcome: 'no-output' as const },
        { id: 'perf-safe-parse-int', outcome: 'no-output' as const },
      ],
      tokensUsed: 20,
      durationMs: 5,
    },
  }

  it('手工 /crsi modify：预筛未通过 ⇒ 不跑全量、不写改进记录、记 skipped 台账并打回执行', async () => {
    h.cascadeResult = SCREENED
    const result = await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    expect(h.measure).not.toHaveBeenCalled()
    expect(h.appendImprovement).not.toHaveBeenCalled()
    expect(h.appendCascadeSkip).toHaveBeenCalledTimes(1)
    expect(h.appendCascadeSkip).toHaveBeenCalledWith(
      expect.objectContaining({
        skipped: true,
        reason: 'all-no-output',
        outcome: 'failed',
        filePath: PROSE_FILE,
        origin: 'manual',
        tokensUsed: 20,
      }),
    )
    expect(result.content).toContain('⏭️ 评估级联：预筛未通过')
    expect(result.content).toContain('跳过全量测量（无 verdict；不进闸）')
  })

  it('prose /crsi propose --prose：预筛未通过 ⇒ 记 skipped 台账、方向诊断 screened、无 verdict', async () => {
    h.cascadeResult = SCREENED
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(h.measure).not.toHaveBeenCalled()
    expect(h.appendImprovement).not.toHaveBeenCalled()
    expect(h.setPendingVerdict).not.toHaveBeenCalled()
    expect(h.appendCascadeSkip).toHaveBeenCalledWith(
      expect.objectContaining({
        skipped: true,
        reason: 'all-no-output',
        filePath: PROSE_PROPOSAL.filePath,
        origin: 'prose',
      }),
    )
    expect(h.recordDirectionAttempt).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ diagnosis: 'screened' }),
    )
    expect(result.content).toContain('⏭️ 评估级联：预筛未通过')
  })

  it('通过预筛的测量记录带预筛出处（screenSeed / screenTaskIds / screenTokens）', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineTokens: [100, 100, 100],
      postTokens: [100, 100, 100],
    })
    await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    const record = h.appendImprovement.mock.calls[0]?.[0] as Record<string, unknown>
    expect(record.screenSeed).toBe(0)
    expect(record.screenTaskIds).toEqual(['perf-screen-a', 'perf-screen-b'])
  })
})

describe('/crsi stats 的评估级联段', () => {
  it('展示经预筛/未走级联记录与跳过台账计数、预筛 token（未报 usage 不冒充 0）', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-cas',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        causal: true,
        baselineScores: [50],
        postScores: [50],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        screenSeed: 0,
        screenTaskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
        screenTokens: 20,
      },
    ])
    h.readCascadeSkips.mockReturnValue([
      {
        id: 's-cas',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        filePath: PROSE_FILE,
        reason: 'all-no-output',
        outcome: 'failed',
        screenSeed: 0,
        screenTaskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
        taskOutcomes: [],
        skipped: true,
        durationMs: 5,
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 评估级联（AlphaEvolve / DGM，只读）')
      expect(content).toContain('全量测量: 1 条（经预筛 1 · 未走级联/旧记录 0）')
      expect(content).toContain('预筛跳过全量: 1 次（failed 1 · unmeasured 0）')
      expect(content).toContain('all-no-output 1')
      expect(content).toContain('记录侧 20（1 条报 usage）')
      expect(content).toContain('跳过台账侧 未测得（0 条报 usage，1 条未报）')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readCascadeSkips.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 证据新鲜度（RSI-Exam App. A）—— /crsi stats 只读段 + 各臂模型落账
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的证据新鲜度段', () => {
  it('已合并决定的测量仪器与当前仪器不同 ⇒ 列为复验候选（只列不重验）', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-new' })
    h.readDecisions.mockReturnValue([
      {
        id: 'r-stale-freshness',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath: PROSE_FILE,
        timestamp: '2026-12-18T00:00:00Z',
      },
    ])
    h.readImprovements.mockReturnValue([
      {
        id: 'r-stale-freshness',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        causal: true,
        baselineScores: [50],
        postScores: [50],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        model: 'model-old',
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 证据新鲜度（只读 · 复验候选）')
      expect(content).toContain('当前仪器: model model-new')
      expect(content).toContain('已合并决定: 1 条（有测量记录 1 · 无测量记录 0')
      expect(content).toContain('陈旧（复验候选） 1')
      expect(content).toContain('model model-old → 当前 model-new')
      expect(content).toContain('不自动重验、不改判定、不删除任何产物')
    } finally {
      h.readDecisions.mockReturnValue([])
      h.readImprovements.mockReturnValue([])
    }
  })

  it('测量记录用各臂观测到的模型（优先于注册表当前模型）', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineModel: 'arm-model',
      postModel: 'arm-model',
    })
    await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    const record = h.appendImprovement.mock.calls[0]?.[0] as Record<string, unknown>
    expect(record.model).toBe('arm-model')
    expect(record.baselineModel).toBe('arm-model')
    expect(record.postModel).toBe('arm-model')
  })
})

// ═══════════════════════════════════════════════════════════════
// 提案漏斗 + 端到端成本（RSI-Exam S1-4）
// ═══════════════════════════════════════════════════════════════

describe('提案侧/判题侧 token 落账与 /crsi stats 漏斗段', () => {
  it('手工 modify 路径记 proposalTokens: 0 与 judgeTokens: 0', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineTokens: [10],
      postTokens: [20],
      screenTokens: 5,
    })
    await getCommand('/crsi modify')!(mkProseCtx(), ['d', PROSE_FILE, '新正文'])
    const record = h.appendImprovement.mock.calls[0]?.[0] as Record<string, unknown>
    expect(record.proposalTokens).toBe(0)
    expect(record.judgeTokens).toBe(0)
    expect(h.setPendingDecisionTarget).toHaveBeenCalledWith(
      expect.objectContaining({ proposalTokens: 0 }),
    )
  })

  it('prose 路径把 produceProseProposal 报的 proposalTokens 带进测量记录与闸门 opts', async () => {
    h.produceProseProposal.mockResolvedValue({ ...PROSE_PROPOSAL, proposalTokens: 77 })
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineTokens: [10],
      postTokens: [20],
      screenTokens: 5,
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const record = h.appendImprovement.mock.calls[0]?.[0] as Record<string, unknown>
    expect(record.proposalTokens).toBe(77)
    expect(record.judgeTokens).toBe(0)
    const opts = h.runCrsiModification.mock.calls[0]?.[2] as Record<string, unknown>
    expect(opts.proposalTokens).toBe(77)
  })

  it('/crsi stats 渲染漏斗段与端到端每次 improved 成本', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readDecisions.mockReturnValue([
      {
        id: 'g-funnel',
        source: 'gate',
        decision: 'rejected',
        reason: 'blast radius 未声明：自修改必须枚举触及的全部代码路径。',
        timestamp: '2026-12-18T00:00:00Z',
      },
      {
        id: 'r-funnel',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        timestamp: '2026-12-18T00:01:00Z',
      },
    ])
    h.readImprovements.mockReturnValue([
      {
        id: 'r-funnel',
        timestamp: '2026-12-18T00:00:30Z',
        skillName: 'safe-coding',
        changeSet: [PROSE_FILE],
        causal: true,
        baselineScores: [50],
        postScores: [100],
        deltaMean: 50,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        baselineTokens: [100],
        postTokens: [50],
        screenTokens: 10,
        proposalTokens: 20,
        judgeTokens: 0,
      },
    ])
    h.readCascadeSkips.mockReturnValue([])
    h.readDirections.mockReturnValue([])
    h.readGeneralization.mockReturnValue([])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 提案漏斗（只读 · 不进任何 verdict / 闸门）')
      expect(content).toContain('闸门拒绝 1')
      expect(content).toContain('blast-radius 1')
      expect(content).toContain('invalid/no-credit: 1')
      expect(content).toContain('💸 端到端每次 improved 的 token: 180')
      expect(content).toContain('端到端完整读数 1/1 条')
      expect(content).toContain('判题 0（1 条已报 / 0 条未测）')
    } finally {
      h.readDecisions.mockReturnValue([])
      h.readImprovements.mockReturnValue([])
      h.readCascadeSkips.mockReturnValue([])
      h.readDirections.mockReturnValue([])
      h.readGeneralization.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// sealed/ood 暴露与查询记账（RSI-Exam S1-3）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的 sealed/ood 暴露记账段', () => {
  it('展示 sealed/ood 查询数、来源、按 skill 与决定 evalQueries 统计', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readExposures.mockReturnValue([
      {
        id: 'e1',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        pool: 'sealed',
        source: 'bench-sealed',
        taskIds: ['perf-safe-divide'],
        k: 1,
        disclosed: true,
        returnedToProposer: false,
      },
      {
        id: 'e2',
        timestamp: '2026-12-18T00:01:00Z',
        skillName: 'safe-coding',
        pool: 'ood',
        source: 'bench-ood',
        taskIds: ['ood-a', 'ood-b'],
        k: 1,
        disclosed: true,
        returnedToProposer: false,
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'd1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        evalQueries: 2,
        timestamp: '2026-12-18T00:02:00Z',
      },
      {
        id: 'd-old',
        source: 'human',
        decision: 'rejected',
        timestamp: '2026-12-18T00:03:00Z',
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### sealed/ood 暴露与查询记账（只读）')
      expect(content).toContain(
        'sealed queries: 1（n=1 tasks；读数一旦用于指导编辑就变成优化面的一部分）',
      )
      expect(content).toContain('ood queries: 1（n=2 tasks）')
      expect(content).toContain('来源: --sealed 1 · --ood 1 · --capture 的 sealed 旁证 0')
      expect(content).toContain('按 skill: safe-coding(sealed 1 · ood 1)')
      expect(content).toContain('交给提议者上下文: 0 条')
      expect(content).toContain('决定记录带 evalQueries: 1/2 条（1 条旧记录缺字段 —— 缺席 ≠ 0）')
      expect(content).toContain('其中 1 条在已有暴露之后做出（最高累计 2）')
    } finally {
      h.readExposures.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 机制审计链（survey §6 / RSI-Exam S3-2）—— /crsi stats 只读 join
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的机制审计链段', () => {
  it('把决定 / 测量 / 试用期 / handoff 按精确键 join，缺席写 missing', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readDecisions.mockReturnValue([
      {
        id: 'm1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        commitHash: 'abc1234',
        origin: 'prose',
        filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
        timestamp: '2026-12-18T00:02:00Z',
      },
      {
        id: 'proposal:orphan',
        source: 'gate',
        decision: 'rejected',
        reason: 'blast radius',
        timestamp: '2026-12-18T00:01:00Z',
      },
    ])
    h.readImprovements.mockReturnValue([
      {
        id: 'm1',
        timestamp: '2026-12-18T00:01:30Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
        causal: true,
        baselineScores: [40, 40, 40],
        postScores: [60, 60, 60],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        attemptDiff: 'x'.repeat(30),
        origin: 'prose',
      },
    ])
    h.readProbations.mockReturnValue([
      {
        id: 'p1',
        filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
        skillName: 'safe-coding',
        commitHash: 'abc1234',
        proposalId: 'm1',
        baselineScores: [60, 60, 60],
        checks: [60, 60, 60],
        poolSize: 17,
        verdict: 'improved',
        timestamp: '2026-12-18T00:03:00Z',
      },
    ])
    h.readHandoffs.mockReturnValue([
      {
        id: 'h1',
        timestamp: '2026-12-18T00:04:00Z',
        skillName: 'safe-coding',
        sinceCommit: 'abc1234',
        oldLessons: { count: 1, chars: 10 },
        newLessons: { count: 2, chars: 20, dirty: false },
        requested: 2,
        eligible: 2,
        measured: 4,
        k: 1,
        budgetExhausted: false,
        headroom: 'ok',
        pairs: [],
        aggregate: {
          meanDiff: 5,
          noise: 5,
          noiseUnestimated: false,
          minEffect: 20,
          verdict: 'not-better',
          tokensOld: 1,
          tokensNew: 2,
          tokenAccounting: 'full',
          damageOld: 0,
          damageNew: 0,
          damageDiff: 0,
        },
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 机制审计链（只读')
      expect(content).toContain('总 2 链')
      expect(content).toContain('diff 1/2')
      expect(content).toContain('测量 1/2')
      expect(content).toContain('决定 2/2')
      expect(content).toContain('试用期 1/2')
      expect(content).toContain('handoff 1/2')
      expect(content).toContain('试用期: improved（3 次检查）')
      expect(content).toContain('handoff: not-better（skill safe-coding，k=1）')
      expect(content).toContain('决定: gate rejected：blast radius')
      expect(content).toContain('试用期: missing → handoff: missing')
    } finally {
      h.readDecisions.mockReturnValue([])
      h.readImprovements.mockReturnValue([])
      h.readProbations.mockReturnValue([])
      h.readHandoffs.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 负结果登记 + 自适应停止提示（survey §6）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的负结果登记与自适应停止提示', () => {
  const rec = (i: number, over: Record<string, unknown> = {}) => ({
    id: `nr-${i}`,
    timestamp: `2026-12-18T04:0${i}:00.000Z`,
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
    causal: true,
    baselineScores: [40, 40, 40],
    postScores: [40, 40, 40],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    origin: 'prose',
    baselineTokens: [100],
    postTokens: [100],
    ...over,
  })

  it('渲染负结果登记；设了阈值且最近 k 次未 improved 时给出停止候选', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readImprovements.mockReturnValue([1, 2, 3, 4, 5].map((i) => rec(i)))
    h.readDecisions.mockReturnValue([
      {
        id: 'gate:x',
        source: 'gate',
        decision: 'rejected',
        origin: 'prose',
        filePath: 'apps/cli/skills/standard/safe-coding/SKILL.md',
        reason: 'blast radius',
        timestamp: '2026-12-18T04:10:00.000Z',
      },
    ])
    vi.stubEnv('MIPHAM_CRSI_STOP_PATIENCE', '5')
    vi.stubEnv('MIPHAM_CRSI_STOP_TOKEN_HINT', '500')
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 负结果登记（只读 · 按机制族 / 文件）')
      expect(content).toContain('按机制族: prose（测量 5')
      expect(content).toContain('闸门拒 1')
      expect(content).toContain('### 自适应停止提示（只读 · 绝不自动停止 / 不进闸门）')
      expect(content).toContain('skill「safe-coding」')
      expect(content).toContain('累计 token')
      expect(content).toContain('停止或切换机制族候选')
      expect(content).toContain('不自动停止')
    } finally {
      vi.unstubAllEnvs()
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })

  it('未设花费阈值时只出负结果登记，不出自适应停止提示', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readImprovements.mockReturnValue([1, 2, 3, 4, 5].map((i) => rec(i)))
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 负结果登记（只读 · 按机制族 / 文件）')
      expect(content).not.toContain('### 自适应停止提示')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 平台期逃脱读数 + 政策获取摊销 + 臂序平衡（RSI-Kernel 2612.33075）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的平台期逃脱读数与政策获取摊销', () => {
  it('渲染平台期段、政策获取摊销行与臂序平衡行（只读）', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    const base = (i: number, over: Record<string, unknown> = {}) => ({
      id: `pl-${i}`,
      timestamp: `2026-12-18T04:0${i}:00.000Z`,
      skillName: 'safe-coding',
      changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
      causal: true,
      baselineScores: [40, 40, 40],
      postScores: [40, 40, 40],
      deltaMean: 0,
      noise: 0,
      minEffect: 20,
      verdict: 'inconclusive',
      origin: 'prose',
      baselineTokens: [100],
      postTokens: [100],
      proposalTokens: 50,
      armOrder: 'abba',
      ...over,
    })
    h.readImprovements.mockReturnValue([
      base(0),
      base(1),
      base(2),
      base(3, { verdict: 'improved', deltaMean: 20, postScores: [60, 60, 60], origin: 'rule' }),
    ])
    h.readDecisions.mockReturnValue([])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain(
        '### 平台期逃脱读数（RSI-Kernel 2612.33075 RQ2，只读 · 未判定 · 不进闸门）',
      )
      expect(content).toContain('平台期 1 个: 逃脱 1')
      expect(content).toContain('逃脱（步数 4 · 来源 rule）')
      expect(content).toContain('政策获取成本摊销')
      expect(content).toContain('每次约 50 token')
      expect(content).toContain('臂序平衡（ABBA 配对，只读）')
      expect(content).toContain('4 条带臂序标识')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 技能散文激活 / 如实用法（S3-3）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的技能散文激活 / 如实用法段', () => {
  it('分开报 activated 与 benefit，并显示条款摘要与失败签名变化', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readImprovements.mockReturnValue([
      {
        id: 'ce-1',
        timestamp: '2026-12-18T06:01:00.000Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
        causal: true,
        baselineScores: [40, 40, 40],
        postScores: [60, 60, 60],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        clauseEffect: {
          clauseLines: 1,
          clauseChars: 12,
          clauseHash: '0123456789abcdef',
          activated: true,
          baselineWrongSeen: 0.25,
          postWrongSeen: 0.05,
          wrongSeenDelta: -0.2,
          benefit: 'benefited',
        },
      },
      {
        id: 'ce-old',
        timestamp: '2026-12-18T06:00:00.000Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
        causal: true,
        baselineScores: [40, 40, 40],
        postScores: [40, 40, 40],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 技能散文激活 / 如实用法（只读）')
      expect(content).toContain('激活: activated 1 / not-activated 0')
      expect(content).toContain('另有 1 条缺字段 —— 未测得')
      expect(content).toContain('benefited 1 · worsened 0 · unchanged 0 · unmeasured 0')
      expect(content).toContain('activated 但未 benefited: 0 条')
      expect(content).toContain('clause 1 行 / 12 字符（#0123456789abcdef）')
      expect(content).toContain('wrong/seen 25.0% → 5.0%（Δ -20.0pp）· benefited')
      expect(content).toContain('不判定、不进闸门')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 信号收件箱独立事故证据（S1-8）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的信号收件箱段', () => {
  it('展示 occurrences 与 distinctTasks（缺席写未测得）', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readSignals.mockReturnValue([
      {
        category: 'timeout',
        title: 'Bash 超时',
        severity: 'warning',
        suggestion: 's',
        evidence: ['e'],
        occurrences: 3,
        distinctTasks: ['task-a', 'task-b'],
      },
      {
        category: 'search',
        title: '旧信号',
        severity: 'critical',
        suggestion: 's',
        evidence: ['e'],
        occurrences: 1,
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 信号收件箱（只读 · 独立事故证据）')
      expect(content).toContain(
        '信号 2 条：ready 2 · belowThreshold 0 · 带 distinctTasks 1 · 缺 distinctTasks 1',
      )
      expect(content).toContain(
        '[timeout] Bash 超时: occurrences 3 · distinctTasks 2（task-a, task-b） · ready',
      )
      expect(content).toContain('[search] 旧信号: occurrences 1 · distinctTasks 未测得 · ready')
      expect(content).toContain('门槛（≥2 次复现）与逐字 critical 豁免不变')
    } finally {
      h.readSignals.mockReset()
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 真实会话失败信号（只读）—— /crsi stats 只读段
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的真实会话失败信号段', () => {
  it('渲染只读会话失败信号且不回显原始错误文本', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.collectSessionFailureSignals.mockReturnValueOnce({
      report: {
        sessions: 3,
        affectedSessions: 2,
        failures: 4,
        unknownOutcomes: 1,
        signals: [
          {
            failureClass: 'timeout',
            toolName: 'Bash',
            count: 4,
            sessionCount: 2,
            problemKey: 'session-failure:timeout:Bash',
            title: '会话工具失败：Bash（timeout）',
            suggestion: '为慢调用设置显式超时或拆分任务',
            evidence: ['4 次失败 / 2 个会话'],
          },
        ],
      },
      skippedFiles: 1,
      skippedLines: 2,
    })
    const content = (await getCommand('/crsi stats')!(ctx, [])).content
    expect(content).toContain('### 真实会话失败信号（只读 · 来自 session logs）')
    expect(content).toContain(
      '读取 3 个会话：4 次失败信号（涉及 2 个会话；未知结果 1 不计）· 1 个工具 · 1 类',
    )
    expect(content).toContain('[timeout] Bash: 4 次 / 2 会话')
    expect(content).toContain('跳过: 1 个文件、2 行无法解析')
    expect(content).toContain('只读：不写入信号收件箱、不进任何闸门')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --session-failures —— 显式 opt-in 使用真实会话失败信号
// ═══════════════════════════════════════════════════════════════

describe('/crsi propose --session-failures', () => {
  const SIGNALS: SessionFailureSignal[] = [
    {
      failureClass: 'safety-block',
      toolName: 'Bash',
      count: 28,
      sessionCount: 13,
      problemKey: 'session-failure:safety-block:Bash',
      title: '会话工具失败：Bash（safety-block）',
      suggestion: '确认命令意图；安全拦截通常需人工执行',
      evidence: ['28 次失败 / 13 个会话'],
    },
    {
      failureClass: 'file-not-found',
      toolName: 'Glob',
      count: 13,
      sessionCount: 1,
      problemKey: 'session-failure:file-not-found:Glob',
      title: '会话工具失败：Glob（file-not-found）',
      suggestion: '确认文件/路径存在，或先 Glob/Read 定位',
      evidence: ['13 次失败 / 1 个会话'],
    },
    {
      failureClass: 'tool-error',
      toolName: 'Edit',
      count: 5,
      sessionCount: 3,
      problemKey: 'session-failure:tool-error:Edit',
      title: '会话工具失败：Edit（tool-error）',
      suggestion: '人工检查该工具失败模式',
      evidence: ['5 次失败 / 3 个会话'],
    },
  ]
  const REPORT = {
    report: {
      sessions: 5,
      affectedSessions: 3,
      failures: 41,
      unknownOutcomes: 0,
      signals: SIGNALS,
    },
    skippedFiles: 0,
    skippedLines: 0,
  }
  const PROPOSAL = {
    description: '教训提议',
    filePath: 'apps/cli/crsi-lessons.md',
    newContent: 'x',
    originalContent: '',
  }

  it('把会话失败信号送进 producer，而不是依赖收件箱/会话洞察', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce(REPORT)
    h.produceCrsiProposal.mockReturnValueOnce(PROPOSAL)
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--session-failures'])
    expect(result.content).toContain('✅ 已生成教训并跑过测试')
    const passed = h.produceCrsiProposal.mock.calls.at(-1)![0] as Array<{
      category: string
      description: string
      autoApplicable?: boolean
      problemKey?: string
    }>
    expect(passed.map((i) => i.description)).toEqual([
      '会话工具失败：Glob（file-not-found）',
      '会话工具失败：Edit（tool-error）',
    ])
    expect(passed[0]).toMatchObject({
      category: 'session-failure',
      autoApplicable: true,
      problemKey: 'session-failure:file-not-found:Glob',
    })
  })

  it('默认跳过策略/预期类；显式 --class 才包含', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce(REPORT)
    h.produceCrsiProposal.mockReturnValueOnce(PROPOSAL)
    await getCommand('/crsi propose')!(mkProseCtx(), [
      '--session-failures',
      '--class',
      'safety-block',
    ])
    const passed = h.produceCrsiProposal.mock.calls.at(-1)![0] as Array<{
      description: string
    }>
    expect(passed.map((i) => i.description)).toEqual(['会话工具失败：Bash（safety-block）'])
  })

  it('--list 只列出候选与跳过说明，不调用 producer', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce(REPORT)
    h.produceCrsiProposal.mockClear()
    const result = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--session-failures',
      '--list',
    ])
    expect(result.content).toContain('会话失败信号候选')
    expect(result.content).toContain('[file-not-found] Glob: 13 次 / 1 会话')
    expect(result.content).toContain('已跳过 1 条策略/预期类信号')
    expect(result.content).toContain('未生成任何修改')
    expect(h.produceCrsiProposal).not.toHaveBeenCalled()
  })

  it('支持 --class 与 --tool 精确过滤', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce(REPORT)
    h.produceCrsiProposal.mockReturnValueOnce(PROPOSAL)
    await getCommand('/crsi propose')!(mkProseCtx(), [
      '--session-failures',
      '--class',
      'file-not-found',
      '--tool',
      'Glob',
    ])
    const passed = h.produceCrsiProposal.mock.calls.at(-1)![0] as Array<{
      description: string
    }>
    expect(passed.map((i) => i.description)).toEqual(['会话工具失败：Glob（file-not-found）'])
  })

  it('--session-failures 与 --prose 组合时无论标志顺序都走 prose 路径', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce(REPORT)
    h.produceCrsiProposal.mockClear()
    h.produceProseProposal.mockClear()
    const result = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--session-failures',
      '--prose',
    ])
    expect(result.content).toContain('已生成散文提议')
    expect(h.produceProseProposal).toHaveBeenCalled()
    expect(h.produceCrsiProposal).not.toHaveBeenCalled()
  })

  it('无匹配时明确报错且不调用 producer', async () => {
    h.collectSessionFailureSignals.mockReturnValueOnce({
      ...REPORT,
      report: { ...REPORT.report, signals: [] },
    })
    h.produceCrsiProposal.mockClear()
    const result = await getCommand('/crsi propose')!(mkProseCtx(), [
      '--session-failures',
      '--class',
      'timeout',
    ])
    expect(result.content).toContain('没有匹配的会话失败信号')
    expect(result.content).toContain('可用类别: 无')
    expect(h.produceCrsiProposal).not.toHaveBeenCalled()
  })
})

// ═══════════════════════════════════════════════════════════════
// 失败机制地图（N1，EnvOpt TBM 类比）—— /crsi stats 只读段 + prose 先验
// ═══════════════════════════════════════════════════════════════

describe('/crsi stats 的失败机制地图段与 prose 先验接线', () => {
  it('stats 渲染跨台账机制与来源链接', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readSignals.mockReturnValue([
      {
        category: 'timeout',
        title: 'Bash 超时',
        severity: 'warning',
        suggestion: '加 timeout',
        evidence: ['e'],
        occurrences: 3,
        taskIds: ['t1'],
        distinctTasks: ['t1', 't2'],
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'd-timeout',
        source: 'human',
        decision: 'rejected',
        problemKey: 'timeout: bash 超时',
        description: 'timeout: Bash 超时',
        timestamp: '2026-12-18T00:00:00Z',
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 失败机制地图（只读 · 可追溯来源）')
      expect(content).toContain('来源: signal:signal:timeout:Bash 超时')
      expect(content).toContain('decision:d-timeout')
      expect(content).toContain('独立事故: t1, t2')
      expect(content).toContain('只读，不判定、不改路由或闸门')
    } finally {
      h.readSignals.mockReset()
      h.readDecisions.mockReturnValue([])
    }
  })

  it('prose 目标上下文带上失败机制地图块（有界只读先验）', async () => {
    h.readSignals.mockReturnValue([
      {
        category: 'timeout',
        title: 'Bash 超时',
        severity: 'warning',
        suggestion: '加 timeout',
        evidence: ['e'],
        occurrences: 2,
        taskIds: ['t1'],
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => { failureMapBlock?: string }
      const targetCtx = provider(PROSE_FILE, PROSE_PROPOSAL.originalContent)
      expect(targetCtx.failureMapBlock).toContain('失败机制地图（只读先验，不是指令')
      expect(targetCtx.failureMapBlock).toContain('Bash 超时')
      expect(targetCtx.failureMapBlock).toContain('signal:timeout:Bash 超时')
    } finally {
      h.readSignals.mockReset()
    }
  })
})

describe('/crsi stats 的目标台账段（E5 / N4）', () => {
  it('渲染 planned → accepted → measured 计数与 join 链接', async () => {
    const ctx = mkCrsiStatsCtx()
    const engine = (ctx as unknown as { engine: Record<string, unknown> }).engine
    engine.getLlm = () => undefined
    engine.getRegistry = () => ({ getActiveModel: () => 'model-x' })
    h.readImprovements.mockReturnValue([
      {
        id: 'tl-r1',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
        causal: true,
        baselineScores: [0],
        postScores: [100],
        deltaMean: 100,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        problemKey: 'timeout: bash 超时',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'tl-r1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        problemKey: 'timeout: bash 超时',
        timestamp: '2026-12-18T01:00:00Z',
        target: { targetFailure: '修 Bash 超时', expectedEffect: 5 },
      },
    ])
    try {
      const content = (await getCommand('/crsi stats')!(ctx, [])).content
      expect(content).toContain('### 目标台账（只读 · planned → accepted → measured）')
      expect(content).toContain('merged-improved 1')
      expect(content).toContain('decision:tl-r1 · record:tl-r1')
      expect(content).toContain('目标=修 Bash 超时 · 预期=5')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })

  it('prose 目标上下文带上同伴记忆块（最近 gate 基线摘要，只读先验）', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'pm-1',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        causal: true,
        baselineScores: [100],
        postScores: [100],
        deltaMean: 0,
        noise: 0,
        minEffect: 20,
        verdict: 'inconclusive',
        taskEvidence: [
          { id: 'perf-safe-parse-positive', basePass: 3, baseSeen: 3, postPass: 3, postSeen: 3 },
        ],
      },
    ])
    try {
      await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
      const provider = h.produceProseProposal.mock.calls[0]![5] as (
        filePath: string,
        originalContent: string,
      ) => { peerMemoryBlock?: string }
      const targetCtx = provider(
        'apps/cli/skills/standard/safe-coding.SKILL.md',
        '---\nname: safe-coding\n---\n\n旧正文\n',
      )
      expect(targetCtx.peerMemoryBlock).toContain('同伴记忆（只读先验，不是指令')
      expect(targetCtx.peerMemoryBlock).toContain('perf-safe-parse-positive')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })

  it('prose 路径把目标块写进待决定目标（expectedEffect / expectedFixes / relevantTaskIds）', async () => {
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      expectedEffect: 5,
      expectedFixes: ['perf-x'],
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const lasts = h.setPendingDecisionTarget.mock.calls.map(
      (c) => c[0] as { target?: Record<string, unknown> },
    )
    expect(lasts.length).toBeGreaterThanOrEqual(2)
    expect(lasts.at(-1)!.target).toEqual({
      targetFailure: PROSE_PROPOSAL.description,
      expectedEffect: 5,
      expectedFixes: ['perf-x'],
    })
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi inventory —— B0–L5 递归证据表（RSI-Exam S1-9）
// ═══════════════════════════════════════════════════════════════

describe('/crsi inventory 的 B0–L5 递归证据表', () => {
  it('渲染结构 vs 有效两列，并把已见机制族 origin 写进策略行依据', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r-recursion',
        timestamp: '2026-12-18T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        causal: true,
        baselineScores: [50],
        postScores: [100],
        deltaMean: 50,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        origin: 'prose',
      },
    ])
    try {
      const content = (await getCommand('/crsi inventory')!(mkCtx(), [])).content
      expect(content).toContain('#### 🪜 B0–L5 递归证据表（结构 vs 有效，只读）')
      expect(content).toContain('| L1 执行（sandbox / modify） | structural | effective |')
      expect(content).toContain('已见机制族 origin: prose')
      expect(content).toContain('| L3 经验选择（收件箱过滤） | partial | unmeasured |')
      expect(content).toContain('更高层级 ≠ 更好的改进过程')
      expect(content).toContain('sandbox/modify 模块在位（静态存在；非调用计数）')
      expect(content).toContain('不是调用次数或激活证据')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --prose —— 测量记录写入 clauseEffect（S3-3）
// ═══════════════════════════════════════════════════════════════

describe('/crsi propose --prose 记录 clauseEffect', () => {
  it('把新增条款与两臂失败签名变化写进改进记录（只读字段）', async () => {
    h.appendImprovement.mockClear()
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineComposition: { passed: 8, wrong: 2, truncated: 0, uncertain: 0, seen: 10 },
      postComposition: { passed: 9, wrong: 1, truncated: 0, uncertain: 0, seen: 10 },
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const record = h.appendImprovement.mock.calls.at(-1)?.[0] as {
      clauseEffect?: {
        clauseLines: number
        activated: boolean
        baselineWrongSeen: number | null
        postWrongSeen: number | null
        wrongSeenDelta: number | null
        benefit: string
      }
    }
    expect(record.clauseEffect).toBeDefined()
    expect(record.clauseEffect!.clauseLines).toBe(1)
    expect(record.clauseEffect!.activated).toBe(true)
    expect(record.clauseEffect!.baselineWrongSeen).toBeCloseTo(0.2)
    expect(record.clauseEffect!.postWrongSeen).toBeCloseTo(0.1)
    expect(record.clauseEffect!.wrongSeenDelta).toBeCloseTo(-0.1)
    expect(record.clauseEffect!.benefit).toBe('benefited')
  })
})

// ═══════════════════════════════════════════════════════════════
// /crsi propose --prose —— 泛化声明带到待决定目标（S1-7）
// ═══════════════════════════════════════════════════════════════

// E4 提案声明检查：批准回执展示 manifest 带出的结果（只读、不进闸门）。
describe('提案声明检查的批准回执接线（E4）', () => {
  it('pending manifest 有 proposalChecks ⇒ 回执展示汇总与明细', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'improved',
      proposalChecks: [
        { kind: 'contrast', taskId: 'perf-a', status: 'satisfied', detail: '对比题 perf-a: ok' },
      ],
    })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('🧪 提案声明检查（只读 · 未判定，不进闸门）')
    expect(result.content).toContain('对比题 satisfied 1 / violated 0 / unmeasured 0')
    expect(result.content).toContain('- 对比题 perf-a: ok')
  })

  it('没有 proposalChecks ⇒ 整段不打（缺席 ≠ 空声明）', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('提案声明检查')
  })
})

describe('/crsi propose --prose 的提案声明（E4）', () => {
  const SAMPLE_WITH_EVIDENCE = {
    ...SAMPLE,
    taskEvidence: [
      { id: 'perf-a', basePass: 0, baseSeen: 3, postPass: 3, postSeen: 3 },
      { id: 'perf-b', basePass: 3, baseSeen: 3, postPass: 1, postSeen: 3 },
    ],
  }

  it('声明进入提案 / pending target / 测量记录，回执展示评估结果', async () => {
    h.measure.mockResolvedValue(SAMPLE_WITH_EVIDENCE)
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      contrastTaskIds: ['perf-b'],
      mechanismChecks: [{ taskId: 'perf-a', metric: 'delta', op: '>=', value: 50 }],
    })
    h.setPendingDecisionTarget.mockClear()
    h.runCrsiModification.mockClear()
    h.appendImprovement.mockClear()
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('🧪 提案声明检查（只读 · 未判定，不进闸门）')
    expect(result.content).toContain('机制检查 satisfied 1 / violated 0 / unmeasured 0')
    expect(result.content).toContain('- 对比题 perf-b: 基线 100.0% → 改动后 33.3%（下降）')

    const proposalArg = (h.runCrsiModification.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >
    expect(proposalArg.contrastTaskIds).toEqual(['perf-b'])
    expect(proposalArg.mechanismChecks).toEqual([
      { taskId: 'perf-a', metric: 'delta', op: '>=', value: 50 },
    ])
    const calls = h.setPendingDecisionTarget.mock.calls.map((c) => c[0]) as Array<
      Record<string, unknown>
    >
    for (const c of calls) {
      expect(c.contrastTaskIds).toEqual(['perf-b'])
      expect(c.mechanismChecks).toEqual([
        { taskId: 'perf-a', metric: 'delta', op: '>=', value: 50 },
      ])
    }
    const record = h.appendImprovement.mock.calls.at(-1)![0] as Record<string, unknown>
    expect(record.contrastTaskIds).toEqual(['perf-b'])
    expect(record.mechanismChecks).toEqual([
      { taskId: 'perf-a', metric: 'delta', op: '>=', value: 50 },
    ])
    expect(record.proposalChecks).toEqual([
      expect.objectContaining({ kind: 'contrast', taskId: 'perf-b', status: 'violated' }),
      expect.objectContaining({ kind: 'mechanism', taskId: 'perf-a', status: 'satisfied' }),
    ])
  })

  it('未声明 ⇒ 不写键、回执不打检查段', async () => {
    h.setPendingDecisionTarget.mockClear()
    h.runCrsiModification.mockClear()
    h.appendImprovement.mockClear()
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).not.toContain('提案声明检查')
    const proposalArg = (h.runCrsiModification.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >
    expect('contrastTaskIds' in proposalArg).toBe(false)
    expect('mechanismChecks' in proposalArg).toBe(false)
    const record = h.appendImprovement.mock.calls.at(-1)![0] as Record<string, unknown>
    expect('proposalChecks' in record).toBe(false)
  })
})

describe('/crsi propose --prose 的泛化声明', () => {
  it('proposal.generalizationPlan 进入 setPendingDecisionTarget（测量后覆盖的目标也带）', async () => {
    h.setPendingDecisionTarget.mockClear()
    h.produceProseProposal.mockResolvedValue({
      ...PROSE_PROPOSAL,
      generalizationPlan: '留出复验；仅可见增益即拒绝',
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const calls = h.setPendingDecisionTarget.mock.calls.map((c) => c[0]) as Array<{
      id: string
      generalizationPlan?: string
    }>
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(calls[0]!.generalizationPlan).toBe('留出复验；仅可见增益即拒绝')
    expect(calls.at(-1)!.generalizationPlan).toBe('留出复验；仅可见增益即拒绝')
    expect(calls.at(-1)!.id).not.toBe(calls[0]!.id)
  })

  it('proposal 没有泛化声明时目标不写该键', async () => {
    h.setPendingDecisionTarget.mockClear()
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    const calls = h.setPendingDecisionTarget.mock.calls.map((c) => c[0]) as Array<
      Record<string, unknown>
    >
    for (const c of calls) expect('generalizationPlan' in c).toBe(false)
  })
})

// K4 token 效率：批准回执与两侧测量回执（手工 / prose）都展示 tokens/已解决题次。
describe('token 效率读数的回执接线（K4）', () => {
  const EFF = {
    baselineTokens: 600,
    postTokens: 150,
    baselineSolved: 2,
    postSolved: 5,
    baselineTokensPerSolved: 300,
    postTokensPerSolved: 30,
    baselineTruncated: 1,
    postTruncated: 0,
  }

  it('批准回执：pending manifest 带 tokenEfficiency ⇒ 打出只读读数', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved', tokenEfficiency: EFF })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('⛽ token 效率（只读 · 未判定）')
    expect(result.content).toContain('基线 600 tokens / 2 解决题次 = 300.0 tokens/解决题次')
    expect(result.content).toContain('共同输出 token 上限分数：未测得')
  })

  it('批准回执：无 tokenEfficiency ⇒ 整行不打', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).not.toContain('token 效率')
  })

  it('prose 测量回执打出 token 效率读数', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineTokens: [100, 100, 100],
      postTokens: [50, 50, 50],
      taskEvidence: [{ id: 'perf-a', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 }],
    })
    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(result.content).toContain('⛽ token 效率（只读 · 未判定）')
    expect(result.content).toContain('基线 300 tokens / 1 解决题次 = 300.0 tokens/解决题次')
    expect(result.content).toContain('改动后 150 tokens / 3 解决题次 = 50.0 tokens/解决题次')
  })

  it('手工 modify 测量回执同样打出 token 效率读数（两条路径都接）', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineTokens: [100, 100, 100],
      postTokens: [50, 50, 50],
      taskEvidence: [{ id: 'perf-a', basePass: 1, baseSeen: 3, postPass: 3, postSeen: 3 }],
    })
    const result = await getCommand('/crsi modify')!(mkProseCtx(), [
      'd',
      PROSE_FILE,
      '- never modify any file',
    ])
    expect(result.content).toContain('⛽ token 效率（只读 · 未判定）')
    expect(result.content).toContain('改动后 150 tokens / 3 解决题次 = 50.0 tokens/解决题次')
  })
})

// E4 一次性新鲜确认：只对「正向但落在噪声内」的 inconclusive 初始测量重测一批。
describe('新鲜确认命令（E4 /crsi modify --fresh）', () => {
  const MOD = {
    id: 'mod-fresh',
    description: '修 skill',
    filePath: PROSE_FILE,
    originalContent: 'old',
    newContent: 'new',
    timestamp: '2026-12-18T00:00:00Z',
  }
  const INCONCLUSIVE_POSITIVE = {
    verdict: 'inconclusive',
    deltaMean: 7,
    noise: 0,
    minEffect: 20,
    initialScores: { baselineScores: SAMPLE.baselineScores, postScores: SAMPLE.postScores },
  }

  it('正向 inconclusive 初始测量 ⇒ 跑新采样并展示初始 + 新鲜两批', async () => {
    h.getPendingModification.mockReturnValueOnce(MOD)
    h.getPendingMeasurement.mockReturnValue(INCONCLUSIVE_POSITIVE)
    h.recordPendingFreshConfirmation.mockClear()
    h.appendFreshConfirmation.mockClear()
    const result = await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])
    expect(result.content).toContain('🔁 新鲜确认（一次性 · 只读）')
    expect(result.content).toContain('初始 inconclusive（delta 7.0，阈值 20.0）')
    expect(result.content).toContain('新鲜 inconclusive（delta 7.0，阈值 20.0）')
    expect(result.content).toContain('不改判定/闸门')
    expect(h.recordPendingFreshConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        initial: expect.objectContaining({ verdict: 'inconclusive', deltaMean: 7, minEffect: 20 }),
        fresh: expect.objectContaining({
          verdict: 'inconclusive',
          deltaMean: 7,
          baselineScores: SAMPLE.baselineScores,
          postScores: SAMPLE.postScores,
        }),
      }),
    )
    expect(h.appendFreshConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: PROSE_FILE, initial: expect.any(Object) }),
    )
  })

  it('新鲜批次与初始不一致时只警示，不改写入闸门', async () => {
    h.getPendingModification.mockReturnValueOnce(MOD)
    h.getPendingMeasurement.mockReturnValue(INCONCLUSIVE_POSITIVE)
    // 新采样大幅负向（regressed）：delta -50，噪声 0 ⇒ minEffect 20
    h.measure.mockResolvedValueOnce({
      skillName: 'research',
      baselineScores: [50, 50, 50],
      postScores: [0, 0, 0],
    })
    const result = await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])
    expect(result.content).toContain('新鲜 regressed（delta -50.0，阈值 20.0）')
    expect(result.content).toContain('两批 verdict 不一致')
    expect(result.content).toContain('不改写入闸门')
    expect(result.content).not.toContain('禁止固化')
  })

  it('非正向 / 非 inconclusive ⇒ 拒绝新鲜确认且不测量', async () => {
    h.getPendingModification.mockReturnValue(MOD)
    for (const m of [
      { verdict: 'inconclusive', deltaMean: 0 },
      { verdict: 'inconclusive', deltaMean: -5 },
      { verdict: 'inconclusive' },
      { verdict: 'improved', deltaMean: 30 },
      { verdict: 'regressed', deltaMean: -30 },
    ]) {
      h.getPendingMeasurement.mockReturnValue(m)
      h.measure.mockClear()
      const result = await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])
      expect(result.content).toContain('只用于「正向但落在噪声内」')
      expect(h.measure).not.toHaveBeenCalled()
    }
  })

  it('已有 freshConfirmation ⇒ 一次性拒绝；无待批准修改/读数 ⇒ 明确报缺', async () => {
    h.getPendingModification.mockReturnValueOnce(MOD)
    h.getPendingMeasurement.mockReturnValue({
      ...INCONCLUSIVE_POSITIVE,
      freshConfirmation: {
        timestamp: 't',
        initial: { verdict: 'inconclusive' },
        fresh: {
          verdict: 'inconclusive',
          deltaMean: 1,
          noise: 0,
          minEffect: 20,
          baselineScores: [0],
          postScores: [1],
        },
      },
    })
    expect((await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])).content).toContain(
      '已做过一次新鲜确认',
    )

    h.getPendingModification.mockReturnValueOnce(null)
    expect((await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])).content).toContain(
      '没有待批准的修改',
    )

    h.getPendingModification.mockReturnValueOnce(MOD)
    h.getPendingMeasurement.mockReturnValue(null)
    expect((await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])).content).toContain(
      '没有待批准测量的读数',
    )
  })

  it('预筛跳过 / 未测到 ⇒ 不写入新鲜确认、保留初始判定', async () => {
    h.getPendingModification.mockReturnValue(MOD)
    h.getPendingMeasurement.mockReturnValue(INCONCLUSIVE_POSITIVE)
    h.recordPendingFreshConfirmation.mockClear()
    h.cascadeResult = {
      kind: 'screened',
      screen: {
        skillName: 'research',
        seed: 0,
        taskIds: ['t'],
        passed: false,
        reason: 'all-no-output',
        taskOutcomes: [{ id: 't', outcome: 'no-output' }],
        tokensUsed: 5,
        durationMs: 1,
      },
    }
    const screened = await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])
    expect(screened.content).toContain('新鲜确认未进行：预筛跳过')
    expect(h.recordPendingFreshConfirmation).not.toHaveBeenCalled()

    h.cascadeResult = {
      kind: 'unmeasured',
      screen: {
        skillName: 'research',
        seed: 0,
        taskIds: ['t'],
        passed: true,
        taskOutcomes: [],
        durationMs: 1,
      },
    }
    const unmeasured = await getCommand('/crsi modify')!(mkProseCtx(), ['--fresh'])
    expect(unmeasured.content).toContain('未测到')
    expect(h.recordPendingFreshConfirmation).not.toHaveBeenCalled()
  })

  it('批准回执展示 pending manifest 里的新鲜确认（只读）', async () => {
    h.getPendingMeasurement.mockReturnValue({
      verdict: 'inconclusive',
      deltaMean: 7,
      minEffect: 20,
      freshConfirmation: {
        timestamp: 't',
        initial: { verdict: 'inconclusive', deltaMean: 7, minEffect: 20 },
        fresh: {
          verdict: 'inconclusive',
          deltaMean: 6,
          noise: 0,
          minEffect: 20,
          baselineScores: [0],
          postScores: [1],
        },
      },
    })
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('🔁 新鲜确认（一次性 · 只读）')
    expect(result.content).toContain('初始 inconclusive（delta 7.0，阈值 20.0）')
  })
})

// ═══════════════════════════════════════════════════════════════
// E7 / A6 / E3 / --from / N5 落地接线
// ═══════════════════════════════════════════════════════════════

describe('E3 prose 预筛透传 scaffoldChange 声明', () => {
  it('produceProseProposal 返回 scaffoldChange ⇒ prefilterProposal 收到 scaffoldDeclaration', async () => {
    h.produceProseProposal.mockResolvedValueOnce({
      ...PROSE_PROPOSAL,
      scaffoldChange: '新增 Verification 小节',
    })
    await getCommand('/crsi propose')!(mkProseCtx(), ['--prose'])
    expect(h.prefilterProposal).toHaveBeenCalled()
    const arg = (h.prefilterProposal.mock.calls.at(-1) as unknown[])[0] as Record<string, unknown>
    expect(arg.scaffoldDeclaration).toBe('新增 Verification 小节')
  })
})

describe('/crsi modify --from（归档版本分支）', () => {
  it('从 decisionId 解析归档内容：测量基线=归档内容、lineage.parentId=基点、回执说明分支', async () => {
    h.resolveBranchBase.mockReturnValueOnce({
      ok: true,
      commit: 'abcdef1234567',
      parentId: 'dec-1',
      decisionId: 'dec-1',
      content: '---\nname: research\n---\n\nARCHIVED BASE\n',
    })
    h.readDecisions.mockReturnValue([])
    const result = await getCommand('/crsi modify')!(mkProseCtx(), [
      '--from',
      'dec-1',
      'branch',
      PROSE_FILE,
      'BRANCHED',
    ])
    expect(result.content).toContain('分支基点: dec-1 → commit abcdef1234567（parentId dec-1）')
    expect(result.content).toContain('测量基线=归档版本内容')
    // 闸门路径也带显式分支父节点（拒绝决定沿用同一谱系基点）
    const gateProposal = (h.runCrsiModification.mock.calls.at(-1) as unknown[])[0] as Record<
      string,
      unknown
    >
    expect(gateProposal.branchParentId).toBe('dec-1')
    // 测量收到的 originalContent 是归档内容，不是 HEAD
    const measured = (h.measure.mock.calls.at(-1) as unknown[])[1] as Record<string, unknown>
    expect(measured.originalContent).toBe('---\nname: research\n---\n\nARCHIVED BASE\n')
    expect(measured.newContent).toBe('BRANCHED')
    // 待决定目标带显式父节点
    const calls = h.setPendingDecisionTarget.mock.calls as unknown as Array<
      [Record<string, unknown>]
    >
    expect(calls.at(-1)![0].parentId).toBe('dec-1')
  })

  it('解析失败 / 缺参数 ⇒ fail-closed 给出原因，不跑沙箱', async () => {
    h.resolveBranchBase.mockReturnValueOnce({ ok: false, error: 'bad ref' })
    const bad = await getCommand('/crsi modify')!(mkProseCtx(), [
      '--from',
      'bad-ref',
      'd',
      PROSE_FILE,
      'X',
    ])
    expect(bad.content).toContain('无法从归档分支：bad ref')
    expect(h.runCrsiModification).not.toHaveBeenCalled()

    const usage = await getCommand('/crsi modify')!(mkProseCtx(), ['--from', 'dec-1'])
    expect(usage.content).toContain('Usage: /crsi modify --from')
  })
})

describe('A6 离线 producer 提示词评估（冻结样本）', () => {
  it('/crsi eval --freeze-prose-samples 冻结并展示确定性报告', async () => {
    h.readImprovements.mockReturnValue([])
    h.freezePromptSamples.mockReturnValueOnce({ added: 2, total: 3, addedIds: ['a', 'b'] })
    h.loadFrozenPromptSamples.mockReturnValueOnce([
      { id: 'a', promptVersion: '1.14.0', verdict: 'improved', deltaMean: 5 },
      { id: 'b', promptVersion: '1.14.0', verdict: 'regressed', deltaMean: -1 },
    ])
    h.countUnfrozenPromptRecords.mockReturnValueOnce(1)
    const result = await getCommand('/crsi eval')!(mkProseCtx(), ['--freeze-prose-samples'])
    expect(result.content).toContain('新增 2 条，共 3 条')
    expect(result.content).toContain('v1.14.0: n=2 · improved/regressed/inconclusive=1/1/0')
    expect(result.content).toContain('另有 1 条实时 prose 记录未冻结')
  })

  it('/crsi stats 含提示词离线评估段与建议性评审段（只读）', async () => {
    h.readImprovements.mockReturnValue([])
    const content = await runCrsiStats()
    expect(content).toContain(
      '### producer 提示词离线评估（A6 / InBand 式 · 冻结样本 · 确定性评分 · 只读）',
    )
    expect(content).toContain('### 建议性评审轮次（N5 · advisory · 非闸门 · 只读）')
  })
})

describe('N5 建议性评审轮次（advisory · 非闸门）', () => {
  it('/crsi review --advisory 记录/列出轮次，失败与缺参给用法', async () => {
    h.loadAdvisoryReviews.mockReturnValue([])
    const list = await getCommand('/crsi review')!(mkProseCtx(), ['--advisory'])
    expect(list.content).toContain('暂无建议性评审记录')

    const usage = await getCommand('/crsi review')!(mkProseCtx(), ['--advisory', 't'])
    expect(usage.content).toContain('用法：/crsi review --advisory')

    h.recordAdvisoryReview.mockReturnValueOnce({
      id: 't#1',
      targetId: 't',
      round: 1,
      note: 'looks ok',
      reviewer: 'advisory',
      at: '2026-01-01',
    })
    const recorded = await getCommand('/crsi review')!(mkProseCtx(), [
      '--advisory',
      't',
      'looks',
      'ok',
    ])
    expect(h.recordAdvisoryReview).toHaveBeenCalledWith({ targetId: 't', note: 'looks ok' })
    expect(recorded.content).toContain('已记录建议性评审第 1 轮（t）')
    expect(recorded.content).toContain('不进闸门')
  })

  it('批准回执展示待批准目标的 advisory 记录（只读，不参与放行）', async () => {
    h.getPendingDecisionTarget.mockReturnValue({
      id: 'rec-1',
      filePath: PROSE_FILE,
      description: 'd',
    })
    h.getPendingMeasurement.mockReturnValue({ verdict: 'inconclusive', deltaMean: 0 })
    h.loadAdvisoryReviews.mockReturnValueOnce([
      {
        id: 'rec-1#1',
        targetId: 'rec-1',
        round: 1,
        note: '边界可接受',
        reviewer: 'advisory',
        at: '2026-01-01',
      },
    ])
    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('建议性评审（advisory · 不进闸门）: 1 轮')
    expect(result.content).toContain('边界可接受')
  })
})

describe('/crsi stats 的领域 RSI 四判据与经验资产 KPI 段（只读）', () => {
  it('四判据与三项 KPI 接进 /crsi stats 输出', async () => {
    const filePath = 'apps/cli/skills/standard/safe-coding.SKILL.md'
    h.readRetirementEvidence.mockReturnValue({ lessons: '', decisions: [], handoffs: [] })
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: [filePath],
        causal: true,
        baselineScores: [0],
        postScores: [100],
        deltaMean: 100,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        baselineTokens: [10],
        postTokens: [10],
        screenTokens: 10,
        proposalTokens: 10,
        judgeTokens: 10,
        judge: 'judge/4',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'd1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        filePath,
        timestamp: '2026-01-01T00:00:00Z',
      },
    ])
    h.readHandoffs.mockReturnValue([
      {
        id: 'h1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        sinceCommit: 'abc1234',
        oldLessons: { count: 0, chars: 0 },
        newLessons: { count: 0, chars: 0, dirty: false },
        requested: 1,
        eligible: 1,
        measured: 1,
        k: 3,
        budgetExhausted: false,
        headroom: { total: 1, off: 0, hasHeadroom: true },
        pairs: [],
        aggregate: {
          meanDiff: 25,
          noise: 0,
          noiseUnestimated: false,
          minEffect: 20,
          verdict: 'better',
          tokensOld: null,
          tokensNew: null,
          tokenAccounting: 'none',
          damageOld: null,
          damageNew: null,
          damageDiff: null,
        },
      },
    ])
    h.readGeneralization.mockReturnValue([
      {
        id: 'g1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        gap: 0.2,
        visibleGain: 10,
        holdoutGain: 8,
        visibleTasks: 1,
        holdoutTasks: 1,
        reason: null,
        k: 3,
        holdoutPool: 'sealed',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 🧭 领域 RSI 四判据与经验资产 KPI')
      expect(content).toContain('技能/资产复用率:')
      expect(content).toContain('失败案例复用率:')
      expect(content).toContain('单位改进成本:')
      expect(content).toContain('验证器强度: 可执行测试')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
      h.readHandoffs.mockReturnValue([])
      h.readGeneralization.mockReturnValue([])
      h.readRetirementEvidence.mockReset()
    }
  })
})

describe('/crsi stats 的技能锁死看门狗与配对翻转段（只读）', () => {
  it('两段接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        causal: true,
        baselineScores: [0, 0, 0, 0],
        postScores: [100, 100, 100, 100],
        deltaMean: 100,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        taskEvidence: [
          { id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 't2', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 't3', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 't4', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 },
        ],
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 🐕 技能锁死看门狗')
      expect(content).toContain('anytime')
      expect(content).toContain('### 🔁 配对翻转与两速准入')
      expect(content).toContain('唤醒准入: 1/1 条可计记录')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

describe('/crsi stats 的精确配对联检验段（Onus，只读）', () => {
  it('段落接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'r1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        causal: true,
        baselineScores: [0, 0, 0, 0, 0, 0],
        postScores: [100, 100, 100, 100, 100, 100],
        deltaMean: 100,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        taskEvidence: ['t1', 't2', 't3', 't4', 't5', 't6'].map((id) => ({
          id,
          basePass: 0,
          baseSeen: 1,
          postPass: 1,
          postSeen: 1,
        })),
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### ⚖️ 精确配对联检验与证据充分性')
      expect(content).toContain('精确检验支持: 1')
      expect(content).toContain('差异对 d=6')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

describe('/crsi stats 的经验引导进展段（VEL，只读）', () => {
  it('段落接进 /crsi stats 输出', async () => {
    const base = {
      changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
      causal: true,
      baselineScores: [60],
      deltaMean: 15,
      noise: 0,
      minEffect: 20,
      verdict: 'inconclusive',
      skillName: 'safe-coding',
    }
    h.readImprovements.mockReturnValue([
      { ...base, id: 'a1', timestamp: '2026-01-01T00:00:00Z', postScores: [60] },
      { ...base, id: 'a2', timestamp: '2026-01-02T00:00:00Z', postScores: [75] },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 📈 经验引导进展（VEL，只读 · 未判定）')
      expect(content).toContain('skill 序列: 1 个 trial')
      expect(content).toContain('EGAR +0.150')
      expect(content).toContain('经验有效率 100%')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

describe('/crsi stats 的巩固打包段（Robota-RSI，只读）', () => {
  it('段落接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'w1',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        causal: true,
        baselineScores: [60],
        postScores: [70],
        deltaMean: 10,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        baselineTokens: [100, 100],
        postTokens: [80, 90],
      },
    ])
    h.collectConsolidationCandidates.mockReturnValueOnce({
      report: {
        sessions: 2,
        calls: 6,
        unknownOutcomes: 0,
        candidateTotal: 1,
        candidates: [
          {
            sequence: ['Read', 'Grep', 'Edit'],
            occurrences: 2,
            sessions: 2,
            callsPerOccurrence: 3,
            avgResultChars: 12.5,
            totalResultChars: 75,
          },
        ],
        recoveryTotal: 1,
        recoveries: [{ failedTool: 'Bash', recoveredBy: 'Edit', count: 2, sessions: 2 }],
      },
      skippedFiles: 0,
      skippedLines: 0,
    })
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 🧩 巩固打包（Robota-RSI，只读 · 未判定）')
      expect(content).toContain('Read → Grep → Edit')
      expect(content).toContain('`Bash` 失败 → `Edit` 成功 × 2')
      expect(content).toContain('consolidation-win 1')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

describe('/crsi stats 的 CoEvo-RSI 体验路由段（只读）', () => {
  it('段落接进 /crsi stats 输出', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'c1',
        timestamp: '2026-01-01T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/crsi-lessons.md'],
        causal: true,
        baselineScores: [60],
        postScores: [80],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        origin: 'lessons',
      },
      {
        id: 'c2',
        timestamp: '2026-01-02T00:00:00Z',
        skillName: 'safe-coding',
        changeSet: ['apps/cli/src/core/rules.ts'],
        causal: true,
        baselineScores: [80],
        postScores: [60],
        deltaMean: -20,
        noise: 0,
        minEffect: 20,
        verdict: 'regressed',
        origin: 'rule',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 🧬 CoEvo-RSI 体验路由（model-facing vs harness，只读')
      expect(content).toContain('arXiv 2612.06756')
      expect(content).toContain('跨接受方互绊候选')
    } finally {
      h.readImprovements.mockReturnValue([])
    }
  })
})

describe('/crsi stats 的因果继承段（只读）', () => {
  it('段落接进 /crsi stats 输出：已合并决定的病因 · 假设 · 验证因果', async () => {
    h.readImprovements.mockReturnValue([
      {
        id: 'ct1',
        timestamp: '2026-01-01T00:00:00Z',
        skillName: 'tdd',
        changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
        causal: true,
        baselineScores: [50],
        postScores: [70],
        deltaMean: 20,
        noise: 0,
        minEffect: 20,
        verdict: 'improved',
        problemKey: 'tdd: empty input accepted',
        rationale: 'reject empty input early',
        predictedDelta: 20,
        predictionHit: true,
        origin: 'prose',
      },
    ])
    h.readDecisions.mockReturnValue([
      {
        id: 'ct1',
        source: 'human',
        decision: 'approved',
        outcome: 'merged',
        reason: 'approved',
        problemKey: 'tdd: empty input accepted',
        generalizationPlan: 'reject visible-only gains',
        commitHash: 'abcdef1234567890',
        timestamp: '2026-01-01T00:00:00Z',
      },
    ])
    try {
      const content = await runCrsiStats()
      expect(content).toContain('### 🧬 因果继承（病因 · 假设 · 验证因果，只读 · 未判定）')
      expect(content).toContain('arXiv 2611.18856')
      expect(content).toContain('已合并决定（代码已被继承）1 条')
      expect(content).toContain('三元组完整 1')
      expect(content).toContain('病因: tdd: empty input accepted')
      expect(content).toContain('假设: 预测 Δ +20.0 · 含泛化声明')
      expect(content).toContain('验证因果: improved Δ +20.0 · 预测命中')
    } finally {
      h.readImprovements.mockReturnValue([])
      h.readDecisions.mockReturnValue([])
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// P1：批准前多维护栏警告 + --force；explore 排序/悔值；retire/meta/parent
// ═══════════════════════════════════════════════════════════════

describe('/crsi modify --approve 的 P1-1 多维护栏警告闸', () => {
  const maskedRecord = {
    id: 'r-p1',
    timestamp: '2026-12-31T00:00:00Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    taskEvidence: [{ id: 't1', basePass: 5, baseSeen: 10, postPass: 2, postSeen: 10 }],
  }

  it('默认拦下并列出警告，不调用 approvePending', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.getPendingDecisionTarget.mockReturnValue({ id: 'r-p1' })
    h.readImprovements.mockReturnValue([maskedRecord])
    h.approvePending.mockClear()
    const result = await getCommand('/crsi modify')!(mkCtx(), ['--approve'])
    expect(result.content).toContain('批准前多维护栏警告')
    expect(result.content).toContain('多维选择护栏越界')
    expect(result.content).toContain('--force')
    expect(h.approvePending).not.toHaveBeenCalled()
  })

  it('--force 缺理由报错；带理由放行并把理由交给 approvePending', async () => {
    h.getPendingMeasurement.mockReturnValue({ verdict: 'improved' })
    h.getPendingDecisionTarget.mockReturnValue({ id: 'r-p1' })
    h.readImprovements.mockReturnValue([maskedRecord])
    h.approvePending.mockClear()

    const missing = await getCommand('/crsi modify')!(mkCtx(), ['--approve', '--force'])
    expect(missing.content).toContain('理由')
    expect(h.approvePending).not.toHaveBeenCalled()

    h.approvePending.mockReturnValueOnce({ success: true, message: '已合并（测试桩）' })
    const forced = await getCommand('/crsi modify')!(mkCtx(), ['--approve', '--force', '人工确认'])
    expect(h.approvePending).toHaveBeenCalledWith({ forceReason: '人工确认' })
    expect(forced.content).toContain('--force 越权批准')
    expect(forced.content).toContain('人工确认')
  })
})

describe('/crsi propose --explore 的 P1-2 Wilson 排序与调度悔值', () => {
  const baseRec = (
    id: string,
    origin: string,
    verdict: 'improved' | 'regressed' | 'inconclusive',
    day: number,
  ) => ({
    id,
    timestamp: new Date(Date.UTC(2026, 0, day)).toISOString(),
    skillName: 's',
    changeSet: ['apps/cli/skills/research/SKILL.md'],
    causal: true,
    baselineScores: [0],
    postScores: [0],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict,
    origin,
  })

  it('picks the feasible non-stalled arm with the higher Wilson lower bound and prints regret', async () => {
    const records = [
      baseRec('p1', 'prose', 'improved', 1),
      baseRec('r1', 'rule', 'regressed', 2),
      ...[3, 4, 5, 6, 7].map((d) => baseRec(`l${d}`, 'lessons', 'inconclusive', d)),
    ]
    h.readImprovements.mockReturnValue(records)
    h.readDecisions.mockReturnValue([])
    h.selectCrsiSignal.mockReturnValue({
      category: 'timeout',
      title: 't',
      suggestion: 's',
      evidence: ['e'],
    })
    h.produceRuleProposal.mockReturnValue({
      filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
      newContent: 'x',
      originalContent: '',
      description: 'rule',
      blastRadius: ['apps/cli/src/core/crsi-managed-rules.ts'],
    })
    h.collectSkillFiles.mockReturnValue([PROSE_FILE])
    h.hasProposedProse.mockReturnValue(false)

    const result = await getCommand('/crsi propose')!(mkProseCtx(), ['--explore'])
    expect(result.content).toContain('Wilson')
    expect(result.content).toContain('📉 调度悔值（只读）')
    expect(h.runCrsiModification).toHaveBeenCalledWith(expect.anything(), undefined, {
      origin: 'prose',
    })
  })
})

describe('/crsi retire / --parent / meta --apply 基础闸', () => {
  it('/crsi retire with no args prints usage; unknown key fails closed', async () => {
    const usage = await getCommand('/crsi retire')!(mkCtx(), [])
    expect(usage.content).toContain('Usage: /crsi retire')
    const missing = await getCommand('/crsi retire')!(mkCtx(), ['definitely-not-a-key'])
    expect(missing.content).toMatch(/找不到|不可退休/)
  })

  it('--parent requires a value and cannot combine with --from', async () => {
    const propose = await getCommand('/crsi propose')!(mkCtx(), ['--parent'])
    expect(propose.content).toContain('需要值')
    const modify = await getCommand('/crsi modify')!(mkCtx(), ['--parent', 'best', '--from', 'abc'])
    expect(modify.content).toContain('--from')
  })

  it('meta --apply with no auto-applicable rules reports so without proposing', async () => {
    const ctx = mkCtx()
    ;(ctx as unknown as { engine: Record<string, unknown> }).engine.getMetaRuleEngine = () => ({
      analyze: () => ({
        metaRules: [],
        systemHealth: { score: 0, components: {}, assessment: '' },
      }),
      getAutoApplicable: () => [],
    })
    const result = await getCommand('/crsi meta')!(ctx, ['--apply'])
    expect(result.content).toContain('没有可自动应用')
  })
})

describe('/crsi retire 成功路径与 meta --apply 送 propose', () => {
  it('retire lesson writes revocation and stages deletion candidate via modify gate', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mipham-retire-lesson-'))
    try {
      mkdirSync(join(root, 'apps', 'cli'), { recursive: true })
      const title = 'timeout: npm install hangs'
      const suggestion = 'set timeout 300000ms'
      writeFileSync(
        join(root, 'apps', 'cli', 'crsi-lessons.md'),
        `## ${title}\n- 建议: ${suggestion}\n- 严重度: warning\n`,
      )
      const { revocationKey } = await import('../../src/core/crsi-lesson-key')
      const key = revocationKey(title, suggestion)
      const ctx = mkCtx()
      ;(ctx as unknown as { cwd: string }).cwd = root
      h.runCrsiModification.mockClear()
      h.runCrsiModification.mockResolvedValueOnce({ applied: true, phase: 'done', diff: 'DIFF' })

      const result = await getCommand('/crsi retire')!(ctx, [key.slice(0, 10)])
      expect(result.content).toContain('撤回台账')
      expect(h.runCrsiModification).toHaveBeenCalledWith(
        expect.objectContaining({
          filePath: 'apps/cli/crsi-lessons.md',
          newContent: expect.not.stringContaining(title),
        }),
        undefined,
        expect.objectContaining({ origin: 'manual' }),
      )
      expect(h.setPendingDecisionTarget).toHaveBeenCalled()
      const { loadRevoked } = await import('../../src/core/crsi-revocation')
      expect(loadRevoked().has(key)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('meta --apply feeds auto-applicable high-confidence meta rules into propose', async () => {
    const metaRule = {
      id: 'meta-test',
      category: 'threshold-tuning',
      description: 'raise threshold',
      evidence: 'test',
      confidence: 'high',
      autoApplicable: true,
    }
    const ctx = mkCtx()
    ;(ctx as unknown as { engine: Record<string, unknown> }).engine.getMetaRuleEngine = () => ({
      analyze: () => ({
        metaRules: [metaRule],
        systemHealth: { score: 50, components: {}, assessment: '' },
      }),
      getAutoApplicable: (rules: unknown[]) => rules,
    })
    h.produceCrsiProposal.mockClear()
    h.produceCrsiProposal.mockReturnValueOnce(undefined)
    const result = await getCommand('/crsi meta')!(ctx, ['--apply'])
    expect(result.content).toContain('元规则 --apply')
    expect(h.produceCrsiProposal).toHaveBeenCalled()
    const passedMeta = h.produceCrsiProposal.mock.calls.at(-1)![1] as unknown[]
    expect(passedMeta).toEqual([metaRule])
  })
})
