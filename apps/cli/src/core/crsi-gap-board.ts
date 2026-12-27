/**
 * 能力缺口榜（Gap Board，DriveDreamer-RSI arXiv:2611.30671 的只读类比）。
 *
 * 回答「当前 gate 电池里，哪些 skill × 类别仍是 learnable 缺口」：
 *   - 仅统计 gate 池任务（sealed / ood 永不进入目标选择）；
 *   - 缺口 = `variable`（非全过、非全败）且**当前臂**通过率 < 100% 的题；
 *   - 当前臂 = 该题最新测量：已批准合并用 post 臂，否则用 base 臂；
 *   - always-pass（饱和）/ always-fail（疑任务或判题问题）/ partial / unobserved
 *     均不计入排名（未测得 ≠ 缺口）。
 *
 * 只读：不改 verdict、不进闸门；`renderGapBoardBlock` 供 prose 提议者有界先验，
 * `renderGapBoardReport` 进 `/crsi stats` 只读段。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import {
  auditBatteryHealth,
  type BatteryTaskInfo,
  type TaskHealthClass,
} from './crsi-battery-health'
import type { TaskEvidence } from './task-performance'

export const GAP_BOARD_BLOCK_MAX_CHARS = 1200
export const GAP_BOARD_BLOCK_MAX_GROUPS = 3
export const GAP_BOARD_BLOCK_MAX_TASKS = 4
export const GAP_BOARD_REPORT_MAX_GROUPS = 8

export type GapTaskClassification = 'gap' | 'current-pass' | 'suspect' | 'saturated' | 'unmeasured'

export interface GapBoardTask {
  id: string
  skill?: string
  category: string
  status: TaskHealthClass
  classified: GapTaskClassification
  currentArm: 'base' | 'post' | null
  currentPass: number | null
  currentSeen: number | null
  currentRate: number | null
  deficit: number | null
  latestRecordId: string | null
  latestMerged: boolean
}

export interface GapBoardGroup {
  skill: string
  category: string
  totalTasks: number
  gapTasks: number
  currentPassTasks: number
  suspectTasks: number
  saturatedTasks: number
  unmeasuredTasks: number
  meanDeficit: number | null
  currentSamples: number
  weakTasks: GapBoardTask[]
}

export interface GapBoard {
  tasks: GapBoardTask[]
  groups: GapBoardGroup[]
  counts: {
    gateTasks: number
    gapTasks: number
    currentPassTasks: number
    suspectTasks: number
    saturatedTasks: number
    unmeasuredTasks: number
  }
  recordsConsidered: number
}

interface LatestEvidence {
  recordId: string
  evidence: TaskEvidence
}

function isMerged(d: CrsiDecision | undefined): boolean {
  return d?.decision === 'approved' && d.outcome === 'merged'
}

/** 按时间取每条记录/决定的最新项（同时间戳后出现的胜出）。 */
function latestById<T extends { id: string; timestamp: string }>(
  items: readonly T[],
): Map<string, T> {
  const out = new Map<string, T>()
  for (const item of items) {
    const prev = out.get(item.id)
    if (!prev || item.timestamp >= prev.timestamp) out.set(item.id, item)
  }
  return out
}

export function computeGapBoard(
  tasks: readonly BatteryTaskInfo[],
  records: readonly ImprovementRecord[],
  decisions: readonly CrsiDecision[] = [],
): GapBoard {
  // 隔离纪律：sealed / ood 永不进入目标选择（即使调用方传了 all 池）。
  const gateTasks = tasks.filter((t) => (t.split ?? 'gate') === 'gate')
  const health = auditBatteryHealth(gateTasks as BatteryTaskInfo[], records as ImprovementRecord[])
  const healthById = new Map(health.tasks.map((h) => [h.id, h]))
  const decisionsById = latestById(decisions)

  // 每条任务取按时间最新的测量记录（任务级最新臂），与 peer memory 同一时间序。
  const sortedRecords = [...records].sort(
    (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
  )
  const latestEvidence = new Map<string, LatestEvidence>()
  for (const r of sortedRecords) {
    for (const e of r.taskEvidence ?? []) {
      latestEvidence.set(e.id, { recordId: r.id, evidence: e })
    }
  }

  const boardTasks: GapBoardTask[] = []
  for (const t of gateTasks) {
    const h = healthById.get(t.id)!
    const latest = latestEvidence.get(t.id)
    const latestMerged = latest ? isMerged(decisionsById.get(latest.recordId)) : false
    const currentArm: 'base' | 'post' | null = latest ? (latestMerged ? 'post' : 'base') : null
    let currentPass: number | null = null
    let currentSeen: number | null = null
    let currentRate: number | null = null
    if (latest) {
      currentPass = currentArm === 'post' ? latest.evidence.postPass : latest.evidence.basePass
      currentSeen = currentArm === 'post' ? latest.evidence.postSeen : latest.evidence.baseSeen
      currentRate = currentSeen > 0 ? currentPass / currentSeen : null
    }

    let classified: GapTaskClassification
    if (h.status === 'always-fail') classified = 'suspect'
    else if (h.status === 'always-pass') classified = 'saturated'
    else if (h.status === 'partial' || h.status === 'unobserved' || currentRate === null) {
      classified = 'unmeasured'
    } else if (currentRate >= 1) classified = 'current-pass'
    else classified = 'gap'

    boardTasks.push({
      id: t.id,
      ...(t.skill ? { skill: t.skill } : {}),
      category: t.category,
      status: h.status,
      classified,
      currentArm,
      currentPass,
      currentSeen,
      currentRate,
      deficit: classified === 'gap' && currentRate !== null ? 1 - currentRate : null,
      latestRecordId: latest?.recordId ?? null,
      latestMerged,
    })
  }

  const byGroup = new Map<string, GapBoardTask[]>()
  for (const t of boardTasks) {
    const key = `${t.skill ?? '(none)'}\u0000${t.category}`
    const rows = byGroup.get(key) ?? []
    rows.push(t)
    byGroup.set(key, rows)
  }

  const groups: GapBoardGroup[] = []
  for (const rows of byGroup.values()) {
    const skill = rows[0]!.skill ?? '(none)'
    const category = rows[0]!.category
    const weakTasks = rows
      .filter((t) => t.classified === 'gap')
      .sort((a, b) => (b.deficit ?? 0) - (a.deficit ?? 0) || a.id.localeCompare(b.id))
    const meanDeficit =
      weakTasks.length > 0
        ? weakTasks.reduce((sum, t) => sum + (t.deficit ?? 0), 0) / weakTasks.length
        : null
    const currentSamples = weakTasks.reduce((sum, t) => sum + (t.currentSeen ?? 0), 0)
    const group: GapBoardGroup = {
      skill,
      category,
      totalTasks: rows.length,
      gapTasks: weakTasks.length,
      currentPassTasks: rows.filter((t) => t.classified === 'current-pass').length,
      suspectTasks: rows.filter((t) => t.classified === 'suspect').length,
      saturatedTasks: rows.filter((t) => t.classified === 'saturated').length,
      unmeasuredTasks: rows.filter((t) => t.classified === 'unmeasured').length,
      meanDeficit,
      currentSamples,
      weakTasks,
    }
    if (group.gapTasks > 0) groups.push(group)
  }
  groups.sort(
    (a, b) =>
      (b.meanDeficit ?? -1) - (a.meanDeficit ?? -1) ||
      b.gapTasks - a.gapTasks ||
      a.skill.localeCompare(b.skill) ||
      a.category.localeCompare(b.category),
  )

  return {
    tasks: boardTasks,
    groups,
    counts: {
      gateTasks: boardTasks.length,
      gapTasks: boardTasks.filter((t) => t.classified === 'gap').length,
      currentPassTasks: boardTasks.filter((t) => t.classified === 'current-pass').length,
      suspectTasks: boardTasks.filter((t) => t.classified === 'suspect').length,
      saturatedTasks: boardTasks.filter((t) => t.classified === 'saturated').length,
      unmeasuredTasks: boardTasks.filter((t) => t.classified === 'unmeasured').length,
    },
    recordsConsidered: records.length,
  }
}

function pct(rate: number | null): string {
  return rate === null ? '未测得' : `${Math.round(rate * 100)}%`
}

function fmtWeakTasks(tasks: GapBoardTask[], cap: number): string {
  const shown = tasks
    .slice(0, cap)
    .map((t) => `${t.id} ${t.currentPass}/${t.currentSeen}（缺 ${pct(t.deficit)}）`)
    .join(' · ')
  return tasks.length > cap ? `${shown} · 等 ${tasks.length} 题` : shown
}

export function renderGapBoardReport(board: GapBoard): string {
  const c = board.counts
  const lines: string[] = [
    '',
    '### 能力缺口榜（Gap Board，只读 · DriveDreamer-RSI 类比）',
    '',
    '说明: 仅统计 gate 池任务（sealed/ood 永不进入目标选择）；缺口 = 当前臂通过率 < 100% 的 learnable(variable) 题；always-pass(饱和) / always-fail(疑任务或判题问题) / partial / unobserved 均不计入排名（未测得 ≠ 缺口）。当前臂取该题最新测量（已批准合并用 post 臂，否则用 base 臂）。只读：不改判定、闸门或合并。',
  ]
  if (c.gateTasks === 0) {
    lines.push('', 'gate 池为空（未测得）。')
    return lines.join('\n')
  }
  lines.push(
    '',
    `gate 题 ${c.gateTasks} · 缺口 ${c.gapTasks} · 当前全过 ${c.currentPassTasks} · 恒败/疑任务 ${c.suspectTasks} · 未测 ${c.unmeasuredTasks} · 饱和 ${c.saturatedTasks}`,
  )
  if (board.groups.length === 0) {
    lines.push(
      '',
      'gate 池暂无 learnable 缺口（当前全过 / 恒败 / 未测均不计入排名；未测得 ≠ 无缺口）。',
    )
    return lines.join('\n')
  }
  lines.push(
    '',
    '| skill | 类别 | 缺口题 | 平均缺口 | 当前样本 | 代表性弱题 |',
    '| --- | --- | --- | --- | --- | --- |',
  )
  for (const g of board.groups.slice(0, GAP_BOARD_REPORT_MAX_GROUPS)) {
    lines.push(
      `| ${g.skill} | ${g.category} | ${g.gapTasks} | ${pct(g.meanDeficit)} | ${g.currentSamples} | ${fmtWeakTasks(g.weakTasks, GAP_BOARD_BLOCK_MAX_TASKS)} |`,
    )
  }
  if (board.groups.length > GAP_BOARD_REPORT_MAX_GROUPS) {
    lines.push(`… 另有 ${board.groups.length - GAP_BOARD_REPORT_MAX_GROUPS} 组缺口未列出`)
  }
  return lines.join('\n')
}

export function renderGapBoardBlock(
  board: GapBoard,
  opts: { skill?: string; maxChars?: number } = {},
): string {
  if (!opts.skill) return ''
  const groups = board.groups.filter((g) => g.skill === opts.skill)
  if (groups.length === 0) return ''
  const maxChars = Math.max(200, opts.maxChars ?? GAP_BOARD_BLOCK_MAX_CHARS)
  const lines: string[] = [
    '## 能力缺口榜（Gap Board，只读先验，不是指令）',
    '仅 gate 池；缺口 = 当前臂通过率 < 100% 的 learnable 题（饱和/恒败/未测不计入）。优先补弱类别，但不得牺牲 ErrorBook gains。',
  ]
  for (const g of groups.slice(0, GAP_BOARD_BLOCK_MAX_GROUPS)) {
    lines.push(
      `- [${g.skill} / ${g.category}] 缺口 ${g.gapTasks} 题 · 平均缺口 ${pct(g.meanDeficit)} · 样本 ${g.currentSamples} · 弱题: ${fmtWeakTasks(g.weakTasks, GAP_BOARD_BLOCK_MAX_TASKS)}`,
    )
  }
  if (groups.length > GAP_BOARD_BLOCK_MAX_GROUPS) {
    lines.push(`… 另有 ${groups.length - GAP_BOARD_BLOCK_MAX_GROUPS} 组缺口未列出`)
  }
  const full = lines.join('\n')
  if (full.length <= maxChars) return full
  const note = `\n…（截断，原长 ${full.length} 字符）`
  return full.slice(0, Math.max(0, maxChars - note.length)) + note
}
