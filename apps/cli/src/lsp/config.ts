import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'

/**
 * LSP 配置：哪些扩展名交给哪个语言服务器。
 *
 * 三层合并（低 → 高）：内置默认 → 用户 `~/.mipham/lsp.json` → 项目
 * `<cwd>/.mipham/lsp.json`，按 `id` 整项替换。内置项是**候选**而不是安装：
 * 对应的二进制不存在时，工具会明确报「server 起不来」，不会静默假装检查过。
 *
 * `autoDiagnostics` 默认 **false**：在用户没要求时，不应每次写文件都拉起一个
 * 语言服务器进程。要自动诊断就显式打开。
 */

export interface LspServerConfig {
  id: string
  command: string
  args?: string[]
  /** File extensions this server handles, including the dot (`.ts`). */
  extensions: string[]
}

export interface LspConfig {
  servers: LspServerConfig[]
  autoDiagnostics: boolean
}

export const DEFAULT_LSP_SERVERS: readonly LspServerConfig[] = [
  {
    id: 'typescript',
    command: 'typescript-language-server',
    args: ['--stdio'],
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
  },
  { id: 'python', command: 'pyright-langserver', args: ['--stdio'], extensions: ['.py'] },
  { id: 'rust', command: 'rust-analyzer', args: [], extensions: ['.rs'] },
]

const LANGUAGE_IDS: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.rs': 'rust',
}

export function languageIdFor(extension: string): string {
  return LANGUAGE_IDS[extension.toLowerCase()] ?? extension.replace(/^\./, '')
}

function configPath(dir: string): string {
  return join(dir, '.mipham', 'lsp.json')
}

function readLayer(path: string): Partial<LspConfig> | undefined {
  if (!existsSync(path)) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'))
  } catch (err) {
    throw new Error(
      `Invalid LSP config at ${path}: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`Invalid LSP config at ${path}: expected a JSON object`)
  }

  const layer = raw as { servers?: unknown; autoDiagnostics?: unknown }
  const out: Partial<LspConfig> = {}

  if (layer.servers !== undefined) {
    if (!Array.isArray(layer.servers)) {
      throw new Error(`Invalid LSP config at ${path}: "servers" must be an array`)
    }
    out.servers = layer.servers.map((entry, i) => parseServer(entry, path, i))
  }
  if (layer.autoDiagnostics !== undefined) {
    if (typeof layer.autoDiagnostics !== 'boolean') {
      throw new Error(`Invalid LSP config at ${path}: "autoDiagnostics" must be a boolean`)
    }
    out.autoDiagnostics = layer.autoDiagnostics
  }
  return out
}

function parseServer(entry: unknown, path: string, index: number): LspServerConfig {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid LSP config at ${path}: servers[${index}] must be an object`)
  }
  const server = entry as Partial<LspServerConfig>
  if (typeof server.id !== 'string' || server.id.length === 0) {
    throw new Error(
      `Invalid LSP config at ${path}: servers[${index}].id must be a non-empty string`,
    )
  }
  if (typeof server.command !== 'string' || server.command.length === 0) {
    throw new Error(`Invalid LSP config at ${path}: servers[${index}].command must be non-empty`)
  }
  if (
    !Array.isArray(server.extensions) ||
    server.extensions.length === 0 ||
    server.extensions.some((e) => typeof e !== 'string' || !e.startsWith('.'))
  ) {
    throw new Error(
      `Invalid LSP config at ${path}: servers[${index}].extensions must be a non-empty array of ".ext"`,
    )
  }
  if (
    server.args !== undefined &&
    (!Array.isArray(server.args) || server.args.some((a) => typeof a !== 'string'))
  ) {
    throw new Error(`Invalid LSP config at ${path}: servers[${index}].args must be a string array`)
  }
  return {
    id: server.id,
    command: server.command,
    ...(server.args ? { args: server.args } : {}),
    extensions: server.extensions,
  }
}

/** 读取并合并三层配置。非法 JSON / 形状 → 抛错（由工具报告给模型）。 */
export function loadLspConfig(cwd: string): LspConfig {
  const byId = new Map<string, LspServerConfig>()
  for (const server of DEFAULT_LSP_SERVERS) byId.set(server.id, server)

  let autoDiagnostics = false
  for (const dir of [homedir(), cwd]) {
    const layer = readLayer(configPath(dir))
    if (!layer) continue
    if (layer.servers) {
      for (const server of layer.servers) byId.set(server.id, server)
    }
    // 后读的层覆盖先读的层；没写的沿用上一层（用户 / 默认）。
    if (layer.autoDiagnostics !== undefined) autoDiagnostics = layer.autoDiagnostics
  }

  return { servers: [...byId.values()], autoDiagnostics }
}

export function serverForFile(config: LspConfig, filePath: string): LspServerConfig | undefined {
  const ext = extname(filePath).toLowerCase()
  // Later layers win: an overridden built-in keeps its position, while a new
  // project server is appended — so the **last** match is the most specific
  // configuration. Picking the first would make a project's `.ts` server
  // unreachable behind the built-in default.
  for (let i = config.servers.length - 1; i >= 0; i--) {
    const server = config.servers[i]!
    if (server.extensions.includes(ext)) return server
  }
  return undefined
}
