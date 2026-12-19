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

describe('auditBatteryHealth —— 分类与字段细节', () => {
  it('重复 id 只取首条任务信息，但每条重复任务行都出现在结果中', () => {
    const report = auditBatteryHealth(
      [task('dup', { category: 'first' }), task('dup', { category: 'second' })],
      [],
    )
    expect(report.tasks).toHaveLength(2)
    expect(report.tasks[0]!.category).toBe('first')
    expect(report.tasks[0]!.status).toBe('unobserved')
    expect(report.duplicateTaskIds).toEqual(['dup'])
    expect(report.counts.total).toBe(2)
  })

  it('split 缺省为 gate，skill 缺省在汇总里记 (none)', () => {
    const report = auditBatteryHealth(
      [task('a', { split: undefined, skill: undefined })],
      [rec('r', [{ id: 'a', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 }])],
    )
    expect(report.tasks[0]!.pool).toBe('gate')
    expect('skill' in report.tasks[0]!).toBe(false)
    expect(report.skills.map((s) => s.skill)).toEqual(['(none)'])
    expect(report.skills[0]).toMatchObject({ total: 1, variable: 1, measured: 1, learnableRate: 1 })
  })

  it('partial：只有一侧读数；always-pass/fail 要求两侧齐且全过/全败', () => {
    const report = auditBatteryHealth(
      [task('only-base'), task('only-post'), task('mixed-fail'), task('sat'), task('fail')],
      [
        rec('r', [
          { id: 'only-base', basePass: 1, baseSeen: 2, postPass: 0, postSeen: 0 },
          { id: 'only-post', basePass: 0, baseSeen: 0, postPass: 2, postSeen: 2 },
          { id: 'mixed-fail', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          { id: 'sat', basePass: 3, baseSeen: 3, postPass: 1, postSeen: 1 },
          { id: 'fail', basePass: 0, baseSeen: 3, postPass: 0, postSeen: 1 },
        ]),
      ],
    )
    const by = (id: string) => report.tasks.find((t) => t.id === id)!
    expect(by('only-base')).toMatchObject({ status: 'partial', offPassRate: 0.5, onPassRate: null })
    expect(by('only-post')).toMatchObject({ status: 'partial', offPassRate: null, onPassRate: 1 })
    expect(by('mixed-fail').status).toBe('variable')
    expect(by('sat').status).toBe('always-pass')
    expect(by('fail')).toMatchObject({ status: 'always-fail', offPassRate: 0, onPassRate: 0 })
    expect(report.counts).toMatchObject({
      partial: 2,
      variable: 1,
      alwaysPass: 1,
      alwaysFail: 1,
      measured: 3,
    })
  })

  it('fixed/broken 派生要求两侧都有读数，且 base/post 边界严格', () => {
    const report = auditBatteryHealth(
      [task('t1'), task('t2'), task('t3')],
      [
        rec('r', [
          // 修复：base 0 -> post 2
          { id: 't1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
          // 弄坏：base 2 -> post 0
          { id: 't2', basePass: 2, baseSeen: 2, postPass: 0, postSeen: 2 },
          // 只有单侧 seen：既不 fixed 也不 broken
          { id: 't3', basePass: 0, baseSeen: 0, postPass: 2, postSeen: 2 },
        ]),
      ],
    )
    const by = (id: string) => report.tasks.find((t) => t.id === id)!
    expect(by('t1')).toMatchObject({ fixedEvents: 1, brokenEvents: 0 })
    expect(by('t2')).toMatchObject({ fixedEvents: 0, brokenEvents: 1 })
    expect(by('t3')).toMatchObject({ fixedEvents: 0, brokenEvents: 0 })
  })

  it('fixedTasks 显式给出时覆盖派生（空数组即关闭自动派生）', () => {
    const report = auditBatteryHealth(
      [task('t1'), task('t2')],
      [
        rec(
          'r',
          [
            { id: 't1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 },
            { id: 't2', basePass: 2, baseSeen: 2, postPass: 0, postSeen: 2 },
          ],
          { fixedTasks: [], brokenTasks: [] },
        ),
      ],
    )
    expect(report.tasks[0]).toMatchObject({ fixedEvents: 0, brokenEvents: 0 })
    expect(report.tasks[1]).toMatchObject({ fixedEvents: 0, brokenEvents: 0 })

    const explicit = auditBatteryHealth(
      [task('t1')],
      [rec('r', undefined, { fixedTasks: ['t1'], brokenTasks: ['t1'] })],
    )
    expect(explicit.tasks[0]).toMatchObject({
      fixedEvents: 1,
      brokenEvents: 1,
      observedRecords: 1,
      status: 'partial',
    })
  })

  it('同一记录里 evidence 与 fixed/broken 同时提到同题只算一次观察', () => {
    const report = auditBatteryHealth(
      [task('t1')],
      [
        rec('r', [{ id: 't1', basePass: 0, baseSeen: 2, postPass: 2, postSeen: 2 }], {
          fixedTasks: ['t1'],
        }),
      ],
    )
    expect(report.tasks[0]!.observedRecords).toBe(1)
    expect(report.tasks[0]!.fixedEvents).toBe(1)
  })

  it('孤儿 id 来自 evidence / fixed / broken，排序输出；带空 taskEvidence 也计覆盖记录', () => {
    const report = auditBatteryHealth(
      [task('t1')],
      [
        rec('r1', [{ id: 'z', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 }]),
        rec('r2', undefined, { fixedTasks: ['a'], brokenTasks: ['m'] }),
        rec('r3', []),
        rec('r4', undefined),
      ],
    )
    expect(report.orphanTaskIds).toEqual(['a', 'm', 'z'])
    expect(report.recordsWithTaskEvidence).toBe(2)
    expect(report.recordsTotal).toBe(4)
  })

  it('重复 prompt 按 skill + 规范化 prompt 分组（大小写/空白归一），缺 prompt 不参与', () => {
    const report = auditBatteryHealth(
      [
        task('b', { skill: 's1', prompt: 'Same   Prompt' }),
        task('a', { skill: 's1', prompt: ' same prompt ' }),
        task('c', { skill: 's2', prompt: 'same prompt' }),
        task('d', { prompt: undefined }),
        task('e', { prompt: undefined }),
      ],
      [],
    )
    expect(report.duplicatePromptGroups).toEqual([['a', 'b']])
  })

  it('skill 排序按 localeCompare，包含 (none)；skill learnable 率在只测到饱和题时为 0', () => {
    const report = auditBatteryHealth(
      [
        task('a', { skill: 'zeta' }),
        task('b', { skill: 'alpha' }),
        task('c', { skill: undefined }),
        task('d', { skill: 'alpha' }),
      ],
      [
        rec('r', [
          { id: 'a', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 'b', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 'c', basePass: 1, baseSeen: 1, postPass: 0, postSeen: 1 },
        ]),
      ],
    )
    expect(report.skills.map((s) => s.skill)).toEqual(['(none)', 'alpha', 'zeta'])
    const alpha = report.skills.find((s) => s.skill === 'alpha')!
    expect(alpha).toMatchObject({
      total: 2,
      alwaysPass: 1,
      unobserved: 1,
      measured: 1,
      learnableRate: 0,
    })
    const none = report.skills.find((s) => s.skill === '(none)')!
    expect(none.learnableRate).toBe(1)
  })
})

describe('renderBatteryHealthReport —— 分支与格式', () => {
  it('partial/unobserved 行的通过率显示未测，skill 缺省显示 —', () => {
    const report = auditBatteryHealth(
      [task('p', { skill: undefined }), task('u', { skill: undefined })],
      [rec('r', undefined, { fixedTasks: ['p'] })],
    )
    const text = renderBatteryHealthReport(report)
    expect(text).toContain(
      '| p | — | test-driven | 未测 | 未测 | 逐题读数缺失(partial) | 1/0 | 1 |',
    )
    expect(text).toContain('| u | — | test-driven | 未测 | 未测 | ⚠️ 零观察迭代 | 0/0 | 0 |')
  })

  it('零观察与恒败告警列出全部符合条件的题，用顿号分隔', () => {
    const report = auditBatteryHealth(
      [task('u1'), task('u2'), task('f1'), task('f2'), task('v')],
      [
        rec('r', [
          { id: 'f1', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
          { id: 'f2', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
          { id: 'v', basePass: 1, baseSeen: 2, postPass: 2, postSeen: 2 },
        ]),
      ],
    )
    const text = renderBatteryHealthReport(report)
    expect(text).toContain('待人工检查；不是恒败判定）: u1、u2')
    expect(text).toContain('恒败题（可能任务/判题问题，不是 model-bound 结论）: f1、f2')
  })

  it('无零观察/无恒败时不出现对应告警；重复与孤儿行按有无输出', () => {
    const clean = renderBatteryHealthReport(
      auditBatteryHealth(
        [task('v')],
        [rec('r', [{ id: 'v', basePass: 0, baseSeen: 1, postPass: 1, postSeen: 1 }])],
      ),
    )
    expect(clean).not.toContain('⚠️ 零观察迭代（')
    expect(clean).not.toContain('恒败题（')
    expect(clean).toContain('重复任务: 无')
    expect(clean).not.toContain('台账中不在电池的题 id')

    const dirty = renderBatteryHealthReport(
      auditBatteryHealth(
        [task('dup', { prompt: 'x' }), task('dup', { prompt: 'x' })],
        [rec('r', undefined, { brokenTasks: ['ghost'] })],
      ),
    )
    expect(dirty).toContain('重复任务: 重复 id: dup；重复 prompt: dup / dup')
    expect(dirty).toContain('台账中不在电池的题 id: ghost')
  })

  it('按 skill 行含各状态计数与 learnable 率（null 显示未测得），汇总率 2 位以下取整', () => {
    const report = auditBatteryHealth(
      [task('a', { skill: 's1' }), task('b', { skill: 's1' }), task('c', { skill: 's2' })],
      [
        rec('r', [
          { id: 'a', basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 },
          { id: 'b', basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 },
        ]),
      ],
    )
    const text = renderBatteryHealthReport(report)
    expect(text).toContain(
      '- s1: 2 题 · 饱和 1 · 恒败 1 · 可变 0 · 无逐题读数 0 · 零观察 0 · learnable 率 0%（已测 2）',
    )
    expect(text).toContain(
      '- s2: 1 题 · 饱和 0 · 恒败 0 · 可变 0 · 无逐题读数 0 · 零观察 1 · learnable 率 未测得（已测 0）',
    )
    expect(text).toContain('learnable 率 0%（分母=已测 2 题')
  })

  it('记录覆盖行报带逐题读数 / 总数', () => {
    const text = renderBatteryHealthReport(
      auditBatteryHealth([task('a')], [rec('r', []), rec('r2', undefined)]),
    )
    expect(text).toContain('记录覆盖: 带逐题读数 1/2 条')
  })
})
