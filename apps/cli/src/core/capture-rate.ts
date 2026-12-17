import type { PerformanceTaskCategory } from './task-performance'

/**
 * 捕获率：`(on − off) / (100 − off)` —— 自动改进捕获了「满分上界」的百分之几。
 *
 * 纯算术，无 LLM、无 I/O：题与样本由调用方给。设计约束见
 * `docs/superpowers/specs/2026-11-20-crsi-eval-governance-design.md` §4.2：
 *   - headroom `100 − off` 不为正的题 **剔除**（分母不许注水）；
 *   - 任一侧无合格样本的题 **配对剔除**（不拿半份样本凑数）；
 *   - 题全被剔除 ⇒ **没有率**（`null`），不是 0，也不是 1。
 */

export interface ArmValue {
  taskId: string
  /** 该题在该臂上的 0–100 读数；`null` = 没有合格样本。 */
  value: number | null
}

export interface CaptureInput {
  off: ArmValue[]
  on: ArmValue[]
  /** 组内题数 M（含被剔除的），用于报告 "over N of M tasks"。 */
  total: number
}

export interface CaptureResult {
  numerator: number
  denominator: number
  rate: number | null
  tasksUsed: number
  tasksTotal: number
  noHeadroom: string[]
  dropped: string[]
  /**
   * 无信号题：off 与 on 两臂都为 0 的题（题次对两侧都不可解 ⇒ 不提供区分信号）。
   * 只读诊断，**仍计入分母**（排除它会虚增捕获率）；ArtRL 的「零优势」题与此同形。
   */
  allFail: string[]
  ci: { lo: number; hi: number } | null
}

/** 每题每臂的 0–100 读数。合格样本不足 k 次 ⇒ `null`（配对剔除的一半）。 */
export function perTaskValue(
  results: { id: string; passed: boolean; truncated?: boolean; uncertain?: boolean }[],
  k: number,
): Map<string, number | null> {
  const acc = new Map<string, { pass: number; usable: number }>()
  for (const r of results) {
    const entry = acc.get(r.id) ?? { pass: 0, usable: 0 }
    if (!r.truncated && !r.uncertain) {
      entry.usable++
      if (r.passed) entry.pass++
    }
    acc.set(r.id, entry)
  }
  const out = new Map<string, number | null>()
  for (const [id, entry] of acc) {
    out.set(id, entry.usable === k ? (entry.pass / entry.usable) * 100 : null)
  }
  return out
}

function mulberry32(seed: number): () => number {
  let a = seed
  return () => {
    a += 0x6d2b79f5
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]!
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo)
}

export function computeCapture(
  input: CaptureInput,
  opts?: { resamples?: number; seed?: number },
): CaptureResult {
  const onById = new Map(input.on.map((v) => [v.taskId, v.value]))
  const noHeadroom: string[] = []
  const dropped: string[] = []
  const allFail: string[] = []
  const pairs: { off: number; on: number; taskId: string }[] = []

  for (const o of input.off) {
    const onValue = onById.get(o.taskId) ?? null
    if (o.value === null || onValue === null) {
      dropped.push(o.taskId)
      continue
    }
    if (100 - o.value <= 0) {
      noHeadroom.push(o.taskId)
      continue
    }
    pairs.push({ off: o.value, on: onValue, taskId: o.taskId })
    if (o.value === 0 && onValue === 0) allFail.push(o.taskId)
  }

  let numerator = 0
  let denominator = 0
  for (const p of pairs) {
    numerator += p.on - p.off
    denominator += 100 - p.off
  }

  if (denominator === 0) {
    return {
      numerator,
      denominator,
      rate: null,
      tasksUsed: 0,
      tasksTotal: input.total,
      noHeadroom,
      dropped,
      allFail,
      ci: null,
    }
  }

  const rate = numerator / denominator
  const resamples = opts?.resamples ?? 1000
  const random = mulberry32(opts?.seed ?? 42)
  const rates: number[] = []
  for (let i = 0; i < resamples; i++) {
    let num = 0
    let den = 0
    for (let j = 0; j < pairs.length; j++) {
      // `pairs` 在进入重采样前已剔掉 no-headroom / 缺样本的题，抽到的每一题都可计。
      const pick = pairs[Math.floor(random() * pairs.length)]!
      num += pick.on - pick.off
      den += 100 - pick.off
    }
    if (den > 0) rates.push(num / den)
  }

  let ci: { lo: number; hi: number } | null = null
  if (rates.length >= 2) {
    rates.sort((a, b) => a - b)
    ci = { lo: quantile(rates, 0.025), hi: quantile(rates, 0.975) }
  }

  return {
    numerator,
    denominator,
    rate,
    tasksUsed: pairs.length,
    tasksTotal: input.total,
    noHeadroom,
    dropped,
    allFail,
    ci,
  }
}

/**
 * 可见 → 隐藏落差（RSI-Exam 1.0 的核心读数）：同一份 skill 在 gate（可见）
 * 与 sealed（隐藏）上捕获率之差，单位百分点。
 *
 * 只读旁证：两侧都**有率**（`rate !== null`）才计算，否则 `null`（不是 0）。
 * sealed 池每组仅 1 题，样本很小 —— 调用方须同时展示题数，且它不进任何裁定。
 */
export function visibleHiddenGapPp(gate: CaptureResult, sealed: CaptureResult): number | null {
  if (gate.rate === null || sealed.rate === null) return null
  return (gate.rate - sealed.rate) * 100
}

/** 一次采样的最小形状（与 `perTaskValue` 的入参一致）。 */
export interface TaskResultLike {
  id: string
  passed: boolean
  truncated?: boolean
  uncertain?: boolean
}

export interface CategoryCapture {
  category: PerformanceTaskCategory
  tasksTotal: number
  capture: CaptureResult
  offMean: number | null
  onMean: number | null
}

export interface WeakLinkAssessment {
  lowest: PerformanceTaskCategory[]
  underpowered: boolean
  unreadable: PerformanceTaskCategory[]
}

function meanOrNull(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length
}

/**
 * 按 category 分组复用同一个捕获率公式。`n` 取**可计配对**
 * （`capture.tasksUsed`），no-headroom / 配对剔除的题不冒充样本。
 */
export function computeCaptureByCategory(
  tasks: Array<{ id: string; category: PerformanceTaskCategory }>,
  offResults: TaskResultLike[],
  onResults: TaskResultLike[],
  k: number,
): CategoryCapture[] {
  const offById = perTaskValue(offResults, k)
  const onById = perTaskValue(onResults, k)
  const groups = new Map<
    PerformanceTaskCategory,
    Array<{ id: string; category: PerformanceTaskCategory }>
  >()
  for (const task of tasks) {
    const group = groups.get(task.category) ?? []
    group.push(task)
    groups.set(task.category, group)
  }
  return [...groups.keys()].sort().map((category) => {
    const group = groups.get(category)!
    const off = group.map((t) => ({ taskId: t.id, value: offById.get(t.id) ?? null }))
    const on = group.map((t) => ({ taskId: t.id, value: onById.get(t.id) ?? null }))
    return {
      category,
      tasksTotal: group.length,
      capture: computeCapture({ off, on, total: group.length }),
      offMean: meanOrNull(off.flatMap((v) => (v.value === null ? [] : [v.value]))),
      onMean: meanOrNull(on.flatMap((v) => (v.value === null ? [] : [v.value]))),
    }
  })
}

/**
 * 弱链接读数：只要任一类**无率**，就不出最低结论。`underpowered` 的判据是
 * 任一类可计配对 < 5 —— 表仍可显示「读数最低」，但不得称之为弱链接结论。
 */
export function assessCategoryCapture(cats: CategoryCapture[]): WeakLinkAssessment {
  if (cats.length === 0) return { lowest: [], underpowered: false, unreadable: [] }
  const unreadable = cats.filter((c) => c.capture.rate === null).map((c) => c.category)
  const underpowered = cats.some((c) => c.capture.tasksUsed < 5)
  if (unreadable.length > 0) return { lowest: [], underpowered, unreadable }
  const min = Math.min(...cats.map((c) => c.capture.rate as number))
  return {
    lowest: cats.filter((c) => c.capture.rate === min).map((c) => c.category),
    underpowered,
    unreadable: [],
  }
}
