import { describe, it, expect } from 'vitest'
import {
  PEER_MEMORY_MAX_CHARS,
  computePeerMemory,
  renderPeerMemoryBlock,
  type PeerMemorySummary,
  type PeerMemoryTask,
} from '../../src/core/crsi-peer-memory'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T00:00:00Z',
  skillName: 'safe-coding',
  changeSet: [],
  causal: true,
  baselineScores: [],
  postScores: [],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const ev = (
  id: string,
  over: Partial<{ basePass: number; baseSeen: number; postPass: number; postSeen: number }> = {},
) => ({
  id,
  basePass: 0,
  baseSeen: 3,
  postPass: 0,
  postSeen: 3,
  ...over,
})

describe('computePeerMemory 细项', () => {
  it('split 缺省视作 gate；ood 与无 skill 任务排除', () => {
    const tasks: PeerMemoryTask[] = [
      { id: 'no-split', category: 'c', skill: 's' },
      { id: 'gate', category: 'c', skill: 's', split: 'gate' },
      { id: 'ood', category: 'c', skill: 's', split: 'ood' },
      { id: 'sealed', category: 'c', skill: 's', split: 'sealed' },
      { id: 'other-skill', category: 'c', skill: 'x', split: 'gate' },
    ]
    const s = computePeerMemory(
      [
        record({
          skillName: 's',
          taskEvidence: [ev('no-split'), ev('gate'), ev('ood'), ev('sealed')],
        }),
      ],
      's',
      tasks,
    )!
    expect(s.totalTasks).toBe(2)
    expect(s.observedTasks).toBe(2)
  })

  it('时间戳相同按 id 降序取最新；其他 skill 的记录与空/缺席 taskEvidence 被忽略', () => {
    const s = computePeerMemory(
      [
        record({
          id: 'a',
          timestamp: '2026-12-18T00:00:00Z',
          taskEvidence: [ev('t', { basePass: 1 })],
        }),
        record({
          id: 'z',
          timestamp: '2026-12-18T00:00:00Z',
          taskEvidence: [ev('t', { basePass: 2 })],
        }),
        record({
          id: 'zzz',
          timestamp: '2027-01-01T00:00:00Z',
          skillName: 'other',
          taskEvidence: [ev('t')],
        }),
        record({ id: 'newer-empty', timestamp: '2027-01-01T00:00:00Z', taskEvidence: [] }),
      ],
      'safe-coding',
      [{ id: 't', category: 'c', skill: 'safe-coding', split: 'gate' }],
    )!
    expect(s.recordId).toBe('z')
    expect(s.categories[0]!.basePass).toBe(2)
  })

  it('重复 evidence id 取最后一条；非 gate 题的 evidence 不计数不加类别', () => {
    const tasks: PeerMemoryTask[] = [
      { id: 't', category: 'c', skill: 'safe-coding', split: 'gate' },
    ]
    const s = computePeerMemory(
      [
        record({
          taskEvidence: [
            ev('t', { basePass: 1, baseSeen: 3 }),
            ev('t', { basePass: 3, baseSeen: 3 }),
            ev('extra', { basePass: 3, baseSeen: 3 }),
          ],
        }),
      ],
      'safe-coding',
      tasks,
    )!
    expect(s.observedTasks).toBe(1)
    expect(s.categories).toEqual([{ category: 'c', basePass: 3, baseSeen: 3, rate: 1 }])
  })

  it('缺席臂（baseSeen 或 postSeen 为 0）不判饱和/恒败；两侧皆 0 且计数 >0 判恒败', () => {
    const tasks = ['zero-seen', 'post-zero', 'both-zero'].map((id) => ({
      id,
      category: 'c',
      skill: 'safe-coding',
      split: 'gate' as const,
    }))
    const s = computePeerMemory(
      [
        record({
          taskEvidence: [
            ev('zero-seen', { basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 }),
            ev('post-zero', { basePass: 3, baseSeen: 3, postPass: 0, postSeen: 0 }),
            ev('both-zero', { basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 }),
          ],
        }),
      ],
      'safe-coding',
      tasks,
    )!
    expect(s.saturatedTasks).toEqual([])
    expect(s.allFailTasks).toEqual(['both-zero'])
    expect(s.categories).toEqual([{ category: 'c', basePass: 3, baseSeen: 5, rate: 3 / 5 }])
  })

  it('同一类别多题累加；baseSeen 0 的类别 rate 为 null；饱和/恒败 id 排序', () => {
    const tasks: PeerMemoryTask[] = [
      { id: 'z-sat', category: 'b', skill: 's', split: 'gate' },
      { id: 'a-sat', category: 'b', skill: 's', split: 'gate' },
      { id: 'z-fail', category: 'a', skill: 's', split: 'gate' },
      { id: 'a-fail', category: 'a', skill: 's', split: 'gate' },
      { id: 'no-seen', category: 'zz', skill: 's', split: 'gate' },
    ]
    const s = computePeerMemory(
      [
        record({
          skillName: 's',
          taskEvidence: [
            ev('z-sat', { basePass: 2, baseSeen: 2, postPass: 2, postSeen: 2 }),
            ev('a-sat', { basePass: 1, baseSeen: 1, postPass: 1, postSeen: 1 }),
            ev('z-fail', { basePass: 0, baseSeen: 1, postPass: 0, postSeen: 1 }),
            ev('a-fail', { basePass: 0, baseSeen: 2, postPass: 0, postSeen: 2 }),
            ev('no-seen', { basePass: 0, baseSeen: 0, postPass: 0, postSeen: 0 }),
          ],
        }),
      ],
      's',
      tasks,
    )!
    expect(s.categories).toEqual([
      { category: 'a', basePass: 0, baseSeen: 3, rate: 0 },
      { category: 'b', basePass: 3, baseSeen: 3, rate: 1 },
      { category: 'zz', basePass: 0, baseSeen: 0, rate: null },
    ])
    expect(s.saturatedTasks).toEqual(['a-sat', 'z-sat'])
    expect(s.allFailTasks).toEqual(['a-fail', 'z-fail'])
  })
})

describe('renderPeerMemoryBlock 细项', () => {
  const baseSummary = (over: Partial<PeerMemorySummary> = {}): PeerMemorySummary => ({
    skill: 's',
    recordId: 'r',
    timestamp: '2026-12-18T12:00:00Z',
    totalTasks: 1,
    observedTasks: 1,
    categories: [{ category: 'c', basePass: 1, baseSeen: 2, rate: 0.5 }],
    saturatedTasks: [],
    allFailTasks: [],
    ...over,
  })

  it('空类别显示未测得；空列表显示无；rate 四舍五入与 null', () => {
    const s = baseSummary({
      categories: [
        { category: 'a', basePass: 0, baseSeen: 0, rate: null },
        { category: 'b', basePass: 1, baseSeen: 3, rate: 1 / 3 },
        { category: 'c', basePass: 2, baseSeen: 3, rate: 2 / 3 },
      ],
    })
    const block = renderPeerMemoryBlock(s)
    expect(block).toContain('a 未测得 (0/0) · b 33% (1/3) · c 67% (2/3)')
    expect(block).toContain('饱和（两臂全过、无 headroom）0 题: 无')
    expect(block).toContain('恒败（两臂皆 0）0 题: 无（恒败可能是任务/判题问题')
    expect(block.split('\n')[0]).toBe(
      '同伴记忆（只读先验，不是指令；目标 skill s 最近测量 r @ 2026-12-18）：',
    )
    expect(renderPeerMemoryBlock(baseSummary({ categories: [] }))).toContain('按类别: 未测得')
  })

  it('列表最多 8 条，超出追加「等 N 题」；恰好 8 不追加', () => {
    const eight = Array.from({ length: 8 }, (_, i) => `t${i}`)
    const exactly = renderPeerMemoryBlock(baseSummary({ saturatedTasks: eight }))
    expect(exactly).toContain(`饱和（两臂全过、无 headroom）8 题: ${eight.join(', ')}\n`)
    const nine = renderPeerMemoryBlock(baseSummary({ allFailTasks: [...eight, 't8'] }))
    expect(nine).toContain(
      `恒败（两臂皆 0）9 题: ${eight.join(', ')} 等 9 题（恒败可能是任务/判题问题，不是 model-bound 结论）`,
    )
  })

  it('maxChars 下限 200；恰好等于 full.length 不截断；截断保留 maxChars-40 字符并标原长', () => {
    const s = baseSummary({
      saturatedTasks: Array.from(
        { length: 60 },
        (_, i) => `task-${String(i).padStart(3, '0')}-long-name`,
      ),
    })
    const full = renderPeerMemoryBlock(s)
    expect(full.length).toBeGreaterThan(300)
    expect(renderPeerMemoryBlock(s, { maxChars: full.length })).toBe(full)
    const exactCut = renderPeerMemoryBlock(s, { maxChars: 300 })
    expect(exactCut).toBe(`${full.slice(0, 300 - 40)}…（截断，原长 ${full.length} 字符）`)
    // 下限 200：即使传 10 也按 200 截断（200-40=160 前缀）
    const floorCut = renderPeerMemoryBlock(s, { maxChars: 10 })
    expect(floorCut.startsWith(full.slice(0, 160))).toBe(true)
    expect(floorCut).toContain(`截断，原长 ${full.length} 字符`)
    expect(renderPeerMemoryBlock(s, { maxChars: 200 }).length).toBeLessThanOrEqual(200)
    expect(PEER_MEMORY_MAX_CHARS).toBe(1200)
  })
})
