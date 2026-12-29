import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-config-aux-models`,
  }
})

import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { loadConfig } from '../../src/config/loader'

const MIPHAM_HOME = join(homedir(), '.mipham')
const CWD = join(homedir(), 'proj')

function writeProjectConfig(yaml: string): void {
  mkdirSync(join(CWD, '.mipham'), { recursive: true })
  writeFileSync(join(CWD, '.mipham', 'config.yml'), yaml, 'utf-8')
}

function writeUserConfig(yaml: string): void {
  mkdirSync(MIPHAM_HOME, { recursive: true })
  writeFileSync(join(MIPHAM_HOME, 'config.yml'), yaml, 'utf-8')
}

describe('config.auxiliaryModels trust boundary', () => {
  let stderr: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(MIPHAM_HOME, { recursive: true })
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })

  afterEach(() => {
    stderr.mockRestore()
    rmSync(homedir(), { recursive: true, force: true })
  })

  it('ignores auxiliaryModels from a project config and warns', () => {
    writeProjectConfig(
      'auxiliaryModels:\n  compaction:\n    provider: other\n    model: small-model\n',
    )
    const config = loadConfig(CWD)
    expect(config.auxiliaryModels).toBeUndefined()
    expect(String(stderr.mock.calls.map((c: unknown[]) => c[0]).join(''))).toContain(
      'ignored auxiliaryModels from project config',
    )
  })

  it('honors auxiliaryModels from the user config', () => {
    writeUserConfig(
      'auxiliaryModels:\n  compaction:\n    provider: other\n    model: small-model\n  critique:\n    model: critic-mini\n',
    )
    const config = loadConfig(CWD)
    expect(config.auxiliaryModels).toEqual({
      compaction: { provider: 'other', model: 'small-model' },
      critique: { model: 'critic-mini' },
    })
    expect(String(stderr.mock.calls.map((c: unknown[]) => c[0]).join(''))).not.toContain(
      'ignored auxiliaryModels',
    )
  })

  it('keeps a user auxiliaryModels block even when the project tries to set one', () => {
    writeProjectConfig('auxiliaryModels:\n  compaction:\n    model: repo-model\n')
    writeUserConfig('auxiliaryModels:\n  compaction:\n    model: user-model\n')
    const config = loadConfig(CWD)
    expect(config.auxiliaryModels).toEqual({ compaction: { model: 'user-model' } })
  })
})
