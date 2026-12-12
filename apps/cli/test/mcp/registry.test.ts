import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  convertMcpTool,
  registerMcpServerTools,
  unregisterMcpServerTools,
  applyToolChanges,
  syncMcpToolsOnChange,
} from '../../src/mcp/registry'
import { McpClient } from '../../src/mcp/client'
import type { ToolDefinition as McpToolDefinition } from '../../src/mcp/types'
import type { ToolDefinition } from '../../src/shared/types'

describe('mcp/registry', () => {
  afterEach(async () => {
    await McpClient.getInstance().closeAll()
    McpClient.resetInstance()
  })

  async function connectMockServer(name = 'mock'): Promise<void> {
    await McpClient.getInstance().connect({
      name,
      command: 'bun',
      args: ['run', 'test/mcp/mock-server.ts'],
    })
  }

  // ── convertMcpTool ──

  describe('convertMcpTool', () => {
    it('produces correct namespaced tool name', () => {
      const tool = convertMcpTool('chrome-devtools-mcp', {
        name: 'click',
        description: 'Clicks an element',
        inputSchema: { type: 'object', properties: { uid: { type: 'string' } }, required: ['uid'] },
      })

      expect(tool.name).toBe('mcp__chrome-devtools-mcp__click')
    })

    it('prefixes description with [MCP:serverName]', () => {
      const tool = convertMcpTool('my-server', {
        name: 'do-thing',
        description: 'Does a thing',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.description).toBe('[MCP:my-server] Does a thing')
    })

    it('falls back to tool name when description is missing', () => {
      const tool = convertMcpTool('my-server', {
        name: 'no-desc',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.description).toBe('[MCP:my-server] no-desc')
    })

    it('passes through inputSchema as parameters', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'string' } },
          required: ['x'],
        },
      })

      expect(tool.parameters.type).toBe('object')
      expect(tool.parameters.properties).toEqual({ x: { type: 'number' }, y: { type: 'string' } })
      expect(tool.parameters.required).toEqual(['x'])
    })

    it('handles missing properties', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: { type: 'object' },
      })

      expect(tool.parameters.properties).toEqual({})
      expect(tool.parameters.required).toBeUndefined()
    })

    it('handles missing required', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: { type: 'object', properties: { a: { type: 'string' } } },
      })

      expect(tool.parameters.required).toBeUndefined()
    })

    // A server may declare the union at the root. `sanitizeInputSchema` only
    // read `root.properties`, so the tool reached the model with **no
    // parameters at all** — callable, but its arguments were invisible. Every
    // branch is surfaced: following only the first one fixed the invisible
    // arguments and taught the model that a spelling the second branch accepts
    // (the same id as a number rather than a string) was invalid.
    it('surfaces every branch of a root anyOf', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          anyOf: [
            { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
            { type: 'object', properties: { url: { type: 'string' } } },
          ],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({
        path: { type: 'string' },
        url: { type: 'string' },
      })
      // Only one branch needs `path`; demanding it would reject a call the
      // other branch accepts.
      expect(tool.parameters.required).toBeUndefined()
    })

    it('keeps a name required only when every branch requires it', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          anyOf: [
            {
              type: 'object',
              properties: { id: { type: 'string' }, a: { type: 'string' } },
              required: ['id', 'a'],
            },
            { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
          ],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      // First spelling wins on the shared name; `id` is the only name both
      // branches require.
      expect(tool.parameters.properties).toEqual({
        id: { type: 'string' },
        a: { type: 'string' },
      })
      expect(tool.parameters.required).toEqual(['id'])
    })

    // `allOf` is conjunction: every branch applies at once. Ignoring the
    // keyword left the tool callable with no parameters at all — the same
    // invisible-arguments failure a root `anyOf` used to have.
    it('merges every branch of a root allOf', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          allOf: [
            { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
            { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
          ],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({
        a: { type: 'string' },
        b: { type: 'number' },
      })
      // Conjunctive: a name any conjunct requires is required. This is the
      // opposite of `anyOf`, where only the intersection is mandatory.
      expect(tool.parameters.required).toEqual(['a', 'b'])
    })

    it('surfaces the first branch of a root oneOf', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          oneOf: [{ type: 'object', properties: { c: { type: 'string' } } }],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({ c: { type: 'string' } })
    })

    it('follows a nested union to the first branch that declares properties', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          anyOf: [
            { type: 'object' },
            { anyOf: [{ type: 'object', properties: { deep: { type: 'number' } } }] },
          ],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({ deep: { type: 'number' } })
    })

    // The counterweight: a fix that simply read every union's first branch
    // must not disturb a schema that has properties at the root.
    it('keeps root properties when both root properties and a union are present', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { root: { type: 'string' } },
          anyOf: [{ type: 'object', properties: { branch: { type: 'string' } } }],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({ root: { type: 'string' } })
    })

    // A server's `inputSchema` is declared, not validated: it crosses a process
    // boundary and is sent to the provider with every turn. Dropping the bad
    // parts here keeps one malformed tool from rejecting the whole request.
    it('drops required names that are not declared properties', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a', 'missing'],
        },
      })

      expect(tool.parameters.required).toEqual(['a'])
    })

    it('drops a malformed required value instead of forwarding it', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: 'a',
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.required).toBeUndefined()
      expect(tool.parameters.properties).toEqual({ a: { type: 'string' } })
    })

    it('drops properties that are not object schemas', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { good: { type: 'string' }, bad: 'string' },
          required: ['good'],
        } as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.properties).toEqual({ good: { type: 'string' } })
      expect(tool.parameters.required).toEqual(['good'])
    })

    it('survives an inputSchema that is not an object at all', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: null as unknown as McpToolDefinition['inputSchema'],
      })

      expect(tool.parameters.type).toBe('object')
      expect(tool.parameters.properties).toEqual({})
      expect(tool.parameters.required).toBeUndefined()
    })

    it('de-duplicates required names', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a', 'a'],
        },
      })

      expect(tool.parameters.required).toEqual(['a'])
    })

    it('sets category to system', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.category).toBe('system')
    })

    it('sets permission to ask by default', () => {
      const tool = convertMcpTool('srv', {
        name: 't',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.permission).toBe('ask')
    })

    it('sanitizes special characters in server name', () => {
      const tool = convertMcpTool('plugin chrome-devtools-mcp', {
        name: 'click',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.name).toBe('mcp__plugin_chrome-devtools-mcp__click')
    })

    it('sanitizes special characters in tool name', () => {
      const tool = convertMcpTool('srv', {
        name: 'my tool!@#',
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.name).toBe('mcp__srv__my_tool')
    })

    it('truncates names over 128 characters', () => {
      const longName = 'a'.repeat(150)
      const tool = convertMcpTool('srv', {
        name: longName,
        inputSchema: { type: 'object', properties: {} },
      })

      expect(tool.name.length).toBeLessThanOrEqual(128)
      expect(tool.name).toMatch(/^mcp__srv__a+$/)
    })
  })

  // ── registerMcpServerTools ──

  describe('registerMcpServerTools', () => {
    it('registers tools from a connected server', async () => {
      await connectMockServer('test-srv')

      const toolsMap = new Map<string, ToolDefinition>()
      const count = registerMcpServerTools('test-srv', toolsMap)

      expect(count).toBe(2)
      expect(toolsMap.has('mcp__test-srv__echo')).toBe(true)
      expect(toolsMap.has('mcp__test-srv__add')).toBe(true)
    })

    it('registered tool has correct execute function', async () => {
      await connectMockServer('test-srv')

      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('test-srv', toolsMap)

      const echoTool = toolsMap.get('mcp__test-srv__echo')!
      expect(echoTool).toBeDefined()

      const result = await echoTool.execute({ message: 'hello' }, {} as any)
      expect(result.success).toBe(true)
      expect(result.content).toContain('Echo: hello')
      expect(result.content).toContain('<untrusted_content source="mcp:test-srv">')
      expect(result.content.endsWith('</untrusted_content>')).toBe(true)
    })

    it('waits out a server that is still handshaking instead of failing the call', async () => {
      // 启动是非阻塞连接，恢复的会话也按同样方式重新挂载 ⇒ 一次调用完全可能在握手
      // 还没完成时到达。那时直接失败错两次：工具是存在的，唯一缺的只是耐心。
      // 这里让「等待」本身成为连接发生的那一步 —— 若不经过它，`getConnection` 拿到
      // undefined，调用失败，本断言必红。
      const client = McpClient.getInstance()
      const spy = vi.spyOn(client, 'waitUntilReady').mockImplementation(async (name: string) => {
        await client.connect({ name, command: 'bun', args: ['run', 'test/mcp/mock-server.ts'] })
        return true
      })
      try {
        const tool = convertMcpTool('mock', {
          name: 'echo',
          description: 'echo',
          inputSchema: { type: 'object', properties: {} },
        })

        const result = await tool.execute({ message: 'hello' }, {} as never)

        // 第三个参数是本次轮次的取消信号 —— 这个用例的 ctx 没有 signal。
        expect(spy).toHaveBeenCalledWith('mock', undefined, undefined)
        expect(result.success).toBe(true)
        expect(result.content).toContain('Echo: hello')
      } finally {
        spy.mockRestore()
      }
    })

    it('forwards the turn signal to the MCP call', async () => {
      await connectMockServer('test-srv')
      const client = McpClient.getInstance()
      const spy = vi.spyOn(client, 'callTool').mockResolvedValue({ content: [] })

      try {
        const toolsMap = new Map<string, ToolDefinition>()
        registerMcpServerTools('test-srv', toolsMap)
        const tool = toolsMap.get('mcp__test-srv__echo')!
        const controller = new AbortController()

        const result = await tool.execute(
          { message: 'x' },
          {
            cwd: process.cwd(),
            sessionId: 's',
            provider: 'p',
            model: 'm',
            signal: controller.signal,
          },
        )

        expect(spy).toHaveBeenCalledWith('test-srv', 'echo', { message: 'x' }, controller.signal)
        expect(result.success).toBe(true)
      } finally {
        spy.mockRestore()
      }
    })

    it('skips registration on tool name collision', async () => {
      await connectMockServer('test-srv')

      const toolsMap = new Map<string, ToolDefinition>()
      // Pre-register a tool that will collide
      toolsMap.set('mcp__test-srv__echo', {
        name: 'mcp__test-srv__echo',
        description: 'existing',
        category: 'system',
        permission: 'self',
        parameters: {},
        async execute() {
          return { success: true, content: '' }
        },
      })

      const count = registerMcpServerTools('test-srv', toolsMap)
      // echo should be skipped due to collision, only add should register
      expect(count).toBe(1)
      expect(toolsMap.has('mcp__test-srv__add')).toBe(true)
    })

    it('returns 0 for unconnected server', () => {
      const toolsMap = new Map<string, ToolDefinition>()
      const count = registerMcpServerTools('nonexistent', toolsMap)
      expect(count).toBe(0)
    })

    it('multiple servers have distinct namespaces', async () => {
      await connectMockServer('srv-a')
      await connectMockServer('srv-b')

      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('srv-a', toolsMap)
      registerMcpServerTools('srv-b', toolsMap)

      expect(toolsMap.has('mcp__srv-a__echo')).toBe(true)
      expect(toolsMap.has('mcp__srv-b__echo')).toBe(true)
      // Both tools should be present (distinct keys)
      expect(toolsMap.size).toBe(4)
    })
  })

  // ── unregisterMcpServerTools ──

  describe('unregisterMcpServerTools', () => {
    it('removes all tools from a server', async () => {
      await connectMockServer('test-srv')

      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('test-srv', toolsMap)
      expect(toolsMap.size).toBe(2)

      unregisterMcpServerTools('test-srv', toolsMap)
      expect(toolsMap.size).toBe(0)
    })

    it('does not affect tools from other servers', async () => {
      await connectMockServer('srv-a')
      await connectMockServer('srv-b')

      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('srv-a', toolsMap)
      registerMcpServerTools('srv-b', toolsMap)
      expect(toolsMap.size).toBe(4)

      unregisterMcpServerTools('srv-a', toolsMap)
      expect(toolsMap.size).toBe(2)
      expect(toolsMap.has('mcp__srv-b__echo')).toBe(true)
      expect(toolsMap.has('mcp__srv-b__add')).toBe(true)
    })

    it('按**注册时那个**（已净化的）名字删 —— 带空格/大写的服务器名也清得干净', async () => {
      // 注册侧把服务器名过了 `sanitizeName`（大写→小写、非 `[a-z0-9-]`→`_`），
      // 按**原始**拼法拼出 `mcp__My Server__echo` 去删，一个都命中不了 ——
      // 那种写法删完 map 看着「没报错」，工具却全成了孤儿。
      const raw = 'My Server'
      await connectMockServer(raw)

      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools(raw, toolsMap)

      // 前提：注册**确实**净了名。前提不成立时下面那条测的就不是净化这条路。
      expect([...toolsMap.keys()]).toEqual(['mcp__my_server__echo', 'mcp__my_server__add'])

      unregisterMcpServerTools(raw, toolsMap)
      expect(toolsMap.size).toBe(0)
    })

    it('is a no-op for unknown server', () => {
      const toolsMap = new Map<string, ToolDefinition>()
      expect(() => unregisterMcpServerTools('unknown', toolsMap)).not.toThrow()
    })
  })
})

// ── applyToolChanges（动态工具更新核心）──

describe('applyToolChanges', () => {
  it('adds new tools and removes stale tools', () => {
    const map = new Map<string, ToolDefinition>()
    const oldTool = convertMcpTool('srv', makeMcpTool('old_tool'))
    map.set(oldTool.name, oldTool)

    const result = applyToolChanges(
      'srv',
      [makeMcpTool('new_tool')],
      [makeMcpTool('old_tool')],
      map,
    )

    expect(result).toEqual({ added: 1, removed: 1 })
    expect(map.has('mcp__srv__new_tool')).toBe(true)
    expect(map.has('mcp__srv__old_tool')).toBe(false)
  })

  it('removed count reflects only tools actually present', () => {
    const map = new Map<string, ToolDefinition>()
    const result = applyToolChanges('srv', [], [makeMcpTool('ghost')], map)
    expect(result).toEqual({ added: 0, removed: 0 })
  })
})

// ── syncMcpToolsOnChange（接线）──

describe('syncMcpToolsOnChange', () => {
  it('registers a tools-changed handler that applies changes', () => {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
    const fakeClient = {
      on: (event: string, handler: (...args: unknown[]) => void) => {
        const list = handlers.get(event) ?? []
        list.push(handler)
        handlers.set(event, list)
      },
    } as unknown as McpClient

    const map = new Map<string, ToolDefinition>()
    syncMcpToolsOnChange(fakeClient, map)

    handlers.get('tools-changed')![0]!('srv', [makeMcpTool('runtime_tool')], [])
    expect(map.has('mcp__srv__runtime_tool')).toBe(true)
  })

  it('removes tools reported as removed by the server', () => {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>()
    const fakeClient = {
      on: (_event: string, handler: (...args: unknown[]) => void) => {
        handlers.set('tools-changed', [handler])
      },
    } as unknown as McpClient

    const map = new Map<string, ToolDefinition>()
    const existing = convertMcpTool('srv', makeMcpTool('doomed'))
    map.set(existing.name, existing)
    syncMcpToolsOnChange(fakeClient, map)

    handlers.get('tools-changed')![0]!('srv', [], [makeMcpTool('doomed')])
    expect(map.has('mcp__srv__doomed')).toBe(false)
  })
})

function makeMcpTool(name: string, description = 'desc'): McpToolDefinition {
  return { name, description, inputSchema: { type: 'object', properties: {} } }
}

describe('MCP structuredContent', () => {
  afterEach(async () => {
    await McpClient.getInstance().closeAll()
    McpClient.resetInstance()
  })

  async function connectMockServer(name: string): Promise<void> {
    await McpClient.getInstance().connect({
      name,
      command: 'bun',
      args: ['run', 'test/mcp/mock-server.ts'],
    })
  }

  it('只回结构化载荷的服务器不再被读成 (empty result)', async () => {
    await connectMockServer('struct-srv')
    const client = McpClient.getInstance()
    const spy = vi
      .spyOn(client, 'callTool')
      .mockResolvedValue({ content: [], structuredContent: { ok: true, count: 2 } })
    try {
      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('struct-srv', toolsMap)
      const tool = toolsMap.get('mcp__struct-srv__echo')!
      const result = await tool.execute({ message: 'x' }, {} as any)
      expect(result.content).toContain('"ok": true')
      expect(result.content).toContain('"count": 2')
      expect(result.content).not.toBe('(empty result)')
    } finally {
      spy.mockRestore()
    }
  })

  it('（对照）真的什么都没有时仍然明说 (empty result)', async () => {
    await connectMockServer('struct-srv2')
    const client = McpClient.getInstance()
    const spy = vi.spyOn(client, 'callTool').mockResolvedValue({ content: [] })
    try {
      const toolsMap = new Map<string, ToolDefinition>()
      registerMcpServerTools('struct-srv2', toolsMap)
      const tool = toolsMap.get('mcp__struct-srv2__echo')!
      const result = await tool.execute({ message: 'x' }, {} as any)
      expect(result.content).toContain('(empty result)')
      expect(result.content).toContain('<untrusted_content source="mcp:struct-srv2">')
    } finally {
      spy.mockRestore()
    }
  })
})
