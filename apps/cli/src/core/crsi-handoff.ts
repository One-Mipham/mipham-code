/**
 * CRSI handoff 点火量具 —— 比较合并前后两版常驻教训块作为「改进器」的产出质量。
 *
 * 证据只追加台账、不拦合并；判定四态，`null` 始终表示「未测得」而不是 0。
 * 设计见 `docs/superpowers/specs/2026-12-10-crsi-handoff-design.md`。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { CrsiSignal } from './crsi-producer'
import {
  buildCrsiLessonsBlock,
  extractCrsiLessonSummaries,
  selectResidentLessons,
} from './crsi-producer'
import { computeMinEffect } from './improvement-track'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import type { TaskEvidence } from './task-performance'

export type HandoffVerdict = 'better' | 'not-better' | 'inconclusive' | 'unmeasurable'

export type Headroom = 'ok' | 'none' | 'unknown'

export type HandoffUnmeasurableReason =
  | 'identical-scaffold'
  | 'no-eligible-signals'
  | 'no-headroom'
  | 'all-pairs-unmeasurable'
  | 'budget-exhausted'

export interface HandoffPairReading {
  signalKey: string
  measurable: boolean
  reason?: 'proposal-null' | 'measure-null' | 'null-model'
  deltaOld: number | null
  deltaNew: number | null
  diff: number | null
  tokensOld: number | null
  tokensNew: number | null
  nullModel: 'passed' | 'failed' | 'untested'
  /** 次级读数（B）：丢失的通过题数；正 diff = 新臂少弄坏。永不进判定。 */
  damageOld: number | null
  damageNew: number | null
  damageDiff: number | null
}

export interface HandoffRecord {
  id: string
  timestamp: string
  skillName: string
  sinceCommit: string
  oldLessons: { count: number; chars: number }
  newLessons: { count: number; chars: number; dirty: boolean }
  requested: number
  eligible: number
  measured: number
  k: number
  model?: string
  budget?: number
  budgetExhausted: boolean
  headroom: Headroom
  reason?: HandoffUnmeasurableReason
  pairs: HandoffPairReading[]
  aggregate: {
    meanDiff: number | null
    noise: number | null
    noiseUnestimated: boolean
    minEffect: number | null
    verdict: HandoffVerdict
    tokensOld: number | null
    tokensNew: number | null
    tokenAccounting: 'full' | 'partial' | 'none'
    /** 次级读数（B）：两臂伤害合计与差；null = 不可算。 */
    damageOld: number | null
    damageNew: number | null
    damageDiff: number | null
  }
}

/** 规范化标题：小写、非字母数字压成空格、去首尾空白。中英文与数字保留。 */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** 把一份教训文件渲染成常驻块 —— 与 `loadAlwaysOnLessonsBlock` 共用同一个择点。 */
export function renderLessonsBlock(content: string): string {
  return buildCrsiLessonsBlock(selectResidentLessons(extractCrsiLessonSummaries(content)).resident)
}

/**
 * 选出可用于 handoff 的信号：规范化标题不在旧/新任一版教训原文里的，才算「两臂都没见过」。
 *
 * 从文件末尾向前取（越近的失败越相关），取满 `limit` 即停；不足不补造。
 * 子串比较是保守方向：短标题可能因落在别的词里被排除，宁可少测也不让记忆泄漏。
 */
export function selectEligibleSignals(
  signals: CrsiSignal[],
  oldLessons: string,
  newLessons: string,
  limit: number,
): CrsiSignal[] {
  const oldText = normalizeTitle(oldLessons)
  const newText = normalizeTitle(newLessons)
  const picked: CrsiSignal[] = []
  for (let i = signals.length - 1; i >= 0 && picked.length < limit; i--) {
    const title = normalizeTitle(signals[i]!.title)
    if (title && (oldText.includes(title) || newText.includes(title))) continue
    picked.push(signals[i]!)
  }
  return picked
}

/**
 * 次级读数（已选 B）：本臂相对基线的伤害 = 丢失的通过次数。
 * 只算两臂都 `seen > 0` 的题；没有任何可算题 ⇒ null（不是 0）。
 * **永不进判定** —— 它只回答「哪一版破坏面更小」。
 */
export function computeDamage(evidence: TaskEvidence[] | undefined): number | null {
  if (!evidence) return null
  let damage = 0
  let counted = 0
  for (const e of evidence) {
    if (e.baseSeen <= 0 || e.postSeen <= 0) continue
    counted++
    damage += Math.max(0, e.basePass - e.postPass)
  }
  return counted > 0 ? damage : null
}

/** 配对差值的均值与样本标准差（n−1）。n=1 时噪声不可估，显式标记而不是当 0 用。 */
export function pairedStats(diffs: number[]): {
  mean: number | null
  noise: number | null
  n: number
  noiseUnestimated: boolean
} {
  const n = diffs.length
  if (n === 0) return { mean: null, noise: null, n: 0, noiseUnestimated: false }
  const mean = diffs.reduce((a, b) => a + b, 0) / n
  if (n === 1) return { mean, noise: 0, n: 1, noiseUnestimated: true }
  const variance = diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1)
  return { mean, noise: Math.sqrt(variance), n, noiseUnestimated: false }
}

/**
 * 点火判定：无 headroom / 无配对 ⇒ unmeasurable；单对 ⇒ inconclusive（方向性旁证，不是证据）；
 * 其余按 `max(20, 2×噪声)` 与配对均值差比较。伤害差不在入参里 —— 结构上不可能影响判定。
 */
export function classifyHandoff(input: {
  meanDiff: number | null
  noise: number | null
  n: number
  headroom: Headroom
}): HandoffVerdict {
  if (input.headroom === 'none') return 'unmeasurable'
  if (input.n === 0 || input.meanDiff === null) return 'unmeasurable'
  if (input.n === 1) return 'inconclusive'
  const threshold = computeMinEffect(input.noise ?? 0)
  if (input.meanDiff >= threshold) return 'better'
  if (input.meanDiff <= -threshold) return 'not-better'
  return 'inconclusive'
}

/** 台账路径：`~/.mipham/crsi/handoffs.jsonl`。 */
export function handoffPath(): string {
  return miphamHome('crsi', 'handoffs.jsonl')
}

/** 追加一条读数。原子写、0600；每次运行一条，`id`/`timestamp` 区分。 */
export function appendHandoffRecord(record: HandoffRecord, path = handoffPath()): void {
  mkdirSync(dirname(path), { recursive: true })
  appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
}

/** 读台账；坏行跳过（与 signal-inbox 同一口径）。 */
export function readHandoffs(path = handoffPath()): HandoffRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: HandoffRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as HandoffRecord)
    } catch {
      // 坏行：跳过
    }
  }
  return out
}
