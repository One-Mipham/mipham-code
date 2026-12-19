import { describe, it, expect } from 'vitest'
import { inspectActivation, type ActivationSample } from '../../src/core/crsi-activation'
import type { ToolRule } from '../../src/core/rule-engine'

const rule = (id: string, match: (p: Record<string, unknown>) => boolean): ToolRule =>
  ({
    id,
    toolName: 'Bash',
    category: 'tool-params',
    match,
    fix: (p) => ({ modified: p }),
    source: 'managed',
    enabled: true,
  }) as ToolRule

describe('inspectActivation 细项', () => {
  it('全部命中 ⇒ firing；无样本 ⇒ missing；孤儿样本 ⇒ unknown', () => {
    const rules = [rule('a', () => true), rule('b', () => true), rule('c', () => true)]
    const samples: ActivationSample[] = [
      { ruleId: 'a', params: {} },
      { ruleId: 'b', params: {} },
      { ruleId: 'ghost', params: {} },
    ]
    const r = inspectActivation(rules, samples)
    expect(r).toEqual({
      firing: ['a', 'b'],
      dormant: [],
      missing: ['c'],
      unknown: ['ghost'],
    })
  })

  it('同规则多样本：任一条命中即 firing；全不命中 ⇒ dormant；未匹配项也保留在 unknown', () => {
    const rules = [rule('multi', (p) => p.ok === true), rule('never', () => false)]
    const samples: ActivationSample[] = [
      { ruleId: 'multi', params: { ok: false } },
      { ruleId: 'multi', params: { ok: true } },
      { ruleId: 'never', params: {} },
      { ruleId: 'undefined-rule', params: {} },
    ]
    const r = inspectActivation(rules, samples)
    expect(r.firing).toEqual(['multi'])
    expect(r.dormant).toEqual(['never'])
    expect(r.missing).toEqual([])
    expect(r.unknown).toEqual(['undefined-rule'])
  })

  it('空规则/空样本组合', () => {
    expect(inspectActivation([], [])).toEqual({ firing: [], dormant: [], missing: [], unknown: [] })
    expect(inspectActivation([], [{ ruleId: 'x', params: {} }])).toEqual({
      firing: [],
      dormant: [],
      missing: [],
      unknown: ['x'],
    })
    expect(inspectActivation([rule('a', () => true)], [])).toEqual({
      firing: [],
      dormant: [],
      missing: ['a'],
      unknown: [],
    })
  })

  it('样本 params 原样传给 match', () => {
    const seen: Array<Record<string, unknown>> = []
    const r = inspectActivation(
      [rule('spy', (p) => (seen.push(p), true))],
      [{ ruleId: 'spy', params: { command: 'x' } }],
    )
    expect(r.firing).toEqual(['spy'])
    expect(seen).toEqual([{ command: 'x' }])
  })
})
