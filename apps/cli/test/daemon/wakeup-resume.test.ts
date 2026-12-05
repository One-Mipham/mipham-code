import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// 唤醒条目落盘在 ~/.mipham/wakeups —— 与真 home 隔离。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-wakeup-resume` }
})

import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  cancelAllSessionTimers,
  readPersistedWakeups,
  scheduleWakeupTool,
  unregisterWakeupHandler,
} from '../../src/tools/scheduling/schedule-wakeup'
import { resumeDaemonWakeups } from '../../src/daemon/wakeup-resume'

/**
 * daemon 启动时把上一个进程排定的唤醒接回来。
 *
 * 定时器在内存里，daemon 重启后磁盘上的条目还在、但没有任何东西武装它 ——
 * 模型相信「稍后会有一次循环」，而这一次永远不会到来。这里区分两件事：
 * 仍在未来的，重新武装；在下线期间已经到期的，**交回模型**（原 prompt 盲跑
 * 不是它要的那次迭代），并把这件事说出来。
 */

const ctx = (sessionId: string) => ({ cwd: '/tmp', sessionId, provider: '', model: '' })

function spawnRecorder() {
  const spawned: Array<{ sessionId: string; prompt: string }> = []
  return {
    spawned,
    spawnWorker: (sessionId: string) => ({
      requestWake: (prompt: string) => spawned.push({ sessionId, prompt }),
    }),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  rmSync(homedir(), { recursive: true, force: true })
})

afterEach(() => {
  vi.useRealTimers()
  cancelAllSessionTimers('s1')
  unregisterWakeupHandler('s1')
  rmSync(homedir(), { recursive: true, force: true })
})

describe('resumeDaemonWakeups', () => {
  it('仍在未来的：重新武装，到期交给 worker 池', async () => {
    await scheduleWakeupTool.execute(
      { delaySeconds: 600, reason: 'poll CI', prompt: 'loop-1' },
      ctx('s1'),
    )
    const { spawned, spawnWorker } = spawnRecorder()
    resumeDaemonWakeups({ sessionExists: () => true, spawnWorker })

    vi.advanceTimersByTime(599_000)
    expect(spawned).toEqual([])
    vi.advanceTimersByTime(1_000)
    expect(spawned).toEqual([{ sessionId: 's1', prompt: 'loop-1' }])
  })

  it('下线期间到期的：交回模型并说明，而不是盲跑原 prompt', async () => {
    await scheduleWakeupTool.execute(
      { delaySeconds: 600, reason: 'poll CI', prompt: 'loop-1' },
      ctx('s1'),
    )
    const { spawned, spawnWorker } = spawnRecorder()
    // 「现在」是 10 分钟后 —— 条目已经过期了。
    resumeDaemonWakeups({
      sessionExists: () => true,
      spawnWorker,
      now: new Date(Date.now() + 700_000),
    })

    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.prompt).toContain('never fired')
    expect(spawned[0]!.prompt).toContain('loop-1')
    // 条目已结算，不会在下次启动时再来一遍。
    expect(readPersistedWakeups().some((e) => e.sessionId === 's1')).toBe(false)
  })

  it('会话不存在（或已关闭）：丢弃条目，不去建 worker', async () => {
    await scheduleWakeupTool.execute(
      { delaySeconds: 600, reason: 'poll', prompt: 'loop-1' },
      ctx('s1'),
    )
    const { spawned, spawnWorker } = spawnRecorder()
    resumeDaemonWakeups({ sessionExists: () => false, spawnWorker })

    expect(spawned).toEqual([])
    expect(readPersistedWakeups().some((e) => e.sessionId === 's1')).toBe(false)
  })

  it('装配点：createServer 在要求时才在启动时调用它', () => {
    const src = readFileSync(new URL('../../src/daemon/server.ts', import.meta.url), 'utf-8')
    expect(src).toContain('resumeDaemonWakeups({')
    expect(src).toContain('resumeWakeupsOnBoot')
  })
})
