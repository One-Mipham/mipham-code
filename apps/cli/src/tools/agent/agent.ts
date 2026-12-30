import { totalmem } from 'node:os'
import type { ToolDefinition } from '../../shared/index.ts'
import { SubAgent } from '../../agent/sub-agent'
import type { SubAgentType } from '../../agent/types'
import { getBackgroundAgentRegistry } from '../../agent/background-registry'
import { runExternalAgent, type ExternalCli } from '../../agent/external-delegation'

const VALID_TYPES: SubAgentType[] = ['general', 'explore', 'plan', 'code-review', 'fork']

/** Same domain as the session-level `/effort` command (`ui/commands.ts`). */
const VALID_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

/**
 * Resolve whether a sub-agent should run in the background.
 *
 * Precedence: explicit `run_in_background` param > nested-call rule > agent
 * frontmatter `background` field > default (background, Claude Code 2.1.232 parity).
 *
 * `nested` is true when the caller is itself a sub-agent. `[background-task:<id>]`
 * is a *handle*, not an answer: the child's result goes to the background registry
 * and the hook/experience logs, and nothing ever hands it back to the agent that
 * asked. So one level down, the ordinary fan-out shape — "ask a child, then use its
 * answer" — cannot work at all: the caller sees a placeholder where its input
 * should be. A *default* of background turns that from an option into a hole, which
 * is why the default flips here. An explicit `run_in_background: true` is still
 * honoured, in both directions: that is a request, not a default chosen on the
 * caller's behalf.
 */
/** Deepest nesting of `Agent` calls (CC parity: 5). */
export const MAX_AGENT_DEPTH = 5

/** Upper bound on background sub-agents running at once (CC 2.1.349-055). */
export const MAX_CONCURRENT_SUBAGENTS_ENV = 'MIPHAM_MAX_CONCURRENT_SUBAGENTS'
export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 64
export const LOW_MEMORY_MAX_CONCURRENT_SUBAGENTS = 32
const LOW_MEMORY_THRESHOLD_BYTES = 4 * 1024 * 1024 * 1024

/**
 * How many background sub-agents may run at once.
 *
 * Defaults to 64, or 32 on a machine with 4 GB of memory or less; a positive
 * integer in `MIPHAM_MAX_CONCURRENT_SUBAGENTS` overrides both (malformed values
 * are ignored rather than coerced to 0/NaN).
 */
export function resolveMaxConcurrentSubagents(
  env: NodeJS.ProcessEnv = process.env,
  totalBytes: number = totalmem(),
): number {
  const raw = env[MAX_CONCURRENT_SUBAGENTS_ENV]
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw)
    if (Number.isInteger(parsed) && parsed > 0) return parsed
  }
  return totalBytes <= LOW_MEMORY_THRESHOLD_BYTES
    ? LOW_MEMORY_MAX_CONCURRENT_SUBAGENTS
    : DEFAULT_MAX_CONCURRENT_SUBAGENTS
}

export function resolveRunInBackground(
  runInBackground: boolean | undefined,
  agentDef?: { background?: boolean },
  nested = false,
): boolean {
  if (runInBackground !== undefined) return runInBackground
  if (nested) return false
  return agentDef?.background ?? true
}

export const agentTool: ToolDefinition = {
  name: 'Agent',
  description:
    'Launch a sub-agent to handle complex, multi-step tasks independently. ' +
    'Available types: general (default), explore (code search), plan (design), code-review, ' +
    'fork (inherits this conversation). ' +
    'Runs in the background by default — returns a task ID immediately; results are ' +
    'retrievable via the Task tool (output action) or Agent View. ' +
    'Set run_in_background: false to run synchronously.',
  category: 'agent',
  // Dispatch is not a separately-gated act. The child is built with the caller's
  // own `permissionSystem` (below: `new SubAgent(..., ctx.permissionSystem, ...)`)
  // and re-runs the same gate on every tool call it makes (`sub-agent.ts`
  // `permission: subPermission`), so `'ask'` here was a **duplicate** gate — and
  // this CLI has no interactive approval prompt, which makes `ask` a hard refusal.
  // The observable result was that `default` (manual) mode could not dispatch a
  // single agent: the advertised fan-out had no landing point on the branch
  // production runs. `'self'` matches `Git` / `Task` / `SendMessage`: the spawn is
  // free, and the child still cannot do anything the caller could not.
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Short description of the task' },
      prompt: { type: 'string', description: 'The task for the agent to perform' },
      subagent_type: {
        type: 'string',
        description:
          'Type: general (default), explore (code search), plan (design), code-review, fork (inherits this conversation)',
      },
      run_in_background: {
        type: 'boolean',
        description:
          'When false, execute synchronously and return the result directly. Default: true (background).',
      },
      effort: {
        type: 'string',
        enum: ['low', 'medium', 'high', 'xhigh', 'max'],
        description:
          'Reasoning effort for this sub-agent, same levels as /effort. Higher levels get a longer ' +
          'streaming idle budget so a long thinking pass is not mistaken for a stalled connection. ' +
          'Omit to inherit the provider default.',
      },
      model: {
        type: 'string',
        description:
          'Optional model for this sub-agent: a model id, a tier alias (sonnet/opus/haiku), or ' +
          '"inherit" for the parent model. Unknown models fall back to the parent model.',
      },
      provider: {
        type: 'string',
        description:
          'Optional provider id paired with model (per-provider selection). Omit to use the active provider.',
      },
      external_cli: {
        type: 'string',
        enum: ['codex', 'claude'],
        description:
          'Optional: delegate the task synchronously to a locally installed external CLI ' +
          '(codex exec / claude -p) instead of an in-process sub-agent. Runs in the current workspace.',
      },
    },
    required: ['description', 'prompt'],
  },
  async execute(params, ctx) {
    const description = params.description as string
    const prompt = params.prompt as string
    const agentType = (params.subagent_type as SubAgentType) || 'general'

    // A sub-agent's tool set includes `Agent`, so a model can nest calls. Without
    // a depth bound one run could spawn children that spawn children until the
    // token budget or the process dies (CC 2.1.181-019). Background sub-agents
    // already had a limit; this applies the same one to foreground runs.
    const depth = ctx.agentDepth ?? 0
    if (depth >= MAX_AGENT_DEPTH) {
      return {
        success: false,
        content: '',
        error:
          `Sub-agent nesting limit reached (${MAX_AGENT_DEPTH} levels). ` +
          "Finish this level's work directly instead of spawning another agent.",
      }
    }

    if (!VALID_TYPES.includes(agentType)) {
      return {
        success: false,
        content: '',
        error: `Invalid subagent_type "${agentType}". Valid types: ${VALID_TYPES.join(', ')}`,
      }
    }

    // Reject rather than pass through: an unrecognized level silently lands on
    // the 1× timeout, i.e. it behaves exactly like omitting the parameter while
    // reading as though it took effect.
    const effort = params.effort as string | undefined
    if (effort !== undefined && !VALID_EFFORTS.includes(effort)) {
      return {
        success: false,
        content: '',
        error: `Invalid effort "${effort}". Valid levels: ${VALID_EFFORTS.join(', ')}`,
      }
    }

    const modelParam = typeof params.model === 'string' ? params.model.trim() : ''
    const providerParam = typeof params.provider === 'string' ? params.provider.trim() : ''
    if (params.model !== undefined && typeof params.model !== 'string') {
      return { success: false, content: '', error: 'model must be a string.' }
    }
    if (params.provider !== undefined && typeof params.provider !== 'string') {
      return { success: false, content: '', error: 'provider must be a string.' }
    }
    if (providerParam && !modelParam) {
      return {
        success: false,
        content: '',
        error: 'provider requires a model id (or set both in the agent definition).',
      }
    }

    const externalCli = params.external_cli as string | undefined
    if (externalCli !== undefined && externalCli !== 'codex' && externalCli !== 'claude') {
      return {
        success: false,
        content: '',
        error: `Invalid external_cli "${externalCli}". Valid values: codex, claude`,
      }
    }
    if (externalCli) {
      const delegated = await runExternalAgent(externalCli as ExternalCli, prompt, {
        cwd: ctx.cwd,
        signal: ctx.signal,
      })
      if (!delegated.success) {
        return {
          success: false,
          content: delegated.output,
          error: delegated.error ?? `External CLI "${externalCli}" failed.`,
        }
      }
      return {
        success: true,
        content:
          `── External delegate: ${externalCli} ──\n\n` +
          (delegated.output || '(no output)') +
          (delegated.truncated ? '\n\n[output truncated at 1,000,000 characters]' : ''),
      }
    }

    const registry = ctx.registry
    const toolRegistry = ctx.toolRegistry
    if (!registry || !toolRegistry) {
      return {
        success: false,
        content: '',
        error:
          'Sub-agent execution requires an active provider and tool registry. Connect a provider API key first.',
      }
    }

    // Resolve agent definition from registry (custom > builtin)
    const agentDef = ctx.agentRegistry?.resolve(agentType)

    // `fork` inherits the live conversation. It needs one to inherit: with no
    // parent messages it would behave exactly like `general` while the caller
    // reads the type as proof that context was carried over, so refuse instead.
    const inheritedMessages = agentType === 'fork' ? ctx.parentMessages?.slice() : undefined
    if (agentType === 'fork' && (!inheritedMessages || inheritedMessages.length === 0)) {
      return {
        success: false,
        content: '',
        error:
          'fork requires an existing conversation to inherit; this session has no messages yet.',
      }
    }

    const runInBackground = resolveRunInBackground(
      params.run_in_background as boolean | undefined,
      agentDef,
      ctx.isSubAgent === true,
    )

    if (runInBackground) {
      const running = getBackgroundAgentRegistry().listRunning().length
      const limit = resolveMaxConcurrentSubagents()
      if (running >= limit) {
        return {
          success: false,
          content: '',
          error:
            `Sub-agent concurrency limit reached (${running}/${limit} running). ` +
            `Wait for a running agent (Task output) or stop one (Task stop), ` +
            `or raise ${MAX_CONCURRENT_SUBAGENTS_ENV}.`,
        }
      }
    }

    try {
      const sub = new SubAgent(
        registry,
        toolRegistry,
        ctx.permissionSystem,
        undefined,
        ctx.ruleEngine,
        ctx.llm,
        // Hooks, gates and DLP travel with the context the engine built. Without
        // this the child ran the same tools under a strictly weaker gate set.
        ctx.subAgentServices,
      )
      const result = await sub.execute(prompt, description, {
        type: agentType,
        agentDef,
        runInBackground,
        effort,
        // Per-provider model selection: a provider param is only valid with a
        // model param; an empty one leaves the definition's own route intact.
        ...(modelParam ? { modelOverride: modelParam } : {}),
        ...(providerParam ? { providerOverride: providerParam } : {}),
        // Byte-identical parent prefix (see SubAgent's `inheritContext`), so the
        // fork starts from the conversation rather than from the prompt alone.
        ...(inheritedMessages ? { inheritContext: { messages: inheritedMessages } } : {}),
        // Hand the caller's services down: the sub-agent keeps running the same
        // skills/agents/artifacts, and only the fields it owns are overridden.
        toolContext: ctx,
      })

      // If background execution, also register in the task system for Task tool integration
      if (runInBackground) {
        const bgMatch = result.match(/\[background-task:(.+?)\]/)
        if (bgMatch) {
          const bgTaskId = bgMatch[1]!
          const bgRegistry = getBackgroundAgentRegistry()
          const bgTask = bgRegistry.get(bgTaskId)

          return {
            success: true,
            content:
              `── Background Agent Started ──\n\n` +
              `Task ID:   ${bgTaskId}\n` +
              `Type:      ${agentType}\n` +
              `Task:      ${description}\n` +
              `Status:    ${bgTask?.status || 'running'}\n\n` +
              `The agent is running in the background. You can continue working.\n` +
              `Use Task output taskId="${bgTaskId}" to check results.\n` +
              `Use Task stop taskId="${bgTaskId}" to cancel.\n` +
              `Use /agents to view in Agent View dashboard.`,
          }
        }
      }

      return { success: true, content: result }
    } catch (err) {
      return { success: false, content: '', error: String(err) }
    }
  },
}
