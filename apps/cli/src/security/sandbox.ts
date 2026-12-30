import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { SandboxMode } from '../shared/types'

/**
 * OS-level confinement for the commands the model asks to run.
 *
 * File tools already resolve inside one workspace root (`security/path.ts`).
 * `Bash` and `Git` are the hole: a prompt-injected model can run any command,
 * so static pattern guards cannot cover interpreters (`python3 -c …`). This
 * module wraps the child in an OS sandbox:
 *
 * - macOS: `sandbox-exec` with an SBPL profile — writes denied by default,
 *   allowed under the workspace and temp dirs. `strict` also denies network.
 * - Linux: `bubblewrap` with `/` read-only and the same writable binds.
 * - Anything else: **refused** when a mode is requested — no pretend sandbox.
 *
 * Default is `off`: a coding agent must be able to `npm install`, and turning
 * network off silently would break normal work. The sandbox is an explicit
 * operator decision (`--sandbox`, `MIPHAM_SANDBOX`, user config).
 */

const MODES: readonly SandboxMode[] = ['off', 'workspace', 'strict']

/** Parse a user-supplied mode; `null` for anything else (never coerced to off). */
export function parseSandboxMode(value: unknown): SandboxMode | null {
  return typeof value === 'string' && (MODES as readonly string[]).includes(value)
    ? (value as SandboxMode)
    : null
}

let activeMode: SandboxMode = 'off'

/** Set the process-wide mode (from CLI/env/config). */
export function setSandboxMode(mode: SandboxMode): void {
  activeMode = mode
}

export function getSandboxMode(): SandboxMode {
  return activeMode
}

export interface SandboxWrapOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** Test seam: does this executable exist? Defaults to a PATH / absolute check. */
  executable?: (file: string) => boolean
  /** Extra workspace roots registered with `/add-dir` (writable alongside cwd). */
  extraRoots?: readonly string[]
}

export type SandboxCommand =
  { ok: true; file: string; args: string[] } | { ok: false; error: string }

/** Wrap a command using the process-wide mode. */
export function getSandboxCommand(
  file: string,
  args: string[],
  cwd: string,
  extraRoots: readonly string[] = [],
): SandboxCommand {
  return wrapCommand(activeMode, cwd, file, args, extraRoots.length > 0 ? { extraRoots } : {})
}

/** Wrap `file args…` so it runs under `mode`. Pure: no spawn, no filesystem writes. */
export function wrapCommand(
  mode: SandboxMode,
  cwd: string,
  file: string,
  args: string[],
  opts: SandboxWrapOptions = {},
): SandboxCommand {
  if (mode === 'off') return { ok: true, file, args }

  const platform = opts.platform ?? process.platform
  if (platform === 'darwin') return wrapDarwin(mode, cwd, file, args, opts)
  if (platform === 'linux') return wrapLinux(mode, cwd, file, args, opts)
  return {
    ok: false,
    error:
      `Sandbox mode "${mode}" is not supported on ${platform}. ` +
      'Set MIPHAM_SANDBOX=off (or --sandbox off) to run unsandboxed.',
  }
}

function executableExists(file: string, opts: SandboxWrapOptions): boolean {
  if (opts.executable) return opts.executable(file)
  if (isAbsolute(file)) return existsSync(file)
  const path = (opts.env ?? process.env).PATH ?? ''
  return path.split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, file)))
}

/**
 * Absolute path for a Linux sandbox binary, system directories first.
 *
 * Spawning bare `bwrap` resolved through `PATH`, so a workspace-local (or
 * otherwise early) `bwrap` could be executed *as the sandbox* — the wrapper is
 * trusted code, and a hijacked one confines nothing (CC 2.1.346-062). macOS
 * already pins `/usr/bin/sandbox-exec`; this is the Linux half.
 */
const SYSTEM_BIN_DIRS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', '/usr/local/bin']

function resolveSystemExecutable(name: string, opts: SandboxWrapOptions): string | undefined {
  const candidates: string[] = SYSTEM_BIN_DIRS.map((dir) => join(dir, name))
  const path = (opts.env ?? process.env).PATH ?? ''
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue
    const candidate = join(dir, name)
    if (!candidates.includes(candidate)) candidates.push(candidate)
  }
  return candidates.find((candidate) => executableExists(candidate, opts))
}

/**
 * Writable roots: workspace + temp dirs, each in both its literal and
 * canonical spelling (`/tmp` is a symlink to `/private/tmp` on macOS; the
 * sandbox matches resolved paths, so one spelling alone leaves a hole).
 */
function writableRoots(cwd: string, opts: SandboxWrapOptions): string[] {
  const env = opts.env ?? process.env
  const candidates = [cwd, ...(opts.extraRoots ?? []), env.TMPDIR, tmpdir(), '/tmp']
  const roots = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate || !isAbsolute(candidate)) continue
    // SBPL is line-oriented: a newline inside a path would start a new rule.
    // Skipping the candidate is fail-closed (its writes stay denied).
    if (/[\n\r]/.test(candidate)) continue
    roots.add(candidate)
    try {
      roots.add(realpathSync(candidate))
    } catch {
      // Non-existent candidate (some environments have no TMPDIR): the literal
      // spelling is harmless and the workspace itself must exist.
    }
  }
  return [...roots]
}

/** SBPL string literal; escaping is what keeps a path from closing the quote. */
function sbplString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function wrapDarwin(
  mode: SandboxMode,
  cwd: string,
  file: string,
  args: string[],
  opts: SandboxWrapOptions,
): SandboxCommand {
  const sandboxExec = '/usr/bin/sandbox-exec'
  if (!executableExists(sandboxExec, opts)) {
    return {
      ok: false,
      error:
        `Sandbox mode "${mode}" is unavailable: ${sandboxExec} not found. ` +
        'Set MIPHAM_SANDBOX=off (or --sandbox off) to run unsandboxed.',
    }
  }
  if (/[\n\r]/.test(cwd)) {
    return { ok: false, error: `Sandbox refused: workspace path contains a newline: ${cwd}` }
  }

  const roots = writableRoots(cwd, opts)
  const writable = roots.map((root) => `(subpath ${sbplString(root)})`).join(' ')
  const sinks = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty']
    .map((path) => `(literal ${sbplString(path)})`)
    .join(' ')
  const profile = [
    '(version 1)',
    // Order matters: the last matching rule wins, so the blanket deny comes
    // first and the workspace/temp allows after it. The other way round (allow
    // default first) let everything through — measured, not theorized.
    '(deny file-write*)',
    '(allow default)',
    `(allow file-write* ${writable} ${sinks} (subpath ${sbplString('/dev/fd')}))`,
    ...(mode === 'strict' ? ['(deny network*)'] : []),
  ].join('\n')

  return { ok: true, file: sandboxExec, args: ['-p', profile, file, ...args] }
}

function wrapLinux(
  mode: SandboxMode,
  cwd: string,
  file: string,
  args: string[],
  opts: SandboxWrapOptions,
): SandboxCommand {
  const bwrap = resolveSystemExecutable('bwrap', opts)
  if (!bwrap) {
    return {
      ok: false,
      error:
        `Sandbox mode "${mode}" is unavailable: bwrap (bubblewrap) not found in system ` +
        'directories or on PATH. Install bubblewrap, or set MIPHAM_SANDBOX=off ' +
        '(or --sandbox off) to run unsandboxed.',
    }
  }

  // `--unshare-pid` gives the command a private PID namespace: it can manage
  // its own descendants but cannot see host processes, so procfs links such as
  // `/proc/1/root` cannot bypass the read-only root mount.
  const bwrapArgs = [
    '--die-with-parent',
    '--ro-bind',
    '/',
    '/',
    '--dev',
    '/dev',
    '--unshare-pid',
    '--proc',
    '/proc',
  ]
  for (const root of new Set(writableRoots(cwd, opts))) {
    bwrapArgs.push('--bind', root, root)
  }
  if (mode === 'strict') bwrapArgs.push('--unshare-net')
  bwrapArgs.push('--chdir', cwd, '--', file, ...args)

  return { ok: true, file: bwrap, args: bwrapArgs }
}
