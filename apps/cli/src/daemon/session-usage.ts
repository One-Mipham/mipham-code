/**
 * What a daemon session has spent, for the REST detail endpoint.
 *
 * Usage lives in the live engine's in-memory tracker (and the per-session cost
 * ledger next to it). Both are created with the engine and dropped when the
 * WorkerPool evicts an idle one, so "no engine in this process" is a real
 * answer — not zero. The detail GET must not build an engine just to answer:
 * that would load config and tools as a side effect of a read.
 */

import type { BudgetStatus } from '../core/budget'
import type { ToolUsage, UsageSummary } from '../core/usage-tracker'
import { foldUsageSnapshots } from '../core/audit-export'
import { readDaemonSessionLog } from './session-audit'

export interface SessionUsageSnapshot {
  available: boolean
  /** Why there is nothing to report — only present when `available` is false. */
  reason?: string
  /** The boundary of these numbers, stated wherever they are present. */
  scope?: string
  tokens?: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    estimated: number
  }
  tools?: Record<string, ToolUsage>
  /** `null` = no cap configured; an object = the live per-session ledger. */
  budget?: BudgetStatus | null
}

/** The slice of `QueryEngine` this module reads. Structural, so tests need no engine. */
export interface UsageSource {
  getUsageTracker(): { getSummary(): UsageSummary }
  getBudgetStatus(): BudgetStatus | undefined
}

const SCOPE =
  'in-memory for this engine — resets when the engine is rebuilt (idle eviction) or the daemon restarts'

const DISK_SCOPE =
  'on-disk daemon session log — survives engine eviction and restarts; usage is written ' +
  'when each turn finishes (errors and interrupts included) and summed across engine ' +
  'generations. The per-session cost ' +
  'budget is an in-memory ledger and is not recorded there, so no budget state is reported.'

const NO_ENGINE =
  'no engine is live for this session in this process — usage is tracked in memory and ' +
  'written to the on-disk log when each turn finishes, and neither source has any usage ' +
  'snapshots for this session'

/** Default scan budget for one `GET /sessions?usage=1` call, in bytes. */
export const LIST_USAGE_DISK_BUDGET_BYTES = 8 * 1024 * 1024

const LIST_BUDGET_SPENT =
  'not read: the list usage scan budget is exhausted — ask for the session detail ' +
  '(GET /api/v1/sessions/:id) instead; its usage is not zero'

/** The disk read plus how many bytes it actually cost. */
export interface DiskUsageRead {
  snapshot: SessionUsageSnapshot
  bytesRead: number
}

/**
 * Read one session's usage from its on-disk snapshots, optionally within a byte
 * cap. The cap matters for the list endpoint, where one call may touch many
 * sessions: the caller passes what is left of a shared budget and subtracts
 * `bytesRead`. A log over the cap is not read at all (that is why `bytesRead` is
 * 0), so the remaining budget is not charged for a refusal.
 */
export function sessionUsageFromDisk(sessionId: string, maxBytes?: number): DiskUsageRead {
  const disk = readDaemonSessionLog(sessionId, maxBytes === undefined ? {} : { maxBytes })
  if (disk.error !== undefined) {
    return {
      snapshot: {
        available: false,
        reason:
          'no engine is live for this session in this process, and the on-disk session ' +
          `log could not be read: ${disk.error}`,
      },
      bytesRead: disk.bytesRead,
    }
  }
  const folded = foldUsageSnapshots(disk.events)
  if (!folded) {
    return { snapshot: { available: false, reason: NO_ENGINE }, bytesRead: disk.bytesRead }
  }
  const summary = folded.usage
  return {
    snapshot: {
      available: true,
      scope: DISK_SCOPE,
      tokens: {
        input: summary.apiInputTokens,
        output: summary.apiOutputTokens,
        cacheRead: summary.apiCacheReadTokens,
        cacheWrite: summary.apiCacheWriteTokens,
        estimated: summary.estimatedTokens,
      },
      tools: summary.tools,
      // No `budget`: the ledger is in memory. `null` would mean "no cap configured".
    },
    bytesRead: disk.bytesRead,
  }
}

/**
 * Attach `usage` to every session row of the list endpoint.
 *
 * Live engines answer from memory (free). The rest are read from disk **in list
 * order, against one shared byte budget**: a daemon with many idle sessions must
 * not turn one list call into hundreds of megabytes of synchronous reads. When
 * the budget is spent, later rows say they were not read — never that they spent
 * zero.
 */
export function attachListUsage<T extends { id: string }>(
  sessions: T[],
  opts: {
    engineFor(sessionId: string): UsageSource | undefined
    budgetBytes: number
  },
): Array<T & { usage: SessionUsageSnapshot }> {
  let remaining = opts.budgetBytes
  return sessions.map((session) => {
    const engine = opts.engineFor(session.id)
    if (engine) return { ...session, usage: sessionUsage(engine, session.id) }
    if (remaining <= 0)
      return { ...session, usage: { available: false, reason: LIST_BUDGET_SPENT } }
    const read = sessionUsageFromDisk(session.id, remaining)
    remaining -= read.bytesRead
    return { ...session, usage: read.snapshot }
  })
}

export function sessionUsage(
  engine: UsageSource | undefined,
  /**
   * Needed for the on-disk fallback. Optional so callers that only have an engine
   * keep working; without it a missing engine still reports the live boundary.
   */
  sessionId?: string,
): SessionUsageSnapshot {
  if (!engine && sessionId !== undefined) return sessionUsageFromDisk(sessionId).snapshot

  if (!engine) return { available: false, reason: NO_ENGINE }

  const summary = engine.getUsageTracker().getSummary()
  return {
    available: true,
    scope: SCOPE,
    tokens: {
      input: summary.apiInputTokens,
      output: summary.apiOutputTokens,
      cacheRead: summary.apiCacheReadTokens,
      cacheWrite: summary.apiCacheWriteTokens,
      estimated: summary.estimatedTokens,
    },
    tools: summary.tools,
    budget: engine.getBudgetStatus() ?? null,
  }
}
