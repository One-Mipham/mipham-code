import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { applyPatchTool } from '../../src/tools/file/apply-patch'
import { digestBytes } from '../../src/tools/file/snapshot-digest'
import { matchBashRule } from '../../src/core/permission-rules'
import { writtenPathsFor } from '../../src/core/write-paths'
import type { ToolContext } from '../../src/shared/types'

let root: string
let ctx: ToolContext
let snapshots: Array<{ path: string; before: string | null; after: string }>

function makeCtx(): ToolContext {
  return {
    cwd: root,
    sessionId: 'apply-patch-test',
    provider: 'test',
    model: 'model',
    readFiles: new Set(),
    readFilesComplete: new Set(),
    readFileDigests: new Map(),
    onFileSnapshot: (path, before, after) => snapshots.push({ path, before, after }),
  } as ToolContext
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-apply-patch-')))
  snapshots = []
  ctx = makeCtx()
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('ApplyPatch', () => {
  it('adds, updates, moves and deletes files in one atomic call', async () => {
    writeFileSync(join(root, 'old.ts'), 'const a = 1\nconst b = 2\n')
    writeFileSync(join(root, 'move.ts'), 'move me\n')
    ctx.readFiles!.add(join(root, 'old.ts'))
    ctx.readFileDigests!.set(join(root, 'old.ts'), digestBytes(readFileSync(join(root, 'old.ts'))))
    ctx.readFiles!.add(join(root, 'move.ts'))

    const result = await applyPatchTool.execute(
      {
        operations: [
          { type: 'add', path: 'new.ts', content: 'export const x = 1\n' },
          { type: 'update', path: 'old.ts', old_string: 'const a = 1', new_string: 'const a = 10' },
          { type: 'move', path: 'move.ts', to: 'moved.ts' },
          { type: 'delete', path: 'old.ts' },
        ],
      },
      ctx,
    )

    expect(result.success).toBe(true)
    expect(result.content).toContain('Applied 4 operation(s)')
    expect(readFileSync(join(root, 'new.ts'), 'utf-8')).toBe('export const x = 1\n')
    expect(existsSync(join(root, 'old.ts'))).toBe(false)
    expect(existsSync(join(root, 'move.ts'))).toBe(false)
    expect(readFileSync(join(root, 'moved.ts'), 'utf-8')).toBe('move me\n')
    expect(ctx.readFiles!.has(join(root, 'new.ts'))).toBe(true)
    expect(ctx.readFilesComplete!.has(join(root, 'moved.ts'))).toBe(true)
    expect(ctx.readFiles!.has(join(root, 'old.ts'))).toBe(false)
    expect(snapshots.some((s) => s.path === join(root, 'new.ts') && s.before === null)).toBe(true)
  })

  it('validates all operations before writing anything', async () => {
    writeFileSync(join(root, 'a.txt'), 'hello world')
    const result = await applyPatchTool.execute(
      {
        operations: [
          { type: 'add', path: 'created.txt', content: 'should not exist' },
          { type: 'update', path: 'a.txt', old_string: 'missing', new_string: 'x' },
        ],
      },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('old_string not found')
    expect(existsSync(join(root, 'created.txt'))).toBe(false)
    expect(readFileSync(join(root, 'a.txt'), 'utf-8')).toBe('hello world')
  })

  it('rejects paths outside the workspace and polluted patches', async () => {
    const outside = join(tmpdir(), `mipham-outside-${process.pid}.txt`)
    const result = await applyPatchTool.execute(
      {
        operations: [
          { type: 'add', path: 'ok.txt', content: 'ok' },
          { type: 'add', path: outside, content: 'nope' },
        ],
      },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('outside the project workspace')
    expect(existsSync(join(root, 'ok.txt'))).toBe(false)
    expect(existsSync(outside)).toBe(false)
  })

  it('requires read-before-delete and refuses external modification', async () => {
    writeFileSync(join(root, 'del.txt'), 'bye')
    const del = await applyPatchTool.execute(
      { operations: [{ type: 'delete', path: 'del.txt' }] },
      ctx,
    )
    expect(del.success).toBe(false)
    expect(del.error).toContain('has not been read')

    writeFileSync(join(root, 'ext.txt'), 'v1')
    ctx.readFiles!.add(join(root, 'ext.txt'))
    ctx.readFileDigests!.set(join(root, 'ext.txt'), 'stale-digest')
    const ext = await applyPatchTool.execute(
      {
        operations: [{ type: 'update', path: 'ext.txt', old_string: 'v1', new_string: 'v2' }],
      },
      ctx,
    )
    expect(ext.success).toBe(false)
    expect(ext.error).toContain('modified on disk')
    expect(readFileSync(join(root, 'ext.txt'), 'utf-8')).toBe('v1')
  })

  it('refuses add over an existing file and move over an existing destination', async () => {
    writeFileSync(join(root, 'exists.txt'), 'x')
    const add = await applyPatchTool.execute(
      { operations: [{ type: 'add', path: 'exists.txt', content: 'y' }] },
      ctx,
    )
    expect(add.success).toBe(false)
    expect(add.error).toContain('already exists')

    writeFileSync(join(root, 'src.txt'), 's')
    writeFileSync(join(root, 'dst.txt'), 'd')
    ctx.readFiles!.add(join(root, 'src.txt'))
    const move = await applyPatchTool.execute(
      { operations: [{ type: 'move', path: 'src.txt', to: 'dst.txt' }] },
      ctx,
    )
    expect(move.success).toBe(false)
    expect(move.error).toContain('destination already exists')
  })

  it('is covered by Write/Edit/Read path deny rules and write-path extraction', () => {
    const input = { operations: [{ type: 'add', path: 'secrets/token.txt', content: 'x' }] }
    expect(matchBashRule('Write(secrets/**)', 'ApplyPatch', input)).toBe(true)
    expect(matchBashRule('Edit(secrets/**)', 'ApplyPatch', input)).toBe(true)
    expect(matchBashRule('Read(secrets/**)', 'ApplyPatch', input)).toBe(true)
    expect(matchBashRule('Write(other/**)', 'ApplyPatch', input)).toBe(false)
    // Allow rules are not expanded to ApplyPatch by the deny bridge.
    expect(matchBashRule('Write(secrets/**)', 'ApplyPatch', input, 'all')).toBe(false)
    expect(writtenPathsFor('ApplyPatch', input)).toEqual(['secrets/token.txt'])
    mkdirSync(join(root, 'sub'), { recursive: true })
    expect(
      writtenPathsFor('ApplyPatch', {
        operations: [{ type: 'move', path: 'a', to: 'sub/b' }],
      }),
    ).toEqual(['a', 'sub/b'])
  })
})
