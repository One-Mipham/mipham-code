/**
 * Session audit report — what the local logs actually answer.
 *
 * Three sources, each with a different guarantee, and the report keeps them
 * apart instead of averaging them into one "trust me" number:
 *   - the session JSONL: tool calls, failures, timestamps (complete for this
 *     session, because the engine logs every model-visible event);
 *   - `~/.mipham/permission-audit.jsonl`: classifier rulings only — manual
 *     approvals/denials never reached that ledger;
 *   - the in-memory usage tracker: four token buckets, priced against the
 *     user's own `pricing.json` at the **current** model's rates (the same
 *     caveat `/cost` states).
 *
 * No tool inputs or message text are copied into the report. The ledger's
 * `reason` is the one model-generated sentence that travels, exactly as it is
 * stored on disk.
 */

import { createHash } from 'node:crypto'
import { interruptedCallNotice, type SessionEvent } from './session-log'
import type { ClassifierRulingRecord } from './permission-audit'
import type { CostResult } from '../providers/pricing'
import type { BudgetStatus } from './budget'
import type { UsageSummary } from './usage-tracker'

export type AuditCost =
  | CostResult
  | { kind: 'file-error'; error: string }
  /**
   * The source did not measure usage at all (e.g. a report rebuilt from a
   * session log on disk, whose token counts were never written there). Distinct
   * from `no-price`: that one has usage and lacks a rate.
   */
  | { kind: 'unavailable'; reason?: string }

export interface AuditSessionMeta {
  id: string
  name?: string
  provider: string
  model: string
  cwd: string
  version: string
  generatedAt: string
}

export interface AuditReport {
  format: 'mipham-audit/v1'
  session: AuditSessionMeta & {
    startedAt: string | null
    endedAt: string | null
    events: number
    permissionMode: string | null
  }
  messages: { user: number; assistant: number }
  tools: {
    calls: number
    failures: number
    /** Results the log marks "outcome unknown" (in-flight when the process died). */
    unknownOutcome: number
    byName: Array<{ name: string; calls: number; failures: number }>
  }
  permission: {
    ledger: string
    /** Stated in the report so a reader does not take it for a full approval log. */
    note: string
    rulings: ClassifierRulingRecord[]
  }
  /**
   * The session's change receipt: what it mutated, and which of those mutations
   * it can undo. `rewinds` restores conversation state; `compactions` rewrites
   * it and is **not** a rollback — the two are counted apart for that reason.
   */
  changes: {
    fileWrites: number
    rewinds: number
    compactions: number
  }
  /**
   * Context injected into the model, by source (`rules`, `lsp-diagnostics`,
   * `agent:*`, …). The text itself is never copied — only a digest, so a reader
   * can tell whether the same rules stayed in force or changed mid-session.
   */
  instructions: AuditInstructionSummary[]
  /** `null` = this source never measured usage — not the same as measured zero. */
  usage: UsageSummary | null
  cost: AuditCost
  /**
   * The session's cost-cap ledger, when the source has one. Omitted — not
   * `null` — when it does not: the ledger is in memory, so a report rebuilt from
   * the on-disk log has no cap state to report, and that is not "no cap".
   */
  budget?: BudgetStatus
}

const PERMISSION_LEDGER_NOTE =
  'classifier rulings only — manual approvals and denials are not recorded in this ledger'

/**
 * The ledger is machine-wide; a report is for one session. A ruling whose
 * timestamp cannot be parsed is left out — placing it in this session would be
 * a claim the ledger does not support.
 */
export function rulingsInWindow(
  rulings: ClassifierRulingRecord[],
  fromMs: number,
  toMs: number,
): ClassifierRulingRecord[] {
  return rulings.filter((r) => {
    const at = Date.parse(r.at)
    return Number.isFinite(at) && at >= fromMs && at <= toMs
  })
}

export interface AuditInstructionSummary {
  source: string
  injections: number
  /** sha256 (first 16 hex) of the most recent injected text. */
  digest: string
  /** Distinct digests seen for this source; `> 1` means the text changed mid-session. */
  variants: number
}

export interface FoldedUsage {
  usage: UsageSummary
  /** Engine generations that wrote at least one snapshot. */
  measuredGenerations: number
  /** Engine generations the log shows (one `session/start` each). */
  generations: number
}

function emptyUsage(): UsageSummary {
  return {
    apiInputTokens: 0,
    apiOutputTokens: 0,
    apiCacheReadTokens: 0,
    apiCacheWriteTokens: 0,
    estimatedTokens: 0,
    tools: {},
  }
}

/** Adds one generation's summary into `total`. Disk data is untrusted — missing numbers count as 0. */
function addUsage(total: UsageSummary, s: UsageSummary): void {
  total.apiInputTokens += s.apiInputTokens || 0
  total.apiOutputTokens += s.apiOutputTokens || 0
  total.apiCacheReadTokens += s.apiCacheReadTokens || 0
  total.apiCacheWriteTokens += s.apiCacheWriteTokens || 0
  total.estimatedTokens += s.estimatedTokens || 0
  for (const [name, t] of Object.entries(s.tools ?? {})) {
    const acc = (total.tools[name] ??= { inputTokens: 0, outputTokens: 0, calls: 0 })
    acc.inputTokens += t?.inputTokens || 0
    acc.outputTokens += t?.outputTokens || 0
    acc.calls += t?.calls || 0
  }
}

/**
 * Fold the `usage/snapshot` records in a session log into one summary.
 *
 * Snapshots are **cumulative within one engine generation**, so only the last
 * one of each generation counts; generations are then summed. Summing every
 * snapshot would multiply a session's usage by its turn count.
 *
 * Returns `null` when the log carries no snapshots at all — that source did not
 * measure usage, which is not the same as measuring zero.
 */
export function foldUsageSnapshots(events: SessionEvent[]): FoldedUsage | null {
  const lastPerGeneration: UsageSummary[] = []
  let current: UsageSummary | null = null
  let generations = 0

  for (const event of events) {
    if (event.type === 'session/start') {
      generations++
      if (current) lastPerGeneration.push(current)
      current = null
    } else if (event.type === 'usage/snapshot') {
      current = event.usage
    }
  }
  if (current) lastPerGeneration.push(current)
  if (lastPerGeneration.length === 0) return null

  const usage = emptyUsage()
  for (const s of lastPerGeneration) addUsage(usage, s)
  return {
    usage,
    measuredGenerations: lastPerGeneration.length,
    // A snapshot before any `session/start` still belongs to some generation.
    generations: Math.max(generations, lastPerGeneration.length),
  }
}

const UNNAMED = '(unnamed tool)'
const UNMATCHED = '(unmatched tool)'
const WRITE_TOOLS = new Set(['Write', 'Edit', 'ApplyPatch'])

function digestText(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function summarizeAudit(input: {
  events: SessionEvent[]
  rulings: ClassifierRulingRecord[]
  usage: UsageSummary | null
  cost: AuditCost
  budget?: BudgetStatus
  meta: AuditSessionMeta
}): AuditReport {
  const byName = new Map<string, { calls: number; failures: number }>()
  const idToName = new Map<string, string>()
  const interrupted = interruptedCallNotice()

  let calls = 0
  let failures = 0
  // `usage/snapshot` records a reading, not something that happened; counting it
  // as a session event would make the number move with turn count alone.
  let activityEvents = 0
  let unknownOutcome = 0
  let userMessages = 0
  let assistantMessages = 0
  let fileWrites = 0
  let rewinds = 0
  let compactions = 0
  const injections = new Map<string, { injections: number; digests: Set<string>; last: string }>()
  let firstAt: number | null = null
  let lastAt: number | null = null
  let permissionMode: string | null = null

  const bucket = (name: string) => {
    const existing = byName.get(name)
    if (existing) return existing
    const created = { calls: 0, failures: 0 }
    byName.set(name, created)
    return created
  }

  const bumpCall = (name: unknown, id: unknown) => {
    const safeName = typeof name === 'string' && name.length > 0 ? name : UNNAMED
    calls++
    if (WRITE_TOOLS.has(safeName)) fileWrites++
    bucket(safeName).calls++
    if (typeof id === 'string' && id.length > 0) idToName.set(id, safeName)
  }

  const bumpFailure = (id: unknown) => {
    failures++
    const name = typeof id === 'string' ? idToName.get(id) : undefined
    bucket(name ?? UNMATCHED).failures++
  }

  for (const event of input.events) {
    if (event.type === 'usage/snapshot') continue
    activityEvents++
    if (Number.isFinite(event.at) && event.at > 0) {
      firstAt = firstAt === null ? event.at : Math.min(firstAt, event.at)
      lastAt = lastAt === null ? event.at : Math.max(lastAt, event.at)
    }

    switch (event.type) {
      case 'session/start': {
        if (typeof event.permissionMode === 'string') permissionMode = event.permissionMode
        break
      }
      case 'user/message': {
        userMessages++
        if (Array.isArray(event.message.content)) {
          for (const block of event.message.content) {
            if (block.type === 'tool_result' && block.is_error === true) {
              bumpFailure(block.tool_use_id)
            }
          }
        }
        break
      }
      case 'assistant/message': {
        assistantMessages++
        if (Array.isArray(event.message.content)) {
          for (const block of event.message.content) {
            if (block.type === 'tool_use') bumpCall(block.name, block.id)
          }
        }
        break
      }
      case 'tool/call':
        bumpCall(event.name, event.id)
        break
      case 'tool/outcome': {
        // Direct `tool.execute` paths (sub-agents, workflows) settle here. It
        // is still an executed call: count it, and count the failure shape the
        // same way the main loop's tool/result is counted.
        bumpCall(event.name, event.id)
        if (!event.success) {
          if (event.outcome === 'unknown') unknownOutcome++
          else bumpFailure(event.id)
        }
        break
      }
      case 'tool/result': {
        if (event.result.success === false) {
          // Synthesized on resume for calls in flight at death — not a failure.
          // `outcome` is the structured form; the string check keeps old logs
          // (written before the field existed) counted the same way.
          if (event.result.outcome === 'unknown' || event.result.content === interrupted)
            unknownOutcome++
          else bumpFailure(event.id)
        }
        break
      }
      case 'rewind':
        rewinds++
        break
      case 'compaction/summary':
      case 'compaction/rewrite':
        compactions++
        break
      case 'context/inject': {
        const text = typeof event.text === 'string' ? event.text : ''
        const digest = digestText(text)
        const entry = injections.get(event.source)
        if (entry) {
          entry.injections++
          entry.digests.add(digest)
          entry.last = digest
        } else {
          injections.set(event.source, { injections: 1, digests: new Set([digest]), last: digest })
        }
        break
      }
      default:
        break
    }
  }

  const sorted = [...byName.entries()]
    .map(([name, counts]) => ({ name, ...counts }))
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))

  return {
    format: 'mipham-audit/v1',
    session: {
      ...input.meta,
      startedAt: firstAt === null ? null : new Date(firstAt).toISOString(),
      endedAt: lastAt === null ? null : new Date(lastAt).toISOString(),
      events: activityEvents,
      permissionMode,
    },
    messages: { user: userMessages, assistant: assistantMessages },
    tools: { calls, failures, unknownOutcome, byName: sorted },
    changes: { fileWrites, rewinds, compactions },
    instructions: [...injections.entries()]
      .map(([source, entry]) => ({
        source,
        injections: entry.injections,
        digest: entry.last,
        variants: entry.digests.size,
      }))
      .sort((a, b) => b.injections - a.injections || a.source.localeCompare(b.source)),
    permission: {
      ledger: '~/.mipham/permission-audit.jsonl',
      note: PERMISSION_LEDGER_NOTE,
      rulings: input.rulings,
    },
    usage: input.usage,
    cost: input.cost,
    ...(input.budget ? { budget: input.budget } : {}),
  }
}

const CURRENCY_SYMBOLS: Record<string, string> = { USD: '$', CNY: '¥' }

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function formatCost(cost: AuditCost): string {
  switch (cost.kind) {
    case 'ok': {
      const symbol = CURRENCY_SYMBOLS[cost.currency] ?? ''
      return `Cost estimate: ≈ ${symbol}${cost.amount} (current model's rates for the whole session)`
    }
    case 'no-price':
      return 'Cost estimate: no prices configured (add rates to ~/.mipham/pricing.json)'
    case 'incomplete':
      return `Cost estimate: cannot estimate — price book is missing ${cost.missing.join(', ')}`
    case 'file-error':
      return `Cost estimate: cannot read the price file — ${cost.error}`
    case 'unavailable':
      return `Cost estimate: unavailable${cost.reason ? ` — ${cost.reason}` : ''}`
  }
}

/** Human summary printed by `/audit export`; the JSON file is the artifact. */
export function formatAuditSummary(report: AuditReport, path: string): string {
  const allowed = report.permission.rulings.filter((r) => r.verdict === 'allow').length
  const denied = report.permission.rulings.filter((r) => r.verdict === 'deny').length
  const lines = [
    `── Audit export ──`,
    `Session: ${report.session.name ? `${report.session.name} ` : ''}(${report.session.id}) · ${report.session.provider}/${report.session.model}${report.session.permissionMode ? ` · mode ${report.session.permissionMode}` : ''}`,
    `Events: ${report.session.events} · messages ${report.messages.user} user / ${report.messages.assistant} assistant`,
    `Tools: ${report.tools.calls} calls · ${report.tools.failures} failures${report.tools.unknownOutcome > 0 ? ` · ${report.tools.unknownOutcome} outcome unknown` : ''}`,
    `Changes: ${plural(report.changes.fileWrites, 'file write')} · ${plural(report.changes.rewinds, 'rewind')} · ${plural(report.changes.compactions, 'compaction')}`,
    ...(report.instructions.length > 0
      ? [`Context: ${report.instructions.map((i) => `${i.source} ×${i.injections}`).join(', ')}`]
      : []),
    `Permission: ${allowed} allowed · ${denied} denied (${report.permission.note})`,
    report.usage === null
      ? 'Usage: not measured — the source carries no usage snapshots (they are written when each turn finishes, errors and interrupts included)'
      : `Usage: input ${report.usage.apiInputTokens.toLocaleString()} · cache read ${report.usage.apiCacheReadTokens.toLocaleString()} · cache write ${report.usage.apiCacheWriteTokens.toLocaleString()} · output ${report.usage.apiOutputTokens.toLocaleString()}`,
    formatCost(report.cost),
    ...(report.budget
      ? [
          `Cost cap: ${CURRENCY_SYMBOLS[report.budget.currency] ?? ''}${report.budget.limit} · ` +
            `spent ${CURRENCY_SYMBOLS[report.budget.currency] ?? ''}${report.budget.spent} · ` +
            `remaining ${CURRENCY_SYMBOLS[report.budget.currency] ?? ''}${report.budget.remaining}` +
            (report.budget.exceeded ? ' (reached)' : ''),
        ]
      : []),
    `Wrote ${path}`,
  ]
  return lines.join('\n')
}
