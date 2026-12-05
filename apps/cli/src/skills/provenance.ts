/**
 * Installation provenance for skills fetched from a marketplace or URL.
 *
 * The marketplace used to install whatever `raw.githubusercontent.com/…/HEAD/…`
 * returned at that moment: no record of which bytes were installed, and no way
 * to answer later "is the local file still the one we fetched?". Every install
 * now records a **content digest** — git's blob id, the same SHA-1 GitHub's tree
 * API reports per file — and marketplace installs verify the download against
 * the digest GitHub listed *before* writing anything.
 *
 * This is integrity, not authenticity: there is no signing key infrastructure,
 * so it cannot tell you the upstream author is who they claim to be. It can tell
 * you that the bytes you run are the bytes that were fetched and recorded.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { miphamHome } from '../core/paths'

export const PROVENANCE_VERSION = 1

export interface SkillProvenance {
  /** `owner/repo` for marketplace installs, or the URL for a direct install. */
  source: string
  /** Repository path of the skill file, when known. */
  path?: string
  /** Git blob id (sha1) of the installed bytes. */
  blobSha: string
  /** ISO timestamp of the install. */
  installedAt: string
}

export interface ProvenanceFile {
  version: 1
  skills: Record<string, SkillProvenance>
}

export const provenancePath = (): string => miphamHome('skills', '.provenance.json')
export const skillsDir = (): string => miphamHome('skills')

/**
 * Git's blob object id for these UTF-8 bytes: `sha1("blob <byteLength>\0" + bytes)`.
 *
 * Byte length, not character count — the header is part of the hash, and a
 * multi-byte character makes the two differ.
 */
export function blobShaOf(content: string | Buffer): string {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
}

const isEntry = (v: unknown): v is SkillProvenance => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const e = v as Record<string, unknown>
  return (
    typeof e.source === 'string' &&
    e.source.length > 0 &&
    typeof e.blobSha === 'string' &&
    /^[0-9a-f]{40}$/i.test(e.blobSha) &&
    typeof e.installedAt === 'string' &&
    (e.path === undefined || typeof e.path === 'string')
  )
}

/**
 * Read the provenance file. Missing is the ordinary state (no marketplace
 * installs yet); present-but-unusable is an error, reported rather than folded
 * into "nothing was ever installed" — the same distinction the price book makes.
 * Malformed individual entries are dropped and counted, so one bad row does not
 * discard the rest.
 */
export function loadProvenance(path: string = provenancePath()): {
  file: ProvenanceFile
  error?: string
} {
  if (!existsSync(path)) return { file: { version: PROVENANCE_VERSION, skills: {} } }

  const raw = readRegularFileSync(path)
  if (raw === null) {
    return {
      file: { version: PROVENANCE_VERSION, skills: {} },
      error: `${path}: not a readable file`,
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return {
      file: { version: PROVENANCE_VERSION, skills: {} },
      error: `${path}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    typeof (parsed as { skills?: unknown }).skills !== 'object' ||
    (parsed as { skills?: unknown }).skills === null
  ) {
    return { file: { version: PROVENANCE_VERSION, skills: {} }, error: `${path}: bad shape` }
  }

  const skills: Record<string, SkillProvenance> = {}
  let dropped = 0
  for (const [name, entry] of Object.entries(
    (parsed as { skills: Record<string, unknown> }).skills,
  )) {
    if (isEntry(entry)) skills[name] = entry
    else dropped++
  }
  return {
    file: { version: PROVENANCE_VERSION, skills },
    ...(dropped > 0 ? { error: `${path}: ignored ${dropped} malformed entr(ies)` } : {}),
  }
}

function writeProvenance(file: ProvenanceFile, path: string): { ok: boolean; error?: string } {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    atomicWriteFileSync(path, JSON.stringify(file, null, 2), { mode: 0o600 })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Record (or overwrite) one skill's provenance. Best-effort: an install has
 * already written its file by the time this runs, so a metadata failure must
 * not turn a successful install into a failed one — the caller surfaces it.
 */
export function recordProvenance(
  name: string,
  entry: SkillProvenance,
  path: string = provenancePath(),
): { ok: boolean; error?: string } {
  const { file } = loadProvenance(path)
  file.skills[name] = entry
  return writeProvenance(file, path)
}

/** Drop one skill's provenance. Absent entry ⇒ no write (keeps the file honest). */
export function forgetProvenance(
  name: string,
  path: string = provenancePath(),
): { ok: boolean; error?: string } {
  const { file } = loadProvenance(path)
  if (!(name in file.skills)) return { ok: true }
  delete file.skills[name]
  return writeProvenance(file, path)
}

export type IntegrityStatus = 'ok' | 'modified' | 'missing'

export interface IntegrityCheck {
  name: string
  source: string
  path?: string
  expected: string
  /** Digest of the file as it is now; absent when the file is gone. */
  actual?: string
  status: IntegrityStatus
}

/**
 * Recompute each recorded skill's digest against the file on disk.
 *
 * `modified` is a statement of fact, not an accusation: a user may have edited
 * a locally installed skill on purpose. What matters is that the doctor can tell
 * the difference between "this is what was installed" and "this changed".
 */
export function verifyInstalled(
  root: string = skillsDir(),
  provenanceFile: string = provenancePath(),
): { checks: IntegrityCheck[]; error?: string } {
  const { file, error } = loadProvenance(provenanceFile)
  const checks: IntegrityCheck[] = []

  for (const [name, entry] of Object.entries(file.skills)) {
    const candidates = [`${name}.SKILL.md`, `${name}.mipham-skill.md`].map((f) => join(root, f))
    const present = candidates.find((p) => existsSync(p))
    if (!present) {
      checks.push({
        name,
        source: entry.source,
        ...(entry.path !== undefined ? { path: entry.path } : {}),
        expected: entry.blobSha,
        status: 'missing',
      })
      continue
    }
    let actual: string
    try {
      actual = blobShaOf(readFileSync(present))
    } catch {
      checks.push({
        name,
        source: entry.source,
        ...(entry.path !== undefined ? { path: entry.path } : {}),
        expected: entry.blobSha,
        status: 'missing',
      })
      continue
    }
    checks.push({
      name,
      source: entry.source,
      ...(entry.path !== undefined ? { path: entry.path } : {}),
      expected: entry.blobSha,
      actual,
      status: actual === entry.blobSha ? 'ok' : 'modified',
    })
  }

  return { checks, ...(error !== undefined ? { error } : {}) }
}
