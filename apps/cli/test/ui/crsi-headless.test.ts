import { describe, it, expect } from 'vitest'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isCrsiWriteCommand, runCrsiHeadless } from '../../src/ui/crsi-headless'
import type { QueryEngine } from '../../src/core/engine'
import type { MiphamConfig } from '../../src/shared/index.ts'

const MOCK_CONFIG = { providers: [] } as unknown as MiphamConfig

describe('runCrsiHeadless', () => {
  it('routes to the same /crsi handler and honors the provided session cwd', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'mipham-headless-crsi-'))
    try {
      mkdirSync(join(repo, 'apps', 'cli'), { recursive: true })
      const realLessons = join(import.meta.dirname, '..', '..', 'crsi-lessons.md')
      copyFileSync(realLessons, join(repo, 'apps', 'cli', 'crsi-lessons.md'))

      const result = await runCrsiHeadless(['lessons'], {
        engine: {} as QueryEngine,
        sessionId: 'headless-session',
        cwd: repo,
        config: MOCK_CONFIG,
      })
      expect(result.ok).toBe(true)
      if (result.ok) {
        // The handler read the injected session cwd, not process.cwd().
        expect(result.content).toContain(join(repo, 'apps', 'cli', 'crsi-lessons.md'))
      }
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('blocks write subcommands on remote/channel surfaces unless allowWrite is set', async () => {
    const blocked = await runCrsiHeadless(['modify', '--approve'], {
      engine: {} as QueryEngine,
      sessionId: 'headless-session',
      cwd: tmpdir(),
      config: MOCK_CONFIG,
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error).toContain('write command')

    const rollbackBlocked = await runCrsiHeadless(['rollback', 'abc1234'], {
      engine: {} as QueryEngine,
      sessionId: 'headless-session',
      cwd: tmpdir(),
      config: MOCK_CONFIG,
    })
    expect(rollbackBlocked.ok).toBe(false)

    for (const args of [
      ['cycle'],
      ['propose', '--pending'],
      ['retire', 'abc'],
      ['meta', '--apply'],
      ['inbox', '--ignore', '1'],
    ]) {
      const res = await runCrsiHeadless(args, {
        engine: {} as QueryEngine,
        sessionId: 'headless-session',
        cwd: tmpdir(),
        config: MOCK_CONFIG,
      })
      expect(res.ok).toBe(false)
    }

    // Non-write commands stay allowed (usage output, same as the existing test).
    const readOnly = await runCrsiHeadless(['not-a-real-subcommand'], {
      engine: {} as QueryEngine,
      sessionId: 'headless-session',
      cwd: tmpdir(),
      config: MOCK_CONFIG,
    })
    expect(readOnly.ok).toBe(true)
  })

  it('returns handler errors as {ok:false,error} instead of throwing', async () => {
    const result = await runCrsiHeadless(['not-a-real-subcommand'], {
      engine: {} as QueryEngine,
      sessionId: 'headless-session',
      cwd: tmpdir(),
      config: MOCK_CONFIG,
    })
    // Unknown subcommand prints usage (ok), while a throwing command is caught below.
    expect(result.ok).toBe(true)

    const broken = await runCrsiHeadless(['rules'], {
      engine: {
        getRuleEngine: () => {
          throw new Error('rule engine exploded')
        },
      } as unknown as QueryEngine,
      sessionId: 'headless-session',
      cwd: tmpdir(),
      config: MOCK_CONFIG,
    })
    expect(broken).toEqual({ ok: false, error: 'rule engine exploded' })
  })
})

describe('isCrsiWriteCommand', () => {
  it('covers retire / meta --apply / inbox mutations / review records and leaves reads alone', () => {
    expect(isCrsiWriteCommand(['retire', 'abc'])).toBe(true)
    expect(isCrsiWriteCommand(['meta', '--apply'])).toBe(true)
    expect(isCrsiWriteCommand(['inbox', '--ignore', '1'])).toBe(true)
    expect(isCrsiWriteCommand(['inbox', '--clear', 'all'])).toBe(true)
    expect(isCrsiWriteCommand(['review', '--confirm', 'all'])).toBe(true)
    expect(isCrsiWriteCommand(['meta'])).toBe(false)
    expect(isCrsiWriteCommand(['inbox'])).toBe(false)
    expect(isCrsiWriteCommand(['review'])).toBe(false)
  })
})
