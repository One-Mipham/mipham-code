import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// 唤醒条目的落盘目录在 ~/.mipham/wakeups —— 与真 home 隔离。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-engine-eviction` }
})

import { rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { WorkerPool } from '../../src/daemon/worker-pool'
import { releaseSessionEngine } from '../../src/daemon/server'
import {
  cancelAllSessionTimers,
  registerWakeupHandler,
  scheduleWakeupTool,
  unregisterWakeupHandler,
} from '../../src/tools/scheduling/schedule-wakeup'

/**
 * 空闲驱逐必须连引擎一起放掉。
 *
 * `WorkerPool.stopWorker` 只丢 worker；引擎（带整份上下文、日志缓冲、provider
 * fork、评审闸）在 `engineCache` 里，由谁删？DELETE 路由删了，空闲驱逐没有 ——
 * 而挂在引擎上的唤醒处理器又捕获了同一个引擎。长跑 daemon 里每个闲置过的会话
 * 都留一份，内存只增不减，且这个引擎再也收不到「下一次提示」，成了僵尸。
 */

const SESSION = {
  id: 's1',
  name: 'probe',
  cwd: '/tmp/work',
  provider: 'test',
  model: 'test',
  status: 'active',
  createdAt: '2026-12-05T00:00:00.000Z',
  updatedAt: '2026-12-05T00:00:00.000Z',
  closedAt: null,
  turnCount: 0,
  tokenIn: 0,
  tokenOut: 0,
}

function makeDb() {
  const session = { ...SESSION }
  return {
    getSession: () => session,
    getMessages: () => [],
    updateSessionStatus: () => {},
    saveMessage: () => {},
  }
}

function makeEngine() {
  return { getContext: () => ({ getMessages: () => [] }) } as any
}

const ctx = { cwd: '/tmp', sessionId: 's1', provider: '', model: '' }

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  cancelAllSessionTimers('s1')
  unregisterWakeupHandler('s1')
  rmSync(homedir(), { recursive: true, force: true })
})

describe('空闲驱逐的释放范围', () => {
  it('驱逐时丢掉引擎缓存项，并摘掉捕获了它的唤醒处理器', async () => {
    const pool = new WorkerPool(makeDb() as any, 60_000)
    const engines = new Map<string, unknown>()
    pool.onSessionClosed = (sessionId) => releaseSessionEngine(sessionId, engines)

    const engine = makeEngine()
    engines.set('s1', engine)
    const handler = vi.fn()
    registerWakeupHandler('s1', handler)
    pool.createWorker('s1', engine, undefined as any, undefined as any)

    // 一个比空闲阈值更晚到期的唤醒：驱逐之后它不该再叫醒那个引擎。
    await scheduleWakeupTool.execute({ delaySeconds: 120, reason: 'later', prompt: 'loop-1' }, ctx)

    vi.advanceTimersByTime(60_000)
    expect(pool.hasWorker('s1')).toBe(false)
    expect(engines.has('s1')).toBe(false)

    vi.advanceTimersByTime(60_000)
    expect(handler).not.toHaveBeenCalled()
  })
})
