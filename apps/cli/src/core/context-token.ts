import type { Message } from '../shared/index.ts'

export interface CacheStatus {
  totalMessages: number
  cachedMessages: number
  cachedTokens: number
  uncachedTokens: number
}

export interface CacheTracker {
  /** Returns true if the message is currently held in the provider's prompt cache. */
  isInCache(msg: Message): boolean
  /** Returns a snapshot of the cache state for metrics / logging. */
  getStatus(): CacheStatus
  /** Record the set of messages currently held in the provider prompt cache. */
  markCached?(messages: Message[]): void
  /** Clear the tracker state (does NOT evict from provider cache). */
  invalidate(): void
}

/**
 * A no-op cache tracker for use when prompt caching is unavailable or disabled.
 * Every message reports as uncached, so microcompaction always considers savings.
 */
export class NoopCacheTracker implements CacheTracker {
  private messageCount = 0

  isInCache(_msg: Message): boolean {
    return false
  }

  getStatus(): CacheStatus {
    return {
      totalMessages: this.messageCount,
      cachedMessages: 0,
      cachedTokens: 0,
      uncachedTokens: 0,
    }
  }

  /** Register a batch of messages for status tracking. */
  track(messages: Message[]): void {
    this.messageCount = messages.length
  }

  markCached(_messages: Message[]): void {
    // No-op — prompt caching is disabled with this tracker.
  }

  invalidate(): void {
    this.messageCount = 0
  }
}

/**
 * Tracks which messages are currently held in the provider's prompt cache.
 * The engine informs it of the cached prefix after each successful request
 * (Anthropic caches "all messages except the newest"; DeepSeek/OpenAI auto-cache
 * the same prefix). Object-identity based, so it stays valid across the
 * ContextManager's shallow-copied message arrays.
 */
export class PrefixCacheTracker implements CacheTracker {
  private cachedMessages = new WeakSet<Message>()
  private cachedCount = 0
  private cachedTokens = 0

  markCached(messages: Message[]): void {
    this.cachedMessages = new WeakSet(messages)
    this.cachedCount = messages.length
    this.cachedTokens = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0)
  }

  isInCache(msg: Message): boolean {
    return this.cachedMessages.has(msg)
  }

  getStatus(): CacheStatus {
    return {
      totalMessages: this.cachedCount,
      cachedMessages: this.cachedCount,
      cachedTokens: this.cachedTokens,
      uncachedTokens: 0,
    }
  }

  invalidate(): void {
    this.cachedMessages = new WeakSet()
    this.cachedCount = 0
    this.cachedTokens = 0
  }
}

/**
 * Flat per-image estimate. A real image is billed by dimensions (roughly
 * `width * height / 750`), which the estimator cannot see here — but the
 * alternative is counting the base64 payload as prose, where one 1 MB
 * screenshot reads as ~250k tokens and compacts the conversation immediately.
 * Under-estimating by ~1.6k per image is bounded; over-counting is not.
 */
export const IMAGE_TOKEN_ESTIMATE = 1_600

/**
 * Estimate the token count for a single message.
 *
 * Uses the same character-class-aware heuristic as ContextManager.estimateTokens():
 *   - CJK / emoji: ~1.5 chars per token
 *   - Other scripts: ~4 chars per token
 *
 * Images contribute {@link IMAGE_TOKEN_ESTIMATE} each, never their base64.
 */
export function estimateMessageTokens(msg: Message): number {
  const { text, images } = extractMessageText(msg)
  return estimateStringTokens(text) + images * IMAGE_TOKEN_ESTIMATE
}

function extractMessageText(msg: Message): { text: string; images: number } {
  if (typeof msg.content === 'string') {
    return { text: msg.content, images: 0 }
  }
  if (Array.isArray(msg.content)) {
    let images = 0
    const text = msg.content
      .map((block) => {
        if (block && typeof block === 'object') {
          const b = block as unknown as Record<string, unknown>
          if (b.type === 'text') return String(b.text ?? '')
          if (b.type === 'tool_use') return JSON.stringify(b.input ?? {})
          if (b.type === 'tool_result') {
            const toolImages = b.images
            if (Array.isArray(toolImages)) images += toolImages.length
            return String(b.content ?? '')
          }
          if (b.type === 'image_url') {
            images++
            return ''
          }
        }
        return ''
      })
      .join(' ')
    return { text, images }
  }
  return { text: '', images: 0 }
}

/**
 * A run of at least this many non-space ASCII characters, with at least
 * `DENSE_DISTINCT` distinct characters in it, is treated as encoded or
 * unbroken payload (base64, hex, minified JSON, a single-line SVG) — text a
 * BPE tokenizer splits at roughly 1.5–3 characters per token rather than the
 * ~4 that prose and code average.
 *
 * Both halves matter:
 *  - the length threshold keeps ordinary identifiers (`some_long_function_name`)
 *    in the prose bucket;
 *  - the distinct-character threshold keeps `'A'.repeat(400)` there too — a
 *    filler run of one repeated character merges into very few tokens, and
 *    charging it as dense would overestimate by an order of magnitude.
 *
 * The divisor (`dense / 2`) is a deliberately conservative lower bound, not a
 * measurement: this repository has no tokenizer, and the direction that matters
 * is under-estimation (a request that is longer than the budget claimed). Being
 * wrong the other way only compacts a little early.
 */
const DENSE_RUN_MIN = 40
const DENSE_DISTINCT = 8

/**
 * Estimate the token count for a text string.
 *
 * Character-class heuristic:
 *   - CJK / emoji: ~1.5 chars per token
 *   - dense ASCII runs (see above): ~2 chars per token
 *   - everything else (Latin, Cyrillic, Arabic, whitespace, short code): ~4
 */
export function estimateStringTokens(text: string): number {
  if (!text) return 0

  let cjk = 0
  let latin = 0
  let dense = 0
  let runLength = 0
  const runChars = new Set<string>()
  const flushRun = (): void => {
    if (runLength >= DENSE_RUN_MIN && runChars.size >= DENSE_DISTINCT) {
      dense += runLength
      latin -= runLength
    }
    runLength = 0
    runChars.clear()
  }

  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    // CJK Unified Ideographs, Hangul, Kana, CJK Extensions, fullwidth forms
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified
      (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Ext-A
      (cp >= 0x20000 && cp <= 0x2a6df) || // CJK Ext-B
      (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
      (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana + Katakana
      (cp >= 0xff01 && cp <= 0xff60) || // Fullwidth
      (cp >= 0x1f300 && cp <= 0x1f9ff) // Emoji / pictographs
    ) {
      flushRun()
      cjk++
    } else if (cp > 0x7f) {
      flushRun()
      latin++
    } else {
      latin++
      // Whitespace ends a run but still counts as loose text, exactly as before.
      if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d || cp === 0x0b || cp === 0x0c) {
        flushRun()
      } else {
        runLength++
        if (runChars.size < DENSE_DISTINCT) runChars.add(ch)
      }
    }
  }
  flushRun()

  return Math.max(1, Math.ceil(cjk / 1.5 + latin / 4 + dense / 2))
}
