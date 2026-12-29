import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Message } from '../../src/shared/types'

const { HOME } = vi.hoisted(() => ({
  HOME: `${(process.env.TMPDIR || '/tmp').replace(/\/$/, '')}/mipham-test-session-state-home`,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

import { SessionStore } from '../../src/core/session-store'
import { SessionLog } from '../../src/core/session-log'
import { createSideBranch } from '../../src/core/session-branch'
import { getCommand } from '../../src/ui/commands'
import { miphamHome } from '../../src/core/paths.ts'

function fakeCtx(messages: Message[] = [], currentName = 'running-session') {
  return {
    engine: {
      getContext: () => ({
        getMessages: () => messages,
        getLog: () => ({ getName: () => currentName }),
      }),
      getTools: () => new Map(),
      isRemote: false,
      getUsageTracker: () => ({ totalApiTokens: 0 }),
      getPermission: () => ({ getMode: () => 'default' }),
    },
    config: { providers: [] },
    sessionId: currentName,
    providerId: 'test',
    modelId: 'model-x',
    version: '0',
    setSessionTitle: vi.fn(),
    setEffort: vi.fn(),
    setFocusMode: vi.fn(),
    setGoal: vi.fn(),
    t: (key: string) => key,
  }
}

beforeEach(() => rmSync(HOME, { recursive: true, force: true }))
afterEach(() => rmSync(HOME, { recursive: true, force: true }))

describe('session read/unread and archive state', () => {
  it('tracks read state and archive state per session', () => {
    SessionStore.save('s-one', [{ role: 'user', content: 'a' }])
    SessionStore.save('s-two', [{ role: 'user', content: 'b' }])
    expect(SessionStore.setRead('s-one', false)).toBe(true)
    expect(SessionStore.list().find((s) => s.name === 's-one')?.read).toBe(false)
    expect(SessionStore.setRead('s-one', true)).toBe(true)
    expect(SessionStore.list().find((s) => s.name === 's-one')?.read).toBe(true)
    expect(SessionStore.setRead('missing-session', false)).toBe(false)

    expect(SessionStore.setArchived('s-two', true)).toBe(true)
    expect(SessionStore.list().find((s) => s.name === 's-two')?.archived).toBe(true)
    // Archived sessions are skipped by getLatest.
    expect(SessionStore.getLatest()?.name).toBe('s-one')
  })

  it('archives all except the running session and restores all', () => {
    SessionStore.save('s-keep', [{ role: 'user', content: 'keep' }])
    SessionStore.save('s-arch1', [{ role: 'user', content: '1' }])
    SessionStore.save('s-arch2', [{ role: 'user', content: '2' }])
    expect(SessionStore.archiveAll('s-keep')).toBe(2)
    const rows = SessionStore.list()
    expect(rows.find((s) => s.name === 's-keep')?.archived).toBeUndefined()
    expect(rows.find((s) => s.name === 's-arch1')?.archived).toBe(true)
    expect(rows.find((s) => s.name === 's-arch2')?.archived).toBe(true)
    // Re-archiving changes nothing.
    expect(SessionStore.archiveAll('s-keep')).toBe(0)
    expect(SessionStore.unarchiveAll()).toBe(2)
    expect(SessionStore.list().every((s) => s.archived !== true)).toBe(true)
  })

  it('/resume subcommands manage read/unread, archive and archived list', async () => {
    SessionStore.save('cmd-a', [{ role: 'user', content: 'a' }])
    SessionStore.save('cmd-b', [{ role: 'user', content: 'b' }])
    const handler = getCommand('/resume')!
    const ctx = fakeCtx([], 'running-session')

    const marked = await handler(ctx as never, ['unread', 'cmd-a'])
    expect(marked.content).toContain('unread')
    expect(SessionStore.list().find((s) => s.name === 'cmd-a')?.read).toBe(false)

    const unreadList = await handler(ctx as never, ['unread'])
    expect(unreadList.content).toContain('cmd-a')
    expect(unreadList.content).not.toContain('cmd-b')
    expect(unreadList.content).toContain('●')

    const archived = await handler(ctx as never, ['archive', 'all'])
    expect(archived.content).toContain('Archived 2')
    const emptyList = await handler(ctx as never, [''])
    expect(emptyList.content).not.toContain('cmd-a')
    expect(emptyList.content).toContain('Archived: 2')

    const archivedList = await handler(ctx as never, ['archived'])
    expect(archivedList.content).toContain('cmd-a')
    expect(archivedList.content).toContain('cmd-b')

    const restored = await handler(ctx as never, ['unarchive', 'all'])
    expect(restored.content).toContain('Restored 2')
    const list = await handler(ctx as never, [''])
    expect(list.content).toContain('cmd-a')
    expect(list.content).toContain('/resume unread')
    const readMarked = await handler(ctx as never, ['read', 'cmd-a'])
    expect(readMarked.content).toContain('read')
    expect(SessionStore.list().find((s) => s.name === 'cmd-a')?.read).toBe(true)
  })
})

describe('auto-unread and bulk read state', () => {
  it('preserves and updates read state through save/saveLog metadata', () => {
    const msgs: Message[] = [{ role: 'user', content: 'headless result' }]
    SessionStore.save('auto-unread', msgs, { read: false })
    expect(SessionStore.list().find((s) => s.name === 'auto-unread')?.read).toBe(false)
    // A later save without an explicit read flag keeps the stored state.
    SessionStore.save('auto-unread', msgs)
    expect(SessionStore.list().find((s) => s.name === 'auto-unread')?.read).toBe(false)
    // Interactive completion marks it read.
    SessionStore.save('auto-unread', msgs, { read: true })
    expect(SessionStore.list().find((s) => s.name === 'auto-unread')?.read).toBe(true)

    SessionStore.saveLog('log-unread', new SessionLog('log-unread'), { read: false })
    expect(SessionStore.list().find((s) => s.name === 'log-unread')?.read).toBe(false)
  })

  it('marks all sessions read/unread while leaving the running session alone', async () => {
    SessionStore.save('bulk-a', [{ role: 'user', content: 'a' }], { read: false })
    SessionStore.save('bulk-b', [{ role: 'user', content: 'b' }], { read: true })
    SessionStore.save('bulk-run', [{ role: 'user', content: 'run' }], { read: true })
    expect(SessionStore.setReadAll(false, 'bulk-run')).toBe(1)
    expect(SessionStore.list().find((s) => s.name === 'bulk-a')?.read).toBe(false)
    expect(SessionStore.list().find((s) => s.name === 'bulk-b')?.read).toBe(false)
    expect(SessionStore.list().find((s) => s.name === 'bulk-run')?.read).toBe(true)
    expect(SessionStore.setReadAll(true)).toBe(2)
    expect(SessionStore.list().find((s) => s.name === 'bulk-a')?.read).toBe(true)

    const handler = getCommand('/resume')!
    const ctx = fakeCtx([], 'running-session')
    SessionStore.save('bulk-c', [{ role: 'user', content: 'c' }], { read: true })
    const unreadAll = await handler(ctx as never, ['unread', 'all'])
    expect(unreadAll.content).toContain('Marked 4 session(s) as unread')
    const readAll = await handler(ctx as never, ['read', 'all'])
    expect(readAll.content).toContain('Marked 4 session(s) as read')
  })
})

describe('side conversation branches', () => {
  const messages: Message[] = [
    { role: 'user', content: 'main question' },
    { role: 'assistant', content: 'main answer' },
  ]

  it('creates a new saved branch without changing the current session', () => {
    SessionStore.save('main-session', messages)
    const result = createSideBranch({
      messages,
      sourceName: 'main-session',
      provider: 'test',
      model: 'model-x',
      cwd: '/tmp/project',
      name: 'explore option',
      now: new Date('2026-12-29T12:00:00Z'),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.name).toBe('explore_option')
    expect(result.messageCount).toBe(2)
    const branch = SessionStore.load(result.name)
    expect(branch?.messages).toEqual(messages)
    expect(branch?.metadata.branchedFrom).toBe('main-session')
    expect(SessionStore.load('main-session')?.messages).toEqual(messages)
    // The branch's session log records lineage in its session/start event.
    const logPath = join(miphamHome('sessions'), `${result.name}.jsonl`)
    expect(existsSync(logPath)).toBe(true)
    expect(readFileSync(logPath, 'utf-8')).toContain('"branchedFrom":"main-session"')
  })

  it('makes duplicate names unique and refuses empty conversations', () => {
    SessionStore.save('taken', [{ role: 'user', content: 'x' }])
    const first = createSideBranch({
      messages,
      sourceName: 'main',
      provider: 'test',
      model: 'm',
      name: 'taken',
    })
    expect(first.ok && first.name).toBe('taken-2')
    const second = createSideBranch({
      messages,
      sourceName: 'main',
      provider: 'test',
      model: 'm',
      name: 'taken',
    })
    expect(second.ok && second.name).toBe('taken-3')
    const empty = createSideBranch({
      messages: [],
      sourceName: 'main',
      provider: 'test',
      model: 'm',
    })
    expect(empty.ok).toBe(false)
  })

  it('/side command reports the branch name and keeps the source untouched', async () => {
    const ctx = fakeCtx(messages, 'running-session')
    const result = await getCommand('/side')!(ctx as never, ['my', 'branch'])
    expect(result.content).toContain('Side branch created: my_branch')
    expect(result.content).toContain('Messages copied: 2')
    expect(result.content).toContain('running-session (unchanged)')
    expect(result.content).toContain('mipham --resume "my_branch"')
    expect(SessionStore.load('my_branch')?.metadata.branchedFrom).toBe('running-session')
  })
})
