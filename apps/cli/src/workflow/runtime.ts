import vm from 'node:vm'
import { createSandbox, sealValue } from './sandbox'
import { createJournal, appendJournal, loadJournal, loadScript } from './journal'
import { createBudget } from './budget'
import { workflowAgent } from './primitives/agent'
import { parallel } from './primitives/parallel'
import { pipeline } from './primitives/pipeline'
import { phase as phasePrimitive } from './primitives/phase'
import { getEventBus } from './event-bus'
import { verify, judge } from './primitives/verify'
import { loopUntilConvergence } from './primitives/loop'
import type { ProviderRegistry } from '../providers/registry'
import type { QueryEngine } from '../core/engine'

export interface WorkflowRunResult {
  runId: string
  result: unknown
  journalEntries: number
  /** Number of agent() calls served from cache (only set when resumeFromRunId is used). */
  cacheHits: number
  /** Number of agent() calls executed live (only set when resumeFromRunId is used). */
  cacheMisses: number
}

/**
 * Generate a cache key for an agent() call.
 * Uses prompt + deterministic subset of opts.
 */
function agentCacheKey(prompt: string, opts: Record<string, unknown> = {}): string {
  const relevant = {
    prompt,
    label: opts.label,
    phase: opts.phase,
    model: opts.model,
    provider: opts.provider,
  }
  return JSON.stringify(relevant)
}

/**
 * Execute a workflow script string.
 *
 * When `resumeFromRunId` is provided:
 *   - Loads the journal from the prior run
 *   - Compares the current script against the saved script
 *   - Builds a cache from prior agent() results (keyed by prompt+opts)
 *   - New agent() calls that match the cache return the cached result
 *   - New/changed agent() calls execute live and append to the journal
 *   - Returns cacheHits and cacheMisses counts
 *
 * The sandbox blocks non-deterministic APIs (Date.now, Math.random) to make
 * this deterministic replay possible. Scripts execute inside a node:vm.Context
 * that blocks sandbox escape vectors (eval, Function, import, require, process, etc.).
 */
export async function runWorkflow(
  script: string,
  engine: QueryEngine,
  args: unknown = {},
  budgetTotal: number | null = null,
  resumeFromRunId?: string,
): Promise<WorkflowRunResult> {
  let runId: string
  let cacheHits = 0
  let cacheMisses = 0

  // ── Resume mode: load prior journal, build cache ──
  let resultCache: Map<string, unknown> | null = null
  if (resumeFromRunId) {
    const savedScript = loadScript(resumeFromRunId)
    if (savedScript && savedScript !== script) {
      // Script changed — warn but proceed (cache may have stale entries)
      process.stderr.write(
        `[workflow] ⚠ Script differs from saved run "${resumeFromRunId}". ` +
          `Cache may contain stale entries for changed agent calls.\n`,
      )
    }

    const priorEntries = loadJournal(resumeFromRunId)
    if (priorEntries.length === 0) {
      process.stderr.write(
        `[workflow] ⚠ No journal entries found for run "${resumeFromRunId}". Proceeding without cache.\n`,
      )
    } else {
      resultCache = new Map()
      for (const entry of priorEntries) {
        if (entry.type === 'agent' && entry.prompt && entry.result !== undefined) {
          const key = agentCacheKey(entry.prompt, entry.opts || {})
          resultCache.set(key, entry.result)
        }
      }
    }

    // Re-use the existing run directory for appending
    runId = resumeFromRunId
  } else {
    runId = `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    createJournal(runId, script)
  }

  const bus = getEventBus()
  bus.startRun(runId)

  const registry: ProviderRegistry = engine.getRegistry()
  const toolRegistry = engine.getTools()
  const permission = engine.getPermission()
  const llm = engine.getLlm()

  const budget = createBudget(budgetTotal)

  /**
   * Running agent calls by id, so the script can stop **one** of them.
   *
   * A Set per id because labels are script-chosen and two live calls may share
   * one (a fan-out with the same `label`); stopping an id stops all of them.
   * The controller is registered synchronously inside `runAgent` — before its
   * first `await` — so `const p = agent(...); stopAgent('x')` works even though
   * the call has not yielded yet.
   */
  const runningAgents = new Map<string, Set<AbortController>>()

  // Wrap primitives with journal recording + cache support
  const runAgent = async (prompt: string, opts?: Record<string, unknown>) => {
    // Check cache first
    if (resultCache) {
      const key = agentCacheKey(prompt, opts || {})
      if (resultCache.has(key)) {
        cacheHits++
        return resultCache.get(key)!
      }
    }
    cacheMisses++

    const agentId = (opts?.label as string) || `agent-${cacheMisses}`
    const phase = (opts?.phase as string) || 'default'
    const startTime = Date.now()

    const controller = new AbortController()
    const controllers = runningAgents.get(agentId) ?? new Set<AbortController>()
    controllers.add(controller)
    runningAgents.set(agentId, controllers)

    bus.emitEvent({ type: 'agent:start', agentId, label: agentId, phase })

    let result: unknown
    try {
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      result = await workflowAgent(
        prompt,
        registry,
        toolRegistry,
        {
          ...(opts || {}),
          permissionSystem: permission,
          services: engine.getSubAgentServices(),
          // Stub engines (the Workflow tool's, older tests) may predate this
          // accessor; a missing write tap must not fail the whole run.
          toolContext:
            typeof engine.getToolContext === 'function' ? engine.getToolContext() : undefined,
          signal: controller.signal,
        } as Record<string, unknown>,
        llm,
      )
    } catch (err) {
      // A failed call is still a call: it gets the same start/end pair and a journal
      // entry, so the run reads as "this agent failed" rather than as a run that
      // silently never mentioned it. The message goes in `error`, not `result` —
      // the resume cache replays on `result !== undefined`.
      const message = err instanceof Error ? err.message : String(err)
      bus.emitEvent({
        type: 'agent:end',
        agentId,
        label: agentId,
        success: false,
        durationMs: Date.now() - startTime,
      })
      bus.emitEvent({ type: 'error', agentId, message })
      appendJournal(runId, {
        type: 'agent',
        prompt,
        opts: opts as Record<string, unknown> | undefined,
        error: message,
      })
      // Still rethrow: a script that awaits this call must see the rejection, and
      // the catch below turns it into the run's own error message.
      throw err
    } finally {
      controllers.delete(controller)
      if (controllers.size === 0) runningAgents.delete(agentId)
    }

    const durationMs = Date.now() - startTime
    bus.emitEvent({ type: 'agent:end', agentId, label: agentId, success: true, durationMs })

    appendJournal(runId, {
      type: 'agent',
      prompt,
      opts: opts as Record<string, unknown> | undefined,
      result,
    })
    return result
  }

  /**
   * The `agent` the sandbox script sees.
   *
   * Not `async`, because the promise it returns needs a handler attached before it
   * leaves this function. A script that calls `agent(...)` **without awaiting it** —
   * a fire-and-forget fan-out, or `agent('A'); await agent('B')` — leaves the
   * rejection unhandled in the host realm, and the crash reporter is installed
   * unconditionally, so `handleFatal` ends the process: one un-awaited call and the
   * CLI exits with a message about unhandled rejections in a workflow script.
   *
   * Attaching the handler here marks the rejection handled **without swallowing it**:
   * the promise returned to the script is the same one, so `await agent(...)` still
   * throws into the script's own `try`. What changes is only the case where nobody is
   * listening — that case now belongs to the run (journal + `error` event, both
   * written by `runAgent`), not to the process.
   */
  const agent = (prompt: string, opts?: Record<string, unknown>) => {
    const pending = runAgent(prompt, opts)
    pending.catch(() => {})
    return pending
  }

  /**
   * Abort the agent(s) running under `id` (the `label` given to `agent()`), and
   * leave every other call untouched. Returns how many live calls were stopped,
   * so a script can tell "stopped it" from "it had already finished".
   *
   * The abort surfaces as a rejected `agent()` promise (`AbortError`) — a script
   * that awaited it sees the rejection, and one that fire-and-forgot gets the
   * run's journal/error handling for free. There is no path from here to "the
   * whole workflow stops": that is the point of this being per-call.
   */
  const stopAgent = (id: string): number => {
    const controllers = runningAgents.get(id)
    if (!controllers) return 0
    let stopped = 0
    for (const controller of controllers) {
      if (!controller.signal.aborted) {
        controller.abort()
        stopped++
      }
    }
    return stopped
  }

  const wrappedPhase = (title: string) => {
    phasePrimitive(title)
    bus.emitEvent({ type: 'phase:start', phase: title, timestamp: Date.now() })
    appendJournal(runId, { type: 'phase', message: title })
  }

  const log = (message: string) => {
    bus.emitEvent({ type: 'log', message })
    appendJournal(runId, { type: 'log', message })
  }

  // Build the script wrapper
  const wrappedScript = `
    (async () => {
      ${script}
    })()
  `

  // Execute in a node:vm context (deterministic replay; NOT a security boundary).
  const vmScript = new vm.Script(wrappedScript, { filename: 'workflow.js' })
  const sandboxCtx = createSandbox(args, budget)

  // Inject primitives into the context (sealed so their constructor chain
  // can't reach host globals via `fn.constructor('return process')()`).
  sandboxCtx.agent = sealValue(agent)
  sandboxCtx.stopAgent = sealValue(stopAgent)
  sandboxCtx.parallel = sealValue(parallel)
  sandboxCtx.pipeline = sealValue(pipeline)
  // verify()/judge() fan out their own agent calls, so they need the run's agent
  // too. Handing them the bare primitive would put those calls outside the
  // journal and the resume cache: a resumed run would replay every agent() it
  // can see and then silently re-run all of verify's skeptics and judge's scores.
  sandboxCtx.verify = sealValue((finding: unknown, opts: Record<string, unknown> = {}) =>
    verify(finding, { ...opts, agent } as Parameters<typeof verify>[1]),
  )
  sandboxCtx.judge = sealValue((attempts: unknown[], opts: Record<string, unknown> = {}) =>
    judge(attempts, { ...opts, agent } as Parameters<typeof judge>[1]),
  )
  sandboxCtx.loopUntilConvergence = sealValue(loopUntilConvergence)
  sandboxCtx.phase = sealValue(wrappedPhase)
  sandboxCtx.log = sealValue(log)

  let result: unknown
  try {
    result = await vmScript.runInContext(sandboxCtx, { timeout: 120_000 })

    bus.emitEvent({
      type: 'done',
      runId,
      totalAgents: cacheMisses,
      cacheHits,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    bus.emitEvent({ type: 'error', message })
    throw new Error(
      `Workflow script execution failed: ${message}\n\n` +
        `This is likely a bug in the workflow script, not in Mipham Code itself. ` +
        `Check the script for syntax errors, undefined references, or unhandled promise rejections.`,
    )
  }

  // Count journal entries from state
  const priorEntries = loadJournal(runId)
  const journalEntries = priorEntries.length

  return { runId, result, journalEntries, cacheHits, cacheMisses }
}
