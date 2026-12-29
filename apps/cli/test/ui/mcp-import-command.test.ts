import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCommand } from '../../src/ui/commands'
import { miphamHome } from '../../src/core/paths.ts'

describe('/mcp import command', () => {
  let cwd: string
  const target = join(miphamHome(), 'mcp.json')

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'mipham-mcp-cmd-'))
    mkdirSync(join(cwd, '.codex'), { recursive: true })
    writeFileSync(
      join(cwd, '.codex', 'config.toml'),
      '[mcp_servers.demo]\ncommand = "node"\nargs = ["demo.js"]\n',
    )
    if (existsSync(target)) unlinkSync(target)
  })

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
    if (existsSync(target)) unlinkSync(target)
  })

  it('dry-runs without writing, then imports and exposes servers to this session', async () => {
    const config: {
      providers: never[]
      skills?: { paths: string[]; mcpServers: Array<{ name: string }> }
    } = { providers: [] }
    const ctx = {
      config,
      cwd,
      sessionId: 's',
      providerId: 'test',
      modelId: 'm',
      version: '0',
      setSessionTitle: () => {},
      setEffort: () => {},
      setFocusMode: () => {},
      setGoal: () => {},
      t: (k: string) => k,
    }
    const handler = getCommand('/mcp')!
    const dry = await handler(ctx as never, ['import', 'codex', '--dry-run'])
    expect(dry.content).toContain('Discovered 1 server(s)')
    expect(dry.content).toContain('demo')
    expect(dry.content).toContain('Dry run')
    expect(existsSync(target)).toBe(false)

    const imported = await handler(ctx as never, ['import', 'codex'])
    expect(imported.content).toContain('Added: demo')
    expect(existsSync(target)).toBe(true)
    expect(config.skills?.mcpServers.map((s) => s.name)).toContain('demo')

    const again = await handler(ctx as never, ['import', 'codex'])
    expect(again.content).toContain('Skipped')
    expect(again.content).toContain('demo')
  })

  it('reports an empty/missing source with usage instead of writing', async () => {
    const ctx = {
      config: { providers: [] },
      cwd: join(cwd, 'does-not-exist'),
      sessionId: 's',
      providerId: 'test',
      modelId: 'm',
      version: '0',
      setSessionTitle: () => {},
      setEffort: () => {},
      setFocusMode: () => {},
      setGoal: () => {},
      t: (k: string) => k,
    }
    const result = await getCommand('/mcp')!(ctx as never, ['import', 'codex'])
    expect(result.content).toContain('No configuration files')
    expect(result.content).toContain('Usage: /mcp import')
    expect(existsSync(target)).toBe(false)
  })
})
