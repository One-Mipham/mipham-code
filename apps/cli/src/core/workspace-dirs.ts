/**
 * Multi-directory workspace state (`/add-dir`).
 *
 * The session's primary cwd is always the first root. Additional roots are an
 * explicit, user-owned allowlist persisted per primary workspace under
 * `~/.mipham/workspace-dirs.json` (0600). They are **not** read from project
 * config: a repository must not widen access to directories outside itself.
 *
 * Every registration is canonicalised (`realpathSync`) and checked against the
 * same protected-system list `resolveSafe` enforces; a symlink cannot smuggle
 * `/etc` into the list.
 */

import { existsSync, mkdirSync, statSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { miphamHome } from './paths.ts'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { isProtectedSystemPath, isUncOrDevicePath } from '../security/path'

export const MAX_WORKSPACE_DIRS = 32

interface WorkspaceDirsFile {
  version: 1
  workspaces: Record<string, string[]>
}

export interface AddWorkspaceDirResult {
  ok: boolean
  /** Canonical directory when accepted. */
  dir?: string
  /** True when the directory is already the primary workspace root. */
  alreadyPrimary?: boolean
  /** True when the directory was already present in the allowlist. */
  alreadyAdded?: boolean
  dirs?: string[]
  error?: string
}

function registryPath(): string {
  return miphamHome('workspace-dirs.json')
}

function workspaceKey(cwd: string): string {
  try {
    return realpathSync(cwd)
  } catch {
    return resolve(cwd)
  }
}

function readRegistry(): WorkspaceDirsFile {
  const raw = readRegularFileSync(registryPath())
  if (raw === null) return { version: 1, workspaces: {} }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { version: 1, workspaces: {} }
    }
    const workspacesRaw = (parsed as { workspaces?: unknown }).workspaces
    const workspaces: Record<string, string[]> = {}
    if (workspacesRaw && typeof workspacesRaw === 'object' && !Array.isArray(workspacesRaw)) {
      for (const [key, value] of Object.entries(workspacesRaw as Record<string, unknown>)) {
        if (!Array.isArray(value)) continue
        workspaces[key] = value.filter(
          (entry): entry is string => typeof entry === 'string' && entry.length > 0,
        )
      }
    }
    return { version: 1, workspaces }
  } catch {
    return { version: 1, workspaces: {} }
  }
}

function writeRegistry(file: WorkspaceDirsFile): void {
  const path = registryPath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  atomicWriteFileSync(path, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
}

/** Expand a leading `~` to the user's home directory. */
export function expandWorkspacePath(cwd: string, input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return resolve(homedir(), trimmed.slice(2))
  }
  return resolve(cwd, trimmed)
}

/**
 * Canonicalise and validate a candidate root. Returns the canonical path or a
 * human-readable reason; never throws.
 */
export function validateWorkspaceDir(
  cwd: string,
  input: string,
): { ok: true; dir: string; primary: boolean } | { ok: false; error: string } {
  if (!input || !input.trim()) return { ok: false, error: 'Directory path is required.' }
  if (isUncOrDevicePath(input)) {
    return { ok: false, error: 'UNC and device-namespace paths are not allowed.' }
  }
  const resolved = expandWorkspacePath(cwd, input)
  if (!existsSync(resolved)) {
    return { ok: false, error: `Directory not found: ${resolved}` }
  }
  let canonical: string
  try {
    canonical = realpathSync(resolved)
  } catch {
    return { ok: false, error: `Directory could not be resolved: ${resolved}` }
  }
  let isDir = false
  try {
    isDir = statSync(canonical).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) return { ok: false, error: `Not a directory: ${canonical}` }
  if (dirname(canonical) === canonical) {
    return { ok: false, error: 'Refusing to add the filesystem root as a workspace directory.' }
  }
  if (isProtectedSystemPath(canonical)) {
    return { ok: false, error: `Refusing to add a protected system directory: ${canonical}` }
  }
  const primary = workspaceKey(cwd)
  return { ok: true, dir: canonical, primary: canonical === primary }
}

/** Registered additional directories for this primary workspace (order preserved). */
export function loadWorkspaceDirs(cwd: string): string[] {
  const registry = readRegistry()
  const entries = registry.workspaces[workspaceKey(cwd)] ?? []
  return entries.filter((entry) => typeof entry === 'string' && entry.length > 0)
}

/**
 * Canonicalise a list of roots for the engine (drops missing/protected values,
 * dedupes, preserves order). Used at startup so an edited file cannot smuggle
 * a protected path into the live allowlist.
 */
export function normalizeWorkspaceDirs(dirs: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of dirs) {
    if (typeof raw !== 'string' || !raw.trim()) continue
    if (isUncOrDevicePath(raw)) continue
    try {
      const canonical = realpathSync(raw)
      if (!statSync(canonical).isDirectory()) continue
      if (dirname(canonical) === canonical) continue
      if (isProtectedSystemPath(canonical)) continue
      if (!out.includes(canonical)) out.push(canonical)
    } catch {
      // Missing/unreadable entries grant nothing.
    }
  }
  return out
}

export function addWorkspaceDir(cwd: string, input: string): AddWorkspaceDirResult {
  const checked = validateWorkspaceDir(cwd, input)
  if (!checked.ok) return { ok: false, error: checked.error, dirs: loadWorkspaceDirs(cwd) }
  if (checked.primary) {
    return { ok: true, dir: checked.dir, alreadyPrimary: true, dirs: loadWorkspaceDirs(cwd) }
  }
  const registry = readRegistry()
  const key = workspaceKey(cwd)
  const current = registry.workspaces[key] ?? []
  if (current.includes(checked.dir)) {
    return { ok: true, dir: checked.dir, alreadyAdded: true, dirs: current }
  }
  if (current.length >= MAX_WORKSPACE_DIRS) {
    return {
      ok: false,
      error: `Workspace directory limit reached (${MAX_WORKSPACE_DIRS}). Remove one with /add-dir remove <path>.`,
      dirs: current,
    }
  }
  const next = [...current, checked.dir]
  registry.workspaces[key] = next
  try {
    writeRegistry(registry)
  } catch (err) {
    return {
      ok: false,
      error: `Could not save workspace directories: ${err instanceof Error ? err.message : String(err)}`,
      dirs: current,
    }
  }
  return { ok: true, dir: checked.dir, dirs: next }
}

export function removeWorkspaceDir(
  cwd: string,
  input: string,
): { removed: boolean; dirs: string[]; error?: string } {
  const registry = readRegistry()
  const key = workspaceKey(cwd)
  const current = registry.workspaces[key] ?? []
  const expanded = input.trim() ? expandWorkspacePath(cwd, input) : ''
  let canonical = expanded
  try {
    if (expanded && existsSync(expanded)) canonical = realpathSync(expanded)
  } catch {
    /* compare literal resolve */
  }
  const next = current.filter(
    (entry) => entry !== input.trim() && entry !== expanded && entry !== canonical,
  )
  if (next.length === current.length) return { removed: false, dirs: current }
  if (next.length === 0) delete registry.workspaces[key]
  else registry.workspaces[key] = next
  try {
    writeRegistry(registry)
  } catch (err) {
    return {
      removed: false,
      dirs: current,
      error: `Could not save workspace directories: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  return { removed: true, dirs: next }
}

export function clearWorkspaceDirs(cwd: string): { removed: number; dirs: string[] } {
  const registry = readRegistry()
  const key = workspaceKey(cwd)
  const current = registry.workspaces[key] ?? []
  delete registry.workspaces[key]
  try {
    writeRegistry(registry)
  } catch {
    return { removed: 0, dirs: current }
  }
  return { removed: current.length, dirs: [] }
}
