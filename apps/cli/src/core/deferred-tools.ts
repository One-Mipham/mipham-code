/**
 * Built-in tools that are registered but **not advertised** until the model
 * asks for them through `ToolSearch`.
 *
 * The criterion is the working loop: a tool the model needs to read, search,
 * edit and run is always on the desk. Tools for occasional side-jobs —
 * scheduling, worktrees, artifacts, multi-agent messaging, screen control —
 * are one search away. Each deferred tool definition is several hundred tokens
 * on every request; these are the ones that can wait.
 *
 * The list is the single contract read by all three sides: the engine hides
 * and reveals these names, the prompt says they exist, and `ToolSearch` loads
 * them. A name that drifts out of the registry is caught by the guard test.
 */

import type { ToolDefinition } from '../shared/types'

export const DEFERRED_TOOL_NAMES: readonly string[] = [
  'ScheduleWakeup',
  'CronCreate',
  'CronDelete',
  'CronList',
  'Workflow',
  'Artifact',
  'ComputerUse',
  'EnterWorktree',
  'ExitWorktree',
  'SendMessage',
  'ListAgents',
  'SessionSearch',
]

const DEFERRED = new Set(DEFERRED_TOOL_NAMES)

export function isDeferredTool(name: string): boolean {
  return DEFERRED.has(name)
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Deferred names matching the query, best first: exact name > name prefix >
 * name substring > description substring. An empty query returns every
 * deferred tool this registry actually has (the "what can I load" listing).
 * Names absent from the registry are never offered.
 */
export function matchDeferredTools(
  query: string,
  registry: Map<string, ToolDefinition> | undefined,
  limit = 20,
): string[] {
  if (!registry) return []
  const normalizedQuery = normalize(query)
  const scored: Array<{ name: string; score: number }> = []

  for (const [name, definition] of registry) {
    if (!isDeferredTool(name)) continue
    let score: number
    if (!normalizedQuery) {
      score = 1
    } else {
      const normalizedName = normalize(name)
      score =
        normalizedName === normalizedQuery
          ? 4
          : normalizedName.startsWith(normalizedQuery)
            ? 3
            : normalizedName.includes(normalizedQuery)
              ? 2
              : normalize(definition.description ?? '').includes(normalizedQuery)
                ? 1
                : 0
    }
    if (score > 0) scored.push({ name, score })
  }

  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((entry) => entry.name)
}
