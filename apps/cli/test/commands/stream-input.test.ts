import { describe, it, expect } from 'vitest'
import { parseStreamJsonLine, readStreamJsonPrompts } from '../../src/commands/stream-input'

/**
 * `--input-format stream-json` 的输入解析。
 *
 * 输入是 NDJSON：一行一条用户消息。这里只负责「一行 → 一个 prompt」，
 * 不碰 stdin，也不跑引擎 —— 读取与执行都在测试里可替换。
 */

describe('parseStreamJsonLine', () => {
  it('接受上游消息形状：type=user + message.content', () => {
    expect(
      parseStreamJsonLine(
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'hello' } }),
      ),
    ).toEqual({ kind: 'prompt', prompt: 'hello' })
  })

  it('接受 type=user + 顶层 content', () => {
    expect(parseStreamJsonLine(JSON.stringify({ type: 'user', content: 'hello' }))).toEqual({
      kind: 'prompt',
      prompt: 'hello',
    })
  })

  it('接受 role=user 形状', () => {
    expect(parseStreamJsonLine(JSON.stringify({ role: 'user', content: 'hello' }))).toEqual({
      kind: 'prompt',
      prompt: 'hello',
    })
  })

  it('content 是文本块数组时按行拼接', () => {
    const line = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' },
        ],
      },
    })
    expect(parseStreamJsonLine(line)).toEqual({ kind: 'prompt', prompt: 'first\nsecond' })
  })

  it('非 JSON 是错误', () => {
    const result = parseStreamJsonLine('not-json')
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('JSON')
  })

  it('不认识的消息类型是错误，不静默丢弃', () => {
    const result = parseStreamJsonLine(JSON.stringify({ type: 'result', result: 'x' }))
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('result')
  })

  it('空内容是错误（空消息不会到达模型，假装成功更糟）', () => {
    expect(parseStreamJsonLine(JSON.stringify({ type: 'user', content: '   ' })).kind).toBe('error')
  })

  it('非文本块是错误（当前只支持文本输入）', () => {
    const line = JSON.stringify({
      type: 'user',
      content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }],
    })
    const result = parseStreamJsonLine(line)
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('text')
  })
})

describe('readStreamJsonPrompts', () => {
  async function* lines(items: string[]) {
    for (const item of items) yield item
  }

  it('跳过空行，逐行产出 prompt', async () => {
    const prompts: string[] = []
    for await (const prompt of readStreamJsonPrompts(
      lines([
        '',
        JSON.stringify({ type: 'user', content: 'one' }),
        '   ',
        JSON.stringify({ type: 'user', content: 'two' }),
      ]),
    )) {
      prompts.push(prompt)
    }
    expect(prompts).toEqual(['one', 'two'])
  })

  it('坏行报出行号并停止（不继续跑后面的回合）', async () => {
    const seen: string[] = []
    await expect(async () => {
      for await (const prompt of readStreamJsonPrompts(
        lines([
          JSON.stringify({ type: 'user', content: 'one' }),
          '{oops',
          JSON.stringify({ type: 'user', content: 'three' }),
        ]),
      )) {
        seen.push(prompt)
      }
    }).rejects.toThrow(/line 2/)

    expect(seen).toEqual(['one'])
  })
})
