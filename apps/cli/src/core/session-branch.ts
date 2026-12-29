/**
 * Side conversation branches (`/side`).
 *
 * A side branch is a new saved session whose starting transcript is a snapshot
 * of the current conversation. The current session is never modified: the
 * branch lives in its own file and is reopened later with
 * `mipham --resume "<name>"`. Lineage is recorded as `branchedFrom` in the
 * session-start event and the index row.
 */

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Message } from '../shared/types'
import { SessionLog, messageToEvents, sanitizeSessionName } from './session-log'
import { SessionStore } from './session-store'
import { miphamHome } from './paths.ts'

export interface CreateSideBranchOptions {
  messages: readonly Message[]
  sourceName: string
  provider: string
  model: string
  cwd?: string
  /** Optional explicit label; sanitized and made unique when needed. */
  name?: string
  now?: Date
}

export type CreateSideBranchResult =
  { ok: true; name: string; messageCount: number } | { ok: false; error: string }

function timestampLabel(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')
    .replace('T', '-')
    .replace('Z', '')
}

function uniqueBranchName(base: string): string {
  const sessionsDir = miphamHome('sessions')
  const safeBase = sanitizeSessionName(base)
  let candidate = safeBase
  let suffix = 2
  while (existsSync(join(sessionsDir, `${sanitizeSessionName(candidate)}.jsonl`))) {
    const tail = `-${suffix}`
    candidate = `${safeBase.slice(0, 100 - tail.length)}${tail}`
    suffix++
  }
  return candidate
}

export function createSideBranch(options: CreateSideBranchOptions): CreateSideBranchResult {
  if (options.messages.length === 0) {
    return { ok: false, error: 'There is no conversation to branch yet.' }
  }
  const now = options.now ?? new Date()
  const source = sanitizeSessionName(options.sourceName || 'session')
  const requested = options.name?.trim()
  const base = requested
    ? sanitizeSessionName(requested)
    : `${source.slice(0, 70)}-side-${timestampLabel(now)}`
  const branchName = uniqueBranchName(base)

  try {
    const log = new SessionLog(branchName)
    log.append({
      type: 'session/start',
      at: now.getTime(),
      sessionId: branchName,
      provider: options.provider,
      model: options.model,
      cwd: options.cwd,
      branchedFrom: options.sourceName,
    })
    for (const message of options.messages) {
      for (const event of messageToEvents(message, now.getTime())) log.append(event)
    }
    SessionStore.updateIndexEntry(branchName, {
      name: branchName,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      provider: options.provider,
      model: options.model,
      messageCount: options.messages.length,
      cwd: options.cwd,
      branchedFrom: options.sourceName,
    })
    return { ok: true, name: branchName, messageCount: options.messages.length }
  } catch (err) {
    return {
      ok: false,
      error: `Could not create side branch: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
}
