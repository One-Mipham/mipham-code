import { describe, it, expect } from 'vitest'
import {
  auditBatteryHealth,
  renderBatteryHealthReport,
  type BatteryTaskInfo,
} from '../../src/core/crsi-battery-health'
import type { ImprovementRecord, ImprovementVerdict } from '../../src/core/improvement-track'

const task = (id: string, over: Partial<BatteryTaskInfo> = {}): BatteryTaskInfo => ({
  id,
  skill: 'safe-coding',
  category: 'test-driven',
  split: 'gate',
  prompt: `prompt for ${id}`,
  ...over,
})

const rec = (
  id: string,
  taskEvidence?: ImprovementRecord['taskEvidence'],
  extra: Partial<ImprovementRecord> = {},
): ImprovementRecord => ({
  id,
  timestamp: '2026-12-17T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [50],
  postScores: [50],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive' as ImprovementVerdict,
  ...(taskEvidence ? { taskEvidence } : {}),
  ...extra,
})

describe('auditBatteryHealth', () => {
  it('空台账：全部零观察迭代、learnable 率 null（不印 0）', () => {
    const report = auditBatteryHealth([task('t1'), task('t2')], [])
    expect(report.counts).toMatchObject({
      total: 2,
      alwaysPass: 0,
      alwaysFail: 0,
      variable: 0,
      partial: 0,
      unobserved: 2,
      measured: 0,
      learnableRate: null,
    })
    for (const t of report.tasks) {
      expect(t.status).toBe('unobserved')
      expect(t.zeroWithoutIteration).toBe(true)
      expect(t.offPassRate).toBeNull()
      expect(t.onPassRate).toBeNull()
      expect(t.headroom).toBeNull()
    }
    expect(report.recordsWithTaskEvidence).toBe(0)
  })

  it('分类 always-pass / always-fail / variable，并算 learnable 率与 headroom', () => {
    const report = auditBatteryHealth(
      [task('sat'), task('floor'), task('var')],
      [
        rec('r1', [
          { id: 'sat', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'floor', basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 },
          { id: 'var', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
        ]),
      ],
    )
    const by = (id: string) => report.tasks.find((t) => t.id === id)!
    expect(by('sat')).toMatchObject({
      status: 'always-pass',
      offPassRate: 1,
      onPassRate: 1,
      headroom: false,
      zeroWithoutIteration: false,
    })
    expect(by('floor')).toMatchObject({
      status: 'always-fail',
      offPassRate: 0,
      onPassRate: 0,
      headroom: true,
    })
    expect(by('var')).toMatchObject({
      status: 'variable',
      offPassRate: 0.5,
      onPassRate: 1,
      headroom: true,
    })
    expect(report.counts).toMatchObject({
      alwaysPass: 1,
      alwaysFail: 1,
      variable: 1,
      unobserved: 0,
      measured: 3,
    })
    expect(report.counts.learnableRate).toBeCloseTo(1 / 3)
  })

  it('跨记录累计同一题的读数；派生 fixed/broken 事件', () => {
    const report = auditBatteryHealth(
      [task('t1')],
      [
        rec('r1', [{ id: 't1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }]),
        rec('r2', [{ id: 't1', basePass: 1, baseSeen: 2, postPass: 0, postSeen: 2 }]),
      ],
    )
    const t = report.tasks[0]!
    expect(t.baseSeen).toBe(4)
    expect(t.basePass).toBe(1)
    expect(t.postSeen).toBe(4)
    expect(t.postPass).toBe(2)
    expect(t.observedRecords).toBe(2)
    expect(t.fixedEvents).toBe(1)
    expect(t.brokenEvents).toBe(1)
    expect(t.status).toBe('variable')
  })

  it('旧记录只有 fixed/broken 事件、无 taskEvidence ⇒ partial（不是 0 通过率）', () => {
    const report = auditBatteryHealth(
      [task('t1')],
      [rec('old', undefined, { fixedTasks: ['t1'], brokenTasks: [] })],
    )
    const t = report.tasks[0]!
    expect(t.status).toBe('partial')
    expect(t.offPassRate).toBeNull()
    expect(t.onPassRate).toBeNull()
    expect(t.observedRecords).toBe(1)
    expect(t.fixedEvents).toBe(1)
    expect(t.zeroWithoutIteration).toBe(false)
    expect(report.counts.learnableRate).toBeNull()
  })

  it('每 skill 汇总与 learnable 率；跨 skill 分组', () => {
    const report = auditBatteryHealth(
      [
        task('a1', { skill: 'alpha' }),
        task('a2', { skill: 'alpha' }),
        task('b1', { skill: 'beta' }),
      ],
      [
        rec('r1', [
          { id: 'a1', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'a2', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 },
        ]),
      ],
    )
    const alpha = report.skills.find((s) => s.skill === 'alpha')!
    const beta = report.skills.find((s) => s.skill === 'beta')!
    expect(alpha).toMatchObject({ total: 2, variable: 1, alwaysPass: 1, measured: 2 })
    expect(alpha.learnableRate).toBe(0.5)
    expect(beta).toMatchObject({ total: 1, unobserved: 1, measured: 0, learnableRate: null })
  })

  it('检测重复 id、重复 prompt 与台账孤儿任务 id', () => {
    const report = auditBatteryHealth(
      [
        task('dup', { prompt: 'Same Prompt' }),
        task('dup', { prompt: 'Same Prompt' }),
        task('other', { prompt: 'same   prompt' }),
      ],
      [rec('r1', [{ id: 'ghost', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 }])],
    )
    expect(report.duplicateTaskIds).toEqual(['dup'])
    expect(report.duplicatePromptGroups).toEqual([['dup', 'dup', 'other']])
    expect(report.orphanTaskIds).toEqual(['ghost'])
  })
})

describe('renderBatteryHealthReport', () => {
  it('空电池明说未测得', () => {
    const text = renderBatteryHealthReport(auditBatteryHealth([], []))
    expect(text).toContain('### 电池健康审计（只读 · RSI-Exam / EnvOpt）')
    expect(text).toContain('电池为空（未测得）')
  })

  it('渲染统计、逐题表、零观察/恒败告警、按 skill、重复与记录覆盖', () => {
    const report = auditBatteryHealth(
      [task('sat'), task('floor'), task('var'), task('never')],
      [
        rec('r1', [
          { id: 'sat', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'floor', basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 },
          { id: 'var', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
        ]),
      ],
    )
    const text = renderBatteryHealthReport(report)
    expect(text).toContain('电池: 4 题 · 饱和 1 · 恒败 1 · 可变 1 · 无逐题读数 0 · 零观察迭代 1')
    expect(text).toContain('记录覆盖: 带逐题读数 1/1 条')
    expect(text).toContain(
      '| sat | safe-coding | test-driven | 2/2 = 100% | 2/2 = 100% | 饱和(always-pass)',
    )
    expect(text).toContain('⚠️ 零观察迭代')
    expect(text).toContain('never')
    expect(text).toContain('恒败题（可能任务/判题问题，不是 model-bound 结论）: floor')
    expect(text).toContain('按 skill:')
    expect(text).toContain('learnable 率 33%')
    expect(text).toContain('重复任务: 无')
  })
})
