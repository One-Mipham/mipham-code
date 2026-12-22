/**
 * 承诺–适应性分类（Commitment–Adaptivity，只读）—— 永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * 从方向台账区分两种失败后策略：
 *   - **commit**：同一方向内，上一次尝试未 improved 后仍继续下一次尝试；
 *   - **adapt**：方向已结束、未改善且有尝试，随后同一键（filePath 或 target）
 *     出现新的方向。
 *
 * regime 只描述台账里已经发生的读面：commit/adapt/mixed/neither；空台账记
 * `unmeasured`（未测得 ≠ neither）。
 */
import type { CrsiDirection, DirectionEndReason } from './crsi-direction'

export type CommitmentRegime = 'commit' | 'adapt' | 'mixed' | 'neither' | 'unmeasured'
export type CommitmentDirectionOutcome = 'improved' | 'no-gain' | 'in-progress'

export interface CommitmentDirectionRow {
  directionId: string
  key: string
  attempts: number
  failures: number
  continuedAfterFailure: number
  outcome: CommitmentDirectionOutcome
  ended: boolean
  endReason?: DirectionEndReason
}

export interface CommitmentAdaptivityReport {
  directions: CommitmentDirectionRow[]
  regime: CommitmentRegime
  commitEvents: number
  adaptEvents: number
  committedDirections: number
  adaptedDirections: number
  commitSuccessRate: number | null
  adaptSuccessRate: number | null
  reason?: string
}

function directionOutcome(d: CrsiDirection): CommitmentDirectionOutcome {
  if (d.attempts.some((a) => a.verdict === 'improved')) return 'improved'
  return d.status === 'open' ? 'in-progress' : 'no-gain'
}

function keyOf(d: CrsiDirection): string {
  return d.filePath ?? d.target
}

export function classifyCommitmentAdaptivity(
  directions: CrsiDirection[],
): CommitmentAdaptivityReport {
  if (directions.length === 0) {
    return {
      directions: [],
      regime: 'unmeasured',
      commitEvents: 0,
      adaptEvents: 0,
      committedDirections: 0,
      adaptedDirections: 0,
      commitSuccessRate: null,
      adaptSuccessRate: null,
      reason: '暂无方向台账（承诺–适应分类未测得 —— 缺席 ≠ 0）',
    }
  }

  const rows: CommitmentDirectionRow[] = directions.map((d) => {
    const failures = d.attempts.filter((a) => a.verdict !== 'improved').length
    let continuedAfterFailure = 0
    for (let i = 1; i < d.attempts.length; i++) {
      if (d.attempts[i - 1]!.verdict !== 'improved') continuedAfterFailure += 1
    }
    return {
      directionId: d.id,
      key: keyOf(d),
      attempts: d.attempts.length,
      failures,
      continuedAfterFailure,
      outcome: directionOutcome(d),
      ended: d.status === 'ended',
      ...(d.endReason ? { endReason: d.endReason } : {}),
    }
  })

  const commitEvents = rows.reduce((sum, r) => sum + r.continuedAfterFailure, 0)
  const committedDirections = rows.filter((r) => r.continuedAfterFailure > 0).length
  const commitSuccesses = rows.filter(
    (r) => r.continuedAfterFailure > 0 && r.outcome === 'improved',
  ).length

  const byKey = new Map<string, Array<{ d: CrsiDirection; row: CommitmentDirectionRow }>>()
  directions.forEach((d, i) => {
    const list = byKey.get(keyOf(d)) ?? []
    list.push({ d, row: rows[i]! })
    byKey.set(keyOf(d), list)
  })

  let adaptEvents = 0
  let adaptSuccesses = 0
  for (const list of byKey.values()) {
    list.sort((a, b) =>
      a.d.createdAt < b.d.createdAt ? -1 : a.d.createdAt > b.d.createdAt ? 1 : 0,
    )
    for (let i = 0; i < list.length - 1; i++) {
      const cur = list[i]!
      if (cur.d.status !== 'ended') continue
      if (cur.row.attempts === 0) continue
      if (cur.row.outcome === 'improved') continue
      adaptEvents += 1
      if (list[i + 1]!.row.outcome === 'improved') adaptSuccesses += 1
    }
  }

  const regime: CommitmentRegime =
    commitEvents === 0 && adaptEvents === 0
      ? 'neither'
      : commitEvents > adaptEvents
        ? 'commit'
        : adaptEvents > commitEvents
          ? 'adapt'
          : 'mixed'

  return {
    directions: rows,
    regime,
    commitEvents,
    adaptEvents,
    committedDirections,
    adaptedDirections: adaptEvents,
    commitSuccessRate: committedDirections > 0 ? commitSuccesses / committedDirections : null,
    adaptSuccessRate: adaptEvents > 0 ? adaptSuccesses / adaptEvents : null,
  }
}

function rateText(rate: number | null): string {
  return rate === null ? '未测得' : `${(rate * 100).toFixed(1)}%`
}

const REGIME_LABEL: Record<CommitmentRegime, string> = {
  commit: 'commit（失败后继续更常见）',
  adapt: 'adapt（失败后换方向更常见）',
  mixed: 'mixed（两种策略都有）',
  neither: 'neither（无失败后继续/换方向事件）',
  unmeasured: '未测得',
}

export function renderCommitmentAdaptivityReport(report: CommitmentAdaptivityReport): string {
  const lines: string[] = [
    '### 承诺–适应分类（Commitment–Adaptivity，只读 · 未判定 · 不进任何闸门）',
  ]
  if (report.regime === 'unmeasured') {
    lines.push(`- ${report.reason ?? '暂无方向台账（未测得）'}`)
  } else {
    lines.push(
      `- 方向 ${report.directions.length} 个 · regime=${REGIME_LABEL[report.regime]} · ` +
        `commit 事件 ${report.commitEvents}（承诺方向 ${report.committedDirections}，成功率 ${rateText(report.commitSuccessRate)}）· ` +
        `adapt 事件 ${report.adaptEvents}（切换后成功率 ${rateText(report.adaptSuccessRate)}）`,
    )
    for (const r of report.directions.slice(0, 10)) {
      lines.push(
        `- ${r.directionId} [${r.key}]: ${r.attempts} 次尝试 · 失败 ${r.failures} · 失败后继续 ${r.continuedAfterFailure} · ` +
          `${r.outcome}${r.ended ? ` · ended(${r.endReason ?? 'explicit'})` : ''}`,
      )
    }
    if (report.directions.length > 10) {
      lines.push(`  … 另有 ${report.directions.length - 10} 个方向未列出`)
    }
  }
  lines.push('只读分类：不改判定、不进任何闸门、不替人选策略；空分母成功率记为未测得。')
  return lines.join('\n')
}
