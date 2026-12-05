import type { ContentBlock, Message } from '../shared/types'

/**
 * 压缩摘要器读到的一行消息。
 *
 * 图片只留位置标记，不带 base64 —— 摘要器是文本模型，一张截图的 payload
 * 会把这条消息的 2000 字符预算吃光，而真正要总结的说明文字被挤出去。
 */
export function renderMessageForSummary(msg: Message, limit = 2000): string {
  const content =
    typeof msg.content === 'string' ? msg.content : JSON.stringify(stripImagePayloads(msg.content))
  // 2000 字符是摘要器读得到的上限，但不能是**静默**上限：被切掉的那半里
  // 常是工具结果的结论部分，摘要据此写成「做了什么」而漏掉「结果如何」。
  // 写明省略了多少，摘要器才知道这条不完整。
  if (content.length <= limit) return `[${msg.role}]: ${content}`
  return `[${msg.role}]: ${content.slice(0, limit)} … [${content.length - limit} characters omitted]`
}

function stripImagePayloads(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.map((block): ContentBlock => {
    if (block.type === 'image_url') {
      return { type: 'image_url', image_url: { url: '[image]' } }
    }
    if (block.type === 'tool_result' && block.images && block.images.length > 0) {
      return {
        ...block,
        images: block.images.map(() => ({ mediaType: 'image', data: '[image omitted]' })),
      }
    }
    return block
  })
}
