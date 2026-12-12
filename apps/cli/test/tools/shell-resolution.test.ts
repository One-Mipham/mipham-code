import { describe, it, expect } from 'vitest'
import { resolveShellCommand } from '../../src/tools/exec/shell'

/**
 * Bash 工具的 shell 解析。POSIX 保持 `bash -c` 不变；Windows 上依次尝试
 * pwsh（PowerShell 7）→ powershell（5.1）→ cmd，找不到就如实失败，
 * 而不是 spawn 一个不存在的 `bash` 再把 ENOENT 当成命令失败报给模型。
 */

const only =
  (...names: string[]) =>
  (file: string) =>
    names.includes(file)

describe('resolveShellCommand — POSIX', () => {
  it('darwin / linux 仍是 bash -c <command>', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const result = resolveShellCommand('echo hi', { platform, executable: only() })
      expect(result.ok).toBe(true)
      if (!result.ok) continue
      expect(result.shell.file).toBe('bash')
      expect(result.shell.args).toEqual(['-c', 'echo hi'])
    }
  })
})

describe('resolveShellCommand — Windows', () => {
  it('优先 pwsh（PowerShell 7）', () => {
    const result = resolveShellCommand('Get-ChildItem', {
      platform: 'win32',
      executable: only('pwsh', 'powershell'),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.shell.file).toBe('pwsh')
    expect(result.shell.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command'])
    // Windows 控制台的默认代码页（CJK 主机常见 936/932/949）会把原生命令的输出
    // 按非 UTF-8 解码，而 Bash 按 UTF-8 读管道 ⇒ 乱码。先设解码再跑命令（345-051）。
    expect(result.shell.args.at(-1)).toContain('[Console]::OutputEncoding = [Text.Encoding]::UTF8')
    expect(result.shell.args.at(-1)).toContain('Get-ChildItem')
  })

  it('没有 pwsh 时用 Windows PowerShell', () => {
    const result = resolveShellCommand('Get-ChildItem', {
      platform: 'win32',
      executable: only('powershell'),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.shell.file).toBe('powershell')
    expect(result.shell.args.at(-1)).toContain('Get-ChildItem')
    expect(result.shell.args.at(-1)).toContain('[Console]::OutputEncoding')
  })

  it('cmd 不加 PowerShell 的 UTF-8 前缀（它不是 PowerShell）', () => {
    const result = resolveShellCommand('dir', { platform: 'win32', executable: only('cmd') })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.shell.args.at(-1)).toBe('dir')
  })

  it('两者都没有时退回 cmd', () => {
    const result = resolveShellCommand('dir', { platform: 'win32', executable: only('cmd') })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.shell.file).toBe('cmd')
    expect(result.shell.args).toEqual(['/d', '/s', '/c', 'dir'])
  })

  it('一个都没有时明确失败（不假装 bash 存在）', () => {
    const result = resolveShellCommand('dir', { platform: 'win32', executable: only() })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('Windows')
  })

  it('探测的名字不带 .exe（由运行时按 PATHEXT 解析）', () => {
    const probed: string[] = []
    resolveShellCommand('dir', {
      platform: 'win32',
      executable: (file) => {
        probed.push(file)
        return file === 'cmd'
      },
    })
    expect(probed).toEqual(['pwsh', 'powershell', 'cmd'])
  })
})
