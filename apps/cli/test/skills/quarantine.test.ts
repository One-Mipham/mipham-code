import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  loadQuarantine,
  quarantineSkill,
  quarantinedNames,
  unquarantineSkill,
} from '../../src/skills/quarantine'

let dirs: string[] = []
function tmpFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mipham-quarantine-'))
  dirs.push(dir)
  return join(dir, '.quarantine.json')
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
})

/**
 * Quarantine is a human decision kept on disk: a skill named here is not
 * loaded, whatever scope it came from. Missing file is the ordinary state.
 */
describe('quarantine registry', () => {
  it('missing file reads as an empty set, not an error', () => {
    const path = tmpFile()
    expect([...quarantinedNames(path)]).toEqual([])
    expect(loadQuarantine(path).error).toBeUndefined()
  })

  it('quarantineSkill persists the name, timestamp and reason (0600)', () => {
    const path = tmpFile()
    const result = quarantineSkill('risky', { reason: 'scan finding' }, path)
    expect(result.ok).toBe(true)
    expect([...quarantinedNames(path)]).toEqual(['risky'])
    const entry = loadQuarantine(path).file.skills['risky']!
    expect(entry.reason).toBe('scan finding')
    expect(Number.isNaN(Date.parse(entry.at))).toBe(false)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })

  it('re-quarantining updates the entry instead of duplicating it', () => {
    const path = tmpFile()
    quarantineSkill('risky', { reason: 'first' }, path)
    quarantineSkill('risky', { reason: 'second' }, path)
    expect([...quarantinedNames(path)]).toEqual(['risky'])
    expect(loadQuarantine(path).file.skills['risky']!.reason).toBe('second')
  })

  it('unquarantineSkill removes the name; an absent name is not an error', () => {
    const path = tmpFile()
    quarantineSkill('risky', {}, path)
    expect(unquarantineSkill('risky', path).ok).toBe(true)
    expect([...quarantinedNames(path)]).toEqual([])
    expect(unquarantineSkill('never-there', path).ok).toBe(true)
  })

  it('a corrupt file is an error with an empty set — not "nothing was ever quarantined"', () => {
    const path = tmpFile()
    writeFileSync(path, '{ not json')
    const loaded = loadQuarantine(path)
    expect(loaded.error).toContain('quarantine')
    expect([...quarantinedNames(path)]).toEqual([])
  })

  it('malformed entries are dropped and counted; the rest survive', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        skills: { good: { at: '2026-12-12T00:00:00Z', reason: 'r' }, bad: 42 },
      }),
    )
    const loaded = loadQuarantine(path)
    expect([...quarantinedNames(path)]).toEqual(['good'])
    expect(loaded.error).toContain('ignored 1')
    expect(JSON.parse(readFileSync(path, 'utf-8')).skills.good).toBeDefined()
  })
})
