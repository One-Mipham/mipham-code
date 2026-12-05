/**
 * `/audit export [path]` — write this session's local audit trail to JSON.
 *
 * Everything here already exists on disk or in memory; the command adds no new
 * recording. What it adds is one file that keeps the three sources apart and
 * states each one's boundary: the session log is complete, the permission ledger
 * holds classifier rulings only, and the cost is an estimate at the current
 * model's rates. Merging them into a single "trusted" number would hide exactly
 * the caveats an auditor needs to read.
 */

import { join } from 'node:path'
import type { CommandHandler } from '../ui/commands'
import {
  formatAuditSummary,
  rulingsInWindow,
  summarizeAudit,
  type AuditCost,
} from '../core/audit-export'
import { readClassifierRulings } from '../core/permission-audit'
import { estimateCost, loadPriceBook } from '../providers/pricing'
import { atomicWriteFileSync } from '../shared/atomic-write'

const REMOTE_NOTE =
  "Attached to a daemon: this covers the local CLI's session log only; " +
  "the attached session's audit trail is not in this process.\n\n"

export const auditExportCmd: CommandHandler = (ctx, args) => {
  const log = ctx.engine.getContext().getLog?.()
  const events = log?.events() ?? []
  if (events.length === 0) {
    return { content: 'No session log yet — nothing to export. Start a conversation first.' }
  }

  const times = events.map((e) => e.at).filter((at) => Number.isFinite(at) && at > 0)
  const firstAt = times.length > 0 ? Math.min(...times) : Date.now()
  const now = Date.now()

  const usage = ctx.engine.getUsageTracker().getSummary()
  const buckets = {
    inputTokens: usage.apiInputTokens,
    outputTokens: usage.apiOutputTokens,
    cacheReadTokens: usage.apiCacheReadTokens,
    cacheWriteTokens: usage.apiCacheWriteTokens,
  }
  // A book that exists but cannot be read is its own answer — do not fold it
  // into "no prices configured", which would send the user editing the wrong
  // thing.
  const loaded = loadPriceBook()
  const cost: AuditCost = loaded.error
    ? { kind: 'file-error', error: loaded.error }
    : estimateCost(loaded.book, ctx.providerId, ctx.modelId, buckets)

  const start = events.find((e) => e.type === 'session/start')
  const startCwd =
    start?.type === 'session/start' && typeof start.cwd === 'string' && start.cwd.length > 0
      ? start.cwd
      : process.cwd()
  const name = log?.getName?.()

  const report = summarizeAudit({
    events,
    // The ledger is machine-wide; only rulings inside this session's window
    // belong to this report.
    rulings: rulingsInWindow(readClassifierRulings(), firstAt, now),
    usage,
    cost,
    meta: {
      id: ctx.sessionId,
      ...(name ? { name } : {}),
      provider: ctx.providerId,
      model: ctx.modelId,
      cwd: startCwd,
      version: ctx.version,
      generatedAt: new Date(now).toISOString(),
    },
  })

  const path =
    args[0] ??
    join(process.cwd(), `mipham-audit-${new Date(now).toISOString().replace(/[:.]/g, '-')}.json`)
  // Model-generated reason text and session paths travel in this file; keep it
  // owner-only like the logs it summarizes.
  atomicWriteFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })

  return { content: (ctx.engine.isRemote ? REMOTE_NOTE : '') + formatAuditSummary(report, path) }
}
