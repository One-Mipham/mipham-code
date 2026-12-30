// apps/cli/src/agent/types.ts

import type { Message, ToolContext } from '../shared/index.ts'

export type SubAgentType = 'general' | 'explore' | 'plan' | 'code-review' | 'fork'

export interface AgentFrontmatter {
  name: string
  description: string
  tools?: string // comma-separated allowlist
  disallowedTools?: string
  model?: string // 'sonnet' | 'opus' | 'haiku' | 'inherit' | full model ID
  /** Optional provider id for `model`; omitted = the active provider. */
  provider?: string
  // Hand-written union rather than `PermissionMode`: it also admits the legacy
  // `'bypass'` alias that `resolveAgentMode` normalizes. Adding a mode to
  // `PermissionMode` does **not** fail to compile here — keep the two in step.
  permissionMode?: 'default' | 'acceptEdits' | 'bypass' | 'plan' | 'auto' | 'bypassPermissions'
  maxTurns?: number
  skills?: string
  background?: boolean
  memory?: 'user' | 'project' | 'local' // agent memory scope
  /**
   * Opt-in context budget (tokens) for this agent's own conversation. When set,
   * the sub-agent shrinks its context on the first turn it crosses this window
   * (the same 0.85 ratio the main session uses) — so a long-running agent
   * compacts on its own terms instead of growing until `maxTurns`. Never widens
   * the model's real window: the effective value is `min(field, modelWindow)`.
   */
  autoCompactWindow?: number
}

export interface AgentDefinition {
  name: string
  description: string
  systemPrompt: string // markdown body after frontmatter
  tools?: string
  disallowedTools?: string
  model: string
  /** Optional provider id paired with `model`. */
  provider?: string
  permissionMode: string
  maxTurns?: number
  skills?: string[]
  /** Force background (true) or sync (false) execution. Unset inherits the tool default. */
  background?: boolean
  source: 'builtin' | 'project' | 'user'
  filePath?: string
  memory?: 'user' | 'project' | 'local' // agent memory scope
  /** Opt-in per-agent context budget; see `AgentFrontmatter.autoCompactWindow`. */
  autoCompactWindow?: number
}

export interface SubAgentOptions {
  type?: SubAgentType
  agentDef?: AgentDefinition
  systemPrompt?: string
  allowedTools?: string[]
  modelOverride?: string
  /** Optional provider id paired with `modelOverride` (per-provider selection). */
  providerOverride?: string
  /**
   * Reasoning effort (`low|medium|high|xhigh|max`) for this run, matching the
   * session-level level `/effort` sets. Threaded into the provider request as
   * `ChatRequest.effort`, where it scales the streaming idle timeout — a
   * sub-agent left at the default would inherit the base timeout regardless of
   * the level the caller asked for.
   */
  effort?: string
  /** Maximum tool-calling turns (default: 5) to prevent infinite loops. */
  maxTurns?: number
  /** When true, execute in background and return immediately with a task ID. */
  runInBackground?: boolean
  /** Optional callback for streaming progress chunks during background execution. */
  onProgress?: (chunk: string) => void
  /** Optional callback reporting cumulative token usage (input + output) from the API stream. */
  onTokenUsage?: (totalTokens: number) => void
  /** When set, tool executions use this path as cwd (git worktree isolation). */
  worktreePath?: string
  /**
   * Tool-execution cwd.
   *
   * Unlike `worktreePath` this does NOT enter the worktree branch and does NOT
   * write a workspace-trust entry. Daemon sessions need it: their session cwd is
   * not `process.cwd()`, and passing `worktreePath` there would persist a trust
   * record for the session directory as a side effect of reviewing it.
   */
  cwd?: string
  /** Seed the sub-agent with a parent conversation prefix (e.g., fork inheritance). */
  inheritContext?: { messages: Message[] }
  /**
   * Abort signal for a caller-owned execution.
   *
   * The `runInBackground` path mints its own controller inside `SubAgent`, so it
   * needs nothing here. A caller that spawned the task in the registry itself
   * (`/bg`, `/fork`) holds the only handle that can stop it — and if it does not
   * hand that signal down, the signal is decoration: the registry's `stop()`
   * aborts a controller nobody reads, and the agent runs to completion.
   */
  signal?: AbortSignal
  /**
   * Who authored the prompt. `'script'` marks text computed by a workflow
   * script — which is not the user speaking, even though it arrives as the
   * sub-agent's opening user turn. Defaults to `'user'`.
   */
  promptOrigin?: 'user' | 'script'
  /** CRSI: when false, skip pattern analysis after agent execution. Default true. */
  autoPatternAnalysis?: boolean
  /**
   * The caller's tool context, inherited by the sub-agent's own tool calls so
   * that services only the caller holds (skills, agents, artifacts, rules) keep
   * working one level down. The sub-agent's own per-run fields win over whatever
   * is passed through here, so only the services need to be supplied.
   */
  toolContext?: Partial<ToolContext>
}
