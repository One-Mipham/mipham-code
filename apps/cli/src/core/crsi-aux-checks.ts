/**
 * 补充质量检验（RSI4S-Bench 论文 arXiv:2612.10785v2 的「主指标会掩盖失败 / 辅检层」
 * 在 Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文：native 指标（linker validity 91.76%）可掩盖几何通过率 0.00% 级失败 ⇒ 主指标
 * 之外另设确定性辅助检查。Mipham 的台账里没有候选源码本身，本层只用**已有测量证据**
 * 做六项确定性辅检：
 *   - `broken-tasks`：有 `brokenTasks` 用其长度；否则从 `taskEvidence` 回退
 *     （basePass > 0 且 postPass === 0 视为弄坏题）——任一 > 0 即失败；
 *   - `judge-errors` / `judge-timeouts`：`postComposition` 的 judgeErrors /
 *     judgeTimeouts > 0；
 *   - `null-model`：`nullModelGate === 'failed'`（空程序也能过）；
 *   - `token-inflation`：两臂 token 总和齐全且基线 > 0，post > base × (1 + 20%)；
 *   - `duration-inflation`：两臂耗时总和齐全且基线 > 0，post > base × (1 + 50%)。
 * 未测得的检查跳过（不补 0）。「指标–质量背离」= verdict = improved 且至少一项辅检失败。
 * 阈值（20% / 50%）是本仓启发式，不是论文数值；辅检是台账证据读数，不是对候选源码的
 * 语法 / 依赖检查。只读，不改判定、不进闸门。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'

export const AUX_TOKEN_INFLATION_TOLERANCE = 0.2
export const AUX_DURATION_INFLATION_TOLERANCE = 0.5

export const AUX_CHECK_IDS = [
  'broken-tasks',
  'judge-errors',
  'judge-timeouts',
  'null-model',
  'token-inflation',
  'duration-inflation',
] as const
export type AuxCheckId = (typeof AUX_CHECK_IDS)[number]

export interface AuxCheckRecordRow {
  recordId: string
  skillName?: string
  verdict: ImprovementVerdict
  deltaMean: number
  failedChecks: AuxCheckId[]
  metricDivergence: boolean
}

export interface AuxChecksReport {
  measured: boolean
  records: number
  /** 实际评估过的检查次数（含通过，不含未测得而跳过的）。 */
  evaluatedChecks: number
  failuresByCheck: Record<AuxCheckId, number>
  divergences: number
  rows: AuxCheckRecordRow[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function finiteSum(xs: unknown): number | null {
  if (!Array.isArray(xs) || xs.length === 0) return null
  let sum = 0
  let n = 0
  for (const x of xs) {
    if (typeof x === 'number' && Number.isFinite(x)) {
      sum += x
      n++
    }
  }
  return n > 0 ? sum : null
}

export function computeAuxChecks(records: ImprovementRecord[]): AuxChecksReport {
  const deduped = dedupeLatestById(records)
  const failuresByCheck = Object.fromEntries(AUX_CHECK_IDS.map((id) => [id, 0])) as Record<
    AuxCheckId,
    number
  >
  if (deduped.length === 0) {
    return {
      measured: false,
      records: 0,
      evaluatedChecks: 0,
      failuresByCheck,
      divergences: 0,
      rows: [],
      reason: '暂无测量记录（未测得 ≠ 0）',
    }
  }

  let evaluatedChecks = 0
  const rows: AuxCheckRecordRow[] = []

  for (const r of deduped) {
    const failed: AuxCheckId[] = []
    const check = (id: AuxCheckId, fail: boolean): void => {
      evaluatedChecks++
      if (fail) {
        failuresByCheck[id]++
        failed.push(id)
      }
    }

    if (Array.isArray(r.brokenTasks)) {
      check('broken-tasks', r.brokenTasks.length > 0)
    } else if (Array.isArray(r.taskEvidence) && r.taskEvidence.length > 0) {
      const broken = r.taskEvidence.some((e) => e.basePass > 0 && e.postPass === 0)
      check('broken-tasks', broken)
    }

    if (r.postComposition) {
      check('judge-errors', (r.postComposition.judgeErrors ?? 0) > 0)
      check('judge-timeouts', (r.postComposition.judgeTimeouts ?? 0) > 0)
    }

    if (r.nullModelGate === 'passed' || r.nullModelGate === 'failed') {
      check('null-model', r.nullModelGate === 'failed')
    }

    const baseTokens = finiteSum(r.baselineTokens)
    const postTokens = finiteSum(r.postTokens)
    if (baseTokens !== null && postTokens !== null && baseTokens > 0) {
      check('token-inflation', postTokens > baseTokens * (1 + AUX_TOKEN_INFLATION_TOLERANCE))
    }

    const baseDur = finiteSum(r.baselineDurations)
    const postDur = finiteSum(r.postDurations)
    if (baseDur !== null && postDur !== null && baseDur > 0) {
      check('duration-inflation', postDur > baseDur * (1 + AUX_DURATION_INFLATION_TOLERANCE))
    }

    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      verdict: r.verdict,
      deltaMean: r.deltaMean,
      failedChecks: failed,
      metricDivergence: r.verdict === 'improved' && failed.length > 0,
    })
  }

  const divergences = rows.filter((row) => row.metricDivergence).length
  return {
    measured: true,
    records: deduped.length,
    evaluatedChecks,
    failuresByCheck,
    divergences,
    rows,
  }
}

export function renderAuxChecksReport(report: AuxChecksReport): string {
  const lines: string[] = ['', '### 补充质量检验（RSI4S-Bench 辅检类比，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 主指标（deltaMean / verdict）之外另设确定性辅检——broken-tasks（brokenTasks 或 taskEvidence 回退）、judge-errors / judge-timeouts（postComposition）、null-model（nullModelGate=failed）、token-inflation（post tokens > base×(1+20%)）、duration-inflation（post 耗时 > base×(1+50%)）；「指标–质量背离」= improved 且任一辅检失败。阈值是启发式；辅检基于台账已有证据，不是对候选源码的语法/依赖检查；未测得的检查跳过、不补 0；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  const failedText = AUX_CHECK_IDS.filter((id) => report.failuresByCheck[id] > 0)
    .map((id) => `${id} ×${report.failuresByCheck[id]}`)
    .join(' · ')
  lines.push(
    `- 记录 ${report.records} 条 · 辅检评估 ${report.evaluatedChecks} 次 · 失败${failedText ? `: ${failedText}` : ' 0 次'} · 指标–质量背离 ${report.divergences} 条`,
  )
  const divergent = report.rows.filter((row) => row.metricDivergence).slice(0, 20)
  for (const row of divergent) {
    lines.push(
      `  - [背离] ${row.recordId}${row.skillName ? `（${row.skillName}）` : ''} verdict=${row.verdict} Δ${row.deltaMean} 失败辅检=${row.failedChecks.join(',')}`,
    )
  }
  if (report.divergences > divergent.length) {
    lines.push(`  - …其余 ${report.divergences - divergent.length} 条省略`)
  }
  return lines.join('\n')
}
