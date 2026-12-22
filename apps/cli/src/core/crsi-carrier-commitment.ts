/**
 * 载体层承诺–适应（commitment–adaptivity）只读诊断 —— 永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * 方向层的 `crsi-commitment.ts` 只看 prose 方向台账；这里把同一问题抬到**载体层**：
 * 把改进记录按编辑承载层分为 advisory（skill 散文 / 教训 / crossover / pending 等
 * 提示级载体）与 committed（受管理规则 / 代码等确定性载体），再看失败后下一轮是否
 * 留在同一载体（commit）或切换载体（adapt），并分开报告各载体的 gate 均分变化、
 * near 配对题百分点变化、handoff 均值差。sealed / ood 没有按载体链接的逐条读数，
 * 显式记未测得（不是 0）。
 */
import type { CrsiDecision, CrsiProposalOrigin, ImprovementRecord } from './improvement-track'
import type { HandoffRecord } from './crsi-handoff'
import type { PerformanceTask } from './task-performance'

export type CarrierFamily = 'advisory' | 'committed' | 'unknown'
export type CarrierCommitmentRegime = 'commit' | 'adapt' | 'mixed' | 'neither' | 'unmeasured'

export interface CarrierOutcomeStats {
  attempts: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
  nearTasks: number
  nearDeltaPp: number | null
  sealedDeltaPp: null
  oodDeltaPp: null
  handoffCount: number
  handoffMeanDiff: number | null
}

export interface CarrierCommitmentRow {
  id: string
  skillName: string
  timestamp: string
  carrier: CarrierFamily
  origin?: CrsiProposalOrigin
  verdict: ImprovementRecord['verdict']
  deltaMean: number
  nearTasks: number
  nearDeltaPp: number | null
}

export interface CarrierCommitmentReport {
  rows: CarrierCommitmentRow[]
  byCarrier: Record<CarrierFamily, CarrierOutcomeStats>
  commitEvents: number
  adaptEvents: number
  commitSuccessRate: number | null
  adaptSuccessRate: number | null
  regime: CarrierCommitmentRegime
  reason?: string
}

const ADVISORY_ORIGINS: ReadonlySet<CrsiProposalOrigin> = new Set([
  'lessons',
  'prose',
  'crossover',
  'pending',
])

function isAdvisoryPath(path: string): boolean {
  return (
    /\.(?:SKILL|mipham-skill)\.md$/.test(path) ||
    /(?:^|\/)skills\//.test(path) ||
    /(?:^|\/)crsi-lessons\.md$/.test(path) ||
    /(?:^|\/)(?:CLAUDE|MIPHAM|AGENTS)\.md$/.test(path)
  )
}

/** 确定性载体分类：advisory / committed / unknown（缺 origin 且无 changeSet ⇒ unknown）。 */
export function classifyCarrierFamily(
  input: Pick<ImprovementRecord, 'origin' | 'changeSet'>,
): CarrierFamily {
  if (input.origin === 'rule') return 'committed'
  if (input.origin && ADVISORY_ORIGINS.has(input.origin)) return 'advisory'
  const paths = input.changeSet ?? []
  if (paths.length === 0) return 'unknown'
  return paths.every(isAdvisoryPath) ? 'advisory' : 'committed'
}

function emptyStats(): CarrierOutcomeStats {
  return {
    attempts: 0,
    improved: 0,
    regressed: 0,
    inconclusive: 0,
    meanDelta: null,
    nearTasks: 0,
    nearDeltaPp: null,
    sealedDeltaPp: null,
    oodDeltaPp: null,
    handoffCount: 0,
    handoffMeanDiff: null,
  }
}

function nearDeltaFor(
  record: ImprovementRecord,
  taskById: ReadonlyMap<string, PerformanceTask>,
): { nearTasks: number; nearDeltaPp: number | null } {
  const evidence = (record.taskEvidence ?? []).filter((e) => {
    const task = taskById.get(e.id)
    return task?.transferSet === 'near' && e.baseSeen > 0 && e.postSeen > 0
  })
  if (evidence.length === 0) return { nearTasks: 0, nearDeltaPp: null }
  const delta =
    evidence.reduce((sum, e) => {
      const base = (e.basePass / e.baseSeen) * 100
      const post = (e.postPass / e.postSeen) * 100
      return sum + (post - base)
    }, 0) / evidence.length
  return { nearTasks: evidence.length, nearDeltaPp: delta }
}

/**
 * 载体层 commitment–adaptivity 只读聚合。commit/adapt 按 skill 内测量记录的时间序列
 * 统计：前一条非 improved 后，下一条仍在同一已知载体 ⇒ commit；换到另一已知载体 ⇒ adapt。
 */
export function classifyCarrierCommitment(input: {
  records: ImprovementRecord[]
  tasks: PerformanceTask[]
  decisions?: CrsiDecision[]
  handoffs?: HandoffRecord[]
}): CarrierCommitmentReport {
  const taskById = new Map(input.tasks.map((t) => [t.id, t]))
  const rows: CarrierCommitmentRow[] = input.records
    .map((r) => {
      const near = nearDeltaFor(r, taskById)
      return {
        id: r.id,
        skillName: r.skillName,
        timestamp: r.timestamp,
        carrier: classifyCarrierFamily(r),
        ...(r.origin ? { origin: r.origin } : {}),
        verdict: r.verdict,
        deltaMean: r.deltaMean,
        nearTasks: near.nearTasks,
        nearDeltaPp: near.nearDeltaPp,
      }
    })
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  const byCarrier: Record<CarrierFamily, CarrierOutcomeStats> = {
    advisory: emptyStats(),
    committed: emptyStats(),
    unknown: emptyStats(),
  }
  const deltaSums: Record<CarrierFamily, number> = { advisory: 0, committed: 0, unknown: 0 }
  const nearWeighted: Record<CarrierFamily, number> = { advisory: 0, committed: 0, unknown: 0 }

  for (const row of rows) {
    const s = byCarrier[row.carrier]
    s.attempts += 1
    s[row.verdict] += 1
    deltaSums[row.carrier] += row.deltaMean
    if (row.nearDeltaPp !== null && row.nearTasks > 0) {
      nearWeighted[row.carrier] += row.nearDeltaPp * row.nearTasks
      s.nearTasks += row.nearTasks
    }
  }
  for (const carrier of ['advisory', 'committed', 'unknown'] as const) {
    const s = byCarrier[carrier]
    if (s.nearTasks > 0) s.nearDeltaPp = nearWeighted[carrier] / s.nearTasks
    if (s.attempts > 0) s.meanDelta = deltaSums[carrier] / s.attempts
  }

  // handoff 按 commitHash 精确链接到对应载体；没有链接或 meanDiff 未测得 → 不计。
  const decisionsByCommit = new Map<string, CrsiDecision>()
  for (const d of input.decisions ?? []) {
    if (d.commitHash) decisionsByCommit.set(d.commitHash, d)
  }
  const recordById = new Map(input.records.map((r) => [r.id, r]))
  const handoffSums: Record<CarrierFamily, number> = { advisory: 0, committed: 0, unknown: 0 }
  for (const h of input.handoffs ?? []) {
    const d = decisionsByCommit.get(h.sinceCommit)
    if (!d) continue
    const meanDiff = h.aggregate?.meanDiff
    if (typeof meanDiff !== 'number' || !Number.isFinite(meanDiff)) continue
    const linkedRecord = recordById.get(d.id)
    const carrier: CarrierFamily = linkedRecord
      ? classifyCarrierFamily(linkedRecord)
      : classifyCarrierFamily({ origin: d.origin, changeSet: [] })
    byCarrier[carrier].handoffCount += 1
    handoffSums[carrier] += meanDiff
  }
  for (const carrier of ['advisory', 'committed', 'unknown'] as const) {
    if (byCarrier[carrier].handoffCount > 0) {
      byCarrier[carrier].handoffMeanDiff = handoffSums[carrier] / byCarrier[carrier].handoffCount
    }
  }

  // 按 skill 序列统计载体层 commit / adapt。
  const bySkill = new Map<string, CarrierCommitmentRow[]>()
  for (const row of rows) {
    const list = bySkill.get(row.skillName) ?? []
    list.push(row)
    bySkill.set(row.skillName, list)
  }
  let commitEvents = 0
  let commitSuccesses = 0
  let adaptEvents = 0
  let adaptSuccesses = 0
  for (const list of bySkill.values()) {
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1]!
      const cur = list[i]!
      if (prev.verdict === 'improved') continue
      if (prev.carrier === 'unknown' || cur.carrier === 'unknown') continue
      if (prev.carrier === cur.carrier) {
        commitEvents += 1
        if (cur.verdict === 'improved') commitSuccesses += 1
      } else {
        adaptEvents += 1
        if (cur.verdict === 'improved') adaptSuccesses += 1
      }
    }
  }

  if (rows.length === 0) {
    return {
      rows,
      byCarrier,
      commitEvents,
      adaptEvents,
      commitSuccessRate: null,
      adaptSuccessRate: null,
      regime: 'unmeasured',
      reason: '暂无改进记录（载体层承诺–适应未测得 —— 缺席 ≠ 0）',
    }
  }
  if (rows.every((r) => r.carrier === 'unknown')) {
    return {
      rows,
      byCarrier,
      commitEvents,
      adaptEvents,
      commitSuccessRate: null,
      adaptSuccessRate: null,
      regime: 'unmeasured',
      reason: '改进记录缺少可分类载体（origin 与 changeSet 均不足以判定 —— 未测得）',
    }
  }

  const regime: CarrierCommitmentRegime =
    commitEvents === 0 && adaptEvents === 0
      ? 'neither'
      : commitEvents > adaptEvents
        ? 'commit'
        : adaptEvents > commitEvents
          ? 'adapt'
          : 'mixed'

  return {
    rows,
    byCarrier,
    commitEvents,
    adaptEvents,
    commitSuccessRate: commitEvents > 0 ? commitSuccesses / commitEvents : null,
    adaptSuccessRate: adaptEvents > 0 ? adaptSuccesses / adaptEvents : null,
    regime,
  }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function pct(value: number | null): string {
  return value === null ? '未测得' : `${(value * 100).toFixed(1)}%`
}

const REGIME_LABEL: Record<CarrierCommitmentRegime, string> = {
  commit: 'commit（失败后留在同载体）',
  adapt: 'adapt（失败后切换载体）',
  mixed: 'mixed（两种都有）',
  neither: 'neither（无失败后 carrier 转移）',
  unmeasured: '未测得',
}

function carrierLine(name: CarrierFamily, s: CarrierOutcomeStats): string {
  return (
    `- ${name}: 尝试 ${s.attempts}（improved ${s.improved} / regressed ${s.regressed} / inconclusive ${s.inconclusive}）` +
    ` · gate 均 Δ=${fmt(s.meanDelta)} · near Δ=${fmt(s.nearDeltaPp)}pp（${s.nearTasks} 题）` +
    ` · sealed=${s.sealedDeltaPp === null ? '未测得' : fmt(s.sealedDeltaPp)} · ood=${s.oodDeltaPp === null ? '未测得' : fmt(s.oodDeltaPp)}` +
    ` · handoff meanDiff=${fmt(s.handoffMeanDiff)}（${s.handoffCount} 次）`
  )
}

export function renderCarrierCommitmentReport(report: CarrierCommitmentReport): string {
  const lines = ['### 载体层承诺–适应（advisory vs committed，只读 · 未判定 · 不进任何闸门）']
  if (report.regime === 'unmeasured') {
    lines.push(`- ${report.reason ?? '未测得'}`)
  } else {
    lines.push(
      `- 记录 ${report.rows.length} 条 · regime=${REGIME_LABEL[report.regime]} · ` +
        `commit ${report.commitEvents}（下一轮成功率 ${pct(report.commitSuccessRate)}）· ` +
        `adapt ${report.adaptEvents}（下一轮成功率 ${pct(report.adaptSuccessRate)}）`,
    )
  }
  if (report.rows.length > 0) {
    lines.push(carrierLine('advisory', report.byCarrier.advisory))
    lines.push(carrierLine('committed', report.byCarrier.committed))
    lines.push(carrierLine('unknown', report.byCarrier.unknown))
  }
  lines.push(
    '只读：不改判定、不进任何闸门、不替人选择载体；sealed/ood 无按载体链接的逐条读数记未测得（不是 0）。',
  )
  return lines.join('\n')
}
