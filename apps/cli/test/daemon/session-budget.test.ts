import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-session-budget` }
})

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SessionEvent } from '../../src/core/session-log'
import type { PriceBook } from '../../src/providers/pricing'
import { spentBeforeThisProcess } from '../../src/daemon/session-budget'

/**
 * 帽子的跨进程结转。
 *
 * 内存账本随进程消失；磁盘上每轮一张累计用量快照。不做结转的话，重启 daemon
 * 就把已花金额清零 —— 一个能靠重启绕过的消费上限不是上限。结转的边界要写清楚：
 * 每一代用它自己 `session/start` 记录的 provider/model 计价；**任何一代算不出钱
 * （缺单价、币种不符、代内没记 model）就整笔不结转**，不拿「能算的那部分」冒充
 * 总额（那不是少算一点的帽子，那是把未知当成了已知）。
 */

const T0 = Date.parse('2026-12-05T09:00:00.000Z')
const LOG_DIR = join(homedir(), '.mipham', 'daemon-sessions')
const SESSION = 'sess-spend'

const BOOK: PriceBook = {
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
    other: {
      'cheap-model': {
        currency: 'CNY',
        inputPerM: 1,
        outputPerM: 0,
        cacheReadPerM: 0,
        cacheWritePerM: 0,
      },
    },
  },
}

function start(at: number, provider = 'test', model = 'test-model'): SessionEvent {
  return { type: 'session/start', at, sessionId: SESSION, provider, model }
}

function snapshot(at: number, input: number): SessionEvent {
  return {
    type: 'usage/snapshot',
    at,
    usage: {
      apiInputTokens: input,
      apiOutputTokens: 0,
      apiCacheReadTokens: 0,
      apiCacheWriteTokens: 0,
      estimatedTokens: 0,
      tools: {},
    },
  }
}

function writeLog(events: SessionEvent[]): void {
  mkdirSync(LOG_DIR, { recursive: true })
  writeFileSync(
    join(LOG_DIR, `daemon-${SESSION}.jsonl`),
    events.map((e) => JSON.stringify(e)).join('\n') + '\n',
  )
}

beforeEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
})

afterEach(() => {
  rmSync(homedir(), { recursive: true, force: true })
})

describe('spentBeforeThisProcess', () => {
  it('两代同模型：按代取最后一张快照，计价后相加', () => {
    writeLog([
      start(T0),
      snapshot(T0 + 10, 500_000),
      snapshot(T0 + 20, 1_000_000), // 同代累计：只有这张算数
      start(T0 + 1000),
      snapshot(T0 + 1010, 2_000_000),
    ])
    // 3M input × $1/M = $3
    expect(spentBeforeThisProcess(SESSION, BOOK, 'USD')).toBeCloseTo(3, 9)
  })

  it('日志里没有快照：返回 undefined（没测过 ≠ 花了 0）', () => {
    writeLog([start(T0)])
    expect(spentBeforeThisProcess(SESSION, BOOK, 'USD')).toBeUndefined()
  })

  it('任何一代不可定价：整笔不结转，不拿能算的那部分充数', () => {
    writeLog([
      start(T0),
      snapshot(T0 + 10, 1_000_000),
      start(T0 + 1000, 'ghost-provider', 'ghost-model'),
      snapshot(T0 + 1010, 1_000_000),
    ])
    expect(spentBeforeThisProcess(SESSION, BOOK, 'USD')).toBeUndefined()
  })

  it('币种与帽子不符：不结转，也不做汇率换算', () => {
    writeLog([start(T0, 'other', 'cheap-model'), snapshot(T0 + 10, 1_000_000)])
    expect(spentBeforeThisProcess(SESSION, BOOK, 'USD')).toBeUndefined()
  })

  it('代内没记 provider/model（老日志）：不可定价 → 不结转', () => {
    writeLog([{ type: 'session/start', at: T0, sessionId: SESSION }, snapshot(T0 + 10, 1_000_000)])
    expect(spentBeforeThisProcess(SESSION, BOOK, 'USD')).toBeUndefined()
  })
})
