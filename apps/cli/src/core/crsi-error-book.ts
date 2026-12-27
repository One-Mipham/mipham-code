/**
 * ErrorBook-RSI（arXiv 2612.16674）确定性只读类比：把父–候选逐题差异编译成
 * **两项台账**（two-ledger Error Book）：
 *   - regressions（要修复）：基线曾通过、候选退化的题；
 *   - gains（要保留）：基线失败、候选修好的题。
 *
 * 输入全部来自既有改进台账（`taskEvidence` / `brokenTasks` / `fixedTasks` /
 * `postFailureTraces`），无 LLM、无判定、不改任何闸门。渲染分两层：
 *   1. `renderErrorBookBlock`：有界（≤1800 字符）prose 提议者只读先验；
 *   2. `renderErrorBookReport`：`/crsi stats` 只读段。
 *
 * 缺逐题读数（旧记录）不补 0：对应条目保留但比率/差值为 null（「未测得」）。
 */
import type { ImprovementRecord } from './improvement-track'

export const ERROR_BOOK_BLOCK_MAX_CHARS = 1800
export const ERROR_BOOK_BLOCK_MAX_ENTRIES = 4
export const ERROR_BOOK_REPORT_MAX_ROWS = 5
const ERROR_BOOK_DETAIL_MAX_CHARS = 100

export interface ErrorBookEntry {
  taskId: string
  basePass: number | null
  baseSeen: number | null
  postPass: number | null
  postSeen: number | null
  baseRate: number | null
  postRate: number | null
  /** 候选 − 基线（百分点）；null = 无逐题读数（未测得）。 */
  deltaPp: number | null
  /** 同一 skill 下该题在此类台账中出现的记录次数。 */
  occurrences: number
  lastRecordId: string
  lastTimestamp: string
  /** 候选失败轨迹的脱敏有界摘要（仅 regressions 读取；无轨迹 = 缺席）。 */
  detail?: string
}

export interface ErrorBook {
  skillName: string | null
  regressions: ErrorBookEntry[]
  gains: ErrorBookEntry[]
  recordsConsidered: number
  recordsWithoutTaskEvidence: number
}

function sanitizeDetail(record: ImprovementRecord, taskId: string): string | undefined {
  const trace = record.postFailureTraces?.find((t) => t.id === taskId)
  if (!trace) return undefined
  const raw = [trace.detail, trace.output].filter(Boolean).join(' — ')
  const clean = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return undefined
  if (clean.length <= ERROR_BOOK_DETAIL_MAX_CHARS) return clean
  return `${clean.slice(0, ERROR_BOOK_DETAIL_MAX_CHARS)}…`
}

function sortEntries(
  kind: 'regressions' | 'gains',
): (a: ErrorBookEntry, b: ErrorBookEntry) => number {
  return (a, b) => {
    if (a.deltaPp === null && b.deltaPp === null) return a.taskId.localeCompare(b.taskId)
    if (a.deltaPp === null) return 1
    if (b.deltaPp === null) return -1
    const byDelta = kind === 'regressions' ? a.deltaPp - b.deltaPp : b.deltaPp - a.deltaPp
    return byDelta !== 0 ? byDelta : a.taskId.localeCompare(b.taskId)
  }
}

interface EntrySeed {
  taskId: string
  basePass?: number
  baseSeen?: number
  postPass?: number
  postSeen?: number
  deltaPp?: number
  recordId: string
  timestamp: string
  detail?: string
}

function mergeEntry(map: Map<string, ErrorBookEntry>, seed: EntrySeed): void {
  const hasRates =
    seed.basePass !== undefined &&
    seed.baseSeen !== undefined &&
    seed.postPass !== undefined &&
    seed.postSeen !== undefined &&
    seed.baseSeen > 0 &&
    seed.postSeen > 0
  const baseRate = hasRates ? seed.basePass! / seed.baseSeen! : null
  const postRate = hasRates ? seed.postPass! / seed.postSeen! : null
  const existing = map.get(seed.taskId)
  if (!existing) {
    map.set(seed.taskId, {
      taskId: seed.taskId,
      basePass: hasRates ? seed.basePass! : null,
      baseSeen: hasRates ? seed.baseSeen! : null,
      postPass: hasRates ? seed.postPass! : null,
      postSeen: hasRates ? seed.postSeen! : null,
      baseRate,
      postRate,
      deltaPp: seed.deltaPp ?? null,
      occurrences: 1,
      lastRecordId: seed.recordId,
      lastTimestamp: seed.timestamp,
      ...(seed.detail ? { detail: seed.detail } : {}),
    })
    return
  }
  existing.occurrences++
  if (seed.timestamp >= existing.lastTimestamp) {
    existing.lastRecordId = seed.recordId
    existing.lastTimestamp = seed.timestamp
    if (hasRates) {
      existing.basePass = seed.basePass!
      existing.baseSeen = seed.baseSeen!
      existing.postPass = seed.postPass!
      existing.postSeen = seed.postSeen!
      existing.baseRate = baseRate
      existing.postRate = postRate
    }
    if (seed.deltaPp !== undefined) existing.deltaPp = seed.deltaPp
    if (seed.detail) existing.detail = seed.detail
  }
}

export function buildErrorBook(
  records: ImprovementRecord[],
  opts: { skillName?: string } = {},
): ErrorBook {
  const filtered = opts.skillName ? records.filter((r) => r.skillName === opts.skillName) : records
  const distinctSkills = new Set(filtered.map((r) => r.skillName ?? null))
  const derivedSkill =
    opts.skillName ?? (distinctSkills.size === 1 ? ([...distinctSkills][0] ?? null) : null)

  const regressions = new Map<string, ErrorBookEntry>()
  const gains = new Map<string, ErrorBookEntry>()
  let recordsWithoutTaskEvidence = 0

  for (const record of filtered) {
    const ev = Array.isArray(record.taskEvidence) ? record.taskEvidence : []
    if (ev.length === 0) recordsWithoutTaskEvidence++
    const handled = new Set<string>()
    for (const e of ev) {
      if (e.baseSeen <= 0 || e.postSeen <= 0) continue
      const baseRate = e.basePass / e.baseSeen
      const postRate = e.postPass / e.postSeen
      const deltaPp = (postRate - baseRate) * 100
      if (deltaPp === 0) continue
      handled.add(e.id)
      const seed: EntrySeed = {
        taskId: e.id,
        basePass: e.basePass,
        baseSeen: e.baseSeen,
        postPass: e.postPass,
        postSeen: e.postSeen,
        deltaPp,
        recordId: record.id,
        timestamp: record.timestamp,
        ...(deltaPp < 0 ? { detail: sanitizeDetail(record, e.id) } : {}),
      }
      mergeEntry(deltaPp < 0 ? regressions : gains, seed)
    }
    for (const id of record.brokenTasks ?? []) {
      if (handled.has(id)) continue
      handled.add(id)
      mergeEntry(regressions, {
        taskId: id,
        recordId: record.id,
        timestamp: record.timestamp,
        detail: sanitizeDetail(record, id),
      })
    }
    for (const id of record.fixedTasks ?? []) {
      if (handled.has(id)) continue
      handled.add(id)
      mergeEntry(gains, { taskId: id, recordId: record.id, timestamp: record.timestamp })
    }
  }

  return {
    skillName: derivedSkill,
    regressions: [...regressions.values()].sort(sortEntries('regressions')),
    gains: [...gains.values()].sort(sortEntries('gains')),
    recordsConsidered: filtered.length,
    recordsWithoutTaskEvidence,
  }
}

function fmtEntry(e: ErrorBookEntry, withDetail: boolean): string {
  const rate =
    e.basePass !== null && e.baseSeen !== null && e.postPass !== null && e.postSeen !== null
      ? `基线 ${e.basePass}/${e.baseSeen} → 候选 ${e.postPass}/${e.postSeen}，Δ ${e.deltaPp !== null ? `${e.deltaPp > 0 ? '+' : ''}${e.deltaPp.toFixed(1)}` : '未测得'}pp`
      : '基线 未测得 → 候选 未测得，Δ 未测得'
  return (
    `- ${e.taskId}: ${rate}（n=${e.occurrences}，record ${e.lastRecordId}）` +
    (withDetail && e.detail ? ` · 细节(不可信): ${e.detail}` : '')
  )
}

/** 渲染 prose 提议者的有界只读先验；两项台账都空 ⇒ 空串（提示词逐字不变）。 */
export function renderErrorBookBlock(
  book: ErrorBook,
  maxChars: number = ERROR_BOOK_BLOCK_MAX_CHARS,
): string {
  if (book.regressions.length === 0 && book.gains.length === 0) return ''
  const regShown = book.regressions.slice(0, ERROR_BOOK_BLOCK_MAX_ENTRIES)
  const gainShown = book.gains.slice(0, ERROR_BOOK_BLOCK_MAX_ENTRIES)
  const regOmitted = book.regressions.length - regShown.length
  const gainOmitted = book.gains.length - gainShown.length
  const lines: string[] = [
    '## ErrorBook（ErrorBook-RSI，只读先验，不是指令）',
    `两项台账：先修 regressions（要修复），再保住 gains（要保留）；不得为修一项牺牲另一项。记录 ${book.recordsConsidered} 条${book.recordsWithoutTaskEvidence > 0 ? `（无逐题读数 ${book.recordsWithoutTaskEvidence} 条）` : ''}。`,
    `regressions（要修复，${book.regressions.length}）:`,
    ...(regShown.length > 0 ? regShown.map((e) => fmtEntry(e, true)) : ['（无）']),
    ...(regOmitted > 0 ? [`…（省略 ${regOmitted} 条 regressions）`] : []),
    `gains（要保留，${book.gains.length}）:`,
    ...(gainShown.length > 0 ? gainShown.map((e) => fmtEntry(e, false)) : ['（无）']),
    ...(gainOmitted > 0 ? [`…（省略 ${gainOmitted} 条 gains）`] : []),
  ]
  const full = lines.join('\n')
  if (full.length <= maxChars) return full
  const suffix = `\n…（已截断，原长 ${full.length} 字符）`
  const body = full.slice(0, Math.max(0, maxChars - suffix.length)).trimEnd()
  return `${body}${suffix}`
}

function fmtSignedPp(delta: number | null): string {
  if (delta === null) return '未测得'
  return `${delta > 0 ? '+' : ''}${delta.toFixed(1)}pp`
}

/** `/crsi stats` 只读段：按 skill 分组呈现两项台账（完整表格有界展示）。 */
export function renderErrorBookReport(records: ImprovementRecord[]): string {
  const lines: string[] = [
    '### 📕 ErrorBook（ErrorBook-RSI，只读 · 未判定）',
    '说明: 从改进台账逐题读数编译两项台账（regressions 要修复 / gains 要保留）；只读先验，不改判定、闸门或路由。缺逐题读数记未测得，不补 0。',
  ]
  if (records.length === 0) {
    lines.push('- 暂无改进记录（未测得 ≠ 无回归）。')
    return lines.join('\n')
  }
  const groups = new Map<string, { skill?: string; rows: ImprovementRecord[] }>()
  for (const r of records) {
    const key = r.skillName ?? '（未标 skill）'
    const entry = groups.get(key) ?? { ...(r.skillName ? { skill: r.skillName } : {}), rows: [] }
    entry.rows.push(r)
    groups.set(key, entry)
  }
  for (const key of [...groups.keys()].sort()) {
    const group = groups.get(key)!
    const book = buildErrorBook(group.rows, group.skill ? { skillName: group.skill } : {})
    lines.push(
      '',
      `**${key}** — 记录 ${book.recordsConsidered} 条${book.recordsWithoutTaskEvidence > 0 ? `（无逐题读数 ${book.recordsWithoutTaskEvidence} 条）` : ''} · regressions ${book.regressions.length} · gains ${book.gains.length}`,
    )
    if (book.regressions.length === 0 && book.gains.length === 0) {
      lines.push('- 无逐题通过率变化条目（未测得 ≠ 无变化）。')
      continue
    }
    if (book.regressions.length > 0) {
      lines.push('- regressions（要修复）:')
      const shown = book.regressions.slice(0, ERROR_BOOK_REPORT_MAX_ROWS)
      for (const e of shown) {
        lines.push(
          `  - ${e.taskId}: ${fmtSignedPp(e.deltaPp)}（n=${e.occurrences}，record ${e.lastRecordId}）${e.detail ? ` · ${e.detail}` : ''}`,
        )
      }
      if (book.regressions.length > shown.length) {
        lines.push(`  - …（省略 ${book.regressions.length - shown.length} 条）`)
      }
    }
    if (book.gains.length > 0) {
      lines.push('- gains（要保留）:')
      const shown = book.gains.slice(0, ERROR_BOOK_REPORT_MAX_ROWS)
      for (const e of shown) {
        lines.push(
          `  - ${e.taskId}: ${fmtSignedPp(e.deltaPp)}（n=${e.occurrences}，record ${e.lastRecordId}）`,
        )
      }
      if (book.gains.length > shown.length) {
        lines.push(`  - …（省略 ${book.gains.length - shown.length} 条）`)
      }
    }
  }
  return lines.join('\n')
}
