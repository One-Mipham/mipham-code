import { describe, it, expect } from 'vitest'
import type { SessionEvent } from '../../src/core/session-log'
import { interruptedCallNotice } from '../../src/core/session-log'
import type { ClassifierRulingRecord } from '../../src/core/permission-audit'
import type { UsageSummary } from '../../src/core/usage-tracker'
import {
  foldUsageSnapshots,
  formatAuditSummary,
  rulingsInWindow,
  summarizeAudit,
} from '../../src/core/audit-export'

/**
 * `/audit export` 的报告体。纯函数：会话说它记了什么，就写什么 —— 不补、不猜。
 *
 * 计数规则与 `session-insights` 相同：`messageToEvents` 只在消息里**只有一个**
 * tool 块时才拆成 `tool/call` / `tool/result`，多块的一轮留在 message 里。
 * 只数事件类型会漏掉一半工具调用；两种形状都要数。
 */

const T0 = 1_700_000_000_000

const usage = (overrides: Partial<UsageSummary> = {}): UsageSummary => ({
  apiInputTokens: 1000,
  apiOutputTokens: 500,
  apiCacheReadTokens: 2000,
  apiCacheWriteTokens: 100,
  estimatedTokens: 0,
  tools: {},
  ...overrides,
})

const meta = () => ({
  id: 'sess-1',
  name: 'demo',
  provider: 'test',
  model: 'model',
  cwd: '/work/proj',
  version: '0.0.0',
  generatedAt: '2026-12-05T10:00:00.000Z',
})

const ruling = (at: string, verdict: 'allow' | 'deny' = 'allow'): ClassifierRulingRecord => ({
  at,
  mode: 'auto',
  tool: 'Bash',
  verdict,
  // The classifier's verdict and the level that finally took effect are two
  // different fields; the fixtures only care about the verdict.
  level: 'ask',
})

describe('summarizeAudit — 工具统计', () => {
  const events: SessionEvent[] = [
    {
      type: 'session/start',
      at: T0,
      sessionId: 'sess-1',
      provider: 'test',
      model: 'model',
      permissionMode: 'acceptEdits',
    },
    { type: 'tool/call', at: T0 + 10, id: 'a', name: 'Read', input: { file_path: '/x' } },
    {
      type: 'tool/result',
      at: T0 + 20,
      id: 'a',
      result: { success: false, content: '', error: 'denied' },
    },
    {
      type: 'assistant/message',
      at: T0 + 30,
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: {} }],
      },
    },
    {
      type: 'user/message',
      at: T0 + 40,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'b', content: 'boom', is_error: true }],
      },
    },
    {
      type: 'tool/result',
      at: T0 + 50,
      id: 'c',
      result: { success: false, content: interruptedCallNotice() },
    },
  ]

  it('两种事件形状都数；失败按 id 归到工具名', () => {
    const report = summarizeAudit({
      events,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })

    expect(report.session.events).toBe(events.length)
    expect(report.messages).toEqual({ user: 1, assistant: 1 })
    expect(report.tools.calls).toBe(2)
    expect(report.tools.failures).toBe(2)
    expect(report.tools.unknownOutcome).toBe(1)
    expect(report.tools.byName).toEqual([
      { name: 'Bash', calls: 1, failures: 1 },
      { name: 'Read', calls: 1, failures: 1 },
    ])
  })

  it('子代理直调路径的 tool/outcome 也计为调用，未知结果单列', () => {
    const direct: SessionEvent[] = [
      {
        type: 'session/start',
        at: T0,
        sessionId: 'sess-1',
        provider: 'test',
        model: 'model',
        permissionMode: 'acceptEdits',
      },
      { type: 'tool/intent', at: T0 + 5, id: 'sub:1', name: 'Bash', input: {} },
      { type: 'tool/outcome', at: T0 + 10, id: 'sub:1', name: 'Bash', success: true },
      { type: 'tool/intent', at: T0 + 15, id: 'sub:2', name: 'Edit', input: {} },
      { type: 'tool/outcome', at: T0 + 20, id: 'sub:2', name: 'Edit', success: false },
      { type: 'tool/intent', at: T0 + 25, id: 'sub:3', name: 'Write', input: {} },
      {
        type: 'tool/outcome',
        at: T0 + 30,
        id: 'sub:3',
        name: 'Write',
        success: false,
        outcome: 'unknown',
      },
    ]

    const report = summarizeAudit({
      events: direct,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })

    expect(report.tools.calls).toBe(3)
    expect(report.tools.failures).toBe(1)
    expect(report.tools.unknownOutcome).toBe(1)
    expect(report.tools.byName).toEqual([
      { name: 'Bash', calls: 1, failures: 0 },
      { name: 'Edit', calls: 1, failures: 1 },
      { name: 'Write', calls: 1, failures: 0 },
    ])
  })

  it('起止时间取首个/末个有效时间戳', () => {
    const report = summarizeAudit({
      events,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })
    expect(report.session.startedAt).toBe(new Date(T0).toISOString())
    expect(report.session.endedAt).toBe(new Date(T0 + 50).toISOString())
  })

  it('无会话日志时如实给空集，不编造 0 之外的结论', () => {
    const report = summarizeAudit({
      events: [],
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })
    expect(report.session.startedAt).toBeNull()
    expect(report.session.endedAt).toBeNull()
    expect(report.tools.calls).toBe(0)
    expect(report.tools.byName).toEqual([])
  })
})

describe('summarizeAudit — 权限裁决与成本原样带出', () => {
  it('裁决列表原样带上（含 reason），不做二次解释', () => {
    const rulings = [
      ruling('2026-12-05T09:00:00.000Z', 'allow'),
      ruling('2026-12-05T09:00:01.000Z', 'deny'),
    ]
    const report = summarizeAudit({
      events: [],
      rulings,
      usage: usage(),
      cost: { kind: 'ok', amount: 0.5, currency: 'USD' },
      meta: meta(),
    })
    expect(report.permission.rulings).toEqual(rulings)
  })

  it('成本结果原样带出（ok / no-price / incomplete 不折叠成同一个值）', () => {
    const base = { events: [], rulings: [], usage: usage(), meta: meta() }
    expect(
      summarizeAudit({ ...base, cost: { kind: 'ok', amount: 0.5, currency: 'USD' } }).cost,
    ).toEqual({ kind: 'ok', amount: 0.5, currency: 'USD' })
    expect(summarizeAudit({ ...base, cost: { kind: 'no-price' } }).cost).toEqual({
      kind: 'no-price',
    })
    expect(
      summarizeAudit({ ...base, cost: { kind: 'incomplete', missing: ['cacheReadPerM'] } }).cost,
    ).toEqual({ kind: 'incomplete', missing: ['cacheReadPerM'] })
  })
})

describe('rulingsInWindow — 只带出本次会话窗口内的裁决', () => {
  const at = (iso: string) => ruling(iso, 'allow')

  it('两端都含（会话第一秒与最后一秒的裁决不掉）', () => {
    const from = Date.parse('2026-12-05T09:00:00.000Z')
    const to = Date.parse('2026-12-05T10:00:00.000Z')
    const inWindow = rulingsInWindow(
      [
        at('2026-12-05T08:59:59.999Z'),
        at('2026-12-05T09:00:00.000Z'),
        at('2026-12-05T10:00:00.000Z'),
        at('2026-12-05T10:00:00.001Z'),
      ],
      from,
      to,
    )
    expect(inWindow.map((r) => r.at)).toEqual([
      '2026-12-05T09:00:00.000Z',
      '2026-12-05T10:00:00.000Z',
    ])
  })

  it('时间戳无法解析的裁决不带出（说不清它属于哪次会话）', () => {
    expect(rulingsInWindow([at('not-a-date')], 0, Date.now())).toEqual([])
  })
})

describe('formatAuditSummary', () => {
  const report = summarizeAudit({
    events: [
      { type: 'session/start', at: T0, sessionId: 'sess-1', provider: 'test', model: 'model' },
    ],
    rulings: [
      ruling('2026-12-05T09:00:00.000Z', 'allow'),
      ruling('2026-12-05T09:00:01.000Z', 'allow'),
      ruling('2026-12-05T09:00:02.000Z', 'deny'),
    ],
    usage: usage(),
    cost: { kind: 'ok', amount: 0.5, currency: 'USD' },
    meta: meta(),
  })

  it('给出会话、工具、裁决计数、用量、费用与文件路径', () => {
    const out = formatAuditSummary(report, '/tmp/audit.json')
    expect(out).toContain('demo')
    expect(out).toContain('test/model')
    expect(out).toContain('0 calls')
    expect(out).toContain('2 allowed')
    expect(out).toContain('1 denied')
    expect(out).toContain('$0.5')
    expect(out).toContain('/tmp/audit.json')
  })

  it('成本算不出来时说清是哪种“算不出”，不印 0', () => {
    const noPrice = summarizeAudit({
      events: [],
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })
    expect(formatAuditSummary(noPrice, '/tmp/a.json')).toContain('no prices configured')
    expect(formatAuditSummary(noPrice, '/tmp/a.json')).not.toContain('$0')
  })

  it('点名裁决台账只覆盖分类器裁决（手动批准不在其中）', () => {
    const out = formatAuditSummary(report, '/tmp/audit.json')
    expect(out).toContain('classifier')
  })
})

describe('报告可以来自「没有本进程用量」的来源（磁盘日志）', () => {
  const base = {
    events: [{ type: 'session/start' as const, at: T0, sessionId: 'sess-1' }],
    rulings: [],
    meta: meta(),
  }

  it('usage=null 原样保留（「没测」不是 0）', () => {
    const report = summarizeAudit({ ...base, usage: null, cost: { kind: 'unavailable' } })
    expect(report.usage).toBeNull()
  })

  it('用量未测时说明是「没测」，不印 input 0', () => {
    const report = summarizeAudit({ ...base, usage: null, cost: { kind: 'unavailable' } })
    const out = formatAuditSummary(report, '/tmp/a.json')
    expect(out).toContain('not measured')
    expect(out).not.toContain('input 0')
  })

  it('成本 unavailable 与 no-price / file-error 分开表达，不印 $0', () => {
    const report = summarizeAudit({
      ...base,
      usage: null,
      cost: { kind: 'unavailable', reason: 'no live engine' },
    })
    const out = formatAuditSummary(report, '/tmp/a.json')
    expect(out).toContain('unavailable')
    expect(out).toContain('no live engine')
    expect(out).not.toContain('$0')
  })
})

describe('foldUsageSnapshots — 跨引擎代的用量', () => {
  const start = (at: number): SessionEvent => ({
    type: 'session/start',
    at,
    sessionId: 'sess-1',
    provider: 'test',
    model: 'model',
  })

  it('每代取最后一张快照再相加：同代内是累计值，相加会重复计', () => {
    const events: SessionEvent[] = [
      start(T0),
      {
        type: 'usage/snapshot',
        at: T0 + 10,
        usage: usage({
          apiInputTokens: 100,
          apiOutputTokens: 50,
          apiCacheReadTokens: 10,
          apiCacheWriteTokens: 5,
          tools: { Read: { inputTokens: 100, outputTokens: 50, calls: 1 } },
        }),
      },
      {
        type: 'usage/snapshot',
        at: T0 + 20,
        usage: usage({
          apiInputTokens: 200,
          apiOutputTokens: 80,
          apiCacheReadTokens: 10,
          apiCacheWriteTokens: 5,
          tools: { Read: { inputTokens: 200, outputTokens: 80, calls: 2 } },
        }),
      },
      start(T0 + 1000),
      {
        type: 'usage/snapshot',
        at: T0 + 1010,
        usage: usage({
          apiInputTokens: 300,
          apiOutputTokens: 20,
          apiCacheReadTokens: 0,
          apiCacheWriteTokens: 0,
          tools: {},
        }),
      },
    ]

    const folded = foldUsageSnapshots(events)
    if (!folded) throw new Error('unreachable')
    expect(folded.usage).toMatchObject({
      apiInputTokens: 500, // 200 (last of gen 1) + 300, not 100+200+300
      apiOutputTokens: 100,
      apiCacheReadTokens: 10,
      apiCacheWriteTokens: 5,
    })
    expect(folded.usage.tools.Read).toEqual({ inputTokens: 200, outputTokens: 80, calls: 2 })
    expect(folded).toMatchObject({ measuredGenerations: 2, generations: 2 })
  })

  it('有引擎代却没写快照：measurable 的代少于日志里的代', () => {
    const events: SessionEvent[] = [
      start(T0),
      { type: 'usage/snapshot', at: T0 + 5, usage: usage({ apiInputTokens: 10 }) },
      start(T0 + 1000),
    ]
    const folded = foldUsageSnapshots(events)
    if (!folded) throw new Error('unreachable')
    expect(folded).toMatchObject({ measuredGenerations: 1, generations: 2 })
    expect(folded.usage.apiInputTokens).toBe(10)
  })

  it('没有任何快照：返回 null，而不是全 0 的用量', () => {
    expect(foldUsageSnapshots([start(T0)])).toBeNull()
    expect(foldUsageSnapshots([])).toBeNull()
  })
})

describe('summarizeAudit — 用量快照不算会话事件', () => {
  it('快照不进 session.events：它记的是读数，不是发生过的事', () => {
    const events: SessionEvent[] = [
      {
        type: 'session/start',
        at: T0,
        sessionId: 'sess-1',
        provider: 'test',
        model: 'model',
      },
      { type: 'usage/snapshot', at: T0 + 1, usage: usage() },
      { type: 'tool/call', at: T0 + 2, id: 'a', name: 'Read', input: {} },
    ]
    const report = summarizeAudit({
      events,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })
    expect(report.session.events).toBe(2)
    expect(report.tools.calls).toBe(1)
  })
})

describe('summarizeAudit — 会话费用帽状态', () => {
  const events: SessionEvent[] = [
    { type: 'session/start', at: T0, sessionId: 'sess-1', provider: 'test', model: 'model' },
  ]
  const budget = {
    limit: 5,
    currency: 'USD' as const,
    spent: 1.5,
    remaining: 3.5,
    exceeded: false,
  }

  it('给了预算状态就原样带出（报告里能看到帽子用掉多少）', () => {
    const report = summarizeAudit({
      events,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      budget,
      meta: meta(),
    })
    expect(report.budget).toEqual(budget)
    expect(formatAuditSummary(report, '/tmp/x.json')).toContain('Cost cap')
  })

  it('没有预算状态就不写这个字段（没配帽子 ≠ 花了 0）', () => {
    const report = summarizeAudit({
      events,
      rulings: [],
      usage: usage(),
      cost: { kind: 'no-price' },
      meta: meta(),
    })
    expect(report).not.toHaveProperty('budget')
    expect(formatAuditSummary(report, '/tmp/x.json')).not.toContain('Cost cap')
  })
})

describe('summarizeAudit — 变更回执（这次会话改了什么、什么能撤回）', () => {
  const base = {
    rulings: [],
    usage: usage(),
    cost: { kind: 'no-price' as const },
    meta: meta(),
  }

  it('写类工具调用两种事件形状都数；读类不算', () => {
    const events: SessionEvent[] = [
      { type: 'tool/call', at: T0, id: 'w1', name: 'Write', input: { file_path: '/repo/a' } },
      {
        type: 'assistant/message',
        at: T0 + 1,
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'e1', name: 'Edit', input: {} },
            { type: 'tool_use', id: 'r1', name: 'Read', input: {} },
            { type: 'tool_use', id: 'b1', name: 'Bash', input: {} },
          ],
        },
      },
    ]
    const report = summarizeAudit({ ...base, events })
    expect(report.changes.fileWrites).toBe(2)
  })

  it('回退与压缩分开计数：回退能还原，压缩不能', () => {
    const events: SessionEvent[] = [
      { type: 'rewind', at: T0, messages: [] },
      { type: 'compaction/summary', at: T0 + 1, summary: 's', replacedCount: 1 },
      { type: 'compaction/rewrite', at: T0 + 2, messages: [] },
    ]
    const report = summarizeAudit({ ...base, events })
    expect(report.changes.rewinds).toBe(1)
    expect(report.changes.compactions).toBe(2)
  })

  it('注入的上下文按来源计数，文本只留摘要，不留正文', () => {
    const events: SessionEvent[] = [
      { type: 'context/inject', at: T0, source: 'rules', text: 'rule set A' },
      { type: 'context/inject', at: T0 + 1, source: 'rules', text: 'rule set A' },
      { type: 'context/inject', at: T0 + 2, source: 'lsp-diagnostics', text: 'diag' },
    ]
    const report = summarizeAudit({ ...base, events })
    const rules = report.instructions.find((i) => i.source === 'rules')
    expect(rules).toMatchObject({ injections: 2, variants: 1 })
    expect(report.instructions.map((i) => i.source)).toEqual(['rules', 'lsp-diagnostics'])
    expect(JSON.stringify(report)).not.toContain('rule set A')
  })

  it('同一来源的文本中途换了，variants 说出这一点（摘要随之更新）', () => {
    const events: SessionEvent[] = [
      { type: 'context/inject', at: T0, source: 'rules', text: 'A' },
      { type: 'context/inject', at: T0 + 1, source: 'rules', text: 'B' },
    ]
    const report = summarizeAudit({ ...base, events })
    const rules = report.instructions[0]!
    expect(rules.variants).toBe(2)
    expect(rules.digest).toHaveLength(16)
  })

  it('人读摘要带出回执与注入行；没有注入就不印空行', () => {
    const withInject: SessionEvent[] = [
      { type: 'tool/call', at: T0, id: 'w1', name: 'Write', input: {} },
      { type: 'rewind', at: T0 + 1, messages: [] },
      { type: 'context/inject', at: T0 + 2, source: 'rules', text: 'A' },
    ]
    const report = summarizeAudit({ ...base, events: withInject })
    const text = formatAuditSummary(report, '/tmp/x.json')
    expect(text).toContain('Changes: 1 file write · 1 rewind')
    expect(text).toContain('Context: rules ×1')

    const empty = summarizeAudit({ ...base, events: [] })
    expect(formatAuditSummary(empty, '/tmp/x.json')).not.toContain('Context:')
  })
})
