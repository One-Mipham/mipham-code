import type {
  ProviderConfig,
  ModelInfo,
  Message,
  StreamChunk,
  ContentBlock,
} from '../shared/index.ts'
import type { ProviderInstance, ChatRequest, ConnectivityProbe } from './registry'
import { UNNAMED_TOOL_CALL } from '../shared/constants'
import { deepToolInputError, exceedsMaxDepth } from '../shared/sanitize'
import {
  fetchWithRetry,
  streamIdleTimeoutMs,
  isRetryableFailure,
  isAbortError,
  createAwakeTimer,
  readErrorBody,
} from './fetch-utils'
import { appendErrorCode } from '../core/tool-error-codes'
import { warnIfMaskedEnvCredential } from './masked-credential'

interface AnthropicContentBlock {
  type: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  source?: { type: string; media_type: string; data: string }
  tool_use_id?: string
  content?: string | AnthropicContentBlock[]
}

interface AnthropicSSEEvent {
  type: string
  message?: {
    content: AnthropicContentBlock[]
    stop_reason: string | null
  }
  index?: number
  content_block?: AnthropicContentBlock
  delta?: {
    type: string
    text?: string
    thinking?: string
    partial_json?: string
    stop_reason?: string | null
    /**
     * Sits beside `stop_reason` on the `message_delta` event, and is the only
     * explanation that exists when a refusal comes back with no content at all.
     */
    stop_details?: { category?: string; explanation?: string }
  }
  error?: { type: string; message: string }
  usage?: {
    input_tokens: number
    output_tokens: number
    /** Prompt-cache write billed separately from `input_tokens`. */
    cache_creation_input_tokens?: number
    /** Prompt-cache read billed separately from `input_tokens`. */
    cache_read_input_tokens?: number
  }
}

/**
 * Stand-in for a tool result that has no content of its own.
 *
 * `tool_result.content` is normalized to a text block server-side, and an empty
 * one is rejected with a 400 — which fails the *whole* request, history
 * included. Multiple paths produce one: a tool that reports success with no
 * output (`content: ''`), a failed tool with no message, and a log projection
 * whose `content` never got written (`undefined`). All of them mean the same
 * thing to the model, so they get the same words.
 */
const NO_TOOL_OUTPUT = '(no output)'

/** Anthropic beta flags — sent comma-separated in a single `anthropic-beta` header. */
const PROMPT_CACHING_BETA = 'prompt-caching-2024-07-31'
const CONTEXT_1M_BETA = 'context-1m-2025-08-07'
/** Models above this window need the 1M-context beta opt-in on Anthropic's API. */
const CONTEXT_1M_THRESHOLD = 200_000

/**
 * An empty text block is not a stylistic wart — Anthropic rejects it with a 400,
 * and since every message in the request is history, one such block makes the
 * conversation permanently unsendable (every later turn re-sends it).
 */
function isEmptyTextBlock(block: Record<string, unknown>): boolean {
  return block.type === 'text' && block.text === ''
}

export class AnthropicProvider implements ProviderInstance {
  private anthropicVersion = '2023-06-01'

  /**
   * Honour a user-level `baseUrl` override the way `openai-compat` does.
   *
   * The config loader treats `baseUrl` as a **routing** field — it decides where
   * the user's API key is sent, so only trusted (user-level) config may set it
   * (see `config/loader.ts`). Hard-coding the endpoint here silently dropped that
   * override: a user who pointed the provider at a proxy or gateway still had
   * every request sent to `api.anthropic.com`. Read it, with the official
   * endpoint as the fallback the default config (which sets no `baseUrl`) relies
   * on. `baseURL` is accepted too — the same common typo `openai-compat` allows.
   */
  private get baseUrl(): string {
    const configured = this.config.baseUrl ?? (this.config as { baseURL?: string }).baseURL
    const raw = configured?.trim() || process.env.ANTHROPIC_BASE_URL?.trim()
    return raw?.replace(/\/+$/, '') || 'https://api.anthropic.com/v1'
  }

  constructor(public config: ProviderConfig) {}

  /**
   * Are we talking to api.anthropic.com itself, or to a custom `baseUrl`?
   *
   * `anthropic-beta` is a header for Anthropic's own gateway. A custom base URL
   * is by definition some other gateway — a proxy, a corporate relay, an
   * Anthropic-compatible shim — and sending a beta flag that gateway does not
   * implement is a way to turn a working setup into `400 Bad Request` the moment
   * the endpoint changes, with nothing in the message pointing at the header.
   */
  private get isDefaultApiHost(): boolean {
    try {
      return new URL(this.baseUrl).host === 'api.anthropic.com'
    } catch {
      return false
    }
  }

  /**
   * Beta headers this request needs on Anthropic's own gateway.
   *
   * The 1M-context opt-in is only sent for models whose declared context window
   * exceeds 200K, so 200K models keep the minimal prompt-caching-only header.
   * Custom gateways get none (see `isDefaultApiHost`).
   */
  private betaHeadersFor(modelId: string): string[] {
    if (!this.isDefaultApiHost) return []
    const headers = [PROMPT_CACHING_BETA]
    const model = this.config.models.find((m) => m.id === modelId)
    if (model && model.contextWindow > CONTEXT_1M_THRESHOLD) {
      headers.push(CONTEXT_1M_BETA)
    }
    return headers
  }

  async *chat(req: ChatRequest): AsyncGenerator<StreamChunk> {
    const auth = this.requestAuthHeaders()

    // Collect accumulated tool use input (Anthropic streams tool input as partial JSON deltas)
    let currentToolName = ''
    let currentToolId = ''
    let accumulatedToolInput = ''
    // Some gateways put the whole tool input on `content_block_start` and send
    // no `input_json_delta` at all. Keeping it separate from the delta buffer
    // means a standard `input: {}` start still pairs with deltas unchanged,
    // while a non-empty start input can stand on its own at block stop.
    let startedToolInput: Record<string, unknown> | null = null

    // Set when the provider reports `stop_reason: 'max_tokens'` — the turn was cut
    // off at the output ceiling rather than ended by the model.
    let truncated = false

    // Why it was cut. `'max_tokens'` is recoverable (ask the model to continue);
    // a stream that ends without `message_stop` is not (re-asking re-writes the
    // fragment). Same terminal stop either way — this is the only distinction the
    // provider can supply, so it has to travel with the chunk.
    let truncationCause: 'max_tokens' | 'connection' | undefined

    // Set when the provider reports `stop_reason: 'refusal'`. A refusal is a
    // **successful** response (HTTP 200) that declines to answer, and it may carry
    // an empty content array — so without this the turn ends as a blank screen,
    // because `end_turn` and `refusal` both arrive at the same terminal stop below.
    let refusal: { category?: string; explanation?: string } | undefined

    // Whether this stream reached `message_stop`. A stream that runs out without
    // one was cut — a proxy or gateway closing the connection cleanly looks
    // exactly like a finished response otherwise.
    let sawTerminalEvent = false

    // Tool blocks already emitted. A replayed event is the same call, not a
    // second one; emitting it twice makes the engine run the tool twice.
    const emittedToolIds = new Set<string>()

    // Both terminal emissions go through here so the two flags can never drift
    // apart on one path. Reads `truncated`/`refusal` at call time, so it is
    // declared before either is set.
    const terminalStop = (): StreamChunk => ({
      type: 'stop',
      ...(truncated ? { truncated: true } : {}),
      ...(truncationCause ? { truncationCause } : {}),
      ...(refusal ? { refusal } : {}),
    })

    const messages = this.convertMessages(req.messages, req.model)
    this.markPrefixCacheBreakpoint(messages)

    // Priority: explicit request override (summarizer / sub-agent call sites) >
    // the model's declared ceiling > 4096. The fallback stays: a model id that
    // isn't in `config.models` has no known ceiling.
    const declaredMaxOutput = this.config.models.find((m) => m.id === req.model)?.maxOutput

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens || declaredMaxOutput || 4096,
      stream: true,
      messages,
    }

    if (req.systemPrompt) {
      // Mark the system prompt for prompt caching — it's the largest stable
      // block and byte-identical across turns, so it always hits the cache.
      body.system = [{ type: 'text', text: req.systemPrompt, cache_control: { type: 'ephemeral' } }]
    }

    if (req.temperature !== undefined) {
      body.temperature = req.temperature
    }

    if (req.tools && req.tools.length > 0) {
      const tools: Record<string, unknown>[] = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters || t.input_schema || { type: 'object', properties: {} },
      }))
      // Cache the tools: mark the last tool definition as a breakpoint.
      tools[tools.length - 1]!.cache_control = { type: 'ephemeral' }
      body.tools = tools
    }

    const betaHeaders = this.betaHeadersFor(req.model)
    const response = await fetchWithRetry(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...auth,
        'anthropic-version': this.anthropicVersion,
        ...(betaHeaders.length > 0 ? { 'anthropic-beta': betaHeaders.join(',') } : {}),
      },
      body: JSON.stringify(body),
      // Same as `openai-compat`: without this the caller's signal never reaches
      // the transport, and every per-call cancellation budget is decorative.
      signal: req.signal,
    })

    if (!response.ok) {
      const errText = await readErrorBody(response)
      yield {
        type: 'error',
        error: `Anthropic API error ${response.status}: ${errText}`,
        // 服务端给了 `x-should-retry` 就以它为准：429/5xx 上是「这件事不会有
        // 下一次」，而只看状态会把这一轮挂在一架不可能成功的重试梯子上。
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

    // Streaming idle timeout: scaled by reasoning effort so extended thinking
    // passes aren't mistaken for a stalled connection.
    const STREAM_READ_TIMEOUT_MS = streamIdleTimeoutMs(req.effort)

    // The budget restarts on *progress*, not on any byte. It used to be armed
    // fresh for every `reader.read()`, and this API sends a `ping` event every
    // ~30s on a long request — so the guard could never fire at all while the
    // answer was still silent. Anything the answer can use advances the clock;
    // `ping` is the API saying "still here", which is exactly the thing that
    // must not count as progress.
    let lastProgress = performance.now()

    // The read loop and the trailing stop share one reader, and that reader owns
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
          // An abort is the caller leaving, not the stream stalling: wrapping it
          // into a retryable error chunk made the engine retry a request the user
          // had just cancelled.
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
          if (!trimmed || !trimmed.startsWith('data: ')) continue
          const data = trimmed.slice(6)

          try {
            const event = JSON.parse(data) as AnthropicSSEEvent

            // Progress = an event whose payload the answer can use. `ping` carries
            // nothing and arrives on a fixed schedule, so counting it would make
            // the budget unreachable by construction.
            if (event.type !== 'ping') lastProgress = performance.now()

            switch (event.type) {
              case 'content_block_start': {
                const cb = event.content_block
                if (!cb) continue

                if (cb.type === 'tool_use') {
                  currentToolName = cb.name || ''
                  currentToolId = cb.id || ''
                  accumulatedToolInput = ''
                  const input = cb.input
                  startedToolInput =
                    input &&
                    typeof input === 'object' &&
                    !Array.isArray(input) &&
                    Object.keys(input).length > 0
                      ? input
                      : null
                }
                break
              }

              case 'content_block_delta': {
                const delta = event.delta
                if (!delta) continue

                if (delta.type === 'text_delta' && delta.text) {
                  yield { type: 'text', content: delta.text }
                }

                if (delta.type === 'thinking_delta' && delta.text) {
                  yield { type: 'thinking', thinking: delta.text }
                }

                if (delta.type === 'input_json_delta' && delta.partial_json) {
                  accumulatedToolInput += delta.partial_json
                }
                break
              }

              case 'content_block_stop': {
                // 此刻还无从得知本轮是否被截断 —— `stop_reason` 要到后面的
                // `message_delta` 才到（见下方同名分支）。所以被截断的 `tool_use`
                // 在这里已经发出去了；openai-compat 那条路上「截断即丢弃未完成的
                // tool_call」的处置，这里结构上做不到（它的 finish_reason 与
                // tool_calls 落在同一个响应体里）。**这是有意的不对称，不是漏做**：
                // 要在这里丢弃，就得把 `tool_use` 缓冲到 `message_stop` 再发 ——
                // 那是一次行为变更，不属本次范围。
                // A named call needs accumulated input (the old shape). A *nameless*
                // block is malformed on its own, so it is emitted regardless of
                // whether any input arrived: dropping it left the turn as a silent
                // short answer with nothing for the model to correct (331-038).
                const nameless = !!currentToolId && !currentToolName
                const hasInput = accumulatedToolInput !== '' || startedToolInput !== null
                if ((currentToolId && currentToolName && hasInput) || nameless) {
                  // A replayed block carries the id it was first sent with, so the
                  // id is what tells a second call apart from the same call twice.
                  if (!emittedToolIds.has(currentToolId)) {
                    emittedToolIds.add(currentToolId)

                    let parsedInput: Record<string, unknown> = {}
                    if (accumulatedToolInput === '' && startedToolInput !== null) {
                      // Gateway sent the whole input at once with no deltas.
                      parsedInput = exceedsMaxDepth(startedToolInput)
                        ? deepToolInputError(0)
                        : startedToolInput
                    } else {
                      try {
                        const parsed: unknown = accumulatedToolInput
                          ? JSON.parse(accumulatedToolInput)
                          : {}
                        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                          parsedInput = exceedsMaxDepth(parsed)
                            ? deepToolInputError(accumulatedToolInput.length, accumulatedToolInput)
                            : (parsed as Record<string, unknown>)
                        } else {
                          // `null`, a number, a string or an array is not a tool
                          // input. Storing it verbatim poisoned the session: every
                          // later request re-serialized it as this call's
                          // `arguments` (CC 2.1.334-017).
                          parsedInput = {
                            _parseError:
                              `tool input must be a JSON object; received ` +
                              `${JSON.stringify(parsed)?.slice(0, 80) ?? String(parsed)}`,
                            _raw: accumulatedToolInput,
                          }
                        }
                      } catch (err) {
                        // Same tag as the OpenAI-compatible path: a bare fragment
                        // reaches the validator as "missing required parameter",
                        // which sends the model looking for the wrong mistake.
                        parsedInput = {
                          _parseError: `${err instanceof Error ? err.message : String(err)}; received ${accumulatedToolInput.length} characters`,
                          _raw: accumulatedToolInput,
                        }
                      }
                    }

                    yield {
                      type: 'tool_use',
                      toolUse: {
                        type: 'tool_use',
                        id: currentToolId,
                        name: currentToolName || UNNAMED_TOOL_CALL,
                        input: parsedInput,
                      },
                    }
                  }

                  // Reset accumulator
                  currentToolName = ''
                  currentToolId = ''
                  accumulatedToolInput = ''
                  startedToolInput = null
                }
                break
              }

              case 'message_delta': {
                // Capture token usage for accurate cost tracking. Cache buckets are
                // emitted only when the provider reports them, so "not reported" stays
                // distinguishable from a reported zero.
                if (event.usage) {
                  yield {
                    type: 'usage',
                    inputTokens: event.usage.input_tokens,
                    outputTokens: event.usage.output_tokens,
                    ...(event.usage.cache_read_input_tokens !== undefined
                      ? { cacheReadTokens: event.usage.cache_read_input_tokens }
                      : {}),
                    ...(event.usage.cache_creation_input_tokens !== undefined
                      ? { cacheWriteTokens: event.usage.cache_creation_input_tokens }
                      : {}),
                  }
                }
                // Contains stop_reason; also handles late input_json_delta
                if (event.delta?.type === 'input_json_delta' && event.delta.partial_json) {
                  accumulatedToolInput += event.delta.partial_json
                }
                // `max_tokens` means the turn hit the output ceiling. Without this the
                // truncation is indistinguishable from `end_turn`: both arrive here and
                // the terminal stop below looks the same either way.
                const stopReason = event.delta?.stop_reason
                if (stopReason === 'max_tokens') {
                  truncated = true
                  truncationCause = 'max_tokens'
                }
                // A refusal is a successful response that declines to answer, and
                // it can arrive with no content at all. Capture the provider's own
                // reason here — it is the only one that will ever exist, and the
                // stream is the only place it appears.
                if (stopReason === 'refusal') {
                  refusal = {}
                  const details = event.delta?.stop_details
                  if (details?.category !== undefined) refusal.category = details.category
                  if (details?.explanation !== undefined) refusal.explanation = details.explanation
                }
                break
              }

              case 'message_stop': {
                sawTerminalEvent = true
                yield terminalStop()
                return
              }

              case 'error': {
                yield {
                  type: 'error',
                  error: event.error?.message || 'Unknown Anthropic error',
                  retryable: isRetryableFailure(undefined, event.error?.type),
                }
                return
              }
            }
          } catch {
            // Skip unparseable SSE events
          }
        }
      }

      // The stream ran out without `message_stop`. Whatever stopped it, the turn is
      // incomplete — and this is the only place that knows, because a cleanly
      // closed connection and a finished response are otherwise the same stream.
      if (!sawTerminalEvent) {
        truncated = true
        // A `max_tokens` stop seen earlier is the real cause; only an otherwise
        // ordinary stream that just dies is a connection cut.
        truncationCause ??= 'connection'
      }

      yield terminalStop()
    } finally {
      await reader.cancel().catch(() => {})
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.config.models.filter((m) => m.status === 'active')
  }

  async healthCheck(): Promise<boolean> {
    // Anthropic doesn't have a public models list endpoint
    // Use a lightweight check — verify API key format exists
    const { apiKey, authToken } = this.resolveCredentials()
    // A Bearer token (ANTHROPIC_AUTH_TOKEN / gateway token) need not carry the
    // `sk-ant-` prefix — proxying gateways mint their own spellings.
    if (authToken) return true
    return apiKey.length > 0 && apiKey.startsWith('sk-ant-')
  }

  /**
   * Detailed reachability for `/doctor` (331-003).
   *
   * `healthCheck` above only inspects the key's shape — it never touches the
   * network, so the "reachable" it backs is really "configured". This probe
   * asks the API: any HTTP answer (200, 401, 404) proves the endpoint is there,
   * and the status tells the user which problem they have.
   */
  async probeConnectivity(): Promise<ConnectivityProbe> {
    const auth = this.requestAuthHeaders()
    if (!auth['x-api-key'] && !auth.Authorization) {
      return { tested: false, ok: false, detail: 'no API key configured' }
    }
    const url = `${this.baseUrl}/models`
    try {
      const res = await fetchWithRetry(
        url,
        {
          headers: {
            ...auth,
            'anthropic-version': '2023-06-01',
          },
        },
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

  /**
   * Mark the stable conversation prefix for prompt caching. The breakpoint is
   * placed on the last block of the second-to-last message, leaving only the
   * newest message uncached.
   */
  private markPrefixCacheBreakpoint(messages: Record<string, unknown>[]): void {
    if (messages.length < 2) return
    const boundary = messages[messages.length - 2]!
    const content = boundary.content
    if (!Array.isArray(content) || content.length === 0) return
    const lastBlock = content[content.length - 1] as Record<string, unknown>
    lastBlock.cache_control = { type: 'ephemeral' }
  }

  private convertMessages(messages: Message[], model?: string): Record<string, unknown>[] {
    const result: Record<string, unknown>[] = []
    // Keep pass-through for model ids this provider does not know (custom
    // gateway), but honour a declared `vision: false` for both tool-result and
    // user/history images — otherwise a text-only model 400s on every later
    // message once an image is in the conversation (CC 2.1.354-063).
    const declared = model ? this.config.models.find((m) => m.id === model) : undefined
    const supportsImages = declared ? declared.vision : true

    for (const msg of messages) {
      // Anthropic does not allow 'system' role in messages array — it goes to top-level system param
      if (msg.role === 'system') continue

      if (typeof msg.content === 'string') {
        const content: unknown[] = []
        // 空串不产出 text 块（见 isEmptyTextBlock）：用户发了个空消息、或工具返回
        // 空内容时会走到这里，而它会让之后每一轮都 400。
        if (msg.content !== '') content.push({ type: 'text', text: msg.content })
        // DeepSeek V4 thinking mode via Anthropic endpoint: every assistant
        // message must contain a thinking block if any message in history does.
        if (msg.role === 'assistant') {
          const thinkingText = (msg as any).reasoning_content || ''
          content.unshift({ type: 'thinking', thinking: thinkingText })
        }
        // 全部内容都被滤掉的消息**整条**不下发 —— 空 content 数组同样被 API 拒。
        if (content.length > 0) {
          result.push({
            role: msg.role,
            content,
          })
        }
      } else {
        const blocks = (msg.content as ContentBlock[]).map((block) => {
          switch (block.type) {
            case 'text':
              return { type: 'text', text: block.text }

            case 'image_url': {
              if (!supportsImages) {
                return {
                  type: 'text',
                  text: '[image omitted: the active model does not support image input]',
                }
              }
              const url = block.image_url.url
              // Handle data URIs (base64) and regular URLs
              if (url.startsWith('data:')) {
                const [header, data] = url.split(',')
                const mediaType = header?.match(/data:(image\/\w+);base64/)?.[1] || 'image/png'
                return {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: mediaType,
                    data: data || '',
                  },
                }
              }
              // For regular URLs, pass as image_url (Anthropic might not support directly)
              return {
                type: 'image',
                source: {
                  type: 'url',
                  url,
                },
              }
            }

            case 'thinking':
              return {
                type: 'thinking',
                thinking: block.thinking,
              }

            case 'tool_use':
              return {
                type: 'tool_use',
                id: block.id,
                name: block.name,
                // Replaying an over-deep input makes every later request fail;
                // a transcript loaded from disk may predate the ingest guard.
                input: exceedsMaxDepth(block.input) ? deepToolInputError(0) : block.input,
              }

            case 'tool_result': {
              // 空 content 同样整条请求被拒（见 NO_TOOL_OUTPUT）。`||` 而非 `=== ''`：
              // 投影层缺失该字段时这里是 `undefined`，空数组同理。
              // 非字符串（工具/MCP/插件违约返回对象或数字）同样要先成文本 ——
              // 直接透传会作为 JSON 值进请求体，而 API 只收字符串。
              const rawText =
                (typeof block.content === 'string'
                  ? block.content
                  : JSON.stringify(block.content)) || NO_TOOL_OUTPUT
              const text = appendErrorCode(rawText, block.errorCode)
              const images = block.images ?? []
              let content: string | unknown[] = text
              if (images.length > 0) {
                content = supportsImages
                  ? [
                      { type: 'text', text },
                      ...images.map((image) => ({
                        type: 'image',
                        source: {
                          type: 'base64',
                          media_type: image.mediaType,
                          data: image.data,
                        },
                      })),
                    ]
                  : `${text}\n[image omitted: the active model does not support image input]`
              }
              return {
                type: 'tool_result',
                tool_use_id: block.tool_use_id,
                content,
                // 只在失败时下发 —— 成功请求体与改动前逐字节相同，不引入 prompt-cache 前缀抖动
                ...(block.is_error === true ? { is_error: true } : {}),
              }
            }

            default:
              // 未知块类型**无法**原样表达，而 `{type:'text',text:''}` 是一个必然被拒
              // 的载荷 —— 改成丢这一个块（下面的 filter），而不是拿它毒掉整条请求。
              return null
          }
        }) as (Record<string, unknown> | null)[]

        // 丢掉表达不出来的块（未知类型）与空的 text 块。
        const kept = blocks.filter(
          (b): b is Record<string, unknown> => b !== null && !isEmptyTextBlock(b),
        )

        // DeepSeek V4 thinking mode via Anthropic endpoint: every assistant
        // message must contain a thinking block if any message in history does.
        if (msg.role === 'assistant' && !kept.some((b) => b.type === 'thinking')) {
          kept.unshift({ type: 'thinking', thinking: '' })
        }
        if (kept.length === 0) continue
        result.push({ role: msg.role, content: kept })
      }
    }

    return result
  }

  /**
   * Credentials a request carries, separating the two auth schemes:
   * `ANTHROPIC_API_KEY` (or a config key) becomes `x-api-key`, while
   * `ANTHROPIC_AUTH_TOKEN` becomes `Authorization: Bearer`. They are not
   * interchangeable: a gateway that expects the Bearer token answers 401 when a
   * prefixed `x-api-key` is sent instead, and an upstream Anthropic endpoint
   * expects `x-api-key`.
   *
   * `ANTHROPIC_AUTH_TOKEN` is the only credential sent when no API key is
   * configured; when both are present, both headers are sent (matching the
   * provider's own routing rules — `ANTHROPIC_API_KEY` sets `x-api-key`).
   */
  private resolveCredentials(): { apiKey: string; authToken: string } {
    const raw = this.config.apiKey ?? ''
    if (/^\$\{?ANTHROPIC_AUTH_TOKEN\}?$/.test(raw.trim())) {
      return { apiKey: '', authToken: this.resolveApiKey(raw).trim() }
    }
    warnIfMaskedEnvCredential(
      'ANTHROPIC_AUTH_TOKEN',
      process.env.ANTHROPIC_AUTH_TOKEN?.trim(),
      'Anthropic provider: authToken',
    )
    return {
      apiKey: this.resolveApiKey(raw),
      authToken: process.env.ANTHROPIC_AUTH_TOKEN?.trim() ?? '',
    }
  }

  /** Request auth headers for the resolved credentials (never empty values). */
  private requestAuthHeaders(): Record<string, string> {
    const { apiKey, authToken } = this.resolveCredentials()
    const headers: Record<string, string> = {}
    if (apiKey) headers['x-api-key'] = apiKey
    if (authToken) headers.Authorization = `Bearer ${authToken}`
    return headers
  }

  private resolveApiKey(keyTemplate: string): string {
    // Accept both ${VAR} and $VAR syntax
    let match = keyTemplate.match(/^\$\{(.+)\}$/)
    if (!match) match = keyTemplate.match(/^\$([A-Z_][A-Z0-9_]*)$/)
    if (match?.[1]) {
      const varName = match[1]
      const value = process.env[varName]
      if (!value) {
        // A gateway configured with only ANTHROPIC_AUTH_TOKEN legitimately has
        // no ANTHROPIC_API_KEY; warning about the missing one every request is
        // noise, not a misconfiguration.
        if (varName === 'ANTHROPIC_API_KEY' && process.env.ANTHROPIC_AUTH_TOKEN) return ''
        process.stderr.write(
          `⚠ Anthropic provider: apiKey references $${varName} but that environment variable is not set\n`,
        )
        return ''
      }
      warnIfMaskedEnvCredential(varName, value, 'Anthropic provider: apiKey')
      return value
    }
    return keyTemplate
  }
}
