import { describe, it, expect, afterEach } from 'vitest'
import { detectDangerousFind } from '../../src/security/dangerous-find'
import { PermissionSystem } from '../../src/core/permission'
import type { ToolDefinition } from '../../src/shared'

const bash: ToolDefinition = {
  name: 'Bash',
  description: 'run',
  category: 'exec',
  permission: 'ask',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ success: true, content: '' }),
}

afterEach(() => {
  delete process.env.MIPHAM_DISABLE_DANGEROUS_FIND_PROMPT
})

describe('detectDangerousFind', () => {
  it('flags find commands that combine -prune and -delete', () => {
    for (const cmd of [
      'find . -name node_modules -prune -delete',
      'find . -prune -delete',
      'find . -delete -prune',
      'sudo find /tmp/x -path "*/cache" -prune -delete',
      'bash -c \'find . -name "*.tmp" -prune -delete\'',
    ]) {
      expect(detectDangerousFind(cmd), cmd).not.toBeNull()
    }
  })

  it('stays quiet when only one of the two flags is present', () => {
    for (const cmd of [
      'find . -name node_modules -prune -print',
      'find . -name "*.log" -prune',
      'find . -name "*.log" -delete',
      'find . -delete',
    ]) {
      expect(detectDangerousFind(cmd), cmd).toBeNull()
    }
  })

  it('does not treat a quoted "-delete" argument as the flag', () => {
    expect(detectDangerousFind("find . -name '-delete' -prune")).toBeNull()
    expect(detectDangerousFind('find . -name "-delete" -prune')).toBeNull()
  })

  it('does not match other commands that merely mention find', () => {
    expect(detectDangerousFind('grep "find . -prune -delete" README.md')).toBeNull()
  })
})

describe('dangerous-find gate', () => {
  it('refuses ahead of allow rules and bypassPermissions', () => {
    const ps = new PermissionSystem('bypassPermissions')
    ps.loadConfig({ allow: ['Bash(*)'] })
    expect(ps.check(bash, { command: 'find . -name "*.tmp"' })).toBe('bypass')
    expect(ps.check(bash, { command: 'find . -name "*.tmp" -prune -delete' })).toBe('ask')
    expect(ps.explainDenial(bash, { command: 'find . -name "*.tmp" -prune -delete' })).toEqual({
      reason: 'dangerous-find',
      target: 'find . -name "*.tmp" -prune -delete',
    })
  })

  it('is not eligible for auto-mode classifier override', async () => {
    const ps = new PermissionSystem('auto')
    let calls = 0
    ps.setClassifier({
      version: 'test',
      classify: async () => {
        calls++
        return { allow: true }
      },
    })
    const decision = await ps.resolveApproval(bash, {
      command: 'find . -prune -delete',
    })
    expect(decision.level).toBe('ask')
    expect(decision.denialReason).toBe('dangerous-find')
    expect(calls).toBe(0)
  })

  it('steps aside when the operator sets the escape hatch', () => {
    const ps = new PermissionSystem('bypassPermissions')
    process.env.MIPHAM_DISABLE_DANGEROUS_FIND_PROMPT = '1'
    expect(ps.check(bash, { command: 'find . -prune -delete' })).toBe('bypass')
  })
})
