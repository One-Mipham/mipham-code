import { describe, it, expect } from 'vitest'
import { computeDomainRsiReport, renderDomainRsiReport } from '../../src/core/crsi-domain-rsi'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { FailureMap } from '../../src/core/crsi-failure-map'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-01-02T00:00:00.000Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [0],
    postScores: [100],
    deltaMean: 100,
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
    filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    timestamp: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

function failureMap(
  sourcesByMechanism: Array<Array<FailureMap['mechanisms'][number]['sources'][number]>>,
): FailureMap {
  const mechanisms = sourcesByMechanism.map((sources, i) => ({
    key: `m${i}`,
    label: `mechanism ${i}`,
    categories: [],
    sourceCount: sources.length,
    repeatCount: sources.length,
    signalOccurrences: 0,
    taskIds: [],
    conditions: [],
    sources,
  }))
  return {
    mechanisms,
    totalSources: mechanisms.reduce((sum, m) => sum + m.sourceCount, 0),
    warnings: [],
  }
}

describe('crsi-domain-rsi：四判据 + 经验资产 KPI', () => {
  it('空输入全部记未测得，不补 0', () => {
    const report = computeDomainRsiReport({ records: [], decisions: [] })
    expect(report.criteria.every((c) => c.status === 'unmeasured')).toBe(true)
    expect(report.kpis.assetReuse.rate).toBeNull()
    expect(report.kpis.failureCaseReuse.rate).toBeNull()
    expect(report.kpis.unitImprovementCost.tokensPerImproved).toBeNull()
    expect(report.verifier.tier).toBe('unmeasured')
    const text = renderDomainRsiReport(report)
    expect(text).toContain('未测得')
    expect(text).not.toContain('NaN')
  })

  it('计算资产复用率、失败案例复用率与单位改进成本', () => {
    const report = computeDomainRsiReport({
      records: [
        record({
          id: 'r1',
          timestamp: '2026-01-02T00:00:00.000Z',
          baselineTokens: [10],
          postTokens: [10],
          screenTokens: 10,
          proposalTokens: 10,
          judgeTokens: 10,
        }),
        record({
          id: 'r2',
          timestamp: '2026-01-03T00:00:00.000Z',
          verdict: 'inconclusive',
          deltaMean: 0,
        }),
      ],
      decisions: [
        decision({ id: 'd1' }),
        decision({
          id: 'd2',
          filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
        }),
        decision({
          id: 'd3',
          source: 'human',
          decision: 'rejected',
          outcome: undefined,
          filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
          timestamp: '2026-01-03T00:00:00.000Z',
        }),
      ],
      failureMap: failureMap([
        [{ kind: 'lesson', id: 'lesson:a' }],
        [{ kind: 'improvement', id: 'r1', detail: 'improved' }],
        [{ kind: 'decision', id: 'd1', detail: 'approved/merge-failed' }],
        [{ kind: 'signal', id: 'signal:x' }],
      ]),
      handoffs: [{ aggregate: { verdict: 'better' } }, { aggregate: { verdict: 'inconclusive' } }],
      generalization: [{ gap: 0.2 }],
    })

    expect(report.kpis.assetReuse).toMatchObject({
      mergedAssets: 2,
      reusedAssets: 1,
      rate: 0.5,
    })
    // 同一路径在合并后：r1/r2 两个测量 + d3 决定 = 3 个复用事件（按 attempt id + path 去重）。
    expect(report.kpis.assetReuse.reuseEvents).toBe(3)
    // 仅 lesson 或 merge-failed/signal 不算复用；improved 记录才算（1/4）。
    expect(report.kpis.failureCaseReuse).toMatchObject({
      mechanisms: 4,
      capturedMechanisms: 1,
      rate: 0.25,
    })
    expect(report.kpis.unitImprovementCost.tokensPerImproved).toBe(50)
    expect(report.kpis.unitImprovementCost.endToEndImproved).toBe(1)

    expect(report.verifier.tier).toBe('executable-test')
    expect(report.verifier.executableTestRecords).toBe(2)
    expect(report.verifier.judgeVersions).toEqual([])

    const byId = Object.fromEntries(report.criteria.map((c) => [c.id, c]))
    expect(byId['self-target']?.status).toBe('met')
    expect(byId['persisted-reusable']?.status).toBe('met')
    expect(byId['next-round-improves']?.status).toBe('met')
    expect(byId['independent-no-regression']?.status).toBe('met')

    expect(report.layers.mergedDecisions.skill).toBe(2)
    expect(report.layers.measuredRecords.skill).toBe(2)
    expect(renderDomainRsiReport(report)).toContain('资产复用率')
    expect(renderDomainRsiReport(report)).toContain('失败案例复用率')
    expect(renderDomainRsiReport(report)).toContain('单位改进成本')
  })

  it('已合并但尚无后续复用；无 handoff / 留出集时为 partial / unmeasured', () => {
    const report = computeDomainRsiReport({
      records: [
        record({
          id: 'r0',
          timestamp: '2026-01-01T00:00:00.000Z',
          changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
        }),
      ],
      decisions: [decision({ id: 'd1', timestamp: '2026-01-01T00:00:00.000Z' })],
      failureMap: failureMap([[{ kind: 'decision', id: 'd1', detail: 'approved/merge-failed' }]]),
    })
    expect(report.kpis.assetReuse.rate).toBe(0)
    expect(report.kpis.failureCaseReuse.capturedMechanisms).toBe(0)
    const byId = Object.fromEntries(report.criteria.map((c) => [c.id, c]))
    expect(byId['persisted-reusable']?.status).toBe('partial')
    expect(byId['next-round-improves']?.status).toBe('unmeasured')
    expect(byId['independent-no-regression']?.status).toBe('partial')
    const text = renderDomainRsiReport(report)
    expect(text).toContain('0.0%')
    expect(text).toContain('handoff 无记录')
  })

  it('留出集读数存在但出现回归/弄坏题时第四判据不进 met', () => {
    const report = computeDomainRsiReport({
      records: [
        record({
          id: 'r-reg',
          verdict: 'regressed',
          brokenTasks: ['t1'],
        }),
      ],
      decisions: [decision({ id: 'd1' })],
      generalization: [{ gap: 0.1 }],
    })
    const byId = Object.fromEntries(report.criteria.map((c) => [c.id, c]))
    expect(byId['independent-no-regression']?.status).toBe('partial')
    expect(byId['independent-no-regression']?.evidence).toContain('regressed 1')
    expect(byId['independent-no-regression']?.evidence).toContain('broken 1')
  })

  it('记录 judge 版本与验证器档位；无冻结测试分数时档位未测得', () => {
    const report = computeDomainRsiReport({
      records: [
        record({
          id: 'r1',
          judge: 'judge/4',
          baselineScores: [10],
          postScores: [30],
        }),
      ],
      decisions: [],
    })
    expect(report.verifier.tier).toBe('executable-test')
    expect(report.verifier.judgeVersions).toEqual(['judge/4'])
    expect(renderDomainRsiReport(report)).toContain('judge/4')

    const noScores = computeDomainRsiReport({
      records: [record({ id: 'r2', baselineScores: [], postScores: [] })],
      decisions: [],
    })
    expect(noScores.verifier.tier).toBe('unmeasured')
  })
})
