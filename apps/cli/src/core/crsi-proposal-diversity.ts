/**
 * 提案多样性与饱和读数（只读 · Execution-Grounded / Agent0 启发式）。
 *
 * Execution-Grounded Automated AI Research（arXiv 2601.14525）在 RL-from-execution-reward
 * 下观察到 diversity collapse（128 个采样里 119 个收敛到同两类想法），均值上升而最佳不涨；
 * Agent0（arXiv 2511.16043）用近重复惩罚维持课程多样性。mipham-code 的 producer 同样是
 * LLM 选方向，本模块只读回答：决定台账里的提案描述是否正在收敛到少数近重复想法，
 * 并并列 best vs mean Δ（多样性塌缩的只读类比）。
 *
 * 只读：纯算术，无 LLM，不改任何 verdict / 闸门 / 合并流程。缺席记未测得，不补 0。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'

/** 字符二元组 Jaccard 相似度达到该值即视为近重复（启发式）。 */
export const PROPOSAL_SIMILARITY_THRESHOLD = 0.8

/** 最近窗口大小：窗口内重复率 ≥ PROPOSAL_SATURATION_RATE 标饱和候选。 */
export const PROPOSAL_SATURATION_WINDOW = 5

/** 最近窗口重复率达到该比例即标「⚠️ 饱和候选」（只读提示）。 */
export const PROPOSAL_SATURATION_RATE = 0.6

export interface ProposalDiversityRow {
  /** 目标 skill（缺 skillName 时从 filePath 推断；都不行回退 filePath / 未标）。 */
  group: string
  /** 带描述的提案数（决定台账按 id 一条）。 */
  proposals: number
  /** 同组内相似度 ≥ 阈值的近重复对。 */
  nearDuplicatePairs: number
  recentWindow: number
  /** 最近窗口内与更早提案近重复的条数。 */
  recentDuplicates: number
  /** recentWindow ≥ 窗口且重复率 ≥ 阈值（只读提示，不是判定）。 */
  saturationHint: boolean
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
  bestDelta: number | null
  /** best − mean；无测量记录时 null（未测得 ≠ 0）。 */
  bestVsMeanGap: number | null
}

export interface ProposalDiversityReport {
  rows: ProposalDiversityRow[]
  decisionsWithoutDescription: number
  recordsWithoutDelta: number
}

function normalizeDescription(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2))
  return out
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const union = a.size + b.size - inter
  return union === 0 ? 0 : inter / union
}

function skillFromPath(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined
  const m = /^apps\/cli\/skills\/[^/]+\/(.+?)(?:\.SKILL\.md|\.mipham-skill\.md)$/.exec(filePath)
  return m?.[1]
}

export function computeProposalDiversity(
  decisions: CrsiDecision[],
  records: ImprovementRecord[],
  opts: { threshold?: number; window?: number } = {},
): ProposalDiversityReport {
  const threshold = opts.threshold ?? PROPOSAL_SIMILARITY_THRESHOLD
  const window = opts.window ?? PROPOSAL_SATURATION_WINDOW

  const skillByDecisionId = new Map<string, string>()
  for (const r of records) {
    if (typeof r.skillName === 'string' && r.skillName) skillByDecisionId.set(r.id, r.skillName)
  }

  interface Entry {
    id: string
    text: string
    grams: Set<string>
    timestamp: string
  }
  const entriesByGroup = new Map<string, Entry[]>()
  let decisionsWithoutDescription = 0
  for (const d of decisions) {
    const desc = typeof d.description === 'string' ? d.description.trim() : ''
    if (!desc) {
      decisionsWithoutDescription++
      continue
    }
    const group = skillByDecisionId.get(d.id) ?? skillFromPath(d.filePath) ?? d.filePath ?? '未标'
    const text = normalizeDescription(desc)
    const list = entriesByGroup.get(group) ?? []
    list.push({ id: d.id, text, grams: bigrams(text), timestamp: d.timestamp ?? '' })
    entriesByGroup.set(group, list)
  }

  let recordsWithoutDelta = 0
  const validRecords: ImprovementRecord[] = []
  for (const r of records) {
    if (typeof r.deltaMean === 'number' && Number.isFinite(r.deltaMean)) validRecords.push(r)
    else recordsWithoutDelta++
  }

  const rows: ProposalDiversityRow[] = []
  for (const [group, entries] of entriesByGroup) {
    entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))
    let nearDuplicatePairs = 0
    const duplicateOfEarlier = new Set<number>()
    for (let i = 0; i < entries.length; i++) {
      const ai = entries[i]!
      for (let j = i + 1; j < entries.length; j++) {
        const bj = entries[j]!
        const maxLen = Math.max(ai.text.length, bj.text.length)
        if (maxLen === 0) continue
        if (Math.abs(ai.text.length - bj.text.length) / maxLen > 0.5) continue
        if (jaccard(ai.grams, bj.grams) >= threshold) {
          nearDuplicatePairs++
          duplicateOfEarlier.add(j)
        }
      }
    }
    const recentWindow = Math.min(entries.length, window)
    const start = entries.length - recentWindow
    let recentDuplicates = 0
    for (let i = start; i < entries.length; i++) {
      if (duplicateOfEarlier.has(i)) recentDuplicates++
    }
    const recentRate = recentWindow > 0 ? recentDuplicates / recentWindow : 0
    const saturationHint = recentWindow >= window && recentRate >= PROPOSAL_SATURATION_RATE

    const groupRecords = validRecords.filter((r) => r.skillName === group)
    const measured = groupRecords.length
    const improved = groupRecords.filter((r) => r.verdict === 'improved').length
    const regressed = groupRecords.filter((r) => r.verdict === 'regressed').length
    const inconclusive = groupRecords.filter((r) => r.verdict === 'inconclusive').length
    const meanDelta =
      measured > 0 ? groupRecords.reduce((a, r) => a + r.deltaMean, 0) / measured : null
    const bestDelta = measured > 0 ? Math.max(...groupRecords.map((r) => r.deltaMean)) : null
    const bestVsMeanGap = meanDelta !== null && bestDelta !== null ? bestDelta - meanDelta : null

    rows.push({
      group,
      proposals: entries.length,
      nearDuplicatePairs,
      recentWindow,
      recentDuplicates,
      saturationHint,
      measured,
      improved,
      regressed,
      inconclusive,
      meanDelta,
      bestDelta,
      bestVsMeanGap,
    })
  }
  rows.sort((a, b) => b.proposals - a.proposals || a.group.localeCompare(b.group))
  return { rows, decisionsWithoutDescription, recordsWithoutDelta }
}

function signed(n: number): string {
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}`
}

export function renderProposalDiversityReport(report: ProposalDiversityReport): string {
  const lines: string[] = [
    '',
    '### 提案多样性与饱和读数（只读 · Execution-Grounded / Agent0 启发式）',
    '',
    `说明: 按目标 skill 统计决定台账中的提案描述近重复（字符二元组 Jaccard ≥ ${PROPOSAL_SIMILARITY_THRESHOLD}）与最近 ${PROPOSAL_SATURATION_WINDOW} 条窗口重复率（≥ ${Math.round(PROPOSAL_SATURATION_RATE * 100)}% 标 ⚠️ 饱和候选），并并列 best vs mean Δ（均值升而最佳不涨的多样性塌缩类比）。只读、不改判定、不进闸门。`,
  ]
  if (report.rows.length === 0) {
    lines.push(
      `暂无带描述的提案决定（未测得；无描述决定 ${report.decisionsWithoutDescription} 条、缺 deltaMean 记录 ${report.recordsWithoutDelta} 条）。`,
    )
    return lines.join('\n')
  }
  for (const row of report.rows.slice(0, 10)) {
    const delta =
      row.meanDelta === null || row.bestDelta === null
        ? 'Δ 未测得'
        : `最佳 Δ ${signed(row.bestDelta)} vs 均值 Δ ${signed(row.meanDelta)}（差 ${signed(row.bestVsMeanGap ?? 0)}）`
    lines.push(
      `- ${row.group}: 提案 ${row.proposals} 条 · 近重复对 ${row.nearDuplicatePairs} · 最近窗口 ${row.recentDuplicates}/${row.recentWindow} 重复${row.saturationHint ? ' ⚠️ 饱和候选' : ''} · 测量 ${row.measured} 条（improved ${row.improved} / regressed ${row.regressed} / inconclusive ${row.inconclusive}）· ${delta}`,
    )
  }
  if (report.rows.length > 10) lines.push(`… 另有 ${report.rows.length - 10} 组未列出`)
  if (report.decisionsWithoutDescription > 0) {
    lines.push(`另有 ${report.decisionsWithoutDescription} 条决定无描述（未纳入描述相似度）`)
  }
  if (report.recordsWithoutDelta > 0) {
    lines.push(`另有 ${report.recordsWithoutDelta} 条记录缺 deltaMean（未测得，不补 0）`)
  }
  lines.push('只读提示：不改判定、不进任何闸门。')
  return lines.join('\n')
}
