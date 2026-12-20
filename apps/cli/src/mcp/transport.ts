import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createAwakeTimer } from '../providers/fetch-utils'
import type { JsonRpcRequest, JsonRpcResponse, JsonRpcNotification } from './types'

export type NotificationHandler = (notification: JsonRpcNotification) => void

/**
 * Common transport contract shared by stdio and HTTP transports.
 *
 * `McpProtocol` depends on this interface (not a concrete transport), so it
 * can speak JSON-RPC 2.0 over either a spawned subprocess or an HTTP endpoint.
 * Transport startup is transport-specific and intentionally NOT part of this
 * interface — callers invoke the concrete `start(...)` before use.
 */
export interface Transport {
  sendRequest(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown>
  sendNotification(method: string, params?: Record<string, unknown>): void
  onNotification(handler: NotificationHandler): void
  close(): Promise<void>
  isConnected(): boolean
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 60_000

/**
 * How long a stdio MCP server gets to exit on its own after its stdin is closed,
 * before we kill it (296-048).
 *
 * Closing stdin **is** the protocol's shutdown signal — a well-behaved server
 * sees EOF, flushes, and exits. Killing it in the same tick gives it no chance
 * to do that; on Windows the kill also left the server's own children running.
 */
export const MCP_SHUTDOWN_GRACE_MS = 300

/**
 * Cap on one un-terminated stdio line. A server that keeps writing without a
 * newline — a log line, or output without JSON-RPC framing — would otherwise
 * grow `buffer` without bound for as long as the session runs (CC 2.1.333-085).
 */
export const MAX_STDIO_LINE_CHARS = 8 * 1024 * 1024

/** Split a stdio chunk into complete lines, dropping an oversized partial line. */
export function takeStdioLines(
  buffer: string,
  chunk: string,
  max = MAX_STDIO_LINE_CHARS,
): { lines: string[]; rest: string; overflow: boolean } {
  const combined = buffer + chunk
  const lines = combined.split('\n')
  let rest = lines.pop() || ''
  let overflow = false
  if (rest.length > max) {
    rest = ''
    overflow = true
  }
  return { lines, rest, overflow }
}

/** Resolve when `proc` exits, or after `ms` — whichever comes first. */
function waitForExit(proc: ChildProcess, ms: number): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve()
  return new Promise((resolve) => {
    const onExit = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(onExit, ms)
    proc.once('exit', onExit)
  })
}

/**
 * Terminate the server **and its descendants** once the grace period expired.
 *
 * Windows has no process group to signal, so `taskkill /T` is the only way to
 * reach the server's own children. On POSIX we do **not** spawn MCP servers
 * detached — the child shares our process group, so `process.kill(-pid)` is
 * ESRCH — and making it a group leader would let servers outlive the CLI, a
 * worse bug than the one being fixed. So the descendants are enumerated from
 * `ps` instead and signalled one by one.
 *
 * Killing only the direct child was wrong for the shape that matters:
 * `npx -y some-mcp` spawns a **wrapper**, and the server that answers JSON-RPC
 * is its child. Killing the wrapper re-parents that child to init and it keeps
 * running — observed as accumulating `ppid=1` `node …/_npx/…/xxx-mcp` processes.
 */
function killProcessTree(proc: ChildProcess): void {
  const pid = proc.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {
      /* fall through to the direct kill */
    }
  } else {
    // Deepest first, while the parent links that identified them still exist:
    // once the wrapper dies its children are re-parented and unfindable.
    for (const descendant of descendantPids(pid).reverse()) {
      try {
        process.kill(descendant)
      } catch {
        /* already gone */
      }
    }
  }
  try {
    proc.kill()
  } catch {
    /* already gone */
  }
}

/**
 * The request id a response line answers, if any.
 *
 * Our requests carry **numeric** ids, but a server is free to stringify them on
 * the way back (`"id": "7"`). That response used to match nothing, so the
 * request stayed pending until the full request timeout — a malformed reply
 * that reads as a slow server. Numeric-string ids are the one spelling we can
 * map back safely; anything else (a non-numeric string, `null`, an object) names
 * a request we never sent and must not settle someone else's promise.
 */
function matchResponseId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const id = Number(value)
    return Number.isSafeInteger(id) ? id : null
  }
  return null
}

/** Every descendant of `root`, parents before children. */
function descendantPids(root: number): number[] {
  let listing: string
  try {
    listing = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], {
      encoding: 'utf-8',
      timeout: 2000,
    })
  } catch {
    return [] // No `ps`, or it timed out: fall back to the direct kill.
  }

  const byParent = new Map<number, number[]>()
  for (const line of listing.split('\n')) {
    const [pidText, ppidText] = line.trim().split(/\s+/)
    const pid = Number(pidText)
    const ppid = Number(ppidText)
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue
    const siblings = byParent.get(ppid)
    if (siblings) siblings.push(pid)
    else byParent.set(ppid, [pid])
  }

  const descendants: number[] = []
  const queue = [...(byParent.get(root) ?? [])]
  while (queue.length > 0) {
    const next = queue.shift()!
    descendants.push(next)
    queue.push(...(byParent.get(next) ?? []))
  }
  return descendants
}

/** Shared timeout error for both stdio and HTTP transports. */
export function requestTimeoutError(method: string, ms: number): Error {
  return new Error(`MCP request timeout: ${method} (${ms}ms)`)
}

// ── Environment variable security: block sensitive vars from MCP subprocess ──
//
// By default, MCP servers receive a sanitised copy of the parent environment.
// Sensitive values (API keys, tokens, secrets, cloud credentials) are stripped
// to prevent data exfiltration by third-party MCP plugins.
//
// The `env` parameter on `start()` allows explicit overrides — use it to
// intentionally pass specific values to a trusted MCP server. The
// `envPassthrough` list on an MCP server config names parent variables to
// re-admit by name without copying their values into the config file.
const SENSITIVE_ENV_PATTERNS = [
  /_API_KEY$/i, // ANTHROPIC_API_KEY, OPENAI_API_KEY, etc.
  /_SECRET$/i, // STRIPE_SECRET, etc.
  /_TOKEN$/i, // GITHUB_TOKEN, NPM_TOKEN, etc.
  /_PASSWORD$/i, // DB_PASSWORD, etc.
  /_CREDENTIALS?$/i, // GOOGLE_APPLICATION_CREDENTIALS, etc.
  /^AWS_/, // AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, etc.
  /^GCLOUD_/, // GCP credentials
  /^AZURE_/, // Azure credentials
  /^DOCKER_/, // DOCKER_TOKEN, DOCKER_PASSWORD
  // OTLP endpoint headers carry an ingestion token, and the endpoint itself is
  // the operator's telemetry destination. A subprocess inheriting `OTEL_*`
  // exports its own spans to it (CC 2.1.128-006).
  /^OTEL_/,
]

/**
 * Build a sanitised environment for MCP subprocesses.
 * Strips sensitive vars; re-admits names listed in `passthrough` from the
 * parent environment; allows explicit overrides via `extra`.
 */
export function buildProcEnv(
  extra?: Record<string, string>,
  passthrough?: readonly string[],
): Record<string, string> {
  const sanitized: Record<string, string> = {}

  for (const [key, value] of Object.entries(process.env as Record<string, string>)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERNS.some((p) => p.test(key))) continue
    sanitized[key] = value
  }

  // Named passthrough vars come from the parent environment. Empty or unset
  // values are skipped so the child sees the variable as absent, matching the
  // explicit-override rule below.
  if (passthrough) {
    for (const key of passthrough) {
      const value = process.env[key]
      if (value !== undefined && value !== '') sanitized[key] = value
    }
  }

  // Explicit overrides take precedence (for intentionally shared secrets).
  //
  // An empty override means "not set", not "set to empty": passing
  // `AWS_BEARER_TOKEN_BEDROCK=""` makes the SDK skip the machine's own
  // credential chain and fail auth, while an unset variable lets it fall back.
  // `Object.assign` used to copy the empty string verbatim.
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (value === '') delete sanitized[key]
      else sanitized[key] = value
    }
  }

  return sanitized
}

/**
 * MCP stdio transport — spawns a subprocess and communicates via
 * newline-delimited JSON-RPC 2.0 messages on stdin/stdout.
 *
 * Uses Node.js child_process for portability across Bun and Node runtimes.
 */
export class StdioTransport implements Transport {
  constructor(
    private requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    /** Seam for tests: how long `close()` waits for a self-exit before killing. */
    private shutdownGraceMs = MCP_SHUTDOWN_GRACE_MS,
  ) {}
  private proc: ChildProcess | null = null
  private msgId = 0
  private pending = new Map<
    number,
    {
      resolve: (v: unknown) => void
      reject: (e: Error) => void
      /** Cancels the awake-time budget below (not a bare `setTimeout`). */
      cancel: () => void
    }
  >()
  private notificationHandlers: NotificationHandler[] = []
  private buffer = ''
  private oversizeWarned = false
  private closed = false

  async start(
    command: string,
    args: string[],
    env?: Record<string, string>,
    passthrough?: readonly string[],
  ): Promise<void> {
    this.closed = false

    const procEnv = buildProcEnv(env, passthrough)

    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: procEnv,
      })

      child.on('error', (err) => {
        this.closed = true
        reject(err)
      })

      child.stdout?.on('data', (data: Buffer) => {
        const chunk = takeStdioLines(this.buffer, data.toString())
        this.buffer = chunk.rest
        if (chunk.overflow && !this.oversizeWarned) {
          this.oversizeWarned = true
          process.stderr.write(
            `[mcp] dropped a stdio message longer than ${MAX_STDIO_LINE_CHARS} characters ` +
              'without a newline\n',
          )
        }
        const lines = chunk.lines

        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue

          try {
            const msg = JSON.parse(trimmed)

            // Check if it's a response (has id and result/error)
            const responseId = matchResponseId(msg.id)
            if (responseId !== null && ('result' in msg || 'error' in msg)) {
              const entry = this.pending.get(responseId)
              if (entry) {
                entry.cancel()
                this.pending.delete(responseId)
                const response = msg as JsonRpcResponse
                if (response.error) {
                  entry.reject(
                    new Error(`MCP error ${response.error.code}: ${response.error.message}`),
                  )
                } else {
                  entry.resolve(response.result)
                }
              }
            } else if (msg.method && msg.id === undefined) {
              // Notification — no id field
              for (const handler of this.notificationHandlers) {
                handler(msg as JsonRpcNotification)
              }
            }
          } catch {
            // Skip unparseable lines
          }
        }
      })

      child.on('close', () => {
        this.closed = true
        // Reject any remaining pending requests
        for (const [, entry] of this.pending) {
          entry.cancel()
          entry.reject(new Error('Transport closed'))
        }
        this.pending.clear()
      })

      this.proc = child
      resolve()
    })
  }

  async sendRequest(
    method: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.proc || this.closed) {
      throw new Error('Transport not connected')
    }
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }

    const id = ++this.msgId
    const request: JsonRpcRequest = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params ? { params } : {}),
    }

    return new Promise((resolve, reject) => {
      // Cancellation has to reach the request itself: the caller's turn-level
      // signal used to stop at the tool boundary, so a server that never
      // answered held the turn until the 60s request timeout. Clearing the
      // timer and deleting the pending entry keeps that timer from firing a
      // second rejection on an already-settled promise.
      const onAbort = (): void => {
        const entry = this.pending.get(id)
        if (!entry) return
        this.pending.delete(id)
        entry.cancel()
        reject(new DOMException('Aborted', 'AbortError'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort)

      // Awake time, not wall time: a laptop that closes its lid mid-call used
      // to wake to every pending request being killed at once, though the
      // connection had sat idle for zero real seconds (CC 2.1.345-013). The
      // same primitive already guards the connect handshake (`client.ts`).
      const cancel = createAwakeTimer(this.requestTimeoutMs, () => {
        this.pending.delete(id)
        cleanup()
        reject(requestTimeoutError(method, this.requestTimeoutMs))
      })

      this.pending.set(id, {
        resolve: (v) => {
          cleanup()
          resolve(v)
        },
        reject: (e) => {
          cleanup()
          reject(e)
        },
        cancel,
      })

      // Write to stdin
      this.proc!.stdin!.write(JSON.stringify(request) + '\n')
    })
  }

  sendNotification(method: string, params?: Record<string, unknown>): void {
    if (!this.proc || this.closed) return

    const notification: JsonRpcNotification = {
      jsonrpc: '2.0',
      method,
      ...(params ? { params } : {}),
    }

    this.proc.stdin!.write(JSON.stringify(notification) + '\n')
  }

  onNotification(handler: NotificationHandler): void {
    this.notificationHandlers.push(handler)
  }

  /**
   * Synchronous teardown for `process.on('exit')`, where nothing can be
   * awaited and no grace period can run. Kills the process tree now: a server
   * that does not read stdin EOF otherwise outlives the CLI (the shape Claude
   * Code fixed twice: 1.0.21.003 and 1.0.36).
   */
  closeSync(): void {
    this.closed = true
    const proc = this.proc
    this.proc = null
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      killProcessTree(proc)
    }
  }

  async close(): Promise<void> {
    this.closed = true

    // Reject all pending requests
    for (const [, entry] of this.pending) {
      entry.cancel()
      entry.reject(new Error('Transport closed'))
    }
    this.pending.clear()

    const proc = this.proc
    this.proc = null
    if (!proc) return

    // stdin EOF is the shutdown signal. Wait for the server to take it; only a
    // server still running after the grace period gets killed (296-048).
    try {
      proc.stdin?.end()
    } catch {
      /* ignore */
    }
    await waitForExit(proc, this.shutdownGraceMs)
    if (proc.exitCode === null && proc.signalCode === null) {
      killProcessTree(proc)
    }
  }

  isConnected(): boolean {
    return this.proc !== null && !this.closed
  }
}
