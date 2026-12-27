/**
 * 零效果统计（accepted-but-zero-effect，DriveDreamer-RSI arXiv:2611.30671 的只读类比）。
 *
 * 只统计「人类批准且已合并」的决定，按 id 关联测量记录；零效果 =
 *   - `not-activated`：clauseEffect 存在且 `activated === false`（条款未进入 on 臂提示词）；
 *   - `unchanged`：`activated === true` 且 `benefit === 'unchanged'`（失败签名没有变化）。
 * 无 clauseEffect / benefit=unmeasured / 无测量记录均记为未测得，不计入零效果；
 * 不改判定、不进任何闸门。
 */
import type {
  ClauseEffect,
  CrsiDecision,
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'

export type ZeroEffectKind =
  'not-activated' | 'unchanged' | 'benefited' | 'worsened' | 'unmeasured' | 'no-clause-effect'

export interface ZeroEffectRow {
  id: string
  skillName: string
  timestamp: string
  origin?: CrsiProposalOrigin
  verdict: ImprovementVerdict
  kind: ZeroEffectKind
  activated?: boolean
  benefit?: ClauseEffect['benefit']
  clauseLines?: number
  wrongSeenDelta?: number | null
}

export interface ZeroEffectSummary {
  mergedDecisions: number
  mergedWithRecord: number
  mergedWithoutRecord: number
  zeroEffect: number
  notActivated: number
  unchanged: number
  benefited: number
  worsened: number
  unmeasured: number
  noClauseEffect: number
  zeroRows: ZeroEffectRow[]
}

function isMerged(d: CrsiDecision): boolean {
  return d.decision === 'approved' && d.outcome === 'merged'
}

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

function classify(record: ImprovementRecord): ZeroEffectKind {
  const effect = record.clauseEffect
  if (!effect) return 'no-clause-effect'
  if (effect.activated === false) return 'not-activated'
  if (effect.benefit === 'benefited') return 'benefited'
  if (effect.benefit === 'worsened') return 'worsened'
  if (effect.benefit === 'unchanged') return 'unchanged'
  return 'unmeasured'
}

export function summarizeZeroEffect(
  records: readonly ImprovementRecord[],
  decisions: readonly CrsiDecision[],
): ZeroEffectSummary {
  const decisionById = latestById(decisions)
  const recordById = latestById(records)
  const merged = [...decisionById.values()].filter(isMerged)

  const summary: ZeroEffectSummary = {
    mergedDecisions: merged.length,
    mergedWithRecord: 0,
    mergedWithoutRecord: 0,
    zeroEffect: 0,
    notActivated: 0,
    unchanged: 0,
    benefited: 0,
    worsened: 0,
    unmeasured: 0,
    noClauseEffect: 0,
    zeroRows: [],
  }

  for (const d of merged) {
    const r = recordById.get(d.id)
    if (!r) {
      summary.mergedWithoutRecord++
      continue
    }
    summary.mergedWithRecord++
    const kind = classify(r)
    switch (kind) {
      case 'not-activated':
        summary.notActivated++
        break
      case 'unchanged':
        summary.unchanged++
        break
      case 'benefited':
        summary.benefited++
        break
      case 'worsened':
        summary.worsened++
        break
      case 'unmeasured':
        summary.unmeasured++
        break
      case 'no-clause-effect':
        summary.noClauseEffect++
        break
    }
    if (kind === 'not-activated' || kind === 'unchanged') {
      summary.zeroEffect++
      summary.zeroRows.push({
        id: r.id,
        skillName: r.skillName,
        timestamp: r.timestamp,
        ...(r.origin ? { origin: r.origin } : {}),
        verdict: r.verdict,
        kind,
        ...(r.clauseEffect
          ? {
              activated: r.clauseEffect.activated,
              benefit: r.clauseEffect.benefit,
              clauseLines: r.clauseEffect.clauseLines,
              wrongSeenDelta: r.clauseEffect.wrongSeenDelta,
            }
          : {}),
      })
    }
  }
  summary.zeroRows.sort(
    (a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id),
  )
  return summary
}

export function renderZeroEffectReport(summary: ZeroEffectSummary): string {
  const lines: string[] = [
    '',
    '### 零效果统计（accepted-but-zero-effect，只读 · DriveDreamer-RSI 类比）',
    '',
    '说明: 只统计「批准且已合并」的决定（按 id 关联测量记录）；零效果 = 条款未进入 on 臂提示词（activated=false）或已激活但失败签名未变（benefit=unchanged）。无 clauseEffect / benefit=unmeasured / 无测量记录均记为未测得，不计入零效果。只读：不改判定、闸门或合并。',
  ]
  if (summary.mergedDecisions === 0) {
    lines.push('', '暂无已合并决定（未测得，不当作零效果）。')
    return lines.join('\n')
  }
  lines.push(
    '',
    `已合并决定 ${summary.mergedDecisions} 条（关联测量记录 ${summary.mergedWithRecord} 条；无测量记录 ${summary.mergedWithoutRecord} 条未测得）`,
  )
  if (summary.mergedWithRecord === 0) {
    lines.push('已合并决定均无关联测量记录（未测得，不当作零效果）。')
    return lines.join('\n')
  }
  lines.push(
    `零效果 ${summary.zeroEffect} 条（未激活 ${summary.notActivated} · 已激活但未变 ${summary.unchanged}） · benefited ${summary.benefited} · worsened ${summary.worsened} · unmeasured ${summary.unmeasured} · 无 clauseEffect ${summary.noClauseEffect}`,
  )
  if (summary.zeroRows.length > 0) {
    lines.push('')
    for (const row of summary.zeroRows.slice(0, 5)) {
      lines.push(
        `- ${row.id} [${row.skillName}] kind=${row.kind} verdict=${row.verdict}` +
          (row.origin ? ` origin=${row.origin}` : ''),
      )
    }
    if (summary.zeroRows.length > 5) {
      lines.push(`… 另有 ${summary.zeroRows.length - 5} 条零效果未列出`)
    }
  }
  return lines.join('\n')
}
