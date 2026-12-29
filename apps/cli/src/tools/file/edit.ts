import { readFileSync, closeSync, constants, fstatSync } from 'node:fs'
import type { ToolDefinition } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { openNoFollow, isSymlinkLoop, isValidUtf8 } from '../../security/fd'
import { atomicReplaceFileSync } from '../../shared/atomic-write'
import { digestBytes } from './snapshot-digest'

/**
 * Characters considered part of an identifier in source code.
 * A match is only valid if it sits at identifier boundaries —
 * i.e. not embedded inside a larger identifier word.
 */
function isIdentifierChar(c: string): boolean {
  return /[a-zA-Z0-9_$]/.test(c)
}

/**
 * Find all valid occurrences of `oldStr` in `content`.
 * A match is valid only when it does NOT sit inside a larger identifier:
 * - If oldStr starts with an identifier char, the char before the match
 *   must NOT be an identifier char (or the match must be at position 0).
 * - If oldStr ends with an identifier char, the char after the match
 *   must NOT be an identifier char (or the match must be at end of file).
 */
function findValidMatches(content: string, oldStr: string): number[] {
  const indices: number[] = []
  // oldStr is guaranteed non-empty by the required parameter validation
  const oldFirst = oldStr[0]!
  const oldLast = oldStr[oldStr.length - 1]!
  const checkLeft = isIdentifierChar(oldFirst)
  const checkRight = isIdentifierChar(oldLast)

  let pos = 0
  while (pos < content.length) {
    const idx = content.indexOf(oldStr, pos)
    if (idx === -1) break

    // Left boundary check: if oldStr starts with identifier char,
    // the character before the match must not be an identifier char.
    if (checkLeft && idx > 0 && isIdentifierChar(content[idx - 1]!)) {
      pos = idx + 1
      continue
    }

    // Right boundary check: if oldStr ends with identifier char,
    // the character after the match must not be an identifier char.
    const afterIdx = idx + oldStr.length
    if (checkRight && afterIdx < content.length && isIdentifierChar(content[afterIdx]!)) {
      pos = idx + 1
      continue
    }

    indices.push(idx)
    pos = idx + 1
  }

  return indices
}

export const editTool: ToolDefinition = {
  name: 'Edit',
  description:
    'Perform exact string replacement in a file. ' +
    'old_string must match exactly as a standalone occurrence — it will NOT match inside larger ' +
    'identifiers or words (e.g. "user" will not match inside "username"). ' +
    'Must be unique in the file (unless replace_all is used).',
  category: 'file',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string' },
      old_string: { type: 'string' },
      new_string: { type: 'string' },
      replace_all: { type: 'boolean', default: false },
    },
    required: ['file_path', 'old_string', 'new_string'],
  },
  async execute(params, ctx) {
    const filePath = resolveSafe(ctx.cwd, params.file_path as string, ctx.workspaceDirs)
    const oldStr = params.old_string as string
    const newStr = params.new_string as string
    const replaceAll = params.replace_all as boolean

    const MAX_FILE_SIZE = 10_000_000 // 10 MB
    const MAX_STRING_SIZE = 5_000_000 // 5 MB
    if (oldStr.length > MAX_STRING_SIZE || newStr.length > MAX_STRING_SIZE) {
      return {
        success: false,
        content: '',
        error: `String too large. Max: 5 MB per string.`,
      }
    }
    // An empty `old_string` finds a match at every position. With replace_all it
    // spliced the new text in at every character boundary and reported success —
    // a corrupted file that looked like a completed edit. There is no
    // replacement an empty needle expresses: creation is Write, insertion is
    // anchored on surrounding text.
    if (oldStr.length === 0) {
      return {
        success: false,
        content: '',
        error:
          'old_string must not be empty. Use Write to create a file, or include the surrounding text to insert at a specific place.',
      }
    }

    // O_NOFOLLOW: fail closed on a symlink swapped in after resolveSafe (TOCTOU).
    // O_NONBLOCK: opening a FIFO blocks until a writer appears, and no timer or
    // signal handler can run inside a synchronous open — same gate as Read.
    let rfd: number
    try {
      rfd = openNoFollow(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    } catch (err) {
      if (isSymlinkLoop(err)) {
        return { success: false, content: '', error: `Path is a symbolic link: ${filePath}` }
      }
      throw err
    }
    let content: string
    try {
      // O_NONBLOCK only got us past the *open*. It does not bound the read:
      // `/dev/zero` yields bytes forever (OOM) and a FIFO yields whatever a
      // writer chooses to send. Refuse on file type, not on size.
      const stat = fstatSync(rfd)
      if (!stat.isFile()) {
        return {
          success: false,
          content: '',
          error: `Path is not a regular file (FIFO, socket or device): ${filePath}`,
        }
      }
      // Bound the read *before* it happens. The 10 MB check below runs on
      // `content.length` — by then the whole file is already in memory, so a
      // multi-GB file OOMs the process before the guard can speak. 4 is the
      // UTF-8 bytes-per-code-unit ceiling, so `size > 4 × MAX` guarantees the
      // post-read character check would have refused it anyway.
      if (stat.size > MAX_FILE_SIZE * 4) {
        return {
          success: false,
          content: '',
          error: `File too large (${(stat.size / 1e6).toFixed(1)} MB). Max: 10 MB.`,
        }
      }
      const raw = readFileSync(rfd)
      if (!isValidUtf8(raw)) {
        return {
          success: false,
          content: '',
          error:
            `File is not valid UTF-8 (likely Windows-1252 / Shift-JIS / GBK / Latin-1): ${filePath}. ` +
            'Editing it would decode invalid bytes to U+FFFD and overwrite the originals on save. ' +
            'Convert the file to UTF-8 with an external tool first.',
        }
      }
      content = raw.toString('utf-8')
    } finally {
      closeSync(rfd)
    }

    // ── Read tracking: mark as read before editing ──
    ctx.readFiles?.add(filePath)

    if (content.length > MAX_FILE_SIZE) {
      return {
        success: false,
        content: '',
        error: `File too large (${(content.length / 1e6).toFixed(1)} MB). Max: 10 MB.`,
      }
    }

    const matches = findValidMatches(content, oldStr)

    if (matches.length === 0) {
      return {
        success: false,
        content: '',
        error:
          'old_string not found in file. ' +
          'It may appear only as part of a larger word/identifier — provide more context.',
      }
    }

    let result: string
    let count: number
    if (replaceAll) {
      // Build result by splicing at each match (in reverse so indices stay valid)
      result = content
      for (let i = matches.length - 1; i >= 0; i--) {
        const idx = matches[i]!
        result = result.slice(0, idx) + newStr + result.slice(idx + oldStr.length)
      }
      count = matches.length
    } else {
      if (matches.length > 1) {
        return {
          success: false,
          content: '',
          error: 'old_string is not unique in file. Use replace_all or make it more specific.',
        }
      }

      const idx = matches[0]!
      result = content.slice(0, idx) + newStr + content.slice(idx + oldStr.length)
      count = 1
    }

    // Atomic replace: a failed/short write must leave the old file intact
    // (sshfs / read-only directory / full disk). The helper also rejects a
    // symlink swapped in after the read (TOCTOU).
    try {
      atomicReplaceFileSync(filePath, result)
    } catch (err) {
      if (isSymlinkLoop(err)) {
        return { success: false, content: '', error: `Path is a symbolic link: ${filePath}` }
      }
      throw err
    }
    // The whole file was read and rewritten, so keep the overwrite snapshot in
    // step: Read → Edit → Write is a legitimate sequence and must not look like
    // an external change.
    ctx.readFileDigests?.set(filePath, digestBytes(Buffer.from(result, 'utf8')))
    // File-level checkpoint: `content` is the pre-edit file, `result` the new one.
    ctx.onFileSnapshot?.(filePath, content, result)
    return {
      success: true,
      content: `Replaced ${count} occurrence${count === 1 ? '' : 's'} in ${filePath}`,
    }
  },
}
