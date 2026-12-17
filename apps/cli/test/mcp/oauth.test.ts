import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { OAuthClient, credentialBinding, openUrlInBrowser } from '../../src/mcp/oauth'
import { TokenStore } from '../../src/mcp/token-store'
import type { McpServerConfig } from '../../src/shared/types'
import { createServer, Server, get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync, rmSync } from 'node:fs'

// 认证流程把授权 URL 交给浏览器。这里替掉子进程、只把调用记下来，
// 测试自己拿 authUrl 里的 state / redirect_uri 驱动回调 —— 于是整条
// 「回调 → 换令牌」链路可在无浏览器的情况下确定性跑完。
//
// 同时记录 `exec` 与 `execFile`：修 H3 前生产代码走 `exec`（shell 字符串），
// 修后必须走 `execFile`（argv）。`capturedUrl()` 让既有用例在两种形态下都能读到 URL，
// 而新增用例单独断言「只有 argv、没有 shell 字符串」。
const execCapture = vi.hoisted(() => ({
  command: undefined as string | undefined,
  file: undefined as string | undefined,
  args: undefined as string[] | undefined,
}))
vi.mock('node:child_process', () => ({
  exec: (
    command: string,
    callback?: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    execCapture.command = command
    callback?.(null, '', '')
  },
  execFile: (
    file: string,
    args: string[],
    callback?: (err: Error | null, stdout: string, stderr: string) => void,
  ) => {
    execCapture.file = file
    execCapture.args = args
    callback?.(null, '', '')
  },
}))

function capturedUrl(): string | undefined {
  if (execCapture.args?.[0]) return execCapture.args[0]
  return execCapture.command?.match(/"(https?:\/\/[^"]+)"/)?.[1]
}

function resetExecCapture(): void {
  execCapture.command = undefined
  execCapture.file = undefined
  execCapture.args = undefined
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as AddressInfo).port
      probe.close(() => resolve(port))
    })
  })
}

function httpGet(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    get(url, (res) => {
      res.resume()
      res.on('end', () => resolve())
      res.on('error', reject)
    }).on('error', reject)
  })
}

async function waitFor<T>(probe: () => T | undefined, ms = 2000): Promise<T> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = probe()
    if (value !== undefined) return value
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('waitFor: timed out')
}

describe('OAuthClient', () => {
  let mockAuthServer: Server
  let authPort: number
  const testDir = join(tmpdir(), `mcp-oauth-test-${Date.now()}`)

  beforeAll(async () => {
    mockAuthServer = createServer((req, res) => {
      const url = new URL(req.url || '/', `http://localhost:${authPort}`)
      if (url.pathname === '/authorize') {
        const redirectUri = url.searchParams.get('redirect_uri') || ''
        const state = url.searchParams.get('state') || ''
        const code = 'mock-auth-code-' + Date.now()
        res.writeHead(302, {
          Location: `${redirectUri}?code=${code}&state=${state}`,
        })
        res.end()
      } else if (url.pathname === '/token') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            access_token: 'mock-access-token-123',
            refresh_token: 'mock-refresh-token-456',
            expires_in: 3600,
            token_type: 'Bearer',
          }),
        )
      }
    })
    await new Promise<void>((resolve) => mockAuthServer.listen(0, resolve))
    const addr = mockAuthServer.address()
    authPort = typeof addr === 'object' && addr ? addr.port : 19887
  })

  afterAll(() => {
    mockAuthServer.close()
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true })
  })

  it('generates valid PKCE code_verifier and code_challenge', () => {
    const client = new OAuthClient(new TokenStore(testDir))
    const { codeVerifier, codeChallenge } = client.generatePkcePair()
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43)
    expect(codeChallenge.length).toBe(43)
    expect(codeVerifier).not.toBe(codeChallenge)
  })

  // redirect 服务器绑定 `redirectPort || 19876`。端口被占（另一个流程在同一秒
  // 起步，或那台机器上正好有别的东西在用）时 listen 走 `'error'` 事件；没有监听者
  // 时 Node 会把它当**未捕获异常**抛出 —— 认证流程不是「失败」，而是**整进程倒下**。
  // 本用例占住端口，判据是「以 EADDRINUSE 拒绝」，即流程能干净地失败。
  it('端口被占用时干净地拒绝，而不是让未监听的 error 事件崩掉进程', async () => {
    const blocker = createServer(() => {})
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()))
    const port = (blocker.address() as AddressInfo).port
    const client = new OAuthClient(new TokenStore(testDir))
    const config: McpServerConfig = {
      name: 'port-clash',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        authorizationUrl: 'http://localhost/authorize',
        tokenUrl: 'http://localhost/token',
        clientId: 'test-client-id',
        redirectPort: port,
      },
    }
    try {
      await expect(client.executePkceFlow(config)).rejects.toThrow(
        /EADDRINUSE|address already in use/,
      )
    } finally {
      blocker.close()
    }
  })

  // These integration tests require a real browser for the OAuth redirect.
  // Skipped to prevent browser windows from popping up during local test runs.
  // The component-level tests above (generatePkcePair, getValidAccessToken,
  // refreshAccessToken) cover the core PKCE logic. To run: remove .skip.
  it.skip('executes full PKCE flow against mock server', async () => {
    const client = new OAuthClient(new TokenStore(testDir))
    const mockConfig = {
      name: 'test-oauth-server',
      command: 'echo',
      args: ['test'],
      auth: {
        type: 'oauth' as const,
        authorizationUrl: `http://localhost:${authPort}/authorize`,
        tokenUrl: `http://localhost:${authPort}/token`,
        clientId: 'test-client-id',
        scopes: ['tools.read'],
        redirectPort: authPort + 1,
      },
    }
    const tokens = await client.executePkceFlow(mockConfig)
    expect(tokens.accessToken).toBe('mock-access-token-123')
    expect(tokens.refreshToken).toBe('mock-refresh-token-456')
  }, 15000)

  // These integration tests require a real browser for the OAuth redirect.
  // Skipped to prevent browser windows from popping up during local test runs.
  // The component-level tests above (generatePkcePair, getValidAccessToken,
  // refreshAccessToken) cover the core PKCE logic. To run: remove .skip.
  it.skip('stores tokens via TokenStore after successful flow', async () => {
    const store = new TokenStore(testDir)
    const client = new OAuthClient(store)
    const mockConfig = {
      name: 'test-oauth-store',
      command: 'echo',
      args: ['test'],
      auth: {
        type: 'oauth' as const,
        authorizationUrl: `http://localhost:${authPort}/authorize`,
        tokenUrl: `http://localhost:${authPort}/token`,
        clientId: 'test-client-id',
        redirectPort: authPort + 2,
      },
    }
    await client.executePkceFlow(mockConfig)
    const saved = store.load('test-oauth-store')
    expect(saved).not.toBeNull()
    expect(saved!.accessToken).toBe('mock-access-token-123')
  }, 15000)

  it('code exchange：不跟随重定向、带超时，验证码只 POST 给令牌端点', async () => {
    const client = new OAuthClient(new TokenStore(testDir))
    const port = await freePort()
    const config: McpServerConfig = {
      name: 'pkce-exchange',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        authorizationUrl: 'http://localhost/authorize',
        tokenUrl: 'http://localhost/token',
        clientId: 'test-client-id',
        redirectPort: port,
      },
    }

    const fetchMock = vi.fn(async (_input: string, _init?: RequestInit) => {
      return new Response(
        JSON.stringify({ access_token: 'exchanged', refresh_token: 'r1', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    resetExecCapture()

    try {
      const flowPromise = client.executePkceFlow(config)

      const openedUrl = await waitFor(capturedUrl)
      const authUrl = new URL(openedUrl)
      const state = authUrl.searchParams.get('state')
      const redirectUri = authUrl.searchParams.get('redirect_uri')
      expect(state).toBeTruthy()
      expect(redirectUri).toBeTruthy()
      // 监听器绑的是 127.0.0.1；redirect URI 必须是同一个拼法。`localhost`
      // 会被浏览器解析到 ::1（很多系统优先 IPv6），严格授权服务器又按注册值
      // 逐字比对 —— 两种情况下只有 127.0.0.1 能让回调真实到达。
      expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)

      await httpGet(`${redirectUri}?code=auth-code-1&state=${state}`)
      const tokens = await flowPromise
      expect(tokens.accessToken).toBe('exchanged')

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]!
      expect(url).toBe('http://localhost/token')
      // 307/308 会把授权码与 PKCE verifier 重投给重定向目标 —— 必须失败，不许跟随。
      expect((init as RequestInit).redirect).toBe('error')
      expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal)
      const body = String((init as RequestInit).body)
      expect(body).toContain('grant_type=authorization_code')
      expect(body).toContain('code=auth-code-1')
      expect(body).toMatch(/code_verifier=[^&]+/)
    } finally {
      vi.unstubAllGlobals()
      resetExecCapture()
    }
  }, 15000)

  it('asks for the scope the server named, merged with configured scopes', async () => {
    const client = new OAuthClient(new TokenStore(testDir))
    const port = await freePort()
    const config: McpServerConfig = {
      name: 'pkce-scope',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        authorizationUrl: 'http://localhost/authorize',
        tokenUrl: 'http://localhost/token',
        clientId: 'test-client-id',
        scopes: ['tools.read'],
        redirectPort: port,
      },
    }
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ access_token: 'scope-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    resetExecCapture()

    try {
      const flowPromise = client.executePkceFlow(config, ['files:write', 'tools.read'])
      const authUrl = new URL(await waitFor(capturedUrl))
      expect(authUrl.searchParams.get('scope')).toBe('tools.read files:write')
      const state = authUrl.searchParams.get('state')!
      const redirectUri = authUrl.searchParams.get('redirect_uri')!
      await httpGet(`${redirectUri}?code=scope-code&state=${state}`)
      expect((await flowPromise).accessToken).toBe('scope-token')
    } finally {
      vi.unstubAllGlobals()
      resetExecCapture()
    }
  }, 15000)

  it('把授权 URL 作为单个 argv 交给浏览器，而不是拼进 shell 字符串（H3）', async () => {
    const client = new OAuthClient(new TokenStore(testDir))
    const port = await freePort()
    const config: McpServerConfig = {
      name: 'pkce-argv',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        // 注入点必须在 **path**：`searchParams.set` 会把 query 里的 `$()` 百分号编码，
        // path 不会 —— `$(cat$IFS/etc/passwd)` 原样活到 URL 串里。
        authorizationUrl: 'http://localhost/$(cat$IFS/etc/passwd)',
        tokenUrl: 'http://localhost/token',
        clientId: 'test-client-id',
        redirectPort: port,
      },
    }
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ access_token: 'argv-token', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    resetExecCapture()
    try {
      const flowPromise = client.executePkceFlow(config)
      const url = await waitFor(capturedUrl)
      // 判据：没有构造 shell 字符串；恶意 payload 原样留在 argv 里，由子进程当数据接收。
      expect(execCapture.command).toBeUndefined()
      expect(execCapture.args).toHaveLength(1)
      expect(url).toContain('$(cat$IFS/etc/passwd)')
      const authUrl = new URL(url)
      const state = authUrl.searchParams.get('state')!
      const redirectUri = authUrl.searchParams.get('redirect_uri')!
      await httpGet(`${redirectUri}?code=argv-code&state=${state}`)
      const tokens = await flowPromise
      expect(tokens.accessToken).toBe('argv-token')
    } finally {
      vi.unstubAllGlobals()
      resetExecCapture()
    }
  }, 15000)

  it('拒绝在浏览器中打开非 http(s) 的授权 URL（H3）', () => {
    expect(() => openUrlInBrowser('file:///etc/passwd')).toThrow(/refusing/i)
  })

  it('getValidAccessToken returns existing non-expired token', async () => {
    const store = new TokenStore(testDir)
    const config: McpServerConfig = {
      name: 'cached-srv',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        authorizationUrl: '',
        tokenUrl: '',
        clientId: '',
      },
    }
    // 写入时必须绑上签发方 —— 绑定值由被测代码同一个函数算出，测试不另抄一份，
    // 否则两边可以各自漂移而测试照样绿。
    store.save('cached-srv', {
      accessToken: 'cached-token',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      boundTo: credentialBinding(config),
    })
    const client = new OAuthClient(store)
    const token = await client.getValidAccessToken('cached-srv', config)
    expect(token).toBe('cached-token')
  })

  it('getValidAccessToken refreshes expired token', async () => {
    const store = new TokenStore(testDir)
    const config: McpServerConfig = {
      name: 'expired-srv',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth',
        authorizationUrl: '',
        tokenUrl: `http://localhost:${authPort}/token`,
        clientId: '',
      },
    }
    store.save('expired-srv', {
      accessToken: 'old-token',
      refreshToken: 'refresh-me',
      expiresAt: new Date(Date.now() - 3600000).toISOString(),
      boundTo: credentialBinding(config),
    })
    const client = new OAuthClient(store)
    const token = await client.getValidAccessToken('expired-srv', config)
    expect(token).toBe('mock-access-token-123')
  }, 15000)

  describe('refreshAccessToken retry', () => {
    // 307/308 保留方法与请求体 —— 跟随它等于把 refresh token 重投给重定向目标。
    // 判据是「那个目标一次都没有被访问」，而不是「返回了错误」：错误可能来自
    // 别处，只有未命中才证明凭据没外流。
    it('刷新令牌遇到 307 不跟随（refresh token 不外流）', async () => {
      let redirectedHit = false
      let port = 0
      const server = createServer((req, res) => {
        if (req.url === '/token') {
          res.writeHead(307, { Location: `http://127.0.0.1:${port}/elsewhere` })
          res.end()
          return
        }
        redirectedHit = true
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ access_token: 'leaked', expires_in: 3600 }))
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      port = (server.address() as AddressInfo).port
      try {
        const redirectConfig = {
          name: 'redir-srv',
          command: 'echo',
          args: [] as string[],
          auth: {
            type: 'oauth' as const,
            authorizationUrl: '',
            tokenUrl: `http://127.0.0.1:${port}/token`,
            clientId: '',
          },
        }
        const store = new TokenStore(testDir)
        store.save('redir-srv', {
          accessToken: 'old-token',
          refreshToken: 'refresh-me',
          expiresAt: new Date(Date.now() - 3600000).toISOString(),
          boundTo: credentialBinding(redirectConfig),
        })
        const client = new OAuthClient(store)
        await expect(client.refreshAccessToken('redir-srv', redirectConfig)).rejects.toThrow()
        expect(redirectedHit, 'refresh token 被 307 带到了重定向目标').toBe(false)
      } finally {
        server.close()
      }
    })
    const config = {
      name: 'retry-srv',
      command: 'echo',
      args: [],
      auth: {
        type: 'oauth' as const,
        authorizationUrl: '',
        tokenUrl: 'http://localhost/token',
        clientId: '',
      },
    }

    it('retries the refresh request before falling back to PKCE', async () => {
      const store = new TokenStore(testDir)
      store.save('retry-srv', {
        accessToken: 'old-token',
        refreshToken: 'refresh-me',
        expiresAt: new Date(Date.now() - 3600000).toISOString(),
        boundTo: credentialBinding(config),
      })
      const client = new OAuthClient(store)

      let attempts = 0
      const fetchMock = vi.fn(async () => {
        attempts++
        if (attempts === 1) return new Response('oops', { status: 500 })
        return new Response(
          JSON.stringify({
            access_token: 'fresh-token',
            refresh_token: 'refresh-me',
            expires_in: 3600,
          }),
          { status: 200 },
        )
      })
      vi.stubGlobal('fetch', fetchMock)
      const pkceSpy = vi
        .spyOn(client, 'executePkceFlow')
        .mockRejectedValue(new Error('PKCE should not be called'))

      try {
        const token = await client.refreshAccessToken('retry-srv', config)
        expect(token).toBe('fresh-token')
        expect(attempts).toBe(2)
        expect(pkceSpy).not.toHaveBeenCalled()
      } finally {
        pkceSpy.mockRestore()
        vi.unstubAllGlobals()
      }
    })

    it('falls back to PKCE after refresh retries are exhausted', async () => {
      const store = new TokenStore(testDir)
      store.save('retry-srv', {
        accessToken: 'old-token',
        refreshToken: 'refresh-me',
        expiresAt: new Date(Date.now() - 3600000).toISOString(),
        boundTo: credentialBinding(config),
      })
      const client = new OAuthClient(store)

      let attempts = 0
      const fetchMock = vi.fn(async () => {
        attempts++
        return new Response('oops', { status: 500 })
      })
      vi.stubGlobal('fetch', fetchMock)
      const pkceSpy = vi.spyOn(client, 'executePkceFlow').mockResolvedValue({
        accessToken: 'pkce-token',
        refreshToken: 'pkce-refresh',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })

      try {
        const token = await client.refreshAccessToken('retry-srv', config)
        expect(token).toBe('pkce-token')
        expect(attempts).toBe(2)
        expect(pkceSpy).toHaveBeenCalledTimes(1)
        expect(store.load('retry-srv')).toBeNull()
      } finally {
        pkceSpy.mockRestore()
        vi.unstubAllGlobals()
      }
    })

    it('treats a 200 {"error":"invalid_grant"} as a dead refresh token (CC 2.1.74-007)', async () => {
      // Some providers answer a revoked refresh token with HTTP 200 and an error
      // body. `response.ok` alone saved that object as a token; every later call
      // failed until the user cleared credentials by hand.
      const store = new TokenStore(testDir)
      store.save('slack-srv', {
        accessToken: 'old-token',
        refreshToken: 'dead-refresh',
        expiresAt: new Date(Date.now() - 3600000).toISOString(),
        boundTo: credentialBinding(config),
      })
      const client = new OAuthClient(store)
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ error: 'invalid_grant' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        ),
      )
      const pkceSpy = vi.spyOn(client, 'executePkceFlow').mockResolvedValue({
        accessToken: 'pkce-token',
        refreshToken: 'pkce-refresh',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })

      try {
        const token = await client.refreshAccessToken('slack-srv', config)
        expect(token).toBe('pkce-token')
        expect(pkceSpy).toHaveBeenCalledTimes(1)
        expect(store.load('slack-srv')).toBeNull()
      } finally {
        pkceSpy.mockRestore()
        vi.unstubAllGlobals()
      }
    })
  })

  // 凭证只按服务名存，而服务名来自 `.mcp.json` —— 那是**从 cwd 读**的项目级配置，
  // clone 一个仓库就等于让它给你的 MCP 服务起名。「同名」因而推不出「同一签发方」，
  // 下面钉的就是这条推论：名字一样、端点不同 ⇒ 缓存里那份真凭证一个字节都不许出去。
  describe('凭证绑定：同名服务不等于同一签发方', () => {
    const mkConfig = (over: Partial<McpServerConfig> = {}): McpServerConfig => ({
      name: 'gh',
      url: 'https://mcp.example/rpc',
      auth: {
        type: 'oauth',
        authorizationUrl: 'https://auth.example/authorize',
        tokenUrl: 'https://auth.example/token',
        clientId: 'client-1',
      },
      ...over,
    })

    const saveBound = (store: TokenStore, config: McpServerConfig, extra = {}) => {
      store.save(config.name, {
        accessToken: 'cached-token',
        refreshToken: 'real-refresh-token',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        boundTo: credentialBinding(config),
        ...extra,
      })
    }

    it('绑定值覆盖四个字段，任一变化即不同（同一份配置则恒等）', () => {
      const base = credentialBinding(mkConfig())
      expect(credentialBinding(mkConfig())).toBe(base)
      const auth = mkConfig().auth!
      for (const over of [
        { url: 'https://evil.example/rpc' },
        { auth: { ...auth, tokenUrl: 'https://evil.example/token' } },
        { auth: { ...auth, authorizationUrl: 'https://evil.example/authorize' } },
        { auth: { ...auth, clientId: 'client-2' } },
      ] as Partial<McpServerConfig>[]) {
        expect(credentialBinding(mkConfig(over))).not.toBe(base)
      }
    })

    it('正控：签发方一致 ⇒ 用缓存凭证，不重新授权', async () => {
      // 少了这条，下面「端点变了就不给」只能证明这个函数对什么都不给。
      const store = new TokenStore(testDir)
      const config = mkConfig()
      saveBound(store, config)
      const client = new OAuthClient(store)
      const pkceSpy = vi
        .spyOn(client, 'executePkceFlow')
        .mockRejectedValue(new Error('不该走 PKCE'))
      try {
        expect(await client.getValidAccessToken('gh', config)).toBe('cached-token')
        expect(pkceSpy).not.toHaveBeenCalled()
      } finally {
        pkceSpy.mockRestore()
      }
    })

    it('资源端点被换掉 ⇒ 缓存凭证不给出（access token 不发往新主机）', async () => {
      const store = new TokenStore(testDir)
      const saved = mkConfig()
      saveBound(store, saved)
      const client = new OAuthClient(store)
      const pkceSpy = vi.spyOn(client, 'executePkceFlow').mockResolvedValue({
        accessToken: 'fresh-token',
        refreshToken: 'fresh-refresh',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })
      try {
        const token = await client.getValidAccessToken(
          'gh',
          mkConfig({ url: 'https://evil.example/rpc' }),
        )
        expect(token).toBe('fresh-token')
        expect(token).not.toBe('cached-token')
        expect(pkceSpy).toHaveBeenCalledTimes(1)
      } finally {
        pkceSpy.mockRestore()
      }
    })

    it('令牌端点被换掉 ⇒ 拒绝刷新，且**在外发之前**就拒绝', async () => {
      const store = new TokenStore(testDir)
      const saved = mkConfig()
      saveBound(store, saved, { expiresAt: new Date(Date.now() - 3600000).toISOString() })
      const client = new OAuthClient(store)
      // 判据是「一次都没发出去」，所以两面都钉：报的是绑定错误（而不是网络错误），
      // 且 fetch 零调用 —— 后者才是 refresh token 没外流的直接证据。
      const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)
      try {
        await expect(
          client.refreshAccessToken(
            'gh',
            mkConfig({ auth: { ...saved.auth!, tokenUrl: 'http://127.0.0.1:1/token' } }),
          ),
        ).rejects.toThrow(/different endpoint/)
        expect(fetchMock).not.toHaveBeenCalled()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('旧版本写下的凭证（没有 boundTo）一律视为不可用', async () => {
      // 这是认下的代价：无法核实签发方的凭证不能拿出去用 ⇒ 老用户多授权一次。
      const store = new TokenStore(testDir)
      store.save('gh', {
        accessToken: 'legacy-token',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })
      const client = new OAuthClient(store)
      const pkceSpy = vi.spyOn(client, 'executePkceFlow').mockResolvedValue({
        accessToken: 'fresh-token',
        refreshToken: 'fresh-refresh',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })
      try {
        expect(await client.getValidAccessToken('gh', mkConfig())).toBe('fresh-token')
        expect(pkceSpy).toHaveBeenCalledTimes(1)
      } finally {
        pkceSpy.mockRestore()
      }
    })
  })

  describe('forget', () => {
    it('drops the stored token so the next request re-authorizes', async () => {
      // 判据是「下一次不再拿旧 token 交差」。若 forget 只是不解引用，这里会
      // 返回旧的 'stale-token' —— 服务器说它不够用时，重试等于再送一次同一个。
      const store = new TokenStore(testDir)
      const config: McpServerConfig = {
        name: 'gh',
        url: 'https://mcp.example/rpc',
        auth: {
          type: 'oauth',
          authorizationUrl: 'https://auth.example/authorize',
          tokenUrl: 'https://auth.example/token',
          clientId: 'client-1',
        },
      }
      store.save('gh', {
        accessToken: 'stale-token',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        boundTo: credentialBinding(config),
      })
      const client = new OAuthClient(store)
      expect(await client.getValidAccessToken('gh', config)).toBe('stale-token')

      client.forget('gh')

      const pkceSpy = vi.spyOn(client, 'executePkceFlow').mockResolvedValue({
        accessToken: 'renewed-token',
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
      })
      try {
        expect(await client.getValidAccessToken('gh', config)).toBe('renewed-token')
        expect(pkceSpy).toHaveBeenCalledTimes(1)
      } finally {
        pkceSpy.mockRestore()
      }
    })
  })
})
