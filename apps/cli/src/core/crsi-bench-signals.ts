/**
 * P0-2：把 gate 池基准失败题自动回灌到 CRSI 信号收件箱。
 *
 * 边界：
 *   - 只收 gate 池（排除 sealed / ood），且只收「有 headroom」的失败题；
 *   - 不确定（仪器故障 / 截断）不算失败；
 *   - 信号标题用题面描述（不嵌任务 id / 答案片段，避免触发内容闸）；
 *   - 仍然只写收件箱，不自动合并；合并在 `/crsi propose --pending` → 人类批准。
 */

import type { CrsiSignal } from './crsi-producer'
import { appendSignals } from './crsi-inbox'
import { perTaskValue } from './capture-rate'

export interface BenchFailureRow {
  id?: string
  description: string
  passed: boolean
  uncertain?: boolean
  truncated?: boolean
}

export interface BenchSignalOptions {
  skillName?: string
  /** 当前池（默认 gate）；sealed/ood 调用方不应传入本函数。 */
  pool?: string
}

function normalizeTitle(description: string): string {
  const clean = description.replace(/\s+/g, ' ').trim()
  return clean.length > 120 ? `${clean.slice(0, 117)}...` : clean
}

/** 从一次任务表现结果中提取失败信号（只取非 uncertain 失败）。 */
export function signalsFromBenchFailures(
  rows: BenchFailureRow[],
  opts: BenchSignalOptions = {},
): CrsiSignal[] {
  const skill = opts.skillName ? `skill: ${opts.skillName}` : '未绑定 skill'
  const pool = opts.pool ?? 'gate'
  const out: CrsiSignal[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.passed || row.uncertain) continue
    const title = normalizeTitle(row.description)
    if (!title) continue
    const key = `${skill}::${title}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      category: 'bench-failure',
      title,
      severity: 'warning',
      suggestion: `复盘该失败题的作答路径并改进 ${skill} 指引；不要在本条中嵌入题目答案或判题细节`,
      evidence: [`${pool} 池基准题失败（${skill}）`],
      ...(row.id ? { taskIds: [row.id] } : {}),
    })
  }
  return out
}

/** 追加失败信号到收件箱；返回新增键数。 */
export function ingestBenchFailureSignals(
  rows: BenchFailureRow[],
  opts: BenchSignalOptions = {},
): { added: number; signals: number } {
  const signals = signalsFromBenchFailures(rows, opts)
  if (signals.length === 0) return { added: 0, signals: 0 }
  return { added: appendSignals(signals), signals: signals.length }
}

export interface CaptureFailureInput {
  tasks: Array<{ id: string; prompt: string }>
  off: Array<Array<{ id: string; passed: boolean; truncated?: boolean; uncertain?: boolean }>>
  on: Array<Array<{ id: string; passed: boolean; truncated?: boolean; uncertain?: boolean }>>
}

/**
 * 捕获率轮次里的「有 headroom 但 on 臂仍失败」题。
 * headroom = off 臂读数 < 100；on 臂 < 100 = 尚未被 skill 捕获。
 */
export function signalsFromCaptureFailures(
  input: CaptureFailureInput,
  opts: BenchSignalOptions = {},
): CrsiSignal[] {
  const k = input.off.length
  if (k === 0) return []
  const offValues = perTaskValue(input.off.flat(), k)
  const onValues = perTaskValue(input.on.flat(), k)
  const rows: BenchFailureRow[] = []
  for (const task of input.tasks) {
    const off = offValues.get(task.id)
    const on = onValues.get(task.id)
    if (off === undefined || on === undefined || off === null || on === null) continue
    if (off >= 100) continue // 无 headroom
    if (on >= 100) continue // on 臂已满分
    rows.push({ id: task.id, description: task.prompt, passed: false })
  }
  return signalsFromBenchFailures(rows, opts)
}
