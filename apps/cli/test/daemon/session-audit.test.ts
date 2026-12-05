import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate the permission ledger and the price book from the real ~/.mipham.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-session-audit` }
})

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionEvent } from '../../src/core/session-log'
import type { UsageSummary } from '../../src/core/usage-tracker'
import { readDaemonSessionLog, sessionAudit } from '../../src/daemon/session-audit'

/**
 * daemon 的会话审计出口：复用 CLI `/audit export` 的同一个 `summarizeAudit`
 * 形状，不另造一份读法。数据只在活引擎里（日志 + 用量），所以没有引擎时
 * `available: false` 加原因，而不是一份看似完整、实则全是 0 的报告。
 */

const T0 = Date.parse('2026-12-05T09:00:00.000Z')
const HOME = join(homedir(), '.mipham')

const META = {
  id: 'sess-1',
  name: 'demo',
  provider: 'test',
  model: 'model',
  cwd: '/work/proj',
}

const EVENTS: SessionEvent[] = [
  {
    type: 'session/start',
    at: T0,
    sessionId: 'sess-1',
    provider: 'test',
    model: 'model',
    cwd: '/work/proj',
    permissionMode: 'default',
  },
  { type: 'tool/call', at: T0 + 10, id: 'a', name: 'Read', input: { file_path: '/x' } },
  {
    type: 'tool/result',
    at: T0 + 20,
    id: 'a',
    result: { success: false, content: '', error: 'no' },
  },
]

const USAGE: UsageSummary = {
  apiInputTokens: 1000,
  apiOutputTokens: 500,
  apiCacheReadTokens: 0,
  apiCacheWriteTokens: 0,
  estimatedTokens: 400,
  tools: {},
}

function engine(events: SessionEvent[] | null) {
  return {
    getContext: () => ({ getLog: () => (events === null ? undefined : { events: () => events }) }),
    getUsageTracker: () => ({ getSummary: () => USAGE }),
  }
}

beforeEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
  mkdirSync(HOME, { recursive: true })
})

afterEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
})

describe('sessionAudit', () => {
  it('没有活引擎：available=false 并说清边界，不给一份全 0 的报告', () => {
    const result = sessionAudit(undefined, META)
    expect(result.available).toBe(false)
    if (result.available) throw new Error('unreachable')
    expect(result.reason).toContain('engine')
  })

  it('引擎在但没有会话日志：同样如实拒绝', () => {
    const result = sessionAudit(engine(null), META)
    expect(result.available).toBe(false)
    if (result.available) throw new Error('unreachable')
    expect(result.reason).toContain('log')
  })

  it('空日志（还没发生任何事）：不导出空报告', () => {
    const result = sessionAudit(engine([]), META)
    expect(result.available).toBe(false)
  })

  it('有日志与用量：输出与 CLI 同形状的报告（工具、用量、成本）', () => {
    writeFileSync(
      join(HOME, 'pricing.json'),
      JSON.stringify({
        providers: {
          test: {
            model: {
              currency: 'USD',
              inputPerM: 1,
              outputPerM: 2,
              cacheReadPerM: 0,
              cacheWritePerM: 0,
            },
          },
        },
      }),
    )

    const result = sessionAudit(engine(EVENTS), META)
    expect(result.available).toBe(true)
    if (!result.available) throw new Error('unreachable')
    expect(result.scope).toContain('in-memory')
    expect(result.audit.format).toBe('mipham-audit/v1')
    expect(result.audit.session).toMatchObject({
      id: 'sess-1',
      name: 'demo',
      permissionMode: 'default',
    })
    expect(result.audit.tools).toMatchObject({ calls: 1, failures: 1 })
    expect(result.audit.usage!.apiInputTokens).toBe(1000)
    expect(result.audit.cost.kind).toBe('ok')
  })

  it('没有价格表时成本如实是 no-price，不是 0', () => {
    const result = sessionAudit(engine(EVENTS), META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.cost).toEqual({ kind: 'no-price' })
  })

  it('裁决只带出本会话窗口内的（台账是整机的）', () => {
    writeFileSync(
      join(HOME, 'permission-audit.jsonl'),
      [
        JSON.stringify({
          at: '2026-12-05T08:00:00.000Z',
          mode: 'auto',
          tool: 'Bash',
          verdict: 'deny',
          level: 'ask',
        }),
        JSON.stringify({
          at: '2026-12-05T09:00:30.000Z',
          mode: 'auto',
          tool: 'Read',
          verdict: 'allow',
          level: 'ask',
        }),
      ].join('\n') + '\n',
    )

    const result = sessionAudit(engine(EVENTS), META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.permission.rulings).toHaveLength(1)
    expect(result.audit.permission.rulings[0]!.tool).toBe('Read')
  })
})

const LOG_DIR = join(HOME, 'daemon-sessions')

function writeDiskLog(id: string, events: SessionEvent[]): void {
  mkdirSync(LOG_DIR, { recursive: true })
  writeFileSync(
    join(LOG_DIR, `daemon-${id}.jsonl`),
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  )
}

describe('无活引擎时的磁盘回读', () => {
  it('读到历史窗口：usage=null、cost=unavailable（日志里没有用量）', () => {
    writeDiskLog('sess-1', EVENTS)

    const result = sessionAudit(undefined, META)
    expect(result.available).toBe(true)
    if (!result.available) throw new Error('unreachable')
    expect(result.scope).toContain('on-disk')
    expect(result.audit.session.events).toBe(EVENTS.length)
    expect(result.audit.tools).toMatchObject({ calls: 1, failures: 1 })
    expect(result.audit.usage).toBeNull()
    expect(result.audit.cost).toMatchObject({ kind: 'unavailable' })
  })

  it('活引擎日志为空时同样回读磁盘，且不冒充用量', () => {
    writeDiskLog('sess-1', EVENTS)

    const result = sessionAudit(engine([]), META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.session.events).toBe(EVENTS.length)
    expect(result.audit.usage).toBeNull()
  })
})

describe('readDaemonSessionLog', () => {
  it('缺文件是「没有」，不是错误', () => {
    expect(readDaemonSessionLog('missing-session')).toEqual({
      events: [],
      skippedLines: 0,
      bytesRead: 0,
    })
  })

  it('坏行跳过并计数，好行保留', () => {
    mkdirSync(LOG_DIR, { recursive: true })
    writeFileSync(
      join(LOG_DIR, 'daemon-sess-1.jsonl'),
      ['not json', JSON.stringify(EVENTS[0])].join('\n') + '\n',
    )
    const read = readDaemonSessionLog('sess-1')
    expect(read.events).toHaveLength(1)
    expect(read.skippedLines).toBe(1)
  })

  it('不安全的 id 不碰文件系统', () => {
    const read = readDaemonSessionLog('../../etc/passwd')
    expect(read.events).toEqual([])
    expect(read.error).toBeDefined()
  })

  it('报告实际读了多少字节（列表扫描据此扣共享预算）', () => {
    writeDiskLog('sess-1', EVENTS)
    const read = readDaemonSessionLog('sess-1')
    expect(read.bytesRead).toBeGreaterThan(0)
  })

  it('超过上限报错，不截断后冒充完整', () => {
    writeDiskLog('sess-1', EVENTS)
    const read = readDaemonSessionLog('sess-1', { maxBytes: 10 })
    expect(read.events).toEqual([])
    expect(read.error).toContain('cap')
  })
})

describe('损坏日志的可见性', () => {
  it('坏行被跳过时报告带 warnings，而不是静默变短', () => {
    mkdirSync(LOG_DIR, { recursive: true })
    writeFileSync(
      join(LOG_DIR, 'daemon-sess-1.jsonl'),
      ['not json', JSON.stringify(EVENTS[0])].join('\n') + '\n',
    )

    const result = sessionAudit(undefined, META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.session.events).toBe(1)
    expect(result.warnings).toEqual([expect.stringContaining('1 malformed line')])
  })

  it('没有坏行时不制造 warnings 噪音', () => {
    writeDiskLog('sess-1', EVENTS)
    const result = sessionAudit(undefined, META)
    if (!result.available) throw new Error('unreachable')
    expect(result.warnings).toBeUndefined()
  })
})

describe('多代日志合并读取', () => {
  it('先读 .1 再读当前文件：旧事件在前、新事件在后', () => {
    mkdirSync(LOG_DIR, { recursive: true })
    const older: SessionEvent[] = [
      {
        type: 'session/start',
        at: T0 - 10_000,
        sessionId: 'sess-1',
        provider: 'test',
        model: 'model',
      },
      { type: 'tool/call', at: T0 - 9_000, id: 'old', name: 'Grep', input: {} },
    ]
    writeFileSync(
      join(LOG_DIR, 'daemon-sess-1.1.jsonl'),
      older.map((e) => JSON.stringify(e)).join('\n') + '\n',
    )
    writeDiskLog('sess-1', EVENTS)

    const result = sessionAudit(undefined, META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.session.events).toBe(older.length + EVENTS.length)
    expect(result.audit.session.startedAt).toBe(new Date(T0 - 10_000).toISOString())
    expect(result.audit.tools.byName.find((t) => t.name === 'Grep')?.calls).toBe(1)
  })
})

describe('磁盘日志里的用量快照', () => {
  const snapshot = (at: number, input: number, output: number): SessionEvent => ({
    type: 'usage/snapshot',
    at,
    usage: {
      apiInputTokens: input,
      apiOutputTokens: output,
      apiCacheReadTokens: 0,
      apiCacheWriteTokens: 0,
      estimatedTokens: 0,
      tools: {},
    },
  })

  it('两代各一张：用量相加、按当前单价表计价（与活引擎同一形状）', () => {
    writeFileSync(
      join(HOME, 'pricing.json'),
      JSON.stringify({
        providers: {
          test: {
            model: {
              currency: 'USD',
              inputPerM: 1,
              outputPerM: 2,
              cacheReadPerM: 0,
              cacheWritePerM: 0,
            },
          },
        },
      }),
    )
    writeDiskLog('sess-1', [
      ...EVENTS,
      snapshot(T0 + 30, 1000, 100),
      {
        type: 'session/start',
        at: T0 + 1000,
        sessionId: 'sess-1',
        provider: 'test',
        model: 'model',
      },
      snapshot(T0 + 1010, 500, 50),
    ])

    const result = sessionAudit(undefined, META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.usage).toMatchObject({
      apiInputTokens: 1500,
      apiOutputTokens: 150,
    })
    // 1500/1e6*1 + 150/1e6*2 = 0.0018
    expect(result.audit.cost).toMatchObject({ kind: 'ok', currency: 'USD' })
    if (result.audit.cost.kind !== 'ok') throw new Error('unreachable')
    expect(result.audit.cost.amount).toBeCloseTo(0.0018, 10)
  })

  it('有一代没写快照：报告带 warnings，说清覆盖了几代', () => {
    writeDiskLog('sess-1', [
      ...EVENTS,
      snapshot(T0 + 30, 1000, 100),
      {
        type: 'session/start',
        at: T0 + 1000,
        sessionId: 'sess-1',
        provider: 'test',
        model: 'model',
      },
    ])

    const result = sessionAudit(undefined, META)
    if (!result.available) throw new Error('unreachable')
    expect(result.audit.usage).toMatchObject({ apiInputTokens: 1000 })
    expect(result.warnings).toEqual([expect.stringContaining('1 of 2 engine generations')])
  })
})

describe('审计报告里的预算状态', () => {
  it('活引擎带预算：报告带出；磁盘路径不带（账本只在内存里）', () => {
    const budget = {
      limit: 5,
      currency: 'USD' as const,
      spent: 1.5,
      remaining: 3.5,
      exceeded: false,
    }
    const liveEngine = {
      ...engine(EVENTS),
      getBudgetStatus: () => budget,
    }
    const live = sessionAudit(liveEngine, META)
    if (!live.available) throw new Error('unreachable')
    expect(live.audit.budget).toEqual(budget)

    writeDiskLog('sess-1', EVENTS)
    const disk = sessionAudit(undefined, META)
    if (!disk.available) throw new Error('unreachable')
    expect(disk.audit).not.toHaveProperty('budget')
  })
})
