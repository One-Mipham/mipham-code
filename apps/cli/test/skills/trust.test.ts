import { describe, it, expect } from 'vitest'
import { classifySkillTrust } from '../../src/skills/trust'

/**
 * Skills are executable instructions — the model follows them. The tier says
 * *where the bytes came from*, not how much to trust them: builtin ships with
 * the binary, project travels with the repo, user/local is yours, and
 * marketplace/URL were fetched from elsewhere. Provenance is integrity, not
 * authenticity, so the tier never claims authorship.
 */
describe('classifySkillTrust', () => {
  it('builtin / project / external come from the scope alone', () => {
    expect(classifySkillTrust('builtin')).toBe('builtin')
    expect(classifySkillTrust('project')).toBe('project')
    expect(classifySkillTrust('external')).toBe('external')
  })

  it('a user-scope file with no provenance record is local — not "marketplace"', () => {
    expect(classifySkillTrust('user')).toBe('local')
    expect(classifySkillTrust('user', undefined)).toBe('local')
  })

  it('a recorded owner/repo source is marketplace', () => {
    expect(classifySkillTrust('user', { source: 'owner/repo' })).toBe('marketplace')
  })

  it('a recorded http(s) source is a URL install', () => {
    expect(classifySkillTrust('user', { source: 'https://example.com/x.SKILL.md' })).toBe('url')
    expect(classifySkillTrust('user', { source: 'http://example.com/x.SKILL.md' })).toBe('url')
  })

  it('an unknown scope is reported as unknown, never upgraded to builtin', () => {
    expect(classifySkillTrust(undefined)).toBe('unknown')
  })
})
