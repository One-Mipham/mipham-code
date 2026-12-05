import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../../src/shared'
import { diagnosticsTool } from '../../src/tools/file/diagnostics'

const FAKE_SERVER = join(import.meta.dirname, '..', 'lsp', 'fake-lsp-server.mjs')

function ctx(cwd: string): ToolContext {
  return { cwd, sessionId: 's', provider: 'p', model: 'm' } as ToolContext
}

function project(servers: unknown[]): { cwd: string; file: string } {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-lsp-tool-')))
  mkdirSync(join(cwd, '.mipham'), { recursive: true })
  writeFileSync(join(cwd, '.mipham', 'lsp.json'), JSON.stringify({ servers }))
  const file = join(cwd, 'a.ts')
  writeFileSync(file, 'const a = 1\n')
  return { cwd, file }
}

const fakeServer = {
  id: 'fake',
  command: process.execPath,
  args: [FAKE_SERVER],
  extensions: ['.ts'],
}

describe('Diagnostics 工具', () => {
  it('按文件返回格式化后的诊断', async () => {
    const { cwd, file } = project([fakeServer])

    const result = await diagnosticsTool.execute({ file_paths: [file] }, ctx(cwd))

    expect(result.success).toBe(true)
    expect(result.content).toContain('a.ts')
    expect(result.content).toContain('1:1 error fake error:')
    expect(result.content).toContain('(fake-lsp)')
  })

  it('server 明确回了空数组时说「没有诊断」', async () => {
    const { cwd, file } = project([{ ...fakeServer, args: [FAKE_SERVER, '--empty'] }])

    const result = await diagnosticsTool.execute({ file_paths: [file] }, ctx(cwd))

    expect(result.success).toBe(true)
    expect(result.content).toContain('no diagnostics')
  })

  it('server 不回话是「未测得」，不是「没有问题」', async () => {
    const { cwd, file } = project([{ ...fakeServer, args: [FAKE_SERVER, '--silent'] }])

    const result = await diagnosticsTool.execute({ file_paths: [file], timeout_ms: 200 }, ctx(cwd))

    expect(result.success).toBe(false)
    expect(result.error).toContain('did not report diagnostics')
  })

  it('没有匹配的 server 时失败，并点名扩展名', async () => {
    const { cwd } = project([])
    const orphan = join(cwd, 'a.zz')
    writeFileSync(orphan, 'x')

    const result = await diagnosticsTool.execute({ file_paths: [orphan] }, ctx(cwd))

    expect(result.success).toBe(false)
    expect(result.error).toContain('.zz')
  })

  it('路径越界被拒绝', async () => {
    const { cwd } = project([fakeServer])

    const result = await diagnosticsTool.execute({ file_paths: ['/etc/passwd'] }, ctx(cwd))

    expect(result.success).toBe(false)
    expect(result.error).toContain('outside the project workspace')
  })
})
