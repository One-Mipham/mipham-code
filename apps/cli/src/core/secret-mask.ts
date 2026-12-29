/**
 * Default secret masking for exported transcripts.
 *
 * Deterministic regexes for common credential shapes plus generic
 * `key=value` assignments. This is not a proof of absence — it covers the
 * shapes users actually paste into chats — and `/export --reveal` is the
 * explicit opt-out.
 */
const SENTINEL = '[REDACTED]'

const PATTERNS: RegExp[] = [
  // PEM private key blocks (multi-line)
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  // Provider API keys (OpenAI/Anthropic/etc.)
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g,
  // GitHub tokens
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // AWS access key IDs
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Slack tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  // Google API keys
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  // Bearer tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
  // JWTs
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
]

const ASSIGNMENT =
  /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|token|secret)\s*[:=]\s*)(["']?)([^\s"'`]{6,})\2/gi

export interface MaskResult {
  text: string
  count: number
}

function isPlaceholder(value: string): boolean {
  return (
    value === SENTINEL ||
    /^(?:\[REDACTED(?::[a-z]+)?\]|<[^>]+>|\$\{?[A-Z0-9_]+\}?|x{4,}|\*{4,})$/i.test(value)
  )
}

export function maskSecrets(input: string): MaskResult {
  let text = input
  let count = 0
  for (const re of PATTERNS) {
    text = text.replace(re, (match) => {
      count++
      if (match.startsWith('-----BEGIN')) return '[REDACTED PRIVATE KEY]'
      return SENTINEL
    })
  }
  text = text.replace(ASSIGNMENT, (full, prefix: string, quote: string, value: string) => {
    if (isPlaceholder(value)) return full
    count++
    return `${prefix}${quote}${SENTINEL}${quote}`
  })
  return { text, count }
}
