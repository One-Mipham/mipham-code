import { readFileSync, readSync, fstatSync, closeSync, constants } from 'node:fs'
import type { ToolDefinition, CredentialMaskingConfig } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { openNoFollow, isSymlinkLoop } from '../../security/fd'
import { digestSmallFd } from './snapshot-digest'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'

/** Lines returned when the caller passes no `limit`. */
const DEFAULT_LIMIT = 2000

/**
 * Image files are returned as an image block for the model to see, not as
 * text. Capped because the payload is carried in context and the session log:
 * a 20 MB screenshot is not a better picture, just a bigger bill.
 */
const MAX_IMAGE_BYTES = 3_500_000

const IMAGE_MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
}

function declaredImageType(filePath: string): string | null {
  const dot = filePath.lastIndexOf('.')
  if (dot === -1) return null
  return IMAGE_MEDIA_TYPES[filePath.slice(dot).toLowerCase()] ?? null
}

/**
 * Magic-byte check. The extension alone is not evidence: a text file renamed to
 * `.png` would otherwise be base64'd and handed to the model as a picture.
 */
function sniffImageType(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6 && bytes.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

/** Bytes per syscall while scanning for newlines. */
const CHUNK_BYTES = 64 * 1024

/**
 * How far a single Read may scan to locate the requested lines. Lines are
 * addressed by index, so finding line N means scanning everything before it;
 * this is what keeps that scan from turning a request for two lines of a 2 GB
 * file into a 2 GB read.
 */
const MAX_SCAN_BYTES = 50_000_000

/**
 * Scan budget when the caller passes `allow_large: true`.
 *
 * Reaching a line window near the end of a multi-GB log means scanning past the
 * default 50 MB. That scan is real work, so it stays opt-in — but a caller who
 * knows the file is huge and wants a window deep inside it can say so instead of
 * being told to shell out. Still bounded (1 GB), so `allow_large` is "scan more",
 * not "scan without limit".
 */
const MAX_SCAN_BYTES_LARGE = 1_000_000_000

/** Render a line window the way the tool reports it: `   123\ttext`. */
function formatLines(lines: string[], offset: number): string {
  return lines.map((l, i) => `${String(offset + i + 1).padStart(6, ' ')}\t${l}`).join('\n')
}

/**
 * Lines `[offset, offset + limit)` of an already-decoded string.
 *
 * Scans newlines instead of `content.split('\n')`, which materializes one JS
 * string for *every* line of the file in order to return `limit` of them. On a
 * 20 MB source, returning 2000 lines that way cost +34 MB of heap for 60-char
 * lines and +100 MB for 3-char lines (333k vs 10M lines — it tracks line count,
 * not bytes); scanning costs ~0 on top of the string it is handed.
 */
function windowFromString(content: string, offset: number, limit: number): string[] {
  const out: string[] = []
  let lineNo = 0
  let start = 0
  while (out.length < limit) {
    // Nothing follows a terminating newline: `"a\nb\n"` has two lines, not
    // three. An empty string has no lines at all.
    if (start >= content.length) break
    const nl = content.indexOf('\n', start)
    const end = nl === -1 ? content.length : nl
    if (lineNo >= offset) out.push(content.slice(start, end))
    lineNo++
    if (nl === -1) break
    start = nl + 1
  }
  return out
}

/**
 * Lines `[offset, offset + limit)` read from `fd` — only those lines are ever
 * materialized, so cost tracks the window rather than the file: a 2000-line
 * window of a 20 MB file leaves RSS at the process baseline (~38 MB), where
 * reading the file whole and slicing it cost 142–255 MB.
 *
 * Two passes over the same bytes: the first only *looks* for newline bytes to
 * learn where the window starts and ends, the second reads exactly that byte
 * range and decodes it once. Scanning raw bytes is safe because `0x0a` never
 * occurs inside a multi-byte UTF-8 sequence (continuation bytes are >= 0x80),
 * and the decoded range starts and ends on a newline — so neither pass can split
 * a character. Returns null when the window cannot be located within
 * `MAX_SCAN_BYTES`.
 *
 * `complete` answers a different question from the one the window answers: did
 * this read cover the **whole file**? A 2,000-line window of a 50,000-line file
 * is a correct answer to "show me the start" and a dangerous basis for
 * "overwrite it" — the model would rewrite what it never saw. The Write tool
 * reads this flag (see `ToolContext.readFilesComplete`).
 */
function windowFromFd(
  fd: number,
  offset: number,
  limit: number,
  maxScanBytes: number = MAX_SCAN_BYTES,
): { lines: string[]; complete: boolean } | null {
  if (limit <= 0) return { lines: [], complete: false }

  const buf = Buffer.allocUnsafe(CHUNK_BYTES)
  let scanned = 0 // bytes consumed by the scan
  let lineNo = 0
  let windowStart = offset <= 0 ? 0 : -1
  let windowEnd = -1
  let eof = false

  while (windowEnd === -1 && scanned < maxScanBytes) {
    const n = readSync(fd, buf, 0, buf.length, scanned)
    if (n <= 0) {
      eof = true
      break
    }
    const lastNl = buf.lastIndexOf(0x0a, n - 1)
    if (lastNl !== -1) {
      let from = 0
      for (;;) {
        const nl = buf.indexOf(0x0a, from)
        if (nl === -1 || nl > lastNl) break
        lineNo++ // line `lineNo - 1` ends at this newline
        if (lineNo === offset) windowStart = scanned + nl + 1
        if (lineNo === offset + limit) {
          windowEnd = scanned + nl
          break
        }
        from = nl + 1
      }
    }
    scanned += n
  }

  // `complete` = this window is the whole file: it starts at line 0 and nothing
  // follows its last line. The window ended on a terminating newline, which is
  // also what a file whose final byte is that newline looks like — one probe
  // byte past it tells the two apart. A read error here means "unknown", and
  // unknown must not grant overwrite permission.
  let complete: boolean
  if (windowEnd === -1) {
    // Either the file ended (the window is everything that is left) or the scan
    // budget ran out before the window's last line was reached.
    if (!eof) return null
    windowEnd = scanned
    complete = offset <= 0
  } else {
    let hasMore = true
    try {
      hasMore = readSync(fd, Buffer.allocUnsafe(1), 0, 1, windowEnd + 1) > 0
    } catch {
      hasMore = true
    }
    complete = offset <= 0 && !hasMore
  }
  if (windowStart === -1) return { lines: [], complete: false } // `offset` is past the end of the file

  const out = Buffer.allocUnsafe(windowEnd - windowStart)
  let got = 0
  while (got < out.length) {
    const n = readSync(fd, out, got, out.length - got, windowStart + got)
    if (n <= 0) break
    got += n
  }
  // A file that ends with a newline has no line after it. `split('\n')` on
  // `"a\nb\n"` yields `['a','b','']`, and formatting that trailing element
  // printed an extra empty numbered line — the caller asked for the file, not
  // for a line the file does not contain. Only the single element produced by
  // the *final* newline is dropped; blank lines inside the file stay.
  if (got === 0) return { lines: [], complete }
  const text = out.toString('utf-8', 0, got)
  const lines = text.split('\n')
  if (out[got - 1] === 0x0a) lines.pop()
  return { lines, complete }
}

type TextEncoding = 'utf16le' | 'utf16be'

/**
 * Detect UTF-16 text, including files without a BOM.
 *
 * A BOM is conclusive. Without one, UTF-16 text in a Latin-ish script has a NUL
 * byte in every other byte position; accept only when one parity is dominated
 * by NULs and the other is almost NUL-free, so ordinary binary containing NULs
 * stays on the binary-rejection path.
 */
function detectUtf16(head: Buffer): TextEncoding | null {
  if (head.length >= 2) {
    if (head[0] === 0xff && head[1] === 0xfe) return 'utf16le'
    if (head[0] === 0xfe && head[1] === 0xff) return 'utf16be'
  }
  if (head.length < 4) return null
  const pairs = Math.floor(head.length / 2)
  let evenZero = 0
  let oddZero = 0
  for (let p = 0; p < pairs; p++) {
    if (head[p * 2] === 0) evenZero++
    if (head[p * 2 + 1] === 0) oddZero++
  }
  if (oddZero >= pairs * 0.3 && evenZero <= pairs * 0.05) return 'utf16le'
  if (evenZero >= pairs * 0.3 && oddZero <= pairs * 0.05) return 'utf16be'
  return null
}

function decodeUtf16(bytes: Buffer, encoding: TextEncoding): string {
  let text: string
  if (encoding === 'utf16le') {
    text = bytes.toString('utf16le')
  } else {
    const usable = bytes.length - (bytes.length % 2)
    const swapped = Buffer.allocUnsafe(usable)
    for (let i = 0; i < usable; i += 2) {
      swapped[i] = bytes[i + 1]!
      swapped[i + 1] = bytes[i]!
    }
    text = swapped.toString('utf16le')
  }
  // A BOM decodes to U+FEFF; strip it so it does not become line-1 content.
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Like {@link windowFromFd}, but scans UTF-16 code units and newline pairs. */
function windowFromFdUtf16(
  fd: number,
  offset: number,
  limit: number,
  encoding: TextEncoding,
  maxScanBytes: number = MAX_SCAN_BYTES,
): { lines: string[]; complete: boolean } | null {
  if (limit <= 0) return { lines: [], complete: false }

  const buf = Buffer.allocUnsafe(CHUNK_BYTES)
  let scanned = 0
  let lineNo = 0
  let windowStart = offset <= 0 ? 0 : -1
  let windowEnd = -1
  let eof = false

  while (windowEnd === -1 && scanned < maxScanBytes) {
    let n = 0
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, scanned + n)
      if (r <= 0) break
      n += r
    }
    if (n <= 0) {
      eof = true
      break
    }
    const pairs = Math.floor(n / 2)
    for (let p = 0; p < pairs; p++) {
      const i = p * 2
      const isNewline =
        encoding === 'utf16le'
          ? buf[i] === 0x0a && buf[i + 1] === 0x00
          : buf[i] === 0x00 && buf[i + 1] === 0x0a
      if (!isNewline) continue
      lineNo++
      if (lineNo === offset) windowStart = scanned + i + 2
      if (lineNo === offset + limit) {
        windowEnd = scanned + i
        break
      }
    }
    scanned += n
    if (n < buf.length) {
      eof = true
      break
    }
  }

  let complete: boolean
  if (windowEnd === -1) {
    if (!eof) return null
    windowEnd = scanned
    complete = offset <= 0
  } else {
    let hasMore = true
    try {
      hasMore = readSync(fd, Buffer.allocUnsafe(1), 0, 1, windowEnd + 2) > 0
    } catch {
      hasMore = true
    }
    complete = offset <= 0 && !hasMore
  }
  if (windowStart === -1) return { lines: [], complete: false }

  const out = Buffer.allocUnsafe(windowEnd - windowStart)
  let got = 0
  while (got < out.length) {
    const r = readSync(fd, out, got, out.length - got, windowStart + got)
    if (r <= 0) break
    got += r
  }
  if (got === 0) return { lines: [], complete }
  const text = decodeUtf16(out.subarray(0, got), encoding)
  const lines = text.split('\n')
  if (text.endsWith('\n')) lines.pop()
  return { lines, complete }
}

export function createReadTool(credentialConfig?: CredentialMaskingConfig): ToolDefinition {
  return {
    name: 'Read',
    description:
      'Read a file from the local filesystem. Text files support offset and limit; image files ' +
      '(.png, .jpg, .jpeg, .gif, .webp) are returned as an image the model can see.',
    category: 'file',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path to the file to read' },
        offset: { type: 'integer', description: 'Line number to start reading from' },
        limit: { type: 'integer', description: 'Number of lines to read' },
        allow_large: {
          type: 'boolean',
          description:
            'Allow scanning past 50 MB to locate the requested window in a very large file (opt-in; default false).',
        },
      },
      required: ['file_path'],
    },
    async execute(params, ctx) {
      const filePath = resolveSafe(ctx.cwd, params.file_path as string, ctx.workspaceDirs)

      // O_NOFOLLOW: fail closed if the path was swapped to a symlink after
      // resolveSafe (TOCTOU) — never follow it to read outside the workspace.
      // O_NONBLOCK: opening a FIFO blocks until a writer appears, and no timer
      // or signal handler can run inside a synchronous open — without this a
      // `read` of a socket/FIFO would hang the CLI forever.
      let fd: number
      try {
        fd = openNoFollow(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
      } catch (err) {
        if (isSymlinkLoop(err)) {
          return { success: false, content: '', error: `Path is a symbolic link: ${filePath}` }
        }
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { success: false, content: '', error: `File not found: ${filePath}` }
        }
        throw err
      }

      try {
        const stat = fstatSync(fd)
        if (stat.isDirectory()) {
          return { success: false, content: '', error: `Path is a directory: ${filePath}` }
        }
        // FIFOs, sockets and device nodes are not files this tool can read a
        // window out of; O_NONBLOCK got us past the open, so refuse here
        // instead of blocking on the first read (or streaming /dev/zero).
        if (!stat.isFile()) {
          return {
            success: false,
            content: '',
            error: `Path is not a regular file (FIFO, socket or device): ${filePath}`,
          }
        }

        // ── Image files ──
        // Returned as an image block so the model can actually see it. Header
        // bytes are checked, because an extension is a claim, not evidence.
        const imageType = declaredImageType(filePath)
        if (imageType) {
          if (stat.size > MAX_IMAGE_BYTES) {
            return {
              success: false,
              content: '',
              error: `Image is larger than ${MAX_IMAGE_BYTES / 1_000_000} MB (${stat.size} bytes): ${filePath}`,
            }
          }
          const bytes = readFileSync(fd)
          // The pre-read `stat.size` check is advisory: a file appended between
          // stat and read could grow past the cap. The bytes actually read are
          // what gets carried, so they are the thing to check.
          if (bytes.length > MAX_IMAGE_BYTES) {
            return {
              success: false,
              content: '',
              error: `Image is larger than ${MAX_IMAGE_BYTES / 1_000_000} MB: ${filePath}`,
            }
          }
          const sniffed = sniffImageType(bytes)
          if (sniffed === null || sniffed !== imageType) {
            return {
              success: false,
              content: '',
              error: `File does not look like a ${imageType} image: ${filePath}`,
            }
          }
          const sizeKb = Math.max(1, Math.round(bytes.length / 1024))
          return {
            success: true,
            content: `Read image file ${filePath} (${sizeKb} KB, ${sniffed}).`,
            images: [{ mediaType: sniffed, data: bytes.toString('base64') }],
          }
        }

        const offset = (params.offset as number) || 0
        const limit = (params.limit as number) || DEFAULT_LIMIT

        // UTF-16 (with or without BOM) must be decoded before line splitting;
        // the UTF-8 byte scanner would see NUL bytes and reject valid text as
        // binary, or return garbled content.
        const head = Buffer.allocUnsafe(Math.min(4096, Math.max(0, stat.size)))
        let headLen = 0
        while (headLen < head.length) {
          const r = readSync(fd, head, headLen, head.length - headLen, headLen)
          if (r <= 0) break
          headLen += r
        }
        const utf16 = detectUtf16(head.subarray(0, headLen))

        // ── Credential masking ──
        // The rule matches on path alone, so this is decided before any read: a
        // masked file needs its whole content (the mask is content-shaped), while
        // every other file is served straight from the fd. Reading the file
        // *first* is what used to make `offset`/`limit` useless on large files —
        // the size check ran before the window was ever applied.
        let result: string | null = null
        // Did this read see the whole file? Only then may the Write tool replace
        // the file outright; a window is an excerpt, not a basis for overwriting.
        // Credential-masked content is never "whole": what was returned to the
        // model is a sentinel or a redaction of the real bytes.
        let complete = false
        if (credentialConfig) {
          const { matchCredentialFile, maskContent, CREDENTIAL_SENTINEL } =
            await import('../../core/credential-masker')
          const rule = matchCredentialFile(filePath, credentialConfig)
          if (rule) {
            const decoded = utf16 ? decodeUtf16(readFileSync(fd), utf16) : readFileSync(fd, 'utf-8')
            const masked = maskContent(decoded, rule)
            // Full-file mask: return the sentinel immediately (offset/limit don't apply)
            result =
              masked === CREDENTIAL_SENTINEL
                ? masked
                : formatLines(windowFromString(masked, offset, limit), offset)
          }
        }

        if (result === null) {
          const allowLarge = params.allow_large === true
          const scanBudget = allowLarge ? MAX_SCAN_BYTES_LARGE : MAX_SCAN_BYTES
          const window = utf16
            ? windowFromFdUtf16(fd, offset, limit, utf16, scanBudget)
            : windowFromFd(fd, offset, limit, scanBudget)
          if (window === null) {
            return {
              success: false,
              content: '',
              error:
                `File too large: scanned ${scanBudget / 1e6} MB without reaching the end of lines ` +
                `${offset}–${offset + limit - 1}. Narrow the range (smaller offset or limit)` +
                (allowLarge ? '' : ', pass allow_large: true to scan further') +
                `, or use a shell tool to slice the file.`,
            }
          }
          result = formatLines(window.lines, offset)
          complete = window.complete
        }

        // ── Binary sniff ──
        // A NUL byte is the tell `file(1)` and git both use for "this is not
        // text". Without this, a PNG/zip/object file is decoded as UTF-8 with
        // replacement characters and handed to the model as garbled "text" it
        // will then reason about — a silently wrong answer, not an error.
        //
        // The check is on the string actually being returned, not on the head of
        // the file: a *sparse* text file (a log preallocated with `truncate`, a
        // hole in the middle) is real text where it was written, and reading its
        // opening lines is exactly what a caller asking for line 1–3 wants. Only
        // the bytes that would reach the model have to be text.
        if (result.includes('\0')) {
          return {
            success: false,
            content: '',
            error:
              `Not a text file (the requested window contains NUL bytes): ${filePath}. ` +
              `Use a shell tool (e.g. \`file\`, \`xxd\`) to inspect binary content.`,
          }
        }

        // ── Read tracking: mark file as read for Write tool safety ──
        ctx.readFiles?.add(filePath)
        if (complete) {
          ctx.readFilesComplete?.add(filePath)
          // Snapshot the bytes the model actually saw: if the user or another
          // process edits the file before Write, the mismatch is caught rather
          // than silently overwritten.
          if (ctx.readFileDigests) {
            const digest = digestSmallFd(fd, stat.size)
            if (digest) ctx.readFileDigests.set(filePath, digest)
          }
        }
        return { success: true, content: result }
      } finally {
        closeSync(fd)
      }
    },
  }
}

export const readToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('Read'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(toolKey('Read'), withValidation(createReadTool(credentialConfig)))
  },
}
