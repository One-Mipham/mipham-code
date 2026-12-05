/**
 * VS Code 编辑器命令 → CLI 的接线。
 *
 * 两个命令都要走同一条路：把上下文落到工作区文件里，然后往**已在运行**的
 * 终端里**预填一行**（`sendText(prompt, false)`）。多行文本直接 sendText 会被
 * Ink 当成回车逐行提交；而刚创建出来的终端还没跑起 CLI，往里灌 prompt 只会
 * 落在 shell 里 —— 所以那条路只提示，不注入。
 *
 * 判据是真跑 `extension.js`（沿用 vscode-extension-telemetry.test.ts 的
 * `new Function` + 假 `vscode` 载入法），走 activate 注册的命令，而不是调内部函数。
 */

import { describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const CLI_ROOT = join(dirname(import.meta.dirname), '..')
const EXT_PATH = join(CLI_ROOT, '..', '..', 'infrastructure', 'vscode', 'extension.js')

interface FakeSend {
  text: string
  execute: boolean
  terminal: string
}

interface FakeEditor {
  document: {
    uri: { fsPath: string }
    languageId: string
    getText: (selection?: unknown) => string
  }
  selection: { start: { line: number }; end: { line: number }; isEmpty: boolean }
}

interface Harness {
  run: (command: string) => Promise<void> | void
  sends: FakeSend[]
  messages: Array<{ kind: string; text: string }>
  terminalCount: () => number
  hasTerminal: () => boolean
  setInputBox: (value: string | undefined) => void
  setActiveEditor: (editor: FakeEditor | undefined) => void
  setDiagnostics: (list: DiagnosticLike[]) => void
  workspaceRoot: string
}

interface DiagnosticLike {
  severity: number
  range: { start: { line: number } }
  message: string
  source?: string
}

function loadHarness(opts: {
  homeDir: string
  diagnostics?: DiagnosticLike[]
  input?: string | undefined
  editor?: FakeEditor
}): Harness {
  const sends: FakeSend[] = []
  const messages: Array<{ kind: string; text: string }> = []
  const commands = new Map<string, (...args: unknown[]) => unknown>()
  let terminalCount = 0
  let inputBoxValue = opts.input
  let activeEditor = opts.editor
  let diagnostics = opts.diagnostics || []
  const config = new Map<string, unknown>([['bunPath', join(opts.homeDir, '.bun', 'bin', 'bun')]])

  const fakeVscode = {
    StatusBarAlignment: { Right: 2 },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    Uri: { file: (p: string) => ({ fsPath: p }) },
    env: {},
    commands: {
      registerCommand(name: string, fn: (...args: unknown[]) => unknown) {
        commands.set(name, fn)
        return { dispose() {} }
      },
    },
    window: {
      get activeTextEditor() {
        return activeEditor
      },
      createTerminal() {
        terminalCount++
        const id = `t${terminalCount}`
        return {
          exitStatus: undefined,
          show() {},
          sendText(text: string, execute?: boolean) {
            sends.push({ text, execute: execute !== false, terminal: id })
          },
          dispose() {},
        }
      },
      onDidCloseTerminal() {
        return { dispose() {} }
      },
      createStatusBarItem() {
        return { show() {}, dispose() {}, text: '', tooltip: '', command: '' }
      },
      showInputBox() {
        return Promise.resolve(inputBoxValue)
      },
      showErrorMessage(text: string) {
        messages.push({ kind: 'error', text })
        return Promise.resolve(undefined)
      },
      showWarningMessage(text: string) {
        messages.push({ kind: 'warning', text })
        return Promise.resolve(undefined)
      },
      showInformationMessage(text: string) {
        messages.push({ kind: 'info', text })
        return Promise.resolve(undefined)
      },
    },
    languages: {
      getDiagnostics() {
        return diagnostics
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: opts.homeDir } }],
      getConfiguration() {
        return { get: (key: string, fallback: unknown) => config.get(key) ?? fallback }
      },
      onDidChangeConfiguration() {
        return { dispose() {} }
      },
    },
  }

  const extRequire = createRequire(EXT_PATH)
  const sandboxRequire = (id: string): unknown => {
    if (id === 'vscode') return fakeVscode
    return extRequire(id)
  }

  const mod = { exports: {} as { activate?: (ctx: unknown) => void } }
  const load = new Function('require', 'module', 'exports', readFileSync(EXT_PATH, 'utf-8'))
  load(sandboxRequire, mod, mod.exports)

  mod.exports.activate!({
    subscriptions: [],
    globalState: { get: () => true, update() {} },
  })

  return {
    run: (command: string) => {
      const fn = commands.get(command)
      if (!fn) throw new Error(`command not registered: ${command}`)
      return fn() as Promise<void> | void
    },
    sends,
    messages,
    terminalCount: () => terminalCount,
    hasTerminal: () => terminalCount > 0,
    setInputBox: (value) => {
      inputBoxValue = value
    },
    setActiveEditor: (editor) => {
      activeEditor = editor
    },
    setDiagnostics: (list) => {
      diagnostics = list
    },
    workspaceRoot: opts.homeDir,
  }
}

function makeEditor(workspaceRoot: string): FakeEditor {
  return {
    document: {
      uri: { fsPath: join(workspaceRoot, 'src', 'a.ts') },
      languageId: 'typescript',
      getText: () => 'const x = 1',
    },
    selection: {
      start: { line: 2 },
      end: { line: 4 },
      isEmpty: false,
    },
  }
}

function withHome(
  opts: { diagnostics?: DiagnosticLike[]; input?: string | undefined },
  run: (h: Harness, homeDir: string) => Promise<void> | void,
): Promise<void> {
  const homeDir = mkdtempSync(join(tmpdir(), 'mipham-vscode-editor-'))
  const binDir = join(homeDir, '.bun', 'bin')
  mkdirSync(binDir, { recursive: true })
  mkdirSync(join(homeDir, 'src'), { recursive: true })
  writeFileSync(join(binDir, 'mipham'), '')
  writeFileSync(join(binDir, 'bun'), '')

  const realHome = process.env.HOME
  process.env.HOME = homeDir
  return Promise.resolve()
    .then(() => run(loadHarness({ homeDir, ...opts }), homeDir))
    .finally(() => {
      if (realHome === undefined) delete process.env.HOME
      else process.env.HOME = realHome
      rmSync(homeDir, { recursive: true, force: true })
    })
}

function contextFiles(root: string): string[] {
  try {
    return readdirSync(join(root, '.mipham', 'editor-context')).filter((f) => f.endsWith('.md'))
  } catch {
    return []
  }
}

function readContext(root: string): string {
  const files = contextFiles(root)
  expect(files.length, '没有写出编辑器上下文文件').toBeGreaterThan(0)
  return readFileSync(join(root, '.mipham', 'editor-context', files[files.length - 1]!), 'utf-8')
}

describe('mipham-code.askSelection', () => {
  it('已有终端时：写上下文文件 + 单行预填（不回车）', () => {
    return withHome({}, async (h, homeDir) => {
      h.setActiveEditor(makeEditor(homeDir))
      h.setInputBox('explain\nthis')
      await h.run('mipham-code.start')
      expect(h.terminalCount()).toBe(1)

      await h.run('mipham-code.askSelection')

      // 第一条是启动命令（execute 默认 true），第二条才是预填。
      const prefill = h.sends.at(-1)!
      expect(h.sends.length).toBe(2)
      expect(prefill.execute).toBe(false)
      expect(prefill.text).not.toContain('\n')
      expect(prefill.text).toContain('.mipham/editor-context/selection-')
      expect(prefill.text).toContain('src/a.ts')
      expect(prefill.text).toContain('lines 3-5')
      expect(prefill.text).toContain('explain this')

      const body = readContext(homeDir)
      expect(body).toContain('const x = 1')
      expect(body).toContain('src/a.ts (lines 3-5)')
    })
  })

  it('没有终端时：上下文照写，但不往刚建的终端里灌 prompt', () => {
    return withHome({}, async (h, homeDir) => {
      h.setActiveEditor(makeEditor(homeDir))
      h.setInputBox('what is this?')

      await h.run('mipham-code.askSelection')

      expect(h.terminalCount()).toBe(1)
      // 只有启动命令那一条；prompt 没有混进去。
      expect(h.sends.length).toBe(1)
      expect(h.sends[0]!.text).not.toContain('what is this?')
      expect(h.messages.some((m) => m.kind === 'info')).toBe(true)
      expect(readContext(homeDir)).toContain('const x = 1')
    })
  })

  it('没有选区时：提示且不写文件、不发终端', () => {
    return withHome({}, async (h, homeDir) => {
      const editor = makeEditor(homeDir)
      editor.selection = { start: { line: 0 }, end: { line: 0 }, isEmpty: true }
      h.setActiveEditor(editor)

      await h.run('mipham-code.askSelection')

      expect(h.terminalCount()).toBe(0)
      expect(h.messages.some((m) => m.kind === 'warning')).toBe(true)
      expect(contextFiles(homeDir)).toEqual([])
    })
  })
})

describe('mipham-code.fixDiagnostics', () => {
  it('只收 Error/Warning，写成上下文并单行预填', () => {
    return withHome({}, async (h, homeDir) => {
      h.setActiveEditor(makeEditor(homeDir))
      h.setDiagnostics([
        {
          severity: 0,
          range: { start: { line: 11 } },
          message: 'Type X is not assignable',
          source: 'tsserver',
        },
        { severity: 1, range: { start: { line: 2 } }, message: 'unused variable' },
        { severity: 2, range: { start: { line: 0 } }, message: 'just information' },
      ])
      await h.run('mipham-code.start')

      await h.run('mipham-code.fixDiagnostics')

      const prefill = h.sends.at(-1)!
      expect(h.sends.length).toBe(2)
      expect(prefill.execute).toBe(false)
      expect(prefill.text).not.toContain('\n')
      expect(prefill.text).toContain('.mipham/editor-context/diagnostics-')
      expect(prefill.text).toContain('src/a.ts')

      const body = readContext(homeDir)
      expect(body).toContain('ERROR line 12: Type X is not assignable (tsserver)')
      expect(body).toContain('WARNING line 3: unused variable')
      expect(body).not.toContain('just information')
    })
  })

  it('没有诊断时：提示，不建终端、不写文件', () => {
    return withHome({}, async (h, homeDir) => {
      h.setActiveEditor(makeEditor(homeDir))
      h.setDiagnostics([])

      await h.run('mipham-code.fixDiagnostics')

      expect(h.terminalCount()).toBe(0)
      expect(h.messages.some((m) => m.kind === 'info')).toBe(true)
      expect(contextFiles(homeDir)).toEqual([])
    })
  })
})
