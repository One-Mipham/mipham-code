/**
 * `@` completion candidates: live session names (cross-session messaging) plus
 * workspace-relative file and directory references for the model.
 *
 * Bounded on purpose — this runs on every keystroke, so it walks only the first
 * few levels, skips VCS/dependency trees, and caps the candidate set. A path
 * entry that happens to share a session name is deduped in favour of the
 * session: `@name message` routing already gives session names precedence.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.turbo'])
const MAX_DEPTH = 3
const MAX_ENTRIES = 400

export interface WorkspaceReference {
  /** Relative path using forward slashes, with a trailing `/` on directories. */
  path: string
  kind: 'file' | 'dir'
}

function walk(
  root: string,
  dir: string,
  depth: number,
  out: WorkspaceReference[],
  explicitRoot: boolean,
): void {
  if (out.length >= MAX_ENTRIES || depth > MAX_DEPTH) return
  let entries: import('node:fs').Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_ENTRIES) return
    if (entry.name.startsWith('.') && entry.name !== '.mipham') continue
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    const rel = full
      .slice(root.length + 1)
      .split('\\')
      .join('/')
    if (!rel) continue
    let isDir = entry.isDirectory()
    if (entry.isSymbolicLink()) {
      try {
        isDir = statSync(full).isDirectory()
      } catch {
        continue
      }
    }
    if (isDir) {
      out.push({ path: `${rel}/`, kind: 'dir' })
      if (explicitRoot || depth < MAX_DEPTH) walk(root, full, depth + 1, out, explicitRoot)
    } else if (entry.isFile()) {
      out.push({ path: rel, kind: 'file' })
    }
  }
}

/** List bounded workspace paths for a cwd and its additional roots. */
export function listWorkspaceReferences(
  cwd: string,
  additionalRoots: readonly string[] = [],
): WorkspaceReference[] {
  const out: WorkspaceReference[] = []
  const roots = [cwd, ...additionalRoots]
  for (const root of roots) {
    if (out.length >= MAX_ENTRIES) break
    const canonical = resolve(root)
    const base = roots.length > 1 ? `${canonical.split(/[\\/]/).pop() ?? 'workspace'}:` : ''
    const start = out.length
    walk(canonical, canonical, 1, out, false)
    if (base) {
      for (let i = start; i < out.length; i++) {
        out[i] = { ...out[i]!, path: `${base}${out[i]!.path}` }
      }
    }
  }
  return out
}

export interface MentionHintOptions {
  sessionNames: readonly string[]
  cwd: string
  workspaceDirs?: readonly string[]
  max?: number
}

/**
 * Rank `@` hints for the text currently in the input. Sessions come first, then
 * workspace paths, filtered case-insensitively. A query containing `/` filters
 * on the path; a bare query matches basenames and full relative paths.
 */
export function collectMentionHints(value: string, options: MentionHintOptions): string[] {
  if (!value.startsWith('@')) return []
  const raw = value.slice(1)
  if (/\s/.test(raw)) return []
  const query = raw.toLowerCase()
  const max = options.max ?? 8

  const sessions = options.sessionNames
    .filter((name) => !query || name.toLowerCase().includes(query))
    .slice(0, max)
  if (sessions.length >= max) return sessions

  const seen = new Set(sessions.map((s) => s.toLowerCase()))
  const refs = listWorkspaceReferences(options.cwd, options.workspaceDirs ?? [])
  const matches: string[] = []
  for (const ref of refs) {
    const lower = ref.path.toLowerCase()
    if (query && !lower.includes(query) && !lower.startsWith(`${query}/`)) {
      // Also allow a basename match when the query is a bare fragment.
      const base = lower.endsWith('/') ? lower.slice(0, -1) : lower
      const baseName = base.slice(base.lastIndexOf('/') + 1)
      if (!baseName.includes(query)) continue
    }
    if (seen.has(lower)) continue
    seen.add(lower)
    matches.push(ref.path)
    if (sessions.length + matches.length >= max) break
  }
  return [...sessions, ...matches]
}
