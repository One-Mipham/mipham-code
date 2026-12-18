/**
 * CRSI 泛化落差台账（RSI-Exam 1.0, arXiv 2612.12838）—— 只读、measure-only。
 *
 * 同一份 skill 文本同时量可见池（gate）与留出池（sealed）的 on−off 增益：
 *   visibleGain = mean(on_gate − off_gate)
 *   holdoutGain = mean(on_sealed − off_sealed)
 *   gap = (visibleGain − holdoutGain) / visibleGain
 *
 * `gap` 只在**两臂都可测、可见增益 > 0、且两侧都有配对题**时存在；否则为 null 并带 reason。
 * 无 headroom（off 已满分）与缺样本的题配对剔除。sealed 只作旁证、永不参与选择/裁定；
 * 本台账不进入 verdict / 闸门 / 试用期。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import { perTaskValue, type TaskResultLike } from './capture-rate'
import { contentHash } from './improvement-track'

export type GeneralizationNullReason = 'missing-arm' | 'visible-gain-nonpositive'

export interface GeneralizationGap {
  visibleGain: number | null
  holdoutGain: number | null
  gap: number | null
  reason: GeneralizationNullReason | null
  /** 计入了访问增益的可计配对题数（no-headroom / 缺样本已剔除）。 */
  visibleTasks: number
  holdoutTasks: number
}

export interface GeneralizationArmInput {
  tasks: Array<{ id: string }>
  offResults: TaskResultLike[]
  onResults: TaskResultLike[]
  k: number
}

function armGain(input: GeneralizationArmInput): { gain: number | null; tasks: number } {
  const offById = perTaskValue(input.offResults, input.k)
  const onById = perTaskValue(input.onResults, input.k)
  const deltas: number[] = []
  for (const t of input.tasks) {
    const off = offById.get(t.id) ?? null
    const on = onById.get(t.id) ?? null
    if (off === null || on === null) continue
    if (100 - off <= 0) continue // 无 headroom 剔除（与捕获率同一纪律）
    deltas.push(on - off)
  }
  return {
    gain: deltas.length > 0 ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null,
    tasks: deltas.length,
  }
}

export function computeGeneralizationGap(
  visible: GeneralizationArmInput,
  holdout: GeneralizationArmInput,
): GeneralizationGap {
  const v = armGain(visible)
  const h = armGain(holdout)
  if (v.tasks === 0 || h.tasks === 0) {
    return {
      visibleGain: v.gain,
      holdoutGain: h.gain,
      gap: null,
      reason: 'missing-arm',
      visibleTasks: v.tasks,
      holdoutTasks: h.tasks,
    }
  }
  if (v.gain === null || v.gain <= 0) {
    return {
      visibleGain: v.gain,
      holdoutGain: h.gain,
      gap: null,
      reason: 'visible-gain-nonpositive',
      visibleTasks: v.tasks,
      holdoutTasks: h.tasks,
    }
  }
  return {
    visibleGain: v.gain,
    holdoutGain: h.gain,
    gap: (v.gain - (h.gain ?? 0)) / v.gain,
    reason: null,
    visibleTasks: v.tasks,
    holdoutTasks: h.tasks,
  }
}

export function generalizationReasonLabel(reason: GeneralizationNullReason | null): string {
  switch (reason) {
    case 'missing-arm':
      return '缺一臂（无配对题）'
    case 'visible-gain-nonpositive':
      return '可见增益 ≤ 0'
    default:
      return '未测得'
  }
}

export interface GeneralizationRecord extends GeneralizationGap {
  id: string
  timestamp: string
  skillName: string
  skillHash?: string
  model?: string
  batteryDigest?: string
  judge?: string
  k: number
  /** 留出池；当前 capture 路径用 sealed（ood 单独探针暂不配对 gate）。 */
  holdoutPool: 'sealed'
}

export function generalizationPath(): string {
  return miphamHome('crsi', 'generalization.jsonl')
}

export function readGeneralization(): GeneralizationRecord[] {
  const file = generalizationPath()
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as GeneralizationRecord]
      } catch {
        return [] // 坏行跳过：旁证台账不是裁决账本
      }
    })
}

export function appendGeneralization(record: GeneralizationRecord): void {
  const file = generalizationPath()
  mkdirSync(miphamHome('crsi'), { recursive: true })
  const existing = readGeneralization()
  existing.push(record)
  atomicWriteFileSync(file, existing.map((r) => JSON.stringify(r)).join('\n') + '\n')
  try {
    chmodSync(file, 0o600)
  } catch {
    // best effort
  }
}

export function createGeneralizationRecord(input: {
  skillName: string
  skillText?: string
  k: number
  gap: GeneralizationGap
  model?: string
  batteryDigest?: string
  judge?: string
  now?: string
}): GeneralizationRecord {
  return {
    id: randomUUID(),
    timestamp: input.now ?? new Date().toISOString(),
    skillName: input.skillName,
    ...(input.skillText !== undefined ? { skillHash: contentHash(input.skillText) } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.batteryDigest ? { batteryDigest: input.batteryDigest } : {}),
    ...(input.judge ? { judge: input.judge } : {}),
    k: input.k,
    holdoutPool: 'sealed',
    ...input.gap,
  }
}

function fmtGain(v: number | null): string {
  if (v === null) return '未测得'
  return `${v > 0 ? '+' : ''}${v.toFixed(1)}`
}

/**
 * `/crsi stats` 的泛化落差段（只读）。`selectionUseBySkill` 是调用方从改进台账
 * 统计出的 gate 选择复用次数 —— 本模块不读改进台账，保持纯函数可测。
 */
export function renderGeneralizationReport(
  records: GeneralizationRecord[],
  selectionUseBySkill: Record<string, number> = {},
): string {
  const lines: string[] = ['', '### 泛化落差台账（只读 · RSI-Exam）']
  if (records.length === 0) {
    lines.push('暂无泛化落差记录（`/crsi bench --capture` 的合格轮次会写入台账）。')
    return lines.join('\n')
  }
  const bySkill = new Map<string, GeneralizationRecord[]>()
  for (const r of records) {
    const list = bySkill.get(r.skillName) ?? []
    list.push(r)
    bySkill.set(r.skillName, list)
  }
  for (const [skillName, rs] of [...bySkill.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const chronological = [...rs].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    const latest = chronological[chronological.length - 1]!
    const withGap = rs.filter((r) => r.gap !== null)
    const meanGap =
      withGap.length > 0
        ? withGap.reduce((a, r) => a + (r.gap as number), 0) / withGap.length
        : null
    const latestGap =
      latest.gap === null
        ? `未测得（${generalizationReasonLabel(latest.reason)}）`
        : `${(latest.gap * 100).toFixed(1)}%`
    const meanText = meanGap === null ? '未测得' : `${(meanGap * 100).toFixed(1)}%`
    lines.push(
      `- ${skillName}: n=${rs.length} 轮 · 可算 ${withGap.length} · 最新 gap ${latestGap}（可见 gain ${fmtGain(latest.visibleGain)} / 隐藏 gain ${fmtGain(latest.holdoutGain)}；gate ${latest.visibleTasks} 题 / sealed ${latest.holdoutTasks} 题）· 均值 gap ${meanText} · gate 已用于 ${selectionUseBySkill[skillName] ?? 0} 次测量`,
    )
  }
  lines.push('sealed 只作旁证、从不参与选择/裁定；gap 只读，不进 verdict / 闸门 / 试用期。')
  return lines.join('\n')
}
