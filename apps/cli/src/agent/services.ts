import type { InferenceHookConfig, CrsiConfig } from '../shared/index.ts'
import type { ToolGateDeps } from '../core/tool-gate'
import type { HarnessProfile } from '../core/harness-profile'
import type { SessionLog } from '../core/session-log'
import type { Context } from '../vajra'

/**
 * Services the engine hands to every sub-agent it can reach.
 *
 * The five production construction sites (`tools/agent/agent.ts`,
 * `skills/fork-executor.ts`, `workflow/primitives/agent.ts`, and the two in
 * `ui/commands.ts`) each used to decide for themselves what a sub-agent got.
 * They all decided to pass `undefined`: the hook engine never reached a
 * sub-agent, and the constitution / SIS / CRSI chain was never called there at
 * all. Carrying the bundle on `ToolContext` and on the workflow runtime's
 * engine stub makes the engine the single producer instead of leaving five
 * copies of the same decision to drift.
 */
export interface SubAgentServices {
  /** Pre-execution gates — same chain the engine's own tool loop runs. */
  gate: ToolGateDeps
  /** PreInference DLP config. Absent means the organization did not enable it. */
  inferenceHook?: InferenceHookConfig
  /** CRSI feature flags from the parent engine (rule injection, pattern analysis). */
  crsiConfig?: Partial<CrsiConfig>
  /**
   * Per-model harness profile from the parent engine (config overrides
   * included). Absent in hand-built runtimes — the sub-agent then falls back
   * to the model's declared `tier`.
   */
  harnessProfileFor?: (modelId: string) => HarnessProfile
  /**
   * The parent session's log.
   *
   * Sub-agents and workflows call `tool.execute` directly, outside
   * `Engine.executeTool`. Without the log they can neither record an intent
   * before a non-idempotent call nor settle it afterwards — so a crash leaves
   * no trace that the tool may have taken effect, and the next identical
   * replay would run unprompted. Absent (hand-built runtimes) keeps the old
   * behaviour: no logging, no guard.
   */
  sessionLog?: SessionLog
  /**
   * Vajra event context carrying `tool/after` for CRSI learning. Absent in
   * hand-built runtimes — sub-agent tool results then simply skip CRSI events.
   */
  eventContext?: Context
}
