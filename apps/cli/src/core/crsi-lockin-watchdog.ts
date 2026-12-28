/**
 * Skill Lock-In（arXiv 2612.38463，PAWL）任意时刻有效置信序列只读看门狗。
 *
 * 自改进技能库会在「持续评估」下仍留住有害经验：重复查看固定样本置信区间会
 * 抬高假阳性（optional stopping / repeated inspection），而按使用次数归一的
 * 成功率也挡不住乐观反馈。PAWL 的做法是：在路由到的任务上用任务匹配的无技能
 * 参照形成残差 d = y(skill) − p̂₀(x) ∈ [−1,1]，再放入任意时刻有效
 * （anytime-valid）的 PrPl-EB 置信序列 [L,U]：
 *   - U < 0     ⇒ 认证负贡献（可退休读数；零边界）；
 *   - L ≥ b     ⇒ 认证帮助（b 默认 0，准入容差可显式选择）；
 *   - 其余      ⇒ unresolved。
 *
 * 本模块做确定性只读近似：以测量台账 `taskEvidence` 的逐题通过率差
 * d = postRate − baseRate 作为配对残差（同题无技能臂 = base 臂），按 skill
 * 时间序累积。PrPl-EB 构造逐字取自论文附录 A.2（δ 按 J_max union bound 分配）。
 * 另给固定样本 95% 区间作对照：若固定-look 区间排除 0 而序列仍含 0，标
 * ⚠️ 重复检查失效风险（多看不等于证据）。
 *
 * 边界：本读数不做随机扣留、不自动退休、不写台账；暴露稀释（稀疏使用 ÷
 * 全部机会）因台账无机会分母记未测得。不进任何 verdict / 闸门 / 试用期。
 */
import type { ImprovementRecord } from './improvement-track'
import type { TaskEvidence } from './task-performance'

export const LOCKIN_DEFAULT_DELTA = 0.05
export const LOCKIN_DEFAULT_JMAX = 200
export const LOCKIN_DEFAULT_ADMISSION_BAR = 0

export interface LockInWatchdogOptions {
  /** 家族错误预算 δ（默认 0.05）。 */
  delta?: number
  /** union bound 的技能数上限 J_max（默认 200）；每技能 δ_j = δ / J_max。 */
  jMax?: number
  /** 准入条 b（残差尺度；默认 0 = 零边界，负数放宽）。 */
  admissionBar?: number
}

export interface ConfidenceSequenceStep {
  t: number
  /** d 尺度（残差）下的序列下界。 */
  lower: number
  /** d 尺度下的序列上界。 */
  upper: number
  /** d 尺度下的加权中心。 */
  center: number
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x))
}

/**
 * PrPl-EB 任意时刻有效置信序列（论文附录 A.2）。
 * 输入残差 d_i ∈ [−1,1]；先缩放 x_i = (d_i+1)/2 ∈ [0,1]（单位宽度）跑经验
 * Bernstein 构造，再映射回 d 尺度。空序列返回 []。
 */
export function prplEbSequence(
  residuals: number[],
  options: { delta?: number; jMax?: number } = {},
): ConfidenceSequenceStep[] {
  const delta = options.delta ?? LOCKIN_DEFAULT_DELTA
  const jMax = options.jMax ?? LOCKIN_DEFAULT_JMAX
  if (!(delta > 0 && delta <= 1) || !(jMax >= 1)) return []
  const deltaJ = delta / jMax
  const ell = Math.log(2 / deltaJ)
  const steps: ConfidenceSequenceStep[] = []
  let prefixX = 0
  let lambdaSum = 0
  let weightedSum = 0
  let varianceSum = 0
  let penaltySum = 0
  for (let i = 1; i <= residuals.length; i++) {
    const raw = residuals[i - 1]
    const d = clamp(typeof raw === 'number' && Number.isFinite(raw) ? raw : 0, -1, 1)
    const x = (d + 1) / 2
    // 除以 i 含一个初始零残差（论文：with one initial zero residual for stabilization）。
    const m = clamp(prefixX / i, 0, 1)
    const v = (x - m) ** 2
    const lambda = Math.min(0.75, Math.sqrt((2 * ell) / ((0.25 + varianceSum) * Math.log(1 + i))))
    varianceSum += v
    const psi = -Math.log(1 - lambda) - lambda
    penaltySum += v * psi
    lambdaSum += lambda
    weightedSum += lambda * x
    prefixX += x
    const centerX = weightedSum / lambdaSum
    const halfWidth = (ell + penaltySum) / lambdaSum
    const lowerX = Math.max(0, centerX - halfWidth)
    const upperX = Math.min(1, centerX + halfWidth)
    steps.push({
      t: i,
      lower: 2 * lowerX - 1,
      upper: 2 * upperX - 1,
      center: 2 * centerX - 1,
    })
  }
  return steps
}

export type LockInStatus = 'certified-negative' | 'certified-helpful' | 'unresolved' | 'unmeasured'

export interface LockInSkillRow {
  skillName: string
  records: number
  /** 可计逐题残差数（跨记录累积）。 */
  observations: number
  excludedTasks: number
  /** 未加权残差均值（诊断用，不等于序列加权中心）。 */
  meanResidual: number | null
  anytimeLower: number | null
  anytimeUpper: number | null
  anytimeCenter: number | null
  /** 固定-look 95% 正态近似区间（仅作对照；重复查看时不再有效）。 */
  naiveLower: number | null
  naiveUpper: number | null
  status: LockInStatus
  /** 固定-look 区间是否排除 0（仅当可算时）。 */
  naiveExcludesZero: boolean | null
  /** 固定-look 排除 0 而任意时刻序列仍含 0 ⇒ ⚠️ 重复检查失效风险。 */
  repeatedInspectionRisk: boolean
  /** 序列首次排除 0 的观察序号（无则 null）。 */
  firstDecisiveAt: number | null
}

export interface LockInWatchdogReport {
  admissionBar: number
  delta: number
  jMax: number
  rows: LockInSkillRow[]
  counts: {
    certifiedNegative: number
    certifiedHelpful: number
    unresolved: number
    unmeasured: number
    repeatedInspectionRisk: number
  }
}

function finiteEvidence(e: TaskEvidence): boolean {
  return [e.basePass, e.baseSeen, e.postPass, e.postSeen].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
}

function taskResidual(e: TaskEvidence): number {
  const baseRate = clamp(e.basePass / e.baseSeen, 0, 1)
  const postRate = clamp(e.postPass / e.postSeen, 0, 1)
  return clamp(postRate - baseRate, -1, 1)
}

function naive95(residuals: number[]): { lower: number; upper: number } | null {
  if (residuals.length < 2) return null
  const n = residuals.length
  const mean = residuals.reduce((s, x) => s + x, 0) / n
  const variance = residuals.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)
  const half = 1.96 * Math.sqrt(Math.max(0, variance) / n)
  return { lower: clamp(mean - half, -1, 1), upper: clamp(mean + half, -1, 1) }
}

interface SkillSeries {
  skillName: string
  records: number
  excludedTasks: number
  residuals: number[]
}

function collectSeries(records: ImprovementRecord[]): SkillSeries[] {
  const bySkill = new Map<string, SkillSeries>()
  const ordered = [...records].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
  )
  for (const r of ordered) {
    const evidence = Array.isArray(r.taskEvidence) ? r.taskEvidence : []
    if (evidence.length === 0) continue
    const skillName = r.skillName?.trim() || '（未标 skill）'
    let series = bySkill.get(skillName)
    if (!series) {
      series = { skillName, records: 0, excludedTasks: 0, residuals: [] }
      bySkill.set(skillName, series)
    }
    series.records += 1
    const sorted = [...evidence].sort((a, b) => a.id.localeCompare(b.id))
    for (const e of sorted) {
      if (!finiteEvidence(e) || e.baseSeen <= 0 || e.postSeen <= 0) {
        series.excludedTasks += 1
        continue
      }
      series.residuals.push(taskResidual(e))
    }
  }
  return [...bySkill.values()]
}

/** 计算按 skill 的任意时刻有效看门狗读数。纯函数、只读、不读盘。 */
export function computeLockInWatchdog(
  records: ImprovementRecord[],
  options: LockInWatchdogOptions = {},
): LockInWatchdogReport {
  const delta = options.delta ?? LOCKIN_DEFAULT_DELTA
  const jMax = options.jMax ?? LOCKIN_DEFAULT_JMAX
  const admissionBar = options.admissionBar ?? LOCKIN_DEFAULT_ADMISSION_BAR
  const rows: LockInSkillRow[] = []
  for (const series of collectSeries(records)) {
    const residuals = series.residuals
    const observations = residuals.length
    if (observations === 0) {
      rows.push({
        skillName: series.skillName,
        records: series.records,
        observations: 0,
        excludedTasks: series.excludedTasks,
        meanResidual: null,
        anytimeLower: null,
        anytimeUpper: null,
        anytimeCenter: null,
        naiveLower: null,
        naiveUpper: null,
        status: 'unmeasured',
        naiveExcludesZero: null,
        repeatedInspectionRisk: false,
        firstDecisiveAt: null,
      })
      continue
    }
    const steps = prplEbSequence(residuals, { delta, jMax })
    const final = steps[steps.length - 1]!
    const meanResidual = residuals.reduce((s, x) => s + x, 0) / observations
    const naive = naive95(residuals)
    const naiveExcludesZero = naive === null ? null : naive.lower > 0 || naive.upper < 0
    const anytimeExcludesZero = final.lower > 0 || final.upper < 0
    const status: LockInStatus =
      final.upper < 0
        ? 'certified-negative'
        : final.lower >= admissionBar
          ? 'certified-helpful'
          : 'unresolved'
    const firstDecisive = steps.find((s) => s.lower > 0 || s.upper < 0)
    rows.push({
      skillName: series.skillName,
      records: series.records,
      observations,
      excludedTasks: series.excludedTasks,
      meanResidual,
      anytimeLower: final.lower,
      anytimeUpper: final.upper,
      anytimeCenter: final.center,
      naiveLower: naive?.lower ?? null,
      naiveUpper: naive?.upper ?? null,
      status,
      naiveExcludesZero,
      repeatedInspectionRisk: naiveExcludesZero === true && !anytimeExcludesZero,
      firstDecisiveAt: firstDecisive?.t ?? null,
    })
  }
  rows.sort((a, b) => b.observations - a.observations || a.skillName.localeCompare(b.skillName))
  return {
    admissionBar,
    delta,
    jMax,
    rows,
    counts: {
      certifiedNegative: rows.filter((r) => r.status === 'certified-negative').length,
      certifiedHelpful: rows.filter((r) => r.status === 'certified-helpful').length,
      unresolved: rows.filter((r) => r.status === 'unresolved').length,
      unmeasured: rows.filter((r) => r.status === 'unmeasured').length,
      repeatedInspectionRisk: rows.filter((r) => r.repeatedInspectionRisk).length,
    },
  }
}

function pp(x: number): string {
  return `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}pp`
}

function statusLabel(s: LockInStatus): string {
  switch (s) {
    case 'certified-negative':
      return '认证负贡献（U<0）'
    case 'certified-helpful':
      return '认证帮助（L≥b）'
    case 'unresolved':
      return 'unresolved'
    default:
      return '未测得'
  }
}

export function renderLockInWatchdogReport(
  records: ImprovementRecord[],
  options: LockInWatchdogOptions = {},
): string {
  const report = computeLockInWatchdog(records, options)
  const lines: string[] = [
    '',
    '### 🐕 技能锁死看门狗（Skill Lock-In / PrPl-EB 置信序列，只读 · 未判定）',
    `说明: 逐题 taskEvidence 残差 d = postRate − baseRate ∈ [−1,1] 按 skill 时间序累积，经任意时刻有效（anytime-valid）PrPl-EB 置信序列给出 [L,U]（δ=${report.delta} 按 J_max=${report.jMax} union bound 分配；零边界 / 准入条 b=${report.admissionBar}）。U<0 认证负贡献（可退休读数），L≥b 认证帮助，其余 unresolved。固定-look 95% 区间仅作对照：若它排除 0 而序列仍含 0 ⇒ ⚠️ 重复检查失效风险（多看不等于证据）。暴露稀释（稀疏使用 ÷ 全部机会）无机会分母 ⇒ 未测得。只读，不做随机扣留、不自动退休、不进任何闸门 / 判定 / 试用期。`,
  ]
  if (report.rows.length === 0) {
    lines.push('- 暂无带 taskEvidence 的 skill 记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  for (const r of report.rows.slice(0, 10)) {
    if (r.observations === 0) {
      lines.push(
        `- ${r.skillName} · 记录 ${r.records} · 可计 0 题（排除 ${r.excludedTasks}）· 未测得`,
      )
      continue
    }
    const naive =
      r.naiveLower !== null && r.naiveUpper !== null
        ? `固定-look 95% [${pp(r.naiveLower)}, ${pp(r.naiveUpper)}]`
        : '固定-look 95% 未测得'
    const risk = r.repeatedInspectionRisk ? ' ⚠️ 重复检查失效风险（固定-look 显著 · 序列含 0）' : ''
    const excluded = r.excludedTasks > 0 ? `，排除 ${r.excludedTasks} 题` : ''
    lines.push(
      `- ${r.skillName} · 记录 ${r.records} · n=${r.observations}${excluded} · d 均值 ${pp(r.meanResidual!)} · anytime [${pp(r.anytimeLower!)}, ${pp(r.anytimeUpper!)}] · ${naive} · ${statusLabel(r.status)}${risk}`,
    )
  }
  if (report.rows.length > 10) lines.push(`… 另有 ${report.rows.length - 10} 个 skill 未列出`)
  lines.push(
    `- 认证负贡献: ${report.counts.certifiedNegative} · 认证帮助: ${report.counts.certifiedHelpful} · unresolved: ${report.counts.unresolved} · 未测得: ${report.counts.unmeasured} · ⚠️ 重复检查失效风险: ${report.counts.repeatedInspectionRisk}`,
  )
  return lines.join('\n')
}
