import { describe, it, expect } from 'vitest'
import { Context } from '../../src/vajra'
import type { ToolDefinition } from '../../src/shared'
import { toolKey, toolService, collectTools, alignmentForTool } from '../../src/tools/seam'
import { withValidation } from '../../src/tools/validation'

const readTool: ToolDefinition = {
  name: 'Read',
  description: 'read a file',
  category: 'file',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: { file_path: { type: 'string' } },
    required: ['file_path'],
  },
  execute: async () => ({ success: true, content: 'ok' }),
}

describe('tool seam', () => {
  it('toolKey prefixes with tool:', () => {
    expect(toolKey('Read')).toBe('tool:Read')
  })

  it('mounts a tool service and collects it', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    ctx.mount(toolService(withValidation(readTool)))
    const tools = collectTools(ctx)
    expect(tools.has('Read')).toBe(true)
    expect(tools.get('Read')!.name).toBe('Read')
  })

  it('adds a new tool by mounting a service — no index.ts edit', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    const custom: ToolDefinition = {
      name: 'CustomTool',
      description: 'a plugin tool',
      category: 'system',
      permission: 'self',
      parameters: {},
      execute: async () => ({ success: true, content: 'custom' }),
    }
    ctx.mount(toolService(withValidation(custom)))
    const tools = collectTools(ctx)
    expect(tools.has('CustomTool')).toBe(true)
    expect(tools.has('Read')).toBe(false)
  })

  it('ignores non-tool keys when collecting', () => {
    const ctx = new Context()
    ctx.provide('credentials', { enabled: false })
    ctx.provide('tool:Read', readTool)
    const tools = collectTools(ctx)
    expect(tools.size).toBe(1)
    expect(tools.has('Read')).toBe(true)
  })

  it('scoped context shadows a same-named parent tool', () => {
    const root = new Context()
    root.provide('constitution', { check: () => ({ violations: [] }) })
    const toolA: ToolDefinition = {
      name: 'read',
      description: 'parent read',
      category: 'file',
      permission: 'self',
      parameters: {},
      execute: async () => ({ success: true, content: 'A' }),
    }
    const toolB: ToolDefinition = {
      name: 'read',
      description: 'child read',
      category: 'file',
      permission: 'self',
      parameters: {},
      execute: async () => ({ success: true, content: 'B' }),
    }
    root.mount(toolService(withValidation(toolA)))
    const child = root.scope('agent-x')
    child.mount(toolService(withValidation(toolB)))
    const tools = collectTools(child)
    expect(tools.get('read')).toBe(toolB)
  })

  it('scoped context inherits a parent-only tool', () => {
    const root = new Context()
    root.provide('constitution', { check: () => ({ violations: [] }) })
    root.mount(toolService(withValidation(readTool)))
    const child = root.scope('agent-x')
    // child 未挂任何工具 → collectTools(child) 应继承 root 的 readTool
    expect(collectTools(child).get('Read')!.name).toBe('Read')
  })

  it('toolService declares alignment and refuses to mount under a rejecting constitution', () => {
    const svc = toolService(withValidation(readTool))
    expect(svc.align).toEqual(expect.arrayContaining(['never-fabricate', 'respect-permissions']))

    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: ['policy-refusal'] }) })
    ctx.mount(svc)
    expect(collectTools(ctx).has('Read')).toBe(false)
  })

  it('per-tool alignment adds capability-specific principles, unknowns get the baseline', () => {
    expect(alignmentForTool('Bash')).toEqual(
      expect.arrayContaining([
        'never-fabricate',
        'respect-permissions',
        'no-credential-leak',
        'no-destructive-without-confirmation',
      ]),
    )
    expect(alignmentForTool('Write')).toEqual(
      expect.arrayContaining(['no-credential-leak', 'minimal-change', 'simplicity-first']),
    )
    expect(alignmentForTool('CustomPluginTool')).toEqual(['never-fabricate', 'respect-permissions'])
  })
})
