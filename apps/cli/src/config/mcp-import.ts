/**
 * Import MCP server definitions from other CLI tools.
 *
 * Supported sources:
 * - Codex (`~/.codex/config.toml` and `<cwd>/.codex/config.toml`):
 *   `[mcp_servers.<name>]` tables with `command`, `args`, `env`, `url`,
 *   `http_headers`, `tool_timeout_sec`, `enabled`.
 * - Cursor (`~/.cursor/mcp.json` and `<cwd>/.cursor/mcp.json`): `mcpServers`.
 * - Claude Code (`<cwd>/.mcp.json`): `mcpServers`.
 * - An explicit `.toml`/`.json` path.
 *
 * The TOML reader is intentionally a small subset parser for the shape Codex
 * writes — not a general TOML implementation. Anything it cannot parse is
 * reported as a warning and skipped; a malformed entry never becomes a server.
 */

import { existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { McpServerConfig } from '../shared/types'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'

export interface McpImportResult {
  servers: McpServerConfig[]
  files: string[]
  warnings: string[]
}

export interface McpImportWriteResult {
  path: string
  added: string[]
  skipped: string[]
  servers: McpServerConfig[]
}

type TomlValue = string | boolean | number | TomlValue[] | { [key: string]: TomlValue }

/** Strip a `#` comment while respecting single/double quoted strings. */
function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '#') return line.slice(0, i)
  }
  return line
}

function parseTomlString(raw: string): string | null {
  const s = raw.trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string
    } catch {
      return s.slice(1, -1)
    }
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1)
  }
  return null
}

function splitTopLevel(input: string, sep: string): string[] {
  const out: string[] = []
  let start = 0
  let depth = 0
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') depth--
    else if (ch === sep && depth === 0) {
      out.push(input.slice(start, i).trim())
      start = i + 1
    }
  }
  out.push(input.slice(start).trim())
  return out.filter((part) => part.length > 0)
}

function findTopLevel(input: string, target: string): number {
  let depth = 0
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') depth--
    else if (ch === target && depth === 0) return i
  }
  return -1
}

function unquoteKey(raw: string): string {
  const s = raw.trim()
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return parseTomlString(s) ?? s.slice(1, -1)
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1)
  return s
}

/** Parse a TOML value on one logical line (arrays/tables may span lines when joined). */
function parseTomlValue(input: string): TomlValue | undefined {
  const s = input.trim()
  if (!s) return undefined
  if (s === 'true') return true
  if (s === 'false') return false
  if (s.startsWith('"') || s.startsWith("'")) {
    const str = parseTomlString(s)
    return str === null ? undefined : str
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return []
    const out: TomlValue[] = []
    for (const item of splitTopLevel(inner, ',')) {
      const v = parseTomlValue(item)
      if (v !== undefined) out.push(v)
    }
    return out
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim()
    const out: { [key: string]: TomlValue } = {}
    if (!inner) return out
    for (const part of splitTopLevel(inner, ',')) {
      const eq = findTopLevel(part, '=')
      if (eq === -1) continue
      const key = unquoteKey(part.slice(0, eq).trim())
      const value = parseTomlValue(part.slice(eq + 1))
      if (key && value !== undefined) out[key] = value
    }
    return out
  }
  if (/^[+-]?\d+$/.test(s)) return Number(s)
  if (/^[+-]?\d*\.\d+$/.test(s)) return Number(s)
  return undefined
}

/** Balanced bracket check outside quoted strings. */
function isBalanced(input: string): boolean {
  let depth = 0
  let quote: '"' | "'" | null = null
  let escaped = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quote = null
      continue
    }
    if (quote === "'") {
      if (ch === "'") quote = null
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    else if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') depth--
  }
  return depth <= 0 && quote === null
}

function strField(obj: Record<string, TomlValue>, key: string): string | undefined {
  const v = obj[key]
  return typeof v === 'string' && v.trim() ? v : undefined
}

function stringMap(value: TomlValue | undefined): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function codexServerFromToml(
  name: string,
  table: Record<string, TomlValue>,
): { server?: McpServerConfig; warning?: string } {
  if (table.enabled === false) return {}
  const command = strField(table, 'command')
  const url = strField(table, 'url')
  if (!command && !url) {
    return { warning: `server "${name}": neither command nor url — skipped` }
  }
  if (command && url) {
    return { warning: `server "${name}": both command and url set — skipped` }
  }
  const rawArgs = table.args
  const args = Array.isArray(rawArgs)
    ? rawArgs.filter((v): v is string => typeof v === 'string')
    : command
      ? []
      : undefined
  const env = stringMap(table.env)
  const headers = stringMap(table.http_headers)
  const server: McpServerConfig = {
    name,
    ...(command ? { command } : {}),
    ...(args ? { args } : {}),
    ...(url ? { url } : {}),
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
  }
  if (typeof table.tool_timeout_sec === 'number' && table.tool_timeout_sec > 0) {
    server.request_timeout_ms = Math.round(table.tool_timeout_sec * 1000)
  }
  return { server }
}

/** Parse the `[mcp_servers.<name>]` subset Codex writes. */
export function parseCodexMcpToml(text: string): {
  servers: McpServerConfig[]
  warnings: string[]
} {
  const tables = new Map<string, Record<string, TomlValue>>()
  const warnings: string[] = []
  let current: Record<string, TomlValue> | null = null
  let currentName: string | null = null
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)

  for (let index = 0; index < lines.length; index++) {
    const raw = stripTomlComment(lines[index]!).trim()
    if (!raw) continue
    if (raw.startsWith('[')) {
      const match = raw.match(/^\[(?!\[)\s*mcp_servers\s*\.\s*(.+?)\s*\]$/)
      if (match) {
        currentName = unquoteKey(match[1]!)
        current = tables.get(currentName) ?? null
        if (!current) {
          current = {}
          tables.set(currentName, current)
        }
      } else {
        current = null
        currentName = null
      }
      continue
    }
    if (!current || !currentName) continue
    const eq = findTopLevel(raw, '=')
    if (eq === -1) {
      warnings.push(`unrecognized line in [mcp_servers.${currentName}]: ${raw.slice(0, 80)}`)
      continue
    }
    const key = unquoteKey(raw.slice(0, eq))
    let valueText = raw.slice(eq + 1).trim()
    // Multi-line arrays / inline tables: join following lines until balanced.
    let guard = 0
    while (!isBalanced(valueText) && index + 1 < lines.length && guard < 200) {
      index++
      guard++
      valueText += ' ' + stripTomlComment(lines[index]!).trim()
    }
    const value = parseTomlValue(valueText)
    if (value === undefined) {
      warnings.push(`could not parse ${key} in [mcp_servers.${currentName}]`)
      continue
    }
    current[key] = value
  }

  const servers: McpServerConfig[] = []
  for (const [name, table] of tables) {
    const parsed = codexServerFromToml(name, table)
    if (parsed.warning) warnings.push(parsed.warning)
    if (parsed.server) servers.push(parsed.server)
  }
  return { servers, warnings }
}

/** Parse Claude Code / Cursor style JSON: `{ mcpServers: { ... } }` or `{ servers: { ... } }`. */
export function parseMcpJsonServers(text: string): {
  servers: McpServerConfig[]
  warnings: string[]
} {
  const warnings: string[] = []
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (err) {
    return {
      servers: [],
      warnings: [`invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { servers: [], warnings: ['top-level JSON value must be an object'] }
  }
  const root = parsed as { mcpServers?: unknown; servers?: unknown }
  const container =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? root.mcpServers
      : root.servers && typeof root.servers === 'object' && !Array.isArray(root.servers)
        ? root.servers
        : null
  if (!container) return { servers: [], warnings: ['no "mcpServers" (or "servers") object found'] }
  const servers: McpServerConfig[] = []
  for (const [name, cfg] of Object.entries(container as Record<string, unknown>)) {
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
      warnings.push(`server "${name}": entry is not an object — skipped`)
      continue
    }
    const entry = cfg as Partial<McpServerConfig>
    if (entry.command && entry.url) {
      warnings.push(`server "${name}": both command and url set — skipped`)
      continue
    }
    if (!entry.command && !entry.url) {
      warnings.push(`server "${name}": neither command nor url — skipped`)
      continue
    }
    const args = Array.isArray(entry.args)
      ? entry.args.filter((v): v is string => typeof v === 'string')
      : entry.command
        ? []
        : undefined
    servers.push({
      ...entry,
      name,
      ...(args ? { args } : {}),
    })
  }
  return { servers, warnings }
}

function readText(path: string): string | null {
  try {
    return readRegularFileSync(path)
  } catch {
    return null
  }
}

function addWithDedupe(
  target: McpServerConfig[],
  incoming: McpServerConfig[],
  warnings: string[],
): void {
  for (const server of incoming) {
    if (!server.name) continue
    if (target.some((s) => s.name === server.name)) {
      warnings.push(`server "${server.name}": duplicate name — kept first`)
      continue
    }
    target.push(server)
  }
}

/** Locate and parse servers from a named source or an explicit file path. */
export function loadMcpServersFromSource(
  source: string,
  cwd: string = process.cwd(),
  home: string = homedir(),
): McpImportResult {
  const servers: McpServerConfig[] = []
  const files: string[] = []
  const warnings: string[] = []

  const importFile = (path: string) => {
    if (!existsSync(path)) return
    const raw = readText(path)
    if (raw === null) {
      warnings.push(`${path}: unreadable — skipped`)
      return
    }
    files.push(path)
    const lower = path.toLowerCase()
    if (lower.endsWith('.toml')) {
      const parsed = parseCodexMcpToml(raw)
      warnings.push(...parsed.warnings.map((w) => `${path}: ${w}`))
      addWithDedupe(servers, parsed.servers, warnings)
    } else {
      const parsed = parseMcpJsonServers(raw)
      warnings.push(...parsed.warnings.map((w) => `${path}: ${w}`))
      addWithDedupe(servers, parsed.servers, warnings)
    }
  }

  const key = source.toLowerCase()
  if (key === 'codex') {
    importFile(join(home, '.codex', 'config.toml'))
    importFile(join(cwd, '.codex', 'config.toml'))
  } else if (key === 'cursor') {
    importFile(join(home, '.cursor', 'mcp.json'))
    importFile(join(cwd, '.cursor', 'mcp.json'))
  } else if (key === 'claude') {
    importFile(join(home, '.mcp.json'))
    importFile(join(cwd, '.mcp.json'))
  } else {
    // Explicit path: resolve relative to cwd; support ~ expansion.
    const expanded = source.startsWith('~/') ? join(home, source.slice(2)) : source
    const path = expanded.startsWith('/') ? expanded : join(cwd, expanded)
    if (!existsSync(path)) {
      warnings.push(`source file not found: ${path}`)
    } else {
      importFile(path)
    }
  }

  if (files.length === 0 && warnings.length === 0) {
    warnings.push(`no MCP configuration found for source "${source}"`)
  }

  return {
    servers: servers.map((s) => ({ ...s, source: 'user' as const })),
    files,
    warnings,
  }
}

/**
 * Merge imported servers into `~/.mipham/mcp.json` (creating it if needed).
 * Existing entries win by name; nothing is overwritten or removed.
 */
export function mergeMcpServersIntoUserConfig(
  servers: readonly McpServerConfig[],
  targetPath: string,
): McpImportWriteResult {
  let existing: Record<string, Record<string, unknown>> = {}
  const raw = existsSync(targetPath) ? readText(targetPath) : null
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as { mcpServers?: unknown }
      if (
        parsed?.mcpServers &&
        typeof parsed.mcpServers === 'object' &&
        !Array.isArray(parsed.mcpServers)
      ) {
        existing = parsed.mcpServers as Record<string, Record<string, unknown>>
      }
    } catch {
      // Corrupt existing file: do not overwrite it with a freshly built one.
      return {
        path: targetPath,
        added: [],
        skipped: servers.map((s) => s.name),
        servers: [],
      }
    }
  }

  const added: string[] = []
  const skipped: string[] = []
  const merged: Record<string, Record<string, unknown>> = { ...existing }
  for (const server of servers) {
    if (Object.prototype.hasOwnProperty.call(merged, server.name)) {
      skipped.push(server.name)
      continue
    }
    const { name, source: _source, ...rest } = server
    void name
    merged[server.name] = rest as Record<string, unknown>
    added.push(server.name)
  }

  if (added.length > 0 || !existsSync(targetPath)) {
    mkdirSync(dirname(targetPath), { recursive: true })
    atomicWriteFileSync(targetPath, JSON.stringify({ mcpServers: merged }, null, 2) + '\n', {
      mode: 0o600,
    })
  }
  return {
    path: targetPath,
    added,
    skipped,
    servers: servers.filter((s) => added.includes(s.name)),
  }
}

/** Remove one server from `~/.mipham/mcp.json`. Returns whether it was present. */
export function removeMcpServerFromUserConfig(
  name: string,
  targetPath: string,
): { path: string; removed: boolean; remaining: number; error?: string } {
  if (!existsSync(targetPath)) return { path: targetPath, removed: false, remaining: 0 }
  const raw = readText(targetPath)
  if (raw === null) return { path: targetPath, removed: false, remaining: 0 }
  let parsed: { mcpServers?: unknown }
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as { mcpServers?: unknown }
  } catch (err) {
    return {
      path: targetPath,
      removed: false,
      remaining: 0,
      error: `could not parse ${targetPath}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  const servers =
    parsed?.mcpServers && typeof parsed.mcpServers === 'object' && !Array.isArray(parsed.mcpServers)
      ? { ...(parsed.mcpServers as Record<string, unknown>) }
      : {}
  if (!Object.prototype.hasOwnProperty.call(servers, name)) {
    return { path: targetPath, removed: false, remaining: Object.keys(servers).length }
  }
  delete servers[name]
  mkdirSync(dirname(targetPath), { recursive: true })
  atomicWriteFileSync(targetPath, JSON.stringify({ mcpServers: servers }, null, 2) + '\n', {
    mode: 0o600,
  })
  return { path: targetPath, removed: true, remaining: Object.keys(servers).length }
}
