/**
 * A daemon session's audit trail, in the same shape as the CLI's `/audit export`.
 *
 * The shape is reused deliberately (`summarizeAudit`), so an operator does not
 * have to learn a second reader for the same facts. What differs is where the
 * data lives: the session log and the usage tracker belong to the live engine
 * and are dropped with it, so "no engine in this process" is a real answer —
 * reported as `available: false` with the reason, never as a report full of
 * zeroes that reads like "nothing happened".
 *
 * Read-only: an engine is taken from the caller's cache, never built here.
 */

import {
  rulingsInWindow,
  summarizeAudit,
  type AuditCost,
  type AuditReport,
} from '../core/audit-export'
import type { SessionEvent } from '../core/session-log'
import type { UsageSummary } from '../core/usage-tracker'
import { readClassifierRulings } from '../core/permission-audit'
import { estimateCost, loadPriceBook } from '../providers/pricing'
import { PACKAGE_VERSION } from '../shared/package-info'

export interface DaemonAuditMeta {
  id: string
  name?: string
  provider: string
  model: string
  cwd: string
}

export type DaemonSessionAudit =
  { available: false; reason: string } | { available: true; scope: string; audit: AuditReport }

/** The slice of `QueryEngine` this module reads (structural, so tests need none). */
export interface AuditSource {
  getContext(): { getLog?(): { events(): SessionEvent[] } | undefined }
  getUsageTracker(): { getSummary(): UsageSummary }
}

const NO_ENGINE =
  'no engine is live for this session in this process — the session log and usage are held ' +
  'by the engine, and an idle one is evicted; the audit trail is only readable while it lives'

const NO_LOG = 'the live engine has no session log attached, so there is no audit trail to read'

const NO_EVENTS = 'the session log is empty — the session has produced no events yet'

const SCOPE =
  'in-memory engine log and usage tracker for this process — resets when the engine is ' +
  'rebuilt (idle eviction) or the daemon restarts'

export function sessionAudit(
  engine: AuditSource | undefined,
  meta: DaemonAuditMeta,
  now: number = Date.now(),
): DaemonSessionAudit {
  if (!engine) return { available: false, reason: NO_ENGINE }

  const log = engine.getContext().getLog?.()
  if (!log) return { available: false, reason: NO_LOG }

  const events = log.events()
  if (events.length === 0) return { available: false, reason: NO_EVENTS }

  const usage = engine.getUsageTracker().getSummary()
  const loaded = loadPriceBook()
  const cost: AuditCost = loaded.error
    ? { kind: 'file-error', error: loaded.error }
    : estimateCost(loaded.book, meta.provider, meta.model, {
        inputTokens: usage.apiInputTokens,
        outputTokens: usage.apiOutputTokens,
        cacheReadTokens: usage.apiCacheReadTokens,
        cacheWriteTokens: usage.apiCacheWriteTokens,
      })

  const times = events.map((e) => e.at).filter((at) => Number.isFinite(at) && at > 0)
  const firstAt = times.length > 0 ? Math.min(...times) : now
  // The ledger is machine-wide; with no usable timestamp nothing can be
  // attributed to this session, so nothing is claimed.
  const rulings = times.length > 0 ? rulingsInWindow(readClassifierRulings(), firstAt, now) : []

  return {
    available: true,
    scope: SCOPE,
    audit: summarizeAudit({
      events,
      rulings,
      usage,
      cost,
      meta: {
        id: meta.id,
        ...(meta.name !== undefined ? { name: meta.name } : {}),
        provider: meta.provider,
        model: meta.model,
        cwd: meta.cwd,
        version: PACKAGE_VERSION,
        generatedAt: new Date(now).toISOString(),
      },
    }),
  }
}
