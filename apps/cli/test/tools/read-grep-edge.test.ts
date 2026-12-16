/**
 * CC 2.1.329-202 / 2.1.330-051:
 * - Read must not report a line the file does not contain (files ending `\n`).
 * - Grep must report a rejected pattern instead of guessing "permission denied".
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReadTool } from '../../src/tools/file/read'
import { createGrepTool, splitGlobList } from '../../src/tools/file/grep'
import type { ToolContext } from '../../src/shared'

let dir: string

function ctx(): ToolContext {
  return { cwd: dir, sessionId: 'edge-test', provider: 'test', model: 'test-model' }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mipham-read-grep-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('Read — 行数等于文件真实行数', () => {
  it('以换行结尾的文件不多报一行空白', async () => {
    const file = join(dir, 'trailing.txt')
    writeFileSync(file, 'a\nb\n')
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(true)
    // 两行就是两行：没有 `     3\t` 这一行。
    expect(result.content).toContain('     1\ta')
    expect(result.content).toContain('     2\tb')
    expect(result.content).not.toContain('\n     3\t')
  })

  it('文件内部的空行仍然保留', async () => {
    const file = join(dir, 'inner-blank.txt')
    writeFileSync(file, 'a\n\n')
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(true)
    // "a\n\n" 有两行：`a` 和一个空行。
    expect(result.content).toContain('     1\ta')
    expect(result.content).toContain('     2\t')
    expect(result.content).not.toContain('\n     3\t')
  })

  it('空文件不报一行空行', async () => {
    const file = join(dir, 'empty.txt')
    writeFileSync(file, '')
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(true)
    expect(result.content.trim()).toBe('')
  })
})

describe('Grep — include 归一化', () => {
  it('逗号分隔的列表拆成多个 glob', () => {
    expect(splitGlobList('*.ts,*.tsx')).toEqual(['*.ts', '*.tsx'])
  })

  it('brace 里的逗号不拆开', () => {
    expect(splitGlobList('*.{ts,tsx},*.js')).toEqual(['*.{ts,tsx}', '*.js'])
  })

  it('去掉开头的 ./（rg 的 --glob 不认这个前缀）', () => {
    expect(splitGlobList('./src/**/*.ts')).toEqual(['src/**/*.ts'])
  })

  it('CRLF 文件的行尾锚点：rg 必须带 --crlf（346-016）', async () => {
    // 不带 `--crlf` 时 `\r` 是行内容的一部分，`foo$` 在 Windows 换行的文件里
    // 永不命中（rg 15.1.0 实测）。判据是**发出去的参数**，因为宿主上不一定装了 rg。
    const seen: string[][] = []
    vi.spyOn(Bun, 'spawn').mockImplementation(((cmd: string[]) => {
      seen.push(cmd)
      return {
        stdout: new ReadableStream<Uint8Array>({
          start(c) {
            c.close()
          },
        }),
        stderr: new ReadableStream<Uint8Array>({
          start(c) {
            c.close()
          },
        }),
        exited: Promise.resolve(1),
        exitCode: 1,
        kill: vi.fn(),
      }
    }) as never)

    try {
      const result = await createGrepTool().execute({ pattern: 'foo$' }, ctx())
      expect(result.success).toBe(true)
      expect(seen).toHaveLength(1)
      expect(seen[0]).toContain('--crlf')
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('rg 缺失时 find 回退也遵守 include', async () => {
    // The fallback used to drop `include` entirely, so `include: "*.ts"`
    // returned matches from every file. The find invocation stays broad; the
    // result is filtered by the same globs the rg path would have passed.
    let call = 0
    vi.spyOn(Bun, 'spawn').mockImplementation((() => {
      call++
      if (call === 1) {
        throw Object.assign(new Error('spawn rg ENOENT'), { code: 'ENOENT' })
      }
      const stdout = 'src/a.ts:1:TODO one\nnotes.md:2:TODO two\nsrc/b.js:3:TODO three\n'
      return {
        stdout: new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(stdout))
            c.close()
          },
        }),
        stderr: new ReadableStream<Uint8Array>({
          start(c) {
            c.close()
          },
        }),
        exited: Promise.resolve(0),
        exitCode: 0,
        kill: vi.fn(),
      }
    }) as never)

    try {
      const result = await createGrepTool().execute({ pattern: 'TODO', include: '*.ts' }, ctx())
      expect(result.success).toBe(true)
      expect(result.content).toContain('src/a.ts')
      expect(result.content).not.toContain('notes.md')
      expect(result.content).not.toContain('src/b.js')
    } finally {
      vi.restoreAllMocks()
    }
  })
})

// UTF-16 text without a BOM must decode as text, not be
// rejected as binary or returned garbled.
describe('Read — UTF-16 text (BOM and no BOM)', () => {
  const toBe = (text: string): Buffer => {
    const le = Buffer.from(text, 'utf16le')
    const be = Buffer.allocUnsafe(le.length)
    for (let i = 0; i < le.length; i += 2) {
      be[i] = le[i + 1]!
      be[i + 1] = le[i]!
    }
    return be
  }

  it('UTF-16LE without BOM: window and completion tracking', async () => {
    const file = join(dir, 'le.txt')
    writeFileSync(file, Buffer.from('line1\nline2\n', 'utf16le'))
    const readFiles = new Set<string>()
    const readFilesComplete = new Set<string>()
    const c = { ...ctx(), readFiles, readFilesComplete }
    const result = await createReadTool().execute({ file_path: file }, c)
    expect(result.success).toBe(true)
    expect(result.content).toContain('     1\tline1')
    expect(result.content).toContain('     2\tline2')
    expect(readFilesComplete.size).toBe(1)

    const windowFiles = new Set<string>()
    const windowComplete = new Set<string>()
    const window = await createReadTool().execute(
      { file_path: file, offset: 1, limit: 1 },
      { ...ctx(), readFiles: windowFiles, readFilesComplete: windowComplete },
    )
    expect(window.success).toBe(true)
    expect(window.content).toContain('     2\tline2')
    expect(window.content).not.toContain('line1')
    expect(windowComplete.size).toBe(0)
  })

  it('UTF-16BE without BOM decodes correctly', async () => {
    const file = join(dir, 'be.txt')
    writeFileSync(file, toBe('alpha\nbeta\n'))
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(true)
    expect(result.content).toContain('     1\talpha')
    expect(result.content).toContain('     2\tbeta')
  })

  it('UTF-16 with BOM strips the BOM from line 1', async () => {
    const file = join(dir, 'bom.txt')
    writeFileSync(
      file,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hallo\n', 'utf16le')]),
    )
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(true)
    expect(result.content).toContain('     1\thallo')
    expect(result.content).not.toContain('﻿')
  })

  it('ordinary binary with NUL bytes is still rejected', async () => {
    const file = join(dir, 'bin.dat')
    writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]))
    const result = await createReadTool().execute({ file_path: file }, ctx())
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/Not a text file/)
  })
})
