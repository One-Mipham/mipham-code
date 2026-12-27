import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { McpClient, describeNpxCacheNotice } from '../../src/mcp/client'
import { reportNpxCacheNotice } from '../../src/mcp/connect-servers'
import { StdioTransport } from '../../src/mcp/transport'
import { warmNpxCache } from '../../src/mcp/npx-resolve'

vi.mock('../../src/mcp/npx-resolve', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/mcp/npx-resolve')>()
  return { ...actual, warmNpxCache: vi.fn(async () => true) }
})

/**
 * A cache hit must remove npx from the launch entirely; a miss must leave the
 * launch alone and ask for a background warm-up so the next start is cheap.
 */

let cacheRoot: string

function cachedPackage(): string {
  const dir = join(cacheRoot, 'abc', 'node_modules', 'pkg')
  mkdirSync(join(dir, 'dist'), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'pkg', version: '1.0.0', bin: 'dist/index.js' }),
  )
  writeFileSync(join(dir, 'dist', 'index.js'), '#!/usr/bin/env node\n')
  return join(dir, 'dist', 'index.js')
}

beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), 'mipham-npx-connect-'))
  vi.stubEnv('MIPHAM_NPX_CACHE_DIR', cacheRoot)
  vi.stubEnv('MIPHAM_MCP_CONNECT_TIMEOUT_MS', '300')
})

afterEach(async () => {
  await McpClient.getInstance().closeAll()
  McpClient.getInstance().setNpxCacheReporter(undefined)
  McpClient.getInstance().setSlowConnectReporter(undefined)
  McpClient.resetInstance()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.mocked(warmNpxCache).mockClear()
  rmSync(cacheRoot, { recursive: true, force: true })
})

function hangStart(): Promise<void> {
  return new Promise<void>(() => {})
}

describe('cache hit', () => {
  it('launches the cached bin with node instead of npx', async () => {
    const bin = cachedPackage()
    const start = vi.spyOn(StdioTransport.prototype, 'start').mockImplementation(hangStart)
    vi.spyOn(StdioTransport.prototype, 'close').mockResolvedValue(undefined)

    await McpClient.getInstance()
      .connect({ name: 'cached', command: 'npx', args: ['-y', 'pkg@1.0.0'] })
      .catch(() => {})

    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0]![0]).toBe(process.execPath)
    expect(start.mock.calls[0]![1]).toEqual([bin])
  })

  it('describes a cached launch without claiming npx is still involved', () => {
    const used = describeNpxCacheNotice({
      name: 'cached',
      spec: 'pkg@1.0.0',
      kind: 'used',
      version: '1.0.0',
    })
    expect(used).toContain('"cached"')
    expect(used).toContain('pkg@1.0.0')
    expect(used).toContain('without npx resolution')
  })

  it('does not repeat a version the spec already carries', () => {
    const used = describeNpxCacheNotice({
      name: 'cached',
      spec: '@scope/pkg@4.13.0',
      kind: 'used',
      version: '4.13.0',
    })
    expect(used).toContain('using cached @scope/pkg@4.13.0 —')
    expect(used.match(/4\.13\.0/g)).toHaveLength(1)
  })

  it('still reports the version when the spec names only the package', () => {
    const used = describeNpxCacheNotice({
      name: 'cached',
      spec: '@scope/pkg',
      kind: 'used',
      version: '4.13.0',
    })
    expect(used).toContain('using cached @scope/pkg (4.13.0) —')
  })

  it('describes a completed warm-up', () => {
    const warmed = describeNpxCacheNotice({ name: 'cold', spec: 'pkg@1.0.0', kind: 'warmed' })
    expect(warmed).toContain('"cold"')
    expect(warmed).toContain('next start uses its absolute path')
  })

  it('suppresses the repeated cached-launch notice unless MIPHAM_DEBUG_MCP=1', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('MIPHAM_DEBUG_MCP', '0')
    const used = {
      name: 'cached',
      spec: '@scope/pkg@4.13.0',
      kind: 'used' as const,
      version: '4.13.0',
    }
    reportNpxCacheNotice(used)
    expect(spy).not.toHaveBeenCalled()

    vi.stubEnv('MIPHAM_DEBUG_MCP', '1')
    reportNpxCacheNotice(used)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]![0]).toContain('using cached @scope/pkg@4.13.0')
  })

  it('still prints the one-time warm-up notice by default', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubEnv('MIPHAM_DEBUG_MCP', '0')
    reportNpxCacheNotice({ name: 'cold', spec: 'pkg@1.0.0', kind: 'warmed' })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]![0]).toContain('next start uses its absolute path')
  })
})

describe('cache miss', () => {
  it('keeps npx and warms the package after the failure', async () => {
    const start = vi.spyOn(StdioTransport.prototype, 'start').mockImplementation(hangStart)
    vi.spyOn(StdioTransport.prototype, 'close').mockResolvedValue(undefined)
    const client = McpClient.getInstance()

    await client
      .connect({ name: 'cold', command: 'npx', args: ['-y', 'pkg@1.0.0'] })
      .catch(() => {})

    expect(start.mock.calls[0]![0]).toBe('npx')
    await vi.waitFor(() => expect(warmNpxCache).toHaveBeenCalledWith('pkg@1.0.0'))
  })
})
