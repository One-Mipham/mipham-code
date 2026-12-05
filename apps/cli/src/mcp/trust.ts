import type { McpServerConfig } from '../shared/types'

/**
 * How much of the configured MCP surface may be started for this invocation.
 *
 * - `all`       — a trusted workspace: user + project servers.
 * - `user-only` — an untrusted workspace: only servers that came from the
 *                 user's own config, never from the repository.
 * - `none`      — `--safe-mode`: no server at all.
 */
export type McpTrustPolicy = 'all' | 'user-only' | 'none'

/**
 * A repository must not get code execution just by being cloned, so the policy
 * is fail-closed: safe mode first, then workspace trust.
 */
export function resolveMcpTrustPolicy(
  safeMode: boolean,
  workspaceTrusted: boolean,
): McpTrustPolicy {
  if (safeMode) return 'none'
  return workspaceTrusted ? 'all' : 'user-only'
}

/**
 * Split configured servers into the ones this trust level allows and the ones
 * it refuses. An untagged entry is treated as `project` — the loader always
 * tags what it reads, so "unknown origin" must not be the permissive case.
 */
export function selectMcpServersForTrust(
  servers: McpServerConfig[],
  policy: McpTrustPolicy,
): { active: McpServerConfig[]; skipped: McpServerConfig[] } {
  if (policy === 'all') return { active: servers, skipped: [] }

  const active: McpServerConfig[] = []
  const skipped: McpServerConfig[] = []
  for (const server of servers) {
    const fromProject = server.source !== 'user'
    if (policy === 'none' || fromProject) skipped.push(server)
    else active.push(server)
  }
  return { active, skipped }
}
