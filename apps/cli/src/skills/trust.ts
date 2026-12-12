/**
 * Where a skill's bytes came from — a provenance label, not a trust score.
 *
 * Skills are instructions the model follows, so "which skills are actually
 * loaded, and who put them there" is an audit question. The scope is recorded
 * by the loader at load time (it knows which directory it scanned); the
 * marketplace/URL split comes from the install provenance record.
 *
 * Honest boundary: `marketplace` / `url` mean "fetched and digest-recorded",
 * not "authored by the person it claims". Provenance is integrity, not
 * authenticity (see `provenance.ts`). `local` means "in your skills directory
 * with no install record" — it is just as likely to be hand-written as
 * dropped in by something else; the label does not decide which.
 */

export type SkillScope = 'builtin' | 'project' | 'user' | 'external'

export type SkillTrust =
  'builtin' | 'project' | 'marketplace' | 'url' | 'local' | 'external' | 'unknown'

export interface SkillProvenanceSource {
  /** `owner/repo` for marketplace installs, or the URL for a direct install. */
  source: string
}

export function classifySkillTrust(
  scope: SkillScope | undefined,
  provenance?: SkillProvenanceSource,
): SkillTrust {
  switch (scope) {
    case 'builtin':
      return 'builtin'
    case 'project':
      return 'project'
    case 'external':
      return 'external'
    case 'user':
      if (!provenance) return 'local'
      return /^https?:\/\//i.test(provenance.source) ? 'url' : 'marketplace'
    default:
      // An unrecorded scope is reported as unknown. Defaulting it to `builtin`
      // would let a skill with no known origin wear the most trusted label.
      return 'unknown'
  }
}
