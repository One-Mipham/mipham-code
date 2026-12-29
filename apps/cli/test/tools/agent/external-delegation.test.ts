import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildExternalCommand, runExternalAgent } from '../../../src/agent/external-delegation'
import { agentTool } from '../../../src/tools/agent/agent'

let dir: string
let prevCodex: string | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mipham-external-'))
  prevCodex = process.env.MIPHAM_EXTERNAL_CODEX_BIN
})

afterEach(() => {
  if (prevCodex === undefined) delete process.env.MIPHAM_EXTERNAL_CODEX_BIN
  else process.env.MIPHAM_EXTERNAL_CODEX_BIN = prevCodex
  rmSync(dir, { recursive: true, force: true })
})

describe('external CLI delegation', () => {
  it('builds argv without a shell and honors override env', () => {
    expect(
      buildExternalCommand('codex', 'hello world', { MIPHAM_EXTERNAL_CODEX_BIN: '/x/codex' }),
    ).toEqual({
      command: '/x/codex',
      args: ['exec', 'hello world'],
    })
    expect(buildExternalCommand('claude', 'hi', {})).toEqual({
      command: 'claude',
      args: ['-p', 'hi'],
    })
  })

  it('captures output and propagates failure exits', async () => {
    if (process.platform === 'win32') return
    process.env.MIPHAM_EXTERNAL_CODEX_BIN = '/bin/echo'
    const success = await runExternalAgent('codex', 'do work', { cwd: dir })
    expect(success.success).toBe(true)
    expect(success.output).toBe('exec do work')

    process.env.MIPHAM_EXTERNAL_CODEX_BIN = '/usr/bin/false'
    const failed = await runExternalAgent('codex', 'do work', { cwd: dir })
    expect(failed.success).toBe(false)
    expect(failed.error).toContain('exited with code')
  })

  it('rejects unknown external_cli in the Agent tool', async () => {
    const res = await agentTool.execute(
      { description: 'x', prompt: 'y', external_cli: 'unknown' },
      {} as never,
    )
    expect(res.success).toBe(false)
    expect(res.error).toContain('Invalid external_cli')
  })

  it('delegates through the Agent tool without needing an in-process registry', async () => {
    if (process.platform === 'win32') return
    process.env.MIPHAM_EXTERNAL_CODEX_BIN = '/bin/echo'
    const res = await agentTool.execute(
      { description: 'delegate', prompt: 'check repo', external_cli: 'codex' },
      { cwd: dir } as never,
    )
    expect(res.success).toBe(true)
    expect(res.content).toContain('External delegate: codex')
    expect(res.content).toContain('exec check repo')
  })
})
