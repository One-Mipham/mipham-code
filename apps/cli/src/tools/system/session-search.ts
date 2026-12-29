/**
 * SessionSearch — model-facing full-text search over past local sessions.
 *
 * DeepSeek Harness 0.4.0 wired session search into both its sidebar and the
 * model's own search tool; this is the Mipham Code equivalent. Returns bounded
 * snippets with session names so the model can point the user at
 * `/resume <name>` (this tool never resumes or mutates a session).
 */

import type { ToolDefinition } from '../../shared/index.ts'
import { miphamHome } from '../../core/paths.ts'
import { loadSessionLogs } from '../../core/session-insights'
import { formatSessionSearchReport, searchSessions } from '../../core/session-search'

export function createSessionSearchTool(
  sessionsDir: () => string = () => miphamHome('sessions'),
): ToolDefinition {
  return {
    name: 'SessionSearch',
    description:
      'Full-text search across saved local session transcripts: titles, user/assistant messages, ' +
      'thinking, tool calls, tool results and compaction summaries. Use when the user asks what ' +
      'was discussed or done in an earlier session. Read-only; returns matching session names and ' +
      'bounded snippets. Reopen a matched session with /resume <name>.',
    category: 'system',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Search terms (case-insensitive; all terms must appear in the matched chunk).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum hits to return (default 20, max 50).',
        },
      },
      required: ['query'],
    },
    async execute(params) {
      const query = typeof params.query === 'string' ? params.query.trim() : ''
      if (!query) {
        return { success: false, content: '', error: 'query is required' }
      }
      const rawLimit = typeof params.limit === 'number' ? params.limit : undefined
      const limit =
        rawLimit !== undefined && Number.isFinite(rawLimit)
          ? Math.min(50, Math.max(1, Math.floor(rawLimit)))
          : undefined
      const loaded = loadSessionLogs(sessionsDir())
      const result = searchSessions(loaded.inputs, query, limit !== undefined ? { limit } : {})
      return {
        success: true,
        content: formatSessionSearchReport(result, { skippedFiles: loaded.skippedFiles }),
      }
    },
  }
}

export const sessionSearchTool = createSessionSearchTool()
