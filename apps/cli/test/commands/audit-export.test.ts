import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate from the real ~/.mipham — the ledger and the price book both live there.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-audit-export` }
})

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCommand } from '../../src/ui/commands'
import type { SessionEvent } from '../../src/core/session-log'
import type { CommandContext } from '../../src/ui/commands'
import type { AuditReport } from '../../src/core/audit-export'

/**
 * `/audit export` —— 把这次会话的本地日志落成一份 JSON。
 *
 * 三个来源的可信边界各不相同（会话日志完整、裁决台账只有分类器裁决、用量在内存里），
 * 命令的职责是把它们**原样带出**并说清边界，不是合成一个「可信」总分。
 */

const T0 = Date.parse('2026-12-05T09:00:00.000Z')
const auditPath = join(tmpdir(), 'mipham-test-audit-export')

const ledgerFile = () => join(auditPath, '.mipham', 'permission-audit.jsonl')
const pricingFile = () => join(auditPath, '.mipham', 'pricing.json')

const events: SessionEvent[] = [
  {
    type: 'session/start',
    at: T0,
    sessionId: 'sess-1',
    provider: 'test',
    model: 'model',
    cwd: '/work/proj',
    permissionMode: 'auto',
  },
  { type: 'tool/call', at: T0 + 10, id: 'a', name: 'Read', input: { file_path: '/x' } },
  {
    type: 'tool/result',
    at: T0 + 20,
    id: 'a',
    result: { success: false, content: '', error: 'no' },
  },
]

const usage = {
  apiInputTokens: 1000,
  apiOutputTokens: 500,
  apiCacheReadTokens: 2000,
  apiCacheWriteTokens: 100,
  estimatedTokens: 0,
  tools: {},
}

function makeCtx(overrides: { isRemote?: boolean; log?: boolean } = {}) {
  const log = {
    events: () => events,
    getName: () => 'demo',
  }
  return {
    engine: {
      isRemote: overrides.isRemote ?? false,
      getContext: () => ({ getLog: () => (overrides.log === false ? undefined : log) }),
      getUsageTracker: () => ({ getSummary: () => usage }),
      getPermission: () => ({ getMode: () => 'auto' }),
    },
    config: {},
    providerId: 'test',
    modelId: 'model',
    version: '0.0.0',
    sessionId: 'sess-1',
    t: (k: string) => k,
  } as unknown as CommandContext
}

beforeEach(() => {
  rmSync(auditPath, { recursive: true, force: true })
  mkdirSync(join(auditPath, '.mipham'), { recursive: true })
})

afterEach(() => {
  rmSync(auditPath, { recursive: true, force: true })
})

describe('/audit export', () => {
  it('落盘 JSON：会话、工具、窗口内裁决、用量与费用', async () => {
    writeFileSync(
      ledgerFile(),
      [
        // Before the session started — belongs to someone else's run.
        JSON.stringify({
          at: '2026-12-05T08:00:00.000Z',
          mode: 'auto',
          tool: 'Bash',
          verdict: 'deny',
          level: 'deny',
        }),
        JSON.stringify({
          at: '2026-12-05T09:00:30.000Z',
          mode: 'auto',
          tool: 'Read',
          verdict: 'allow',
          level: 'allow',
        }),
      ].join('\n') + '\n',
    )
    writeFileSync(
      pricingFile(),
      JSON.stringify({
        providers: {
          test: {
            model: {
              currency: 'USD',
              inputPerM: 1,
              outputPerM: 2,
              cacheReadPerM: 0.1,
              cacheWritePerM: 0.5,
            },
          },
        },
      }),
    )

    const outPath = join(auditPath, 'audit.json')
    const { content } = await getCommand('/audit')!(makeCtx(), ['export', outPath])

    expect(existsSync(outPath)).toBe(true)
    const report = JSON.parse(readFileSync(outPath, 'utf-8')) as AuditReport
    expect(report.format).toBe('mipham-audit/v1')
    expect(report.session).toMatchObject({
      id: 'sess-1',
      name: 'demo',
      provider: 'test',
      model: 'model',
      cwd: '/work/proj',
      permissionMode: 'auto',
      events: events.length,
    })
    expect(report.tools).toMatchObject({
      calls: 1,
      failures: 1,
      byName: [{ name: 'Read', calls: 1, failures: 1 }],
    })
    // The 08:00 denial happened before this session started and is not exported.
    expect(report.permission.rulings).toHaveLength(1)
    expect(report.permission.rulings[0]!.tool).toBe('Read')
    expect(report.usage!.apiInputTokens).toBe(1000)
    expect(report.cost.kind).toBe('ok')

    expect(content).toContain('Wrote ' + outPath)
    expect(content).toContain('1 allowed')
  })

  it('没有会话日志时说清「没东西可导出」，不写空文件', async () => {
    const outPath = join(auditPath, 'none.json')
    const { content } = await getCommand('/audit')!(makeCtx({ log: false }), ['export', outPath])
    expect(content).toContain('nothing to export')
    expect(existsSync(outPath)).toBe(false)
  })

  it('未指定路径时写到当前目录的 mipham-audit-<ts>.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-audit-cwd-'))
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      const { content } = await getCommand('/audit')!(makeCtx(), ['export'])
      expect(content).toContain(dir)
      const written = readdirSync(dir).filter((f) => /^mipham-audit-.*\.json$/.test(f))
      expect(written).toHaveLength(1)
    } finally {
      cwdSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('attached 到 daemon 时点名覆盖范围', async () => {
    const { content } = await getCommand('/audit')!(makeCtx({ isRemote: true }), [
      'export',
      join(auditPath, 'remote.json'),
    ])
    expect(content).toContain('Attached to a daemon')
  })
})
