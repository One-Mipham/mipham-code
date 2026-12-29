import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addWorkspaceDir,
  clearWorkspaceDirs,
  loadWorkspaceDirs,
  normalizeWorkspaceDirs,
  removeWorkspaceDir,
  validateWorkspaceDir,
} from '../../src/core/workspace-dirs'
import { resolveSafe } from '../../src/security/path'
import { wrapCommand } from '../../src/security/sandbox'
import { createReadTool } from '../../src/tools/file/read'
import { writeTool } from '../../src/tools/file/write'
import { createGlobTool } from '../../src/tools/file/glob'
import type { ToolContext } from '../../src/shared/types'

describe('multi-directory workspace', () => {
  let root: string
  let primary: string
  let extra: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-ws-dirs-')))
    primary = join(root, 'primary')
    extra = join(root, 'extra')
    mkdirSync(primary, { recursive: true })
    mkdirSync(extra, { recursive: true })
  })

  afterEach(() => {
    clearWorkspaceDirs(primary)
    rmSync(root, { recursive: true, force: true })
  })

  it('adds, lists, dedupes, removes and clears additional roots', () => {
    expect(loadWorkspaceDirs(primary)).toEqual([])
    const added = addWorkspaceDir(primary, extra)
    expect(added).toMatchObject({ ok: true, dir: extra })
    expect(loadWorkspaceDirs(primary)).toEqual([extra])
    expect(addWorkspaceDir(primary, extra)).toMatchObject({ ok: true, alreadyAdded: true })
    expect(loadWorkspaceDirs(primary)).toEqual([extra])
    expect(addWorkspaceDir(primary, primary)).toMatchObject({ ok: true, alreadyPrimary: true })
    expect(loadWorkspaceDirs(primary)).toEqual([extra])
    expect(removeWorkspaceDir(primary, extra)).toMatchObject({ removed: true, dirs: [] })
    expect(loadWorkspaceDirs(primary)).toEqual([])

    addWorkspaceDir(primary, extra)
    const cleared = clearWorkspaceDirs(primary)
    expect(cleared).toEqual({ removed: 1, dirs: [] })
    expect(loadWorkspaceDirs(primary)).toEqual([])
  })

  it('rejects missing paths, files, protected roots and filesystem root', () => {
    expect(addWorkspaceDir(primary, join(root, 'nope')).ok).toBe(false)
    const file = join(root, 'file.txt')
    writeFileSync(file, 'x')
    expect(addWorkspaceDir(primary, file).error).toContain('Not a directory')
    expect(addWorkspaceDir(primary, '/').error).toContain('filesystem root')
    const etc = validateWorkspaceDir(primary, '/etc')
    expect(etc.ok).toBe(false)
    if (!etc.ok) expect(etc.error).toContain('protected system directory')
  })

  it('normalizeWorkspaceDirs drops missing/protected entries and dedupes', () => {
    expect(normalizeWorkspaceDirs([extra, join(root, 'missing'), '/etc', extra])).toEqual([extra])
  })

  it('resolveSafe accepts paths inside an additional root and still rejects outside', () => {
    const target = join(extra, 'a.txt')
    writeFileSync(target, 'hello')
    expect(() => resolveSafe(primary, target)).toThrow(/outside the project workspace/)
    expect(resolveSafe(primary, target, [extra])).toBe(target)
    expect(() => resolveSafe(primary, join(root, 'other.txt'), [extra])).toThrow(
      /outside the project workspace/,
    )
    expect(() => resolveSafe(primary, '/etc/passwd', [extra])).toThrow(
      /outside the project workspace|protected system directory/,
    )
  })

  it('file tools (Read/Write/Glob) honor ctx.workspaceDirs', async () => {
    const file = join(extra, 'readme.txt')
    writeFileSync(file, 'hello extra')
    const ctx = {
      cwd: primary,
      workspaceDirs: [extra],
      sessionId: 's',
      provider: 'p',
      model: 'm',
    } as ToolContext
    const read = createReadTool()
    const readOk = await read.execute({ file_path: file }, ctx)
    expect(readOk.success).toBe(true)
    expect(readOk.content).toContain('hello extra')

    const noDirs = { ...ctx, workspaceDirs: [] } as ToolContext
    await expect(read.execute({ file_path: file }, noDirs)).rejects.toThrow(
      /outside the project workspace/,
    )

    const written = join(extra, 'written.txt')
    const writeResult = await writeTool.execute({ file_path: written, content: 'new file\n' }, ctx)
    expect(writeResult.success).toBe(true)
    expect(readFileSync(written, 'utf-8')).toBe('new file\n')

    const globResult = await createGlobTool().execute({ pattern: '*.txt', path: extra }, ctx)
    expect(globResult.success).toBe(true)
    expect(globResult.content).toContain('readme.txt')
  })

  it('sandbox write roots include additional workspace dirs', () => {
    const wrapped = wrapCommand('workspace', primary, 'echo', ['hi'], {
      platform: 'darwin',
      executable: () => true,
      extraRoots: [extra],
    })
    expect(wrapped.ok).toBe(true)
    if (wrapped.ok) {
      const profile = wrapped.args.join(' ')
      expect(profile).toContain(extra)
      expect(profile).toContain(primary)
    }
  })
})
