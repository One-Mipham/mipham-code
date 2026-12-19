/**
 * The one place a daemon session's engine is built.
 *
 * The daemon shares a single set of provider instances across sessions, but a
 * session's *selection* (which provider/model its requests leave from) is
 * per-session state. Handing the shared registry itself to `QueryEngine` meant
 * `getActive()` had no session meaning: creating a second session, or a
 * provider fallback inside one session's turn, changed the model other sessions'
 * next request was sent to — with no error anywhere, because the request still
 * succeeds on a valid provider.
 *
 * `fork` keeps the instances and gives the engine its own selection. This
 * factory exists so that invariant is a tested seam instead of a line someone
 * has to remember: `server.ts` calls it, and its tests assert the engine never
 * receives the shared template itself.
 */

import { QueryEngine } from '../core/engine'
import { ExperienceRuleEngine } from '../core/rule-engine.js'
import type { ContextManager } from '../core/context'
import type { PermissionSystem } from '../core/permission'
import type { ProviderRegistry } from '../providers/registry'
import type { ToolDefinition } from '../shared'

export interface DaemonSessionEngineOptions {
  /** Shared registry: provider instances, defaults and the process-wide cap. */
  template: ProviderRegistry
  /** This session's provider and model. */
  provider: string
  model: string
  context: ContextManager
  tools: Map<string, ToolDefinition>
  permission: PermissionSystem
  /** Shared rule engine for this engine generation; omitted in tests. */
  ruleEngine?: ExperienceRuleEngine
}

export function createDaemonEngine(opts: DaemonSessionEngineOptions): QueryEngine {
  const registry = opts.template.fork(opts.provider, opts.model)
  const ruleEngine = opts.ruleEngine ?? new ExperienceRuleEngine()
  return new QueryEngine(registry, opts.context, opts.tools, opts.permission, ruleEngine)
}
