/**
 * 目标条件台账（E5 / N4，EnvOpt TCR 类比）—— 只读、确定性 join，无 LLM 裁判。
 *
 * 把 decisions / improvements / probation / handoff 四份台账按精确键串起来，回答
 * 「这个目标从提出到落地走到了哪一步」：
 *   planned（有测量无决定）→ rejected / approved-unmeasured / approved-merge-failed
 *   → merged-improved / merged-regressed / merged-inconclusive；孤儿 = 批准且声明
 *   merged 但找不到测量记录（候选 id 非 proposal:/gate: 前缀）。
 * join 键：`decision.id === improvement.id`；probation 按 `proposalId` 或
 * `commitHash`；handoff 按 `sinceCommit === decision.commitHash`。缺失写 `—`，
 * 不推断。只读：不判定、不改 verdict、不进任何闸门。
 */
import {
  normalizeProblemKey,
  type CrsiDecision,
  type CrsiDecisionTarget,
  type ImprovementRecord,
  type ImprovementVerdict,
} from './improvement-track'
import type { ProbationRecord } from './probation'
import type { HandoffRecord } from './crsi-handoff'

export type TargetLedgerStatus =
  | 'planned'
  | 'rejected'
  | 'approved-unmeasured'
  | 'approved-merge-failed'
  | 'merged-improved'
  | 'merged-regressed'
  | 'merged-inconclusive'
  | 'orphan'

export const TARGET_LEDGER_STATUSES: TargetLedgerStatus[] = [
  'planned',
  'rejected',
  'approved-unmeasured',
  'approved-merge-failed',
  'merged-improved',
  'merged-regressed',
  'merged-inconclusive',
  'orphan',
]

export const TARGET_LEDGER_MAX_GROUPS = 10
export const TARGET_LEDGER_MAX_ENTRIES_PER_GROUP = 2

export interface TargetLedgerEntry {
  id: string
  /** 分组键（problemKey 优先，其次目标文本规范化）；缺席 = 无法归组。 */
  problemKey?: string
  target?: CrsiDecisionTarget
  status: TargetLedgerStatus
  decisionId?: string
  recordId?: string
  verdict?: ImprovementVerdict
  deltaMean?: number
  origin?: string
  reason?: string
  timestamp: string
  probation?: { verdict?: ImprovementVerdict; invalidated?: string; commitHash?: string }
  handoff?: { id: string; verdict: string }
}

export interface TargetLedgerGroup {
  key: string
  entries: TargetLedgerEntry[]
}

export interface TargetLedger {
  entries: TargetLedgerEntry[]
  groups: TargetLedgerGroup[]
  counts: Record<TargetLedgerStatus, number>
  total: number
  warnings: string[]
}

function emptyCounts(): Record<TargetLedgerStatus, number> {
  return {
    planned: 0,
    rejected: 0,
    'approved-unmeasured': 0,
    'approved-merge-failed': 0,
    'merged-improved': 0,
    'merged-regressed': 0,
    'merged-inconclusive': 0,
    orphan: 0,
  }
}

function targetFromRecord(record: ImprovementRecord): CrsiDecisionTarget | undefined {
  const target: CrsiDecisionTarget = {
    ...(record.rationale ? { targetFailure: record.rationale } : {}),
    ...(record.predictedDelta !== undefined ? { expectedEffect: record.predictedDelta } : {}),
    ...(record.predictedFixes !== undefined ? { expectedFixes: record.predictedFixes } : {}),
    ...(record.taskEvidence && record.taskEvidence.length > 0
      ? { relevantTaskIds: record.taskEvidence.map((e) => e.id) }
      : {}),
  }
  return Object.keys(target).length > 0 ? target : undefined
}

function entryKey(
  decision: CrsiDecision | undefined,
  record: ImprovementRecord | undefined,
  target: CrsiDecisionTarget | undefined,
): string | undefined {
  const pk = decision?.problemKey ?? record?.problemKey
  if (pk) return normalizeProblemKey(pk)
  const text = target?.targetRequirement ?? target?.targetFailure
  if (text && text.trim() !== '') return normalizeProblemKey(text)
  if (decision?.description) return normalizeProblemKey(decision.description)
  if (record?.rationale) return normalizeProblemKey(record.rationale)
  return undefined
}

/**
 * 构建目标台账。纯函数：输入由调用方注入，不读盘、无副作用。
 * 每条决定/未决定测量各一条 entry；同 id 决定与测量联为一条并带两边链接。
 */
export function buildTargetLedger(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
}): TargetLedger {
  const probations = input.probations ?? []
  const handoffs = input.handoffs ?? []
  const recordsById = new Map(input.records.map((r) => [r.id, r]))
  const matchedRecords = new Set<string>()
  const entries: TargetLedgerEntry[] = []
  const warnings: string[] = []

  const probationFor = (
    id: string,
    commitHash: string | undefined,
  ): TargetLedgerEntry['probation'] | undefined => {
    const matches = probations.filter(
      (p) => p.proposalId === id || (commitHash !== undefined && p.commitHash === commitHash),
    )
    if (matches.length === 0) return undefined
    const p = [...matches].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).at(-1)!
    return {
      ...(p.verdict ? { verdict: p.verdict } : {}),
      ...(p.invalidated ? { invalidated: p.invalidated } : {}),
      ...(p.commitHash ? { commitHash: p.commitHash } : {}),
    }
  }

  const handoffFor = (commitHash: string | undefined): TargetLedgerEntry['handoff'] | undefined => {
    if (!commitHash) return undefined
    const matches = handoffs.filter((h) => h.sinceCommit === commitHash)
    if (matches.length === 0) return undefined
    const h = [...matches].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).at(-1)!
    return { id: h.id, verdict: h.aggregate.verdict }
  }

  for (const decision of input.decisions) {
    const record = recordsById.get(decision.id)
    if (record) matchedRecords.add(record.id)
    let status: TargetLedgerStatus
    if (decision.decision === 'rejected') {
      status = 'rejected'
    } else if (decision.outcome === 'merge-failed') {
      status = 'approved-merge-failed'
    } else if (record) {
      status = `merged-${record.verdict}` as TargetLedgerStatus
    } else if (decision.id.startsWith('proposal:') || decision.id.startsWith('gate:')) {
      status = 'approved-unmeasured'
    } else {
      status = 'orphan'
      warnings.push(`决定 ${decision.id} 批准且声明 merged 但找不到测量记录（孤儿）`)
    }
    const target = decision.target ?? (record ? targetFromRecord(record) : undefined)
    const pk = entryKey(decision, record, target)
    entries.push({
      id: decision.id,
      ...(pk ? { problemKey: pk } : {}),
      ...(target ? { target } : {}),
      status,
      decisionId: decision.id,
      ...(record ? { recordId: record.id } : {}),
      ...(record ? { verdict: record.verdict, deltaMean: record.deltaMean } : {}),
      ...(decision.origin ? { origin: decision.origin } : {}),
      ...(decision.reason ? { reason: decision.reason } : {}),
      timestamp: decision.timestamp,
      ...(probationFor(decision.id, decision.commitHash)
        ? { probation: probationFor(decision.id, decision.commitHash) }
        : {}),
      ...(handoffFor(decision.commitHash) ? { handoff: handoffFor(decision.commitHash) } : {}),
    })
  }

  for (const record of input.records) {
    if (matchedRecords.has(record.id)) continue
    const target = targetFromRecord(record)
    const pk = entryKey(undefined, record, target)
    entries.push({
      id: record.id,
      ...(pk ? { problemKey: pk } : {}),
      ...(target ? { target } : {}),
      status: 'planned',
      recordId: record.id,
      verdict: record.verdict,
      deltaMean: record.deltaMean,
      ...(record.origin ? { origin: record.origin } : {}),
      timestamp: record.timestamp,
    })
  }

  const byKey = new Map<string, TargetLedgerEntry[]>()
  for (const entry of entries) {
    const key = entry.problemKey ?? `unkeyed:${entry.id}`
    const bucket = byKey.get(key) ?? []
    bucket.push(entry)
    byKey.set(key, bucket)
  }
  const groups: TargetLedgerGroup[] = [...byKey.entries()]
    .map(([key, groupEntries]) => ({
      key,
      entries: [...groupEntries].sort(
        (a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id),
      ),
    }))
    .sort((a, b) => b.entries.length - a.entries.length || a.key.localeCompare(b.key))
  const counts = emptyCounts()
  for (const e of entries) counts[e.status]++
  return { entries, groups, counts, total: entries.length, warnings }
}

function targetSummary(target: CrsiDecisionTarget | undefined): string | null {
  if (!target) return null
  const parts: string[] = []
  if (target.targetFailure) parts.push(`目标=${target.targetFailure.slice(0, 80)}`)
  if (target.expectedEffect !== undefined) parts.push(`预期=${target.expectedEffect}`)
  if (target.expectedFixes !== undefined) parts.push(`预期修好=${target.expectedFixes.join(',')}`)
  if (target.relevantTaskIds !== undefined) {
    parts.push(
      `相关题=${target.relevantTaskIds.slice(0, 3).join(',')}${target.relevantTaskIds.length > 3 ? ` 等 ${target.relevantTaskIds.length} 个` : ''}`,
    )
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

function formatCounts(counts: Record<TargetLedgerStatus, number>): string {
  return TARGET_LEDGER_STATUSES.map((s) => `${s} ${counts[s]}`).join(' · ')
}

function formatEntry(entry: TargetLedgerEntry): string {
  const parts = [
    entry.status,
    `decision:${entry.decisionId ?? '—'}`,
    `record:${entry.recordId ?? '—'}`,
  ]
  if (entry.verdict) {
    parts.push(
      `verdict:${entry.verdict}${entry.deltaMean !== undefined ? `(${entry.deltaMean >= 0 ? '+' : ''}${entry.deltaMean.toFixed(1)})` : ''}`,
    )
  }
  if (entry.origin) parts.push(`origin:${entry.origin}`)
  if (entry.probation) {
    const pr = entry.probation.invalidated
      ? `invalidated:${entry.probation.invalidated}`
      : (entry.probation.verdict ?? '观察中')
    parts.push(`probation:${pr}`)
  }
  if (entry.handoff) parts.push(`handoff:${entry.handoff.verdict}`)
  const ts = targetSummary(entry.target)
  if (ts) parts.push(ts)
  if (entry.reason) parts.push(`理由:${entry.reason.slice(0, 60)}`)
  return `  - ${parts.join(' · ')}`
}

/** `/crsi stats` 的目标台账只读段；超出展示上限显式标省略数量（不静默截断）。 */
export function renderTargetLedgerReport(ledger: TargetLedger): string {
  const lines = ['### 目标台账（只读 · planned → accepted → measured）', '']
  if (ledger.total === 0) {
    lines.push('暂无目标记录（decisions / improvements 台账为空 —— 未测得，不是「没有目标」）。')
    return lines.join('\n')
  }
  lines.push(
    `目标 ${ledger.groups.length} 组 · 条目 ${ledger.total}：${formatCounts(ledger.counts)}`,
  )
  lines.push(
    'join 键: decision.id ↔ improvement.id · probation(proposalId/commitHash) · handoff(sinceCommit = commitHash)；只读，不判定、不进闸门。',
  )
  if (ledger.warnings.length > 0) {
    lines.push(
      `⚠️ 目标台账告警: ${ledger.warnings.slice(0, 3).join('；')}${ledger.warnings.length > 3 ? `（另有 ${ledger.warnings.length - 3} 条）` : ''}`,
    )
  }
  const shownGroups = ledger.groups.slice(0, TARGET_LEDGER_MAX_GROUPS)
  for (const group of shownGroups) {
    const counts = emptyCounts()
    for (const e of group.entries) counts[e.status]++
    const summary = TARGET_LEDGER_STATUSES.filter((s) => counts[s] > 0)
      .map((s) => `${s} ${counts[s]}`)
      .join(' · ')
    lines.push('', `- [${group.key}] ${group.entries.length} 条（${summary}）`)
    for (const entry of group.entries.slice(0, TARGET_LEDGER_MAX_ENTRIES_PER_GROUP)) {
      lines.push(formatEntry(entry))
    }
    if (group.entries.length > TARGET_LEDGER_MAX_ENTRIES_PER_GROUP) {
      lines.push(
        `  …该目标另有 ${group.entries.length - TARGET_LEDGER_MAX_ENTRIES_PER_GROUP} 条未显示`,
      )
    }
  }
  if (ledger.groups.length > shownGroups.length) {
    lines.push(
      '',
      `（仅列前 ${shownGroups.length} / ${ledger.groups.length} 组；其余 ${ledger.groups.length - shownGroups.length} 组未显示，不静默丢弃计数）`,
    )
  }
  return lines.join('\n')
}
