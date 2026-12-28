/**
 * Onus（arXiv 2612.21080）精确配对联检验与证据充分性只读诊断。
 *
 * 论文的判据是「每个改动先假定有罪」：改动只有在**事前登记的配对评估**上
 * 有统计支持的增益、且负对照仍通过，才可保留。一个硬设计规则来自其复算：
 * 9/12 的「增益」只有少于 6 个差异对 —— 双侧精确配对检验在 d 个差异对下
 * 最小可达 p = 2^(1−d)，d<6 时连 0.0625 都到不了，任何效应量都不显著。
 *
 * 本模块做确定性只读近似：对每条带 `taskEvidence` 的记录，把逐题通过率方向
 * 作配对方向（postRate > baseRate 记修好；baseRate > postRate 记弄坏；同分
 * 不计差异对），给：
 *   - 差异对数 d = 修好 + 弄坏；精确双侧符号 / McNemar 检验 p 值；
 *   - 最小可达 p = 2^(1−d)；d ≥ 6 才算「精确检验有可能达到 0.05」；
 *   - 支持增益 = p < 0.05 且修好 > 弄坏；
 *   - 脆弱正增益 = deltaMean > 0 但 d < 6（报告有收益、却不足以做精确检验）。
 * 只读：不进任何 verdict / 闸门 / 试用期；不写台账。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import type { TaskEvidence } from './task-performance'

/** 精确配对检验可达到 0.05 的最小差异对数（2^(1−6)=0.03125 ≤ 0.05）。 */
export const ONUS_MIN_DISCORDANT_PAIRS = 6
export const ONUS_ALPHA = 0.05

export interface ExactPairsSummary {
  /** baseSeen/postSeen > 0 且计数有限的题数（可计）。 */
  eligibleTasks: number
  excludedTasks: number
  /** postRate > baseRate 的题数（修好方向）。 */
  improvedTasks: number
  /** baseRate > postRate 的题数（弄坏方向；也是负对照被破坏的读数）。 */
  worsenedTasks: number
  /** 差异对数 d = improvedTasks + worsenedTasks（同分不计）。 */
  discordantPairs: number
  /** 双侧精确配对符号检验 p 值；无差异对 ⇒ 1（无证据）。 */
  exactPairedP: number | null
  /** 该差异对数下可能达到的最小双侧 p = 2^(1−d)；无差异对 ⇒ 1。 */
  minReachableP: number | null
  /** d ≥ 6（精确检验在 alpha=0.05 下有可能显著）；无可计题 ⇒ null。 */
  sufficientForExactTest: boolean | null
  /** p < 0.05 且修好 > 弄坏。 */
  supportedGain: boolean | null
  /** 负对照破坏读数：有题从较高通过率变低（只读，不是闸门）。 */
  negativeControlsBroken: number | null
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x))
}

function finiteEvidence(e: TaskEvidence): boolean {
  return [e.basePass, e.baseSeen, e.postPass, e.postSeen].every(
    (n) => typeof n === 'number' && Number.isFinite(n),
  )
}

/**
 * 双侧精确配对符号检验（McNemar 精确形式）：d = improved + worsened 个差异对，
 * 零假设各方向概率 0.5。p = min(1, 2 · Σ_{k=0}^{min(improved,worsened)} C(d,k) / 2^d)。
 * d = 0 ⇒ p = 1（no evidence）。
 */
export function exactPairedSignTest(improved: number, worsened: number): number {
  const d = improved + worsened
  if (d <= 0) return 1
  const tail = Math.min(improved, worsened)
  let sum = 0
  let term = 1
  for (let k = 0; k <= tail; k++) {
    if (k > 0) term = (term * (d - k + 1)) / k
    sum += term
  }
  const p = 2 * sum * Math.pow(2, -d)
  return Math.min(1, p)
}

/** 计算一组逐题 evidence 的精确配对检验读数。纯函数、只读。 */
export function computeExactPairs(evidence: TaskEvidence[] | undefined): ExactPairsSummary {
  const all = evidence ?? []
  const eligible = all.filter(finiteEvidence).filter((e) => e.baseSeen > 0 && e.postSeen > 0)
  const excludedTasks = all.length - eligible.length
  let improvedTasks = 0
  let worsenedTasks = 0
  for (const e of eligible) {
    const base = clamp01(e.basePass / e.baseSeen)
    const post = clamp01(e.postPass / e.postSeen)
    if (post > base + 1e-9) improvedTasks += 1
    else if (base > post + 1e-9) worsenedTasks += 1
  }
  if (eligible.length === 0) {
    return {
      eligibleTasks: 0,
      excludedTasks,
      improvedTasks: 0,
      worsenedTasks: 0,
      discordantPairs: 0,
      exactPairedP: null,
      minReachableP: null,
      sufficientForExactTest: null,
      supportedGain: null,
      negativeControlsBroken: null,
    }
  }
  const discordantPairs = improvedTasks + worsenedTasks
  const exactPairedP = exactPairedSignTest(improvedTasks, worsenedTasks)
  const minReachableP = discordantPairs > 0 ? Math.pow(2, 1 - discordantPairs) : 1
  return {
    eligibleTasks: eligible.length,
    excludedTasks,
    improvedTasks,
    worsenedTasks,
    discordantPairs,
    exactPairedP,
    minReachableP,
    sufficientForExactTest: discordantPairs >= ONUS_MIN_DISCORDANT_PAIRS,
    supportedGain: exactPairedP < ONUS_ALPHA && improvedTasks > worsenedTasks,
    negativeControlsBroken: worsenedTasks,
  }
}

export interface ExactPairsRecordRow extends ExactPairsSummary {
  recordId: string
  skillName?: string
  timestamp?: string
  verdict?: ImprovementVerdict
  deltaMean: number
  /** 报告的正增益（deltaMean > 0），与精确检验是否支持无关。 */
  positiveDelta: boolean
  /** 报告正增益但差异对 < 6（任何效应量都到不了 0.05）⇒ 脆弱增益。 */
  fragilePositive: boolean
}

export function computeExactPairsRecords(records: ImprovementRecord[]): ExactPairsRecordRow[] {
  const rows: ExactPairsRecordRow[] = []
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const summary = computeExactPairs(r.taskEvidence)
    if (summary.eligibleTasks === 0) continue
    const positiveDelta = r.deltaMean > 0
    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      ...(r.timestamp ? { timestamp: r.timestamp } : {}),
      verdict: r.verdict,
      deltaMean: r.deltaMean,
      ...summary,
      positiveDelta,
      fragilePositive:
        positiveDelta &&
        summary.discordantPairs < ONUS_MIN_DISCORDANT_PAIRS &&
        summary.supportedGain !== true,
    })
  }
  return rows
}

function signed(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
}

function pText(p: number): string {
  return p < 0.001 ? p.toExponential(2) : p.toFixed(4)
}

/** 测量回执的单行读数；无可计任务时返回 null（整行不打）。 */
export function formatExactPairsLine(evidence: TaskEvidence[] | undefined): string | null {
  const s = computeExactPairs(evidence)
  if (s.eligibleTasks === 0 || s.exactPairedP === null) return null
  const excluded = s.excludedTasks > 0 ? `，排除 ${s.excludedTasks} 题` : ''
  const verdict = s.supportedGain
    ? '支持增益 ✅（p<0.05 且修好>弄坏）'
    : s.sufficientForExactTest
      ? '未达显著（差异对足够，结果不支持增益）'
      : `不足以精确检验（d<${ONUS_MIN_DISCORDANT_PAIRS}，最小可达 p=${pText(s.minReachableP ?? 1)}）`
  return (
    `🧾 精确配对联检验（Onus，只读）: 差异对 d=${s.discordantPairs}（修好 ${s.improvedTasks} · 弄坏 ${s.worsenedTasks}） · ` +
    `精确 p=${pText(s.exactPairedP)} · ${verdict}${excluded}（按题方向；只读、未判定）`
  )
}

export function renderExactPairsReport(records: ImprovementRecord[]): string {
  const rows = computeExactPairsRecords(records)
  const lines: string[] = ['', '### ⚖️ 精确配对联检验与证据充分性（Onus，只读 · 未判定）']
  lines.push(
    `说明: 逐题 taskEvidence 按通过率方向配对（postRate > baseRate 记修好、baseRate > postRate 记弄坏、同分不计差异对）；精确双侧符号 / McNemar 检验 p = min(1, 2·Σ_{k≤min(修好,弄坏)} C(d,k)/2^d)；最小可达 p = 2^(1−d)，故 d < ${ONUS_MIN_DISCORDANT_PAIRS} 时任何效应量都到不了 ${ONUS_ALPHA}（Onus：9/12 增益只有 <6 差异对）。支持增益 = p < ${ONUS_ALPHA} 且修好 > 弄坏；脆弱正增益 = deltaMean > 0 但差异对 < ${ONUS_MIN_DISCORDANT_PAIRS}。只读，不进任何 verdict / 闸门 / 试用期。`,
  )
  if (rows.length === 0) {
    lines.push('- 暂无带 taskEvidence 的可计记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  const sorted = [...rows].sort(
    (a, b) =>
      (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.recordId.localeCompare(b.recordId),
  )
  for (const r of sorted.slice(0, 10)) {
    const excluded = r.excludedTasks > 0 ? `，排除 ${r.excludedTasks} 题` : ''
    const flag = r.fragilePositive ? ' ⚠️ 脆弱正增益（<6 差异对）' : ''
    const supported = r.supportedGain ? ' · 支持增益 ✅' : ''
    lines.push(
      `- ${r.recordId}${r.skillName ? ` · ${r.skillName}` : ''}${r.verdict ? ` [${r.verdict}]` : ''} · Δ ${signed(r.deltaMean)} · n=${r.eligibleTasks}${excluded} · 差异对 d=${r.discordantPairs}（修好 ${r.improvedTasks} · 弄坏 ${r.worsenedTasks}） · 精确 p=${pText(r.exactPairedP ?? 1)} · 最小可达 p=${pText(r.minReachableP ?? 1)}${supported}${flag}`,
    )
  }
  if (sorted.length > 10) lines.push(`… 另有 ${sorted.length - 10} 条未列出`)
  const positives = rows.filter((r) => r.positiveDelta).length
  const supported = rows.filter((r) => r.supportedGain === true).length
  const fragile = rows.filter((r) => r.fragilePositive).length
  const broken = rows.filter((r) => (r.negativeControlsBroken ?? 0) > 0).length
  lines.push(
    `- 报告正增益: ${positives}/${rows.length} 条可计记录 · 精确检验支持: ${supported} · ⚠️ 脆弱正增益（d<${ONUS_MIN_DISCORDANT_PAIRS}）: ${fragile} · 存在弄坏题: ${broken}`,
  )
  return lines.join('\n')
}
