/**
 * Skill quarantine — a human decision, kept on disk.
 *
 * A skill named here is not loaded, whatever scope it came from (builtin,
 * project, user, plugin/config path): every load path funnels through
 * `SkillsLoader.tryLoadRaw`, which skips quarantined names. That is the
 * isolation this file buys — the skill is not in the tool map, not in the
 * system-reminder listing, and `Skill` reports it as not found.
 *
 * Quarantine is keyed by **name**, so two files declaring the same name are
 * both held. That is deliberate: a collision is already the loader's
 * last-one-wins case, and "hold the name" is the only choice that cannot be
 * defeated by dropping a shadow file into another scanned directory.
 *
 * Why not quarantine automatically on a scan finding: the scanner is a
 * heuristic and legitimate skills quote dangerous shapes on purpose. Findings
 * inform the decision; the decision stays with the person.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { miphamHome } from '../core/paths'

export const QUARANTINE_VERSION = 1

export interface QuarantineEntry {
  /** ISO timestamp of the decision. */
  at: string
  reason?: string
}

export interface QuarantineFile {
  version: 1
  skills: Record<string, QuarantineEntry>
}

export const quarantinePath = (): string => miphamHome('skills', '.quarantine.json')

const isEntry = (value: unknown): value is QuarantineEntry => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.at === 'string' && (entry.reason === undefined || typeof entry.reason === 'string')
  )
}

/**
 * Read the registry. Missing is the ordinary state (nothing quarantined);
 * present-but-unusable is an error, reported rather than folded into "nothing
 * is quarantined" — the same distinction the price book and install provenance
 * make. A corrupt registry therefore fails **open** for loading (nothing is
 * held) but is named in the doctor; silently treating it as empty would be a
 * quarantine that lies.
 */
export function loadQuarantine(path: string = quarantinePath()): {
  file: QuarantineFile
  error?: string
} {
  if (!existsSync(path)) return { file: { version: QUARANTINE_VERSION, skills: {} } }

  const raw = readRegularFileSync(path)
  if (raw === null) {
    return {
      file: { version: QUARANTINE_VERSION, skills: {} },
      error: `${path}: not a readable quarantine registry`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      file: { version: QUARANTINE_VERSION, skills: {} },
      error: `${path}: quarantine registry is not valid JSON (${err instanceof Error ? err.message : String(err)})`,
    }
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    typeof (parsed as { skills?: unknown }).skills !== 'object' ||
    (parsed as { skills?: unknown }).skills === null
  ) {
    return {
      file: { version: QUARANTINE_VERSION, skills: {} },
      error: `${path}: quarantine registry has a bad shape`,
    }
  }

  const skills: Record<string, QuarantineEntry> = {}
  let dropped = 0
  for (const [name, entry] of Object.entries(
    (parsed as { skills: Record<string, unknown> }).skills,
  )) {
    if (isEntry(entry)) skills[name] = entry
    else dropped++
  }
  return {
    file: { version: QUARANTINE_VERSION, skills },
    ...(dropped > 0
      ? { error: `${path}: quarantine registry ignored ${dropped} malformed entr(ies)` }
      : {}),
  }
}

/** Names currently held. A corrupt registry yields an empty set (see `loadQuarantine`). */
export function quarantinedNames(path: string = quarantinePath()): ReadonlySet<string> {
  return new Set(Object.keys(loadQuarantine(path).file.skills))
}

function writeQuarantine(file: QuarantineFile, path: string): { ok: boolean; error?: string } {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    atomicWriteFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Record (or overwrite) one skill's quarantine. */
export function quarantineSkill(
  name: string,
  entry: { reason?: string } = {},
  path: string = quarantinePath(),
): { ok: boolean; error?: string } {
  const { file } = loadQuarantine(path)
  file.skills[name] = {
    at: new Date().toISOString(),
    ...(entry.reason ? { reason: entry.reason } : {}),
  }
  return writeQuarantine(file, path)
}

/** Release one skill. Absent name ⇒ no write (keeps the file honest). */
export function unquarantineSkill(
  name: string,
  path: string = quarantinePath(),
): { ok: boolean; error?: string } {
  const { file } = loadQuarantine(path)
  if (!(name in file.skills)) return { ok: true }
  delete file.skills[name]
  return writeQuarantine(file, path)
}
