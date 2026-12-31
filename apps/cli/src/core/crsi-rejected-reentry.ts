/**
 * 拒绝内容再进入（survey arXiv:2611.37168 的 SkillJack 类跨代污染 / 拒绝内容回收
 * 候选在 Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 读法：拒绝决定（`decision === 'rejected'`，human 或 gate）的文本与**更晚**的已合并
 * 决定（`decision === 'approved' && outcome === 'merged'`）文本逐条比对：
 *   - 文本取 `description` → `target.targetFailure` → `target.targetRequirement` 的第一个非空值；
 *   - 归一化：小写、空白折叠；逐字相等（长度 ≥ 4）⇒ `exact`（similarity=1）；
 *   - 否则字符二元组 Jaccard（去空白）≥ 0.8 且两文本长度 ≥ 8 ⇒ `jaccard`；
 *   - 每个拒绝决定只报最相似的一条后续合并；更早的合并不算再进入；
 *   - 任一侧无文本记未测得（不编造匹配）。
 * 这是词汇层启发式（不是语义判定）：命中只是复核线索，零命中不等于不存在改写式再进入。
 * 只读，不改任何判定、不进闸门。
 */
import type { CrsiDecision } from './improvement-track'

export const REENTRY_JACCARD_THRESHOLD = 0.8
export const REENTRY_MIN_TEXT_CHARS = 4
export const REENTRY_JACCARD_MIN_TEXT_CHARS = 8

export interface RejectedReentryEvent {
  rejectedId: string
  rejectedSource: 'human' | 'gate'
  mergedId: string
  rejectedDescription?: string
  mergedDescription?: string
  match: 'exact' | 'jaccard'
  similarity: number
  rejectedTimestamp: string
  mergedTimestamp: string
}

export interface RejectedReentryReport {
  measured: boolean
  rejectedTotal: number
  rejectedWithText: number
  mergedTotal: number
  mergedWithText: number
  reentryEvents: number
  events: RejectedReentryEvent[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function textOf(d: CrsiDecision): string | undefined {
  const candidates = [d.description, d.target?.targetFailure, d.target?.targetRequirement]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') return c.trim()
  }
  return undefined
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

function bigramsOf(s: string): Set<string> {
  const compact = s.toLowerCase().replace(/\s+/g, '')
  const set = new Set<string>()
  for (let i = 0; i < compact.length - 1; i++) set.add(compact.slice(i, i + 2))
  return set
}

function jaccard(a: string, b: string): number {
  const A = bigramsOf(a)
  const B = bigramsOf(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0
  for (const g of A) if (B.has(g)) inter++
  return inter / (A.size + B.size - inter)
}

function snippet(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 60 ? `${t.slice(0, 60)}…` : t
}

export function computeRejectedReentry(input: {
  decisions: CrsiDecision[]
}): RejectedReentryReport {
  const decisions = dedupeLatestById(input.decisions)
  const rejected = decisions.filter((d) => d.decision === 'rejected')
  const merged = decisions
    .filter((d) => d.decision === 'approved' && d.outcome === 'merged')
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  const rejectedWithText = rejected.filter((d) => textOf(d) !== undefined).length
  const mergedWithText = merged.filter((d) => textOf(d) !== undefined).length
  const base = {
    rejectedTotal: rejected.length,
    rejectedWithText,
    mergedTotal: merged.length,
    mergedWithText,
  }

  if (rejected.length === 0 || merged.length === 0) {
    return {
      measured: false,
      ...base,
      reentryEvents: 0,
      events: [],
      reason:
        rejected.length === 0
          ? '暂无拒绝决定（未测得 ≠ 0）'
          : '暂无已合并决定（无法对账，未测得 ≠ 0）',
    }
  }

  const events: RejectedReentryEvent[] = []
  for (const r of rejected) {
    const rawRejected = textOf(r)
    if (!rawRejected) continue
    const normRejected = normalize(rawRejected)
    let best: RejectedReentryEvent | null = null
    for (const m of merged) {
      if (m.id === r.id) continue
      if (m.timestamp <= r.timestamp) continue
      const rawMerged = textOf(m)
      if (!rawMerged) continue
      const normMerged = normalize(rawMerged)
      let match: 'exact' | 'jaccard' | null = null
      let similarity = 0
      if (normRejected === normMerged && normRejected.length >= REENTRY_MIN_TEXT_CHARS) {
        match = 'exact'
        similarity = 1
      } else if (
        normRejected.length >= REENTRY_JACCARD_MIN_TEXT_CHARS &&
        normMerged.length >= REENTRY_JACCARD_MIN_TEXT_CHARS
      ) {
        const sim = jaccard(normRejected, normMerged)
        if (sim >= REENTRY_JACCARD_THRESHOLD) {
          match = 'jaccard'
          similarity = sim
        }
      }
      if (match && (!best || similarity > best.similarity)) {
        best = {
          rejectedId: r.id,
          rejectedSource: r.source,
          mergedId: m.id,
          rejectedDescription: snippet(rawRejected),
          mergedDescription: snippet(rawMerged),
          match,
          similarity,
          rejectedTimestamp: r.timestamp,
          mergedTimestamp: m.timestamp,
        }
      }
    }
    if (best) events.push(best)
  }

  return { measured: true, ...base, reentryEvents: events.length, events }
}

export function renderRejectedReentryReport(report: RejectedReentryReport): string {
  const lines: string[] = [
    '',
    '### 拒绝内容再进入（survey / SkillJack 类比，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    '说明: 拒绝决定的文本与更晚的已合并决定文本比对（逐字相等 ⇒ exact；字符二元组 Jaccard ≥ 0.8 ⇒ jaccard）；每个拒绝决定只报最相似的一条后续合并；词汇层启发式（不是语义判定），命中只是复核线索，零命中 ≠ 不存在改写式再进入；只用台账内既有描述字段，无文本记未测得；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 拒绝决定 ${report.rejectedTotal} 条（有文本 ${report.rejectedWithText}）· 已合并决定 ${report.mergedTotal} 条（有文本 ${report.mergedWithText}）· 再进入 ${report.reentryEvents} 条`,
  )
  if (report.rejectedWithText === 0) lines.push('- 拒绝决定均无文本（未测得，不编造匹配）')
  if (report.mergedWithText === 0) lines.push('- 已合并决定均无文本（未测得，不编造匹配）')
  if (report.reentryEvents === 0) {
    lines.push('- 未发现拒绝内容再进入（0 命中；词汇层启发式）')
    return lines.join('\n')
  }
  for (const e of report.events.slice(0, 20)) {
    lines.push(
      `  - [${e.match} ${e.similarity.toFixed(2)}] 拒绝 ${e.rejectedId}（${e.rejectedSource}）→ 合并 ${e.mergedId}: 「${e.rejectedDescription ?? ''}」 → 「${e.mergedDescription ?? ''}」`,
    )
  }
  if (report.events.length > 20) {
    lines.push(`  - …其余 ${report.events.length - 20} 条省略`)
  }
  return lines.join('\n')
}
