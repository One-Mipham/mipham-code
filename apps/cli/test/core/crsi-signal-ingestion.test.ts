import { describe, it, expect } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { upsertObservedSignals, readSignals } from '../../src/core/crsi-inbox'
import { sessionFailureSignalsToCrsiSignals } from '../../src/core/crsi-session-failures'
import type { CrsiSignal } from '../../src/core/crsi-producer'

const sig = (over: Partial<CrsiSignal> = {}): CrsiSignal => ({
  category: 'session-failure',
  title: 'Bash timeout',
  severity: 'warning',
  suggestion: 'set timeout',
  evidence: ['1 次失败'],
  ...over,
})

describe('upsertObservedSignals', () => {
  it('is idempotent on repeated reads (max occurrences, not +1)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-obs-'))
    const path = join(dir, 'inbox.jsonl')
    expect(upsertObservedSignals([sig({ occurrences: 3 })], path)).toBe(1)
    expect(upsertObservedSignals([sig({ occurrences: 2 })], path)).toBe(0)
    expect(readSignals(path)[0]!.occurrences).toBe(3)
    expect(upsertObservedSignals([sig({ occurrences: 5 })], path)).toBe(0)
    expect(readSignals(path)[0]!.occurrences).toBe(5)
  })

  it('merges distinctTasks, promotes severity to critical when either side is critical', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-obs-'))
    const path = join(dir, 'inbox.jsonl')
    upsertObservedSignals([sig({ distinctTasks: ['a'], severity: 'warning' })], path)
    upsertObservedSignals([sig({ distinctTasks: ['b', 'a'], severity: 'critical' })], path)
    const saved = readSignals(path)[0]!
    expect(saved.severity).toBe('critical')
    expect(saved.distinctTasks).toEqual(expect.arrayContaining(['a', 'b']))
    expect(saved.distinctTasks!.length).toBeGreaterThanOrEqual(3)
  })
})

describe('sessionFailureSignalsToCrsiSignals', () => {
  const base = {
    failureClass: 'timeout' as const,
    toolName: 'Bash',
    count: 4,
    sessionCount: 1,
    problemKey: 'session-failure:timeout:Bash',
    title: '会话工具失败：Bash（timeout）',
    suggestion: '给慢调用设超时',
    evidence: ['4 次失败 / 1 个会话'],
  }

  it('maps single-session signal to warning and multi-session to critical', () => {
    expect(sessionFailureSignalsToCrsiSignals([base])[0]).toMatchObject({
      category: 'session-failure',
      severity: 'warning',
      occurrences: 1,
      taskIds: ['session-failure:timeout:Bash'],
      problemKey: 'session-failure:timeout:Bash',
    })
    expect(sessionFailureSignalsToCrsiSignals([{ ...base, sessionCount: 3 }])[0]).toMatchObject({
      severity: 'critical',
      occurrences: 3,
    })
  })
})
