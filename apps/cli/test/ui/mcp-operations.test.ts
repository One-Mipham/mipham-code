import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const HOME = mkdtempSync(join(tmpdir(), 'mipham-mcp-ops-'))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

const client = {
  connect: vi.fn(async () => {}),
  disconnect: vi.fn(),
  getTools: vi.fn(() => [{ name: 't' }]),
  listConnections: vi.fn(() => [] as unknown[]),
  getConnection: vi.fn(() => undefined),
  reconnect: vi.fn(async () => {}),
  closeAll: vi.fn(async () => {}),
  reauthenticate: vi.fn(async () => {}),
}

vi.mock('../../src/mcp/client', () => ({
  McpClient: { getInstance: () => client },
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mcp = getCommand('/mcp')!
const mcpJsonPath = () => join(HOME, '.mipham', 'mcp.json')

function mkCtx(servers: Array<Record<string, unknown>> = []) {
  const tools = new Map<string, unknown>()
  return {
    config: { providers: [], skills: { mcpServers: servers } },
    engine: { getTools: () => tools },
    sessionId: 's',
    providerId: 'p',
    modelId: 'm',
    version: '0',
    setSessionTitle: () => {},
    setEffort: () => {},
    setFocusMode: () => {},
    setGoal: () => {},
    t: (k: string) => k,
    tools,
  }
}

describe('/mcp operational surface', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rmSync(join(HOME, '.mipham'), { recursive: true, force: true })
    mkdirSync(join(HOME, '.mipham'), { recursive: true })
  })

  afterAll(() => rmSync(HOME, { recursive: true, force: true }))

  it('status reports OAuth authorization state and filters by name', async () => {
    const ctx = mkCtx([
      {
        name: 'secure',
        url: 'https://example.test/mcp',
        auth: { type: 'oauth' },
      },
      { name: 'plain', command: 'node', args: [] },
    ])
    const res = await mcp(ctx, ['status'])
    expect(res.content).toContain('secure')
    expect(res.content).toContain('OAuth: not authorized')
    expect(res.content).toContain('plain')

    const filtered = await mcp(ctx, ['status', 'plain'])
    expect(filtered.content).toContain('plain')
    expect(filtered.content).not.toContain('secure')

    const missing = await mcp(ctx, ['status', 'ghost'])
    expect(missing.content).toContain('not found')
  })

  it('probe connects, reports reachability, and disconnects without registering tools', async () => {
    const ctx = mkCtx([{ name: 'alpha', command: 'node', args: [] }])
    const res = await mcp(ctx, ['probe', 'alpha'])
    expect(res.content).toContain('reachable')
    expect(res.content).toContain('1 tools')
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(client.disconnect).toHaveBeenCalledWith('alpha')
    expect(ctx.tools.size).toBe(0)
  })

  it('restart disconnects and reconnects the named server', async () => {
    const ctx = mkCtx([
      { name: 'alpha', command: 'node', args: [] },
      { name: 'beta', command: 'node', args: [] },
    ])
    const res = await mcp(ctx, ['restart', 'alpha'])
    expect(res.content).toContain('restarted')
    expect(client.disconnect).toHaveBeenCalledWith('alpha')
    expect(client.disconnect).not.toHaveBeenCalledWith('beta')
    expect(client.connect).toHaveBeenCalledTimes(1)
  })

  it('remove deletes the user config entry, drops the session server, and cleans tokens', async () => {
    writeFileSync(
      mcpJsonPath(),
      JSON.stringify({
        mcpServers: {
          alpha: { command: 'node', args: [] },
          beta: { command: 'node', args: [] },
        },
      }),
    )
    const ctx = mkCtx([
      { name: 'alpha', command: 'node', args: [] },
      { name: 'beta', command: 'node', args: [] },
    ])
    ctx.tools.set('mcp__alpha__t', {})
    const res = await mcp(ctx, ['remove', 'alpha'])
    expect(res.content).toContain('Removed from')
    const saved = JSON.parse(readFileSync(mcpJsonPath(), 'utf-8')) as {
      mcpServers: Record<string, unknown>
    }
    expect(saved.mcpServers).toHaveProperty('beta')
    expect(saved.mcpServers).not.toHaveProperty('alpha')
    expect(ctx.config.skills.mcpServers.map((s) => (s as { name: string }).name)).toEqual(['beta'])
    expect(client.disconnect).toHaveBeenCalledWith('alpha')
    expect(ctx.tools.has('mcp__alpha__t')).toBe(false)
    expect(existsSync(mcpJsonPath())).toBe(true)
  })
})
