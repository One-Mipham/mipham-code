import { describe, it, expect } from 'vitest'
import { computeArchiveNovelty, renderArchiveReport } from '../../src/core/crsi-archive'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-20T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

const ev = (id: string, postPass: number, postSeen = 1) => ({
  id,
  basePass: 0,
  baseSeen: postSeen,
  postPass,
  postSeen,
})

describe('computeArchiveNovelty（GEA 性能 × 新颖度，只读）', () => {
  it('逐题通过向量相同 ⇒ 距离 0；部分重合 ⇒ 正距离；新颖度取 k 近邻均值', () => {
    const records = [
      rec({ id: 'a', postScores: [80], taskEvidence: [ev('t1', 1), ev('t2', 1)] }),
      rec({ id: 'b', postScores: [80], taskEvidence: [ev('t1', 1), ev('t2', 1)] }),
      rec({ id: 'c', postScores: [60], taskEvidence: [ev('t1', 1), ev('t2', 0)] }),
    ]
    const rows = computeArchiveNovelty(records)
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]))
    // 余弦距离：a↔b = 0；a↔c = b↔c = 1 - 1/√2 ≈ 0.2929
    const d = 1 - 1 / Math.sqrt(2)
    // k 近邻平均：a 的邻居为 [0, d] ⇒ d/2；c 的邻居为 [d, d] ⇒ d
    expect(byId.a!.novelty).toBeCloseTo(d / 2, 5)
    expect(byId.b!.novelty).toBeCloseTo(d / 2, 5)
    expect(byId.c!.novelty).toBeCloseTo(d, 5)
    expect(byId.c!.compared).toBe(2)
    expect(byId.c!.nearestDistance).toBeCloseTo(d, 5)
    expect(byId.c!.nearestId).toBe('a')
    // 性能 × √新颖度
    expect(byId.c!.weight).toBeCloseTo(60 * Math.sqrt(d), 5)
    expect(byId.a!.weight).toBeCloseTo(80 * Math.sqrt(d / 2), 5)
  })

  it('无同 skill 对比对象 ⇒ novelty null（未测得 ≠ 0）', () => {
    const rows = computeArchiveNovelty([rec({ id: 'solo', taskEvidence: [ev('t1', 1)] })])
    expect(rows).toHaveLength(1)
    expect(rows[0]!.novelty).toBeNull()
    expect(rows[0]!.compared).toBe(0)
    expect(rows[0]!.weight).toBeNull()
  })

  it('缺 taskEvidence 的记录不参与比较；不同 skill 不互比', () => {
    const records = [
      rec({ id: 'a', taskEvidence: [ev('t1', 1)] }),
      rec({ id: 'old' }), // 旧记录无逐题读数
      rec({ id: 'b', skillName: 'other', taskEvidence: [ev('t1', 1)] }),
    ]
    const rows = computeArchiveNovelty(records)
    expect(rows.map((r) => r.id).sort()).toEqual(['a', 'b'])
    expect(rows.find((r) => r.id === 'a')!.novelty).toBeNull()
    expect(rows.find((r) => r.id === 'b')!.novelty).toBeNull()
  })

  it('只比较共享题 id；无共享题 ⇒ 不比较（不补 0）', () => {
    const records = [
      rec({ id: 'a', taskEvidence: [ev('t1', 1)] }),
      rec({ id: 'b', taskEvidence: [ev('t2', 1)] }),
    ]
    const rows = computeArchiveNovelty(records)
    expect(rows.every((r) => r.novelty === null)).toBe(true)
    expect(rows.every((r) => r.compared === 0)).toBe(true)
  })

  it('零通过向量（范数 0）不参与余弦比较，不冒充距离 1', () => {
    const records = [
      rec({ id: 'zero', taskEvidence: [ev('t1', 0)] }),
      rec({ id: 'a', taskEvidence: [ev('t1', 1)] }),
    ]
    const rows = computeArchiveNovelty(records)
    expect(rows.find((r) => r.id === 'zero')!.novelty).toBeNull()
    expect(rows.find((r) => r.id === 'a')!.novelty).toBeNull()
  })
})

describe('renderArchiveReport 的性能 × 新颖度段（GEA）', () => {
  it('有读数时列出新颖度与合并权重', () => {
    const records = [
      rec({ id: 'a', postScores: [80], taskEvidence: [ev('t1', 1), ev('t2', 1)] }),
      rec({ id: 'b', postScores: [60], taskEvidence: [ev('t1', 1), ev('t2', 0)] }),
    ]
    const text = renderArchiveReport(records, [] as CrsiDecision[])
    expect(text).toContain('性能 × 新颖度（GEA，只读')
    expect(text).toContain('新颖度')
    expect(text).toContain('性能×√新颖度')
    expect(text).toContain('a')
    expect(text).toContain('b')
  })

  it('无逐题读数时明说未测得，不补 0', () => {
    const text = renderArchiveReport([rec({ id: 'old' })], [] as CrsiDecision[])
    expect(text).toContain('性能 × 新颖度（GEA，只读')
    expect(text).toContain('未测得')
  })
})
