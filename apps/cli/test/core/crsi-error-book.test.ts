import { describe, it, expect } from 'vitest'
import {
  ERROR_BOOK_BLOCK_MAX_CHARS,
  ERROR_BOOK_BLOCK_MAX_ENTRIES,
  buildErrorBook,
  renderErrorBookBlock,
  renderErrorBookReport,
} from '../../src/core/crsi-error-book'
import type { ImprovementRecord } from '../../src/core/improvement-track'

function rec(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['apps/cli/skills/standard/tdd.SKILL.md'],
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    causal: true,
    ...over,
  }
}

describe('buildErrorBook — ErrorBook-RSI 两项台账', () => {
  it('按 taskEvidence 分离 regressions 与 gains，跳过中性题', () => {
    const book = buildErrorBook([
      rec({
        id: 'r1',
        taskEvidence: [
          { id: 'broken-a', basePass: 4, baseSeen: 5, postPass: 1, postSeen: 5 }, // -60pp
          { id: 'fixed-b', basePass: 0, baseSeen: 5, postPass: 4, postSeen: 5 }, // +80pp
          { id: 'same-c', basePass: 2, baseSeen: 5, postPass: 2, postSeen: 5 },
        ],
        postFailureTraces: [{ id: 'broken-a', output: 'bad()', detail: 'expected 5' }],
      }),
    ])
    expect(book.skillName).toBe('tdd')
    expect(book.recordsConsidered).toBe(1)
    expect(book.recordsWithoutTaskEvidence).toBe(0)
    expect(book.regressions).toHaveLength(1)
    expect(book.regressions[0]).toMatchObject({
      taskId: 'broken-a',
      basePass: 4,
      baseSeen: 5,
      postPass: 1,
      postSeen: 5,
      occurrences: 1,
      lastRecordId: 'r1',
    })
    expect(book.regressions[0]!.deltaPp).toBeCloseTo(-60)
    expect(book.regressions[0]!.detail).toBe('expected 5 — bad()')
    expect(book.gains).toHaveLength(1)
    expect(book.gains[0]!.taskId).toBe('fixed-b')
    expect(book.gains[0]!.deltaPp).toBeCloseTo(80)
    expect(book.gains[0]!.detail).toBeUndefined()
  })

  it('同一题的多次出现合并计数并保留最新读数', () => {
    const book = buildErrorBook([
      rec({
        id: 'old',
        timestamp: '2026-12-01T00:00:00.000Z',
        taskEvidence: [{ id: 't1', basePass: 3, baseSeen: 5, postPass: 1, postSeen: 5 }],
      }),
      rec({
        id: 'new',
        timestamp: '2026-12-02T00:00:00.000Z',
        taskEvidence: [{ id: 't1', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 }],
      }),
    ])
    expect(book.regressions).toHaveLength(1)
    expect(book.regressions[0]).toMatchObject({
      taskId: 't1',
      occurrences: 2,
      lastRecordId: 'new',
      basePass: 5,
      postPass: 0,
    })
    expect(book.regressions[0]!.deltaPp).toBeCloseTo(-100)
  })

  it('旧记录只有 brokenTasks/fixedTasks 而无 taskEvidence ⇒ 条目保留但差值未测得（不补 0）', () => {
    const book = buildErrorBook([rec({ id: 'legacy', brokenTasks: ['b1'], fixedTasks: ['f1'] })])
    expect(book.recordsWithoutTaskEvidence).toBe(1)
    expect(book.regressions).toHaveLength(1)
    expect(book.regressions[0]).toMatchObject({
      taskId: 'b1',
      deltaPp: null,
      baseRate: null,
      postRate: null,
    })
    expect(book.gains).toHaveLength(1)
    expect(book.gains[0]).toMatchObject({ taskId: 'f1', deltaPp: null })
  })

  it('按 skillName 过滤，不把其它 skill 的题混入', () => {
    const records = [
      rec({
        id: 'tdd1',
        skillName: 'tdd',
        taskEvidence: [{ id: 't-tdd', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 }],
      }),
      rec({
        id: 'sc1',
        skillName: 'safe-coding',
        taskEvidence: [{ id: 't-sc', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 }],
      }),
    ]
    const book = buildErrorBook(records, { skillName: 'safe-coding' })
    expect(book.skillName).toBe('safe-coding')
    expect(book.gains.map((g) => g.taskId)).toEqual(['t-sc'])
    expect(book.recordsConsidered).toBe(1)
  })

  it('无逐题读数也无 fixed/broken ⇒ 两项台账为空', () => {
    const book = buildErrorBook([rec({ id: 'legacy-empty' })])
    expect(book.regressions).toEqual([])
    expect(book.gains).toEqual([])
    expect(book.recordsWithoutTaskEvidence).toBe(1)
    expect(renderErrorBookBlock(book)).toBe('')
  })
})

describe('renderErrorBookBlock — 有界只读先验', () => {
  it('渲染两项台账、细节标注不可信、gains 不带细节', () => {
    const book = buildErrorBook([
      rec({
        taskEvidence: [
          { id: 'b1', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 },
          { id: 'g1', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 },
        ],
        postFailureTraces: [
          { id: 'b1', output: 'x', detail: 'expected ok' },
          { id: 'g1', output: 'y', detail: 'should not show' },
        ],
      }),
    ])
    const block = renderErrorBookBlock(book)
    expect(block).toContain('ErrorBook-RSI')
    expect(block).toContain('regressions（要修复，1）')
    expect(block).toContain('gains（要保留，1）')
    expect(block).toContain('细节(不可信): expected ok — x')
    expect(block).not.toContain('should not show')
    expect(block).toContain('-100.0pp')
    expect(block).toContain('+100.0pp')
  })

  it('条目超限时显式省略并保持字符上限', () => {
    const evidence = Array.from({ length: 10 }, (_, i) => ({
      id: `b${i}`,
      basePass: 5,
      baseSeen: 5,
      postPass: 0,
      postSeen: 5,
    }))
    const book = buildErrorBook([
      rec({
        taskEvidence: evidence,
        postFailureTraces: evidence.map((e) => ({
          id: e.id,
          output: 'o'.repeat(300),
          detail: 'd'.repeat(300),
        })),
      }),
    ])
    const block = renderErrorBookBlock(book)
    expect(block.length).toBeLessThanOrEqual(ERROR_BOOK_BLOCK_MAX_CHARS)
    expect(block).toContain(`省略 ${10 - ERROR_BOOK_BLOCK_MAX_ENTRIES} 条 regressions`)
  })

  it('自定义更小上限也能截断并保留原长说明', () => {
    const book = buildErrorBook([
      rec({
        taskEvidence: [{ id: 'b1', basePass: 5, baseSeen: 5, postPass: 0, postSeen: 5 }],
      }),
    ])
    const block = renderErrorBookBlock(book, 120)
    expect(block.length).toBeLessThanOrEqual(120)
    expect(block).toContain('已截断，原长')
  })
})

describe('renderErrorBookReport — /crsi stats 只读段', () => {
  it('无记录时明说未测得，不冒充无回归', () => {
    const text = renderErrorBookReport([])
    expect(text).toContain('ErrorBook-RSI')
    expect(text).toContain('暂无改进记录（未测得 ≠ 无回归）')
  })

  it('按 skill 分组，展示两项台账与省略计数', () => {
    const records = [
      rec({
        skillName: 'tdd',
        taskEvidence: [
          { id: 'b1', basePass: 5, baseSeen: 5, postPass: 1, postSeen: 5 },
          { id: 'g1', basePass: 1, baseSeen: 5, postPass: 5, postSeen: 5 },
        ],
      }),
      rec({
        id: 'r2',
        skillName: undefined as unknown as string,
        taskEvidence: [{ id: 'u1', basePass: 0, baseSeen: 5, postPass: 5, postSeen: 5 }],
      }),
    ]
    const text = renderErrorBookReport(records)
    expect(text).toContain('**tdd**')
    expect(text).toContain('regressions（要修复）:')
    expect(text).toContain('b1: -80.0pp')
    expect(text).toContain('gains（要保留）:')
    expect(text).toContain('g1: +80.0pp')
    expect(text).toContain('**（未标 skill）**')
    expect(text).toContain('u1: +100.0pp')
    expect(text).toContain('只读先验，不改判定、闸门或路由')
  })
})
