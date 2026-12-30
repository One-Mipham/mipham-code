import type { ProviderConfig, ModelInfo, Message, StreamChunk } from '../shared/index.ts'
import type { Llm } from './llm'
import { getMetrics } from '../core/metrics'
import type { BudgetStatus, CostBudget } from '../core/budget'

/**
 * The model a secondary call should use when it wants speed rather than depth:
 * the first active model whose id looks like a small one, else whatever is
 * active. Exported so the permission classifier and `self-critique` pick the
 * same model — two private copies of this heuristic would drift apart silently.
 */
/** Tier shorthands an agent definition may use instead of a concrete model id. */
const MODEL_TIER_ALIASES = new Set(['haiku', 'sonnet', 'opus'])

export function pickFastestModel(registry: ProviderRegistry): string {
  const models = registry.listModels?.() ?? []
  const flash = models.find(
    (m) => m.id.toLowerCase().includes('flash') || m.id.toLowerCase().includes('1.5b'),
  )
  return flash ? flash.id : registry.getActiveModel()
}

/**
 * Resolve `permissions.classifierModel` to a model id.
 *
 * Three inputs, three meanings — and the default is the point:
 *
 *  - absent / `'active'` ⇒ the operator's own model. A gate that quietly
 *    downgraded to a cheaper judge would make `auto` mean "judged by something
 *    you did not pick", and the two models do not agree on borderline calls
 *    (measured 2026-09-30: the fast one allowed 8/20 that the reasoning one
 *    blocked, 2/20 the other way).
 *  - `'fast'` ⇒ `pickFastestModel`, falling back to the active model rather
 *    than inventing an id that may not exist.
 *  - anything else ⇒ used verbatim. Whether it exists is the provider's to say;
 *    a second registry here would be a second value domain that drifts.
 */
export function resolveClassifierModel(
  choice: string | undefined,
  registry: ProviderRegistry,
): string {
  if (choice === undefined || choice === '' || choice === 'active') return registry.getActiveModel()
  if (choice === 'fast') return pickFastestModel(registry)
  return choice
}

/**
 * Detail behind a reachability check, for `/doctor` (331-003).
 *
 * `healthCheck` answers a boolean the status line consumes; it cannot say *what*
 * happened. This shape can: `tested: false` means the check was skipped and
 * `detail` is the reason (no key, no endpoint), never a silent "unreachable".
 */
export interface ConnectivityProbe {
  tested: boolean
  /** Reachability, not authentication: any HTTP response means the endpoint answered. */
  ok: boolean
  detail: string
}

export interface ProviderInstance {
  config: ProviderConfig
  chat(req: ChatRequest): AsyncGenerator<StreamChunk>
  listModels(): Promise<ModelInfo[]>
  healthCheck(): Promise<boolean>
  /** Optional detailed probe; `healthCheck` remains the only required contract. */
  probeConnectivity?(): Promise<ConnectivityProbe>
}

export interface ChatRequest {
  model: string
  messages: Message[]
  systemPrompt?: string
  tools?: Record<string, unknown>[]
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
  /** Reasoning effort (low|medium|high|xhigh|max) — scales the streaming idle timeout. */
  effort?: string
  /**
   * Explicit provider id for this request. Omitted = the active provider.
   * Auxiliary tasks (compaction summary, self-critique) use this to target a
   * configured provider/model pair without mutating the session's active
   * selection.
   */
  provider?: string
}

export class ProviderRegistry implements Llm {
  private providers = new Map<string, ProviderInstance>()
  private activeProviderId: string
  private activeModelId: string
  private defaultProviderId: string
  private defaultModelId: string

  constructor(providers: ProviderConfig[], defaultProvider: string, defaultModel: string) {
    this.activeProviderId = defaultProvider
    this.activeModelId = defaultModel
    this.defaultProviderId = defaultProvider
    this.defaultModelId = defaultModel
  }

  /**
   * A second registry over the same provider instances with its own selection.
   *
   * One daemon process serves sessions that may name different providers/models,
   * but `activeProviderId`/`activeModelId` are a single pair on the registry.
   * Sharing that pair let building a second session (or a provider fallback
   * inside one session's turn) change the model the next request of another
   * session was sent to — silently, since the request still succeeds.
   *
   * What is shared, deliberately: the provider instances (their connection and
   * auth state), the default provider/model (fallback routing is process-wide),
   * and a registry-level budget (a process-wide cap). Only the selection is
   * per-fork.
   */
  fork(providerId: string, modelId: string): ProviderRegistry {
    if (!this.providers.has(providerId)) {
      throw new Error(
        `Provider "${providerId}" not registered. Available: ${this.listIds().join(', ')}`,
      )
    }
    const forked = new ProviderRegistry([], providerId, modelId)
    forked.providers = this.providers
    forked.defaultProviderId = this.defaultProviderId
    forked.defaultModelId = this.defaultModelId
    forked.budget = this.budget
    return forked
  }

  /** The configured default provider id (used for fallback routing). */
  getDefaultProviderId(): string {
    return this.defaultProviderId
  }

  /** The configured default model id. */
  getDefaultModelId(): string {
    return this.defaultModelId
  }

  register(id: string, instance: ProviderInstance): void {
    this.providers.set(id, instance)
  }

  get(id: string): ProviderInstance | undefined {
    return this.providers.get(id)
  }

  getActive(): ProviderInstance {
    const p = this.providers.get(this.activeProviderId)
    if (!p) throw new Error(`Provider "${this.activeProviderId}" not registered`)
    return p
  }

  getActiveModel(): string {
    return this.activeModelId
  }

  /** The provider id the active selection belongs to. */
  getActiveProviderId(): string {
    return this.activeProviderId
  }

  /**
   * Resolve a model id (exact id or tier alias) within ONE provider.
   *
   * `findModel` searches every provider, so a model id shared by two providers
   * resolves to whichever was registered first — a sub-agent named with
   * `provider: alpha, model: shared` must be checked against alpha only.
   */
  findModelInProvider(providerId: string, modelId: string): ModelInfo | undefined {
    const provider = this.providers.get(providerId)
    if (!provider) return undefined
    const exact = provider.config.models.find((m) => m.id === modelId)
    if (exact) return exact
    if (!MODEL_TIER_ALIASES.has(modelId)) return undefined
    const tier = provider.config.models.filter(
      (m) => m.status === 'active' && m.id.toLowerCase().includes(`-${modelId}-`),
    )
    return tier.at(-1)
  }

  switchProvider(providerId: string, modelId?: string): void {
    if (!this.providers.has(providerId)) {
      throw new Error(
        `Provider "${providerId}" not registered. Available: ${this.listIds().join(', ')}`,
      )
    }
    this.activeProviderId = providerId
    if (modelId) this.activeModelId = modelId
  }

  listIds(): string[] {
    return Array.from(this.providers.keys())
  }

  listModels(): ModelInfo[] {
    const provider = this.getActive()
    return provider.config.models.filter((m) => m.status === 'active')
  }

  /**
   * `haiku` / `sonnet` / `opus` are **tiers, not ids** — agent definitions
   * (`AgentDefinition.model`) and `--model` spell them that way to mean "the
   * current model of this tier". An exact id always wins, so a provider that
   * really ships a model with that name is unaffected. Otherwise the tier is
   * resolved against the **active provider only**: returning another provider's
   * model would pair an id with a provider that cannot serve it, since the
   * caller passes the resolved id back to the active provider's `chat()`.
   *
   * Within the tier the **last listed** active model wins — provider configs
   * enumerate a family in ascending version order (`…-sonnet-4-6` before
   * `…-sonnet-5`).
   */
  findModel(modelId: string): ModelInfo | undefined {
    for (const provider of this.providers.values()) {
      const model = provider.config.models.find((m) => m.id === modelId)
      if (model) return model
    }
    if (!MODEL_TIER_ALIASES.has(modelId)) return undefined
    const active = this.providers.get(this.activeProviderId)
    if (!active) return undefined
    const tier = active.config.models.filter(
      (m) => m.status === 'active' && m.id.toLowerCase().includes(`-${modelId}-`),
    )
    return tier.at(-1)
  }

  /**
   * Check a single provider's health. Returns undefined if not registered,
   * otherwise the provider's healthCheck() result. Never throws.
   */
  async healthStatus(id: string): Promise<boolean | undefined> {
    const provider = this.providers.get(id)
    if (!provider) return undefined
    try {
      return await provider.healthCheck()
    } catch {
      return false
    }
  }

  /**
   * Detailed reachability for `/doctor`. Falls back to the boolean health check
   * when a provider has no probe, and says so — "reachable" with no detail is
   * still information; "unreachable" invented from a missing method is not.
   */
  async probeConnectivity(id: string): Promise<ConnectivityProbe | undefined> {
    const provider = this.providers.get(id)
    if (!provider) return undefined
    if (provider.probeConnectivity) {
      try {
        return await provider.probeConnectivity()
      } catch (err) {
        return {
          tested: true,
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
        }
      }
    }
    const ok = await this.healthStatus(id)
    return ok === undefined
      ? undefined
      : { tested: false, ok, detail: 'this provider has no detailed probe' }
  }

  /**
   * Health of all registered providers, checked concurrently.
   * Returns a Map of provider id → reachable boolean.
   */
  async healthMap(): Promise<Map<string, boolean>> {
    const ids = this.listIds()
    const results = await Promise.all(
      ids.map(async (id) => [id, (await this.healthStatus(id)) ?? false] as const),
    )
    return new Map(results)
  }

  /** Session cost cap; absent = uncapped. See `core/budget.ts`. */
  private budget?: CostBudget

  /**
   * Install the session cost cap. It lives here, on the one funnel every model
   * request passes through (main loop, sub-agents, daemon sessions), rather than
   * on the engine — a cap the sub-agents could bypass would not be a cap.
   */
  setBudget(budget: CostBudget): void {
    this.budget = budget
  }

  /** Live cap state for `/cost`; undefined when no cap is configured. */
  getBudgetStatus(): BudgetStatus | undefined {
    return this.budget?.status()
  }

  /**
   * @param budget ledger to check and charge for this request. Defaults to the
   * registry's own cap. A surface that serves many sessions through one shared
   * registry (the daemon) passes its per-session ledger here instead — the
   * accounting below is identical, which is the point: the usage-detection and
   * estimate logic must not be re-implemented per caller.
   */
  async *chat(
    req: ChatRequest,
    budget: CostBudget | undefined = this.budget,
  ): AsyncGenerator<StreamChunk> {
    const providerId = req.provider ?? this.activeProviderId
    const provider = req.provider ? this.providers.get(req.provider) : this.getActive()
    if (!provider) {
      yield {
        type: 'error',
        error: `Provider "${providerId}" not registered. Available: ${this.listIds().join(', ')}`,
      }
      return
    }
    const modelId =
      req.model ||
      (providerId === this.activeProviderId
        ? this.activeModelId
        : (provider.config.models.find((m) => m.status === 'active')?.id ?? this.activeModelId))

    // Before anything else — including the metrics counter, which describes
    // requests that were actually sent. A refused request must not reach the
    // provider, and must say why in a chunk the turn can render.
    const blocked = budget?.check(providerId, modelId)
    if (blocked) {
      yield { type: 'error', error: blocked.message }
      return
    }

    const metrics = getMetrics()
    const start = Date.now()
    metrics.modelRequests.inc({ provider: providerId, model: modelId })
    let inputTokens = 0
    let outputTokens = 0
    let cacheReadTokens = 0
    let cacheWriteTokens = 0
    let sawUsage = false
    let sawPayload = false
    let sawError = false
    let sawStop = false
    let outputChars = 0
    try {
      for await (const chunk of provider.chat({ ...req, model: modelId })) {
        if (chunk.type === 'error') {
          sawError = true
          metrics.modelRequestErrors.inc({ provider: providerId, error_type: 'api_error' })
        }
        if (chunk.type === 'usage') {
          sawUsage = true
          inputTokens += chunk.inputTokens ?? 0
          outputTokens += chunk.outputTokens ?? 0
          cacheReadTokens += chunk.cacheReadTokens ?? 0
          cacheWriteTokens += chunk.cacheWriteTokens ?? 0
        }
        if (
          chunk.type === 'text' ||
          chunk.type === 'tool_use' ||
          chunk.type === 'thinking' ||
          chunk.reasoning_content
        ) {
          sawPayload = true
        }
        if (chunk.type === 'stop') sawStop = true
        if (chunk.type === 'text' && chunk.content) outputChars += chunk.content.length
        yield chunk
      }
    } catch (err) {
      metrics.modelRequestErrors.inc({ provider: providerId, error_type: 'exception' })
      throw err
    } finally {
      metrics.modelRequestDurationMs.observe(Date.now() - start, { provider: providerId })
      // A request that never produced content and never reported usage is a
      // failure, not a billed round — recording an estimate for it would charge
      // the user for a request the provider refused.
      if (budget && (sawUsage || sawPayload || (sawStop && !sawError))) {
        budget.record(
          providerId,
          modelId,
          sawUsage
            ? { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
            : estimateUnreportedUsage(req, outputChars),
        )
      }
    }
  }
}

/**
 * Pricing fallback for providers that stream no usage block.
 *
 * Without it the cap would read "free" for exactly those providers and never
 * fire, which is the one failure mode a spending limit cannot have. The
 * heuristic is the same chars/4 one `UsageTracker` uses for its estimate — a
 * estimate, but a conservative one: the prompt estimate is computed from what
 * was actually sent.
 */
function estimateUnreportedUsage(
  req: ChatRequest,
  outputChars: number,
): {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
} {
  const promptChars =
    (req.systemPrompt?.length ?? 0) +
    req.messages.reduce((sum, m) => sum + estimateTextChars(m.content), 0)
  return {
    inputTokens: Math.round(promptChars / 4),
    outputTokens: Math.round(outputChars / 4),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
}

/**
 * Characters of **text** in one message. Images are deliberately not counted:
 * a base64 payload is not a token count, and pricing it as chars/4 would charge
 * a single screenshot as hundreds of thousands of tokens and trip the cap on
 * the first vision turn.
 */
function estimateTextChars(content: Message['content']): number {
  if (typeof content === 'string') return content.length
  let chars = 0
  for (const block of content) {
    switch (block.type) {
      case 'text':
        chars += block.text.length
        break
      case 'thinking':
        chars += block.thinking.length
        break
      case 'tool_use':
        chars += JSON.stringify(block.input).length
        break
      case 'tool_result':
        chars += block.content.length
        break
      // `image_url` blocks are uncounted on purpose.
    }
  }
  return chars
}
