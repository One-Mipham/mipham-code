import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Message, ProviderConfig, StreamChunk } from '@mipham/shared'
import { AnthropicProvider } from '../../src/providers/anthropic'
import { UNNAMED_TOOL_CALL } from '../../src/shared/constants'

// ── Helpers ──

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    protocol: 'anthropic',
    apiKey: 'sk-ant-direct-key',
    models: [
      {
        id: 'claude-sonnet-4-6',
        name: 'Claude Sonnet 4.6',
        providerId: 'anthropic',
        contextWindow: 1_000_000,
        maxOutput: 128_000,
        vision: true,
        status: 'active',
      },
      {
        id: 'claude-haiku-4-5',
        name: 'Claude Haiku 4.5',
        providerId: 'anthropic',
        contextWindow: 200_000,
        maxOutput: 32_000,
        vision: true,
        status: 'active',
      },
      {
        id: 'claude-opus-4',
        name: 'Claude Opus 4',
        providerId: 'anthropic',
        contextWindow: 200_000,
        maxOutput: 32_000,
        vision: true,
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

describe('AnthropicProvider', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    process.env = { ...originalEnv }
    // The provider now honours these (Bearer token / base URL via env), so keep every
    // test hermetic regardless of the developer's shell.
    delete process.env.ANTHROPIC_AUTH_TOKEN
    delete process.env.ANTHROPIC_BASE_URL
  })

  afterEach(() => {
    process.env = originalEnv
  })

  // ═══════════════════════════════════════════
  // chat — text streaming (content_block_delta)
  // ═══════════════════════════════════════════

  it('should stream text from content_block_delta events', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const textChunks = chunks.filter((c) => c.type === 'text')
    expect(textChunks).toHaveLength(2)
    expect(textChunks[0]!.content).toBe('Hello')
    expect(textChunks[1]!.content).toBe(' world')
    expect(chunks.some((c) => c.type === 'stop')).toBe(true)
  })

  it('should ignore system-role messages in messages array', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          { role: 'system', content: 'You are a bot.' },
          { role: 'user', content: 'hello' },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{ role: string }>
    expect(messages).toHaveLength(1)
    expect(messages[0]!.role).toBe('user')
  })

  it('should send system prompt as a cached text block', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [],
        systemPrompt: 'You are a helpful assistant.',
      }),
    )

    const system = capturedBody.system as Array<{
      type: string
      text: string
      cache_control: { type: string }
    }>
    expect(system).toHaveLength(1)
    expect(system[0]!.type).toBe('text')
    expect(system[0]!.text).toBe('You are a helpful assistant.')
    expect(system[0]!.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('should omit system field when no system prompt', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    expect(capturedBody.system).toBeUndefined()
  })

  it('should mark the stable message prefix for caching (all but last message)', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          { role: 'user', content: 'first' },
          { role: 'assistant', content: 'reply' },
          { role: 'user', content: 'second' },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; cache_control?: { type: string } }>
    }>
    // Breakpoint lands on the second-to-last message's last block
    expect(messages[1]!.content[messages[1]!.content.length - 1]!.cache_control).toEqual({
      type: 'ephemeral',
    })
    // Newest message stays uncached
    expect(messages[2]!.content[messages[2]!.content.length - 1]!.cache_control).toBeUndefined()
  })

  it('should not add a message breakpoint with fewer than two messages', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'only' }] }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; cache_control?: { type: string } }>
    }>
    expect(messages[0]!.content[0]!.cache_control).toBeUndefined()
  })

  it('should mark the last tool definition for caching', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [],
        tools: [
          {
            name: 'read',
            description: 'Read file',
            parameters: { type: 'object', properties: {} },
          },
          {
            name: 'write',
            description: 'Write file',
            parameters: { type: 'object', properties: {} },
          },
        ],
      }),
    )

    const tools = capturedBody.tools as Array<{ name: string; cache_control?: { type: string } }>
    expect(tools[0]!.cache_control).toBeUndefined()
    expect(tools[1]!.cache_control).toEqual({ type: 'ephemeral' })
  })

  it('should send tools with input_schema', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [],
        tools: [
          {
            name: 'read',
            description: 'Read file',
            parameters: { type: 'object', properties: {} },
          },
        ],
      }),
    )

    const tools = capturedBody.tools as Array<{ name: string; input_schema: unknown }>
    expect(tools).toHaveLength(1)
    expect(tools[0]!.name).toBe('read')
    expect(tools[0]!.input_schema).toEqual({ type: 'object', properties: {} })
  })

  // ═══════════════════════════════════════════
  // chat — tool use (accumulated JSON input)
  // ═══════════════════════════════════════════

  it('should yield tool_use on content_block_stop with accumulated input', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_001","name":"read"}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file\\":\\""}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"test.ts\\"}"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'read test.ts' }],
      }),
    )

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.name).toBe('read')
    expect(toolUses[0]!.toolUse!.id).toBe('toolu_001')
    expect(toolUses[0]!.toolUse!.input).toEqual({ file: 'test.ts' })
  })

  it('emits a tool call whose whole input arrived on content_block_start', async () => {
    // Gateways that send a call's whole input at once put it in the start
    // block and send no input_json_delta. Ignoring start.input dropped the
    // call (or its parameters) — the exact breakage behind missing arguments.
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_whole","name":"read","input":{"file":"whole.ts"}}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'read whole.ts' }],
      }),
    )

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.id).toBe('toolu_whole')
    expect(toolUses[0]!.toolUse!.name).toBe('read')
    expect(toolUses[0]!.toolUse!.input).toEqual({ file: 'whole.ts' })
  })

  it('keeps the delta path when content_block_start carries the usual empty input', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_empty_start","name":"read","input":{}}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"file\\":\\"delta.ts\\"}"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.input).toEqual({ file: 'delta.ts' })
  })

  it('should handle malformed JSON in tool input gracefully', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1","name":"bash"}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"not valid json"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    // 残片要带**说是解析失败**的标记，不能只是一段裸 `_raw`：后者会让参数校验
    // 报「缺少必需参数」，模型于是去补一个它其实写过的参数。
    expect(toolUses[0]!.toolUse!.input).toMatchObject({
      _raw: 'not valid json',
      _parseError: expect.stringContaining('received 14 characters'),
    })
  })

  it('rejects a deeply nested tool input as a parse error', async () => {
    let deep: unknown = 'leaf'
    for (let i = 0; i < 80; i++) deep = { a: deep }
    const start = {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 't1', name: 'bash' },
    }
    const delta = {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(deep) },
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          `data: ${JSON.stringify(start)}`,
          `data: ${JSON.stringify(delta)}`,
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))
    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.input).toMatchObject({
      _parseError: expect.stringContaining('nested too deeply'),
    })
  })

  it('surfaces a tool_use block that carries no name', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t1"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    const toolUses = chunks.filter((c) => c.type === 'tool_use')
    expect(toolUses).toHaveLength(1)
    expect(toolUses[0]!.toolUse!.name).toBe(UNNAMED_TOOL_CALL)
    expect(toolUses[0]!.toolUse!.id).toBe('t1')
    expect(toolUses[0]!.toolUse!.input).toEqual({})
  })

  // ═══════════════════════════════════════════
  // chat — message conversion (multi-modal)
  // ═══════════════════════════════════════════

  it('should convert string content to text block array', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string }>
    }>
    expect(messages[0]!.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('should convert image blocks to Anthropic source format (base64)', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
            ],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; source?: Record<string, string> }>
    }>
    const imageBlock = messages[0]!.content[0]!
    expect(imageBlock.type).toBe('image')
    expect(imageBlock.source).toEqual({
      type: 'base64',
      media_type: 'image/png',
      data: 'iVBORw0KGgo=',
    })
  })

  it('should convert regular URL images to source url format', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: 'https://example.com/photo.png' } }],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; source?: { type: string; url: string } }>
    }>
    expect(messages[0]!.content[0]!.type).toBe('image')
    expect(messages[0]!.content[0]!.source!.type).toBe('url')
    expect(messages[0]!.content[0]!.source!.url).toBe('https://example.com/photo.png')
  })

  it('should convert tool_use blocks', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'call_1',
                name: 'read',
                input: { file_path: '/tmp/x.ts' },
              },
            ],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; id: string; name: string; input: unknown }>
    }>
    // DeepSeek V4 thinking mode: every assistant message gets an empty thinking block
    const thinkingBlock = messages[0]!.content[0]!
    expect(thinkingBlock.type).toBe('thinking')
    const toolUseBlock = messages[0]!.content[1]!
    expect(toolUseBlock.type).toBe('tool_use')
    expect(toolUseBlock.id).toBe('call_1')
    expect(toolUseBlock.input).toEqual({ file_path: '/tmp/x.ts' })
  })

  it('should convert tool_result blocks', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call_1',
                content: 'file contents here',
              },
            ],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<{ type: string; tool_use_id: string; content: string }>
    }>
    const resultBlock = messages[0]!.content[0]!
    expect(resultBlock.type).toBe('tool_result')
    expect(resultBlock.tool_use_id).toBe('call_1')
    // 成功路径的请求体与今日逐字节相同：该键「不存在」，不是被写成 false
    expect('is_error' in resultBlock).toBe(false)
  })

  it('should pass is_error through for a failed tool_result', async () => {
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'call_1',
                content: 'boom',
                is_error: true,
              },
            ],
          },
        ],
      }),
    )

    const messages = capturedBody.messages as Array<{
      role: string
      content: Array<Record<string, unknown>>
    }>
    // 不传 ⇒ 模型被告知每次工具调用都成功
    expect(messages[0]!.content[0]!.is_error).toBe(true)
  })

  // ═══════════════════════════════════════════
  // chat — error handling
  // ═══════════════════════════════════════════

  it('should yield error on non-OK HTTP response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('{"error":{"message":"Invalid API key"}}', { status: 401 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.type).toBe('error')
    expect(chunks[0]!.error).toContain('401')
  })

  it('should yield error when response body is null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(chunks[0]!.type).toBe('error')
  })

  it('should yield error on SSE error event', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"error","error":{"type":"overloaded","message":"Server overloaded"}}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    const errors = chunks.filter((c) => c.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]!.error).toBe('Server overloaded')
  })

  // ═══════════════════════════════════════════
  // API key resolution
  // ═══════════════════════════════════════════

  it('should resolve API key from env var', async () => {
    process.env.ANTHROPIC_KEY = 'sk-ant-env-key'
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_KEY}' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders['x-api-key']).toBe('sk-ant-env-key')
  })

  it('should use direct key when no env pattern', async () => {
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: 'sk-ant-direct' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders['x-api-key']).toBe('sk-ant-direct')
  })

  it('sends Authorization Bearer (not x-api-key) with only ANTHROPIC_AUTH_TOKEN', async () => {
    delete process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token'
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_API_KEY}' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders.Authorization).toBe('Bearer gateway-token')
    expect(capturedHeaders['x-api-key']).toBeUndefined()
  })

  it('sends both headers when ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN are set', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-explicit'
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token'
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_API_KEY}' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders['x-api-key']).toBe('sk-ant-explicit')
    expect(capturedHeaders.Authorization).toBe('Bearer gateway-token')
  })

  it('uses ANTHROPIC_AUTH_TOKEN as Bearer when named in apiKey', async () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token'
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_AUTH_TOKEN}' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders.Authorization).toBe('Bearer gateway-token')
    expect(capturedHeaders['x-api-key']).toBeUndefined()
  })

  it('warns clearly when the env API key is the credential-masking sentinel', async () => {
    process.env.MASKED_ANTHROPIC_KEY = '__MIPHAM_CREDENTIAL_MASKED__'
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return makeSSEResponse(['data: {"type":"message_stop"}'])
      }) as unknown as typeof fetch
      const provider = new AnthropicProvider(makeConfig({ apiKey: '${MASKED_ANTHROPIC_KEY}' }))
      await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

      const written = stderrSpy.mock.calls.map((c) => String(c[0])).join('')
      expect(written).toContain('MASKED_ANTHROPIC_KEY')
      expect(written).toContain('credential-masking sentinel')
    } finally {
      stderrSpy.mockRestore()
    }
  })

  it('warns clearly when ANTHROPIC_AUTH_TOKEN is the credential-masking sentinel', async () => {
    delete process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_AUTH_TOKEN = '__MIPHAM_CREDENTIAL_MASKED__'
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return makeSSEResponse(['data: {"type":"message_stop"}'])
      }) as unknown as typeof fetch
      const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_API_KEY}' }))
      await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

      const written = stderrSpy.mock.calls.map((c) => String(c[0])).join('')
      expect(written).toContain('ANTHROPIC_AUTH_TOKEN')
      expect(written).toContain('credential-masking sentinel')
    } finally {
      stderrSpy.mockRestore()
    }
  })

  it('honours ANTHROPIC_BASE_URL when the provider config sets none', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://gateway.example/v1/'
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token'
    let capturedUrl = ''
    const fetchMock = vi.fn().mockImplementation(async (url, _opts) => {
      capturedUrl = String(url)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_AUTH_TOKEN}' }))
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedUrl).toBe('https://gateway.example/v1/messages')
  })

  it('prefers an explicit config baseUrl over ANTHROPIC_BASE_URL', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://gateway.example/v1'
    let capturedUrl = ''
    const fetchMock = vi.fn().mockImplementation(async (url, _opts) => {
      capturedUrl = String(url)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(
      makeConfig({ baseUrl: 'https://configured.example/v1', apiKey: 'sk-ant-direct' }),
    )
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedUrl).toBe('https://configured.example/v1/messages')
  })

  it('healthCheck accepts a non-sk-ant Bearer token', async () => {
    delete process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_AUTH_TOKEN = 'gateway-token'
    const provider = new AnthropicProvider(makeConfig({ apiKey: '${ANTHROPIC_API_KEY}' }))
    expect(await provider.healthCheck()).toBe(true)
  })

  it('sanitizes an over-deep tool_use input replayed from history', async () => {
    let deep: unknown = 'leaf'
    for (let i = 0; i < 80; i++) deep = { a: deep }
    let capturedBody: {
      messages: Array<{ content: Array<{ type?: string; input?: Record<string, unknown> }> }>
    } = {
      messages: [],
    }
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(String(opts.body))
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(
      provider.chat({
        model: 'claude-sonnet-4-6',
        messages: [
          {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 't1',
                name: 'bash',
                input: deep as Record<string, unknown>,
              },
            ],
          },
        ],
      }),
    )

    const toolBlock = capturedBody.messages[0]!.content.find(
      (b) => (b as { type?: string }).type === 'tool_use',
    )
    expect(toolBlock?.input?._parseError).toContain('nested too deeply')
  })

  it('should send anthropic-version header', async () => {
    let capturedHeaders: Record<string, string> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedHeaders = (opts.headers || {}) as Record<string, string>
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    expect(capturedHeaders['anthropic-version']).toBe('2023-06-01')
    expect(capturedHeaders['anthropic-beta']).toBe(
      'prompt-caching-2024-07-31,context-1m-2025-08-07',
    )
  })

  it('should request the 1M-context beta only for >200K models on the default host', async () => {
    const captureHeaders = async (provider: AnthropicProvider, model: string) => {
      let capturedHeaders: Record<string, string> = {}
      globalThis.fetch = vi.fn().mockImplementation(async (_url, opts) => {
        capturedHeaders = (opts.headers || {}) as Record<string, string>
        return makeSSEResponse(['data: {"type":"message_stop"}'])
      }) as unknown as typeof fetch
      await collectChunks(provider.chat({ model, messages: [] }))
      return capturedHeaders
    }

    const local = new AnthropicProvider(makeConfig())
    expect((await captureHeaders(local, 'claude-haiku-4-5'))['anthropic-beta']).toBe(
      'prompt-caching-2024-07-31',
    )

    const gateway = new AnthropicProvider(makeConfig({ baseUrl: 'https://gateway.example.com/v1' }))
    expect((await captureHeaders(gateway, 'claude-sonnet-4-6'))['anthropic-beta']).toBeUndefined()
  })

  // ═══════════════════════════════════════════
  // chat — output truncation (stop_reason: 'max_tokens')
  // ═══════════════════════════════════════════

  it('test_a_max_tokens_stop_reason_marks_the_stop_as_truncated', async () => {
    // 会让这条失败的改动：message_delta 分支不读 stop_reason（`stop_reason: 'max_tokens'`
    // 又被吞掉），或 message_stop 仍无条件发不带 truncated 的 stop。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"半截话"}}',
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens","stop_sequence":null},"usage":{"output_tokens":8192}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const truncatedStops = chunks.filter((c) => c.type === 'stop' && c.truncated === true)
    expect(truncatedStops).toHaveLength(1)
    expect(truncatedStops[0]!.truncationCause).toBe('max_tokens')
  })

  it('test_a_normal_stop_reason_does_not_carry_the_truncated_key', async () => {
    // 会让这条失败的改动：把 truncated 恒设（每个 stop 都带 `truncated: false`），
    // 或把 `end_turn` / `tool_use` / `stop_sequence` 也当成截断。
    // **只断 `truncated === false` 抓不到恒设** —— `toEqual` 忽略值为 `undefined` 的属性。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_stop","index":0}',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":12}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const stops = chunks.filter((c) => c.type === 'stop')
    expect(stops.length).toBeGreaterThan(0)
    for (const stop of stops) {
      expect('truncated' in stop).toBe(false)
      expect('truncationCause' in stop).toBe(false)
    }
  })

  // ═══════════════════════════════════════════
  // chat — refusal (stop_reason: 'refusal')
  //
  // 拒答是**成功的**响应（HTTP 200），不是错误：它走的是同一条 `message_delta` →
  // `message_stop` 的路，`end_turn` 与它在字节流上同形。而它可以**一个字都不给**
  // （空 content 数组），所以没有这个标记，那一轮在下游就是一块空白屏。
  // ═══════════════════════════════════════════

  it('test_a_refusal_stop_reason_marks_the_stop_and_carries_the_reason', async () => {
    // 会让这条失败的改动：message_delta 分支不读 stop_reason，或 message_stop
    // 仍无条件发不带 refusal 的 stop。**注意这里没有任何 content_block_delta** ——
    // 正是「拒答可能什么都不返回」这个形状。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"message_delta","delta":{"stop_reason":"refusal","stop_details":{"category":"cyber","explanation":"blocked under the usage policy."}},"usage":{"output_tokens":0}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    // 屏幕上不会有任何正文 —— 这就是「空白屏」本身
    expect(chunks.filter((c) => c.type === 'text')).toHaveLength(0)

    const stop = chunks.find((c) => c.type === 'stop')
    expect(stop?.refusal).toEqual({
      category: 'cyber',
      explanation: 'blocked under the usage policy.',
    })
    // 拒答**不是**截断：标成 truncated 等于对用户说一句假话。
    expect('truncated' in (stop ?? {})).toBe(false)
  })

  it('test_a_refusal_without_stop_details_still_raises_the_flag', async () => {
    // 落点不许吊在 `stop_details` 上：它是可选字段。它缺席时下游仍须知道
    // 「这轮被拒了」，否则空白屏的判断又退回起点。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"message_delta","delta":{"stop_reason":"refusal"},"usage":{"output_tokens":0}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const stop = chunks.find((c) => c.type === 'stop')
    expect(stop?.refusal).toBeDefined()
  })

  it('test_a_normal_stop_reason_does_not_carry_the_refusal_key', async () => {
    // 反方向：`end_turn` / `tool_use` 不许被当成拒答 —— 恒设会让每一轮正常回复
    // 都挂一条警告。（`toEqual` 忽略 `undefined` 属性，所以判据用 `in`。）
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi"}}',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":3}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const stops = chunks.filter((c) => c.type === 'stop')
    expect(stops.length).toBeGreaterThan(0)
    for (const stop of stops) {
      expect('refusal' in stop).toBe(false)
    }
  })

  it('test_the_request_sends_the_models_declared_max_output', async () => {
    // 会让这条失败的改动：`max_tokens` 退回常量 4096（声明值无施加点）。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(provider.chat({ model: 'claude-sonnet-4-6', messages: [] }))

    // claude-sonnet-4-6 在 makeConfig() 里声明 maxOutput: 128_000
    expect(capturedBody.max_tokens).toBe(128_000)
  })

  it('falls back to 4096 when the model declares no maxOutput', async () => {
    // 会让这条失败的改动：声明值路径写成无兜底（未声明的 id ⇒ 请求体少一个 max_tokens）。
    let capturedBody: Record<string, unknown> = {}
    const fetchMock = vi.fn().mockImplementation(async (_url, opts) => {
      capturedBody = JSON.parse(opts.body as string)
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    await collectChunks(provider.chat({ model: 'not-a-declared-model', messages: [] }))

    expect(capturedBody.max_tokens).toBe(4096)
  })

  // ═══════════════════════════════════════════
  // listModels
  // ═══════════════════════════════════════════

  it('should list only active models', async () => {
    const provider = new AnthropicProvider(makeConfig())
    const models = await provider.listModels()

    expect(models).toHaveLength(2)
    expect(models.every((m) => m.status === 'active')).toBe(true)
  })

  it('should exclude deprecated models', async () => {
    const provider = new AnthropicProvider(makeConfig())
    const models = await provider.listModels()

    const deprecated = models.find((m) => m.id === 'claude-opus-4')
    expect(deprecated).toBeUndefined()
  })

  // ═══════════════════════════════════════════
  // healthCheck
  // ═══════════════════════════════════════════

  it('should return true for valid Anthropic key format', async () => {
    const provider = new AnthropicProvider(makeConfig({ apiKey: 'sk-ant-valid-key' }))
    const healthy = await provider.healthCheck()
    expect(healthy).toBe(true)
  })

  it('should return false for invalid key format', async () => {
    const provider = new AnthropicProvider(makeConfig({ apiKey: 'not-anthropic-key' }))
    const healthy = await provider.healthCheck()
    expect(healthy).toBe(false)
  })

  it('should return false for empty key', async () => {
    process.env.EMPTY_KEY = ''
    const provider = new AnthropicProvider(makeConfig({ apiKey: '${EMPTY_KEY}' }))
    const healthy = await provider.healthCheck()
    expect(healthy).toBe(false)
  })

  it('probeConnectivity distinguishes a live endpoint from a correct key', async () => {
    // healthCheck above never touches the network. The probe must — and a 401
    // still proves the endpoint answered, which is the fact /doctor reports.
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 401 }))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: 'sk-ant-valid-key' }))
    const probe = await provider.probeConnectivity()

    expect(probe.tested).toBe(true)
    expect(probe.ok).toBe(true)
    expect(probe.detail).toContain('HTTP 401')
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/models'),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-api-key': 'sk-ant-valid-key' }),
      }),
    )
  })

  it('probeConnectivity reports the network error when nothing answers', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('getaddrinfo ENOTFOUND'))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig({ apiKey: 'sk-ant-valid-key' }))
    const probe = await provider.probeConnectivity()

    expect(probe.tested).toBe(true)
    expect(probe.ok).toBe(false)
    expect(probe.detail).toContain('ENOTFOUND')
  })

  it('probeConnectivity says why it did not test when the key is unresolved', async () => {
    process.env.EMPTY_KEY = ''
    const provider = new AnthropicProvider(makeConfig({ apiKey: '${EMPTY_KEY}' }))
    const probe = await provider.probeConnectivity()
    expect(probe).toEqual({ tested: false, ok: false, detail: 'no API key configured' })
  })

  // ═══════════════════════════════════════════
  // Config
  // ═══════════════════════════════════════════

  it('should expose config via public property', () => {
    const config = makeConfig()
    const provider = new AnthropicProvider(config)
    expect(provider.config).toBe(config)
  })
})

// ═══════════════════════════════════════════
// chat — usage 的缓存计费桶
// ═══════════════════════════════════════════

describe('AnthropicProvider — usage 缓存桶', () => {
  it('message_delta 的缓存读写 token 透传到 usage 块', async () => {
    // 会让这条失败的改动：usage 块只挑 input/output，丢掉
    // cache_creation_input_tokens / cache_read_input_tokens —— 会话账里缓存部分恒为 0。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":12,"output_tokens":3,"cache_creation_input_tokens":500,"cache_read_input_tokens":2000}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const usage = chunks.find((c) => c.type === 'usage')
    expect(usage).toMatchObject({
      inputTokens: 12,
      outputTokens: 3,
      cacheReadTokens: 2000,
      cacheWriteTokens: 500,
    })
  })

  it('没有缓存字段时两个桶缺席，而不是 0', async () => {
    // 「没报」与「报了 0」不同形：缺席让 UsageTracker 落默认 0，
    // 但不会被读成 provider 明说的「这次缓存没花钱」。
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        makeSSEResponse([
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":12,"output_tokens":3}}',
          'data: {"type":"message_stop"}',
        ]),
      )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const provider = new AnthropicProvider(makeConfig())
    const chunks = await collectChunks(
      provider.chat({ model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: 'hi' }] }),
    )

    const usage = chunks.find((c) => c.type === 'usage')
    expect(usage).toBeDefined()
    expect(usage).not.toHaveProperty('cacheReadTokens')
    expect(usage).not.toHaveProperty('cacheWriteTokens')
  })
})

// ═══════════════════════════════════════════
// convertMessages — 出网载荷的空块
//
// Anthropic 对空 text 块与空 tool_result.content 是**整条请求 400**，
// 而每条消息都是历史 ⇒ 一个空块让这个会话之后每一轮都发不出去。
// convertMessages 是私有的、且此前没有测试，所以经 provider.chat() 从
// 真实请求体上验 —— 断言的正是发出去的那个字节串，不是某个中间态。
// ═══════════════════════════════════════════

describe('AnthropicProvider — 出网载荷里不留空块', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  async function convertVia(messages: Message[]): Promise<Array<Record<string, unknown>>> {
    let captured: Array<Record<string, unknown>> = []
    globalThis.fetch = vi.fn().mockImplementation(async (_url, opts) => {
      captured = JSON.parse(opts.body as string).messages
      return makeSSEResponse(['data: {"type":"message_stop"}'])
    }) as unknown as typeof fetch

    await collectChunks(
      new AnthropicProvider(makeConfig()).chat({ model: 'claude-sonnet-4-6', messages }),
    )
    return captured
  }

  it('空字符串内容不产出空 text 块，整条消息也不下发', async () => {
    const out = await convertVia([
      { role: 'user', content: '' },
      { role: 'user', content: '   ' },
    ])

    // '   ' 是**非空**文本（合法），空串那条则整条消失 —— 断言这个区别，
    // 而不是「什么都不发」。
    expect(out).toHaveLength(1)
    expect(JSON.stringify(out)).not.toContain('"text":""')
  })

  it('块数组里的空 text 块被丢掉，同一消息的其他块保留', async () => {
    const out = await convertVia([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: '先说这句' },
          { type: 'text', text: '' },
          { type: 'tool_use', id: 'tu_1', name: 'read', input: { path: 'a.ts' } },
        ],
      },
    ])

    const blocks = out[0]!.content as Array<Record<string, unknown>>
    expect(blocks.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use'])
    expect(blocks[1]!.text).toBe('先说这句')
    expect(JSON.stringify(out)).not.toContain('"text":""')
  })

  it("空 content 的 tool_result 拿到占位文案（`''` 与缺失字段两种来路）", async () => {
    const out = await convertVia([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: '' },
          // 投影层缺失该字段时这里是 `undefined` —— 类型上不该发生，线上会发生。
          { type: 'tool_result', tool_use_id: 'b', content: undefined as unknown as string },
        ],
      },
    ])

    const blocks = out[0]!.content as Array<Record<string, unknown>>
    expect(blocks[0]!.content).toBe('(no output)')
    expect(blocks[1]!.content).toBe('(no output)')
  })

  it('非空 tool_result 逐字保留（正控：上面的判据不是恒真的）', async () => {
    const out = await convertVia([
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: '12 files' },
          { type: 'tool_result', tool_use_id: 'b', content: 'boom', is_error: true },
        ],
      },
    ])

    const blocks = out[0]!.content as Array<Record<string, unknown>>
    expect(blocks[0]).toEqual({ type: 'tool_result', tool_use_id: 'a', content: '12 files' })
    expect(blocks[1]).toEqual({
      type: 'tool_result',
      tool_use_id: 'b',
      content: 'boom',
      is_error: true,
    })
  })

  it('非字符串 tool_result content 被序列化成文本，而非透传成 JSON 值（对象/数字）', async () => {
    const out = await convertVia([
      {
        role: 'user',
        content: [
          // 工具/MCP/插件违反契约时来的是对象或数字 —— 类型上不该发生。
          { type: 'tool_result', tool_use_id: 'a', content: { files: 3 } as unknown as string },
          { type: 'tool_result', tool_use_id: 'b', content: 42 as unknown as string },
        ],
      },
    ])

    const blocks = out[0]!.content as Array<Record<string, unknown>>
    // 从请求体 JSON 解析回来后仍须是**字符串**，不是对象/数字。
    expect(blocks[0]!.content).toBe('{"files":3}')
    expect(blocks[1]!.content).toBe('42')
  })

  it('块被滤空的消息整条不下发 —— 空 content 数组同样被 API 拒', async () => {
    // 这条覆盖的是 `kept.length === 0` 那道闸：上面几条都留着至少一个块，
    // 撤掉它测试全绿 ⇒ 闸本身没有被验到。
    const out = await convertVia([
      { role: 'user', content: [{ type: 'text', text: '' }] },
      { role: 'user', content: '这句在' },
    ])

    expect(out).toHaveLength(1)
    expect((out[0]!.content as Array<Record<string, unknown>>)[0]!.text).toBe('这句在')
    for (const m of out) expect((m.content as unknown[]).length).toBeGreaterThan(0)
  })

  it('认不出的块类型被丢掉，而不是变成必然被拒的空 text 块', async () => {
    const out = await convertVia([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张图' },
          { type: 'video', source: 'whatever' },
        ] as unknown as Message['content'],
      },
    ])

    const blocks = out[0]!.content as Array<Record<string, unknown>>
    expect(blocks).toHaveLength(1)
    expect(blocks[0]).toEqual({ type: 'text', text: '看这张图' })
  })

  it('正常历史逐字不变，且每条消息都带非空 content 数组', async () => {
    const out = await convertVia([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])

    // 不写 toEqual：真请求体上 markPrefixCacheBreakpoint 会给倒数第二条
    // 消息的末块补 cache_control —— 那个字段属于另一条路径，不该由本组钉住。
    expect(out.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect((out[0]!.content as Array<Record<string, unknown>>)[0]).toMatchObject({
      type: 'text',
      text: 'hi',
    })
    expect(out[1]!.content).toEqual([
      { type: 'thinking', thinking: '' },
      { type: 'text', text: 'hello' },
    ])
    for (const m of out) {
      expect(Array.isArray(m.content)).toBe(true)
      expect((m.content as unknown[]).length).toBeGreaterThan(0)
    }
  })
})
