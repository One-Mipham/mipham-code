import { describe, it, expect } from 'vitest'
import { windowsKillInvocation } from '../../src/security/process-kill'

/**
 * Windows 没有 POSIX 进程组：`process.kill(-pid)` 不成立。清理整棵树走
 * `taskkill /PID <pid> /T /F`（/T 终止子进程树，/F 强制）。这里钉的是
 * 命令行形状 —— 真跑 taskkill 在 Windows CI 的 platform 用例里。
 */

describe('windowsKillInvocation', () => {
  it('taskkill /PID <pid> /T /F', () => {
    expect(windowsKillInvocation(4242)).toEqual({
      file: 'taskkill',
      args: ['/PID', '4242', '/T', '/F'],
    })
  })
})
