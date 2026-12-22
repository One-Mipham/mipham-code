import { writeFileSync, renameSync, unlinkSync, lstatSync, chmodSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

/**
 * Write a file atomically: write to a same-directory temp file, then rename
 * over the target. Same-filesystem rename is atomic, so a crash or kill
 * mid-write can never leave a truncated/corrupt file — readers see either the
 * old or the new content, never a partial write.
 *
 * The temp name carries the pid and a random suffix rather than being a fixed
 * `path + '.tmp'`. Several callers write to *shared* locations (the telemetry
 * queue on every process exit, skill usage, the CRSI ledger), so two sessions or
 * daemon workers on one machine can be inside this function for the same path at
 * the same time. With one shared temp name that interleaving loses a write (the
 * first rename moves the *second* writer's content into place) and then throws
 * ENOENT on the other writer's rename — in a function whose whole point is that
 * the target is never observed half-written. Same directory is still required:
 * rename is only atomic within a filesystem.
 */
export function atomicWriteFileSync(
  path: string,
  content: string,
  options: { mode?: number } = {},
): void {
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    writeFileSync(tmp, content, { encoding: 'utf-8', mode: options.mode ?? 0o600 })
    renameSync(tmp, path)
  } catch (err) {
    // Clean up on the failure path: a fixed temp name used to be overwritten by
    // the next writer, but unique names mean every abandoned write would leave
    // its own orphan forever — nothing else ever sweeps this directory.
    try {
      unlinkSync(tmp)
    } catch {
      // Already renamed away (or never created) — nothing to clean.
    }
    // A sandbox can make the directory read-only while the file itself stays
    // writable. Atomic rename is then impossible because the
    // temp file cannot be created; fall back to writing the already-authorised
    // file directly rather than losing the save. All other failures keep their
    // original error.
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      writeFileSync(path, content, { encoding: 'utf-8', mode: options.mode ?? 0o600 })
      return
    }
    throw err
  }
}

/**
 * Replace an existing user file atomically: write a same-directory temp file,
 * then rename over the target. Unlike `atomicWriteFileSync`, this deliberately
 * has no direct-write fallback — if the temp file cannot be stored (read-only
 * directory, full disk, failing network filesystem), the save fails and the old
 * file is left untouched instead of being truncated (CC 2.1.354-031).
 *
 * Existing file permissions are preserved. A target that is a symlink fails
 * closed with ELOOP (matching the no-follow write path's contract).
 */
export function atomicReplaceFileSync(
  path: string,
  content: string,
  options: { mode?: number } = {},
): void {
  let existingMode: number | undefined
  try {
    const st = lstatSync(path)
    if (st.isSymbolicLink()) {
      const err = new Error(`Refusing to replace symbolic link: ${path}`) as NodeJS.ErrnoException
      err.code = 'ELOOP'
      throw err
    }
    if (st.isFile()) existingMode = st.mode & 0o777
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }

  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  const mode = options.mode ?? existingMode ?? 0o666
  try {
    writeFileSync(tmp, content, { encoding: 'utf-8', mode, flag: 'wx' })
    if (options.mode === undefined && existingMode !== undefined) chmodSync(tmp, existingMode)
    renameSync(tmp, path)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // Already renamed away (or never created) — nothing to clean.
    }
    throw err
  }
}
