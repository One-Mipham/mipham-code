/**
 * 「终端窗口 +」—— 在新的操作系统终端窗口里启动一份 Mipham Code。
 *
 * 目标：`/window`（或 `/window +` / `/window new`）在当前工作目录新开一个
 * OS 终端窗口运行新的 Mipham 会话；原窗口与新窗口顶部都显示窗口长条
 * （见 `ui/terminal-window-bar.tsx`）。新窗口通过环境变量
 * `MIPHAM_TERMINAL_WINDOW=1` 获知自己是「终端窗口 +」会话。
 *
 * macOS 同时支持 Terminal.app 与 iTerm2（按 TERM_PROGRAM / LC_TERMINAL /
 * ITERM_SESSION_ID 判定，`MIPHAM_TERMINAL_APP=iterm|terminal` 可显式覆盖）。
 * Linux 探测常见终端模拟器；Windows 优先 Windows Terminal（wt），否则 cmd。
 *
 * 纯函数 `buildTerminalWindowLaunch` 可单测；`openTerminalWindow` 只负责
 * spawn + unref。失败时返回明确错误，不静默吞掉。
 */
import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface TerminalLaunchPlan {
  /** 供展示 / 排错：实际使用哪种终端启动方式。 */
  kind: 'darwin-terminal' | 'darwin-iterm' | 'linux' | 'windows'
  command: string
  args: string[]
  env: Record<string, string>
}

export interface BuildTerminalWindowLaunchInput {
  cwd: string
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  execPath?: string
  argv?: string[]
  /** 探测可执行文件是否在 PATH；测试可注入。 */
  hasBinary?: (name: string) => boolean
}

export interface OpenTerminalWindowInput {
  cwd?: string
  env?: NodeJS.ProcessEnv
  execPath?: string
  argv?: string[]
  hasBinary?: (name: string) => boolean
}

export interface OpenTerminalWindowResult {
  ok: boolean
  plan?: TerminalLaunchPlan
  error?: string
}

export const TERMINAL_WINDOW_ENV = 'MIPHAM_TERMINAL_WINDOW'

function quotePosix(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function quoteWindows(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`
}

function quoteArg(value: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? quoteWindows(value) : quotePosix(value)
}

/**
 * 重新启动 Mipham 的命令。编译后的二进制（`mipham` / `mipham.exe`）直接用
 * 自身路径；开发态（bun/node + JS 入口）带上入口脚本；都取不到时退回 `mipham`。
 */
export function resolveSelfCommand(
  input: {
    execPath?: string
    argv?: string[]
    platform?: NodeJS.Platform
  } = {},
): string {
  const platform = input.platform ?? process.platform
  const execPath = input.execPath ?? process.execPath
  const argv = input.argv ?? process.argv
  const base = execPath.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (base.includes('mipham')) return quoteArg(execPath, platform)
  const entry = argv[1]
  if (entry && entry.length > 0) {
    return `${quoteArg(execPath, platform)} ${quoteArg(entry, platform)}`
  }
  return quoteArg('mipham', platform)
}

function appleScriptString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function defaultHasBinary(name: string, env: Record<string, string | undefined>): boolean {
  const pathValue = env.PATH ?? env.Path ?? process.env.PATH ?? ''
  if (!pathValue) return false
  for (const dir of pathValue.split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) {
      try {
        accessSync(candidate, constants.X_OK)
        return true
      } catch {
        // 存在但不可执行 —— 继续找下一个
      }
    }
  }
  return false
}

function isITerm(env: Record<string, string | undefined>): boolean {
  const forced = (env.MIPHAM_TERMINAL_APP ?? '').toLowerCase()
  if (forced === 'iterm' || forced === 'iterm2') return true
  if (forced === 'terminal' || forced === 'terminal.app') return false
  if (env.TERM_PROGRAM === 'iTerm.app') return true
  if ((env.LC_TERMINAL ?? '').toLowerCase().includes('iterm')) return true
  return typeof env.ITERM_SESSION_ID === 'string' && env.ITERM_SESSION_ID.length > 0
}

function darwinPlan(
  cwd: string,
  selfCommand: string,
  env: Record<string, string | undefined>,
): TerminalLaunchPlan {
  const shellCommand = `cd ${quotePosix(cwd)} && ${selfCommand}`
  const quoted = appleScriptString(shellCommand)
  if (isITerm(env)) {
    return {
      kind: 'darwin-iterm',
      command: 'osascript',
      args: [
        '-e',
        'tell application "iTerm"',
        '-e',
        'activate',
        '-e',
        `create window with default profile command ${quoted}`,
        '-e',
        'end tell',
      ],
      env: { [TERMINAL_WINDOW_ENV]: '1' },
    }
  }
  return {
    kind: 'darwin-terminal',
    command: 'osascript',
    args: [
      '-e',
      'tell application "Terminal"',
      '-e',
      `do script ${quoted}`,
      '-e',
      'activate',
      '-e',
      'end tell',
    ],
    env: { [TERMINAL_WINDOW_ENV]: '1' },
  }
}

const LINUX_TERMINALS: ReadonlyArray<{
  name: string
  args: (shellCommand: string) => string[]
}> = [
  { name: 'x-terminal-emulator', args: (cmd) => ['-e', 'sh', '-lc', cmd] },
  { name: 'gnome-terminal', args: (cmd) => ['--', 'bash', '-lc', cmd] },
  { name: 'konsole', args: (cmd) => ['-e', 'bash', '-lc', cmd] },
  { name: 'xfce4-terminal', args: (cmd) => ['-x', 'bash', '-lc', cmd] },
  { name: 'xterm', args: (cmd) => ['-e', 'sh', '-lc', cmd] },
]

function linuxPlan(
  cwd: string,
  selfCommand: string,
  env: Record<string, string | undefined>,
  hasBinary: (name: string) => boolean,
): TerminalLaunchPlan | null {
  const shellCommand = `cd ${quotePosix(cwd)} && ${selfCommand}`
  const forced = (env.TERMINAL ?? '').trim()
  const preferred = forced
    ? (LINUX_TERMINALS.find((t) => t.name === forced) ??
      (hasBinary(forced)
        ? { name: forced, args: (cmd: string) => ['-e', 'sh', '-lc', cmd] }
        : undefined))
    : LINUX_TERMINALS.find((t) => hasBinary(t.name))
  if (!preferred) return null
  return {
    kind: 'linux',
    command: preferred.name,
    args: preferred.args(shellCommand),
    env: { [TERMINAL_WINDOW_ENV]: '1' },
  }
}

function windowsPlan(
  cwd: string,
  selfCommand: string,
  hasBinary: (name: string) => boolean,
): TerminalLaunchPlan {
  if (hasBinary('wt')) {
    return {
      kind: 'windows',
      command: 'wt',
      args: ['-d', cwd, 'cmd', '/k', selfCommand],
      env: { [TERMINAL_WINDOW_ENV]: '1' },
    }
  }
  return {
    kind: 'windows',
    command: 'cmd.exe',
    args: ['/c', 'start', '', 'cmd', '/k', `cd /d ${quoteWindows(cwd)} && ${selfCommand}`],
    env: { [TERMINAL_WINDOW_ENV]: '1' },
  }
}

/**
 * 生成启动计划（纯函数）。不支持的平台返回 `null`（调用方给明确错误，不静默）。
 */
export function buildTerminalWindowLaunch(
  input: BuildTerminalWindowLaunchInput,
): TerminalLaunchPlan | null {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const cwd = input.cwd
  if (!cwd) return null
  const selfCommand = resolveSelfCommand({
    ...(input.execPath !== undefined ? { execPath: input.execPath } : {}),
    ...(input.argv !== undefined ? { argv: input.argv } : {}),
    platform,
  })
  const hasBinary = input.hasBinary ?? ((name: string) => defaultHasBinary(name, env))
  if (platform === 'darwin') return darwinPlan(cwd, selfCommand, env)
  if (platform === 'linux') return linuxPlan(cwd, selfCommand, env, hasBinary)
  if (platform === 'win32') return windowsPlan(cwd, selfCommand, hasBinary)
  return null
}

/** spawn 一个新的 OS 终端窗口运行 Mipham；立即 unref 不阻塞当前会话。 */
export function openTerminalWindow(input: OpenTerminalWindowInput = {}): OpenTerminalWindowResult {
  const cwd = input.cwd ?? process.cwd()
  const plan = buildTerminalWindowLaunch({
    cwd,
    platform: process.platform,
    env: input.env ?? process.env,
    ...(input.execPath !== undefined ? { execPath: input.execPath } : {}),
    ...(input.argv !== undefined ? { argv: input.argv } : {}),
    ...(input.hasBinary !== undefined ? { hasBinary: input.hasBinary } : {}),
  })
  if (!plan) {
    return {
      ok: false,
      error: `no supported terminal emulator found on ${process.platform}`,
    }
  }
  try {
    const child = spawn(plan.command, plan.args, {
      cwd,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, ...plan.env },
    })
    child.on('error', () => {
      // 异步 spawn 错误不影响当前会话；子窗口失败由用户重试或看日志。
    })
    child.unref()
    return { ok: true, plan }
  } catch (err) {
    return {
      ok: false,
      plan,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
