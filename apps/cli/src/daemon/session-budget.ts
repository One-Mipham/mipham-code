/**
 * What a session already spent in **earlier daemon processes**.
 *
 * The per-session cost ledger is in memory; the on-disk session log carries one
 * cumulative usage snapshot when each turn finishes. Seeding the ledger from those
 * snapshots is what keeps `limits.maxCost` a bound on the *session* rather than
 * on the current process — otherwise a restart silently refunds the cap.
 *
 * The boundary is deliberate: each engine generation is priced with the
 * provider/model **its own `session/start` recorded** (that is what the tokens
 * were actually produced by), at the price book's current rates. If any
 * generation cannot be priced — missing entry, missing cache rates, currency
 * different from the cap's, or an older log with no model recorded — the whole
 * carry is refused. Seeding "the part we could price" would present an unknown
 * total as a known one; the cap would then be more generous than it claims.
 */

import type { SessionEvent } from '../core/session-log'
import type { BudgetCurrency } from '../core/budget'
import { estimateCost, type PriceBook } from '../providers/pricing'
import { readDaemonSessionLog } from './session-audit'

interface Generation {
  provider?: string
  model?: string
  /** Cumulative usage of this generation (its last snapshot). */
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number }
  hasSnapshot: boolean
}

const num = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0

export function spentBeforeThisProcess(
  sessionId: string,
  book: PriceBook,
  capCurrency: BudgetCurrency,
): number | undefined {
  const disk = readDaemonSessionLog(sessionId)
  if (disk.error !== undefined || disk.events.length === 0) return undefined

  const generations: Generation[] = []
  let current: Generation | null = null
  for (const event of disk.events as SessionEvent[]) {
    if (event.type === 'session/start') {
      if (current) generations.push(current)
      current = {
        ...(typeof event.provider === 'string' ? { provider: event.provider } : {}),
        ...(typeof event.model === 'string' ? { model: event.model } : {}),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        hasSnapshot: false,
      }
    } else if (event.type === 'usage/snapshot' && current) {
      const s = event.usage
      current.usage = {
        input: num(s?.apiInputTokens),
        output: num(s?.apiOutputTokens),
        cacheRead: num(s?.apiCacheReadTokens),
        cacheWrite: num(s?.apiCacheWriteTokens),
      }
      current.hasSnapshot = true
    }
  }
  if (current) generations.push(current)

  const measured = generations.filter((g) => g.hasSnapshot)
  if (measured.length === 0) return undefined

  let total = 0
  for (const g of measured) {
    if (g.provider === undefined || g.model === undefined) return undefined
    const cost = estimateCost(book, g.provider, g.model, {
      inputTokens: g.usage.input,
      outputTokens: g.usage.output,
      cacheReadTokens: g.usage.cacheRead,
      cacheWriteTokens: g.usage.cacheWrite,
    })
    if (cost.kind !== 'ok') return undefined
    // No FX conversion — the same rule `CostBudget.check` enforces per request.
    if (cost.currency !== capCurrency) return undefined
    total += cost.amount
  }
  return total
}
