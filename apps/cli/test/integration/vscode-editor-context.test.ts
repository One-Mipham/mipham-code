import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * VS Code → CLI 的编辑器上下文。扩展把选区/诊断落到工作区内的
 * `.mipham/editor-context/<kind>-<ts>.md`，然后只往终端里**预填**一行
 * `Read <相对路径> …`：多行文本直接 sendText 会被 Ink 当成回车逐行提交，
 * 而一行文本不会。
 */

const require = createRequire(import.meta.url)
const EXT_DIR = join(dirname(import.meta.dirname), '..', '..', '..', 'infrastructure', 'vscode')
const ec = require(join(EXT_DIR, 'editor-context.js')) as {
  displayPath: (filePath: string, workspaceRoot?: string) => string
  fenceFor: (text: string) => string
  formatSelectionContext: (input: {
    filePath: string
    workspaceRoot?: string
    languageId?: string
    text: string
    startLine: number
    endLine: number
  }) => string
  formatDiagnosticsContext: (input: {
    filePath: string
    workspaceRoot?: string
    diagnostics: Array<{ severity: number; line: number; message: string; source?: string }>
  }) => string
  writeEditorContext: (
    workspaceRoot: string,
    content: string,
    opts?: { kind?: string; now?: number },
  ) => { absPath: string; relPath: string }
  buildEditorPrompt: (input: {
    contextRelPath: string
    target: string
    detail: string
    question: string
  }) => string
}

describe('displayPath', () => {
  it('工作区内 → 相对路径，正斜杠', () => {
    expect(ec.displayPath('/work/proj/src/a.ts', '/work/proj')).toBe('src/a.ts')
  })

  it('Windows 分隔符也归一（不依赖运行平台）', () => {
    expect(ec.displayPath('C:\\work\\proj\\src\\a.ts', 'C:\\work\\proj')).toBe('src/a.ts')
  })

  it('工作区外 → 原路径（正斜杠）', () => {
    expect(ec.displayPath('/elsewhere/a.ts', '/work/proj')).toBe('/elsewhere/a.ts')
  })
})

describe('formatSelectionContext', () => {
  it('头部带文件与行号，正文进围栏', () => {
    const out = ec.formatSelectionContext({
      filePath: '/w/proj/src/a.ts',
      workspaceRoot: '/w/proj',
      languageId: 'typescript',
      text: 'const x = 1',
      startLine: 3,
      endLine: 5,
    })
    expect(out).toContain('src/a.ts (lines 3-5)')
    expect(out).toContain('```typescript')
    expect(out).toContain('const x = 1')
  })

  it('单行选区写 line N；正文含 ``` 时围栏加长', () => {
    const out = ec.formatSelectionContext({
      filePath: '/w/a.md',
      workspaceRoot: '/w',
      languageId: 'markdown',
      text: 'before\n```js\ncode\n```\nafter',
      startLine: 7,
      endLine: 7,
    })
    expect(out).toContain('(line 7)')
    // 正文里最长的连串是 3 个反引号 ⇒ 围栏至少 4 个，不能比正文短。
    expect(out).toMatch(/`{4,}markdown/)
  })

  it('fenceFor 至少三个反引号，并长于正文最长连串', () => {
    expect(ec.fenceFor('plain')).toBe('```')
    expect(ec.fenceFor('a ```` b')).toBe('`````')
  })
})

describe('formatDiagnosticsContext', () => {
  it('按严重度与行号列出，带来源', () => {
    const out = ec.formatDiagnosticsContext({
      filePath: '/w/proj/src/a.ts',
      workspaceRoot: '/w/proj',
      diagnostics: [
        { severity: 0, line: 12, message: 'Type X is not assignable', source: 'tsserver' },
        { severity: 1, line: 3, message: 'unused variable' },
      ],
    })
    expect(out).toContain('src/a.ts')
    expect(out).toContain('ERROR line 12: Type X is not assignable (tsserver)')
    expect(out).toContain('WARNING line 3: unused variable')
  })
})

describe('writeEditorContext', () => {
  it('写进 .mipham/editor-context/，并放一个忽略自身的 .gitignore', () => {
    const root = mkdtempSync(join(tmpdir(), 'mipham-editor-ctx-'))
    try {
      const written = ec.writeEditorContext(root, 'body', { kind: 'selection', now: 1700000000000 })
      expect(written.relPath).toBe('.mipham/editor-context/selection-1700000000000.md')
      expect(readFileSync(written.absPath, 'utf-8')).toBe('body')
      expect(readFileSync(join(root, '.mipham', 'editor-context', '.gitignore'), 'utf-8')).toBe(
        '*\n',
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('buildEditorPrompt', () => {
  it('单行（换行被压平）并指向上下文文件', () => {
    const prompt = ec.buildEditorPrompt({
      contextRelPath: '.mipham/editor-context/selection-1.md',
      target: 'src/a.ts',
      detail: 'lines 3-5',
      question: 'what does\nthis do?',
    })
    expect(prompt).not.toContain('\n')
    expect(prompt).toContain('.mipham/editor-context/selection-1.md')
    expect(prompt).toContain('src/a.ts')
    expect(prompt).toContain('lines 3-5')
    expect(prompt).toContain('what does this do?')
  })
})
