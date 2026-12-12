import { describe, it, expect } from 'vitest'
import { resolveHarnessProfile, SMALL_MODEL_TOOLS } from '../../src/core/harness-profile'

/**
 * Per-model harness profile. The default is deliberately **no change**: an
 * undeclared model keeps the full prompt and every tool. Only an explicit
 * `tier: small` (or a config override) narrows anything — guessing capability
 * from a model id would turn a naming convention into a product claim.
 */
describe('resolveHarnessProfile', () => {
  it('an undeclared model is standard: full prompt, every tool', () => {
    expect(resolveHarnessProfile(undefined)).toEqual({
      tier: 'standard',
      prompt: 'full',
      tools: null,
    })
  })

  it('frontier and standard both keep the full surface', () => {
    expect(resolveHarnessProfile('frontier')).toEqual({
      tier: 'frontier',
      prompt: 'full',
      tools: null,
    })
    expect(resolveHarnessProfile('standard').tools).toBeNull()
  })

  it('small declares a compact prompt and a core tool set', () => {
    const profile = resolveHarnessProfile('small')
    expect(profile.prompt).toBe('compact')
    expect(profile.tools).toEqual([...SMALL_MODEL_TOOLS])
    expect(profile.tools).toContain('Read')
    expect(profile.tools).toContain('Bash')
    expect(profile.tools).not.toContain('WebFetch')
    expect(profile.tools).not.toContain('Agent')
  })

  it('a config override wins over the tier defaults, field by field', () => {
    expect(resolveHarnessProfile('small', { prompt: 'full' }).prompt).toBe('full')
    expect(resolveHarnessProfile('standard', { tools: ['Read'] }).tools).toEqual(['Read'])
    // An explicit empty list is a real choice — "no tools" ≠ "no opinion".
    expect(resolveHarnessProfile('standard', { tools: [] }).tools).toEqual([])
  })
})
