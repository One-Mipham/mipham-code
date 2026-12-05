import { describe, it, expect, vi, afterEach } from 'vitest'
import type { ToolContext } from '../../src/shared'

/**
 * Bash / Git 是否真的把命令交给沙箱包装器，以及包装失败时是否**不执行**。
 * 策略构造在 `test/security/sandbox.test.ts`；这里只钉接线。
 */

const { getSandboxCommand } = vi.hoisted(() => ({ getSandboxCommand: vi.fn() }))
vi.mock('../../src/security/sandbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/security/sandbox')>()
  return { ...actual, getSandboxCommand }
})

import { createBashTool } from '../../src/tools/exec/bash'
import { gitTool } from '../../src/tools/exec/git'

const ctx: ToolContext = {
  cwd: '/tmp/test',
  sessionId: 'test-session',
  provider: 'test',
  model: 'test-model',
}

function mockSpawn(exitCode = 0) {
  const proc = {
    stdout: new ReadableStream({
      start(c: ReadableStreamDefaultController) {
        c.enqueue(new TextEncoder().encode('ok\n'))
        c.close()
      },
    }),
    stderr: new ReadableStream({
      start(c: ReadableStreamDefaultController) {
        c.close()
      },
    }),
    exited: Promise.resolve(exitCode),
    kill: vi.fn(),
  }
  return vi.spyOn(Bun, 'spawn').mockReturnValue(proc as any)
}

const bashTool = createBashTool()

describe('沙箱接线 — Bash', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    getSandboxCommand.mockReset()
  })

  it('把 bash -c 交给包装器返回的命令', async () => {
    getSandboxCommand.mockReturnValue({
      ok: true,
      file: '/usr/bin/sandbox-exec',
      args: ['-p', '(profile)', 'bash', '-c', 'echo hi'],
    })
    const spawn = mockSpawn()

    const result = await bashTool.execute({ command: 'echo hi' }, ctx)

    expect(result.success).toBe(true)
    expect(getSandboxCommand).toHaveBeenCalledWith('bash', ['-c', 'echo hi'], '/tmp/test')
    expect(spawn.mock.calls[0]![0]).toEqual([
      '/usr/bin/sandbox-exec',
      '-p',
      '(profile)',
      'bash',
      '-c',
      'echo hi',
    ])
  })

  it('包装失败时不 spawn，并把原因交给模型', async () => {
    getSandboxCommand.mockReturnValue({
      ok: false,
      error: 'Sandbox mode "workspace" is unavailable: sandbox-exec not found',
    })
    const spawn = vi.spyOn(Bun, 'spawn')

    const result = await bashTool.execute({ command: 'echo hi' }, ctx)

    expect(result.success).toBe(false)
    expect(result.error).toContain('sandbox-exec')
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('沙箱接线 — Git', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    getSandboxCommand.mockReset()
  })

  it('git 子命令也经过包装器', async () => {
    getSandboxCommand.mockReturnValue({
      ok: true,
      file: '/usr/bin/sandbox-exec',
      args: ['-p', '(profile)', 'git', 'status'],
    })
    const spawn = mockSpawn()

    const result = await gitTool.execute({ command: 'status' }, ctx)

    expect(result.success).toBe(true)
    expect(getSandboxCommand).toHaveBeenCalledWith('git', ['status'], '/tmp/test')
    expect((spawn.mock.calls[0]![0] as string[])[0]).toBe('/usr/bin/sandbox-exec')
  })

  it('包装失败时 git 不执行', async () => {
    getSandboxCommand.mockReturnValue({ ok: false, error: 'sandbox unavailable' })
    const spawn = vi.spyOn(Bun, 'spawn')

    const result = await gitTool.execute({ command: 'status' }, ctx)

    expect(result.success).toBe(false)
    expect(result.error).toContain('sandbox unavailable')
    expect(spawn).not.toHaveBeenCalled()
  })
})
