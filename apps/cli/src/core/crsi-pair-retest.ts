/**
 * pair 复测标记：pair-checked / pair-conflict / pair-unchecked（RSI-Anything 论文
 * arXiv:2610.13912 的「分量 + 兼容检查决定是否保留更新后的分量对」在 Mipham 上的
 * 只读类比）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文在「更新分量 → 装配成对」两级做检查：分量失败留旧分量、pair 失败留旧整对。
 * Mipham 的对应读法：按时间序看已合并决定（human approved + outcome merged），
 * 相邻两次合并若
 *   - 本次改动触及 **≥2 个组件**（mixed，`classifyComponents`），或
 *   - **跨载体**（上一次合并与本次合并的 `classifyCarrierFamily` 都是已知且不同：
 *     advisory ↔ committed），
 * 就构成一次「装配」，须看合并后有没有测量：
 *   - 有该决定的测量记录且 verdict = regressed ⇒ `pair-conflict`（装配后退化候选）；
 *   - 有该决定的测量记录且 verdict ≠ regressed ⇒ `pair-checked`；
 *   - 无该决定记录、但有同 filePath 的后续测量 ⇒ `pair-checked`（后续测量覆盖）；
 *   - 两者都没有 ⇒ `pair-unchecked`（合并后未见新测量）。
 * 只读标记，不阻止合并、不改判定；跨组件/跨载体只是触发条件，不代表因果关系。
 */
import type { CrsiDecision, ImprovementRecord, ImprovementVerdict } from './improvement-track'
import { classifyComponents, type ComponentKind } from './crsi-component-attribution'
import { classifyCarrierFamily, type CarrierFamily } from './crsi-carrier-commitment'

export type PairRetestStatus = 'pair-checked' | 'pair-conflict' | 'pair-unchecked'

export interface PairRetestEvent {
  /** 上一次已合并决定 id（本次是首个合并时为 null）。 */
  previousDecisionId: string | null
  decisionId: string
  filePath?: string
  components: ComponentKind[]
  crossComponent: boolean
  crossCarrier: boolean
  status: PairRetestStatus
  verdict?: ImprovementVerdict
  reason: string
}

export interface PairRetestReport {
  measured: boolean
  mergedDecisions: number
  pairEvents: number
  checked: number
  conflict: number
  unchecked: number
  events: PairRetestEvent[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

export function computePairRetest(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
}): PairRetestReport {
  const records = dedupeLatestById(input.records)
  const recordById = new Map(records.map((r) => [r.id, r]))
  const merged = dedupeLatestById(input.decisions)
    .filter((d) => d.source === 'human' && d.decision === 'approved' && d.outcome === 'merged')
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  if (merged.length === 0) {
    return {
      measured: false,
      mergedDecisions: 0,
      pairEvents: 0,
      checked: 0,
      conflict: 0,
      unchecked: 0,
      events: [],
      reason: '暂无已合并决定（未测得 ≠ 0）',
    }
  }

  const events: PairRetestEvent[] = []
  let prevDecision: CrsiDecision | null = null
  let prevCarrier: CarrierFamily | null = null

  for (const d of merged) {
    const record = recordById.get(d.id)
    const origin = d.origin ?? record?.origin
    const changeSet = record?.changeSet ?? (d.filePath ? [d.filePath] : [])
    const components = classifyComponents({
      ...(record?.changeSet ? { changeSet: record.changeSet } : {}),
      ...(d.filePath ? { filePath: d.filePath } : {}),
      ...(origin ? { origin } : {}),
    })
    const carrier = classifyCarrierFamily({
      ...(origin ? { origin } : {}),
      changeSet,
    })
    const crossComponent = components.length >= 2
    const crossCarrier =
      prevCarrier !== null &&
      prevCarrier !== 'unknown' &&
      carrier !== 'unknown' &&
      prevCarrier !== carrier

    if (crossComponent || crossCarrier) {
      let status: PairRetestStatus
      let verdict: ImprovementVerdict | undefined
      let reason: string
      if (record) {
        verdict = record.verdict
        if (record.verdict === 'regressed') {
          status = 'pair-conflict'
          reason = '跨组件/跨载体装配后的测量 regressed（pair-conflict 候选）'
        } else {
          status = 'pair-checked'
          reason = `装配后有测量（verdict=${record.verdict}）`
        }
      } else if (d.filePath) {
        const followUp = [...records]
          .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))
          .filter(
            (r) =>
              r.timestamp > d.timestamp &&
              Array.isArray(r.changeSet) &&
              r.changeSet.includes(d.filePath!),
          )
          .pop()
        if (followUp) {
          status = 'pair-checked'
          reason = `合并后同文件有后续测量（${followUp.id}）`
        } else {
          status = 'pair-unchecked'
          reason = '合并后未见同文件新测量（pair-unchecked）'
        }
      } else {
        status = 'pair-unchecked'
        reason = '无测量记录且无 filePath 可追后续测量（pair-unchecked）'
      }
      events.push({
        previousDecisionId: prevDecision?.id ?? null,
        decisionId: d.id,
        ...(d.filePath ? { filePath: d.filePath } : {}),
        components,
        crossComponent,
        crossCarrier,
        status,
        ...(verdict ? { verdict } : {}),
        reason,
      })
    }
    prevDecision = d
    prevCarrier = carrier
  }

  const checked = events.filter((e) => e.status === 'pair-checked').length
  const conflict = events.filter((e) => e.status === 'pair-conflict').length
  const unchecked = events.filter((e) => e.status === 'pair-unchecked').length
  return {
    measured: true,
    mergedDecisions: merged.length,
    pairEvents: events.length,
    checked,
    conflict,
    unchecked,
    events,
  }
}

export function renderPairRetestReport(report: PairRetestReport): string {
  const lines: string[] = ['', '### pair 复测标记（RSI-Anything，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 按时间序看已合并决定；相邻合并跨组件（≥2 个组件）或跨载体（advisory↔committed）即构成一次装配，查合并后有无测量：有测量且 regressed ⇒ pair-conflict；有测量 ⇒ pair-checked；有同文件后续测量 ⇒ pair-checked；无 ⇒ pair-unchecked。只读标记，不改判定、不进闸门；触发条件不是因果关系。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无已合并决定'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 已合并决定 ${report.mergedDecisions} 条 · 装配事件 ${report.pairEvents} 条: pair-checked ${report.checked} · pair-conflict ${report.conflict} · pair-unchecked ${report.unchecked}`,
  )
  if (report.pairEvents === 0) {
    lines.push('- 无跨组件/跨载体相邻合并（无需配对复测）')
    return lines.join('\n')
  }
  for (const e of report.events) {
    lines.push(
      `  - ${e.decisionId}${e.filePath ? ` ${e.filePath}` : ''} [${e.status}] 组件=${e.components.join('+') || 'unknown'}${e.crossComponent ? '（跨组件）' : ''}${e.crossCarrier ? '（跨载体）' : ''}${e.verdict ? ` verdict=${e.verdict}` : ''} — ${e.reason}`,
    )
  }
  return lines.join('\n')
}
