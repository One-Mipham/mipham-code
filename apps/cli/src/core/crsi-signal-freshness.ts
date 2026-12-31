/**
 * 信号新鲜度（MetaRSI-v1 论文 arXiv:2609.06396v2 Def 4.3「compiled ≥ 最近一次改能力
 * 时刻」在 Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 读法：对每条测量记录，找它之前（timestamp ≤ 记录）**同文件**已合并决定
 * （human approved + outcome merged，`d.filePath ∈ record.changeSet`）或谱系父决定
 * （`d.id === record.parentId`）里最新的一条，视为最近一次改能力变更：
 *   - 不存在先前改能力变更 ⇒ `fresh`（`no-prior-merge`，根记录天然新鲜）；
 *   - 存在且 `record.baseContentHash` 与 `prior.candidateContentHash` 两侧都已知：
 *     相等 ⇒ `fresh`（`hash-match`）；不等 ⇒ `stale`（`hash-mismatch`——证据编译在旧
 *     能力上，却被拿来支撑当前决定）；
 *   - 存在但任一侧哈希缺席 ⇒ `unmeasured`（`missing-hash`，不当 fresh）；
 *   - 记录既无 changeSet 又无 parentId ⇒ `unmeasured`（`no-file-path`）。
 * 另列「以 stale 证据支撑的决定」：`stale` 记录 id 与决定 id 按精确键 join。
 * 只读，不改判定、不进闸门；`crsi-instrument` 的 model/batteryDigest/judge 三轴与此
 * 正交（仪器新鲜度 vs 能力内容新鲜度）。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'

export interface SignalFreshnessEvent {
  recordId: string
  skillName?: string
  status: 'fresh' | 'stale' | 'unmeasured'
  reason: 'no-prior-merge' | 'hash-match' | 'hash-mismatch' | 'missing-hash' | 'no-file-path'
  priorMergeDecisionId?: string
  priorMergeTimestamp?: string
  recordTimestamp: string
}

export interface SignalFreshnessReport {
  measured: boolean
  records: number
  fresh: number
  stale: number
  unmeasured: number
  decisionsWithStaleEvidence: number
  staleDecisionIds: string[]
  events: SignalFreshnessEvent[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function nonEmpty(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

export function computeSignalFreshness(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
}): SignalFreshnessReport {
  const records = dedupeLatestById(input.records)
  const decisions = dedupeLatestById(input.decisions)
  const decisionIds = new Set(decisions.map((d) => d.id))
  const merged = decisions
    .filter((d) => d.source === 'human' && d.decision === 'approved' && d.outcome === 'merged')
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  if (records.length === 0) {
    return {
      measured: false,
      records: 0,
      fresh: 0,
      stale: 0,
      unmeasured: 0,
      decisionsWithStaleEvidence: 0,
      staleDecisionIds: [],
      events: [],
      reason: '暂无测量记录（未测得 ≠ 0）',
    }
  }

  const events: SignalFreshnessEvent[] = []
  for (const r of records) {
    const changeSet = Array.isArray(r.changeSet) ? r.changeSet : []
    const parentId = nonEmpty(r.parentId) ? r.parentId : undefined
    if (changeSet.length === 0 && !parentId) {
      events.push({
        recordId: r.id,
        ...(r.skillName ? { skillName: r.skillName } : {}),
        status: 'unmeasured',
        reason: 'no-file-path',
        recordTimestamp: r.timestamp,
      })
      continue
    }
    let prior: CrsiDecision | null = null
    for (const d of merged) {
      if (d.timestamp > r.timestamp) break
      const matchesParent = parentId !== undefined && d.id === parentId
      const matchesFile = nonEmpty(d.filePath) && changeSet.includes(d.filePath)
      if (matchesParent || matchesFile) prior = d
    }
    if (!prior) {
      events.push({
        recordId: r.id,
        ...(r.skillName ? { skillName: r.skillName } : {}),
        status: 'fresh',
        reason: 'no-prior-merge',
        recordTimestamp: r.timestamp,
      })
      continue
    }
    const common = {
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      priorMergeDecisionId: prior.id,
      priorMergeTimestamp: prior.timestamp,
      recordTimestamp: r.timestamp,
    }
    if (!nonEmpty(r.baseContentHash) || !nonEmpty(prior.candidateContentHash)) {
      events.push({ ...common, status: 'unmeasured', reason: 'missing-hash' })
    } else if (r.baseContentHash === prior.candidateContentHash) {
      events.push({ ...common, status: 'fresh', reason: 'hash-match' })
    } else {
      events.push({ ...common, status: 'stale', reason: 'hash-mismatch' })
    }
  }

  const fresh = events.filter((e) => e.status === 'fresh').length
  const stale = events.filter((e) => e.status === 'stale').length
  const unmeasured = events.filter((e) => e.status === 'unmeasured').length
  const staleIds = new Set(events.filter((e) => e.status === 'stale').map((e) => e.recordId))
  const staleDecisionIds = [...staleIds].filter((id) => decisionIds.has(id)).sort()

  return {
    measured: true,
    records: records.length,
    fresh,
    stale,
    unmeasured,
    decisionsWithStaleEvidence: staleDecisionIds.length,
    staleDecisionIds,
    events,
  }
}

export function renderSignalFreshnessReport(report: SignalFreshnessReport): string {
  const lines: string[] = ['', '### 信号新鲜度（MetaRSI Def 4.3，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 对每条测量记录找它之前同文件已合并决定（或谱系父决定）里最新的一条作最近改能力变更；baseContentHash 与 prior.candidateContentHash 相等 ⇒ fresh（hash-match）；不等 ⇒ stale（证据编译在旧能力上）；任一侧哈希缺席 ⇒ 未测得（不当 fresh）；无先前改能力变更 ⇒ fresh（no-prior-merge）。只读，不改判定、不进闸门；与仪器三轴新鲜度正交。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 记录 ${report.records} 条: fresh ${report.fresh} · stale ${report.stale} · 未测得 ${report.unmeasured} · 以 stale 证据支撑的决定 ${report.decisionsWithStaleEvidence} 条${report.staleDecisionIds.length > 0 ? `（${report.staleDecisionIds.slice(0, 10).join(', ')}${report.staleDecisionIds.length > 10 ? ', …' : ''}）` : ''}`,
  )
  const staleEvents = report.events.filter((e) => e.status === 'stale').slice(0, 10)
  for (const e of staleEvents) {
    lines.push(
      `  - stale ${e.recordId}${e.skillName ? `（${e.skillName}）` : ''} @ ${e.recordTimestamp}: baseContentHash 与已合并决定 ${e.priorMergeDecisionId}（${e.priorMergeTimestamp}）的 candidateContentHash 不一致`,
    )
  }
  if (report.stale > staleEvents.length) {
    lines.push(`  - …其余 ${report.stale - staleEvents.length} 条 stale 省略`)
  }
  return lines.join('\n')
}
