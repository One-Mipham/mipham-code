import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate both session and cron storage to a temp homedir.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-session-delete`,
  }
})

import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { SessionStore } from '../../src/core/session-store'
import { deleteSessionCascade } from '../../src/core/session-delete'
import { writeJob, readAllJobs, type CronJob } from '../../src/tools/scheduling/cron'

const HOME = homedir()
const CRON_DIR = join(HOME, '.mipham', 'cron')

function saveSession(name: string, branchedFrom?: string): void {
  SessionStore.save(name, [{ role: 'user', content: `hello ${name}` }], {
    provider: 'test',
    model: 'test-model',
    cwd: '/tmp/test',
    ...(branchedFrom ? { branchedFrom } : {}),
  })
}

function saveCron(id: string, sessionId: string): void {
  const job: CronJob = {
    id,
    cron: '*/5 * * * *',
    prompt: `job ${id}`,
    recurring: true,
    createdAt: '2026-12-31T00:00:00.000Z',
    nextFire: '2027-01-01T00:00:00.000Z',
    lastFired: null,
    cwd: '/tmp/test',
    sessionId,
  }
  writeJob(job)
}

describe('deleteSessionCascade', () => {
  beforeEach(() => {
    rmSync(join(HOME, '.mipham'), { recursive: true, force: true })
  })

  afterEach(() => {
    rmSync(join(HOME, '.mipham'), { recursive: true, force: true })
  })

  it('deletes the session plus its side conversations and owned cron jobs', () => {
    saveSession('parent')
    saveSession('side-1', 'parent')
    saveSession('side-2', 'side-1')
    saveSession('other')
    saveCron('cron-parent', 'parent')
    saveCron('cron-side', 'side-2')
    saveCron('cron-other', 'other')

    const result = deleteSessionCascade('parent')

    expect(result.deleted).toBe(true)
    expect(result.sideConversations).toEqual(['side-1', 'side-2'])
    expect(result.cronJobs.sort()).toEqual(['cron-parent', 'cron-side'])
    expect(SessionStore.load('parent')).toBeNull()
    expect(SessionStore.load('side-1')).toBeNull()
    expect(SessionStore.load('side-2')).toBeNull()
    expect(SessionStore.load('other')).not.toBeNull()
    expect(readAllJobs().map((j) => j.id)).toEqual(['cron-other'])
  })

  it('only deletes the named session when it has no dependents', () => {
    saveSession('solo')
    const result = deleteSessionCascade('solo')
    expect(result).toEqual({ deleted: true, sideConversations: [], cronJobs: [] })
    expect(SessionStore.load('solo')).toBeNull()
  })

  it('returns deleted=false and touches nothing when the target does not exist', () => {
    saveSession('side-orphan', 'missing-parent')
    saveCron('cron-orphan', 'missing-parent')

    const result = deleteSessionCascade('missing-parent')

    expect(result).toEqual({ deleted: false, sideConversations: [], cronJobs: [] })
    expect(SessionStore.load('side-orphan')).not.toBeNull()
    expect(existsSync(join(CRON_DIR, 'cron-orphan.json'))).toBe(true)
  })
})
