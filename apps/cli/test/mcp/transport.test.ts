import { describe, it, expect, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  StdioTransport,
  MCP_SHUTDOWN_GRACE_MS,
  buildProcEnv,
  takeStdioLines,
} from '../../src/mcp/transport'

// 子进程环境的构造有它自己的用例：它决定 MCP 服务器看得见什么，而
// 「显式覆盖传了空串」与「变量根本没设」在子进程里是**两种不同状态**
// （SDK 的凭证链只看后者能回退）。这些用例不 spawn，直接看构造出来的对象。
describe('buildProcEnv', () => {
  const SENSITIVE = 'MIPHAM_TEST_FAKE_API_KEY'
  const PLAIN = 'MIPHAM_TEST_FAKE_PLAIN'

  function withEnv(key: string, value: string | undefined, fn: () => void): void {
    const had = Object.prototype.hasOwnProperty.call(process.env, key)
    const prev = process.env[key]
    try {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
      fn()
    } finally {
      if (had) process.env[key] = prev
      else delete process.env[key]
    }
  }

  it('父进程的敏感变量默认被摘掉', () => {
    withEnv(SENSITIVE, 'parent-secret', () => {
      expect(buildProcEnv()).not.toHaveProperty(SENSITIVE)
    })
  })

  it('显式覆盖可以把值交给信任的服务器', () => {
    withEnv(SENSITIVE, 'parent-secret', () => {
      expect(buildProcEnv({ [SENSITIVE]: 'explicit' })[SENSITIVE]).toBe('explicit')
    })
  })

  it('空串覆盖 = 取消设置，而不是设成空串', () => {
    withEnv(PLAIN, 'inherited', () => {
      const env = buildProcEnv({ [PLAIN]: '' })
      expect(env).not.toHaveProperty(PLAIN)
      expect(env[PLAIN]).toBeUndefined()
    })
  })

  it('空串覆盖不会凭空造出一个空变量', () => {
    withEnv(PLAIN, undefined, () => {
      const env = buildProcEnv({ [PLAIN]: '' })
      expect(Object.prototype.hasOwnProperty.call(env, PLAIN)).toBe(false)
    })
  })

  it('透传名单里的敏感变量从父进程放行', () => {
    withEnv(SENSITIVE, 'parent-secret', () => {
      expect(buildProcEnv(undefined, [SENSITIVE])[SENSITIVE]).toBe('parent-secret')
    })
  })

  it('不在透传名单里的敏感变量仍被摘掉', () => {
    withEnv(SENSITIVE, 'parent-secret', () => {
      expect(buildProcEnv(undefined, [])).not.toHaveProperty(SENSITIVE)
      expect(buildProcEnv(undefined, [PLAIN])).not.toHaveProperty(SENSITIVE)
    })
  })

  it('显式覆盖优先于透传', () => {
    withEnv(SENSITIVE, 'parent-secret', () => {
      expect(buildProcEnv({ [SENSITIVE]: 'explicit' }, [SENSITIVE])[SENSITIVE]).toBe('explicit')
    })
  })

  it('透传名单里父进程未设置的变量不会凭空出现', () => {
    withEnv(PLAIN, undefined, () => {
      const env = buildProcEnv(undefined, [PLAIN])
      expect(Object.prototype.hasOwnProperty.call(env, PLAIN)).toBe(false)
    })
  })
})

describe('StdioTransport', () => {
  let transport: StdioTransport

  afterEach(async () => {
    try {
      await transport?.close()
    } catch {
      /* ok */
    }
  })

  describe('start and close', () => {
    it('starts a process and connects', async () => {
      transport = new StdioTransport()
      await transport.start('cat', [])
      expect(transport.isConnected()).toBe(true)
      await transport.close()
      expect(transport.isConnected()).toBe(false)
    })

    it('can close before start without error', async () => {
      transport = new StdioTransport()
      await transport.close()
    })

    it('rejects pending requests on close', async () => {
      transport = new StdioTransport()
      await transport.start('sleep', ['10']) // long-running process

      // Send a request that will never receive a response
      const promise = transport.sendRequest('never/responds')
      // Attach the handler **before** awaiting close(): since 296-048 `close()`
      // waits out the shutdown grace period, so the rejection sits handler-less
      // for that whole window and Node reports it as an unhandled rejection —
      // which fails the run even though the assertion itself passes.
      const assertion = expect(promise).rejects.toThrow('Transport closed')
      await transport.close()

      await assertion
    })

    it('times out a hung request at the configured timeout', async () => {
      transport = new StdioTransport(200)
      await transport.start('sleep', ['30'])

      const started = Date.now()
      await expect(transport.sendRequest('tools/call', {})).rejects.toThrow(/request timeout/)
      expect(Date.now() - started).toBeLessThan(1000)
    })

    it('request timeout counts awake time: a sleep does not kill the call (345-013)', async () => {
      transport = new StdioTransport(200)
      await transport.start('sleep', ['30'])

      // Wall clock moves (setTimeout fires), performance.now does not — exactly
      // what the host does across a suspend. The request must survive that.
      let awake = 0
      vi.spyOn(performance, 'now').mockImplementation(() => awake)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const promise = transport.sendRequest('never/responds')
        const settled = vi.fn()
        void promise.then(settled, settled)

        await vi.advanceTimersByTimeAsync(200)
        expect(settled, '合盖期间到点不算超时').not.toHaveBeenCalled()

        awake = 200
        await vi.advanceTimersByTimeAsync(200)
        await expect(promise).rejects.toThrow(/request timeout/)
      } finally {
        vi.restoreAllMocks()
        vi.useRealTimers()
      }
    })

    it('aborts a hung request when the caller signal fires', async () => {
      // A turn-level interrupt has to reach the request, not wait out the 60s
      // default: a server that never answered is exactly the case the entry
      // described. 60s here makes the timeout path unreachable inside the test.
      transport = new StdioTransport(60_000)
      await transport.start('sleep', ['30'])

      const controller = new AbortController()
      const promise = transport.sendRequest('never/responds', undefined, controller.signal)
      const assertion = expect(promise).rejects.toThrow(/aborted/i)
      controller.abort()
      await assertion
    })

    it('rejects before writing when the signal is already aborted', async () => {
      transport = new StdioTransport()
      await transport.start('cat', [])

      const controller = new AbortController()
      controller.abort()
      await expect(
        transport.sendRequest('tools/list', undefined, controller.signal),
      ).rejects.toThrow(/aborted/i)
    })
  })

  describe('request/response with mock server', () => {
    it('handles initialize handshake', async () => {
      transport = new StdioTransport()
      await transport.start('bun', ['run', 'test/mcp/mock-server.ts'])

      const result = await transport.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        clientInfo: { name: 'test', version: '1.0.0' },
      })

      expect(result).toBeDefined()
      const r = result as Record<string, unknown>
      expect(r.protocolVersion).toBe('2024-11-05')
      expect(r.capabilities).toBeDefined()

      await transport.close()
    })

    it('discovers tools via tools/list', async () => {
      transport = new StdioTransport()
      await transport.start('bun', ['run', 'test/mcp/mock-server.ts'])

      // Initialize first
      await transport.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        clientInfo: { name: 'test', version: '1.0.0' },
      })

      const result = await transport.sendRequest('tools/list')
      const r = result as { tools: Array<{ name: string }> }
      expect(r.tools).toHaveLength(2)
      expect(r.tools.map((t) => t.name)).toContain('echo')
      expect(r.tools.map((t) => t.name)).toContain('add')

      await transport.close()
    })

    it('calls a tool via tools/call', async () => {
      transport = new StdioTransport()
      await transport.start('bun', ['run', 'test/mcp/mock-server.ts'])

      await transport.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        clientInfo: { name: 'test', version: '1.0.0' },
      })

      const result = await transport.sendRequest('tools/call', {
        name: 'add',
        arguments: { a: 3, b: 4 },
      })
      const r = result as { content: Array<{ text: string }> }
      expect(r.content[0]!.text).toContain('7')

      await transport.close()
    })

    it('receives notifications', async () => {
      transport = new StdioTransport()
      await transport.start('bun', ['run', 'test/mcp/mock-server.ts'])

      const notifications: string[] = []
      transport.onNotification((n) => {
        notifications.push(n.method)
      })

      // Send a request (notifications arrive mixed in)
      await transport.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        clientInfo: { name: 'test', version: '1.0.0' },
      })

      // Send initialized notification (echo-back won't happen, but test callback wiring)
      transport.sendNotification('notifications/initialized')

      // Allow time for notification to be processed
      await new Promise((r) => setTimeout(r, 100))

      await transport.close()
    })
  })

  /**
   * 331-009 — 服务器把请求 id 字符串化（`"id": "7"`）是同一种「畸形回复」：
   * 有回复，但按旧口径匹配不上 ⇒ 请求要等满整个超时才报错，读起来像服务器慢。
   * 正控证明字符串数字能settle；负控证明**不是**「任何字符串都收」（否则一个
   * 无关的 `"id": "abc"` 会提前结算别人的 promise）。
   */
  describe('响应 id 的字符串数字拼写', () => {
    const ECHO_ID_AS = (value: string) => `
      process.stdin.setEncoding('utf8'); let buf = '';
      process.stdin.on('data', (d) => {
        buf += d;
        const lines = buf.split('\\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          const req = JSON.parse(line);
          const id = ${value};
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) + '\\n');
        }
      });
      process.stdin.resume();
    `

    it('结算把 id 写成字符串数字的回复', async () => {
      transport = new StdioTransport(3000)
      await transport.start(process.execPath, ['-e', ECHO_ID_AS('String(req.id)')])
      await expect(transport.sendRequest('tools/list')).resolves.toEqual({ ok: true })
      await transport.close()
    })

    it('不会拿非数字字符串 id 去结算任何人（否则先超时）', async () => {
      transport = new StdioTransport(300)
      await transport.start(process.execPath, ['-e', ECHO_ID_AS('"not-a-number"')])
      await expect(transport.sendRequest('tools/list')).rejects.toThrow(/request timeout/)
      await transport.close()
    })
  })

  describe('error handling', () => {
    it('throws on request to closed transport', async () => {
      transport = new StdioTransport()
      await expect(transport.sendRequest('test')).rejects.toThrow('not connected')
    })

    it('rejects pending requests when transport is explicitly closed', async () => {
      transport = new StdioTransport()
      // Start a long-running process that won't exit on its own
      await transport.start('cat', [])

      // Send a request that will never receive a response
      const promise = transport.sendRequest('tools/list')
      // Same ordering requirement as above: handler first, then the (now
      // grace-period-long) close.
      const assertion = expect(promise).rejects.toThrow('Transport closed')
      // Explicitly close — pending requests should be rejected
      await transport.close()
      await assertion
    })
  })

  /**
   * 296-048 — 关停宽限：先关 stdin（协议层的关闭信号），给服务器自己退出的机会，
   * 只有宽限期过了还在跑才杀。
   *
   * 三格分别钉住三半，任一半被去掉都有一格转红：
   *   ① 关掉宽限 ⇒ 「等服务退出」那格红；
   *   ② 把宽限写成「盲等 N 毫秒」而不是「等退出事件」⇒ 「自己退出就早返回」那格红；
   *   ③ 只等不杀 ⇒ 「仍在跑的进程最终确实被杀」那格红。
   */
  describe('296-048 关停宽限', () => {
    /** 一个不理会 stdin EOF、只靠信号结束的「服务器」。 */
    const IGNORE_EOF = 'process.stdin.resume();setInterval(() => {}, 1000)'

    const waitForFile = async (file: string, ms = 3000): Promise<string> => {
      const deadline = Date.now() + ms
      while (Date.now() < deadline) {
        // A file created by writeFileSync exists before its bytes land; an
        // empty read here became pid 0, and kill(0, 0) probes our own group.
        if (existsSync(file)) {
          const content = readFileSync(file, 'utf-8').trim()
          if (content !== '') return content
        }
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(`child never wrote ${file}`)
    }

    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }

    it('服务器不理会 EOF ⇒ 关停要**等满**宽限期，不是立刻杀', async () => {
      transport = new StdioTransport()
      await transport.start('bun', ['-e', IGNORE_EOF])

      const started = Date.now()
      await transport.close()
      const elapsed = Date.now() - started

      // 无宽限时这里是几毫秒。下界取常量的 ~80%：不做精确计时，只区分
      // 「等过」与「没等」。
      expect(elapsed).toBeGreaterThanOrEqual(MCP_SHUTDOWN_GRACE_MS * 0.8)
    })

    it('服务器在 EOF 上自己退出 ⇒ **早**于宽限期返回（是等退出事件，不是盲等）', async () => {
      // 给一个大到不可能盲等完的宽限：`cat` 收到 EOF 就退，若实现是「盲等 N 毫秒」，
      // 这里会花 5 秒而不是几十毫秒。
      transport = new StdioTransport(undefined, 5000)
      await transport.start('cat', [])

      const started = Date.now()
      await transport.close()
      expect(Date.now() - started).toBeLessThan(1000)
    })

    it('宽限期后仍在跑的服务器被真的杀掉（不留残进程）', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'mipham-mcp-296048-'))
      const pidFile = join(dir, 'pid')
      try {
        // 让「服务器」先把自己的 pid 落盘，测试才有一个可查询的对象。
        const withPidFile = `require('fs').writeFileSync(process.env.MCP_PID_FILE, String(process.pid));${IGNORE_EOF}`
        transport = new StdioTransport()
        await transport.start('bun', ['-e', withPidFile], { MCP_PID_FILE: pidFile })
        const pid = Number(await waitForFile(pidFile))
        expect(Number.isInteger(pid) && pid > 0, `pidfile 内容不是 pid：${pid}`).toBe(true)

        await transport.close()

        // kill() 到进程被回收之间有一小段窗口，故轮询而不是立刻断言。
        const deadline = Date.now() + 2000
        while (Date.now() < deadline && isAlive(pid)) {
          await new Promise((r) => setTimeout(r, 20))
        }
        expect(isAlive(pid), `pid ${pid} 在 close() 之后仍在运行 —— 关停没有杀它`).toBe(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    /**
     * `npx -y some-mcp` 的形状：我们 spawn 的进程是个**包装器**，真正应答
     * JSON-RPC 的是它的孩子。只杀直接子进程 ⇒ 包装器死了，服务器被 init 收养
     * 继续跑（实测在 `~/.npm/_npx/…` 下攒了多个 ppid=1 的 `node …/xxx-mcp`）。
     */
    it('包装器下的孙进程（真正应答的服务器）也要被杀掉', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'mipham-mcp-wrapper-'))
      const pidFile = join(dir, 'grandchild-pid')
      let grandchild = 0
      try {
        // 落盘自己的 pid 后再也不退的「服务器」。
        const gcScript = join(dir, 'grandchild.js')
        writeFileSync(
          gcScript,
          `require('fs').writeFileSync(process.env.MCP_PID_FILE, String(process.pid));${IGNORE_EOF}`,
        )
        // 包装器：起孙进程后自己也不退 —— 被杀时孙进程不会跟着走。
        const wrapperScript = join(dir, 'wrapper.js')
        writeFileSync(
          wrapperScript,
          `const { spawn } = require('child_process')
           spawn('bun', [${JSON.stringify(gcScript)}], { stdio: 'inherit' })
           process.stdin.resume(); setInterval(() => {}, 1000)`,
        )

        transport = new StdioTransport()
        await transport.start('bun', [wrapperScript], { MCP_PID_FILE: pidFile })
        grandchild = Number(await waitForFile(pidFile))
        expect(
          Number.isInteger(grandchild) && grandchild > 0,
          `pidfile 内容不是 pid：${grandchild}`,
        ).toBe(true)

        await transport.close()

        const deadline = Date.now() + 2000
        while (Date.now() < deadline && isAlive(grandchild)) {
          await new Promise((r) => setTimeout(r, 20))
        }
        expect(
          isAlive(grandchild),
          `孙进程 ${grandchild} 在 close() 之后仍在运行 —— 关停只杀到了包装器`,
        ).toBe(false)
      } finally {
        // 断言为红时别把孙进程留在机器上。
        if (grandchild) {
          try {
            process.kill(grandchild)
          } catch {
            /* 已经退了 */
          }
        }
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})

describe('StdioTransport.closeSync (exit path)', () => {
  it('kills a running server synchronously', async () => {
    const transport = new StdioTransport()
    await transport.start('sleep', ['30'])
    const pid = (transport as unknown as { proc: { pid?: number } }).proc.pid!

    transport.closeSync()

    expect(transport.isConnected()).toBe(false)
    // Poll: SIGTERM delivery is asynchronous even though the call is not.
    await new Promise<void>((resolve, reject) => {
      const startedAt = Date.now()
      const tick = (): void => {
        try {
          process.kill(pid, 0)
          if (Date.now() - startedAt > 2_000) reject(new Error('server survived closeSync'))
          else setTimeout(tick, 25)
        } catch {
          resolve()
        }
      }
      tick()
    })
  })

  it('negative control: closeSync on a never-started transport is a no-op', () => {
    const transport = new StdioTransport()
    expect(() => transport.closeSync()).not.toThrow()
    expect(transport.isConnected()).toBe(false)
  })
})

describe('takeStdioLines', () => {
  it('keeps complete lines and the partial tail', () => {
    expect(takeStdioLines('', '{"a":1}\n{"b"')).toEqual({
      lines: ['{"a":1}'],
      rest: '{"b"',
      overflow: false,
    })
  })

  it('carries a partial line across chunks', () => {
    const first = takeStdioLines('', '{"a"')
    const second = takeStdioLines(first.rest, ':1}\n')
    expect(second.lines).toEqual(['{"a":1}'])
    expect(second.rest).toBe('')
  })

  it('drops a partial line over the cap instead of growing without bound', () => {
    const result = takeStdioLines('', 'x'.repeat(11), 10)
    expect(result.rest).toBe('')
    expect(result.overflow).toBe(true)
  })

  it('still delivers complete lines in the chunk that overflows', () => {
    const result = takeStdioLines('', 'ok\n' + 'x'.repeat(11), 10)
    expect(result.lines).toEqual(['ok'])
    expect(result.overflow).toBe(true)
  })
})
