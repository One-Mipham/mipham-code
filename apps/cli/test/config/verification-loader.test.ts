import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate from the real ~/.mipham — loadVerificationConfig reads the user-level file.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-verification`,
  }
})

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { loadVerificationConfig } from '../../src/config/loader'

const HOME = homedir()
const MIPHAM_HOME = join(HOME, '.mipham')
const CWD = join(HOME, 'proj')

function writeSettings(path: string, doc: unknown): void {
  writeFileSync(path, JSON.stringify(doc))
}

describe('loadVerificationConfig', () => {
  beforeEach(() => {
    rmSync(HOME, { recursive: true, force: true })
    mkdirSync(MIPHAM_HOME, { recursive: true })
    mkdirSync(join(CWD, '.mipham'), { recursive: true })
  })

  afterEach(() => {
    rmSync(HOME, { recursive: true, force: true })
  })

  it('defaults to enabled', () => {
    expect(loadVerificationConfig()).toEqual({ enabled: true })
  })

  it('honours enabled:false at the user level', () => {
    writeSettings(join(MIPHAM_HOME, 'settings.json'), { verification: { enabled: false } })
    expect(loadVerificationConfig()).toEqual({ enabled: false })
  })

  it('ignores a project-level verification key', () => {
    writeSettings(join(CWD, '.mipham', 'settings.json'), { verification: { enabled: false } })
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(CWD)
    try {
      expect(loadVerificationConfig()).toEqual({ enabled: true })
    } finally {
      cwdSpy.mockRestore()
    }
  })

  it('returns defaults for a malformed settings file', () => {
    writeFileSync(join(MIPHAM_HOME, 'settings.json'), '{not json')
    expect(loadVerificationConfig()).toEqual({ enabled: true })
  })
})
