/**
 * Session cost cap.
 *
 * The cap is checked **before every model request**. A request is only sent when
 * its cost can actually be computed: an entry in the user's
 * `~/.mipham/pricing.json` for that provider/model, in the cap's currency, with
 * all four token rates present. Anything else is refused with the reason — a cap
 * that cannot price a request would silently fail open, and "we couldn't measure
 * it, so it was free" is the one answer a spending limit must never give.
 *
 * No FX conversion: a CNY-priced model cannot be compared to a USD cap, so it is
 * refused rather than converted at a rate this module invented. The price book's
 * currency is the user's choice (the same book drives `/cost`); the cap has to
 * name the same one.
 *
 * Overshoot is bounded to requests, not to dollars: the cost of the next request
 * is unknowable before it runs, so the cap stops the request *after* the one that
 * crosses it, and any request already in flight (the ledger is synchronous and
 * shared by the main loop and sub-agents) still reports its usage. No new request
 * starts once the ledger says the cap is reached.
 */

import { estimateCost, type PriceBook, type TokenBuckets } from '../providers/pricing'

export type BudgetCurrency = 'USD' | 'CNY'

export interface BudgetLimit {
  amount: number
  currency: BudgetCurrency
}

export interface BudgetStatus {
  /** Configured cap, in `currency`. */
  limit: number
  /** Currency the cap is denominated in; the ledger holds only this currency. */
  currency: BudgetCurrency
  /** Cost attributed so far, in `currency`. */
  spent: number
  /** `max(0, limit - spent)`. */
  remaining: number
  /** Whether `spent >= limit`. */
  exceeded: boolean
}

const SYMBOL: Record<BudgetCurrency, string> = { USD: '$', CNY: '¥' }

/** Trim float tails without hiding tiny charges behind a fixed width. */
function amount(value: number): string {
  if (value === 0) return '0'
  if (value < 0.0001) return '<0.0001'
  return String(Number(value.toFixed(4)))
}

const SETTINGS_HINT =
  'Raise limits.maxCost in ~/.mipham/settings.json (or pass --max-cost) and restart.'

export class CostBudget {
  private spent = 0

  constructor(
    private readonly limit: BudgetLimit,
    private readonly book: PriceBook,
    /** Why the price file could not be read, when it could not. */
    private readonly bookError?: string,
  ) {}

  /**
   * Carry spend recorded by an earlier process into this ledger.
   *
   * The ledger is in memory and every process starts at zero, but a session's
   * on-disk usage snapshots remember what previous processes spent. Without
   * carrying that over, restarting the daemon — or waiting for it to restart —
   * reset a cap that is supposed to bound the whole session. Only finite
   * positive amounts: a bad carry must neither inflate nor credit the cap.
   */
  seed(spent: number): void {
    if (Number.isFinite(spent) && spent > 0) this.spent += spent
  }

  /**
   * `null` = the request may run. Otherwise a message explaining exactly why it
   * may not — this string reaches the user as the turn's error.
   */
  check(providerId: string, modelId: string): { message: string } | null {
    const symbol = SYMBOL[this.limit.currency]
    if (this.spent >= this.limit.amount) {
      return {
        message:
          `Session cost cap reached: ${symbol}${amount(this.limit.amount)} allowed, ` +
          `${symbol}${amount(this.spent)} spent. No further model requests are sent. ${SETTINGS_HINT}`,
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
          `limits.maxCost${cause}.`,
      }
    }

    if (entry.currency !== this.limit.currency) {
      return {
        message:
          `Session cost cap is set in ${this.limit.currency}, but ${providerId}/${modelId} is ` +
          `priced in ${entry.currency}. Converting would need an exchange rate this CLI will not ` +
          `invent, so the request was not sent. Price the model in ${this.limit.currency}, set the ` +
          `cap in ${entry.currency}, or unset limits.maxCost.`,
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
          `not sent. Add the missing rate(s), or unset limits.maxCost.`,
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
    if (result.kind === 'ok' && result.currency === this.limit.currency) {
      this.spent += result.amount
    }
  }

  status(): BudgetStatus {
    return {
      limit: this.limit.amount,
      currency: this.limit.currency,
      spent: this.spent,
      remaining: Math.max(0, this.limit.amount - this.spent),
      exceeded: this.spent >= this.limit.amount,
    }
  }
}
