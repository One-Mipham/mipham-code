/**
 * Mipham Code — VS Code Extension
 *
 * Provides:
 *  - Integrated terminal launch with Mipham Code
 *  - Status bar item showing active provider/model
 *  - Cmd+Esc quick launch
 *  - File context sharing with the CLI
 */

const vscode = require('vscode')
const editorContext = require('./editor-context')

// ── i18n ──
const LOCALE = (process.env.LANG || '').startsWith('zh') ? 'zh-CN' : 'en-US'

const MSGS = {
  'en-US': {
    statusBar: 'Mipham Code',
    tooltip: 'Click to focus Mipham Code terminal',
    welcome: 'Mipham Code is ready. Press Cmd+Esc to start.',
    noConfig: 'No Mipham Code config found. Run "mipham /init" to create one.',
    start: 'Start',
    dismiss: 'Dismiss',
    terminalName: 'Mipham Code',
    notFound:
      'Mipham Code was not found on your PATH. Install it with "npm install -g @miphamai/cli", or set "mipham-code.bunPath" in settings.',
    askPrompt: 'What should Mipham Code do with this selection?',
    askPlaceholder: 'e.g. explain this, find the bug, refactor',
    noSelection: 'Select some code first.',
    noActiveEditor: 'Open a file first.',
    noDiagnostics: 'No errors or warnings in this file.',
    contextPending:
      'Editor context saved to {0}. Run the command again once the Mipham Code terminal is ready.',
    contextWriteFailed: 'Could not write the editor context: {0}',
  },
  'zh-CN': {
    statusBar: 'Mipham Code',
    tooltip: '点击聚焦 Mipham Code 终端',
    welcome: 'Mipham Code 已就绪。按 Cmd+Esc 启动。',
    noConfig: '未找到 Mipham Code 配置。运行 "mipham /init" 创建。',
    start: '启动',
    dismiss: '关闭',
    terminalName: 'Mipham Code',
    notFound:
      '未在 PATH 上找到 Mipham Code。请安装：npm install -g @miphamai/cli，或在设置中配置 "mipham-code.bunPath"。',
    askPrompt: '要让 Mipham Code 对这段选区做什么？',
    askPlaceholder: '例如：解释这段代码、找 bug、重构',
    noSelection: '请先选中一些代码。',
    noActiveEditor: '请先打开一个文件。',
    noDiagnostics: '当前文件没有错误或警告。',
    contextPending: '编辑器上下文已保存到 {0}。等 Mipham Code 终端就绪后重新运行该命令即可。',
    contextWriteFailed: '无法写入编辑器上下文：{0}',
  },
}

function t(key) {
  return MSGS[LOCALE]?.[key] || MSGS['en-US'][key] || key
}

/**
 * Is `name` an executable found on PATH?
 *
 * The extension host cannot see the terminal's shell environment, so "this
 * command will resolve" can only be decided by looking on PATH itself. Without
 * this check the extension opens a terminal running a command that does not
 * exist: the shell prints "command not found", the user has to notice it and
 * work out why, and nothing in the editor says the launch was the problem.
 */
function onPath(name) {
  const fs = require('fs')
  const path = require('path')
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK)
      return true
    } catch {
      /* not in this directory */
    }
  }
  return false
}

/** Active terminal tracking */
let miphamTerminal = null
let statusBarItem = null

/**
 * Find or detect the bun runtime path.
 */
function detectBunPath() {
  const config = vscode.workspace.getConfiguration('mipham-code')
  const configured = config.get('bunPath', '')
  if (configured) return configured

  // Common paths
  const candidates = [
    '/opt/homebrew/bin/bun',
    '/usr/local/bin/bun',
    '/usr/bin/bun',
    process.env.HOME + '/.bun/bin/bun',
  ]

  const fs = require('fs')
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }

  return 'bun' // fallback — rely on PATH
}

/**
 * Find the Mipham Code entry point.
 * Priority: global npm install > local monorepo > project-relative
 */
function findMiphamPath() {
  const fs = require('fs')
  const path = require('path')

  // Check for global install
  const homeBin = path.join(process.env.HOME || '~', '.bun', 'bin', 'mipham')
  if (fs.existsSync(homeBin)) return homeBin

  // Check for local monorepo
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || process.cwd()
  const localBin = path.join(workspaceRoot, 'apps', 'cli', 'bin', 'mipham')
  if (fs.existsSync(localBin)) return localBin

  // Fallback — rely on npm global
  return 'mipham'
}

/**
 * Build provider/model flags from VS Code settings.
 */
function buildFlags() {
  const config = vscode.workspace.getConfiguration('mipham-code')
  const flags = []
  const provider = config.get('provider', '')
  const model = config.get('model', '')
  if (provider) flags.push('--provider', provider)
  if (model) flags.push('--model', model)
  return flags
}

/**
 * Environment overrides for the terminal we start.
 *
 * VS Code's telemetry setting is the user's answer to "may this editor send
 * usage data". A terminal started from here is a *different process* and
 * inherits none of that decision — so a user who turned IDE telemetry off would
 * still get ours. The setting has to travel with the launch, and `MIPHAM_TELEMETRY=off`
 * is the CLI's hard override (it wins over the opt-in in settings), which is the
 * right strength for this boundary.
 *
 * `env.isTelemetryEnabled` is the merged answer — the user's setting *and* any
 * organisation policy — so reading it is safer than reading a setting ourselves.
 * A host that does not expose it (older builds, test doubles) says nothing,
 * leaving the CLI's own consent rules in charge.
 */
function terminalEnv() {
  if (vscode.env && vscode.env.isTelemetryEnabled === false) {
    return { MIPHAM_TELEMETRY: 'off' }
  }
  return undefined
}

/**
 * Create or reveal a Mipham Code terminal.
 */
function openMiphamTerminal() {
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || process.cwd()

  // Reuse existing terminal if still alive
  if (miphamTerminal && miphamTerminal.exitStatus === undefined) {
    miphamTerminal.show()
    return miphamTerminal
  }

  const fs = require('fs')
  const bunPath = detectBunPath()
  const miphamPath = findMiphamPath()
  const flags = buildFlags()

  // Refuse to launch something that will not run. `findMiphamPath` falls back to
  // the bare string 'mipham' when nothing was found on disk, and `detectBunPath`
  // falls back to 'bun' the same way — both are bets that PATH will resolve them.
  // Make the bet explicit so a miss is an error message instead of a terminal
  // that opens, prints "command not found", and leaves the user guessing.
  const runnable =
    miphamPath === 'mipham' ? onPath('mipham') : fs.existsSync(bunPath) || onPath(bunPath)
  if (!runnable) {
    vscode.window.showErrorMessage(t('notFound'))
    return undefined
  }

  const terminalName = t('terminalName')
  const env = terminalEnv()

  // Create the terminal
  if (miphamPath === 'mipham') {
    // Global install — just run directly
    miphamTerminal = vscode.window.createTerminal({
      name: terminalName,
      cwd: workspaceRoot,
      env,
    })
    miphamTerminal.sendText([miphamPath, ...flags].join(' '))
  } else {
    // Local path — use bun to run it
    miphamTerminal = vscode.window.createTerminal({
      name: terminalName,
      cwd: workspaceRoot,
      env,
    })
    miphamTerminal.sendText([bunPath, miphamPath, ...flags].filter(Boolean).join(' '))
  }

  miphamTerminal.show()

  // Clean up reference on close
  const disposable = vscode.window.onDidCloseTerminal((t) => {
    if (t === miphamTerminal) {
      miphamTerminal = null
      disposable.dispose()
    }
  })

  return miphamTerminal
}

function currentWorkspaceRoot() {
  return vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || process.cwd()
}

/** A terminal we created, still alive (not exited / disposed). */
function isTerminalLive() {
  return Boolean(miphamTerminal && miphamTerminal.exitStatus === undefined)
}

/**
 * Write `content` under `.mipham/editor-context/`, then hand the model a
 * **single-line** `Read <file>` prompt.
 *
 * The line goes in as a prefill only (`sendText(prompt, false)` — no Enter):
 * the user still gets to edit it, and nothing is submitted on their behalf.
 * A terminal we just created is skipped on purpose — the CLI is still starting
 * up, but the shell is reading stdin, so the prompt would land there instead.
 * The context file is written either way; the message tells the user how to
 * pick it up once the terminal is ready.
 */
function deliverEditorContext(kind, content, promptFor) {
  const workspaceRoot = currentWorkspaceRoot()
  let written
  try {
    written = editorContext.writeEditorContext(workspaceRoot, content, { kind })
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    vscode.window.showErrorMessage(t('contextWriteFailed').replace('{0}', reason))
    return
  }

  const live = isTerminalLive()
  const terminal = openMiphamTerminal()
  if (!terminal) return
  if (!live) {
    vscode.window.showInformationMessage(t('contextPending').replace('{0}', written.relPath))
    return
  }
  terminal.show()
  terminal.sendText(promptFor(written.relPath), false)
}

/**
 * Update status bar with current provider/model info.
 */
function updateStatusBar() {
  if (!statusBarItem) {
    statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
    statusBarItem.command = 'mipham-code.focus'
    statusBarItem.tooltip = t('tooltip')
  }

  const config = vscode.workspace.getConfiguration('mipham-code')
  const provider = config.get('provider', '') || 'default'
  const model = config.get('model', '') || 'auto'
  // The provider/model were read and then thrown away — the docstring above has
  // promised "current provider/model info" since the first version. Show them.
  statusBarItem.text = `$(terminal) ${t('statusBar')} · ${provider}/${model}`
  statusBarItem.tooltip = `${t('tooltip')} — ${provider}/${model}`
  statusBarItem.show()
}

/**
 * Activation — called when VS Code starts.
 */
function activate(context) {
  // Register commands
  const startCmd = vscode.commands.registerCommand('mipham-code.start', () => {
    openMiphamTerminal()
  })

  const focusCmd = vscode.commands.registerCommand('mipham-code.focus', () => {
    if (miphamTerminal) {
      miphamTerminal.show()
    } else {
      openMiphamTerminal()
    }
  })

  const configCmd = vscode.commands.registerCommand('mipham-code.openConfig', () => {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || process.cwd()
    const configPath = vscode.Uri.file(require('path').join(workspaceRoot, '.mipham', 'config.yml'))
    vscode.window.showTextDocument(configPath).then(
      () => {},
      () => {
        // Config file doesn't exist — open user config
        const userConfig = vscode.Uri.file(
          require('path').join(process.env.HOME || '~', '.mipham', 'config.yml'),
        )
        vscode.window.showTextDocument(userConfig).then(
          () => {},
          () => vscode.window.showInformationMessage(t('noConfig')),
        )
      },
    )
  })

  const askSelectionCmd = vscode.commands.registerCommand('mipham-code.askSelection', async () => {
    const editor = vscode.window.activeTextEditor
    if (!editor) {
      vscode.window.showWarningMessage(t('noActiveEditor'))
      return
    }
    if (editor.selection.isEmpty) {
      vscode.window.showWarningMessage(t('noSelection'))
      return
    }
    const text = editor.document.getText(editor.selection)
    if (!text.trim()) {
      vscode.window.showWarningMessage(t('noSelection'))
      return
    }

    const workspaceRoot = currentWorkspaceRoot()
    const filePath = editor.document.uri.fsPath
    const startLine = editor.selection.start.line + 1
    const endLine = editor.selection.end.line + 1
    const target = editorContext.displayPath(filePath, workspaceRoot)
    const detail = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`

    const question = await vscode.window.showInputBox({
      prompt: t('askPrompt'),
      placeHolder: t('askPlaceholder'),
    })
    if (question === undefined) return // cancelled

    deliverEditorContext(
      'selection',
      editorContext.formatSelectionContext({
        filePath,
        workspaceRoot,
        languageId: editor.document.languageId,
        text,
        startLine,
        endLine,
      }),
      (relPath) =>
        editorContext.buildEditorPrompt({ contextRelPath: relPath, target, detail, question }),
    )
  })

  const fixDiagnosticsCmd = vscode.commands.registerCommand('mipham-code.fixDiagnostics', () => {
    const editor = vscode.window.activeTextEditor
    if (!editor) {
      vscode.window.showWarningMessage(t('noActiveEditor'))
      return
    }

    // DiagnosticSeverity: Error=0, Warning=1, Information=2, Hint=3 — "at most
    // Warning" is what a user means by "the squiggles".
    const diagnostics = vscode.languages
      .getDiagnostics(editor.document.uri)
      .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
    if (diagnostics.length === 0) {
      vscode.window.showInformationMessage(t('noDiagnostics'))
      return
    }

    const workspaceRoot = currentWorkspaceRoot()
    const filePath = editor.document.uri.fsPath
    const target = editorContext.displayPath(filePath, workspaceRoot)
    const rows = diagnostics.map((d) => ({
      severity: d.severity,
      line: d.range.start.line + 1,
      message: d.message,
      source: d.source,
    }))

    deliverEditorContext(
      'diagnostics',
      editorContext.formatDiagnosticsContext({ filePath, workspaceRoot, diagnostics: rows }),
      (relPath) =>
        editorContext.buildEditorPrompt({
          contextRelPath: relPath,
          target,
          detail: `${rows.length} diagnostics from VS Code`,
          question: 'Fix these diagnostics.',
        }),
    )
  })

  // Status bar
  updateStatusBar()

  // Listen for config changes
  vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('mipham-code')) {
      updateStatusBar()
    }
  })

  // Show welcome message on first activation
  const hasShown = context.globalState.get('miphamCode.welcomeShown', false)
  if (!hasShown) {
    vscode.window.showInformationMessage(t('welcome'), t('start'), t('dismiss')).then((choice) => {
      if (choice === t('start')) openMiphamTerminal()
    })
    context.globalState.update('miphamCode.welcomeShown', true)
  }

  context.subscriptions.push(
    startCmd,
    focusCmd,
    configCmd,
    askSelectionCmd,
    fixDiagnosticsCmd,
    statusBarItem,
  )
}

/**
 * Deactivation — cleanup.
 */
function deactivate() {
  if (miphamTerminal) {
    miphamTerminal.dispose()
    miphamTerminal = null
  }
  if (statusBarItem) {
    statusBarItem.dispose()
    statusBarItem = null
  }
}

module.exports = { activate, deactivate }
