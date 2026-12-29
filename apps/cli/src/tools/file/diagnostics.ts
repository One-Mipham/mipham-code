import { relative } from 'node:path'
import type { ToolDefinition } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { diagnoseFiles } from '../../lsp/manager'
import { severityLabel } from '../../lsp/protocol'

/** 一次最多检查多少个文件：多到需要分页时，调用方该缩小范围。 */
const MAX_FILES = 20
/** 每个文件最多显示多少条诊断。 */
const MAX_DIAGNOSTICS = 50

export const diagnosticsTool: ToolDefinition = {
  name: 'Diagnostics',
  description:
    'Get language-server diagnostics (type/compile errors and warnings) for files you just changed. ' +
    'Uses the LSP servers configured in .mipham/lsp.json (built-in candidates: typescript-language-server, ' +
    'pyright-langserver, rust-analyzer). Returns line:column, severity and message per diagnostic. ' +
    'If a server is not installed or does not answer, the result says "diagnostics unavailable" — ' +
    'that is not the same as "no problems", so do not treat it as a clean check. ' +
    'Setting "autoDiagnostics": true in .mipham/lsp.json runs the same check automatically after file writes.',
  category: 'file',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      file_paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Absolute paths to check (max 20). Must be inside the project workspace.',
      },
      timeout_ms: {
        type: 'number',
        description:
          'How long to wait for each server to publish diagnostics (default 8000, max 30000).',
      },
    },
    required: ['file_paths'],
  },
  async execute(params, ctx) {
    const raw = params.file_paths
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        success: false,
        content: '',
        error: 'file_paths must be a non-empty array of file paths.',
      }
    }
    if (raw.length > MAX_FILES) {
      return {
        success: false,
        content: '',
        error: `Too many files (${raw.length}). Pass at most ${MAX_FILES} paths per call.`,
      }
    }

    let paths: string[]
    try {
      paths = raw.map((p) => resolveSafe(ctx.cwd, String(p), ctx.workspaceDirs))
    } catch (err) {
      return {
        success: false,
        content: '',
        error: err instanceof Error ? err.message : String(err),
      }
    }

    const requestedTimeout = params.timeout_ms
    const timeoutMs =
      typeof requestedTimeout === 'number' && Number.isFinite(requestedTimeout)
        ? Math.min(Math.max(Math.trunc(requestedTimeout), 100), 30_000)
        : undefined

    let files
    try {
      files = await diagnoseFiles(ctx.cwd, paths, timeoutMs === undefined ? {} : { timeoutMs })
    } catch (err) {
      return {
        success: false,
        content: '',
        error: `Diagnostics failed: ${err instanceof Error ? err.message : String(err)}`,
      }
    }

    const lines: string[] = []
    let available = 0
    for (const file of files) {
      const label = relative(ctx.cwd, file.path) || file.path
      if (file.error) {
        lines.push(`${label}: diagnostics unavailable — ${file.error}`)
        continue
      }
      available++
      if (file.diagnostics.length === 0) {
        lines.push(`${label}: no diagnostics`)
        continue
      }
      lines.push(`${label}:`)
      for (const d of file.diagnostics.slice(0, MAX_DIAGNOSTICS)) {
        const at = `${d.range.start.line + 1}:${d.range.start.character + 1}`
        const source = d.source ? ` (${d.source})` : ''
        lines.push(`  ${at} ${severityLabel(d.severity)} ${d.message}${source}`)
      }
      if (file.diagnostics.length > MAX_DIAGNOSTICS) {
        lines.push(`  … ${file.diagnostics.length - MAX_DIAGNOSTICS} more not shown`)
      }
    }

    // Every file failed to produce a reading: this is a failed check, not an
    // empty one. A partial reading still returns what was found, plus the
    // unavailable lines.
    if (available === 0) {
      return { success: false, content: '', error: lines.join('\n') }
    }
    return { success: true, content: lines.join('\n') }
  },
}
