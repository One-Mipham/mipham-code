import { describe, it, expect } from 'vitest'
import {
  classifyEvolutionLevels,
  classifyEvolutionLevelPath,
  computeEvolutionSpace,
  renderEvolutionSpaceReport,
} from '../../src/core/crsi-evolution-space'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['skills/tdd/SKILL.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

describe('crsi-evolution-space classification', () => {
  it('maps instruction / tool / workflow paths deterministically', () => {
    expect(classifyEvolutionLevelPath('skills/tdd/SKILL.md')).toBe('instruction')
    expect(classifyEvolutionLevelPath('crsi-lessons.md')).toBe('instruction')
    expect(classifyEvolutionLevelPath('memory/rubrics.jsonl')).toBe('instruction')
    expect(classifyEvolutionLevelPath('src/tools/exec/bash.ts')).toBe('tool')
    expect(classifyEvolutionLevelPath('src/ui/commands.ts')).toBe('workflow')
    expect(classifyEvolutionLevelPath('src/agent/sub-agent.ts')).toBe('workflow')
    expect(classifyEvolutionLevelPath('hooks/pre-tool.json')).toBe('workflow')
    expect(classifyEvolutionLevelPath('settings.json')).toBe('workflow')
  })

  it('falls back to origin when no path is present', () => {
    expect(classifyEvolutionLevels({ origin: 'prose' })).toEqual(['instruction'])
    expect(classifyEvolutionLevels({ origin: 'lessons' })).toEqual(['instruction'])
    expect(classifyEvolutionLevels({ origin: 'rule' })).toEqual(['workflow'])
    expect(classifyEvolutionLevels({ origin: 'manual' })).toEqual([])
    expect(classifyEvolutionLevels({})).toEqual([])
  })

  it('dedupes and orders multi-level revisions', () => {
    expect(
      classifyEvolutionLevels({
        changeSet: ['src/tools/foo.ts', 'skills/tdd/SKILL.md', 'src/tools/bar.ts'],
      }),
    ).toEqual(['instruction', 'tool'])
  })
})

describe('crsi-evolution-space report', () => {
  it('aggregates per-level stats, multi-level and instruction-only share', () => {
    const report = computeEvolutionSpace([
      record({ id: 'r1', changeSet: ['skills/tdd/SKILL.md'], deltaMean: 20 }),
      record({ id: 'r2', changeSet: ['src/tools/foo.ts'], verdict: 'regressed', deltaMean: -10 }),
      record({
        id: 'r3',
        changeSet: ['src/tools/foo.ts', 'src/ui/commands.ts'],
        verdict: 'inconclusive',
        deltaMean: 0,
      }),
      record({ id: 'r4', changeSet: [], origin: 'manual' }),
    ])
    expect(report.measured).toBe(true)
    expect(report.totalRecords).toBe(4)
    expect(report.knownRecords).toBe(3)
    expect(report.unknownRecords).toBe(1)
    expect(report.byLevel.instruction).toEqual({
      attempts: 1,
      improved: 1,
      regressed: 0,
      inconclusive: 0,
      meanDelta: 20,
    })
    expect(report.byLevel.tool).toEqual({
      attempts: 2,
      improved: 0,
      regressed: 1,
      inconclusive: 1,
      meanDelta: -5,
    })
    expect(report.byLevel.workflow).toEqual({
      attempts: 1,
      improved: 0,
      regressed: 0,
      inconclusive: 1,
      meanDelta: 0,
    })
    expect(report.multiLevelAttempts).toBe(1)
    expect(report.instructionOnlyAttempts).toBe(1)
    expect(report.instructionOnlyShare).toBeCloseTo(1 / 3)
    expect(report.levelsCovered).toBe(3)
    expect(report.instructionOnly).toBe(false)
  })

  it('flags instruction-only evolution space', () => {
    const report = computeEvolutionSpace([
      record({ id: 'r1', changeSet: ['skills/tdd/SKILL.md'] }),
      record({ id: 'r2', changeSet: ['crsi-lessons.md'], verdict: 'inconclusive', deltaMean: 5 }),
    ])
    expect(report.instructionOnly).toBe(true)
    expect(report.instructionOnlyShare).toBe(1)
    const text = renderEvolutionSpaceReport(report)
    expect(text).toContain('层级演化空间（arXiv:2612.45391')
    expect(text).toContain('instruction-only 占比: 100.0%')
    expect(text).toContain('全部可判层修订都停在 instruction 层')
  })

  it('dedupes latest entry by id', () => {
    const report = computeEvolutionSpace([
      record({ id: 'r1', changeSet: ['skills/tdd/SKILL.md'], verdict: 'regressed', deltaMean: -5 }),
      record({ id: 'r1', changeSet: ['skills/tdd/SKILL.md'], verdict: 'improved', deltaMean: 20 }),
    ])
    expect(report.totalRecords).toBe(1)
    expect(report.byLevel.instruction.improved).toBe(1)
    expect(report.byLevel.instruction.regressed).toBe(0)
  })

  it('reports unmeasured when nothing can be classified', () => {
    const empty = computeEvolutionSpace([])
    expect(empty.measured).toBe(false)
    expect(empty.instructionOnlyShare).toBeNull()
    expect(renderEvolutionSpaceReport(empty)).toContain('未测得')

    const unknown = computeEvolutionSpace([record({ changeSet: [], origin: 'integrate' })])
    expect(unknown.measured).toBe(false)
    expect(unknown.unknownRecords).toBe(1)
  })
})

describe('crsi-evolution-space decision attempts', () => {
  it('counts structural/rule decisions as inconclusive attempts without delta', () => {
    const decisions: CrsiDecision[] = [
      {
        id: 'd1',
        source: 'human',
        decision: 'approved',
        origin: 'structural',
        filePath: 'apps/cli/skills/workflows/review.js',
        timestamp: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'd2',
        source: 'human',
        decision: 'rejected',
        origin: 'rule',
        filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
        timestamp: '2026-12-02T00:00:00.000Z',
      },
      {
        id: 'd3',
        source: 'human',
        decision: 'approved',
        origin: 'prose',
        filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
        timestamp: '2026-12-03T00:00:00.000Z',
      },
    ]
    const report = computeEvolutionSpace(
      [record({ id: 'r1', changeSet: ['skills/tdd/SKILL.md'] })],
      decisions,
    )
    expect(report.decisionAttempts).toBe(2)
    expect(report.byLevel.workflow).toEqual({
      attempts: 2,
      improved: 0,
      regressed: 0,
      inconclusive: 2,
      meanDelta: null,
    })
    expect(report.byLevel.instruction.attempts).toBe(1)
    expect(report.instructionOnly).toBe(false)
    expect(report.instructionOnlyShare).toBeCloseTo(1 / 3)
    const text = renderEvolutionSpaceReport(report)
    expect(text).toContain('决定台账结构尝试 2 条')
  })

  it('dedupes decisions by id', () => {
    const decisions: CrsiDecision[] = [
      {
        id: 'd1',
        source: 'gate',
        decision: 'rejected',
        origin: 'structural',
        filePath: 'apps/cli/src/tools/file/read.ts',
        timestamp: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'd1',
        source: 'gate',
        decision: 'rejected',
        origin: 'structural',
        filePath: 'apps/cli/src/tools/file/read.ts',
        timestamp: '2026-12-01T00:00:01.000Z',
      },
    ]
    const report = computeEvolutionSpace([], decisions)
    expect(report.decisionAttempts).toBe(1)
    expect(report.byLevel.tool.attempts).toBe(1)
    expect(report.measured).toBe(true)
  })
})
