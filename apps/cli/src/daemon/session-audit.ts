/**
 * A daemon session's audit trail, in the same shape as the CLI's `/audit export`.
 *
 * The shape is reused deliberately (`summarizeAudit`), so an operator does not
 * have to learn a second reader for the same facts. Two sources, which answer
 * different questions:
 *
 * - the **live engine** (session log + usage tracker): the complete current
 *   picture, including token usage;
 * - the **on-disk daemon session log**: survives idle eviction and restarts,
 *   and accumulates one window per engine generation. Token usage is not
 *   written to that file, so a disk-sourced report says `usage: null` /
 *   cost `unavailable` — never zeroes.
 *
 * Nothing here builds an engine: both paths are reads.
 */

import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  foldUsageSnapshots,
  rulingsInWindow,
  summarizeAudit,
  type AuditCost,
  type AuditReport,
  type AuditSessionMeta,
} from '../core/audit-export'
import { isValidEvent, type SessionEvent } from '../core/session-log'
import type { UsageSummary } from '../core/usage-tracker'
import { readClassifierRulings } from '../core/permission-audit'
import { estimateCost, loadPriceBook } from '../providers/pricing'
import { readRegularFileSync } from '../shared/regular-file'
import { PACKAGE_VERSION } from '../shared/package-info'
import { daemonSessionLogDir } from './engine-capabilities'

export interface DaemonAuditMeta {
  id: string
  name?: string
  provider: string
  model: string
  cwd: string
}

export type DaemonSessionAudit =
  | { available: false; reason: string }
  | {
      available: true
      scope: string
      audit: AuditReport
      /**
       * What the report had to leave out (e.g. unparseable lines in a torn
       * log). Present only when it happened — a report that silently got
       * shorter is worse than one that says so.
       */
      warnings?: string[]
    }

/** The slice of `QueryEngine` this module reads (structural, so tests need none). */
export interface AuditSource {
  getContext(): { getLog?(): { events(): SessionEvent[] } | undefined }
  getUsageTracker(): { getSummary(): UsageSummary }
  /** The session's cost-cap ledger, when the engine has one installed. */
  getBudgetStatus?(): import('../core/budget').BudgetStatus | undefined
}

const NO_ENGINE =
  'no engine is live for this session in this process, and no session log was found on disk ' +
  'for it — the trail is written by the engine while it runs'

const NO_LOG = 'the live engine has no session log attached, and no on-disk log was found'

const NO_EVENTS = 'the session log is empty — the session has produced no events yet'

const LIVE_SCOPE =
  'in-memory engine log and usage tracker for this process — resets when the engine is ' +
  'rebuilt (idle eviction) or the daemon restarts'

const DISK_SCOPE =
  'on-disk daemon session log — history outlives the engine; usage snapshots are written ' +
  'when each turn finishes (errors and interrupts included); a process killed mid-turn ' +
  'loses only that window'

/** Same cap as the insights reader: one pathological log must not become a huge sync read. */
const MAX_LOG_BYTES = 20 * 1024 * 1024

/** Session ids are UUIDs from the database; anything else never reaches a filename. */
const SAFE_ID = /^[A-Za-z0-9_-]+$/

export interface DiskLogInspection {
  events: SessionEvent[]
  skippedLines: number
  /**
   * Bytes actually read from disk (both generations), 0 when nothing was read.
   * A caller scanning many sessions (the list endpoint) subtracts this from a
   * shared budget — counting a file that was refused as "read" would starve the
   * sessions behind it.
   */
  bytesRead: number
  /** Unreadable / oversized / unsafe id — distinct from "the file does not exist". */
  error?: string
}

/**
 * Read one session's daemon log from disk.
 *
 * The writer rotates at a size threshold and keeps exactly one previous
 * generation, so the complete trail is `<id>.1.jsonl` followed by `<id>.jsonl`,
 * oldest first. Both are read and concatenated in that order — reading only the
 * current file would silently drop the earlier window, which is precisely the
 * part an audit is asked for.
 *
 * Skips malformed lines (a torn final line is normal when the process died
 * mid-append) but reports how many were skipped; a file that cannot be read at
 * all, or whose total is over the cap, is an error rather than a silently short
 * report.
 */
export function readDaemonSessionLog(
  sessionId: string,
  opts: { maxBytes?: number } = {},
): DiskLogInspection {
  const maxBytes = opts.maxBytes ?? MAX_LOG_BYTES
  if (!SAFE_ID.test(sessionId)) {
    return {
      events: [],
      skippedLines: 0,
      bytesRead: 0,
      error: 'session id contains characters that cannot name a log file',
    }
  }

  const dir = daemonSessionLogDir()
  // One previous generation, then the live file — the order events happened in.
  const paths = [
    join(dir, `daemon-${sessionId}.1.jsonl`),
    join(dir, `daemon-${sessionId}.jsonl`),
  ].filter((path) => existsSync(path))
  if (paths.length === 0) return { events: [], skippedLines: 0, bytesRead: 0 }

  let total = 0
  for (const path of paths) {
    try {
      total += statSync(path).size
    } catch (err) {
      return {
        events: [],
        skippedLines: 0,
        bytesRead: 0,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }
  if (total > maxBytes) {
    return {
      events: [],
      skippedLines: 0,
      bytesRead: 0,
      error: `log is ${total} bytes, above the ${maxBytes}-byte audit cap`,
    }
  }

  const events: SessionEvent[] = []
  let skippedLines = 0
  for (const path of paths) {
    const raw = readRegularFileSync(path)
    if (raw === null)
      return { events: [], skippedLines: 0, bytesRead: 0, error: `${path}: not a readable file` }
    for (const line of raw.split('\n')) {
      const text = line.trim()
      if (!text) continue
      try {
        const parsed: unknown = JSON.parse(text)
        if (isValidEvent(parsed)) events.push(parsed)
        else skippedLines++
      } catch {
        skippedLines++
      }
    }
  }
  return { events, skippedLines, bytesRead: total }
}

function reportMeta(meta: DaemonAuditMeta, now: number): AuditSessionMeta {
  return {
    id: meta.id,
    ...(meta.name !== undefined ? { name: meta.name } : {}),
    provider: meta.provider,
    model: meta.model,
    cwd: meta.cwd,
    version: PACKAGE_VERSION,
    generatedAt: new Date(now).toISOString(),
  }
}

function validTimes(events: SessionEvent[]): number[] {
  return events.map((e) => e.at).filter((at) => Number.isFinite(at) && at > 0)
}

export function sessionAudit(
  engine: AuditSource | undefined,
  meta: DaemonAuditMeta,
  now: number = Date.now(),
): DaemonSessionAudit {
  const liveLog = engine?.getContext().getLog?.()
  const liveEvents = liveLog?.events() ?? []

  // A live engine that has logged anything is the most complete source: it
  // carries usage that the on-disk file never records.
  if (engine && liveEvents.length > 0) {
    const usage = engine.getUsageTracker().getSummary()
    const budget = engine.getBudgetStatus?.()
    const loaded = loadPriceBook()
    const cost: AuditCost = loaded.error
      ? { kind: 'file-error', error: loaded.error }
      : estimateCost(loaded.book, meta.provider, meta.model, {
          inputTokens: usage.apiInputTokens,
          outputTokens: usage.apiOutputTokens,
          cacheReadTokens: usage.apiCacheReadTokens,
          cacheWriteTokens: usage.apiCacheWriteTokens,
        })
    const times = validTimes(liveEvents)
    const firstAt = times.length > 0 ? Math.min(...times) : now
    return {
      available: true,
      scope: LIVE_SCOPE,
      audit: summarizeAudit({
        events: liveEvents,
        // The ledger is machine-wide; with no usable timestamp nothing can be
        // attributed to this session, so nothing is claimed.
        rulings: times.length > 0 ? rulingsInWindow(readClassifierRulings(), firstAt, now) : [],
        usage,
        cost,
        // The ledger is in memory; a disk-sourced report has none to show.
        ...(budget ? { budget } : {}),
        meta: reportMeta(meta, now),
      }),
    }
  }

  // No live events — fall back to the on-disk trail, which may hold previous
  // engine generations' windows.
  const disk = readDaemonSessionLog(meta.id)
  if (disk.error !== undefined) {
    return { available: false, reason: `could not read the daemon session log: ${disk.error}` }
  }
  if (disk.events.length > 0) {
    const times = validTimes(disk.events)
    const firstAt = times.length > 0 ? Math.min(...times) : now
    const lastAt = times.length > 0 ? Math.max(...times) : now
    // Usage snapshots are cumulative per engine generation; take the last of
    // each and sum. No snapshots at all ⇒ this log never measured usage, and the
    // report says so instead of printing zeroes.
    const folded = foldUsageSnapshots(disk.events)
    let cost: AuditCost
    if (!folded) {
      cost = {
        kind: 'unavailable',
        reason: 'the session log carries no usage snapshots (written when each turn finishes)',
      }
    } else {
      const loaded = loadPriceBook()
      cost = loaded.error
        ? { kind: 'file-error', error: loaded.error }
        : estimateCost(loaded.book, meta.provider, meta.model, {
            inputTokens: folded.usage.apiInputTokens,
            outputTokens: folded.usage.apiOutputTokens,
            cacheReadTokens: folded.usage.apiCacheReadTokens,
            cacheWriteTokens: folded.usage.apiCacheWriteTokens,
          })
    }
    const warnings: string[] = []
    if (disk.skippedLines > 0) {
      warnings.push(
        `${disk.skippedLines} malformed line(s) in the daemon session log were skipped ` +
          `— the report covers only the lines that parsed`,
      )
    }
    if (folded && folded.measuredGenerations < folded.generations) {
      warnings.push(
        `usage covers ${folded.measuredGenerations} of ${folded.generations} engine ` +
          `generations — a generation that never finished a turn (or was killed mid-turn) ` +
          `left no snapshot`,
      )
    }
    return {
      available: true,
      scope: DISK_SCOPE,
      ...(warnings.length > 0 ? { warnings } : {}),
      audit: summarizeAudit({
        events: disk.events,
        // Window ends at the last logged event, not "now": this session has no
        // live engine, so later rulings belong to something else.
        rulings: times.length > 0 ? rulingsInWindow(readClassifierRulings(), firstAt, lastAt) : [],
        usage: folded?.usage ?? null,
        cost,
        meta: reportMeta(meta, now),
      }),
    }
  }

  if (!engine) return { available: false, reason: NO_ENGINE }
  if (!liveLog) return { available: false, reason: NO_LOG }
  return { available: false, reason: NO_EVENTS }
}
