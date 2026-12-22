import { describe, it, expect, vi, afterEach } from 'vitest'
import type { Message, ProviderConfig, StreamChunk } from '@mipham/shared'
import { OpenAICompatProvider } from '../../src/providers/openai-compat'

/**
 * OpenAI 兼容协议里 tool 消息只收字符串，图片只能作为**后续 user 消息**
 * 的 image_url 块下发。非视觉模型则完全不发图，只在工具文本里说明省略。
 */

function config(models: ProviderConfig['models']): ProviderConfig {
  return {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.test.com/v1',
    apiKey: 'sk-test',
    models,
  }
}

function model(id: string, vision: boolean): ProviderConfig['models'][number] {
  return {
    id,
    name: id,
    providerId: 'openai',
    contextWindow: 128_000,
    maxOutput: 8_000,
    vision,
    status: 'active',
  }
}

async function requestBody(
  models: ProviderConfig['models'],
  modelId: string,
  messages?: Message[],
): Promise<Record<string, unknown>> {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: [DONE]\n'))
          controller.close()
        },
      }),
      { status: 200 },
    ),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const provider = new OpenAICompatProvider(config(models))
  const gen = provider.chat({
    model: modelId,
    messages: messages ?? [
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: 'Screenshot captured (1KB).',
            images: [{ mediaType: 'image/png', data: 'QUJD' }],
          },
        ],
      },
    ],
  })
  for await (const _ of gen as AsyncGenerator<StreamChunk>) {
    /* drain */
  }
  const init = fetchMock.mock.calls[0]![1] as { body: string }
  return JSON.parse(init.body) as Record<string, unknown>
}

describe('OpenAICompatProvider — 工具结果图片', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('视觉模型：tool 消息保持文本，图片作为后续 user 消息下发', async () => {
    const body = await requestBody([model('gpt-vision', true)], 'gpt-vision')
    const messages = body.messages as Array<Record<string, unknown>>

    const toolMsg = messages.find((m) => m.role === 'tool')!
    expect(toolMsg.content).toBe('Screenshot captured (1KB).')

    const imageMsg = messages.find((m) => m.role === 'user' && Array.isArray(m.content)) as {
      content: Array<Record<string, unknown>>
    }
    expect(imageMsg).toBeDefined()
    expect(imageMsg.content.some((b) => b.type === 'image_url')).toBe(true)
    const imageBlock = imageMsg.content.find((b) => b.type === 'image_url')!
    expect(imageBlock.image_url).toEqual({ url: 'data:image/png;base64,QUJD' })
  })

  it('非视觉模型：不发图片，工具文本里说明省略', async () => {
    const body = await requestBody([model('gpt-text', false)], 'gpt-text')
    const messages = body.messages as Array<Record<string, unknown>>

    const toolMsg = messages.find((m) => m.role === 'tool')!
    expect(toolMsg.content).toContain('does not support image input')
    expect(JSON.stringify(messages)).not.toContain('image_url')
  })

  it('非视觉模型：用户历史里的 image_url 也不下发，改成说明文本', async () => {
    const body = await requestBody([model('gpt-text', false)], 'gpt-text', [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
        ],
      },
    ])
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>
    const parts = messages[0]!.content

    expect(JSON.stringify(messages)).not.toContain('image_url')
    expect(JSON.stringify(parts)).not.toContain('QUJD')
    expect(
      parts.some(
        (b) => b.type === 'text' && String(b.text).includes('does not support image input'),
      ),
    ).toBe(true)
    expect(parts[0]).toEqual({ type: 'text', text: 'What is this?' })
  })

  it('视觉模型：用户 image_url 照常下发（正控）', async () => {
    const body = await requestBody([model('gpt-vision', true)], 'gpt-vision', [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }],
      },
    ])
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>

    expect(messages[0]!.content[0]).toEqual({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,QUJD' },
    })
  })
})
