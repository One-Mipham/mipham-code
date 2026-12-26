/**
 * retained 实体时效元数据的事件层（`~/.mipham/crsi/validity.jsonl`）。
 *
 * 设计依据：论文 arXiv 2611 §6.2 / §9.3 引 Zep（Rasmussen et al., 2025）——
 * 有效性用**区间**表达（`[validFrom, validTo)`），旧内容「关闭区间并保留历史」
 * 而不是删除。这里把它落到保留经验库的三类实体上：
 *   - `lesson`：`crsi-lessons.md` 的一条教训（id = `revocationKey(title, suggestion)`）；
 *   - `rule`：`MANAGED_RULES` 的一条受管理规则（id = rule.id）；
 *   - `rubric`：`rubrics.jsonl` 的一条行为 rubric（id = rubric.id）。
 *
 * 本文件是**叶模块**（只依赖 paths / regular-file）：producer、instructions、
 * rubrics、crsi-validity 都读它，避免 import 环。
 *
 * 事件（append-only，0600）：
 *   - `observed`    ：实体进入保留库；`validFrom` 可携带已知起点（firstSeenAt / createdAt），
 *                     缺席则取该事件时刻（首次观测下界）。
 *   - `validated`   ：一次验证（复核确认 / retention-loo 实测 / rubric improved 实现 / 显式 --validate）。
 *   - `invalidated` ：关闭当前区间（validTo = at）。
 *   - `superseded`  ：关闭当前区间并记 `supersededBy`（被新实体取代）。
 *
 * 回放规则：同一实体可有多段区间（关闭后可被重新 observed 开启新区间）；「作废而非删除」
 * 意味着关闭区间后记录仍在，历史区间完整保留。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'

export type RetainedEntityKind = 'lesson' | 'rule' | 'rubric'

export const RETAINED_ENTITY_KINDS: readonly RetainedEntityKind[] = ['lesson', 'rule', 'rubric']

export function isRetainedEntityKind(value: unknown): value is RetainedEntityKind {
  return value === 'lesson' || value === 'rule' || value === 'rubric'
}

export type ValidityEventType = 'observed' | 'validated' | 'invalidated' | 'superseded'

const VALIDITY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'observed',
  'validated',
  'invalidated',
  'superseded',
])

export interface ValidityEvent {
  at: string
  kind: RetainedEntityKind
  id: string
  event: ValidityEventType
  title?: string
  /** `observed` 可携带已知起点（如 firstSeenAt / createdAt）；缺席 = 以事件时刻起算。 */
  validFrom?: string
  /** `superseded` 的取代者 id。 */
  supersededBy?: string
  reason?: string
}

export interface ValidityInterval {
  validFrom?: string
  /** 缺席 = 当前有效（区间仍开）。 */
  validTo?: string
  supersededBy?: string
  reason?: string
}

export interface EntityValidity {
  kind: RetainedEntityKind
  id: string
  title: string
  /** 按时间顺序的区间列表；旧区间保留（作废而非删除）。 */
  intervals: ValidityInterval[]
  lastValidatedAt?: string
  /** 最后一个区间仍开。 */
  current: boolean
}

export function validityPath(): string {
  return miphamHome('crsi', 'validity.jsonl')
}

export function entityKey(kind: RetainedEntityKind, id: string): string {
  return `${kind}:${id}`
}

function parseValidityEvent(raw: unknown): ValidityEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.at !== 'string' || !obj.at) return null
  if (!isRetainedEntityKind(obj.kind)) return null
  if (typeof obj.id !== 'string' || !obj.id) return null
  if (typeof obj.event !== 'string' || !VALIDITY_EVENT_TYPES.has(obj.event)) return null
  if (obj.event === 'superseded' && (typeof obj.supersededBy !== 'string' || !obj.supersededBy)) {
    return null
  }
  const out: ValidityEvent = {
    at: obj.at,
    kind: obj.kind,
    id: obj.id,
    event: obj.event as ValidityEventType,
  }
  if (typeof obj.title === 'string') out.title = obj.title
  if (typeof obj.validFrom === 'string' && obj.validFrom) out.validFrom = obj.validFrom
  if (typeof obj.supersededBy === 'string' && obj.supersededBy) out.supersededBy = obj.supersededBy
  if (typeof obj.reason === 'string') out.reason = obj.reason
  return out
}

/** 读事件台账；坏行跳过（与其它台账同一容错口径）。 */
export function readValidityEvents(path = validityPath()): ValidityEvent[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: ValidityEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = parseValidityEvent(JSON.parse(trimmed))
      if (parsed) out.push(parsed)
    } catch {
      // 坏行跳过
    }
  }
  return out
}

/** 追加事件（0600）。空列表视为成功；路径不是普通文件时返回 false。 */
export function appendValidityEvents(
  events: readonly ValidityEvent[],
  path = validityPath(),
): boolean {
  if (events.length === 0) return true
  mkdirSync(dirname(path), { recursive: true })
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n'
  return appendRegularFileSync(path, payload, { mode: 0o600 })
}

/**
 * 按时间升序回放事件（同时间戳保留输入顺序）。纯函数。
 */
export function applyValidityEvents(events: readonly ValidityEvent[]): Map<string, EntityValidity> {
  const sorted = events
    .map((e, index) => ({ e, index }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.index - b.index))
    .map((x) => x.e)

  const map = new Map<string, EntityValidity>()
  for (const e of sorted) {
    const key = entityKey(e.kind, e.id)
    let meta = map.get(key)
    if (!meta) {
      meta = { kind: e.kind, id: e.id, title: e.title ?? e.id, intervals: [], current: false }
      map.set(key, meta)
    }
    if (e.title) meta.title = e.title
    const last = meta.intervals[meta.intervals.length - 1]

    if (e.event === 'observed') {
      if (!last) {
        meta.intervals.push({ validFrom: e.validFrom ?? e.at })
      } else if (last.validTo === undefined) {
        if (e.validFrom && !last.validFrom) last.validFrom = e.validFrom
      } else {
        // 关闭后重新进入：开启新区间，旧区间保留。
        meta.intervals.push({ validFrom: e.validFrom ?? e.at })
      }
      continue
    }
    if (e.event === 'validated') {
      if (!meta.lastValidatedAt || e.at > meta.lastValidatedAt) meta.lastValidatedAt = e.at
      continue
    }
    // invalidated / superseded
    const close: ValidityInterval = {
      validTo: e.at,
      ...(e.event === 'superseded' && e.supersededBy ? { supersededBy: e.supersededBy } : {}),
      ...(e.reason ? { reason: e.reason } : {}),
    }
    if (!last) {
      meta.intervals.push(close)
    } else if (last.validTo === undefined) {
      Object.assign(last, close)
    } else if (e.event === 'superseded' && e.supersededBy && !last.supersededBy) {
      // 已关闭实体的重复关闭：不新增空区间，只补齐缺失的取代者信息。
      last.supersededBy = e.supersededBy
      if (e.reason && !last.reason) last.reason = e.reason
    } else if (e.reason && !last.reason) {
      last.reason = e.reason
    }
  }
  for (const meta of map.values()) {
    const last = meta.intervals[meta.intervals.length - 1]
    meta.current = meta.intervals.length > 0 && last?.validTo === undefined
  }
  return map
}

/** 某类实体中当前已关闭（作废 / 被取代）的 id 集合。 */
export function closedEntityIds(
  events: readonly ValidityEvent[],
  kind: RetainedEntityKind,
): Set<string> {
  const out = new Set<string>()
  for (const meta of applyValidityEvents(events).values()) {
    if (meta.kind === kind && !meta.current) out.add(meta.id)
  }
  return out
}

/** 从台账读已关闭的教训键 —— 注入侧据此跳过「作废但仍在文件里」的教训。空台账 ⇒ 空集。 */
export function closedLessonKeys(path = validityPath()): Set<string> {
  return closedEntityIds(readValidityEvents(path), 'lesson')
}

/** 从台账读已关闭的 rubric id —— 检索侧据此跳过作废 rubric（记录仍留在 rubrics.jsonl）。 */
export function closedRubricIds(path = validityPath()): Set<string> {
  return closedEntityIds(readValidityEvents(path), 'rubric')
}
