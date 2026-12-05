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
  'once per completed turn and summed across engine generations. The per-session cost ' +
  'budget is an in-memory ledger and is not recorded there, so no budget state is reported.'

const NO_ENGINE =
  'no engine is live for this session in this process — usage is tracked in memory and ' +
  'written to the on-disk log once per completed turn, and neither source has any usage ' +
  'snapshots for this session'

export function sessionUsage(
  engine: UsageSource | undefined,
  /**
   * Needed for the on-disk fallback. Optional so callers that only have an engine
   * keep working; without it a missing engine still reports the live boundary.
   */
  sessionId?: string,
): SessionUsageSnapshot {
  if (!engine && sessionId !== undefined) {
    const disk = readDaemonSessionLog(sessionId)
    if (disk.error !== undefined) {
      return {
        available: false,
        reason:
          'no engine is live for this session in this process, and the on-disk session ' +
          `log could not be read: ${disk.error}`,
      }
    }
    const folded = foldUsageSnapshots(disk.events)
    if (folded) {
      const summary = folded.usage
      return {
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
      }
    }
  }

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
