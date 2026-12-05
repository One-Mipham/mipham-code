/**
 * `/audit export [path]` — write this session's audit trail to JSON.
 *
 * Local sessions: everything here already exists on disk or in memory; the
 * command adds no new recording. What it adds is one file that keeps the three
 * sources apart and states each one's boundary: the session log is complete,
 * the permission ledger holds classifier rulings only, and the cost is an
 * estimate at the current model's rates. Merging them into a single "trusted"
 * number would hide exactly the caveats an auditor needs to read.
 *
 * Attached sessions: the trail lives in the daemon process, so the report is
 * fetched from it (`GET /api/v1/sessions/:id/audit`) and carries the daemon's
 * own scope and warnings. A daemon that cannot answer is reported as "could not
 * read", never as "there is nothing".
 */

import { join } from 'node:path'
import type { CommandHandler } from '../ui/commands'
import {
  formatAuditSummary,
  rulingsInWindow,
  summarizeAudit,
  type AuditCost,
} from '../core/audit-export'
import type { DaemonSessionAudit } from '../daemon/session-audit'
import { readClassifierRulings } from '../core/permission-audit'
import { estimateCost, loadPriceBook } from '../providers/pricing'
import { atomicWriteFileSync } from '../shared/atomic-write'

/** What an attached CLI can ask the daemon for. Structural so tests need no web server. */
interface RemoteAuditBridge {
  fetchAuditReport?: () => Promise<
    { ok: true; data: DaemonSessionAudit } | { ok: false; error: string }
  >
}

const REMOTE_NO_BRIDGE =
  'Attached to a daemon: this CLI has no local session log for an attached session, and ' +
  "the daemon did not answer with its audit trail. The attached session's trail lives in " +
  'the daemon process.'

function defaultAuditPath(now: number): string {
  return join(
    process.cwd(),
    `mipham-audit-${new Date(now).toISOString().replace(/[:.]/g, '-')}.json`,
  )
}

/**
 * Attached mode: the trail lives in the daemon, so export the daemon's report.
 *
 * The envelope's `scope` and `warnings` travel with the summary — they are the
 * boundary of the numbers, and dropping them would leave a file that looks more
 * complete than the daemon claims it is.
 */
async function remoteAuditExport(
  bridge: RemoteAuditBridge,
  args: string[],
): Promise<{ content: string }> {
  if (typeof bridge.fetchAuditReport !== 'function') return { content: REMOTE_NO_BRIDGE }

  const result = await bridge.fetchAuditReport()
  if (!result.ok) {
    return { content: `Could not read the daemon's audit trail: ${result.error}` }
  }
  const data = result.data
  if (!data.available) {
    return { content: `The daemon has no audit trail for this session: ${data.reason}` }
  }

  const path = args[0] ?? defaultAuditPath(Date.now())
  atomicWriteFileSync(path, JSON.stringify(data.audit, null, 2) + '\n', { mode: 0o600 })
  return {
    content: [
      `Source: the daemon (${data.scope})`,
      ...(data.warnings ?? []).map((warning) => `Warning: ${warning}`),
      formatAuditSummary(data.audit, path),
    ].join('\n'),
  }
}

export const auditExportCmd: CommandHandler = async (ctx, args) => {
  const bridge = ctx.engine as unknown as { isRemote?: boolean } & RemoteAuditBridge
  if (bridge.isRemote) return remoteAuditExport(bridge, args)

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

  const budget = (
    ctx.engine as { getBudgetStatus?: () => import('../core/budget').BudgetStatus }
  ).getBudgetStatus?.()
  const report = summarizeAudit({
    events,
    // The ledger is machine-wide; only rulings inside this session's window
    // belong to this report.
    rulings: rulingsInWindow(readClassifierRulings(), firstAt, now),
    usage,
    cost,
    ...(budget ? { budget } : {}),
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

  const path = args[0] ?? defaultAuditPath(now)
  // Model-generated reason text and session paths travel in this file; keep it
  // owner-only like the logs it summarizes.
  atomicWriteFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })

  return { content: formatAuditSummary(report, path) }
}
