import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-export-full-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

import { SessionLog } from '../../src/core/session-log'
import { getCommand } from '../../src/ui/commands'

let workDir: string
let cwdSpy: ReturnType<typeof vi.spyOn>

function makeCtx(log: SessionLog) {
  const current = [{ role: 'assistant' as const, content: 'current answer after compaction' }]
  return {
    engine: {
      getContext: () => ({
        getMessages: () => current,
        getLog: () => log,
      }),
    },
    sessionId: log.getName(),
    providerId: 'test-provider',
    modelId: 'test-model',
    t: (key: string, params?: Record<string, string>) =>
      params ? `${key}:${Object.values(params).join(' ')}` : key,
  } as never
}

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  workDir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-export-full-')))
  cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(workDir)
})

afterEach(() => {
  cwdSpy.mockRestore()
  rmSync(workDir, { recursive: true, force: true })
  rmSync(HOME, { recursive: true, force: true })
})

describe('/export --full', () => {
  function seedLog(name: string): SessionLog {
    const log = new SessionLog(name)
    log.append({
      type: 'session/start',
      at: 100,
      sessionId: name,
      provider: 'test-provider',
      model: 'test-model',
      cwd: workDir,
    })
    log.append({
      type: 'user/message',
      at: 101,
      message: { role: 'user', content: 'old question before compaction' },
    })
    log.append({
      type: 'tool/call',
      at: 102,
      id: 'call_1',
      name: 'Read',
      input: { file_path: 'a.ts' },
    })
    log.append({
      type: 'tool/result',
      at: 103,
      id: 'call_1',
      result: {
        success: false,
        content: '',
        error: 'Permission denied',
        errorCode: 'permission_denied',
      },
    })
    log.append({
      type: 'compaction/summary',
      at: 104,
      summary: 'Earlier work summarized.',
      replacedCount: 2,
    })
    log.append({
      type: 'user/message',
      at: 105,
      message: { role: 'user', content: 'fresh question' },
    })
    return log
  }

  it('exports the complete session log and original log path', async () => {
    const log = seedLog('full-export-session')
    const res = (await getCommand('/export')!(makeCtx(log), ['--full'])) as { content: string }
    const files = readdirSync(workDir).filter((f) => f.startsWith('mipham-export-full-'))
    expect(files).toHaveLength(1)
    const markdown = readFileSync(join(workDir, files[0]!), 'utf-8')
    expect(markdown).toContain('old question before compaction')
    expect(markdown).toContain('fresh question')
    expect(markdown).toContain('Tool call: `Read`')
    expect(markdown).toContain('Permission denied')
    expect(markdown).toContain('[permission_denied]')
    expect(markdown).toContain('Compaction summary (replaced 2 message(s))')
    const expectedLogPath = join(HOME, '.mipham', 'sessions', 'full-export-session.jsonl')
    expect(markdown).toContain(`Source log: ${expectedLogPath}`)
    expect(res.content).toContain(`Original session log: ${expectedLogPath}`)
    expect(res.content).toContain('Events included: 6')
  })

  it('keeps the default export scoped to the current context', async () => {
    const log = seedLog('compact-export-session')
    const res = (await getCommand('/export')!(makeCtx(log), [])) as { content: string }
    const files = readdirSync(workDir).filter((f) => f.startsWith('mipham-export-'))
    expect(files).toHaveLength(1)
    const markdown = readFileSync(join(workDir, files[0]!), 'utf-8')
    expect(markdown).toContain('current answer after compaction')
    expect(markdown).not.toContain('old question before compaction')
    expect(markdown).not.toContain('Source log:')
    expect(res.content).not.toContain('Original session log')
  })
})

describe('/export secret masking', () => {
  it('masks secret-like values by default and reveals them with --reveal', async () => {
    const log = new SessionLog('secret-export-session')
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456'
    const ctx = {
      engine: {
        getContext: () => ({
          getMessages: () => [{ role: 'user', content: `my key is ${secret}` }],
          getLog: () => log,
        }),
      },
      sessionId: log.getName(),
      providerId: 'p',
      modelId: 'm',
      t: (key: string, params?: Record<string, string>) =>
        params ? `${key}:${Object.values(params).join(' ')}` : key,
    } as never
    const masked = (await getCommand('/export')!(ctx, [])) as { content: string }
    const files = readdirSync(workDir).filter((f) => f.startsWith('mipham-export-'))
    expect(files).toHaveLength(1)
    const maskedFile = readFileSync(join(workDir, files[0]!), 'utf-8')
    expect(maskedFile).not.toContain(secret)
    expect(maskedFile).toContain('[REDACTED]')
    expect(masked.content).toContain('Masked 1 secret-like value')

    const revealed = (await getCommand('/export')!(ctx, ['--reveal'])) as { content: string }
    const revealedFile = readFileSync(join(workDir, files[0]!), 'utf-8')
    expect(revealedFile).toContain(secret)
    expect(revealed.content).not.toContain('Masked')
  })
})
