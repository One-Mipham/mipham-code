import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// 磁盘回读读的是 ~/.mipham/daemon-sessions —— 必须与真 home 隔离。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-session-usage` }
})

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionEvent } from '../../src/core/session-log'
import type { UsageSummary } from '../../src/core/usage-tracker'
import type { BudgetStatus } from '../../src/core/budget'
import { sessionUsage } from '../../src/daemon/session-usage'

/**
 * 远程运维要能回答「这个会话花了多少、离帽子还有多远」。数据只在活引擎的内存
 * 里 —— 没建引擎就不该编一个 0 出来，`available: false` 加原因才是诚实的读法。
 */

const SUMMARY: UsageSummary = {
  apiInputTokens: 1000,
  apiOutputTokens: 500,
  apiCacheReadTokens: 2000,
  apiCacheWriteTokens: 100,
  estimatedTokens: 1300,
  tools: { Read: { inputTokens: 600, outputTokens: 100, calls: 2 } },
}

const BUDGET: BudgetStatus = {
  limit: 5,
  currency: 'USD',
  spent: 1.5,
  remaining: 3.5,
  exceeded: false,
}

function engine(budget?: BudgetStatus) {
  return {
    getUsageTracker: () => ({ getSummary: () => SUMMARY }),
    getBudgetStatus: () => budget,
  }
}

describe('sessionUsage', () => {
  it('没有活引擎：available=false 并说清原因，不编造 0', () => {
    const usage = sessionUsage(undefined)
    expect(usage.available).toBe(false)
    expect(usage.reason).toContain('in memory')
    expect(usage.tokens).toBeUndefined()
    expect(usage.budget).toBeUndefined()
  })

  it('有引擎：四个桶 + 估算 + 按工具明细原样带出', () => {
    const usage = sessionUsage(engine())
    expect(usage.available).toBe(true)
    expect(usage.tokens).toEqual({
      input: 1000,
      output: 500,
      cacheRead: 2000,
      cacheWrite: 100,
      estimated: 1300,
    })
    expect(usage.tools).toEqual(SUMMARY.tools)
  })

  it('没配帽子时报 null（与「漏字段」区分开）', () => {
    expect(sessionUsage(engine()).budget).toBeNull()
  })

  it('配了帽子时把状态原样带出', () => {
    expect(sessionUsage(engine(BUDGET)).budget).toEqual(BUDGET)
  })

  it('scope 点名这是内存读数（重建/重启即清零）', () => {
    expect(sessionUsage(engine()).scope).toContain('in-memory')
    expect(sessionUsage(engine()).scope).toContain('restart')
  })
})

// ============================================================
// 没有活引擎时的磁盘回读
//
// 用量快照每轮落盘，活引擎没了也能报 —— 但边界不同：预算是内存里的账本，
// 日志里没有，所以磁盘读数**不带** budget 字段（undefined ≠ null，
// null 表示「没配帽子」）。
// ============================================================

const T0 = Date.parse('2026-12-05T09:00:00.000Z')
const LOG_DIR = join(homedir(), '.mipham', 'daemon-sessions')

const start = (at: number): SessionEvent => ({
  type: 'session/start',
  at,
  sessionId: 'sess-disk',
  provider: 'test',
  model: 'model',
})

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

function writeLog(id: string, events: SessionEvent[]): void {
  mkdirSync(LOG_DIR, { recursive: true })
  writeFileSync(
    join(LOG_DIR, `daemon-${id}.jsonl`),
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  )
}

describe('sessionUsage — 没有活引擎时回读磁盘', () => {
  beforeEach(() => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(LOG_DIR, { recursive: true })
  })

  afterEach(() => {
    rmSync(homedir(), { recursive: true, force: true })
  })

  it('磁盘有两代快照：报相加后的用量，scope 说明来源，budget 不编', () => {
    writeLog('sess-disk', [
      start(T0),
      snapshot(T0 + 10, 1000, 500),
      start(T0 + 1000),
      snapshot(T0 + 1010, 200, 100),
    ])

    const usage = sessionUsage(undefined, 'sess-disk')
    expect(usage.available).toBe(true)
    expect(usage.scope).toContain('on-disk')
    expect(usage.tokens).toEqual({
      input: 1200,
      output: 600,
      cacheRead: 0,
      cacheWrite: 0,
      estimated: 0,
    })
    // 预算台账只在内存里；省略字段，而不是报 null（那是「没配帽子」的意思）。
    expect(usage.budget).toBeUndefined()
  })

  it('磁盘日志没有快照：available=false，reason 说清「两边都没有」', () => {
    writeLog('sess-disk', [start(T0)])
    const usage = sessionUsage(undefined, 'sess-disk')
    expect(usage.available).toBe(false)
    expect(String(usage.reason)).toContain('in memory')
    expect(String(usage.reason)).toContain('snapshot')
  })

  it('给不出会话 id 时保持原行为：只报内存边界', () => {
    const usage = sessionUsage(undefined)
    expect(usage.available).toBe(false)
    expect(String(usage.reason)).toContain('in memory')
  })

  it('活引擎优先：即使磁盘有快照，报的也是内存读数', () => {
    writeLog('sess-disk', [start(T0), snapshot(T0 + 10, 1000, 500)])
    const usage = sessionUsage(engine(), 'sess-disk')
    expect(usage.scope).toContain('in-memory')
    expect(usage.tokens?.input).toBe(SUMMARY.apiInputTokens)
  })
})
