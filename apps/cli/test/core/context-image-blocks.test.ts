import { describe, it, expect } from 'vitest'
import { ContextManager } from '../../src/core/context'
import { messageToEvents, deriveMessages } from '../../src/core/session-log'
import type { Message, ToolResultContent } from '../../src/shared/types'

/**
 * 工具结果的图片通道。
 *
 * 图片以 `ToolImage[]` 挂在 tool_result 块上（`content` 仍是文本）。三件事
 * 必须同时成立，缺一件这个通道就是假的：
 * 1. 投影消息里带图（provider 才有东西可发）；
 * 2. 会话日志能还原带图的消息（model-visible means logged）；
 * 3. token 估计不把 base64 当正文（否则一张截图就触发压缩）。
 */

function manager(): ContextManager {
  return new ContextManager({ maxTokens: 200_000, compactionThreshold: 0.9 })
}

const image = { mediaType: 'image/png', data: 'QUJD' }

describe('ContextManager.addToolResult — 图片', () => {
  it('把图片挂到 tool_result 块上，content 仍是文本', () => {
    const context = manager()

    context.addToolResult('t1', {
      success: true,
      content: 'Screenshot captured (1KB).',
      images: [image],
    })

    const block = context.getMessages()[0]!.content as ToolResultContent[]
    expect(block).toHaveLength(1)
    expect(block[0]).toMatchObject({
      type: 'tool_result',
      tool_use_id: 't1',
      content: 'Screenshot captured (1KB).',
      images: [image],
    })
    expect(block[0]!.is_error).toBeUndefined()
  })

  it('没有图片时不写 images 键（文本通道的字节形状不变）', () => {
    const context = manager()

    context.addToolResult('t1', { success: true, content: 'plain' })

    const block = context.getMessages()[0]!.content as ToolResultContent[]
    expect('images' in block[0]!).toBe(false)
  })

  it('会话日志往返后图片还在（deriveMessages 与内存逐字相等）', () => {
    const context = manager()
    context.addToolResult('t1', { success: true, content: 'shot', images: [image] })

    const messages = context.getMessages() as Message[]
    const replayed = deriveMessages(messages.flatMap((m) => messageToEvents(m, 1)))

    expect(replayed).toEqual(messages)
  })

  it('token 估计不把 base64 当正文（1MB 图片不该触发压缩）', () => {
    const context = manager()
    const huge = { mediaType: 'image/png', data: 'A'.repeat(1_000_000) }

    context.addToolResult('t1', { success: true, content: 'shot', images: [huge] })

    // 1MB 字符按正文估会到 ~30 万 token；按图片估应是几千。
    expect(context.getEstimatedTokens()).toBeLessThan(10_000)
  })

  it('用户消息里的 image_url 也不按 base64 计 token', () => {
    const context = manager()
    const huge = `data:image/png;base64,${'A'.repeat(1_000_000)}`

    context.addMessage({
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: huge } }],
    })

    expect(context.getEstimatedTokens()).toBeLessThan(10_000)
  })
})
