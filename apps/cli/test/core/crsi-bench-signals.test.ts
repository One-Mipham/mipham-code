import { describe, it, expect, beforeEach } from 'vitest'
import { rmSync } from 'node:fs'
import {
  signalsFromBenchFailures,
  ingestBenchFailureSignals,
  signalsFromCaptureFailures,
} from '../../src/core/crsi-bench-signals'
import { readSignals, signalInboxPath } from '../../src/core/crsi-inbox'

describe('signalsFromBenchFailures', () => {
  it('keeps only non-uncertain failures, normalizes/truncates title, attaches taskIds', () => {
    const long = 'a'.repeat(200)
    const out = signalsFromBenchFailures(
      [
        { id: 't1', description: '  first\n  failure  ', passed: false },
        { id: 't2', description: 'passed', passed: true },
        { id: 't3', description: 'uncertain', passed: false, uncertain: true },
        { id: 't4', description: long, passed: false },
      ],
      { skillName: 'tdd', pool: 'gate' },
    )
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({
      category: 'bench-failure',
      title: 'first failure',
      severity: 'warning',
      taskIds: ['t1'],
    })
    expect(out[0]!.evidence[0]).toContain('gate 池')
    expect(out[0]!.evidence[0]).toContain('tdd')
    expect(out[1]!.title.length).toBeLessThanOrEqual(120)
    expect(out[1]!.title.endsWith('...')).toBe(true)
  })
})

describe('signalsFromCaptureFailures', () => {
  it('includes headroom tasks where on arm still fails; excludes saturated/off-full/hard?', () => {
    const k = 1
    const off = [
      [
        { id: 't1', passed: false }, // headroom + on fails -> include
        { id: 't2', passed: true }, // no headroom -> exclude
        { id: 't3', passed: false }, // headroom but on passes -> exclude
        { id: 't4', passed: false, truncated: true }, // unusable -> exclude
      ],
    ]
    const on = [
      [
        { id: 't1', passed: false },
        { id: 't2', passed: false },
        { id: 't3', passed: true },
        { id: 't4', passed: false },
      ],
    ]
    const out = signalsFromCaptureFailures(
      {
        tasks: [
          { id: 't1', prompt: 'task one' },
          { id: 't2', prompt: 'task two' },
          { id: 't3', prompt: 'task three' },
          { id: 't4', prompt: 'task four' },
        ],
        off,
        on,
      },
      { skillName: 'safe-coding', pool: 'gate' },
    )
    expect(out.map((s) => s.taskIds)).toEqual([['t1']])
    expect(k).toBe(1)
  })
})

describe('ingestBenchFailureSignals', () => {
  beforeEach(() => {
    rmSync(signalInboxPath(), { force: true })
  })

  it('writes failures to the inbox and returns counts', () => {
    const rows = [{ id: 't1', description: 'fails once', passed: false }]
    expect(ingestBenchFailureSignals(rows, { skillName: 'tdd' })).toEqual({
      added: 1,
      signals: 1,
    })
    expect(readSignals().some((s) => s.title === 'fails once')).toBe(true)
  })
})
