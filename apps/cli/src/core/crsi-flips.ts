/**
 * CLS-RSI（arXiv 2612.35114）配对翻转 + 两速准入只读诊断。
 *
 * 论文把每次自修改当一次 model edit，按四个判据检查：
 *   - fixes / regressions（一对逐题翻转）：g = fixes − breaks 是净增益；
 *     均值上升可以掩盖许多负翻转，所以要看逐题配对；
 *   - efficacy：动机失败上修好的比例；locality = 1 − NFR：本该不变的已解
 *     题上负翻转率 NFR = breaks / n；
 *   - 两速：快速 wake 只做宽松配对准入（g ≥ g_min，默认 1）；慢速 sleep /
 *     巩固门要求留出损失不超过重跑噪声 m(n) = ⌈z·√(ρn)⌉，且 g ≥ g_s 或
 *     （g ≥ 0 且 token 成本不增）。
 *
 * 本模块做确定性只读近似：`taskEvidence` 只有逐题通过率（k 次重复），故以
 * 质量加权量代替单次二值翻转：fixes = Σ max(0, post−base)、breaks =
 * Σ max(0, base−post)（单位：任务当量）。ρ 由 base 臂二项近似
 * 2·p·(1−p) 的均值估计（论文 ρ = 0.09 来自重跑不变 harness）。token 成本
 * 缺席 = 未测得，不当作「不增」。
 *
 * 只读：不进任何 verdict / 闸门 / 试用期；不写台账。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import type { TaskEvidence } from './task-performance'

export const FLIPS_DEFAULT_GMIN = 1
export const FLIPS_DEFAULT_Z = 1

export interface FlipOptions {
  /** 唤醒 / 强睡眠门的最小净增益 g_min（默认 1，任务当量）。 */
  gMin?: number
  /** 噪声容限 z（默认 1；重评噪声的 z 倍）。 */
  z?: number
}

export interface FlipSummary {
  /** baseSeen/postSeen > 0 且计数有限的题数（可计）。 */
  eligibleTasks: number
  excludedTasks: number
  /** 质量加权修复量 Σ max(0, post−base)（任务当量）。 */
  fixes: number
  /** 质量加权破坏量 Σ max(0, base−post)（任务当量）。 */
  breaks: number
  /** 净增益 g = fixes − breaks = Σ (post−base)。 */
  netGain: number
  /** 基线未解决质量 Σ (1−baseRate)（可修面）。 */
  failedMass: number
  /** 基线已解决质量 Σ baseRate（不应改坏面）。 */
  solvedMass: number
  /** 有效性 efficacy = fixes / failedMass；无失败面 ⇒ null。 */
  efficacy: number | null
  /** 局部性 locality = 1 − breaks / solvedMass；无已解面 ⇒ null。 */
  locality: number | null
  /** 负翻转率 NFR = breaks / n（题均破坏量）。 */
  negativeFlipRate: number | null
  /** 不变臂重跑分歧率估计 ρ̂ = mean 2·p·(1−p)（base 臂二项近似）；无题 ⇒ null。 */
  estimatedNoise: number | null
  /** 噪声容限 m(n) = ⌈z·√(ρ̂·n)⌉（任务当量）；ρ̂ 缺席 ⇒ null。 */
  noiseMargin: number | null
  /** 睡眠门第一行：净增益 ≥ −m(n)（损失不超过重跑噪声）。 */
  sleepWithinNoise: boolean | null
  /** 唤醒门：g ≥ g_min（修复严格多于破坏）。 */
  wakeAdmissible: boolean | null
  /** 强睡眠门：g ≥ g_min。 */
  sleepGateStrong: boolean | null
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x))
}

function finiteEvidence(e: TaskEvidence): boolean {
  return [e.basePass, e.baseSeen, e.postPass, e.postSeen].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
}

function atLeast(x: number, bound: number): boolean {
  return x >= bound - 1e-9
}

/** 计算一组逐题 evidence 的配对翻转 + 两速门读数。纯函数、只读。 */
export function computeFlips(
  evidence: TaskEvidence[] | undefined,
  options: FlipOptions = {},
): FlipSummary {
  const all = evidence ?? []
  const gMin = options.gMin ?? FLIPS_DEFAULT_GMIN
  const z = options.z ?? FLIPS_DEFAULT_Z
  const eligible = all.filter(finiteEvidence).filter((e) => e.baseSeen > 0 && e.postSeen > 0)
  const excludedTasks = all.length - eligible.length
  let fixes = 0
  let breaks = 0
  let failedMass = 0
  let solvedMass = 0
  let noiseSum = 0
  for (const e of eligible) {
    const base = clamp01(e.basePass / e.baseSeen)
    const post = clamp01(e.postPass / e.postSeen)
    fixes += Math.max(0, post - base)
    breaks += Math.max(0, base - post)
    failedMass += 1 - base
    solvedMass += base
    noiseSum += 2 * base * (1 - base)
  }
  const netGain = fixes - breaks
  const n = eligible.length
  if (n === 0) {
    return {
      eligibleTasks: 0,
      excludedTasks,
      fixes: 0,
      breaks: 0,
      netGain: 0,
      failedMass: 0,
      solvedMass: 0,
      efficacy: null,
      locality: null,
      negativeFlipRate: null,
      estimatedNoise: null,
      noiseMargin: null,
      sleepWithinNoise: null,
      wakeAdmissible: null,
      sleepGateStrong: null,
    }
  }
  const estimatedNoise = noiseSum / n
  const noiseMargin = Math.ceil(z * Math.sqrt(Math.max(0, estimatedNoise) * n))
  return {
    eligibleTasks: n,
    excludedTasks,
    fixes,
    breaks,
    netGain,
    failedMass,
    solvedMass,
    efficacy: failedMass > 0 ? fixes / failedMass : null,
    locality: solvedMass > 0 ? 1 - breaks / solvedMass : null,
    negativeFlipRate: breaks / n,
    estimatedNoise,
    noiseMargin,
    sleepWithinNoise: atLeast(netGain, -noiseMargin),
    wakeAdmissible: atLeast(netGain, gMin),
    sleepGateStrong: atLeast(netGain, gMin),
  }
}

function tokenCostNonIncreasing(
  record: Pick<ImprovementRecord, 'baselineTokens' | 'postTokens'>,
): boolean | null {
  const base = (record.baselineTokens ?? []).filter((n) => Number.isFinite(n))
  const post = (record.postTokens ?? []).filter((n) => Number.isFinite(n))
  if (base.length === 0 || post.length === 0) return null
  const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length
  return mean(post) <= mean(base) + 1e-9
}

export interface FlipRecordRow extends FlipSummary {
  recordId: string
  skillName?: string
  timestamp?: string
  verdict?: ImprovementVerdict
  /** 候选臂与前臂均报 token 时的平均 token 成本是否不增；缺席 = 未测得。 */
  tokenCostNonIncreasing: boolean | null
  /** 睡眠 / 巩固门：g ≥ g_min，或（g ≥ 0 且 token 成本不增）；token 缺席只认强条件。 */
  sleepGate: boolean | null
}

export function computeFlipRecords(
  records: ImprovementRecord[],
  options: FlipOptions = {},
): FlipRecordRow[] {
  const rows: FlipRecordRow[] = []
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const summary = computeFlips(r.taskEvidence, options)
    if (summary.eligibleTasks === 0) continue
    const token = tokenCostNonIncreasing(r)
    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      ...(r.timestamp ? { timestamp: r.timestamp } : {}),
      verdict: r.verdict,
      ...summary,
      tokenCostNonIncreasing: token,
      sleepGate:
        summary.sleepGateStrong === true || (atLeast(summary.netGain, 0) && token === true),
    })
  }
  return rows
}

export interface FlipSkillRow extends FlipSummary {
  skillName: string
  records: number
}

/** 按 skill 汇总（把各记录 taskEvidence 并在一起重算；同题多次各计一次观测）。 */
export function computeFlipSkills(
  records: ImprovementRecord[],
  options: FlipOptions = {},
): FlipSkillRow[] {
  const bySkill = new Map<string, { records: number; evidence: TaskEvidence[] }>()
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const skillName = r.skillName?.trim() || '（未标 skill）'
    let bucket = bySkill.get(skillName)
    if (!bucket) {
      bucket = { records: 0, evidence: [] }
      bySkill.set(skillName, bucket)
    }
    bucket.records += 1
    bucket.evidence.push(...r.taskEvidence)
  }
  const rows: FlipSkillRow[] = []
  for (const [skillName, bucket] of bySkill) {
    const summary = computeFlips(bucket.evidence, options)
    if (summary.eligibleTasks === 0) continue
    rows.push({ skillName, records: bucket.records, ...summary })
  }
  rows.sort((a, b) => b.eligibleTasks - a.eligibleTasks || a.skillName.localeCompare(b.skillName))
  return rows
}

function taskEq(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(2)}`
}

function rate(x: number | null): string {
  return x === null ? '未测得' : `${(x * 100).toFixed(1)}%`
}

function flag(b: boolean | null, yes = '✅', no = '❌'): string {
  return b === null ? '未测得' : b ? yes : no
}

function marginText(s: FlipSummary): string {
  if (s.noiseMargin === null || s.estimatedNoise === null) return 'm(n) 未测得'
  return `m(n)=${s.noiseMargin}（ρ̂=${(s.estimatedNoise * 100).toFixed(1)}%）`
}

/** 测量回执的单行读数；无可计任务时返回 null（整行不打）。 */
export function formatFlipsLine(
  evidence: TaskEvidence[] | undefined,
  options: FlipOptions = {},
): string | null {
  const s = computeFlips(evidence, options)
  if (s.eligibleTasks === 0) return null
  const excluded = s.excludedTasks > 0 ? `，排除 ${s.excludedTasks} 题` : ''
  return (
    `🧾 配对翻转与局部性（CLS-RSI，只读）: 修复 ${taskEq(s.fixes)} · 破坏 ${taskEq(s.breaks)} · ` +
    `净 g ${taskEq(s.netGain)} · efficacy ${rate(s.efficacy)} · locality ${rate(s.locality)} · ` +
    `NFR ${rate(s.negativeFlipRate)} · ${marginText(s)} · 唤醒准入 ${flag(s.wakeAdmissible)}` +
    `（可计 ${s.eligibleTasks} 题${excluded}；质量加权近似）`
  )
}

export function renderFlipsReport(records: ImprovementRecord[], options: FlipOptions = {}): string {
  const gMin = options.gMin ?? FLIPS_DEFAULT_GMIN
  const z = options.z ?? FLIPS_DEFAULT_Z
  const rows = computeFlipRecords(records, options)
  const skills = computeFlipSkills(records, options)
  const lines: string[] = ['', '### 🔁 配对翻转与两速准入（CLS-RSI，只读 · 未判定）']
  lines.push(
    `说明: 质量加权近似（base/post 逐题通过率，非单次二值运行）—— 修复 fixes = Σ max(0, post−base)、破坏 breaks = Σ max(0, base−post)、净增益 g = fixes − breaks、efficacy = fixes / Σ(1−base)、locality = 1 − breaks / Σbase、NFR = breaks / n；唤醒门 g ≥ ${gMin}；睡眠 / 巩固门 g ≥ ${gMin} 或（g ≥ 0 且 token 均耗不增，token 缺席不当作不增）；噪声容限 m(n) = ⌈${z}·√(ρ̂n)⌉，ρ̂ 为 base 臂二项近似 2p(1−p) 均值。只读，不进任何闸门 / 判定 / 试用期。`,
  )
  if (rows.length === 0) {
    lines.push('- 暂无带 taskEvidence 的可计记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  const sorted = [...rows].sort(
    (a, b) =>
      (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.recordId.localeCompare(b.recordId),
  )
  lines.push('逐记录（最近 10 条）:')
  for (const r of sorted.slice(0, 10)) {
    const excluded = r.excludedTasks > 0 ? `，排除 ${r.excludedTasks} 题` : ''
    lines.push(
      `- ${r.recordId}${r.skillName ? ` · ${r.skillName}` : ''}${r.verdict ? ` [${r.verdict}]` : ''} · n=${r.eligibleTasks}${excluded} · 修复 ${taskEq(r.fixes)} · 破坏 ${taskEq(r.breaks)} · g ${taskEq(r.netGain)} · efficacy ${rate(r.efficacy)} · locality ${rate(r.locality)} · NFR ${rate(r.negativeFlipRate)} · ${marginText(r)} · 唤醒 ${flag(r.wakeAdmissible)} · 睡眠门 ${flag(r.sleepGate)}`,
    )
  }
  if (sorted.length > 10) lines.push(`… 另有 ${sorted.length - 10} 条未列出`)
  lines.push('按 skill 汇总:')
  for (const s of skills.slice(0, 10)) {
    lines.push(
      `- ${s.skillName} · 记录 ${s.records} · n=${s.eligibleTasks} · 修复 ${taskEq(s.fixes)} · 破坏 ${taskEq(s.breaks)} · g ${taskEq(s.netGain)} · efficacy ${rate(s.efficacy)} · locality ${rate(s.locality)} · NFR ${rate(s.negativeFlipRate)} · ${marginText(s)} · 唤醒 ${flag(s.wakeAdmissible)} · 睡眠强门 ${flag(s.sleepGateStrong)}`,
    )
  }
  if (skills.length > 10) lines.push(`… 另有 ${skills.length - 10} 个 skill 未列出`)
  const wake = rows.filter((r) => r.wakeAdmissible === true).length
  const sleep = rows.filter((r) => r.sleepGate === true).length
  const beyond = rows.filter((r) => r.sleepWithinNoise === false).length
  lines.push(
    `- 唤醒准入: ${wake}/${rows.length} 条可计记录 · 睡眠 / 巩固门通过: ${sleep}/${rows.length} · 净增益低于噪声容限（损失超噪声）: ${beyond}`,
  )
  return lines.join('\n')
}
