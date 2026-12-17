import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  McpClient,
  connectTimeoutMs,
  DEFAULT_CONNECT_TIMEOUT_MS,
  PACKAGE_MANAGER_CONNECT_TIMEOUT_MS,
} from '../../src/mcp/client'
import { StdioTransport, DEFAULT_REQUEST_TIMEOUT_MS } from '../../src/mcp/transport'
import { TokenStore } from '../../src/mcp/token-store'
import { credentialBinding } from '../../src/mcp/oauth'

/** Minimal HTTP MCP endpoint: answers initialize / tools/list, then can go away. */
function httpEndpoint(state: { reachable: boolean }) {
  return async (_url: string, init?: RequestInit): Promise<Response> => {
    if (!state.reachable) throw new TypeError('fetch failed')

    const body = JSON.parse(String(init?.body ?? '{}')) as {
      id?: number
      method?: string
    }
    const reply = (result: unknown): Response =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })

    if (body.method === 'initialize') {
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'http-mock', version: '1.0.0' },
        instructions: 'HTTP MOCK GUIDANCE',
      })
    }
    if (body.method === 'tools/list') {
      return reply({ tools: [{ name: 'echo', description: 'Echo', inputSchema: {} }] })
    }
    if (body.method === 'tools/call') {
      const params = (JSON.parse(String(init?.body ?? '{}')) as { params?: { name?: string } })
        .params
      if (params?.name !== 'echo') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            error: { code: -32601, message: `Unknown tool: ${params?.name}` },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return reply({ content: [{ type: 'text', text: 'Echo: hi' }] })
    }
    // notifications/initialized has no id and no response body.
    return new Response('', { status: 202 })
  }
}

describe('McpClient', () => {
  afterEach(async () => {
    await McpClient.getInstance().closeAll()
    McpClient.resetInstance()
  })

  describe('connect and disconnect', () => {
    it('connects to a mock MCP server', async () => {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      const conn = client.getConnection('mock')
      expect(conn).toBeDefined()
      expect(conn!.status).toBe('connected')
      expect(conn!.serverInfo).toBeDefined()
    })

    it('discovers tools on connect', async () => {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      const tools = client.getTools('mock')
      expect(tools).toHaveLength(2)
      expect(tools.map((t) => t.name)).toContain('echo')
      expect(tools.map((t) => t.name)).toContain('add')
    })

    it('disconnects a server', async () => {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      client.disconnect('mock')
      expect(client.getConnection('mock')).toBeUndefined()
    })

    it('is a singleton across calls', () => {
      const a = McpClient.getInstance()
      const b = McpClient.getInstance()
      expect(a).toBe(b)
    })
  })

  describe('connect timeout', () => {
    it('fails fast when the server hangs during handshake', async () => {
      const client = McpClient.getInstance()
      process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS = '500'
      try {
        const started = Date.now()
        await expect(
          client.connect({ name: 'hang', command: 'sleep', args: ['30'] }),
        ).rejects.toThrow(/timed out/)
        expect(Date.now() - started).toBeLessThan(5_000)
      } finally {
        delete process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS
      }
    })

    it('包装器命令拿放宽的预算，其余仍是默认值', () => {
      // 判据看的是**命令名**，不是参数：冷缓存时 npm 的下载发生在子进程里，
      // 时间全耗在 `initialize()` 等回包上 —— 默认 15s 只够暖缓存。
      for (const wrapper of ['npx', '/usr/local/bin/npx', 'npx.cmd', 'npm', 'bunx']) {
        expect(connectTimeoutMs(wrapper), wrapper).toBe(PACKAGE_MANAGER_CONNECT_TIMEOUT_MS)
      }
      for (const plain of ['python3', '/usr/bin/graft', undefined]) {
        expect(connectTimeoutMs(plain), String(plain)).toBe(DEFAULT_CONNECT_TIMEOUT_MS)
      }
    })

    it('环境变量仍然压过两者', () => {
      process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS = '1234'
      try {
        expect(connectTimeoutMs('npx')).toBe(1234)
        expect(connectTimeoutMs('python3')).toBe(1234)
      } finally {
        delete process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS
      }
    })

    it('放宽后的预算必须留在 initialize 的请求超时之内', () => {
      // 越过它，握手会先被 sendRequest 的 60s 时限打断 —— 换的是错误文案，
      // 不是「更宽容」。这条把「为什么是 45 不是 120」钉在代码里。
      expect(PACKAGE_MANAGER_CONNECT_TIMEOUT_MS).toBeLessThan(DEFAULT_REQUEST_TIMEOUT_MS)
    })
  })

  describe('callTool', () => {
    it('calls a tool on a connected server', async () => {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      const result = await client.callTool('mock', 'echo', { message: 'test' })
      expect(result.content[0]!.text).toContain('Echo: test')
      expect(result.isError).toBeFalsy()
    })

    it('returns error for unconnected server', async () => {
      const client = McpClient.getInstance()
      const result = await client.callTool('nonexistent', 'some-tool')
      expect(result.isError).toBe(true)
      expect(result.content[0]!.text).toContain('not connected')
    })
  })

  describe('callTool request timeout', () => {
    it('times out a slow tool call when request_timeout_ms is set', async () => {
      const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
        const body = JSON.parse(init!.body as string) as { id: number; method: string }
        const base = { jsonrpc: '2.0', id: body.id }
        const headers = { 'content-type': 'application/json' }
        const respond = (result: unknown) =>
          new Response(JSON.stringify({ ...base, result }), { status: 200, headers })
        if (body.method === 'initialize') {
          return respond({
            protocolVersion: '2024-11-05',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'slow', version: '1.0.0' },
          })
        }
        if (body.method === 'tools/list') {
          return respond({
            tools: [
              {
                name: 'search_graph',
                description: '',
                inputSchema: { type: 'object', properties: {} },
              },
            ],
          })
        }
        if (body.method === 'tools/call') {
          // A slow tool that only finishes when the abort signal fires.
          return new Promise<Response>((_resolve, reject) => {
            init!.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            )
          })
        }
        return respond({})
      })
      vi.stubGlobal('fetch', mockFetch)

      try {
        const client = McpClient.getInstance()
        await client.connect({
          name: 'slow',
          url: 'http://localhost:8005/mcp',
          request_timeout_ms: 200,
        })
        const started = Date.now()
        const result = await client.callTool('slow', 'search_graph', {})
        expect(result.isError).toBe(true)
        expect(result.content[0]!.text).toContain('request timeout')
        expect(Date.now() - started).toBeLessThan(1000)
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('multiple servers', () => {
    it('manages multiple connections', async () => {
      const client = McpClient.getInstance()

      await client.connect({
        name: 'server-a',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      await client.connect({
        name: 'server-b',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      const connections = client.listConnections()
      expect(connections).toHaveLength(2)
      expect(connections.map((c) => c.config.name)).toContain('server-a')
      expect(connections.map((c) => c.config.name)).toContain('server-b')

      client.disconnect('server-a')
      expect(client.listConnections()).toHaveLength(1)
    })
  })

  describe('closeAll', () => {
    it('closes all connections', async () => {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })

      await client.closeAll()
      expect(client.listConnections()).toHaveLength(0)
    })
  })

  describe('HTTP connect', () => {
    it('connects to a Streamable HTTP MCP server via url', async () => {
      const mockFetch = vi.fn(async (input: string, init?: RequestInit) => {
        const body = JSON.parse(init!.body as string) as { id: number; method: string }
        const base = { jsonrpc: '2.0', id: body.id }
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              ...base,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'http-mock', version: '1.0.0' },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (body.method === 'tools/list') {
          return new Response(
            JSON.stringify({
              ...base,
              result: {
                tools: [
                  {
                    name: 'search_graph',
                    description: 'Search entities',
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ ...base, result: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      })
      vi.stubGlobal('fetch', mockFetch)

      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'http-mock', url: 'http://localhost:8004/mcp' })

        const conn = client.getConnection('http-mock')
        expect(conn).toBeDefined()
        expect(conn!.status).toBe('connected')
        expect(conn!.serverInfo?.name).toBe('http-mock')
        expect(client.getTools('http-mock').map((t) => t.name)).toContain('search_graph')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // `connected` 是对「服务器 + 它的工具列表」的断言。握手一完就置位的话，
    // 并发的第二个 connect() 会在 tools/list 还在飞的时候提前返回，调用者
    // 于是按空的工具列表完成注册，而列表落地后又没有任何东西再通知它。
    it('并发的第二个 connect 不会在 tools/list 返回之前提前完成', async () => {
      let releaseTools: (() => void) | undefined
      const toolsGate = new Promise<void>((resolve) => {
        releaseTools = resolve
      })
      const mockFetch = vi.fn(async (_input: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string }
        const base = { jsonrpc: '2.0', id: body.id }
        if (body.method === 'initialize') {
          return new Response(
            JSON.stringify({
              ...base,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: {} },
                serverInfo: { name: 'racy', version: '1.0.0' },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        if (body.method === 'tools/list') {
          await toolsGate
          return new Response(
            JSON.stringify({
              ...base,
              result: { tools: [{ name: 'late_tool', description: 'L', inputSchema: {} }] },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response('', { status: 202 })
      })
      vi.stubGlobal('fetch', mockFetch)

      try {
        const client = McpClient.getInstance()
        const config = { name: 'racy', url: 'http://localhost:8004/mcp' }
        const first = client.connect(config)

        // 等到第一次 connect 真的进了 tools/list（判据是请求已发出且还没回来）。
        const deadline = Date.now() + 2000
        while (
          Date.now() < deadline &&
          !mockFetch.mock.calls.some(
            (c) =>
              (
                JSON.parse(String((c[1] as RequestInit | undefined)?.body ?? '{}')) as {
                  method?: string
                }
              ).method === 'tools/list',
          )
        ) {
          await new Promise((r) => setTimeout(r, 10))
        }

        let secondSettled = false
        const second = client.connect(config).then(() => {
          secondSettled = true
        })
        // 给「提前返回」足够的机会发生 —— 旧行为在这里就完成了。
        await new Promise((r) => setTimeout(r, 50))
        const settledBeforeTools = secondSettled

        releaseTools!()
        await Promise.all([first, second])

        expect(settledBeforeTools, '第二个 connect 在工具列表回来之前就完成了').toBe(false)
        expect(client.getTools('racy').map((t) => t.name)).toContain('late_tool')
        expect(client.getConnection('racy')!.status).toBe('connected')
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('OAuth-configured servers', () => {
    const OAUTH_CONFIG = {
      name: 'oauth-mock',
      url: 'http://localhost:8004/mcp',
      auth: {
        type: 'oauth' as const,
        authorizationUrl: 'https://auth.example/authorize',
        tokenUrl: 'https://auth.example/token',
        clientId: 'client-1',
      },
    }

    /** Seed the same store McpClient reads, bound to this exact config. */
    function seedToken(config: typeof OAUTH_CONFIG, accessToken: string): void {
      const store = new TokenStore()
      store.delete(config.name)
      store.save(config.name, {
        accessToken,
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        boundTo: credentialBinding(config),
      })
    }

    it('connect() sends the stored OAuth token as a Bearer header', async () => {
      seedToken(OAUTH_CONFIG, 'seed-access-token')
      const authHeaders: Array<string | null> = []
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const h = new Headers(init?.headers as Record<string, string>)
          authHeaders.push(h.get('authorization'))
          const body = JSON.parse(init!.body as string) as { id: number; method: string }
          const base = { jsonrpc: '2.0', id: body.id }
          const result =
            body.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'oauth-mock', version: '1.0.0' },
                }
              : { tools: [] }
          return new Response(JSON.stringify({ ...base, result }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }),
      )

      try {
        const client = McpClient.getInstance()
        await client.connect(OAUTH_CONFIG)
        expect(client.getConnection('oauth-mock')!.status).toBe('connected')
        // The token used to be minted and dropped into env where nothing read it.
        expect(authHeaders).toContain('Bearer seed-access-token')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('callTool() turns an insufficient-scope refusal into a re-authenticate message', async () => {
      seedToken(OAUTH_CONFIG, 'seed-access-token')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(init!.body as string) as { id: number; method: string }
          const base = { jsonrpc: '2.0', id: body.id }
          if (body.method === 'tools/call') {
            return new Response(JSON.stringify({ detail: 'scope' }), {
              status: 403,
              headers: {
                'content-type': 'application/json',
                'www-authenticate': 'Bearer error="insufficient_scope", scope="files:write"',
              },
            })
          }
          const result =
            body.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'oauth-mock', version: '1.0.0' },
                }
              : { tools: [{ name: 'echo', description: 'Echo', inputSchema: {} }] }
          return new Response(JSON.stringify({ ...base, result }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }),
      )

      try {
        const client = McpClient.getInstance()
        await client.connect(OAUTH_CONFIG)
        const result = await client.callTool('oauth-mock', 'echo', {})
        expect(result.isError).toBe(true)
        // Naming the server and the exact command is the whole point — a bare
        // "403" leaves the user with nothing to do.
        expect(result.content[0]!.text).toContain('oauth-mock')
        expect(result.content[0]!.text).toContain('/mcp connect oauth-mock')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('re-authenticate asks for the scopes the server named in the refusal', async () => {
      seedToken(OAUTH_CONFIG, 'seed-access-token')
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init?: RequestInit) => {
          const body = JSON.parse(init!.body as string) as { id: number; method: string }
          const base = { jsonrpc: '2.0', id: body.id }
          if (body.method === 'tools/call') {
            return new Response(JSON.stringify({ detail: 'scope' }), {
              status: 403,
              headers: {
                'content-type': 'application/json',
                'www-authenticate': 'Bearer error="insufficient_scope", scope="files:write"',
              },
            })
          }
          const result =
            body.method === 'initialize'
              ? {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'oauth-mock', version: '1.0.0' },
                }
              : { tools: [{ name: 'echo', description: 'Echo', inputSchema: {} }] }
          return new Response(JSON.stringify({ ...base, result }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }),
      )

      try {
        const client = McpClient.getInstance()
        await client.connect(OAUTH_CONFIG)
        await client.callTool('oauth-mock', 'echo', {})

        const fakeOauth = {
          forget: vi.fn(),
          getValidAccessToken: vi.fn(async () => 'fresh-token'),
        }
        ;(client as unknown as { _oauthClient: typeof fakeOauth })._oauthClient = fakeOauth
        await client.reauthenticate(OAUTH_CONFIG)

        expect(fakeOauth.forget).toHaveBeenCalledWith('oauth-mock')
        expect(fakeOauth.getValidAccessToken).toHaveBeenCalledWith('oauth-mock', OAUTH_CONFIG, [
          'files:write',
        ])
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('server instructions', () => {
    /**
     * `listConnections()` 是**逐字段显式投影**，不是展开。漏一个字段就静默丢值 ——
     * 而 `index.tsx` 的接线读的正是它（喂给 `buildMcpInstructionsBlock`）。
     * 存下来却传不出去，与没接线只差一点内存占用。
     */
    it('initialize 自带的 instructions 存进连接，并经 listConnections() 透出', async () => {
      vi.stubGlobal('fetch', httpEndpoint({ reachable: true }))
      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'http-mock', url: 'http://localhost:8006/mcp' })

        expect(client.getConnection('http-mock')?.instructions).toBe('HTTP MOCK GUIDANCE')

        const projected = client.listConnections().find((c) => c.config.name === 'http-mock')
        expect(projected?.instructions, 'listConnections 丢了它 ⇒ 接线读到的永远是 undefined').toBe(
          'HTTP MOCK GUIDANCE',
        )
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('tools/list_changed coalescing', () => {
    // The notification handler is wired to a private method; spy on the round
    // trip it triggers to observe how many refreshes a burst actually causes.
    function protocolOf(client: McpClient, name: string) {
      const conn = (
        client as unknown as {
          connections: Map<string, { protocol: { listTools(): Promise<unknown[]> } }>
        }
      ).connections.get(name)
      if (!conn) throw new Error(`no connection "${name}"`)
      return conn.protocol
    }

    async function connectMock(): Promise<McpClient> {
      const client = McpClient.getInstance()
      await client.connect({
        name: 'mock',
        command: 'bun',
        args: ['run', 'test/mcp/mock-server.ts'],
      })
      return client
    }

    const settle = (ms = 600) => new Promise((r) => setTimeout(r, ms))

    it('coalesces a burst of notifications into one tools/list round trip', async () => {
      const client = await connectMock()
      const listTools = vi.spyOn(protocolOf(client, 'mock'), 'listTools')

      // A server emitting one notification per added tool looks like this.
      for (let i = 0; i < 50; i++) client.onToolsChanged('mock')
      await settle()

      expect(listTools).toHaveBeenCalledTimes(1)
    })

    it('does not latch — a later notification triggers another refresh', async () => {
      const client = await connectMock()
      const listTools = vi.spyOn(protocolOf(client, 'mock'), 'listTools')

      client.onToolsChanged('mock')
      await settle()
      client.onToolsChanged('mock')
      await settle()

      expect(listTools).toHaveBeenCalledTimes(2)
    })

    it('drops a pending refresh when the server is disconnected', async () => {
      const client = await connectMock()
      const listTools = vi.spyOn(protocolOf(client, 'mock'), 'listTools')

      client.onToolsChanged('mock')
      client.disconnect('mock')
      await settle()

      expect(listTools).not.toHaveBeenCalled()
    })

    it('ignores a notification for an unknown server', () => {
      expect(() => McpClient.getInstance().onToolsChanged('nope')).not.toThrow()
    })

    it('does not lose a tools/list_changed that lands during the initial connect', async () => {
      let listCalls = 0
      const client = McpClient.getInstance()
      const reply = (id: unknown, result: unknown) =>
        new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string }
        if (body.method === 'initialize') {
          return reply(body.id, {
            protocolVersion: '2024-11-05',
            capabilities: { tools: { listChanged: true } },
            serverInfo: { name: 'race-mock', version: '1.0.0' },
          })
        }
        if (body.method === 'tools/list') {
          listCalls++
          if (listCalls === 1) {
            // The server changed its list while the first list was in flight.
            client.onToolsChanged('race')
          }
          return reply(body.id, {
            tools: [
              {
                name: listCalls === 1 ? 'stale_tool' : 'fresh_tool',
                description: '',
                inputSchema: {},
              },
            ],
          })
        }
        return new Response('', { status: 202 })
      })
      try {
        await client.connect({ name: 'race', url: 'http://localhost:8011/mcp' })
        await settle(200)
        expect(listCalls).toBe(2)
        expect(client.getConnection('race')?.tools.map((t) => t.name)).toEqual(['fresh_tool'])
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('liveness', () => {
    it('reports a connection whose server went away as errored', async () => {
      // Without this the connection keeps status 'connected' forever, so /mcp
      // shows a green server that answers nothing — and only a reconnect can
      // clear it.
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'flaky', url: 'http://localhost:8004/mcp' })
        expect(client.getConnection('flaky')!.status).toBe('connected')

        state.reachable = false
        const result = await client.callTool('flaky', 'echo', { message: 'hi' })

        expect(result.isError).toBe(true)
        expect(client.getConnection('flaky')!.status).toBe('error')
        expect(client.getConnectedServers()).not.toContain('flaky')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('keeps a reachable server connected when a tool call fails', async () => {
      // Guard: a tool that errors is not a dead connection.
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'flaky', url: 'http://localhost:8004/mcp' })

        const result = await client.callTool('flaky', 'nonexistent', {})

        expect(result.isError).toBe(true)
        expect(client.getConnection('flaky')!.status).toBe('connected')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // ── 295-018：意外掉线要能自己回来 ──
    it('开了自动重连后，一次意外掉线会触发 reconnect（否则这条链路只有 /mcp reconnect 能走）', async () => {
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        client.setAutoReconnect(true)
        await client.connect({ name: 'flaky', url: 'http://localhost:8004/mcp' })

        // 观察 reconnect 的**调用**而不是它的结果：真实重连要退避 1s 起、且这个 mock
        // 已经不可达，等结果会让用例变慢且脆。
        const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)

        state.reachable = false
        await client.callTool('flaky', 'echo', { message: 'hi' })

        expect(reconnect).toHaveBeenCalledWith('flaky')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('（对照）默认关着 —— 掉线不触发任何重连，行为与接线前逐字一致', async () => {
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'flaky', url: 'http://localhost:8004/mcp' })
        const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)

        state.reachable = false
        await client.callTool('flaky', 'echo', { message: 'hi' })

        expect(reconnect).not.toHaveBeenCalled()
        expect(client.getConnection('flaky')!.status).toBe('error')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('（对照）主动 disconnect 不算掉线 —— 不触发重连', async () => {
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        client.setAutoReconnect(true)
        await client.connect({ name: 'flaky', url: 'http://localhost:8004/mcp' })
        const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)

        client.disconnect('flaky')

        expect(reconnect).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    // ── 启动失败不是判决书：一个「还没起来」的服务器要能自己回来 ──
    it('启动时连不上（可重试的失败）⇒ 排入后台重连，而不是整个会话都没有这个服务器', async () => {
      // 用户看到的是启动横幅上的一行 `MCP connect timed out … after 15000ms`。
      // 在此之前那行就是结论：status 锁成 error、工具一个都不注册，服务器 5 秒后
      // 起来了也没有任何东西会再去问它一次 —— 与「中途掉线自动重连」是两套待遇。
      const state = { reachable: false }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        client.setAutoReconnect(true)
        const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)

        await expect(
          client.connect({ name: 'slow', url: 'http://localhost:8005/mcp' }),
        ).rejects.toThrow()

        expect(reconnect).toHaveBeenCalledWith('slow')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('（对照）关掉自动重连时，启动失败仍然是一次性的（退出码 / 脚本化场景不能被后台进程拖住）', async () => {
      const state = { reachable: false }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        const reconnect = vi.spyOn(client, 'reconnect').mockResolvedValue(undefined)

        await expect(
          client.connect({ name: 'slow', url: 'http://localhost:8005/mcp' }),
        ).rejects.toThrow()

        expect(reconnect).not.toHaveBeenCalled()
        expect(client.getConnection('slow')!.status).toBe('error')
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('重连成功会把新连上的工具推给注册表（启动就失败过的服务器否则永远没有工具）', async () => {
      // 启动路径是 connect() 成功后由调用方 `registerMcpServerTools` 登记的；
      // 一个只在重连里才连上的服务器永远走不到那一步 ⇒ 不推这一下，连接是绿的、
      // 工具表里却一个都没有。
      const state = { reachable: true }
      vi.stubGlobal('fetch', httpEndpoint(state))
      try {
        const client = McpClient.getInstance()
        await client.connect({ name: 'late', url: 'http://localhost:8006/mcp' })

        const seen: Array<{ added: string[] }> = []
        client.on('tools-changed', (name: string, added: Array<{ name: string }> | undefined) => {
          if (name === 'late') seen.push({ added: (added ?? []).map((t) => t.name) })
        })

        await client.reconnect('late')

        expect(seen).toHaveLength(1)
        expect(seen[0]!.added).toContain('echo')
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  describe('two sources naming the same server', () => {
    // 启动时这两条来源是**并发**的：配置里的 server 在 `index.tsx` 一次
    // `Promise.allSettled` 里连，插件的 `.mcp.json` 随后在 `loadPlugins` 里各连一次
    // （同名不吃配置侧的去重 —— 那一步只去重配置内部）。同名撞上时，第二条看到的
    // 是 `status: 'connecting'`，而 `connect()` 只把 `'connected'` 当「已连上」。
    const server = {
      name: 'mock',
      command: 'bun',
      args: ['run', 'test/mcp/mock-server.ts'],
    }

    it('starts one transport per name, and closes every transport it started', async () => {
      const client = McpClient.getInstance()
      const start = vi.spyOn(StdioTransport.prototype, 'start')
      const close = vi.spyOn(StdioTransport.prototype, 'close')

      await Promise.all([client.connect(server), client.connect(server)])
      await client.closeAll()

      expect(start).toHaveBeenCalledTimes(1)
      // 起了几个就得关几个：只关掉 map 里那个，另一个连着它的子进程一起漏掉。
      expect(close).toHaveBeenCalledTimes(start.mock.calls.length)
      start.mockRestore()
      close.mockRestore()
    })

    it('hands both callers the same connected server', async () => {
      const client = McpClient.getInstance()

      await Promise.all([client.connect(server), client.connect(server)])

      expect(client.listConnections()).toHaveLength(1)
      expect(client.getConnection('mock')!.status).toBe('connected')
      expect(
        client
          .getTools('mock')
          .map((t) => t.name)
          .sort(),
      ).toEqual(['add', 'echo'])
    })

    it('does not wedge the name when the shared attempt fails', async () => {
      const client = McpClient.getInstance()
      process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS = '300'
      try {
        const dead = { name: 'mock', command: 'sleep', args: ['30'] }
        const both = await Promise.allSettled([client.connect(dead), client.connect(dead)])
        expect(both.map((r) => r.status)).toEqual(['rejected', 'rejected'])

        // 失败之后这个名字要能重连 —— 合并的那份不能把 entry 永远留在「连接中」。
        await client.connect(server)
        expect(client.getConnection('mock')!.status).toBe('connected')
      } finally {
        delete process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS
      }
    })
  })
})

describe('McpClient.shutdownSync (exit path)', () => {
  it('calls every transport’s synchronous close and clears the singleton', () => {
    const client = McpClient.getInstance()
    const closeSync = vi.fn()
    const connections = (
      client as unknown as {
        connections: Map<string, unknown>
      }
    ).connections
    connections.set('srv', {
      transport: { closeSync },
      tools: [],
      config: { name: 'srv' },
      status: 'connected',
    })

    McpClient.shutdownSync()

    expect(closeSync).toHaveBeenCalledTimes(1)
    expect(connections.size).toBe(0)
  })

  it('negative control: no client yet ⇒ no throw, no client is created', () => {
    const client = McpClient.getInstance()
    ;(client as unknown as { connections: Map<string, unknown> }).connections.clear()
    // Reach into the private static only to model "never connected".
    ;(McpClient as unknown as { instance: unknown }).instance = null
    expect(() => McpClient.shutdownSync()).not.toThrow()
    expect((McpClient as unknown as { instance: unknown }).instance).toBeNull()
  })
})
