/**
 * Upstream drift check for installed skills.
 *
 * `provenance.ts` answers "is the local file still the bytes we installed?" by
 * recomputing a recorded digest offline. The other half of the supply-chain
 * question is "did upstream change since?" — which needs the network and is
 * asked here, explicitly, never on the doctor's default path.
 *
 * Every way of *not* getting an answer is a distinct status. "The listing
 * failed" must not render as "up to date", and a URL install has no listing to
 * compare against at all. This is still integrity, not authenticity: matching
 * the blob GitHub lists says nothing about who wrote it.
 */

import {
  isValidMarketplaceRef,
  listSkillBlobs,
  type FetchLike,
  type MarketplaceSource,
} from './marketplace'
import type { SkillProvenance } from './provenance'

export type UpstreamStatus = 'current' | 'changed' | 'gone' | 'unreachable' | 'not-checkable'

export interface UpstreamCheck {
  name: string
  status: UpstreamStatus
  installedSha: string
  /** Where the skill was installed from (`owner/repo` or a URL). */
  source: string
  /** Present only when the upstream listing supplied a comparable digest. */
  upstreamSha?: string
  /** Why the check could not reach a verdict; absent for current/changed/gone. */
  detail?: string
}

/** `owner/repo` and nothing else — the shape a marketplace install records. */
function parseRepoRef(source: string): MarketplaceSource | null {
  const m = source.match(/^([^/]+)\/([^/]+)$/)
  if (!m) return null
  const owner = m[1]!
  const repo = m[2]!
  return isValidMarketplaceRef(owner, repo) ? { owner, repo } : null
}

/**
 * Compare each recorded install against the digest GitHub's tree API currently
 * lists for the same repository path.
 *
 * One listing per repository (not per skill). A repository that cannot be
 * listed marks only its own skills `unreachable`; the others are still checked.
 * Nothing here throws — the doctor must report, not crash.
 */
export async function checkUpstream(
  entries: Record<string, SkillProvenance>,
  fetchFn: FetchLike,
): Promise<UpstreamCheck[]> {
  const checks: UpstreamCheck[] = []
  const byRepo = new Map<string, Array<{ name: string; entry: SkillProvenance }>>()

  for (const name of Object.keys(entries).sort()) {
    const entry = entries[name]!
    const ref = parseRepoRef(entry.source)
    if (!ref) {
      checks.push({
        name,
        status: 'not-checkable',
        installedSha: entry.blobSha,
        source: entry.source,
        detail: 'source is not a GitHub owner/repo',
      })
      continue
    }
    if (!entry.path) {
      checks.push({
        name,
        status: 'not-checkable',
        installedSha: entry.blobSha,
        source: entry.source,
        detail: 'no repository path was recorded at install time',
      })
      continue
    }
    const key = `${ref.owner}/${ref.repo}`
    const group = byRepo.get(key) ?? []
    group.push({ name, entry })
    byRepo.set(key, group)
  }

  for (const [key, group] of byRepo) {
    const { owner, repo } = parseRepoRef(key)!
    let blobs: Awaited<ReturnType<typeof listSkillBlobs>>
    try {
      blobs = await listSkillBlobs({ owner, repo }, fetchFn)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      for (const { name, entry } of group) {
        checks.push({
          name,
          status: 'unreachable',
          installedSha: entry.blobSha,
          source: entry.source,
          detail,
        })
      }
      continue
    }

    for (const { name, entry } of group) {
      const blob = blobs.find((b) => b.path === entry.path)
      if (!blob) {
        checks.push({
          name,
          status: 'gone',
          installedSha: entry.blobSha,
          source: entry.source,
        })
        continue
      }
      if (!blob.blobSha) {
        checks.push({
          name,
          status: 'unreachable',
          installedSha: entry.blobSha,
          source: entry.source,
          detail: `GitHub's listing carried no digest for ${entry.path}`,
        })
        continue
      }
      checks.push(
        blob.blobSha === entry.blobSha
          ? {
              name,
              status: 'current',
              installedSha: entry.blobSha,
              upstreamSha: blob.blobSha,
              source: entry.source,
            }
          : {
              name,
              status: 'changed',
              installedSha: entry.blobSha,
              upstreamSha: blob.blobSha,
              source: entry.source,
            },
      )
    }
  }

  return checks.sort((a, b) => a.name.localeCompare(b.name))
}
