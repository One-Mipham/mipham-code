// apps/cli/test/daemon/server-lifecycle.test.ts
//
// 收尾验证：`server.stop()` 必须停掉心跳定时器、拒绝在途审批（broker.close）
// 并停掉各渠道的长连接；重复 stop 不重复清理。

import { describe, it, expect, vi } from 'vitest'
import { unlinkSync } from 'node:fs'

const lifecycle = vi.hoisted(() => {
  const stopHeartbeat = vi.fn()
  const stopPoller = vi.fn()
  const broker = {
    request: vi.fn(async () => 'deny' as const),
    resolve: vi.fn(() => false),
    handleCommand: vi.fn(() => null),
    pendingCount: vi.fn(() => 0),
    close: vi.fn(),
  }
  return {
    stopHeartbeat,
    stopPoller,
    broker,
    startHeartbeat: vi.fn(() => stopHeartbeat),
    createBroker: vi.fn(() => broker),
    startPoller: vi.fn(() => stopPoller),
  }
})

vi.mock('../../src/daemon/heartbeat', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/daemon/heartbeat')>()
  return { ...actual, startHeartbeat: lifecycle.startHeartbeat }
})

vi.mock('../../src/daemon/channel-approval', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/daemon/channel-approval')>()
  return { ...actual, createChannelApprovalBroker: lifecycle.createBroker }
})

vi.mock('../../src/daemon/telegram/poller', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/daemon/telegram/poller')>()
  return { ...actual, startTelegramPoller: lifecycle.startPoller }
})

import { createServer } from '../../src/daemon/server'
import { DaemonDatabase } from '../../src/daemon/database'
import { SessionManager } from '../../src/daemon/session-manager'
import { AgentManager } from '../../src/daemon/agent-manager'
import { GoalManager } from '../../src/daemon/goal-manager'
import { ScheduleManager } from '../../src/daemon/schedule-manager'
import { WorkerPool } from '../../src/daemon/worker-pool'
import { generateToken } from '../../src/daemon/auth'
import { RateLimiter } from '../../src/daemon/rate-limiter'

const PORT = 46003
const DB_PATH = '/tmp/mipham-server-lifecycle.db'
const TOKEN = generateToken()

function cleanDb() {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      unlinkSync(DB_PATH + suffix)
    } catch {}
  }
}

describe('daemon server shutdown cleanup', () => {
  it('stop() stops heartbeat, closes the approval broker and stops channel loops once', async () => {
    cleanDb()
    const db = new DaemonDatabase(DB_PATH)
    db.init()
    const sm = new SessionManager(db)
    const pool = new WorkerPool(db)
    const server = createServer({
      db,
      sm,
      pool,
      token: TOKEN,
      tokenPath: '/tmp/mipham-server-lifecycle.token',
      port: PORT,
      hostname: '127.0.0.1',
      agentManager: new AgentManager(db),
      goalManager: new GoalManager(db),
      scheduleManager: new ScheduleManager(db, pool),
      rateLimiter: new RateLimiter(1000, 60_000),
      telegram: {
        config: { botToken: '123:abc', allowedChatIds: ['111'] },
        cwd: '/tmp',
        provider: 'anthropic',
        model: 'claude',
      },
    })
    try {
      for (let i = 0; i < 50; i++) {
        try {
          await fetch(`http://127.0.0.1:${PORT}/api/v1/health`)
          break
        } catch {
          await new Promise((r) => setTimeout(r, 20))
        }
      }

      // 启动时：有配置渠道 ⇒ 建 broker、启心跳、启动 Telegram poller
      expect(lifecycle.createBroker).toHaveBeenCalledTimes(1)
      expect(lifecycle.startHeartbeat).toHaveBeenCalledTimes(1)
      expect(lifecycle.startPoller).toHaveBeenCalledTimes(1)
      expect(lifecycle.stopHeartbeat).not.toHaveBeenCalled()
      expect(lifecycle.broker.close).not.toHaveBeenCalled()
      expect(lifecycle.stopPoller).not.toHaveBeenCalled()

      await server.stop()

      expect(lifecycle.stopHeartbeat).toHaveBeenCalledTimes(1)
      expect(lifecycle.broker.close).toHaveBeenCalledTimes(1)
      expect(lifecycle.stopPoller).toHaveBeenCalledTimes(1)

      // 第二次 stop 不重复清理（幂等）
      await server.stop()
      expect(lifecycle.stopHeartbeat).toHaveBeenCalledTimes(1)
      expect(lifecycle.broker.close).toHaveBeenCalledTimes(1)
      expect(lifecycle.stopPoller).toHaveBeenCalledTimes(1)
    } finally {
      db.close()
      cleanDb()
    }
  })
})
