/**
 * Winner's Curse（arXiv 2612.35155）双重核对接受 split-half 只读诊断。
 *
 * 在同一个验证批次上挑赢家会高估收益（confirmation bias）。论文的
 * Double-Checked Acceptance 用两半验证集互相核对；这里把现有的逐题
 * `taskEvidence` 按 id 排序后确定性交替分到 A/B 两半，给出每半与整体的
 * 通过率差均值：两半都为正才算双半一致，整体为正但有一半 ≤ 0 标
 * ⚠️ 单半驱动（赢家诅咒风险）。只读：不进任何 verdict / 闸门 / 试用期。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import type { TaskEvidence } from './task-performance'

export interface SplitHalfSide {
  tasks: number
  deltaMean: number
}

export interface SplitHalfSummary {
  /** baseSeen/postSeen > 0 且计数有限的题数（可计）。 */
  eligibleTasks: number
  /** 有 taskEvidence 但计数不可用的题数（不补 0）。 */
  excludedTasks: number
  halfA: SplitHalfSide | null
  halfB: SplitHalfSide | null
  overallDelta: number | null
  /** A/B 两半都严格为正（双重核对通过）。 */
  bothHalvesPositive: boolean | null
  /** A/B 两半方向一正一负（严格）。 */
  halvesDisagree: boolean | null
  /** 整体为正但有一半 ≤ 0（收益由单半驱动，赢家诅咒风险）。 */
  winnerCurseRisk: boolean | null
}

function finiteEvidence(e: TaskEvidence): boolean {
  return [e.basePass, e.baseSeen, e.postPass, e.postSeen].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
}

function taskDelta(e: TaskEvidence): number {
  const baseRate = Math.min(1, Math.max(0, e.basePass / e.baseSeen))
  const postRate = Math.min(1, Math.max(0, e.postPass / e.postSeen))
  return (postRate - baseRate) * 100
}

function sideMean(evidence: TaskEvidence[]): SplitHalfSide | null {
  if (evidence.length === 0) return null
  const deltaMean = evidence.reduce((sum, e) => sum + taskDelta(e), 0) / evidence.length
  return { tasks: evidence.length, deltaMean }
}

/**
 * 确定性分半：按 id 字典序排序后，偶数下标进 A、奇数下标进 B。
 * 不按结果挑分法；同一批 evidence 永远得到同一组 A/B。
 */
export function computeSplitHalf(evidence: TaskEvidence[] | undefined): SplitHalfSummary {
  const all = evidence ?? []
  const eligible = all.filter(finiteEvidence).filter((e) => e.baseSeen > 0 && e.postSeen > 0)
  const excludedTasks = all.length - eligible.length
  if (eligible.length < 2) {
    return {
      eligibleTasks: eligible.length,
      excludedTasks,
      halfA: null,
      halfB: null,
      overallDelta: null,
      bothHalvesPositive: null,
      halvesDisagree: null,
      winnerCurseRisk: null,
    }
  }
  const sorted = [...eligible].sort((a, b) => a.id.localeCompare(b.id))
  const a = sorted.filter((_, i) => i % 2 === 0)
  const b = sorted.filter((_, i) => i % 2 === 1)
  const halfA = sideMean(a)
  const halfB = sideMean(b)
  const overallDelta = sorted.reduce((sum, e) => sum + taskDelta(e), 0) / sorted.length
  const bothHalvesPositive = halfA!.deltaMean > 0 && halfB!.deltaMean > 0
  const halvesDisagree =
    (halfA!.deltaMean > 0 && halfB!.deltaMean < 0) || (halfA!.deltaMean < 0 && halfB!.deltaMean > 0)
  const winnerCurseRisk = overallDelta > 0 && !bothHalvesPositive
  return {
    eligibleTasks: eligible.length,
    excludedTasks,
    halfA,
    halfB,
    overallDelta,
    bothHalvesPositive,
    halvesDisagree,
    winnerCurseRisk,
  }
}

export interface SplitHalfRecordRow extends SplitHalfSummary {
  recordId: string
  skillName?: string
  timestamp?: string
  verdict?: ImprovementVerdict
}

/** 每条可分的 taskEvidence 记录一行；<2 题不可分的不产生行。 */
export function computeSplitHalfRecords(records: ImprovementRecord[]): SplitHalfRecordRow[] {
  const rows: SplitHalfRecordRow[] = []
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const summary = computeSplitHalf(r.taskEvidence)
    if (summary.eligibleTasks < 2) continue
    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      ...(r.timestamp ? { timestamp: r.timestamp } : {}),
      verdict: r.verdict,
      ...summary,
    })
  }
  return rows
}

function signed(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
}

function label(s: SplitHalfSummary): string {
  if (s.winnerCurseRisk) return '⚠️ 单半驱动（赢家诅咒风险）'
  if (s.bothHalvesPositive) return '双半一致为正 ✅'
  if (s.halvesDisagree) return '两半方向相反'
  return '两半未同向为正'
}

/** 测量回执的单行读数；不足 2 题可计分半时返回 null（整行不打）。 */
export function formatSplitHalfLine(evidence: TaskEvidence[] | undefined): string | null {
  const s = computeSplitHalf(evidence)
  if (s.halfA === null || s.halfB === null || s.overallDelta === null) return null
  const excluded = s.excludedTasks > 0 ? `，排除 ${s.excludedTasks} 题` : ''
  return (
    `🧾 双重核对接受（Winner's Curse，只读）: 整体 Δ ${signed(s.overallDelta)} · ` +
    `A 半 ${signed(s.halfA.deltaMean)}（n=${s.halfA.tasks}） · ` +
    `B 半 ${signed(s.halfB.deltaMean)}（n=${s.halfB.tasks}） · ${label(s)}` +
    `（按 id 交替确定性分半${excluded}）`
  )
}

export function renderSplitHalfReport(records: ImprovementRecord[]): string {
  const all = computeSplitHalfRecords(records)
  const lines: string[] = ['', "### 双重核对接受（Winner's Curse，只读 · 未判定）"]
  lines.push(
    '说明: 逐题 taskEvidence 按 id 排序后交替分到 A/B 两半（确定性，不按结果挑选）；两半都为正才算双半一致，整体为正但有一半 ≤ 0 标 ⚠️ 单半驱动（赢家诅咒风险）。只读，不进任何闸门 / 判定 / 试用期。',
  )
  if (all.length === 0) {
    lines.push('- 暂无可分半（≥2 题）的 taskEvidence 记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  const sorted = [...all].sort(
    (a, b) =>
      (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.recordId.localeCompare(b.recordId),
  )
  for (const r of sorted.slice(0, 10)) {
    const excluded = r.excludedTasks > 0 ? `，排除 ${r.excludedTasks} 题` : ''
    lines.push(
      `- ${r.recordId}${r.skillName ? ` · ${r.skillName}` : ''}${r.verdict ? ` [${r.verdict}]` : ''} · 整体 Δ ${signed(r.overallDelta!)} · A 半 ${signed(r.halfA!.deltaMean)}（n=${r.halfA!.tasks}） · B 半 ${signed(r.halfB!.deltaMean)}（n=${r.halfB!.tasks}） · ${label(r)}${excluded}`,
    )
  }
  if (sorted.length > 10) lines.push(`… 另有 ${sorted.length - 10} 条未列出`)
  const confirmed = all.filter((r) => r.bothHalvesPositive === true).length
  const risk = all.filter((r) => r.winnerCurseRisk === true).length
  const disagree = all.filter((r) => r.halvesDisagree === true).length
  lines.push(
    `- 双半一致为正: ${confirmed}/${all.length} 条可分记录 · 单半驱动风险: ${risk} · 两半方向相反: ${disagree}`,
  )
  return lines.join('\n')
}
