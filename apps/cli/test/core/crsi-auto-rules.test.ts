import { describe, it, expect } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadAutoRuleCandidates, submitAutoRuleCandidate } from '../../src/core/crsi-auto-rules'

function tempLedger(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-auto-rules-'))
  return { dir, path: join(dir, 'rule-candidates.jsonl') }
}

const baseRule = {
  id: 'auto-timeout-1',
  toolName: 'Bash',
  category: 'timeout',
  spec: { kind: 'category-rule' as const, category: 'timeout', warning: 'set timeout 300000ms' },
}

describe('crsi-auto-rules', () => {
  it('screens clean rules into the candidate ledger (status=candidate, not active)', () => {
    const { dir, path } = tempLedger()
    try {
      const result = submitAutoRuleCandidate(baseRule, 'auto-memory', {
        evidence: ['timeout after 120s'],
        path,
        at: '2026-12-31T00:00:00Z',
      })
      expect(result).toMatchObject({ accepted: true, status: 'candidate', id: baseRule.id })
      const rows = loadAutoRuleCandidates(path)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        at: '2026-12-31T00:00:00Z',
        source: 'auto-memory',
        id: baseRule.id,
        toolName: 'Bash',
        category: 'timeout',
        warning: 'set timeout 300000ms',
        status: 'candidate',
        evidence: ['timeout after 120s'],
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects content that fails the content gate and records the reason', () => {
    const { dir, path } = tempLedger()
    try {
      const bad = {
        ...baseRule,
        id: 'auto-bad',
        spec: {
          kind: 'category-rule' as const,
          category: 'timeout',
          warning: 'zero\u200bwidth injection',
        },
      }
      const result = submitAutoRuleCandidate(bad, 'analyze', { path })
      expect(result).toMatchObject({ accepted: false, status: 'rejected' })
      expect(result.reason).toContain('hidden-unicode')
      const rows = loadAutoRuleCandidates(path)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.status).toBe('rejected')
      expect(rows[0]!.reason).toContain('hidden-unicode')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is idempotent by id: a duplicate does not append and keeps prior status', () => {
    const { dir, path } = tempLedger()
    try {
      expect(submitAutoRuleCandidate(baseRule, 'sub-agent', { path }).duplicate).toBeUndefined()
      const second = submitAutoRuleCandidate(baseRule, 'sub-agent', { path })
      expect(second).toMatchObject({ accepted: true, status: 'candidate', duplicate: true })
      expect(loadAutoRuleCandidates(path)).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('load skips malformed lines', () => {
    const { dir, path } = tempLedger()
    try {
      submitAutoRuleCandidate(baseRule, 'analyze', { path })
      const valid = loadAutoRuleCandidates(path)[0]!
      writeFileSync(path, `${JSON.stringify({ id: '' })}\nnot json\n${JSON.stringify(valid)}\n`, {
        encoding: 'utf-8',
        mode: 0o600,
      })
      expect(loadAutoRuleCandidates(path)).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
