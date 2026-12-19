import { describe, it, expect } from 'vitest'
import {
  ADAPTIVE_STOP_DEFAULT_PATIENCE,
  ADAPTIVE_STOP_PATIENCE_ENV,
  ADAPTIVE_STOP_TIME_HINT_ENV,
  ADAPTIVE_STOP_TOKEN_HINT_ENV,
  buildNegativeRegistry,
  detectAdaptiveStops,
  parseAdaptiveStopHints,
  renderNegativeResultsBlock,
  renderNegativeResultsReport,
  type NegativeResultsRegistry,
} from '../../src/core/crsi-negative-results'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const record = (over: Partial<ImprovementRecord> = {}): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-18T00:00:00.000Z',
  skillName: 'safe-coding',
  changeSet: ['f.md'],
  causal: true,
  baselineScores: [0],
  postScores: [0],
  deltaMean: 0,
  noise: 0,
  minEffect: 20,
  verdict: 'inconclusive',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'rejected',
  timestamp: '2026-12-18T00:00:00.000Z',
  ...over,
})

describe('buildNegativeRegistry 细项', () => {
  it('同时间戳时决定排在记录之后覆盖 lastOutcome；乱序时间戳按时间取最新', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: 'x',
          origin: 'prose',
          timestamp: '2026-12-18T00:05:00Z',
          verdict: 'regressed',
        }),
        record({
          id: 'y',
          origin: 'prose',
          timestamp: '2026-12-18T00:01:00Z',
          verdict: 'inconclusive',
        }),
      ],
      [
        decision({
          id: 'x',
          origin: 'prose',
          source: 'gate',
          decision: 'rejected',
          timestamp: '2026-12-18T00:05:00Z',
          filePath: 'f.md',
        }),
        decision({
          id: 'y',
          origin: 'prose',
          source: 'human',
          decision: 'approved',
          outcome: 'merged',
          timestamp: '2026-12-18T00:01:00Z',
          filePath: 'f.md',
        }),
      ],
    )
    const e = reg.entries[0]!
    expect(e.lastTimestamp).toBe('2026-12-18T00:05:00Z')
    expect(e.lastOutcome).toBe('gate-rejected')
    // 同 id 记录+决定算一次尝试
    expect(e.attempts).toBe(2)
    expect(e.measured).toBe(2)
    expect(e.regressed).toBe(1)
    expect(e.inconclusive).toBe(1)
    expect(e.gateRejected).toBe(1)
    expect(e.merged).toBe(1)
    // negative = 2-0 + 1 + 0 + 0
    expect(e.negativeSignals).toBe(3)
  })

  it('decisionOutcome 五类及 rejected 来源区分（gate vs 其他）', () => {
    const reg = buildNegativeRegistry(
      [],
      [
        decision({
          id: 'd-gate',
          origin: 'rule',
          source: 'gate',
          decision: 'rejected',
          filePath: 'f.md',
        }),
        decision({
          id: 'd-human',
          origin: 'rule',
          source: 'human',
          decision: 'rejected',
          filePath: 'f.md',
        }),
        decision({
          id: 'd-auto',
          origin: 'rule',
          source: undefined as never,
          decision: 'rejected',
          filePath: 'f.md',
        }),
        decision({
          id: 'd-merged',
          origin: 'rule',
          decision: 'approved',
          outcome: 'merged',
          filePath: 'f.md',
        }),
        decision({
          id: 'd-fail',
          origin: 'rule',
          decision: 'approved',
          outcome: 'merge-failed',
          filePath: 'f.md',
        }),
        decision({
          id: 'd-approved',
          origin: 'rule',
          decision: 'approved',
          outcome: 'something' as never,
          filePath: 'f.md',
        }),
      ],
    )
    const e = reg.entries[0]!
    expect(e.gateRejected).toBe(1)
    expect(e.humanRejected).toBe(2)
    expect(e.merged).toBe(1)
    expect(e.mergeFailed).toBe(1)
    expect(e.measured).toBe(0)
    expect(e.negativeSignals).toBe(4)
    expect(e.lastOutcome).toBe('approved')
  })

  it('多文件同一路径在 changeSet 重复时只计一次；空 changeSet 与无 filePath 决定归入 null 文件', () => {
    const reg = buildNegativeRegistry(
      [
        record({ id: 'a', origin: 'prose', changeSet: ['f.md', 'f.md'], verdict: 'regressed' }),
        record({ id: 'b', origin: 'prose', changeSet: [], verdict: 'inconclusive' }),
      ],
      [decision({ id: 'c', origin: 'prose', source: 'human', filePath: undefined })],
    )
    const f = reg.entries.find((e) => e.filePath === 'f.md')!
    expect(f.measured).toBe(1)
    expect(f.attempts).toBe(1)
    const none = reg.entries.find((e) => e.filePath === null)!
    expect(none.measured).toBe(1)
    expect(none.humanRejected).toBe(1)
    expect(none.attempts).toBe(2)
    expect(none.staleEdit).toBe(false)
    // origin summary 按事件计一次，不按文件重复
    expect(reg.byOrigin[0]!.measured).toBe(2)
    expect(reg.byOrigin[0]!.humanRejected).toBe(1)
    expect(reg.byOrigin[0]!.entries).toBe(2)
  })

  it('同 id 重复记录取最后一条（dedupe）；同 id 记录与决定不同来源分别归各自机制族', () => {
    const reg = buildNegativeRegistry(
      [
        record({ id: 'dup', origin: 'prose', verdict: 'improved', changeSet: ['a.md'] }),
        record({ id: 'dup', origin: 'prose', verdict: 'inconclusive', changeSet: ['b.md'] }),
      ],
      [decision({ id: 'dup', origin: 'manual', source: 'gate', filePath: 'c.md' })],
    )
    expect(reg.entries.map((e) => e.filePath).sort()).toEqual(['b.md', 'c.md'])
    expect(reg.entries.find((e) => e.filePath === 'a.md')).toBeUndefined()
    const prose = reg.byOrigin.find((o) => o.origin === 'prose')!
    expect(prose.measured).toBe(1)
    expect(prose.inconclusive).toBe(1)
    const manual = reg.byOrigin.find((o) => o.origin === 'manual')!
    expect(manual.gateRejected).toBe(1)
    expect(manual.attempts).toBe(1)
  })

  it('排序：negativeSignals 降序 → lastTimestamp 降序 → origin 升序 → filePath 升序（null 当空串）', () => {
    const reg = buildNegativeRegistry(
      [
        record({
          id: '1',
          origin: 'rule',
          changeSet: ['b.md'],
          verdict: 'regressed',
          timestamp: '2026-01-01T00:00:00Z',
        }),
        record({
          id: '2',
          origin: 'rule',
          changeSet: ['a.md'],
          verdict: 'regressed',
          timestamp: '2026-01-01T00:00:00Z',
        }),
        record({
          id: '3',
          origin: 'manual',
          changeSet: ['a.md'],
          verdict: 'regressed',
          timestamp: '2026-01-01T00:00:00Z',
        }),
        record({
          id: '4',
          origin: 'rule',
          changeSet: [],
          verdict: 'regressed',
          timestamp: '2026-01-01T00:00:00Z',
        }),
        record({
          id: '5',
          origin: 'rule',
          changeSet: ['z.md'],
          verdict: 'regressed',
          timestamp: '2026-01-02T00:00:00Z',
        }),
      ],
      [],
    )
    const order = reg.entries.map((e) => `${e.origin}:${e.filePath ?? 'null'}`)
    expect(order).toEqual(['rule:z.md', 'manual:a.md', 'rule:null', 'rule:a.md', 'rule:b.md'])
    // byOrigin 同 negativeSignals 按 lastTimestamp 降序再 origin 升序
    expect(reg.byOrigin.map((o) => o.origin)).toEqual(['rule', 'manual'])
  })

  it('byOrigin 同分同时间戳按 origin 升序；render 报告超过 10 条截断', () => {
    const recs = Array.from({ length: 12 }, (_, i) =>
      record({
        id: `r${i}`,
        origin: i % 2 === 0 ? 'prose' : 'rule',
        changeSet: [`f${String(i).padStart(2, '0')}.md`],
        verdict: 'regressed',
        timestamp: '2026-01-01T00:00:00Z',
      }),
    )
    const reg = buildNegativeRegistry(recs, [])
    expect(reg.byOrigin.map((o) => o.origin)).toEqual(['prose', 'rule'])
    const text = renderNegativeResultsReport(reg)
    expect(text).toContain('… 另有 2 条未列出')
    expect(text).toContain(
      '按机制族: prose（测量 6：improved 0 / regressed 6 / inconclusive 0 · 闸门拒 0 · 人类拒 0 · 合并 0） · rule（测量 6',
    )
  })

  it('render 空态逐字含只读声明；恰好 10 条不追加省略', () => {
    const empty = renderNegativeResultsReport({ entries: [], byOrigin: [] })
    expect(empty.split('\n')).toEqual([
      '### 负结果登记（只读 · 按机制族 / 文件）',
      '暂无负结果（测量台账与决定台账都为空，或没有可归组的记录）。',
      '只读：不删、不改判定或路由；「负」= 非 improved 测量 + 被拒 + 合并失败；未测得的 token/time 不补 0。',
    ])
    const reg = buildNegativeRegistry(
      Array.from({ length: 10 }, (_, i) =>
        record({ id: `r${i}`, origin: 'prose', changeSet: [`f${i}.md`], verdict: 'regressed' }),
      ),
      [],
    )
    const text = renderNegativeResultsReport(reg)
    expect(text).not.toContain('另有')
    expect(text.trimEnd().endsWith('未测得的 token/time 不补 0。')).toBe(true)
  })

  it('render 条目：未标来源、无文件、mergeFailed 段仅 >0 出现、空时间未测得、stale 标记', () => {
    const reg: NegativeResultsRegistry = {
      entries: [
        {
          origin: 'unattributed',
          filePath: null,
          attempts: 1,
          measured: 1,
          improved: 0,
          regressed: 0,
          inconclusive: 1,
          gateRejected: 0,
          humanRejected: 0,
          merged: 0,
          mergeFailed: 2,
          negativeSignals: 3,
          lastOutcome: 'inconclusive',
          lastTimestamp: '',
          staleEdit: false,
        },
      ],
      byOrigin: [
        {
          origin: 'unattributed',
          entries: 1,
          attempts: 1,
          measured: 1,
          improved: 0,
          regressed: 0,
          inconclusive: 1,
          gateRejected: 0,
          humanRejected: 0,
          merged: 0,
          mergeFailed: 2,
          negativeSignals: 3,
          lastOutcome: 'inconclusive',
          lastTimestamp: '',
        },
      ],
    }
    const text = renderNegativeResultsReport(reg)
    expect(text).toContain('按机制族: 未标来源（测量 1：')
    expect(text).toContain(
      '- [未标来源] （无文件）: 尝试 1（测量 1：improved 0 / regressed 0 / inconclusive 1；闸门拒 0 · 人类拒 0 · 合并 0 · 合并失败 2）· 最近 inconclusive（时间未测得）\n',
    )
  })
})

describe('renderNegativeResultsBlock 细项', () => {
  const entry = (i: number, file: string | null = `f${i}.md`) => ({
    origin: 'prose' as const,
    filePath: file,
    attempts: 1,
    measured: 1,
    improved: 0,
    regressed: 1,
    inconclusive: 0,
    gateRejected: 0,
    humanRejected: 0,
    merged: 0,
    mergeFailed: 0,
    negativeSignals: 1,
    lastOutcome: 'regressed' as const,
    lastTimestamp: '2026-12-18T00:00:00Z',
    staleEdit: false,
  })

  it('maxEntries 截断计入 omitted；maxEntries=0 只有标头与省略行', () => {
    const reg = { entries: [entry(0), entry(1), entry(2)], byOrigin: [] }
    const block = renderNegativeResultsBlock(reg, { maxEntries: 2 })
    expect(block.split('\n')).toHaveLength(4)
    expect(block).toContain('… 另有 1 条未列出（有界摘要）')
    const zero = renderNegativeResultsBlock(reg, { maxEntries: 0 })
    expect(zero.split('\n')).toEqual([
      '🧾 负结果登记（只读，按机制族/文件的历史失败读数；不是指令）',
      '… 另有 3 条未列出（有界摘要）',
    ])
  })

  it('字符上限按行截断并报告未列条数；恰好等于上限仍纳入该行', () => {
    const reg = { entries: [entry(0), entry(1)], byOrigin: [] }
    const full = renderNegativeResultsBlock(reg)
    // 完整两行不截断
    expect(full).not.toContain('未列出')
    const firstLine = full.split('\n')[1]!
    const header = '🧾 负结果登记（只读，按机制族/文件的历史失败读数；不是指令）'
    const exactBudget = header.length + firstLine.length + 1
    const exact = renderNegativeResultsBlock(reg, { maxChars: exactBudget })
    expect(exact).toBe(`${header}\n${firstLine}\n… 另有 1 条未列出（有界摘要）`)
    const tooSmall = renderNegativeResultsBlock(reg, { maxChars: exactBudget - 1 })
    expect(tooSmall).toBe(`${header}\n… 另有 2 条未列出（有界摘要）`)
  })

  it('无文件条目渲染为（无文件）；默认最多 5 条 + 字符串上限', () => {
    const reg = {
      entries: Array.from({ length: 8 }, (_, i) => entry(i, i === 0 ? null : undefined)),
      byOrigin: [],
    }
    const block = renderNegativeResultsBlock(reg)
    expect(block).toContain('- [prose] （无文件）: 测量 1')
    expect(block.split('\n')).toHaveLength(1 + 5 + 1)
    expect(block).toContain('… 另有 3 条未列出（有界摘要）')
  })
})

describe('adaptive stops 细项', () => {
  it('parsePositiveInt 边界：空白、前导 0、小数、负数、非安全整数都无效；非法 patience 回落默认', () => {
    expect(
      parseAdaptiveStopHints({
        [ADAPTIVE_STOP_PATIENCE_ENV]: ' 3 ',
        [ADAPTIVE_STOP_TOKEN_HINT_ENV]: ' 100 ',
        [ADAPTIVE_STOP_TIME_HINT_ENV]: ' 5000 ',
      }),
    ).toEqual({ patience: 3, tokenHint: 100, timeHintMs: 5000 })
    for (const bad of ['0', '01', '1.5', '-1', 'abc', '1e3', '9'.repeat(20), '   ']) {
      expect(
        parseAdaptiveStopHints({
          [ADAPTIVE_STOP_PATIENCE_ENV]: bad,
          [ADAPTIVE_STOP_TOKEN_HINT_ENV]: bad,
          [ADAPTIVE_STOP_TIME_HINT_ENV]: bad,
        }),
      ).toEqual({ patience: ADAPTIVE_STOP_DEFAULT_PATIENCE })
    }
  })

  it('patience < 1 回落到默认 5；当前 skill 需至少 5 条测量', () => {
    const four = Array.from({ length: 4 }, (_, i) =>
      record({
        id: `r${i}`,
        timestamp: `2026-12-18T00:0${i}:00Z`,
        baselineTokens: [100],
        postTokens: [100],
      }),
    )
    expect(detectAdaptiveStops(four, { patience: 0, tokenHint: 1 })).toEqual([])
    const five = [
      ...four,
      record({
        id: 'r4',
        timestamp: '2026-12-18T00:04:00Z',
        baselineTokens: [100],
        postTokens: [100],
      }),
    ]
    const out = detectAdaptiveStops(five, { patience: 0, tokenHint: 1 })
    expect(out).toHaveLength(1)
    expect(out[0]!.patience).toBe(ADAPTIVE_STOP_DEFAULT_PATIENCE)
  })

  it('累计覆盖全部记录（含 recent 之前的）；空数组测为 0 计入 measured；单侧缺席计 unmeasured', () => {
    const recs = [
      record({
        id: 'old',
        timestamp: '2026-12-17T00:00:00Z',
        verdict: 'improved',
        baselineTokens: [10],
        postTokens: [20],
        baselineDurations: [5],
        postDurations: [5],
      }),
      record({
        id: 'a',
        timestamp: '2026-12-18T00:00:00Z',
        verdict: 'inconclusive',
        baselineTokens: [],
        postTokens: [],
        baselineDurations: [0],
        postDurations: [0],
      }),
      record({
        id: 'b',
        timestamp: '2026-12-18T00:01:00Z',
        verdict: 'regressed',
        baselineTokens: [10],
        postTokens: undefined,
        baselineDurations: undefined,
        postDurations: [7],
      }),
    ]
    const out = detectAdaptiveStops(recs, { patience: 2, tokenHint: 25, timeHintMs: 9 })
    expect(out).toHaveLength(1)
    const s = out[0]!
    expect(s).toMatchObject({
      skillName: 'safe-coding',
      patience: 2,
      recentCount: 2,
      recentNonImproved: 2,
      lastTimestamp: '2026-12-18T00:01:00Z',
      tokensKnown: 30,
      tokensMeasured: 2,
      tokensUnmeasured: 1,
      timeMsKnown: 10,
      timeMeasured: 2,
      timeUnmeasured: 1,
      exceeded: [
        { axis: 'tokens', known: 30, hint: 25 },
        { axis: 'time', known: 10, hint: 9 },
      ],
    })
  })

  it('hints 仅设 time：不触发 tokens 轴；时间未测得或为 0 不能 exceeded；已知恰好等于阈值不 exceeded', () => {
    const base = [
      record({ id: 'a', timestamp: '2026-12-18T00:00:00Z', verdict: 'inconclusive' }),
      record({ id: 'b', timestamp: '2026-12-18T00:01:00Z', verdict: 'inconclusive' }),
    ]
    expect(detectAdaptiveStops(base, { patience: 2, tokenHint: 1 })).toEqual([])
    const withTime = [
      record({
        id: 'a',
        timestamp: '2026-12-18T00:00:00Z',
        verdict: 'inconclusive',
        baselineTokens: [100],
        postTokens: [100],
        baselineDurations: [5],
        postDurations: [5],
      }),
      record({
        id: 'b',
        timestamp: '2026-12-18T00:01:00Z',
        verdict: 'inconclusive',
        baselineTokens: [100],
        postTokens: [100],
        baselineDurations: [5],
        postDurations: [5],
      }),
    ]
    // 时间阈值 20：known 20 不严格超过
    expect(detectAdaptiveStops(withTime, { patience: 2, timeHintMs: 20 })).toEqual([])
    const out = detectAdaptiveStops(withTime, { patience: 2, timeHintMs: 19 })
    expect(out[0]!.exceeded).toEqual([{ axis: 'time', known: 20, hint: 19 }])
    // 零耗时（空数组）计入 measured 但 known 0
    const zeroTime = [
      record({
        id: 'a',
        timestamp: '2026-12-18T00:00:00Z',
        baselineDurations: [],
        postDurations: [],
      }),
      record({
        id: 'b',
        timestamp: '2026-12-18T00:01:00Z',
        baselineDurations: [],
        postDurations: [],
      }),
    ]
    expect(detectAdaptiveStops(zeroTime, { patience: 2, timeHintMs: 1 })).toEqual([])
  })

  it('多 skill 分别判定并按 lastTimestamp 降序 / skillName 升序排序；重复 id 取最新', () => {
    const mk = (id: string, skill: string, ts: string, tokens = 100) =>
      record({
        id,
        skillName: skill,
        timestamp: ts,
        verdict: 'inconclusive',
        baselineTokens: [tokens],
        postTokens: [0],
      })
    const recs = [
      mk('a1', 'alpha', '2026-12-18T00:00:00Z'),
      mk('a2', 'alpha', '2026-12-18T00:01:00Z'),
      mk('b1', 'beta', '2026-12-18T00:03:00Z'),
      mk('b2', 'beta', '2026-12-18T00:02:00Z'),
      mk('c1', 'gamma', '2026-12-18T00:05:00Z'),
      mk('c2', 'gamma', '2026-12-18T00:04:00Z'),
      // 重复 id：较早的 improved 被较晚的 regressed 覆盖 ⇒ 最近两次都不是 improved
      record({
        id: 'z',
        skillName: 'delta',
        timestamp: '2026-12-18T00:00:00Z',
        verdict: 'improved',
        baselineTokens: [1000],
        postTokens: [0],
      }),
      record({
        id: 'z',
        skillName: 'delta',
        timestamp: '2026-12-18T00:06:00Z',
        verdict: 'regressed',
        baselineTokens: [1000],
        postTokens: [0],
      }),
      mk('z2', 'delta', '2026-12-18T00:07:00Z', 1000),
    ]
    const out = detectAdaptiveStops(recs, { patience: 2, tokenHint: 10 })
    expect(out.map((s) => s.skillName)).toEqual(['delta', 'gamma', 'beta', 'alpha'])
    expect(out[0]!.tokensKnown).toBe(2000)
    // 同 lastTimestamp 按 skillName 升序
    const tie = [
      mk('x1', 'zeta', '2026-12-18T01:00:00Z'),
      mk('x2', 'zeta', '2026-12-18T01:00:00Z'),
      mk('y1', 'beta', '2026-12-18T01:00:00Z'),
      mk('y2', 'beta', '2026-12-18T01:00:00Z'),
    ]
    expect(detectAdaptiveStops(tie, { patience: 2, tokenHint: 1 }).map((s) => s.skillName)).toEqual(
      ['beta', 'zeta'],
    )
  })

  it('两阈值皆未设返回空（即使 hints 只有 patience）', () => {
    expect(detectAdaptiveStops([], { patience: 1 })).toEqual([])
  })
})
