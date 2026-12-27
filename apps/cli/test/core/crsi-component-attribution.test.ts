import { describe, it, expect } from 'vitest'
import {
  classifyComponentAttribution,
  classifyComponentBucket,
  classifyComponentPath,
  classifyComponents,
  computeCouplingContrast,
  renderComponentAttributionReport,
} from '../../src/core/crsi-component-attribution'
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

describe('跨组件归因（论文 §3 四组件）', () => {
  it('单路径确定性分类：Skill / Prompt / Memory / Harness', () => {
    expect(classifyComponentPath('apps/cli/skills/standard/safe-coding.SKILL.md')).toBe('skill')
    expect(classifyComponentPath('apps/cli/skills/mipham/foo.mipham-skill.md')).toBe('skill')
    expect(classifyComponentPath('apps/cli/crsi-lessons.md')).toBe('prompt')
    expect(classifyComponentPath('CLAUDE.md')).toBe('prompt')
    expect(classifyComponentPath('apps/cli/MIPHAM.md')).toBe('prompt')
    expect(classifyComponentPath('~/.mipham/crsi/rubrics.jsonl')).toBe('memory')
    expect(classifyComponentPath('.mipham/memory/note.md')).toBe('memory')
    expect(classifyComponentPath('apps/cli/src/core/crsi-managed-rules.ts')).toBe('harness')
    expect(classifyComponentPath('apps/cli/src/core/engine.ts')).toBe('harness')
  })

  it('路径优先，无路径时退回 origin；路径与 origin 都不够 ⇒ 未知（不补默认值）', () => {
    expect(classifyComponents({ origin: 'lessons' })).toEqual(['prompt'])
    expect(classifyComponents({ origin: 'pending' })).toEqual(['prompt'])
    expect(classifyComponents({ origin: 'crossover' })).toEqual(['prompt'])
    expect(classifyComponents({ origin: 'rule' })).toEqual(['harness'])
    expect(classifyComponents({ origin: 'prose' })).toEqual(['skill'])
    expect(classifyComponents({ origin: 'manual' })).toEqual([])
    expect(classifyComponents({ origin: 'integrate' })).toEqual([])
    // 路径优先于 origin
    expect(
      classifyComponents({ origin: 'manual', changeSet: ['apps/cli/crsi-lessons.md'] }),
    ).toEqual(['prompt'])
    expect(
      classifyComponents({ origin: 'prose', changeSet: ['apps/cli/src/core/engine.ts'] }),
    ).toEqual(['harness'])
    // 多路径 ⇒ 按规范顺序去重
    expect(
      classifyComponents({
        changeSet: ['apps/cli/src/core/engine.ts', 'apps/cli/crsi-lessons.md'],
      }),
    ).toEqual(['prompt', 'harness'])
  })

  it('bucket：单组件 / mixed（≥2 组件）/ unknown（空）', () => {
    expect(classifyComponentBucket(['skill'])).toBe('skill')
    expect(classifyComponentBucket(['prompt', 'skill'])).toBe('mixed')
    expect(classifyComponentBucket([])).toBe('unknown')
  })

  it('按组件聚合 attempts / verdict 计数 / 均值 Δ，unknown 单独成桶', () => {
    const report = classifyComponentAttribution({
      records: [
        record({
          id: 'r-skill',
          timestamp: '2026-12-01T01:00:00.000Z',
          skillName: 'safe-coding',
          origin: 'prose',
          verdict: 'improved',
          deltaMean: 22,
        }),
        record({
          id: 'r-prompt',
          timestamp: '2026-12-01T02:00:00.000Z',
          origin: 'lessons',
          changeSet: ['apps/cli/crsi-lessons.md'],
          verdict: 'regressed',
          deltaMean: -24,
        }),
        record({
          id: 'r-harness',
          timestamp: '2026-12-01T03:00:00.000Z',
          origin: 'manual',
          changeSet: ['apps/cli/src/core/rule.ts'],
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r-unknown',
          timestamp: '2026-12-01T04:00:00.000Z',
          origin: 'manual',
          changeSet: [],
          verdict: 'inconclusive',
          deltaMean: 1,
        }),
      ],
    })
    expect(report.measured).toBe(true)
    expect(report.rows.map((r) => r.id)).toEqual(['r-skill', 'r-prompt', 'r-harness', 'r-unknown'])
    expect(report.byBucket.skill).toMatchObject({
      attempts: 1,
      improved: 1,
      regressed: 0,
      inconclusive: 0,
      meanDelta: 22,
    })
    expect(report.byBucket.prompt).toMatchObject({
      attempts: 1,
      regressed: 1,
      meanDelta: -24,
    })
    expect(report.byBucket.harness).toMatchObject({ attempts: 1, improved: 1, meanDelta: 20 })
    expect(report.byBucket.memory.attempts).toBe(0)
    expect(report.byBucket.memory.meanDelta).toBeNull()
    expect(report.byBucket.unknown).toMatchObject({ attempts: 1, inconclusive: 1, meanDelta: 1 })
  })

  it('同次编辑跨 ≥2 组件 ⇒ mixed 桶 + multiComponentEdits；同一 skill 跨 ≥2 组件 ⇒ 混杂提示', () => {
    const report = classifyComponentAttribution({
      records: [
        record({
          id: 'r-mixed',
          timestamp: '2026-12-01T01:00:00.000Z',
          skillName: 'tdd',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/crsi-lessons.md'],
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'r-harness',
          timestamp: '2026-12-01T02:00:00.000Z',
          skillName: 'tdd',
          changeSet: ['apps/cli/src/core/rule.ts'],
          origin: 'manual',
          verdict: 'inconclusive',
          deltaMean: 0,
        }),
        record({
          id: 'r-single',
          timestamp: '2026-12-01T03:00:00.000Z',
          skillName: 'research',
          changeSet: ['apps/cli/skills/standard/research.SKILL.md'],
          verdict: 'inconclusive',
          deltaMean: 0,
        }),
      ],
    })
    expect(report.byBucket.mixed.attempts).toBe(1)
    expect(report.multiComponentEdits.map((r) => r.id)).toEqual(['r-mixed'])
    expect(report.multiComponentEdits[0]!.components).toEqual(['prompt', 'skill'])
    expect(report.crossComponentSkills).toEqual([
      {
        skillName: 'tdd',
        components: ['prompt', 'skill', 'harness'],
        recordIds: ['r-mixed', 'r-harness'],
      },
    ])
    const text = renderComponentAttributionReport(report)
    expect(text).toContain('⚠️ 同次编辑跨 ≥2 组件 1 条')
    expect(text).toContain('⚠️ 同一 skill 的测量跨 ≥2 组件 1 个')
    expect(text).toContain('tdd[prompt+skill+harness]')
  })

  it('空记录 / 全部 unknown ⇒ 未测得并说明原因（不补 0）', () => {
    const empty = classifyComponentAttribution({ records: [] })
    expect(empty.measured).toBe(false)
    expect(empty.reason).toContain('暂无改进记录')
    expect(renderComponentAttributionReport(empty)).toContain('暂无改进记录')

    const unknown = classifyComponentAttribution({
      records: [record({ changeSet: [], origin: 'manual' })],
    })
    expect(unknown.measured).toBe(false)
    expect(unknown.reason).toContain('未测得')
    expect(unknown.byBucket.unknown.attempts).toBe(1)
    expect(renderComponentAttributionReport(unknown)).toContain('未测得')
  })

  it('决定台账按组件计数：未提供 ⇒ null；提供 ⇒ 含拒绝/未测量决定', () => {
    const records = [record({ id: 'r1' })]
    expect(classifyComponentAttribution({ records }).decisionCounts).toBeNull()

    const report = classifyComponentAttribution({
      records,
      decisions: [
        decision({ id: 'd1', filePath: 'apps/cli/crsi-lessons.md', origin: 'pending' }),
        decision({ id: 'd2', origin: 'rule' }),
        decision({ id: 'd3', origin: 'manual' }),
        decision({
          id: 'd4',
          filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
          source: 'gate',
          decision: 'rejected',
          outcome: undefined,
        }),
      ],
    })
    expect(report.decisionCounts).toEqual({
      prompt: 1,
      memory: 0,
      skill: 1,
      harness: 1,
      mixed: 0,
      unknown: 1,
    })
    const text = renderComponentAttributionReport(report)
    expect(text).toContain('决定记录（含未测量/拒绝）4 条')
  })

  it('渲染段带四组件口径、只读声明与「不进任何闸门」', () => {
    const report = classifyComponentAttribution({
      records: [record({ id: 'r1', verdict: 'improved', deltaMean: 20 })],
    })
    const text = renderComponentAttributionReport(report)
    expect(text).toContain(
      '### 跨组件归因（Prompt / Memory / Skill / Harness，只读 · 未判定 · 不进任何闸门）',
    )
    expect(text).toContain('测量记录 1 条')
    expect(text).toContain('Skill（被选中并调用的过程）: 尝试 1（improved 1')
    expect(text).toContain('gate 均 Δ=20.00')
    expect(text).toContain('只读：不改判定、不进任何闸门')
  })
})

describe('RSD 耦合对比（mixed vs 单组件，只读）', () => {
  it('聚合单组件 vs mixed 的 attempts / 率 / 均 Δ，并给出耦合差与回归率标记', () => {
    const report = classifyComponentAttribution({
      records: [
        record({
          id: 'single-improved',
          timestamp: '2026-12-01T01:00:00.000Z',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
          verdict: 'improved',
          deltaMean: 20,
        }),
        record({
          id: 'single-inconclusive',
          timestamp: '2026-12-01T02:00:00.000Z',
          changeSet: ['apps/cli/crsi-lessons.md'],
          verdict: 'inconclusive',
          deltaMean: 0,
        }),
        record({
          id: 'mixed-improved',
          timestamp: '2026-12-01T03:00:00.000Z',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/crsi-lessons.md'],
          verdict: 'improved',
          deltaMean: 30,
        }),
        record({
          id: 'mixed-regressed',
          timestamp: '2026-12-01T04:00:00.000Z',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/src/core/rule.ts'],
          origin: 'manual',
          verdict: 'regressed',
          deltaMean: -10,
        }),
      ],
    })
    const c = report.coupling
    expect(c.single).toEqual({
      attempts: 2,
      improved: 1,
      regressed: 0,
      inconclusive: 1,
      improvedRate: 0.5,
      regressedRate: 0,
      meanDelta: 10,
    })
    expect(c.mixed).toEqual({
      attempts: 2,
      improved: 1,
      regressed: 1,
      inconclusive: 0,
      improvedRate: 0.5,
      regressedRate: 0.5,
      meanDelta: 10,
    })
    expect(c.meanDeltaGap).toBeCloseTo(0)
    expect(c.improvedRateGapPp).toBeCloseTo(0)
    expect(c.regressedRateGapPp).toBeCloseTo(50)
    expect(c.mixedRegressExcess).toBe(true)
    expect(computeCouplingContrast(report.byBucket)).toEqual(c)
    const text = renderComponentAttributionReport(report)
    expect(text).toContain('耦合对比（RSD，只读 · 观察性）')
    expect(text).toContain('mixed（≥2 组件）')
    expect(text).toContain('耦合差（mixed − 单组件）')
    expect(text).toContain('+50.0pp')
    expect(text).toContain('⚠️ mixed 回归率更高')
    expect(text).toContain('观察性，不是受控单机制运行或路径分解')
  })

  it('mixed 回归率不高于单组件 ⇒ mixedRegressExcess=false', () => {
    const report = classifyComponentAttribution({
      records: [
        record({
          id: 'single-regressed',
          changeSet: ['apps/cli/crsi-lessons.md'],
          verdict: 'regressed',
          deltaMean: -20,
        }),
        record({
          id: 'mixed-improved',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/crsi-lessons.md'],
          verdict: 'improved',
          deltaMean: 10,
        }),
      ],
    })
    expect(report.coupling.mixedRegressExcess).toBe(false)
    expect(report.coupling.regressedRateGapPp).toBeCloseTo(-100)
    expect(renderComponentAttributionReport(report)).not.toContain('⚠️ mixed 回归率更高')
  })

  it('单组件或 mixed 任一侧无记录 ⇒ 耦合差未测得（不补 0）', () => {
    const onlySingle = classifyComponentAttribution({
      records: [record({ id: 's1', changeSet: ['apps/cli/crsi-lessons.md'] })],
    })
    expect(onlySingle.coupling.meanDeltaGap).toBeNull()
    expect(onlySingle.coupling.improvedRateGapPp).toBeNull()
    expect(onlySingle.coupling.mixedRegressExcess).toBeNull()
    expect(onlySingle.coupling.reason).toContain('未测得')
    const text = renderComponentAttributionReport(onlySingle)
    expect(text).toContain('耦合差: 未测得')
    expect(text).toContain('不补 0')

    const onlyMixed = classifyComponentAttribution({
      records: [
        record({
          id: 'm1',
          changeSet: ['apps/cli/skills/standard/tdd.SKILL.md', 'apps/cli/crsi-lessons.md'],
        }),
      ],
    })
    expect(onlyMixed.coupling.single.attempts).toBe(0)
    expect(onlyMixed.coupling.meanDeltaGap).toBeNull()
  })
})
