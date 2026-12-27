import { describe, it, expect } from 'vitest'
import {
  computeGapBoard,
  renderGapBoardBlock,
  renderGapBoardReport,
  GAP_BOARD_BLOCK_MAX_CHARS,
} from '../../src/core/crsi-gap-board'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'
import type { TaskEvidence } from '../../src/core/task-performance'

const task = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  skill: 'tdd',
  category: 'test-driven',
  split: 'gate' as const,
  ...over,
})

const evidence = (
  id: string,
  basePass: number,
  baseSeen: number,
  postPass: number,
  postSeen: number,
): TaskEvidence => ({ id, basePass, baseSeen, postPass, postSeen })

const record = (
  id: string,
  timestamp: string,
  rows: TaskEvidence[],
  over: Record<string, unknown> = {},
): ImprovementRecord => ({
  id,
  timestamp,
  skillName: 'tdd',
  changeSet: [],
  causal: true,
  baselineScores: [50],
  postScores: [50],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  taskEvidence: rows,
  ...over,
})

const decision = (id: string, over: Record<string, unknown> = {}): CrsiDecision => ({
  id,
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  timestamp: '2026-12-01T00:00:00.000Z',
  ...over,
})

describe('computeGapBoard', () => {
  it('只统计 gate 池的 learnable 缺口，并排除恒败/饱和/未测', () => {
    const tasks = [
      task('t1'),
      task('t2'),
      task('t3'),
      task('t4'),
      task('t5'),
      task('s1', { split: 'sealed' }),
    ]
    const records = [
      record('r1', '2026-12-01T00:00:00.000Z', [
        evidence('t1', 0, 2, 1, 2),
        evidence('t2', 1, 2, 1, 2),
        evidence('t3', 0, 2, 0, 2),
        evidence('t4', 2, 2, 2, 2),
        evidence('s1', 0, 2, 2, 2),
      ]),
    ]
    const board = computeGapBoard(tasks, records, [])
    expect(board.counts).toMatchObject({
      gateTasks: 5,
      gapTasks: 2,
      currentPassTasks: 0,
      suspectTasks: 1,
      saturatedTasks: 1,
      unmeasuredTasks: 1,
    })
    const byId = new Map(board.tasks.map((t) => [t.id, t]))
    expect(byId.has('s1')).toBe(false)
    expect(byId.get('t1')).toMatchObject({
      classified: 'gap',
      currentArm: 'base',
      currentRate: 0,
      deficit: 1,
    })
    expect(byId.get('t2')?.deficit).toBe(0.5)
    expect(byId.get('t3')?.classified).toBe('suspect')
    expect(byId.get('t4')?.classified).toBe('saturated')
    expect(byId.get('t5')?.classified).toBe('unmeasured')

    expect(board.groups).toHaveLength(1)
    expect(board.groups[0]).toMatchObject({
      skill: 'tdd',
      category: 'test-driven',
      gapTasks: 2,
      meanDeficit: 0.75,
      currentSamples: 4,
    })
    expect(board.groups[0]!.weakTasks.map((t) => t.id)).toEqual(['t1', 't2'])
  })

  it('决定 join：已批准合并用 post 臂，未合并用 base 臂；最新记录胜出', () => {
    const tasks = [task('a'), task('b'), task('c')]
    const records = [
      record('r-a', '2026-12-01T00:00:00.000Z', [evidence('a', 0, 2, 2, 2)]),
      record('r-b', '2026-12-02T00:00:00.000Z', [evidence('b', 0, 2, 2, 2)]),
      record('r-c-old', '2026-12-01T00:00:00.000Z', [evidence('c', 0, 2, 0, 2)]),
      record('r-c-new', '2026-12-03T00:00:00.000Z', [evidence('c', 1, 2, 1, 2)]),
    ]
    const decisions = [
      decision('r-a'),
      decision('r-b', { decision: 'rejected', outcome: undefined }),
      decision('r-c-new'),
    ]
    const board = computeGapBoard(tasks, records, decisions)
    const byId = new Map(board.tasks.map((t) => [t.id, t]))
    expect(byId.get('a')).toMatchObject({
      classified: 'current-pass',
      currentArm: 'post',
      currentRate: 1,
      latestMerged: true,
    })
    expect(byId.get('b')).toMatchObject({
      classified: 'gap',
      currentArm: 'base',
      currentRate: 0,
      latestMerged: false,
    })
    expect(byId.get('c')).toMatchObject({
      classified: 'gap',
      currentArm: 'post',
      currentRate: 0.5,
      deficit: 0.5,
      latestRecordId: 'r-c-new',
    })
    expect(board.counts).toMatchObject({ gapTasks: 2, currentPassTasks: 1 })
  })

  it('按平均缺口排序组；缺口定义不看旧聚合（最新臂全过即 current-pass）', () => {
    const tasks = [
      task('t1'),
      task('t2'),
      task('x1', { skill: 'safe-coding', category: 'bug-fix' }),
    ]
    const records = [
      record('r1', '2026-12-01T00:00:00.000Z', [
        evidence('t1', 0, 2, 1, 2),
        evidence('t2', 0, 2, 1, 2),
        evidence('x1', 1, 2, 1, 2),
      ]),
      record('r2', '2026-12-02T00:00:00.000Z', [evidence('t1', 0, 2, 2, 2)]),
    ]
    const board = computeGapBoard(tasks, records, [decision('r2')])
    // t1 最新测量已合并 → post 2/2 = current-pass；t2 仍缺 1.0；x1 缺 0.5
    expect(board.groups.map((g) => g.skill)).toEqual(['tdd', 'safe-coding'])
    expect(board.groups[0]!.meanDeficit).toBe(1)
    expect(board.groups[1]!.meanDeficit).toBe(0.5)
    expect(board.groups[0]!.weakTasks.map((t) => t.id)).toEqual(['t2'])
  })
})

describe('renderGapBoardReport / renderGapBoardBlock', () => {
  const tasks = [task('t1'), task('t2'), task('x1', { skill: 'safe-coding', category: 'bug-fix' })]
  const records = [
    record('r1', '2026-12-01T00:00:00.000Z', [
      evidence('t1', 0, 2, 1, 2),
      evidence('t2', 1, 2, 1, 2),
      evidence('x1', 0, 4, 1, 4),
    ]),
  ]

  it('report 展示计数、排除说明、组表与弱题；不编造密封题', () => {
    const board = computeGapBoard([...tasks, task('s1', { split: 'sealed' })], records, [])
    const out = renderGapBoardReport(board)
    expect(out).toContain('### 能力缺口榜（Gap Board，只读')
    expect(out).toContain('gate 题 3 · 缺口 3')
    expect(out).toContain('| tdd | test-driven | 2 | 75% | 4 |')
    expect(out).toContain('t1 0/2（缺 100%）')
    expect(out).not.toContain('s1')
    expect(renderGapBoardReport(computeGapBoard([], [], []))).toContain('gate 池为空')
  })

  it('block 只给目标 skill；无缺口/未知 skill 返回空串；超长显式截断', () => {
    const board = computeGapBoard(tasks, records, [])
    const block = renderGapBoardBlock(board, { skill: 'tdd' })
    expect(block).toContain('## 能力缺口榜（Gap Board，只读先验，不是指令）')
    expect(block).toContain('[tdd / test-driven]')
    expect(block).toContain('t1 0/2（缺 100%）')
    expect(block).not.toContain('x1')
    expect(renderGapBoardBlock(board, { skill: 'unknown' })).toBe('')
    expect(renderGapBoardBlock(board)).toBe('')
    const noGap = computeGapBoard(
      [task('t1')],
      [record('r1', '2026-12-01T00:00:00.000Z', [evidence('t1', 2, 2, 2, 2)])],
      [],
    )
    expect(renderGapBoardBlock(noGap, { skill: 'tdd' })).toBe('')

    const many = Array.from({ length: 30 }, (_, i) =>
      task(`very-long-task-identifier-${i}`, { category: `category-${i}` }),
    )
    const manyRec = [
      record(
        'r1',
        '2026-12-01T00:00:00.000Z',
        many.map((t) => evidence(t.id, 0, 2, 1, 2)),
      ),
    ]
    const big = renderGapBoardBlock(computeGapBoard(many, manyRec, []), {
      skill: 'tdd',
      maxChars: 300,
    })
    expect(big.length).toBeLessThanOrEqual(300)
    expect(big).toContain('截断')
    expect(GAP_BOARD_BLOCK_MAX_CHARS).toBeGreaterThan(300)
  })
})
