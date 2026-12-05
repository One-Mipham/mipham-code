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

const NO_ENGINE =
  'no engine is live for this session in this process — usage is tracked in memory only, ' +
  'so nothing accumulates before the first prompt (or after an idle engine was evicted)'

export function sessionUsage(engine: UsageSource | undefined): SessionUsageSnapshot {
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
