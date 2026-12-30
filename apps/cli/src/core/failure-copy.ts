/**
 * Failure copy for failed model turns (DeepSeek Harness 0.4.1 parity).
 *
 * A provider or runtime error used to reach the user as the raw recorded text
 * (`OpenAI API error 401: {"error":...}`). That is a diagnosis, not a cause and
 * a next step — and an auth failure can echo the rejected credential back in
 * the provider's body, so that class must never be passed through.
 *
 * Each failure gets a stable code and a fixed cause + next-step line; the raw
 * text is kept behind a `Details:` suffix only when it adds facts and is safe
 * to show (masked with `maskSecrets` first). AUTH and QUOTA drop it.
 */

import { maskSecrets } from './secret-mask'

export type FailureCode =
  | 'AUTH'
  | 'QUOTA'
  | 'RATE_LIMIT'
  | 'CONTEXT_WINDOW'
  | 'MALFORMED_RESPONSE'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'SERVER'
  | 'UNKNOWN'

export interface FailureDescriptor {
  code: FailureCode
  cause: string
  action?: string
  /** Whether the recorded raw message may be shown after the cause. */
  diagnostic: boolean
}

const CONTEXT_OVERFLOW_RE =
  /context[_ ]length|context window|prompt is too long|input is too long|too many tokens|maximum context length|exceeds? the (?:model'?s )?(?:maximum )?context|usage credits required for 1m context|\b413\b|payload too large|request entity too large|request (?:body |size )?too large/i

const AUTH_RE =
  /\bAPI error 40[13]\b|status(?: code)?:?\s*40[13]\b|http 40[13]\b|\binvalid[ _]api[ _]key\b|incorrect api key|authentication (?:failed|error)|unauthorized\b|invalid x-api-key|api key (?:is )?(?:invalid|expired|missing)|permission denied.*(?:key|token)/i

const QUOTA_RE =
  /\bAPI error 402\b|status(?: code)?:?\s*402\b|insufficient[ _]quota|quota (?:exceeded|exhausted|is used)|exceeded your current quota|billing|account balance|no balance|余额|额度/i

const RATE_LIMIT_RE =
  /\bAPI error 429\b|status(?: code)?:?\s*429\b|rate[ _-]?limit|too many requests/i

const SERVER_RE =
  /\bAPI error 5\d\d\b|status(?: code)?:?\s*5\d\d\b|http 5\d\d\b|internal server error|service unavailable|bad gateway|overloaded|gateway timeout/i

const MALFORMED_RE =
  /zlib|decompress|incorrect header check|invalid (?:stored )?block type|unexpected end of (?:file|stream)|JSON parse error|unexpected token|unexpected end of JSON input/i

const TIMEOUT_RE = /timed? ?out|timeout|ETIMEDOUT|stream stalled|stalled/i

const NETWORK_RE =
  /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|getaddrinfo|network|TLS|SSL|certificate|unable to connect/i

export function isContextOverflowMessage(message: string | null | undefined): boolean {
  if (!message) return false
  return CONTEXT_OVERFLOW_RE.test(message)
}

export function classifyFailure(raw: string): FailureCode {
  if (isContextOverflowMessage(raw)) return 'CONTEXT_WINDOW'
  if (AUTH_RE.test(raw)) return 'AUTH'
  if (QUOTA_RE.test(raw)) return 'QUOTA'
  if (RATE_LIMIT_RE.test(raw)) return 'RATE_LIMIT'
  if (SERVER_RE.test(raw)) return 'SERVER'
  if (MALFORMED_RE.test(raw)) return 'MALFORMED_RESPONSE'
  if (TIMEOUT_RE.test(raw)) return 'TIMEOUT'
  if (NETWORK_RE.test(raw)) return 'NETWORK'
  return 'UNKNOWN'
}

export function describeFailure(raw: string): FailureDescriptor {
  const code = classifyFailure(raw)
  switch (code) {
    case 'AUTH':
      return {
        code,
        cause: 'Authentication failed — the API key is invalid or lacks permission.',
        action: 'Check the key and API base URL in /setup or Settings → Models.',
        diagnostic: false,
      }
    case 'QUOTA':
      return {
        code,
        cause: 'The API balance or quota is used up.',
        action: 'Top up with the model provider, or choose another model.',
        diagnostic: false,
      }
    case 'RATE_LIMIT':
      return {
        code,
        cause: 'Rate limited by the model provider.',
        action: 'Wait a moment and retry.',
        diagnostic: true,
      }
    case 'CONTEXT_WINDOW':
      return {
        code,
        cause: "The conversation is too large for this model's context window.",
        action: 'Start a new session (/clear) or remove large attachments.',
        diagnostic: true,
      }
    case 'MALFORMED_RESPONSE':
      return {
        code,
        cause: 'The reply was cut or damaged in transit — a proxy or gateway is the usual cause.',
        action: 'Try again; if it keeps happening, check the proxy.',
        diagnostic: true,
      }
    case 'TIMEOUT':
      return {
        code,
        cause: 'The request timed out before the model answered.',
        action: 'Retry; if it persists, check the provider status.',
        diagnostic: true,
      }
    case 'NETWORK':
      return {
        code,
        cause: 'Could not reach the model provider.',
        action: 'Check your network connection and API base URL, then retry.',
        diagnostic: true,
      }
    case 'SERVER':
      return {
        code,
        cause: 'The model provider returned a server error.',
        action: 'Retry shortly; if it persists, check the provider status.',
        diagnostic: true,
      }
    default:
      return {
        code: 'UNKNOWN',
        cause: 'The request failed.',
        diagnostic: true,
      }
  }
}

/**
 * Turn a raw provider/runtime failure into the user-facing message.
 *
 * AUTH and QUOTA never include the recorded text — a provider that echoes the
 * rejected key in its 401 body would otherwise write the credential into the
 * transcript. Every other code keeps the masked original behind `Details:`.
 */
export function formatFailure(raw: string | null | undefined): string {
  const text = (raw ?? '').trim() || 'Unknown error'
  const descriptor = describeFailure(text)
  if (descriptor.code === 'UNKNOWN') {
    return `Unexpected error: ${maskSecrets(text).text}`
  }
  const base = descriptor.action ? `${descriptor.cause} ${descriptor.action}` : descriptor.cause
  const withCode = `${base} [${descriptor.code}]`
  if (!descriptor.diagnostic) return withCode
  return `${withCode} Details: ${maskSecrets(text).text}`
}
