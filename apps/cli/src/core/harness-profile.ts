/**
 * Per-model harness profile — how much prompt and how many tools a model gets.
 *
 * The default is deliberately **no change**: an undeclared model is `standard`,
 * with the full prompt and every registered tool. Narrowing only happens when
 * the provider config declares `tier: small`, or when
 * `harness.profiles[<model id>]` overrides a field. Guessing a model's ability
 * from its id would turn a naming convention into a product claim.
 *
 * What `small` changes today:
 *   - prompt: `compact` — the long process checklist ("Critical Thinking
 *     Self-Check") is dropped. It is a behavioral scaffold, not a rule: safety
 *     sections (untrusted content, attribution) and the instruction files stay.
 *   - tools: `SMALL_MODEL_TOOLS` — the core file/exec loop. Sub-agent
 *     orchestration, network and scheduling tools are not advertised.
 *
 * The tool surface is resolved **per request** by the engine (the active model
 * can change mid-session); the prompt is rebuilt through the context's
 * registered rebuilder, which callers point at this same resolver.
 */

import type { HarnessProfileOverride, ModelTier } from '../shared/types'

export type PromptDensity = 'full' | 'compact'

export interface HarnessProfile {
  tier: ModelTier
  prompt: PromptDensity
  /** Tool names to advertise; `null` = every registered tool. */
  tools: string[] | null
}

/**
 * The core loop a small model can be expected to drive reliably: read, search,
 * edit, run. `Skill` stays because loading a skill is how a small model gets
 * procedural help; the rest are discoverable only to larger models for now.
 */
export const SMALL_MODEL_TOOLS: readonly string[] = [
  'Bash',
  'BashOutput',
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'Skill',
]

export function resolveHarnessProfile(
  tier: ModelTier | undefined,
  override?: HarnessProfileOverride,
): HarnessProfile {
  const resolved: ModelTier = tier ?? 'standard'
  const base =
    resolved === 'small'
      ? { prompt: 'compact' as const, tools: [...SMALL_MODEL_TOOLS] }
      : { prompt: 'full' as const, tools: null }
  return {
    tier: resolved,
    prompt: override?.prompt ?? base.prompt,
    // `??` and not `||`: an explicit empty list means "advertise no tools",
    // which is a real configuration and not the same as no opinion.
    tools: override?.tools ?? base.tools,
  }
}
