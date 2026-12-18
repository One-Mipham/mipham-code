/**
 * CRSI 机制审计链（survey §6 可复现基础设施 / RSI-Exam S3-2）—— 只读 join，不改任何判定。
 *
 * 把跨台账的事实串成一条链（每段缺席写 `missing`，**不推断**）：
 *
 *   signal（动机证据）→ diff（改动）→ measurement（测量）→ decision（接受/拒绝）
 *     → probation（试用期）→ handoff（点火）
 *
 * Join 键只用精确键：
 *   - 决定 ↔ 测量记录：同一个 `id`（测量 uuid，或未测量路径的 `proposal:<sha1>`）；
 *   - 方向与尝试：`attempt.proposalId`；
 *   - 决定 ↔ 试用期：`probation.proposalId === decision.id` 或
 *     `probation.commitHash === decision.commitHash`；
 *   - 决定/试用期 ↔ handoff：`handoff.sinceCommit === commitHash`
 *     （handoff 量的是该合并后的常驻教训块）。
 *
 * 不按时间邻近、文件路径或描述猜测缺失链接 —— 旧记录没有这些键就如实显示 `missing`。
 * 只读：不写台账、不改 verdict / 闸门 / 试用期。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { ProbationRecord } from './probation'
import type { HandoffRecord } from './crsi-handoff'
import type { CrsiDirection } from './crsi-direction'

export type AuditStage = 'signal' | 'diff' | 'measurement' | 'decision' | 'probation' | 'handoff'

export const AUDIT_STAGES: readonly AuditStage[] = [
  'signal',
  'diff',
  'measurement',
  'decision',
  'probation',
  'handoff',
]

export interface AuditChain {
  id: string
  timestamp: string
  origin?: string
  filePath?: string
  skillName?: string
  /** 每段是已观测到的可读读数；null = 链接缺席（missing），不推断。 */
  signal: string | null
  diff: string | null
  measurement: string | null
  decision: string | null
  probation: string | null
  handoff: string | null
}

export interface AuditSummary {
  total: number
  links: Record<AuditStage, { present: number; missing: number }>
  chains: AuditChain[]
}

export interface AuditInput {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
  directions?: CrsiDirection[]
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function probationState(p: ProbationRecord): string {
  const checks = `${p.checks.length} 次检查`
  if (p.noInstrument) return `noInstrument（${checks}）`
  if (p.invalidated) return `invalidated（${p.invalidated}；${checks}）`
  if (p.verdict) return `${p.verdict}（${checks}）`
  return `观察中（${checks}）`
}

function handoffState(h: HandoffRecord): string {
  const extra = h.ablation ? `/${h.ablation}` : ''
  return `${h.aggregate.verdict}${extra}（skill ${h.skillName}，k=${h.k}）`
}

function truncateText(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}

/** 纯 join：按精确键把各台账串成链（不推断缺失链接）。 */
export function buildAuditChains(input: AuditInput): AuditSummary {
  const decisions = dedupeLatestById(input.decisions)
  const records = dedupeLatestById(input.records)
  const decisionById = new Map(decisions.map((d) => [d.id, d]))
  const recordById = new Map(records.map((r) => [r.id, r]))
  const ids = new Set([...decisionById.keys(), ...recordById.keys()])

  const directionByProposal = new Map<string, CrsiDirection>()
  for (const d of input.directions ?? []) {
    for (const a of d.attempts) directionByProposal.set(a.proposalId, d)
  }

  const probations = input.probations ?? []
  const probByProposal = new Map<string, ProbationRecord[]>()
  const probByCommit = new Map<string, ProbationRecord[]>()
  for (const p of probations) {
    if (p.proposalId) {
      const arr = probByProposal.get(p.proposalId) ?? []
      arr.push(p)
      probByProposal.set(p.proposalId, arr)
    }
    const arr = probByCommit.get(p.commitHash) ?? []
    arr.push(p)
    probByCommit.set(p.commitHash, arr)
  }
  const handoffsByCommit = new Map<string, HandoffRecord[]>()
  for (const h of input.handoffs ?? []) {
    const arr = handoffsByCommit.get(h.sinceCommit) ?? []
    arr.push(h)
    handoffsByCommit.set(h.sinceCommit, arr)
  }

  const chains: AuditChain[] = []
  for (const id of ids) {
    const rec = recordById.get(id)
    const dec = decisionById.get(id)
    const dir = directionByProposal.get(id)

    const signalParts: string[] = []
    if (dir) signalParts.push(`方向 ${dir.id}（target ${dir.target} / ${dir.correction}）`)
    const problemKey = rec?.problemKey ?? dec?.problemKey
    if (problemKey) signalParts.push(`problemKey ${problemKey}`)
    const rationale = rec?.rationale ?? dec?.description
    if (rationale) signalParts.push(`rationale ${truncateText(rationale, 60)}`)
    const signal = signalParts.length > 0 ? signalParts.join('；') : null

    const diff =
      rec?.attemptDiff !== undefined ? `diff 已记（${rec.attemptDiff.length} 字符）` : null

    const measurement = rec
      ? `${rec.verdict}（Δ ${rec.deltaMean >= 0 ? '+' : ''}${rec.deltaMean.toFixed(1)}，k=${rec.baselineScores.length}×2）`
      : null

    const decision = dec
      ? `${dec.source} ${dec.decision}${dec.outcome ? ` → ${dec.outcome}` : ''}${
          dec.reason ? `：${truncateText(dec.reason, 50)}` : ''
        }`
      : null

    // 试用期：只按 proposalId 或 commitHash 精确 join。
    const probJoined: ProbationRecord[] = []
    const seenProb = new Set<string>()
    for (const p of probByProposal.get(id) ?? []) {
      if (!seenProb.has(p.id)) {
        seenProb.add(p.id)
        probJoined.push(p)
      }
    }
    if (dec?.commitHash) {
      for (const p of probByCommit.get(dec.commitHash) ?? []) {
        if (!seenProb.has(p.id)) {
          seenProb.add(p.id)
          probJoined.push(p)
        }
      }
    }
    const probation = probJoined.length > 0 ? probJoined.map(probationState).join('；') : null

    // handoff：按 commitHash 精确 join（决定没有时用已链接试用期的 commitHash —— 同一个精确键）。
    const commitHash = dec?.commitHash ?? probJoined[0]?.commitHash
    const handoffRecords = commitHash ? (handoffsByCommit.get(commitHash) ?? []) : []
    const handoff = handoffRecords.length > 0 ? handoffRecords.map(handoffState).join('；') : null

    const timestamp = rec?.timestamp ?? dec?.timestamp ?? ''
    chains.push({
      id,
      timestamp,
      ...((dec?.origin ?? rec?.origin) ? { origin: dec?.origin ?? rec?.origin } : {}),
      ...((dec?.filePath ?? rec?.changeSet[0])
        ? { filePath: dec?.filePath ?? rec?.changeSet[0] }
        : {}),
      ...(rec?.skillName ? { skillName: rec.skillName } : {}),
      signal,
      diff,
      measurement,
      decision,
      probation,
      handoff,
    })
  }

  chains.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id))
  const links = Object.fromEntries(
    AUDIT_STAGES.map((s) => [s, { present: 0, missing: 0 }]),
  ) as AuditSummary['links']
  for (const c of chains) {
    for (const s of AUDIT_STAGES) {
      if (c[s] !== null) links[s].present++
      else links[s].missing++
    }
  }
  return { total: chains.length, links, chains }
}

const MAX_LISTED_CHAINS = 10

function shortId(id: string): string {
  if (id.startsWith('gate:')) return `gate:${id.slice(5, 13)}`
  if (id.startsWith('proposal:')) return `proposal:${id.slice(9, 17)}`
  return id.slice(0, 8)
}

/** `/crsi stats` 的机制审计链只读段。 */
export function renderAuditReport(input: AuditInput): string {
  const s = buildAuditChains(input)
  const lines: string[] = [
    '### 机制审计链（只读 · signal → diff → 测量 → 决定 → 试用期 → handoff）',
  ]
  const coverage = AUDIT_STAGES.map((st) => {
    const l = s.links[st]
    const label =
      st === 'signal'
        ? 'signal'
        : st === 'diff'
          ? 'diff'
          : st === 'measurement'
            ? '测量'
            : st === 'decision'
              ? '决定'
              : st === 'probation'
                ? '试用期'
                : 'handoff'
    return `${label} ${l.present}/${s.total}`
  }).join(' · ')
  lines.push(`阶段覆盖: 总 ${s.total} 链 · ${coverage}`)
  if (s.total === 0) {
    lines.push('暂无审计链（决定台账与测量台账都为空）。')
  } else {
    for (const c of s.chains.slice(0, MAX_LISTED_CHAINS)) {
      const seg = (v: string | null) => v ?? 'missing'
      lines.push(
        `- [${shortId(c.id)}] ${c.timestamp || '时间未测得'} · ${c.origin ?? 'origin missing'} · ${c.filePath ?? 'file missing'}${c.skillName ? `（skill ${c.skillName}）` : ''}`,
      )
      lines.push(
        `  signal: ${seg(c.signal)} → diff: ${seg(c.diff)} → 测量: ${seg(c.measurement)} → 决定: ${seg(c.decision)} → 试用期: ${seg(c.probation)} → handoff: ${seg(c.handoff)}`,
      )
    }
    if (s.chains.length > MAX_LISTED_CHAINS) {
      lines.push(`… 另有 ${s.chains.length - MAX_LISTED_CHAINS} 条链未列出`)
    }
  }
  lines.push(
    '只读：按 proposalId / commitHash / sinceCommit 精确键 join；链接缺席写 missing，不推断、不补默认，不改变任何判定。',
  )
  return lines.join('\n')
}
