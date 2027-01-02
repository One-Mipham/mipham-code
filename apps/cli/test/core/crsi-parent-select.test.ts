import { describe, it, expect } from 'vitest'
import {
  extractParentFlag,
  formatParentSelection,
  resolveParentChoice,
} from '../../src/core/crsi-parent-select'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-31T00:00:00Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

const dec = (over: Partial<CrsiDecision> & { id: string }): CrsiDecision =>
  ({
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
    timestamp: '2026-12-31T00:00:00Z',
    ...over,
  }) as CrsiDecision

describe('extractParentFlag', () => {
  it('removes both `--parent x` and `--parent=x` forms', () => {
    expect(extractParentFlag(['--rule', '--parent', 'best', '--x'])).toEqual({
      args: ['--rule', '--x'],
      spec: 'best',
    })
    expect(extractParentFlag(['--parent=stepstone', '--prose'])).toEqual({
      args: ['--prose'],
      spec: 'stepstone',
    })
    expect(extractParentFlag(['--rule'])).toEqual({ args: ['--rule'] })
  })

  it('errors on missing value, duplicate flag, or empty --parent=', () => {
    expect(extractParentFlag(['--parent']).error).toContain('需要值')
    expect(extractParentFlag(['--parent', '--rule']).error).toContain('需要值')
    expect(extractParentFlag(['--parent=a', '--parent=b']).error).toContain('只能给一次')
    expect(extractParentFlag(['--parent=']).error).toContain('需要值')
  })
})

describe('resolveParentChoice', () => {
  const filePath = 'apps/cli/skills/standard/tdd.SKILL.md'
  const decisions = [dec({ id: 'd1', filePath }), dec({ id: 'd2', filePath })]
  const records = [
    rec({ id: 'root', parentId: null, verdict: 'inconclusive' }),
    rec({
      id: 'child',
      parentId: 'root',
      verdict: 'improved',
      timestamp: '2026-12-31T01:00:00Z',
      postScores: [95],
      taskEvidence: [{ id: 't1', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }],
    }),
  ]

  it('default returns the last merged decision for the file (or explicit root null)', () => {
    expect(resolveParentChoice(undefined, decisions, records, filePath)).toEqual({
      ok: true,
      parentId: 'd2',
      source: 'default',
      label: 'last-merged',
    })
    expect(resolveParentChoice('', [], [], filePath)).toEqual({
      ok: true,
      parentId: null,
      source: 'default',
      label: 'last-merged',
    })
  })

  it('best picks the highest-scoring measured branch record id', () => {
    const result = resolveParentChoice('best', decisions, records, filePath)
    expect(result).toMatchObject({ ok: true, parentId: 'child', source: 'best' })
    if (result.ok) expect(formatParentSelection(result)).toContain('--parent best')
  })

  it('stepstone picks a stepping-stone record, preferring the matching file', () => {
    const other = rec({ id: 'other-stone', changeSet: ['other/file.md'] })
    const result = resolveParentChoice('stepstone', decisions, [...records, other], filePath)
    expect(result).toMatchObject({ ok: true, parentId: 'root', source: 'stepstone' })
  })

  it('champion picks the dimension-guard champion record id', () => {
    const result = resolveParentChoice('champion', [], records, filePath)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.source).toBe('champion')
      expect(result.label).toContain('champion:')
      expect(result.parentId).toBe('child')
    }
  })

  it('explicit id must exist in decisions or records', () => {
    expect(resolveParentChoice('d1', decisions, records, filePath)).toMatchObject({
      ok: true,
      parentId: 'd1',
      source: 'explicit',
    })
    expect(resolveParentChoice('root', decisions, records, filePath)).toMatchObject({
      ok: true,
      parentId: 'root',
      source: 'explicit',
    })
    expect(resolveParentChoice('nope', decisions, records, filePath).ok).toBe(false)
  })

  it('fails closed when archive sources are empty', () => {
    expect(resolveParentChoice('best', [], [], filePath).ok).toBe(false)
    expect(resolveParentChoice('stepstone', [], [], filePath).ok).toBe(false)
    expect(resolveParentChoice('champion', [], [], filePath).ok).toBe(false)
  })
})
