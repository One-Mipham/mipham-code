import { describe, it, expect } from 'vitest'
import {
  CASCADE_SCREEN_MAX_TASKS,
  CASCADE_SCREEN_SEED,
  cascadeReasonLabel,
  classifyScreen,
  createCascadeSkipRecord,
  formatCascadeSkipLine,
  outcomeOfScreenedResult,
  renderCascadeReport,
  screenOutcomeKind,
  selectScreenTasks,
  summarizeCascade,
  type CascadeScreenReason,
  type CascadeScreenResult,
  type CascadeSkipRecord,
  type CascadeTaskOutcome,
} from '../../src/core/crsi-cascade'
import type { PerformanceTask } from '../../src/core/task-performance'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const task = (id: string, skill: string, split?: 'gate' | 'sealed' | 'ood'): PerformanceTask =>
  ({ id, description: 'd', skill, ...(split ? { split } : {}) }) as unknown as PerformanceTask

describe('selectScreenTasks / outcome / classify 细项', () => {
  it('split 缺省视作 gate；按原顺序取前 2 题；仅匹配 skill', () => {
    const tasks = [
      task('a', 's', 'sealed'),
      task('b', 's'),
      task('c', 'other', 'gate'),
      task('d', 's', 'gate'),
      task('e', 's', 'ood'),
      task('f', 's', 'gate'),
    ]
    const picked = selectScreenTasks(tasks, 's')
    expect(picked.map((t) => t.id)).toEqual(['b', 'd'])
    expect(picked).toHaveLength(CASCADE_SCREEN_MAX_TASKS)
    expect(selectScreenTasks([], 's')).toEqual([])
  })

  it('outcome 优先级：passed > uncertain > truncated > no-output > wrong', () => {
    const all = {
      id: 'x',
      description: '',
      passed: true,
      uncertain: true,
      truncated: true,
      noOutput: true,
    }
    expect(outcomeOfScreenedResult(all)).toBe('passed')
    expect(
      outcomeOfScreenedResult({
        id: 'x',
        description: '',
        passed: false,
        uncertain: true,
        truncated: true,
        noOutput: true,
      }),
    ).toBe('uncertain')
    expect(
      outcomeOfScreenedResult({
        id: 'x',
        description: '',
        passed: false,
        truncated: true,
        noOutput: true,
      }),
    ).toBe('truncated')
    expect(
      outcomeOfScreenedResult({ id: 'x', description: '', passed: false, noOutput: true }),
    ).toBe('no-output')
  })

  it('classifyScreen：空 / 混合失效 / 各类全同 / 至少一题可判分即通过', () => {
    expect(classifyScreen([])).toEqual({ passed: false, reason: 'no-tasks' })
    expect(classifyScreen(['no-output', 'truncated'])).toEqual({
      passed: false,
      reason: 'all-unusable',
    })
    expect(classifyScreen(['uncertain', 'truncated'])).toEqual({
      passed: false,
      reason: 'all-unusable',
    })
    expect(classifyScreen(['no-output', 'wrong'])).toEqual({ passed: true })
    expect(classifyScreen(['truncated', 'passed'])).toEqual({ passed: true })
    expect(classifyScreen(['truncated', 'truncated'])).toEqual({
      passed: false,
      reason: 'all-truncated',
    })
    expect(classifyScreen(['no-output', 'no-output'])).toEqual({
      passed: false,
      reason: 'all-no-output',
    })
    expect(classifyScreen(['uncertain'])).toEqual({ passed: false, reason: 'all-uncertain' })
  })
})

describe('skip 台账辅助函数细项', () => {
  const screen = (over: Partial<CascadeScreenResult> = {}): CascadeScreenResult => ({
    skillName: 'safe-coding',
    seed: CASCADE_SCREEN_SEED,
    taskIds: ['t1', 't2'],
    passed: false,
    reason: 'all-no-output',
    taskOutcomes: [
      { id: 't1', outcome: 'no-output' },
      { id: 't2', outcome: 'no-output' },
    ],
    durationMs: 12,
    ...over,
  })

  it('screenOutcomeKind：仅 all-uncertain 与 no-tasks 为 unmeasured', () => {
    const reasons: CascadeScreenReason[] = [
      'all-no-output',
      'all-truncated',
      'all-uncertain',
      'all-unusable',
      'no-tasks',
    ]
    expect(reasons.map(screenOutcomeKind)).toEqual([
      'failed',
      'failed',
      'unmeasured',
      'failed',
      'unmeasured',
    ])
  })

  it('cascadeReasonLabel 五个闭集文案', () => {
    expect(cascadeReasonLabel('all-no-output')).toBe('全部预筛题无可用输出')
    expect(cascadeReasonLabel('all-truncated')).toBe('全部预筛题被截断')
    expect(cascadeReasonLabel('all-uncertain')).toBe('全部预筛题未测得（仪器/上游故障）')
    expect(cascadeReasonLabel('all-unusable')).toBe('全部预筛题无可判分结果（混合失效）')
    expect(cascadeReasonLabel('no-tasks')).toBe('无可用预筛题')
  })

  it('createCascadeSkipRecord：通过或无 reason 返回 null；拷副本、保 0 token、可选字段与默认值', () => {
    expect(createCascadeSkipRecord({ screen: screen({ passed: true }), filePath: 'f' })).toBeNull()
    expect(
      createCascadeSkipRecord({
        screen: screen({ passed: false, reason: undefined }),
        filePath: 'f',
      }),
    ).toBeNull()

    const src = screen({ tokensUsed: 0 })
    const rec = createCascadeSkipRecord({ screen: src, filePath: 'f.md' })!
    expect(rec.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(Number.isFinite(Date.parse(rec.timestamp))).toBe(true)
    expect(rec).toMatchObject({
      skillName: 'safe-coding',
      filePath: 'f.md',
      reason: 'all-no-output',
      outcome: 'failed',
      screenSeed: CASCADE_SCREEN_SEED,
      screenTaskIds: ['t1', 't2'],
      skipped: true,
      tokensUsed: 0,
      durationMs: 12,
    })
    expect('description' in rec).toBe(false)
    expect('origin' in rec).toBe(false)
    src.taskIds.push('mutated')
    src.taskOutcomes[0]!.outcome = 'passed'
    expect(rec.screenTaskIds).toEqual(['t1', 't2'])
    expect(rec.taskOutcomes[0]!.outcome).toBe('no-output')

    const custom = createCascadeSkipRecord({
      screen: screen({ reason: 'all-uncertain', tokensUsed: undefined }),
      filePath: 'f.md',
      description: 'desc',
      origin: 'prose',
      now: '2026-01-01T00:00:00Z',
      id: 'fixed',
    })!
    expect(custom).toMatchObject({
      id: 'fixed',
      timestamp: '2026-01-01T00:00:00Z',
      description: 'desc',
      origin: 'prose',
      outcome: 'unmeasured',
    })
    expect('tokensUsed' in custom).toBe(false)
  })

  it('formatCascadeSkipLine：通过/无 reason 返回 null；token 0 仍打印；五原因文案', () => {
    expect(formatCascadeSkipLine(screen({ passed: true }))).toBeNull()
    expect(formatCascadeSkipLine(screen({ passed: false, reason: undefined }))).toBeNull()
    expect(formatCascadeSkipLine(screen({ tokensUsed: 0 }))).toBe(
      '⏭️ 评估级联：预筛未通过（全部预筛题无可用输出；seed 0 × 2 题: t1, t2 · 预筛 token 0）——跳过全量测量（无 verdict；不进闸）。',
    )
    expect(
      formatCascadeSkipLine(screen({ reason: 'no-tasks', taskIds: [], taskOutcomes: [] })),
    ).toBe(
      '⏭️ 评估级联：预筛未通过（无可用预筛题；seed 0 × 0 题: ）——跳过全量测量（无 verdict；不进闸）。',
    )
  })
})

describe('summarizeCascade / renderCascadeReport 细项', () => {
  const skip = (over: Partial<CascadeSkipRecord> = {}): CascadeSkipRecord => ({
    id: 's1',
    timestamp: '2026-01-01T00:00:00Z',
    skillName: 's',
    filePath: 'f.md',
    reason: 'all-no-output',
    outcome: 'failed',
    screenSeed: 0,
    screenTaskIds: ['t'],
    taskOutcomes: [],
    skipped: true,
    durationMs: 1,
    ...over,
  })

  it('记录侧：screenTaskIds 与 screenSeed 皆缺才不算经预筛；screenTokens 0 记为 reported', () => {
    const records = [
      { id: 'none' },
      { id: 'seed-only', screenSeed: 0 },
      { id: 'ids-only', screenTaskIds: [] },
      { id: 'tok0', screenTaskIds: ['t'], screenTokens: 0 },
      { id: 'tok', screenSeed: 0, screenTokens: 7 },
    ] as unknown as ImprovementRecord[]
    const s = summarizeCascade(records, [])
    expect(s.recordsTotal).toBe(5)
    expect(s.recordsWithScreen).toBe(4)
    expect(s.recordsWithoutScreen).toBe(1)
    expect(s.screenTokens).toEqual({ known: 7, reported: 2, unreported: 2 })
  })

  it('跳过侧：按 outcome 计数、tokensUsed 0 计入 reported；未知 reason 也计入', () => {
    const skips = [
      skip({ id: 'a', outcome: 'failed', tokensUsed: 0 }),
      skip({ id: 'b', outcome: 'unmeasured', tokensUsed: 5 }),
      skip({ id: 'c', outcome: 'failed', reason: 'all-truncated' }),
      skip({ id: 'd', outcome: 'unmeasured', reason: 'no-tasks' }),
      skip({ id: 'e', reason: 'weird' as never }),
    ]
    const s = summarizeCascade([], skips)
    expect(s.skippedTotal).toBe(5)
    expect(s.skippedFailed).toBe(3)
    expect(s.skippedUnmeasured).toBe(2)
    expect(s.reasons).toEqual({
      'all-no-output': 2,
      'all-truncated': 1,
      'all-uncertain': 0,
      'all-unusable': 0,
      'no-tasks': 1,
      weird: 1,
    })
    expect(s.skipTokens).toEqual({ known: 5, reported: 2, unreported: 3 })
  })

  it('render：fmtTokenTally 三分支（未测 / 0 条报 usage 未报 / 已报含未报后缀）与原因顺序', () => {
    const empty = renderCascadeReport([], [])
    expect(empty).toContain('预筛跳过全量: 0 次（failed 0 · unmeasured 0）\n')
    expect(empty).toContain('预筛 token: 记录侧 未测；跳过台账侧 未测')

    const onlyUnreported = renderCascadeReport(
      [{ id: 'r', screenSeed: 0 }] as unknown as ImprovementRecord[],
      [skip({ tokensUsed: undefined })],
    )
    expect(onlyUnreported).toContain('记录侧 未测得（0 条报 usage，1 条未报）')
    expect(onlyUnreported).toContain('跳过台账侧 未测得（0 条报 usage，1 条未报）')

    const mixed = renderCascadeReport(
      [
        { id: 'r1', screenSeed: 0, screenTokens: 3 },
        { id: 'r2', screenSeed: 0 },
      ] as unknown as ImprovementRecord[],
      [
        skip({ id: 'a', outcome: 'failed', reason: 'all-no-output', tokensUsed: 4 }),
        skip({ id: 'b', outcome: 'unmeasured', reason: 'all-uncertain', tokensUsed: 6 }),
        skip({ id: 'c', outcome: 'failed', reason: 'no-tasks' }),
      ],
    )
    expect(mixed).toContain('记录侧 3（1 条报 usage · 1 条未报 usage）')
    expect(mixed).toContain('跳过台账侧 10（2 条报 usage · 1 条未报 usage）')
    expect(mixed).toContain(
      '预筛跳过全量: 3 次（failed 2 · unmeasured 1）；原因: all-no-output 1 · all-uncertain 1 · no-tasks 1',
    )
    expect(mixed).toContain('全量测量: 2 条（经预筛 2 · 未走级联/旧记录 0）')
  })

  it('render 无原因时不带「；原因:」段；报 usage 无未报时不带未报后缀', () => {
    const text = renderCascadeReport(
      [{ id: 'r', screenSeed: 0, screenTokens: 2 }] as unknown as ImprovementRecord[],
      [skip({ tokensUsed: 1 })],
    )
    expect(text).toContain('记录侧 2（1 条报 usage）')
    expect(text).toContain('跳过台账侧 1（1 条报 usage）')
    const noSkips = renderCascadeReport(
      [{ id: 'r', screenSeed: 0, screenTokens: 2 }] as unknown as ImprovementRecord[],
      [],
    )
    expect(noSkips).not.toContain('原因:')
  })
})

describe('classifyScreen 穷举类型组合', () => {
  it('所有两题组合中任含 passed/wrong 即通过，否则按全同拆原因', () => {
    const outcomes: CascadeTaskOutcome[] = [
      'passed',
      'wrong',
      'truncated',
      'uncertain',
      'no-output',
    ]
    for (const a of outcomes) {
      for (const b of outcomes) {
        const r = classifyScreen([a, b])
        if (a === 'passed' || a === 'wrong' || b === 'passed' || b === 'wrong') {
          expect(r.passed).toBe(true)
        } else if (a === b) {
          expect(r.passed).toBe(false)
          expect(r.reason).toBe(
            a === 'truncated'
              ? 'all-truncated'
              : a === 'uncertain'
                ? 'all-uncertain'
                : 'all-no-output',
          )
        } else {
          expect(r).toEqual({ passed: false, reason: 'all-unusable' })
        }
      }
    }
  })
})
