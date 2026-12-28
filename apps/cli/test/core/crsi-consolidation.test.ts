import { describe, it, expect } from 'vitest'
import {
  collectConsolidationCandidates,
  computeConsolidationSelection,
  extractToolCallFacts,
  mineConsolidation,
  renderConsolidationReport,
} from '../../src/core/crsi-consolidation'
import { interruptedCallNotice, type SessionEvent } from '../../src/core/session-log'
import type { SessionInsightsInput } from '../../src/core/session-insights'
import type { ImprovementRecord } from '../../src/core/improvement-track'

const session = (name: string, events: SessionEvent[]): SessionInsightsInput => ({ name, events })

const call = (id: string, name: string, at: number): SessionEvent => ({
  type: 'tool/call',
  at,
  id,
  name,
  input: {},
})

const result = (id: string, success: boolean, content: string, at: number): SessionEvent => ({
  type: 'tool/result',
  at,
  id,
  result: success ? { success, content } : { success, content: '', error: content },
})

const rec = (id: string, over: Partial<ImprovementRecord> = {}): ImprovementRecord =>
  ({
    timestamp: '2026-12-28T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [60],
    postScores: [70],
    deltaMean: 10,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    id,
    ...over,
  }) as ImprovementRecord

describe('extractToolCallFacts', () => {
  it('配对 tool/call 与 tool/result（成功 / 失败 / 未知）；旧日志退回 tool_use 块', () => {
    const inputs = [
      session('a.jsonl', [
        call('c1', 'Read', 1),
        result('c1', true, 'hello', 2),
        call('c2', 'Bash', 3),
        result('c2', false, 'exit 1', 4),
        call('c3', 'Grep', 5),
        {
          type: 'tool/result',
          at: 6,
          id: 'c3',
          result: { success: false, content: interruptedCallNotice() },
        },
      ]),
      session('b.jsonl', [
        {
          type: 'assistant/message',
          at: 1,
          message: {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'u1', name: 'Edit', input: {} }],
          },
        },
        {
          type: 'user/message',
          at: 2,
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'u1', content: 'ok' }],
          },
        },
      ]),
    ]
    const facts = extractToolCallFacts(inputs)
    expect(facts[0]!.map((f) => [f.name, f.outcome, f.resultChars])).toEqual([
      ['Read', 'ok', 5],
      ['Bash', 'fail', 6],
      ['Grep', 'unknown', interruptedCallNotice().length],
    ])
    expect(facts[1]!.map((f) => [f.name, f.outcome])).toEqual([['Edit', 'ok']])
  })
})

describe('mineConsolidation', () => {
  const seqEvents = (prefix: string): SessionEvent[] => [
    call(`${prefix}1`, 'Read', 1),
    result(`${prefix}1`, true, 'aaaa', 2),
    call(`${prefix}2`, 'Grep', 3),
    result(`${prefix}2`, true, 'bb', 4),
    call(`${prefix}3`, 'Edit', 5),
    result(`${prefix}3`, true, 'c', 6),
  ]

  it('挖重复成功工具序列（跨会话）并排除单一工具重复', () => {
    const inputs = [
      session('a.jsonl', [
        ...seqEvents('a'),
        call('a4', 'Bash', 7),
        result('a4', true, 'x', 8),
        call('a5', 'Bash', 9),
        result('a5', true, 'y', 10),
        call('a6', 'Bash', 11),
        result('a6', true, 'z', 12),
      ]),
      session('b.jsonl', seqEvents('b')),
    ]
    const report = mineConsolidation(inputs)
    expect(report.sessions).toBe(2)
    expect(report.calls).toBe(9)
    const tri = report.candidates.find((c) => c.sequence.join('>') === 'Read>Grep>Edit')!
    expect(tri.occurrences).toBe(2)
    expect(tri.sessions).toBe(2)
    expect(tri.callsPerOccurrence).toBe(3)
    expect(tri.avgResultChars).toBe((4 + 2 + 1) / 3)
    // 单一工具重复（Bash×3）只出现在一个会话一次，且窗口内只有一种工具 ⇒ 不成为候选。
    expect(report.candidates.some((c) => c.sequence.every((n) => n === 'Bash'))).toBe(false)
  })

  it('挖恢复调用对（失败后紧接成功，≥2 次）', () => {
    const mk = (prefix: string): SessionEvent[] => [
      call(`${prefix}1`, 'Bash', 1),
      result(`${prefix}1`, false, 'exit 1', 2),
      call(`${prefix}2`, 'Bash', 3),
      result(`${prefix}2`, true, 'ok', 4),
    ]
    const report = mineConsolidation([session('a', mk('a')), session('b', mk('b'))])
    expect(report.recoveries).toEqual([
      { failedTool: 'Bash', recoveredBy: 'Bash', count: 2, sessions: 2 },
    ])
  })

  it('无可重复序列 / 恢复对 ⇒ 空数组且总计为 0', () => {
    const report = mineConsolidation([
      session('a', [call('c1', 'Read', 1), result('c1', true, 'x', 2)]),
    ])
    expect(report.candidates).toEqual([])
    expect(report.recoveries).toEqual([])
    expect(report.candidateTotal).toBe(0)
    expect(report.recoveryTotal).toBe(0)
  })

  it('collectConsolidationCandidates 透传跳过计数', () => {
    const r = collectConsolidationCandidates({
      inputs: [],
      skippedFiles: 2,
      skippedLines: 3,
    })
    expect(r.skippedFiles).toBe(2)
    expect(r.skippedLines).toBe(3)
    expect(r.report.sessions).toBe(0)
  })
})

describe('computeConsolidationSelection', () => {
  it('按成本降 + 成功率保持/提升分类；token 缺席记未测得', () => {
    const records = [
      rec('win', {
        baselineTokens: [100, 100],
        postTokens: [80, 90],
        verdict: 'improved',
      }),
      rec('gain', {
        baselineTokens: [100],
        postTokens: [120],
        verdict: 'improved',
      }),
      rec('cheap-reg', {
        baselineTokens: [100],
        postTokens: [80],
        verdict: 'regressed',
      }),
      rec('flat', {
        baselineTokens: [],
        postTokens: [],
        verdict: 'inconclusive',
      }),
      rec('notok', {
        baselineTokens: [100],
        postTokens: [90],
        verdict: 'inconclusive',
      }),
    ]
    const sel = computeConsolidationSelection(records)
    expect(sel.records).toBe(5)
    expect(sel.measurable).toBe(4)
    expect(sel.tokenUnmeasured).toBe(1)
    expect(sel.consolidationWins).toBe(2) // win + notok
    expect(sel.gainWithoutCostDrop).toBe(1)
    expect(sel.cheaperRegressed).toBe(1)
    const win = sel.rows.find((r) => r.recordId === 'win')!
    expect(win.tokenDeltaPct).toBeCloseTo(-15)
    expect(win.class).toBe('consolidation-win')
    // 空数组的 token 读数按未测得，不补 0。
    expect(sel.rows.find((r) => r.recordId === 'notok')!.baselineTokens).toBe(100)
  })
})

describe('renderConsolidationReport', () => {
  const mining = mineConsolidation([
    session('a', [
      call('a1', 'Read', 1),
      result('a1', true, 'abc', 2),
      call('a2', 'Edit', 3),
      result('a2', true, 'de', 4),
      call('a3', 'Bash', 5),
      result('a3', false, 'err', 6),
      call('a4', 'Bash', 7),
      result('a4', true, 'ok', 8),
    ]),
    session('b', [
      call('b1', 'Read', 1),
      result('b1', true, 'abc', 2),
      call('b2', 'Edit', 3),
      result('b2', true, 'de', 4),
      call('b3', 'Bash', 5),
      result('b3', false, 'err', 6),
      call('b4', 'Bash', 7),
      result('b4', true, 'ok', 8),
    ]),
  ])

  it('渲染候选表、恢复对与台账选择', () => {
    const out = renderConsolidationReport(
      mining,
      computeConsolidationSelection([
        rec('w', { baselineTokens: [100], postTokens: [90], verdict: 'improved' }),
      ]),
      { skippedFiles: 1, skippedLines: 2 },
    )
    expect(out).toContain('### 🧩 巩固打包（Robota-RSI，只读 · 未判定）')
    expect(out).toContain('Read → Edit')
    expect(out).toContain('`Bash` 失败 → `Bash` 成功 × 2（2 会话）')
    expect(out).toContain('consolidation-win 1')
    expect(out).toContain('跳过文件 1 · 行 2')
  })

  it('空输入与无 token 记录明说未测得', () => {
    const out = renderConsolidationReport(
      mineConsolidation([]),
      computeConsolidationSelection([rec('x')]),
    )
    expect(out).toContain('未发现重复成功序列')
    expect(out).toContain('未发现重复恢复调用对')
    expect(out).toContain('暂无两臂 token 齐全的可计记录')
  })
})
