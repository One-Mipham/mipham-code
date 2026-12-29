import { describe, it, expect } from 'vitest'
import {
  buildTrajectorySnapshot,
  formatTrajectoryReport,
  trajectoryToJson,
} from '../../src/core/trajectory'
import type { SessionEvent } from '../../src/core/session-log'
import { getCommand } from '../../src/ui/commands'

function snap(over: Partial<Parameters<typeof buildTrajectorySnapshot>[0]> = {}) {
  return buildTrajectorySnapshot({
    at: 1000,
    provider: 'p',
    model: 'm1',
    requestKind: 'turn',
    systemPrompt: 'you are helpful',
    toolDefinitions: [{ name: 'Read' }, { name: 'Bash' }],
    messageCount: 2,
    estimatedTokens: 100,
    maxTokens: 1000,
    compactionThreshold: 0.9,
    permissionMode: 'default',
    ...over,
  })
}

describe('trajectory snapshots', () => {
  it('hashes prompt and tool surface without storing their contents', () => {
    const a = snap()
    const b = snap({ systemPrompt: 'changed prompt' })
    const c = snap({ toolDefinitions: [{ name: 'Read' }] })
    expect(a.effectivePromptHash).toMatch(/^[0-9a-f]{16}$/)
    expect(a.effectivePromptHash).not.toBe(b.effectivePromptHash)
    expect(a.toolSurfaceHash).not.toBe(c.toolSurfaceHash)
    expect(a.toolNames).toEqual(['Read', 'Bash'])
    expect(JSON.stringify(a)).not.toContain('you are helpful')
  })

  it('formats snapshots, tool counts and failures', () => {
    const events: SessionEvent[] = [
      { type: 'trajectory/snapshot', at: 1000, snapshot: snap() },
      { type: 'tool/call', at: 1001, id: 'c1', name: 'Read', input: {} },
      {
        type: 'tool/result',
        at: 1002,
        id: 'c1',
        result: { success: false, content: '', error: 'nope', errorCode: 'not_found' },
      },
    ]
    const report = formatTrajectoryReport(events, 'sess')
    expect(report).toContain('Snapshots: 1')
    expect(report).toContain('p/m1')
    expect(report).toContain('Read×1')
    expect(report).toContain('(1 failed)')
    const parsed = JSON.parse(trajectoryToJson(events, 'sess')) as {
      format: string
      snapshots: unknown[]
      toolCalls: unknown[]
    }
    expect(parsed.format).toBe('mipham-trajectory/v1')
    expect(parsed.snapshots).toHaveLength(1)
    expect(parsed.toolCalls).toHaveLength(1)
  })

  it('reports an empty session honestly', () => {
    expect(formatTrajectoryReport([], 's')).toContain('No trajectory snapshots')
  })
})

describe('/trajectory command', () => {
  it('formats the session log snapshots and supports --json', async () => {
    const events: SessionEvent[] = [{ type: 'trajectory/snapshot', at: 1000, snapshot: snap() }]
    const ctx = {
      engine: { getContext: () => ({ getLog: () => ({ events: () => events }) }) },
      sessionId: 'traj-session',
      providerId: 'p',
      modelId: 'm1',
      t: (k: string) => k,
    } as never
    const text = await getCommand('/trajectory')!(ctx, [])
    expect(text.content).toContain('── Trajectory: traj-session ──')
    expect(text.content).toContain('Snapshots: 1')
    const json = await getCommand('/trajectory')!(ctx, ['--json'])
    expect(JSON.parse(json.content).format).toBe('mipham-trajectory/v1')
  })
})
