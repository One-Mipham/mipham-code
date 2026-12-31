import { describe, it, expect } from 'vitest'
import {
  renderRuleReplayReport,
  replayRulesOnSessions,
  type ReplayRule,
} from '../../src/core/crsi-rule-replay'
import type { SessionEvent } from '../../src/core/session-log'

function call(id: string, name: string, input: Record<string, unknown>): SessionEvent {
  return { type: 'tool/call', at: 1, id, name, input }
}
function result(id: string, success: boolean, extra: Record<string, unknown> = {}): SessionEvent {
  return {
    type: 'tool/result',
    at: 2,
    id,
    result: { success, content: '', ...extra } as never,
  }
}

const dangerous: ReplayRule = {
  id: 'managed-danger',
  toolName: 'Bash',
  enabled: true,
  match: (p) => String(p.command ?? '').includes('rm -rf'),
}

describe('crsi-rule-replay', () => {
  it('Reopen = 命中历史失败调用；误报 = 命中历史成功调用；保护面/漏检计数正确', () => {
    const events: SessionEvent[] = [
      call('c1', 'Bash', { command: 'rm -rf /' }),
      result('c1', false),
      call('c2', 'Bash', { command: 'rm -rf /' }),
      result('c2', true),
      call('c3', 'Bash', { command: 'ls' }),
      result('c3', false),
      call('c4', 'Bash', { command: 'pwd' }),
      result('c4', true),
      call('c5', 'Read', { path: 'x' }),
      result('c5', true),
    ]
    const report = replayRulesOnSessions([{ name: 's', events }], [dangerous])
    expect(report.measured).toBe(true)
    expect(report.totalCalls).toBe(5)
    expect(report.failedCalls).toBe(2)
    expect(report.succeededCalls).toBe(3)
    expect(report.rules[0]).toMatchObject({ matched: 2, reopen: 1, falseAlarms: 1 })
    expect(report.failedMatchedByAnyRule).toBe(1)
    expect(report.failedMissedByRules).toBe(1)
    expect(report.protectUnaffected).toBe(2)
  })

  it('未知结果（outcome unknown / notRun）不计入失败或成功', () => {
    const events: SessionEvent[] = [
      call('c1', 'Bash', { command: 'rm -rf /' }),
      result('c1', false, { outcome: 'unknown' }),
      call('c2', 'Bash', { command: 'ls' }),
      result('c2', false, { notRun: true }),
    ]
    const report = replayRulesOnSessions([{ name: 's', events }], [dangerous])
    expect(report.totalCalls).toBe(2)
    expect(report.unknownOutcomeCalls).toBe(2)
    expect(report.failedCalls).toBe(0)
    expect(report.succeededCalls).toBe(0)
    expect(report.rules[0]!.matched).toBe(1)
    expect(report.rules[0]!.reopen).toBe(0)
    expect(report.rules[0]!.falseAlarms).toBe(0)
  })

  it('停用规则不参与计数；match 抛错视为不命中', () => {
    const disabled: ReplayRule = { ...dangerous, id: 'off', enabled: false }
    const thrower: ReplayRule = {
      id: 'throws',
      toolName: 'Bash',
      enabled: true,
      match: () => {
        throw new Error('boom')
      },
    }
    const events: SessionEvent[] = [
      call('c1', 'Bash', { command: 'rm -rf /' }),
      result('c1', false),
    ]
    const report = replayRulesOnSessions([{ name: 's', events }], [disabled, thrower])
    expect(report.rules[0]).toMatchObject({ matched: 0, reopen: 0, falseAlarms: 0 })
    expect(report.rules[1]).toMatchObject({ matched: 0, reopen: 0, falseAlarms: 0 })
    expect(report.failedMissedByRules).toBe(1)
    expect(report.protectUnaffected).toBe(0)
  })

  it('没有成对调用 ⇒ 未测得；渲染明说未测得', () => {
    const report = replayRulesOnSessions(
      [{ name: 's', events: [call('c1', 'Bash', { command: 'ls' })] }],
      [dangerous],
    )
    expect(report.measured).toBe(false)
    expect(report.reason).toMatch(/未测得/)
    const text = renderRuleReplayReport({ report, skippedFiles: 1, skippedLines: 2 })
    expect(text).toContain('规则离线回放')
    expect(text).toContain('未测得')
  })

  it('渲染包含规则行、跳过计数与只读声明', () => {
    const events: SessionEvent[] = [
      call('c1', 'Bash', { command: 'rm -rf /' }),
      result('c1', false),
      call('c2', 'Bash', { command: 'pwd' }),
      result('c2', true),
    ]
    const report = replayRulesOnSessions([{ name: 's', events }], [dangerous])
    const text = renderRuleReplayReport({ report, skippedFiles: 1, skippedLines: 0 })
    expect(text).toContain('Reopen / Protect')
    expect(text).toContain('managed-danger [Bash]: 匹配 1 · Reopen 1 · 误报 0')
    expect(text).toContain('跳过: 1 个文件')
    expect(text).toContain('不进闸门')
  })
})
