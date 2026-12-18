import { describe, it, expect } from 'vitest'
import {
  ADAPTIVE_STOP_DEFAULT_PATIENCE,
  buildNegativeRegistry,
  detectAdaptiveStops,
  parseAdaptiveStopHints,
  renderNegativeResultsBlock,
  renderNegativeResultsReport,
} from '../../src/core/crsi-negative-results'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

let seq = 0
function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  seq += 1
  const n = String(seq).padStart(2, '0')
  return {
    id: `r${n}`,
    timestamp: `2026-12-18T00:${n}:00.000Z`,
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding/SKILL.md'],
    causal: true,
    baselineScores: [40, 40, 40],
    postScores: [40, 40, 40],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }
}

function decision(over: Partial<CrsiDecision> = {}): CrsiDecision {
  seq += 1
  const n = String(seq).padStart(2, '0')
  return {
    id: `d${n}`,
    source: 'human',
    decision: 'rejected',
    timestamp: `2026-12-18T00:${n}:00.000Z`,
    ...over,
  }
}

describe('buildNegativeRegistry', () => {
  it('empty input yields empty entries and origins', () => {
    const reg = buildNegativeRegistry([], [])
    expect(reg.entries).toEqual([])
    expect(reg.byOrigin).toEqual([])
  })

  it('aggregates measurements and decisions per origin/file without double-counting same id', () => {
    const fileA = 'apps/cli/skills/standard/safe-coding/SKILL.md'
    const reg = buildNegativeRegistry(
      [
        record({
          id: 'a1',
          timestamp: '2026-12-18T00:01:00.000Z',
          origin: 'prose',
          changeSet: [fileA],
          verdict: 'improved',
        }),
        record({
          id: 'a2',
          timestamp: '2026-12-18T00:02:00.000Z',
          origin: 'prose',
          changeSet: [fileA],
          verdict: 'inconclusive',
        }),
        record({
          id: 'a3',
          timestamp: '2026-12-18T00:03:00.000Z',
          origin: 'prose',
          changeSet: [fileA],
          verdict: 'regressed',
        }),
      ],
      [
        // 同一 id 的测量 + 人类决定 = 同一次尝试
        decision({
          id: 'a2',
          timestamp: '2026-12-18T00:04:00.000Z',
          origin: 'prose',
          decision: 'rejected',
          filePath: fileA,
        }),
        decision({
          id: 'gate:1',
          timestamp: '2026-12-18T00:05:00.000Z',
          source: 'gate',
          origin: 'prose',
          decision: 'rejected',
          filePath: fileA,
        }),
        decision({
          id: 'a1',
          timestamp: '2026-12-18T00:06:00.000Z',
          origin: 'prose',
          decision: 'approved',
          outcome: 'merged',
          filePath: fileA,
        }),
      ],
    )
    expect(reg.entries).toHaveLength(1)
    const e = reg.entries[0]!
    expect(e.origin).toBe('prose')
    expect(e.filePath).toBe(fileA)
    // a1, a2, a3, gate:1 = 4 unique ids（a2 的决定与测量只算一次）
    expect(e.attempts).toBe(4)
    expect(e.measured).toBe(3)
    expect(e.improved).toBe(1)
    expect(e.regressed).toBe(1)
    expect(e.inconclusive).toBe(1)
    expect(e.humanRejected).toBe(1)
    expect(e.gateRejected).toBe(1)
    expect(e.merged).toBe(1)
    expect(e.mergeFailed).toBe(0)
    // 非 improved 测量 2 + 闸门拒 1 + 人类拒 1
    expect(e.negativeSignals).toBe(4)
    expect(e.lastOutcome).toBe('merged')
    expect(e.lastTimestamp).toBe('2026-12-18T00:06:00.000Z')

    const o = reg.byOrigin[0]!
    expect(o.origin).toBe('prose')
    expect(o.attempts).toBe(4)
    expect(o.measured).toBe(3)
    expect(o.negativeSignals).toBe(4)
    expect(o.merged).toBe(1)
  })

  it('counts a multi-file measurement in each file entry but once in origin summary', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: 'm1',
          origin: 'lessons',
          changeSet: ['file-a.md', 'file-b.md'],
          verdict: 'regressed',
        }),
      ],
      [],
    )
    expect(reg.entries).toHaveLength(2)
    expect(reg.entries.map((e) => e.filePath).sort()).toEqual(['file-a.md', 'file-b.md'])
    for (const e of reg.entries) {
      expect(e.measured).toBe(1)
      expect(e.regressed).toBe(1)
      expect(e.attempts).toBe(1)
    }
    expect(reg.byOrigin).toHaveLength(1)
    expect(reg.byOrigin[0]!.measured).toBe(1)
    expect(reg.byOrigin[0]!.entries).toBe(2)
  })

  it('records unattributed old records, merge failures, and approves without outcome', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: 'old1',
          origin: undefined,
          changeSet: ['old.md'],
          verdict: 'inconclusive',
        }),
      ],
      [
        decision({
          id: 'p1',
          source: 'human',
          decision: 'approved',
          outcome: 'merge-failed',
          origin: 'manual',
          filePath: 'manual.md',
        }),
        decision({
          id: 'p2',
          source: 'human',
          decision: 'approved',
          origin: 'manual',
          filePath: 'manual.md',
        }),
      ],
    )
    const old = reg.entries.find((e) => e.filePath === 'old.md')!
    expect(old.origin).toBe('unattributed')
    expect(old.negativeSignals).toBe(1)
    const manual = reg.entries.find((e) => e.filePath === 'manual.md')!
    expect(manual.mergeFailed).toBe(1)
    expect(manual.negativeSignals).toBe(1)
    expect(manual.lastOutcome).toBe('approved')
  })

  it('marks files that are pruner stale-edit candidates and sorts by negative signals', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: 's1',
          timestamp: '2026-12-18T00:01:00.000Z',
          origin: 'prose',
          changeSet: ['stale.md'],
          verdict: 'inconclusive',
        }),
        record({
          id: 's2',
          timestamp: '2026-12-18T00:02:00.000Z',
          origin: 'prose',
          changeSet: ['stale.md'],
          verdict: 'regressed',
        }),
        record({
          id: 'g1',
          timestamp: '2026-12-18T00:03:00.000Z',
          origin: 'rule',
          changeSet: ['good.md'],
          verdict: 'improved',
        }),
      ],
      [],
    )
    const entry = reg.entries.find((e) => e.filePath === 'stale.md')!
    expect(entry.staleEdit).toBe(true)
    const good = reg.entries.find((e) => e.filePath === 'good.md')!
    expect(good.staleEdit).toBe(false)
    expect(reg.entries[0]!.filePath).toBe('stale.md')
    expect(reg.entries[1]!.filePath).toBe('good.md')
  })
})

describe('renderNegativeResultsReport', () => {
  it('renders empty state', () => {
    const out = renderNegativeResultsReport(buildNegativeRegistry([], []))
    expect(out).toContain('### 负结果登记（只读')
    expect(out).toContain('暂无负结果')
    expect(out).toContain('不删、不改判定或路由')
  })

  it('renders origin summary, entries, stale marker, and remainder', () => {
    const records = Array.from({ length: 12 }, (_, i) =>
      record({
        id: `x${String(i).padStart(2, '0')}`,
        timestamp: `2026-12-18T01:${String(i).padStart(2, '0')}:00.000Z`,
        origin: 'prose',
        changeSet: [`file-${i}.md`],
        verdict: 'inconclusive',
      }),
    )
    const out = renderNegativeResultsReport(buildNegativeRegistry(records, []))
    expect(out).toContain('按机制族: prose（测量 12')
    expect(out).toContain('另有 2 条未列出')
    expect(out.match(/^- \[prose\]/gm)).toHaveLength(10)
  })

  it('shows the pruner marker on stale files', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: 's1',
          timestamp: '2026-12-18T00:01:00.000Z',
          origin: 'lessons',
          changeSet: ['stale.md'],
          verdict: 'inconclusive',
        }),
        record({
          id: 's2',
          timestamp: '2026-12-18T00:02:00.000Z',
          origin: 'lessons',
          changeSet: ['stale.md'],
          verdict: 'inconclusive',
        }),
      ],
      [],
    )
    expect(renderNegativeResultsReport(reg)).toContain('pruner: 近期编辑无正收益')
  })
})

describe('renderNegativeResultsBlock', () => {
  it('returns empty string when no entries', () => {
    expect(renderNegativeResultsBlock(buildNegativeRegistry([], []))).toBe('')
  })

  it('renders a bounded, clearly labelled summary', () => {
    const records = Array.from({ length: 6 }, (_, i) =>
      record({
        id: `b${i}`,
        timestamp: `2026-12-18T02:${String(i).padStart(2, '0')}:00.000Z`,
        origin: 'prose',
        changeSet: [`f-${i}.md`],
        verdict: 'regressed',
      }),
    )
    const reg = buildNegativeRegistry(records, [])
    const out = renderNegativeResultsBlock(reg)
    expect(out).toContain('不是指令')
    expect(out).toContain('另有 1 条未列出')
    expect(out.match(/^- \[prose\]/gm)).toHaveLength(5)

    const tiny = renderNegativeResultsBlock(reg, { maxChars: 120 })
    expect(tiny).toContain('另有 6 条未列出')
    expect(tiny.match(/^- \[prose\]/gm)).toBeNull()
  })
})

describe('parseAdaptiveStopHints', () => {
  it('defaults patience and ignores absent/invalid hints', () => {
    expect(parseAdaptiveStopHints({})).toEqual({
      patience: ADAPTIVE_STOP_DEFAULT_PATIENCE,
    })
    expect(
      parseAdaptiveStopHints({
        MIPHAM_CRSI_STOP_PATIENCE: '0',
        MIPHAM_CRSI_STOP_TOKEN_HINT: 'abc',
        MIPHAM_CRSI_STOP_TIME_HINT_MS: '-5',
      }),
    ).toEqual({ patience: ADAPTIVE_STOP_DEFAULT_PATIENCE })
  })

  it('parses positive integer hints', () => {
    expect(
      parseAdaptiveStopHints({
        MIPHAM_CRSI_STOP_PATIENCE: '3',
        MIPHAM_CRSI_STOP_TOKEN_HINT: '1000',
        MIPHAM_CRSI_STOP_TIME_HINT_MS: '5000',
      }),
    ).toEqual({ patience: 3, tokenHint: 1000, timeHintMs: 5000 })
  })
})

describe('detectAdaptiveStops', () => {
  const rec = (i: number, over: Partial<ImprovementRecord> = {}): ImprovementRecord =>
    record({
      id: `st-${String(i).padStart(2, '0')}`,
      timestamp: `2026-12-18T03:${String(i).padStart(2, '0')}:00.000Z`,
      skillName: 'safe-coding',
      verdict: 'inconclusive',
      ...over,
    })

  it('returns nothing when neither spend hint is configured (unset is not threshold 0)', () => {
    const records = Array.from({ length: 5 }, (_, i) =>
      rec(i, { baselineTokens: [500], postTokens: [500] }),
    )
    expect(detectAdaptiveStops(records, { patience: 5 })).toEqual([])
  })

  it('suggests stop when last k measurements are non-improved and cumulative tokens exceed hint', () => {
    const records = Array.from({ length: 5 }, (_, i) =>
      rec(i, { baselineTokens: [100], postTokens: [150] }),
    )
    const out = detectAdaptiveStops(records, { patience: 5, tokenHint: 1000 })
    expect(out).toHaveLength(1)
    const s = out[0]!
    expect(s.skillName).toBe('safe-coding')
    expect(s.recentCount).toBe(5)
    expect(s.recentNonImproved).toBe(5)
    expect(s.tokensKnown).toBe(1250)
    expect(s.tokensMeasured).toBe(5)
    expect(s.tokensUnmeasured).toBe(0)
    expect(s.exceeded).toEqual([{ axis: 'tokens', known: 1250, hint: 1000 }])
  })

  it('does not suggest when any of the last k measurements improved', () => {
    const records = Array.from({ length: 5 }, (_, i) =>
      rec(i, {
        verdict: i === 4 ? 'improved' : 'inconclusive',
        baselineTokens: [500],
        postTokens: [500],
      }),
    )
    expect(detectAdaptiveStops(records, { patience: 5, tokenHint: 1000 })).toEqual([])
  })

  it('only inspects the last patience measurements (older improvement does not block)', () => {
    const records = [
      rec(0, { verdict: 'improved', baselineTokens: [100], postTokens: [100] }),
      rec(1, { baselineTokens: [100], postTokens: [100] }),
      rec(2, { baselineTokens: [100], postTokens: [100] }),
    ]
    const out = detectAdaptiveStops(records, { patience: 2, tokenHint: 500 })
    expect(out).toHaveLength(1)
    expect(out[0]!.recentCount).toBe(2)
    expect(out[0]!.tokensKnown).toBe(600)
  })

  it('requires at least patience measurements', () => {
    const records = [rec(0, { baselineTokens: [5000], postTokens: [5000] })]
    expect(detectAdaptiveStops(records, { patience: 3, tokenHint: 100 })).toEqual([])
  })

  it('uses strict exceed for the hint', () => {
    const atHint = Array.from({ length: 2 }, (_, i) =>
      rec(i, { baselineTokens: [500], postTokens: [500] }),
    )
    expect(detectAdaptiveStops(atHint, { patience: 2, tokenHint: 2000 })).toEqual([])
    const over = Array.from({ length: 2 }, (_, i) =>
      rec(i, { baselineTokens: [500], postTokens: [501] }),
    )
    expect(detectAdaptiveStops(over, { patience: 2, tokenHint: 2000 })).toHaveLength(1)
  })

  it('does not treat missing token/time fields as zero and cannot exceed on unmeasured spend', () => {
    const noSpend = Array.from({ length: 3 }, (_, i) => rec(i))
    expect(detectAdaptiveStops(noSpend, { patience: 3, tokenHint: 1 })).toEqual([])
    expect(detectAdaptiveStops(noSpend, { patience: 3, timeHintMs: 1 })).toEqual([])

    const partial = [rec(0, { baselineTokens: [100], postTokens: [100] }), rec(1), rec(2)]
    const out = detectAdaptiveStops(partial, { patience: 3, tokenHint: 150 })
    expect(out).toHaveLength(1)
    expect(out[0]!.tokensKnown).toBe(200)
    expect(out[0]!.tokensMeasured).toBe(1)
    expect(out[0]!.tokensUnmeasured).toBe(2)
  })

  it('supports the time hint and reports both exceeded axes', () => {
    const records = Array.from({ length: 2 }, (_, i) =>
      rec(i, {
        baselineDurations: [100],
        postDurations: [200],
        baselineTokens: [100],
        postTokens: [100],
      }),
    )
    const timeOnly = detectAdaptiveStops(records, { patience: 2, timeHintMs: 500 })
    expect(timeOnly).toHaveLength(1)
    expect(timeOnly[0]!.timeMsKnown).toBe(600)
    expect(timeOnly[0]!.exceeded).toEqual([{ axis: 'time', known: 600, hint: 500 }])

    const both = detectAdaptiveStops(records, {
      patience: 2,
      tokenHint: 300,
      timeHintMs: 500,
    })
    expect(both[0]!.exceeded.map((e) => e.axis)).toEqual(['tokens', 'time'])
  })

  it('groups per skill, sorts newest first, and dedupes by id', () => {
    const records = [
      ...Array.from({ length: 2 }, (_, i) =>
        rec(i, { skillName: 'alpha', baselineTokens: [100], postTokens: [100] }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        rec(i + 10, { skillName: 'beta', baselineTokens: [100], postTokens: [100] }),
      ),
      // 同 id 重复行 —— 以最后一行胜出
      rec(0, { skillName: 'alpha', baselineTokens: [500], postTokens: [500] }),
    ]
    const out = detectAdaptiveStops(records, { patience: 2, tokenHint: 100 })
    expect(out.map((s) => s.skillName)).toEqual(['beta', 'alpha'])
    expect(out[1]!.tokensKnown).toBe(1200)
    expect(out[1]!.tokensMeasured).toBe(2)
  })
})
