import type { ToolDefinition } from '../../shared/index.ts'
import { PACKAGE_VERSION } from '../../shared/package-info'
import { validateUrl } from '../../security/url'
import { wrapUntrustedContent } from '../../security/untrusted'

// ── In-memory cache (15-min TTL per URL) ──

/** Most characters returned in one call. Past this the caller pages with `offset`. */
const MAX_RETURN_CHARS = 100_000

/**
 * Longest URL accepted. 2,000 is the anchor RFC 7230 gives for "longer than any
 * real address"; a URL past it is a payload, not a page, and refusing it before
 * the permission prompt keeps a pathological string out of every layer below.
 */
/**
 * Header values are case-insensitive: `Text/HTML` is the same media type as
 * `text/html`, but a case-sensitive test returned the raw markup instead of
 * converting it (CC 2.1.334-087).
 */
export function isHtmlContentType(value: string | null | undefined): boolean {
  const contentType = (value || '').toLowerCase()
  return contentType.includes('text/html') || contentType.includes('application/xhtml')
}

const MAX_URL_CHARS = 2_000

/**
 * Most response-body bytes read into memory.
 *
 * `response.text()` grows the heap until the 30s abort fires, so a fast endless
 * body can reach gigabytes inside that budget — the wall clock bounds *time*,
 * not *size*. The cap bounds the size; `truncated` says the page was cut, so a
 * partial body is never reported as the whole one.
 */
const MAX_BODY_BYTES = 5 * 1024 * 1024

/** Total time budget for one WebFetch attempt (including one transient retry). */
const FETCH_TIMEOUT_MS = 30_000

/** Minimum budget left before a transient retry is worth attempting. */
const MIN_FETCH_RETRY_BUDGET_MS = 1_000

interface CappedBody {
  text: string
  truncated: boolean
}

/**
 * Read a response body up to `maxBytes`.
 *
 * Uses the stream when there is one; mock `Response`-like objects without a
 * `body` fall back to `text()` (they are bounded by construction).
 */
async function readBodyCapped(response: Response, maxBytes = MAX_BODY_BYTES): Promise<CappedBody> {
  const body = response.body
  if (!body) {
    return { text: await response.text(), truncated: false }
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const room = maxBytes - total
      if (value.byteLength > room) {
        chunks.push(value.subarray(0, room))
        total += room
        truncated = true
        break
      }
      chunks.push(value)
      total += value.byteLength
      if (total >= maxBytes) {
        truncated = true
        break
      }
    }
  } finally {
    // The stream has more (or we are done); release it either way so the
    // connection is not held open.
    void reader.cancel().catch(() => {})
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder().decode(bytes), truncated }
}

interface CacheEntry {
  content: string
  timestamp: number
  /** Is `content` the whole page, or only its first `MAX_RETURN_CHARS`? */
  complete: boolean
}

const CACHE_TTL = 15 * 60 * 1000 // 15 minutes
const cache = new Map<string, CacheEntry>()

/**
 * `complete` says whether `content` is the whole page or only its first
 * `MAX_RETURN_CHARS`. A caller asking past the end of an incomplete entry has to
 * re-fetch: answering from the cache would report "no more content" for a page
 * that has plenty, which is the same wrong answer a silently truncated read gave.
 */
function getCached(url: string, needFrom: number): CacheEntry | undefined {
  const entry = cache.get(url)
  if (!entry) return undefined
  if (Date.now() - entry.timestamp > CACHE_TTL) {
    cache.delete(url)
    return undefined
  }
  if (!entry.complete && needFrom >= entry.content.length) return undefined
  return entry
}

function setCache(url: string, content: string, complete: boolean): void {
  // Evict oldest entries if cache grows too large (max 200 URLs)
  if (cache.size >= 200) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp)
    for (let i = 0; i < 20 && oldest[i]; i++) {
      cache.delete(oldest[i]![0])
    }
  }
  cache.set(url, { content, timestamp: Date.now(), complete })
}

// ── HTTP→HTTPS upgrade ──

function upgradeToHttps(url: string): string {
  if (url.startsWith('http://')) {
    return url.replace('http://', 'https://')
  }
  return url
}

// ── HTML → Markdown conversion ──

function htmlToMarkdown(html: string, baseUrl: string): string {
  let text = html

  // Remove scripts, styles, nav, header, footer
  text = text.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
  text = text.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
  text = text.replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '')
  text = text.replace(/<header[^>]*>[\s\S]*?<\/header>/gi, '')
  text = text.replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '')

  // Convert headings
  text = text.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (_, c) => `\n# ${stripTags(c).trim()}\n`)
  text = text.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (_, c) => `\n## ${stripTags(c).trim()}\n`)
  text = text.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (_, c) => `\n### ${stripTags(c).trim()}\n`)
  text = text.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (_, c) => `\n#### ${stripTags(c).trim()}\n`)
  text = text.replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, (_, c) => `\n##### ${stripTags(c).trim()}\n`)
  text = text.replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, (_, c) => `\n###### ${stripTags(c).trim()}\n`)

  // Convert links: <a href="...">text</a> → [text](url)
  text = text.replace(/<a[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, content) => {
    const resolved = resolveUrl(href, baseUrl)
    return `[${stripTags(content).trim()}](${resolved})`
  })

  // Convert images: <img ... src="..." ...> → ![alt](url)
  text = text.replace(
    /<img[^>]*src=["']([^"']*)["'][^>]*alt=["']([^"']*)["'][^>]*\/?>/gi,
    (_, src, alt) => {
      const resolved = resolveUrl(src, baseUrl)
      return `![${alt || ''}](${resolved})`
    },
  )
  text = text.replace(/<img[^>]*src=["']([^"']*)["'][^>]*\/?>/gi, (_, src) => {
    const resolved = resolveUrl(src, baseUrl)
    return `![](${resolved})`
  })

  // Convert lists
  text = text.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, c) => `- ${stripTags(c).trim()}\n`)
  text = text.replace(/<\/ul>/gi, '\n')
  text = text.replace(/<\/ol>/gi, '\n')

  // Convert code blocks
  text = text.replace(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi, (_, c) => {
    const decoded = c
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
    return `\n\`\`\`\n${decoded.trim()}\n\`\`\`\n`
  })
  text = text.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${c.trim()}\``)

  // Convert inline formatting
  text = text.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, '**$1**')
  text = text.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, '**$1**')
  text = text.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, '*$1*')
  text = text.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, '*$1*')

  // Convert paragraph and line break tags
  text = text.replace(/<br\s*\/?>/gi, '\n')
  text = text.replace(/<\/p>/gi, '\n\n')
  text = text.replace(/<p[^>]*>/gi, '')

  // Strip remaining HTML tags
  text = text.replace(/<[^>]*>/g, '')

  // Decode HTML entities
  text = text.replace(/&lt;/g, '<')
  text = text.replace(/&gt;/g, '>')
  text = text.replace(/&amp;/g, '&')
  text = text.replace(/&quot;/g, '"')
  text = text.replace(/&#x27;/g, "'")
  text = text.replace(/&#39;/g, "'")
  text = text.replace(/&nbsp;/g, ' ')

  // Collapse whitespace (preserve intentional line breaks)
  text = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .join('\n')
  text = text.replace(/\n{3,}/g, '\n\n')

  return text.trim()
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, '')
}

function resolveUrl(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString()
  } catch {
    return href
  }
}

// ── Result rendering ──

/**
 * Render the requested window of `full`, with the header and a notice saying how
 * much of the page is *not* in this answer and which `offset` continues it.
 *
 * The notice is the point. A bare `... (truncated)` is indistinguishable from
 * "this was the whole page", so the caller reports a partial read as a complete
 * one; and without an `offset` to pass, everything past the first window was
 * permanently unreachable rather than merely unread.
 */
function withOffsetNotice(
  full: string,
  offset: number,
  prompt: string,
  url: string,
  complete: boolean,
): string {
  const header = prompt
    ? `── WebFetch: ${url} ──\nPrompt: ${prompt}\n\n`
    : `── WebFetch: ${url} ──\n\n`

  if (offset >= full.length) {
    return (
      header +
      `... (offset ${offset} is past the end: this page has ` +
      `${complete ? full.length : `at least ${full.length}`} characters)`
    )
  }

  const window = full.slice(offset, offset + MAX_RETURN_CHARS)
  const end = offset + window.length

  // Whole page, asked for from the start — nothing to qualify.
  if (complete && offset === 0 && end === full.length) return header + window

  const total = complete ? `${full.length}` : `at least ${full.length}`
  const remaining = complete ? full.length - end : undefined
  const notice =
    remaining === undefined
      ? `\n\n... (characters ${offset}–${end - 1} of ${total}; call again with offset=${end} for more)`
      : remaining > 0
        ? `\n\n... (characters ${offset}–${end - 1} of ${total}; ${remaining} unread — call again with offset=${end} for the next part)`
        : `\n\n... (characters ${offset}–${end - 1} of ${total}; end of page)`

  return header + window + notice
}

/**
 * Flatten an error and its `cause` chain into one line.
 *
 * Bun/undici wrap the actual failure in `cause`; the top-level message is often
 * only "Unable to connect", which says nothing about *why*.
 */
function errorChain(err: unknown, depth = 0): string {
  if (!(err instanceof Error)) return String(err)
  const head = `${err.name}: ${err.message}`
  const cause = (err as { cause?: unknown }).cause
  if (!cause || depth >= 3) return head
  return `${head} ← ${errorChain(cause, depth + 1)}`
}

const TLS_FAILURE_RE = /certificate|CERT_|ERR_TLS|\bSSL\b|\bTLS\b|self[- ]signed|unable to verify/i
const TRANSIENT_FETCH_RE =
  /socket|connection|closed|timed out|timeout|econnreset|econnrefused|enotfound|eai_again|network|fetch failed|terminated|aborted/i

function isTlsFailureText(text: string): boolean {
  return TLS_FAILURE_RE.test(text)
}

/**
 * Transport failures that are worth one retry on an idempotent GET. TLS and
 * certificate errors are excluded (retrying never fixes a bad cert), as are
 * deterministic errors that simply do not look like transport failures.
 */
function isTransientFetchError(err: unknown): boolean {
  const text = errorChain(err)
  return !isTlsFailureText(text) && TRANSIENT_FETCH_RE.test(text)
}

/**
 * Turn a thrown fetch error into a diagnosis the reader can act on.
 *
 * A TLS failure (expired, self-signed, wrong host, or a proxy intercepting the
 * connection) otherwise reads exactly like "the site is down" — and the model
 * responds by trying mirrors that are just as unreachable. Naming the class is
 * the difference between fixing the cause and guessing.
 */
export function describeFetchFailure(err: unknown): string {
  const text = errorChain(err)
  if (isTlsFailureText(text)) {
    return (
      `TLS/certificate failure: ${text}. The server's certificate could not be verified ` +
      '(expired, self-signed, wrong host, or replaced by a proxy on the network path). ' +
      'Retrying a mirror will not help and certificate verification must not be disabled — ' +
      'the user needs to trust the proxy CA or use a reachable source.'
    )
  }
  return `Fetch failed: ${text}. If direct network is blocked, retry via the web-access skill (CDP through the user's logged-in Chrome).`
}

// ── Tool Definition ──

export const webFetchTool: ToolDefinition = {
  name: 'WebFetch',
  description:
    'Fetches a URL, converts the page to markdown. HTTP is upgraded to HTTPS. Cross-host redirects are returned to the caller. Responses are cached for 15 minutes per URL.',
  category: 'network',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', format: 'uri', description: 'URL to fetch' },
      prompt: {
        type: 'string',
        description:
          'What to extract from the page (e.g., "find the API docs for authentication"). The tool returns the page content — truncated past 100,000 characters, with the omitted count stated — and the prompt helps focus extraction.',
      },
      offset: {
        type: 'integer',
        description:
          'Character offset to start reading from (default 0). A long page is returned 100,000 characters at a time; the truncation notice names the offset to pass next.',
      },
    },
    required: ['url'],
  },
  async execute(params, _ctx) {
    // Rechecked at call time, not only when the registry was built: the
    // registration filter drops this tool when the switch is on at startup, but
    // a policy that turns it on later (or any caller holding the tool directly)
    // must not still reach the network. Same variable, same `'1'` — this can
    // only refuse a call the registry would have refused, never widen it.
    if (process.env.MIPHAM_DISABLE_WEB_FETCH === '1') {
      return {
        success: false,
        content: '',
        error: 'WebFetch is disabled (MIPHAM_DISABLE_WEB_FETCH=1).',
      }
    }
    const rawUrl = params.url as string
    const prompt = (params.prompt as string) || ''
    const offset = Math.max(0, Number(params.offset) || 0)
    // Refuse before any parsing, DNS lookup or permission prompt: past this
    // length the URL is not a page address anyone can read (the length itself
    // has been used to make URL parsers backtrack for minutes).
    if (rawUrl.length > MAX_URL_CHARS) {
      return {
        success: false,
        content: '',
        error:
          `URL is ${rawUrl.length.toLocaleString('en-US')} characters — longer than the ` +
          `${MAX_URL_CHARS.toLocaleString('en-US')}-character limit. Truncate it to the address ` +
          `the page actually needs (query strings can be dropped and re-added after fetching).`,
      }
    }
    const url = upgradeToHttps(rawUrl)
    const upgradedFromHttp = url !== rawUrl

    // Check cache — an incomplete entry (first 100k only) cannot answer a
    // request that starts past what it holds.
    const cached = getCached(url, offset)
    if (cached) {
      return {
        success: true,
        content: wrapUntrustedContent(
          'web-fetch',
          withOffsetNotice(cached.content, offset, prompt, url, cached.complete),
        ),
        metadata: { cached: true, url, offset },
      }
    }

    // SSRF protection: validate URL before fetching
    const validationError = await validateUrl(url)
    if (validationError) {
      return { success: false, content: '', error: validationError }
    }

    // The timer spans the body read, not just the headers: a server that sends
    // headers and then stalls mid-body would otherwise hang the tool forever —
    // the abort signal is only consulted while `fetch` itself is running.
    //
    // A transient transport failure (socket closed, body read error, provider
    // timeout) gets one retry inside the same overall budget, so worst-case
    // latency does not grow. Our own timeout, TLS/certificate failures and
    // deterministic errors are never retried.
    const startedAt = Date.now()
    for (let attempt = 0; ; attempt++) {
      const budgetMs = FETCH_TIMEOUT_MS - (Date.now() - startedAt)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), Math.max(0, budgetMs))
      try {
        // Manual redirect handling: follow same-host redirects one hop at a time,
        // validating the target BEFORE each request (closes the SSRF-via-redirect gap).
        let currentUrl = url
        const originalHost = new URL(url).hostname
        let response!: Response

        for (let hop = 0; hop <= 5; hop++) {
          response = await fetch(currentUrl, {
            headers: {
              'User-Agent': `Mipham-Code/${PACKAGE_VERSION}`,
              Accept: 'text/html,application/xhtml+xml,*/*',
            },
            redirect: 'manual',
            signal: controller.signal,
          })

          // Not a redirect (or no Location) → proceed with this response
          if (response.status < 300 || response.status >= 400) break
          const location = response.headers.get('location')
          if (!location || hop === 5) break

          const nextUrl = new URL(location, currentUrl).toString()

          // SSRF defense: validate the redirect target BEFORE following
          const redirectError = await validateUrl(nextUrl)
          if (redirectError) {
            return {
              success: false,
              content: '',
              error: `Redirect blocked: ${redirectError}`,
            }
          }

          // Cross-host redirects are returned to the caller (tool contract)
          if (new URL(nextUrl).hostname !== originalHost) {
            return {
              success: true,
              content: `Redirected to: ${nextUrl}\n\nFetch from this URL directly to retrieve content.`,
              metadata: { redirected: true, originalUrl: url, finalUrl: nextUrl },
            }
          }

          currentUrl = nextUrl
        }

        // Determine content type; only convert HTML to markdown
        const isHtml = isHtmlContentType(response.headers.get('content-type'))

        // A 4xx/5xx is a statement about the site, not a failure of the tool:
        // hand the status and whatever body it returned to the model as a normal
        // result, so it can re-aim the request instead of treating the fetch as
        // broken. Deliberately not cached — a 404 today may be a 200 tomorrow.
        if (!response.ok) {
          const body = await readBodyCapped(response)
            .then((b) => b.text)
            .catch(() => '')
          const text = isHtml ? htmlToMarkdown(body, response.url || url) : body
          return {
            success: true,
            content:
              `HTTP ${response.status}: ${response.statusText}` +
              (text ? `\n\n${text.slice(0, MAX_RETURN_CHARS)}` : ''),
            metadata: { url, status: response.status },
          }
        }

        const raw = await readBodyCapped(response)
        let content: string

        if (isHtml) {
          const baseUrl = response.url || url
          content = htmlToMarkdown(raw.text, baseUrl)
        } else {
          // Plain text / JSON / etc. — return as-is
          content = raw.text
        }

        // Cache the first window. The cache stays the size it always was (one
        // `MAX_RETURN_CHARS` per URL) — `complete` is what lets a later `offset`
        // tell "this is the whole page" apart from "this is the first slice of it",
        // and re-fetch when it needs more. A body cut at the byte cap is *not*
        // complete even if it happens to be short after decoding.
        const complete = !raw.truncated && content.length <= MAX_RETURN_CHARS
        setCache(url, content.slice(0, MAX_RETURN_CHARS), complete)

        const rendered = withOffsetNotice(content, offset, prompt, url, complete)
        const body = raw.truncated
          ? `${rendered}\n\n... (truncated: response body exceeded ${MAX_BODY_BYTES / (1024 * 1024)} MB and was not read further)`
          : rendered
        return {
          success: true,
          content: wrapUntrustedContent('web-fetch', body),
          metadata: {
            url,
            offset,
            totalSize: content.length,
            ...(raw.truncated ? { truncated: true } : {}),
          },
        }
      } catch (err) {
        const isOurTimeout = err instanceof Error && err.name === 'AbortError'
        const remainingMs = FETCH_TIMEOUT_MS - (Date.now() - startedAt)
        if (
          attempt === 0 &&
          !isOurTimeout &&
          isTransientFetchError(err) &&
          remainingMs >= MIN_FETCH_RETRY_BUDGET_MS
        ) {
          continue
        }
        const message = isOurTimeout
          ? `Request timed out (${FETCH_TIMEOUT_MS / 1000}s)`
          : describeFetchFailure(err)
        return {
          success: false,
          content: '',
          // A site that only serves http:// refuses the https:// connection
          // outright; without saying the upgrade happened, the failure reads as
          // "the site is down" and the model retries the same URL (CC 2.1.353-059).
          error: upgradedFromHttp
            ? `${message} (${rawUrl} was upgraded to https:// before fetching; the site may only serve http://)`
            : message,
        }
      } finally {
        clearTimeout(timer)
      }
    }
  },
}
