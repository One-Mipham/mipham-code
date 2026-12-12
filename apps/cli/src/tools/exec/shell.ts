import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

/**
 * Which program runs a `Bash` command.
 *
 * POSIX keeps the historical `bash -c`. Windows has no bash by default, and
 * spawning `bash` there produced `ENOENT … posix_spawn 'bash'`, which reads as
 * "the command failed" and sends the model after the wrong problem. Native
 * Windows gets PowerShell (`pwsh` 7 preferred, then the built-in
 * `powershell.exe`), falling back to `cmd`.
 *
 * `-NoProfile` matters for the same reason `BASH_ENV` is stripped from the
 * child environment: a user profile is code this CLI did not write, running
 * before every command.
 */

export interface ResolvedShell {
  file: string
  args: string[]
}

export type ShellResolution = { ok: true; shell: ResolvedShell } | { ok: false; error: string }

export interface ResolveShellOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Test seam: does this executable exist? Defaults to a PATH check. */
  executable?: (file: string) => boolean
}

/**
 * Windows PowerShell 5.1 decodes a native program's output with the console code
 * page (often 936/932/949 on a CJK host), while `Bash` decodes the pipe as
 * UTF-8 — so `ipconfig` / `git log` arrived as mojibake. Set both the console
 * decoder and `$OutputEncoding` before the command runs; PowerShell 7 already
 * defaults to UTF-8, where the same lines are no-ops (CC 2.1.345-051).
 */
const PS_UTF8_PREAMBLE =
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; '

const POWERSHELL_ARGS = (command: string) => [
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  PS_UTF8_PREAMBLE + command,
]

const WINDOWS_CANDIDATES: Array<{ file: string; args: (command: string) => string[] }> = [
  { file: 'pwsh', args: POWERSHELL_ARGS },
  { file: 'powershell', args: POWERSHELL_ARGS },
  { file: 'cmd', args: (command) => ['/d', '/s', '/c', command] },
]

function executableExists(
  file: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): boolean {
  // Windows may name the file `pwsh.exe`; the runtime resolves names through
  // PATHEXT, so the probe has to as well.
  const names = platform === 'win32' ? [file, `${file}.exe`, `${file}.cmd`] : [file]
  const path = env.PATH ?? ''
  const separator = platform === 'win32' ? win32.delimiter : ':'
  return path.split(separator).some((dir) => {
    if (dir === '') return false
    return names.some((name) => existsSync(win32.join(dir, name)))
  })
}

export function resolveShellCommand(
  command: string,
  opts: ResolveShellOptions = {},
): ShellResolution {
  const platform = opts.platform ?? process.platform
  if (platform !== 'win32') {
    return { ok: true, shell: { file: 'bash', args: ['-c', command] } }
  }

  const env = opts.env ?? process.env
  const exists = opts.executable ?? ((file: string) => executableExists(file, platform, env))
  for (const candidate of WINDOWS_CANDIDATES) {
    if (exists(candidate.file)) {
      return { ok: true, shell: { file: candidate.file, args: candidate.args(command) } }
    }
  }

  return {
    ok: false,
    error:
      'No Windows shell found: expected pwsh.exe, powershell.exe, or cmd.exe on PATH. ' +
      'Install PowerShell 7 or make sure the built-in ones are reachable.',
  }
}
