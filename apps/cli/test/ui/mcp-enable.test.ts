/**
 * `/mcp enable|disable <name|all>`（335-087）。
 *
 * 「关掉」必须同时做三件事，少一件都算没关：
 * 1. 落盘（下一会话也不再启动）；
 * 2. 断开当前连接并摘掉工具（本会话立刻不可用）；
 * 3. 拦住显式 `/mcp connect`（否则「关」只维持到下一次手滑）。
 *
 * 判据落在真实的 settings.json 与 client 调用上，而不是落在回显字符串上。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// `MIPHAM_HOME` is a module-level constant, so the fake home must exist before
// `../../src/ui/commands` is first imported (below).
const HOME = mkdtempSync(join(tmpdir(), 'mipham-mcp-enable-'))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => HOME }
})

const client = {
  connect: vi.fn(async () => {}),
  disconnect: vi.fn(),
  getTools: vi.fn(() => [] as unknown[]),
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
const settingsPath = () => join(HOME, '.mipham', 'settings.json')

function mkCtx() {
  const tools = new Map<string, unknown>()
  return {
    config: {
      skills: {
        mcpServers: [
          { name: 'alpha', command: 'a', args: [] },
          { name: 'beta', command: 'b', args: [] },
        ],
      },
    },
    engine: { getTools: () => tools },
  }
}

const readSettings = (): Record<string, unknown> =>
  JSON.parse(readFileSync(settingsPath(), 'utf-8')) as Record<string, unknown>

describe('/mcp enable|disable', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rmSync(join(HOME, '.mipham'), { recursive: true, force: true })
    mkdirSync(join(HOME, '.mipham'), { recursive: true })
  })

  afterAll(() => {
    rmSync(HOME, { recursive: true, force: true })
  })

  it('disable 落盘并断开、摘工具', async () => {
    const ctx = mkCtx()
    const res = await mcp(ctx, ['disable', 'alpha'])

    expect(readSettings().disabledMcpServers).toEqual(['alpha'])
    expect(client.disconnect).toHaveBeenCalledWith('alpha')
    expect(res.content).toContain('disabled')
  })

  it('disable all 关掉全部配置里的服务器', async () => {
    await mcp(mkCtx(), ['disable', 'all'])
    expect(readSettings().disabledMcpServers).toEqual(['alpha', 'beta'])
    expect(client.disconnect).toHaveBeenCalledTimes(2)
  })

  it('enable 从落盘列表移除并立即连接', async () => {
    writeFileSync(settingsPath(), JSON.stringify({ disabledMcpServers: ['alpha'] }))

    const res = await mcp(mkCtx(), ['enable', 'alpha'])

    expect(readSettings().disabledMcpServers).toBeUndefined()
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(res.content).toContain('enabled')
  })

  it('断开的服务器不能靠 /mcp connect 绕过去', async () => {
    writeFileSync(settingsPath(), JSON.stringify({ disabledMcpServers: ['alpha'] }))

    const res = await mcp(mkCtx(), ['connect', 'alpha'])

    expect(client.connect).not.toHaveBeenCalled()
    expect(res.content).toContain('/mcp enable alpha')
  })

  it('不存在的服务器名没有任何副作用', async () => {
    const res = await mcp(mkCtx(), ['disable', 'nope'])

    expect(res.content).toContain('not found')
    expect(client.disconnect).not.toHaveBeenCalled()
    expect(existsSync(settingsPath())).toBe(false)
  })

  it('不带名字：列出当前状态与用法，不写文件', async () => {
    writeFileSync(settingsPath(), JSON.stringify({ disabledMcpServers: ['alpha'] }))

    const res = await mcp(mkCtx(), ['disable'])

    expect(res.content).toContain('alpha')
    expect(res.content).toContain('beta')
    expect(res.content).toContain('Usage')
    expect(readSettings().disabledMcpServers).toEqual(['alpha'])
  })

  it('状态页把 disabled 标出来', async () => {
    writeFileSync(settingsPath(), JSON.stringify({ disabledMcpServers: ['alpha'] }))

    const res = await mcp(mkCtx(), [])
    const alphaLine = res.content.split('\n').find((l) => l.includes('alpha'))!
    expect(alphaLine).toContain('[disabled]')
  })

  it('settings.json 坏掉时拒绝改写（不覆盖用户其余设置）', async () => {
    writeFileSync(settingsPath(), '{ broken')
    const res = await mcp(mkCtx(), ['disable', 'alpha'])

    expect(res.content).toContain('Failed to update settings.json')
    expect(readFileSync(settingsPath(), 'utf-8')).toBe('{ broken')
    expect(client.disconnect).not.toHaveBeenCalled()
  })
})
