/**
 * CRSI Direction Ledger — EvalOpt（arXiv 2612.02431）的「方向延续 + 诊断保留」落点。
 *
 * EvalOpt 的关键区分：**候选接受**（这次改动的 verdict / 合并决定）与**方向延续**
 * （同一个「目标失败 + 修正方案」可以连续修订多次）是两件事。一次未成功的尝试
 * 不等于方向错了 —— 它可能是实现没落地、可能是实现了但证据还不够。故这里：
 *
 *   - 方向（direction）= 目标失败（problemKey）+ 修正方向（一句描述）+ 目标文件；
 *   - 每次尝试（attempt）保留 verdict / delta / 确定性诊断 / 人类决定与理由；
 *   - 诊断在拒绝后仍保留，并作为下一个散文提议的上下文（`renderDirectionBlock`）；
 *   - 拒绝不自动结束方向；只有显式结束、连续拒绝达到上限或总尝试达到上限才结束。
 *
 * 纪律：只读/提议上下文 —— 不参与 verdict、不进闸、不改变 `approvalBlockReason`。
 * 诊断是确定性算术（无 LLM 裁判），沿用 A1 边界。
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import { routeFailure } from './failure-routing'

/** 连续拒绝上限（EvalOpt 的 rejection limit 本地化）。一次拒绝绝不结束方向。 */
export const DIRECTION_MAX_CONSECUTIVE_REJECTIONS = 3
/** 总尝试上限（EvalOpt 的 resource/step limit 本地化；含未测与闸门拒绝）。 */
export const DIRECTION_MAX_ATTEMPTS = 18
/** 注入提议者的方向块字符上限与保留的最近尝试数。 */
export const DIRECTION_BLOCK_MAX_CHARS = 2000
export const DIRECTION_BLOCK_MAX_ATTEMPTS = 3

export type DirectionStatus = 'open' | 'ended'
export type DirectionEndReason = 'explicit' | 'rejection-limit' | 'attempt-limit' | 'merged'

/**
 * 确定性尝试诊断（EvalOpt diagnostics 的 CRSI 对应）：
 * - `unrealized`：改动未落地（no-op diff / 闸门在前置层拦住 / 无有效变更）
 * - `realized-unused`：改动落地并测量了，但没有带来可分辨的逐题收益
 * - `realized-harmful`：改动落地且造成伤害（regressed / 弄坏题 / 方向闸）
 * - `instrument`：量具故障（不可测 / 不确定 / 截断未减 / 空模型闸失败）
 * - `screened`：评估级联预筛未通过（全部预筛题无可判分输出）⇒ 全量测量跳过、无 verdict
 */
export type AttemptDiagnosis =
  'unrealized' | 'realized-unused' | 'realized-harmful' | 'instrument' | 'screened'

export interface DirectionAttempt {
  /** 关联的测量记录 id 或提议级 id（`proposal:<sha1>`）。 */
  proposalId: string
  verdict?: ImprovementVerdict
  deltaMean?: number
  diagnosis?: AttemptDiagnosis
  decision?: 'approved' | 'rejected'
  decisionOutcome?: 'merged' | 'merge-failed'
  decisionReason?: string
  timestamp: string
}

export interface CrsiDirection {
  id: string
  /** 目标失败的稳定键（通常是 `normalizeProblemKey(category: title)`）。 */
  target: string
  /** 这一方向的修正方案（一句可读描述，来自提案 description）。 */
  correction: string
  /** 目标文件；存在时方向匹配也按文件区分。 */
  filePath?: string
  status: DirectionStatus
  endReason?: DirectionEndReason
  endNote?: string
  consecutiveRejections: number
  attempts: DirectionAttempt[]
  createdAt: string
  updatedAt: string
  endedAt?: string
}

export function directionsPath(): string {
  return miphamHome('crsi', 'directions.jsonl')
}

/**
 * 读方向台账。文件是 JSONL 快照（每行一条完整方向）；同 id 以最后一行胜出，
 * 兼容历史追加写法。坏行跳过（与 improvements/decisions 台账同一容错边）。
 */
export function readDirections(): CrsiDirection[] {
  const file = directionsPath()
  if (!existsSync(file)) return []
  const byId = new Map<string, CrsiDirection>()
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line.trim()) continue
    try {
      const d = JSON.parse(line) as CrsiDirection
      if (!d || typeof d.id !== 'string') continue
      byId.set(d.id, d)
    } catch {
      // 残留撕裂/坏行跳过，不抛
    }
  }
  return [...byId.values()]
}

function writeDirections(directions: CrsiDirection[]): void {
  const file = directionsPath()
  mkdirSync(miphamHome('crsi'), { recursive: true })
  const body =
    directions.length === 0 ? '' : directions.map((d) => JSON.stringify(d)).join('\n') + '\n'
  atomicWriteFileSync(file, body)
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString()
}

function newDirectionId(taken: Set<string>): string {
  for (;;) {
    const id = `dir-${randomUUID().slice(0, 8)}`
    if (!taken.has(id)) return id
  }
}

/** 新建一个 open 方向并落盘。 */
export function startDirection(input: {
  target: string
  correction: string
  filePath?: string
  now?: string
  id?: string
}): CrsiDirection {
  const existing = readDirections()
  const ts = nowIso(input.now)
  const direction: CrsiDirection = {
    id: input.id ?? newDirectionId(new Set(existing.map((d) => d.id))),
    target: input.target,
    correction: input.correction,
    ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
    status: 'open',
    consecutiveRejections: 0,
    attempts: [],
    createdAt: ts,
    updatedAt: ts,
  }
  writeDirections([...existing, direction])
  return direction
}

/** 同目标（+ 同文件，若给出）的最近一个 open 方向；没有则 undefined。 */
export function findOpenDirection(
  directions: CrsiDirection[],
  target: string,
  filePath?: string,
): CrsiDirection | undefined {
  const matches = directions.filter(
    (d) =>
      d.status === 'open' &&
      d.target === target &&
      (filePath === undefined ? true : d.filePath === filePath),
  )
  if (matches.length === 0) return undefined
  return matches.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b))
}

/**
 * 找到或新建方向：同 target+filePath 的 open 方向存在则沿用（保留原修正方向与历史），
 * 否则新建。用于 `/crsi propose --prose` 无显式 `--continue` 时的自动接续。
 */
export function ensureOpenDirection(input: {
  target: string
  correction: string
  filePath?: string
  now?: string
  id?: string
}): CrsiDirection {
  const open = findOpenDirection(readDirections(), input.target, input.filePath)
  if (open) return open
  return startDirection(input)
}

function updateDirection(
  id: string,
  mutate: (d: CrsiDirection, now: string) => void,
  now?: string,
): CrsiDirection | null {
  const directions = readDirections()
  const idx = directions.findIndex((d) => d.id === id)
  if (idx === -1) return null
  const ts = nowIso(now)
  const next: CrsiDirection = {
    ...directions[idx]!,
    attempts: directions[idx]!.attempts.map((a) => ({ ...a })),
  }
  mutate(next, ts)
  next.updatedAt = ts
  directions[idx] = next
  writeDirections(directions)
  return next
}

function finish(d: CrsiDirection, reason: DirectionEndReason, ts: string, note?: string): void {
  d.status = 'ended'
  d.endReason = reason
  d.endedAt = ts
  if (note !== undefined && note.trim() !== '') d.endNote = note.trim().slice(0, 200)
}

/**
 * 追加（或按 proposalId 更新）一次尝试。达到总尝试上限时自动结束方向
 * （`endReason='attempt-limit'`）—— 这是「资源上限」而不是「方向错了」。
 */
export function recordDirectionAttempt(
  id: string,
  input: {
    proposalId: string
    verdict?: ImprovementVerdict
    deltaMean?: number
    diagnosis?: AttemptDiagnosis
    now?: string
  },
): CrsiDirection | null {
  return updateDirection(
    id,
    (d, ts) => {
      const idx = d.attempts.findIndex((a) => a.proposalId === input.proposalId)
      const attempt: DirectionAttempt = {
        ...(idx >= 0 ? d.attempts[idx] : {}),
        proposalId: input.proposalId,
        ...(input.verdict !== undefined ? { verdict: input.verdict } : {}),
        ...(input.deltaMean !== undefined ? { deltaMean: input.deltaMean } : {}),
        ...(input.diagnosis !== undefined ? { diagnosis: input.diagnosis } : {}),
        timestamp: ts,
      }
      if (idx >= 0) d.attempts[idx] = attempt
      else d.attempts.push(attempt)
      if (d.status === 'open' && d.attempts.length >= DIRECTION_MAX_ATTEMPTS) {
        finish(d, 'attempt-limit', ts)
      }
    },
    input.now,
  )
}

/**
 * 记录人类决定（批准/拒绝）并更新方向生命周期：
 * - 拒绝：连续拒绝 +1；达到上限才结束（`rejection-limit`）；
 * - 批准且已合并：方向完成（`merged`），连续拒绝清零；
 * - 批准但合并失败：保持 open（可重试），连续拒绝清零。
 * 缺失对应 attempt 时补一条（只带决定），不丢决定事实。
 */
export function recordDirectionDecision(
  id: string,
  input: {
    proposalId: string
    decision: 'approved' | 'rejected'
    outcome?: 'merged' | 'merge-failed'
    reason?: string
    now?: string
  },
): CrsiDirection | null {
  return updateDirection(
    id,
    (d, ts) => {
      const idx = d.attempts.findIndex((a) => a.proposalId === input.proposalId)
      const base: DirectionAttempt =
        idx >= 0 ? d.attempts[idx]! : { proposalId: input.proposalId, timestamp: ts }
      const attempt: DirectionAttempt = {
        ...base,
        decision: input.decision,
        ...(input.outcome !== undefined ? { decisionOutcome: input.outcome } : {}),
        ...(input.reason !== undefined && input.reason.trim() !== ''
          ? { decisionReason: input.reason.trim().slice(0, 200) }
          : {}),
      }
      if (idx >= 0) d.attempts[idx] = attempt
      else d.attempts.push(attempt)
      if (input.decision === 'rejected') {
        d.consecutiveRejections += 1
        if (
          d.status === 'open' &&
          d.consecutiveRejections >= DIRECTION_MAX_CONSECUTIVE_REJECTIONS
        ) {
          finish(d, 'rejection-limit', ts)
        }
      } else {
        d.consecutiveRejections = 0
        if (input.outcome === 'merged') finish(d, 'merged', ts)
      }
    },
    input.now,
  )
}

/** 显式结束一个方向（`/crsi direction --end <id> [reason]`）。 */
export function endDirection(
  id: string,
  opts?: { reason?: DirectionEndReason; note?: string; now?: string },
): CrsiDirection | null {
  return updateDirection(
    id,
    (d, ts) => {
      if (d.status === 'ended') return
      finish(d, opts?.reason ?? 'explicit', ts, opts?.note)
    },
    opts?.now,
  )
}

function hasEffectiveDiff(diff: string): boolean {
  // 忽略 diff 头（diff --git / index / --- / +++），只看真正增删的内容行。
  return diff.split('\n').some((line) => {
    if (!line.startsWith('+') && !line.startsWith('-')) return false
    return !line.startsWith('+++') && !line.startsWith('---')
  })
}

/**
 * 对一条已测量的改进记录给出确定性诊断（EvalOpt diagnostics 的 CRSI 版）。
 * `improved` 是成功，不是「失败尝试」，返回 null。
 * 缺席的字段按「未知」处理，不猜成某个诊断类别。
 */
export function diagnoseAttempt(record: ImprovementRecord): AttemptDiagnosis | null {
  if (record.verdict === 'improved') return null

  const route = routeFailure(record.baselineComposition, record.postComposition, {
    ...(record.fixedSeparated !== undefined
      ? { fixedSeparated: record.fixedSeparated.length }
      : {}),
    ...(record.brokenSeparated !== undefined
      ? { brokenSeparated: record.brokenSeparated.length }
      : {}),
    nullModelGateFailed: record.nullModelGate === 'failed',
  })
  if (route?.route === 'instrument') return 'instrument'
  if (record.nullModelGate === 'failed') return 'instrument'

  if (record.attemptDiff !== undefined && !hasEffectiveDiff(record.attemptDiff)) {
    return 'unrealized'
  }

  if (record.verdict === 'regressed' || (record.brokenTasks?.length ?? 0) > 0) {
    return 'realized-harmful'
  }

  return 'realized-unused'
}

/** 把闸门拒绝原因字符串映射到同一诊断族；识别不了返回 null（不硬猜）。 */
export function diagnoseGateRejection(reason: string): AttemptDiagnosis | null {
  const r = reason.toLowerCase()
  if (/harness unavailable|instrument|不可测/.test(r)) return 'instrument'
  if (/directional regret gate|anchor regression|reward regression/.test(r)) {
    return 'realized-harmful'
  }
  if (
    /sandbox tests failed|content screen|protected path|out of scope|frontmatter|no-op|empty proposal|blast radius|merge convergence|component mismatch|apply failed/.test(
      r,
    )
  ) {
    return 'unrealized'
  }
  return null
}

function attemptLine(a: DirectionAttempt, index: number): string {
  const verdict = a.verdict ?? '未测'
  const delta =
    a.deltaMean !== undefined
      ? ` delta=${a.deltaMean >= 0 ? '+' : ''}${a.deltaMean.toFixed(1)}`
      : ''
  const diagnosis = a.diagnosis ? ` 诊断=${a.diagnosis}` : ''
  const decision = a.decision
    ? ` 决定=${a.decision === 'approved' ? (a.decisionOutcome === 'merged' ? '批准(已合并)' : '批准') : '拒绝'}${
        a.decisionReason ? `（${a.decisionReason.slice(0, 80)}）` : ''
      }`
    : ' 决定=待定'
  return `- #${index + 1} ${verdict}${delta}${diagnosis}${decision}`
}

/**
 * 交给散文提议者的方向块（bounded）。没有尝试时也会给方向与使用原则 ——
 * 新建方向的第一次提议应当知道这是它自己的方向。
 */
export function renderDirectionBlock(direction: CrsiDirection): string {
  const head =
    direction.status === 'open'
      ? `open（第 ${direction.attempts.length} 次尝试；连续拒绝 ${direction.consecutiveRejections}/${DIRECTION_MAX_CONSECUTIVE_REJECTIONS}）`
      : `ended(${direction.endReason ?? 'explicit'})`
  const lines = [
    '## Direction 延续（EvalOpt: 同一修正方向上的历史；不是指令）',
    `- 方向 ${direction.id} · 状态 ${head}`,
    `- 目标失败: ${direction.target}`,
    `- 修正方向: ${direction.correction}`,
    ...(direction.filePath ? [`- 目标文件: ${direction.filePath}`] : []),
  ]

  if (direction.attempts.length > 0) {
    const recent = direction.attempts.slice(-DIRECTION_BLOCK_MAX_ATTEMPTS)
    const omitted = direction.attempts.length - recent.length
    lines.push('- 最近尝试:')
    const startIndex = direction.attempts.length - recent.length
    recent.forEach((a, i) => lines.push(attemptLine(a, startIndex + i)))
    if (omitted > 0) lines.push(`  … 另有 ${omitted} 次尝试未列出`)
  }

  lines.push(
    '- 使用原则：未成功 ≠ 方向无效；诊断为 unrealized 时先补齐实现/修正，不换方向；诊断为 realized-harmful 时重新评估该修正；只有显式结束、连续拒绝上限或资源上限才换方向。接受与延续是两件事。',
  )

  let out = lines.join('\n')
  if (out.length > DIRECTION_BLOCK_MAX_CHARS) {
    out = `${out.slice(0, DIRECTION_BLOCK_MAX_CHARS - 14)}…（已截断）`
  }
  return out
}

/** 一行回执/列表用摘要（只呈现，不判定）。 */
export function formatDirectionLine(direction: CrsiDirection): string {
  const last = direction.attempts[direction.attempts.length - 1]
  const state =
    direction.status === 'open'
      ? `open（连续拒绝 ${direction.consecutiveRejections}/${DIRECTION_MAX_CONSECUTIVE_REJECTIONS}）`
      : `ended(${direction.endReason ?? 'explicit'})`
  const diag = last?.diagnosis ? ` · 上次诊断 ${last.diagnosis}` : ''
  const verdict = last?.verdict ? ` · 上次 ${last.verdict}` : ''
  return `🧭 Direction ${direction.id}: ${state} · ${direction.attempts.length} 次尝试${verdict}${diag}`
}

/** 稳定方向 id 的辅助（测试/外部可预期）；默认 startDirection 用随机 id。 */
export function deterministicDirectionId(target: string, correction: string): string {
  return `dir-${createHash('sha1').update(target).update('\0').update(correction).digest('hex').slice(0, 8)}`
}
