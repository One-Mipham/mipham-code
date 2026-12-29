import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  loadMcpServersFromSource,
  mergeMcpServersIntoUserConfig,
  parseCodexMcpToml,
  parseMcpJsonServers,
} from '../../src/config/mcp-import'

describe('MCP config import', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mipham-mcp-import-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('parses Codex config.toml mcp_servers tables', () => {
    const parsed = parseCodexMcpToml(`
# comment outside
model = "o3"

[mcp_servers.filesystem]
command = "npx"
args = [
  "-y",
  "@modelcontextprotocol/server-filesystem",
  "/tmp",
]
tool_timeout_sec = 45
env = { "NODE_ENV" = "production" }

[mcp_servers."remote-api"]
url = "https://example.test/mcp"
http_headers = { Authorization = "Bearer x" }

[mcp_servers.disabled]
command = "echo"
enabled = false

[mcp_servers.broken]
args = ["x"]
`)
    expect(parsed.servers.map((s) => s.name)).toEqual(['filesystem', 'remote-api'])
    const fs = parsed.servers.find((s) => s.name === 'filesystem')!
    expect(fs.command).toBe('npx')
    expect(fs.args).toEqual(['-y', '@modelcontextprotocol/server-filesystem', '/tmp'])
    expect(fs.env).toEqual({ NODE_ENV: 'production' })
    expect(fs.request_timeout_ms).toBe(45_000)
    const remote = parsed.servers.find((s) => s.name === 'remote-api')!
    expect(remote.url).toBe('https://example.test/mcp')
    expect(remote.headers).toEqual({ Authorization: 'Bearer x' })
    expect(parsed.warnings.some((w) => w.includes('broken'))).toBe(true)
  })

  it('parses Claude/Cursor JSON mcpServers and VS Code servers', () => {
    const a = parseMcpJsonServers(
      JSON.stringify({
        mcpServers: {
          ok: { command: 'node', args: ['server.js'] },
          bad: { args: ['x'] },
          both: { command: 'x', url: 'http://y' },
        },
      }),
    )
    expect(a.servers).toEqual([{ name: 'ok', command: 'node', args: ['server.js'] }])
    expect(a.warnings.some((w) => w.includes('bad'))).toBe(true)
    expect(a.warnings.some((w) => w.includes('both'))).toBe(true)
    const vscode = parseMcpJsonServers(
      JSON.stringify({ servers: { remote: { url: 'https://example.test' } } }),
    )
    expect(vscode.servers[0]).toMatchObject({ name: 'remote', url: 'https://example.test' })
  })

  it('loads sources, dedupes by name, and reports unreadable/malformed files', () => {
    const home = join(root, 'home')
    const cwd = join(root, 'cwd')
    mkdirSync(join(home, '.codex'), { recursive: true })
    mkdirSync(join(cwd, '.codex'), { recursive: true })
    writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.a]\ncommand = "home-a"\n')
    writeFileSync(
      join(cwd, '.codex', 'config.toml'),
      '[mcp_servers.a]\ncommand = "cwd-a"\n\n[mcp_servers.b]\ncommand = "cwd-b"\n',
    )
    const result = loadMcpServersFromSource('codex', cwd, home)
    expect(result.files).toHaveLength(2)
    expect(result.servers.map((s) => s.name)).toEqual(['a', 'b'])
    expect(result.servers.find((s) => s.name === 'a')?.command).toBe('home-a')
    expect(result.servers.every((s) => s.source === 'user')).toBe(true)
    expect(result.warnings.some((w) => w.includes('duplicate name'))).toBe(true)

    const missing = loadMcpServersFromSource(
      'codex',
      join(root, 'empty-cwd'),
      join(root, 'empty-home'),
    )
    expect(missing.servers).toEqual([])
    expect(missing.warnings.join('\n')).toContain('no MCP configuration found')
  })

  it('merges into user mcp.json without overwriting existing entries', () => {
    const target = join(root, 'mcp.json')
    writeFileSync(
      target,
      JSON.stringify({
        mcpServers: { existing: { command: 'keep-me', args: [] } },
      }),
    )
    const written = mergeMcpServersIntoUserConfig(
      [
        { name: 'existing', command: 'new', args: [], source: 'user' },
        { name: 'fresh', url: 'https://example.test/mcp', source: 'user' },
      ],
      target,
    )
    expect(written.added).toEqual(['fresh'])
    expect(written.skipped).toEqual(['existing'])
    const stored = JSON.parse(readFileSync(target, 'utf-8')) as {
      mcpServers: Record<string, Record<string, unknown>>
    }
    expect(stored.mcpServers.existing?.command).toBe('keep-me')
    expect(stored.mcpServers.fresh?.url).toBe('https://example.test/mcp')
    expect(stored.mcpServers.fresh?.name).toBeUndefined()
    expect(stored.mcpServers.fresh?.source).toBeUndefined()
  })

  it('does not overwrite a corrupt existing config', () => {
    const target = join(root, 'mcp.json')
    writeFileSync(target, '{ not json')
    const written = mergeMcpServersIntoUserConfig(
      [{ name: 'x', command: 'node', args: [] }],
      target,
    )
    expect(written.added).toEqual([])
    expect(written.skipped).toEqual(['x'])
    expect(readFileSync(target, 'utf-8')).toBe('{ not json')
  })
})
