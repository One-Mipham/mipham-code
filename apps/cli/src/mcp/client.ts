import type { McpServerConfig } from '../shared/types'
import type {
  ConnectionStatus,
  ConnectionInfo,
  ToolDefinition,
  ToolCallResult,
  InitializeResult,
} from './types'
import { StdioTransport, type Transport } from './transport'
import { HttpTransport, McpHttpError } from './http-transport'
import { McpProtocol } from './protocol'
import { OAuthClient, credentialBinding } from './oauth'
import { TokenStore } from './token-store'
import { planServerLaunch, warmNpxCache } from './npx-resolve'
import { basename } from 'node:path'
import { createAwakeTimer } from '../providers/fetch-utils'
import { createT } from '../i18n-core/t'
import enUS from '../i18n-core/locales/en-US.json'
import zhCN from '../i18n-core/locales/zh-CN.json'
import type { TranslationMap } from '../i18n-core/types'

const bundles: Record<string, TranslationMap> = {
  'en-US': enUS as TranslationMap,
  'zh-CN': zhCN as TranslationMap,
}
const t = createT(bundles['en-US'] || (enUS as TranslationMap), enUS as TranslationMap)

// Connect-handshake timeout: a hung MCP server should fail startup fast rather
// than block on the per-request 60s timeout. Overridable via env for tests.
export const DEFAULT_CONNECT_TIMEOUT_MS = 15_000

/**
 * Budget for a server launched through a package manager (`npx -y <pkg>`, …).
 *
 * `spawn('npx')` returns immediately — the dependency download happens inside
 * the child, so the whole cost lands on `initialize()` waiting for a reply. A
 * cold cache measured 29.9 s here (2× the default), and the server is *working*,
 * not hung: failing at 15 s throws that work away and then races a second
 * install against the first.
 *
 * Kept under `DEFAULT_REQUEST_TIMEOUT_MS` (60 s) on purpose: past it the
 * handshake dies on the request timer instead, which only changes the error
 * message, not the patience.
 */
export const PACKAGE_MANAGER_CONNECT_TIMEOUT_MS = 45_000

/** Commands whose startup includes package resolution, so the budget is theirs. */
const PACKAGE_MANAGER_COMMANDS = new Set(['npx', 'bunx', 'npm', 'pnpm', 'yarn'])

function isPackageManagerCommand(command: string | undefined): boolean {
  if (!command) return false
  // Windows resolves these as `npx.cmd`; the shape of the wait is the same.
  const base = basename(command)
    .replace(/\.(cmd|exe|ps1)$/i, '')
    .toLowerCase()
  return PACKAGE_MANAGER_COMMANDS.has(base)
}

// How often a caller waiting on a handshake re-checks it. A handshake settles in
// tens of milliseconds when it settles at all; this only bounds how long the wait
// can overshoot the moment it actually did.
const CONNECT_POLL_MS = 50

export function connectTimeoutMs(command?: string): number {
  const env = Number(process.env.MIPHAM_MCP_CONNECT_TIMEOUT_MS)
  if (Number.isFinite(env) && env > 0) return env
  return isPackageManagerCommand(command)
    ? PACKAGE_MANAGER_CONNECT_TIMEOUT_MS
    : DEFAULT_CONNECT_TIMEOUT_MS
}

/** How long a handshake may run before the client says what it is waiting on. */
export const SLOW_CONNECT_NOTICE_MS = 3_000

/** Subcommands that sit between `npm`/`pnpm` and the package word. */
const PACKAGE_MANAGER_SUBCOMMANDS = new Set(['exec', 'x', 'dlx', 'run', 'run-script'])

/**
 * The package a package-manager launch is resolving — the first word that is
 * neither a flag nor a subcommand. Used only in messages; `undefined` when the
 * args carry no package word (then the message simply omits it).
 */
export function packageSpecOf(args: string[] = []): string | undefined {
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue
    if (PACKAGE_MANAGER_SUBCOMMANDS.has(arg)) continue
    return arg
  }
  return undefined
}

/**
 * Timeout message with the one thing the bare text cannot carry: that the
 * budget may have been spent in package resolution, not in the server.
 *
 * A pinned absolute path removes that cost entirely; the env override is the
 * escape hatch when the user wants to keep `npx`.
 */
export function describeConnectTimeout(
  name: string,
  timeoutMs: number,
  command?: string,
  args: string[] = [],
): string {
  const base = `MCP connect timed out for "${name}" after ${timeoutMs}ms`
  if (!isPackageManagerCommand(command)) return base
  const pm = basename(command!).replace(/\.(cmd|exe|ps1)$/i, '')
  const pkg = packageSpecOf(args)
  const target = pkg ? ` (${pkg})` : ''
  return (
    `${base} — it was started via ${pm}${target}, whose package resolution runs before the ` +
    `handshake and can exceed this budget even when the server is fine. Pin an absolute path ` +
    `(e.g. command "node" with the server's dist entry) or raise MIPHAM_MCP_CONNECT_TIMEOUT_MS.`
  )
}

export interface SlowConnectNotice {
  name: string
  command?: string
  args: string[]
  elapsedMs: number
  timeoutMs: number
}

/**
 * One line while the budget is still running: which server, which package (if a
 * package manager is resolving one), how long so far, and how long it is
 * allowed. Without it a 45 s npx download looks exactly like a hang, and the
 * only message the user ever sees is the failure.
 */
export function describeSlowConnect(notice: SlowConnectNotice): string {
  const elapsed = `${Math.max(1, Math.round(notice.elapsedMs / 1000))}s`
  const budget = `${Math.round(notice.timeoutMs / 1000)}s`
  if (isPackageManagerCommand(notice.command)) {
    const pm = basename(notice.command!).replace(/\.(cmd|exe|ps1)$/i, '')
    const pkg = packageSpecOf(notice.args)
    const target = pkg ? ` ${pkg}` : ''
    return `[mcp] "${notice.name}" is still starting — resolving ${pm} package${target} (${elapsed} elapsed, ${budget} budget)`
  }
  return `[mcp] "${notice.name}" is still starting (${elapsed} elapsed, ${budget} budget)`
}

export interface NpxCacheNotice {
  name: string
  spec: string
  kind: 'used' | 'warmed'
  version?: string
}

/** One line about the npx cache: a cached launch was used, or a warm-up landed. */
export function describeNpxCacheNotice(notice: NpxCacheNotice): string {
  if (notice.kind === 'used') {
    // The caller passes `pkg@version` when it knows the version, so only add the
    // parenthetical for a bare package name — otherwise the line reads
    // "pkg@1.0.0 (1.0.0)".
    const version =
      notice.version && !notice.spec.endsWith(`@${notice.version}`) ? ` (${notice.version})` : ''
    return `[mcp] "${notice.name}": using cached ${notice.spec}${version} — starting without npx resolution`
  }
  return `[mcp] "${notice.name}": cached ${notice.spec} in the npx cache; the next start uses its absolute path`
}

/**
 * Will retrying this connect failure change the answer?
 *
 * A 4xx is the server stating a verdict about *this request* — a rejected token,
 * a path that does not exist, a malformed handshake. It says the same thing on
 * attempt 10 as on attempt 1, so the ten-attempt backoff (~8 minutes) only
 * delays telling the user what is wrong. 408 (request timeout) and 429 (rate
 * limited) are the two 4xx that explicitly mean "try again", so they stay
 * retryable along with everything that is not an HTTP verdict at all (connection
 * refused, DNS, a 5xx).
 */
function isTransientConnectError(err: unknown): boolean {
  if (err instanceof McpHttpError) {
    return !(err.status >= 400 && err.status < 500) || err.status === 408 || err.status === 429
  }
  return true
}

/**
 * Render a connect failure for the user, adding the one hint a bare error
 * cannot carry: that the fix is to authenticate.
 *
 * Without this a rejected handshake surfaced as `MCP HTTP error 401: {…}` — the
 * user saw a credential problem and no way to act on it.
 */
function describeMcpError(err: unknown, serverName: string): string {
  const base = err instanceof Error ? err.message : String(err)
  if (err instanceof McpHttpError && err.needsAuth) {
    return `${base} — the server rejected these credentials. Re-authenticate with: /mcp connect ${serverName}`
  }
  return base
}

// A server may emit `notifications/tools/list_changed` once per tool it adds, or
// in a tight loop. Each notification used to trigger its own `tools/list` round
// trip plus a full downstream re-registration, so a burst produced sustained CPU
// and a re-registration storm. Notifications are coalesced into one refresh per
// window instead.
const TOOLS_CHANGED_DEBOUNCE_MS = 250
// Ceiling on the coalescing window — a server that notifies without pause would
// otherwise keep pushing the refresh out forever.
const TOOLS_CHANGED_MAX_DELAY_MS = 2_000

interface ActiveConnection {
  config: McpServerConfig
  transport: Transport
  protocol: McpProtocol
  status: ConnectionStatus
  tools: ToolDefinition[]
  serverInfo?: { name: string; version: string }
  /** initialize 自带的 server 使用说明；见 `mcp/instructions.ts`。 */
  instructions?: string
  error?: string
  /** Coalescing timer for `tools/list_changed` (see scheduleToolsRefresh). */
  toolsRefreshTimer?: ReturnType<typeof setTimeout>
  /** When the last refresh started — caps the coalescing window. */
  toolsRefreshedAt?: number
  /** A `tools/list` round trip is in flight. */
  toolsRefreshInFlight?: boolean
  /** A notification arrived mid-flight: run exactly one more refresh after. */
  toolsRefreshQueued?: boolean
}

/**
 * Singleton MCP client — manages connections to multiple MCP servers.
 *
 * Lifecycle:
 *   1. connect(config) — spawn process, initialize, discover tools
 *   2. callTool(server, tool, params) — execute tool on connected server
 *   3. disconnect(name) or closeAll() — kill subprocess, clean up
 *
 * Backward-compatible with the previous stub McpClient API.
 */
export class McpClient {
  private static instance: McpClient | null = null
  private connections = new Map<string, ActiveConnection>()
  /**
   * 同名连接**正在握手中**的那一次。
   *
   * 两条来源在启动时是并发的：配置里的 server 在 `index.tsx` 一次 `Promise.allSettled`
   * 里连（同一个同步块里那句没被 await），插件声明的 server 紧接着在 `loadPlugins` 里各
   * 连一次（`.mcp.json` 走 `plugin-loader`、manifest 内联的 `mcpServers` 走 `claude-plugin`，
   * 两处也都不 await）。撞上同一个名字时，第二条看到的是 `connecting`，于是**另起一条传输**
   * 并把它塞回 map —— 而 `closeAll` 只遍历 `connections`，被换掉的那条没人关：stdio 的子
   * 进程就此不被回收。名字就是身份（URL 怎么拼都不参与判重），所以同名就该是同一个连接。
   */
  private connecting = new Map<string, Promise<void>>()
  private _tokenStore: TokenStore | null = null
  private _oauthClient: OAuthClient | null = null
  private eventHandlers = new Map<string, Array<(...args: any[]) => void>>()
  /**
   * Reconnect a server on its own after an *unexpected* transport loss.
   *
   * Off by default so a unit test that fakes a dead transport does not also
   * start a real reconnect loop; the CLI entry point turns it on. `reconnect()`
   * already bounds the attempts and stops early on a definitive refusal, so this
   * is only about *when* it is called — not how it behaves.
   */
  private autoReconnect = false
  /** Reports a handshake that is still running after `SLOW_CONNECT_NOTICE_MS`. */
  private slowConnectReporter?: (notice: SlowConnectNotice) => void
  /** Reports an npx-cache hit or a completed warm-up. */
  private npxCacheReporter?: (notice: NpxCacheNotice) => void
  /** Warm-ups in flight, keyed by package spec (one per spec per process). */
  private warmingNpx = new Set<string>()
  /** Servers with an auto-reconnect in flight — one at a time per name. */
  private reconnecting = new Set<string>()
  /** Set by `closeAll` so a teardown is never undone by an in-flight reconnect. */
  private closing = false
  /**
   * Per-server teardown, same guarantee as `closing` but for one name.
   *
   * `disconnect()` deletes the connection, but a reconnect loop already asleep
   * in its backoff holds the old config and would call `connect()` again on the
   * next tick — the server comes back after the user (or a plugin reload)
   * removed it. An explicit `connect()` clears the mark, so `/mcp connect` and
   * a fresh plugin load still work.
   */
  private tornDown = new Set<string>()
  /**
   * Scopes a server named in a WWW-Authenticate challenge, per server name.
   * Passed into the OAuth flow on re-auth so the new token asks for what the
   * server actually refused to accept without — not only the static config
   * scopes (CC 2.1.349-029).
   */
  private requiredScopes = new Map<string, { binding: string; scopes: string[] }>()

  /** Remember the scopes a refused call's challenge named, if any. */
  private rememberRequiredScopes(serverName: string, err: unknown, config: McpServerConfig): void {
    if (err instanceof McpHttpError && err.needsAuth && err.requiredScopes.length > 0) {
      this.requiredScopes.set(serverName, {
        binding: credentialBinding(config),
        scopes: [...err.requiredScopes],
      })
    }
  }

  /** Scopes captured for this exact server binding, never a stale config's. */
  private scopesFor(config: McpServerConfig): string[] | undefined {
    const entry = this.requiredScopes.get(config.name)
    return entry && entry.binding === credentialBinding(config) ? entry.scopes : undefined
  }

  private get tokenStore(): TokenStore {
    if (!this._tokenStore) this._tokenStore = new TokenStore()
    return this._tokenStore
  }

  private get oauthClient(): OAuthClient {
    if (!this._oauthClient) this._oauthClient = new OAuthClient(this.tokenStore)
    return this._oauthClient
  }

  /** Get or create the singleton instance. */
  static getInstance(): McpClient {
    if (!McpClient.instance) {
      McpClient.instance = new McpClient()
    }
    return McpClient.instance
  }

  on(event: string, handler: (...args: any[]) => void): void {
    const list = this.eventHandlers.get(event) || []
    list.push(handler)
    this.eventHandlers.set(event, list)
  }

  private emit(event: string, ...args: any[]): void {
    const list = this.eventHandlers.get(event) || []
    for (const h of list) h(...args)
  }

  /** Turn automatic reconnect-after-loss on or off (see `autoReconnect`). */
  setAutoReconnect(enabled: boolean): void {
    this.autoReconnect = enabled
  }

  /**
   * Where to say "still starting" while a handshake is inside its budget.
   * Installed by the CLI entry point; unset in tests and headless callers.
   */
  setSlowConnectReporter(reporter?: (notice: SlowConnectNotice) => void): void {
    this.slowConnectReporter = reporter
  }

  /** Where to report an npx-cache hit or a completed warm-up. */
  setNpxCacheReporter(reporter?: (notice: NpxCacheNotice) => void): void {
    this.npxCacheReporter = reporter
  }

  /**
   * Obtain the credentials a server's config calls for, as transport env.
   *
   * An OAuth-configured server is rejected by its own handshake without a live
   * token, so this runs *before* the transport starts — and on every connect
   * path, not just a forced one. The result is keyed `MCP_ACCESS_TOKEN`, which
   * `HttpTransport` turns into a Bearer header and `StdioTransport` passes to
   * the child process.
   */
  private async envWithAuth(config: McpServerConfig): Promise<Record<string, string> | undefined> {
    if (config.auth?.type !== 'oauth') return config.env
    const accessToken = await this.oauthClient.getValidAccessToken(
      config.name,
      config,
      this.scopesFor(config),
    )
    return { ...config.env, MCP_ACCESS_TOKEN: accessToken }
  }

  /**
   * Handle a `tools/list_changed` notification — diff and re-register.
   *
   * Returns immediately: the actual `tools/list` round trip is coalesced
   * (see `scheduleToolsRefresh`), so a burst of notifications does not fan out
   * into a burst of round trips.
   */
  onToolsChanged(name: string): void {
    this.scheduleToolsRefresh(name)
  }

  /** Fetch the tool list and emit `tools-changed` when it actually differs. */
  private async applyToolsChanged(name: string): Promise<void> {
    const connection = this.connections.get(name)
    if (!connection || connection.status !== 'connected') return

    const oldToolNames = new Set(connection.tools.map((t) => t.name))
    const newTools = await connection.protocol.listTools()
    const newToolNames = new Set(newTools.map((t) => t.name))

    const added = newTools.filter((t) => !oldToolNames.has(t.name))
    const removed = connection.tools.filter((t) => !newToolNames.has(t.name))

    connection.tools = newTools

    if (added.length > 0 || removed.length > 0) {
      this.emit('tools-changed', name, added, removed)
    }
  }

  /**
   * Coalesce a `tools/list_changed` notification into a single refresh.
   *
   * Rapid notifications (one per added tool, or a server stuck in a loop) become
   * one `tools/list` round trip per window rather than one each. The window is
   * capped by `TOOLS_CHANGED_MAX_DELAY_MS` so a server that never stops notifying
   * still gets refreshed at a bounded rate instead of being starved forever.
   */
  private scheduleToolsRefresh(name: string): void {
    const connection = this.connections.get(name)
    if (!connection) return
    if (connection.status === 'connecting') {
      // The initial `tools/list` is still in flight. Dropping the notification
      // here lost every change that landed while the first list loaded — the
      // session kept the stale tool list until reload (CC 2.1.347-019). Remember
      // it; connectOnce drains this once the initial list has landed.
      connection.toolsRefreshQueued = true
      return
    }
    if (connection.status !== 'connected') return

    if (connection.toolsRefreshInFlight) {
      // Don't drop a change that landed during the round trip — queue one more.
      connection.toolsRefreshQueued = true
      return
    }
    if (connection.toolsRefreshTimer) return // already scheduled in this window

    const elapsed = Date.now() - (connection.toolsRefreshedAt ?? 0)
    const delay = Math.min(
      TOOLS_CHANGED_DEBOUNCE_MS,
      Math.max(0, TOOLS_CHANGED_MAX_DELAY_MS - elapsed),
    )

    const timer = setTimeout(() => {
      connection.toolsRefreshTimer = undefined
      void this.runToolsRefresh(name)
    }, delay)
    // Housekeeping only — it must not hold the CLI process open.
    timer.unref()
    connection.toolsRefreshTimer = timer
  }

  /** Run a coalesced refresh, then drain a notification that arrived mid-flight. */
  private async runToolsRefresh(name: string): Promise<void> {
    const connection = this.connections.get(name)
    if (!connection || connection.status !== 'connected') return

    connection.toolsRefreshedAt = Date.now()
    connection.toolsRefreshInFlight = true
    try {
      await this.applyToolsChanged(name)
    } catch {
      // A refresh against a server that has gone away must not surface as an
      // unhandled rejection out of a timer callback — record the lost
      // connection instead.
      const current = this.connections.get(name)
      if (current) this.markIfTransportLost(name, current)
    } finally {
      // Re-read: the server may have been disconnected while we were awaiting.
      const current = this.connections.get(name)
      if (current) {
        current.toolsRefreshInFlight = false
        if (current.toolsRefreshQueued) {
          current.toolsRefreshQueued = false
          this.scheduleToolsRefresh(name)
        }
      }
    }
  }

  /** Drop any pending refresh state for a connection being torn down. */
  private cancelToolsRefresh(connection: ActiveConnection): void {
    if (connection.toolsRefreshTimer) clearTimeout(connection.toolsRefreshTimer)
    connection.toolsRefreshTimer = undefined
    connection.toolsRefreshQueued = false
    connection.toolsRefreshInFlight = false
  }

  /** Reconnect with exponential backoff (1s→2s→4s→…max 60s, 10 attempts). */
  async reconnect(name: string): Promise<void> {
    const connection = this.connections.get(name)
    if (!connection) throw new Error(t('errors.mcp_no_connection', { name }))

    const config = connection.config
    let delay = 1000
    const maxDelay = 60000
    const maxAttempts = 10

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.closing || this.tornDown.has(name)) return
      try {
        try {
          await connection.transport.close()
        } catch {
          /* ok */
        }
        // A pending refresh timer would outlive this connection and re-fire
        // against the replacement registered under the same name.
        this.cancelToolsRefresh(connection)
        this.connections.delete(name)

        await this.connect(config)
        // The startup path registers tools right after a successful `connect()`;
        // a server that only came up on a retry never goes through it, so the
        // registry would answer "no such tool" for a server that is green in
        // `/mcp`. Push the list this connection just discovered. `applyToolChanges`
        // overwrites by name, so on a mid-session reconnect (tools already known)
        // this is a no-op.
        const fresh = this.connections.get(name)
        if (fresh) this.emit('tools-changed', name, fresh.tools, [])
        this.emit('reconnected', name)
        return
      } catch (err) {
        // Stop early on a definitive refusal — see `isTransientConnectError`.
        if (!isTransientConnectError(err) || attempt === maxAttempts) {
          connection.status = 'error'
          connection.error = String(err)
          this.emit('disconnected', name, err)
          throw err
        }
        await new Promise((resolve) => setTimeout(resolve, delay))
        delay = Math.min(delay * 2, maxDelay)
      }
    }
  }

  /**
   * Fire-and-forget auto-reconnect after an unexpected loss.
   *
   * The loss itself is detected synchronously inside a tool call, so the retry
   * must not be awaited there — the caller wants its error back now, and a
   * reconnect can take up to the full backoff. One attempt per server at a time;
   * a rejection is already recorded on the connection and re-emitted as
   * `disconnected`, so it is swallowed here rather than surfacing as an
   * unhandled rejection.
   */
  private scheduleAutoReconnect(name: string): void {
    if (!this.autoReconnect || this.closing || this.tornDown.has(name)) return
    if (this.reconnecting.has(name)) return
    this.reconnecting.add(name)
    void this.reconnect(name)
      .catch(() => {
        /* reconnect() records the error and emits 'disconnected' */
      })
      .finally(() => this.reconnecting.delete(name))
  }

  /** Reset the singleton (useful for testing). */
  static resetInstance(): void {
    McpClient.instance = null
  }

  /**
   * Run the OAuth flow again and connect with the fresh token.
   *
   * `/mcp connect <name>` on a server that is already connected *is* this
   * request: the only reason to ask again is that the current credentials no
   * longer do (a tool call came back "insufficient scope"). Reusing the stored
   * token — or letting `connect()` early-return on the live connection — would
   * send the same refused token a second time.
   */
  async reauthenticate(config: McpServerConfig): Promise<void> {
    this.oauthClient.forget(config.name)
    const existing = this.connections.get(config.name)
    if (existing) {
      this.cancelToolsRefresh(existing)
      try {
        await existing.transport.close()
      } catch {
        /* best effort */
      }
      this.connections.delete(config.name)
    }
    await this.connect(config)
  }

  async connect(config: McpServerConfig): Promise<void> {
    // An explicit attempt — startup, `/mcp connect`, a plugin load — is what
    // makes a previously torn-down name eligible again. The reconnect loop's
    // own checks happen per attempt, before this call, so clearing here does
    // not undo a teardown that lands mid-backoff.
    this.tornDown.delete(config.name)

    // Skip if already connected
    const existing = this.connections.get(config.name)
    if (existing?.status === 'connected') return

    // 名字正在握手中：合并到那一次，别另起一条传输。
    const inflight = this.connecting.get(config.name)
    if (inflight) return inflight

    const attempt = this.connectOnce(config)
    this.connecting.set(config.name, attempt)
    try {
      await attempt
    } catch (err) {
      // A handshake that never finished is not a verdict. The server that timed
      // out at 15 s is often ready a few seconds later (a cold `npx` download, a
      // Python server still importing), and a refused socket means "not up yet"
      // just as often as "gone". Mid-session losses already come back unaided;
      // a startup failure used to latch 'error' for the rest of the session, so
      // the tools never appeared at all. A definitive refusal (4xx auth) is not
      // retried — see `isTransientConnectError`.
      if (isTransientConnectError(err) && this.autoReconnect && !this.closing) {
        this.scheduleAutoReconnect(config.name)
      }
      throw err
    } finally {
      // 无论成败都要放开这个名字：失败后用户重连，得能真的重连。
      this.connecting.delete(config.name)
    }
  }

  /**
   * Whether a server that just failed to connect is being retried in the
   * background. The startup reporter uses this to say so: a bare "failed" line
   * is a verdict the client is about to contradict.
   */
  isRetrying(name: string): boolean {
    return this.reconnecting.has(name)
  }

  private async connectOnce(config: McpServerConfig): Promise<void> {
    // A package that is already in the npx cache can be started as
    // `node <bin>`; that removes registry resolution from the handshake. A
    // miss keeps the original launch and asks for a background warm-up.
    const plan = planServerLaunch(config)
    const launch = { name: config.name, command: plan.command, args: plan.args }
    const transport: StdioTransport | HttpTransport = config.url
      ? new HttpTransport(undefined, config.request_timeout_ms)
      : new StdioTransport(config.request_timeout_ms)
    const protocol = new McpProtocol(transport)

    const connection: ActiveConnection = {
      config,
      transport,
      protocol,
      status: 'connecting',
      tools: [],
    }

    this.connections.set(config.name, connection)

    try {
      // Resolve credentials before the transport starts: the handshake itself
      // is what an unauthenticated request gets rejected on.
      const env = await this.envWithAuth(config)

      await this.withConnectTimeout(launch, async () => {
        // Start the transport (transport-specific), then perform the handshake.
        if (transport instanceof HttpTransport) {
          await transport.start(config.url ?? '', config.headers, env)
        } else {
          await transport.start(launch.command ?? '', launch.args ?? [], env, config.envPassthrough)
        }
        const initResult: InitializeResult = await protocol.initialize()

        connection.serverInfo = initResult.serverInfo
        connection.instructions = initResult.instructions

        // Wire tools-changed notification (coalesced — see scheduleToolsRefresh)
        protocol.on('tools-changed', () => {
          this.scheduleToolsRefresh(config.name)
        })

        // Discover tools
        if (initResult.capabilities.tools) {
          connection.tools = await protocol.listTools()
        }

        // `connected` is a claim about the server *and* its tool list. Setting
        // it right after the handshake made `connect()` (and `reconnect()`)
        // early-return while `tools/list` was still in flight, so a concurrent
        // caller registered zero tools and nothing re-emitted when the list
        // landed. The `connecting` promise covers this window instead.
        connection.status = 'connected'
        // A `tools/list_changed` that arrived while the first list was loading
        // was queued by scheduleToolsRefresh; drain it now against the live
        // connection (CC 2.1.347-019).
        if (connection.toolsRefreshQueued) {
          connection.toolsRefreshQueued = false
          void this.runToolsRefresh(config.name)
        }
      })
      if (plan.resolved) {
        this.npxCacheReporter?.({
          name: config.name,
          spec: `${plan.resolved.packageName}@${plan.resolved.version}`,
          kind: 'used',
          version: plan.resolved.version,
        })
      }
    } catch (err) {
      connection.status = 'error'
      this.rememberRequiredScopes(config.name, err, config)
      connection.error = describeMcpError(err, config.name)
      // The npx child was killed with the transport; resolving the package in
      // the background is what makes the *next* start skip npx entirely.
      if (plan.warmSpec) this.warmNpxPackage(config.name, plan.warmSpec)
      try {
        await transport.close()
      } catch {
        // Best-effort cleanup on a failed connect
      }
      throw err
    }
  }

  /**
   * Race the connect handshake against a timeout so a hung server fails fast.
   *
   * The budget counts *awake* time (`createAwakeTimer`), not wall time: a laptop
   * that sleeps mid-handshake would otherwise fire the whole budget the instant
   * the lid opens, latch the connection as `error`, and — because a failed
   * server registers no tools — never give `markIfTransportLost` a chance to
   * reconnect. The server is fine; only the clock moved.
   */
  private warmNpxPackage(name: string, spec: string): void {
    if (this.warmingNpx.has(spec)) return
    this.warmingNpx.add(spec)
    void warmNpxCache(spec)
      .then((ok) => {
        if (ok) this.npxCacheReporter?.({ name, spec, kind: 'warmed' })
      })
      .finally(() => this.warmingNpx.delete(spec))
  }

  private async withConnectTimeout<T>(
    launch: { name: string; command?: string; args?: string[] },
    fn: () => Promise<T>,
  ): Promise<T> {
    const timeoutMs = connectTimeoutMs(launch.command)
    // Held in an object, not a `let`: the timer is armed inside the Promise
    // executor, and assignments made there are invisible to control-flow
    // narrowing — TS keeps the variable typed `null` and the cleanup call below
    // is a type error rather than code.
    const timer: { cancel?: () => void; notice?: ReturnType<typeof setTimeout> } = {}
    // Swallow a late rejection: if the timeout wins, transport.close() in the
    // caller's catch makes fn()'s pending request reject after we've moved on.
    const work = fn()
    work.catch(() => {})
    // Say what is being waited on while the budget is still running. The delay
    // scales down with the budget, so a test-sized timeout still gets a notice
    // and a 45 s npx budget is not narrowed by the progress line itself.
    const startedAt = Date.now()
    const noticeDelay = Math.min(SLOW_CONNECT_NOTICE_MS, Math.max(1, Math.floor(timeoutMs / 3)))
    timer.notice = setTimeout(() => {
      this.slowConnectReporter?.({
        name: launch.name,
        command: launch.command,
        args: launch.args ?? [],
        elapsedMs: Date.now() - startedAt,
        timeoutMs,
      })
    }, noticeDelay)
    timer.notice.unref?.()
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer.cancel = createAwakeTimer(timeoutMs, () =>
            reject(
              new Error(
                describeConnectTimeout(launch.name, timeoutMs, launch.command, launch.args ?? []),
              ),
            ),
          )
        }),
      ])
    } finally {
      timer.cancel?.()
      if (timer.notice) clearTimeout(timer.notice)
    }
  }

  /**
   * Wait for a server that is still mid-handshake to settle.
   *
   * Startup connects servers without blocking, so a caller that fires alongside
   * it — a hook, SessionStart work — can arrive while a server is *becoming*
   * connected. Asked for a tool then, `callTool` answers "not connected", which
   * is a statement about this moment rather than about the server.
   *
   * Bounded by the same timeout the handshake itself is, so a server that never
   * settles fails the waiting caller instead of hanging it.
   *
   * @returns `false` only when the deadline passed with the server still
   * connecting. A server this client knows nothing about is `true`: there is
   * nothing to wait for, and `callTool` will say so.
   */
  async waitUntilReady(
    name: string,
    timeoutMs: number = connectTimeoutMs(),
    signal?: AbortSignal,
  ): Promise<boolean> {
    // Awake time, same as the handshake budget it mirrors: a sleep mid-wait must
    // not spend the deadline the server never got to use.
    const deadline = performance.now() + timeoutMs
    for (;;) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      const conn = this.connections.get(name)
      if (!conn || conn.status !== 'connecting') return true
      if (performance.now() >= deadline) return false
      await new Promise((resolve) => setTimeout(resolve, CONNECT_POLL_MS))
    }
  }

  /**
   * Disconnect an MCP server and return the names of its registered tools
   * so the caller can unregister them from the central tool registry.
   */
  disconnect(name: string): string[] {
    // Marked before the lookup: a server between reconnect attempts has no
    // entry in `connections`, and that is exactly the state in which an
    // unmarked teardown gets undone by the sleeping loop.
    this.tornDown.add(name)
    const conn = this.connections.get(name)
    if (!conn) return []

    this.cancelToolsRefresh(conn)
    try {
      // disconnect() is synchronous and returns the removed names, so this close
      // is best-effort and must not be awaited.
      void conn.transport.close()
    } catch {
      /* best effort */
    }
    const toolNames = conn.tools.map((t) => t.name)
    this.connections.delete(name)
    return toolNames
  }

  async closeAll(): Promise<void> {
    // Nothing we tear down here should be resurrected by an auto-reconnect that
    // is mid-backoff — that reconnect holds the old config and would spawn a
    // fresh subprocess after the client is gone.
    this.closing = true
    const names = Array.from(this.connections.keys())
    for (const name of names) {
      const conn = this.connections.get(name)
      if (conn) this.cancelToolsRefresh(conn)
      try {
        await conn?.transport.close()
      } catch {
        /* best effort */
      }
      this.connections.delete(name)
    }
    McpClient.instance = null
  }

  /**
   * Last-resort teardown for the `exit` event, where awaiting is impossible.
   *
   * `closeAll()` gives each server the stdin-EOF grace period; this one kills
   * the process trees immediately. Without it, a server that ignores EOF
   * survives the CLI — and the process group is not ours to rely on, since MCP
   * children are deliberately not spawned detached.
   */
  closeAllSync(): void {
    this.closing = true
    for (const [name, conn] of this.connections) {
      try {
        const transport = conn.transport as { closeSync?: () => void }
        transport.closeSync?.()
      } catch {
        /* best effort */
      }
      this.connections.delete(name)
    }
    McpClient.instance = null
  }

  /** No-op when no client was ever created — the exit path must not create one. */
  static shutdownSync(): void {
    McpClient.instance?.closeAllSync()
  }

  getConnection(name: string): ConnectionInfo | undefined {
    const conn = this.connections.get(name)
    if (!conn) return undefined

    return {
      config: {
        name: conn.config.name,
        command: conn.config.command,
        args: conn.config.args,
        url: conn.config.url,
      },
      status: conn.status,
      tools: conn.tools,
      error: conn.error,
      serverInfo: conn.serverInfo,
      instructions: conn.instructions,
    }
  }

  listConnections(): ConnectionInfo[] {
    return Array.from(this.connections.values()).map((conn) => ({
      config: {
        name: conn.config.name,
        command: conn.config.command,
        args: conn.config.args,
        url: conn.config.url,
      },
      status: conn.status,
      tools: conn.tools,
      error: conn.error,
      serverInfo: conn.serverInfo,
      instructions: conn.instructions,
    }))
  }

  getTools(name: string): ToolDefinition[] {
    return this.connections.get(name)?.tools || []
  }

  /** List all currently connected MCP server names. */
  getConnectedServers(): string[] {
    const names: string[] = []
    for (const [name, conn] of this.connections) {
      if (conn.status === 'connected') names.push(name)
    }
    return names
  }

  async callTool(
    serverName: string,
    toolName: string,
    params?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ToolCallResult> {
    const conn = this.connections.get(serverName)
    if (!conn || conn.status !== 'connected') {
      return {
        content: [{ type: 'text', text: t('errors.mcp_not_connected', { server: serverName }) }],
        isError: true,
      }
    }

    try {
      return await conn.protocol.callTool(toolName, params, signal)
    } catch (err) {
      this.markIfTransportLost(serverName, conn)
      // A scope refusal is actionable and nothing else is: the user has to go
      // through the OAuth flow again, and only the server can say so.
      if (err instanceof McpHttpError && err.needsAuth) {
        this.rememberRequiredScopes(serverName, err, conn.config)
        return {
          content: [{ type: 'text', text: t('errors.mcp_auth_required', { server: serverName }) }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text', text: t('errors.mcp_tool_error', { error: String(err) }) }],
        isError: true,
      }
    }
  }

  /**
   * Downgrade a connection whose transport has gone away.
   *
   * A tool call can fail because the *tool* failed or because the server did, and
   * only the transport can tell those apart: a closed transport answers nothing
   * from now on. Without this the connection stays 'connected' and `/mcp` keeps
   * showing green for a server that is gone.
   */
  private markIfTransportLost(name: string, connection: ActiveConnection): void {
    if (connection.transport.isConnected()) return
    if (connection.status === 'error') return

    connection.status = 'error'
    connection.error = 'Connection lost — the transport is no longer connected'
    this.emit('disconnected', name, connection.error)
    // The server is gone through no intent of ours — bring it back unaided.
    this.scheduleAutoReconnect(name)
  }
}
