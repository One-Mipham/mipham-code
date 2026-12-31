import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ProviderConfig, StreamChunk } from '@mipham/shared'
import { OpenAICompatProvider, serializeToolArguments } from '../../src/providers/openai-compat'
import { UNNAMED_TOOL_CALL } from '../../src/shared/constants'

// 会话日志在 `append` 时即落盘（325-009），所以这些用例必须把 home 隔离到临时目录，
// 否则测试会往开发者真实的 `~/.mipham/sessions/` 里追加会话。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-session-openai-compat`,
  }
})

// ── Helpers ──

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.test.com/v1',
    apiKey: 'sk-test-key-direct',
    models: [
      {
        id: 'gpt-5',
        name: 'GPT-5',
        providerId: 'openai',
        contextWindow: 128_000,
        maxOutput: 32_000,
        vision: true,
        status: 'active',
      },
      {
        id: 'gpt-4',
        name: 'GPT-4',
        providerId: 'openai',
        contextWindow: 32_000,
        maxOutput: 8_000,
        vision: false,
        status: 'deprecated',
      },
    ],
    ...overrides,
  }
}

async function collectChunks(gen: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const c of gen) chunks.push(c)
  return chunks
}

function makeSSEResponse(lines: string[]): Response {
  const body = new ReadableStream({
    start(controller) {
      const text = lines.join('\n') + '\n'
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })

  return new Response(body, { status: 200 })
}

// ── Tests ──

describe('OpenAICompatProvider', () => {
  // Use real env for API key resolution tests
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env = { ...originalEnv }
  })

  afterEach(() => {
    process.env = originalEnv
  })

  // ═══════════════════════════════════════════
  // chat — happy path
  // ═══════════════════════════════════════════

  it('should stream text chunks from SSE response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"content":"Hello"},"index":0}]}',
          'data: {"choices":[{"delta":{"content":" world"},"index":0}]}',
          'data: {"choices":[{"finish_reason":"stop"}],"index":0}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const textChunks = chunks.filter((c) => c.type === 'text')
    expect(textChunks).toHaveLength(2)
    expect(textChunks[0]!.content).toBe('Hello')
    expect(textChunks[1]!.content).toBe(' world')
    expect(chunks.some((c) => c.type === 'stop')).toBe(true)
  })

  it('accepts SSE data: lines without the optional space', async () => {
    // The SSE spec makes the space after `data:` optional. A gateway that omits
    // it used to have every chunk silently skipped, ending as an empty answer.
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse(['data:{"choices":[{"delta":{"content":"Hi"},"index":0}]}', 'data:[DONE]']),
      ) as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] }),
    )

    expect(chunks.filter((c) => c.type === 'text').map((c) => c.content)).toEqual(['Hi'])
    expect(chunks.some((c) => c.type === 'stop')).toBe(true)
  })

  it('should send system prompt as system message', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'gpt-5',
        messages: [],
        systemPrompt: 'You are helpful.',
      }),
    )

    const messages = capturedBody.messages as Array<{ role: string }>
    expect(messages[0]).toEqual({ role: 'system', content: 'You are helpful.' })
  })

  // 引擎把「上一轮 provider 出错」存成数组里的 `system` 条目（好让 resume 渲染 ⚠ 行）。
  // 它是一句 **UI 说明**，不是指令 —— 而 `system` 是最高权限的角色，且这句话里嵌着
  // provider 给的原文。所以它不能原样发出去。
  it('mid-array system 条目不以 system 角色发出（是 UI 行，不是指令）', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'gpt-5',
        messages: [
          { role: 'user', content: 'first' },
          { role: 'system', content: '⚠ Model error: boom' },
          { role: 'assistant', content: 'retry' },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{ role: string; content: string }>
    // 前半：它没被**当成指令**发出去（角色序列里没有 system）
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    // 后半：它的**正文也一并消失** —— 只改角色、内容仍随请求出去，仍等于把这段话
    // 送进对话（只是换了名义）。两半在同一次请求上取反，各自承重。
    expect(JSON.stringify(messages)).not.toContain('boom')
  })

  // 对照：`system` 条目并非一律被丢 —— 数组**开头**的那个仍是合法 header（引擎自己的
  // 汇总调用曾用这个形状，且 OpenAI 兼容端点确实接受开头一条 system）。
  it('没有 systemPrompt 时，开头的 system 条目仍然原样发出', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'gpt-5',
        messages: [
          { role: 'system', content: 'You are terse.' },
          { role: 'user', content: 'hi' },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{ role: string }>
    expect(messages[0]).toEqual({ role: 'system', content: 'You are terse.' })
    expect(messages).toHaveLength(2)
  })

  // 原测试名 `should default max_tokens to 8192 when not specified` 断言的是**旧（错）行为**：
  // 它把「模型声明的 maxOutput 从不被使用」这个缺陷固化成了绿灯（`makeConfig()` 给 gpt-5
  // 声明了 maxOutput: 32_000，而发出的永远是 8192）。故拆成两条：一条把声明值换成正确行为，
  // 一条保留原测试的真意 —— 兜底仍在（未声明的模型 id 没有可发的上限）。
  it('sends the declared maxOutput instead of the 8192 fallback (gpt-5 → 32000)', async () => {
    // 会让这条失败的改动：把 max_tokens 退回 `req.maxTokens || 8192`（声明值再次无施加点），
    // 或改成 `req.maxTokens` 缺省时忽略 config.models 里的声明。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] }),
    )

    expect(capturedBody.max_tokens).toBe(32_000)
  })

  it('falls back to 8192 when the model declares no maxOutput', async () => {
    // 会让这条失败的改动：把声明值路径写成无兜底（未声明的 id ⇒ undefined ⇒ 请求体
    // 少一个 max_tokens，或发出 `max_tokens: undefined`）。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({ model: 'not-a-declared-model', messages: [{ role: 'user', content: 'hi' }] }),
    )

    expect(capturedBody.max_tokens).toBe(8192)
  })

  it('asks for the usage chunk, so token counts are measured rather than assumed', async () => {
    // 会让这条失败的改动：去掉 `stream_options`。那时服务端从不发最后的 usage 块，
    // `usage` 事件永不出现 ⇒ 子代理与页脚记的 token 数恒为 0 —— 读起来像「免费」，
    // 而不是「没测」。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(capturedBody.stream_options).toEqual({ include_usage: true })
  })

  it('splits cached prompt tokens out of inputTokens into cacheReadTokens', async () => {
    // 会让这条失败的改动：usage 块直接透传 prompt_tokens。OpenAI 兼容的
    // `prompt_tokens` **含**缓存命中，不拆开的话"未缓存输入"会被算大，
    // 而缓存命中为 0（≡ 缓存不要钱）。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":50,"prompt_tokens_details":{"cached_tokens":800}}}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const usage = chunks.find((c) => c.type === 'usage')
    expect(usage).toMatchObject({
      inputTokens: 200, // 1000 prompt - 800 cached
      outputTokens: 50,
      cacheReadTokens: 800,
    })
    // OpenAI reports no cache-write bucket — absent, not 0.
    expect(usage).not.toHaveProperty('cacheWriteTokens')
  })

  it('keeps inputTokens whole when the provider reports no cache details', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":50}}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const usage = chunks.find((c) => c.type === 'usage')
    expect(usage).toMatchObject({ inputTokens: 1000, outputTokens: 50 })
    expect(usage).not.toHaveProperty('cacheReadTokens')
    expect(usage).not.toHaveProperty('cacheWriteTokens')
  })

  it('should include tools with function wrapper', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'gpt-5',
        messages: [],
        tools: [{ name: 'read', description: 'Read file', parameters: {} }],
      }),
    )

    const tools = capturedBody.tools as Array<{
      type: string
      function: Record<string, unknown>
    }>
    expect(tools).toHaveLength(1)
    expect(tools[0]!.type).toBe('function')
    expect(tools[0]!.function.name).toBe('read')
  })

  it('should convert multi-modal messages with images', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'gpt-5',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Describe this:' },
              { type: 'image_url', image_url: { url: 'https://example.com/img.png' } },
            ],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string }>
    }>
    expect(messages[0]!.role).toBe('user')
    expect(Array.isArray(messages[0]!.content)).toBe(true)
    const parts = messages[0]!.content as Array<{ type: string }>
    expect(parts[0]).toEqual({ type: 'text', text: 'Describe this:' })
    expect(parts[1]).toEqual({
      type: 'image_url',
      image_url: { url: 'https://example.com/img.png' },
    })
  })

  // ═══════════════════════════════════════════
  // chat — tool calls
  // ═══════════════════════════════════════════

  it('should yield tool_use for tool_calls in SSE delta', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read","arguments":"{\\"file\\":\\"a.ts\\"}"}}]},"index":0}]}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.name).toBe('read')
    expect(toolUses[0]!.toolUse!.input).toEqual({ file: 'a.ts' })
  })

  it('rejects deeply nested tool arguments as a parse error instead of poisoning history', async () => {
    const deep = (() => {
      let v: unknown = 'leaf'
      for (let i = 0; i < 80; i++) v = { a: v }
      return v
    })()
    const event = {
      choices: [
        {
          delta: {
            tool_calls: [
              { id: 'call_1', function: { name: 'write', arguments: JSON.stringify(deep) } },
            ],
          },
          index: 0,
        },
      ],
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValue(makeSSEResponse([`data: ${JSON.stringify(event)}`, 'data: [DONE]']))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))
    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.input).toMatchObject({
      _parseError: expect.stringContaining('nested too deeply'),
    })
  })

  it('assigns a fallback id to a tool call missing an id', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"read","arguments":"{\\"file\\":\\"a.ts\\"}"}}]},"index":0}]}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.id).toMatch(/^call_/)
    expect(toolUses[0]!.toolUse!.name).toBe('read')
  })

  it('keeps a tool call missing a name under a synthetic name instead of dropping it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_1","function":{"arguments":"{\\"x\\":1}"}}]},"index":0}]}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    // The call still reaches the engine. Dropping it here made the turn end as a
    // silent short answer; the synthetic name routes it to the unknown-tool path,
    // which returns an error result the model can act on.
    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.name).toBe(UNNAMED_TOOL_CALL)
    expect(toolUses[0]!.toolUse!.id).toBe('call_1')
    expect(toolUses[0]!.toolUse!.input).toEqual({ x: 1 })
  })

  // ═══════════════════════════════════════════
  // chat — output truncation (finish_reason: 'length')
  // ═══════════════════════════════════════════

  it('test_a_length_finish_reason_marks_the_stop_as_truncated', async () => {
    // 会让这条失败的改动：删掉 `finish_reason === 'length'` 分支（截断重新落回
    // 「两个分支都不进」的洞里，末帧无条件 stop 抹平一切），或让该分支的 stop
    // 不带 truncated；以及在无条件兜底 stop 上也设 truncated（那会把正常结束标成截断）。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"content":"半截话"},"index":0}]}',
          'data: {"choices":[{"finish_reason":"length"}],"index":0}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const truncatedStops = chunks.filter((c) => c.type === 'stop' && c.truncated === true)
    expect(truncatedStops).toHaveLength(1)
    expect(truncatedStops[0]!.truncationCause).toBe('max_tokens')
  })

  it('test_a_normal_stop_does_not_carry_the_truncated_key', async () => {
    // 会让这条失败的改动：把 truncated 恒设（`truncated: false` 出现在每个 stop 上）——
    // 那会让每一次正常结束的 WS 消息都多一个字段（一次 prompt-cache 前缀抖动）。
    // **只断 `truncated === false` 抓不到这种改动**：`toEqual` 忽略值为 `undefined`
    // 的属性，故必须用 `'truncated' in chunk === false` 钉住键本身不存在。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"content":"done"},"index":0}]}',
          'data: {"choices":[{"finish_reason":"stop"}],"index":0}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const stops = chunks.filter((c) => c.type === 'stop')
    expect(stops.length).toBeGreaterThan(0)
    for (const stop of stops) {
      expect('truncated' in stop).toBe(false)
    }
  })

  it('test_a_stream_that_ends_without_a_terminal_marker_is_marked_truncated', async () => {
    // 会让这条失败的改动：把兜底 stop 改回无条件（不带 truncated）—— 连接在中途
    // 被代理掐断时，回复看起来和一个正常结束的回合一模一样，引擎不会提示「被截断」。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse(['data: {"choices":[{"delta":{"content":"半截话"},"index":0}]}']),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const truncatedStops = chunks.filter((c) => c.type === 'stop' && c.truncated === true)
    expect(truncatedStops).toHaveLength(1)
    expect(truncatedStops[0]!.truncationCause).toBe('connection')
  })

  it('test_a_finish_reason_without_DONE_is_not_mistaken_for_a_cut_stream', async () => {
    // 正对照：有的网关发完 finish_reason 就关流、不发 `[DONE]`。那已经是服务端
    // 宣告结束，不能再标成连接中断（否则每一轮都多一条「被截断」告警）。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"content":"done"},"index":0}]}',
          'data: {"choices":[{"finish_reason":"stop"}],"index":0}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    const stops = chunks.filter((c) => c.type === 'stop')
    expect(stops.length).toBeGreaterThan(0)
    for (const stop of stops) {
      expect('truncated' in stop).toBe(false)
    }
  })

  it('test_a_cut_stream_drops_the_incomplete_tool_call', async () => {
    // 半个 tool_call 的 arguments 不合法（或不完整），不能派发。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"write_file","arguments":"{\\"path\\":\\"a"}}]},"index":0}]}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks.filter((c) => c.type === 'tool_use')).toHaveLength(0)
    expect(chunks.some((c) => c.type === 'stop' && c.truncated === true)).toBe(true)
  })

  it('test_a_truncated_turn_drops_the_incomplete_tool_call', async () => {
    // 会让这条失败的改动：在 length 分支只 yield stop、忘了 `pendingToolCalls.clear()`
    // —— 随后的 `[DONE]` 处理分支会把参数被截断的半个 tool_call 当完整调用下发
    // （`safeParseJson` 对坏 JSON 返回 `{ _raw: … }`，调用方看到的是一个参数错的调用）。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"{\\"file\\":\\"a.t"}}]},"index":0}]}',
          'data: {"choices":[{"finish_reason":"length"}],"index":0}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks.filter((c) => c.type === 'tool_use')).toHaveLength(0)
  })

  it('test_the_request_sends_the_models_declared_max_output', async () => {
    // 会让这条失败的改动：`max_tokens` 退回常量兜底（`req.maxTokens || 8192`），
    // 或把优先级顺序调成「声明值 > 显式 req.maxTokens」。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    // gpt-5 在 makeConfig() 里声明 maxOutput: 32_000
    expect(capturedBody.max_tokens).toBe(32_000)
  })

  // ═══════════════════════════════════════════
  // chat — error handling
  // ═══════════════════════════════════════════

  it('should yield error on non-OK response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.type).toBe('error')
    expect(chunks[0]!.error).toContain('401')
  })

  it('should yield error when response body is null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.type).toBe('error')
    expect(chunks[0]!.error).toContain('No response body')
  })

  // ── 流**中**的错误（HTTP 已经 200 之后的那个） ──
  //
  // 端点先回过 200 才开始流，之后出错只能以 `data: {"error": {...}}` 的形状到达 ——
  // 没有 `choices`。原先它掉进 `if (!choice) continue`，循环走到末尾，下面那句
  // `yield { type: 'stop' }` 把这一轮**收成正常结束**：既不报错、也不触发重试或回退，
  // 用户拿到的是一条**静默的空回答**。
  //
  // 三条判据缺一不可：错误**浮出来**、**不再伪装成 stop**、`retryable` 跟着错误类型走。
  it('流中的 `data: {"error"}` 浮成 error 块，不再伪装成正常收尾', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"error":{"message":"upstream exploded","type":"server_error"}}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks.map((c) => c.type)).toEqual(['error'])
    expect(chunks[0]!.error).toContain('upstream exploded')
    // 认不出的/瞬时类型保持可重试 —— 静默丢掉它才是原缺陷。
    expect(chunks[0]!.retryable).toBe(true)
  })

  it('流中的确定性错误（content filter）标 `retryable: false`', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"error":{"message":"blocked","code":"content_filter"}}',
          'data: [DONE]',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(chunks.map((c) => c.type)).toEqual(['error'])
    expect(chunks[0]!.retryable).toBe(false)
  })

  it('非 OK 响应也带上 `retryable`（401 不重发、503 重发）', async () => {
    for (const [status, expected] of [
      [401, false],
      [400, false],
      [503, true],
    ] as const) {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(new Response('nope', { status })) as unknown as typeof fetch
      const provider = new OpenAICompatProvider(makeConfig())
      const chunks = await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))
      expect(chunks[0]!.type, `HTTP ${status}`).toBe('error')
      expect(chunks[0]!.retryable, `HTTP ${status}`).toBe(expected)
    }
  })

  // ═══════════════════════════════════════════
  // API key resolution
  // ═══════════════════════════════════════════

  it('should resolve API key from env var pattern ${NAME}', async () => {
    process.env.TEST_KEY = 'resolved-key'
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ apiKey: '${TEST_KEY}' }))
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(capturedHeaders['Authorization']).toBe('Bearer resolved-key')
  })

  it('should use direct key when no env var pattern', async () => {
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ apiKey: 'sk-direct-key' }))
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(capturedHeaders['Authorization']).toBe('Bearer sk-direct-key')
  })

  it('should return empty string for missing env var', async () => {
    delete process.env.MISSING_KEY
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ apiKey: '${MISSING_KEY}' }))
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(capturedHeaders['Authorization']).toBe('Bearer ')
  })

  it('warns clearly when an env credential is the credential-masking sentinel', async () => {
    process.env.MASKED_OPENAI_KEY = '__MIPHAM_CREDENTIAL_MASKED__'
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return makeSSEResponse(['data: [DONE]'])
      }) as unknown as typeof fetch
      const provider = new OpenAICompatProvider(makeConfig({ apiKey: '${MASKED_OPENAI_KEY}' }))
      await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

      const written = stderrSpy.mock.calls.map((c) => String(c[0])).join('')
      expect(written).toContain('MASKED_OPENAI_KEY')
      expect(written).toContain('credential-masking sentinel')
      expect(written).toContain('own terminal')
    } finally {
      stderrSpy.mockRestore()
    }
  })

  // ═══════════════════════════════════════════
  // listModels
  // ═══════════════════════════════════════════

  it('should list only active models', async () => {
    const provider = new OpenAICompatProvider(makeConfig())
    const models = await provider.listModels()

    expect(models).toHaveLength(1)
    expect(models[0]!.id).toBe('gpt-5')
    expect(models[0]!.status).toBe('active')
  })

  it('should exclude deprecated models', async () => {
    const provider = new OpenAICompatProvider(makeConfig())
    const models = await provider.listModels()

    const deprecated = models.find((m) => m.status === 'deprecated')
    expect(deprecated).toBeUndefined()
  })

  // ═══════════════════════════════════════════
  // healthCheck
  // ═══════════════════════════════════════════

  it('should return true on successful health check', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const healthy = await provider.healthCheck()

    expect(healthy).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/models'),
      expect.objectContaining({
        headers: expect.anything(),
      }),
    )
    // Verify the auth header was set correctly
    const callHeaders = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>
    expect(callHeaders?.['Authorization']).toBe('Bearer sk-test-key-direct')
  })

  it('should return false when fetch throws', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('Network error'))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const healthy = await provider.healthCheck()

    expect(healthy).toBe(false)
  })

  it('should return false on non-200 response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 500 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const healthy = await provider.healthCheck()

    expect(healthy).toBe(false)
  })

  it('probeConnectivity reports an HTTP answer as reachable, authentication aside', async () => {
    // A 401 from a live endpoint is "reachable but refused", not "unreachable".
    // /doctor must be able to tell those apart; the boolean healthCheck cannot.
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const probe = await provider.probeConnectivity()

    expect(probe.tested).toBe(true)
    expect(probe.ok).toBe(true)
    expect(probe.detail).toContain('HTTP 401')
  })

  it('probeConnectivity reports a network failure with its reason', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig())
    const probe = await provider.probeConnectivity()

    expect(probe.tested).toBe(true)
    expect(probe.ok).toBe(false)
    expect(probe.detail).toContain('ECONNREFUSED')
  })

  it('probeConnectivity says why it did not test when no key is configured', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ apiKey: '' }))
    const probe = await provider.probeConnectivity()

    expect(probe).toEqual({ tested: false, ok: false, detail: 'no API key configured' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('should resolve env-var templates in baseUrl (${MIPHAM_BASE_URL})', async () => {
    process.env.MIPHAM_BASE_URL = 'http://resolved.example.com/v1'
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ baseUrl: '${MIPHAM_BASE_URL}' }))
    const healthy = await provider.healthCheck()

    expect(healthy).toBe(true)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://resolved.example.com/v1/models',
      expect.anything(),
    )
    delete process.env.MIPHAM_BASE_URL
  })

  // ═══════════════════════════════════════════
  // Config
  // ═══════════════════════════════════════════

  it('should expose config via public property', () => {
    const config = makeConfig()
    const provider = new OpenAICompatProvider(config)
    expect(provider.config).toBe(config)
  })

  // 恢复一个**在工具调用中途**结束的会话时，历史里那条调用必须有结果回应：
  // `tool_calls` 挂着而没有后面的 tool 消息，端点会整条拒收（400）。这条在**出网**
  // 这一层量它 —— 投影里「有没有那条 tool_result」是上游的事，这里读的是真正发出去的
  // 请求体，两半对不上就红。
  it('a resumed interrupted call is answered in the request body — and unanswered without the repair', async () => {
    const { SessionLog, closeInterruptedToolCalls, deriveMessages } =
      await import('../../src/core/session-log')
    const log = new SessionLog('interrupted')
    log.append({ type: 'session/start', at: 1, sessionId: 's1' })
    log.append({ type: 'user/message', at: 2, message: { role: 'user', content: 'run the thing' } })
    log.append({ type: 'tool/call', at: 3, id: 'call_1', name: 'probe', input: {} })

    const broken = deriveMessages(log.events())
    closeInterruptedToolCalls(log)
    const repaired = deriveMessages(log.events())

    async function bodyFor(messages: typeof repaired): Promise<Record<string, unknown>[]> {
      let captured: Record<string, unknown> = {}
      globalThis.fetch = vi.fn().mockImplementation(async (_url, opts) => {
        captured = JSON.parse((opts as { body: string }).body)
        return makeSSEResponse(['data: [DONE]'])
      }) as unknown as typeof fetch
      await collectChunks(new OpenAICompatProvider(makeConfig()).chat({ model: 'gpt-5', messages }))
      return captured.messages as Record<string, unknown>[]
    }

    const callIds = (body: Record<string, unknown>[]) =>
      body.flatMap((m) => ((m.tool_calls as { id: string }[] | undefined) ?? []).map((c) => c.id))
    const answeredIds = (body: Record<string, unknown>[]) =>
      body.filter((m) => m.role === 'tool').map((m) => m.tool_call_id as string)

    // The premise, measured at the boundary: as it comes off disk, the call is
    // asked for and never answered — which is what the endpoint refuses.
    const brokenBody = await bodyFor(broken)
    expect(callIds(brokenBody)).toEqual(['call_1'])
    expect(answeredIds(brokenBody)).toEqual([])

    const repairedBody = await bodyFor(repaired)
    expect(callIds(repairedBody)).toEqual(['call_1'])
    expect(answeredIds(repairedBody)).toEqual(['call_1'])
    // The result carries the reason, so the model knows to check rather than guess.
    const toolMsg = repairedBody.find((m) => m.role === 'tool')!
    expect(String(toolMsg.content)).toMatch(/unknown/i)
  })

  // 工具/MCP/插件违反契约返回对象或数字时，出网的 tool 消息 content 必须仍是文本：
  // 透传会作为 JSON 值进请求体，而 tool 消息的 content 只收字符串。
  it('非字符串 tool_result content 在请求体里被序列化成字符串', async () => {
    let captured: Record<string, unknown> = {}
    globalThis.fetch = vi.fn().mockImplementation(async (_url, opts) => {
      captured = JSON.parse((opts as { body: string }).body)
      return makeSSEResponse(['data: [DONE]'])
    }) as unknown as typeof fetch

    await collectChunks(
      new OpenAICompatProvider(makeConfig()).chat({
        model: 'gpt-5',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call_1',
                content: { files: 3 } as unknown as string,
              },
              { type: 'tool_result', tool_use_id: 'call_2', content: 42 as unknown as string },
            ],
          },
        ],
      }),
    )

    const toolMsgs = (captured.messages as Record<string, unknown>[]).filter(
      (m) => m.role === 'tool',
    )
    // 从请求体 JSON 解析回来后仍须是**字符串**，不是对象/数字。
    expect(toolMsgs.map((m) => m.content)).toEqual(['{"files":3}', '42'])
  })

  it('should strip trailing slashes from baseUrl', async () => {
    let capturedUrl = ''
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      capturedUrl = url as string
      return makeSSEResponse(['data: [DONE]'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new OpenAICompatProvider(makeConfig({ baseUrl: 'https://api.test.com/v1///' }))
    await collectChunks(provider.chat({ model: 'gpt-5', messages: [] }))

    expect(capturedUrl).toBe('https://api.test.com/v1/chat/completions')
  })
})

// ============================================================
// `serializeToolArguments` —— 工具参数重发前的 well-formed 化。
//
// 工具调用参数会随之后**每一次**请求重发：参数名里半个 emoji（孤立代理项）
// 会让 JSON.stringify 产出裸 `\uD800` 转义，严格的 JSON 解析器整轮拒收 ——
// 一次坏输入之后每一轮都失败。
// ============================================================

describe('serializeToolArguments', () => {
  it('replaces a lone surrogate in a parameter name, so the JSON stays parseable', () => {
    const brokenKey = 'emo' + String.fromCharCode(0xd83d) // high surrogate, no partner
    const json = serializeToolArguments({ [brokenKey]: 'x' })
    expect(json).not.toMatch(/\\ud83d/i)
    const roundTripped = JSON.parse(json) as Record<string, unknown>
    expect(roundTripped['emo�']).toBe('x')
  })

  it('replaces a lone surrogate in a value, recursively', () => {
    const broken = String.fromCharCode(0xdc00) // lone low surrogate
    const json = serializeToolArguments({ list: ['a' + broken] })
    expect(json).not.toMatch(/\\udc00/i)
    expect(JSON.parse(json)).toEqual({ list: ['a�'] })
  })

  it('正对照：成对代理项（真 emoji）原样保留', () => {
    expect(JSON.parse(serializeToolArguments({ k: '😀' }))).toEqual({ k: '😀' })
  })

  it('replaces an over-deep input from a saved transcript with a flat marker', () => {
    let deep: unknown = 'leaf'
    for (let i = 0; i < 80; i++) deep = [deep]
    const out = JSON.parse(serializeToolArguments(deep)) as Record<string, unknown>
    expect(out._parseError).toContain('nested too deeply')
  })
})
