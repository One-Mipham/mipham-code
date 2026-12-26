/**
 * retained 实体时效元数据（论文 arXiv 2611 §6.2 / §9.3 引 Zep，只读报告 + 显式事件写侧）。
 *
 * 把保留经验库的三类实体统一到一份「有效期」视图里：
 *   - lesson：`crsi-lessons.md` 的教训条（id = `revocationKey(title, suggestion)`）；
 *   - rule：`MANAGED_RULES` 的受管理规则（id = rule.id）；
 *   - rubric：`rubrics.jsonl` 的行为 rubric（id = rubric.id）。
 *
 * 每条实体带 `validFrom` / `validTo` / `supersededBy` / `lastValidatedAt`：
 *   - `validFrom` 派生自现有台账（教训：常驻快照 firstSeenAt；rubric：createdAt；规则未知 ⇒
 *     等待首次 `--sync` 观测）或显式事件；
 *   - `validTo` / `supersededBy` 来自 `validity.jsonl` 事件；教训还并入撤回台账（`revoked.jsonl`
 *     的 `at` 视为一次 invalidated）；
 *   - `lastValidatedAt` 取几路验证时钟的最大值：教训复核确认（reviews.jsonl）、
 *     retention-loo 实测（verdict ≠ unmeasured）、rubric 实现结果为 improved/merged、
 *     显式 `--validate`。
 *
 * 「作废而非删除」（Zep validity interval）：`--invalidate` / `--supersede` 只关闭当前区间
 * （validTo [+ supersededBy]），事件 append-only、旧区间保留，不删任何记录。
 * 落地侧：rubric 检索跳过已关闭项（见 crsi-rubrics.ts）；教训注入块跳过已关闭项
 * （producer `loadAlwaysOnLessonsBlock` / instructions）；规则需显式改 `enabled`（metadata
 * 只记录、不替人停规则）。
 *
 * 本模块只在 `--sync` / `--validate` / `--invalidate` / `--supersede` 时写台账；
 * 默认报告与 `/crsi stats` 段只读。
 */
import { readRubrics } from './crsi-rubrics'
import { MANAGED_RULES } from './crsi-managed-rules'
import { extractCrsiLessonSummaries } from './crsi-producer'
import { revocationKey } from './crsi-lesson-key'
import {
  readResidentSnapshot,
  readRevoked,
  type RevokedLesson,
  type SnapshotEntry,
} from './crsi-revocation'
import { loadReviews, type ReviewRecord } from './crsi-review'
import { readRetentionLooRecords, type RetentionLooRecord } from './crsi-retention-loo'
import {
  appendValidityEvents,
  applyValidityEvents,
  entityKey,
  isRetainedEntityKind,
  readValidityEvents,
  validityPath,
  type EntityValidity,
  type RetainedEntityKind,
  type ValidityEvent,
  type ValidityInterval,
} from './crsi-validity-events'

export type { RetainedEntityKind, ValidityEvent, ValidityInterval }

export interface RetainedRuleInput {
  id: string
  title?: string
}

export interface RetainedRubricRealizationInput {
  outcome?: string
  timestamp?: string
}

export interface RetainedRubricInput {
  id: string
  title?: string
  createdAt?: string
  realizations?: readonly RetainedRubricRealizationInput[]
}

export interface ValiditySources {
  lessonsContent: string
  rules?: readonly RetainedRuleInput[]
  rubrics?: readonly RetainedRubricInput[]
  snapshot?: readonly SnapshotEntry[]
  reviews?: ReadonlyMap<string, ReviewRecord>
  revoked?: readonly RevokedLesson[]
  events?: readonly ValidityEvent[]
  retentionRecords?: readonly RetentionLooRecord[]
}

export interface RetainedValidityRow {
  kind: RetainedEntityKind
  id: string
  title: string
  /** 当前是否还在对应库来源里（教训文件 / MANAGED_RULES / rubrics.jsonl）。 */
  inLibrary: boolean
  /** 最后一个区间仍开（无 validTo）。 */
  current: boolean
  intervals: ValidityInterval[]
  validFrom?: string
  validTo?: string
  supersededBy?: string
  lastValidatedAt?: string
}

export interface ValiditySummaryCounts {
  current: Record<RetainedEntityKind, number>
  history: Record<RetainedEntityKind, number>
  superseded: number
  validated: number
  total: number
}

export interface ValidityReport {
  rows: RetainedValidityRow[]
  summary: ValiditySummaryCounts
}

const RUBRIC_VALIDATED_OUTCOMES: ReadonlySet<string> = new Set(['improved', 'merged'])

function defaultRubrics(): RetainedRubricInput[] {
  return readRubrics().map((r) => ({
    id: r.id,
    title: r.desiredBehavior,
    ...(r.createdAt ? { createdAt: r.createdAt } : {}),
    realizations: r.realizations.map((x) => ({
      ...(x.outcome ? { outcome: x.outcome } : {}),
      ...(x.timestamp ? { timestamp: x.timestamp } : {}),
    })),
  }))
}

function bumpValidated(meta: EntityValidity, at: string | undefined): void {
  if (!at) return
  if (!meta.lastValidatedAt || at > meta.lastValidatedAt) meta.lastValidatedAt = at
}

function ensureEntity(
  map: Map<string, EntityValidity>,
  kind: RetainedEntityKind,
  id: string,
  title: string | undefined,
): EntityValidity {
  const key = entityKey(kind, id)
  let meta = map.get(key)
  if (!meta) {
    meta = { kind, id, title: title || id, intervals: [], current: false }
    map.set(key, meta)
  }
  if (title) meta.title = title
  return meta
}

function retentionLessons(records: readonly RetentionLooRecord[]): RetentionLooRecord[] {
  return [...records].sort((a, b) =>
    a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
  )
}

/**
 * 由磁盘/既有台账派生完整时效视图。纯函数（所有来源可注入，未注入的才读盘）。
 */
export function buildRetainedValidity(sources: ValiditySources): ValidityReport {
  const events = sources.events ?? readValidityEvents()
  const snapshot = sources.snapshot ?? readResidentSnapshot()
  const reviews = sources.reviews ?? loadReviews()
  const revoked = sources.revoked ?? readRevoked()
  const retention = retentionLessons(sources.retentionRecords ?? readRetentionLooRecords())
  const rules = sources.rules ?? MANAGED_RULES.map((r) => ({ id: r.id, title: r.toolName }))
  const rubrics = sources.rubrics ?? defaultRubrics()

  const map = applyValidityEvents(events)
  const snapshotByKey = new Map(snapshot.map((e) => [e.key, e] as const))
  const inLibrary = new Set<string>()

  // ── lessons：当前文件 + 撤回台账历史 ──
  const currentLessonKeys = new Set<string>()
  for (const summary of extractCrsiLessonSummaries(sources.lessonsContent)) {
    const key = revocationKey(summary.title, summary.suggestion)
    currentLessonKeys.add(key)
    inLibrary.add(entityKey('lesson', key))
    const meta = ensureEntity(map, 'lesson', key, summary.title)
    if (meta.intervals.length === 0) {
      const firstSeenAt = snapshotByKey.get(key)?.firstSeenAt
      meta.intervals.push(firstSeenAt ? { validFrom: firstSeenAt } : {})
    }
    bumpValidated(meta, reviews.get(key)?.at)
    for (const rec of retention) {
      for (const reading of rec.lessons ?? []) {
        if (reading.id === key && reading.verdict !== 'unmeasured')
          bumpValidated(meta, rec.timestamp)
      }
    }
  }
  for (const rev of revoked) {
    if (!rev.key || currentLessonKeys.has(rev.key)) continue
    const meta = ensureEntity(map, 'lesson', rev.key, rev.title)
    if (meta.intervals.length === 0) {
      meta.intervals.push({ validTo: rev.at, reason: 'revoked' })
    } else {
      const last = meta.intervals[meta.intervals.length - 1]!
      if (last.validTo === undefined) last.validTo = rev.at
    }
    bumpValidated(meta, reviews.get(rev.key)?.at)
    for (const rec of retention) {
      for (const reading of rec.lessons ?? []) {
        if (reading.id === rev.key && reading.verdict !== 'unmeasured') {
          bumpValidated(meta, rec.timestamp)
        }
      }
    }
  }

  // ── rules：受管理规则（运行时 enabled 另有人管，这里只记元数据） ──
  for (const rule of rules) {
    inLibrary.add(entityKey('rule', rule.id))
    const meta = ensureEntity(map, 'rule', rule.id, rule.title)
    if (meta.intervals.length === 0) meta.intervals.push({})
    for (const rec of retention) {
      for (const reading of rec.rules ?? []) {
        if (reading.id === rule.id && reading.verdict !== 'unmeasured') {
          bumpValidated(meta, rec.timestamp)
        }
      }
    }
  }

  // ── rubrics：存储库（createdAt 作 validFrom；improved/merged 实现作一次验证） ──
  for (const rubric of rubrics) {
    inLibrary.add(entityKey('rubric', rubric.id))
    const meta = ensureEntity(map, 'rubric', rubric.id, rubric.title)
    if (meta.intervals.length === 0) {
      meta.intervals.push(rubric.createdAt ? { validFrom: rubric.createdAt } : {})
    }
    for (const realization of rubric.realizations ?? []) {
      if (
        realization.timestamp &&
        realization.outcome &&
        RUBRIC_VALIDATED_OUTCOMES.has(realization.outcome)
      ) {
        bumpValidated(meta, realization.timestamp)
      }
    }
  }

  const rows: RetainedValidityRow[] = [...map.values()].map((meta) => {
    const last = meta.intervals[meta.intervals.length - 1]
    const current = meta.intervals.length > 0 && last?.validTo === undefined
    return {
      kind: meta.kind,
      id: meta.id,
      title: meta.title,
      inLibrary: inLibrary.has(entityKey(meta.kind, meta.id)),
      current,
      intervals: meta.intervals.map((x) => ({ ...x })),
      ...(last?.validFrom ? { validFrom: last.validFrom } : {}),
      ...(last && last.validTo !== undefined ? { validTo: last.validTo } : {}),
      ...(last?.supersededBy ? { supersededBy: last.supersededBy } : {}),
      ...(meta.lastValidatedAt ? { lastValidatedAt: meta.lastValidatedAt } : {}),
    }
  })

  const kindOrder: Record<RetainedEntityKind, number> = { lesson: 0, rule: 1, rubric: 2 }
  rows.sort(
    (a, b) =>
      kindOrder[a.kind] - kindOrder[b.kind] ||
      (a.current === b.current ? 0 : a.current ? -1 : 1) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  )

  const summary: ValiditySummaryCounts = {
    current: { lesson: 0, rule: 0, rubric: 0 },
    history: { lesson: 0, rule: 0, rubric: 0 },
    superseded: 0,
    validated: 0,
    total: rows.length,
  }
  for (const row of rows) {
    if (row.current) summary.current[row.kind] += 1
    else summary.history[row.kind] += 1
    if (row.supersededBy) summary.superseded += 1
    if (row.lastValidatedAt) summary.validated += 1
  }
  return { rows, summary }
}

// ── 写侧：观测同步 ──

export interface ValiditySyncResult {
  reported: number
  observed: number
  invalidated: number
  written: boolean
}

/**
 * 观测当前库并补齐时效台账：
 *   - 库里出现但台账从未记过的实体 → 追加 `observed`（带已知 validFrom）；
 *   - 台账里 open、但已不在库里的实体 → 追加 `invalidated`（教训优先用撤回台账的 at）。
 * 不删除任何旧记录；不对账本外实体猜 supersededBy（需显式 `--supersede`）。
 */
export function syncValidity(
  sources: ValiditySources,
  opts: { now?: string; path?: string } = {},
): ValiditySyncResult {
  const path = opts.path ?? validityPath()
  const events = sources.events ?? readValidityEvents(path)
  const revoked = sources.revoked ?? readRevoked()
  const report = buildRetainedValidity({ ...sources, events, revoked })
  const map = applyValidityEvents(events)
  const at = opts.now ?? new Date().toISOString()
  const libraryKeys = new Set(
    report.rows.filter((r) => r.inLibrary).map((r) => entityKey(r.kind, r.id)),
  )
  const revokedAtByKey = new Map(revoked.map((r) => [r.key, r.at] as const))
  const toAppend: ValidityEvent[] = []
  let observed = 0
  let invalidated = 0

  for (const row of report.rows) {
    if (!row.inLibrary) continue
    if (map.has(entityKey(row.kind, row.id))) continue
    toAppend.push({
      at,
      kind: row.kind,
      id: row.id,
      event: 'observed',
      title: row.title,
      ...(row.validFrom ? { validFrom: row.validFrom } : {}),
    })
    observed += 1
  }
  for (const meta of map.values()) {
    const key = entityKey(meta.kind, meta.id)
    if (!meta.current || libraryKeys.has(key)) continue
    const closeAt = meta.kind === 'lesson' ? revokedAtByKey.get(meta.id) || at : at
    toAppend.push({
      at: closeAt,
      kind: meta.kind,
      id: meta.id,
      event: 'invalidated',
      title: meta.title,
      reason: 'no longer in library (sync)',
    })
    invalidated += 1
  }

  if (toAppend.length === 0) return { reported: 0, observed, invalidated, written: true }
  const written = appendValidityEvents(toAppend, path)
  return { reported: toAppend.length, observed, invalidated, written }
}

// ── 选择器解析（供 --validate / --invalidate / --supersede 使用） ──

export function shortValidityId(id: string): string {
  return id.length <= 16 ? id : id.slice(0, 12)
}

export type ResolveEntitySelectorResult =
  { ok: true; row: RetainedValidityRow } | { ok: false; error: string }

function selectorMatches(
  rows: readonly RetainedValidityRow[],
  input: string,
  kind?: RetainedEntityKind,
) {
  const pool = kind ? rows.filter((r) => r.kind === kind) : rows
  const exact = pool.filter((r) => r.id === input)
  if (exact.length === 1) return { ok: true as const, row: exact[0]! }
  if (exact.length > 1) {
    return {
      ok: false as const,
      error: `匹配多个实体：${exact
        .slice(0, 3)
        .map((r) => `${r.kind}:${shortValidityId(r.id)}`)
        .join(', ')}`,
    }
  }
  if (input.length < 4) return { ok: false as const, error: 'id 前缀至少 4 个字符' }
  const prefix = pool.filter((r) => r.id.startsWith(input))
  if (prefix.length === 1) return { ok: true as const, row: prefix[0]! }
  if (prefix.length > 1) {
    return {
      ok: false as const,
      error: `匹配多个实体：${prefix
        .slice(0, 3)
        .map((r) => `${r.kind}:${shortValidityId(r.id)}`)
        .join(', ')}`,
    }
  }
  return { ok: false as const, error: `未找到实体：${input}` }
}

/**
 * 解析实体选择器：`kind:id` / 完整 id / 唯一前缀（≥4 字符）。
 * 前缀可跨 kind（若只命中一个）；命中多个时报错而不是猜。
 */
export function resolveEntitySelector(
  rows: readonly RetainedValidityRow[],
  selector: string,
): ResolveEntitySelectorResult {
  const input = selector.trim()
  if (!input) return { ok: false, error: '缺少实体 id' }
  const colon = input.indexOf(':')
  if (colon > 0) {
    const maybeKind = input.slice(0, colon)
    const rest = input.slice(colon + 1)
    if (isRetainedEntityKind(maybeKind) && rest) {
      return selectorMatches(rows, rest, maybeKind)
    }
  }
  return selectorMatches(rows, input)
}

// ── 渲染 ──

const KIND_LABEL: Record<RetainedEntityKind, string> = {
  lesson: '教训',
  rule: '规则',
  rubric: 'rubric',
}

function formatTime(iso: string | undefined): string {
  if (!iso) return '未测得'
  return iso.length >= 16 ? `${iso.slice(0, 16).replace('T', ' ')}` : iso
}

export function formatValidityRow(row: RetainedValidityRow): string {
  const id = shortValidityId(row.id)
  const suffix = row.current
    ? `${row.inLibrary ? '' : ' · 不在当前库（待 --sync 关闭）'}`
    : `${row.inLibrary ? ' · 仍在当前库' : ''}`
  const base =
    `- [${row.kind}] ${id} ${row.title} · ` +
    `validFrom ${formatTime(row.validFrom)} · ` +
    `validTo ${row.current ? '—(open)' : formatTime(row.validTo)}` +
    (row.supersededBy ? ` · supersededBy ${shortValidityId(row.supersededBy)}` : '') +
    (row.lastValidatedAt ? ` · lastValidatedAt ${formatTime(row.lastValidatedAt)}` : '')
  return `${base}${suffix}`
}

const VALIDITY_REPORT_LIMIT = 40

export function renderValidityReport(
  report: ValidityReport,
  limit = VALIDITY_REPORT_LIMIT,
): string {
  const s = report.summary
  const lines: string[] = [
    '## 🕰 retained 实体时效元数据（只读 · 作废而非删除）',
    `当前有效: ${KIND_LABEL.lesson} ${s.current.lesson} · ${KIND_LABEL.rule} ${s.current.rule} · ${KIND_LABEL.rubric} ${s.current.rubric} · ` +
      `历史 ${s.history.lesson + s.history.rule + s.history.rubric}（被取代 ${s.superseded}）· 有 lastValidatedAt ${s.validated} · 共 ${s.total} 条`,
  ]
  const current = report.rows.filter((r) => r.current)
  const history = report.rows.filter((r) => !r.current)

  lines.push('', '当前有效:')
  if (current.length === 0) {
    lines.push('- （无）')
  } else {
    for (const row of current.slice(0, limit)) lines.push(formatValidityRow(row))
    if (current.length > limit) lines.push(`… 另有 ${current.length - limit} 条未列出`)
  }

  lines.push('', '历史（已作废 / 被取代 · 作废而非删除 · 区间与记录保留）:')
  if (history.length === 0) {
    lines.push('- （无）')
  } else {
    for (const row of history.slice(0, limit)) lines.push(formatValidityRow(row))
    if (history.length > limit) lines.push(`… 另有 ${history.length - limit} 条未列出`)
  }

  lines.push(
    '',
    '说明: validFrom/validTo 为 UTC；validTo 缺席（open）= 当前有效；「作废而非删除」= 关闭区间保留旧区间与台账行，不删记录。' +
      'id 可用完整 id、kind:id 或唯一前缀（≥4 字符）。--invalidate / --supersede 只改元数据：rubric 检索与教训注入会跳过已关闭项，规则生效仍需显式改 enabled。',
  )
  return lines.join('\n')
}

export function renderValidityStats(report: ValidityReport): string {
  const s = report.summary
  return [
    '### retained 实体时效元数据（只读 · 作废而非删除）',
    `当前有效: ${KIND_LABEL.lesson} ${s.current.lesson} · ${KIND_LABEL.rule} ${s.current.rule} · ${KIND_LABEL.rubric} ${s.current.rubric} · ` +
      `历史 ${s.history.lesson + s.history.rule + s.history.rubric}（被取代 ${s.superseded}）· 有 lastValidatedAt ${s.validated}`,
    '用 `/crsi validity` 查看逐条 validFrom / validTo / supersededBy / lastValidatedAt。',
  ].join('\n')
}
