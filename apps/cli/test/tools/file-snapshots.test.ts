import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../../src/shared'
import { writeTool } from '../../src/tools/file/write'
import { editTool } from '../../src/tools/file/edit'

interface SnapshotCall {
  path: string
  before: string | null
  after: string
  note?: string
}

/** 只带两个文件工具真正读的字段；快照回调把「工具告诉了 checkpoints 什么」记下来。 */
function context(cwd: string): { ctx: ToolContext; calls: SnapshotCall[] } {
  const calls: SnapshotCall[] = []
  const ctx = {
    cwd,
    sessionId: 's',
    provider: 'p',
    model: 'm',
    readFiles: new Set<string>(),
    readFilesComplete: new Set<string>(),
    onFileSnapshot: (path: string, before: string | null, after: string, note?: string) => {
      calls.push({ path, before, after, ...(note ? { note } : {}) })
    },
  } as unknown as ToolContext
  return { ctx, calls }
}

describe('Write — 文件快照回调', () => {
  it('覆盖已有文件时交上写入前的内容', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-snap-tool-')))
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'old')
    const { ctx, calls } = context(dir)
    ctx.readFiles!.add(file)
    ctx.readFilesComplete!.add(file)

    const result = await writeTool.execute({ file_path: file, content: 'new' }, ctx)

    expect(result.success).toBe(true)
    expect(calls).toEqual([{ path: file, before: 'old', after: 'new' }])
    expect(readFileSync(file, 'utf8')).toBe('new')
  })

  it('新建文件时 before 为 null', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-snap-tool-')))
    const file = join(dir, 'new.ts')
    const { ctx, calls } = context(dir)

    const result = await writeTool.execute({ file_path: file, content: 'hello' }, ctx)

    expect(result.success).toBe(true)
    expect(calls).toEqual([{ path: file, before: null, after: 'hello' }])
  })
})

describe('Edit — 文件快照回调', () => {
  it('交上编辑前的内容与编辑后的结果', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-snap-tool-')))
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'const a = 1\n')
    const { ctx, calls } = context(dir)

    const result = await editTool.execute(
      { file_path: file, old_string: 'a = 1', new_string: 'a = 2' },
      ctx,
    )

    expect(result.success).toBe(true)
    expect(calls).toEqual([{ path: file, before: 'const a = 1\n', after: 'const a = 2\n' }])
  })

  it('编辑失败（匹配不上）时不报告快照', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-snap-tool-')))
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'const a = 1\n')
    const { ctx, calls } = context(dir)

    const result = await editTool.execute(
      { file_path: file, old_string: 'missing', new_string: 'x' },
      ctx,
    )

    expect(result.success).toBe(false)
    expect(calls).toEqual([])
  })
})
