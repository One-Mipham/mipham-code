/**
 * 323-197：ToolSearch 零命中时，若查询其实是**内置工具**的名字，答案必须是
 * 「它已经可用、直接调它」，而不是「没有匹配」。
 *
 * 为什么这算缺陷：ToolSearch 只覆盖 MCP 服务器。模型拿内置工具的短名去搜
 * （`WebSearch` / `web search` / `Grep`）得到「0 个匹配」时，唯一合理的下一步
 * 是去找一个能提供它的服务器 —— 而它本来就在手边。零命中的文案把「没有这个
 * MCP 工具」说成了「没有这个东西」。
 */

import { describe, expect, it, vi, afterEach } from 'vitest'
import { McpClient } from '../../src/mcp/client'
import { buildToolName } from '../../src/mcp/registry'
import { toolSearchTool, builtInToolMatches } from '../../src/tools/system/tool-search'
import type { ToolDefinition, ToolContext } from '../../src/shared/index.ts'

const tool = (name: string): ToolDefinition => ({
  name,
  description: `${name} tool`,
  category: 'file',
  permission: 'self',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ success: true, content: '' }),
})

const registry = () =>
  new Map([
    ['WebSearch', tool('WebSearch')],
    ['Grep', tool('Grep')],
    ['ToolSearch', tool('ToolSearch')],
  ])

const ctxWith = (reg?: Map<string, ToolDefinition>) =>
  ({ toolRegistry: reg }) as unknown as ToolContext

/** 一个连接着、但没有任何工具的 MCP 服务器：搜索必然零命中。 */
function stubEmptyServer(): void {
  const client = McpClient.getInstance()
  vi.spyOn(client, 'getConnectedServers').mockReturnValue(['srv'])
  vi.spyOn(client, 'getTools').mockReturnValue([])
}

describe('ToolSearch 零命中且查到内置工具', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('内置工具名按「空格/下划线/大小写不敏感」匹配', () => {
    expect(builtInToolMatches('web search', registry())).toEqual(['WebSearch'])
    expect(builtInToolMatches('web_search', registry())).toEqual(['WebSearch'])
    expect(builtInToolMatches('WebSearch', registry())).toEqual(['WebSearch'])
    // 正对照：不相关的查询一个都不命中。
    expect(builtInToolMatches('kubernetes', registry())).toEqual([])
  })

  it('零命中时回复说「已可用、直接调用」，而不是只说没有匹配', async () => {
    stubEmptyServer()

    const res = await toolSearchTool.execute!({ query: 'web search' }, ctxWith(registry()))

    expect(res.success).toBe(true)
    expect(res.content).toContain('No tools matching')
    expect(res.content).toContain('already available')
    expect(res.content).toContain('`WebSearch`')
  })

  it('对照：同样的零命中，查询不是内置工具时**不得**出现「已可用」', async () => {
    stubEmptyServer()

    const res = await toolSearchTool.execute!({ query: 'kubernetes' }, ctxWith(registry()))

    expect(res.content).toContain('No tools matching')
    expect(res.content).not.toContain('already available')
  })

  it('对照：没有 toolRegistry 的老上下文不崩、也不编造提示', async () => {
    stubEmptyServer()

    const res = await toolSearchTool.execute!({ query: 'web search' }, {} as never)

    expect(res.success).toBe(true)
    expect(res.content).not.toContain('already available')
  })
})

describe('ToolSearch 展示的 MCP 工具名与注册名同一拼法', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('服务器名/工具名含大写时给出可调用的名字', async () => {
    const client = McpClient.getInstance()
    vi.spyOn(client, 'getConnectedServers').mockReturnValue(['MyServer'])
    vi.spyOn(client, 'getTools').mockReturnValue([
      {
        name: 'GetFile',
        description: 'reads a file',
        inputSchema: { type: 'object', properties: {} },
      } as never,
    ])

    const res = await toolSearchTool.execute!({ query: '' }, ctxWith(registry()))

    // The name printed here is the one the model will call. It has to equal the
    // name `convertMcpTool` registers, not a second spelling of the same parts.
    expect(res.content).toContain(buildToolName('MyServer', 'GetFile'))
    expect(res.content).toContain('mcp__myserver__getfile')
    expect(res.content).not.toContain('mcp__MyServer__GetFile')
  })
})

// CC 2.1.113-031: a caller often pastes the fully qualified name it saw in a
// listing (`mcp__server__tool`). Matching that whole string against the bare
// tool name found nothing, and description matching buried the named tool.
describe('ToolSearch: pasted MCP names', () => {
  it('splits mcp__server__tool and ranks the exact tool first', async () => {
    const client = McpClient.getInstance()
    vi.spyOn(client, 'getConnectedServers').mockReturnValue(['srv'])
    vi.spyOn(client, 'getTools').mockReturnValue([
      { name: 'echo', description: 'echo tool', inputSchema: { type: 'object' } },
      { name: 'echo_related', description: 'a sibling', inputSchema: { type: 'object' } },
      { name: 'other', description: 'mentions echo in prose', inputSchema: { type: 'object' } },
    ] as never)

    const result = await toolSearchTool.execute({ query: 'mcp__srv__echo' }, ctxWith(registry()))

    expect(result.success).toBe(true)
    const exact = result.content.indexOf('mcp__srv__echo ')
    const sibling = result.content.indexOf('mcp__srv__echo_related')
    const proseOnly = result.content.indexOf('mcp__srv__other')
    expect(exact).toBeGreaterThan(-1)
    expect(exact).toBeLessThan(sibling)
    expect(sibling).toBeLessThan(proseOnly)
  })
})

describe('ToolSearch 加载延迟加载的内置工具', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const deferredCtx = (load: ReturnType<typeof vi.fn>) =>
    ({
      toolRegistry: new Map([
        ['Artifact', tool('Artifact')],
        ['ToolSearch', tool('ToolSearch')],
        ['Read', tool('Read')],
      ]),
      loadDeferredTool: load,
    }) as unknown as ToolContext

  it('命中延迟工具：调用加载钩子，并说明从下一轮起可调用', async () => {
    stubEmptyServer()
    const load = vi.fn(() => true)

    const res = await toolSearchTool.execute!({ query: 'artifact' }, deferredCtx(load))

    expect(load).toHaveBeenCalledWith('Artifact')
    expect(res.content).toContain('Artifact')
    expect(res.content).toContain('next turn')
  })

  it('空查询列出延迟工具但不加载它们（列清单不是加载动作）', async () => {
    stubEmptyServer()
    const load = vi.fn(() => true)

    const res = await toolSearchTool.execute!({ query: '' }, deferredCtx(load))

    expect(load).not.toHaveBeenCalled()
    expect(res.content).toContain('Artifact')
  })

  it('没有命中时不调用加载钩子（也不声称加载了什么）', async () => {
    stubEmptyServer()
    const load = vi.fn(() => true)

    const res = await toolSearchTool.execute!({ query: 'kubernetes' }, deferredCtx(load))

    expect(load).not.toHaveBeenCalled()
    expect(res.content).not.toContain('next turn')
  })

  it('已常驻的内置工具仍按「直接调用」回答，不经过延迟加载钩子', async () => {
    stubEmptyServer()
    const load = vi.fn(() => true)

    const res = await toolSearchTool.execute!({ query: 'read' }, deferredCtx(load))

    expect(load).not.toHaveBeenCalled()
    expect(res.content).toContain('already available')
  })
})
