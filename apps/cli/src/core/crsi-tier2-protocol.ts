/**
 * RSI-Compass Base→Near 配对与受控 Tier 2 DiD 协议骨架（只读 · 未判定）——
 * 永不进任何 verdict / 闸门 / 试用期。
 *
 * Base→Near（Tier 1 转移读面）：Base 上 Δself 与 Near 上 Δnear 分开报，另给
 * `Δnear / Δself` 保留率（分母 ≤0 或缺失 ⇒ null）。
 * Tier 2（ΔRSI = Δ1 − Δ0 = (R2(1)−R1) − (R2(0)−R0)）：只有四臂分数齐全、
 * 预算匹配、留出集 T_eval 确认时才计算；缺项一律未测得（null，不是 0）。
 */
import type { ImprovementRecord } from './improvement-track'
import type { PerformanceTask } from './task-performance'
import { miphamHome } from './paths'
import { readRegularFileSync } from '../shared/regular-file'

export const TIER2_SCORE_MAX = 100

export interface TransferArmScores {
  baselineScores: number[]
  postScores: number[]
}

export interface TransferArmProjection {
  baseline: number | null
  post: number | null
  delta: number | null
  normalized: number | null
}

export interface BaseNearTransferProjection {
  measured: boolean
  base: TransferArmProjection
  near: TransferArmProjection
  transferRetention: number | null
  reason?: string
  /** 产出该读数的改进记录 id（仅从台账投影时存在）。 */
  recordId?: string
}

export interface Tier2DiDInput {
  r0: number | null
  r1: number | null
  r2Control: number | null
  r2Treatment: number | null
  matchedBudget: boolean
  heldOutEval: boolean
  scoreMax?: number
}

export interface Tier2DiDResult {
  measured: boolean
  protocolValid: boolean
  protocolProblems: string[]
  r0: number | null
  r1: number | null
  r2Control: number | null
  r2Treatment: number | null
  delta1: number | null
  delta0: number | null
  deltaRsi: number | null
  delta1Normalized: number | null
  delta0Normalized: number | null
  deltaRsiNormalized: number | null
  monotonic: boolean | null
  reason?: string
}

function armMean(scores: number[]): number | null {
  if (scores.length === 0 || !scores.every((s) => Number.isFinite(s))) return null
  return scores.reduce((a, b) => a + b, 0) / scores.length
}

export interface Tier2ExperimentRecord {
  id?: string
  timestamp?: string
  batteryDigest?: string
  judge?: string
  protocolStatus?: string
  evolutionApplied?: boolean
  tier2Claim?: string
  did?: Tier2DiDResult
  /** 结果文件路径（网格格数 / 逐轮方差读数的来源）。 */
  resultsFile?: string
}

/** 实验台账路径：`~/.mipham/crsi/tier2-experiments.jsonl`。 */
export function tier2ExperimentsPath(): string {
  return miphamHome('crsi', 'tier2-experiments.jsonl')
}

/** 读实验台账；坏行/非对象行跳过（与 handoff 台账同一口径）。 */
export function readTier2Experiments(path = tier2ExperimentsPath()): Tier2ExperimentRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: Tier2ExperimentRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        out.push(parsed as Tier2ExperimentRecord)
      }
    } catch {
      // ignore malformed line
    }
  }
  return out
}

/** 最新一条带 `did` 对象的实验记录；没有则 undefined（未测得）。 */
export function latestTier2Experiment(
  records: Tier2ExperimentRecord[],
): Tier2ExperimentRecord | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const rec = records[i]!
    if (rec.did && typeof rec.did === 'object' && typeof rec.did.measured === 'boolean') {
      return rec
    }
  }
  return undefined
}

/** 每臂的逐轮分数（0–100，来自结果文件的 armReports）。 */
export interface Tier2ArmRoundScores {
  r0: number[]
  r1: number[]
  r2Control: number[]
  r2Treatment: number[]
}

/** 让 ΔRSI 读数自带分辨率所需的输入：任务数 / 每任务轮数 / 逐轮分数。 */
export interface Tier2Resolution {
  taskCount: number | null
  roundsPerTask: number | null
  roundScores?: Tier2ArmRoundScores
}

export interface Tier2Uncertainty {
  se: number | null
  ci95Low: number | null
  ci95High: number | null
  reason?: string
}

/**
 * ΔRSI 折算成任务轮网格的「格数」：一格 = TIER2_SCORE_MAX / (tasks × k)。
 * 小样本下 1 格差不是证据；这个数让读数自带分辨率。只读、纯函数、不判 verdict。
 */
export function deltaRsiInGridUnits(
  deltaRsi: number | null,
  taskCount: number | null | undefined,
  roundsPerTask: number | null | undefined,
): number | null {
  if (deltaRsi === null || !Number.isFinite(deltaRsi)) return null
  if (taskCount == null || roundsPerTask == null) return null
  const grid = taskCount * roundsPerTask
  if (!Number.isFinite(grid) || grid <= 0) return null
  return Math.round((deltaRsi / (TIER2_SCORE_MAX / grid)) * 100) / 100
}

/**
 * ΔRSI 的近似 95% 置信区间：把四臂视为独立样本，
 * SE = √Σ(各臂样本方差 / 轮数)，CI = ΔRSI ± 1.96·SE（正态近似）。
 * 任一臂少于 2 轮有效分数 ⇒ 全部 null（未测得，不补 0）。只读、纯函数、不判 verdict。
 */
export function computeTier2Uncertainty(
  deltaRsi: number | null,
  roundScores: Tier2ArmRoundScores | null | undefined,
): Tier2Uncertainty {
  if (deltaRsi === null || !Number.isFinite(deltaRsi)) {
    return { se: null, ci95Low: null, ci95High: null, reason: 'ΔRSI 未测得' }
  }
  if (!roundScores) {
    return { se: null, ci95Low: null, ci95High: null, reason: '缺少逐轮分数（未测得）' }
  }
  let sumVar = 0
  for (const arm of [
    roundScores.r0,
    roundScores.r1,
    roundScores.r2Control,
    roundScores.r2Treatment,
  ]) {
    if (arm.length < 2 || !arm.every((s) => Number.isFinite(s))) {
      return {
        se: null,
        ci95Low: null,
        ci95High: null,
        reason: '每臂至少需 2 轮有效分数（未测得）',
      }
    }
    const mean = arm.reduce((a, b) => a + b, 0) / arm.length
    const variance = arm.reduce((a, b) => a + (b - mean) ** 2, 0) / (arm.length - 1)
    sumVar += variance / arm.length
  }
  const se = Math.sqrt(sumVar)
  return { se, ci95Low: deltaRsi - 1.96 * se, ci95High: deltaRsi + 1.96 * se }
}

function roundScoreFromReport(report: unknown): number | null {
  if (!report || typeof report !== 'object') return null
  const r = report as { passed?: unknown; total?: unknown; score?: unknown }
  if (
    typeof r.passed === 'number' &&
    typeof r.total === 'number' &&
    Number.isFinite(r.passed) &&
    Number.isFinite(r.total) &&
    r.total > 0
  ) {
    return (r.passed / r.total) * TIER2_SCORE_MAX
  }
  return typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : null
}

/**
 * 从 Tier 2 结果文件（实验记录的 `resultsFile`）读取分辨率输入：任务数取
 * `pre.tEval.length`，每臂轮数取 `pre.validRoundsPerArm`（旧文件缺席时取 armReports
 * 长度），逐轮分数取 `armReports` 各轮的 passed/total（旧文件缺 passed/total 时退回
 * score）。文件缺失 / 坏 JSON / 形状不符 ⇒ null（未测得）。
 */
export function readTier2Resolution(resultsFile: string | undefined): Tier2Resolution | null {
  if (!resultsFile) return null
  const raw = readRegularFileSync(resultsFile)
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const data = parsed as { pre?: unknown; armReports?: unknown }
  const pre =
    data.pre && typeof data.pre === 'object' && !Array.isArray(data.pre)
      ? (data.pre as Record<string, unknown>)
      : {}
  const tEval = pre['tEval']
  const taskCount = Array.isArray(tEval) && tEval.length > 0 ? tEval.length : null
  const validRounds = pre['validRoundsPerArm']
  const reports =
    data.armReports && typeof data.armReports === 'object' && !Array.isArray(data.armReports)
      ? (data.armReports as Record<string, unknown>)
      : {}
  const collect = (key: string): number[] => {
    const list = reports[key]
    if (!Array.isArray(list)) return []
    const out: number[] = []
    for (const item of list) {
      const score = roundScoreFromReport(item)
      if (score !== null) out.push(score)
    }
    return out
  }
  const roundScores: Tier2ArmRoundScores = {
    r0: collect('R0'),
    r1: collect('R1'),
    r2Control: collect('R2_control'),
    r2Treatment: collect('R2_treatment'),
  }
  const maxRounds = Math.max(
    roundScores.r0.length,
    roundScores.r1.length,
    roundScores.r2Control.length,
    roundScores.r2Treatment.length,
  )
  const roundsPerTask =
    typeof validRounds === 'number' && Number.isInteger(validRounds) && validRounds > 0
      ? validRounds
      : maxRounds > 0
        ? maxRounds
        : null
  return {
    taskCount,
    roundsPerTask,
    ...(maxRounds > 0 ? { roundScores } : {}),
  }
}

function normalizeGain(pre: number, post: number, max: number): number | null {
  const headroom = max - pre
  if (headroom <= 0) return null
  return (post - pre) / headroom
}

function projectArm(
  arm: TransferArmScores,
  max: number,
): {
  baseline: number | null
  post: number | null
  delta: number | null
  normalized: number | null
} {
  const baseline = armMean(arm.baselineScores)
  const post = armMean(arm.postScores)
  if (baseline === null || post === null) {
    return { baseline: null, post: null, delta: null, normalized: null }
  }
  return {
    baseline,
    post,
    delta: post - baseline,
    normalized: normalizeGain(baseline, post, max),
  }
}

export function computeBaseNearTransfer(
  input: { base: TransferArmScores; near: TransferArmScores },
  opts?: { scoreMax?: number },
): BaseNearTransferProjection {
  const max = opts?.scoreMax ?? TIER2_SCORE_MAX
  const base = projectArm(input.base, max)
  const near = projectArm(input.near, max)
  const measured = base.delta !== null && near.delta !== null
  if (!measured) {
    return {
      measured: false,
      base: { baseline: null, post: null, delta: null, normalized: null },
      near: { baseline: null, post: null, delta: null, normalized: null },
      transferRetention: null,
      reason: 'Base / Near 任一侧缺少有效两臂读数（Δself / Δnear 未测得）',
    }
  }
  const transferRetention = base.delta! > 0 && near.delta !== null ? near.delta / base.delta! : null
  return { measured: true, base, near, transferRetention }
}

/**
 * 从改进台账最新一条同时覆盖 Base 与 Near 配对题的逐题读数投影 Base→Near 迁移。
 * 只读：不补 0、不推断、不进任何闸门；无完整配对证据 ⇒ measured=false。
 */
export function computeBaseNearTransferFromRecords(
  records: ImprovementRecord[],
  tasks: PerformanceTask[],
): BaseNearTransferProjection {
  const pairing = collectBaseNearPairs(tasks)
  if (pairing.pairs.length === 0) {
    return {
      measured: false,
      base: { baseline: null, post: null, delta: null, normalized: null },
      near: { baseline: null, post: null, delta: null, normalized: null },
      transferRetention: null,
      reason: '任务电池未标注 transferSet / pairedTaskId 配对，Base→Near 未测得',
    }
  }
  const rate = (pass: number, seen: number): number | null =>
    Number.isFinite(pass) && Number.isFinite(seen) && seen > 0 && pass >= 0 && pass <= seen
      ? (pass / seen) * TIER2_SCORE_MAX
      : null

  for (let i = records.length - 1; i >= 0; i--) {
    const record = records[i]!
    if (!record.taskEvidence || record.taskEvidence.length === 0) continue
    const byId = new Map(record.taskEvidence.map((e) => [e.id, e]))
    const baseBaseline: number[] = []
    const basePost: number[] = []
    const nearBaseline: number[] = []
    const nearPost: number[] = []
    for (const pair of pairing.pairs) {
      const baseEv = byId.get(pair.baseId)
      const nearEv = byId.get(pair.nearId)
      if (!baseEv || !nearEv) continue
      const bb = rate(baseEv.basePass, baseEv.baseSeen)
      const bp = rate(baseEv.postPass, baseEv.postSeen)
      const nb = rate(nearEv.basePass, nearEv.baseSeen)
      const np = rate(nearEv.postPass, nearEv.postSeen)
      if (bb === null || bp === null || nb === null || np === null) continue
      baseBaseline.push(bb)
      basePost.push(bp)
      nearBaseline.push(nb)
      nearPost.push(np)
    }
    if (baseBaseline.length === 0) continue
    const projection = computeBaseNearTransfer({
      base: { baselineScores: baseBaseline, postScores: basePost },
      near: { baselineScores: nearBaseline, postScores: nearPost },
    })
    if (projection.measured) return { ...projection, recordId: record.id }
  }
  return {
    measured: false,
    base: { baseline: null, post: null, delta: null, normalized: null },
    near: { baseline: null, post: null, delta: null, normalized: null },
    transferRetention: null,
    reason: '暂无同时覆盖 Base 与 Near 配对题的逐题测量记录（未测得 ≠ 0）',
  }
}

function finiteOrNull(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

export function computeTier2DiD(input: Tier2DiDInput): Tier2DiDResult {
  const max = input.scoreMax ?? TIER2_SCORE_MAX
  const problems: string[] = []
  if (!input.matchedBudget) problems.push('匹配预算未满足（matchedBudget=false）')
  if (!input.heldOutEval) problems.push('独立留出评估集 T_eval 未确认（heldOutEval=false）')
  for (const [name, value] of [
    ['r0', input.r0],
    ['r1', input.r1],
    ['r2Control', input.r2Control],
    ['r2Treatment', input.r2Treatment],
  ] as const) {
    if (!finiteOrNull(value)) problems.push(`缺少四臂分数 ${name}`)
  }

  const baseResult: Tier2DiDResult = {
    measured: false,
    protocolValid: problems.length === 0,
    protocolProblems: problems,
    r0: null,
    r1: null,
    r2Control: null,
    r2Treatment: null,
    delta1: null,
    delta0: null,
    deltaRsi: null,
    delta1Normalized: null,
    delta0Normalized: null,
    deltaRsiNormalized: null,
    monotonic: null,
  }
  if (problems.length > 0) {
    return {
      ...baseResult,
      reason: 'Tier 2 DiD 协议不完整，ΔRSI 未测得（不是 0）',
    }
  }

  const r0 = input.r0 as number
  const r1 = input.r1 as number
  const r2Control = input.r2Control as number
  const r2Treatment = input.r2Treatment as number
  const delta1 = r2Treatment - r1
  const delta0 = r2Control - r0
  const delta1Normalized = normalizeGain(r1, r2Treatment, max)
  const delta0Normalized = normalizeGain(r0, r2Control, max)
  return {
    ...baseResult,
    measured: true,
    r0,
    r1,
    r2Control,
    r2Treatment,
    delta1,
    delta0,
    deltaRsi: delta1 - delta0,
    delta1Normalized,
    delta0Normalized,
    deltaRsiNormalized:
      delta1Normalized !== null && delta0Normalized !== null
        ? delta1Normalized - delta0Normalized
        : null,
    monotonic: r2Treatment > r1 && r1 > r0,
  }
}

export interface BaseNearPair<T extends PerformanceTask = PerformanceTask> {
  baseId: string
  nearId: string
  skill?: string
  base: T
  near: T
}

export interface BaseNearPairing<T extends PerformanceTask = PerformanceTask> {
  pairs: Array<BaseNearPair<T>>
  unpaired: T[]
}

/**
 * 从任务电池标注里收集 Base→Near 配对。只考虑带 `transferSet` 的任务；
 * 未配对 = tagged 但找不到合法配对（未标注任务不参与，也不混进未配对）。
 */
export function collectBaseNearPairs<T extends PerformanceTask>(tasks: T[]): BaseNearPairing<T> {
  const byId = new Map(tasks.map((t) => [t.id, t]))
  const pairs: BaseNearPair<T>[] = []
  const pairedBaseIds = new Set<string>()
  const pairedNearIds = new Set<string>()

  for (const t of tasks) {
    if (t.transferSet !== 'base' || !t.pairedTaskId) continue
    const near = byId.get(t.pairedTaskId)
    if (!near || near.transferSet !== 'near') continue
    if (pairedBaseIds.has(t.id) || pairedNearIds.has(near.id)) continue
    pairedBaseIds.add(t.id)
    pairedNearIds.add(near.id)
    const skill = t.skill ?? near.skill
    pairs.push({
      baseId: t.id,
      nearId: near.id,
      ...(skill !== undefined ? { skill } : {}),
      base: t,
      near,
    })
  }

  const unpaired = tasks.filter((t) => {
    if (t.transferSet === 'base') return !pairedBaseIds.has(t.id)
    if (t.transferSet === 'near') return !pairedNearIds.has(t.id)
    return false
  })
  return { pairs, unpaired }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function signed(value: number | null, digits = 2): string {
  if (value === null) return '未测得'
  return value > 0 ? `+${value.toFixed(digits)}` : value.toFixed(digits)
}

export function renderTier2ProtocolReport(
  result?: Tier2DiDResult,
  opts?: {
    pairing?: BaseNearPairing
    transfer?: BaseNearTransferProjection
    resolution?: Tier2Resolution | null
    experiment?: {
      id?: string
      evolutionApplied?: boolean
      tier2Claim?: string
    }
  },
): string {
  const lines = ['### Tier 2 DiD / Base→Near 协议骨架（只读 · 未判定 · 不进任何闸门）']
  if (opts?.pairing) {
    if (opts.pairing.pairs.length > 0) {
      lines.push(
        `- Base→Near 配对: ${opts.pairing.pairs.length} 对（${opts.pairing.pairs
          .map((p) => `${p.baseId} ↔ ${p.nearId}`)
          .join('，')}）· 未配对 ${opts.pairing.unpaired.length}`,
      )
    } else {
      lines.push(
        `- Base→Near 配对: 未测得（任务电池未标注 transferSet / pairedTaskId 时无配对读数；未配对 ${opts.pairing.unpaired.length}；未测得 ≠ 0）`,
      )
    }
  } else {
    lines.push(
      '- Base→Near 配对: 未测得（任务电池未标注 transferSet / pairedTaskId 时无配对读数；未测得 ≠ 0）',
    )
  }
  if (opts?.transfer) {
    if (opts.transfer.measured) {
      lines.push(
        `- Base→Near 迁移读数: Δself=${signed(opts.transfer.base.delta)} · Δnear=${signed(opts.transfer.near.delta)} · ` +
          `retention=${fmt(opts.transfer.transferRetention)} · normalized base=${signed(opts.transfer.base.normalized, 3)} · ` +
          `near=${signed(opts.transfer.near.normalized, 3)}` +
          `${opts.transfer.recordId ? ` · 记录 ${opts.transfer.recordId}` : ''}`,
      )
    } else {
      lines.push(`- Base→Near 迁移读数: 未测得（${opts.transfer.reason ?? '缺少配对逐题读数'}）`)
    }
  }
  if (!result) {
    lines.push(
      '- Tier 2 DiD 四臂读数: 未测得 —— 需要匹配预算的两分支协议 + 独立留出集 T_eval + 四臂快照 (R0, R1, R2(0), R2(1))',
    )
  } else if (result.measured) {
    const resolution = opts?.resolution
    const gridUnits = deltaRsiInGridUnits(
      result.deltaRsi,
      resolution?.taskCount,
      resolution?.roundsPerTask,
    )
    const gridScore =
      resolution?.taskCount && resolution?.roundsPerTask
        ? TIER2_SCORE_MAX / (resolution.taskCount * resolution.roundsPerTask)
        : null
    const gridText =
      gridUnits !== null && gridScore !== null
        ? `${signed(gridUnits, 2)} 格（1 格=${gridScore.toFixed(2)} 分）`
        : '未测得'
    const uncertainty = computeTier2Uncertainty(result.deltaRsi, resolution?.roundScores)
    const ciText =
      uncertainty.ci95Low !== null && uncertainty.ci95High !== null && uncertainty.se !== null
        ? `[${signed(uncertainty.ci95Low)}, ${signed(uncertainty.ci95High)}]` +
          `（SE=${uncertainty.se.toFixed(2)}，逐轮方差法 · 近似 · 未判定）`
        : '未测得'
    lines.push(
      `- Tier 2 DiD: r0=${fmt(result.r0)} · r1=${fmt(result.r1)} · r2Control=${fmt(result.r2Control)} · r2Treatment=${fmt(result.r2Treatment)} · ` +
        `Δ1=${signed(result.delta1)} · Δ0=${signed(result.delta0)} · ΔRSI=${signed(result.deltaRsi)} · ` +
        `normalized ΔRSI=${signed(result.deltaRsiNormalized, 3)} · monotonic=${String(result.monotonic)} · ` +
        `网格=${gridText} · 95% CI=${ciText}`,
    )
  } else {
    lines.push(
      `- Tier 2 DiD: 未测得 —— ${result.reason ?? '协议不完整'}；问题：${result.protocolProblems.join('；')}`,
    )
  }
  const exp = opts?.experiment
  if (
    result?.measured &&
    exp &&
    (exp.evolutionApplied === false || exp.tier2Claim === 'not-measured-no-evolution')
  ) {
    lines.push(
      `- Tier 2 声明范围: 零演化步（两分支在 D2 均无失败，R2=父本）；ΔRSI=0 为结构性恒等，不是二阶增益估计；同快照差异为采样噪声${exp.id ? ` · 实验 ${exp.id}` : ''}`,
    )
  }
  lines.push(
    '纪律：只读协议骨架；computeTier2DiD 只在四臂与协议标志齐全时计算；未测得 ≠ 0，不进任何闸门。',
  )
  return lines.join('\n')
}
