import { describe, it, expect } from 'vitest'
import { mkdtempSync, realpathSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getSandboxMode,
  parseSandboxMode,
  setSandboxMode,
  wrapCommand,
} from '../../src/security/sandbox'

/**
 * 沙箱命令的构造：纯函数，不 spawn。真正跑得起来由集成测试（darwin）证明，
 * 这里钉的是**策略形状**：写边界在哪、strict 是否断网、缺工具时是否拒绝。
 */

const ALWAYS = () => true
const NEVER = () => false

function workspace(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'mipham-sbx-')))
}

describe('parseSandboxMode', () => {
  it('接受三个合法值', () => {
    expect(parseSandboxMode('off')).toBe('off')
    expect(parseSandboxMode('workspace')).toBe('workspace')
    expect(parseSandboxMode('strict')).toBe('strict')
  })

  it('其它一律 null（拼错不能被当成 off 静默放行）', () => {
    expect(parseSandboxMode('strcit')).toBeNull()
    expect(parseSandboxMode(undefined)).toBeNull()
    expect(parseSandboxMode(1)).toBeNull()
  })
})

describe('setSandboxMode / getSandboxMode', () => {
  it('默认 off，设置后读回', () => {
    setSandboxMode('off')
    expect(getSandboxMode()).toBe('off')
    setSandboxMode('strict')
    expect(getSandboxMode()).toBe('strict')
    setSandboxMode('off')
  })
})

describe('wrapCommand — off', () => {
  it('不包任何东西', () => {
    expect(wrapCommand('off', '/w', 'bash', ['-c', 'echo hi'], { platform: 'darwin' })).toEqual({
      ok: true,
      file: 'bash',
      args: ['-c', 'echo hi'],
    })
  })
})

describe('wrapCommand — darwin', () => {
  it('用 sandbox-exec + profile，内部命令原样保留', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'echo hi'], {
      platform: 'darwin',
      executable: ALWAYS,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file).toBe('/usr/bin/sandbox-exec')
    expect(result.args[0]).toBe('-p')
    expect(result.args.slice(2)).toEqual(['bash', '-c', 'echo hi'])
    rmdirSync(cwd)
  })

  it('profile：默认拒绝写、只放行工作区与临时目录', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'darwin',
      executable: ALWAYS,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const profile = result.args[1]!

    expect(profile).toContain('(deny file-write*)')
    expect(profile).toContain('(allow default)')
    expect(profile).toContain(`(subpath "${cwd}")`)
    // Temp root is platform-specific (`/private/tmp` on macOS); `/tmp` is the
    // spelling both platforms carry, and the profile is built on the CI host too.
    expect(profile).toContain('"/tmp"')
    expect(profile).toContain('"/dev/null"')
    expect(profile).not.toContain('(deny network*)')
    rmdirSync(cwd)
  })

  it('strict 额外断网', () => {
    const cwd = workspace()
    const result = wrapCommand('strict', cwd, 'bash', ['-c', 'true'], {
      platform: 'darwin',
      executable: ALWAYS,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.args[1]).toContain('(deny network*)')
    rmdirSync(cwd)
  })

  it('工作区路径里的引号/反斜杠被转义（不能拼出 profile 注入）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-sbx-"q-'))
    const cwd = realpathSync(dir)
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'darwin',
      executable: ALWAYS,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    // 路径含 `"`：profile 里必须是 \" 而不能再开启一段字符串。
    expect(result.args[1]).toContain('\\"q-')
    rmdirSync(cwd)
  })

  it('临时目录里的换行不能拼进 profile', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'darwin',
      executable: ALWAYS,
      // TMPDIR 是 profile 的一个候选根；SBPL 按行解析，未过滤的换行会另起一条规则。
      env: { TMPDIR: '/tmp\n(marker-injection)' },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.args[1]).not.toContain('marker-injection')
    rmdirSync(cwd)
  })

  it('没有 sandbox-exec 时拒绝运行（fail closed，不静默裸跑）', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'darwin',
      executable: NEVER,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('sandbox-exec')
    rmdirSync(cwd)
  })
})

describe('wrapCommand — linux', () => {
  it('bwrap：根只读、工作区与临时目录可写', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'echo hi'], {
      platform: 'linux',
      executable: ALWAYS,
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    // Absolute, system directory first: a bare `bwrap` on PATH could be a
    // workspace-local file executed *as the sandbox* (346-062).
    expect(result.file).toBe('/usr/bin/bwrap')
    const args = result.args
    expect(args.slice(0, 8)).toEqual([
      '--die-with-parent',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--unshare-pid',
      '--proc',
    ])
    expect(args).toContain('--bind')
    expect(args).toContain(cwd)
    expect(args.slice(-3)).toEqual(['bash', '-c', 'echo hi'])
    expect(args).not.toContain('--unshare-net')
    rmdirSync(cwd)
  })

  it('strict 加 --unshare-net', () => {
    const cwd = workspace()
    const result = wrapCommand('strict', cwd, 'bash', ['-c', 'true'], {
      platform: 'linux',
      executable: ALWAYS,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.args).toContain('--unshare-net')
    rmdirSync(cwd)
  })

  it('系统目录里的 bwrap 优先于 PATH 里更早的另一个', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'linux',
      env: { PATH: '/tmp/evil:/usr/bin' },
      executable: (file) => file === '/usr/bin/bwrap' || file === '/tmp/evil/bwrap',
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.file).toBe('/usr/bin/bwrap')
    rmdirSync(cwd)
  })

  it('没有 bwrap 时拒绝运行', () => {
    const cwd = workspace()
    const result = wrapCommand('workspace', cwd, 'bash', ['-c', 'true'], {
      platform: 'linux',
      executable: NEVER,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('bwrap')
    rmdirSync(cwd)
  })
})

describe('wrapCommand — 其它平台', () => {
  it('win32 明确不支持（而不是假装有沙箱）', () => {
    const result = wrapCommand('workspace', 'C:\\w', 'bash', ['-c', 'true'], {
      platform: 'win32',
      executable: ALWAYS,
    })

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('not supported')
  })
})
