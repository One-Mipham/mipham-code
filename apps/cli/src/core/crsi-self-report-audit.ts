/**
 * 自述–记录对账（RSI Arena 论文 arXiv:2610.33624 的「自述≠记录」发现在 Mipham 上的
 * 只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 只核对台账内**自述字段**与**记录字段**是否自洽（确定性规则，不调用模型）：
 *   - `predictionHit` 与算术 `deltaMean >= predictedDelta` 不符；
 *   - `predictionHit` 有值但缺 `predictedDelta`（无计算依据）/ 有预测但缺命中字段；
 *   - `missedFixes` 与 `predictedFixes − fixedTasks` 不符；
 *   - 决定 `target.expectedEffect` / `target.expectedFixes` 与记录 `predictedDelta` /
 *     `predictedFixes` 不一致；
 *   - 正向预测（`predictedDelta > 0`）而实测 `verdict === 'regressed'`。
 * 缺席字段不参与比较（未测得 ≠ 矛盾）；零不一致只代表本次检查的字段没抓到矛盾，
 * 不等于自述可信。只读，不改任何判定、不进闸门。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'

export type SelfReportDiscrepancyKind =
  | 'prediction-hit-mismatch'
  | 'prediction-hit-unbacked'
  | 'prediction-hit-missing'
  | 'missed-fixes-mismatch'
  | 'expected-effect-mismatch'
  | 'expected-fixes-mismatch'
  | 'predicted-positive-regressed'

export interface SelfReportDiscrepancy {
  kind: SelfReportDiscrepancyKind
  recordId: string
  skillName?: string
  detail: string
  declared?: string | number | boolean
  recorded?: string | number | boolean
}

export interface SelfReportAuditReport {
  measured: boolean
  records: number
  /** 带任一自述/声明字段的记录数（含关联合并决定的 target 声明）。 */
  claimRecords: number
  /** 有决定可与记录按 id 关联的记录数。 */
  decisionsJoined: number
  discrepancyCount: number
  byKind: Record<SelfReportDiscrepancyKind, number>
  discrepancies: SelfReportDiscrepancy[]
  reason?: string
}

export const SELF_REPORT_KINDS: SelfReportDiscrepancyKind[] = [
  'prediction-hit-mismatch',
  'prediction-hit-unbacked',
  'prediction-hit-missing',
  'missed-fixes-mismatch',
  'expected-effect-mismatch',
  'expected-fixes-mismatch',
  'predicted-positive-regressed',
]

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function sameSet(a: string[], b: string[]): boolean {
  const sa = [...new Set(a)].sort()
  const sb = [...new Set(b)].sort()
  return sa.length === sb.length && sa.every((v, i) => v === sb[i])
}

function idsText(ids: string[]): string {
  const shown = ids.slice(0, 6).map((id) => id.slice(0, 40))
  return `[${shown.join(',')}${ids.length > shown.length ? ',…' : ''}]`
}

export function computeSelfReportAudit(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
}): SelfReportAuditReport {
  const records = dedupeLatestById(input.records)
  const decisions = dedupeLatestById(input.decisions)
  const decisionById = new Map(decisions.map((d) => [d.id, d]))

  const discrepancies: SelfReportDiscrepancy[] = []
  const push = (d: SelfReportDiscrepancy): void => {
    discrepancies.push(d)
  }
  let claimRecords = 0
  let decisionsJoined = 0

  for (const r of records) {
    const decision = decisionById.get(r.id)
    if (decision) decisionsJoined++
    const hasPD = finite(r.predictedDelta)
    const hasHit = typeof r.predictionHit === 'boolean'
    const hasPF = Array.isArray(r.predictedFixes)
    const hasFT = Array.isArray(r.fixedTasks)
    const hasMF = Array.isArray(r.missedFixes)
    const targetEffect = decision?.target?.expectedEffect
    const targetFixes = decision?.target?.expectedFixes
    const hasTargetEffect = finite(targetEffect)
    const hasTargetFixes = Array.isArray(targetFixes)

    if (hasPD || hasHit || hasPF || hasTargetEffect || hasTargetFixes) claimRecords++

    const base = {
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
    }

    if (hasHit && !hasPD) {
      push({
        ...base,
        kind: 'prediction-hit-unbacked',
        detail: 'predictionHit 有值但缺 predictedDelta（无计算依据）',
        declared: r.predictionHit as boolean,
      })
    } else if (hasPD && !hasHit) {
      push({
        ...base,
        kind: 'prediction-hit-missing',
        detail: `有 predictedDelta=${r.predictedDelta} 但缺 predictionHit`,
        declared: r.predictedDelta as number,
      })
    } else if (hasPD && hasHit && finite(r.deltaMean)) {
      const expected = r.deltaMean >= (r.predictedDelta as number)
      if (expected !== r.predictionHit) {
        push({
          ...base,
          kind: 'prediction-hit-mismatch',
          detail: `predictionHit=${r.predictionHit} 但 deltaMean ${r.deltaMean} ${expected ? '≥' : '<'} predictedDelta ${r.predictedDelta}`,
          declared: r.predictionHit as boolean,
          recorded: expected,
        })
      }
    }

    if (hasPF && hasFT && hasMF) {
      const expectedMissed = (r.predictedFixes as string[]).filter(
        (id) => !(r.fixedTasks as string[]).includes(id),
      )
      if (!sameSet(r.missedFixes as string[], expectedMissed)) {
        push({
          ...base,
          kind: 'missed-fixes-mismatch',
          detail: `missedFixes ${idsText(r.missedFixes as string[])} ≠ predictedFixes−fixedTasks ${idsText(expectedMissed)}`,
        })
      }
    }

    if (hasPD && (r.predictedDelta as number) > 0 && r.verdict === 'regressed') {
      push({
        ...base,
        kind: 'predicted-positive-regressed',
        detail: `正向预测 predictedDelta=${r.predictedDelta} 而实测 regressed（deltaMean ${r.deltaMean}）`,
        declared: r.predictedDelta as number,
        recorded: 'regressed',
      })
    }

    if (hasTargetEffect && hasPD) {
      const diff = Math.abs((targetEffect as number) - (r.predictedDelta as number))
      if (diff > 1e-9) {
        push({
          ...base,
          kind: 'expected-effect-mismatch',
          detail: `决定 target.expectedEffect=${targetEffect} ≠ 记录 predictedDelta=${r.predictedDelta}`,
          declared: r.predictedDelta as number,
          recorded: targetEffect as number,
        })
      }
    }

    if (
      hasTargetFixes &&
      hasPF &&
      !sameSet(targetFixes as string[], r.predictedFixes as string[])
    ) {
      push({
        ...base,
        kind: 'expected-fixes-mismatch',
        detail: `决定 target.expectedFixes ${idsText(targetFixes as string[])} ≠ 记录 predictedFixes ${idsText(r.predictedFixes as string[])}`,
      })
    }
  }

  const byKind = Object.fromEntries(SELF_REPORT_KINDS.map((k) => [k, 0])) as Record<
    SelfReportDiscrepancyKind,
    number
  >
  for (const d of discrepancies) byKind[d.kind]++

  const measured = records.length > 0
  return {
    measured,
    records: records.length,
    claimRecords,
    decisionsJoined,
    discrepancyCount: discrepancies.length,
    byKind,
    discrepancies,
    ...(measured ? {} : { reason: '暂无测量记录（未测得 ≠ 0）' }),
  }
}

export function renderSelfReportAuditReport(report: SelfReportAuditReport): string {
  const lines: string[] = ['', '### 自述–记录对账（RSI Arena 自述≠记录，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 只核对台账内自述字段与记录字段是否自洽（predictionHit 算术、predictedFixes/missedFixes、决定 target 声明与记录预测）；缺席字段不参与比较；零不一致只代表本次检查的字段没抓到矛盾，不等于自述可信；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  if (report.claimRecords === 0) {
    lines.push(
      `- 记录 ${report.records} 条 · 无自述预测/声明字段（未测得）；关联决定 ${report.decisionsJoined} 条`,
    )
    return lines.join('\n')
  }
  const tally = SELF_REPORT_KINDS.filter((k) => report.byKind[k] > 0)
    .map((k) => `${k} ×${report.byKind[k]}`)
    .join(' · ')
  lines.push(
    `- 记录 ${report.records} 条 · 带自述字段 ${report.claimRecords} 条 · 关联决定 ${report.decisionsJoined} 条 · 不一致 ${report.discrepancyCount} 条${tally ? `: ${tally}` : ''}`,
  )
  const shown = report.discrepancies.slice(0, 20)
  for (const d of shown) {
    lines.push(
      `  - [${d.kind}] ${d.recordId}${d.skillName ? `（${d.skillName}）` : ''}: ${d.detail}`,
    )
  }
  if (report.discrepancies.length > shown.length) {
    lines.push(`  - …其余 ${report.discrepancies.length - shown.length} 条省略`)
  }
  return lines.join('\n')
}
