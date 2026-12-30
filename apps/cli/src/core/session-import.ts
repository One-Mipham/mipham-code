/**
 * Import conversation history from other coding CLIs.
 *
 * Supports Claude Code (`~/.claude/projects/**\/*.jsonl`), Codex
 * (`~/.codex/sessions/**\/*.jsonl`), DeepSeek Harness / generic JSONL, and an
 * explicit file or directory path. Imported sessions are written through the
 * normal SessionLog / SessionStore path so they can be resumed, searched, and
 * archived like native sessions.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { ContentBlock, Message } from '../shared/types'
import {
  deriveMessages,
  isValidMessage,
  messageToEvents,
  sanitizeSessionName,
  SessionLog,
  type SessionEvent,
} from './session-log'
import { SessionStore } from './session-store'

export type SessionImportSource = 'claude' | 'codex' | 'dsh' | 'path'
export type DetectedSessionFormat = 'claude' | 'codex' | 'dsh' | 'mipham' | 'generic'

export interface ParsedImportSession {
  name?: string
  messages: Message[]
  provider?: string
  model?: string
  cwd?: string
  /** Permission mode recorded by the source session, when it names one. */
  permissionMode?: string
  warnings: string[]
}

export interface ImportSessionOutcome {
  ok: boolean
  sourcePath: string
  name?: string
  messageCount?: number
  provider?: string
  model?: string
  cwd?: string
  permissionMode?: string
  warnings: string[]
  error?: string
}

const IMPORTABLE_PERMISSION_MODES = new Set([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'bypassPermissions',
])

/** Normalize a permission mode from another tool; unknown values are not guessed. */
export function normalizeImportedPermissionMode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === 'bypass') return 'bypassPermissions'
  return IMPORTABLE_PERMISSION_MODES.has(trimmed) ? trimmed : undefined
}

export interface ImportSourceOutcome {
  source: SessionImportSource
  searched: string[]
  filesScanned: number
  outcomes: ImportSessionOutcome[]
  warnings: string[]
}

const MAX_IMPORT_FILES = 200
const MIPHAM_EVENT_TYPES = new Set([
  'session/start',
  'user/message',
  'assistant/message',
  'tool/call',
  'tool/intent',
  'tool/reconcile',
  'tool/outcome',
  'tool/result',
  'assistant/chunk',
  'context/inject',
  'compaction/summary',
  'compaction/rewrite',
  'rewind',
  'checker/decision',
  'usage/snapshot',
  'trajectory/snapshot',
])

function safeParseJson(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string') return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function flattenClaudeContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content === undefined ? '' : JSON.stringify(content)
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: unknown; text?: unknown; content?: unknown }
    if (typeof b.text === 'string') parts.push(b.text)
    else if (typeof b.content === 'string') parts.push(b.content)
    else if (Array.isArray(b.content)) parts.push(flattenClaudeContent(b.content))
  }
  return parts.join('\n')
}

function convertClaudeBlocks(content: unknown, role: 'user' | 'assistant'): unknown {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return undefined
  const blocks: ContentBlock[] = []
  for (const raw of content) {
    if (!raw || typeof raw !== 'object') continue
    const b = raw as Record<string, unknown>
    if (b.type === 'text' && typeof b.text === 'string') {
      if (b.text.length > 0) blocks.push({ type: 'text', text: b.text })
    } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
      blocks.push({ type: 'thinking', thinking: b.thinking })
    } else if (b.type === 'tool_use' && typeof b.name === 'string') {
      blocks.push({
        type: 'tool_use',
        id: typeof b.id === 'string' ? b.id : `import_${blocks.length}`,
        name: b.name,
        input:
          b.input && typeof b.input === 'object' && !Array.isArray(b.input)
            ? (b.input as Record<string, unknown>)
            : {},
      })
    } else if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
      blocks.push({
        type: 'tool_result',
        tool_use_id: b.tool_use_id,
        content: flattenClaudeContent(b.content),
        ...(b.is_error === true ? { is_error: true as const } : {}),
      })
    }
  }
  if (blocks.length === 0) return undefined
  if (role === 'user' && blocks.every((b) => b.type === 'text')) {
    return (blocks as Array<{ type: 'text'; text: string }>).map((b) => b.text).join('\n\n')
  }
  if (role === 'assistant' && blocks.every((b) => b.type === 'text')) {
    return (blocks as Array<{ type: 'text'; text: string }>).map((b) => b.text).join('\n\n')
  }
  return blocks
}

function parseClaudeSession(lines: unknown[]): ParsedImportSession {
  const messages: Message[] = []
  const warnings: string[] = []
  let cwd: string | undefined
  let model: string | undefined
  let provider: string | undefined
  let permissionMode: string | undefined
  let summary: string | undefined
  let firstUserText: string | undefined

  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as {
      type?: unknown
      isMeta?: unknown
      cwd?: unknown
      summary?: unknown
      permissionMode?: unknown
      message?: { role?: unknown; content?: unknown; model?: unknown }
    }
    if (typeof entry.cwd === 'string' && entry.cwd) cwd = entry.cwd
    if (permissionMode === undefined) {
      permissionMode = normalizeImportedPermissionMode(entry.permissionMode)
    }
    if (typeof entry.message?.model === 'string' && entry.message.model) {
      model = entry.message.model
      provider = 'anthropic'
    }
    if (entry.type === 'summary' && typeof entry.summary === 'string' && entry.summary.trim()) {
      summary = entry.summary.trim()
      continue
    }
    if (entry.type === 'user' && entry.isMeta === true) continue
    const role =
      entry.type === 'user' || entry.type === 'assistant'
        ? entry.type
        : entry.message?.role === 'user' || entry.message?.role === 'assistant'
          ? entry.message.role
          : undefined
    if (!role) continue
    const content = convertClaudeBlocks(entry.message?.content, role)
    if (content === undefined) continue
    if (role === 'user' && typeof content === 'string' && !firstUserText && content.trim()) {
      firstUserText = content.trim()
    }
    const msg: Message = { role, content: content as Message['content'] }
    if (isValidMessage(msg)) messages.push(msg)
    else warnings.push('skipped a malformed message')
  }

  return {
    name: summary || firstUserText,
    messages,
    provider,
    model,
    cwd,
    permissionMode,
    warnings,
  }
}

function parseCodexSession(lines: unknown[]): ParsedImportSession {
  const messages: Message[] = []
  const fallback: Message[] = []
  const warnings: string[] = []
  let cwd: string | undefined
  let model: string | undefined
  let provider: string | undefined
  let sessionId: string | undefined

  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as { type?: unknown; payload?: Record<string, unknown> }
    const payload = entry.payload
    if (!payload || typeof payload !== 'object') continue
    if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd
    if (typeof payload.model === 'string' && payload.model) model = payload.model
    if (typeof payload.model_provider === 'string' && payload.model_provider) {
      provider = payload.model_provider
    }
    if (entry.type === 'session_meta') {
      if (typeof payload.id === 'string') sessionId = payload.id
      continue
    }
    if (entry.type === 'turn_context') continue
    if (entry.type === 'response_item') {
      if (payload.type === 'message' && (payload.role === 'user' || payload.role === 'assistant')) {
        const text = flattenClaudeContent(payload.content)
        if (text.trim()) messages.push({ role: payload.role, content: text })
      } else if (payload.type === 'function_call' && typeof payload.name === 'string') {
        messages.push({
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id:
                typeof payload.call_id === 'string' && payload.call_id
                  ? payload.call_id
                  : `codex_${messages.length}`,
              name: payload.name,
              input: safeParseJson(payload.arguments),
            },
          ],
          reasoning_content: '',
        })
      } else if (payload.type === 'function_call_output') {
        const output =
          typeof payload.output === 'string' ? payload.output : flattenClaudeContent(payload.output)
        messages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id:
                typeof payload.call_id === 'string' && payload.call_id
                  ? payload.call_id
                  : `codex_${messages.length}`,
              content: output,
              ...(payload.is_error === true ? { is_error: true as const } : {}),
            },
          ],
        })
      }
    } else if (entry.type === 'event_msg') {
      if (payload.type === 'user_message' && typeof payload.message === 'string') {
        fallback.push({ role: 'user', content: payload.message })
      } else if (payload.type === 'agent_message' && typeof payload.message === 'string') {
        fallback.push({ role: 'assistant', content: payload.message })
      }
    }
  }

  const chosen = messages.length > 0 ? messages : fallback
  const firstUser = chosen.find((m) => m.role === 'user' && typeof m.content === 'string')
  const title =
    typeof firstUser?.content === 'string' ? firstUser.content.trim().slice(0, 80) : undefined
  if (chosen.length === 0) warnings.push('no user/assistant messages found in Codex session')
  return {
    name: sessionId || title,
    messages: chosen,
    provider,
    model,
    cwd,
    warnings,
  }
}

function parseEventLog(lines: unknown[]): ParsedImportSession | null {
  if (
    !lines.some(
      (line) =>
        line &&
        typeof line === 'object' &&
        MIPHAM_EVENT_TYPES.has(String((line as { type?: unknown }).type)),
    )
  ) {
    return null
  }
  const events = lines as SessionEvent[]
  const start = events.find((e) => e.type === 'session/start') as
    | {
        provider?: string
        model?: string
        cwd?: string
        sessionId?: string
        permissionMode?: string
      }
    | undefined
  const messages = deriveMessages(events).filter(isValidMessage)
  return {
    name: start?.sessionId,
    messages,
    provider: start?.provider,
    model: start?.model,
    cwd: start?.cwd,
    permissionMode: normalizeImportedPermissionMode(start?.permissionMode),
    warnings: [],
  }
}

function parseGenericSession(lines: unknown[]): ParsedImportSession {
  const messages: Message[] = []
  const warnings: string[] = []
  let name: string | undefined
  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as {
      role?: unknown
      content?: unknown
      name?: unknown
      message?: { role?: unknown; content?: unknown }
    }
    if (typeof entry.name === 'string' && entry.name) name = entry.name
    const candidate: { role: 'user' | 'assistant'; content: unknown } | null =
      (entry.role === 'user' || entry.role === 'assistant') && entry.content !== undefined
        ? { role: entry.role, content: entry.content }
        : entry.message &&
            (entry.message.role === 'user' || entry.message.role === 'assistant') &&
            entry.message.content !== undefined
          ? { role: entry.message.role, content: entry.message.content }
          : null
    if (!candidate) {
      warnings.push('skipped an entry without a user/assistant message')
      continue
    }
    const content =
      typeof candidate.content === 'string'
        ? candidate.content
        : convertClaudeBlocks(candidate.content, candidate.role)
    if (content === undefined) continue
    const msg: Message = { role: candidate.role, content: content as Message['content'] }
    if (isValidMessage(msg)) messages.push(msg)
    else warnings.push('skipped a malformed message')
  }
  return { name, messages, warnings }
}

export function parseSessionImport(
  raw: string,
  formatHint?: DetectedSessionFormat,
): ParsedImportSession & { format: DetectedSessionFormat } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { format: formatHint ?? 'generic', messages: [], warnings: ['file is empty'] }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(trimmed)
  } catch {
    parsedJson = undefined
  }
  let lines: unknown[]
  if (parsedJson !== undefined) {
    if (Array.isArray(parsedJson)) lines = parsedJson
    else if (parsedJson && typeof parsedJson === 'object') {
      const obj = parsedJson as { messages?: unknown; events?: unknown }
      if (Array.isArray(obj.messages)) lines = obj.messages
      else if (Array.isArray(obj.events)) lines = obj.events
      else lines = [parsedJson]
    } else lines = []
  } else {
    lines = []
    for (const line of trimmed.split('\n')) {
      if (!line.trim()) continue
      try {
        lines.push(JSON.parse(line))
      } catch {
        // Skip a damaged line; import still proceeds on the rest.
      }
    }
  }

  let format = formatHint
  if (!format) {
    const has = (type: string) =>
      lines.some((l) => l && typeof l === 'object' && (l as { type?: unknown }).type === type)
    if (
      lines.some(
        (l) =>
          l &&
          typeof l === 'object' &&
          MIPHAM_EVENT_TYPES.has(String((l as { type?: unknown }).type)),
      )
    ) {
      format = 'mipham'
    } else if (
      has('session_meta') ||
      lines.some(
        (l) => l && typeof l === 'object' && (l as { type?: unknown }).type === 'response_item',
      )
    ) {
      format = 'codex'
    } else if (
      lines.some(
        (l) =>
          l &&
          typeof l === 'object' &&
          ((l as { type?: unknown }).type === 'user' ||
            (l as { type?: unknown }).type === 'assistant') &&
          'message' in (l as object),
      )
    ) {
      format = 'claude'
    } else {
      format = 'generic'
    }
  }

  if (format === 'mipham' || format === 'dsh') {
    const eventParsed = parseEventLog(lines)
    if (eventParsed) return { ...eventParsed, format: format === 'dsh' ? 'dsh' : 'mipham' }
  }
  if (format === 'claude') return { ...parseClaudeSession(lines), format: 'claude' }
  if (format === 'codex') return { ...parseCodexSession(lines), format: 'codex' }
  return { ...parseGenericSession(lines), format: 'generic' }
}

function collectFiles(root: string, extensions: Set<string>, maxDepth = 4): string[] {
  const out: string[] = []
  const walk = (dir: string, depth: number) => {
    if (out.length >= MAX_IMPORT_FILES || depth > maxDepth) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (out.length >= MAX_IMPORT_FILES) return
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, depth + 1)
      else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) out.push(full)
    }
  }
  try {
    const st = statSync(root)
    if (st.isFile()) return [root]
    if (st.isDirectory()) walk(root, 0)
  } catch {
    // missing root
  }
  return out
}

export function findSessionImportFiles(
  source: SessionImportSource,
  explicitPath?: string,
  cwd: string = process.cwd(),
): { files: string[]; searched: string[] } {
  const searched: string[] = []
  const exts = new Set(['.jsonl', '.json'])
  const resolveTarget = (value: string) => resolve(cwd, value.replace(/^~(?=$|\/)/, homedir()))
  if (source === 'path') {
    if (!explicitPath) return { files: [], searched }
    const target = resolveTarget(explicitPath)
    searched.push(target)
    if (!existsSync(target)) return { files: [], searched }
    const st = statSync(target)
    if (st.isFile()) return { files: [target], searched }
    return { files: collectFiles(target, exts), searched }
  }
  if (explicitPath) {
    const target = resolveTarget(explicitPath)
    searched.push(target)
    if (!existsSync(target)) return { files: [], searched }
    const st = statSync(target)
    if (st.isFile()) return { files: [target], searched }
    return { files: collectFiles(target, exts), searched }
  }
  const home = homedir()
  const roots =
    source === 'claude'
      ? [join(home, '.claude', 'projects')]
      : source === 'codex'
        ? [join(home, '.codex', 'sessions'), join(home, '.codex', 'archived_sessions')]
        : [
            join(home, '.dsh', 'sessions'),
            join(home, '.deepseek-harness', 'sessions'),
            join(home, '.config', 'dsh', 'sessions'),
          ]
  const files: string[] = []
  for (const root of roots) {
    searched.push(root)
    files.push(...collectFiles(root, exts))
  }
  return { files: [...new Set(files)], searched }
}

function uniqueImportName(candidate: string, taken: Set<string>): string {
  const base = sanitizeSessionName(candidate.trim()) || 'imported-session'
  if (!taken.has(base)) {
    taken.add(base)
    return base
  }
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  const name = `${base}-${n}`
  taken.add(name)
  return name
}

export function importSessionFile(
  filePath: string,
  options: {
    formatHint?: DetectedSessionFormat
    explicitName?: string
    dryRun?: boolean
    takenNames?: Set<string>
  } = {},
): ImportSessionOutcome {
  let raw: string
  try {
    raw = readFileSync(filePath, 'utf-8')
  } catch (err) {
    return {
      ok: false,
      sourcePath: filePath,
      warnings: [],
      error: `Could not read file: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  const parsed = parseSessionImport(raw, options.formatHint)
  if (parsed.messages.length === 0) {
    return {
      ok: false,
      sourcePath: filePath,
      warnings: parsed.warnings,
      error: 'No user/assistant messages found.',
    }
  }
  const taken = options.takenNames ?? new Set(SessionStore.list().map((session) => session.name))
  const candidate = options.explicitName || parsed.name || basename(filePath, extname(filePath))
  const name = uniqueImportName(candidate, taken)

  if (!options.dryRun) {
    const firstAt = Date.now()
    const start = {
      ...(parsed.provider ? { provider: parsed.provider } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {}),
    }
    const log = new SessionLog(name)
    log.append({
      type: 'session/start',
      at: firstAt,
      sessionId: name,
      ...start,
    })
    let at = firstAt
    for (const msg of parsed.messages) {
      for (const event of messageToEvents(msg, at++)) log.append(event)
    }
    SessionStore.saveLog(name, log, start)
  }

  return {
    ok: true,
    sourcePath: filePath,
    name,
    messageCount: parsed.messages.length,
    provider: parsed.provider,
    model: parsed.model,
    cwd: parsed.cwd,
    permissionMode: parsed.permissionMode,
    warnings: parsed.warnings,
  }
}

export function importSessionsFromSource(
  source: SessionImportSource,
  options: {
    explicitPath?: string
    explicitName?: string
    dryRun?: boolean
    cwd?: string
  } = {},
): ImportSourceOutcome {
  const { files, searched } = findSessionImportFiles(source, options.explicitPath, options.cwd)
  const taken = new Set(SessionStore.list().map((session) => session.name))
  const outcomes: ImportSessionOutcome[] = []
  const warnings: string[] = []
  for (const file of files) {
    const outcome = importSessionFile(file, {
      explicitName: options.explicitName && files.length === 1 ? options.explicitName : undefined,
      dryRun: options.dryRun,
      takenNames: taken,
    })
    outcomes.push(outcome)
  }
  if (files.length === 0) {
    warnings.push(
      source === 'path'
        ? 'No file or directory specified. Usage: /session import path <file-or-dir>'
        : `No ${source} session files found.`,
    )
  }
  return {
    source,
    searched,
    filesScanned: files.length,
    outcomes,
    warnings,
  }
}
