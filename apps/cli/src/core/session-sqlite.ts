/**
 * Optional SQLite session storage (`sessionStorage: 'sqlite'` or
 * `MIPHAM_SESSION_SQLITE=1`).
 *
 * JSONL remains the canonical append log — this module mirrors saved sessions
 * (metadata + derived messages) into SQLite so:
 * - `/resume` listing / state updates do not have to parse every `.jsonl`;
 * - a session whose `.jsonl` file is missing can still be listed, loaded, and
 *   recovered by `loadLog` from the database copy;
 * - read / archived / branch metadata survives independently of the transcript
 *   file.
 *
 * Loading is lazy and runtime-aware: Bun uses `bun:sqlite`; Node 22+ falls back
 * to `node:sqlite` (`DatabaseSync`). If neither is available, the feature
 * degrades silently to pure JSONL — it never breaks session saving.
 */

import { createRequire } from 'node:module'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Message } from '../shared/types'
import type { SessionIndexEntry, SessionMetadata } from './session-store'
import { miphamHome } from './paths.ts'

interface PreparedStatement {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): PreparedStatement
  close(): void
}

type DatabaseCtor = new (path: string) => SqliteDatabase

let configuredBackend: 'jsonl' | 'sqlite' | null = null
const cachedCtor: { ctor: DatabaseCtor | null; loaded: boolean } = { ctor: null, loaded: false }

/** Configure from `config.sessionStorage` (explicit user choice). */
export function setSessionStorageBackend(backend: 'jsonl' | 'sqlite' | undefined): void {
  configuredBackend = backend === 'sqlite' ? 'sqlite' : backend === 'jsonl' ? 'jsonl' : null
}

export function isSqliteSessionStorageEnabled(): boolean {
  const env = process.env.MIPHAM_SESSION_SQLITE
  if (env !== undefined) {
    const v = env.trim().toLowerCase()
    if (v === '1' || v === 'true' || v === 'on' || v === 'yes') return true
    if (v === '0' || v === 'false' || v === 'off' || v === 'no' || v === '') return false
  }
  return configuredBackend === 'sqlite'
}

export function sessionSqlitePath(): string {
  const override = process.env.MIPHAM_SESSION_SQLITE_PATH
  if (override && override.trim()) return override.trim()
  return miphamHome('sessions.sqlite')
}

function loadDatabaseCtor(): DatabaseCtor | null {
  if (cachedCtor.loaded) return cachedCtor.ctor
  cachedCtor.loaded = true
  const req = createRequire(import.meta.url)
  try {
    const mod = req('bun:sqlite') as { Database?: DatabaseCtor }
    if (typeof mod.Database === 'function') {
      cachedCtor.ctor = mod.Database
      return cachedCtor.ctor
    }
  } catch {
    /* not running under Bun */
  }
  try {
    const mod = req('node:sqlite') as { DatabaseSync?: DatabaseCtor }
    if (typeof mod.DatabaseSync === 'function') {
      cachedCtor.ctor = mod.DatabaseSync
      return cachedCtor.ctor
    }
  } catch {
    /* Node < 22.5 or sqlite unavailable */
  }
  cachedCtor.ctor = null
  return null
}

function openDb(): SqliteDatabase | null {
  if (!isSqliteSessionStorageEnabled()) return null
  const Ctor = loadDatabaseCtor()
  if (!Ctor) return null
  const path = sessionSqlitePath()
  try {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const db = new Ctor(path)
    db.exec('PRAGMA busy_timeout = 2000')
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        name            TEXT PRIMARY KEY,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        provider        TEXT NOT NULL,
        model           TEXT NOT NULL,
        message_count   INTEGER NOT NULL,
        cwd             TEXT,
        summary         TEXT,
        tags_json       TEXT,
        read            INTEGER,
        archived        INTEGER,
        branched_from   TEXT,
        messages_json   TEXT NOT NULL
      )
    `)
    return db
  } catch {
    return null
  }
}

function rowToState(row: Record<string, unknown>): {
  read?: boolean
  archived?: boolean
  branchedFrom?: string
  summary?: string
  tags?: string[]
} {
  const out: {
    read?: boolean
    archived?: boolean
    branchedFrom?: string
    summary?: string
    tags?: string[]
  } = {}
  if (row.read === 0) out.read = false
  else if (row.read === 1) out.read = true
  if (row.archived === 1) out.archived = true
  else if (row.archived === 0) out.archived = false
  if (typeof row.branched_from === 'string' && row.branched_from) {
    out.branchedFrom = row.branched_from
  }
  if (typeof row.summary === 'string') out.summary = row.summary
  if (typeof row.tags_json === 'string') {
    try {
      const tags = JSON.parse(row.tags_json) as unknown
      if (Array.isArray(tags)) out.tags = tags.filter((t): t is string => typeof t === 'string')
    } catch {
      /* ignore */
    }
  }
  return out
}

function boolInt(value: boolean | undefined): number | null {
  if (value === undefined) return null
  return value ? 1 : 0
}

/** Mirror a saved session (metadata + derived messages) into SQLite. */
export function mirrorSessionToSqlite(
  metadata: SessionMetadata,
  messages: readonly Message[],
): void {
  const db = openDb()
  if (!db) return
  try {
    const existing = db
      .prepare('SELECT read, archived, branched_from FROM sessions WHERE name = ?')
      .get(metadata.name) as Record<string, unknown> | undefined
    const read = boolInt(metadata.read) ?? (existing?.read as number | null | undefined) ?? null
    const archived =
      boolInt(metadata.archived) ?? (existing?.archived as number | null | undefined) ?? null
    const branchedFrom =
      metadata.branchedFrom ?? (existing?.branched_from as string | null | undefined) ?? null
    db.prepare(
      `INSERT INTO sessions
        (name, created_at, updated_at, provider, model, message_count, cwd, summary, tags_json,
         read, archived, branched_from, messages_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         created_at=excluded.created_at,
         updated_at=excluded.updated_at,
         provider=excluded.provider,
         model=excluded.model,
         message_count=excluded.message_count,
         cwd=excluded.cwd,
         branched_from=excluded.branched_from,
         read=excluded.read,
         archived=excluded.archived,
         messages_json=excluded.messages_json`,
    ).run(
      metadata.name,
      metadata.createdAt,
      metadata.updatedAt,
      metadata.provider,
      metadata.model,
      metadata.messageCount,
      metadata.cwd ?? null,
      null,
      null,
      read,
      archived,
      branchedFrom,
      JSON.stringify(messages),
    )
  } catch {
    /* SQLite mirror is best-effort; JSONL is canonical */
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

export function deleteSessionSqlite(name: string): void {
  const db = openDb()
  if (!db) return
  try {
    db.prepare('DELETE FROM sessions WHERE name = ?').run(name)
  } catch {
    /* ignore */
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

export function setSessionStateSqlite(
  name: string,
  state: { read?: boolean; archived?: boolean },
): boolean {
  const db = openDb()
  if (!db) return false
  try {
    const sets: string[] = []
    const params: unknown[] = []
    if (state.read !== undefined) {
      sets.push('read = ?')
      params.push(state.read ? 1 : 0)
    }
    if (state.archived !== undefined) {
      sets.push('archived = ?')
      params.push(state.archived ? 1 : 0)
    }
    if (sets.length === 0) return false
    params.push(name)
    const result = db
      .prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE name = ?`)
      .run(...params)
    const changes =
      result && typeof result === 'object' && 'changes' in result
        ? Number((result as { changes?: unknown }).changes ?? 0)
        : 1
    return changes > 0
  } catch {
    return false
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

export function archiveAllSqlite(exceptName?: string): number {
  const db = openDb()
  if (!db) return 0
  try {
    const result = exceptName
      ? db
          .prepare(
            'UPDATE sessions SET archived = 1 WHERE name != ? AND (archived IS NULL OR archived != 1)',
          )
          .run(exceptName)
      : db.prepare('UPDATE sessions SET archived = 1 WHERE archived IS NULL OR archived != 1').run()
    return Number((result as { changes?: unknown } | undefined)?.changes ?? 0)
  } catch {
    return 0
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

export function unarchiveAllSqlite(): number {
  const db = openDb()
  if (!db) return 0
  try {
    const result = db.prepare('UPDATE sessions SET archived = NULL WHERE archived = 1').run()
    return Number((result as { changes?: unknown } | undefined)?.changes ?? 0)
  } catch {
    return 0
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

/** All sessions mirrored in SQLite, newest first. */
export function listSessionsSqlite(): SessionIndexEntry[] {
  const db = openDb()
  if (!db) return []
  try {
    const rows = db
      .prepare(
        `SELECT name, created_at, updated_at, provider, model, message_count, cwd, summary,
                tags_json, read, archived, branched_from
         FROM sessions`,
      )
      .all() as Record<string, unknown>[]
    return rows
      .map((row) => {
        const state = rowToState(row)
        return {
          name: String(row.name),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
          provider: String(row.provider),
          model: String(row.model),
          messageCount: Number(row.message_count),
          tokenCount: 0,
          ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}),
          ...state,
        } satisfies SessionIndexEntry
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
  } catch {
    return []
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

export interface SqliteSessionRow {
  metadata: SessionIndexEntry
  messages: Message[]
}

/** Read one session (metadata + messages) from SQLite; null when absent/unusable. */
export function loadSessionSqlite(name: string): SqliteSessionRow | null {
  const db = openDb()
  if (!db) return null
  try {
    const row = db
      .prepare(
        `SELECT name, created_at, updated_at, provider, model, message_count, cwd, summary,
                tags_json, read, archived, branched_from, messages_json
         FROM sessions WHERE name = ?`,
      )
      .get(name) as Record<string, unknown> | undefined
    if (!row) return null
    let messages: Message[] = []
    try {
      const parsed = JSON.parse(String(row.messages_json ?? '[]')) as unknown
      if (Array.isArray(parsed)) messages = parsed as Message[]
    } catch {
      return null
    }
    const state = rowToState(row)
    return {
      metadata: {
        name: String(row.name),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        provider: String(row.provider),
        model: String(row.model),
        messageCount: Number(row.message_count),
        tokenCount: 0,
        ...(typeof row.cwd === 'string' ? { cwd: row.cwd } : {}),
        ...state,
      },
      messages,
    }
  } catch {
    return null
  } finally {
    try {
      db.close()
    } catch {
      /* ignore */
    }
  }
}

/** Whether the SQLite database file has been created (for diagnostics). */
export function sessionSqliteExists(): boolean {
  return existsSync(sessionSqlitePath())
}
