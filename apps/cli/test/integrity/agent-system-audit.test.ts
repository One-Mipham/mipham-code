import { describe, it, expect } from 'vitest'
import { runAgentSystemAudit } from '../../scripts/agent-system-audit'

describe('agent system acceptance audit', () => {
  it('proves the unified agent system on this repository', async () => {
    const report = await runAgentSystemAudit()
    const failures = report.checks
      .filter((c) => !c.ok)
      .map((c) => `${c.id}: ${c.error ?? c.detail}`)
    expect(failures).toEqual([])
    expect(report.checks.length).toBeGreaterThanOrEqual(10)
  })
})
