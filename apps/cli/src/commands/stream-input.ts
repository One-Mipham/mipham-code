/**
 * `--input-format stream-json` 的输入解析：stdin 是 NDJSON，一行一条用户消息。
 *
 * 只支持**文本**输入。图片等非文本块直接报错而不是丢弃 —— 把一条带图的
 * 消息降级成空/半条消息，模型会得到一段自己没要求的上下文。
 *
 * 接受的形状（与上游消息格式兼容）：
 * - `{"type":"user","message":{"role":"user","content":"…"}}`
 * - `{"type":"user","content":"…"}`
 * - `{"role":"user","content":"…"}`
 * `content` 可以是字符串，或 `[{type:"text",text:"…"}]` 数组。
 */

export type ParsedStreamLine =
  { kind: 'prompt'; prompt: string } | { kind: 'error'; message: string }

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function contentText(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null

  const parts: string[] = []
  for (const block of content) {
    if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') {
      return null
    }
    parts.push(block.text)
  }
  return parts.join('\n')
}

/** 解析一行；不读 stdin、不保存状态。 */
export function parseStreamJsonLine(line: string): ParsedStreamLine {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return { kind: 'error', message: 'not valid JSON' }
  }
  if (!isObject(value)) {
    return { kind: 'error', message: 'expected a JSON object per line' }
  }

  let content: unknown
  if (value.type === 'user') {
    if (isObject(value.message)) {
      content = value.message.content
    } else {
      content = value.content
    }
  } else if (value.role === 'user') {
    content = value.content
  } else {
    const kind = String(value.type ?? value.role ?? 'unknown')
    return { kind: 'error', message: `unsupported input type "${kind}" (expected "user")` }
  }

  const text = contentText(content)
  if (text === null) {
    return {
      kind: 'error',
      message: 'content must be a string or an array of text blocks (only text input is supported)',
    }
  }
  if (!text.trim()) {
    return { kind: 'error', message: 'empty prompt' }
  }
  return { kind: 'prompt', prompt: text }
}

/**
 * 把若干行转成 prompt 序列。空行跳过；坏行抛错并带行号 ——
 * 静默跳过一行会让后续编排错位，而错位的多轮比直接失败更难查。
 */
export async function* readStreamJsonPrompts(lines: AsyncIterable<string>): AsyncGenerator<string> {
  let lineNumber = 0
  for await (const line of lines) {
    lineNumber++
    if (!line.trim()) continue
    const parsed = parseStreamJsonLine(line)
    if (parsed.kind === 'error') {
      throw new Error(`line ${lineNumber}: ${parsed.message}`)
    }
    yield parsed.prompt
  }
}
