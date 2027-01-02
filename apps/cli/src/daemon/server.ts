// apps/cli/src/daemon/server.ts
import type { Server, ServerWebSocket } from 'bun'
import type { DaemonDatabase } from './database'
import type { SessionManager } from './session-manager'
import type { AgentManager } from './agent-manager'
import type { DaemonGoal, AgentKind } from './types'
import type { GoalManager } from './goal-manager'
import type { ScheduleManager } from './schedule-manager'
import { authMiddleware, rotateToken } from './auth'
import { RateLimiter } from './rate-limiter'
import { corsMiddleware, originMiddleware, addCorsHeaders } from './cors'
import { isCwdAllowed } from './workspace-guard'
import { getWorkspaceTrust } from '../core/workspace-trust'
import { PACKAGE_VERSION } from '../shared/package-info'
import { WorkerPool } from './worker-pool'
import { logger } from './logger'
import type { SessionWorker } from './session-worker'
import type { ClientMessage } from './attach-protocol'
import { QueryEngine } from '../core/engine'
import { ContextManager } from '../core/context'
import { loadConfig, loadUserCredentialMaskingConfig } from '../config/loader'
import { setSessionStorageBackend } from '../core/session-sqlite'
import { bootstrapProviders } from '../providers/bootstrap'
import { createVajraRuntime, type VajraRuntime } from '../core/vajra-runtime'
import { PermissionSystem } from '../core/permission'
import type { ProviderRegistry } from '../providers/registry'
import type { ToolDefinition, PermissionMode, PermissionRestrictions } from '../shared/types'
import { createFeishuAdapter } from './feishu/adapter.js'
import type { FeishuConfig } from './feishu/types.js'
import { createTelegramAdapter } from './telegram/adapter.js'
import { createTelegramApi } from './telegram/api.js'
import type { TelegramConfig } from './telegram/types.js'
import { createWecomAdapter } from './wecom/adapter.js'
import { createWecomApi } from './wecom/api.js'
import type { WecomConfig } from './wecom/types.js'
import { createDingtalkAdapter } from './dingtalk/adapter.js'
import { createDingtalkApi } from './dingtalk/api.js'
import type { DingtalkConfig } from './dingtalk/types.js'
import { createSlackAdapter } from './slack/adapter.js'
import { createSlackApi } from './slack/api.js'
import type { SlackConfig } from './slack/types.js'
import { createChannelRegistry, routeChannelRequest } from './channel-outbound.js'
import {
  createChannelApprovalBroker,
  DEFAULT_CHANNEL_APPROVAL_TIMEOUT_MS,
} from './channel-approval'
import type { ApprovalChoice, ApprovalRequest } from '../core/approval-prompt'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import { broadcastHeartbeat, startHeartbeat } from './heartbeat'
import { wireDaemonEngine, attachDaemonSessionLog, daemonSkillsFor } from './engine-capabilities'
import { createDaemonEngine } from './session-engine'
import { attachListUsage, LIST_USAGE_DISK_BUDGET_BYTES, sessionUsage } from './session-usage'
import { sessionAudit } from './session-audit'
import { isCrsiWriteCommand, runCrsiHeadless } from '../ui/crsi-headless'
import { resumeDaemonWakeups, wakeupHandlerFor, type WakeupTarget } from './wakeup-resume'
import {
  cancelAllSessionTimers,
  registerWakeupHandler,
  unregisterWakeupHandler,
} from '../tools/scheduling/schedule-wakeup'
import { withTimeout, SESSION_END_HOOK_TIMEOUT_MS } from '../core/session-exit'
import { startCronPoller } from '../core/cron-poller'
import type { CronJob } from '../tools/scheduling/cron'

interface ServerConfig {
  db: DaemonDatabase
  sm: SessionManager
  pool: WorkerPool
  token: string
  tokenPath: string
  port: number
  hostname: string
  agentManager: AgentManager
  goalManager: GoalManager
  scheduleManager: ScheduleManager
  rateLimiter: RateLimiter
  feishu?: { config: FeishuConfig; cwd: string; provider: string; model: string }
  telegram?: { config: TelegramConfig; cwd: string; provider: string; model: string }
  wecom?: { config: WecomConfig; cwd: string; provider: string; model: string }
  dingtalk?: { config: DingtalkConfig; cwd: string; provider: string; model: string }
  slack?: { config: SlackConfig; cwd: string; provider: string; model: string }
  /**
   * Re-arm wakeups persisted by the previous daemon process (see
   * `wakeup-resume.ts`). Opt-in: creating a server in a test must not read — or
   * discard — the developer's real `~/.mipham/wakeups`.
   */
  resumeWakeupsOnBoot?: boolean
  /**
   * Shared byte budget for the `?usage=1` disk scan on the list endpoint.
   * Defaults to `LIST_USAGE_DISK_BUDGET_BYTES` (8 MiB); a test passes 0 to pin
   * the "budget spent" row without writing an 8 MiB fixture.
   */
  listUsageDiskBudgetBytes?: number
}

interface WsData {
  sessionId: string
}

/**
 * Values `MIPHAM_DAEMON_PERMISSION` accepts. The **default stays `'default'`**;
 * every widening is an explicit operator choice.
 *
 * Also the whitelist an attached client's `set_mode` is measured against: a mode the
 * daemon does not understand must not be applied (fail-closed) — the client's footer
 * is a *display* of this gate, never its input. Keeping both uses on one set means a
 * mode the daemon declines via env is declined via `set_mode` too; a second hand-kept
 * list would let the two drift (`test/integrity/permission-status-parity.test.ts` P7
 * pins this set against `ALL_MODES`).
 *
 * `'auto'` is accepted, and today it means **every tool call is refused**: the
 * mode's static baseline answers `'ask'` for all of them, and the daemon has no
 * classifier to rule on the `'ask'` (the classifier is wired in the CLI's
 * `index.tsx`, not here). Refusing with the mode named is the honest reading —
 * `auto` means "there is no human to ask, let a classifier decide", and with no
 * classifier there is nothing to decide with. The alternative (leaving it out of
 * this set) would silently fall back to `'default'`, which is *more* permissive
 * than what was asked for; a silent widening is the worse of the two ways to be
 * wrong. This entry becomes useful the day the daemon builds a classifier.
 */
export const DAEMON_PERMISSION_MODES: ReadonlySet<PermissionMode> = new Set<PermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'bypassPermissions',
])

/**
 * Resolve the daemon's permission mode from env, defaulting to least-privilege
 * 'default'. Headless daemon sessions have no terminal prompt; when at least one
 * outbound channel is configured, `ask`-level calls become approval cards via
 * `channel-approval.ts`; otherwise they remain blocked rather than auto-approved.
 */
function resolveDaemonPermission(): PermissionMode {
  const fromEnv = process.env.MIPHAM_DAEMON_PERMISSION
  return fromEnv && DAEMON_PERMISSION_MODES.has(fromEnv as PermissionMode)
    ? (fromEnv as PermissionMode)
    : 'default'
}

/**
 * Build the daemon's PermissionSystem, honoring org-level restrictions
 * (permissionRestrictions) and user-defined allow/deny rules. setRestrictions
 * re-clamps the env-derived mode, so a `MIPHAM_DAEMON_PERMISSION=bypassPermissions`
 * is downgraded when the config forbids it — mirroring the CLI's fail-closed behavior.
 */
export function buildDaemonPermission(
  restrictions?: PermissionRestrictions,
  rules?: { allow?: string[]; deny?: string[] },
  tools?: Iterable<string>,
): PermissionSystem {
  const permission = new PermissionSystem(resolveDaemonPermission())
  if (restrictions) permission.setRestrictions(restrictions)
  // Before the rules, like the CLI entry: the verdict is stamped at compile time.
  // Without it a `permissionRules` typo in `config.yml` stays a silent dead rule in
  // the daemon — the same failure, one wiring site over.
  if (tools) permission.setKnownTools(tools)
  if (rules) {
    for (const rule of rules.allow ?? []) permission.allow(rule)
    for (const rule of rules.deny ?? []) permission.deny(rule)
  }
  for (const msg of permission.getInvalidRules()) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }
  // Sibling channel for malformed restrictions (P1) — same as the CLI entry.
  for (const msg of permission.getInvalidRestrictions()) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }
  return permission
}

const DAEMON_DEFAULT_CONTEXT_WINDOW = 200_000

/**
 * Resolve the effective context window (in tokens) for the daemon session's
 * model. Mirrors the CLI's model-aware context sizing so a 1M-context model
 * isn't silently hard-capped at 200K; falls back when the model isn't in the
 * registry.
 */
export function resolveContextWindow(
  registry: ProviderRegistry,
  modelId: string,
  fallback = DAEMON_DEFAULT_CONTEXT_WINDOW,
): number {
  return registry.findModel(modelId)?.contextWindow ?? fallback
}

/**
 * Drop everything this process holds *for a session's live engine*.
 *
 * Two handles, both keeping the engine alive: the cache entry (context, log
 * buffer, provider fork) and the session's wakeup handler (a closure that
 * captures the engine). Call this whenever the engine goes away — an explicit
 * session close, or an idle eviction. Doing it on close only left every idle
 * session's engine in memory for the daemon's lifetime, and the stale handler
 * meant a due wakeup went to an engine nothing else could reach.
 */
export function releaseSessionEngine(
  sessionId: string,
  engines: Map<string, unknown>,
  onRelease?: (sessionId: string) => void,
): void {
  const engine = engines.get(sessionId)
  engines.delete(sessionId)
  unregisterWakeupHandler(sessionId)
  try {
    const autoMemory = (
      engine as { getAutoMemory?: () => { finalizeSession?: () => void } } | undefined
    )?.getAutoMemory?.()
    autoMemory?.finalizeSession?.()
  } catch {
    // Best-effort closeout — releasing the engine must not throw.
  }
  try {
    onRelease?.(sessionId)
  } catch {
    // A broken session scope must not block release either.
  }
}

/**
 * The pool's `onSessionClosed`: release the engine, but **keep scheduled work**.
 *
 * An idle eviction is not the end of the session — a wakeup armed for an hour
 * out must still fire. The engine's own handler captured the engine we are
 * dropping, so it is replaced by one that closes over the session id only and
 * asks the pool to rebuild the worker on demand. The DELETE route calls
 * `releaseSessionEngine` again afterwards, which removes this handler for a
 * session that is actually closed.
 */
export function makeSessionClosedHandler(
  engines: Map<string, unknown>,
  spawnWorker: (sessionId: string) => WakeupTarget | null,
  onRelease?: (sessionId: string) => void,
): (sessionId: string) => void {
  return (sessionId) => {
    releaseSessionEngine(sessionId, engines, onRelease)
    registerWakeupHandler(sessionId, wakeupHandlerFor(spawnWorker))
  }
}

export function createServer(config: ServerConfig): Server<WsData> {
  const {
    db,
    sm,
    pool,
    token,
    tokenPath,
    port,
    hostname,
    agentManager,
    goalManager,
    scheduleManager,
    rateLimiter,
    feishu,
    telegram,
    wecom,
    dingtalk,
    slack,
  } = config

  // Mutable: `POST /api/v1/auth/rotate` replaces the live token. Destructuring
  // `token` above yields a const, so the rotate route could only ever write the
  // new token to disk — the running server kept accepting the old one and
  // rejected the one it had just handed out.
  let activeToken = token

  const wsClients = new Map<string, Set<ServerWebSocket<WsData>>>()

  // Captured once: a later chdir must not move the boundary that callers'
  // session cwd values are validated against.
  const daemonRoot = process.cwd()
  const isTrustedWorkspace = (dir: string) => getWorkspaceTrust().isTrusted(dir)

  function broadcast(sessionId: string, data: unknown): void {
    const clients = wsClients.get(sessionId)
    if (!clients) return
    const msg = JSON.stringify(data)
    for (const ws of clients) {
      try {
        ws.send(msg)
      } catch {
        clients.delete(ws)
      }
    }
  }

  // ── Agent lifecycle → WebSocket broadcast ──
  agentManager.onLifecycleEvent((event) => {
    // Broadcast lifecycle events to all WebSocket clients in the agent's session
    broadcast(event.agent.sessionId, {
      type: 'agent_lifecycle',
      event: { type: event.type, agent: event.agent },
    })
  })

  // ── Lazy engine & worker initialization ──────────────────────────────
  // Shared across all sessions — lazily initialized on first prompt.
  const engineCache = new Map<string, QueryEngine>()
  // 统一出站注册表与审批 broker 先声明：引擎装配（`wireDaemonEngine`）与各渠道
  // 适配器都引用同一份实例，渠道在下方注册后即可用。
  const channelRegistry = createChannelRegistry()
  const approvalBroker = createChannelApprovalBroker({ registry: channelRegistry })
  // WebSocket-attached clients (desktop / attach UI) can answer approval
  // requests directly. Returns null when nobody is attached so the caller can
  // fall back to channels or a fail-closed deny.
  const wsApprovalPending = new Map<
    string,
    { resolve: (choice: ApprovalChoice) => void; timer: ReturnType<typeof setTimeout> }
  >()
  const requestClientApproval = (
    sessionId: string,
    request: ApprovalRequest,
  ): Promise<ApprovalChoice | null> => {
    const clients = wsClients.get(sessionId)
    if (!clients || clients.size === 0) return Promise.resolve(null)
    const requestId = `ap-${randomUUID().slice(0, 8)}`
    const frame = JSON.stringify({
      type: 'permission_request',
      sessionId,
      requestId,
      tool: request.tool,
      input: request.input,
      mode: request.mode,
      reason: request.reason,
      ...(request.rule ? { rule: request.rule } : {}),
      ...(request.cwd ? { cwd: request.cwd } : {}),
    })
    let delivered = 0
    for (const client of clients) {
      try {
        client.send(frame)
        delivered++
      } catch {
        // A dead socket should not stop the remaining clients from answering.
      }
    }
    if (delivered === 0) return Promise.resolve(null)
    return new Promise<ApprovalChoice>((resolve) => {
      const timer = setTimeout(() => {
        wsApprovalPending.delete(requestId)
        resolve('deny')
      }, DEFAULT_CHANNEL_APPROVAL_TIMEOUT_MS)
      wsApprovalPending.set(requestId, { resolve, timer })
    })
  }
  const resolveClientApproval = (requestId: string, decision: ApprovalChoice): boolean => {
    const entry = wsApprovalPending.get(requestId)
    if (!entry) return false
    wsApprovalPending.delete(requestId)
    clearTimeout(entry.timer)
    entry.resolve(decision)
    return true
  }
  // 按配置（而非注册表此刻的内容）判断：resumeWakeupsOnBoot 可能在适配器注册前
  // 就构建引擎，prompter 的实际投递仍发生在请求时刻（那时适配器已注册）。
  const hasConfiguredChannel = Boolean(feishu || telegram || wecom || dingtalk || slack)
  // daemon 的 Vajra 装配根（延迟到首个会话时建）：credentials（用户级）+ constitution +
  // 共享工具服务。每会话在子 scope 上挂 skills/llm；释放引擎时一并释放该 scope。
  let vajraRuntime: VajraRuntime | null = null
  const releaseVajraSession = (sessionId: string): void => {
    vajraRuntime?.releaseSession(sessionId)
  }
  // Idle eviction stops the worker but owns no cache entry — without this the
  // engine (with its context and log buffer) outlives every eviction.
  pool.onSessionClosed = makeSessionClosedHandler(
    engineCache,
    getOrCreateWorker,
    releaseVajraSession,
  )
  let templateRegistry: ProviderRegistry | null = null
  let sharedTools: Map<string, ToolDefinition> | null = null

  /**
   * The mode each session's client last asked for (`set_mode`), so a **rebuilt** engine
   * comes back on the user's mode instead of the env default.
   *
   * Why not just read it back off the live engine: engines are not permanent. `WorkerPool`
   * evicts an idle worker, which drops `engineCache`'s entry too, and the next prompt
   * rebuilds from `resolveDaemonPermission()` — the env value. Without this map the gate
   * silently reverts (narrower *or* wider than the footer says) and nothing announces it.
   * Stored as **requested**, not effective: `setMode` re-clamps on the way in, so the
   * rebuilt engine lands on the same value the first one did.
   */
  const sessionModes = new Map<string, PermissionMode>()

  function getOrCreateEngine(
    sessionId: string,
    cwd: string,
    provider: string,
    model: string,
  ): QueryEngine {
    const existing = engineCache.get(sessionId)
    if (existing) {
      // Ensure the active provider/model matches the session metadata
      existing.switchProvider(provider, model)
      return existing
    }

    // Lazy-init the shared provider registry. It is a **template**: provider
    // instances, defaults and the process-wide cap are shared, but each engine
    // gets its own fork (see `session-engine.ts`) because the active selection
    // is per-session state — sharing it silently moved other sessions' requests
    // to whichever model was selected last.
    if (!templateRegistry) {
      const config = loadConfig(cwd)
      templateRegistry = bootstrapProviders(config.providers, provider, model)
    }

    // Lazy-init shared Vajra runtime (credentials + constitution + tool services)
    if (!sharedTools) {
      vajraRuntime = createVajraRuntime({
        credentials: loadUserCredentialMaskingConfig(),
      })
      sharedTools = vajraRuntime.tools
    }

    // Create per-session context, restoring previous messages from DB.
    // Size it to the active model's context window (1M-capable models get 1M).
    const contextWindow = resolveContextWindow(templateRegistry, model)
    const context = new ContextManager({
      maxTokens: contextWindow,
      compactionThreshold: 0.9,
      contextWindow,
    })

    const dbMessages = db.getMessages(sessionId, 10000)
    for (const msg of dbMessages) {
      try {
        const parsed = JSON.parse(msg.content)
        context.addMessage(parsed)
      } catch {
        context.addMessage({
          role: msg.role as 'user' | 'assistant' | 'system',
          content: msg.content,
        })
      }
    }

    const daemonConfig = loadConfig(cwd)
    setSessionStorageBackend(daemonConfig.sessionStorage)
    const permission = buildDaemonPermission(
      daemonConfig.permissionRestrictions,
      daemonConfig.permissionRules,
      sharedTools.keys(),
    )
    // After `setRestrictions` (inside the builder) so this goes through the same clamp the
    // first engine did — see `sessionModes`. Absent entry ⇒ env mode, unchanged.
    const requestedMode = sessionModes.get(sessionId)
    if (requestedMode) permission.setMode(requestedMode)
    // The engine gets a fork pinned to this session's provider/model, never the
    // shared template (see `session-engine.ts` for why selection must not be
    // shared).
    const engine = createDaemonEngine({
      template: templateRegistry,
      provider,
      model,
      context,
      tools: sharedTools,
      permission,
    })
    engine.setSessionId(sessionId)
    // Same engine capabilities as the interactive CLI — see engine-capabilities.ts.
    // Must stay immediately after setSessionId and before the cache insert, so no
    // path can obtain a half-wired engine.
    wireDaemonEngine(engine, {
      cwd,
      sessionId,
      registry: engine.getRegistry(),
      skillsPaths: daemonConfig.skills?.paths,
      skillsReminder: daemonConfig.skills?.reminder,
      harnessProfiles: daemonConfig.harness?.profiles,
      completionEvidence: daemonConfig.harness?.completionEvidence,
      staleTaskReminder: daemonConfig.harness?.staleTaskReminder,
      staleTaskReminderTurns: daemonConfig.harness?.staleTaskReminderTurns,
      crsiConfig: daemonConfig.crsi,
      auxiliaryModels: daemonConfig.auxiliaryModels,
      mcpServers: daemonConfig.skills?.mcpServers,
      vajra: vajraRuntime ?? undefined,
      approvalPrompter: async (request) => {
        const clientChoice = await requestClientApproval(sessionId, request)
        if (clientChoice !== null) return clientChoice
        return hasConfiguredChannel ? approvalBroker.request(request) : 'deny'
      },
    })
    const activeGoal = goalManager.getGoals(sessionId).find((g) => g.status === 'active')
    if (activeGoal) engine.setGoal(activeGoal.description)

    // 审计日志必须在上面那次 DB 回灌**之后**挂 —— 它只记本进程窗口内发生的事，
    // 镜像历史会在引擎重建时重复追加（WorkerPool 会驱逐空闲 worker）。
    // 见 `attachDaemonSessionLog` 的三条约束。
    attachDaemonSessionLog(engine, {
      sessionId,
      cwd,
      provider,
      model,
      permissionMode: permission.getMode(),
    })
    engineCache.set(sessionId, engine)
    return engine
  }

  function getOrCreateWorker(
    sessionId: string,
    _ws?: ServerWebSocket<WsData>,
  ): SessionWorker | null {
    try {
      const session = db.getSession(sessionId)
      if (!session || session.status === 'closed') return null

      const engine = getOrCreateEngine(sessionId, session.cwd, session.provider, session.model)
      const worker = pool.createWorker(sessionId, engine, engine.getContext(), engine.getRegistry())

      // Register all connected WS clients with the worker so they
      // receive streamed output for this session.
      const clients = wsClients.get(sessionId)
      if (clients) {
        for (const client of clients) {
          worker.addClient(client)
        }
      }

      return worker
    } catch (err) {
      logger.error('error creating worker', { sessionId, error: err })
      return null
    }
  }

  /**
   * Execute one `/crsi` command against a daemon session's live engine and cwd.
   * Shared by the WS `crsi_command` frame, the REST endpoint and channel bots.
   */
  const runCrsiForSession = async (
    sessionId: string,
    args: string[],
    opts?: { allowWrite?: boolean; requireApproval?: boolean },
  ): Promise<{ ok: true; content: string } | { ok: false; error: string }> => {
    const session = db.getSession(sessionId)
    if (!session) return { ok: false, error: 'Session not found' }
    if (session.status === 'closed') return { ok: false, error: 'Session is closed' }
    try {
      if (opts?.requireApproval === true && isCrsiWriteCommand(args)) {
        const choice = await requestClientApproval(sessionId, {
          tool: '/crsi',
          input: { args },
          mode: 'default',
          reason: 'ask-rule',
          cwd: session.cwd,
        })
        if (choice !== 'allow-once' && choice !== 'allow-always') {
          return {
            ok: false,
            error: `/crsi ${args[0]} is a write command; remote approval required and none was granted`,
          }
        }
      }
      const sessionConfig = loadConfig(session.cwd)
      const engine = getOrCreateEngine(sessionId, session.cwd, session.provider, session.model)
      return await runCrsiHeadless(args, {
        engine,
        sessionId,
        cwd: session.cwd,
        providerId: session.provider,
        modelId: session.model,
        config: sessionConfig,
        skillsLoader: daemonSkillsFor(session.cwd, sessionConfig.skills?.paths),
        ...(opts?.allowWrite === true ? { allowWrite: true } : {}),
      })
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  // Scheduled prompts must not depend on someone having opened the session: the
  // scheduler fires into whatever worker exists, and workers only exist after an
  // inbound prompt or `set_mode`. Handing it the same factory the WS handlers use
  // makes a due schedule able to bring its own worker up.
  scheduleManager.setWorkerSpawner((sessionId) => getOrCreateWorker(sessionId))
  // 定时触发的 `/crsi` 命令走 headless 运行器（slash 命令不会被 worker 的
  // processPrompt 解释）；cron 预设由用户显式设置 env 开启，允许写型子命令。
  scheduleManager.setCrsiCommandRunner((sessionId, args) =>
    runCrsiForSession(sessionId, args, { allowWrite: true }),
  )

  // P0-5：daemon cron 预设 —— 设置 MIPHAM_CRSI_CYCLE_CRON（如 `0 3 * * *`）后，
  // 为所有未关闭会话幂等安装 `/crsi cycle` 定时任务；未设置 = 不装（默认关闭）。
  const crsiCycleCron = process.env.MIPHAM_CRSI_CYCLE_CRON?.trim() || ''
  if (crsiCycleCron) {
    try {
      const openIds = sm
        .listSessions()
        .filter((s) => s.status !== 'closed')
        .map((s) => s.id)
      const created = scheduleManager.ensureCrsiCycleSchedules(openIds, crsiCycleCron)
      if (created > 0) {
        logger.info('installed CRSI cycle cron preset', { created, cron: crsiCycleCron })
      }
    } catch (err) {
      logger.error('failed to install CRSI cycle cron preset', { error: err })
    }
  }

  // Durable CronCreate jobs are owned per session (`job.sessionId`). Route them
  // to that session's worker (spawning it if needed); jobs with no session id
  // (created by an interactive CLI) are left for their CLI poller.
  const routeDaemonCron = (prompt: string, job: CronJob): boolean => {
    if (!job.sessionId) return false
    const session = db.getSession(job.sessionId)
    if (!session || session.status === 'closed') return false
    const worker = pool.getWorker(job.sessionId) ?? getOrCreateWorker(job.sessionId)
    if (!worker) return false
    worker.requestCron(prompt)
    return true
  }

  // Timers died with the previous process; the entries did not. Re-arm them for
  // this one — a session that never gets touched again would otherwise leave the
  // model believing an iteration is coming. Off unless the daemon entry asks for
  // it: a test server must not touch the real wakeup store.
  if (config.resumeWakeupsOnBoot) {
    // Daemon scans every cwd (null = unscoped); routing is by job.sessionId.
    startCronPoller(routeDaemonCron, 60_000, null)
    try {
      const resumed = resumeDaemonWakeups({
        sessionExists: (sessionId) => {
          const session = db.getSession(sessionId)
          return session != null && session.status !== 'closed'
        },
        spawnWorker: getOrCreateWorker,
      })
      if (resumed.rearmed + resumed.missed > 0) {
        logger.info('resumed scheduled wakeups', { ...resumed })
      }
    } catch (err) {
      // Boot must not be taken down by one unreadable wakeup file.
      logger.error('error resuming scheduled wakeups', { error: err })
    }
  }

  // ── Feishu remote-control adapter（独立签名验证，复用同一 worker 池）──
  const feishuAdapter = feishu
    ? createFeishuAdapter(feishu.config, {
        sm,
        getOrCreateWorker,
        rateLimiter,
        cwd: feishu.cwd,
        provider: feishu.provider,
        model: feishu.model,
        runCrsiCommand: runCrsiForSession,
        handleApprovalCommand: approvalBroker.handleCommand,
      })
    : undefined

  // ── Telegram remote-control adapter（长轮询，无需 webhook 路由）──
  const telegramAdapter = telegram
    ? createTelegramAdapter(telegram.config, createTelegramApi(telegram.config), {
        sm,
        getOrCreateWorker,
        rateLimiter,
        cwd: telegram.cwd,
        provider: telegram.provider,
        model: telegram.model,
        runCrsiCommand: runCrsiForSession,
        handleApprovalCommand: approvalBroker.handleCommand,
      })
    : undefined
  const channelStops: Array<() => void> = []
  const telegramStop = telegramAdapter?.start()
  if (telegramStop) channelStops.push(telegramStop)

  // ── 企业微信 remote-control adapter（长连接，无需 webhook 路由）──
  const wecomAdapter = wecom
    ? createWecomAdapter(wecom.config, createWecomApi(wecom.config), {
        sm,
        getOrCreateWorker,
        rateLimiter,
        cwd: wecom.cwd,
        provider: wecom.provider,
        model: wecom.model,
        runCrsiCommand: runCrsiForSession,
        handleApprovalCommand: approvalBroker.handleCommand,
      })
    : undefined
  const wecomStop = wecomAdapter?.start()
  if (wecomStop) channelStops.push(wecomStop)

  // ── 钉钉 remote-control adapter（Stream 长连接，无需 webhook 路由）──
  const dingtalkAdapter = dingtalk
    ? createDingtalkAdapter(dingtalk.config, createDingtalkApi(dingtalk.config), {
        sm,
        getOrCreateWorker,
        rateLimiter,
        cwd: dingtalk.cwd,
        provider: dingtalk.provider,
        model: dingtalk.model,
        runCrsiCommand: runCrsiForSession,
        handleApprovalCommand: approvalBroker.handleCommand,
      })
    : undefined
  const dingtalkStop = dingtalkAdapter?.start()
  if (dingtalkStop) channelStops.push(dingtalkStop)

  // ── Slack remote-control adapter（Socket Mode 长连接）──
  const slackAdapter = slack
    ? createSlackAdapter(slack.config, createSlackApi(slack.config), {
        sm,
        getOrCreateWorker,
        rateLimiter,
        cwd: slack.cwd,
        provider: slack.provider,
        model: slack.model,
        runCrsiCommand: runCrsiForSession,
        handleApprovalCommand: approvalBroker.handleCommand,
      })
    : undefined
  const slackStop = slackAdapter?.start()
  if (slackStop) channelStops.push(slackStop)

  // ── 统一出站消息注册表：所有已配置渠道经同一入口主动发送 ──
  for (const adapter of [
    feishuAdapter,
    telegramAdapter,
    wecomAdapter,
    dingtalkAdapter,
    slackAdapter,
  ]) {
    if (adapter) channelRegistry.register(adapter)
  }

  // ── 心跳式通知：定时扫 pending（goal/schedule），只通知、不自主行动 ──
  const heartbeatSource = {
    listGoals: () => sm.listSessions().flatMap((s) => goalManager.getGoals(s.id)),
    listSchedules: () => sm.listSessions().flatMap((s) => scheduleManager.getSchedules(s.id)),
  }
  let stopHeartbeat: (() => void) | null = null
  if (channelRegistry.list().length > 0) {
    stopHeartbeat = startHeartbeat({
      source: heartbeatSource,
      push: (message) => {
        // 统一出站入口覆盖全部已配置渠道；单渠道失败由 broadcastHeartbeat 隔离。
        void broadcastHeartbeat(channelRegistry, message).catch(() => {
          /* 推送失败静默，不打断心跳 */
        })
      },
    })
  }

  const server = Bun.serve<WsData>({
    port,
    hostname,
    // The fetch handler below has no top-level try/catch, so anything it throws
    // reaches Bun — and `development` is true unless NODE_ENV=production, which
    // for a daemon bound to MIPHAM_BIND=0.0.0.0 means an unauthenticated peer
    // gets Bun's development error overlay. Measured on bun 1.3.14: with the
    // flag off the body is a 67,154-byte HTML application; with it on, 21 bytes
    // of plain text.
    //
    // Not established, and so not claimed: that the overlay hands back the
    // source. Re-requesting the failing URL with the overlay's own Accept
    // header, guessing the on-disk path, and /bun:info all failed to return the
    // thrown text in a local probe (every unmatched path returned the same
    // shell). What is certain is the shape: a developer debugging UI, shipped
    // with its own JS, served to whoever sent the request.
    //
    // Set explicitly rather than relying on NODE_ENV — how an exposed daemon
    // answers an error must not depend on the user's environment.
    development: false,
    async fetch(req, server) {
      // ── CORS preflight ──────────────────────────────
      const corsResponse = corsMiddleware(req)
      if (corsResponse) return corsResponse

      const url = new URL(req.url)
      const path = url.pathname
      const method = req.method
      logger.info('request', { method, path })

      // ── Rate limiting (skip health endpoint) ──────────
      // Ahead of every route below, the Feishu callback included: a signed
      // caller is an authenticated caller, not an unmetered one. This block
      // used to sit *after* the callback's early return, which left that one
      // path uncounted (F3-1) — the signature gates whether a request is
      // processed, never how many arrive.
      if (path !== '/api/v1/health') {
        const ip = server.requestIP(req)?.address || 'unknown'
        const rl = rateLimiter.check(ip)
        if (!rl.allowed) {
          return addCorsHeaders(
            Response.json({ ok: false, error: 'Rate limit exceeded' }, { status: 429 }),
            req,
          )
        }
      }

      // ── Feishu event callback（独立签名验证，不经过 daemon Bearer 鉴权）──
      // Deliberately above the origin gate and below the rate limiter. Its gate
      // is the lark signature — parseFeishuEnv is fail-closed on encryptKey,
      // precisely because the SDK's signature check returns true when that key
      // is empty — and its caller is a server, not a browser page. So the two
      // middlewares split: metering applies (above), Origin does not.
      // Keep this branch below the rate-limit block; hoisting it back up
      // re-opens F3-1.
      if (feishuAdapter && method === 'POST' && path === '/feishu/event') {
        return await feishuAdapter.handleEvent(req)
      }

      // ── Origin gate ─────────────────────────────────
      // Runs before the WebSocket upgrade below, which is what makes the
      // upgrade path covered by it: browsers attach Origin to a WS handshake
      // but never block the connection themselves.
      const originError = originMiddleware(req)
      if (originError) return originError

      // ── Auth check ──────────────────────────────────
      const authError = authMiddleware(req, activeToken, server.requestIP(req)?.address)
      if (authError) return addCorsHeaders(authError, req)

      // Helper: create JSON response with CORS headers for external origins
      const json = (data: unknown, init?: ResponseInit) =>
        addCorsHeaders(Response.json(data, init), req)

      // WebSocket upgrade
      const streamMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)\/stream$/)
      if (streamMatch && server.upgrade(req, { data: { sessionId: streamMatch[1]! } })) {
        return // upgraded
      }

      // Parse body helper
      async function jsonBody(): Promise<Record<string, unknown>> {
        try {
          return await req.json()
        } catch {
          return {}
        }
      }

      // ── Channels: unified outbound messaging ────────
      if (path === '/api/v1/channels' || path.startsWith('/api/v1/channels/')) {
        const body = method === 'POST' ? await jsonBody() : {}
        const routed = await routeChannelRequest(channelRegistry, method, path, body)
        if (routed) return json(routed.body, { status: routed.status })
        return json({ ok: false, error: 'Not found' }, { status: 404 })
      }

      // ── Health ──────────────────────────────────────
      if (method === 'GET' && path === '/api/v1/health') {
        const stats = db.getStats()
        return json({
          ok: true,
          pid: process.pid,
          port,
          uptime: process.uptime(),
          activeSessions: stats.activeSessions,
          totalSessions: stats.totalSessions,
          activeAgents: stats.activeAgents,
          version: PACKAGE_VERSION,
        })
      }

      // ── Stats ───────────────────────────────────────
      if (method === 'GET' && path === '/api/v1/stats') {
        const stats = db.getStats()
        return json({ ok: true, data: stats })
      }

      // ── Client bootstrap config (no secrets) ────────
      if (method === 'GET' && path === '/api/v1/config') {
        const cfg = loadConfig(daemonRoot)
        return json({
          ok: true,
          data: {
            defaultProvider: cfg.defaultProvider,
            defaultModel: cfg.defaultModel,
            providers: (cfg.providers ?? []).map((p) => ({
              id: p.id,
              name: p.name,
              models: (p.models ?? []).map((m) => ({ id: m.id, name: m.name })),
            })),
          },
        })
      }

      // ── Trusted workspaces ──────────────────────────
      if (method === 'GET' && path === '/api/v1/workspaces') {
        return json({ ok: true, data: { directories: getWorkspaceTrust().listTrusted() } })
      }

      if (method === 'POST' && path === '/api/v1/workspaces') {
        const body = await jsonBody()
        const raw = body.path
        if (typeof raw !== 'string' || !raw.trim()) {
          return json({ ok: false, error: '"path" field is required' }, { status: 400 })
        }
        const resolved = resolvePath(raw)
        if (resolved === resolvePath('/')) {
          return json(
            { ok: false, error: 'Refusing to trust the filesystem root' },
            { status: 400 },
          )
        }
        try {
          if (!statSync(resolved).isDirectory()) {
            return json({ ok: false, error: 'Path is not a directory' }, { status: 400 })
          }
        } catch {
          return json({ ok: false, error: 'Directory does not exist' }, { status: 404 })
        }
        const trust = getWorkspaceTrust()
        if (!trust.trust(resolved)) {
          return json({ ok: false, error: 'Failed to persist trusted workspace' }, { status: 500 })
        }
        return json({ ok: true, data: { directories: trust.listTrusted() } }, { status: 201 })
      }

      // ── Sessions CRUD ───────────────────────────────
      if (method === 'POST' && path === '/api/v1/sessions') {
        const body = await jsonBody()
        // The session cwd is the read containment boundary — it may only be a
        // trusted workspace or somewhere inside the daemon's own directory.
        const cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : daemonRoot
        if (!isCwdAllowed(cwd, isTrustedWorkspace, daemonRoot)) {
          return json(
            {
              ok: false,
              error: 'cwd must be a trusted workspace or inside the daemon directory',
            },
            { status: 403 },
          )
        }
        const session = sm.createSession(
          (body.name as string) || 'unnamed',
          cwd,
          (body.provider as string) || 'unknown',
          (body.model as string) || 'unknown',
        )
        if (crsiCycleCron) {
          try {
            scheduleManager.ensureCrsiCycleSchedules([session.id], crsiCycleCron)
          } catch {
            // 预设安装失败不影响会话创建
          }
        }
        return json({ ok: true, data: { session } }, { status: 201 })
      }

      if (method === 'GET' && path === '/api/v1/sessions') {
        const status = url.searchParams.get('status') || undefined
        const sessions = sm.listSessions(status)
        // `?usage=1` opts into per-session usage. Without it, no log is read at
        // all — the flag is what bounds this endpoint's cost.
        if (url.searchParams.get('usage') === '1') {
          return json({
            ok: true,
            data: {
              sessions: attachListUsage(sessions, {
                engineFor: (sessionId) => engineCache.get(sessionId),
                budgetBytes: config.listUsageDiskBudgetBytes ?? LIST_USAGE_DISK_BUDGET_BYTES,
              }),
            },
          })
        }
        return json({ ok: true, data: { sessions } })
      }

      const sessionMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)$/)
      if (sessionMatch && method === 'GET') {
        const sessionId = sessionMatch[1]!
        const session = sm.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }
        // Read-only: the engine is taken from the cache, never built here —
        // answering "how much has this session spent" must not load config and
        // tools as a side effect. Absent engine is reported as `available:
        // false` with the reason, not as zeroes.
        return json({
          ok: true,
          // With no live engine the read falls back to the on-disk usage
          // snapshots (`sessionUsage`), so an evicted session can still answer
          // "what has it spent" without this GET building one.
          data: { session, usage: sessionUsage(engineCache.get(sessionId), sessionId) },
        })
      }

      // ── Session audit ───────────────────────────────
      const auditMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)\/audit$/)
      if (auditMatch && method === 'GET') {
        const sessionId = auditMatch[1]!
        const session = sm.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }
        // Same shape as the CLI's `/audit export`. Read-only: the engine comes
        // from the cache; a session with no live engine answers `available:
        // false` with the reason instead of an empty-looking report.
        return json({
          ok: true,
          data: sessionAudit(engineCache.get(sessionId), {
            id: session.id,
            name: session.name,
            provider: session.provider,
            model: session.model,
            cwd: session.cwd,
          }),
        })
      }

      if (sessionMatch && method === 'DELETE') {
        const sessionId = sessionMatch[1]!
        const closingEngine = engineCache.get(sessionId)
        // SessionEnd hooks are bounded and best-effort; the session is ending for
        // real here (idle eviction is not an end and deliberately does not run them).
        if (closingEngine) {
          let endResult: { systemMessage?: string } | undefined
          if (vajraRuntime) {
            const results = await withTimeout(
              vajraRuntime.emitSessionEnd(sessionId).catch(() => undefined),
              SESSION_END_HOOK_TIMEOUT_MS,
            )
            endResult = results?.[0] as { systemMessage?: string } | undefined
          } else {
            const hooks = closingEngine.getHookEngine()
            if (hooks) {
              endResult = await withTimeout(
                hooks.executeSessionEnd(sessionId).catch(() => undefined),
                SESSION_END_HOOK_TIMEOUT_MS,
              )
            }
          }
          if (endResult?.systemMessage) {
            logger.warn('SessionEnd hook message', {
              sessionId,
              message: endResult.systemMessage,
            })
          }
        }
        // Stop worker (interrupt, persist, mark idle) before closing session
        pool.stopWorker(sessionId).catch((err: unknown) => {
          logger.error('error stopping worker', { sessionId, error: err })
        })
        // Remove engine from cache. A closed session must not keep receiving
        // wakeups: release the engine and its handler, and any timer still
        // armed for it, plus the persisted intent.
        releaseSessionEngine(sessionId, engineCache, releaseVajraSession)
        cancelAllSessionTimers(sessionId)
        sm.closeSession(sessionId)
        return json({ ok: true })
      }

      // ── Session messages ────────────────────────────
      const messagesMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)\/messages$/)
      if (messagesMatch && method === 'GET') {
        const limit = parseInt(url.searchParams.get('limit') || '100')
        const messages = db.getMessages(messagesMatch[1]!, limit)
        return json({ ok: true, data: { messages } })
      }

      // ── Prompt (Phase 2 — engine-backed) ──────────────
      const promptMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)\/prompt$/)
      if (promptMatch && method === 'POST') {
        const body = await jsonBody()
        const sessionId = promptMatch[1]!
        const prompt = body.prompt as string

        if (!prompt || typeof prompt !== 'string') {
          return json({ ok: false, error: '"prompt" field is required' }, { status: 400 })
        }

        const session = db.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }

        if (session.status === 'closed') {
          return json({ ok: false, error: 'Session is closed' }, { status: 400 })
        }

        // Reactivate idle sessions
        if (session.status === 'idle') {
          db.updateSessionStatus(sessionId, 'active')
        }

        // Get or create the worker (lazy engine initialization)
        const worker = getOrCreateWorker(sessionId)
        if (!worker) {
          return json({ ok: false, error: 'Failed to initialize engine' }, { status: 500 })
        }

        // Fire and forget — respond immediately while processing
        // streams results to connected WebSocket clients.
        worker.processPrompt(prompt).catch((err: unknown) => {
          logger.error('error processing prompt', { sessionId, error: err })
        })

        return json({ ok: true, data: { sessionId, status: 'processing' } }, { status: 202 })
      }

      // ── CRSI commands (daemon-side engine + session cwd) ──
      const crsiMatch = path.match(/^\/api\/v1\/sessions\/([^/]+)\/crsi$/)
      if (crsiMatch && method === 'POST') {
        const body = await jsonBody()
        const args = body.args
        if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) {
          return json({ ok: false, error: '"args" must be an array of strings' }, { status: 400 })
        }
        const sessionId = crsiMatch[1]!
        const outcome = await runCrsiForSession(sessionId, args as string[], {
          allowWrite: true,
          requireApproval: true,
        })
        if (!outcome.ok) {
          const status =
            outcome.error === 'Session not found'
              ? 404
              : outcome.error === 'Session is closed'
                ? 400
                : outcome.error.includes('remote approval required')
                  ? 403
                  : 500
          return json({ ok: false, error: outcome.error }, { status })
        }
        return json({ ok: true, data: { content: outcome.content } })
      }

      // ── Agents CRUD ──────────────────────────────────
      if (method === 'POST' && path === '/api/v1/agents') {
        const body = await jsonBody()
        const sessionId = body.sessionId as string
        const agentType = body.agentType as string
        const description = body.description as string

        if (!sessionId || !agentType || !description) {
          return json(
            { ok: false, error: 'sessionId, agentType, and description are required' },
            { status: 400 },
          )
        }

        // Validate session exists
        const session = db.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }

        const kind = (body.kind as AgentKind) || undefined
        const agent = agentManager.createAgent(sessionId, agentType, description, kind)
        return json({ ok: true, data: { agent } }, { status: 201 })
      }

      if (method === 'GET' && path === '/api/v1/agents') {
        const sessionId = url.searchParams.get('session') || undefined
        const agents = agentManager.listAgents(sessionId)
        return json({ ok: true, data: { agents } })
      }

      const agentMatch = path.match(/^\/api\/v1\/agents\/([^/]+)$/)
      if (agentMatch && method === 'GET') {
        const agent = agentManager.getAgent(agentMatch[1]!)
        if (!agent) {
          return json({ ok: false, error: 'Agent not found' }, { status: 404 })
        }
        return json({ ok: true, data: { agent } })
      }

      if (agentMatch && method === 'DELETE') {
        const id = agentMatch[1]!
        const stopped = agentManager.stopAgent(id)
        if (!stopped) {
          return json({ ok: false, error: 'Agent not found' }, { status: 404 })
        }
        return json({ ok: true, data: { agent: stopped } })
      }

      const agentMessageMatch = path.match(/^\/api\/v1\/agents\/([^/]+)\/message$/)
      if (agentMessageMatch && method === 'POST') {
        const body = await jsonBody()
        const agentId = agentMessageMatch[1]!
        const content = body.content as string

        if (!content || typeof content !== 'string') {
          return json({ ok: false, error: '"content" field is required' }, { status: 400 })
        }

        // Verify agent exists
        const agent = agentManager.getAgent(agentId)
        if (!agent) {
          return json({ ok: false, error: 'Agent not found' }, { status: 404 })
        }

        // 从前这里 `messageBus.send(...)` 后回 **202 + `{ok:true}`** —— 一张兑现不了的收条。
        // daemon 侧**不存在 agent 执行循环**（`AgentManager` 纯持久化，`src/daemon/*.ts` 里
        // `SubAgent`/`spawn` 零命中），所以进程内没有任何东西会去读这条消息；而真正在用的
        // 那条总线（`src/agent/message-bus.ts`）由子代理 / workflow 用 `bg-…` 那套 id 投递，
        // 与这里的 `agent-<uuid8>` **不同一个 id 空间**，改投它也找不到人。
        // 202 在这里是有害的：调用方据此认为话已送达，于是不再重试、也不再报错。
        // 报 501 并给出替代路径 —— 只说「不支持」会让调用方反复重试同一件事。
        return json(
          {
            ok: false,
            error:
              'Agent messaging is not implemented on the daemon: this build has no agent ' +
              'execution loop, so nothing would receive the message. Use ' +
              'POST /api/v1/sessions/:id/prompt to send work to a session instead.',
          },
          { status: 501 },
        )
      }

      // ── Goals (Phase 4 — service-backed) ────────────
      if (method === 'GET' && path === '/api/v1/goals') {
        const sessionId = url.searchParams.get('session')
        if (!sessionId) return json({ ok: false, error: '?session= required' }, { status: 400 })
        const goals = goalManager.getGoals(sessionId)
        return json({ ok: true, data: { goals } })
      }

      if (method === 'POST' && path === '/api/v1/goals') {
        const body = await jsonBody()
        const sessionId = body.sessionId as string
        const description = body.description as string

        if (!sessionId || !description) {
          return json(
            { ok: false, error: 'sessionId and description are required' },
            { status: 400 },
          )
        }

        // Validate session exists
        const session = db.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }

        const progress = body.progress as { current: number; total: number } | undefined
        const goalId = goalManager.createGoal(sessionId, description, progress)
        engineCache.get(sessionId)?.setGoal(description)
        return json({ ok: true, data: { id: goalId } }, { status: 201 })
      }

      const goalMatch = path.match(/^\/api\/v1\/goals\/(\d+)$/)
      if (goalMatch && method === 'PATCH') {
        const id = parseInt(goalMatch[1]!, 10)
        const body = await jsonBody()
        goalManager.updateGoal(
          id,
          body as Partial<Pick<DaemonGoal, 'status' | 'description' | 'progress'>>,
        )
        const goal = goalManager.getGoal(id)
        if (goal) {
          const engine = engineCache.get(goal.sessionId)
          if (engine) {
            if (goal.status === 'active') engine.setGoal(goal.description)
            else engine.setGoal('')
          }
        }
        return json({ ok: true })
      }

      // ── Schedules (Phase 4 — service-backed) ─────────
      if (method === 'GET' && path === '/api/v1/schedules') {
        const sessionId = url.searchParams.get('session')
        if (!sessionId) return json({ ok: false, error: '?session= required' }, { status: 400 })
        const schedules = scheduleManager.getSchedules(sessionId)
        return json({ ok: true, data: { schedules } })
      }

      if (method === 'POST' && path === '/api/v1/schedules') {
        const body = await jsonBody()
        const sessionId = body.sessionId as string
        const cronExpr = body.cronExpr as string
        const prompt = body.prompt as string

        if (!sessionId || !cronExpr || !prompt) {
          return json(
            { ok: false, error: 'sessionId, cronExpr, and prompt are required' },
            { status: 400 },
          )
        }

        // Validate session exists
        const session = db.getSession(sessionId)
        if (!session) {
          return json({ ok: false, error: 'Session not found' }, { status: 404 })
        }

        const scheduleId = scheduleManager.createSchedule(sessionId, cronExpr, prompt)
        return json({ ok: true, data: { id: scheduleId } }, { status: 201 })
      }

      const scheduleMatch = path.match(/^\/api\/v1\/schedules\/(\d+)$/)
      if (scheduleMatch && method === 'DELETE') {
        const id = parseInt(scheduleMatch[1]!, 10)
        scheduleManager.deleteSchedule(id)
        return json({ ok: true })
      }

      // ── Auth: rotate token ───────────────────────────
      if (method === 'POST' && path === '/api/v1/auth/rotate') {
        const newToken = rotateToken(tokenPath)
        activeToken = newToken
        return json({ ok: true, data: { token: newToken } })
      }

      // ── API Docs ─────────────────────────────────────
      if (method === 'GET' && path === '/api/v1/docs') {
        return json({
          ok: true,
          data: {
            openapi: '3.0.3',
            info: { title: 'Mipham Code Daemon API', version: PACKAGE_VERSION },
            endpoints: [
              {
                method: 'GET',
                path: '/api/v1/health',
                description: 'Health check and daemon stats',
              },
              { method: 'GET', path: '/api/v1/stats', description: 'Database statistics' },
              {
                method: 'POST',
                path: '/api/v1/sessions',
                description:
                  'Create a new session (cwd must be a trusted workspace or inside the daemon directory)',
              },
              { method: 'GET', path: '/api/v1/sessions', description: 'List sessions' },
              {
                method: 'GET',
                path: '/api/v1/sessions/:id',
                description: 'Get session details, plus in-memory usage and cost-cap state',
              },
              {
                method: 'GET',
                path: '/api/v1/sessions/:id/audit',
                description: 'Session audit report (same shape as the CLI /audit export)',
              },
              { method: 'DELETE', path: '/api/v1/sessions/:id', description: 'Close a session' },
              {
                method: 'GET',
                path: '/api/v1/sessions/:id/messages',
                description: 'Get session messages',
              },
              {
                method: 'WS',
                path: '/api/v1/sessions/:id/stream',
                description: 'WebSocket stream for session',
              },
              {
                method: 'POST',
                path: '/api/v1/sessions/:id/prompt',
                description: 'Send a prompt to a session',
              },
              {
                method: 'POST',
                path: '/api/v1/sessions/:id/crsi',
                description: 'Run a CRSI slash command in the session (body: { args: string[] })',
              },
              { method: 'POST', path: '/api/v1/agents', description: 'Create a background agent' },
              { method: 'GET', path: '/api/v1/agents', description: 'List agents' },
              { method: 'GET', path: '/api/v1/agents/:id', description: 'Get agent details' },
              { method: 'DELETE', path: '/api/v1/agents/:id', description: 'Stop an agent' },
              {
                method: 'POST',
                path: '/api/v1/agents/:id/message',
                description: 'Not implemented — always 501; use POST /api/v1/sessions/:id/prompt',
              },
              { method: 'GET', path: '/api/v1/goals', description: 'List goals for a session' },
              { method: 'POST', path: '/api/v1/goals', description: 'Create a goal' },
              { method: 'PATCH', path: '/api/v1/goals/:id', description: 'Update a goal' },
              {
                method: 'GET',
                path: '/api/v1/schedules',
                description: 'List schedules for a session',
              },
              { method: 'POST', path: '/api/v1/schedules', description: 'Create a schedule' },
              { method: 'DELETE', path: '/api/v1/schedules/:id', description: 'Delete a schedule' },
              {
                method: 'POST',
                path: '/api/v1/auth/rotate',
                description: 'Rotate API token (requires auth)',
              },
              {
                method: 'GET',
                path: '/api/v1/channels',
                description: 'List configured outbound messaging channels',
              },
              {
                method: 'POST',
                path: '/api/v1/channels/:channel/send',
                description: 'Send an outbound text message (body: { text, target? })',
              },
              {
                method: 'POST',
                path: '/api/v1/channels/:channel/approval-card',
                description:
                  'Send a structured approval card (body: { id, title, text, allowAlways?, target? })',
              },
              {
                method: 'GET',
                path: '/api/v1/docs',
                description: 'API documentation (this endpoint)',
              },
            ],
          },
        })
      }

      return json({ ok: false, error: 'Not found' }, { status: 404 })
    },

    websocket: {
      open(ws) {
        const sessionId = ws.data.sessionId
        if (!wsClients.has(sessionId)) {
          wsClients.set(sessionId, new Set())
        }
        wsClients.get(sessionId)!.add(ws)

        // Register with worker if already active so the new client
        // receives future streamed output for this session.
        const worker = pool.getWorker(sessionId)
        if (worker) {
          worker.addClient(ws)
        }
      },
      close(ws) {
        const sessionId = ws.data.sessionId
        const clients = wsClients.get(sessionId)
        if (clients) {
          clients.delete(ws)
          if (clients.size === 0) wsClients.delete(sessionId)
        }

        // Remove from worker's broadcast set
        const worker = pool.getWorker(sessionId)
        if (worker) {
          worker.removeClient(ws)
        }
      },
      message(ws, msg) {
        const sessionId = ws.data.sessionId

        let parsed: ClientMessage
        try {
          const raw = typeof msg === 'string' ? msg : new TextDecoder().decode(msg as Uint8Array)
          parsed = JSON.parse(raw) as ClientMessage
        } catch {
          // Ignore malformed messages
          return
        }

        if (!parsed || typeof parsed.type !== 'string') return

        switch (parsed.type) {
          case 'prompt': {
            if (!parsed.prompt || typeof parsed.prompt !== 'string') return

            const worker = getOrCreateWorker(sessionId, ws)
            if (!worker) return

            worker.processPrompt(parsed.prompt).catch((err: unknown) => {
              logger.error('error processing WS prompt', { sessionId, error: err })
            })
            break
          }

          case 'interrupt': {
            const worker = pool.getWorker(sessionId)
            if (worker) {
              worker.interrupt()
            }
            break
          }

          case 'permission_response': {
            const requestId = (parsed as { requestId?: unknown }).requestId
            const decision = (parsed as { decision?: unknown }).decision
            if (typeof requestId !== 'string') return
            if (decision !== 'allow-once' && decision !== 'allow-always' && decision !== 'deny') {
              return
            }
            resolveClientApproval(requestId, decision)
            break
          }

          case 'set_mode': {
            // The client pressed Shift+Tab; the gate moves **here**, not in the client's
            // footer. `sessionId` comes from the socket, never from the payload: the same
            // message must not be able to move another session's gate.
            const requested: unknown = parsed.mode
            const known =
              typeof requested === 'string' &&
              DAEMON_PERMISSION_MODES.has(requested as PermissionMode)

            // Materialize the worker when needed — a mode with no engine behind it is not a
            // mode, and without this the very first keypress (before any prompt) would fall
            // through and leave the footer's value unconfirmed. Cheap after the first time.
            const worker = getOrCreateWorker(sessionId, ws)
            if (!worker) return

            if (known) sessionModes.set(sessionId, requested as PermissionMode)
            // An unrecognized value changes nothing (fail-closed) — but the client is still
            // told the **effective** mode, so its footer lands back on a mode this daemon
            // really will grant instead of parking on one it never accepted.
            const effective = known
              ? worker.setPermissionMode(requested as PermissionMode)
              : worker.getPermissionMode()
            broadcast(sessionId, { type: 'mode', sessionId, mode: effective })
            break
          }

          case 'crsi_command': {
            const requestId = (parsed as { requestId?: unknown }).requestId
            const args = (parsed as { args?: unknown }).args
            if (
              typeof requestId !== 'string' ||
              !Array.isArray(args) ||
              args.some((a) => typeof a !== 'string')
            ) {
              return
            }
            void runCrsiForSession(sessionId, args as string[], {
              allowWrite: true,
              requireApproval: true,
            })
              .then((outcome) => {
                const reply = outcome.ok
                  ? {
                      type: 'crsi_result',
                      sessionId,
                      requestId,
                      ok: true,
                      content: outcome.content,
                    }
                  : { type: 'crsi_result', sessionId, requestId, ok: false, error: outcome.error }
                try {
                  ws.send(JSON.stringify(reply))
                } catch {
                  // client disconnected
                }
              })
              .catch((err: unknown) => {
                try {
                  ws.send(
                    JSON.stringify({
                      type: 'crsi_result',
                      sessionId,
                      requestId,
                      ok: false,
                      error: err instanceof Error ? err.message : String(err),
                    }),
                  )
                } catch {
                  // client disconnected
                }
              })
            break
          }

          default:
            // Unknown message type — silently ignored
            break
        }
      },
    },
  })

  // 进程/服务关闭时收尾：停心跳、拒绝在途审批、停各渠道长连接。
  // 只做一次（重复 stop 幂等），单渠道 stop 失败不阻断其余清理。
  const stopServer = server.stop.bind(server)
  let cleanedUp = false
  server.stop = ((closeActiveConnections?: boolean) => {
    if (!cleanedUp) {
      cleanedUp = true
      stopHeartbeat?.()
      approvalBroker.close()
      for (const [id, entry] of wsApprovalPending) {
        clearTimeout(entry.timer)
        wsApprovalPending.delete(id)
        entry.resolve('deny')
      }
      for (const stop of channelStops.splice(0)) {
        try {
          stop()
        } catch {
          // 关闭清理尽力而为
        }
      }
    }
    return stopServer(closeActiveConnections)
  }) as Server<WsData>['stop']

  return server
}
