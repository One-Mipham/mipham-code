import { describe, it, expect } from 'vitest'
import {
  DEFERRED_TOOL_NAMES,
  isDeferredTool,
  matchDeferredTools,
} from '../../src/core/deferred-tools'
import { createToolRegistry } from '../../src/tools/index'
import type { ToolDefinition } from '../../src/shared/index.ts'

const tool = (name: string, description = `${name} tool`): ToolDefinition => ({
  name,
  description,
  category: 'system',
  permission: 'self',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ success: true, content: '' }),
})

/**
 * Deferred tools are still registered — they are just not advertised until
 * ToolSearch loads them. The list below is the contract both the engine (hide +
 * reveal) and the prompt ("not loaded by default: …") read.
 */
describe('deferred tool set', () => {
  it('every deferred name exists in the real registry', () => {
    const registry = createToolRegistry()
    const missing = DEFERRED_TOOL_NAMES.filter((name) => !registry.has(name))
    expect(missing).toEqual([])
  })

  it('ToolSearch itself is never deferred — it is the discovery tool', () => {
    expect(isDeferredTool('ToolSearch')).toBe(false)
  })

  it('the core loop stays advertised', () => {
    for (const name of ['Read', 'Write', 'Edit', 'Bash', 'Grep', 'Glob', 'ToolSearch']) {
      expect(isDeferredTool(name)).toBe(false)
    }
  })

  it('niche tools are deferred', () => {
    for (const name of ['Artifact', 'ComputerUse', 'Workflow', 'ScheduleWakeup', 'CronList']) {
      expect(isDeferredTool(name)).toBe(true)
    }
  })

  it('matches by name and description; empty query lists deferred tools only', () => {
    const registry = new Map([
      ['Artifact', tool('Artifact', 'render an HTML artifact')],
      ['CronList', tool('CronList', 'list scheduled cron jobs')],
      ['Read', tool('Read')],
    ])
    expect(matchDeferredTools('artifact', registry)).toEqual(['Artifact'])
    expect(matchDeferredTools('scheduled', registry)).toEqual(['CronList'])
    expect(matchDeferredTools('', registry).sort()).toEqual(['Artifact', 'CronList'])
    // A deferred name missing from this registry is not offered.
    expect(matchDeferredTools('', new Map([['Read', tool('Read')]]))).toEqual([])
  })
})
