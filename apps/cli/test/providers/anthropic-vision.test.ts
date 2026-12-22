import { describe, it, expect, vi, afterEach } from 'vitest'
import type { Message, ProviderConfig, StreamChunk } from '@mipham/shared'
import { AnthropicProvider } from '../../src/providers/anthropic'

/**
 * 工具结果里的图片在 Anthropic 线上的形状：`tool_result.content` 变成
 * 文本块 + image 块的数组（base64 source）。不支持视觉的模型拿到的是同一段
 * 文本加一句说明 —— 绝不把 image 块发给会 400 的模型。
 */

function config(models: ProviderConfig['models']): ProviderConfig {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    protocol: 'anthropic',
    apiKey: 'sk-ant-direct-key',
    models,
  }
}

function model(id: string, vision: boolean): ProviderConfig['models'][number] {
  return {
    id,
    name: id,
    providerId: 'anthropic',
    contextWindow: 200_000,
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
          controller.enqueue(new TextEncoder().encode('data: {"type":"message_stop"}\n'))
          controller.close()
        },
      }),
      { status: 200 },
    ),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch

  const provider = new AnthropicProvider(config(models))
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

describe('AnthropicProvider — 工具结果图片', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('视觉模型：tool_result.content 是文本 + image 块数组', async () => {
    const body = await requestBody([model('claude-vision', true)], 'claude-vision')
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>
    const result = messages[0]!.content[0]!

    expect(result.type).toBe('tool_result')
    expect(Array.isArray(result.content)).toBe(true)
    const blocks = result.content as Array<Record<string, unknown>>
    expect(blocks[0]).toMatchObject({ type: 'text', text: 'Screenshot captured (1KB).' })
    expect(blocks[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'QUJD' },
    })
  })

  it('非视觉模型：不发 image 块，文本里说明图片被省略', async () => {
    const body = await requestBody([model('claude-text', false)], 'claude-text')
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>
    const result = messages[0]!.content[0]!

    expect(typeof result.content).toBe('string')
    expect(result.content).toContain('does not support image input')
    expect(JSON.stringify(result)).not.toContain('QUJD')
  })

  it('非视觉模型：用户历史里的 image_url 也不下发，改成说明文本', async () => {
    const body = await requestBody([model('claude-text', false)], 'claude-text', [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
        ],
      },
    ])
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>
    const blocks = messages[0]!.content

    expect(JSON.stringify(blocks)).not.toContain('"type":"image"')
    expect(JSON.stringify(blocks)).not.toContain('QUJD')
    expect(
      blocks.some(
        (b) => b.type === 'text' && String(b.text).includes('does not support image input'),
      ),
    ).toBe(true)
    expect(blocks[0]).toEqual({ type: 'text', text: 'What is this?' })
  })

  it('视觉模型：用户 image_url 仍转换为 image 块（正控）', async () => {
    const body = await requestBody([model('claude-vision', true)], 'claude-vision', [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }],
      },
    ])
    const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>

    expect(messages[0]!.content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'QUJD' },
    })
  })
})
