export {}

declare global {
  interface Window {
    miphamDesktop: {
      bootstrap(): Promise<BootstrapResult>
      pickFolder(): Promise<string | null>
      trustWorkspace(dir: string): Promise<string[]>
      api(method: string, path: string, body?: unknown): Promise<unknown>
      subscribe(sessionId: string): Promise<{ ok: boolean }>
      unsubscribe(sessionId: string): Promise<{ ok: boolean }>
      send(sessionId: string, message: Record<string, unknown>): Promise<{ ok: boolean }>
      onEvent(callback: (payload: DesktopEvent) => void): () => void
      openExternal(url: string): Promise<boolean>
      info(): Promise<{ platform: string; version: string; home: string }>
    }
  }
}

export interface ProviderModel {
  id: string
  name: string
}

export interface ProviderInfo {
  id: string
  name: string
  models: ProviderModel[]
}

export interface DesktopConfig {
  defaultProvider: string
  defaultModel: string
  providers: ProviderInfo[]
}

export interface BootstrapResult {
  daemon: { running: boolean; port: number }
  workspaces: string[]
  config: DesktopConfig | null
  home: string
  platform: string
  desktopVersion: string
}

export interface Session {
  id: string
  name: string
  cwd: string
  provider: string
  model: string
  status: string
  createdAt?: string
  updatedAt?: string
  turnCount?: number
}

export interface DesktopEvent {
  sessionId: string
  message: DaemonMessage
}

export type DaemonMessage =
  | { type: 'text'; content: string }
  | { type: 'tool_use'; toolName: string; toolInput: Record<string, unknown>; toolId: string }
  | { type: 'tool_result'; toolId: string; content: string; isError?: boolean }
  | {
      type: 'usage'
      inputTokens: number
      outputTokens: number
      cacheReadTokens?: number
      cacheWriteTokens?: number
    }
  | { type: 'task_notification'; taskId: string; status: string }
  | { type: 'done'; stopReason: string }
  | { type: 'error'; message: string }
  | {
      type: 'session_state'
      messages: unknown[]
      provider: string
      model: string
      turnCount: number
      mode: PermissionMode
    }
  | { type: 'mode'; mode: PermissionMode }
  | {
      type: 'stats'
      estimatedTokens: number
      maxTokens: number
      compactionThreshold: number
      messageCount: number
      checkpointCount: number
      cachedTokens: number
      usage?: {
        inputTokens: number
        outputTokens: number
        cacheReadTokens: number
        cacheWriteTokens: number
      }
    }
  | {
      type: 'permission_request'
      requestId: string
      tool: string
      input: Record<string, unknown>
      mode: string
      reason: string
      rule?: string
      cwd?: string
    }
  | { type: 'agent_lifecycle'; event: { type: string; agent: AgentRecord } }
  | { type: 'crsi_result'; requestId: string; ok: boolean; content?: string; error?: string }
  | { type: 'ws_closed' }
  | { type: string; [key: string]: unknown }

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

export interface AgentRecord {
  id: string
  sessionId?: string
  type?: string
  agentType?: string
  description?: string
  status?: string
  kind?: string
}

export type ToolItemStatus = 'running' | 'done' | 'error'

export type TimelineItem =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  | {
      kind: 'tool'
      id: string
      toolId: string
      name: string
      input: unknown
      result?: string
      isError?: boolean
      done: boolean
    }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'system'; id: string; text: string }
  | {
      kind: 'permission'
      id: string
      requestId: string
      tool: string
      input: unknown
      reason: string
      mode: string
      rule?: string
      cwd?: string
      decision?: 'allow-once' | 'allow-always' | 'deny'
    }
