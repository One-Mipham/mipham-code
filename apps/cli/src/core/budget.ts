/**
 * Session cost cap.
 *
 * The cap is checked **before every model request**. A request is only sent when
 * its cost can actually be computed: an entry in the user's `~/.mipham/pricing.json`
 * for that provider/model, priced in USD, with all four token rates present.
 * Anything else is refused with the reason — a cap that cannot price a request
 * would silently fail open, and "we couldn't measure it, so it was free" is the
 * one answer a spending limit must never give.
 *
 * No FX conversion: a CNY-priced model cannot be compared to a USD cap, so it is
 * refused rather than converted at a rate this module invented.
 *
 * Overshoot is bounded to requests, not to dollars: the cost of the next request
 * is unknowable before it runs, so the cap stops the request *after* the one that
 * crosses it, and any request already in flight (the ledger is synchronous and
 * shared by the main loop and sub-agents) still reports its usage. No new request
 * starts once the ledger says the cap is reached.
 */

import { estimateCost, type PriceBook, type TokenBuckets } from '../providers/pricing'

export interface BudgetStatus {
  /** Configured cap, in USD. */
  limitUsd: number
  /** Cost attributed so far, in USD. */
  spentUsd: number
  /** `max(0, limit - spent)`. */
  remainingUsd: number
  /** Whether `spentUsd >= limitUsd`. */
  exceeded: boolean
}

/** Trim float tails without hiding tiny charges behind a fixed width. */
function usd(amount: number): string {
  if (amount === 0) return '0'
  if (amount < 0.0001) return '<0.0001'
  return String(Number(amount.toFixed(4)))
}

const SETTINGS_HINT =
  'Raise limits.maxCostUsd in ~/.mipham/settings.json (or pass --max-cost) and restart.'

export class CostBudget {
  private spent = 0

  constructor(
    private readonly limitUsd: number,
    private readonly book: PriceBook,
    /** Why the price file could not be read, when it could not. */
    private readonly bookError?: string,
  ) {}

  /**
   * `null` = the request may run. Otherwise a message explaining exactly why it
   * may not — this string reaches the user as the turn's error.
   */
  check(providerId: string, modelId: string): { message: string } | null {
    if (this.spent >= this.limitUsd) {
      return {
        message:
          `Session cost cap reached: $${usd(this.limitUsd)} allowed, $${usd(this.spent)} spent. ` +
          `No further model requests are sent. ${SETTINGS_HINT}`,
      }
    }

    const entry = this.book.providers[providerId]?.[modelId]
    if (!entry) {
      const cause = this.bookError ? ` (price file: ${this.bookError})` : ''
      return {
        message:
          `Session cost cap is set, but ${providerId}/${modelId} has no price in ` +
          `~/.mipham/pricing.json, so the cap cannot be enforced — the request was not sent. ` +
          `Add inputPerM/outputPerM/cacheReadPerM/cacheWritePerM for it, or unset ` +
          `limits.maxCostUsd${cause}.`,
      }
    }

    if (entry.currency !== 'USD') {
      return {
        message:
          `Session cost cap is set in USD, but ${providerId}/${modelId} is priced in ` +
          `${entry.currency}. Converting would need an exchange rate this CLI will not invent, ` +
          `so the request was not sent. Add a USD entry, or unset limits.maxCostUsd.`,
      }
    }

    const missing: string[] = []
    if (entry.cacheReadPerM === undefined) missing.push('cacheReadPerM')
    if (entry.cacheWritePerM === undefined) missing.push('cacheWritePerM')
    if (missing.length > 0) {
      return {
        message:
          `Session cost cap is set, but the price entry for ${providerId}/${modelId} is missing ` +
          `${missing.join(', ')}. A cap cannot bill what it cannot measure, so the request was ` +
          `not sent. Add the missing rate(s), or unset limits.maxCostUsd.`,
      }
    }

    return null
  }

  /**
   * Attribute one request's usage. The entry was validated by `check`; the guard
   * here keeps a future caller that records without checking from inventing spend.
   */
  record(providerId: string, modelId: string, usage: TokenBuckets): void {
    const result = estimateCost(this.book, providerId, modelId, usage)
    if (result.kind === 'ok') this.spent += result.amount
  }

  status(): BudgetStatus {
    return {
      limitUsd: this.limitUsd,
      spentUsd: this.spent,
      remainingUsd: Math.max(0, this.limitUsd - this.spent),
      exceeded: this.spent >= this.limitUsd,
    }
  }
}
