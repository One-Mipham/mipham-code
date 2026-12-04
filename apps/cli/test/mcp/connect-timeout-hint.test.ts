import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  McpClient,
  describeConnectTimeout,
  describeSlowConnect,
  packageSpecOf,
  SLOW_CONNECT_NOTICE_MS,
  type SlowConnectNotice,
} from '../../src/mcp/client'
import { StdioTransport } from '../../src/mcp/transport'

/**
 * A package-manager launch moves the whole startup cost inside the child:
 * `spawn('npx')` returns at once, then `initialize()` waits for the registry
 * resolution + download. When that outruns the budget the bare timeout message
 * names neither the package nor the fix, so the user retries the same command.
 * These tests pin both halves: the hint on timeout, and the progress line while
 * the budget is still running.
 */

function neverResolvingStart(): Promise<void> {
  return new Promise<void>(() => {})
}

function httpOk(): (url: string, init?: RequestInit) => Promise<Response> {
  return async (_url: string, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method?: string }
    const reply = (result: unknown): Response =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    if (body.method === 'initialize') {
      return reply({
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock', version: '1.0.0' },
      })
    }
    if (body.method === 'tools/list') return reply({ tools: [] })
    return new Response('', { status: 202 })
  }
}

afterEach(async () => {
  await McpClient.getInstance().closeAll()
  McpClient.getInstance().setSlowConnectReporter(undefined)
  McpClient.resetInstance()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('packageSpecOf', () => {
  it('skips flags and package-manager subcommands', () => {
    expect(packageSpecOf(['-y', '@pan-sec/notebooklm-mcp@latest'])).toBe(
      '@pan-sec/notebooklm-mcp@latest',
    )
    expect(packageSpecOf(['exec', '-y', '@nanonets/graft', 'mcp'])).toBe('@nanonets/graft')
    expect(packageSpecOf(['dlx', '-y', 'pkg', '--flag'])).toBe('pkg')
  })

  it('returns undefined when no package word is present', () => {
    expect(packageSpecOf([])).toBeUndefined()
    expect(packageSpecOf(['-y', '--offline'])).toBeUndefined()
  })
})

describe('describeConnectTimeout', () => {
  it('names the package and the fix for an npx launch', () => {
    const msg = describeConnectTimeout('notebooklm', 45_000, 'npx', [
      '-y',
      '@pan-sec/notebooklm-mcp@latest',
    ])
    expect(msg).toContain('MCP connect timed out for "notebooklm" after 45000ms')
    expect(msg).toContain('npx')
    expect(msg).toContain('@pan-sec/notebooklm-mcp@latest')
    expect(msg).toContain('Pin an absolute path')
    expect(msg).toContain('MIPHAM_MCP_CONNECT_TIMEOUT_MS')
  })

  it('keeps the bare message for a direct executable', () => {
    expect(describeConnectTimeout('plain', 15_000, 'python3')).toBe(
      'MCP connect timed out for "plain" after 15000ms',
    )
  })

  it('does not claim a package when the args carry none', () => {
    const msg = describeConnectTimeout('x', 45_000, 'npx', ['-y'])
    expect(msg).toContain('npx')
    expect(msg).not.toContain('undefined')
  })
})

describe('describeSlowConnect', () => {
  it('names the package being resolved and the budget', () => {
    const notice: SlowConnectNotice = {
      name: 'notebooklm',
      command: 'npx',
      args: ['-y', '@pan-sec/notebooklm-mcp@latest'],
      elapsedMs: 4_200,
      timeoutMs: 45_000,
    }
    const msg = describeSlowConnect(notice)
    expect(msg).toContain('"notebooklm"')
    expect(msg).toContain('@pan-sec/notebooklm-mcp@latest')
    expect(msg).toContain('4s')
    expect(msg).toContain('45s')
  })

  it('omits the package clause for a direct executable', () => {
    const msg = describeSlowConnect({
      name: 'plain',
      command: 'python3',
      args: ['-m', 'server'],
      elapsedMs: 4_000,
      timeoutMs: 15_000,
    })
    expect(msg).toContain('"plain"')
    expect(msg).not.toContain('resolving')
  })
})

describe('McpClient connect timeout wiring', () => {
  it('reports a slow npx launch once, naming the package', async () => {
    vi.stubEnv('MIPHAM_MCP_CONNECT_TIMEOUT_MS', '300')
    vi.spyOn(StdioTransport.prototype, 'start').mockImplementation(neverResolvingStart)
    vi.spyOn(StdioTransport.prototype, 'close').mockResolvedValue(undefined)
    const notices: SlowConnectNotice[] = []
    const client = McpClient.getInstance()
    client.setSlowConnectReporter((n) => notices.push(n))

    await expect(
      client.connect({ name: 'slow-npx', command: 'npx', args: ['-y', '@scope/pkg@latest'] }),
    ).rejects.toThrow('MCP connect timed out for "slow-npx" after 300ms')

    expect(notices).toHaveLength(1)
    expect(notices[0]!.name).toBe('slow-npx')
    expect(notices[0]!.args).toEqual(['-y', '@scope/pkg@latest'])
    expect(notices[0]!.elapsedMs).toBeGreaterThanOrEqual(Math.min(SLOW_CONNECT_NOTICE_MS, 100) - 20)
    expect(describeSlowConnect(notices[0]!)).toContain('@scope/pkg@latest')
  })

  it('puts the hint into the thrown timeout error', async () => {
    vi.stubEnv('MIPHAM_MCP_CONNECT_TIMEOUT_MS', '300')
    vi.spyOn(StdioTransport.prototype, 'start').mockImplementation(neverResolvingStart)
    vi.spyOn(StdioTransport.prototype, 'close').mockResolvedValue(undefined)
    const client = McpClient.getInstance()

    const err = await client
      .connect({ name: 'slow-npx', command: 'npx', args: ['-y', '@scope/pkg@latest'] })
      .catch((e: unknown) => e)

    expect(String(err)).toContain('@scope/pkg@latest')
    expect(String(err)).toContain('Pin an absolute path')
  })

  it('does not report progress for a handshake that settles', async () => {
    vi.stubGlobal('fetch', vi.fn(httpOk()))
    const notices: SlowConnectNotice[] = []
    const client = McpClient.getInstance()
    client.setSlowConnectReporter((n) => notices.push(n))

    await client.connect({ name: 'fast', url: 'https://example.com/mcp' })

    expect(notices).toHaveLength(0)
  })
})
