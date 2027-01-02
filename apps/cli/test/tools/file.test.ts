import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  realpathSync,
  chmodSync,
  statSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import type { ToolContext, CredentialMaskingConfig } from '../../src/shared'
import { Context } from '../../src/vajra'
import { collectTools } from '../../src/tools/seam'
import { createReadTool, readToolService } from '../../src/tools/file/read'
import { writeTool } from '../../src/tools/file/write'
import { editTool } from '../../src/tools/file/edit'
import { Glob } from 'bun'
import { createGlobTool, splitStaticGlobPrefix } from '../../src/tools/file/glob'
import {
  createGrepTool,
  runSearch,
  truncateGrepOutput,
  isTopLevelScope,
} from '../../src/tools/file/grep'
import { CREDENTIAL_SENTINEL } from '../../src/core/credential-masker'

const readTool = createReadTool()
const globTool = createGlobTool()
const grepTool = createGrepTool()

// ── Test context ──

let tmpDir: string
let ctx: ToolContext

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'mipham-test-'))
  ctx = { cwd: tmpDir, sessionId: 'test-session', provider: 'test', model: 'test-model' }
})

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

/** Mock Bun.spawn to actually run the command (grep tests need real rg/grep output). */
function mockRealSpawn() {
  // Forward `env` too: a mock that drops an option the real call site passes
  // runs the child in the parent's environment, so a test of "we do not hand
  // down credentials" would be asserting on the mock's behaviour instead.
  vi.spyOn(Bun, 'spawn').mockImplementation(
    (cmd: string[], opts?: { cwd?: string; env?: Record<string, string | undefined> }) => {
      const child = spawn(cmd[0]!, cmd.slice(1), {
        cwd: opts?.cwd,
        env: opts?.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const exited = new Promise<number>((resolve) => {
        child.on('close', (code) => resolve(code ?? 0))
      })
      const proc = {
        stdout: Readable.toWeb(child.stdout!) as unknown as ReadableStream,
        stderr: Readable.toWeb(child.stderr!) as unknown as ReadableStream,
        exited,
        get exitCode() {
          return child.exitCode
        },
        kill: (signal?: number | NodeJS.Signals) => child.kill(signal), // forward SIGKILL escalation
      }
      return proc as any
    },
  )
}

// ============================================================
// Read Tool
// ============================================================

describe('Read tool definition', () => {
  it('has correct metadata', () => {
    expect(readTool.name).toBe('Read')
    expect(readTool.category).toBe('file')
    expect(readTool.permission).toBe('self')
  })

  it('requires file_path parameter', () => {
    const params = readTool.parameters as { required: string[] }
    expect(params.required).toContain('file_path')
  })

  it('has offset and limit as optional parameters', () => {
    const params = readTool.parameters as { properties: Record<string, unknown> }
    expect(params.properties).toHaveProperty('offset')
    expect(params.properties).toHaveProperty('limit')
  })
})

describe('Read tool execution', () => {
  it('returns error for non-existent file', async () => {
    const nonExistent = join(tmpDir, 'does-not-exist.txt')
    const result = await readTool.execute({ file_path: nonExistent }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('File not found')
  })

  it('returns error for directory path', async () => {
    const result = await readTool.execute({ file_path: tmpDir }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('directory')
  })

  it('reads file content with line numbers', async () => {
    writeFileSync(join(tmpDir, 'test.txt'), 'line one\nline two\nline three')
    const result = await readTool.execute({ file_path: join(tmpDir, 'test.txt') }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('line one')
    expect(result.content).toContain('line two')
    expect(result.content).toContain('line three')
    // Check line numbering format: "     1\tline one"
    expect(result.content).toMatch(/^\s*1\t/)
  })

  it('supports offset parameter', async () => {
    writeFileSync(join(tmpDir, 'test.txt'), 'line1\nline2\nline3\nline4\nline5')
    const result = await readTool.execute({ file_path: join(tmpDir, 'test.txt'), offset: 2 }, ctx)
    expect(result.success).toBe(true)
    const lines = result.content.split('\n')
    expect(lines.length).toBeLessThanOrEqual(3) // lines 3,4,5
    expect(result.content).toContain('line3')
    expect(result.content).not.toContain('line1')
  })

  it('supports limit parameter', async () => {
    writeFileSync(join(tmpDir, 'test.txt'), 'a\nb\nc\nd\ne\nf\ng\nh')
    const result = await readTool.execute({ file_path: join(tmpDir, 'test.txt'), limit: 2 }, ctx)
    expect(result.success).toBe(true)
    const lines = result.content.split('\n')
    expect(lines.length).toBeLessThanOrEqual(2)
  })

  it('defaults to offset 0 and limit 2000', async () => {
    writeFileSync(join(tmpDir, 'test.txt'), 'hello world')
    const result = await readTool.execute({ file_path: join(tmpDir, 'test.txt') }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('hello world')
  })
})

// ============================================================
// 大文件：offset/limit 必须真的能起作用。
//
// 原实现把整个文件读进内存之后**才**取 offset/limit，文件超过 50 MB 时直接回
// `File too large … Use offset/limit for large files.` —— 这条建议不可执行：
// 带上 offset/limit 重发，走进的是同一个分支、拿到的是同一句话。另一半是
// `content.split('\n')`：为了返回 limit 行，它给**整个文件**的每一行都建了一个
// JS 字符串。
//
// 下面用稀疏文件造「60 MB 的文件」：头部写真实内容，其余 truncate 撑长度，
// 磁盘上并不真落 60 MB。
// ============================================================

describe('Read tool — 大文件与行窗口', () => {
  /** 头部写真实内容，其余 truncate 成稀疏空洞。 */
  function sparseFile(name: string, head: string, size: number): string {
    const p = join(tmpDir, name)
    writeFileSync(p, head)
    truncateSync(p, size)
    return p
  }

  /** 行窗口的期望呈现：`     3\ttext`。测试里独立写一遍，当作格式的地面真值。 */
  function expectWindow(lines: string[], offset: number): string {
    return lines.map((l, i) => `${String(offset + i + 1).padStart(6, ' ')}\t${l}`).join('\n')
  }

  it('超过 50 MB 的文件也能取到头部若干行', async () => {
    const p = sparseFile('huge.log', 'alpha\nbeta\ngamma\n', 60_000_000)
    const result = await readTool.execute({ file_path: p, offset: 0, limit: 3 }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toBe(expectWindow(['alpha', 'beta', 'gamma'], 0))
  })

  it('整行都没有的 60 MB 文件按扫描上限报错，而不是把它整个读进内存', async () => {
    const p = sparseFile('blob.json', '{"a":1', 60_000_000)
    const result = await readTool.execute({ file_path: p }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/too large/i)
  })

  it('窗口跨 64 KiB 读块边界时多字节字符不被截断', async () => {
    // 每行 101 个「中」(303 B) + '\n' = 304 B ⇒ 第 65536 字节落在某个字符中间：
    // 65_536 = 215·304 + 176，而 176 不是 3 的倍数 —— 字符占 65534–65536。
    const line = '中'.repeat(101)
    const lines = Array.from({ length: 300 }, () => line)
    const p = join(tmpDir, 'wide.txt')
    writeFileSync(p, lines.join('\n') + '\n')

    // ① 整窗（> 64 KiB，必须跨过那个边界）
    const whole = await readTool.execute({ file_path: p, offset: 0, limit: 300 }, ctx)
    expect(whole.success).toBe(true)
    expect(whole.content).toBe(expectWindow(lines, 0))

    // ② 窗口起点落在第二个读块里（扫描要数完第一块中的所有换行）
    const mid = await readTool.execute({ file_path: p, offset: 215, limit: 3 }, ctx)
    expect(mid.success).toBe(true)
    expect(mid.content).toBe(expectWindow([line, line, line], 215))
  })

  it('凭据掩码路径与直读路径对同一窗口给出逐字相同的结果', async () => {
    // passthrough 规则：路径命中该文件，但提取模式什么都不匹配 ⇒ 内容原样返回。
    // 两条路径于是只差「行窗口从哪儿切」，输出必须逐字相同 —— 掩码那条走的是
    // 整串内容，直读那条走的是 fd，两条路对不上就是窗口实现分叉。
    const cases: Array<[number, number]> = [
      [0, 5],
      [1, 2],
      [2, 5],
      [9, 3],
    ]
    const fixtures = [
      { name: 'empty.txt', text: '' },
      { name: 'one.txt', text: 'only' },
      { name: 'trailing.txt', text: 'a\nb\n' },
      { name: 'plain.txt', text: 'a\nb\nc\nd\ne' },
      { name: 'wide.txt', text: `${'中'.repeat(101)}\n${'文'.repeat(101)}\n` },
    ]
    const config = (files: CredentialMaskingConfig['files']): CredentialMaskingConfig => ({
      enabled: true,
      files,
      output_scrubbing: { enabled: false, patterns: [] },
      env_filter: { enabled: false, patterns: [] },
    })

    for (const f of fixtures) {
      const p = join(tmpDir, f.name)
      writeFileSync(p, f.text)
      // 规则匹配的是**解析后**的路径（resolveSafe 会 realpath：macOS 上
      // /var/folders/… → /private/var/folders/…），所以规则也得写 realpath ——
      // 否则规则不命中，下面比的就成了直读路径跟它自己。
      const realPath = realpathSync(p)
      const maskedTool = createReadTool(
        config([
          {
            path: realPath,
            mode: 'extract',
            extract: [{ pattern: 'ZZZ_NEVER_MATCHES_ZZZ' }],
            onExtractNoMatch: 'passthrough',
          },
        ]),
      )
      // 正对照：同一条路径换成 full 规则必须拿到哨兵 —— 这一条才证明「掩码那条路
      // 真的被走到了」，等价断言才有意义。
      const sentinelTool = createReadTool(config([{ path: realPath, mode: 'full' }]))

      for (const [offset, limit] of cases) {
        // A file that ends with a newline has no line after it (the tool no
        // longer reports one); an empty file has no lines at all.
        const logical = f.text === '' ? [] : f.text.split('\n')
        if (f.text.endsWith('\n')) logical.pop()
        const expected = expectWindow(logical.slice(offset, offset + limit), offset)
        const plain = await readTool.execute({ file_path: p, offset, limit }, ctx)
        const masked = await maskedTool.execute({ file_path: p, offset, limit }, ctx)
        const sentinel = await sentinelTool.execute({ file_path: p, offset, limit }, ctx)
        expect(plain.success).toBe(true)
        expect(plain.content).toBe(expected)
        expect(sentinel.content).toBe(CREDENTIAL_SENTINEL)
        expect(masked.content).toBe(expected)
      }
    }
  })
})

describe('readToolService (credential injection)', () => {
  it('does not mount without credentials (inject gating)', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    const mounted = ctx.mount(readToolService)
    expect(mounted.status()).toBe('inactive')
    expect(collectTools(ctx).has('Read')).toBe(false)
  })

  it('mounts once credentials are provided', () => {
    const ctx = new Context()
    ctx.provide('constitution', { check: () => ({ violations: [] }) })
    const mounted = ctx.mount(readToolService)
    ctx.provide('credentials', {
      enabled: true,
      files: [],
      output_scrubbing: { enabled: true, patterns: [] },
      env_filter: { enabled: true, patterns: [] },
    })
    expect(mounted.status()).toBe('active')
    expect(collectTools(ctx).has('Read')).toBe(true)
  })
})

// ============================================================
// Write Tool
// ============================================================

describe('Write tool definition', () => {
  it('has correct metadata', () => {
    expect(writeTool.name).toBe('Write')
    expect(writeTool.category).toBe('file')
    expect(writeTool.permission).toBe('ask')
  })

  it('requires file_path and content', () => {
    const params = writeTool.parameters as { required: string[] }
    expect(params.required).toEqual(['file_path', 'content'])
  })
})

describe('Write tool execution', () => {
  it('writes content to a file', async () => {
    const dest = join(tmpDir, 'output.txt')
    const result = await writeTool.execute({ file_path: dest, content: 'Hello Mipham' }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('Wrote')
    expect(result.content).toContain(dest)
    const written = readFileSync(dest, 'utf-8')
    expect(written).toBe('Hello Mipham')
  })

  it('creates parent directories automatically', async () => {
    const dest = join(tmpDir, 'deep', 'nested', 'folder', 'output.txt')
    const result = await writeTool.execute({ file_path: dest, content: 'nested content' }, ctx)
    expect(result.success).toBe(true)
    const written = readFileSync(dest, 'utf-8')
    expect(written).toBe('nested content')
  })

  it('overwrites existing file after it has been read', async () => {
    const dest = join(tmpDir, 'existing.txt')
    writeFileSync(dest, 'original')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest }, ctx) // read-first populates readFiles (canonical path)
    await writeTool.execute({ file_path: dest, content: 'updated' }, ctx)
    expect(readFileSync(dest, 'utf-8')).toBe('updated')
  })

  it('refuses to overwrite a file that was only partially read', async () => {
    const dest = join(tmpDir, 'partial.txt')
    writeFileSync(dest, 'line1\nline2\nline3\nline4\n')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest, offset: 0, limit: 2 }, ctx)
    // The read itself succeeded and the file is "read" for Edit purposes…
    // (records live under the canonicalised path, so count rather than compare)
    expect(ctx.readFiles?.size).toBe(1)
    expect(ctx.readFilesComplete?.size).toBe(0)
    // …but overwriting would erase lines 3–4, which the model never saw.
    const result = await writeTool.execute({ file_path: dest, content: 'rewritten' }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/partially read/)
    expect(result.error).toMatch(/Edit/)
    expect(readFileSync(dest, 'utf-8')).toBe('line1\nline2\nline3\nline4\n')
  })

  it('refuses to overwrite a file read from a non-zero offset', async () => {
    const dest = join(tmpDir, 'offset.txt')
    writeFileSync(dest, 'a\nb\nc\n')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest, offset: 2, limit: 100 }, ctx)
    const result = await writeTool.execute({ file_path: dest, content: 'rewritten' }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/partially read/)
    expect(readFileSync(dest, 'utf-8')).toBe('a\nb\nc\n')
  })

  it('allows overwrite when the file is exactly `limit` lines (boundary probe)', async () => {
    const dest = join(tmpDir, 'exact-limit.txt')
    const text = Array.from({ length: 5 }, (_, i) => `l${i}`).join('\n') + '\n'
    writeFileSync(dest, text)
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest, limit: 5 }, ctx) // window ends on the final newline
    expect(ctx.readFilesComplete?.size).toBe(1)
    const result = await writeTool.execute({ file_path: dest, content: 'ok' }, ctx)
    expect(result.success).toBe(true)
    expect(readFileSync(dest, 'utf-8')).toBe('ok')
  })

  it('allows overwrite when the file has exactly `limit` lines and no trailing newline', async () => {
    const dest = join(tmpDir, 'exact-limit-nonl.txt')
    writeFileSync(dest, 'l0\nl1\nl2')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest, limit: 3 }, ctx)
    expect(ctx.readFilesComplete?.size).toBe(1)
    const result = await writeTool.execute({ file_path: dest, content: 'ok' }, ctx)
    expect(result.success).toBe(true)
  })

  it('allows a second Write in the same session (we authored the whole file)', async () => {
    const dest = join(tmpDir, 'twice.txt')
    writeFileSync(dest, 'original')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest }, ctx)
    expect((await writeTool.execute({ file_path: dest, content: 'v1' }, ctx)).success).toBe(true)
    expect(ctx.readFilesComplete?.size).toBe(1)
    expect((await writeTool.execute({ file_path: dest, content: 'v2' }, ctx)).success).toBe(true)
    expect(readFileSync(dest, 'utf-8')).toBe('v2')
  })

  it('blocks overwriting an unread existing file (fail-closed)', async () => {
    const dest = join(tmpDir, 'existing.txt')
    writeFileSync(dest, 'original')
    const result = await writeTool.execute({ file_path: dest, content: 'updated' }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('not been read')
    expect(readFileSync(dest, 'utf-8')).toBe('original')
  })

  it('writes empty content', async () => {
    const dest = join(tmpDir, 'empty.txt')
    const result = await writeTool.execute({ file_path: dest, content: '' }, ctx)
    expect(result.success).toBe(true)
    expect(readFileSync(dest, 'utf-8')).toBe('')
  })
})

describe('Write/Edit atomic replacement (354-031)', () => {
  it.skipIf(process.platform === 'win32')(
    'Write fails and keeps the old file intact when the directory cannot accept a temp file',
    async () => {
      const dir = join(tmpDir, 'atomic-write-ro')
      mkdirSync(dir)
      const dest = join(dir, 'file.txt')
      writeFileSync(dest, 'original content')
      ctx.readFiles = new Set()
      ctx.readFilesComplete = new Set()
      await readTool.execute({ file_path: dest }, ctx)
      chmodSync(dir, 0o555)
      try {
        await expect(
          writeTool.execute({ file_path: dest, content: 'new content' }, ctx),
        ).rejects.toThrow()
        expect(readFileSync(dest, 'utf-8')).toBe('original content')
      } finally {
        chmodSync(dir, 0o755)
      }
    },
  )

  it.skipIf(process.platform === 'win32')(
    'Edit fails and keeps the old file intact when the directory cannot accept a temp file',
    async () => {
      const dir = join(tmpDir, 'atomic-edit-ro')
      mkdirSync(dir)
      const dest = join(dir, 'file.txt')
      writeFileSync(dest, 'original content')
      chmodSync(dir, 0o555)
      try {
        await expect(
          editTool.execute({ file_path: dest, old_string: 'original', new_string: 'changed' }, ctx),
        ).rejects.toThrow()
        expect(readFileSync(dest, 'utf-8')).toBe('original content')
      } finally {
        chmodSync(dir, 0o755)
      }
    },
  )

  it("Write preserves an existing file's mode when replacing it", async () => {
    const dest = join(tmpDir, 'mode-preserve.txt')
    writeFileSync(dest, 'old')
    chmodSync(dest, 0o640)
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: dest }, ctx)

    const res = await writeTool.execute({ file_path: dest, content: 'new' }, ctx)

    expect(res.success).toBe(true)
    expect(readFileSync(dest, 'utf-8')).toBe('new')
    expect(statSync(dest).mode & 0o777).toBe(0o640)
  })
})

// ============================================================
// Edit Tool
// ============================================================

describe('Edit tool definition', () => {
  it('has correct metadata', () => {
    expect(editTool.name).toBe('Edit')
    expect(editTool.category).toBe('file')
    expect(editTool.permission).toBe('ask')
  })

  it('requires file_path, old_string, new_string', () => {
    const params = editTool.parameters as { required: string[] }
    expect(params.required).toEqual(['file_path', 'old_string', 'new_string'])
  })

  it('has replace_all as optional boolean with default false', () => {
    const params = editTool.parameters as { properties: Record<string, unknown> }
    const replaceAll = params.properties.replace_all as { type: string; default: boolean }
    expect(replaceAll.type).toBe('boolean')
    expect(replaceAll.default).toBe(false)
  })
})

describe('Edit tool execution', () => {
  const testFile = () => join(tmpDir, 'edit-test.txt')

  beforeEach(() => {
    writeFileSync(testFile(), 'const hello = "world"\nconst foo = "bar"\n// end')
  })

  it('replaces a single occurrence', async () => {
    const result = await editTool.execute(
      { file_path: testFile(), old_string: '"world"', new_string: '"mipham"' },
      ctx,
    )
    expect(result.success).toBe(true)
    expect(result.content).toContain('Replaced 1 occurrence')
    const updated = readFileSync(testFile(), 'utf-8')
    expect(updated).toContain('const hello = "mipham"')
    expect(updated).not.toContain('"world"')
  })

  it('rejects non-unique matches when replace_all is false', async () => {
    writeFileSync(testFile(), 'hello\nhello\nworld')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'hello', new_string: 'hi' },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not unique')
  })

  it('replaces all occurrences when replace_all is true', async () => {
    writeFileSync(testFile(), 'hello\nhello\nworld')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'hello', new_string: 'hi', replace_all: true },
      ctx,
    )
    expect(result.success).toBe(true)
    expect(result.content).toContain('Replaced 2 occurrences')
    const updated = readFileSync(testFile(), 'utf-8')
    expect(updated).toBe('hi\nhi\nworld')
  })

  it('rejects an empty old_string — 整份文件会在每个字符处被插入（321-011）', async () => {
    const before = readFileSync(testFile(), 'utf-8')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: '', new_string: 'X', replace_all: true },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('must not be empty')
    // 判据是磁盘上的字节没变 —— 只断言返回值会让「报错但仍写了」这种半修也全绿。
    expect(readFileSync(testFile(), 'utf-8')).toBe(before)
  })

  it('errors when old_string not found', async () => {
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'nonexistent', new_string: 'x' },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })

  it('replaces with empty string', async () => {
    writeFileSync(testFile(), 'remove THIS word')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'THIS ', new_string: '' },
      ctx,
    )
    expect(result.success).toBe(true)
    expect(readFileSync(testFile(), 'utf-8')).toBe('remove word')
  })

  it('replaces with multi-line content', async () => {
    writeFileSync(testFile(), '// placeholder')
    const result = await editTool.execute(
      {
        file_path: testFile(),
        old_string: '// placeholder',
        new_string: 'line1\nline2\nline3',
      },
      ctx,
    )
    expect(result.success).toBe(true)
    expect(readFileSync(testFile(), 'utf-8')).toBe('line1\nline2\nline3')
  })

  it('rejects substring-only match (old_string inside larger identifier)', async () => {
    // "user" appears only as a substring of "username" — not a standalone occurrence
    writeFileSync(testFile(), 'const username = "admin"')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'user', new_string: 'account' },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })

  it('rejects substring match at start of identifier', async () => {
    // "get" inside "getUserName" — starts at identifier boundary but ends mid-identifier
    writeFileSync(testFile(), 'getUserName()')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'get', new_string: 'fetch' },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })

  it('rejects substring match at end of identifier', async () => {
    // "Name" inside "getUserName" — starts mid-identifier
    writeFileSync(testFile(), 'getUserName()')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'Name', new_string: 'Login' },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })

  it('allows standalone match when surrounded by non-identifier chars', async () => {
    writeFileSync(testFile(), 'const user = "test"\nconst username = "admin"')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'user', new_string: 'account' },
      ctx,
    )
    expect(result.success).toBe(true)
    expect(readFileSync(testFile(), 'utf-8')).toBe(
      'const account = "test"\nconst username = "admin"',
    )
  })

  it('replace_all skips substring matches inside larger identifiers', async () => {
    writeFileSync(testFile(), 'user\nusername\nuserAge\nsuper_user\nuser')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'user', new_string: 'account', replace_all: true },
      ctx,
    )
    expect(result.success).toBe(true)
    // Only standalone "user" replaced (lines 1 and 5).
    // "username", "userAge", "super_user" are all larger identifiers — skipped.
    expect(readFileSync(testFile(), 'utf-8')).toBe(
      'account\nusername\nuserAge\nsuper_user\naccount',
    )
  })

  it('replace_all returns error when old_string only appears as substring', async () => {
    writeFileSync(testFile(), 'username\nuserAge')
    const result = await editTool.execute(
      { file_path: testFile(), old_string: 'user', new_string: 'account', replace_all: true },
      ctx,
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })
})

// ============================================================
// Symlink escape protection (resolveSafe + O_NOFOLLOW chain)
// ============================================================

describe('symlink escape protection', () => {
  let outside: string

  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'mipham-outside-'))
  })

  afterEach(() => {
    rmSync(outside, { recursive: true, force: true })
  })

  it('Read rejects a symlink pointing outside the workspace', async () => {
    writeFileSync(join(outside, 'secret.txt'), 'top-secret')
    symlinkSync(join(outside, 'secret.txt'), join(tmpDir, 'link.txt'))
    await expect(readTool.execute({ file_path: join(tmpDir, 'link.txt') }, ctx)).rejects.toThrow(
      /outside|protected/,
    )
  })

  it('Write rejects a symlink pointing outside the workspace (target untouched)', async () => {
    writeFileSync(join(outside, 'victim.txt'), 'original')
    symlinkSync(join(outside, 'victim.txt'), join(tmpDir, 'link.txt'))
    await expect(
      writeTool.execute({ file_path: join(tmpDir, 'link.txt'), content: 'pwned' }, ctx),
    ).rejects.toThrow(/outside|protected/)
    expect(readFileSync(join(outside, 'victim.txt'), 'utf-8')).toBe('original')
  })

  it('Edit rejects a symlink pointing outside the workspace (target untouched)', async () => {
    writeFileSync(join(outside, 'victim.txt'), 'hello world')
    symlinkSync(join(outside, 'victim.txt'), join(tmpDir, 'link.txt'))
    await expect(
      editTool.execute(
        { file_path: join(tmpDir, 'link.txt'), old_string: 'hello', new_string: 'pwned' },
        ctx,
      ),
    ).rejects.toThrow(/outside|protected/)
    expect(readFileSync(join(outside, 'victim.txt'), 'utf-8')).toBe('hello world')
  })
})

// ============================================================
// Non-UTF-8 guard (Edit / Write)
// ============================================================

describe('非 UTF-8 文件不被静默毁掉', () => {
  // Windows-1252 的 `café` —— 0x92 不是合法 UTF-8 字节。
  const WIN1252 = Buffer.from([0x63, 0x61, 0x66, 0x92, 0x0a]) // "caf\x92\n"

  it('Edit 拒绝编辑非 UTF-8 文件，且盘上字节逐字未动', async () => {
    const p = join(tmpDir, 'latin1.txt')
    writeFileSync(p, WIN1252)
    const res = await editTool.execute({ file_path: p, old_string: 'caf', new_string: 'dog' }, ctx)
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/not valid UTF-8/)
    // 关键断言：原字节一个都没变（此前会被写成 U+FFFD 的 UTF-8 版）
    expect(readFileSync(p).equals(WIN1252)).toBe(true)
  })

  it('（对照）Edit 对合法 UTF-8 文件照常工作 —— 拒绝不是无差别触发', async () => {
    const p = join(tmpDir, 'utf8.txt')
    const text = 'café ☕ 日本語\n' // 合法多字节 UTF-8
    writeFileSync(p, text, 'utf-8')
    const res = await editTool.execute({ file_path: p, old_string: '☕', new_string: '🍵' }, ctx)
    expect(res.success).toBe(true)
    expect(readFileSync(p, 'utf-8')).toBe('café 🍵 日本語\n')
  })

  it('Write 拒绝覆盖非 UTF-8 文件，且盘上字节逐字未动', async () => {
    const p = join(tmpDir, 'latin1-w.txt')
    writeFileSync(p, WIN1252)
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: p }, ctx) // 满足 read-before-write（记录的是 canonpath）
    const res = await writeTool.execute({ file_path: p, content: 'replaced' }, ctx)
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/not valid UTF-8/)
    expect(readFileSync(p).equals(WIN1252)).toBe(true)
  })

  it('（对照）Write 覆盖合法 UTF-8 文件照常工作', async () => {
    const p = join(tmpDir, 'utf8-w.txt')
    writeFileSync(p, 'old', 'utf-8')
    ctx.readFiles = new Set()
    ctx.readFilesComplete = new Set()
    await readTool.execute({ file_path: p }, ctx)
    const res = await writeTool.execute({ file_path: p, content: 'new' }, ctx)
    expect(res.success).toBe(true)
    expect(readFileSync(p, 'utf-8')).toBe('new')
  })
})

// ============================================================
// Glob Tool
// ============================================================

describe('Glob tool definition', () => {
  it('has correct metadata', () => {
    expect(globTool.name).toBe('Glob')
    expect(globTool.category).toBe('file')
    expect(globTool.permission).toBe('self')
  })

  it('requires pattern parameter', () => {
    const params = globTool.parameters as { required: string[] }
    expect(params.required).toEqual(['pattern'])
  })

  it('has path as optional parameter', () => {
    const params = globTool.parameters as { properties: Record<string, unknown> }
    expect(params.properties).toHaveProperty('path')
  })
})

describe('splitStaticGlobPrefix — a folder-named pattern scans only that folder (336-083)', () => {
  it('splits at the first metacharacter when the literal head is a path', () => {
    expect(splitStaticGlobPrefix('src/**/*.ts')).toEqual({ dir: 'src', rest: '**/*.ts' })
    expect(splitStaticGlobPrefix('src/lib/*.ts')).toEqual({ dir: 'src/lib', rest: '*.ts' })
    expect(splitStaticGlobPrefix('./src/[ab]/x.ts')).toEqual({ dir: './src', rest: '[ab]/x.ts' })
  })

  it('returns null when pruning would change what the pattern means', () => {
    // Nothing literal to prune, a fully literal pattern, or a rooted one.
    for (const p of ['**/*.ts', '*.ts', 'src', 'src/', '/abs/**', 'C:/x/**', '{a,b}/**']) {
      expect(splitStaticGlobPrefix(p), p).toBeNull()
    }
  })

  it('still finds the same files under a named folder', async () => {
    const src = join(tmpDir, 'src')
    mkdirSync(src)
    writeFileSync(join(src, 'a.ts'), '// a')
    const other = join(tmpDir, 'other')
    mkdirSync(other)
    writeFileSync(join(other, 'b.ts'), '// b')

    const result = await globTool.execute({ pattern: 'src/**/*.ts', path: tmpDir }, ctx)

    expect(result.success).toBe(true)
    expect(result.content).toContain('a.ts')
    expect(result.content).not.toContain('b.ts')
  })

  it('falls back to the full scan when the literal head is not a directory', async () => {
    const result = await globTool.execute({ pattern: 'nope/**/*.ts', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toBe('(no matches)')
  })
})

describe('Glob tool execution', () => {
  it('finds files matching a glob pattern', async () => {
    // Create test files
    const srcDir = join(tmpDir, 'src')
    mkdirSync(srcDir)
    writeFileSync(join(srcDir, 'app.ts'), '// app')
    writeFileSync(join(srcDir, 'util.ts'), '// util')
    writeFileSync(join(srcDir, 'readme.md'), '# readme')

    const result = await globTool.execute({ pattern: '**/*.ts', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('app.ts')
    expect(result.content).toContain('util.ts')
    expect(result.content).not.toContain('readme.md')
  })

  it('returns (no matches) for empty results', async () => {
    const result = await globTool.execute({ pattern: '**/*.nonexistent', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toBe('(no matches)')
  })

  it('treats a missing scan base ENOENT as (no matches) — real-session signal', async () => {
    // Real Bun.Glob throws ENOENT with a NUL-suffixed path when the scan base does
    // not exist; the Vitest Bun mock never throws, so simulate the runtime error.
    // A glob with no matches is a successful observation, not a tool failure
    // (13 real session failures from the old absolute-pattern `.github/workflows/*`).
    const spy = vi.spyOn(Glob.prototype, 'scan').mockImplementation(async function* () {
      throw Object.assign(new Error("ENOENT: no such file or directory, open '/missing/\u0000'"), {
        code: 'ENOENT',
      })
    })
    try {
      const result = await globTool.execute(
        { pattern: join(tmpDir, 'missing', '.github', 'workflows', '*'), path: tmpDir },
        ctx,
      )
      expect(result.success).toBe(true)
      expect(result.content).toBe('(no matches)')
    } finally {
      spy.mockRestore()
    }
  })

  it('returns partial results and marks the search incomplete on non-ENOENT scan errors', async () => {
    // A partial reading is still useful; dropping what was already found (or
    // masking the failure as "no matches") hides both the results and the gap.
    const spy = vi.spyOn(Glob.prototype, 'scan').mockImplementation(async function* () {
      yield join(tmpDir, 'readable.ts')
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    })
    try {
      const result = await globTool.execute({ pattern: '**/*.ts', path: tmpDir }, ctx)
      expect(result.success).toBe(true)
      expect(result.content).toContain('readable.ts')
      expect(result.content).toContain('search incomplete')
      expect(result.content).toContain('EACCES')
    } finally {
      spy.mockRestore()
    }
  })

  it('marks the search incomplete even when nothing was found before the scan error', async () => {
    const spy = vi.spyOn(Glob.prototype, 'scan').mockImplementation(async function* () {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
    })
    try {
      const result = await globTool.execute({ pattern: '**/*.ts', path: tmpDir }, ctx)
      expect(result.success).toBe(true)
      expect(result.content).toContain('(no matches)')
      expect(result.content).toContain('search incomplete')
    } finally {
      spy.mockRestore()
    }
  })

  it('defaults path to current directory', async () => {
    writeFileSync(join(tmpDir, 'single.js'), '')
    const result = await globTool.execute({ pattern: '*.js' }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('single.js')
  })

  it('marks the 500-match cap as truncated instead of dropping matches silently', async () => {
    // 505 个匹配 ⇒ 必然撞上限。截断本身不是缺陷，**不告知**才是：模型会把
    // 「只看到 500 条」当成「一共就 500 条」，而同一份代码里 Grep 特意加了
    // `(truncated)` 标记。判据 = 既看到 500 条正文、也看到被截的说明。
    for (let i = 0; i < 505; i++) writeFileSync(join(tmpDir, `f${i}.txt`), '')
    const result = await globTool.execute({ pattern: '*.txt', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content.split('\n').filter((line) => line.endsWith('.txt'))).toHaveLength(500)
    expect(result.content).toContain('(truncated')
  })

  it('excludes .gitignore-matched files inside a git repository', async () => {
    // Bun.Glob 不读 .gitignore —— 从前 `**/*` 会把 node_modules、构建产物一并
    // 交给模型，看起来像源代码。判据必须两边都看：忽略的**不在**、非忽略的**在**
    // （只断言前半句，过滤器写坏成「全丢」也会绿）。
    spawnSync('git', ['init', '-q', '.'], { cwd: tmpDir })
    writeFileSync(join(tmpDir, '.gitignore'), 'ignored.txt\nbuild/\n')
    // Under a subdirectory on purpose: the Bun mock's `**/*` matcher requires at
    // least one path segment, so root-level files would be invisible to the probe
    // for a reason unrelated to .gitignore.
    mkdirSync(join(tmpDir, 'src'))
    writeFileSync(join(tmpDir, 'src', 'kept.txt'), '')
    writeFileSync(join(tmpDir, 'src', 'ignored.txt'), '')
    mkdirSync(join(tmpDir, 'src', 'build'))
    writeFileSync(join(tmpDir, 'src', 'build', 'out.txt'), '')

    const result = await globTool.execute({ pattern: '**/*.txt', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('kept.txt')
    expect(result.content).not.toContain('ignored.txt')
    expect(result.content).not.toContain('out.txt')
  })

  it('keeps every match outside a git repository (no repository, no rules)', async () => {
    // 正对照：同一个被忽略的名字放在非仓库目录里必须出现。否则上一用例的
    // `not.toContain` 无法区分「gitignore 生效」与「过滤器一律丢弃」。
    writeFileSync(join(tmpDir, 'ignored.txt'), '')
    const result = await globTool.execute({ pattern: '*.txt', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('ignored.txt')
  })

  it('does not claim truncation when every match fits', async () => {
    // 反方向：小结果集不得出现标记 —— 一条永远为真的提示等于没有提示。
    writeFileSync(join(tmpDir, 'only.txt'), '')
    const result = await globTool.execute({ pattern: '*.txt', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).not.toContain('(truncated')
  })
})

// ============================================================
// Grep Tool
// ============================================================

describe('Grep tool definition', () => {
  it('has correct metadata', () => {
    expect(grepTool.name).toBe('Grep')
    expect(grepTool.category).toBe('file')
    expect(grepTool.permission).toBe('self')
  })

  it('requires pattern parameter', () => {
    const params = grepTool.parameters as { required: string[] }
    expect(params.required).toEqual(['pattern'])
  })

  it('has include as optional parameter', () => {
    const params = grepTool.parameters as { properties: Record<string, unknown> }
    expect(params.properties).toHaveProperty('include')
  })

  it('声明 file_path 别名（Read/Write/Edit 都这么叫搜索根）', () => {
    const params = grepTool.parameters as { properties: Record<string, unknown> }
    expect(params.properties).toHaveProperty('file_path')
  })
})

describe('Grep tool — file_path 别名真的落在搜索根上', () => {
  beforeEach(() => {
    mockRealSpawn()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('file_path 决定搜索根，而不是被丢掉后静默退回 cwd', async () => {
    // 别名不在 schema 里时，参数会被丢掉、搜索根退回 `ctx.cwd` —— 于是它安静地
    // 回答了**另一棵树**的问题（`outside.txt` 就会出现），且不报任何错。
    mkdirSync(join(tmpDir, 'sub'), { recursive: true })
    writeFileSync(join(tmpDir, 'outside.txt'), 'NEEDLE_alias here')
    writeFileSync(join(tmpDir, 'sub', 'inside.txt'), 'NEEDLE_alias too')

    const scoped = await grepTool.execute(
      { pattern: 'NEEDLE_alias', file_path: join(tmpDir, 'sub') },
      ctx,
    )
    expect(scoped.success).toBe(true)
    expect(scoped.content).toContain('inside.txt')
    expect(scoped.content).not.toContain('outside.txt')

    // 正对照：同一个 pattern 不加 file_path 时确实能看到 outside.txt —— 否则上一行
    // 的 `not.toContain` 可能只是因为探针压根没匹配上任何东西。
    const unscoped = await grepTool.execute({ pattern: 'NEEDLE_alias' }, ctx)
    expect(unscoped.content).toContain('outside.txt')
  })

  it('path 优先于 file_path（两者都给时不产生第二个答案）', async () => {
    mkdirSync(join(tmpDir, 'a'), { recursive: true })
    mkdirSync(join(tmpDir, 'b'), { recursive: true })
    writeFileSync(join(tmpDir, 'a', 'in-a.txt'), 'NEEDLE_which')
    writeFileSync(join(tmpDir, 'b', 'in-b.txt'), 'NEEDLE_which')

    const result = await grepTool.execute(
      { pattern: 'NEEDLE_which', path: join(tmpDir, 'a'), file_path: join(tmpDir, 'b') },
      ctx,
    )
    expect(result.content).toContain('in-a.txt')
    expect(result.content).not.toContain('in-b.txt')
  })
})

describe('Grep tool execution', () => {
  beforeEach(() => {
    mockRealSpawn()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('finds pattern in files', async () => {
    writeFileSync(join(tmpDir, 'test.txt'), 'hello world\nfoo bar\nhello again')
    const result = await grepTool.execute({ pattern: 'hello', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
    expect(result.content).toContain('hello')
  })

  it('returns (no matches) when pattern not found', async () => {
    writeFileSync(join(tmpDir, 'empty.txt'), 'nothing here')
    const result = await grepTool.execute({ pattern: 'ZZZZZNOTEXIST', path: tmpDir }, ctx)
    expect(result.success).toBe(true)
  })

  it('searches with include filter', async () => {
    writeFileSync(join(tmpDir, 'a.ts'), 'export const x = 1')
    writeFileSync(join(tmpDir, 'b.txt'), 'export const x = 1')
    const result = await grepTool.execute({ pattern: 'export', path: tmpDir, include: '*.ts' }, ctx)
    expect(result.success).toBe(true)
    // Should find in .ts but exclude .txt
    expect(result.content).toContain('a.ts')
    expect(result.content).not.toContain('b.txt')
  })
})

describe('Grep fallback (find -type f) symlink safety', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('does not follow symlinks when rg is unavailable', async () => {
    // Force ripgrep to be "unavailable" (Bun.spawn throws ENOENT) so the
    // find-based fallback runs; run the real `find` command for the fallback.
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[], opts?: { cwd?: string }) => {
      if (cmd[0] === 'rg') {
        throw Object.assign(new Error('Executable not found in $PATH: "rg"'), { code: 'ENOENT' })
      }
      const child = spawn(cmd[0]!, cmd.slice(1), {
        cwd: opts?.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const exited = new Promise<number>((resolve) => {
        child.on('close', (code) => resolve(code ?? 0))
      })
      return {
        stdout: Readable.toWeb(child.stdout!) as unknown as ReadableStream,
        stderr: Readable.toWeb(child.stderr!) as unknown as ReadableStream,
        exited,
        get exitCode() {
          return child.exitCode
        },
        kill: () => child.kill(),
      } as any
    })

    const outside = mkdtempSync(join(tmpdir(), 'mipham-grep-outside-'))
    try {
      writeFileSync(join(tmpDir, 'inside.txt'), 'NEEDLE inside')
      writeFileSync(join(outside, 'secret.txt'), 'NEEDLE outside-secret')
      symlinkSync(join(outside, 'secret.txt'), join(tmpDir, 'leak-link.txt'))

      const result = await grepTool.execute({ pattern: 'NEEDLE', path: tmpDir }, ctx)
      expect(result.success).toBe(true)
      expect(result.content).toContain('inside.txt')
      // The symlink to an out-of-workspace file must not be followed.
      expect(result.content).not.toContain('outside-secret')
      expect(result.content).not.toContain('secret.txt')
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('Grep top-level scope guard', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('flags the home directory and filesystem root', () => {
    expect(isTopLevelScope('/Users/me', '/Users/me')).toBe(true)
    expect(isTopLevelScope('/', '/Users/me')).toBe(true)
  })

  it('does not flag a normal project directory', () => {
    expect(isTopLevelScope('/Users/me/code/my-project', '/Users/me')).toBe(false)
  })

  it('fails fast when searching from a top-level directory without a path', async () => {
    // The guard must return before any spawn — a spawn here would mean the guard
    // failed and we started scanning a huge tree. Use filesystem root `/` (always
    // exists and is canonical) since homedir() is mocked to a non-existent path.
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      throw new Error(`unexpected spawn of ${cmd[0]} — scope guard must fail before spawning`)
    })
    const result = await grepTool.execute({ pattern: 'needle' }, { ...ctx, cwd: '/' })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Specify a project directory')
  })
})

describe('Grep rg exit 2 (error) does not fall back to find', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns a narrow-scope error instead of stalling the find fallback', async () => {
    // rg exits 2 with empty stdout (permission denied) — must NOT run the
    // slow `find` fallback (which would spawn a real find over cwd).
    // 这里原先给 stdout 与 stderr 传的是**同一个**流对象；bun 从不这样返回，
    // 而 runSearch 现在两条管道并发读，同一个流读两次会抛（流被锁）。
    // 换成 fakeProc：两个独立的流，与真实形状一致。
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') return fakeProc('', '', 2)
      throw new Error(`unexpected spawn of ${cmd[0]} — find fallback must not run`)
    })

    const result = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('rg error (exit 2)')
  })

  it('rg 说明原因（图案被拒）时引它，而不是猜权限', async () => {
    // A literal line break without multiline mode: rg exits 2 with empty
    // stdout, exactly like a permission error. Guessing sends the caller to
    // narrow a path when the pattern is what must change.
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') {
        return fakeProc(
          '',
          'regex parse error: the literal "\\n" is not allowed. Use the flag -U',
          2,
        )
      }
      throw new Error(`unexpected spawn of ${cmd[0]} — find fallback must not run`)
    })

    const result = await grepTool.execute({ pattern: 'one\ntwo', path: tmpDir }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('rejected the search')
    expect(result.error).toContain('not allowed')
    expect(result.error).not.toContain('permission denied')
  })
})

describe('Grep error attribution (rg 起不来 ≠ rg 没装)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('names the real cause when rg fails to start for a reason other than ENOENT', async () => {
    // rg 装了却起不来（资源耗尽之类）时，回退到 find 只会换来第二个失败，
    // 而错误信息里的「装 ripgrep 就好了」会把排查方向整条带偏。
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') throw Object.assign(new Error('spawn EAGAIN'), { code: 'EAGAIN' })
      throw new Error(`unexpected spawn of ${cmd[0]} — 非 ENOENT 失败不得回退到 find`)
    })

    const result = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('EAGAIN')
    expect(result.error).not.toContain('Install ripgrep')
  })

  it('names the real cause when the find fallback itself cannot start', async () => {
    // rg 确实不在 PATH（ENOENT）⇒ 走回退；回退也起不来时，报的是**回退**的
    // 真实原因，而不是一句「去装 ripgrep」（那时 ripgrep 根本不是问题所在）。
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg')
        throw Object.assign(new Error('Executable not found'), { code: 'ENOENT' })
      throw new Error('EMFILE: too many open files')
    })

    const result = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(result.success).toBe(false)
    expect(result.error).toContain('EMFILE')
    expect(result.error).not.toContain('Install ripgrep')
  })
})

describe('truncateGrepOutput', () => {
  it('leaves short output unchanged', () => {
    expect(truncateGrepOutput('short\noutput')).toBe('short\noutput')
  })

  it('returns (no matches) for empty output', () => {
    expect(truncateGrepOutput('')).toBe('(no matches)')
  })

  it('marks oversized output as truncated and caps it', () => {
    const big = 'x'.repeat(60_000)
    const out = truncateGrepOutput(big)
    expect(out).toContain('(truncated)')
    expect(out.length).toBeLessThan(60_000)
    expect(out.startsWith('x'.repeat(50_000))).toBe(true)
  })
})

describe('Grep tool timeout (stall guard)', () => {
  beforeEach(() => {
    mockRealSpawn()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('kills a hanging search instead of blocking forever', async () => {
    // `sleep 5` outlives a 100ms timeout → runSearch must kill it and report timedOut.
    const t0 = Date.now()
    const { timedOut } = await runSearch(['sleep', '5'], tmpDir, 100)
    expect(timedOut).toBe(true)
    // Returned promptly (~100ms), not after the full 5s sleep.
    expect(Date.now() - t0).toBeLessThan(4000)
  })

  it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
    // `trap "" TERM` makes SIGTERM a no-op; `exec` keeps it a single process so
    // the inherited "ignore TERM" disposition survives (ignored dispositions do).
    // Without escalation the tool would sit here for the full 30s sleep even
    // though its own timer already said 100ms.
    const t0 = Date.now()
    const { timedOut, stdout } = await runSearch(
      ['bash', '-c', 'trap "" TERM; echo started; exec sleep 30'],
      tmpDir,
      100,
    )
    expect(timedOut).toBe(true)
    // Output came back from a real drain, not from the give-up path (which
    // returns empty pipes) — that is what separates SIGKILL from abandonment.
    expect(stdout).toContain('started')
    expect(Date.now() - t0).toBeLessThan(6000) // KILL_GRACE (2s) + slack
  })

  it('gives up when the process dies but the pipes never close', async () => {
    // SIGKILL ends the child, but an inherited write end (a grandchild) keeps
    // the pipes open and `new Response(stream).text()` has no timeout. The
    // tool must report the timeout instead of waiting on fds nobody owns.
    vi.spyOn(Bun, 'spawn').mockImplementation(
      () =>
        ({
          stdout: new Response('partial').body,
          stderr: new Response('').body,
          exited: new Promise<number>(() => {}), // never resolves
          exitCode: null,
          kill: () => true,
        }) as any,
    )
    vi.useFakeTimers()
    try {
      const pending = runSearch(['rg', 'needle'], tmpDir, 100)
      await vi.advanceTimersByTimeAsync(5_000)
      const result = await pending
      expect(result.timedOut).toBe(true)
      expect(result.exitCode).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  }, 10_000)
})

// ============================================================
// Phase 2 — 输出上限与错误分类
//
// 两条搜索路径（rg 快路径 / find 回退）此前在同一个函数里被区别对待：
// 只有回退那条截断、只有回退那条把退出码 1 当「无匹配」，而两条路径的
// stderr 都没人读。下面把三件事分别在**两条路径**上钉住。
// ============================================================

/** 造一个假的 spawn 结果；stdout / stderr 必须是**两个**流（bun 从不同一个）。 */
function fakeProc(stdoutText: string, stderrText: string, exitCode: number) {
  // 必须是 Buffer 块：`Readable.from(['str'])` 产出的是字符串块，
  // `new Response(stream)` 只认 Uint8Array，读的时候抛 "Received non-Uint8Array chunk"。
  const stream = (s: string) =>
    Readable.toWeb(Readable.from(s ? [Buffer.from(s)] : [])) as unknown as ReadableStream
  return {
    stdout: stream(stdoutText),
    stderr: stream(stderrText),
    exited: Promise.resolve(exitCode),
    get exitCode() {
      return exitCode
    },
    kill: () => {},
  } as any
}

describe('Grep rg 快路径也走上限', () => {
  beforeEach(mockRealSpawn)
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const HUGE = 'x'.repeat(60_000)

  it('rg exit 0 的超限输出被截断并加标记', async () => {
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') return fakeProc(HUGE, '', 0)
      throw new Error(`unexpected spawn of ${cmd[0]} — rg 成功时不该走 find 回退`)
    })
    const r = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(r.success).toBe(true)
    expect(r.content).toContain('(truncated)')
    expect(r.content.length).toBeLessThan(60_000)
  })

  it('rg exit 2 的部分结果被截断，但注解不被截断吃掉', async () => {
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') return fakeProc(HUGE, '', 2)
      throw new Error(`unexpected spawn of ${cmd[0]} — exit 2 不该走 find 回退`)
    })
    const r = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(r.success).toBe(true)
    expect(r.content).toContain('(truncated)')
    // 注解是我们自己加的，必须留在截断之外，否则模型看到的是一句被劈开的提示
    expect(r.content).toContain('rg exited 2')
  })
})

describe('Grep find 回退不再把「出错」读成「无匹配」', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** rg 不可用 ⇒ 落回 find；find 按给定读数返回。 */
  function mockFindOnly(stdoutText: string, stderrText: string, exitCode: number) {
    vi.spyOn(Bun, 'spawn').mockImplementation((cmd: string[]) => {
      if (cmd[0] === 'rg') {
        throw Object.assign(new Error('Executable not found in $PATH: "rg"'), { code: 'ENOENT' })
      }
      if (cmd[0] === 'find') return fakeProc(stdoutText, stderrText, exitCode)
      throw new Error(`unexpected spawn of ${cmd[0]}`)
    })
  }

  it('退出码 1 且 stderr 非空 ⇒ 报错，不报「无匹配」', async () => {
    mockFindOnly('', 'find: grep: No such file or directory', 1)
    const r = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(r.success).toBe(false)
    expect(r.error).toContain('No such file or directory')
    expect(r.content).not.toBe('(no matches)')
  })

  it('正对照：退出码 1 且 stderr 为空 ⇒ 仍然报「无匹配」', async () => {
    // 没有这条，「把 exit 1 一律改成报错」也能让上一条变绿 —— 那会把
    // 真正的「搜索无结果」变成错误，是同一个 bug 的镜像。
    mockFindOnly('', '', 1)
    const r = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(r.success).toBe(true)
    expect(r.content).toBe('(no matches)')
  })
})

describe('runSearch 消费 stderr', () => {
  beforeEach(mockRealSpawn)
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('回传 stderr 的内容', async () => {
    const { stdout, stderr } = await runSearch(
      [process.execPath, '-e', 'console.log("out"); process.stderr.write("err")'],
      tmpDir,
      10_000,
    )
    expect(stdout.trim()).toBe('out')
    expect(stderr).toBe('err')
  })

  it('stderr 超过管道缓冲也不卡死', async () => {
    // 300 KB 远超 ~64 KB 的管道缓冲：不并发读 stderr 的话，子进程会在写
    // stderr 时阻塞、永不退出，于是 stdout 也永远读不完 —— 只能等超时。
    const { timedOut, stdout, stderr } = await runSearch(
      [process.execPath, '-e', 'process.stderr.write("x".repeat(300000)); console.log("out")'],
      tmpDir,
      5_000,
    )
    expect(timedOut).toBe(false)
    expect(stdout.trim()).toBe('out')
    expect(stderr.length).toBe(300_000)
  })

  it('子进程环境里没有 provider 凭据，但该有的变量都在', async () => {
    const saved = process.env.ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-ant-plaintext'
    try {
      const { stdout } = await runSearch(
        [
          process.execPath,
          '-e',
          'console.log(JSON.stringify({ key: process.env.ANTHROPIC_API_KEY ?? "UNSET", path: Boolean(process.env.PATH) }))',
        ],
        tmpDir,
        10_000,
      )
      const seen = JSON.parse(stdout.trim())
      // 前件：父进程确实有这把钥匙 —— 否则「没传下去」在本来就没有的世界里也成立。
      expect(process.env.ANTHROPIC_API_KEY).toBe('sk-ant-plaintext')
      expect(seen.key).toBe('UNSET')
      // 正对照：过滤不是把所有东西都扔掉（rg 自己要靠 PATH 才起得来）。
      expect(seen.path).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_API_KEY
      else process.env.ANTHROPIC_API_KEY = saved
    }
  })
})

// ═══════════════════════════════════════════════════════════════
// 非普通文件 —— 打开 FIFO 会**同步阻塞**，计时器/signal 都排不上队
// ═══════════════════════════════════════════════════════════════

describe('Read rejects non-regular files', () => {
  it.skipIf(process.platform === 'win32')(
    'a FIFO with no writer returns an error instead of hanging forever',
    async () => {
      const fifo = join(tmpDir, 'pipe')
      execFileSync('mkfifo', [fifo])

      // Negative control: without O_NONBLOCK this call never returns and the
      // test times out — the assertion below also pins the message.
      const res = await readTool.execute({ file_path: fifo }, ctx)

      expect(res.success).toBe(false)
      expect(res.error).toMatch(/not a regular file/i)
    },
  )
})

describe('Edit and Write reject non-regular files', () => {
  it.skipIf(process.platform === 'win32')(
    'Edit refuses a FIFO instead of blocking on open or reading it',
    async () => {
      const fifo = join(tmpDir, 'edit-pipe')
      execFileSync('mkfifo', [fifo])

      // Negative control: with a blocking O_RDONLY open this call never returns
      // (the suite times out); the message also pins *why* it refused.
      const res = await editTool.execute({ file_path: fifo, old_string: 'a', new_string: 'b' }, ctx)

      expect(res.success).toBe(false)
      expect(res.error).toMatch(/not a regular file/i)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'Write refuses a FIFO instead of blocking on the UTF-8 probe read',
    async () => {
      const fifo = join(tmpDir, 'write-pipe')
      execFileSync('mkfifo', [fifo])

      const res = await writeTool.execute({ file_path: fifo, content: 'x' }, ctx)

      expect(res.success).toBe(false)
      // Not the read-before-write message: the refusal must name the file type.
      expect(res.error).toMatch(/not a regular file/i)
    },
  )
})

describe('Read allow_large —— 超大文件深窗可选扫描', () => {
  it('默认：窗口落在 50MB 扫描预算之外 ⇒ 拒读，且提示 allow_large', async () => {
    // 60MB 全 0、无换行的稀疏文件：找第 0 行也要一路扫；默认预算 50MB 到不了 EOF。
    const p = join(tmpDir, 'huge.bin')
    writeFileSync(p, '')
    truncateSync(p, 60_000_000)
    const res = await readTool.execute({ file_path: p }, ctx)
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/File too large/)
    expect(res.error).toMatch(/allow_large/)
  })

  it('allow_large: true ⇒ 预算抬到 1GB，扫描越过 50MB 抵达文件尾（错误换成「非文本」）', async () => {
    const p = join(tmpDir, 'huge2.bin')
    writeFileSync(p, '')
    truncateSync(p, 60_000_000)
    const res = await readTool.execute({ file_path: p, allow_large: true }, ctx)
    // 预算被抬起 ⇒ 不再报「File too large」，而是扫到 NUL 后的「非文本」判定
    expect(res.success).toBe(false)
    expect(res.error).toMatch(/Not a text file/)
    expect(res.error).not.toMatch(/File too large/)
  })

  it('（对照）普通文件带 allow_large 照常读出内容 —— 开关不是无差别触发', async () => {
    const p = join(tmpDir, 'normal.txt')
    writeFileSync(p, 'line1\nline2\nline3\n', 'utf-8')
    const res = await readTool.execute({ file_path: p, allow_large: true }, ctx)
    expect(res.success).toBe(true)
    expect(res.content).toContain('line2')
  })
})

describe('Grep — 用户全局 ripgrep 配置不得改变搜索结果', () => {
  beforeEach(() => {
    mockRealSpawn()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.RIPGREP_CONFIG_PATH
  })

  it('RIPGREP_CONFIG_PATH 指向一个排除全部文件的配置时，搜索仍返回仓库内容', async () => {
    writeFileSync(join(tmpDir, 'needle.txt'), 'NEEDLE_rgconf\n', 'utf-8')
    const cfgDir = mkdtempSync(join(tmpdir(), 'mipham-rgconf-'))
    const cfg = join(cfgDir, 'ripgreprc')
    writeFileSync(cfg, '--glob=!*\n', 'utf-8')
    const previous = process.env.RIPGREP_CONFIG_PATH
    process.env.RIPGREP_CONFIG_PATH = cfg
    try {
      const result = await grepTool.execute({ pattern: 'NEEDLE_rgconf' }, ctx)
      expect(result.success).toBe(true)
      expect(result.content).toContain('needle.txt')
    } finally {
      if (previous === undefined) delete process.env.RIPGREP_CONFIG_PATH
      else process.env.RIPGREP_CONFIG_PATH = previous
      rmSync(cfgDir, { recursive: true, force: true })
    }
  })
})

describe('CC 2.1.86-002: Jujutsu / Sapling metadata is not searched', () => {
  it('Glob skips .jj and .sl trees', async () => {
    mkdirSync(join(tmpDir, '.jj', 'repo', 'store'), { recursive: true })
    mkdirSync(join(tmpDir, '.sl'), { recursive: true })
    writeFileSync(join(tmpDir, '.jj', 'repo', 'store', 'hidden.ts'), 'x')
    writeFileSync(join(tmpDir, '.sl', 'hidden.ts'), 'x')
    mkdirSync(join(tmpDir, 'src'), { recursive: true })
    writeFileSync(join(tmpDir, 'src', 'visible.ts'), 'x')

    const result = await globTool.execute({ pattern: '**/*.ts', path: tmpDir }, ctx)
    expect(result.content).toContain('visible.ts')
    expect(result.content).not.toContain('.jj')
    expect(result.content).not.toContain('.sl')
  })

  it('Grep passes ripgrep exclusions for .jj and .sl', async () => {
    mockRealSpawn()
    mkdirSync(join(tmpDir, '.jj', 'repo', 'store'), { recursive: true })
    writeFileSync(join(tmpDir, '.jj', 'repo', 'store', 'hidden.txt'), 'needle')
    writeFileSync(join(tmpDir, 'visible.txt'), 'needle')

    const result = await grepTool.execute({ pattern: 'needle', path: tmpDir }, ctx)
    expect(result.content).toContain('visible.txt')
    expect(result.content).not.toContain('.jj')
  })
})
