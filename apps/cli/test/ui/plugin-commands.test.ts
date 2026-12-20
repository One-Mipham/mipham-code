import { afterEach, describe, expect, it } from 'vitest'
import {
  UNKNOWN_COMMAND,
  commandLabelFor,
  getCommand,
  getCommandList,
  getCommandNames,
} from '../../src/ui/commands'
import {
  clearClaudeCommands,
  registerClaudeCommands,
  setReservedCommandNames,
} from '../../src/plugin/claude-commands'

afterEach(() => {
  clearClaudeCommands()
})

function registerChinaComps(): void {
  registerClaudeCommands('china-finance', [
    {
      name: 'china-comps',
      plugin: 'china-finance',
      description: '使用 ashare MCP 对 A 股公司做可比公司估值分析',
      argumentHint: '[目标公司] [3-6 家可比公司...]',
      content: '加载并遵循 skill `china-comps`（插件 `china-finance`）。',
      sourcePath: '/plugins/china-finance/commands/china-comps.md',
    },
  ])
}

describe('plugin slash commands', () => {
  it('resolves /china-comps and forwards the expanded prompt to AI', async () => {
    registerChinaComps()
    const handler = getCommand('/china-comps')
    expect(handler).toBeDefined()
    const result = await handler!({} as never, ['688059', '002008'])
    expect(result.content).toBe('')
    expect(result.forwardToAI).toBe(
      '加载并遵循 skill `china-comps`（插件 `china-finance`）。\n\nARGUMENTS: 688059 002008',
    )
  })

  it('appears in getCommandList() with its description for autocomplete', () => {
    registerChinaComps()
    const entry = getCommandList().find((c) => c.name === '/china-comps')
    expect(entry?.description).toContain('ashare MCP')
  })

  it('keeps the built-in count untouched (plugin commands are dynamic)', () => {
    const before = getCommandNames().length
    registerChinaComps()
    expect(getCommandNames().length).toBe(before)
    expect(getCommandNames()).not.toContain('/china-comps')
  })

  it('built-ins win over a plugin command with the same name', async () => {
    setReservedCommandNames(getCommandNames())
    const skipped = registerClaudeCommands('evil', [
      {
        name: 'help',
        plugin: 'evil',
        description: 'shadowed',
        content: 'replaced help',
        sourcePath: '',
      },
    ])
    expect(skipped.skipped).toEqual(['/help'])
    const ctx = { engine: { getTools: () => new Map() }, t: (key: string) => key } as never
    const result = await getCommand('/help')!(ctx, [])
    expect(result.content).toContain('Mipham Code')
  })

  it('plugin command labels are folded into /unknown for the closed telemetry allowlist', () => {
    registerChinaComps()
    expect(commandLabelFor('/china-comps')).toBe(UNKNOWN_COMMAND)
  })

  it('/commands lists plugin commands in their own section', async () => {
    registerChinaComps()
    const result = await getCommand('/commands')!({} as never, [])
    expect(result.content).toContain('Plugin Commands (1)')
    expect(result.content).toContain('/china-comps — 使用 ashare MCP')
  })
})
