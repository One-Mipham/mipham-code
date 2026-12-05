import { spawnSync } from 'node:child_process'

/**
 * Kill a child and everything it started.
 *
 * POSIX uses the negative pid — the process group that exists because the child
 * was spawned `detached`. Windows has no equivalent: `process.kill(-pid)` is
 * not a group signal, and a `powershell -Command` that started a build leaves
 * grandchildren behind. `taskkill /T` walks the tree; `/F` is required because
 * a console process may ignore the polite request.
 */

export function windowsKillInvocation(pid: number): { file: string; args: string[] } {
  return { file: 'taskkill', args: ['/PID', String(pid), '/T', '/F'] }
}

export function killProcessTree(pid: number | undefined, signal: NodeJS.Signals = 'SIGKILL'): void {
  if (pid === undefined || pid <= 0) return

  if (process.platform === 'win32') {
    const { file, args } = windowsKillInvocation(pid)
    spawnSync(file, args, { windowsHide: true, stdio: 'ignore' })
    return
  }

  try {
    process.kill(-pid, signal)
    return
  } catch (err: unknown) {
    // ESRCH: the group is already gone, which is the normal case when the
    // command finished on its own.
    if ((err as NodeJS.ErrnoException).code === 'ESRCH') return
  }
  try {
    process.kill(pid, signal)
  } catch {
    // Gone between the two attempts.
  }
}
