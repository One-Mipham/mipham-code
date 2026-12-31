import { execSync } from 'node:child_process'
import type { ProviderConfig, ModelInfo, Message, StreamChunk } from '../shared/index.ts'
import type { ProviderInstance, ChatRequest, ConnectivityProbe } from './registry'
import {
  fetchWithRetry,
  streamIdleTimeoutMs,
  isRetryableFailure,
  isAbortError,
  createAwakeTimer,
  readErrorBody,
} from './fetch-utils'
import { OLLAMA_PRESET_MODELS, UNNAMED_TOOL_CALL } from '../shared/constants'
import { deepToolInputError, exceedsMaxDepth, toWellFormed } from '../shared/sanitize'
import { appendErrorCode } from '../core/tool-error-codes'
import { warnIfMaskedEnvCredential } from './masked-credential'

/**
 * `JSON.stringify` a tool call's input with lone surrogates made well-formed.
 *
 * Tool arguments are re-sent with every later request, so one broken half of an
 * emoji in a parameter name fails every turn after it — strict JSON parsers
 * reject the bare `\uD800` escape `JSON.stringify` produces for it. Repaired at
 * the point of serialization rather than at ingest: the value still reaches the
 * tool as the model wrote it, and the transcript on disk keeps what happened.
 */
export function serializeToolArguments(input: unknown): string {
  if (exceedsMaxDepth(input)) {
    // History loaded from an old transcript can still hold an over-deep call;
    // replaying it verbatim would make every request fail. Replace only the
    // arguments with a flat marker so the turn can still be sent.
    return JSON.stringify(deepToolInputError(0))
  }
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return toWellFormed(value)
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
        out[toWellFormed(key)] = walk(v)
      }
      return out
    }
    return value
  }
  return JSON.stringify(walk(input))
}

export class OpenAICompatProvider implements ProviderInstance {
  constructor(public config: ProviderConfig) {}

  async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
    // Accept both baseUrl and baseURL (common YAML typo); resolve env templates
    const rawBase = (this.config as any).baseUrl || (this.config as any).baseURL
    const baseUrl =
      this.resolveEnvTemplate(
        rawBase?.replace(/\/+$/, '') || '',
        'OpenAI-compatible provider: baseUrl',
      ) || 'https://api.openai.com/v1'
    const apiKey = this.resolveApiKey(this.config.apiKey)

    // Priority: explicit request override (summarizer / sub-agent call sites) >
    // the model's declared ceiling > 8192. The fallback stays: local `ollama`
    // model ids are not in `config.models`, so their real ceiling is unknown.
    const declaredMaxOutput = this.config.models.find((m) => m.id === req.model)?.maxOutput

    const body = {
      model: req.model,
      messages: this.convertMessages(req.messages, req.systemPrompt, req.model),
      stream: true,
      max_tokens: req.maxTokens || declaredMaxOutput || 8192,
      temperature: req.temperature,
      // Without this the server never sends the final usage chunk, so callers
      // that report token use (sub-agents, the metrics footer) record 0 for
      // every OpenAI-compatible provider — a number that reads as "free" rather
      // than "not measured".
      stream_options: { include_usage: true },
      tools: req.tools?.map((t) => ({ type: 'function', function: t })),
    }

    const response = await fetchWithRetry(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      // The caller's cancellation (e.g. `self-critique`'s 2s budget) has to reach
      // the transport, or it is a no-op: `fetch-utils` only combines a caller
      // signal when this field exists.
      signal: req.signal,
    })

    if (!response.ok) {
      const errText = await readErrorBody(response)
      yield {
        type: 'error',
        error: `OpenAI API error ${response.status}: ${errText}`,
        // 网关可能替上游把 `x-should-retry` 带回来；给了就压过状态规则。
        retryable: isRetryableFailure(response.status, undefined, response.headers),
      }
      return
    }

    if (!response.body) {
      yield { type: 'error', error: 'No response body' }
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    // Track incremental tool calls and reasoning content across streaming deltas
    const pendingToolCalls = new Map<number, { id: string; name: string; arguments: string }>()
    let reasoningContent = ''
    // A cleanly closed connection and a finished reply are otherwise the same
    // stream. `[DONE]` or any `finish_reason` is the server saying it finished;
    // without one the reply was cut on the way (proxy timeout, dropped socket)
    // and must not be reported as a normal stop. The Anthropic path already
    // distinguishes these (`sawTerminalEvent`); this path used to emit a plain
    // stop either way, so a damaged answer looked complete.
    let sawTerminal = false

    // Streaming idle timeout: scaled by reasoning effort so long thinking passes
    // (DeepSeek V4 / reasoning models) aren't mistaken for a stalled connection.
    const STREAM_READ_TIMEOUT_MS = streamIdleTimeoutMs(req.effort)

    // The budget restarts on *progress*, not on any byte. It used to be armed
    // fresh for every `reader.read()`, so a gateway that keeps the socket warm
    // with SSE comment frames (`: keep-alive`) while the answer never starts fed
    // the guard forever — no timeout, no error, the turn waits with no bound.
    let lastProgress = performance.now()

    // The read loop and the fallback stop share one reader, and that reader owns
    // the connection. `engine.ts` breaks out of this generator on the ordinary
    // `stop` chunk, and a sub-agent throws mid-stream on abort — both call
    // `.return()`, which unwinds through here. Without this, a turn that ends
    // normally (or is abandoned) leaves the body unread and uncancelled, so the
    // socket can't be reused. `cancel()` on an already-errored stream rejects, and
    // on a closed one is a no-op — the catch covers the first.
    try {
      while (true) {
        let readResult: Awaited<ReturnType<typeof reader.read>>
        let cancelIdle: (() => void) | undefined
        // What is left of the budget since the last frame the answer could use.
        const remaining = Math.max(0, lastProgress + STREAM_READ_TIMEOUT_MS - performance.now())
        try {
          readResult = await Promise.race([
            reader.read(),
            new Promise<never>((_, reject) => {
              cancelIdle = createAwakeTimer(remaining, () =>
                reject(
                  new Error(
                    `Stream read timeout — no progress for ${Math.round(STREAM_READ_TIMEOUT_MS / 1000)}s`,
                  ),
                ),
              )
            }),
          ])
        } catch (err) {
          // See anthropic.ts: an abort must stay an abort, not become a
          // retryable "stream stalled" error chunk.
          if (isAbortError(err)) throw err
          yield { type: 'error', error: `Stream stalled: ${String(err)}` }
          return
        } finally {
          cancelIdle?.()
        }
        const { done, value } = readResult
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          const trimmed = line.trim()
          // The space after `data:` is optional per the SSE framing grammar
          // (`data:payload` and `data: payload` are both valid). Requiring it
          // dropped every chunk from servers that omit it.
          if (!trimmed || !trimmed.startsWith('data:')) continue
          const data = trimmed.slice(5).replace(/^ /, '')
          if (data === '[DONE]') {
            sawTerminal = true
            // Emit any pending tool calls before stopping
            for (const [idx, tc] of pendingToolCalls) {
              // A nameless call is still a call the model wrote. Dropping it made
              // the turn end as a short answer with no explanation; the synthetic
              // name reaches the engine's unknown-tool path, which returns an
              // error result the model can act on (331-038).
              yield {
                type: 'tool_use',
                toolUse: {
                  type: 'tool_use',
                  id: tc.id || `call_${Date.now()}_${idx}`,
                  name: tc.name || UNNAMED_TOOL_CALL,
                  input: this.safeParseJson(tc.arguments),
                },
              }
            }
            yield { type: 'stop', reasoning_content: reasoningContent }
            return
          }

          try {
            const parsed = JSON.parse(data)
            const choice = parsed.choices?.[0]

            // Capture token usage when available (final chunk with stream_options.include_usage).
            // `prompt_tokens` is inclusive of cache hits here, unlike Anthropic's
            // `input_tokens`; subtract them so the emitted buckets never overlap.
            if (parsed.usage) {
              const promptTokens: number = parsed.usage.prompt_tokens
              const cachedTokens: number | undefined =
                parsed.usage.prompt_tokens_details?.cached_tokens
              yield {
                type: 'usage',
                inputTokens:
                  cachedTokens === undefined
                    ? promptTokens
                    : Math.max(0, promptTokens - cachedTokens),
                outputTokens: parsed.usage.completion_tokens,
                ...(cachedTokens !== undefined ? { cacheReadTokens: cachedTokens } : {}),
              }
            }

            // A mid-stream error arrives as `data: {"error": {...}}` — no `choices`.
            // Previously it fell through `if (!choice) continue`, the loop ran to its
            // end, and the trailing `yield { type: 'stop' }` below made the turn look
            // like a clean finish: no error surfaced, so the engine neither retried
            // nor fell back and the user got a silently empty answer. Surface it as
            // an error chunk instead, which is also what feeds the "name the model and
            // offer a way out" path.
            if (parsed.error) {
              const e = parsed.error as { message?: string; code?: string; type?: string }
              const detail = e.message ?? JSON.stringify(parsed.error)
              yield {
                type: 'error',
                error: `${this.config.id}: ${detail}`,
                retryable: isRetryableFailure(undefined, e.type ?? e.code),
              }
              return
            }

            // Progress = a frame the answer can actually use: content / reasoning /
            // tool-call deltas, finish_reason, or usage. An empty `delta: {}` choice
            // is liveness (some gateways heartbeat choices), not progress — treating
            // it as progress let a silent upstream keep the stall guard alive forever.
            const delta = choice?.delta
            const hasProgress = Boolean(
              parsed.usage ||
              choice?.finish_reason ||
              delta?.content ||
              delta?.reasoning_content ||
              (delta?.tool_calls?.length ?? 0) > 0,
            )
            if (hasProgress) lastProgress = performance.now()
            if (!choice) continue

            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0
                const pending = pendingToolCalls.get(idx) || {
                  id: '',
                  name: '',
                  arguments: '',
                }

                if (tc.id) pending.id = tc.id
                if (tc.function?.name) pending.name = tc.function.name
                if (tc.function?.arguments) pending.arguments += tc.function.arguments

                pendingToolCalls.set(idx, pending)
              }
            }

            if (delta?.content) {
              yield { type: 'text', content: delta.content }
            }

            if (delta?.reasoning_content) {
              reasoningContent += delta.reasoning_content
            }

            // Any finish_reason is the server declaring the reply finished —
            // including ones this code has no branch for (`content_filter`,
            // future values). Recorded before the branches so the trailing stop
            // never mistakes it for a cut connection.
            if (choice.finish_reason) sawTerminal = true

            if (choice.finish_reason === 'tool_calls') {
              // Emit fully accumulated tool calls
              for (const [idx, tc] of pendingToolCalls) {
                // Same treatment as the `[DONE]` path above: a nameless call gets
                // the synthetic name instead of being dropped on the floor.
                yield {
                  type: 'tool_use',
                  toolUse: {
                    type: 'tool_use',
                    id: tc.id || `call_${Date.now()}_${idx}`,
                    name: tc.name || UNNAMED_TOOL_CALL,
                    input: this.safeParseJson(tc.arguments),
                  },
                }
              }
              pendingToolCalls.clear()
            }

            if (choice.finish_reason === 'stop') {
              yield { type: 'stop', reasoning_content: reasoningContent }
            }

            if (choice.finish_reason === 'length') {
              // Truncated: the accumulated tool calls were cut off mid-arguments, so
              // their JSON is incomplete. Drop them rather than dispatching a broken
              // call, and clear the map so the `[DONE]` handler can't emit them either.
              pendingToolCalls.clear()
              yield {
                type: 'stop',
                reasoning_content: reasoningContent,
                truncated: true,
                truncationCause: 'max_tokens',
              }
            }
          } catch {
            // skip unparseable chunks
          }
        }
      }

      // The loop can leave here two ways: after a terminal marker (normal stop,
      // already yielded by the branch above) or because the connection closed
      // without one. Only the second is a damaged reply. Tool calls accumulated
      // on that path are dropped by not being emitted — the same treatment as
      // the `length` branch, since their arguments were cut mid-JSON.
      yield {
        type: 'stop',
        reasoning_content: reasoningContent,
        ...(sawTerminal ? {} : { truncated: true, truncationCause: 'connection' as const }),
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    if (this.config.id === 'ollama') {
      return this.listOllamaModels()
    }
    return this.config.models.filter((m) => m.status === 'active')
  }

  private listOllamaModels(): ModelInfo[] {
    const seen = new Set<string>()
    const result: ModelInfo[] = []

    // 1. ollama list locally downloaded models
    try {
      const out = execSync('ollama list', { timeout: 5000, encoding: 'utf-8' })
      const lines = out.split('\n').slice(1).filter(Boolean)
      for (const line of lines) {
        const name = line.split(/\s+/)[0]!
        if (!seen.has(name)) {
          seen.add(name)
          result.push({
            id: name,
            name,
            providerId: 'ollama',
            contextWindow: 128_000,
            maxOutput: 32_000,
            vision: false,
            status: 'active',
          })
        }
      }
    } catch {
      // ollama list failed (not installed / not running) → continue with presets
    }

    // 2. Preset models (deduplicated)
    for (const preset of OLLAMA_PRESET_MODELS) {
      if (!seen.has(preset.id)) {
        seen.add(preset.id)
        result.push({
          id: preset.id,
          name: `${preset.id} [${preset.source}]`,
          providerId: 'ollama',
          contextWindow: 128_000,
          maxOutput: 32_000,
          vision: false,
          status: 'active',
        })
      }
    }

    return result
  }

  async healthCheck(): Promise<boolean> {
    try {
      const { url, apiKey } = this.modelsEndpoint()
      const res = await fetchWithRetry(
        url,
        { headers: { Authorization: `Bearer ${apiKey}` } },
        { timeout: 5000, maxRetries: 0 },
      )
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * Detailed reachability for `/doctor`. Unlike `healthCheck`, any HTTP answer
   * counts as reachable: a 401 from a live endpoint means "the endpoint is
   * here and refused this key", which is a different problem from "nothing
   * answered".
   */
  async probeConnectivity(): Promise<ConnectivityProbe> {
    const { url, apiKey } = this.modelsEndpoint()
    if (!apiKey) return { tested: false, ok: false, detail: 'no API key configured' }
    try {
      // 5s timeout so a down endpoint doesn't hang the doctor screen.
      const res = await fetchWithRetry(
        url,
        { headers: { Authorization: `Bearer ${apiKey}` } },
        { timeout: 5000, maxRetries: 0 },
      )
      try {
        await res.body?.cancel()
      } catch {
        /* body already gone */
      }
      return { tested: true, ok: true, detail: `HTTP ${res.status} from ${url}` }
    } catch (err) {
      return {
        tested: true,
        ok: false,
        detail: `${err instanceof Error ? err.message : String(err)} (${url})`,
      }
    }
  }

  /** `/models` on the configured base — the one endpoint both checks share. */
  private modelsEndpoint(): { url: string; apiKey: string } {
    const rawBase = (this.config as any).baseUrl || (this.config as any).baseURL
    const baseUrl =
      this.resolveEnvTemplate(
        rawBase?.replace(/\/+$/, '') || '',
        'OpenAI-compatible provider: baseUrl',
      ) || 'https://api.openai.com/v1'
    return { url: `${baseUrl}/models`, apiKey: this.resolveApiKey(this.config.apiKey) }
  }

  private convertMessages(
    messages: Message[],
    systemPrompt?: string,
    model?: string,
  ): Record<string, unknown>[] {
    const result: Record<string, unknown>[] = []
    // Unknown ids (local ollama models, custom gateways) are treated as
    // text-only for **tool** images: sending an image_url to a model that does
    // not accept it fails the whole request. A declared `vision: false` also
    // strips user/history images (CC 2.1.354-063); unknown ids keep pass-through.
    const declared = model ? this.config.models.find((m) => m.id === model) : undefined
    const supportsImages = declared?.vision === true

    if (systemPrompt) {
      result.push({ role: 'system', content: systemPrompt })
    }

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]!
      if (!msg) continue

      // A `system` entry is a header, not a turn: it belongs in the first slot,
      // and never alongside an already-emitted system prompt. A mid-array entry
      // is a client-generated UI line — the engine stores a provider failure as
      // `system` so a resumed session can render it as an ⚠ line — and passing it
      // through as system role hands text that came *from a provider* the highest
      // authority on the very next turn. anthropic.ts drops system entries
      // outright (its protocol forbids them in the array at all); keeping the
      // head is the part OpenAI-compatible endpoints genuinely accept.
      const isHeader = msg.role === 'system' && i === 0 && result.length === 0
      if (msg.role === 'system' && !isHeader) continue

      // ── String content ──
      if (typeof msg.content === 'string') {
        // Combine: assistant text + next assistant message with tool_use blocks
        const next: Message | undefined = messages[i + 1]
        if (
          msg.role === 'assistant' &&
          (msg.content.length > 0 || msg.reasoning_content) &&
          next &&
          next.role === 'assistant' &&
          typeof next.content !== 'string' &&
          next.content.some((b) => b.type === 'tool_use')
        ) {
          const toolUses = next.content.filter((b) => b.type === 'tool_use')
          const combinedMsg: Record<string, unknown> = {
            role: 'assistant',
            content: msg.content,
            tool_calls: toolUses.map((tu) => ({
              id: tu.id,
              type: 'function',
              function: {
                name: tu.name,
                arguments: serializeToolArguments(tu.input),
              },
            })),
            // DeepSeek V4 thinking mode: every assistant message needs reasoning_content
            reasoning_content: msg.reasoning_content || '',
          }
          result.push(combinedMsg)
          i++ // skip the next message (consumed)
          continue
        }

        const standaloneMsg: Record<string, unknown> = { role: msg.role, content: msg.content }
        // DeepSeek V4 thinking mode: every assistant message needs reasoning_content
        if (msg.role === 'assistant') {
          standaloneMsg.reasoning_content = msg.reasoning_content || ''
        }
        result.push(standaloneMsg)
        continue
      }

      // ── ContentBlock[] ──
      const blocks = msg.content
      const toolUses = blocks.filter((b) => b.type === 'tool_use')
      const toolResults = blocks.filter((b) => b.type === 'tool_result')

      // ── Assistant tool_use → OpenAI tool_calls ──
      if (toolUses.length > 0 && msg.role === 'assistant') {
        const textParts: string[] = []
        for (const b of blocks) {
          if (b.type === 'text') textParts.push(b.text)
          if (b.type === 'thinking') textParts.push(`[Thinking: ${b.thinking}]`)
        }
        const textContent = textParts.join('') || null

        const toolUseMsg: Record<string, unknown> = {
          role: 'assistant',
          content: textContent,
          tool_calls: toolUses.map((tu) => ({
            id: tu.id,
            type: 'function',
            function: {
              name: tu.name,
              arguments: serializeToolArguments(tu.input),
            },
          })),
          // DeepSeek V4 thinking mode: every assistant message needs reasoning_content
          reasoning_content: msg.reasoning_content || '',
        }
        result.push(toolUseMsg)
        continue
      }

      // ── Tool result → OpenAI tool role ──
      if (toolResults.length > 0) {
        // Emit companion text blocks as a user message before tool results
        const textContent =
          blocks
            .filter((b) => b.type === 'text')
            .map((b) => (b.type === 'text' ? b.text : ''))
            .join('') || null
        if (textContent) {
          result.push({ role: 'user', content: textContent })
        }

        // 图片不能放进 tool 消息（该 role 的 content 只收字符串），只能作为
        // **后续 user 消息**的 image_url 块下发。非视觉模型则完全不发图。
        const toolImageParts: unknown[] = []
        for (const tr of toolResults) {
          let content = appendErrorCode(
            typeof tr.content === 'string' ? tr.content : JSON.stringify(tr.content),
            tr.errorCode,
          )
          const images = tr.images ?? []
          if (images.length > 0) {
            if (supportsImages) {
              for (const image of images) {
                toolImageParts.push({
                  type: 'image_url',
                  image_url: {
                    url: `data:${image.mediaType};base64,${image.data}`,
                  },
                })
              }
            } else {
              content += '\n[image omitted: the active model does not support image input]'
            }
          }
          result.push({
            role: 'tool',
            tool_call_id: tr.tool_use_id,
            content,
          })
        }
        if (toolImageParts.length > 0) {
          result.push({
            role: 'user',
            content: [
              { type: 'text', text: '[Image returned by the preceding tool call]' },
              ...toolImageParts,
            ],
          })
        }
        continue
      }

      // ── Regular content blocks (text, image) ──
      const parts: unknown[] = []
      for (const block of blocks) {
        if (block.type === 'text') {
          parts.push({ type: 'text', text: block.text })
        } else if (block.type === 'image_url') {
          if (declared?.vision === false) {
            parts.push({
              type: 'text',
              text: '[image omitted: the active model does not support image input]',
            })
          } else {
            parts.push({ type: 'image_url', image_url: block.image_url })
          }
        }
      }
      result.push({ role: msg.role, content: parts })
    }

    return result
  }

  /** Safely parse JSON, returning an empty object on failure. */
  private safeParseJson(raw: string): Record<string, unknown> {
    if (!raw) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (exceedsMaxDepth(parsed)) return deepToolInputError(raw.length, raw)
        return parsed as Record<string, unknown>
      }
      // A non-object (`null`, `5`, `"x"`, `[]`) must not reach history: it is
      // re-serialized as this call's `arguments` on every later request and
      // poisons the session (CC 2.1.334-017).
      return {
        _parseError:
          `tool input must be a JSON object; received ` +
          `${JSON.stringify(parsed)?.slice(0, 80) ?? String(parsed)}`,
        _raw: raw,
      }
    } catch (err) {
      // Tag the failure instead of handing back a bare fragment: the tool's
      // validator would then report "missing required parameter", and the model
      // would spend its retry supplying a parameter it had already written
      // rather than re-sending the JSON it truncated.
      return {
        _parseError: `${err instanceof Error ? err.message : String(err)}; received ${raw.length} characters`,
        _raw: raw,
      }
    }
  }

  /** Resolve a `${VAR}` / `$VAR` template against the environment. */
  private resolveEnvTemplate(value: string, warnPrefix: string): string {
    let match = value.match(/^\$\{(.+)\}$/)
    if (!match) match = value.match(/^\$([A-Z_][A-Z0-9_]*)$/)
    if (match?.[1]) {
      const varName = match[1]
      const envValue = process.env[varName]
      if (!envValue) {
        process.stderr.write(
          `⚠ ${warnPrefix} references $${varName} but that environment variable is not set\n`,
        )
        return ''
      }
      warnIfMaskedEnvCredential(varName, envValue, warnPrefix)
      return envValue
    }
    return value
  }

  private resolveApiKey(keyTemplate: string): string {
    return this.resolveEnvTemplate(keyTemplate, 'OpenAI-compatible provider: apiKey')
  }
}
