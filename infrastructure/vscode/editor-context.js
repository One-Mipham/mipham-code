/**
 * Editor context shared with the CLI.
 *
 * The extension cannot type a multi-line selection into the running Ink app:
 * Terminal.sendText writes raw characters, and a newline is an Enter — a
 * 20-line selection would submit twenty times. So the selection (or the
 * editor's diagnostics) is written to a file **inside the workspace** and the
 * terminal gets one line pointing at it. The model reads it with its own Read
 * tool; the file lives under `.mipham/editor-context/`, which ignores itself
 * so it never shows up in the user's repository status.
 */

'use strict'

const fs = require('fs')
const path = require('path')

const CONTEXT_DIR = ['.mipham', 'editor-context']

function toPosix(value) {
  return String(value).replace(/\\/g, '/')
}

/**
 * Workspace-relative display path, always with forward slashes.
 *
 * Both spellings are normalized to `/` before `path.posix.relative`, so this
 * answers the same on a Windows editor and on a POSIX one — the extension host
 * is one platform, the workspace path the other is not.
 */
function displayPath(filePath, workspaceRoot) {
  if (!workspaceRoot) return toPosix(filePath)
  const rel = path.posix.relative(toPosix(workspaceRoot), toPosix(filePath))
  if (!rel || rel === '.' || rel.startsWith('..') || path.posix.isAbsolute(rel)) {
    return toPosix(filePath)
  }
  return rel
}

/** A markdown fence longer than any backtick run in `text`. */
function fenceFor(text) {
  const runs = String(text).match(/`+/g) || []
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0)
  return '`'.repeat(Math.max(3, longest + 1))
}

function formatSelectionContext({ filePath, workspaceRoot, languageId, text, startLine, endLine }) {
  const display = displayPath(filePath, workspaceRoot)
  const where = startLine === endLine ? `line ${startLine}` : `lines ${startLine}-${endLine}`
  const fence = fenceFor(text)
  const language = languageId && languageId !== 'plaintext' ? languageId : ''
  return `# Editor context: ${display} (${where})

${fence}${language}
${text}
${fence}
`
}

const SEVERITY_NAMES = ['ERROR', 'WARNING', 'INFORMATION', 'HINT']

function formatDiagnosticsContext({ filePath, workspaceRoot, diagnostics }) {
  const display = displayPath(filePath, workspaceRoot)
  const rows = diagnostics.map((d) => {
    const severity = SEVERITY_NAMES[d.severity] || 'UNKNOWN'
    const source = d.source ? ` (${d.source})` : ''
    return `- ${severity} line ${d.line}: ${d.message}${source}`
  })
  return `# Diagnostics: ${display}

${rows.join('\n')}
`
}

function writeEditorContext(workspaceRoot, content, opts = {}) {
  const kind = String(opts.kind || 'context').replace(/[^a-z0-9-]/gi, '-') || 'context'
  const now = opts.now === undefined ? Date.now() : opts.now
  const dir = path.join(workspaceRoot, ...CONTEXT_DIR)
  fs.mkdirSync(dir, { recursive: true })

  // Keep the directory out of the user's diff. `*` also ignores this file
  // itself, which is the point — it is tooling scratch, not project content.
  const ignore = path.join(dir, '.gitignore')
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n')

  const absPath = path.join(dir, `${kind}-${now}.md`)
  fs.writeFileSync(absPath, content)
  return { absPath, relPath: toPosix(path.relative(workspaceRoot, absPath)) }
}

/**
 * One line, because a newline in `sendText` is an Enter. The question is
 * flattened; the code itself travels in the file.
 */
function buildEditorPrompt({ contextRelPath, target, detail, question }) {
  const q = String(question || '')
    .replace(/\s+/g, ' ')
    .trim()
  return `Read ${contextRelPath} (editor context for ${target}, ${detail}). ${q || 'Explain this code.'}`
}

module.exports = {
  displayPath,
  fenceFor,
  formatSelectionContext,
  formatDiagnosticsContext,
  writeEditorContext,
  buildEditorPrompt,
}
