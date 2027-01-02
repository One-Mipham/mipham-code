import { describe, it, expect, vi } from 'vitest'
import {
  openProbations,
  summarizeOpenProbations,
  runCrsiCycle,
  renderCrsiCycleSummary,
} from '../../src/core/crsi-cycle'
import type { ProbationRecord } from '../../src/core/probation'

const rec = (over: Partial<ProbationRecord> = {}): ProbationRecord => ({
  id: 'p1',
  filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
  skillName: 'tdd',
  commitHash: 'abc123',
  baselineScores: [50],
  checks: [],
  poolSize: 2,
  timestamp: '2026-01-01T00:00:00Z',
  ...over,
})

describe('openProbations / summarizeOpenProbations', () => {
  it('filters settled / noInstrument / invalidated / full windows', () => {
    const records = [
      rec({ id: 'open' }),
      rec({ id: 'verdict', verdict: 'improved' }),
      rec({ id: 'noinst', noInstrument: true }),
      rec({ id: 'invalid', invalidated: 'model-changed' }),
      rec({ id: 'full', checks: [1, 2, 3] }),
      rec({ id: 'open2', skillName: 'safe-coding' }),
    ]
    expect(openProbations(records).map((r) => r.id)).toEqual(['open', 'open2'])
    const s = summarizeOpenProbations(records)
    expect(s.due).toHaveLength(2)
    expect(s.skills).toEqual(['tdd', 'safe-coding'])
  })
})

describe('runCrsiCycle', () => {
  it('settles due skills up to budget, processes inbox, proposes only when pending > 0', async () => {
    const settle = vi.fn(async (skill: string) => `settled ${skill}`)
    const inbox = vi.fn(async () => 2)
    const propose = vi.fn(async () => 'proposal text')
    const summary = await runCrsiCycle({
      records: [rec({ id: 'a' }), rec({ id: 'b', skillName: 'safe-coding' })],
      budget: { maxSettle: 1, maxPropose: 1 },
      settleSkill: settle,
      processInbox: inbox,
      proposeCandidate: propose,
    })
    expect(settle).toHaveBeenCalledTimes(1)
    expect(settle).toHaveBeenCalledWith('tdd')
    expect(inbox).toHaveBeenCalled()
    expect(propose).toHaveBeenCalledTimes(1)
    expect(summary.probationsDue).toBe(2)
    expect(summary.probationsTried).toBe(1)
    expect(summary.settleLines).toEqual(['settled tdd'])
    expect(summary.pendingLessons).toBe(2)
    expect(summary.proposalsTried).toBe(1)
    expect(summary.proposalLines).toEqual(['proposal text'])
  })

  it('does not propose when pending is 0 and isolates step failures', async () => {
    const propose = vi.fn(async () => 'x')
    const summary = await runCrsiCycle({
      records: [rec()],
      budget: { maxSettle: 1, maxPropose: 1 },
      settleSkill: async () => {
        throw new Error('boom')
      },
      processInbox: async () => {
        throw new Error('inbox down')
      },
      proposeCandidate: propose,
    })
    expect(propose).not.toHaveBeenCalled()
    expect(summary.settleLines.join(' ')).toContain('试用期结算失败')
    expect(summary.settleLines.join(' ')).toContain('收件箱处理失败')
    expect(summary.pendingLessons).toBe(0)
  })

  it('never runs propose when maxPropose = 0; renders boundary note', async () => {
    const propose = vi.fn(async () => 'x')
    const summary = await runCrsiCycle({
      records: [rec()],
      budget: { maxSettle: 0, maxPropose: 0 },
      processInbox: async () => 1,
      proposeCandidate: propose,
    })
    expect(propose).not.toHaveBeenCalled()
    expect(summary.proposalsTried).toBe(0)
    const text = renderCrsiCycleSummary(summary)
    expect(text).toContain('不自动 approve、不自动 merge')
    expect(text).toContain('CRSI cycle')
  })
})
