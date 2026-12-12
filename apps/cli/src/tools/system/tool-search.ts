/**
 * ToolSearch — search MCP server tools by name or description.
 *
 * Instead of loading all MCP tool definitions into the context upfront,
 * the AI can call ToolSearch to discover relevant tools on demand.
 * This saves ~85% of context tokens for large MCP servers (50-100 tools).
 */

import type { ToolContext, ToolDefinition } from '../../shared/index.ts'
import { McpClient } from '../../mcp/client'
import { buildToolName } from '../../mcp/registry'
import { capMcpText } from '../../mcp/instructions'
import { matchDeferredTools } from '../../core/deferred-tools'

/**
 * Names a search query may be a *typo'd spelling of a built-in* tool, in which
 * case the right answer is "that one is already on your desk, just call it" —
 * not "no tools matching". `WebSearch`, `web_search` and `web search` are the
 * same tool to a model reaching for it by name.
 */
export function builtInToolMatches(
  query: string,
  registry: Map<string, ToolDefinition> | undefined,
): string[] {
  const q = normalizeToolName(query)
  if (!registry || q.length < 2) return []
  return [...registry.keys()].filter((name) => normalizeToolName(name).includes(q))
}

function normalizeToolName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Load every deferred built-in the query matched and say what happened. A
 * hand-built context has no live loader; then the answer names the tools but
 * does not claim they are callable — "found" is not "loaded".
 */
function describeDeferredMatches(
  names: string[],
  ctx: ToolContext,
  { load }: { load: boolean },
): string {
  if (names.length === 0) return ''
  const list = names.map((name) => `\`${name}\``).join(', ')
  // Listing the catalog is not the same action as loading everything in it;
  // an empty query must not put eleven tools on the desk.
  if (!load) return `Deferred built-in tools: ${list}. Search by name to load one.`
  const loaded = names.filter((name) => ctx.loadDeferredTool?.(name))
  if (loaded.length === 0) {
    return `Deferred built-in tools matching: ${list} (this context has no live loader).`
  }
  return `Loaded deferred tool(s): ${list} — callable from the next turn.`
}

export const toolSearchTool: ToolDefinition = {
  name: 'ToolSearch',
  description:
    'Search available MCP server tools and deferred built-in tools by name or description. ' +
    'Use this to discover tools on demand instead of loading all tool definitions into context. ' +
    'A matching deferred built-in tool is loaded and becomes callable on the next turn. ' +
    'Returns matching tool names with their server and description.',
  category: 'system',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Search query — matches against tool names and descriptions. Leave empty to list all available MCP tools.',
      },
      server: {
        type: 'string',
        description: 'Optional: limit search to a specific MCP server name.',
      },
      limit: {
        type: 'integer',
        description: 'Max results to return (default: 20).',
      },
    },
    required: [],
  },
  async execute(params, ctx) {
    const rawQuery = ((params.query as string) || '').toLowerCase()
    // A caller often pastes the *fully qualified* name it saw in a tool listing
    // (`mcp__server__tool`). Matching that whole string against the bare tool
    // name found nothing, and the fallback description matcher surfaced
    // unrelated siblings — the tool that was named did not appear at all
    // (CC 2.1.113-031). Split it back into server + tool name.
    const qualified = /^mcp__(.+?)__(.+)$/.exec(rawQuery)
    const query = qualified ? qualified[2]!.replace(/\*+$/, '') : rawQuery
    const serverFilter = (params.server as string) || (qualified ? qualified[1]! : '')
    const limit = (params.limit as number) || 20

    // Deferred built-ins first: they are part of this harness, not an MCP
    // server, so a zero-hit MCP answer must still be able to load them.
    const deferredMatches = matchDeferredTools(query, ctx.toolRegistry, 10)
    const deferredText = describeDeferredMatches(deferredMatches, ctx, { load: query.length > 0 })

    const client = McpClient.getInstance()
    const connectedServers = client.getConnectedServers()

    if (connectedServers.length === 0) {
      return {
        success: true,
        content:
          '── MCP Tool Search ──\n\n' +
          (deferredText ? `${deferredText}\n\n` : '') +
          'No MCP servers connected.\n\n' +
          'Connect MCP servers in .mcp.json or via /mcp connect <server-name>.',
      }
    }

    // Filter by server if specified
    const servers = serverFilter
      ? connectedServers.filter((s) => s.toLowerCase().includes(serverFilter))
      : connectedServers

    if (serverFilter && servers.length === 0) {
      return {
        success: true,
        content:
          `── MCP Tool Search ──\n\n` +
          `No connected server matching "${serverFilter}".\n\n` +
          `Connected servers: ${connectedServers.join(', ')}`,
      }
    }

    // Collect matching tools
    interface Match {
      server: string
      tool: string
      description: string
      /** Exact name > name prefix > name substring > description only. */
      score: number
    }

    const matches: Match[] = []

    for (const serverName of servers) {
      try {
        const tools = client.getTools(serverName)
        for (const tool of tools) {
          const name = tool.name.toLowerCase()
          const score = !query
            ? 1
            : name === query
              ? 4
              : name.startsWith(query)
                ? 3
                : name.includes(query)
                  ? 2
                  : (tool.description || '').toLowerCase().includes(query)
                    ? 1
                    : 0
          if (score > 0) {
            matches.push({
              server: serverName,
              tool: tool.name,
              description: capMcpText(tool.description || ''),
              score,
            })
          }
        }
      } catch {
        // Server disconnected mid-search — skip
      }
    }

    // The name the caller typed must come first; description-only siblings are
    // the noise that buried it.
    matches.sort((a, b) => b.score - a.score || a.tool.localeCompare(b.tool))

    if (matches.length === 0) {
      // A zero-hit answer is the wrong answer when the name the caller searched
      // for is a *built-in* tool: nothing is missing, it was never an MCP tool.
      // Saying only "no match" sends the model looking for a server to install
      // for a tool it could have called.
      // A deferred match is handled by the loader itself; only names that are
      // already advertised get the "call it directly" hint.
      const alreadyAvailable = builtInToolMatches(query, ctx.toolRegistry).filter(
        (name) => !deferredMatches.includes(name),
      )
      const hint =
        alreadyAvailable.length > 0
          ? `\n\n"${query}" matches a built-in tool that is already available — ` +
            `call ${alreadyAvailable.map((n) => `\`${n}\``).join(', ')} directly.`
          : ''
      return {
        success: true,
        content:
          `── MCP Tool Search ──\n\n` +
          (deferredText ? `${deferredText}\n\n` : '') +
          `No tools matching "${query}" across ${servers.length} server(s).${hint}\n\n` +
          `Try a different query, or omit the query to list all tools.`,
      }
    }

    // Truncate to limit
    const limited = matches.slice(0, limit)

    const lines: string[] = [
      `── MCP Tool Search ──`,
      '',
      `${limited.length} of ${matches.length} matching tool(s) across ${servers.length} server(s):`,
      '',
    ]

    // Group by server
    const byServer = new Map<string, Match[]>()
    for (const m of limited) {
      const list = byServer.get(m.server) || []
      list.push(m)
      byServer.set(m.server, list)
    }

    for (const [server, tools] of byServer) {
      lines.push(`  ${server} (${tools.length}):`)
      for (const t of tools) {
        const desc = t.description ? ` — ${t.description}` : ''
        lines.push(`    ${buildToolName(server, t.tool)}${desc}`)
      }
      lines.push('')
    }

    if (matches.length > limit) {
      lines.push(`... and ${matches.length - limit} more. Use "query" to narrow results.`)
    }

    if (deferredText) lines.push('', deferredText)

    return { success: true, content: lines.join('\n') }
  },
}
