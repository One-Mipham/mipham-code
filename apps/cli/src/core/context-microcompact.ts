import type { Message, ToolResultContent } from '../shared/index.ts'
import type { CacheTracker } from './context-token'
import { estimateMessageTokens } from './context-token'

const PLACEHOLDER = '[earlier result omitted]'

interface MicrocompactOptions {
  keepRecent: number // number of recent tool-call pairs to keep intact
}

interface MicrocompactResult {
  messages: Message[]
  tokensSaved: number
}

/**
 * Layer 2: Cache-aware micro-compression.
 *
 * Replaces old tool_result content with a placeholder, preserving message
 * structure. Only compresses messages NOT in the prompt cache to avoid
 * cache invalidation costs.
 */
export function microcompact(
  messages: Message[],
  cacheTracker: CacheTracker,
  options: MicrocompactOptions = { keepRecent: 3 },
): MicrocompactResult {
  const result: Message[] = []
  let tokensSaved = 0

  // Identify tool-call pairs (user query -> assistant tool_use -> user tool_result)
  // Count from the end to keep the most recent ones intact
  const pairCount = countToolPairs(messages)
  const compressBeforePair = Math.max(0, pairCount - options.keepRecent)

  let pairIndex = 0
  let i = 0

  while (i < messages.length) {
    const msg = messages[i]!

    // Check if this starts a tool-call pair
    if (isToolResultUserMessage(msg) && pairIndex < compressBeforePair) {
      // Don't compress if it's in the prompt cache
      if (!cacheTracker.isInCache(msg)) {
        const compressed = compressToolResult(msg)
        result.push(compressed)
        tokensSaved += estimateMessageTokens(msg) - estimateMessageTokens(compressed)
        i++
        pairIndex++
        continue
      }
    }

    // Count pairs as we go
    if (isToolResultUserMessage(msg)) {
      pairIndex++
    }

    result.push(msg)
    i++
  }

  return { messages: result, tokensSaved }
}

function countToolPairs(messages: Message[]): number {
  let count = 0
  for (const msg of messages) {
    if (isToolResultUserMessage(msg)) count++
  }
  return count
}

export function isToolResultUserMessage(msg: Message): boolean {
  if (msg.role !== 'user') return false
  if (!Array.isArray(msg.content)) return false
  return msg.content.some(
    (block: unknown) =>
      block !== null &&
      typeof block === 'object' &&
      (block as unknown as Record<string, unknown>).type === 'tool_result',
  )
}

function compressToolResult(msg: Message): Message {
  if (!Array.isArray(msg.content)) return msg

  const compressed = msg.content.map((block: unknown) => {
    if (
      block !== null &&
      typeof block === 'object' &&
      (block as unknown as Record<string, unknown>).type === 'tool_result'
    ) {
      // 占位符意味着这条结果被省略了 —— 图片同样要丢。只换 content 会把
      // 旧截图永远留在上下文里，压缩对它等于没发生（且它按张计价）。
      const { images: _images, ...rest } = block as ToolResultContent
      return {
        ...rest,
        content: PLACEHOLDER,
      } as ToolResultContent
    }
    return block as ToolResultContent
  })

  return { ...msg, content: compressed }
}

/**
 * Decide whether microcompaction is worth it.
 *
 * Only compress when tokens saved > tokens lost from cache invalidation.
 * The multiplier of 1.5 provides a safety margin.
 *
 * 与「要不要压缩」的触发尺无关：那把尺在 `checkCompression`（本函数只在它之后被问）。
 */
export function shouldMicrocompact(messages: Message[], cacheTracker: CacheTracker): boolean {
  let savingsTokens = 0
  let cacheLossTokens = 0

  for (const msg of messages) {
    if (isToolResultUserMessage(msg)) {
      const tokens = estimateMessageTokens(msg)
      if (cacheTracker.isInCache(msg)) {
        cacheLossTokens += tokens
      } else {
        savingsTokens += tokens * 0.5 // we save ~50% by replacing content
      }
    }
  }

  return savingsTokens > cacheLossTokens * 1.5
}
