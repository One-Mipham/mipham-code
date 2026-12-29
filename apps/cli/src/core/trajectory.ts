/**
 * Trajectory snapshots for reproducible debugging.
 *
 * A snapshot captures the *effective* request surface at the moment a model
 * call is made — provider/model, prompt and tool-surface hashes, context size,
 * permission mode — without storing prompt or tool text (which may contain
 * secrets). `trajectory/snapshot` events live in the session log; `/trajectory`
 * reads them back, and their hashes let two runs be compared mechanically.
 */
import { createHash } from 'node:crypto'
import type { SessionEvent } from './session-log'

export interface TrajectorySnapshot {
  /** Schema marker so future readers can tell shapes apart. */
  schemaVersion: 1
  at: number
  provider: string
  model: string
  requestKind: 'turn' | 'tool-round'
  /** sha256 (first 16 hex) of the effective system prompt handed to the model. */
  effectivePromptHash: string
  systemPromptChars: number
  /** sha256 (first 16 hex) over the advertised tool definitions. */
  toolSurfaceHash: string
  toolNames: string[]
  messageCount: number
  estimatedTokens: number
  maxTokens: number
  compactionThreshold: number
  permissionMode: string
}

export function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function buildTrajectorySnapshot(input: {
  at?: number
  provider: string
  model: string
  requestKind: 'turn' | 'tool-round'
  systemPrompt: string
  toolDefinitions: readonly Record<string, unknown>[]
  messageCount: number
  estimatedTokens: number
  maxTokens: number
  compactionThreshold: number
  permissionMode: string
}): TrajectorySnapshot {
  return {
    schemaVersion: 1,
    at: input.at ?? Date.now(),
    provider: input.provider,
    model: input.model,
    requestKind: input.requestKind,
    effectivePromptHash: shortHash(input.systemPrompt),
    systemPromptChars: input.systemPrompt.length,
    toolSurfaceHash: shortHash(JSON.stringify(input.toolDefinitions)),
    toolNames: input.toolDefinitions.map((t) => String(t.name ?? '')).filter(Boolean),
    messageCount: input.messageCount,
    estimatedTokens: input.estimatedTokens,
    maxTokens: input.maxTokens,
    compactionThreshold: input.compactionThreshold,
    permissionMode: input.permissionMode,
  }
}

function snapshotEvents(
  events: readonly SessionEvent[],
): Array<TrajectorySnapshot & { type: string }> {
  return events
    .filter(
      (e): e is SessionEvent & { type: 'trajectory/snapshot' } => e.type === 'trajectory/snapshot',
    )
    .map((e) => ({ type: e.type, ...(e.snapshot as TrajectorySnapshot) }))
}

export function trajectoryToJson(events: readonly SessionEvent[], sessionName: string): string {
  const snapshots = snapshotEvents(events).map(({ type: _type, ...snap }) => snap)
  const toolCalls = events
    .filter((e): e is Extract<SessionEvent, { type: 'tool/call' }> => e.type === 'tool/call')
    .map((e) => ({ id: e.id, name: e.name }))
  return JSON.stringify(
    { format: 'mipham-trajectory/v1', session: sessionName, snapshots, toolCalls },
    null,
    2,
  )
}

export function formatTrajectoryReport(
  events: readonly SessionEvent[],
  sessionName: string,
  limit = 10,
): string {
  const snapshots = snapshotEvents(events)
  const calls = events.filter(
    (e): e is Extract<SessionEvent, { type: 'tool/call' }> => e.type === 'tool/call',
  )
  const results = events.filter(
    (e): e is Extract<SessionEvent, { type: 'tool/result' }> => e.type === 'tool/result',
  )
  const lines: string[] = [`── Trajectory: ${sessionName} ──`, '']
  if (snapshots.length === 0) {
    lines.push('No trajectory snapshots recorded in this session.')
    if (calls.length > 0) lines.push(`Tool calls recorded: ${calls.length}`)
    return lines.join('\n')
  }
  const latest = snapshots[snapshots.length - 1]!
  lines.push(`Snapshots: ${snapshots.length}`)
  lines.push(
    `Latest: ${latest.provider}/${latest.model} · ${latest.requestKind} · prompt ${latest.effectivePromptHash} (${latest.systemPromptChars} chars)`,
  )
  lines.push(`Tools: ${latest.toolNames.length} advertised · surface ${latest.toolSurfaceHash}`)
  lines.push(
    `Context: ${latest.messageCount} msg · ${latest.estimatedTokens.toLocaleString('en-US')}/${latest.maxTokens.toLocaleString('en-US')} tokens · threshold ${(latest.compactionThreshold * 100).toFixed(0)}%`,
  )
  lines.push(`Permission: ${latest.permissionMode}`)
  lines.push('')
  lines.push(`Recent snapshots (last ${Math.min(limit, snapshots.length)}):`)
  for (const snap of snapshots.slice(-limit)) {
    const t = new Date(snap.at).toISOString()
    lines.push(
      `  ${t}  ${snap.provider}/${snap.model}  [${snap.requestKind}]  ` +
        `prompt=${snap.effectivePromptHash}  tools=${snap.toolNames.length}  ` +
        `ctx=${snap.estimatedTokens}/${snap.maxTokens}  msgs=${snap.messageCount}`,
    )
  }
  lines.push('')
  const failed = results.filter((r) => !r.result.success).length
  lines.push(
    `Tool calls: ${calls.length}${results.length > 0 ? ` · results: ${results.length} (${failed} failed)` : ''}`,
  )
  if (calls.length > 0) {
    const counts = new Map<string, number>()
    for (const c of calls) counts.set(c.name, (counts.get(c.name) ?? 0) + 1)
    const summary = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, n]) => `${name}×${n}`)
      .join(', ')
    lines.push(`By tool: ${summary}`)
  }
  lines.push('')
  lines.push('Use `/trajectory --json` for the machine-readable snapshot list.')
  return lines.join('\n')
}
