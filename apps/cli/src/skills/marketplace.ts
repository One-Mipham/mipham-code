/**
 * Marketplace sources — discover and install skills from any public GitHub
 * repository that follows the standard `SKILL.md` (frontmatter name/description)
 * convention. This lifts skill installation out of the hard-coded community
 * registry so users can add any public repo as a source.
 */
import { parse as parseYaml } from 'yaml'
import { spawn } from 'node:child_process'
import { URL } from 'node:url'
import { miphamHome } from '../core/paths.ts'

export const MARKETPLACES_PATH = miphamHome('marketplaces.json')

export interface SkillFrontmatter {
  name: string
  description: string
}

/**
 * Parse a `SKILL.md` document's frontmatter for `name`/`description`. Returns
 * null when there is no frontmatter, the YAML is invalid, or `name` is missing.
 */
export function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
  const src = content.replace(/^﻿/, '')
  const match = src.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return null
  let data: Record<string, unknown>
  try {
    data = parseYaml(match[1] || '') as Record<string, unknown>
  } catch {
    return null
  }
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name) return null
  const description = typeof data.description === 'string' ? data.description : ''
  return { name, description }
}

export interface MarketplaceSource {
  owner: string
  repo: string
}

export const DEFAULT_MARKETPLACES: MarketplaceSource[] = [
  { owner: 'anthropics', repo: 'claude-plugins-community' },
  { owner: 'anthropics', repo: 'skills' },
]

/** owner/repo must be plain GitHub names (letters, digits, dot, dash, underscore). */
export function isValidMarketplaceRef(owner: string, repo: string): boolean {
  const valid = (s: string) => /^[a-zA-Z0-9._-]+$/.test(s) && s.length > 0
  return valid(owner) && valid(repo)
}

/**
 * A skill name is used as a filename segment when installing from a marketplace.
 * It must be a single safe segment: start with an alphanumeric and contain only
 * alphanumerics, dots, dashes, and underscores — no path separators (`/`, `\`),
 * no leading dot (so `..` cannot traverse), no whitespace. Marketplace frontmatter
 * is untrusted, so this gate fails closed before the name ever touches a path.
 */
export function isValidSkillName(name: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)
}

/**
 * Read the marketplace sources from disk. A missing file falls back to the
 * default Anthropic sources silently — that is the ordinary first run. A
 * **present but unusable** file also falls back, but reports through `warn`
 * when given: the fallback value is what the next write persists, so quietly
 * swapping a user's sources for the defaults is a silent data loss.
 */
export function readMarketplaces(
  readFile: (path: string) => string | null,
  warn?: (message: string) => void,
): MarketplaceSource[] {
  const raw = readFile(MARKETPLACES_PATH)
  if (raw === null) return [...DEFAULT_MARKETPLACES]
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      warn?.(`Marketplace file is not a list; using defaults (${MARKETPLACES_PATH})`)
      return [...DEFAULT_MARKETPLACES]
    }
    return parsed.filter(
      (s): s is MarketplaceSource =>
        !!s && typeof s === 'object' && typeof s.owner === 'string' && typeof s.repo === 'string',
    )
  } catch (err) {
    warn?.(`Could not read marketplace file (${MARKETPLACES_PATH}): ${String(err)}`)
    return [...DEFAULT_MARKETPLACES]
  }
}

export function addMarketplace(
  current: MarketplaceSource[],
  owner: string,
  repo: string,
): { sources: MarketplaceSource[]; added: boolean } {
  if (current.some((s) => s.owner === owner && s.repo === repo)) {
    return { sources: current, added: false }
  }
  return { sources: [...current, { owner, repo }], added: true }
}

export function removeMarketplace(
  current: MarketplaceSource[],
  owner: string,
  repo: string,
): { sources: MarketplaceSource[]; removed: boolean } {
  const sources = current.filter((s) => !(s.owner === owner && s.repo === repo))
  return { sources, removed: sources.length !== current.length }
}

export interface DiscoveredSkill {
  name: string
  description: string
  path: string
  /** Git blob id GitHub listed for this file; absent when the API omitted it. */
  blobSha?: string
}

export interface SkillBlob {
  path: string
  /** Git blob id (sha1) — see `skills/provenance.ts` for the digest rule. */
  blobSha?: string
}

/** Minimal fetch shape (ok/json/text) so discovery is testable without real network. */
export interface FetchLike {
  (url: string): Promise<{
    ok: boolean
    status?: number
    json: () => Promise<unknown>
    text: () => Promise<string>
  }>
}

/**
 * List every `SKILL.md` blob in a repository via the GitHub trees API, with the
 * blob id GitHub reports for it. The id is what `installFromMarketplace` checks
 * the downloaded bytes against before writing them — the branch can move
 * between listing and fetching, and this is the only thing that notices.
 *
 * **Throws** when the listing could not be obtained (network error, rate limit,
 * non-2xx, malformed JSON). Returning `[]` for those — as this did — made "the
 * repo has no skills" and "we never reached GitHub" the same value, so an
 * offline machine or a rate-limited API surfaced to the user as
 * `Skill "x" not found`. An empty array now means exactly one thing: the tree
 * answered, and it contains no `SKILL.md`.
 */
export async function listSkillBlobs(
  source: MarketplaceSource,
  fetchFn: FetchLike,
): Promise<SkillBlob[]> {
  const url = `https://api.github.com/repos/${source.owner}/${source.repo}/git/trees/HEAD?recursive=1`
  const res = await fetchFn(url)
  if (!res.ok) {
    const status = typeof res.status === 'number' ? ` ${res.status}` : ''
    throw new Error(`GitHub API${status} for ${source.owner}/${source.repo}`)
  }
  const data = (await res.json()) as {
    tree?: Array<{ path?: string; type?: string; sha?: unknown }>
  }
  return (data.tree ?? [])
    .filter((e) => e.type === 'blob' && e.path?.endsWith('SKILL.md'))
    .map((e) => ({
      path: e.path!,
      // An unusable sha is treated as absent, not as a value to guess with: the
      // installer refuses an unverifiable file rather than writing it blind.
      ...(typeof e.sha === 'string' && /^[0-9a-f]{40}$/i.test(e.sha)
        ? { blobSha: e.sha.toLowerCase() }
        : {}),
    }))
}

/** Paths only — kept for callers that do not need the digest. */
export async function listSkillPaths(
  source: MarketplaceSource,
  fetchFn: FetchLike,
): Promise<string[]> {
  return (await listSkillBlobs(source, fetchFn)).map((b) => b.path)
}

/**
 * Discover every skill in a repository: list `SKILL.md` paths, fetch each from
 * raw.githubusercontent.com, and parse its frontmatter for name/description.
 */
export async function discoverSkills(
  source: MarketplaceSource,
  fetchFn: FetchLike,
  download: (url: string) => Promise<string>,
): Promise<DiscoveredSkill[]> {
  const blobs = await listSkillBlobs(source, fetchFn)
  const skills = await Promise.all(
    blobs.map(async ({ path, blobSha }) => {
      const rawUrl = `https://raw.githubusercontent.com/${source.owner}/${source.repo}/HEAD/${path}`
      try {
        const fm = parseSkillFrontmatter(await download(rawUrl))
        return fm
          ? { name: fm.name, description: fm.description, path, ...(blobSha ? { blobSha } : {}) }
          : null
      } catch {
        return null
      }
    }),
  )
  return skills.filter((s): s is DiscoveredSkill => s !== null)
}

export interface FoundSkill {
  name: string
  description: string
  source: MarketplaceSource
  path: string
  rawUrl: string
  /** Digest GitHub listed for the file at discovery time; absent = unverifiable. */
  blobSha?: string
}

/**
 * Search every marketplace source for a skill by name (first match wins, in
 * source order).
 *
 * Returns null **only** when every source answered and none exposes the skill.
 * If some source could not be searched and the skill was not found in the ones
 * that did answer, this throws — otherwise a network failure reads as
 * "not found", which sends the user looking for a skill that may well exist.
 */
export async function findSkillInMarketplaces(
  skillName: string,
  sources: MarketplaceSource[],
  fetchFn: FetchLike,
  download: (url: string) => Promise<string>,
): Promise<FoundSkill | null> {
  const failures: string[] = []
  for (const source of sources) {
    let skills: DiscoveredSkill[]
    try {
      skills = await discoverSkills(source, fetchFn, download)
    } catch (err) {
      failures.push(
        `${source.owner}/${source.repo}: ${err instanceof Error ? err.message : String(err)}`,
      )
      continue
    }
    const found = skills.find((s) => s.name === skillName)
    if (found) {
      return {
        name: found.name,
        description: found.description,
        source,
        path: found.path,
        rawUrl: `https://raw.githubusercontent.com/${source.owner}/${source.repo}/HEAD/${found.path}`,
        ...(found.blobSha ? { blobSha: found.blobSha } : {}),
      }
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `could not search ${failures.length} of ${sources.length} marketplace source(s) ` +
        `(${failures.join('; ')}); "${skillName}" was not found in the sources that answered, ` +
        `but it may exist in the ones that did not`,
    )
  }
  return null
}

/** Allowed domains for remote skill installation. */
const ALLOWED_DOMAINS = [
  'raw.githubusercontent.com',
  'github.com',
  'gist.githubusercontent.com',
  'gitlab.com',
]

/**
 * Download a file over HTTPS via `curl` (spawn, no shell injection), restricted
 * to known-safe domains. Async so multiple downloads can run in parallel.
 */
export async function downloadFile(rawUrl: string): Promise<string> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Only HTTPS URLs are allowed (got: ${parsed.protocol})`)
  }
  if (!ALLOWED_DOMAINS.some((d) => parsed.hostname === d || parsed.hostname.endsWith('.' + d))) {
    throw new Error(
      `Domain not allowed: ${parsed.hostname}. Allowed: ${ALLOWED_DOMAINS.join(', ')}`,
    )
  }

  return new Promise<string>((resolve, reject) => {
    const proc = spawn('curl', ['-fsSL', rawUrl], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error(`Download timed out: ${rawUrl}`))
    }, 15_000)
    proc.stdout.on('data', (c) => (stdout += c))
    proc.stderr.on('data', (c) => (stderr += c))
    proc.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`Failed to download: ${err.message}`))
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(stdout)
      else reject(new Error(`Download failed with status ${code}: ${stderr}`))
    })
  })
}
