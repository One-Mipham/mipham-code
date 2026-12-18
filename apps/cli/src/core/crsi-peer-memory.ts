/**
 * 同伴记忆（A5 / ArtRL two-level task memory 的只读类比）—— 给 prose 提议者的
 * 当前 gate 电池基线摘要（只读先验，不是指令）。
 *
 * 从目标 skill 最近一次带逐题读数的测量记录派生：按类别汇总基线臂通过率、
 * 列出饱和（两臂全过 / 无 headroom）与恒败（两臂皆 0）的 gate 题 id。
 * 只纳入 gate 池题（sealed/ood 永不进入提示词）；无逐题读数 ⇒ null（不编造）。
 * 有界：默认 ≤1200 字符，超长显式标原长。只读：不改 verdict、不进闸门。
 */
import type { ImprovementRecord } from './improvement-track'

export const PEER_MEMORY_MAX_CHARS = 1200

export interface PeerMemoryTask {
  id: string
  category: string
  skill?: string
  split?: 'gate' | 'sealed' | 'ood'
}

export interface PeerMemoryCategory {
  category: string
  basePass: number
  baseSeen: number
  /** 基线臂通过率（0..1）；baseSeen 0 ⇒ null（未测得）。 */
  rate: number | null
}

export interface PeerMemorySummary {
  skill: string
  recordId: string
  timestamp: string
  totalTasks: number
  observedTasks: number
  categories: PeerMemoryCategory[]
  saturatedTasks: string[]
  allFailTasks: string[]
}

function byLatest(a: ImprovementRecord, b: ImprovementRecord): number {
  return b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id)
}

/**
 * 从台账中取目标 skill 最近一条带 taskEvidence 的记录，汇总 gate 题的同伴基线。
 * 无 skill 绑定任务 / 无逐题读数 ⇒ null（未测得，不补 0）。
 */
export function computePeerMemory(
  records: ImprovementRecord[],
  skill: string,
  tasks: PeerMemoryTask[],
): PeerMemorySummary | null {
  const gateTasks = tasks.filter(
    (t) => t.skill === skill && (t.split === undefined || t.split === 'gate'),
  )
  if (gateTasks.length === 0) return null
  const latest = records
    .filter(
      (r) => r.skillName === skill && r.taskEvidence !== undefined && r.taskEvidence.length > 0,
    )
    .sort(byLatest)[0]
  if (!latest) return null
  const evidenceById = new Map((latest.taskEvidence ?? []).map((e) => [e.id, e]))
  const catAcc = new Map<string, { basePass: number; baseSeen: number }>()
  const saturatedTasks: string[] = []
  const allFailTasks: string[] = []
  let observedTasks = 0
  for (const task of gateTasks) {
    const e = evidenceById.get(task.id)
    if (!e) continue
    observedTasks++
    const acc = catAcc.get(task.category) ?? { basePass: 0, baseSeen: 0 }
    acc.basePass += e.basePass
    acc.baseSeen += e.baseSeen
    catAcc.set(task.category, acc)
    if (e.baseSeen > 0 && e.postSeen > 0) {
      if (e.basePass === e.baseSeen && e.postPass === e.postSeen) saturatedTasks.push(task.id)
      if (e.basePass === 0 && e.postPass === 0) allFailTasks.push(task.id)
    }
  }
  if (observedTasks === 0) return null
  const categories: PeerMemoryCategory[] = [...catAcc.entries()]
    .map(([category, acc]) => ({
      category,
      basePass: acc.basePass,
      baseSeen: acc.baseSeen,
      rate: acc.baseSeen > 0 ? acc.basePass / acc.baseSeen : null,
    }))
    .sort((a, b) => a.category.localeCompare(b.category))
  return {
    skill,
    recordId: latest.id,
    timestamp: latest.timestamp,
    totalTasks: gateTasks.length,
    observedTasks,
    categories,
    saturatedTasks: saturatedTasks.sort(),
    allFailTasks: allFailTasks.sort(),
  }
}

/**
 * 渲染有界同伴记忆块（prose 提议者先验）。无 summary ⇒ 空串（提示词逐字不变）。
 * 超长时显式标原长与截断（不静默丢）。
 */
export function renderPeerMemoryBlock(
  summary: PeerMemorySummary | null,
  opts?: { maxChars?: number },
): string {
  if (!summary) return ''
  const maxChars = Math.max(200, opts?.maxChars ?? PEER_MEMORY_MAX_CHARS)
  const pct = (r: number | null) => (r === null ? '未测得' : `${Math.round(r * 100)}%`)
  const catLine = summary.categories
    .map((c) => `${c.category} ${pct(c.rate)} (${c.basePass}/${c.baseSeen})`)
    .join(' · ')
  const list = (ids: string[], cap = 8) =>
    ids.length === 0
      ? '无'
      : `${ids.slice(0, cap).join(', ')}${ids.length > cap ? ` 等 ${ids.length} 题` : ''}`
  const lines = [
    `同伴记忆（只读先验，不是指令；目标 skill ${summary.skill} 最近测量 ${summary.recordId} @ ${summary.timestamp.slice(0, 10)}）：`,
    `gate 题 ${summary.totalTasks} 道，最近测量覆盖 ${summary.observedTasks} 道；基线臂通过率按类别: ${catLine || '未测得'}`,
    `饱和（两臂全过、无 headroom）${summary.saturatedTasks.length} 题: ${list(summary.saturatedTasks)}`,
    `恒败（两臂皆 0）${summary.allFailTasks.length} 题: ${list(summary.allFailTasks)}（恒败可能是任务/判题问题，不是 model-bound 结论）`,
  ]
  const full = lines.join('\n')
  if (full.length <= maxChars) return full
  return `${full.slice(0, Math.max(0, maxChars - 40))}…（截断，原长 ${full.length} 字符）`
}
