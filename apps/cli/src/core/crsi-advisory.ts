/**
 * CRSI 建议性评审轮次记录（N5，advisory · 非闸门 · 只读裁定）。
 *
 * 记录「第几轮、对哪个目标、评审说了什么」——只进台账、只展示，**不参与**批准/拒绝/
 * 任何闸门判定。目标 id 可以是决定 id / 记录 id / proposal id（调用方给什么记什么）。
 * 轮次按 targetId 自动递增；append-only、0600，坏行跳过。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'

export const ADVISORY_TARGET_MAX = 200
export const ADVISORY_NOTE_MAX = 600
export const ADVISORY_REVIEWER_MAX = 80
export const MAX_ADVISORY_ROWS = 15

export interface AdvisoryReview {
  id: string
  targetId: string
  round: number
  note: string
  reviewer: string
  at: string
}

export interface AdvisoryTargetSummary {
  targetId: string
  rounds: number
  latestRound: number
  latestNote: string
  latestAt: string
}

export function advisoryReviewsPath(): string {
  return miphamHome('crsi', 'advisory-reviews.jsonl')
}

function bound(text: string, max: number): string {
  return text.trim().slice(0, max)
}

export function loadAdvisoryReviews(path = advisoryReviewsPath()): AdvisoryReview[] {
  const raw = readRegularFileSync(path) ?? ''
  const out: AdvisoryReview[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as Partial<AdvisoryReview>
      if (typeof parsed.targetId !== 'string' || !parsed.targetId.trim()) continue
      if (
        typeof parsed.round !== 'number' ||
        !Number.isFinite(parsed.round) ||
        parsed.round <= 0 ||
        !Number.isInteger(parsed.round)
      ) {
        continue
      }
      if (typeof parsed.note !== 'string') continue
      const targetId = bound(parsed.targetId, ADVISORY_TARGET_MAX)
      const round = parsed.round
      out.push({
        id: typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id : `${targetId}#${round}`,
        targetId,
        round,
        note: bound(parsed.note, ADVISORY_NOTE_MAX),
        reviewer:
          typeof parsed.reviewer === 'string' && parsed.reviewer.trim()
            ? bound(parsed.reviewer, ADVISORY_REVIEWER_MAX)
            : 'advisory',
        at: typeof parsed.at === 'string' ? parsed.at : '',
      })
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/** 追加一轮建议性评审；round 自动 = 该 target 已记录最大轮次 + 1。空目标/空备注 ⇒ null。 */
export function recordAdvisoryReview(
  input: { targetId: string; note: string; reviewer?: string; at?: string },
  opts: { path?: string } = {},
): AdvisoryReview | null {
  const targetId = bound(input.targetId ?? '', ADVISORY_TARGET_MAX)
  const note = bound(input.note ?? '', ADVISORY_NOTE_MAX)
  if (!targetId || !note) return null
  const path = opts.path ?? advisoryReviewsPath()
  const existing = loadAdvisoryReviews(path)
  const maxRound = existing
    .filter((r) => r.targetId === targetId)
    .reduce((m, r) => Math.max(m, r.round), 0)
  const record: AdvisoryReview = {
    id: `${targetId}#${maxRound + 1}`,
    targetId,
    round: maxRound + 1,
    note,
    reviewer: bound(input.reviewer ?? 'advisory', ADVISORY_REVIEWER_MAX) || 'advisory',
    at: input.at ?? new Date().toISOString(),
  }
  try {
    mkdirSync(dirname(path), { recursive: true })
    const ok = appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
    return ok ? record : null
  } catch {
    return null
  }
}

export function reviewsForTarget(reviews: AdvisoryReview[], targetId: string): AdvisoryReview[] {
  return reviews
    .filter((r) => r.targetId === targetId)
    .sort((a, b) => a.round - b.round || a.at.localeCompare(b.at))
}

/** 批准回执上的一行（仅当该目标已有建议性评审记录时返回；只展示、不进闸门）。 */
export function formatAdvisorySummaryLine(
  reviews: AdvisoryReview[],
  targetId: string,
): string | null {
  const list = reviewsForTarget(reviews, targetId)
  if (list.length === 0) return null
  const latest = list[list.length - 1]!
  return (
    `🗒️ 建议性评审（advisory · 不进闸门）: ${list.length} 轮 · 最新第 ${latest.round} 轮: ` +
    `${latest.note.slice(0, 120)}${latest.note.length > 120 ? ' …' : ''}`
  )
}

export function summarizeAdvisory(reviews: AdvisoryReview[]): AdvisoryTargetSummary[] {
  const byTarget = new Map<string, AdvisoryReview[]>()
  for (const r of reviews) {
    const list = byTarget.get(r.targetId) ?? []
    list.push(r)
    byTarget.set(r.targetId, list)
  }
  const out: AdvisoryTargetSummary[] = []
  for (const [targetId, list] of byTarget) {
    const sorted = [...list].sort((a, b) => a.round - b.round || a.at.localeCompare(b.at))
    const latest = sorted[sorted.length - 1]!
    out.push({
      targetId,
      rounds: sorted.length,
      latestRound: latest.round,
      latestNote: latest.note,
      latestAt: latest.at,
    })
  }
  return out.sort(
    (a, b) => b.latestAt.localeCompare(a.latestAt) || a.targetId.localeCompare(b.targetId),
  )
}

/** `/crsi stats` / `/crsi review --advisory` 只读段。 */
export function renderAdvisoryReport(reviews: AdvisoryReview[]): string {
  const lines = ['### 建议性评审轮次（N5 · advisory · 非闸门 · 只读）']
  if (reviews.length === 0) {
    lines.push('暂无建议性评审记录（用 /crsi review --advisory <targetId> <note...> 记录）。')
    lines.push('advisory 只记录，不参与批准 / 拒绝 / 任何闸门判定。')
    return lines.join('\n')
  }
  const summaries = summarizeAdvisory(reviews)
  lines.push(
    `共 ${reviews.length} 轮 · 目标 ${summaries.length} 个（advisory 只记录，不参与批准 / 拒绝 / 任何闸门判定）`,
  )
  for (const s of summaries.slice(0, MAX_ADVISORY_ROWS)) {
    lines.push(
      `- ${s.targetId}: ${s.rounds} 轮 · 最新第 ${s.latestRound} 轮（${s.latestAt || '时间未标'}）: ` +
        `${s.latestNote.slice(0, 140)}${s.latestNote.length > 140 ? ' …' : ''}`,
    )
  }
  if (summaries.length > MAX_ADVISORY_ROWS) {
    lines.push(`… 另有 ${summaries.length - MAX_ADVISORY_ROWS} 个目标未列出`)
  }
  lines.push('只读：advisory 只记录，不参与批准 / 拒绝 / 任何闸门判定。')
  return lines.join('\n')
}
