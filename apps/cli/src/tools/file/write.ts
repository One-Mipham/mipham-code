import { mkdirSync, existsSync, readFileSync, constants } from 'node:fs'
import { dirname } from 'node:path'
import type { ToolDefinition } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { writeFileNoFollow, isSymlinkLoop, isValidUtf8 } from '../../security/fd'
import { isRegularFile } from '../../shared/regular-file'
import { digestBytes, MAX_SNAPSHOT_DIGEST_BYTES } from './snapshot-digest'

export const writeTool: ToolDefinition = {
  name: 'Write',
  description:
    'Write a file to the local filesystem. Overwrites if one exists. You must have Read the file before overwriting it — this prevents accidental data loss.',
  category: 'file',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      file_path: { type: 'string', description: 'Absolute path to write to' },
      content: { type: 'string', description: 'Content to write' },
    },
    required: ['file_path', 'content'],
  },
  async execute(params, ctx) {
    const filePath = resolveSafe(ctx.cwd, params.file_path as string)
    const content = params.content as string

    const MAX_CONTENT_SIZE = 10_000_000 // 10 MB
    if (content.length > MAX_CONTENT_SIZE) {
      return {
        success: false,
        content: '',
        error: `Content too large (${(content.length / 1e6).toFixed(1)} MB). Max: 10 MB.`,
      }
    }

    // ── Read-before-write safety check ──
    const fileExists = existsSync(filePath)

    // `existsSync` is true for a FIFO, socket, device node or directory, and
    // none of those is a file this tool can overwrite: reading one to probe for
    // non-UTF-8 bytes blocks forever on a writer-less FIFO (no timer can fire
    // inside a synchronous read) and streams `/dev/zero` until memory runs out.
    // Report the type — "not read this session" would be the wrong reason.
    if (fileExists && !isRegularFile(filePath)) {
      return {
        success: false,
        content: '',
        error: `Path is not a regular file (FIFO, socket or device): ${filePath}`,
      }
    }

    const wasRead = ctx.readFiles?.has(filePath) ?? false // fail closed: no tracking = not read
    if (fileExists && !wasRead) {
      return {
        success: false,
        content: '',
        error: `File "${filePath}" already exists but has not been read this session. Read the file first before overwriting it. This prevents accidental data loss.`,
      }
    }

    // ── Whole-file check: a window is not the file ──
    // `offset`/`limit` exist so a huge file can be inspected a slice at a time.
    // Treating that slice as "the file has been read" lets the next Write erase
    // every line outside it without a trace — the model rewrites a file it only
    // half-saw. Only a read that covered the whole file grants overwrite;
    // anything less must go through Edit, which is anchored on content the model
    // actually has.
    const completelyRead = ctx.readFilesComplete?.has(filePath) ?? false
    if (fileExists && wasRead && !completelyRead) {
      return {
        success: false,
        content: '',
        error:
          `File "${filePath}" was only partially read (an offset/limit window). ` +
          'Overwriting it would discard the rest of the file. Use Edit for targeted ' +
          'changes, or Read the whole file first (no offset/limit).',
      }
    }

    // ── Non-UTF-8 guard: refuse to clobber a file we cannot represent ──
    // A Windows-1252 / Shift-JIS / GBK file read into the model came back as
    // U+FFFD garbage; writing UTF-8 content over it would erase the originals
    // with no error. Same-source as the Edit guard (`isValidUtf8`).
    // The pre-write content doubles as the checkpoint snapshot. `note` marks the
    // one case where the file exists but could not be read: a rewind must not
    // mistake that for "did not exist" and delete the user's file.
    let before: string | null = null
    let beforeNote: string | undefined
    if (fileExists) {
      try {
        const raw = readFileSync(filePath)
        // External-edit guard: the model's `content` was composed against the
        // snapshot it read. If the file changed on disk since then, writing
        // would clobber edits the model never saw — refuse and ask for a fresh
        // Read instead.
        const recordedDigest = ctx.readFileDigests?.get(filePath)
        if (recordedDigest && raw.length <= MAX_SNAPSHOT_DIGEST_BYTES) {
          if (digestBytes(raw) !== recordedDigest) {
            return {
              success: false,
              content: '',
              error:
                `File "${filePath}" was modified on disk after it was read in this session. ` +
                'Read it again before overwriting so the other changes are not lost.',
            }
          }
        }
        if (!isValidUtf8(raw)) {
          return {
            success: false,
            content: '',
            error:
              `File "${filePath}" is not valid UTF-8 (likely Windows-1252 / Shift-JIS / GBK / Latin-1). ` +
              'Overwriting it would destroy the original bytes. Convert it to UTF-8 or delete it first.',
          }
        }
        before = raw.toString('utf-8')
      } catch {
        // Unreadable for another reason — let the write itself surface that.
        beforeNote = 'previous content could not be read'
      }
    }

    mkdirSync(dirname(filePath), { recursive: true })

    // O_NOFOLLOW: reject a symlink swapped in after resolveSafe (TOCTOU) —
    // writing through it would clobber an out-of-workspace target.
    try {
      writeFileNoFollow(
        filePath,
        content,
        // O_NONBLOCK: a FIFO swapped in after the type check would otherwise
        // block this open until a reader appears — fail with ENXIO instead.
        constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NONBLOCK ?? 0),
      )
    } catch (err) {
      if (isSymlinkLoop(err)) {
        return {
          success: false,
          content: '',
          error: `Refusing to write through a symbolic link: ${filePath}`,
        }
      }
      throw err
    }

    // Track as read since we just wrote it (future writes allowed). The model
    // authored every byte of the new content, so this is a whole-file read too.
    ctx.readFiles?.add(filePath)
    ctx.readFilesComplete?.add(filePath)
    ctx.readFileDigests?.set(filePath, digestBytes(Buffer.from(content, 'utf8')))

    // File-level checkpoint: `before` is the pre-overwrite content, or null for
    // a file this write created (a rewind deletes it).
    ctx.onFileSnapshot?.(filePath, before, content, beforeNote)

    const lines = content.split('\n').length
    const action = fileExists ? 'Updated' : 'Wrote'
    return { success: true, content: `${action} ${lines} lines to ${filePath}` }
  },
}
