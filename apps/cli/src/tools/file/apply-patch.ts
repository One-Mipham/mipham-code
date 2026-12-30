import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { dirname } from 'node:path'
import type { ToolDefinition } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { openNoFollow, isSymlinkLoop, isValidUtf8 } from '../../security/fd'
import { atomicReplaceFileSync } from '../../shared/atomic-write'
import { digestBytes } from './snapshot-digest'

const MAX_FILE_SIZE = 10_000_000
const MAX_STRING_SIZE = 5_000_000
const MAX_OPERATIONS = 50

interface PatchChange {
  type: 'add' | 'update' | 'delete' | 'move'
  path?: unknown
  content?: unknown
  old_string?: unknown
  new_string?: unknown
  replace_all?: unknown
  to?: unknown
}

interface FileState {
  originalExists: boolean
  originalContent: string | null
  content: string | null
  createdInPatch: boolean
  /** Mode bits of the file this state was loaded from, when it existed. */
  mode?: number
  /** Mode bits of the original on-disk file, for rollback restoration. */
  originalMode?: number
}

function error(message: string): { ok: false; error: string } {
  return { ok: false, error: message }
}

function readExistingFile(
  path: string,
): { ok: true; content: string } | { ok: false; error: string } {
  let rfd: number
  try {
    rfd = openNoFollow(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  } catch (err) {
    if (isSymlinkLoop(err)) return error(`Path is a symbolic link: ${path}`)
    return error(`Cannot read file: ${path} (${err instanceof Error ? err.message : String(err)})`)
  }
  try {
    const stat = fstatSync(rfd)
    if (!stat.isFile()) {
      return error(`Path is not a regular file (FIFO, socket or device): ${path}`)
    }
    if (stat.size > MAX_FILE_SIZE * 4) {
      return error(`File too large (${(stat.size / 1e6).toFixed(1)} MB). Max: 10 MB.`)
    }
    const raw = readFileSync(rfd)
    if (!isValidUtf8(raw)) {
      return error(`File is not valid UTF-8: ${path}. Convert it to UTF-8 first.`)
    }
    const content = raw.toString('utf-8')
    if (content.length > MAX_FILE_SIZE) {
      return error(`File too large (${(content.length / 1e6).toFixed(1)} MB). Max: 10 MB.`)
    }
    return { ok: true, content }
  } finally {
    closeSync(rfd)
  }
}

function applyReplacement(
  content: string,
  oldStr: string,
  newStr: string,
  replaceAll: boolean,
): { ok: true; content: string } | { ok: false; error: string } {
  const indices: number[] = []
  let pos = 0
  while (pos <= content.length) {
    const idx = content.indexOf(oldStr, pos)
    if (idx === -1) break
    indices.push(idx)
    pos = idx + oldStr.length
  }
  if (indices.length === 0) return error('old_string not found in file')
  if (indices.length > 1 && !replaceAll) {
    return error('old_string is not unique in file. Use replace_all or make it more specific.')
  }
  if (!replaceAll) {
    const idx = indices[0]!
    return {
      ok: true,
      content: content.slice(0, idx) + newStr + content.slice(idx + oldStr.length),
    }
  }
  let result = content
  for (let i = indices.length - 1; i >= 0; i--) {
    const idx = indices[i]!
    result = result.slice(0, idx) + newStr + result.slice(idx + oldStr.length)
  }
  return { ok: true, content: result }
}

export const applyPatchTool: ToolDefinition = {
  name: 'ApplyPatch',
  description:
    'Apply an atomic multi-file patch: add, update (exact string replacement), delete, or move files. ' +
    'All operations are validated first and either all succeed or none are written. ' +
    'For update, old_string must be unique in the file unless replace_all is true.',
  category: 'file',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      operations: {
        type: 'array',
        description:
          'List of operations. add: {type,path,content}; update: {type,path,old_string,new_string,replace_all?}; ' +
          'delete: {type,path}; move: {type,path,to}. Paths may be relative to cwd or in a workspace directory.',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['add', 'update', 'delete', 'move'] },
            path: { type: 'string' },
            content: { type: 'string' },
            old_string: { type: 'string' },
            new_string: { type: 'string' },
            replace_all: { type: 'boolean', default: false },
            to: { type: 'string' },
          },
          required: ['type', 'path'],
        },
      },
    },
    required: ['operations'],
  },
  async execute(params, ctx) {
    const operations = params.operations as unknown
    if (!Array.isArray(operations) || operations.length === 0) {
      return { success: false, content: '', error: 'operations must be a non-empty array.' }
    }
    if (operations.length > MAX_OPERATIONS) {
      return {
        success: false,
        content: '',
        error: `Too many operations (${operations.length}). Max: ${MAX_OPERATIONS}.`,
      }
    }

    const states = new Map<string, FileState>()
    const actions: string[] = []
    const resolveInput = (value: unknown, label: string): string => {
      if (typeof value !== 'string' || value.length === 0) {
        throw new Error(`${label} is required and must be a non-empty string.`)
      }
      return resolveSafe(ctx.cwd, value, ctx.workspaceDirs)
    }

    const loadState = (
      canonical: string,
    ): { ok: true; state: FileState } | { ok: false; error: string } => {
      const existing = states.get(canonical)
      if (existing) return { ok: true, state: existing }
      const existed = existsSync(canonical)
      if (existed) {
        const read = readExistingFile(canonical)
        if (!read.ok) return read
        const recorded = ctx.readFileDigests?.get(canonical)
        if (recorded && digestBytes(Buffer.from(read.content, 'utf8')) !== recorded) {
          return error(
            `File "${canonical}" was modified on disk after it was read in this session. ` +
              'Read it again before patching.',
          )
        }
        const mode = statSync(canonical).mode & 0o777
        const state: FileState = {
          originalExists: true,
          originalContent: read.content,
          content: read.content,
          createdInPatch: false,
          mode,
          originalMode: mode,
        }
        states.set(canonical, state)
        return { ok: true, state }
      }
      const state: FileState = {
        originalExists: false,
        originalContent: null,
        content: null,
        createdInPatch: false,
      }
      states.set(canonical, state)
      return { ok: true, state }
    }

    try {
      for (let i = 0; i < operations.length; i++) {
        const raw = operations[i] as PatchChange
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          return { success: false, content: '', error: `Operation ${i + 1}: must be an object.` }
        }
        if (!['add', 'update', 'delete', 'move'].includes(String(raw.type))) {
          return {
            success: false,
            content: '',
            error: `Operation ${i + 1}: type must be one of add, update, delete, move.`,
          }
        }
        const canonical = resolveInput(raw.path, `Operation ${i + 1}: path`)
        const loaded = loadState(canonical)
        if (!loaded.ok) return { success: false, content: '', error: loaded.error }
        const state = loaded.state

        if (raw.type === 'add') {
          if (typeof raw.content !== 'string') {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: add requires a string content.`,
            }
          }
          if (raw.content.length > MAX_FILE_SIZE) {
            return { success: false, content: '', error: 'Content too large. Max: 10 MB.' }
          }
          if (state.content !== null) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: "${canonical}" already exists. Use update instead.`,
            }
          }
          state.content = raw.content
          state.createdInPatch = true
          actions.push(`  + ${canonical} (${raw.content.split('\n').length} lines)`)
        } else if (raw.type === 'update') {
          if (state.content === null) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: file not found: ${canonical}`,
            }
          }
          if (typeof raw.old_string !== 'string' || raw.old_string.length === 0) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: update requires a non-empty old_string.`,
            }
          }
          if (typeof raw.new_string !== 'string') {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: update requires a string new_string.`,
            }
          }
          if (raw.old_string.length > MAX_STRING_SIZE || raw.new_string.length > MAX_STRING_SIZE) {
            return { success: false, content: '', error: 'String too large. Max: 5 MB per string.' }
          }
          const replaced = applyReplacement(
            state.content,
            raw.old_string,
            raw.new_string,
            raw.replace_all === true,
          )
          if (!replaced.ok) {
            return { success: false, content: '', error: `Operation ${i + 1}: ${replaced.error}` }
          }
          if (replaced.content.length > MAX_FILE_SIZE) {
            return { success: false, content: '', error: 'File too large. Max: 10 MB.' }
          }
          state.content = replaced.content
          actions.push(`  M ${canonical}`)
        } else if (raw.type === 'delete') {
          if (state.content === null) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: file not found: ${canonical}`,
            }
          }
          if (!state.createdInPatch && !(ctx.readFiles?.has(canonical) ?? false)) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: "${canonical}" has not been read this session. Read it first before deleting.`,
            }
          }
          state.content = null
          actions.push(`  D ${canonical}`)
        } else if (raw.type === 'move') {
          if (state.content === null) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: file not found: ${canonical}`,
            }
          }
          if (!state.createdInPatch && !(ctx.readFiles?.has(canonical) ?? false)) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: "${canonical}" has not been read this session. Read it first before moving.`,
            }
          }
          const destination = resolveInput(raw.to, `Operation ${i + 1}: to`)
          if (destination === canonical) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: source and destination are the same path.`,
            }
          }
          const destLoaded = loadState(destination)
          if (!destLoaded.ok) return { success: false, content: '', error: destLoaded.error }
          if (destLoaded.state.content !== null) {
            return {
              success: false,
              content: '',
              error: `Operation ${i + 1}: destination already exists: ${destination}`,
            }
          }
          destLoaded.state.content = state.content
          destLoaded.state.createdInPatch = true
          // A move carries the source file's permission bits, not the new-file
          // default (host umask would otherwise mask them).
          destLoaded.state.mode = state.mode
          state.content = null
          state.mode = undefined
          actions.push(`  R ${canonical} -> ${destination}`)
        }
      }
    } catch (err) {
      return {
        success: false,
        content: '',
        error: err instanceof Error ? err.message : String(err),
      }
    }

    const writes: Array<{ path: string; content: string }> = []
    const deletes: string[] = []
    for (const [path, state] of states) {
      if (state.content !== null) {
        if (!state.originalExists || state.originalContent !== state.content) {
          writes.push({ path, content: state.content })
        }
      } else if (state.originalExists) {
        deletes.push(path)
      }
    }

    const undo: Array<
      | {
          kind: 'write'
          path: string
          originalExists: boolean
          originalContent: string | null
          originalMode?: number
        }
      | { kind: 'delete'; path: string; originalContent: string; originalMode?: number }
    > = []
    try {
      for (const write of writes) {
        const state = states.get(write.path)!
        mkdirSync(dirname(write.path), { recursive: true })
        // Only a file created by a move carries explicit bits; edits of
        // existing files preserve their mode inside atomicReplaceFileSync.
        atomicReplaceFileSync(
          write.path,
          write.content,
          state.originalExists || state.mode === undefined ? undefined : { exactMode: state.mode },
        )
        undo.push({
          kind: 'write',
          path: write.path,
          originalExists: state.originalExists,
          originalContent: state.originalContent,
          originalMode: state.originalMode,
        })
      }
      for (const path of deletes) {
        const state = states.get(path)!
        unlinkSync(path)
        undo.push({
          kind: 'delete',
          path,
          originalContent: state.originalContent ?? '',
          originalMode: state.originalMode,
        })
      }
    } catch (err) {
      // Restore every file already touched so a failed patch is not half-applied.
      for (let i = undo.length - 1; i >= 0; i--) {
        const entry = undo[i]!
        try {
          if (entry.kind === 'write') {
            if (entry.originalExists && entry.originalContent !== null) {
              atomicReplaceFileSync(
                entry.path,
                entry.originalContent,
                entry.originalMode !== undefined ? { exactMode: entry.originalMode } : undefined,
              )
            } else if (existsSync(entry.path)) {
              unlinkSync(entry.path)
            }
          } else {
            atomicReplaceFileSync(
              entry.path,
              entry.originalContent,
              entry.originalMode !== undefined ? { exactMode: entry.originalMode } : undefined,
            )
          }
        } catch {
          // Best-effort rollback; report the original failure below.
        }
      }
      return {
        success: false,
        content: '',
        error:
          `Patch failed while writing: ${err instanceof Error ? err.message : String(err)}. ` +
          'Previously written files were rolled back.',
      }
    }

    for (const [path, state] of states) {
      if (state.content === null) {
        ctx.readFiles?.delete(path)
        ctx.readFilesComplete?.delete(path)
        ctx.readFileDigests?.delete(path)
        continue
      }
      ctx.readFiles?.add(path)
      ctx.readFilesComplete?.add(path)
      ctx.readFileDigests?.set(path, digestBytes(Buffer.from(state.content, 'utf8')))
      const before = state.originalExists ? state.originalContent : null
      if (before !== state.content) {
        ctx.onFileSnapshot?.(path, before, state.content)
      }
    }

    return {
      success: true,
      content: [
        `Applied ${operations.length} operation(s) across ${states.size} file(s):`,
        ...actions,
      ].join('\n'),
    }
  },
}
