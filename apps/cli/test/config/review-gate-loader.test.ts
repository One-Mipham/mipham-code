import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Isolate from the real ~/.mipham — loadReviewGateConfig reads the user-level file.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-review-gate`,
  }
})

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { loadReviewGateConfig } from '../../src/config/loader'

const HOME = homedir()
const MIPHAM_HOME = join(HOME, '.mipham')
const CWD = join(HOME, 'proj')

function writeSettings(path: string, doc: unknown): void {
  writeFileSync(path, JSON.stringify(doc))
}

describe('loadReviewGateConfig', () => {
  beforeEach(() => {
    rmSync(HOME, { recursive: true, force: true })
    mkdirSync(MIPHAM_HOME, { recursive: true })
    mkdirSync(join(CWD, '.mipham'), { recursive: true })
  })

  afterEach(() => {
    rmSync(HOME, { recursive: true, force: true })
  })

  it('defaults to enabled with 2 rounds', () => {
    expect(loadReviewGateConfig()).toEqual({ enabled: true, maxRounds: 2 })
  })

  it('honours enabled:false', () => {
    writeSettings(join(MIPHAM_HOME, 'settings.json'), { reviewGate: { enabled: false } })
    expect(loadReviewGateConfig()).toEqual({ enabled: false, maxRounds: 2 })
  })

  it('clamps maxRounds into [1,5]', () => {
    writeSettings(join(MIPHAM_HOME, 'settings.json'), { reviewGate: { maxRounds: 0 } })
    expect(loadReviewGateConfig().maxRounds).toBe(1)

    writeSettings(join(MIPHAM_HOME, 'settings.json'), { reviewGate: { maxRounds: 9 } })
    expect(loadReviewGateConfig().maxRounds).toBe(5)
  })

  it('ignores a project-level reviewGate', () => {
    writeSettings(join(CWD, '.mipham', 'settings.json'), { reviewGate: { enabled: false } })
    expect(loadReviewGateConfig()).toEqual({ enabled: true, maxRounds: 2 })
  })

  it('returns defaults for a malformed settings file', () => {
    writeFileSync(join(MIPHAM_HOME, 'settings.json'), '{not json')
    expect(loadReviewGateConfig()).toEqual({ enabled: true, maxRounds: 2 })
  })
})
