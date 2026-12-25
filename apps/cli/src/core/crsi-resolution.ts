/**
 * 评估分辨率诊断（Resolution Hypothesis 2611.23068 的只读落点）—— measure-only，
 * 永不进任何 verdict / 闸门 / 试用期。
 *
 * 三块读数：
 *   1. **方差分解**：把同一记录两臂的重复采样方差视为组内评估噪声 σ²，把跨记录
 *      后臂均值的观测方差扣除 σ²/k 后近似为运行间方差 τ²；再用 α=0.05、80% power
 *      的两臂 MDE 公式 `(z_{1-α/2}+z_{1-β})·√(2·(τ²+σ²/k))` 给出最小可检测效应，
 *      并数出 |Δ| < MDE 以及 minEffect < MDE 的记录数；
 *   2. **选择器校准**：对有关联测量记录的决定，统计 approved 里的 false-accept 与
 *      rejected 里的 false-reject（分母只含 improved/regressed 二分，inconclusive
 *      单列）；台账每次只评一个候选 ⇒ 成对选择准确率未测得（null，不是 0）；
 *   3. **环内 vs 重评偏差**：新鲜确认的初始/重评两批 Δ 差值，以及试用期「合并时
 *      post 臂采样」与「观察窗重测」的均值差。
 *
 * 纪律：只读诊断，不改判定、不进闸、不删产物；数据不足一律报 **未测得**（null），
 * 不补 0 —— null ≠ 0。
 */
import type {
  CrsiDecision,
  FreshConfirmationRecord,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'
import type { ProbationRecord } from './probation'

/** 双侧 α=0.05 的正态分位。 */
export const RESOLUTION_Z_ALPHA = 1.959964
/** 80% power（β=0.20）的正态分位。 */
export const RESOLUTION_Z_BETA = 0.841621

export interface ResolutionSkillSummary {
  skillName: string
  records: number
  sigmaSquared: number | null
  sigma: number | null
  tauSquared: number | null
  tau: number | null
  typicalRepeats: number | null
  mde: number | null
  belowResolutionCount: number
  minEffectBelowMdeCount: number
}

export interface SelectorCalibration {
  approvedMeasured: number
  approvedImproved: number
  approvedRegressed: number
  approvedInconclusive: number
  falseAcceptRate: number | null
  rejectedMeasured: number
  rejectedImproved: number
  rejectedRegressed: number
  rejectedInconclusive: number
  falseRejectRate: number | null
  pairwiseAccuracy: null
  pairwiseUnavailableReason: string
}

export interface ReevaluationGap {
  freshPairs: number
  inLoopMeanDelta: number | null
  freshMeanDelta: number | null
  deltaGap: number | null
  verdictMismatches: number
  probationRecords: number
  probationInLoopMean: number | null
  probationRemeasuredMean: number | null
  probationGap: number | null
}

export interface ArmOrderSummary {
  /** 带 `armOrder: 'abba'` 的测量记录数。 */
  abbaRecords: number
  /** 旧记录 / 单次测量（未反平衡，臂序未测得）的条数。 */
  legacyRecords: number
  /** 两种臂序都有读数的记录数（可估序效应）。 */
  pairedRecords: number
  baseFirstMeanDelta: number | null
  postFirstMeanDelta: number | null
  /** base-first 均值 − post-first 均值（接近 0 = 未见明显序偏；只读，不成判据）。 */
  orderGap: number | null
  /** 两种臂序下均值为正的记录数（RSI-Kernel「两序都赢」的只读类比）。 */
  bothPositive: number
  bothNegative: number
  mixedSigns: number
}

export interface ResolutionReport {
  skills: ResolutionSkillSummary[]
  selector: SelectorCalibration
  reevaluation: ReevaluationGap
  armOrder: ArmOrderSummary
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function sampleVariance(xs: number[]): number | null {
  if (xs.length < 2) return null
  const m = xs.reduce((a, b) => a + b, 0) / xs.length
  const ss = xs.reduce((a, x) => a + (x - m) ** 2, 0)
  return ss / (xs.length - 1)
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** 组内合并方差：对每个长度 ≥2 的重复采样数组按自由度 n-1 加权。 */
function pooledWithinVariance(arrays: number[][]): number | null {
  let df = 0
  let weighted = 0
  for (const arr of arrays) {
    const v = sampleVariance(arr)
    if (v === null) continue
    const w = arr.length - 1
    df += w
    weighted += v * w
  }
  if (df === 0) return null
  return weighted / df
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function summarizeSkill(skillName: string, records: ImprovementRecord[]): ResolutionSkillSummary {
  const arrays = records.flatMap((r) => [r.baselineScores, r.postScores])
  const sigmaSquared = pooledWithinVariance(arrays)
  const lengths = arrays.map((a) => a.length).filter((n) => n > 0)
  const typicalRepeats = median(lengths)

  const postMeans = records.map((r) => mean(r.postScores)).filter((m): m is number => m !== null)
  const observedBetween = sampleVariance(postMeans)
  const tauSquared =
    observedBetween !== null &&
    sigmaSquared !== null &&
    typicalRepeats !== null &&
    typicalRepeats > 0
      ? Math.max(0, observedBetween - sigmaSquared / typicalRepeats)
      : null

  const mde =
    tauSquared !== null && sigmaSquared !== null && typicalRepeats !== null && typicalRepeats > 0
      ? (RESOLUTION_Z_ALPHA + RESOLUTION_Z_BETA) *
        Math.sqrt(2 * (tauSquared + sigmaSquared / typicalRepeats))
      : null

  let belowResolutionCount = 0
  let minEffectBelowMdeCount = 0
  if (mde !== null) {
    for (const r of records) {
      if (Number.isFinite(r.deltaMean) && Math.abs(r.deltaMean) < mde) {
        belowResolutionCount += 1
      }
      if (typeof r.minEffect === 'number' && Number.isFinite(r.minEffect) && r.minEffect < mde) {
        minEffectBelowMdeCount += 1
      }
    }
  }

  return {
    skillName,
    records: records.length,
    sigmaSquared,
    sigma: sigmaSquared === null ? null : Math.sqrt(sigmaSquared),
    tauSquared,
    tau: tauSquared === null ? null : Math.sqrt(tauSquared),
    typicalRepeats,
    mde,
    belowResolutionCount,
    minEffectBelowMdeCount,
  }
}

function summarizeSelector(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): SelectorCalibration {
  const byId = new Map(dedupeLatestById(records).map((r) => [r.id, r]))
  const verdicts: Record<'approved' | 'rejected', ImprovementVerdict[]> = {
    approved: [],
    rejected: [],
  }
  for (const d of dedupeLatestById(decisions)) {
    const rec = byId.get(d.id)
    if (!rec) continue
    if (d.decision === 'approved' && d.outcome !== 'merge-failed') {
      verdicts.approved.push(rec.verdict)
    } else if (d.decision === 'rejected') {
      verdicts.rejected.push(rec.verdict)
    }
  }
  const counts = (vs: ImprovementVerdict[]) => ({
    measured: vs.length,
    improved: vs.filter((v) => v === 'improved').length,
    regressed: vs.filter((v) => v === 'regressed').length,
    inconclusive: vs.filter((v) => v === 'inconclusive').length,
  })
  const a = counts(verdicts.approved)
  const j = counts(verdicts.rejected)
  const aDen = a.improved + a.regressed
  const jDen = j.improved + j.regressed
  return {
    approvedMeasured: a.measured,
    approvedImproved: a.improved,
    approvedRegressed: a.regressed,
    approvedInconclusive: a.inconclusive,
    falseAcceptRate: aDen > 0 ? a.regressed / aDen : null,
    rejectedMeasured: j.measured,
    rejectedImproved: j.improved,
    rejectedRegressed: j.regressed,
    rejectedInconclusive: j.inconclusive,
    falseRejectRate: jDen > 0 ? j.improved / jDen : null,
    pairwiseAccuracy: null,
    pairwiseUnavailableReason:
      '台账每次只评一个候选，无同轮配对候选；成对选择准确率未测得（不是 0 也不是 0.5）',
  }
}

function summarizeReevaluation(
  freshConfirmations: FreshConfirmationRecord[],
  probations: ProbationRecord[],
): ReevaluationGap {
  const pairs = freshConfirmations.filter(
    (f) =>
      typeof f.initial.deltaMean === 'number' &&
      Number.isFinite(f.initial.deltaMean) &&
      Number.isFinite(f.fresh.deltaMean),
  )
  const inLoopMeanDelta = mean(pairs.map((f) => f.initial.deltaMean as number))
  const freshMeanDelta = mean(pairs.map((f) => f.fresh.deltaMean))
  const deltaGap =
    inLoopMeanDelta !== null && freshMeanDelta !== null ? freshMeanDelta - inLoopMeanDelta : null
  const verdictMismatches = pairs.filter((f) => f.initial.verdict !== f.fresh.verdict).length

  const probationRows = probations.filter(
    (p) => !p.noInstrument && p.baselineScores.length > 0 && p.checks.length > 0,
  )
  const inLoopMeans = probationRows
    .map((p) => mean(p.baselineScores))
    .filter((m): m is number => m !== null)
  const remeasuredMeans = probationRows
    .map((p) => mean(p.checks))
    .filter((m): m is number => m !== null)
  const probationInLoopMean = mean(inLoopMeans)
  const probationRemeasuredMean = mean(remeasuredMeans)
  const probationGap =
    probationInLoopMean !== null && probationRemeasuredMean !== null
      ? probationRemeasuredMean - probationInLoopMean
      : null

  return {
    freshPairs: pairs.length,
    inLoopMeanDelta,
    freshMeanDelta,
    deltaGap,
    verdictMismatches,
    probationRecords: probationRows.length,
    probationInLoopMean,
    probationRemeasuredMean,
    probationGap,
  }
}

/**
 * 臂序效应读数（RSI-Kernel 2612.33075 的 paired ABBA schedule，只读）：
 * ABBA 记录里偶数重复是 base-first、奇数重复是 post-first（奇数 k 的最后一轮单跑
 * base-first）。同记录两组的平均 delta 之差即观测到的序偏；两组同号才算「两序都赢」。
 * 旧记录 / 单次测量无臂序标识 ⇒ 不入配对、记 legacy（未测得，不补 0）。
 */
export function summarizeArmOrder(records: ImprovementRecord[]): ArmOrderSummary {
  const recs = dedupeLatestById(records)
  const baseDeltas: number[] = []
  const postDeltas: number[] = []
  let abbaRecords = 0
  let legacyRecords = 0
  let pairedRecords = 0
  let bothPositive = 0
  let bothNegative = 0
  let mixedSigns = 0
  for (const r of recs) {
    if (r.armOrder !== 'abba') {
      legacyRecords++
      continue
    }
    abbaRecords++
    const n = Math.min(r.baselineScores.length, r.postScores.length)
    const baseFirst: number[] = []
    const postFirst: number[] = []
    for (let i = 0; i < n; i++) {
      const d = r.postScores[i]! - r.baselineScores[i]!
      if (!Number.isFinite(d)) continue
      if (i % 2 === 0) baseFirst.push(d)
      else postFirst.push(d)
    }
    if (baseFirst.length === 0 || postFirst.length === 0) continue
    pairedRecords++
    const bm = mean(baseFirst)
    const pm = mean(postFirst)
    if (bm === null || pm === null) continue
    baseDeltas.push(bm)
    postDeltas.push(pm)
    if (bm > 0 && pm > 0) bothPositive++
    else if (bm < 0 && pm < 0) bothNegative++
    else if ((bm > 0 && pm < 0) || (bm < 0 && pm > 0)) mixedSigns++
  }
  const baseFirstMeanDelta = mean(baseDeltas)
  const postFirstMeanDelta = mean(postDeltas)
  return {
    abbaRecords,
    legacyRecords,
    pairedRecords,
    baseFirstMeanDelta,
    postFirstMeanDelta,
    orderGap:
      baseFirstMeanDelta !== null && postFirstMeanDelta !== null
        ? baseFirstMeanDelta - postFirstMeanDelta
        : null,
    bothPositive,
    bothNegative,
    mixedSigns,
  }
}

export function computeResolutionReport(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  freshConfirmations?: FreshConfirmationRecord[]
  probations?: ProbationRecord[]
}): ResolutionReport {
  const bySkill = new Map<string, ImprovementRecord[]>()
  for (const r of input.records) {
    const list = bySkill.get(r.skillName) ?? []
    list.push(r)
    bySkill.set(r.skillName, list)
  }
  const skills = [...bySkill.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, rows]) => summarizeSkill(name, rows))

  return {
    skills,
    selector: summarizeSelector(input.records, input.decisions),
    reevaluation: summarizeReevaluation(input.freshConfirmations ?? [], input.probations ?? []),
    armOrder: summarizeArmOrder(input.records),
  }
}

function fmt(value: number | null): string {
  return value === null ? '未测得' : value.toFixed(2)
}

function signed(value: number): string {
  return value > 0 ? `+${value.toFixed(2)}` : value.toFixed(2)
}

function rateText(hits: number, improved: number, regressed: number, rate: number | null): string {
  const den = improved + regressed
  if (rate === null || den === 0) return '未测得'
  return `${hits}/${den} = ${(rate * 100).toFixed(1)}%`
}

export function renderResolutionReport(report: ResolutionReport): string {
  const lines: string[] = []
  lines.push('### 评估分辨率诊断（Resolution Hypothesis，只读 · 未判定 · 不进闸门）')
  if (report.skills.length === 0) {
    lines.push('- 暂无 skill 的分辨率读数（σ² / τ² / MDE 未测得 —— 缺席 ≠ 0）。')
  } else {
    for (const s of report.skills) {
      lines.push(
        `- skill「${s.skillName}」: ${s.records} 条测量 · σ²=${fmt(s.sigmaSquared)} (σ=${fmt(s.sigma)}) · ` +
          `τ²=${fmt(s.tauSquared)} (τ=${fmt(s.tau)}) · k=${s.typicalRepeats === null ? '未测得' : s.typicalRepeats} · ` +
          `MDE=${fmt(s.mde)} · 低于 MDE ${s.belowResolutionCount} 条（minEffect < MDE ${s.minEffectBelowMdeCount} 条）`,
      )
    }
  }
  const sel = report.selector
  lines.push(
    `- 选择器误接收率: ${rateText(sel.approvedRegressed, sel.approvedImproved, sel.approvedRegressed, sel.falseAcceptRate)}` +
      `（approved+merged 已测 ${sel.approvedMeasured} 条：improved ${sel.approvedImproved} · regressed ${sel.approvedRegressed} · inconclusive ${sel.approvedInconclusive}）`,
  )
  lines.push(
    `- 选择器误拒绝率: ${rateText(sel.rejectedImproved, sel.rejectedImproved, sel.rejectedRegressed, sel.falseRejectRate)}` +
      `（rejected 已测 ${sel.rejectedMeasured} 条：improved ${sel.rejectedImproved} · regressed ${sel.rejectedRegressed} · inconclusive ${sel.rejectedInconclusive}）`,
  )
  lines.push(`- 成对选择准确率: 未测得（${sel.pairwiseUnavailableReason}）`)

  const re = report.reevaluation
  if (re.freshPairs === 0) {
    lines.push('- 新鲜确认重评: 未测得（0 对可配对读数）')
  } else {
    lines.push(
      `- 新鲜确认重评: ${re.freshPairs} 对 · 环内均值 ${fmt(re.inLoopMeanDelta)} → 重评 ${fmt(re.freshMeanDelta)}` +
        `（差值 ${re.deltaGap === null ? '未测得' : signed(re.deltaGap)}）· verdict 不一致 ${re.verdictMismatches}`,
    )
  }
  if (re.probationRecords === 0) {
    lines.push('- 试用期重评: 未测得（0 条同时有合并时采样与观察窗重测）')
  } else {
    lines.push(
      `- 试用期重评: ${re.probationRecords} 条 · 合并时采样均值 ${fmt(re.probationInLoopMean)} → 观察窗重测 ${fmt(re.probationRemeasuredMean)}` +
        `（差值 ${re.probationGap === null ? '未测得' : signed(re.probationGap)}）`,
    )
  }
  const ao = report.armOrder
  const signedOrUnmeasured = (v: number | null) => (v === null ? '未测得' : signed(v))
  lines.push(
    `- 臂序平衡（ABBA 配对，只读）: ${ao.abbaRecords} 条带臂序标识 · 旧记录/单次测量 ${ao.legacyRecords} 条（未反平衡，不入配对）` +
      (ao.pairedRecords === 0
        ? ' · 可配对 0 条 ⇒ 序效应未测得'
        : ` · 可配对 ${ao.pairedRecords} 条 · base-first 均值 ${signedOrUnmeasured(ao.baseFirstMeanDelta)} vs post-first 均值 ${signedOrUnmeasured(ao.postFirstMeanDelta)}` +
          `（序差 ${signedOrUnmeasured(ao.orderGap)}）· 两序同号: 正 ${ao.bothPositive} / 负 ${ao.bothNegative} / 异号 ${ao.mixedSigns}`),
  )
  lines.push(
    '只读近似：σ² 为两臂合并组内方差、τ² = max(0, 跨记录后臂均值方差 − σ²/k)；臂序（ABBA）源于 RSI-Kernel 2612.33075，序差接近 0 只是未见序偏、不是无偏证明；缺席一律未测得、不补 0。不进任何判定、闸门或试用期。',
  )
  return lines.join('\n')
}
