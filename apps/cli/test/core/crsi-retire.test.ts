import { describe, it, expect } from 'vitest'
import { buildLessonRetirement, buildManagedRuleRetirement } from '../../src/core/crsi-retire'
import { revocationKey } from '../../src/core/crsi-lesson-key'

const LESSONS = [
  '# CRSI Lessons',
  '',
  '## timeout: npm install hangs',
  '- 建议: set timeout to 300000ms',
  '- 严重度: warning',
  '',
  '## import: missing extension',
  '- 建议: append .js to relative imports',
  '- 严重度: warning',
  '',
].join('\n')

describe('buildLessonRetirement', () => {
  const firstKey = revocationKey('timeout: npm install hangs', 'set timeout to 300000ms')

  it('removes a lesson matched by full key and returns its metadata', () => {
    const result = buildLessonRetirement(LESSONS, firstKey)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.key).toBe(firstKey)
      expect(result.title).toBe('timeout: npm install hangs')
      expect(result.suggestion).toBe('set timeout to 300000ms')
      expect(result.newContent).not.toContain('npm install hangs')
      expect(result.newContent).toContain('import: missing extension')
    }
  })

  it('accepts a unique key prefix (case-insensitive)', () => {
    const result = buildLessonRetirement(LESSONS, firstKey.slice(0, 12).toUpperCase())
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.key).toBe(firstKey)
  })

  it('fails closed on missing / ambiguous / non-matching keys', () => {
    expect(buildLessonRetirement(LESSONS, '').ok).toBe(false)
    expect(buildLessonRetirement(LESSONS, 'deadbeef').ok).toBe(false)
    const dup = `${LESSONS}\n## timeout: npm install hangs\n- 建议: set timeout to 300000ms\n`
    const ambiguous = buildLessonRetirement(dup, firstKey)
    expect(ambiguous.ok).toBe(false)
    if (!ambiguous.ok) expect(ambiguous.error).toContain('命中 2 条')
  })
})

const MANAGED = [
  'export const MANAGED_RULES = [',
  '  {',
  "    id: 'rule-a',",
  "    category: 'timeout',",
  '  },',
  '  {',
  "    id: 'rule-b',",
  "    category: 'import',",
  '  },',
  ']',
  '',
].join('\n')

describe('buildManagedRuleRetirement', () => {
  it('removes only the matching rule block', () => {
    const result = buildManagedRuleRetirement(MANAGED, 'rule-a')
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.ruleId).toBe('rule-a')
      expect(result.newContent).not.toContain("id: 'rule-a'")
      expect(result.newContent).toContain("id: 'rule-b'")
      expect(result.newContent).toContain('export const MANAGED_RULES = [')
    }
  })

  it('fails closed for unknown ids and malformed blocks', () => {
    expect(buildManagedRuleRetirement(MANAGED, '').ok).toBe(false)
    expect(buildManagedRuleRetirement(MANAGED, 'rule-missing').ok).toBe(false)
    const odd = "const x = [\n{ id: 'rule-c' }\n]\n"
    const malformed = buildManagedRuleRetirement(odd, 'rule-c')
    expect(malformed.ok).toBe(false)
  })
})
