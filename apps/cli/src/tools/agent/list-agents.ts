import type { ToolDefinition } from '../../shared/index.ts'
import { discoverSessions } from '../../agent/cross-session/discovery'
import { MAX_AGENT_DEPTH, resolveMaxConcurrentSubagents } from './agent'
import { getBackgroundAgentRegistry } from '../../agent/background-registry'

export const listAgentsTool: ToolDefinition = {
  name: 'ListAgents',
  description:
    'Discover active Mipham Code sessions running on this machine and the current ' +
    'sub-agent collaboration capacity (running/limit, levels). Returns session ID, name, ' +
    'machine, working directory, provider, and model for each session. ' +
    'Use with SendMessage to communicate across sessions.',
  category: 'agent',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      scope: {
        type: 'string',
        enum: ['local', 'all'],
        default: 'local',
        description:
          'Discovery scope. "local" scans this machine only. "all" is reserved for future network discovery.',
      },
    },
  },
  async execute(params) {
    const scope = (params.scope as string) || 'local'
    const capacity = formatCollaborationCapacity()

    if (scope === 'all') {
      return {
        success: true,
        content:
          'Network discovery is not yet available. Showing local sessions only.\n\n' +
          formatSessionList(discoverSessions()) +
          '\n\n' +
          capacity,
      }
    }

    const sessions = discoverSessions()

    if (sessions.length === 0) {
      return {
        success: true,
        content: 'No active Mipham Code sessions found on this machine.\n\n' + capacity,
      }
    }

    return {
      success: true,
      content: formatSessionList(sessions) + '\n\n' + capacity,
    }
  },
}

function formatSessionList(sessions: import('../../shared/types').SessionInfo[]): string {
  const lines: string[] = [`${sessions.length} active session(s):\n`]

  for (const s of sessions) {
    const modelInfo = s.model ? ` · ${s.model}` : ''
    const providerInfo = s.provider ? ` (${s.provider})` : ''
    lines.push(`  ${s.id}`)
    lines.push(`    Name:    ${s.name}`)
    lines.push(`    Machine: ${s.machine}${modelInfo}${providerInfo}`)
    lines.push(`    PID:     ${s.pid} · Started: ${s.startedAt}`)
    if (s.cwd) lines.push(`    CWD:     ${s.cwd}`)
    lines.push('')
  }

  return lines.join('\n').trim()
}

function formatCollaborationCapacity(): string {
  const registry = getBackgroundAgentRegistry()
  const running = registry.listRunning()
  const limit = resolveMaxConcurrentSubagents()
  const lines: string[] = [
    '── Sub-agent collaboration capacity ──',
    `Running: ${running.length}/${limit} · max nesting depth: ${MAX_AGENT_DEPTH}`,
  ]
  if (running.length > 0) {
    lines.push('Active background agents:')
    for (const task of running.slice(0, 20)) {
      lines.push(
        `  ${task.id}  [${task.agentType}]  ${task.description}` +
          (task.kind ? `  (${task.kind})` : ''),
      )
    }
  }
  return lines.join('\n')
}
