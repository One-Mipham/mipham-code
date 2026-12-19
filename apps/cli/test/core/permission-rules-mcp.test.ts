import { describe, it, expect } from 'vitest'
import { compileRule, validateRulePattern, mcpServerPrefix } from '../../src/core/permission-rules'

// Whole-server MCP rules. Two failure modes used to coexist:
//   `mcp__server__*` failed `^\w+$` and was warned as invalid;
//   `mcp__server` passed, compiled to `^mcp__server$`, and could never match
//   `mcp__server__tool` — a silent dead rule (the class 0.85.22 fixed for bare
//   tool names, reached through the `mcp__` exemption).

describe('mcpServerPrefix', () => {
  it('recognizes the bare server form', () => {
    expect(mcpServerPrefix('mcp__forge')).toBe('mcp__forge__')
  })

  it('recognizes the wildcard form', () => {
    expect(mcpServerPrefix('mcp__forge__*')).toBe('mcp__forge__')
  })

  it('lowercases the server segment, matching sanitizeName', () => {
    expect(mcpServerPrefix('mcp__Forge')).toBe('mcp__forge__')
  })

  it('does not treat a full tool name as a server rule', () => {
    expect(mcpServerPrefix('mcp__forge__search')).toBeNull()
  })

  it('ignores non-mcp and malformed names', () => {
    expect(mcpServerPrefix('Bash')).toBeNull()
    expect(mcpServerPrefix('mcp__')).toBeNull()
    expect(mcpServerPrefix('mcp__bad server')).toBeNull()
  })
})

describe('MCP whole-server rules validate and compile to a prefix match', () => {
  it.each(['mcp__forge', 'mcp__forge__*'])('%s is valid', (pattern) => {
    expect(validateRulePattern(pattern)).toBeNull()
  })

  it.each(['mcp__forge', 'mcp__forge__*'])('%s matches every tool on the server', (pattern) => {
    const rule = compileRule(pattern, 'allow')
    expect(rule.invalid).toBeUndefined()
    expect(rule.compiled.test('mcp__forge__search')).toBe(true)
    expect(rule.compiled.test('mcp__forge__write')).toBe(true)
    // Prefix, not substring: a different server sharing the prefix must not match.
    expect(rule.compiled.test('mcp__forge2__search')).toBe(false)
    expect(rule.compiled.test('mcp__other__search')).toBe(false)
  })

  it('a full tool name stays exact', () => {
    const rule = compileRule('mcp__forge__search', 'allow')
    expect(rule.invalid).toBeUndefined()
    expect(rule.compiled.test('mcp__forge__search')).toBe(true)
    expect(rule.compiled.test('mcp__forge__write')).toBe(false)
  })

  it('uppercase server names match the lowercased registered names', () => {
    expect(compileRule('mcp__Forge', 'allow').compiled.test('mcp__forge__search')).toBe(true)
  })
})

// Parameter-scoped MCP rules: `mcp__server__tool(param:value*)` (CC 2.1.352-002).
// Before this, every MCP rule containing a parenthesis was rejected as an
// unsupported parameterised tool, so there was no way to guard one argument of
// an MCP tool without guarding the whole tool.
import { PermissionSystem } from '../../src/core/permission'
import type { ToolDefinition } from '../../src/shared'
import { parseMcpParameterRule, matchMcpParameterRule } from '../../src/core/permission-rules'

function mcpTool(name: string, permission: ToolDefinition['permission'] = 'self'): ToolDefinition {
  return {
    name,
    description: name,
    category: 'system',
    permission,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: '' }),
  }
}

describe('MCP parameterised rules', () => {
  it('parses and validates the documented form', () => {
    expect(validateRulePattern('mcp__github__create_pull_request(repo:acme*)')).toBeNull()
    expect(parseMcpParameterRule('mcp__GitHub__create_pull_request(repo:acme*)')).toEqual({
      toolName: 'mcp__github__create_pull_request',
      param: 'repo',
      pattern: 'acme*',
    })
  })

  it('still rejects malformed MCP parameter rules', () => {
    expect(validateRulePattern('mcp__srv__tool(*)')).toContain('mcp__server__tool(param:value*)')
    expect(validateRulePattern('mcp__srv__tool(repo:)')).not.toBeNull()
    expect(validateRulePattern('mcp__srv__tool(9repo:acme)')).not.toBeNull()
    expect(parseMcpParameterRule('Bash(rm *)')).toBeNull()
  })

  it('matches one parameter by wildcard, and only that tool', () => {
    const pattern = 'mcp__github__create_pull_request(repo:acme*)'
    const tool = 'mcp__github__create_pull_request'
    expect(matchMcpParameterRule(pattern, tool, { repo: 'acme/widgets' })).toBe(true)
    expect(matchMcpParameterRule(pattern, tool, { repo: 'acme' })).toBe(true)
    expect(matchMcpParameterRule(pattern, tool, { repo: 'other/repo' })).toBe(false)
    expect(matchMcpParameterRule(pattern, tool, {})).toBe(false)
    expect(matchMcpParameterRule(pattern, 'mcp__github__create_issue', { repo: 'acme/x' })).toBe(
      false,
    )
    expect(
      matchMcpParameterRule(pattern, 'mcp__other__create_pull_request', { repo: 'acme/x' }),
    ).toBe(false)
  })

  it('deny rule blocks only the matching parameter', () => {
    const ps = new PermissionSystem()
    const tool = mcpTool('mcp__github__create_pull_request')
    ps.deny('mcp__github__create_pull_request(repo:acme*)')

    expect(ps.check(tool, { repo: 'acme/widgets' })).toBe('ask')
    expect(ps.explainDenial(tool, { repo: 'acme/widgets' })).toMatchObject({
      reason: 'deny-rule',
      rulePattern: 'mcp__github__create_pull_request(repo:acme*)',
    })
    expect(ps.check(tool, { repo: 'public/repo' })).toBe('self')
  })

  it('ask rule forces approval only on the matching parameter', () => {
    const ps = new PermissionSystem()
    const tool = mcpTool('mcp__github__create_pull_request')
    ps.ask('mcp__github__create_pull_request(repo:acme*)')

    expect(ps.check(tool, { repo: 'acme/widgets' })).toBe('ask')
    expect(ps.explainDenial(tool, { repo: 'acme/widgets' })).toMatchObject({ reason: 'ask-rule' })
    expect(ps.check(tool, { repo: 'public/repo' })).toBe('self')
  })

  it('allow rule grants only the matching parameter', () => {
    const ps = new PermissionSystem()
    const tool = mcpTool('mcp__github__create_pull_request', 'ask')
    ps.allow('mcp__github__create_pull_request(repo:acme*)')

    expect(ps.check(tool, { repo: 'acme/widgets' })).toBe('bypass')
    expect(ps.check(tool, { repo: 'public/repo' })).toBe('ask')
  })

  it('compiles to the tool name for name-level checks', () => {
    const rule = compileRule('mcp__github__create_pull_request(repo:acme*)', 'deny')
    expect(rule.invalid).toBeUndefined()
    expect(rule.compiled.test('mcp__github__create_pull_request')).toBe(true)
    expect(rule.compiled.test('mcp__github__create_issue')).toBe(false)
  })
})
