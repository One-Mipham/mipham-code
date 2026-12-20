import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { wrapCommand } from '../../src/security/sandbox'

/**
 * 真跑 `sandbox-exec`：策略不是纸面断言，写边界确实生效。
 *
 * 只在 macOS 且 `/usr/bin/sandbox-exec` 存在时运行；其它平台跳过。
 */

const canRun = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec')

describe.skipIf(!canRun)('sandbox-exec 集成', () => {
  function run(command: string, cwd: string, mode: 'workspace' | 'strict' = 'workspace') {
    const wrapped = wrapCommand(mode, cwd, 'bash', ['-c', command], { platform: 'darwin' })
    if (!wrapped.ok) throw new Error(wrapped.error)
    return spawnSync(wrapped.file, wrapped.args, { cwd, encoding: 'utf8' })
  }

  it('工作区内可写', () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-sbx-int-')))
    const result = run('echo hi > inside.txt', ws)

    expect(result.status).toBe(0)
    expect(existsSync(join(ws, 'inside.txt'))).toBe(true)
    rmSync(ws, { recursive: true, force: true })
  })

  it('工作区外（家目录）不可写', () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-sbx-int-')))
    // `os.homedir()` is globally mocked to a per-worker dir under `${tmpdir()}`
    // (`mipham-test-home-<pid>`) in vitest.setup.ts, and tmpdir is a writable
    // root — so homedir() would land *inside* the sandbox. The real HOME is
    // what is outside every allowed root.
    const realHome = process.env.HOME
    if (!realHome) throw new Error('HOME is required for this test')
    const outside = join(realHome, `.mipham-sbx-outside-${process.pid}`)
    const result = run(`echo hi > ${JSON.stringify(outside)}`, ws)

    expect(result.status).not.toBe(0)
    expect(existsSync(outside)).toBe(false)
    rmSync(ws, { recursive: true, force: true })
  })

  it('家目录文件仍可读（读不设限，只限制写与网络）', () => {
    const ws = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-sbx-int-')))
    const result = run('test -r "$HOME" && echo readable', ws)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('readable')
    rmSync(ws, { recursive: true, force: true })
  })
})
