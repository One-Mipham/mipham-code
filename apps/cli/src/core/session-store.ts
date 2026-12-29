import { mkdirSync, readdirSync, unlinkSync, existsSync, statSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Message } from '../shared/types'
import {
  sanitizeSessionName,
  SessionLog,
  deriveMessages,
  messageToEvents,
  isValidMessage,
} from './session-log'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { miphamHome } from './paths.ts'
import {
  archiveAllSqlite,
  deleteSessionSqlite,
  isSqliteSessionStorageEnabled,
  listSessionsSqlite,
  loadSessionSqlite,
  mirrorSessionToSqlite,
  setSessionStateSqlite,
  unarchiveAllSqlite,
} from './session-sqlite'

export interface SessionMetadata {
  name: string
  createdAt: string
  updatedAt: string
  provider: string
  model: string
  messageCount: number
  cwd?: string
  /** `false` = unread; absent = read (legacy entries predate read state). */
  read?: boolean
  /** Hidden from the default `/resume` list and `getLatest` when true. */
  archived?: boolean
  /** Source session name when this is a `/side` branch. */
  branchedFrom?: string
}

export interface StoredSession {
  metadata: SessionMetadata
  messages: Message[]
}

const SESSIONS_DIR = miphamHome('sessions')
const INDEX_FILE = join(SESSIONS_DIR, '.index.json')
const SUMMARIES_DIR = join(SESSIONS_DIR, '.summaries')

export interface SessionIndexEntry {
  name: string
  createdAt: string
  updatedAt: string
  provider: string
  model: string
  messageCount: number
  tokenCount: number
  cwd?: string
  summary?: string
  tags?: string[]
  read?: boolean
  archived?: boolean
  branchedFrom?: string
}

function ensureDir(): void {
  mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 })
}

function filePath(name: string): string {
  return join(SESSIONS_DIR, `${sanitizeSessionName(name)}.jsonl`)
}

/**
 * 旧格式快照（单 JSON 对象 `{metadata, messages}`）的形状闸。
 *
 * `'metadata' in parsed` 拦不住 `{"metadata": null, …}` —— `in` 看的是**键在不在**，
 * 而 `/resume <name>` 紧接着就读 `session.metadata.name`，那条链上没有 try（实测
 * `TypeError`）。`messages` 的元素同理：`[null]` 会一路送到 UI 的
 * `forwardedMessages.map((msg) => msg.role)`（`app.tsx:1041`）与 provider 的内容分支。
 *
 * 形状不对**整份返回 null**，而不是把坏元素过滤掉：调用方随即回落到事件日志那条路，
 * 读不出来会如实报 load failed；过滤则会凭空造出一段残缺历史 —— 静默改写用户数据。
 */
function asStoredSnapshot(parsed: unknown): StoredSession | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const { metadata, messages } = parsed as { metadata?: unknown; messages?: unknown }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  if (!Array.isArray(messages) || !messages.every(isValidMessage)) return null
  return { metadata: metadata as SessionMetadata, messages: messages as Message[] }
}

export class SessionStore {
  /**
   * Save a session as JSONL (one JSON object per line).
   */
  static save(
    name: string,
    messages: Message[],
    metadata?: {
      provider?: string
      model?: string
      cwd?: string
      branchedFrom?: string
      read?: boolean
    },
  ): void {
    ensureDir()
    const path = filePath(name)

    const session: StoredSession = {
      metadata: {
        name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: metadata?.provider || 'unknown',
        model: metadata?.model || 'unknown',
        messageCount: messages.length,
        cwd: metadata?.cwd,
        ...(metadata?.read !== undefined ? { read: metadata.read } : {}),
        ...(metadata?.branchedFrom ? { branchedFrom: metadata.branchedFrom } : {}),
      },
      messages,
    }

    // Atomic write: write to temp file, then rename (same-fs rename is atomic).
    // 临时名由 atomicWriteFileSync 生成（pid + 随机后缀）—— 从前这里是固定的
    // `path + '.tmp'`，两个进程同时存同一个会话时，先 rename 的那个会把**后一个**写者的
    // 内容搬进目标，而它自己的 rename 再抛 ENOENT：在一个「目标永不半截」的函数里丢一次写。
    atomicWriteFileSync(path, JSON.stringify(session) + '\n', { mode: 0o600 })

    // Incremental index update — only touch this session's entry
    try {
      SessionStore.updateIndexEntry(name, session.metadata)
    } catch {
      // Index update is best-effort; .jsonl data is already safe
    }
    if (isSqliteSessionStorageEnabled()) mirrorSessionToSqlite(session.metadata, messages)
  }

  /** 追加持久化一个 SessionLog（幂等：只写新事件）。缺失 session/start 时补一个。 */
  static saveLog(
    name: string,
    log: SessionLog,
    meta?: {
      provider?: string
      model?: string
      cwd?: string
      branchedFrom?: string
      read?: boolean
    },
  ): void {
    ensureDir()
    const events = log.events()
    if (!events.some((e) => e.type === 'session/start')) {
      log.append({ type: 'session/start', at: Date.now(), sessionId: name, ...meta })
    }
    log.save()
    try {
      const messages = deriveMessages(log.events())
      const metadata: SessionMetadata = {
        name,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        provider: meta?.provider || 'unknown',
        model: meta?.model || 'unknown',
        messageCount: messages.length,
        cwd: meta?.cwd,
        ...(meta?.read !== undefined ? { read: meta.read } : {}),
        ...(meta?.branchedFrom ? { branchedFrom: meta.branchedFrom } : {}),
      }
      SessionStore.updateIndexEntry(name, metadata)
      if (isSqliteSessionStorageEnabled()) mirrorSessionToSqlite(metadata, messages)
    } catch {
      // index 更新 best-effort
    }
  }

  /** 从磁盘重开一个 SessionLog（不存在返回空 log）。旧格式快照自动迁移为事件日志。 */
  static loadLog(name: string): SessionLog {
    const path = filePath(name)
    if (!existsSync(path) && isSqliteSessionStorageEnabled()) {
      const row = loadSessionSqlite(name)
      if (row) {
        const log = new SessionLog(name)
        log.append({
          type: 'session/start',
          at: Date.parse(row.metadata.createdAt) || Date.now(),
          sessionId: name,
          provider: row.metadata.provider,
          model: row.metadata.model,
          cwd: row.metadata.cwd,
          ...(row.metadata.branchedFrom ? { branchedFrom: row.metadata.branchedFrom } : {}),
        })
        for (const message of row.messages) {
          for (const event of messageToEvents(message)) log.append(event)
        }
        return log
      }
    }
    try {
      const raw = readRegularFileSync(path)
      if (raw === null) return SessionLog.open(name)
      const old = asStoredSnapshot(JSON.parse(raw))
      if (old) {
        // 旧格式快照 → 迁移为事件日志（重写文件，避免后续 append 混格式）。
        // 旧文件必须在 append **之前**删掉：append 现在自己就落盘（325-009），
        // 先 append 再 unlink 会把刚写好的事件日志一并删掉。
        unlinkSync(path)
        const log = new SessionLog(name)
        log.append({
          type: 'session/start',
          at: Date.parse(old.metadata.createdAt) || Date.now(),
          sessionId: name,
          provider: old.metadata.provider,
          model: old.metadata.model,
          cwd: old.metadata.cwd,
        })
        for (const m of old.messages) for (const e of messageToEvents(m)) log.append(e)
        return log
      }
    } catch {
      // 非旧格式（多行 JSONL 或单事件）→ 走 open
    }
    return SessionLog.open(name)
  }

  /**
   * Load a saved session. Returns null if not found or unparseable.
   */
  static load(name: string): StoredSession | null {
    const path = filePath(name)
    let stored: StoredSession | null = null
    try {
      const raw = readRegularFileSync(path)
      if (raw !== null) {
        // 旧格式：单 JSON 对象 {metadata, messages}
        const old = asStoredSnapshot(JSON.parse(raw))
        if (old) stored = old
      }
    } catch {
      // 多行 JSONL → 新格式，走事件解析
    }
    if (!stored) stored = SessionStore.logToStoredSession(name, SessionLog.open(name))
    if (!stored) {
      const row = loadSessionSqlite(name)
      if (row) {
        stored = {
          metadata: {
            name: row.metadata.name,
            createdAt: row.metadata.createdAt,
            updatedAt: row.metadata.updatedAt,
            provider: row.metadata.provider,
            model: row.metadata.model,
            messageCount: row.messages.length,
            cwd: row.metadata.cwd,
            ...(row.metadata.read !== undefined ? { read: row.metadata.read } : {}),
            ...(row.metadata.archived !== undefined ? { archived: row.metadata.archived } : {}),
            ...(row.metadata.branchedFrom ? { branchedFrom: row.metadata.branchedFrom } : {}),
          },
          messages: row.messages,
        }
      }
    }
    if (stored) {
      const entry = SessionStore.loadIndexRaw().find((e) => e.name === name)
      if (entry) {
        if (entry.read !== undefined) stored.metadata.read = entry.read
        if (entry.archived !== undefined) stored.metadata.archived = entry.archived
        if (entry.branchedFrom) stored.metadata.branchedFrom = entry.branchedFrom
      }
    }
    return stored
  }

  private static logToStoredSession(name: string, log: SessionLog): StoredSession | null {
    const events = log.events()
    if (events.length === 0) return null
    const start = events.find((e) => e.type === 'session/start') as
      | {
          type: 'session/start'
          at: number
          sessionId: string
          provider?: string
          model?: string
          cwd?: string
          branchedFrom?: string
        }
      | undefined
    const messages = deriveMessages(events)
    const stat = statSync(filePath(name))
    return {
      metadata: {
        name,
        createdAt: start?.at ? new Date(start.at).toISOString() : stat.mtime.toISOString(),
        updatedAt: stat.mtime.toISOString(),
        provider: start?.provider || 'unknown',
        model: start?.model || 'unknown',
        messageCount: messages.length,
        cwd: start?.cwd,
        ...(start?.branchedFrom ? { branchedFrom: start.branchedFrom } : {}),
      },
      messages,
    }
  }

  /**
   * List all saved sessions, most recent first.
   *
   * 单个文件读不出来只赔上它自己 —— 这里是为**逐文件**兜底，不是给整个列表兜底：
   * 从前 try 包住整个 for 循环，第一个抛异常的文件就让 `/resume` 一条会话都不显示，
   * 而其余文件全是好的。读不出来的（坏结构、半截写、I/O 错）直接跳过：连 metadata
   * 都建不出来的会话没法在列表里表示。
   */
  static list(): SessionMetadata[] {
    ensureDir()
    try {
      const files = readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.jsonl'))
      const sessions: SessionMetadata[] = []
      for (const file of files) {
        const name = file.replace('.jsonl', '')
        let session: StoredSession | null = null
        try {
          session = SessionStore.load(name)
        } catch {
          continue
        }
        if (session?.metadata) {
          sessions.push(session.metadata)
        }
      }
      // Merge user-facing state (read/archived/branch origin) from the index.
      const indexByName = new Map(SessionStore.loadIndexRaw().map((entry) => [entry.name, entry]))
      for (const session of sessions) {
        const entry = indexByName.get(session.name)
        if (!entry) continue
        if (entry.read !== undefined) session.read = entry.read
        if (entry.archived !== undefined) session.archived = entry.archived
        if (entry.branchedFrom !== undefined) session.branchedFrom = entry.branchedFrom
      }
      // When SQLite storage is enabled, sessions whose .jsonl was removed (or
      // written by a SQLite-only path) stay visible from the mirror.
      if (isSqliteSessionStorageEnabled()) {
        const known = new Set(sessions.map((s) => s.name))
        for (const entry of listSessionsSqlite()) {
          if (known.has(entry.name)) continue
          sessions.push({
            name: entry.name,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            provider: entry.provider,
            model: entry.model,
            messageCount: entry.messageCount,
            cwd: entry.cwd,
            ...(entry.read !== undefined ? { read: entry.read } : {}),
            ...(entry.archived !== undefined ? { archived: entry.archived } : {}),
            ...(entry.branchedFrom ? { branchedFrom: entry.branchedFrom } : {}),
          })
        }
      }
      sessions.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      return sessions
    } catch {
      return []
    }
  }

  /**
   * Delete a saved session.
   */
  static delete(name: string): boolean {
    const path = filePath(name)
    const hasFile = existsSync(path)
    const sqliteOnly =
      !hasFile && isSqliteSessionStorageEnabled() && loadSessionSqlite(name) !== null
    if (!hasFile && !sqliteOnly) return false
    try {
      if (hasFile) unlinkSync(path)
      if (isSqliteSessionStorageEnabled()) deleteSessionSqlite(name)
      // Drop the index row too; otherwise getLatest() (which reads the index
      // first) can still point at a deleted transcript.
      try {
        const index = SessionStore.loadIndexRaw()
        const next = index.filter((entry) => entry.name !== name)
        if (next.length !== index.length) {
          atomicWriteFileSync(INDEX_FILE, JSON.stringify(next, null, 2), { mode: 0o600 })
        }
      } catch {
        // index cleanup is best-effort; the transcript is already gone
      }
      return true
    } catch {
      return false
    }
  }

  /**
   * Auto-save with timestamp-based name.
   */
  static autoSave(
    messages: Message[],
    metadata?: { provider?: string; model?: string; cwd?: string },
  ): string {
    const name = `session-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`
    SessionStore.save(name, messages, metadata)
    return name
  }

  /**
   * Write .index.json with all session metadata, merging existing summary/tags.
   */
  static updateIndex(): void {
    ensureDir()
    const sessions = SessionStore.list()
    const index: SessionIndexEntry[] = sessions.map((s) => ({
      name: s.name,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      provider: s.provider,
      model: s.model,
      messageCount: s.messageCount,
      tokenCount: 0,
      cwd: s.cwd,
    }))

    // Merge with existing summaries and tags from prior index
    const existing = SessionStore.loadIndexRaw()
    for (const entry of index) {
      const prev = existing.find((e) => e.name === entry.name)
      if (prev) {
        entry.summary = prev.summary
        entry.tags = prev.tags
        entry.tokenCount = prev.tokenCount || 0
        if (prev.read !== undefined) entry.read = prev.read
        if (prev.archived !== undefined) entry.archived = prev.archived
        if (prev.branchedFrom !== undefined) entry.branchedFrom = prev.branchedFrom
      }
    }

    atomicWriteFileSync(INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 })
  }

  /**
   * Incrementally update a single session's entry in the index.
   * Only modifies one entry — faster than full rebuild. Used by save().
   */
  static updateIndexEntry(name: string, metadata: SessionMetadata): void {
    ensureDir()
    const index = SessionStore.loadIndexRaw()
    const existing = index.find((e) => e.name === name)
    const entry: SessionIndexEntry = {
      name,
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
      provider: metadata.provider,
      model: metadata.model,
      messageCount: metadata.messageCount,
      tokenCount: existing?.tokenCount || 0,
      cwd: metadata.cwd,
      summary: existing?.summary,
      tags: existing?.tags,
      ...(metadata.read !== undefined
        ? { read: metadata.read }
        : existing?.read !== undefined
          ? { read: existing.read }
          : {}),
      ...(existing?.archived !== undefined ? { archived: existing.archived } : {}),
      ...(metadata.branchedFrom !== undefined
        ? { branchedFrom: metadata.branchedFrom }
        : existing?.branchedFrom !== undefined
          ? { branchedFrom: existing.branchedFrom }
          : {}),
    }
    if (existing) {
      Object.assign(existing, entry)
    } else {
      index.push(entry)
    }
    atomicWriteFileSync(INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 })
  }

  /**
   * Move a session's **index entry** (and its saved summary) to a new name.
   *
   * `/rename` renames the transcript file via `SessionLog.rename`; the index is a
   * separate store, and leaving the old row behind makes `/resume last` point at
   * a file that no longer exists. Returns false when there is no old entry or the
   * new name is already taken — in both cases *nothing* is changed, so a caller
   * that reports failure is telling the truth.
   */
  static renameEntry(oldName: string, newName: string): boolean {
    ensureDir()
    const index = SessionStore.loadIndexRaw()
    const entry = index.find((e) => e.name === oldName)
    if (!entry) return false
    if (index.some((e) => e.name === newName)) return false
    entry.name = newName
    atomicWriteFileSync(INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 })

    // The summary file is named after the session, so it has to follow too —
    // otherwise the renamed session silently loses the recap the user generated.
    const oldSummary = join(SUMMARIES_DIR, `${sanitizeSessionName(oldName)}.md`)
    const newSummary = join(SUMMARIES_DIR, `${sanitizeSessionName(newName)}.md`)
    if (oldSummary !== newSummary && existsSync(oldSummary) && !existsSync(newSummary)) {
      try {
        renameSync(oldSummary, newSummary)
      } catch {
        // Summary is a cache; a failed move must not fail the rename.
      }
    }
    return true
  }

  /**
   * Persist an LLM-generated summary for a session.
   * Writes a markdown file to .summaries/ and updates the index entry.
   */
  static saveSummary(name: string, summary: string, tags: string[]): void {
    ensureDir()
    mkdirSync(SUMMARIES_DIR, { recursive: true, mode: 0o700 })

    const safeRaw = name.replace(/[^a-zA-Z0-9_-]/g, '_')
    const safe =
      safeRaw.length > 100
        ? `${safeRaw.slice(0, 80)}-${createHash('sha256').update(safeRaw).digest('hex').slice(0, 16)}`
        : safeRaw
    const summaryPath = join(SUMMARIES_DIR, `${safe}.md`)
    atomicWriteFileSync(summaryPath, `# ${name}\n\n${summary}\n\nTags: ${tags.join(', ')}\n`, {
      mode: 0o600,
    })

    // Update index entry — create minimal one if not present
    try {
      const index = SessionStore.loadIndexRaw()
      const entry = index.find((e) => e.name === name)
      if (entry) {
        entry.summary = summary
        entry.tags = tags
      } else {
        index.push({
          name,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          provider: 'unknown',
          model: 'unknown',
          messageCount: 0,
          tokenCount: 0,
          summary,
          tags,
        })
      }
      atomicWriteFileSync(INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 })
    } catch {
      // Index write is best-effort
    }
  }

  /** Build/minimally hydrate an index row for an existing saved session. */
  private static ensureIndexEntry(
    index: SessionIndexEntry[],
    name: string,
  ): SessionIndexEntry | null {
    const existing = index.find((entry) => entry.name === name)
    if (existing) return existing
    const session = SessionStore.load(name)
    if (!session) return null
    const entry: SessionIndexEntry = {
      name,
      createdAt: session.metadata.createdAt,
      updatedAt: session.metadata.updatedAt,
      provider: session.metadata.provider,
      model: session.metadata.model,
      messageCount: session.metadata.messageCount,
      tokenCount: 0,
      cwd: session.metadata.cwd,
      ...(session.metadata.branchedFrom ? { branchedFrom: session.metadata.branchedFrom } : {}),
    }
    index.push(entry)
    return entry
  }

  private static persistIndex(index: SessionIndexEntry[]): void {
    ensureDir()
    atomicWriteFileSync(INDEX_FILE, JSON.stringify(index, null, 2), { mode: 0o600 })
  }

  /** Mark a saved session read (`true`) or unread (`false`). */
  static setRead(name: string, read: boolean): boolean {
    if (isSqliteSessionStorageEnabled()) setSessionStateSqlite(name, { read })
    const index = SessionStore.loadIndexRaw()
    const entry = SessionStore.ensureIndexEntry(index, name)
    if (!entry) return false
    entry.read = read
    try {
      SessionStore.persistIndex(index)
      return true
    } catch {
      return false
    }
  }

  /**
   * Mark every saved session read (`true`) or unread (`false`). Returns how
   * many sessions changed state. Used by `/resume read all|unread all` and by
   * headless session completion (auto-unread).
   */
  static setReadAll(read: boolean, exceptName?: string): number {
    const sessions = SessionStore.list()
    const index = SessionStore.loadIndexRaw()
    let changed = 0
    const changedNames: string[] = []
    for (const session of sessions) {
      if (exceptName && session.name === exceptName) continue
      const entry = SessionStore.ensureIndexEntry(index, session.name)
      if (!entry) continue
      if (read && entry.read !== false) continue
      if (!read && entry.read === false) continue
      entry.read = read
      changed++
      changedNames.push(session.name)
    }
    if (changed > 0) {
      try {
        SessionStore.persistIndex(index)
      } catch {
        return 0
      }
      if (isSqliteSessionStorageEnabled()) {
        for (const name of changedNames) setSessionStateSqlite(name, { read })
      }
    }
    return changed
  }

  /** Archive (`true`) or restore (`false`) one saved session. */
  static setArchived(name: string, archived: boolean): boolean {
    if (isSqliteSessionStorageEnabled()) setSessionStateSqlite(name, { archived })
    const index = SessionStore.loadIndexRaw()
    const entry = SessionStore.ensureIndexEntry(index, name)
    if (!entry) return false
    entry.archived = archived
    try {
      SessionStore.persistIndex(index)
      return true
    } catch {
      return false
    }
  }

  /**
   * Archive every saved session except `exceptName` (the currently running
   * one). Returns how many sessions changed state.
   */
  static archiveAll(exceptName?: string): number {
    const sessions = SessionStore.list()
    const index = SessionStore.loadIndexRaw()
    let changed = 0
    for (const session of sessions) {
      if (exceptName && session.name === exceptName) continue
      const entry = SessionStore.ensureIndexEntry(index, session.name)
      if (!entry || entry.archived === true) continue
      entry.archived = true
      changed++
    }
    if (changed > 0) {
      try {
        SessionStore.persistIndex(index)
      } catch {
        return 0
      }
    }
    if (isSqliteSessionStorageEnabled()) archiveAllSqlite(exceptName)
    return changed
  }

  /** Clear the archived flag on every session; returns how many changed. */
  static unarchiveAll(): number {
    const index = SessionStore.loadIndexRaw()
    let changed = 0
    for (const entry of index) {
      if (entry.archived === true) {
        delete entry.archived
        changed++
      }
    }
    if (changed > 0) {
      try {
        SessionStore.persistIndex(index)
      } catch {
        return 0
      }
    }
    if (isSqliteSessionStorageEnabled()) unarchiveAllSqlite()
    return changed
  }

  /**
   * Return the most recent session from the index, or null if none exist.
   */
  static getLatest(): SessionIndexEntry | null {
    const index = SessionStore.loadIndexRaw()
    if (index.length > 0) {
      // A session that has only `session/start` (opened, then exited without a
      // turn) is not something `/resume last` or `--continue` can continue. It
      // used to become the newest entry and hide the real previous turn; skip
      // it (CC 2.1.335-067). `undefined` is kept: older indexes predate the field.
      const resumable = index.filter((entry) => entry.messageCount !== 0 && entry.archived !== true)
      if (resumable.length === 0) return null
      resumable.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      return resumable[0]!
    }
    // Fallback: scan .jsonl files directly when index is missing
    return SessionStore.scanLatestFromDisk()
  }

  /** Scan .jsonl files on disk by mtime — fallback when .index.json is missing. */
  private static scanLatestFromDisk(): SessionIndexEntry | null {
    ensureDir()
    const files = readdirSync(SESSIONS_DIR)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => ({
        name: f.replace('.jsonl', ''),
        mtime: statSync(join(SESSIONS_DIR, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime)
    for (const candidate of files) {
      const session = SessionStore.load(candidate.name)
      if (!session) continue
      // Same rule as the index path: an empty session is not resumable.
      if (session.metadata.messageCount === 0) continue
      return {
        name: candidate.name,
        createdAt: session.metadata.createdAt,
        updatedAt: session.metadata.updatedAt,
        provider: session.metadata.provider,
        model: session.metadata.model,
        messageCount: session.metadata.messageCount,
        tokenCount: 0,
        cwd: session.metadata.cwd,
      }
    }
    return null
  }

  /**
   * Read the raw index file, returning empty array if missing or corrupt.
   *
   * 「corrupt」不只是语法错：`null`、`{"a":1}`、`[1,2]` 都过得了 `JSON.parse`。放它们
   * 过去，`getLatest()` 会按数组用它 —— `null` 在启动路径（`index.tsx` 建系统提示时）
   * 抛 `TypeError: index.length`；`[1,2]` 更安静：`getLatest()` 返回数字 `1`，调用方接着
   * 读 `latest.name` 拿到 `undefined`，再喂给 `load()` ⇒ `name.replace` 抛。条目还必须
   * 有**字符串 name**：索引条目的第一用途就是当文件名用。
   */
  private static loadIndexRaw(): SessionIndexEntry[] {
    const raw = readRegularFileSync(INDEX_FILE)
    if (raw === null) return SessionStore.mergeSqliteIndexEntries([])
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return []
      const entries = parsed.filter(
        (e): e is SessionIndexEntry =>
          !!e &&
          typeof e === 'object' &&
          typeof (e as { name?: unknown }).name === 'string' &&
          (e as { name: string }).name.length > 0,
      )
      return SessionStore.mergeSqliteIndexEntries(entries)
    } catch {
      return SessionStore.mergeSqliteIndexEntries([])
    }
  }

  /** Merge SQLite rows into an index list when SQLite storage is enabled. */
  private static mergeSqliteIndexEntries(entries: SessionIndexEntry[]): SessionIndexEntry[] {
    if (!isSqliteSessionStorageEnabled()) return entries
    const sqliteRows = listSessionsSqlite()
    if (sqliteRows.length === 0) return entries
    const byName = new Map(entries.map((entry) => [entry.name, entry]))
    for (const row of sqliteRows) {
      const existing = byName.get(row.name)
      if (!existing) {
        entries.push(row)
        byName.set(row.name, row)
        continue
      }
      if (existing.read === undefined && row.read !== undefined) existing.read = row.read
      if (existing.archived === undefined && row.archived !== undefined) {
        existing.archived = row.archived
      }
      if (!existing.branchedFrom && row.branchedFrom) existing.branchedFrom = row.branchedFrom
    }
    return entries
  }
}
