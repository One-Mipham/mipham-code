import { describe, it, expect } from 'vitest'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../../src/shared'
import { createReadTool } from '../../src/tools/file/read'

/**
 * Read 的图片入路：读 `<path>.png` 时返回图片块，而不是把二进制当文本。
 *
 * 这是「用户把截图交给模型」的最小通道 —— 文件路径本来就能进 prompt，
 * 现在 Read 能把它变成模型真正看得见的东西。
 */

const readTool = createReadTool()

function ctx(cwd: string): ToolContext {
  return { cwd, sessionId: 's', provider: 'p', model: 'm' } as ToolContext
}

function workspace(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'mipham-read-image-')))
}

// PNG 签名 + 一段 IHDR 开头：足够让魔数嗅探判定，不需要能解码。
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex')

describe('Read — 图片文件', () => {
  it('返回图片块与简短说明，正文里没有 base64', async () => {
    const dir = workspace()
    writeFileSync(join(dir, 'shot.png'), PNG)

    const result = await readTool.execute({ file_path: join(dir, 'shot.png') }, ctx(dir))

    expect(result.success).toBe(true)
    expect(result.images).toEqual([{ mediaType: 'image/png', data: PNG.toString('base64') }])
    expect(result.content).toContain('shot.png')
    expect(result.content).not.toContain(PNG.toString('base64').slice(0, 16))
  })

  it('扩展名是图片但内容不是 → 报错，不把二进制当文本吐给模型', async () => {
    const dir = workspace()
    writeFileSync(join(dir, 'fake.png'), 'not an image')

    const result = await readTool.execute({ file_path: join(dir, 'fake.png') }, ctx(dir))

    expect(result.success).toBe(false)
    expect(result.error).toContain('does not look like')
    expect(result.images).toBeUndefined()
  })

  it('普通文本文件仍走原来的行窗口路径', async () => {
    const dir = workspace()
    writeFileSync(join(dir, 'a.ts'), 'const a = 1\n')

    const result = await readTool.execute({ file_path: join(dir, 'a.ts') }, ctx(dir))

    expect(result.success).toBe(true)
    expect(result.content).toContain('const a = 1')
    expect(result.images).toBeUndefined()
  })

  it('超过大小上限的图片被拒绝，并说明上限', async () => {
    const dir = workspace()
    writeFileSync(join(dir, 'huge.png'), Buffer.concat([PNG, Buffer.alloc(3_600_000)]))

    const result = await readTool.execute({ file_path: join(dir, 'huge.png') }, ctx(dir))

    expect(result.success).toBe(false)
    expect(result.error).toContain('MB')
  })
})
