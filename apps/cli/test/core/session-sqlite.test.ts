import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-session-sqlite-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

import { SessionStore } from '../../src/core/session-store'
import { miphamHome } from '../../src/core/paths.ts'
import { setSessionStorageBackend } from '../../src/core/session-sqlite'

const DB_PATH = join(tmpdir(), `mipham-sqlite-test-${process.pid}.sqlite`)

function cleanDb() {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try {
      unlinkSync(DB_PATH + suffix)
    } catch {
      /* absent */
    }
  }
}

function sessionFile(name: string): string {
  return join(miphamHome('sessions'), `${name}.jsonl`)
}

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  cleanDb()
  process.env.MIPHAM_SESSION_SQLITE = '1'
  process.env.MIPHAM_SESSION_SQLITE_PATH = DB_PATH
  setSessionStorageBackend(undefined)
})

afterEach(() => {
  delete process.env.MIPHAM_SESSION_SQLITE
  delete process.env.MIPHAM_SESSION_SQLITE_PATH
  setSessionStorageBackend(undefined)
  cleanDb()
  rmSync(HOME, { recursive: true, force: true })
})

describe('optional SQLite session storage', () => {
  it('mirrors saves, serves list/load/loadLog when JSONL is missing, and keeps state', () => {
    const messages = [
      { role: 'user' as const, content: 'hello sqlite' },
      { role: 'assistant' as const, content: 'hi' },
    ]
    SessionStore.save('sql-one', messages, { provider: 'test', model: 'm' })
    expect(existsSync(DB_PATH)).toBe(true)
    expect(SessionStore.list().map((s) => s.name)).toContain('sql-one')

    // Remove the JSONL and index — SQLite must still answer.
    unlinkSync(sessionFile('sql-one'))
    const indexFile = join(miphamHome('sessions'), '.index.json')
    if (existsSync(indexFile)) unlinkSync(indexFile)

    const listed = SessionStore.list().find((s) => s.name === 'sql-one')
    expect(listed?.messageCount).toBe(2)
    const loaded = SessionStore.load('sql-one')
    expect(loaded?.messages).toEqual(messages)
    expect(loaded?.metadata.provider).toBe('test')
    expect(SessionStore.getLatest()?.name).toBe('sql-one')

    // loadLog recovers the transcript (and rewrites JSONL from the DB copy).
    const log = SessionStore.loadLog('sql-one')
    expect(log.events().some((e) => e.type === 'user/message')).toBe(true)
    expect(existsSync(sessionFile('sql-one'))).toBe(true)

    // Read/archived flags survive independently of the JSONL file.
    expect(SessionStore.setRead('sql-one', false)).toBe(true)
    expect(SessionStore.setArchived('sql-one', true)).toBe(true)
    unlinkSync(sessionFile('sql-one'))
    if (existsSync(indexFile)) unlinkSync(indexFile)
    const state = SessionStore.list().find((s) => s.name === 'sql-one')
    expect(state?.read).toBe(false)
    expect(state?.archived).toBe(true)
    expect(SessionStore.getLatest()).toBeNull()
    expect(SessionStore.setArchived('sql-one', false)).toBe(true)
    expect(SessionStore.getLatest()?.name).toBe('sql-one')
  })

  it('deletes mirrored rows (including SQLite-only sessions)', () => {
    SessionStore.save('sql-del', [{ role: 'user', content: 'x' }])
    unlinkSync(sessionFile('sql-del'))
    const indexFile = join(miphamHome('sessions'), '.index.json')
    if (existsSync(indexFile)) unlinkSync(indexFile)
    expect(SessionStore.delete('sql-del')).toBe(true)
    expect(SessionStore.list().map((s) => s.name)).not.toContain('sql-del')
    expect(SessionStore.load('sql-del')).toBeNull()
  })

  it('does nothing when disabled (env off)', () => {
    process.env.MIPHAM_SESSION_SQLITE = '0'
    SessionStore.save('jsonl-only', [{ role: 'user', content: 'x' }])
    expect(existsSync(DB_PATH)).toBe(false)
    expect(SessionStore.load('jsonl-only')?.messages).toEqual([{ role: 'user', content: 'x' }])
  })
})
