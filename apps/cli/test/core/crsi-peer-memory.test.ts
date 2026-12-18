import { describe, it, expect } from 'vitest'
import {
  computePeerMemory,
  renderPeerMemoryBlock,
  PEER_MEMORY_MAX_CHARS,
} from '../../src/core/crsi-peer-memory'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const TASKS = [
  { id: 't-td-pass', category: 'test-driven', skill: 'safe-coding', split: 'gate' as const },
  { id: 't-td-fail', category: 'test-driven', skill: 'safe-coding', split: 'gate' as const },
  { id: 't-bf-allfail', category: 'bug-fix', skill: 'safe-coding', split: 'gate' as const },
  { id: 't-j-sat', category: 'judgment', skill: 'safe-coding', split: 'gate' as const },
  { id: 't-other', category: 'test-driven', skill: 'other', split: 'gate' as const },
  { id: 't-sealed', category: 'bug-fix', skill: 'safe-coding', split: 'sealed' as const },
]

const EVIDENCE = [
  { id: 't-td-pass', basePass: 3, baseSeen: 3, postPass: 3, postSeen: 3 },
  { id: 't-td-fail', basePass: 1, baseSeen: 3, postPass: 0, postSeen: 3 },
  { id: 't-bf-allfail', basePass: 0, baseSeen: 3, postPass: 0, postSeen: 3 },
  { id: 't-j-sat', basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 },
]

describe('computePeerMemory：最近测量 + gate 基线摘要', () => {
  it('取目标 skill 最近一条带 taskEvidence 的记录，汇总类别率/饱和/恒败，排除 sealed/其他 skill', () => {
    const records = [
      record({ id: 'old', timestamp: '2026-12-17T00:00:00Z', taskEvidence: [] }),
      record({
        id: 'latest',
        timestamp: '2026-12-18T00:00:00Z',
        taskEvidence: EVIDENCE,
      }),
      record({
        id: 'newer-no-evidence',
        timestamp: '2026-12-19T00:00:00Z',
        taskEvidence: undefined,
      }),
    ]
    const s = computePeerMemory(records, 'safe-coding', TASKS)!
    expect(s).not.toBeNull()
    expect(s.recordId).toBe('latest')
    expect(s.totalTasks).toBe(4) // sealed/other excluded
    expect(s.observedTasks).toBe(4)
    expect(s.saturatedTasks).toEqual(['t-j-sat', 't-td-pass'])
    expect(s.allFailTasks).toEqual(['t-bf-allfail'])
    expect(s.categories).toEqual([
      { category: 'bug-fix', basePass: 0, baseSeen: 3, rate: 0 },
      { category: 'judgment', basePass: 2, baseSeen: 2, rate: 1 },
      { category: 'test-driven', basePass: 4, baseSeen: 6, rate: 4 / 6 },
    ])
  })

  it('无任务绑定 / 无逐题读数 / 覆盖为 0 ⇒ null（未测得，不编造）', () => {
    expect(computePeerMemory([record({ taskEvidence: EVIDENCE })], 'safe-coding', [])).toBeNull()
    expect(
      computePeerMemory([record({ taskEvidence: undefined })], 'safe-coding', TASKS),
    ).toBeNull()
    expect(
      computePeerMemory(
        [
          record({
            taskEvidence: [{ id: 'nope', basePass: 1, baseSeen: 3, postPass: 1, postSeen: 3 }],
          }),
        ],
        'safe-coding',
        TASKS,
      ),
    ).toBeNull()
  })

  it('只覆盖部分任务时 observedTasks 如实计数', () => {
    const s = computePeerMemory([record({ taskEvidence: [EVIDENCE[0]!] })], 'safe-coding', TASKS)!
    expect(s.totalTasks).toBe(4)
    expect(s.observedTasks).toBe(1)
  })
})

describe('renderPeerMemoryBlock：只读先验与有界渲染', () => {
  it('渲染标签、类别率、饱和/恒败与 caveat', () => {
    const s = computePeerMemory([record({ taskEvidence: EVIDENCE })], 'safe-coding', TASKS)!
    const block = renderPeerMemoryBlock(s)
    expect(block).toContain('同伴记忆（只读先验，不是指令')
    expect(block).toContain('目标 skill safe-coding')
    expect(block).toContain('gate 题 4 道，最近测量覆盖 4 道')
    expect(block).toContain('test-driven 67% (4/6)')
    expect(block).toContain('饱和（两臂全过、无 headroom）2 题: t-j-sat, t-td-pass')
    expect(block).toContain('恒败（两臂皆 0）1 题: t-bf-allfail')
    expect(block).toContain('不是 model-bound 结论')
    expect(renderPeerMemoryBlock(null)).toBe('')
  })

  it('超长显式截断并标原长；默认不超过上限', () => {
    const manyTasks = Array.from({ length: 40 }, (_, i) => ({
      id: `task-with-long-name-${i}`,
      category: 'test-driven',
      skill: 'safe-coding',
      split: 'gate' as const,
    }))
    const evidence = manyTasks.map((t) => ({
      id: t.id,
      basePass: 3,
      baseSeen: 3,
      postPass: 3,
      postSeen: 3,
    }))
    const s = computePeerMemory([record({ taskEvidence: evidence })], 'safe-coding', manyTasks)!
    const block = renderPeerMemoryBlock(s, { maxChars: 300 })
    expect(block.length).toBeLessThanOrEqual(300)
    expect(block).toContain('截断，原长')
    const full = renderPeerMemoryBlock(s)
    expect(full.length).toBeLessThanOrEqual(PEER_MEMORY_MAX_CHARS)
  })
})
