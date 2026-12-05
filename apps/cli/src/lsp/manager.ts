import { readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'
import { LspClient } from './client'
import { loadLspConfig, serverForFile, type LspConfig, type LspServerConfig } from './config'
import type { LspDiagnostic } from './protocol'

/**
 * 按文件取 LSP 诊断：一个 server 进程服务一批文件，取完即关。
 *
 * 每个文件的结果是三态：有诊断数组（可能为空 = 确实没问题）、`error`
 * （server 起不来 / 读不到 / 没回话）。「没回话」走 `error` —— 不是空数组，
 * 因为「未测得」与「没问题」不是同一件事。
 */

export interface FileDiagnostics {
  path: string
  diagnostics: LspDiagnostic[]
  error?: string
}

export interface DiagnoseOptions {
  timeoutMs?: number
  /** How long the initialize handshake may take (default 5s). */
  startupTimeoutMs?: number
  config?: LspConfig
}

/** 单文件读取上限：诊断是给人看的，读一个巨大的生成文件没有意义。 */
const MAX_DIAGNOSE_FILE_BYTES = 4_000_000

export async function diagnoseFiles(
  cwd: string,
  filePaths: string[],
  opts: DiagnoseOptions = {},
): Promise<FileDiagnostics[]> {
  const config = opts.config ?? loadLspConfig(cwd)
  const timeoutMs = opts.timeoutMs ?? 8_000
  const paths = [...new Set(filePaths)]

  const results = new Map<string, FileDiagnostics>()
  const groups = new Map<string, { server: LspServerConfig; files: string[] }>()

  for (const path of paths) {
    const server = serverForFile(config, path)
    if (!server) {
      const ext = extname(path) || path
      results.set(path, {
        path,
        diagnostics: [],
        error: `no LSP server configured for "${ext}"`,
      })
      continue
    }
    const group = groups.get(server.id) ?? { server, files: [] }
    group.files.push(path)
    groups.set(server.id, group)
  }

  for (const { server, files } of groups.values()) {
    let client: LspClient
    try {
      client = await LspClient.start(server, {
        cwd,
        ...(opts.startupTimeoutMs === undefined ? {} : { timeoutMs: opts.startupTimeoutMs }),
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      for (const path of files) results.set(path, { path, diagnostics: [], error: reason })
      continue
    }

    try {
      const opened: string[] = []
      for (const path of files) {
        try {
          if (statSync(path).size > MAX_DIAGNOSE_FILE_BYTES) {
            results.set(path, {
              path,
              diagnostics: [],
              error: `file is larger than ${MAX_DIAGNOSE_FILE_BYTES / 1_000_000} MB`,
            })
            continue
          }
          client.openDocument(path, readFileSync(path, 'utf8'))
          opened.push(path)
        } catch (err) {
          results.set(path, {
            path,
            diagnostics: [],
            error: `cannot read file: ${err instanceof Error ? err.message : String(err)}`,
          })
        }
      }

      await Promise.all(
        opened.map(async (path) => {
          const diagnostics = await client.waitForDiagnostics(path, timeoutMs)
          results.set(
            path,
            diagnostics === null
              ? {
                  path,
                  diagnostics: [],
                  error: `LSP server "${server.id}" did not report diagnostics within ${timeoutMs}ms`,
                }
              : { path, diagnostics },
          )
        }),
      )
    } finally {
      await client.shutdown()
    }
  }

  // Preserve the caller's order (and duplicate-free) in the report.
  return paths.map(
    (path) =>
      results.get(path) ?? { path, diagnostics: [], error: 'diagnostics were not collected' },
  )
}
