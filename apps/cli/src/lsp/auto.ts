import { relative } from 'node:path'
import { loadLspConfig, serverForFile, type LspConfig } from './config'
import { diagnoseFiles, type FileDiagnostics } from './manager'
import { severityLabel } from './protocol'

/**
 * 写文件之后的自动诊断（`autoDiagnostics: true` 时启用）。
 *
 * 与 `Diagnostics` 工具的差别在**失败姿态**：工具要把「不可用」如实报出来，
 * 自动注入只在**确实有 error/warning** 时说话 —— 否则每写一个文件就塞一条
 * 「server 不可用」，噪声会淹没正文。可诊断性与「有没有问题」的区分仍由工具
 * 承担，模型需要时可显式调用。
 *
 * 自动路径的时间预算故意比工具短：它是每轮工具调用后都要跑的，不能把回合
 * 拖住。超时/起不来一律静默放弃（advisory only）。
 */

/** 自动检查的等待上限（initialize + 每个文件等诊断）。 */
const AUTO_WAIT_MS = 4_000
/** 单轮最多检查多少个文件。 */
const MAX_AUTO_FILES = 10
const MAX_PER_FILE = 5
const MAX_TOTAL = 20

function isErrorOrWarning(file: FileDiagnostics): FileDiagnostics['diagnostics'] {
  return file.diagnostics.filter((d) => (d.severity ?? 1) <= 2)
}

/**
 * 渲染自动注入的消息；没有 error/warning 时返回 `null`（调用方据此不注入）。
 * `cwd` 用于把绝对路径缩成相对路径，输出更短。
 */
export function renderAutoDiagnostics(files: FileDiagnostics[], cwd: string): string | null {
  const blocks: string[] = []
  let total = 0
  let truncated = false

  for (const file of files) {
    if (file.error) continue
    const relevant = isErrorOrWarning(file)
    if (relevant.length === 0) continue

    const label = relative(cwd, file.path) || file.path
    const lines = [`${label}:`]
    for (const d of relevant) {
      if (total >= MAX_TOTAL) {
        truncated = true
        break
      }
      if (lines.length - 1 >= MAX_PER_FILE) {
        truncated = true
        break
      }
      const at = `${d.range.start.line + 1}:${d.range.start.character + 1}`
      const source = d.source ? ` (${d.source})` : ''
      lines.push(`  ${at} ${severityLabel(d.severity)} ${d.message}${source}`)
      total++
    }
    if (lines.length > 1) blocks.push(lines.join('\n'))
  }

  if (blocks.length === 0) return null

  return (
    '[LSP diagnostics] Automatic check of files written in this turn ' +
    '(errors and warnings only):\n\n' +
    blocks.join('\n') +
    (truncated
      ? `\n… (more diagnostics omitted; use the Diagnostics tool for the full list)`
      : '') +
    '\n\nFix errors before continuing. Run the Diagnostics tool for the complete result.'
  )
}

/**
 * 自动诊断入口：配置未开启、没有可服务的文件、或全部无诊断时返回 `null`。
 * 抛错由调用方吞掉 —— 诊断是 advisory，不能打断回合。
 */
export async function collectAutoDiagnostics(
  cwd: string,
  paths: string[],
  opts: { config?: LspConfig } = {},
): Promise<string | null> {
  const config = opts.config ?? loadLspConfig(cwd)
  if (!config.autoDiagnostics) return null

  const supported = [...new Set(paths)]
    .filter((path) => serverForFile(config, path) !== undefined)
    .slice(0, MAX_AUTO_FILES)
  if (supported.length === 0) return null

  const files = await diagnoseFiles(cwd, supported, {
    config,
    timeoutMs: AUTO_WAIT_MS,
    startupTimeoutMs: AUTO_WAIT_MS,
  })
  return renderAutoDiagnostics(files, cwd)
}
