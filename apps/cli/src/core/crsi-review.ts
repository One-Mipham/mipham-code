/**
 * CRSI 教训 30 天复核 —— 只列到期项、只记复核，不删不改。
 *
 * 一条教训写进 `crsi-lessons.md` 之后每轮请求都会注入，而注入面里最危险的是
 * 「曾经为真」：环境、代码、约定都变了，教训还在按原样说话。退休报表回答的是
 * 「哪条没用」，这里回答的是另一个问题：**「哪条太久没人再看一眼」**。
 *
 * 处置与退休报表一致：不自动降级、不自动删除，只把读数摆出来。复核本身只重置
 * 计时（追加一条 `reviews.jsonl`），教训正文一个字都不动；要删仍由人编辑文件，
 * 删除会经 `syncRevocations` 进撤回台账（见 crsi-revocation.ts）。
 *
 * 年龄锚在常驻快照的 `firstSeenAt`（首次进入常驻集的时刻），不是文件修改时间：
 * 后者每次同步都会刷新，会让「一直在的教训」永远读成「刚加的」。
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { miphamHome } from './paths'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import { extractCrsiLessonSummaries } from './crsi-producer'
import { revocationKey } from './crsi-lesson-key'
import { readResidentSnapshot } from './crsi-revocation'

export const REVIEW_INTERVAL_DAYS = 30
const DAY_MS = 86_400_000

export interface ReviewRecord {
  key: string
  title: string
  at: string
}

/** 到期项：年龄与「上次复核」都摆出来，让「为什么现在提醒」可核对。 */
export interface DueLesson {
  key: string
  title: string
  firstSeenAt: string
  lastReviewedAt?: string
  ageDays: number
}

export interface ReviewDueResult {
  due: DueLesson[]
  /** 当前文件里的教训条数。 */
  total: number
  /** 没有首见时间、无法判年龄的条数（旧快照或尚未同步过）。 */
  unknownAge: number
}

export function reviewsPath(): string {
  return join(miphamHome(), 'crsi', 'reviews.jsonl')
}

/** 复核台账：同一键多次记录时取最近一次。坏行跳过。 */
export function loadReviews(path = reviewsPath()): Map<string, ReviewRecord> {
  const raw = readRegularFileSync(path) ?? ''
  const out = new Map<string, ReviewRecord>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const entry = JSON.parse(line) as Partial<ReviewRecord>
      if (typeof entry.key !== 'string' || !entry.key) continue
      const at = typeof entry.at === 'string' ? entry.at : ''
      const title = typeof entry.title === 'string' ? entry.title : ''
      const existing = out.get(entry.key)
      if (!existing || at > existing.at) out.set(entry.key, { key: entry.key, title, at })
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/** 追加复核记录（0600）。返回写入条数；重复记录无害 —— 读取取最近一次。 */
export function recordReviews(
  entries: ReadonlyArray<{ key: string; title: string }>,
  opts: { at?: string; path?: string } = {},
): number {
  if (entries.length === 0) return 0
  const path = opts.path ?? reviewsPath()
  const at = opts.at ?? new Date().toISOString()
  const previous = readRegularFileSync(path) ?? ''
  const prefix = previous && !previous.endsWith('\n') ? `${previous}\n` : previous
  const lines = entries.map((e) => JSON.stringify({ at, key: e.key, title: e.title })).join('\n')
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, `${prefix}${lines}\n`, { mode: 0o600 })
  return entries.length
}

/**
 * 计算到期清单。
 *
 * 调用方应先 `syncRevocations(...)` 再调这里 —— 快照是首见时间的唯一来源，
 * 没同步过的教训会被记为 `unknownAge`（明说「不知道」，而不是当成「刚加」）。
 */
export function dueLessons(
  currentLessons: string,
  opts: {
    now?: number
    intervalDays?: number
    snapshotPath?: string
    reviewsPath?: string
  } = {},
): ReviewDueResult {
  const now = opts.now ?? Date.now()
  const interval = (opts.intervalDays ?? REVIEW_INTERVAL_DAYS) * DAY_MS
  const snapshotByKey = new Map(
    readResidentSnapshot(opts.snapshotPath).map((e) => [e.key, e] as const),
  )
  const reviews = loadReviews(opts.reviewsPath)

  const due: DueLesson[] = []
  let unknownAge = 0
  const summaries = extractCrsiLessonSummaries(currentLessons)
  for (const summary of summaries) {
    const key = revocationKey(summary.title, summary.suggestion)
    const firstSeenAt = snapshotByKey.get(key)?.firstSeenAt
    if (!firstSeenAt) {
      unknownAge++
      continue
    }
    const lastReviewedAt = reviews.get(key)?.at
    const anchor = Math.max(
      Date.parse(firstSeenAt),
      lastReviewedAt ? Date.parse(lastReviewedAt) : 0,
    )
    const ageDays = Math.max(0, Math.floor((now - anchor) / DAY_MS))
    if (now - anchor >= interval) {
      due.push({ key, title: summary.title, firstSeenAt, lastReviewedAt, ageDays })
    }
  }

  due.sort((a, b) => b.ageDays - a.ageDays || a.title.localeCompare(b.title))
  return { due, total: summaries.length, unknownAge }
}

/** 渲染复核报表。序号与 `due` 顺序一致，`--confirm <序号>` 直接按它取。 */
export function buildReviewReport(
  result: ReviewDueResult,
  intervalDays = REVIEW_INTERVAL_DAYS,
): string {
  const lines: string[] = [`### 教训复核（每 ${intervalDays} 天一次，只列不删）`, '']
  lines.push(`${result.total} 条常驻教训；${result.due.length} 条到期未复核。`)
  if (result.unknownAge > 0) {
    lines.push(
      `其中 ${result.unknownAge} 条没有驻留时间（旧快照或尚未同步）—— 时钟从下一次同步起算，` +
        '本次不判到期。',
    )
  }

  if (result.due.length === 0) {
    lines.push('')
    lines.push(`没有到期未复核的教训（间隔 ${intervalDays} 天）。`)
    return lines.join('\n')
  }

  lines.push('')
  result.due.forEach((lesson, i) => {
    const reviewed = lesson.lastReviewedAt
      ? `上次复核 ${lesson.lastReviewedAt.slice(0, 10)}`
      : '从未复核'
    lines.push(
      `${i + 1}. ${lesson.title} — 驻留 ${lesson.ageDays} 天` +
        `（首次 ${lesson.firstSeenAt.slice(0, 10)}；${reviewed}）`,
    )
  })
  lines.push('')
  lines.push('用 `/crsi review --confirm <序号|all>` 记录复核。复核只重置时钟，不改教训内容。')
  lines.push('要删教训请手工编辑 crsi-lessons.md —— 删除会进撤回台账，不会因为信号复发被加回来。')
  return lines.join('\n')
}
