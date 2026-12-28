/**
 * 经验引导进展（VEL，arXiv 2612.18128，只读 · 未判定）。
 *
 * VEL 把「经验学习」写成跨尝试序列：同一任务连续尝试 N 次，相邻尝试之间只传一份
 * 蒸馏出的文本经验 e^n（经验瓶颈）；用环境可验证的进度信号 VAS（v ∈ [0,1]）衡量
 * 每次尝试，并以相邻两次的差 EGAR = v^{n+1} − v^n 作为经验的奖励 —— 直接奖励
 * 「让下一次尝试比上一次更进一步」的经验，而不是只看最终是否成功。优势估计按
 * **转场位置**分组归一（同一 n→n+1 位置的 EGAR 一起标准化）：第一次尝试后的经验
 * 可提升空间大、后面的经验可提升空间递减，跨位置混归一会让信号失准。
 *
 * 本模块做确定性只读近似：
 *   - VAS 取每次测量候选臂的绝对分（postScores 均值 / 100，clamp 到 [0,1]）；
 *     分缺席时退回逐题 taskEvidence 的 post 通过率均值；都不可测 = 未测得。
 *   - 尝试序列有两条台账来源：按 skill 时间序的 skill 序列，与方向台账
 *     （direction 尝试按 proposalId 精确 join 测量记录）的方向序列；相邻可测
 *     尝试给出 EGAR = v_{n+1} − v_n ∈ [−1,1]。
 *   - 转场位置 n 的组内标准化优势 (EGAR − μ_n)/(σ_n + ε)，组内 < 2 条 ⇒ null。
 *   - 经验有效率 = EGAR > 0 的转场占比（positive advancement）。
 * 只读：不进任何 verdict / 闸门 / 试用期，不写台账。
 */
import type { ImprovementRecord } from './improvement-track'
import type { CrsiDirection } from './crsi-direction'
import type { TaskEvidence } from './task-performance'

/** 组内标准化优势的防零除项。 */
export const ADVANCEMENT_EPSILON = 1e-9

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x))
}

function finiteNumber(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function stdDev(xs: number[]): number | null {
  const m = mean(xs)
  if (m === null) return null
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length)
}

export interface AttemptProgressSource {
  baselineScores?: number[]
  postScores?: number[]
  taskEvidence?: TaskEvidence[]
}

/**
 * VAS 类进度 v ∈ [0,1]：候选臂绝对分（postScores 均值 / 100）；没有可用分时
 * 退回逐题 post 通过率均值；两者都不可测 ⇒ null（未测得，不补 0）。
 */
export function attemptProgress(src: AttemptProgressSource): number | null {
  if (
    Array.isArray(src.postScores) &&
    src.postScores.length > 0 &&
    src.postScores.every(finiteNumber)
  ) {
    const m = mean(src.postScores)!
    return clamp01(m / 100)
  }
  if (Array.isArray(src.taskEvidence)) {
    const rates: number[] = []
    for (const e of src.taskEvidence) {
      if (!e || !finiteNumber(e.postPass) || !finiteNumber(e.postSeen) || e.postSeen <= 0) continue
      rates.push(clamp01(e.postPass / e.postSeen))
    }
    const m = mean(rates)
    if (m !== null) return m
  }
  return null
}

export interface AdvancementTransition {
  trialKind: 'skill' | 'direction'
  trialId: string
  /** 转场位置 n（trial 内第 n → n+1 次可测尝试，0 起）。 */
  position: number
  previousRecordId: string
  recordId: string
  previousProgress: number
  progress: number
  /** EGAR = v_{n+1} − v_n ∈ [−1,1]。 */
  egar: number
  /** 同一转场位置组内标准化优势 (EGAR − μ_n)/(σ_n + ε)；组内 < 2 条 ⇒ null（未测得）。 */
  transitionAdvantage: number | null
}

export interface AdvancementPositionSummary {
  position: number
  count: number
  meanEgar: number | null
  /** 组内总体标准差；组内 < 2 条 ⇒ null（未测得，不补 0）。 */
  stdEgar: number | null
  positiveCount: number
  positiveRatio: number | null
}

export interface AdvancementViewSummary {
  /** 有 ≥1 个转场（≥2 次可测尝试）的 trial 数。 */
  trials: number
  transitions: number
  meanEgar: number | null
  /** 经验有效率：EGAR > 0 的转场占比；无转场 ⇒ null。 */
  effectiveRatio: number | null
  positions: AdvancementPositionSummary[]
  rows: AdvancementTransition[]
}

export interface AdvancementReport {
  /** 去重后带可测进度且有 skill 名的记录数。 */
  measurableRecords: number
  /** 去重后不可测的记录数（无分数 / 无 skill 名 / 旧记录未测得）。 */
  excludedRecords: number
  skill: AdvancementViewSummary
  direction: AdvancementViewSummary
  /** 方向台账中未能按 proposalId 精确 join 到可测记录的尝试条数（不推断）。 */
  unmatchedDirectionAttempts: number
}

interface Trial {
  kind: 'skill' | 'direction'
  id: string
  /** 按尝试顺序排列、带可测进度的记录。 */
  records: ImprovementRecord[]
}

function summarizeView(kind: 'skill' | 'direction', trials: Trial[]): AdvancementViewSummary {
  const rawRows: Omit<AdvancementTransition, 'transitionAdvantage'>[] = []
  for (const trial of trials) {
    if (trial.records.length < 2) continue
    for (let i = 1; i < trial.records.length; i++) {
      const prev = trial.records[i - 1]!
      const curr = trial.records[i]!
      const prevV = attemptProgress(prev)
      const currV = attemptProgress(curr)
      if (prevV === null || currV === null) continue
      rawRows.push({
        trialKind: kind,
        trialId: trial.id,
        position: i - 1,
        previousRecordId: prev.id,
        recordId: curr.id,
        previousProgress: prevV,
        progress: currV,
        egar: currV - prevV,
      })
    }
  }
  if (rawRows.length === 0) {
    return {
      trials: trials.filter((t) => t.records.length >= 2).length,
      transitions: 0,
      meanEgar: null,
      effectiveRatio: null,
      positions: [],
      rows: [],
    }
  }
  const byPos = new Map<number, Omit<AdvancementTransition, 'transitionAdvantage'>[]>()
  for (const r of rawRows) {
    const arr = byPos.get(r.position) ?? []
    arr.push(r)
    byPos.set(r.position, arr)
  }
  const positions: AdvancementPositionSummary[] = []
  for (const [position, group] of [...byPos.entries()].sort((a, b) => a[0] - b[0])) {
    const egars = group.map((r) => r.egar)
    const positiveCount = egars.filter((x) => x > 0).length
    positions.push({
      position,
      count: group.length,
      meanEgar: mean(egars),
      stdEgar: egars.length >= 2 ? stdDev(egars) : null,
      positiveCount,
      positiveRatio: positiveCount / group.length,
    })
  }
  const rows: AdvancementTransition[] = rawRows.map((r) => {
    const group = byPos.get(r.position)!
    if (group.length < 2) return { ...r, transitionAdvantage: null }
    const mu = mean(group.map((g) => g.egar))!
    const sigma = stdDev(group.map((g) => g.egar))!
    return { ...r, transitionAdvantage: (r.egar - mu) / (sigma + ADVANCEMENT_EPSILON) }
  })
  const positives = rawRows.filter((r) => r.egar > 0).length
  return {
    trials: new Set(rawRows.map((r) => r.trialId)).size,
    transitions: rawRows.length,
    meanEgar: mean(rawRows.map((r) => r.egar)),
    effectiveRatio: positives / rawRows.length,
    positions,
    rows,
  }
}

/**
 * 计算经验引导进展读数（纯函数、只读）。`directions` 缺席时方向序列留空、
 * 全部不可匹配计数为 0（不是把「没有方向台账」读成「方向尝试没进展」）。
 */
export function computeAdvancement(
  records: ImprovementRecord[],
  directions: CrsiDirection[] = [],
): AdvancementReport {
  const byId = new Map<string, ImprovementRecord>()
  for (const r of records) byId.set(r.id, r)
  const deduped = [...byId.values()]

  const measurable = deduped.filter((r) => attemptProgress(r) !== null)
  const measurableById = new Map(measurable.map((r) => [r.id, r]))

  // skill 序列：同 skill 的记录按时间序（同刻按 id 定序，确定性）；无 skill 名者不进任何序列。
  const skillGroups = new Map<string, ImprovementRecord[]>()
  for (const r of measurable) {
    if (typeof r.skillName !== 'string' || r.skillName.length === 0) continue
    const arr = skillGroups.get(r.skillName) ?? []
    arr.push(r)
    skillGroups.set(r.skillName, arr)
  }
  const skillTrials: Trial[] = []
  for (const [skillName, rs] of [...skillGroups.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const ordered = [...rs].sort(
      (a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? '') || a.id.localeCompare(b.id),
    )
    skillTrials.push({ kind: 'skill', id: `skill:${skillName}`, records: ordered })
  }

  // 方向序列：attempt.proposalId 精确 join 测量记录（不按时间猜、不推断）。
  let unmatchedDirectionAttempts = 0
  const directionTrials: Trial[] = []
  for (const d of directions) {
    const matched: ImprovementRecord[] = []
    for (const a of d.attempts) {
      const rec = measurableById.get(a.proposalId)
      if (!rec) {
        unmatchedDirectionAttempts += 1
        continue
      }
      matched.push(rec)
    }
    directionTrials.push({ kind: 'direction', id: `direction:${d.id}`, records: matched })
  }

  return {
    measurableRecords: measurable.length,
    excludedRecords: deduped.length - measurable.length,
    skill: summarizeView('skill', skillTrials),
    direction: summarizeView('direction', directionTrials),
    unmatchedDirectionAttempts,
  }
}

function signed(x: number, digits: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${Math.round(x * 100)}%`
}

function renderPositions(positions: AdvancementPositionSummary[]): string[] {
  if (positions.length === 0) return []
  const lines = [
    '| 位置 n→n+1 | 转场数 | 均值 EGAR | 标准差 | 正进展率 |',
    '|------|------|------|------|------|',
  ]
  for (const p of positions) {
    lines.push(
      `| ${p.position}→${p.position + 1} | ${p.count} | ${p.meanEgar === null ? '—' : signed(p.meanEgar, 3)} | ${p.stdEgar === null ? '—' : p.stdEgar.toFixed(3)} | ${pct(p.positiveRatio)}（${p.positiveCount}/${p.count}） |`,
    )
  }
  return lines
}

function renderView(label: string, view: AdvancementViewSummary): string[] {
  const lines: string[] = []
  lines.push(
    `- ${label}: ${view.trials} 个 trial（≥2 次可测尝试）· ${view.transitions} 个转场 · 均值 EGAR ${view.meanEgar === null ? '未测得' : signed(view.meanEgar, 3)} · 经验有效率 ${pct(view.effectiveRatio)}`,
  )
  if (view.positions.length > 0) {
    lines.push(...renderPositions(view.positions))
  }
  return lines
}

export function renderAdvancementReport(report: AdvancementReport): string {
  const lines: string[] = ['', '### 📈 经验引导进展（VEL，只读 · 未判定）']
  lines.push(
    '说明: VEL（arXiv 2612.18128）以相邻尝试的可验证进度差 EGAR = v_{n+1} − v_n 奖励经验蒸馏，并按转场位置 n→n+1 分组归一优势 —— 直接奖励「让下一次尝试比上一次更进一步」的经验，而非只看最终成功。这里 v = 候选臂绝对分均值 / 100（无分时退回逐题 post 通过率均值），尝试序列取自 skill 时间序与方向台账（proposalId 精确 join）；转场位置组内 < 2 条时优势记未测得（不补 0）。只读，不进任何 verdict / 闸门 / 试用期。',
  )
  if (report.measurableRecords === 0) {
    lines.push('- 暂无可测进度的记录（未测得 ≠ 0）。')
    if (report.unmatchedDirectionAttempts > 0) {
      lines.push(
        `- 方向台账未匹配到可测记录的尝试: ${report.unmatchedDirectionAttempts} 条（不推断）`,
      )
    }
    return lines.join('\n')
  }
  const excluded =
    report.excludedRecords > 0 ? `（排除 ${report.excludedRecords} 条不可测记录）` : ''
  lines.push(`- 可测记录: ${report.measurableRecords}${excluded}`)
  lines.push(...renderView('skill 序列', report.skill))
  lines.push(...renderView('方向序列', report.direction))
  if (report.unmatchedDirectionAttempts > 0) {
    lines.push(
      `- 方向台账未匹配到可测记录的尝试: ${report.unmatchedDirectionAttempts} 条（按 proposalId 精确 join，不推断）`,
    )
  }
  if (report.skill.transitions === 0 && report.direction.transitions === 0) {
    lines.push('- 暂无可测转场（未测得 ≠ 0）。')
  }
  return lines.join('\n')
}

/**
 * 回执单行读数：与同一 skill 的上一次可测尝试比较 EGAR。
 * 任一侧进度未测得 ⇒ null（整行不打）。
 */
export function formatAdvancementLine(
  previous: AttemptProgressSource | null | undefined,
  current: AttemptProgressSource,
): string | null {
  const currV = attemptProgress(current)
  if (currV === null) return null
  const prevV = previous ? attemptProgress(previous) : null
  if (prevV === null) return null
  const egar = currV - prevV
  const label = egar > 0 ? '正进展 ✅' : egar < 0 ? '负进展 ⚠️' : '持平'
  return `📈 经验引导进展（VEL，只读）: 本次 v=${currV.toFixed(2)}（上次 ${prevV.toFixed(2)}）· EGAR ${signed(egar, 3)}（${label}）（只读、未判定）`
}

/**
 * 找同一 skill 在上一次可测尝试（按时间序；传入当前记录的 id/timestamp 以排除自身）。
 * 没有可测先例 ⇒ null。只做精确 skill 名匹配，不跨 skill 推断。
 */
export function latestPriorAttempt(
  records: ImprovementRecord[],
  current: { id?: string; skillName?: string; timestamp?: string },
): ImprovementRecord | null {
  if (!current.skillName) return null
  const curTs = current.timestamp ?? ''
  let best: ImprovementRecord | null = null
  for (const r of records) {
    if (currId(r, current.id)) continue
    if (r.skillName !== current.skillName) continue
    if (attemptProgress(r) === null) continue
    const ts = r.timestamp ?? ''
    if (curTs && ts && ts > curTs) continue
    if (
      best === null ||
      (best.timestamp ?? '').localeCompare(ts) < 0 ||
      ((best.timestamp ?? '') === ts && best.id.localeCompare(r.id) < 0)
    ) {
      best = r
    }
  }
  return best
}

function currId(r: { id: string }, id: string | undefined): boolean {
  return id !== undefined && r.id === id
}
