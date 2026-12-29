import { describe, it, expect, vi } from 'vitest'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-session-search`,
  }
})

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { getCommand } from '../../src/ui/commands'
import type { SessionEvent } from '../../src/core/session-log'
import type { SessionInsightsInput } from '../../src/core/session-insights'
import {
  searchSessions,
  tokenizeSessionQuery,
  formatSessionSearchReport,
} from '../../src/core/session-search'
import { createSessionSearchTool } from '../../src/tools/system/session-search'

const ev = (e: unknown) => e as SessionEvent

const fixture = (): SessionInsightsInput[] => [
  {
    name: 'fix-auth-bug',
    events: [
      ev({ type: 'session/start', at: 1_700_000_000_000, sessionId: 'fix-auth-bug' }),
      ev({
        type: 'user/message',
        at: 1_700_000_100_000,
        message: { role: 'user', content: 'Debug the OAuth token refresh' },
      }),
      ev({
        type: 'assistant/message',
        at: 1_700_000_200_000,
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'The cache key is wrong for refresh tokens' },
            { type: 'text', text: 'I will inspect auth.ts' },
            { type: 'tool_use', id: 't1', name: 'Grep', input: { pattern: 'refreshToken' } },
          ],
          reasoning_content: '',
        },
      }),
      ev({
        type: 'tool/call',
        at: 1_700_000_200_001,
        id: 't1',
        name: 'Grep',
        input: { pattern: 'refreshToken' },
      }),
      ev({
        type: 'tool/result',
        at: 1_700_000_300_000,
        id: 't1',
        result: { success: true, content: 'auth.ts:42 OAuth refreshToken rotation' },
      }),
      ev({
        type: 'compaction/summary',
        at: 1_700_000_400_000,
        summary: 'Compacted: OAuth cache fix',
        replacedCount: 4,
      }),
      ev({
        type: 'context/inject',
        at: 1_700_000_500_000,
        source: 'rules',
        text: 'Injected rule about cookies',
      }),
    ],
  },
  {
    name: 'deploy-notes',
    events: [
      ev({ type: 'session/start', at: 1_700_001_000_000, sessionId: 'deploy-notes' }),
      ev({
        type: 'user/message',
        at: 1_700_001_100_000,
        message: { role: 'user', content: 'Ship the release checklist' },
      }),
    ],
  },
]

describe('tokenizeSessionQuery', () => {
  it('lowercases, splits on whitespace, deduplicates and drops empties', () => {
    expect(tokenizeSessionQuery('  OAuth   oauth  refresh ')).toEqual(['oauth', 'refresh'])
    expect(tokenizeSessionQuery('   ')).toEqual([])
  })
})

describe('searchSessions', () => {
  it('searches titles, messages, thinking, tool calls/results, summaries and context', () => {
    const result = searchSessions(fixture(), 'auth')
    expect(result.terms).toEqual(['auth'])
    const kinds = new Set(result.hits.map((h) => h.kind))
    expect(kinds).toEqual(new Set(['title', 'message', 'tool-result', 'summary']))
    expect(result.matchedSessions).toEqual(['fix-auth-bug'])
    expect(result.totalHits).toBeGreaterThanOrEqual(4)
  })

  it('finds thinking and tool call input', () => {
    const thinking = searchSessions(fixture(), 'cache key')
    expect(thinking.hits).toHaveLength(1)
    expect(thinking.hits[0]!.kind).toBe('thinking')
    expect(thinking.hits[0]!.role).toBe('assistant')
    expect(thinking.hits[0]!.snippet).toContain('cache key')

    const tool = searchSessions(fixture(), 'refreshToken')
    expect(tool.hits.some((h) => h.kind === 'tool-call')).toBe(true)
    expect(tool.hits.some((h) => h.kind === 'tool-result')).toBe(true)
  })

  it('requires all terms in the same chunk (AND) and is case-insensitive', () => {
    const result = searchSessions(fixture(), 'oauth token')
    expect(result.totalHits).toBeGreaterThan(0)
    expect(result.hits.every((h) => /oauth/i.test(h.snippet) && /token/i.test(h.snippet))).toBe(
      true,
    )
    // Terms spread across different sessions must not combine.
    expect(searchSessions(fixture(), 'oauth deploy').totalHits).toBe(0)
  })

  it('caps hits per session and overall, and reports truncation instead of dropping silently', () => {
    const perSession = searchSessions(fixture(), 'oauth', { perSession: 1 })
    expect(perSession.hits).toHaveLength(1)
    expect(perSession.truncated).toBe(true)
    expect(perSession.totalHits).toBeGreaterThan(1)

    const limited = searchSessions(fixture(), 'oauth', { limit: 1 })
    expect(limited.hits).toHaveLength(1)
    expect(limited.truncated).toBe(true)
  })

  it('bounds snippets around the match on a single line', () => {
    const long = `prefix ${'x'.repeat(300)} needle ${'y'.repeat(300)} suffix`
    const result = searchSessions(
      [
        {
          name: 'long',
          events: [ev({ type: 'user/message', at: 1, message: { role: 'user', content: long } })],
        },
      ],
      'needle',
      { maxSnippet: 80 },
    )
    expect(result.hits[0]!.snippet).toContain('needle')
    expect(result.hits[0]!.snippet.length).toBeLessThanOrEqual(82)
    expect(result.hits[0]!.snippet).not.toContain('\n')
  })

  it('returns an empty result for an empty query without scanning matches', () => {
    const result = searchSessions(fixture(), '   ')
    expect(result.hits).toEqual([])
    expect(result.totalHits).toBe(0)
    expect(result.scannedSessions).toBe(2)
  })
})

describe('formatSessionSearchReport', () => {
  it('prints usage for empty queries', () => {
    const text = formatSessionSearchReport(searchSessions(fixture(), ''))
    expect(text).toContain('Usage: /resume search <query>')
  })

  it('says no match with scanned count and skipped-file note', () => {
    const text = formatSessionSearchReport(searchSessions(fixture(), 'zzzz'), { skippedFiles: 2 })
    expect(text).toContain('No session matches "zzzz"')
    expect(text).toContain('scanned 2')
    expect(text).toContain('2 file(s) skipped')
  })

  it('lists hits and the /resume hint', () => {
    const text = formatSessionSearchReport(searchSessions(fixture(), 'oauth'))
    expect(text).toContain('fix-auth-bug')
    expect(text).toContain('/resume <name>')
    expect(text).toContain('tool result')
  })
})

describe('SessionSearch tool', () => {
  it('searches a session directory and returns bounded snippets with resume hint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'session-search-'))
    try {
      const lines = [
        { type: 'session/start', at: 100, sessionId: 'alpha' },
        {
          type: 'user/message',
          at: 200,
          message: { role: 'user', content: 'remember the quantum widget' },
        },
      ]
      writeFileSync(join(dir, 'alpha.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'))
      const tool = createSessionSearchTool(() => dir)
      const res = await tool.execute(
        { query: 'quantum widget' },
        { cwd: dir, sessionId: 'test', provider: 'test', model: 'test' },
      )
      expect(res.success).toBe(true)
      expect(res.content).toContain('alpha')
      expect(res.content).toContain('quantum widget')
      expect(res.content).toContain('/resume <name>')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects an empty query', async () => {
    const tool = createSessionSearchTool(() => join(tmpdir(), 'does-not-exist-session-search'))
    const res = await tool.execute(
      { query: '   ' },
      { cwd: process.cwd(), sessionId: 'test', provider: 'test', model: 'test' },
    )
    expect(res.success).toBe(false)
    expect(res.error).toContain('query is required')
  })
})

describe('/resume search command', () => {
  it('searches the user session directory and reports matches', async () => {
    const dir = join(homedir(), '.mipham', 'sessions')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    try {
      writeFileSync(
        join(dir, 'command-session.jsonl'),
        [
          JSON.stringify({ type: 'session/start', at: 100, sessionId: 'command-session' }),
          JSON.stringify({
            type: 'user/message',
            at: 200,
            message: { role: 'user', content: 'find the quantum widget' },
          }),
        ].join('\n'),
      )
      const handler = getCommand('/resume')
      expect(handler).toBeDefined()
      const res = await handler!({} as never, ['search', 'quantum', 'widget'])
      expect(res.content).toContain('command-session')
      expect(res.content).toContain('quantum widget')
      expect(res.content).toContain('/resume <name>')
    } finally {
      rmSync(homedir(), { recursive: true, force: true })
    }
  })
})
