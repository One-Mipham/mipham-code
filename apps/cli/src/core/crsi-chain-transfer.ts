/**
 * 迁移链位趋势（RSI4S-Bench 论文 arXiv:2612.10785v2 的 L5「链位越深迁移越高」读数在
 * Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 读法：
 *   - 任务配对图：把带 `pairedTaskId` 且目标存在的任务连双向边；
 *   - 链 = 至少有一条边的连通分量；根 = 分量内 `transferSet === 'base'` 的任务
 *     （多个取 id 最小者；无 base 取 id 最小者），`depth` = 从根出发的 BFS 步数；
 *   - 对每条测量记录（同 id 后写覆盖）的 `taskEvidence`：落在配对图内的题且
 *     `baseSeen > 0 && postSeen > 0` 才可计，Δpp = (postPass/postSeen − basePass/baseSeen) × 100；
 *     `baseSeen === 0` 或 `postSeen === 0` 的题剔除（未测得，不补 0）；
 *   - 按 depth 汇总：题目数（去重）、观测数、均 Δpp、正向占比（Δpp > 0 严格）。
 * 当前任务电池只含 Base↔Near 互配对（结构最大深度 1）；第 2/3 步若电池未扩链则显式
 * 标未测得（不补 0）。只读，不改判定、不进闸门。
 */
import type { ImprovementRecord } from './improvement-track'

export interface ChainTransferTask {
  id: string
  pairedTaskId?: string
  transferSet?: 'base' | 'near'
  skill?: string
}

export interface ChainStepReading {
  depth: number
  taskCount: number
  observations: number
  meanDeltaPp: number | null
  positiveShare: number | null
}

export interface ChainTransferReport {
  measured: boolean
  /** 至少有一条配对边的连通分量数。 */
  chains: number
  /** 配对图上的结构最大深度（无链时为 0）。 */
  maxDepth: number
  observations: number
  steps: ChainStepReading[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function validEvidence(e: { baseSeen: number; postSeen: number }): boolean {
  return (
    typeof e.baseSeen === 'number' &&
    typeof e.postSeen === 'number' &&
    Number.isFinite(e.baseSeen) &&
    Number.isFinite(e.postSeen) &&
    e.baseSeen > 0 &&
    e.postSeen > 0
  )
}

export function computeChainTransfer(input: {
  records: ImprovementRecord[]
  tasks: ChainTransferTask[]
}): ChainTransferReport {
  const taskById = new Map<string, ChainTransferTask>()
  for (const t of input.tasks) taskById.set(t.id, t)

  const adjacency = new Map<string, Set<string>>()
  for (const id of taskById.keys()) adjacency.set(id, new Set())
  for (const t of taskById.values()) {
    if (!t.pairedTaskId || !taskById.has(t.pairedTaskId) || t.pairedTaskId === t.id) continue
    adjacency.get(t.id)!.add(t.pairedTaskId)
    adjacency.get(t.pairedTaskId)!.add(t.id)
  }

  const depthOf = new Map<string, number>()
  const visited = new Set<string>()
  let chains = 0
  for (const id of [...taskById.keys()].sort()) {
    if (visited.has(id)) continue
    // BFS over undirected component to collect members
    const members: string[] = []
    const queue = [id]
    visited.add(id)
    while (queue.length > 0) {
      const cur = queue.shift()!
      members.push(cur)
      for (const next of adjacency.get(cur)!) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    const hasEdge = members.some((m) => (adjacency.get(m)?.size ?? 0) > 0)
    if (!hasEdge || members.length < 2) continue
    chains++
    const bases = members.filter((m) => taskById.get(m)?.transferSet === 'base').sort()
    const root = bases.length > 0 ? bases[0]! : [...members].sort()[0]!
    // BFS depth from root
    const seen = new Set<string>([root])
    depthOf.set(root, 0)
    const q = [root]
    while (q.length > 0) {
      const cur = q.shift()!
      const curDepth = depthOf.get(cur)!
      for (const next of [...(adjacency.get(cur) ?? [])].sort()) {
        if (!seen.has(next)) {
          seen.add(next)
          depthOf.set(next, curDepth + 1)
          q.push(next)
        }
      }
    }
  }

  if (chains === 0) {
    return {
      measured: false,
      chains: 0,
      maxDepth: 0,
      observations: 0,
      steps: [],
      reason: '无 pairedTaskId 配对任务链（未测得 ≠ 0）',
    }
  }

  const depthValues = [...depthOf.values()]
  const maxDepth = depthValues.length > 0 ? Math.max(...depthValues) : 0

  const records = dedupeLatestById(input.records)
  const obsByDepth = new Map<number, { taskIds: Set<string>; deltas: number[] }>()
  let observations = 0
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence)) continue
    for (const e of r.taskEvidence) {
      const depth = depthOf.get(e.id)
      if (depth === undefined) continue
      if (!validEvidence(e)) continue
      const deltaPp = (e.postPass / e.postSeen - e.basePass / e.baseSeen) * 100
      if (!Number.isFinite(deltaPp)) continue
      let acc = obsByDepth.get(depth)
      if (!acc) {
        acc = { taskIds: new Set(), deltas: [] }
        obsByDepth.set(depth, acc)
      }
      acc.taskIds.add(e.id)
      acc.deltas.push(deltaPp)
      observations++
    }
  }

  const steps: ChainStepReading[] = [...obsByDepth.entries()]
    .sort(([a], [b]) => a - b)
    .map(([depth, acc]) => ({
      depth,
      taskCount: acc.taskIds.size,
      observations: acc.deltas.length,
      meanDeltaPp: acc.deltas.reduce((a, b) => a + b, 0) / acc.deltas.length,
      positiveShare: acc.deltas.filter((d) => d > 0).length / acc.deltas.length,
    }))

  const measured = observations > 0
  return {
    measured,
    chains,
    maxDepth,
    observations,
    steps,
    ...(measured ? {} : { reason: '暂无配对任务的逐题读数（未测得 ≠ 0）' }),
  }
}

function signed(x: number | null, digits: number): string {
  if (x === null) return '未测得'
  return `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`
}

export function renderChainTransferReport(report: ChainTransferReport): string {
  const lines: string[] = ['', '### 迁移链位趋势（RSI4S-Bench L5 类比，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 配对图由 pairedTaskId 双向边构成，根 = transferSet=base（缺省最小 id），depth = BFS 步数；逐 depth 汇总 taskEvidence 的两臂 Δpp（仅 baseSeen>0 且 postSeen>0 的题可计）与正向占比（Δpp>0）。链位越深是否越高只是读数，不做统计结论；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 配对链 ${report.chains} 条 · 最大深度 ${report.maxDepth} · 观测 ${report.observations} 条`,
  )
  for (const s of report.steps) {
    lines.push(
      `  - 深度 ${s.depth}: 任务 ${s.taskCount} · 观测 ${s.observations} · 均 Δpp ${signed(s.meanDeltaPp, 1)} · 正向占比 ${s.positiveShare === null ? '未测得' : `${Math.round(s.positiveShare * 100)}%`}`,
    )
  }
  if (report.maxDepth <= 1) {
    lines.push('- 当前电池配对深度仅 1（Base↔Near）；第 2/3 步未测得（不补 0）')
  }
  return lines.join('\n')
}
