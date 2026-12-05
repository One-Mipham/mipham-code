import { describe, it, expect } from 'vitest'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LspClient } from '../../src/lsp/client'
import type { LspServerConfig } from '../../src/lsp/config'

const FAKE_SERVER = join(import.meta.dirname, 'fake-lsp-server.mjs')

function workspace(): { cwd: string; file: string } {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-lsp-client-')))
  const file = join(cwd, 'a.ts')
  writeFileSync(file, 'const a = 1\n')
  return { cwd, file }
}

function server(args: string[] = []): LspServerConfig {
  return {
    id: 'fake',
    command: process.execPath,
    args: [FAKE_SERVER, ...args],
    extensions: ['.ts'],
  }
}

describe('LspClient', () => {
  it('握手后 didOpen 能取到 publishDiagnostics', async () => {
    const { cwd, file } = workspace()
    const client = await LspClient.start(server(), { cwd, timeoutMs: 5_000 })
    try {
      const text = 'const a = 1\n'
      await client.openDocument(file, text)
      const diagnostics = await client.waitForDiagnostics(file, 5_000)

      expect(diagnostics).toHaveLength(1)
      expect(diagnostics![0]!.severity).toBe(1)
      expect(diagnostics![0]!.message).toContain(`fake error: ${text.length} chars`)
      expect(diagnostics![0]!.source).toBe('fake-lsp')
    } finally {
      await client.shutdown()
    }
  })

  it('server 不发诊断时按超时返回 null（不挂起）', async () => {
    const { cwd, file } = workspace()
    const client = await LspClient.start(server(['--silent']), { cwd, timeoutMs: 5_000 })
    try {
      await client.openDocument(file, 'x')
      const diagnostics = await client.waitForDiagnostics(file, 200)
      expect(diagnostics).toBeNull()
    } finally {
      await client.shutdown()
    }
  })

  it('命令不存在时 start 拒绝，并点名 server', async () => {
    const { cwd } = workspace()
    await expect(
      LspClient.start(
        { id: 'missing', command: 'definitely-not-a-real-lsp-xyz', extensions: ['.ts'] },
        { cwd, timeoutMs: 500 },
      ),
    ).rejects.toThrow(/missing/)
  })
})
