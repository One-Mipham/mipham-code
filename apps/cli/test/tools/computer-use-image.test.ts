import { describe, it, expect, vi } from 'vitest'
import type { ToolContext } from '../../src/shared'

/**
 * ComputerUse 截图现在把图片作为 `images` 返回，正文只留说明。
 * 从前它把整个 data URL 塞进 `content` —— 模型收到的是几十万 token 的 base64。
 */

vi.mock('../../src/tools/computer/screenshot', () => ({
  takeScreenshot: vi.fn(async () => ({
    success: true,
    data: 'data:image/png;base64,QUJD',
  })),
}))

import { computerUseTool } from '../../src/tools/computer/computer-use'

const ctx = { cwd: process.cwd(), sessionId: 's', provider: 'p', model: 'm' } as ToolContext

describe('ComputerUse — screenshot', () => {
  it('返回图片块，base64 不再出现在正文', async () => {
    const result = await computerUseTool.execute({ action: 'screenshot' }, ctx)

    expect(result.success).toBe(true)
    expect(result.images).toEqual([{ mediaType: 'image/png', data: 'QUJD' }])
    expect(result.content).toContain('Screenshot captured')
    expect(result.content).not.toContain('QUJD')
  })
})
