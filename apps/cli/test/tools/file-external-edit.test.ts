import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../../src/shared'
import { createReadTool } from '../../src/tools/file/read'
import { writeTool } from '../../src/tools/file/write'
import { editTool } from '../../src/tools/file/edit'

/**
 * The read-before-write guard used to track filenames only: a file the user
 * edited (or a notebook they saved) after Claude's Read was overwritten by the
 * next Write with content composed against the stale view. Read now snapshots
 * the bytes; Write compares and refuses on mismatch.
 */
const readTool = createReadTool()

function context(cwd: string): ToolContext {
  return {
    cwd,
    sessionId: 's',
    provider: 'p',
    model: 'm',
    readFiles: new Set<string>(),
    readFilesComplete: new Set<string>(),
    readFileDigests: new Map<string, string>(),
  } as unknown as ToolContext
}

function tmp(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'mipham-external-edit-')))
}

describe('Write — external edit after Read', () => {
  it('refuses to overwrite a file modified on disk since the Read, and allows after re-Read', async () => {
    const dir = tmp()
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'original\n')
    const ctx = context(dir)

    await readTool.execute({ file_path: file }, ctx)
    // The user saves their editor while the model is thinking.
    writeFileSync(file, 'user edit\n')

    const refused = await writeTool.execute({ file_path: file, content: 'model rewrite\n' }, ctx)
    expect(refused.success).toBe(false)
    expect(refused.error).toMatch(/modified on disk/)
    expect(readFileSync(file, 'utf8')).toBe('user edit\n')

    // Re-reading refreshes the snapshot; the subsequent overwrite is legitimate.
    await readTool.execute({ file_path: file }, ctx)
    const allowed = await writeTool.execute({ file_path: file, content: 'model rewrite\n' }, ctx)
    expect(allowed.success).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('model rewrite\n')
  })

  it('keeps the snapshot in step with Edit (Read → Edit → Write works)', async () => {
    const dir = tmp()
    const file = join(dir, 'b.ts')
    writeFileSync(file, 'const a = 1\n')
    const ctx = context(dir)

    await readTool.execute({ file_path: file }, ctx)
    const edited = await editTool.execute(
      { file_path: file, old_string: 'a = 1', new_string: 'a = 2' },
      ctx,
    )
    expect(edited.success).toBe(true)

    const written = await writeTool.execute({ file_path: file, content: 'const a = 3\n' }, ctx)
    expect(written.success).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('const a = 3\n')
  })

  it('keeps the snapshot in step with Write itself (two Writes in a row)', async () => {
    const dir = tmp()
    const file = join(dir, 'c.ts')
    writeFileSync(file, 'v0\n')
    const ctx = context(dir)

    await readTool.execute({ file_path: file }, ctx)
    expect((await writeTool.execute({ file_path: file, content: 'v1\n' }, ctx)).success).toBe(true)
    expect((await writeTool.execute({ file_path: file, content: 'v2\n' }, ctx)).success).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('v2\n')
  })

  it('detects an external edit even when the new bytes are shorter', async () => {
    const dir = tmp()
    const file = join(dir, 'd.ts')
    writeFileSync(file, 'long original content\n')
    const ctx = context(dir)
    await readTool.execute({ file_path: file }, ctx)
    writeFileSync(file, 'x')
    const refused = await writeTool.execute({ file_path: file, content: 'rewrite' }, ctx)
    expect(refused.success).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('x')
  })
})
