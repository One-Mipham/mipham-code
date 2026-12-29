import { describe, expect, it } from 'vitest'
import {
  TERMINAL_WINDOW_ENV,
  buildTerminalWindowLaunch,
  resolveSelfCommand,
} from '../../src/core/terminal-window'

describe('终端窗口 +（OS 终端启动计划）', () => {
  it('resolveSelfCommand：编译二进制用自身路径，开发态带入口脚本，否则回落 mipham', () => {
    expect(
      resolveSelfCommand({
        execPath: '/usr/local/bin/mipham',
        argv: ['mipham'],
        platform: 'darwin',
      }),
    ).toBe("'/usr/local/bin/mipham'")
    expect(
      resolveSelfCommand({
        execPath: '/usr/local/bin/bun',
        argv: ['bun', '/repo/apps/cli/bin/mipham.ts'],
        platform: 'darwin',
      }),
    ).toBe("'/usr/local/bin/bun' '/repo/apps/cli/bin/mipham.ts'")
    expect(
      resolveSelfCommand({
        execPath: '/usr/local/bin/node',
        argv: ['node'],
        platform: 'linux',
      }),
    ).toBe("'mipham'")
    expect(
      resolveSelfCommand({
        execPath: 'C:\\Program Files\\mipham\\mipham.exe',
        argv: ['mipham'],
        platform: 'win32',
      }),
    ).toBe('"C:\\Program Files\\mipham\\mipham.exe"')
  })

  it('macOS Terminal.app：osascript do script，cd 到 cwd 并带 MIPHAM_TERMINAL_WINDOW=1', () => {
    const plan = buildTerminalWindowLaunch({
      cwd: "/Users/me/My Project's",
      platform: 'darwin',
      env: { TERM_PROGRAM: 'Apple_Terminal' },
      execPath: '/usr/local/bin/mipham',
      argv: ['mipham'],
    })
    expect(plan).not.toBeNull()
    expect(plan!.kind).toBe('darwin-terminal')
    expect(plan!.command).toBe('osascript')
    const script = plan!.args.join('\n')
    expect(script).toContain('tell application "Terminal"')
    expect(script).toContain('do script')
    expect(script).toContain("cd '/Users/me/My Project'")
    expect(script).toContain("&& '/usr/local/bin/mipham'")
    expect(plan!.env[TERMINAL_WINDOW_ENV]).toBe('1')
  })

  it('macOS iTerm2：TERM_PROGRAM / LC_TERMINAL / ITERM_SESSION_ID 都走 iTerm 分支', () => {
    for (const env of [
      { TERM_PROGRAM: 'iTerm.app' },
      { LC_TERMINAL: 'iTerm2' },
      { ITERM_SESSION_ID: 'w0t0p0:ABC' },
      { TERM_PROGRAM: 'Apple_Terminal', MIPHAM_TERMINAL_APP: 'iterm' },
    ]) {
      const plan = buildTerminalWindowLaunch({
        cwd: '/Users/me/proj',
        platform: 'darwin',
        env,
        execPath: '/usr/local/bin/mipham',
        argv: ['mipham'],
      })
      expect(plan, JSON.stringify(env)).not.toBeNull()
      expect(plan!.kind).toBe('darwin-iterm')
      expect(plan!.command).toBe('osascript')
      const script = plan!.args.join('\n')
      expect(script).toContain('tell application "iTerm"')
      expect(script).toContain('create window with default profile command')
      expect(script).toContain("cd '/Users/me/proj' && '/usr/local/bin/mipham'")
      expect(plan!.env[TERMINAL_WINDOW_ENV]).toBe('1')
    }
    // 显式指定 terminal 可覆盖 iTerm 探测
    const forced = buildTerminalWindowLaunch({
      cwd: '/Users/me/proj',
      platform: 'darwin',
      env: { TERM_PROGRAM: 'iTerm.app', MIPHAM_TERMINAL_APP: 'terminal' },
      execPath: '/usr/local/bin/mipham',
      argv: ['mipham'],
    })
    expect(forced!.kind).toBe('darwin-terminal')
  })

  it('Linux：探测终端模拟器并传 -lc 命令；找不到返回 null', () => {
    const plan = buildTerminalWindowLaunch({
      cwd: '/home/me/proj',
      platform: 'linux',
      env: {},
      execPath: '/usr/local/bin/mipham',
      argv: ['mipham'],
      hasBinary: (name) => name === 'gnome-terminal',
    })
    expect(plan).not.toBeNull()
    expect(plan!.kind).toBe('linux')
    expect(plan!.command).toBe('gnome-terminal')
    expect(plan!.args).toEqual([
      '--',
      'bash',
      '-lc',
      "cd '/home/me/proj' && '/usr/local/bin/mipham'",
    ])
    expect(plan!.env[TERMINAL_WINDOW_ENV]).toBe('1')

    const none = buildTerminalWindowLaunch({
      cwd: '/home/me/proj',
      platform: 'linux',
      env: {},
      hasBinary: () => false,
    })
    expect(none).toBeNull()
  })

  it('Windows：优先 wt，否则 cmd start；不支持的平台返回 null', () => {
    const wt = buildTerminalWindowLaunch({
      cwd: 'C:\\proj',
      platform: 'win32',
      env: {},
      execPath: 'C:\\mipham\\mipham.exe',
      argv: ['mipham'],
      hasBinary: (name) => name === 'wt',
    })
    expect(wt!.kind).toBe('windows')
    expect(wt!.command).toBe('wt')
    expect(wt!.args).toEqual(['-d', 'C:\\proj', 'cmd', '/k', '"C:\\mipham\\mipham.exe"'])
    expect(wt!.env[TERMINAL_WINDOW_ENV]).toBe('1')

    const cmd = buildTerminalWindowLaunch({
      cwd: 'C:\\proj',
      platform: 'win32',
      env: {},
      execPath: 'C:\\mipham\\mipham.exe',
      argv: ['mipham'],
      hasBinary: () => false,
    })
    expect(cmd!.command).toBe('cmd.exe')
    expect(cmd!.args.join(' ')).toContain('cd /d "C:\\proj" && "C:\\mipham\\mipham.exe"')

    expect(
      buildTerminalWindowLaunch({
        cwd: '/tmp',
        platform: 'freebsd',
        env: {},
        hasBinary: () => true,
      }),
    ).toBeNull()
  })
})
