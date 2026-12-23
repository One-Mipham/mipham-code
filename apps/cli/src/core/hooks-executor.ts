import { spawn } from 'node:child_process'
import { McpClient } from '../mcp/client'
import type { ToolCallResult } from '../mcp/types'
import type { HookConfig, HookContext, HookEvent, HookResult } from '../shared/index.ts'

/**
 * Does a failure to *run* this hook block the call?
 *
 * A `PreToolUse` hook is a guard: it exists to decide before the tool runs. If
 * it cannot start, times out, or cannot hand back an answer, there is no
 * decision — and treating that as "allow" turns a broken guard into a silent
 * bypass. Every other event observes something that already happened, so there
 * is nothing left to refuse and their failures stay context.
 *
 * `failureMode: 'open'` opts one hook back into the old fail-open behaviour.
 */
export function hookFailureBlocks(
  event: HookEvent,
  failureMode: 'open' | 'closed' | undefined,
): boolean {
  return event === 'PreToolUse' && failureMode !== 'open'
}

/**
 * Resolve a hook's failure policy from either spelling.
 *
 * `failureMode: 'open'` is this repo's original setting; Claude Code settings
 * say `"onFailure": "continue"` for the same thing (CC 2.1.353-109). The
 * explicit `failureMode` wins when both are present, so an operator can
 * override a migrated file without removing the old key.
 */
export function effectiveFailureMode(cfg: {
  failureMode?: 'open' | 'closed'
  onFailure?: unknown
}): 'open' | 'closed' | undefined {
  if (cfg.failureMode === 'open' || cfg.failureMode === 'closed') return cfg.failureMode
  return cfg.onFailure === 'continue' ? 'open' : undefined
}

/**
 * The result for a hook that could not run.
 *
 * Blocking and non-blocking results carry the same message in `reason` /
 * `additionalContext`: a guard's block is read by the model, and a non-guard's
 * context is shown as a warning, so neither may lose the diagnosis.
 */
function failureResult(cfg: HookConfig, ctx: HookContext, text: string, error: string): HookResult {
  if (hookFailureBlocks(ctx.event, effectiveFailureMode(cfg))) {
    return {
      allowed: false,
      reason:
        `${text} — the ${ctx.event} hook could not run, so the call was blocked ` +
        `(set "failureMode": "open" or "onFailure": "continue" on this hook to allow instead).`,
      additionalContext: text,
      hookError: error,
    }
  }
  return { allowed: true, hookError: error, additionalContext: text }
}

/**
 * Execute a hook based on its type, returning a HookResult.
 *
 * Supported types:
 * - command: Execute a shell command. Exit code 0 = allow, 2 = block with stderr as reason.
 * - http: POST to a URL, response body becomes additionalContext.
 * - mcp_tool: Call the MCP tool the hook names; its answer is read as the hook's.
 * - code: No-op (handled inline by the handler function directly).
 */
export async function executeHook(
  cfg: HookConfig,
  ctx: HookContext,
  source?: string,
): Promise<HookResult> {
  switch (cfg.type) {
    case 'command':
      return executeCommand(cfg, ctx, source)
    case 'http':
      return executeHttp(cfg, ctx)
    case 'mcp_tool':
      return executeMcpTool(cfg, ctx)
    default:
      return { allowed: true }
  }
}

function substituteVars(template: string, ctx: HookContext): string {
  return template
    .replace(/\$TOOL_NAME/g, ctx.toolName || '')
    .replace(/\$INPUT/g, ctx.toolInput ? JSON.stringify(ctx.toolInput) : '')
    .replace(/\$SESSION_ID/g, ctx.sessionId)
}

/**
 * Build the Claude Code protocol stdin JSON for a hook script. Mirrors the
 * fields Claude Code passes (session_id / hook_event_name / cwd / tool_name /
 * tool_input / tool_response) so hand-written Claude hooks can migrate
 * unchanged.
 */
export function buildHookStdin(ctx: HookContext, cwd: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    session_id: ctx.sessionId,
    hook_event_name: ctx.event,
    cwd,
  }
  if (ctx.toolName) payload.tool_name = ctx.toolName
  if (ctx.toolInput) payload.tool_input = ctx.toolInput
  if (ctx.toolResult) payload.tool_response = ctx.toolResult
  return payload
}

/**
 * Parse a hook script's stdout JSON into a HookResult, following the Claude
 * Code output contract. Supports the modern `hookSpecificOutput` carrier
 * (permissionDecision / updatedInput / additionalContext) plus the legacy
 * root-level `decision` and `continue` fields.
 *
 * Empty stdout = allow. Non-empty stdout that is not a JSON object cannot be a
 * contract answer: it stays allowed (fail-open, and no `additionalContext` is
 * injected into the model) but is marked `hookError` so the engine can warn
 * the operator instead of silently treating a broken hook as a clean allowance
 * MCP tool hooks pass `allowPlainText` because plain prose
 * is their context channel.
 */
export function parseHookStdout(
  stdout: string | null | undefined,
  ctx: HookContext,
  opts: { allowPlainText?: boolean } = {},
): HookResult {
  if (!stdout || stdout.trim() === '') return { allowed: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    if (opts.allowPlainText) return { allowed: true }
    return { allowed: true, hookError: 'hook stdout is not valid JSON' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    if (opts.allowPlainText) return { allowed: true }
    return { allowed: true, hookError: 'hook stdout is not a JSON object' }
  }
  const result = parseHookStdoutFields(parsed as Record<string, unknown>, ctx)
  // Root-level `systemMessage` is common to every event in the Claude hook
  // contract — it is the one output meant for the *user*, not the model.
  const message = (parsed as Record<string, unknown>).systemMessage
  if (typeof message === 'string' && message.trim() !== '') {
    return { ...result, systemMessage: message }
  }
  return result
}

function parseHookStdoutFields(parsed: Record<string, unknown>, _ctx: HookContext): HookResult {
  const hso = parsed.hookSpecificOutput as Record<string, unknown> | undefined
  if (hso) {
    const decision = hso.permissionDecision as string | undefined
    const reason = hso.permissionDecisionReason as string | undefined
    const additionalContext = hso.additionalContext as string | undefined
    const updatedInput = hso.updatedInput as Record<string, unknown> | undefined

    if (decision === 'deny') {
      return { allowed: false, reason: reason ?? 'Denied by hook', additionalContext }
    }
    if (decision === 'allow') {
      return {
        allowed: true,
        permissionDecision: 'allow',
        modifiedInput: updatedInput,
        additionalContext,
      }
    }
    if (decision === 'ask') {
      // The engine stops the call on `ask` and prints `reason`, so the hook's
      // `permissionDecisionReason` is the only place its explanation can land.
      // `updatedInput` travels too even though this CLI treats `ask` as a hard
      // refusal: the gate reports that a rewrite was *proposed and discarded*,
      // which is information the operator can act on. Dropping it here made the
      // hook's rewrite invisible rather than unexecutable.
      return {
        allowed: true,
        permissionDecision: 'ask',
        reason,
        additionalContext,
        modifiedInput: updatedInput,
      }
    }
    if (decision === 'defer') {
      return { allowed: true, permissionDecision: 'defer', additionalContext }
    }
    if (additionalContext) {
      return { allowed: true, additionalContext }
    }
  }

  // Legacy root-level decision: block / approve
  if (parsed.decision === 'block') {
    return { allowed: false, reason: (parsed.reason as string) ?? 'Blocked by hook' }
  }

  // Stop-style events: continue:false
  if (parsed.continue === false) {
    return { allowed: false, reason: (parsed.stopReason as string) ?? 'Stopped by hook' }
  }

  return { allowed: true }
}

/**
 * Why the hook subprocess failed to run to completion, or `null` if it did exit.
 *
 * The spawn does **not** throw for a failed spawn or a timeout — it reports them on
 * the result, and all three shapes arrive with **empty stderr**: `error.code` is
 * `ETIMEDOUT` for the timeout, `ENOENT` when the command does not exist, and an
 * externally killed child comes back as `status: null` + `signal` with no `error`
 * at all. Empty stderr is what made them one string with a benign non-zero exit
 * that printed nothing — `Hook warning (<cmd>): ` with the reason left blank.
 *
 * A fourth shape is **not** a failure of the run at all: `EPIPE` on the write that
 * hands the child its stdin payload, which is what happens whenever the child
 * exits without reading it (measured: `status` survives — `exit 0` → 0, `exit 3`
 * → 3 — and `signal` stays null). Hook commands routinely ignore stdin, and whether
 * that write loses its race is a property of the scheduler, not of the hook: it
 * never occurred on the dev machine and reddened CI on a faster one. Read as the
 * cause, it **replaced** the child's real result — `Hook warning (<cmd>): boom`
 * and `killed by SIGTERM` both came back as `Hook error (<cmd>): EPIPE`. So EPIPE
 * is exempt from the two decisions below, and speaks only when nothing else can.
 *
 * Named here rather than in the caller's `catch`, which cannot see any of them:
 * it runs only when the spawn machinery itself throws.
 */
function spawnFailureCause(
  result: { status?: number | null; signal?: string | null; error?: unknown },
  timeoutSeconds: number,
): string | null {
  const err = result.error as { code?: string; message?: string } | undefined
  const hasExit = typeof result.status === 'number'
  const writeFailed = err?.code === 'EPIPE'

  if (err && !writeFailed) {
    if (err.code === 'ETIMEDOUT') return `timed out after ${timeoutSeconds}s`
    return err.message
      ? `${err.code ?? 'spawn failed'}: ${err.message}`
      : (err.code ?? 'spawn failed')
  }

  if (result.signal && !hasExit) {
    return `killed by ${result.signal}`
  }

  // No branch for "EPIPE and nothing else": a failed write presupposes a child that
  // was spawned and reaped, so `status` or `signal` is always present alongside it
  // (`exit 0`/`exit 3` → 0/3, `kill -TERM $$` → SIGTERM). Unreachable error
  // handling is what the exemption above is meant to avoid, not to add.
  return null
}

/**
 * The handle a failure message points the operator at: the command, and — when the
 * hook came from a plugin rather than from the operator's own settings — who
 * declared it.
 *
 * The command alone does not answer "which plugin do I look at". A plugin hook is
 * typically `sh`, `node`, or a path under the plugin's root; none of those is a
 * name the operator can search for. Two arguments rather than a pre-joined string
 * because the parentheses and the `from` clause have to stay one decision: a
 * caller that built half the label would be free to print `from "undefined"`.
 */
function failingLabel(command: string | undefined, source?: string): string {
  return `(${command})${source ? ` from "${source}"` : ''}`
}

/** Grace given to a descendant still holding a stdio pipe after the hook itself exited. */
const HOOK_PIPE_GRACE_MS = 1_000

/**
 * Shortest timeout a hook may be given, in seconds.
 *
 * `"timeout": 0` is a plausible thing to write meaning "no limit" or "as long as
 * it needs", but it arms the kill timer with a zero delay: the hook is torn down
 * before the shell has even exec'd its command, and the operator is told
 * `timed out after 0s` — a hook that never ran, reported as a slow one. One
 * second is the smallest value that can still let a real command finish.
 */
const MIN_HOOK_TIMEOUT_SECONDS = 1

/** Effective timeout in seconds — configured value floored, defaulting to 60. */
function hookTimeoutSeconds(cfg: HookConfig): number {
  const configured = cfg.timeout
  if (typeof configured !== 'number' || !Number.isFinite(configured)) return 60
  return Math.max(MIN_HOOK_TIMEOUT_SECONDS, configured)
}

/** The `spawnSync`-shaped outcome `spawnFailureCause` and the caller already read. */
interface HookProcessResult {
  status: number | null
  signal: string | null
  stdout: string
  stderr: string
  error?: { code?: string; message?: string }
}

/**
 * How much of each hook stream is buffered before the rest is dropped.
 *
 * A hook printing without end used to grow this process's heap for the whole
 * timeout window (60s by default) — the event loop stayed live, but a `yes`-style
 * hook still turned into gigabytes. Keep the first 1 MiB of each stream, which is
 * far more than any structured hook payload, and leave a marker so the truncation
 * is visible rather than silently changing the answer.
 */
const MAX_HOOK_STREAM_CHARS = 1_000_000

/** Append one chunk to a capped stream buffer. Pure so the bound is testable. */
export function appendHookStreamChunk(
  previous: string,
  chunk: string,
  cap: number = MAX_HOOK_STREAM_CHARS,
): string {
  if (previous.length > cap) return previous
  const next = previous + chunk
  if (next.length <= cap) return next
  return `${next.slice(0, cap)}\n[hook output truncated: exceeded ${cap.toLocaleString('en-US')} characters]\n`
}

/**
 * Run a hook command to completion, bounding **both** halves of the wait.
 *
 * `spawnSync` was the wrong tool here. It returns only when the child's stdout and
 * stderr reach EOF — not when the child exits — so a hook that backgrounds anything
 * (`daemon &`, a watcher, an ssh tunnel) leaves a descendant holding the pipe and
 * the read never sees EOF. Because `spawnSync` blocks the thread, the whole event
 * loop froze with it: the terminal stopped responding for the full 60s default, and
 * the error that finally surfaced (`timed out after 60s`) was a misdiagnosis — the
 * hook itself had already exited. Measured on this host with a grandchild holding
 * the pipe: 60,0xx ms with the default timeout, and no return at all without one.
 *
 * The async version keeps the event loop live (Escape and Ctrl+C keep working) and
 * gives a pipe-holding descendant the same grace-then-group-kill that the Bash tool
 * already uses, so the wait is bounded by the hook, not by whatever it left behind.
 * `detached` makes the child a process-group leader, which is what lets the group
 * kill reach descendants rather than only the direct child.
 */
async function runHookCommand(
  command: string,
  args: string[],
  opts: { input: string; cwd: string; env: NodeJS.ProcessEnv | undefined; timeoutMs: number },
): Promise<HookProcessResult> {
  return await new Promise<HookProcessResult>((resolve) => {
    let stdout = ''
    let stderr = ''
    let status: number | null = null
    let signal: string | null = null
    let spawnError: { code?: string; message?: string } | undefined
    let timedOut = false
    let settled = false
    // `finish()` 先于计时器存在（它读 `timer`），而计时器只能在 `spawn` 之后开 ——
    // 顺序反过来就是「还没起进程就先超时」。所以这里必须是 `let`。
    // eslint-disable-next-line prefer-const -- 唯一那次赋值在 `finish` 之后
    let timer: ReturnType<typeof setTimeout> | undefined
    let graceTimer: ReturnType<typeof setTimeout> | undefined

    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    })

    const killGroup = () => {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        try {
          child.kill('SIGKILL')
        } catch {
          // Already gone.
        }
      }
    }

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(graceTimer)
      // Keep the timeout distinguishable from an external kill: both arrive as
      // `status: null`, and only this flag separates "the hook was too slow" from
      // "something killed it" for the message the operator reads.
      if (timedOut && !spawnError) {
        spawnError = {
          code: 'ETIMEDOUT',
          message: `timed out after ${Math.round(opts.timeoutMs / 1000)}s`,
        }
      }
      resolve({ status, signal, stdout, stderr, ...(spawnError ? { error: spawnError } : {}) })
    }

    timer = setTimeout(() => {
      timedOut = true
      killGroup()
      // Resolve on the decision, not on a `close` the killed group may never
      // produce: a descendant can outlive the SIGKILL's delivery and keep holding
      // the pipe, and the old `spawnSync` had a hard bound here (a misdiagnosed
      // one, but a bound). Without this, the pipe-holding case would wait forever
      // instead of for the timeout.
      finish()
    }, opts.timeoutMs)

    // The hook exited, but its stdio may still be held by a descendant it spawned.
    // Give that descendant a short grace, then take the group down — otherwise the
    // caller waits out the full timeout and blames the hook for a timeout it never had.
    const startPipeGrace = () => {
      graceTimer = setTimeout(killGroup, HOOK_PIPE_GRACE_MS)
    }

    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendHookStreamChunk(stdout, chunk.toString())
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendHookStreamChunk(stderr, chunk.toString())
    })

    child.on('error', (err: NodeJS.ErrnoException) => {
      // A failed spawn (ENOENT, EACCES) never produces an exit or a close.
      spawnError = { code: err.code, message: err.message }
      finish()
    })

    child.on('exit', (code, sig) => {
      status = code
      signal = sig
      startPipeGrace()
    })

    // `close` fires once stdio is closed *and* the child has exited — the exact
    // event `spawnSync` was waiting on, minus the frozen thread.
    child.on('close', (code, sig) => {
      status = code
      signal = sig
      finish()
    })

    // The payload races the child's exit: a child that ignores stdin is gone before
    // the write lands, and the EPIPE that results is a scheduler property, not a hook
    // failure (see `spawnFailureCause`). Recorded as the result's `error` so the
    // existing EPIPE exemption still applies.
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      // Only EPIPE is recorded: any other failure here has already been reported by
      // the `error` handler above with a more useful code.
      if (err.code === 'EPIPE' && !spawnError) {
        spawnError = { code: 'EPIPE', message: err.message }
      }
    })
    try {
      child.stdin.end(opts.input)
    } catch {
      // The stream surfaced it through the `error` handler.
    }
  })
}

async function executeCommand(
  cfg: HookConfig,
  ctx: HookContext,
  source?: string,
): Promise<HookResult> {
  if (!cfg.command) {
    // A guard with no command cannot decide. For other events this stays a
    // silent allow, as it always was.
    return failureResult(
      cfg,
      ctx,
      'Hook error: no command configured for this hook',
      'no command configured',
    )
  }

  try {
    const args = cfg.args ? cfg.args.map((a) => substituteVars(a, ctx)) : []

    // A hook command is a child of this process, so inheriting the environment
    // would hand it everything — every provider key and bot secret included. Bash
    // has been masking these since E1; hooks were the remaining door, so they use
    // the same policy. Resolved at **user level** — the same choice E1 made for
    // every spawn it could not scope to one session's project section
    // (`tools/index.ts:45-48`). Scoping it to `ctx.cwd` now that this file has one
    // would be a masking-policy change, not a plumbing fix, so it is not made here.
    const { loadUserCredentialMaskingConfig } = await import('../config/loader')
    const { filterEnv } = await import('./credential-masker')
    const masking = loadUserCredentialMaskingConfig()

    // Which workspace the hook is *for* is the session's business, not this
    // process's — the daemon runs many sessions and its own cwd belongs to none of
    // them. `HookEngine` stamps `ctx.cwd`; the fallback covers a context built by
    // hand, and is exactly right for the one-shot CLI.
    const cwd = ctx.cwd ?? process.cwd()

    // A copy, not `undefined`: the CC hook contract exposes the project
    // directory as `$CLAUDE_PROJECT_DIR`, and migrated scripts read it. With
    // `undefined` the child inherited `process.env` and the variable expanded to
    // empty. Copying also keeps the injected value out of this process's env.
    const env =
      masking.enabled && masking.env_filter.enabled
        ? filterEnv(process.env as Record<string, string | undefined>, masking)
        : ({ ...process.env } as Record<string, string | undefined>)
    env.CLAUDE_PROJECT_DIR = cwd

    // Array args — no shell, so no command injection. The Claude-protocol stdin JSON
    // goes in so scripts can read structured context.
    const input = JSON.stringify(buildHookStdin(ctx, cwd))
    const result = await runHookCommand(cfg.command, args, {
      input,
      // Both halves of "where is this hook": the directory it runs in, and the
      // `cwd` it reads off stdin. Fixing only one leaves the hook told it is
      // somewhere it is not.
      cwd,
      // `undefined` = inherit, which is what node does by default; passing it
      // explicitly keeps the two branches visible at one site.
      env,
      timeoutMs: hookTimeoutSeconds(cfg) * 1000,
    })

    // Exit code 0 = success — parse the stdout JSON for structured decisions.
    if (result.status === 0) {
      return parseHookStdout(result.stdout, ctx)
    }

    // Non-zero exit: check for block signal (exit code 2)
    // 截断 stderr 防 MB 级 hook 输出溢出会话（对齐 HTTP hook 的 slice(0,2000)）。
    const stderr = (result.stderr?.toString() || '').slice(0, 2000)

    if (result.status === 2) {
      return {
        allowed: false,
        reason: stderr.trim() || 'Blocked by hook',
        additionalContext: cfg.continueOnBlock ? stderr.trim() : undefined,
      }
    }

    // Exit 127 is the shell's "command not found": the hook never started, so it
    // never decided anything. Told apart from a normal non-zero exit (which *is*
    // an answer) and routed through the same fail-closed path as a spawn
    // failure — otherwise a missing interpreter is printed as a warning and a
    // guard that never ran reads exactly like a guard that said yes.
    if (result.status === 127) {
      return failureResult(
        cfg,
        ctx,
        `Hook error ${failingLabel(cfg.command, source)}: exit 127 — the hook's command or ` +
          `interpreter was not found, so its check may not have run`,
        'exit 127: command or interpreter not found',
      )
    }

    const failure = spawnFailureCause(result, hookTimeoutSeconds(cfg))
    if (failure) {
      return failureResult(
        cfg,
        ctx,
        `Hook error ${failingLabel(cfg.command, source)}: ${failure}`,
        failure,
      )
    }

    // Other non-zero exit: don't block, log the error as context
    return {
      allowed: true,
      additionalContext: `Hook warning ${failingLabel(cfg.command, source)}: ${stderr.trim()}`,
    }
  } catch (err) {
    // Only reached when the setup around the spawn throws — masking-policy load,
    // env filter, or an option `spawn` rejects synchronously. A failed exec or a
    // timeout is *not* a throw here: both are reported on the result (see
    // `spawnFailureCause`), which is why this comment used to name them wrongly.
    const message = (err as { message?: string }).message || String(err)

    return failureResult(
      cfg,
      ctx,
      `Hook error ${failingLabel(cfg.command, source)}: ${message}`,
      message,
    )
  }
}

async function executeHttp(cfg: HookConfig, ctx: HookContext): Promise<HookResult> {
  if (!cfg.url) {
    return failureResult(
      cfg,
      ctx,
      'Hook error: no url configured for this HTTP hook',
      'no url configured',
    )
  }

  try {
    const response = await fetch(cfg.url, {
      method: cfg.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(cfg.headers || {}),
      },
      body: JSON.stringify({
        event: ctx.event,
        toolName: ctx.toolName,
        sessionId: ctx.sessionId,
      }),
      signal: AbortSignal.timeout(10_000),
    })

    const body = await response.text()

    if (!response.ok) {
      return {
        allowed: false,
        reason: `HTTP hook returned ${response.status}: ${body.slice(0, 200)}`,
      }
    }

    return {
      allowed: true,
      additionalContext: body.slice(0, 2000) || undefined,
    }
  } catch (err) {
    // An unreachable guard cannot decide; other events keep reporting it as context.
    const message = `HTTP hook error (${cfg.url}): ${String(err)}`
    return failureResult(cfg, ctx, message, String(err))
  }
}

/**
 * An `mcp_tool` hook: call the tool the hook names, and read its answer as the
 * hook's own.
 *
 * The answer is read by the same contract a command hook's stdout follows — a
 * structured decision decides, plain prose is context — so a tool that guards a
 * tool call can block it the way a script would. An `isError` result is *not* a
 * decision: it means the call did not speak, and an unreachable server reports
 * the same way, so its message is reported rather than read as a verdict. On a
 * `PreToolUse` guard, "not a verdict" still means "no answer" — and no answer
 * blocks (see `hookFailureBlocks`).
 */
async function executeMcpTool(cfg: HookConfig, ctx: HookContext): Promise<HookResult> {
  if (!cfg.mcpServer || !cfg.mcpTool) {
    return failureResult(
      cfg,
      ctx,
      'Hook error: no mcpServer/mcpTool configured for this MCP hook',
      'no mcpServer/mcpTool configured',
    )
  }

  const client = McpClient.getInstance()

  // Startup connects servers without blocking; this hook can arrive first.
  if (!(await client.waitUntilReady(cfg.mcpServer))) {
    return failureResult(
      cfg,
      ctx,
      `MCP hook (${cfg.mcpServer}/${cfg.mcpTool}): server "${cfg.mcpServer}" was still connecting — the tool was not called.`,
      'server still connecting',
    )
  }

  const callParams = {
    event: ctx.event,
    toolName: ctx.toolName,
    toolInput: ctx.toolInput,
    sessionId: ctx.sessionId,
  }
  let result = await client.callTool(cfg.mcpServer, cfg.mcpTool, callParams)
  // A dropped transport (or an expired HTTP session) makes the first call
  // return an error even though the server is fine. Reconnect and try once
  // more; a real tool error leaves the connection healthy and is not retried,
  // so an idempotent guard is not run twice on an ordinary failure. If the
  // retry still fails, the original failure policy (`onFailure: "block"` by
  // default for PreToolUse guards) decides what happens (CC 2.1.354-069/128).
  if (result.isError) {
    const status = client.getConnection(cfg.mcpServer)?.status
    if (status === 'error' || status === 'disconnected') {
      try {
        await client.reconnect(cfg.mcpServer)
        if (await client.waitUntilReady(cfg.mcpServer)) {
          result = await client.callTool(cfg.mcpServer, cfg.mcpTool, callParams)
        }
      } catch {
        // Best effort: keep the original error result for the failure policy.
      }
    }
  }
  const body = mcpResultText(result)

  if (result.isError) {
    return failureResult(
      cfg,
      ctx,
      `MCP hook error (${cfg.mcpServer}/${cfg.mcpTool}): ${body.slice(0, 2000)}`,
      body.slice(0, 2000) || 'MCP tool returned an error',
    )
  }

  const parsed = parseHookStdout(body, ctx, { allowPlainText: true })
  const decided =
    !parsed.allowed ||
    parsed.additionalContext !== undefined ||
    parsed.permissionDecision !== undefined ||
    parsed.modifiedInput !== undefined

  // Nothing in the hook contract matched, so the tool answered in prose: that
  // answer is the context this hook contributes, not a silent no-op.
  return decided ? parsed : { allowed: true, additionalContext: body.slice(0, 2000) || undefined }
}

/** The text an MCP tool call returned; non-text parts carry no message for a hook. */
function mcpResultText(result: ToolCallResult): string {
  return result.content
    .map((part) => part.text ?? '')
    .filter(Boolean)
    .join('\n')
}
