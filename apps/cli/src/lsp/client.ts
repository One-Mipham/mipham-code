import { spawn, type ChildProcess } from 'node:child_process'
import { extname } from 'node:path'
import { languageIdFor, type LspServerConfig } from './config'
import { LspMessageDecoder, encodeMessage, pathToUri, type LspDiagnostic } from './protocol'

/**
 * 一个语言服务器进程（stdio 传输）。
 *
 * 生命周期由调用方显式管理：`start` → `openDocument` → `waitForDiagnostics`
 * → `shutdown`。没有空闲常驻、没有自动重启 —— 工具每次调用自起自收，
 * 失败时进程不会留在后台。`waitForDiagnostics` 的等待有上限：不发诊断的
 * server 会返回 `null`，而不是把工具挂住。
 */

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

interface InitOptions {
  cwd: string
  /** initialize 请求的超时（握手）；默认 5s。 */
  timeoutMs?: number
}

export class LspClient {
  private readonly decoder = new LspMessageDecoder()
  private readonly pending = new Map<number, PendingRequest>()
  private readonly diagnostics = new Map<string, LspDiagnostic[]>()
  private readonly waiters = new Map<string, Set<(d: LspDiagnostic[]) => void>>()
  private nextId = 1
  private closed = false

  private constructor(
    private readonly child: ChildProcess,
    readonly cwd: string,
  ) {
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const message of this.decoder.push(chunk)) this.handle(message)
    })
    child.stderr?.on('data', () => {
      // 诊断信息以协议消息为准；stderr 只用于排查，不参与判定。
    })
    child.on('error', (err) => this.failAll(err))
    child.on('exit', () => this.failAll(new Error('LSP server exited')))
    child.stdin?.on('error', (err) => this.failAll(err))
  }

  static async start(server: LspServerConfig, opts: InitOptions): Promise<LspClient> {
    const timeoutMs = opts.timeoutMs ?? 5_000
    const child = spawn(server.command, server.args ?? [], {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const client = new LspClient(child, opts.cwd)

    try {
      await client.request(
        'initialize',
        {
          processId: process.pid,
          rootUri: pathToUri(opts.cwd),
          capabilities: {
            textDocument: { publishDiagnostics: { relatedInformation: true } },
          },
          workspaceFolders: null,
        },
        timeoutMs,
      )
      client.notify('initialized', {})
    } catch (err) {
      client.dispose()
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`LSP server "${server.id}" could not start: ${reason}`)
    }

    return client
  }

  /** 打开/更新文档。同一文件再次调用时版本号递增（full-text sync）。 */
  openDocument(filePath: string, text: string): void {
    const uri = pathToUri(filePath)
    const version = (this.versions.get(uri) ?? 0) + 1
    this.versions.set(uri, version)

    if (version === 1) {
      this.notify('textDocument/didOpen', {
        textDocument: {
          uri,
          languageId: languageIdFor(extname(filePath)),
          version,
          text,
        },
      })
    } else {
      this.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      })
    }
  }

  /**
   * 等这个文件的 `publishDiagnostics`。已经收到过就立即返回（空数组也算答案）；
   * 超时返回 `null` —— 「server 没回话」与「没有问题」必须可区分。
   */
  waitForDiagnostics(filePath: string, timeoutMs: number): Promise<LspDiagnostic[] | null> {
    const uri = pathToUri(filePath)
    const known = this.diagnostics.get(uri)
    if (known) return Promise.resolve(known)

    return new Promise((resolve) => {
      const waiters = this.waiters.get(uri) ?? new Set()
      const done = (d: LspDiagnostic[]) => {
        clearTimeout(timer)
        waiters.delete(done)
        if (waiters.size === 0) this.waiters.delete(uri)
        resolve(d)
      }
      const timer = setTimeout(() => {
        waiters.delete(done)
        if (waiters.size === 0) this.waiters.delete(uri)
        resolve(null)
      }, timeoutMs)
      waiters.add(done)
      this.waiters.set(uri, waiters)
    })
  }

  async shutdown(): Promise<void> {
    if (this.closed) return
    this.closed = true

    try {
      await this.request('shutdown', null, 500)
    } catch {
      // Server may already be gone — the exit below is what matters.
    }
    try {
      this.notify('exit', undefined)
    } catch {
      // stdin already closed.
    }

    await this.waitForExit(500)
    if (this.child.exitCode === null) {
      this.child.kill('SIGKILL')
    }
    this.failAll(new Error('LSP client shut down'))
  }

  private versions = new Map<string, number>()

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
        timer,
      })
      try {
        this.send({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pending.delete(id)
        clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private send(message: unknown): void {
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed) {
      throw new Error('LSP server is not accepting messages')
    }
    stdin.write(encodeMessage(message))
  }

  private handle(message: unknown): void {
    if (message === null || typeof message !== 'object') return
    const msg = message as {
      id?: number
      method?: string
      result?: unknown
      error?: { message?: string }
      params?: { uri?: string; diagnostics?: LspDiagnostic[] }
    }

    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      this.pending.delete(msg.id)
      if (msg.error) pending.reject(new Error(msg.error.message ?? 'LSP request failed'))
      else pending.resolve(msg.result)
      return
    }

    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      const uri = msg.params.uri
      const list = msg.params.diagnostics ?? []
      this.diagnostics.set(uri, list)
      for (const waiter of this.waiters.get(uri) ?? []) waiter(list)
      this.waiters.delete(uri)
      return
    }

    // Server → client request (window/workDoneProgress/create, client/registerCapability, …).
    // Answering `null` keeps servers that wait on an acknowledgement moving.
    if (msg.id !== undefined && msg.method !== undefined) {
      try {
        this.send({ jsonrpc: '2.0', id: msg.id, result: null })
      } catch {
        // Stream already gone.
      }
    }
  }

  private failAll(err: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      clearTimeout(pending.timer)
      pending.reject(err)
    }
  }

  private waitForExit(timeoutMs: number): Promise<void> {
    if (this.child.exitCode !== null) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.child.removeListener('exit', onExit)
        resolve()
      }, timeoutMs)
      const onExit = () => {
        clearTimeout(timer)
        resolve()
      }
      this.child.once('exit', onExit)
    })
  }

  private dispose(): void {
    this.closed = true
    try {
      this.child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
    this.failAll(new Error('LSP client disposed'))
  }
}
