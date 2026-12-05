import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  backgroundShellCount,
  killAllBackgroundShells,
  MAX_BACKGROUND_SHELLS,
  MAX_OUTPUT_CHARS,
  readBackgroundShell,
  startBackgroundShell,
  stopBackgroundShell,
} from '../../src/tools/exec/background-shells'

/**
 * 后台 shell 注册表。真 spawn 由 `Bash` 的接线测试覆盖；这里用注入的假进程钉住
 * 生命周期：增量读取、退出码、显式停止（SIGTERM → 宽限 → SIGKILL）、上限与截断。
 */

const encoder = new TextEncoder()

function makeStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
  })
  return {
    stream,
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  }
}

function makeProc(pid = 4242) {
  const out = makeStream()
  const err = makeStream()
  let resolveExit!: (code: number) => void
  const exited = new Promise<number>((resolve) => {
    resolveExit = resolve
  })
  return {
    proc: { pid, stdout: out.stream, stderr: err.stream, exited, kill: vi.fn() },
    out,
    err,
    exit: (code = 0) => {
      out.close()
      err.close()
      resolveExit(code)
    },
  }
}

let seq = 0
function start(proc: ReturnType<typeof makeProc>) {
  return startBackgroundShell({
    file: 'bash',
    args: ['-c', `test-${++seq}`],
    cwd: '/tmp',
    env: {},
    owner: 'session-a',
    spawn: () => proc.proc,
  })
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

afterEach(() => {
  killAllBackgroundShells()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('后台 shell 生命周期', () => {
  it('启动返回 bg- 前缀的 id 与 pid', () => {
    const p = makeProc(4242)
    const result = start(p)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.id).toMatch(/^bg-[0-9a-f]{8}$/)
    expect(result.pid).toBe(4242)
  })

  it('读取是增量的：读完即清空，第二次没有新输出', async () => {
    const p = makeProc()
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    p.out.write('hello ')
    p.err.write('world')
    await tick()

    const first = readBackgroundShell(started.id, 'session-a')
    expect(first.ok).toBe(true)
    if (!first.ok) return
    expect(first.output).toContain('hello ')
    expect(first.output).toContain('world')
    expect(first.status).toBe('running')

    const second = readBackgroundShell(started.id, 'session-a')
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.output).toBe('')
  })

  it('退出后报告退出码；读完最后一段输出即释放条目', async () => {
    const p = makeProc()
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    p.out.write('done\n')
    p.exit(0)
    await tick()

    const final = readBackgroundShell(started.id, 'session-a')
    expect(final.ok).toBe(true)
    if (!final.ok) return
    expect(final.status).toBe('exited')
    expect(final.exitCode).toBe(0)
    expect(final.output).toContain('done')

    const after = readBackgroundShell(started.id, 'session-a')
    expect(after.ok).toBe(false)
    if (after.ok) return
    expect(after.error).toContain(started.id)
    expect(backgroundShellCount()).toBe(0)
  })

  it('输出超过上限时保留尾部并标记截断', async () => {
    const p = makeProc()
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    p.out.write(`HEAD${'x'.repeat(MAX_OUTPUT_CHARS)}TAIL`)
    await tick()

    const result = readBackgroundShell(started.id, 'session-a')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.truncated).toBe(true)
    expect(result.output).toContain('TAIL')
    expect(result.output).not.toContain('HEAD')
    expect(result.output.length).toBeLessThanOrEqual(MAX_OUTPUT_CHARS)
  })

  it('达到并发上限时拒绝新 shell，而不是无限吃进程', () => {
    const procs = Array.from({ length: MAX_BACKGROUND_SHELLS }, () => makeProc())
    for (const p of procs) expect(start(p).ok).toBe(true)

    const rejected = start(makeProc())
    expect(rejected.ok).toBe(false)
    if (rejected.ok) return
    expect(rejected.error).toContain('Maximum')
  })
})

describe('后台 shell 停止', () => {
  it('先 SIGTERM，宽限期到仍活着再 SIGKILL', () => {
    vi.useFakeTimers()
    const kill = vi.fn()
    const p = makeProc(777)
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    const stopped = stopBackgroundShell(started.id, 'session-a', { kill, graceMs: 3000 })
    expect(stopped.ok).toBe(true)
    expect(kill).toHaveBeenCalledWith(777, 'SIGTERM')
    expect(kill).not.toHaveBeenCalledWith(777, 'SIGKILL')

    vi.advanceTimersByTime(3000)
    expect(kill).toHaveBeenCalledWith(777, 'SIGKILL')
  })

  it('宽限期内已退出则不再 SIGKILL', async () => {
    vi.useFakeTimers()
    const kill = vi.fn()
    const p = makeProc(778)
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    stopBackgroundShell(started.id, 'session-a', { kill, graceMs: 3000 })
    p.exit(0)
    await Promise.resolve()
    vi.advanceTimersByTime(3000)

    expect(kill).toHaveBeenCalledTimes(1)
    expect(kill).toHaveBeenCalledWith(778, 'SIGTERM')
  })

  it('另一个会话读不到也停不了（daemon 多会话共用进程）', () => {
    const p = makeProc()
    const started = start(p)
    if (!started.ok) throw new Error(started.error)

    const read = readBackgroundShell(started.id, 'session-b')
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.error).toContain(started.id)

    const stopped = stopBackgroundShell(started.id, 'session-b')
    expect(stopped.ok).toBe(false)
  })

  it('未知 id 明确报错（读与停止都一样）', () => {
    const read = readBackgroundShell('bg-deadbeef', 'session-a')
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.error).toContain('bg-deadbeef')

    const stopped = stopBackgroundShell('bg-deadbeef', 'session-a')
    expect(stopped.ok).toBe(false)
  })
})
