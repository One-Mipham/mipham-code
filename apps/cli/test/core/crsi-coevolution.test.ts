import { describe, it, expect } from 'vitest'
import {
  classifyCoevolution,
  classifyCoevolutionRecipient,
  renderCoevolutionReport,
} from '../../src/core/crsi-coevolution'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    origin: 'prose',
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

const SAME_COMPOSITION = {
  passed: 5,
  wrong: 3,
  truncated: 0,
  uncertain: 0,
  seen: 8,
}

describe('CoEvo-RSI 体验路由（model-facing vs harness）', () => {
  it('组件集合 ⇒ 接受方：prompt/memory/skill ⇒ model，harness ⇒ harness，两者同次 ⇒ both，空 ⇒ unknown', () => {
    expect(classifyCoevolutionRecipient([])).toBe('unknown')
    expect(classifyCoevolutionRecipient(['prompt'])).toBe('model')
    expect(classifyCoevolutionRecipient(['memory'])).toBe('model')
    expect(classifyCoevolutionRecipient(['skill'])).toBe('model')
    expect(classifyCoevolutionRecipient(['harness'])).toBe('harness')
    expect(classifyCoevolutionRecipient(['prompt', 'skill'])).toBe('model')
    expect(classifyCoevolutionRecipient(['skill', 'harness'])).toBe('both')
    expect(classifyCoevolutionRecipient(['prompt', 'harness'])).toBe('both')
  })

  it('按接受方聚合 attempts / verdict / 均值 Δ / token，token 缺席按未测得不补 0', () => {
    const report = classifyCoevolution({
      records: [
        record({
          id: 'r-model',
          timestamp: '2026-12-01T01:00:00.000Z',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 22,
          baselineTokens: [100],
          postTokens: [200],
        }),
        record({
          id: 'r-harness',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'manual',
          changeSet: ['apps/cli/src/core/engine.ts'],
          verdict: 'regressed',
          deltaMean: -24,
        }),
        record({
          id: 'r-both',
          timestamp: '2026-12-01T03:00:00.000Z',
          origin: 'manual',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/src/core/engine.ts'],
          verdict: 'inconclusive',
          deltaMean: 1,
        }),
        record({
          id: 'r-unknown',
          timestamp: '2026-12-01T04:00:00.000Z',
          origin: 'manual',
          changeSet: [],
        }),
      ],
    })
    expect(report.measured).toBe(true)
    expect(report.byRecipient.model).toMatchObject({
      attempts: 1,
      improved: 1,
      improvedRate: 1,
      meanDelta: 22,
      tokenMeasuredAttempts: 1,
      tokenUnmeasuredAttempts: 0,
      totalTokens: 300,
    })
    expect(report.byRecipient.harness).toMatchObject({
      attempts: 1,
      regressed: 1,
      improvedRate: 0,
      meanDelta: -24,
      tokenMeasuredAttempts: 0,
      tokenUnmeasuredAttempts: 1,
      totalTokens: null,
    })
    expect(report.byRecipient.both).toMatchObject({ attempts: 1, inconclusive: 1 })
    expect(report.byRecipient.unknown).toMatchObject({ attempts: 1, inconclusive: 1 })
    expect(report.decisionCounts).toBeNull()

    const withDecisions = classifyCoevolution({
      records: [],
      decisions: [
        decision({ id: 'd-model', origin: 'lessons', filePath: 'apps/cli/crsi-lessons.md' }),
        decision({ id: 'd-harness', origin: 'rule', filePath: 'apps/cli/src/core/rules.ts' }),
        decision({ id: 'd-unknown', origin: 'manual' }),
      ],
    })
    expect(withDecisions.decisionCounts).toEqual({
      model: 1,
      harness: 1,
      both: 0,
      unknown: 1,
    })
  })

  it('冲突适应：both 编辑与同一 problemKey 被路由到两边 ⇒ 共享经验', () => {
    const report = classifyCoevolution({
      records: [
        record({
          id: 'r-model',
          timestamp: '2026-12-01T01:00:00.000Z',
          problemKey: 'p1',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
        }),
        record({
          id: 'r-harness',
          timestamp: '2026-12-01T02:00:00.000Z',
          problemKey: 'p1',
          origin: 'rule',
          changeSet: ['apps/cli/src/core/rules.ts'],
        }),
        record({
          id: 'r-both',
          timestamp: '2026-12-01T03:00:00.000Z',
          problemKey: 'p2',
          origin: 'manual',
          changeSet: ['apps/cli/crsi-lessons.md', 'apps/cli/src/core/rules.ts'],
        }),
        record({
          id: 'r-same-side',
          timestamp: '2026-12-01T04:00:00.000Z',
          problemKey: 'p3',
          origin: 'prose',
        }),
        record({
          id: 'r-same-side-2',
          timestamp: '2026-12-01T05:00:00.000Z',
          problemKey: 'p3',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
        }),
      ],
    })
    expect(report.conflict.sharedEdits.map((r) => r.id)).toEqual(['r-both'])
    expect(report.conflict.sharedExperienceKeys).toEqual([
      { problemKey: 'p1', recordIds: ['r-model', 'r-harness'], recipients: ['model', 'harness'] },
    ])
  })

  it('接受方转场：跨接受方互绊候选与同接受方对照，both/unknown 打断邻接', () => {
    const report = classifyCoevolution({
      records: [
        record({
          id: 'r1',
          timestamp: '2026-12-01T01:00:00.000Z',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r2',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'rule',
          changeSet: ['apps/cli/src/core/rules.ts'],
          verdict: 'regressed',
          deltaMean: -20,
        }),
        record({
          id: 'r3',
          timestamp: '2026-12-01T03:00:00.000Z',
          origin: 'rule',
          changeSet: ['apps/cli/src/core/rules.ts'],
          verdict: 'inconclusive',
          deltaMean: 0,
        }),
        record({
          id: 'r4',
          timestamp: '2026-12-01T04:00:00.000Z',
          origin: 'manual',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/src/core/rules.ts'],
          verdict: 'regressed',
          deltaMean: -20,
        }),
        record({
          id: 'r5',
          timestamp: '2026-12-01T05:00:00.000Z',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 20,
        }),
      ],
    })
    const cross = report.conflict.transitions.crossRecipient
    const same = report.conflict.transitions.sameRecipient
    expect(cross).toMatchObject({
      total: 1,
      improved: 0,
      regressed: 1,
      regressionRate: 1,
      improvedThenRegressed: 1,
    })
    expect(same).toMatchObject({
      total: 1,
      regressed: 0,
      regressionRate: 0,
      improvedThenRegressed: 0,
    })
    expect(report.conflict.interferenceCandidates).toEqual([
      { previousId: 'r1', recordId: 'r2', skillName: 'tdd', from: 'model', to: 'harness' },
    ])
  })

  it('错位：固定规则判 model-bound 后同 skill 又出现 improved ⇒ 矛盾；不同 skill 或更早 improved 不算', () => {
    const report = classifyCoevolution({
      records: [
        record({
          id: 'r-early-improved',
          timestamp: '2026-12-01T01:00:00.000Z',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r-model-bound',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'prose',
          verdict: 'inconclusive',
          baselineComposition: SAME_COMPOSITION,
          postComposition: SAME_COMPOSITION,
        }),
        record({
          id: 'r-later-other-skill',
          timestamp: '2026-12-01T03:00:00.000Z',
          skillName: 'safe-coding',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r-later-same-skill',
          timestamp: '2026-12-01T04:00:00.000Z',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r-model-bound-only',
          timestamp: '2026-12-01T05:00:00.000Z',
          skillName: 'safe-coding',
          origin: 'prose',
          verdict: 'inconclusive',
          baselineComposition: SAME_COMPOSITION,
          postComposition: SAME_COMPOSITION,
        }),
      ],
    })
    expect(report.misalignment.routableRecords).toBe(2)
    expect(report.misalignment.modelBoundRoutes).toBe(2)
    expect(report.misalignment.contradictions).toEqual([
      {
        recordId: 'r-model-bound',
        skillName: 'tdd',
        laterImprovedId: 'r-later-same-skill',
      },
    ])
  })

  it('固定路由错位候选：一侧近期窗口收益为 0、另一侧 > 0 ⇒ candidate；任一侧无近期记录 ⇒ null', () => {
    const records: ImprovementRecord[] = [
      record({
        id: 'm1',
        timestamp: '2026-12-01T01:00:00.000Z',
        origin: 'prose',
        verdict: 'inconclusive',
      }),
      record({
        id: 'm2',
        timestamp: '2026-12-01T02:00:00.000Z',
        origin: 'prose',
        verdict: 'inconclusive',
      }),
      record({
        id: 'm3',
        timestamp: '2026-12-01T03:00:00.000Z',
        origin: 'prose',
        verdict: 'inconclusive',
      }),
      record({
        id: 'h1',
        timestamp: '2026-12-01T04:00:00.000Z',
        origin: 'rule',
        changeSet: ['apps/cli/src/core/rules.ts'],
        verdict: 'improved',
        deltaMean: 20,
      }),
    ]
    const report = classifyCoevolution({ records })
    expect(report.misalignment.drift.model.trailingImprovedRate).toBe(0)
    expect(report.misalignment.drift.harness.trailingImprovedRate).toBe(1)
    expect(report.misalignment.drift.candidate).toBe(true)

    const modelOnly = classifyCoevolution({
      records: [record({ id: 'only', origin: 'prose', verdict: 'improved', deltaMean: 20 })],
    })
    expect(modelOnly.misalignment.drift.candidate).toBeNull()
    expect(modelOnly.misalignment.drift.reason).toContain('最近窗口无记录')
  })

  it('渲染：空台账 / unknown 走未测得，完整报告含论文出处与只读声明', () => {
    const empty = classifyCoevolution({ records: [] })
    expect(empty.measured).toBe(false)
    const emptyText = renderCoevolutionReport(empty)
    expect(emptyText).toContain('CoEvo-RSI')
    expect(emptyText).toContain('arXiv 2612.06756')
    expect(emptyText).toContain('未测得')
    expect(emptyText).toContain('只读')

    const unknown = classifyCoevolution({
      records: [record({ origin: 'manual', changeSet: [] })],
    })
    expect(unknown.measured).toBe(false)
    expect(renderCoevolutionReport(unknown)).toContain('未测得')

    const full = classifyCoevolution({
      records: [
        record({
          id: 'r1',
          timestamp: '2026-12-01T01:00:00.000Z',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
          problemKey: 'p1',
          verdict: 'improved',
          deltaMean: 20,
          baselineTokens: [10],
          postTokens: [20],
        }),
        record({
          id: 'r2',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'rule',
          changeSet: ['apps/cli/src/core/rules.ts'],
          problemKey: 'p1',
          verdict: 'regressed',
          deltaMean: -20,
          baselineComposition: SAME_COMPOSITION,
          postComposition: SAME_COMPOSITION,
        }),
      ],
    })
    const text = renderCoevolutionReport(full)
    expect(text).toContain('冲突适应')
    expect(text).toContain('固定规则错位')
    expect(text).toContain('互绊候选')
    expect(text).toContain('共享经验')
    expect(text).toContain('只读')
    expect(text).not.toContain('undefined')
  })
})
