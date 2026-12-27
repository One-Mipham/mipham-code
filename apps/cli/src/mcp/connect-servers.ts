import type { McpServerConfig, ToolDefinition } from '../shared/types'
import { loadDisabledMcpServers } from '../config/loader'
import {
  McpClient,
  describeNpxCacheNotice,
  describeSlowConnect,
  type NpxCacheNotice,
} from './client'
import { registerMcpServerTools, syncMcpToolsOnChange } from './registry'
import type { McpConnectFailure } from './connect-failures'
import { selectMcpServersForTrust, type McpTrustPolicy } from './trust'

const syncedTools = new WeakSet<Map<string, ToolDefinition>>()

/**
 * A cache hit is the normal steady state once the package is materialised, so
 * its notice would repeat on every launch. Keep the `used` line behind
 * MIPHAM_DEBUG_MCP=1; the one-time warm-up notice still tells the user the next
 * start will be cheap.
 */
export function reportNpxCacheNotice(
  notice: NpxCacheNotice,
  verbose: boolean = process.env.MIPHAM_DEBUG_MCP === '1',
): void {
  if (notice.kind === 'used' && !verbose) return
  console.error(describeNpxCacheNotice(notice))
}

/**
 * Connect all MCP servers in parallel and register their tools into the shared
 * registry. Runs lazily in the background so a slow or dead server (e.g. a 15s
 * connect timeout) never blocks first paint. Failures are non-fatal.
 *
 * Shared by the interactive CLI and the daemon: both entry points must filter
 * disabled servers and enforce the workspace trust policy before spawning any
 * process. The tool-change listener is attached once per registry map — the
 * daemon may call this for more than one session cwd.
 */
export async function connectMcpServers(
  mcpServers: McpServerConfig[],
  tools: Map<string, ToolDefinition>,
  trustPolicy: McpTrustPolicy = 'all',
): Promise<McpConnectFailure[]> {
  const disabled = loadDisabledMcpServers()
  const enabled = mcpServers.filter((s) => !disabled.has(s.name))
  const { active: activeServers, skipped } = selectMcpServersForTrust(enabled, trustPolicy)
  if (skipped.length > 0) {
    const reason =
      trustPolicy === 'none'
        ? 'safe mode'
        : 'untrusted workspace — project-level MCP servers are not started'
    console.error(
      `[mcp] skipped ${skipped.length} server(s) (${reason}): ${skipped.map((s) => s.name).join(', ')}`,
    )
  }
  if (activeServers.length === 0) return []
  const mcp = McpClient.getInstance()
  mcp.setAutoReconnect(process.env.MIPHAM_MCP_AUTO_RECONNECT !== '0')
  mcp.setSlowConnectReporter((notice) => console.error(describeSlowConnect(notice)))
  mcp.setNpxCacheReporter((notice) => reportNpxCacheNotice(notice))
  if (!syncedTools.has(tools)) {
    syncMcpToolsOnChange(mcp, tools)
    syncedTools.add(tools)
  }
  const results = await Promise.allSettled(
    activeServers.map(async (server) => {
      await mcp.connect(server)
      registerMcpServerTools(server.name, tools)
    }),
  )
  const failures: McpConnectFailure[] = []
  for (let i = 0; i < results.length; i++) {
    const result = results[i]!
    if (result.status === 'rejected') {
      const name = activeServers[i]!.name
      const reason = String(result.reason)
      failures.push({ name, reason })
      const retrying = mcp.isRetrying(name)
        ? ' — retrying in the background; /mcp shows the current state'
        : ''
      console.error(`[mcp] Failed to connect "${name}": ${reason}${retrying}`)
    }
  }
  return failures
}
