import { describe, it, expect, vi, afterEach } from 'vitest'
import type { ToolContext } from '../../src/shared'

/**
 * Bash 的 `run_in_background` 接线，以及 `BashOutput` 的读/停行为。
 * 注册表自身在 `background-shells.test.ts`；这里只钉「工具把正确的参数交给它」。
 */

const { startBackgroundShell, readBackgroundShell, stopBackgroundShell, getSandboxCommand } =
  vi.hoisted(() => ({
    startBackgroundShell: vi.fn(),
    readBackgroundShell: vi.fn(),
    stopBackgroundShell: vi.fn(),
    getSandboxCommand: vi.fn(),
  }))

vi.mock('../../src/tools/exec/background-shells', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/tools/exec/background-shells')>()
  return { ...actual, startBackgroundShell, readBackgroundShell, stopBackgroundShell }
})

vi.mock('../../src/security/sandbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/security/sandbox')>()
  return { ...actual, getSandboxCommand }
})

import { createBashTool } from '../../src/tools/exec/bash'
import { createBashOutputTool } from '../../src/tools/exec/bash-output'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../../src/config/defaults'

const ctx: ToolContext = {
  cwd: '/tmp/test',
  sessionId: 'test-session',
  provider: 'test',
  model: 'test-model',
}

const bashTool = createBashTool()

afterEach(() => {
  vi.restoreAllMocks()
  startBackgroundShell.mockReset()
  readBackgroundShell.mockReset()
  stopBackgroundShell.mockReset()
  getSandboxCommand.mockReset()
})

describe('Bash run_in_background', () => {
  it('把沙箱包装后的命令交给后台注册表并立即返回 id', async () => {
    getSandboxCommand.mockReturnValue({
      ok: true,
      file: '/usr/bin/sandbox-exec',
      args: ['-p', '(profile)', 'bash', '-c', 'sleep 1'],
    })
    startBackgroundShell.mockReturnValue({ ok: true, id: 'bg-12345678', pid: 99 })

    const result = await bashTool.execute({ command: 'sleep 1', run_in_background: true }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).toContain('bg-12345678')
    expect(getSandboxCommand).toHaveBeenCalledWith('bash', ['-c', 'sleep 1'], '/tmp/test')
    expect(startBackgroundShell).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 'test-session',
        file: '/usr/bin/sandbox-exec',
        args: ['-p', '(profile)', 'bash', '-c', 'sleep 1'],
        cwd: '/tmp/test',
        env: expect.any(Object),
      }),
    )
  })

  it('注册表拒绝启动时如实失败', async () => {
    getSandboxCommand.mockReturnValue({ ok: true, file: 'bash', args: ['-c', 'sleep 1'] })
    startBackgroundShell.mockReturnValue({ ok: false, error: 'Maximum of 20 background shells' })

    const result = await bashTool.execute({ command: 'sleep 1', run_in_background: true }, ctx)

    expect(result.success).toBe(false)
    expect(result.error).toContain('Maximum')
  })

  it('后台模式不接受 timeout（不装作它生效）', async () => {
    const result = await bashTool.execute(
      { command: 'sleep 1', run_in_background: true, timeout: 1000 },
      ctx,
    )

    expect(result.success).toBe(false)
    expect(result.error).toContain('timeout')
    expect(startBackgroundShell).not.toHaveBeenCalled()
  })
})

describe('BashOutput', () => {
  const tool = createBashOutputTool(DEFAULT_CREDENTIAL_MASKING_CONFIG)

  it('读取增量输出并报出运行状态', async () => {
    readBackgroundShell.mockReturnValue({
      ok: true,
      id: 'bg-12345678',
      status: 'running',
      pid: 99,
      exitCode: null,
      output: 'server listening on :3000\n',
      truncated: false,
    })

    const result = await tool.execute({ task_id: 'bg-12345678' }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).toContain('running')
    expect(result.content).toContain('server listening on :3000')
    expect(readBackgroundShell).toHaveBeenCalledWith('bg-12345678', 'test-session')
  })

  it('退出后报退出码', async () => {
    readBackgroundShell.mockReturnValue({
      ok: true,
      id: 'bg-12345678',
      status: 'exited',
      pid: 99,
      exitCode: 2,
      output: 'boom\n',
      truncated: false,
    })

    const result = await tool.execute({ task_id: 'bg-12345678' }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).toContain('exited with code 2')
    expect(result.content).toContain('boom')
  })

  it('kill 转成显式停止请求', async () => {
    stopBackgroundShell.mockReturnValue({ ok: true, id: 'bg-12345678', status: 'stopping' })

    const result = await tool.execute({ task_id: 'bg-12345678', kill: true }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).toContain('SIGTERM')
    expect(stopBackgroundShell).toHaveBeenCalledWith('bg-12345678', 'test-session')
    expect(readBackgroundShell).not.toHaveBeenCalled()
  })

  it('未知 id 如实失败', async () => {
    readBackgroundShell.mockReturnValue({
      ok: false,
      error: 'No such background shell: bg-deadbeef',
    })

    const result = await tool.execute({ task_id: 'bg-deadbeef' }, ctx)

    expect(result.success).toBe(false)
    expect(result.error).toContain('bg-deadbeef')
  })

  it('读取时替换 NUL 字节，避免污染后续请求（354-065）', async () => {
    readBackgroundShell.mockReturnValue({
      ok: true,
      id: 'bg-12345678',
      status: 'running',
      pid: 99,
      exitCode: null,
      output: 'head\0tail\n',
      truncated: false,
    })

    const result = await tool.execute({ task_id: 'bg-12345678' }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).not.toContain('\0')
    expect(result.content).toContain('head')
    expect(result.content).toContain('tail')
  })

  it('读取时按凭据掩码擦洗（后台输出与前台同一契约）', async () => {
    readBackgroundShell.mockReturnValue({
      ok: true,
      id: 'bg-12345678',
      status: 'running',
      pid: 99,
      exitCode: null,
      output: 'API_KEY=sk-abc123xyz\n',
      truncated: false,
    })

    const result = await tool.execute({ task_id: 'bg-12345678' }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).not.toContain('sk-abc123xyz')
  })
})
