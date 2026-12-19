import { describe, it, expect } from 'vitest'
import { MANAGED_RULES } from '../../src/core/crsi-managed-rules'

const RULE_ID = 'managed-tool-params-dangerous-commands'

describe('MANAGED_RULES 行为细项', () => {
  it('危险命令命中；安全命令与空参不命中；错类型 command 按空串', () => {
    const rule = MANAGED_RULES.find((r) => r.id === RULE_ID)!
    expect(rule.source).toBe('managed')
    expect(rule.enabled).toBe(true)
    expect(rule.toolName).toBe('Bash')
    expect(rule.category).toBe('tool-params')
    expect(rule.match({ command: 'rm -rf /' })).toBe(true)
    expect(rule.match({ command: 'git reset --hard HEAD~1' })).toBe(true)
    expect(rule.match({ command: 'chmod 777 x' })).toBe(true)
    expect(rule.match({ command: 'ls -la' })).toBe(false)
    expect(rule.match({})).toBe(false)
    expect(rule.match({ command: 42 })).toBe(false)
    expect(rule.match({ command: null })).toBe(false)
  })

  it('dangerouslyDisableSandbox 为真时放行；假值不豁免', () => {
    const rule = MANAGED_RULES.find((r) => r.id === RULE_ID)!
    expect(rule.match({ command: 'rm -rf /', dangerouslyDisableSandbox: true })).toBe(false)
    expect(rule.match({ command: 'rm -rf /', dangerouslyDisableSandbox: 1 })).toBe(false)
    expect(rule.match({ command: 'rm -rf /', dangerouslyDisableSandbox: false })).toBe(true)
    expect(rule.match({ command: 'rm -rf /', dangerouslyDisableSandbox: 0 })).toBe(true)
    expect(rule.match({ command: 'rm -rf /', dangerouslyDisableSandbox: '' })).toBe(true)
  })

  it('fix 原样返回参数并给出带逃生口说明的 warning', () => {
    const rule = MANAGED_RULES.find((r) => r.id === RULE_ID)!
    const params = { command: 'rm -rf /', x: 1 }
    const res = rule.fix(params)
    expect(res.modified).toBe(params)
    expect(res.warning).toContain('危险命令')
    expect(res.warning).toContain('dangerouslyDisableSandbox: true')
  })

  it('id 唯一且每个内置规则都启用了 source=managed', () => {
    const ids = MANAGED_RULES.map((r) => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(MANAGED_RULES.every((r) => r.source === 'managed' && r.enabled === true)).toBe(true)
    expect(ids).toContain(RULE_ID)
  })
})
