import { createHash } from 'node:crypto'
import { readFileSync, readSync } from 'node:fs'

/**
 * Upper bound for content snapshots taken at Read time.
 *
 * Beyond this we skip the digest rather than hash tens of megabytes on every
 * read — the overwrite-protection guard is aimed at ordinary source files and
 * small notebooks, not multi-GB logs (which Write already refuses elsewhere).
 */
export const MAX_SNAPSHOT_DIGEST_BYTES = 5 * 1024 * 1024

export function digestBytes(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** SHA-256 of the file's current bytes, or `null` when it is too large/unreadable. */
export function digestSmallFile(filePath: string): string | null {
  try {
    const raw = readFileSync(filePath)
    if (raw.length > MAX_SNAPSHOT_DIGEST_BYTES) return null
    return digestBytes(raw)
  } catch {
    return null
  }
}

/** SHA-256 of a small file already open at `fd`, using positional reads. */
export function digestSmallFd(fd: number, size: number): string | null {
  if (size > MAX_SNAPSHOT_DIGEST_BYTES) return null
  try {
    const buf = Buffer.allocUnsafe(size)
    let got = 0
    while (got < size) {
      const n = readSync(fd, buf, got, size - got, got)
      if (n <= 0) break
      got += n
    }
    if (got !== size) return null
    return digestBytes(buf)
  } catch {
    return null
  }
}
