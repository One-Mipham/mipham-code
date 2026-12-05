import { describe, it, expect } from 'vitest'
import { renderMessageForSummary } from '../../src/core/summary-prompt'

describe('renderMessageForSummary', () => {
  it('文本消息原样带角色前缀', () => {
    expect(renderMessageForSummary({ role: 'user', content: 'hello' })).toBe('[user]: hello')
  })

  it('工具结果的图片不带 base64，文本仍可见', () => {
    const line = renderMessageForSummary({
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: 'Screenshot captured (10 KB).',
          images: [{ mediaType: 'image/png', data: 'A'.repeat(50_000) }],
        },
      ],
    })

    expect(line).toContain('Screenshot captured')
    expect(line).toContain('[image omitted]')
    expect(line).not.toContain('AAAAAAAAAA')
  })

  it('用户消息里的 image_url 同样只留标记', () => {
    const line = renderMessageForSummary({
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(50_000)}` } },
        { type: 'text', text: 'what is this?' },
      ],
    })

    expect(line).toContain('what is this?')
    expect(line).not.toContain('AAAAAAAAAA')
  })

  it('超长内容写出省略了多少字符（不是静默截断）', () => {
    const line = renderMessageForSummary({ role: 'user', content: 'x'.repeat(2100) }, 2000)

    expect(line).toContain('100 characters omitted')
  })
})
