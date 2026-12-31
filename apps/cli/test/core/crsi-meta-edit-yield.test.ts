import { describe, it, expect } from 'vitest'
import {
  classifyEditKind,
  computeMetaEditYield,
  renderMetaEditYieldReport,
} from '../../src/core/crsi-meta-edit-yield'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/crsi-lessons.md'],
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

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'd1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    timestamp: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

describe('crsi-meta-edit-yield', () => {
  it('classifyEditKind：self / protected / task / unknown 与优先级', () => {
    expect(classifyEditKind(['apps/cli/crsi-lessons.md'])).toBe('self-edit')
    expect(classifyEditKind(['apps/cli/src/core/instructions.ts'])).toBe('self-edit')
    expect(classifyEditKind(['apps/cli/src/core/crsi-managed-rules.ts'])).toBe('self-edit')
    expect(classifyEditKind(['~/.mipham/crsi/lessons.md'])).toBe('self-edit')
    expect(classifyEditKind(['apps/cli/src/core/eval-harness.ts'])).toBe('protected-edit')
    expect(classifyEditKind(['apps/cli/skills/standard/tdd.SKILL.md'])).toBe('task-edit')
    expect(
      classifyEditKind(['apps/cli/crsi-lessons.md', 'apps/cli/src/core/eval-harness.ts']),
    ).toBe('protected-edit')
    expect(
      classifyEditKind(['apps/cli/crsi-lessons.md', 'apps/cli/skills/standard/tdd.SKILL.md']),
    ).toBe('self-edit')
    expect(classifyEditKind([])).toBe('unknown')
  })

  it('空台账 ⇒ measured=false；按编辑种类算 measured / improved / meanDelta', () => {
    const empty = computeMetaEditYield({ decisions: [], records: [] })
    expect(empty.measured).toBe(false)
    expect(renderMetaEditYieldReport(empty)).toContain('未测得')

    const report = computeMetaEditYield({
      decisions: [],
      records: [
        record({ id: 's1', changeSet: ['apps/cli/crsi-lessons.md'], deltaMean: 20 }),
        record({ id: 's2', changeSet: ['apps/cli/src/core/instructions.ts'], deltaMean: 10 }),
        record({ id: 's3', changeSet: ['apps/cli/src/core/crsi-managed-rules.ts'], deltaMean: 30 }),
        record({
          id: 't1',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
          deltaMean: 20,
          verdict: 'improved',
        }),
        record({
          id: 't2',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
          deltaMean: 5,
          verdict: 'inconclusive',
        }),
        record({
          id: 't3',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
          deltaMean: -20,
          verdict: 'regressed',
        }),
        record({
          id: 'p1',
          changeSet: ['apps/cli/src/core/eval-harness.ts'],
          deltaMean: -30,
          verdict: 'regressed',
        }),
      ],
    })
    expect(report.measured).toBe(true)
    expect(report.selfEdit.improved).toBe(3)
    expect(report.selfEdit.regressed).toBe(0)
    expect(report.selfEdit.meanDelta).toBeCloseTo(20, 10)
    expect(report.selfEdit.improvedRate).toBe(1)
    expect(report.taskEdit.edits).toBe(3)
    expect(report.taskEdit.improved).toBe(1)
    expect(report.taskEdit.regressed).toBe(1)
    expect(report.taskEdit.inconclusive).toBe(1)
    expect(report.protectedEdit.regressed).toBe(1)
    expect(report.signTest.improved).toBe(3)
    expect(report.signTest.regressed).toBe(0)
    expect(report.signTest.p).toBeCloseTo(0.25, 10)
  })

  it('决定侧统计：self-edit 占比与 decisionKinds；无 filePath 记 unknown', () => {
    const report = computeMetaEditYield({
      decisions: [
        decision({ id: 'd1', filePath: 'apps/cli/crsi-lessons.md' }),
        decision({ id: 'd2', filePath: 'apps/cli/skills/standard/tdd.SKILL.md' }),
        decision({ id: 'd3', filePath: 'apps/cli/src/core/eval-harness.ts', decision: 'rejected' }),
        decision({ id: 'd4' }),
      ],
      records: [],
    })
    expect(report.decisionKinds).toEqual({
      selfEdit: 1,
      taskEdit: 1,
      protectedEdit: 1,
      unknown: 1,
    })
    expect(report.selfEditDecisionRate).toBeCloseTo(1 / 3, 10)
  })

  it('同 id 记录与决定均后写覆盖', () => {
    const report = computeMetaEditYield({
      decisions: [
        decision({ id: 'd1', filePath: 'apps/cli/skills/standard/tdd.SKILL.md' }),
        decision({ id: 'd1', filePath: 'apps/cli/crsi-lessons.md' }),
      ],
      records: [
        record({ id: 'r1', changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'] }),
        record({ id: 'r1', changeSet: ['apps/cli/crsi-lessons.md'] }),
      ],
    })
    expect(report.decisionKinds.selfEdit).toBe(1)
    expect(report.decisionKinds.taskEdit).toBe(0)
    expect(report.selfEdit.edits).toBe(1)
    expect(report.taskEdit.edits).toBe(0)
  })

  it('渲染含标题、签检读数与只读声明', () => {
    const report = computeMetaEditYield({
      decisions: [],
      records: [
        record({ id: 's1', changeSet: ['apps/cli/crsi-lessons.md'] }),
        record({ id: 's2', changeSet: ['apps/cli/crsi-lessons.md'] }),
        record({ id: 's3', changeSet: ['apps/cli/crsi-lessons.md'] }),
      ],
    })
    const text = renderMetaEditYieldReport(report)
    expect(text).toContain('改进器自改产出')
    expect(text).toContain('不进闸门')
    expect(text).toContain('0.25')
  })
})
