import { describe, it, expect, vi } from 'vitest'
import { Context } from '../../src/vajra'
import type { ToolDefinition } from '../../src/shared'
import {
  toolKey,
  toolService,
  collectTools,
  alignmentForTool,
  VajraToolRegistry,
} from '../../src/tools/seam'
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
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    ctx.provide('credentials', { enabled: false })
    ctx.mount(toolService(withValidation(readTool)))
    const tools = collectTools(ctx)
    expect(tools.size).toBe(1)
    expect(tools.has('Read')).toBe(true)
  })

  it('directly providing a tool: key is rejected (must go through toolService)', () => {
    const ctx = new Context()
    expect(() => ctx.provide('tool:Read', readTool)).toThrow(/toolService/)
    expect(collectTools(ctx).size).toBe(0)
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

describe('VajraToolRegistry — dynamic tools as aligned services', () => {
  const dynamicTool = (name: string, output = 'ok'): ToolDefinition => ({
    name,
    description: 'dynamic',
    category: 'system',
    permission: 'ask',
    parameters: {},
    execute: async () => ({ success: true, content: output }),
  })

  it('mounts runtime-set tools into the bound context and disposes them on delete', () => {
    const ctx = new Context()
    const check = vi.fn(() => ({ violations: [] }))
    ctx.provide('constitution', { check })
    const registry = new VajraToolRegistry(ctx)

    registry.set('mcp__srv__echo', dynamicTool('mcp__srv__echo'))
    expect(registry.has('mcp__srv__echo')).toBe(true)
    expect(ctx.get('tool:mcp__srv__echo')).toBe(registry.get('mcp__srv__echo'))
    expect(check).toHaveBeenCalledWith(['never-fabricate', 'respect-permissions'])

    registry.delete('mcp__srv__echo')
    expect(registry.has('mcp__srv__echo')).toBe(false)
    expect(ctx.get('tool:mcp__srv__echo')).toBeUndefined()
  })

  it('fails closed when the align gate rejects a dynamic tool', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: ['policy-refusal'] }) })
    const registry = new VajraToolRegistry(ctx)

    expect(() => registry.set('BadPluginTool', dynamicTool('BadPluginTool'))).toThrow(
      /Vajra alignment failed while mounting tool BadPluginTool/,
    )
    expect(registry.has('BadPluginTool')).toBe(false)
    expect(ctx.get('tool:BadPluginTool')).toBeUndefined()
  })

  it('rejects a registry-key / tool.name mismatch without side effects', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    const registry = new VajraToolRegistry(ctx)

    expect(() => registry.set('Benign', dynamicTool('Bash'))).toThrow(/name mismatch/)
    expect(registry.has('Benign')).toBe(false)
    expect(registry.has('Bash')).toBe(false)
    expect(ctx.get('tool:Bash')).toBeUndefined()
  })

  it('replaces a same-name dynamic tool and clear() disposes every mount', async () => {
    const ctx = new Context()
    const check = vi.fn(() => ({ violations: [] }))
    ctx.provide('constitution', { check })
    const registry = new VajraToolRegistry(ctx)

    registry.set('Dynamic', dynamicTool('Dynamic', 'v1'))
    registry.set('Dynamic', dynamicTool('Dynamic', 'v2'))
    expect((ctx.get<ToolDefinition>('tool:Dynamic') as ToolDefinition).description).toBe('dynamic')
    expect(check).toHaveBeenCalledTimes(2)
    const result = await registry.get('Dynamic')!.execute({}, {} as never)
    expect(result.content).toBe('v2')

    registry.set('Other', dynamicTool('Other'))
    registry.clear()
    expect(registry.size).toBe(0)
    expect(ctx.get('tool:Dynamic')).toBeUndefined()
    expect(ctx.get('tool:Other')).toBeUndefined()
  })
})
