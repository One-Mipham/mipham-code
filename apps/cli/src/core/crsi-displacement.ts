/**
 * ClinEvolve（arXiv 2612.41292）newly-wrong 位移与 unchanged-agent 噪声地板（只读诊断）。
 *
 * 「目标分提高」不等于「改好了」：还要看原本正确的题次里有多少变成错误，并把
 * 这个比例与不变臂重复运行的噪声地板比较。本模块用 `taskEvidence` 的逐题
 * base/post 通过计数做确定性近似（不是患者级配对实验）：
 *   - 新错率   = Σ basePass · (1 − postRate) / Σ basePass
 *   - 噪声地板 = Σ basePass · (1 − baseRate)  / Σ basePass
 *   - excess   = 新错率 − 噪声地板；> 5pp 只标 ⚠️ 读数
 * 只读：不进任何 verdict / 闸门 / 试用期。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import type { TaskEvidence } from './task-performance'

/** ClinEvolve G6 的 5 个百分点阈值（只用于读数标记，不是闸门）。 */
export const NEWLY_WRONG_EXCESS_THRESHOLD = 0.05

export interface NewlyWrongSummary {
  /** basePass > 0 且 postSeen/baseSeen 可用的题数（可计）。 */
  eligibleTasks: number
  /** basePass > 0 但因 postSeen/baseSeen 缺失不可计的题数。 */
  excludedTasks: number
  /** Σ basePass（可计题的基线正确题次质量）。 */
  baselineCorrectMass: number
  newlyWrongRate: number | null
  noiseFloor: number | null
  excess: number | null
  exceedsThreshold: boolean | null
}

function finiteEvidence(e: TaskEvidence): boolean {
  return [e.basePass, e.baseSeen, e.postPass, e.postSeen].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
}

export function computeNewlyWrong(evidence: TaskEvidence[] | undefined): NewlyWrongSummary {
  const initiallyCorrect = (evidence ?? []).filter(finiteEvidence).filter((e) => e.basePass > 0)
  const eligible = initiallyCorrect.filter((e) => e.baseSeen > 0 && e.postSeen > 0)
  const excludedTasks = initiallyCorrect.length - eligible.length
  let mass = 0
  let newlyWrongMass = 0
  let noiseMass = 0
  for (const e of eligible) {
    const baseRate = Math.min(1, Math.max(0, e.basePass / e.baseSeen))
    const postRate = Math.min(1, Math.max(0, e.postPass / e.postSeen))
    mass += e.basePass
    newlyWrongMass += e.basePass * (1 - postRate)
    noiseMass += e.basePass * (1 - baseRate)
  }
  if (mass === 0) {
    return {
      eligibleTasks: eligible.length,
      excludedTasks,
      baselineCorrectMass: 0,
      newlyWrongRate: null,
      noiseFloor: null,
      excess: null,
      exceedsThreshold: null,
    }
  }
  const newlyWrongRate = newlyWrongMass / mass
  const noiseFloor = noiseMass / mass
  const excess = newlyWrongRate - noiseFloor
  return {
    eligibleTasks: eligible.length,
    excludedTasks,
    baselineCorrectMass: mass,
    newlyWrongRate,
    noiseFloor,
    excess,
    exceedsThreshold: excess > NEWLY_WRONG_EXCESS_THRESHOLD,
  }
}

export interface NewlyWrongRecordRow extends NewlyWrongSummary {
  recordId: string
  skillName?: string
  timestamp?: string
  verdict?: ImprovementVerdict
}

/** 每条带 taskEvidence 的记录一行；没有可计/可排除的题时不产生行。 */
export function computeNewlyWrongRecords(records: ImprovementRecord[]): NewlyWrongRecordRow[] {
  const rows: NewlyWrongRecordRow[] = []
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const summary = computeNewlyWrong(r.taskEvidence)
    if (summary.eligibleTasks === 0 && summary.excludedTasks === 0) continue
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

function pct(x: number): string {
  return `${(x * 100).toFixed(1)}%`
}

function signedPp(x: number): string {
  return `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}pp`
}

/** 测量回执的单行读数；没有可计题时返回 null（整行不打）。 */
export function formatNewlyWrongLine(evidence: TaskEvidence[] | undefined): string | null {
  const s = computeNewlyWrong(evidence)
  if (
    s.eligibleTasks === 0 ||
    s.newlyWrongRate === null ||
    s.noiseFloor === null ||
    s.excess === null
  ) {
    return null
  }
  const flag = s.exceedsThreshold
    ? ` ⚠️ > ${(NEWLY_WRONG_EXCESS_THRESHOLD * 100).toFixed(0)}pp`
    : ''
  const excluded = s.excludedTasks > 0 ? `，排除 ${s.excludedTasks} 题` : ''
  return `🧾 newly-wrong 位移（ClinEvolve，只读）: 新错率 ${pct(s.newlyWrongRate)} vs 不变臂噪声地板 ${pct(s.noiseFloor)} · excess ${signedPp(s.excess)}${flag}（可计 ${s.eligibleTasks} 题${excluded}；重复运行近似）`
}

export function renderNewlyWrongReport(records: ImprovementRecord[]): string {
  const all = computeNewlyWrongRecords(records).filter((r) => r.eligibleTasks > 0)
  const lines: string[] = [
    '',
    '### newly-wrong 位移与 unchanged-agent 噪声地板（ClinEvolve，只读 · 未判定）',
  ]
  lines.push(
    '说明: 按 taskEvidence 重复计数近似 —— 新错率 = Σ basePass·(1−postRate) / Σ basePass；噪声地板 = Σ basePass·(1−baseRate) / Σ basePass（不变臂重复运行）；excess > 5pp 仅标 ⚠️ 读数，不进任何闸门。',
  )
  if (all.length === 0) {
    lines.push('- 暂无带 taskEvidence 的可计记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  const sorted = [...all].sort(
    (a, b) =>
      (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.recordId.localeCompare(b.recordId),
  )
  for (const r of sorted.slice(0, 10)) {
    const flag = r.exceedsThreshold
      ? ` ⚠️ > ${(NEWLY_WRONG_EXCESS_THRESHOLD * 100).toFixed(0)}pp`
      : ''
    const excluded = r.excludedTasks > 0 ? `，排除 ${r.excludedTasks} 题` : ''
    lines.push(
      `- ${r.recordId}${r.skillName ? ` · ${r.skillName}` : ''}${r.verdict ? ` [${r.verdict}]` : ''} · 新错率 ${pct(r.newlyWrongRate!)} · 噪声地板 ${pct(r.noiseFloor!)} · excess ${signedPp(r.excess!)}${flag} · 可计 ${r.eligibleTasks} 题${excluded}`,
    )
  }
  if (sorted.length > 10) lines.push(`… 另有 ${sorted.length - 10} 条未列出`)
  const flagged = all.filter((r) => r.exceedsThreshold === true).length
  lines.push(
    `- 超过 ${(NEWLY_WRONG_EXCESS_THRESHOLD * 100).toFixed(0)}pp 地板: ${flagged}/${all.length} 条可计记录`,
  )
  return lines.join('\n')
}
