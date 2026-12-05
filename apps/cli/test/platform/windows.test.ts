import { describe, it, expect } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveShellCommand } from '../../src/tools/exec/shell'
import { buildSearchFallback } from '../../src/tools/file/grep'
import { killProcessTree } from '../../src/security/process-kill'

/**
 * 真 Windows 上的行为（CI 的 windows-latest 跑这一组；其它平台整组跳过）。
 * 构造测试在 shell-resolution / grep-fallback-args 里；这里证明它们调用的
 * 东西在这台机器上确实能跑：PowerShell 能执行、taskkill 能终止、findstr 能搜到。
 */

const onWindows = process.platform === 'win32'

describe.skipIf(!onWindows)('Windows 真实行为', () => {
  it('解析出的 shell 真的能执行命令', () => {
    const resolved = resolveShellCommand('Write-Output "mipham-windows-ok"')
    expect(resolved.ok).toBe(true)
    if (!resolved.ok) return

    const result = spawnSync(resolved.shell.file, resolved.shell.args, { encoding: 'utf8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('mipham-windows-ok')
  })

  it('killProcessTree 终止整棵进程树（taskkill /T）', async () => {
    const child = spawn('powershell', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 30'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    expect(child.pid).toBeDefined()

    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
    killProcessTree(child.pid!)
    const code = await Promise.race([
      exited,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('child survived taskkill')), 10_000),
      ),
    ])

    expect(code).not.toBe(0)
  })

  it('findstr 回退真的能搜到（模式经 /G: 文件传递）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-win-grep-'))
    try {
      writeFileSync(join(dir, 'sample.txt'), 'first line\nneedle here\n')
      const patternFile = join(dir, 'pattern.txt')
      writeFileSync(patternFile, 'needle\n')

      const fallback = buildSearchFallback({
        platform: 'win32',
        pattern: 'needle',
        searchPath: dir,
        patternFile,
        isDirectory: true,
      })
      expect(fallback.ok).toBe(true)
      if (!fallback.ok) return

      const result = spawnSync(fallback.cmd[0]!, fallback.cmd.slice(1), { encoding: 'utf8' })
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('needle here')
      expect(result.stdout).toContain(':2:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
