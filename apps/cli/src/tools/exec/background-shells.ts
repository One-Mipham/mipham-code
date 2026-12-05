import { randomBytes } from 'node:crypto'

/**
 * Registry for `Bash({ run_in_background: true })` shells.
 *
 * A foreground command is bounded (default 120s, max 600s) and dies with the
 * turn. A dev server, a watch build or a long test run needs the opposite:
 * start now, read incrementally, stop explicitly. This module owns that
 * lifecycle — spawning stays in the `Bash` tool (so the sandbox wrapper and the
 * credential-filtered environment are applied there), and the process group
 * cleanup mirrors the foreground path (SIGTERM, then SIGKILL after a grace).
 *
 * Output is kept as **text since the last read**, capped by dropping the
 * oldest characters. Reads consume: a second read with no new output is empty,
 * which is what lets the model poll without re-reading the whole log.
 */

export const MAX_BACKGROUND_SHELLS = 20
/**
 * Characters, not bytes — a rough bound is the point, not exactness. Matches
 * the foreground `Bash` result slice (50,000): a poll must not hand the model
 * more output in one turn than a foreground command could.
 */
export const MAX_OUTPUT_CHARS = 50_000
const DEFAULT_STOP_GRACE_MS = 3_000

export interface BackgroundSpawnOptions {
  cwd: string
  stdout: 'pipe'
  stderr: 'pipe'
  env: Record<string, string | undefined>
  detached: true
}

/** The slice of Bun's `Subprocess` this module needs; a test seam. */
export interface BackgroundProcess {
  pid: number | undefined
  stdout: ReadableStream<Uint8Array> | null
  stderr: ReadableStream<Uint8Array> | null
  exited: Promise<number>
}

export type BackgroundSpawn = (cmd: string[], opts: BackgroundSpawnOptions) => BackgroundProcess

export interface StartBackgroundShellOptions {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string | undefined>
  /**
   * The session that owns the shell. A daemon shares one process across
   * sessions, so without this another session could read (or stop) output it
   * never started. A mismatch is reported as "no such shell", not as a denial
   * — ids must not become an oracle for what other sessions are running.
   */
  owner: string
  /** Test seam; production uses `Bun.spawn`. */
  spawn?: BackgroundSpawn
}

export type StartBackgroundShellResult =
  { ok: true; id: string; pid: number | undefined } | { ok: false; error: string }

export type ReadBackgroundShellResult =
  | {
      ok: true
      id: string
      status: 'running' | 'exited'
      pid: number | undefined
      exitCode: number | null
      output: string
      truncated: boolean
    }
  | { ok: false; error: string }

export type StopBackgroundShellResult =
  | { ok: true; id: string; status: 'stopping' | 'exited'; exitCode?: number | null }
  | { ok: false; error: string }

interface BackgroundShell {
  id: string
  owner: string
  pid: number | undefined
  pending: string
  truncated: boolean
  exited: boolean
  exitCode: number | null
}

const shells = new Map<string, BackgroundShell>()

let exitHookInstalled = false

/** Kill a process group; the fallback covers a process that is not a group leader. */
function killGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // Already gone — the `exited` promise will say so.
    }
  }
}

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  // `exit` handlers must be synchronous; killing groups is.
  process.on('exit', killAllBackgroundShells)
}

function newId(): string {
  for (;;) {
    const id = `bg-${randomBytes(4).toString('hex')}`
    if (!shells.has(id)) return id
  }
}

function appendOutput(entry: BackgroundShell, text: string): void {
  if (!text) return
  entry.pending += text
  if (entry.pending.length > MAX_OUTPUT_CHARS) {
    entry.pending = entry.pending.slice(-MAX_OUTPUT_CHARS)
    entry.truncated = true
  }
}

async function pump(
  stream: ReadableStream<Uint8Array> | null,
  entry: BackgroundShell,
): Promise<void> {
  if (!stream) return
  const decoder = new TextDecoder()
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) appendOutput(entry, decoder.decode(value, { stream: true }))
    }
    appendOutput(entry, decoder.decode())
  } catch {
    // A killed process can end the stream with an error; the exit code is the
    // authoritative outcome and arrives through `exited`.
  }
}

export function startBackgroundShell(
  opts: StartBackgroundShellOptions,
): StartBackgroundShellResult {
  if (shells.size >= MAX_BACKGROUND_SHELLS) {
    return {
      ok: false,
      error:
        `Maximum of ${MAX_BACKGROUND_SHELLS} background shells reached. ` +
        'Stop one with BashOutput { "task_id": "<id>", "kill": true } before starting another.',
    }
  }

  const spawn: BackgroundSpawn =
    opts.spawn ?? ((cmd, o) => Bun.spawn(cmd, o as never) as unknown as BackgroundProcess)

  let proc: BackgroundProcess
  try {
    proc = spawn([opts.file, ...opts.args], {
      cwd: opts.cwd,
      stdout: 'pipe',
      stderr: 'pipe',
      env: opts.env,
      detached: true,
    })
  } catch (err) {
    return { ok: false, error: `Failed to start background shell: ${String(err)}` }
  }

  installExitHook()

  const entry: BackgroundShell = {
    id: newId(),
    owner: opts.owner,
    pid: proc.pid,
    pending: '',
    truncated: false,
    exited: false,
    exitCode: null,
  }
  shells.set(entry.id, entry)

  void pump(proc.stdout, entry)
  void pump(proc.stderr, entry)
  proc.exited.then(
    (code) => {
      entry.exitCode = code
      entry.exited = true
    },
    () => {
      entry.exitCode = null
      entry.exited = true
    },
  )

  return { ok: true, id: entry.id, pid: entry.pid }
}

/**
 * Take everything written since the last read. The final read after exit also
 * frees the entry: a shell that has exited and been read has nothing left to
 * keep, and the registry must not grow with a process's lifetime.
 */
export function readBackgroundShell(id: string, owner: string): ReadBackgroundShellResult {
  const entry = shells.get(id)
  if (!entry || entry.owner !== owner) {
    const tracked = shells.size === 0 ? 'none tracked' : `${shells.size} tracked`
    return { ok: false, error: `No such background shell: ${id} (${tracked})` }
  }

  const output = entry.pending
  const truncated = entry.truncated
  entry.pending = ''
  entry.truncated = false

  const result = {
    ok: true as const,
    id,
    status: entry.exited ? ('exited' as const) : ('running' as const),
    pid: entry.pid,
    exitCode: entry.exitCode,
    output,
    truncated,
  }
  if (entry.exited) shells.delete(id)
  return result
}

export interface StopBackgroundShellOptions {
  /** Test seam; default sends the signal to the process group. */
  kill?: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void
  graceMs?: number
}

export function stopBackgroundShell(
  id: string,
  owner: string,
  opts: StopBackgroundShellOptions = {},
): StopBackgroundShellResult {
  const entry = shells.get(id)
  if (!entry || entry.owner !== owner) {
    const tracked = shells.size === 0 ? 'none tracked' : `${shells.size} tracked`
    return { ok: false, error: `No such background shell: ${id} (${tracked})` }
  }
  if (entry.exited) {
    return { ok: true, id, status: 'exited', exitCode: entry.exitCode }
  }
  if (entry.pid === undefined) {
    return { ok: false, error: `Background shell ${id} has no pid; cannot signal it.` }
  }

  const kill = opts.kill ?? killGroup
  const pid = entry.pid
  kill(pid, 'SIGTERM')

  const timer = setTimeout(() => {
    if (!entry.exited) kill(pid, 'SIGKILL')
  }, opts.graceMs ?? DEFAULT_STOP_GRACE_MS)
  // Do not hold the CLI open for the grace period.
  timer.unref?.()

  return { ok: true, id, status: 'stopping' }
}

/** Number of tracked shells (test observability and the cap check). */
export function backgroundShellCount(): number {
  return shells.size
}

/** Kill every tracked shell immediately. Registered on `process.on('exit')`. */
export function killAllBackgroundShells(): void {
  for (const entry of shells.values()) {
    if (!entry.exited && entry.pid !== undefined) killGroup(entry.pid, 'SIGKILL')
  }
  shells.clear()
}
