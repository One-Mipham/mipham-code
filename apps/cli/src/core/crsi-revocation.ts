import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { miphamHome } from './paths'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { extractCrsiLessonSummaries } from './crsi-producer'
import { revocationKey } from './crsi-lesson-key'

/**
 * 教训撤回台账（`user-revoked`）。
 *
 * 删掉一条教训是人的决定，不是「下一次观测还没来」。没有这份台账时，
 * 人把教训从 `crsi-lessons.md` 里删掉，同一个信号再复现一次就会被重新加回去 ——
 * 外部读数上，删除与从未存在同形，而实际发生的事情是「系统覆盖了人的决定」。
 *
 * 两条写入路径：
 * 1. `syncRevocations`：文件里**消失**的条目 → 记录撤回（自动，且幂等）。
 *    合并（crossover 删二增一）与人工编辑都会让旧键消失 —— 两者都应当阻止旧内容
 *    被自动加回；新增/保留的条目不受影响。
 * 2. `recordRevocations`：显式写入（当前只有同步路径用，接口留给后续命令）。
 *
 * 只记**键**，不记正文：台账本身不应成为第二份教训文件。键的归一化见
 * `crsi-lesson-key.ts`。
 */

export interface RevokedLesson {
  at: string
  key: string
  title: string
}

export interface SnapshotEntry {
  key: string
  title: string
  /**
   * 首次进入常驻集的时刻。30 天复核的钟从这里起算 —— 每次同步只刷新
   * 「现在还有什么」，不重置年龄，否则「一直在的教训」会被读成「刚加的」。
   */
  firstSeenAt?: string
}

interface Snapshot {
  updatedAt: string
  lessons: SnapshotEntry[]
}

export function revocationLedgerPath(): string {
  return join(miphamHome(), 'crsi', 'revoked.jsonl')
}

export function residentSnapshotPath(): string {
  return join(miphamHome(), 'crsi', 'resident-snapshot.json')
}

/** 已撤回的内容键。坏行跳过 —— 一行损坏不应让整份台账失效。 */
export function loadRevoked(path = revocationLedgerPath()): Set<string> {
  const raw = readRegularFileSync(path) ?? ''
  const out = new Set<string>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as { key?: unknown }
      if (typeof entry.key === 'string' && entry.key) out.add(entry.key)
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/** 追加撤回记录；按 key 幂等。返回本次新增条数。 */
export function recordRevocations(
  entries: readonly SnapshotEntry[],
  opts: { at?: string; path?: string } = {},
): number {
  if (entries.length === 0) return 0
  const path = opts.path ?? revocationLedgerPath()
  const existing = loadRevoked(path)
  const fresh = entries.filter((e) => e.key && !existing.has(e.key))
  if (fresh.length === 0) return 0

  const at = opts.at ?? new Date().toISOString()
  const previous = readRegularFileSync(path) ?? ''
  const prefix = previous && !previous.endsWith('\n') ? `${previous}\n` : previous
  const lines = fresh.map((e) => JSON.stringify({ at, key: e.key, title: e.title })).join('\n')
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, `${prefix}${lines}\n`, { mode: 0o600 })
  return fresh.length
}

/** 读撤回台账的完整条目（at / key / title）；坏行跳过。供时效元数据等只读消费方使用。 */
export function readRevoked(path = revocationLedgerPath()): RevokedLesson[] {
  const raw = readRegularFileSync(path) ?? ''
  const out: RevokedLesson[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as Partial<RevokedLesson>
      if (typeof entry.key !== 'string' || !entry.key) continue
      out.push({
        at: typeof entry.at === 'string' ? entry.at : '',
        key: entry.key,
        title: typeof entry.title === 'string' ? entry.title : '',
      })
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/** 读常驻快照（供复核等只读消费方）。文件缺失/损坏时返回空数组。 */
export function readResidentSnapshot(path = residentSnapshotPath()): SnapshotEntry[] {
  return readSnapshot(path)?.lessons ?? []
}

function readSnapshot(path: string): Snapshot | null {
  const raw = readRegularFileSync(path)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<Snapshot>
    if (!Array.isArray(parsed.lessons)) return null
    return {
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      lessons: parsed.lessons.filter(
        (e): e is SnapshotEntry => !!e && typeof e.key === 'string' && typeof e.title === 'string',
      ),
    }
  } catch {
    // 坏快照 = 没有快照：下一次写入会重建它，而不是因为读不动就拒绝工作。
    return null
  }
}

function writeSnapshot(path: string, snapshot: Snapshot): void {
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, JSON.stringify(snapshot, null, 2), { mode: 0o600 })
}

export interface SyncResult {
  /** 本次新记录的撤回条数。 */
  recorded: number
  /** 当前文件里的教训条数（快照的新内容）。 */
  total: number
  /** 旧快照里没有首见时间、本次补上的条数（它们的年龄从此刻起算）。 */
  backfilled: number
}

/**
 * 把「文件里现在还有什么」与上次快照比对：消失的条目记为撤回。
 *
 * 第一次运行只种快照、不撤回（没有「上次」可比）。之后每次启动/提议前跑一次，
 * 就能把「人删掉了」变成一份持久的、可执行的记录。
 *
 * 调用方必须先确认 lessons 文件**存在**再传内容：文件缺失不是「删光了」，
 * 把空串传进来会把快照里的存量教训全部记为撤回并清空快照。
 */
export function syncRevocations(
  currentLessons: string,
  opts: { at?: string; ledgerPath?: string; snapshotPath?: string } = {},
): SyncResult {
  const snapshotPath = opts.snapshotPath ?? residentSnapshotPath()
  const ledgerPath = opts.ledgerPath ?? revocationLedgerPath()
  const at = opts.at ?? new Date().toISOString()
  const previous = readSnapshot(snapshotPath)
  const previousByKey = new Map(previous?.lessons.map((e) => [e.key, e]) ?? [])
  let backfilled = 0

  const current = extractCrsiLessonSummaries(currentLessons).map((s) => {
    const key = revocationKey(s.title, s.suggestion)
    const prior = previousByKey.get(key)
    if (prior && !prior.firstSeenAt) backfilled++
    return {
      key,
      title: s.title,
      firstSeenAt: prior?.firstSeenAt ?? at,
    }
  })

  let recorded = 0
  if (previous) {
    const present = new Set(current.map((e) => e.key))
    recorded = recordRevocations(
      previous.lessons.filter((e) => !present.has(e.key)),
      { at: opts.at, path: ledgerPath },
    )
  }

  writeSnapshot(snapshotPath, {
    updatedAt: at,
    lessons: current,
  })
  return { recorded, total: current.length, backfilled }
}
