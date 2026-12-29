/**
 * Cross-session full-text search over local session logs.
 *
 * Counterpart of DeepSeek Harness's 0.4.0 session search: search across session
 * titles, user/assistant text, thinking, tool calls, tool results, compaction
 * summaries and injected context. Pure over already-parsed events (see
 * `session-insights.ts` for the bounded loader), so tests never touch the real
 * home directory and the CLI/daemon/tool all share the exact same matching.
 *
 * Deliberately bounded: snippets are single-line and capped, hits per session
 * and in total are capped, and omitted hits are reported as `truncated` rather
 * than silently dropped. Search is read-only and never modifies logs.
 */

import type { SessionEvent } from './session-log'
import type { SessionInsightsInput } from './session-insights'
import { safeSlice } from '../shared/sanitize'

export type SessionSearchHitKind =
  'title' | 'message' | 'thinking' | 'tool-call' | 'tool-result' | 'summary' | 'context'

export interface SessionSearchHit {
  session: string
  kind: SessionSearchHitKind
  role?: 'user' | 'assistant'
  at: number | null
  snippet: string
}

export interface SessionSearchOptions {
  /** Maximum hits returned across all sessions (default 20). */
  limit?: number
  /** Maximum hits kept per session (default 5). */
  perSession?: number
  /** Maximum snippet characters (default 180). */
  maxSnippet?: number
}

export interface SessionSearchResult {
  query: string
  terms: string[]
  hits: SessionSearchHit[]
  /** Total matching events/titles before limits, across all scanned sessions. */
  totalHits: number
  /** Sessions with at least one match, in loader order (newest first). */
  matchedSessions: string[]
  scannedSessions: number
  truncated: boolean
}

interface SearchChunk {
  kind: Exclude<SessionSearchHitKind, 'title'>
  role?: 'user' | 'assistant'
  at: number | null
  text: string
}

const DEFAULT_LIMIT = 20
const DEFAULT_PER_SESSION = 5
const DEFAULT_MAX_SNIPPET = 180

export function tokenizeSessionQuery(query: string): string[] {
  const seen = new Set<string>()
  const terms: string[] = []
  for (const raw of query.toLowerCase().split(/\s+/)) {
    const term = raw.trim()
    if (!term || seen.has(term)) continue
    seen.add(term)
    terms.push(term)
  }
  return terms
}

function matchesAll(text: string, terms: string[]): boolean {
  if (terms.length === 0) return false
  const lower = text.toLowerCase()
  return terms.every((term) => lower.includes(term))
}

function compactText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Keep a bounded single-line window around the first query match. */
function makeSnippet(text: string, terms: string[], maxSnippet: number): string {
  const compact = compactText(text)
  if (compact.length <= maxSnippet) return compact
  const lower = compact.toLowerCase()
  let pos = -1
  for (const term of terms) {
    const idx = lower.indexOf(term)
    if (idx >= 0 && (pos === -1 || idx < pos)) pos = idx
  }
  const lead = Math.floor(maxSnippet / 4)
  let start = pos > lead ? pos - lead : 0
  // Avoid starting in the middle of a surrogate pair.
  if (start > 0) {
    const code = compact.charCodeAt(start)
    if (code >= 0xdc00 && code <= 0xdfff) start -= 1
  }
  const end = Math.min(compact.length, start + maxSnippet)
  const slice = safeSlice(compact.slice(start, end), maxSnippet)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < compact.length ? '…' : ''
  return `${prefix}${slice}${suffix}`
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value
  return ''
}

/** Extract searchable text chunks from one session event. */
export function sessionEventChunks(event: SessionEvent): SearchChunk[] {
  const at = typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : null
  switch (event.type) {
    case 'user/message':
    case 'assistant/message': {
      const role = event.message.role === 'assistant' ? 'assistant' : 'user'
      const content = event.message.content
      const chunks: SearchChunk[] = []
      if (typeof content === 'string') {
        if (content) chunks.push({ kind: 'message', role, at, text: content })
      } else if (Array.isArray(content)) {
        let hasThinkingBlock = false
        for (const block of content) {
          if (!block || typeof block !== 'object') continue
          if (block.type === 'text') {
            const text = contentText((block as { text?: unknown }).text)
            if (text) chunks.push({ kind: 'message', role, at, text })
          } else if (block.type === 'thinking') {
            const text = contentText((block as { thinking?: unknown }).thinking)
            if (text) {
              hasThinkingBlock = true
              chunks.push({ kind: 'thinking', role, at, text })
            }
          } else if (block.type === 'tool_use') {
            const b = block as { name?: unknown; input?: unknown }
            const text = `${contentText(b.name)} ${JSON.stringify(b.input ?? {})}`
            if (text.trim()) chunks.push({ kind: 'tool-call', at, text })
          } else if (block.type === 'tool_result') {
            const b = block as { content?: unknown; is_error?: unknown }
            const text = contentText(b.content)
            if (text) chunks.push({ kind: 'tool-result', at, text })
          }
        }
        const reasoning = contentText(event.message.reasoning_content)
        if (reasoning && !hasThinkingBlock) {
          chunks.push({ kind: 'thinking', role, at, text: reasoning })
        }
      } else {
        const reasoning = contentText(event.message.reasoning_content)
        if (reasoning) chunks.push({ kind: 'thinking', role, at, text: reasoning })
      }
      return chunks
    }
    case 'tool/call':
      return [
        {
          kind: 'tool-call',
          at,
          text: `${event.name} ${JSON.stringify(event.input ?? {})}`,
        },
      ]
    case 'tool/result': {
      const result = event.result
      const text = [result?.content, result?.error].filter(Boolean).join(' ')
      return text ? [{ kind: 'tool-result', at, text }] : []
    }
    case 'compaction/summary':
      return event.summary ? [{ kind: 'summary', at, text: event.summary }] : []
    case 'context/inject':
      return event.text ? [{ kind: 'context', at, text: event.text }] : []
    default:
      return []
  }
}

/**
 * Search already-loaded sessions. Matching is case-insensitive AND across
 * whitespace-separated terms, evaluated per title/event chunk (a term in one
 * tool call and another in a different event do not combine).
 */
export function searchSessions(
  inputs: SessionInsightsInput[],
  query: string,
  opts: SessionSearchOptions = {},
): SessionSearchResult {
  const terms = tokenizeSessionQuery(query)
  const limit = Math.max(1, opts.limit ?? DEFAULT_LIMIT)
  const perSession = Math.max(1, opts.perSession ?? DEFAULT_PER_SESSION)
  const maxSnippet = Math.max(40, opts.maxSnippet ?? DEFAULT_MAX_SNIPPET)

  const hits: SessionSearchHit[] = []
  const matchedSessions: string[] = []
  let totalHits = 0
  let truncated = false

  if (terms.length === 0) {
    return {
      query,
      terms,
      hits,
      totalHits,
      matchedSessions,
      scannedSessions: inputs.length,
      truncated,
    }
  }

  for (const input of inputs) {
    let sessionMatched = false
    let keptForSession = 0
    const addHit = (hit: SessionSearchHit): void => {
      totalHits += 1
      sessionMatched = true
      if (keptForSession >= perSession || hits.length >= limit) {
        truncated = true
        return
      }
      keptForSession += 1
      hits.push(hit)
    }

    if (matchesAll(input.name, terms)) {
      const startAt = input.events.find((e) => e.type === 'session/start')?.at ?? null
      addHit({
        session: input.name,
        kind: 'title',
        at: typeof startAt === 'number' && Number.isFinite(startAt) ? startAt : null,
        snippet: makeSnippet(input.name, terms, maxSnippet),
      })
    }

    for (const event of input.events) {
      for (const chunk of sessionEventChunks(event)) {
        if (!matchesAll(chunk.text, terms)) continue
        addHit({
          session: input.name,
          kind: chunk.kind,
          ...(chunk.role ? { role: chunk.role } : {}),
          at: chunk.at,
          snippet: makeSnippet(chunk.text, terms, maxSnippet),
        })
      }
    }

    if (sessionMatched) matchedSessions.push(input.name)
  }

  return {
    query,
    terms,
    hits,
    totalHits,
    matchedSessions,
    scannedSessions: inputs.length,
    truncated,
  }
}

function formatHitKind(hit: SessionSearchHit): string {
  const role = hit.role ? `${hit.role} ` : ''
  switch (hit.kind) {
    case 'title':
      return 'title'
    case 'message':
      return `${role}message`
    case 'thinking':
      return `${role}thinking`
    case 'tool-call':
      return 'tool call'
    case 'tool-result':
      return 'tool result'
    case 'summary':
      return 'compaction summary'
    case 'context':
      return 'injected context'
  }
}

function formatTime(at: number | null): string {
  if (at === null) return ''
  const d = new Date(at)
  return Number.isFinite(d.getTime()) ? d.toISOString() : ''
}

export interface FormatSessionSearchOptions {
  /** Files skipped by the bounded loader; shown so absence is not mistaken for no match. */
  skippedFiles?: number
}

export function formatSessionSearchReport(
  result: SessionSearchResult,
  opts: FormatSessionSearchOptions = {},
): string {
  const query = result.query.trim() || '(empty query)'
  const skipped =
    opts.skippedFiles && opts.skippedFiles > 0 ? ` · ${opts.skippedFiles} file(s) skipped` : ''
  if (result.terms.length === 0) {
    return `Usage: /resume search <query> (searched ${result.scannedSessions} session(s)${skipped})`
  }
  if (result.totalHits === 0) {
    return `No session matches "${query}" (scanned ${result.scannedSessions} session(s)${skipped}).`
  }
  const lines = [
    `Session search "${query}": ${result.totalHits} hit(s) in ${result.matchedSessions.length} session(s) (scanned ${result.scannedSessions}${skipped})`,
  ]
  for (const hit of result.hits) {
    const time = formatTime(hit.at)
    const meta = [formatHitKind(hit), time].filter(Boolean).join(' · ')
    lines.push(`• ${hit.session} [${meta}]`)
    lines.push(`  "${hit.snippet}"`)
  }
  if (result.truncated) {
    lines.push(
      `… results truncated at ${result.hits.length} hit(s) — narrow the query for more specific matches.`,
    )
  }
  lines.push('')
  lines.push('Reopen a session with: /resume <name>')
  return lines.join('\n')
}
