/**
 * 范围符号反转登记（RedRSI-Serve 硬件作用域经验记忆的只读类比）—— measure-only，
 * 永不进任何 verdict / 闸门 / 试用期，不写任何台账。
 *
 * 论文/仓库出处：RedRSI-Serve（arXiv:2612.18163 Appendix D）—— 同一算子在
 * 不同硬件 roofline 上会反转性能符号，所以经验必须严格按作用域隔离并记录
 * sign-reversal 观察。Mipham 的作用域轴 = 任务类别（test-driven / bug-fix /
 * judgment，来自任务电池）。
 *
 * 对每条带 taskEvidence 的记录，按类别求两臂通过率差（百分点；沿用
 * `categoryTransfer` 口径：只计两臂都量到的题与电池认得的 id，缺席不补 0）：
 *   - 某类别均值 > 0 且另一类别均值 < 0 ⇒ 记一次范围符号反转（两符号都要严格
 *     成立；恰为 0 不算符号）；
 *   - 汇总反转记录数、逐条列出（至多 10 条，按时间倒序）与每类 delta / 题数；
 *   - 只有单一类别可计 ⇒ 无法比较符号，单列未测得；无 taskEvidence ⇒ 不计。
 */
import {
  categoryTransfer,
  type ImprovementRecord,
  type ImprovementVerdict,
} from './improvement-track'
import type { PerformanceTaskCategory } from './task-performance'

export const SCOPE_REVERSAL_MAX_LISTED = 10

export interface ScopeCategoryDelta {
  category: PerformanceTaskCategory
  /** 两臂通过率差均值（百分点）。 */
  delta: number
  /** 可计配对题数。 */
  tasks: number
}

export interface ScopeReversalEntry {
  recordId: string
  skillName: string
  timestamp: string
  verdict: ImprovementVerdict
  categories: ScopeCategoryDelta[]
  /** 均值严格为正的类别。 */
  positiveCategories: PerformanceTaskCategory[]
  /** 均值严格为负的类别。 */
  negativeCategories: PerformanceTaskCategory[]
}

export interface ScopeReversalSummary {
  /** 带非空 taskEvidence 的记录数。 */
  recordsWithEvidence: number
  /** 至少有一个类别可计的记录数。 */
  measurableRecords: number
  /** 可计 ≥2 个类别且符号相反的记录数。 */
  reversalRecords: number
  reversals: ScopeReversalEntry[]
  /** 只有单一类别可计（无法比较符号）的记录数：未测得反转。 */
  singleCategoryRecords: number
}

export function detectScopeReversals(
  records: ImprovementRecord[],
  tasks: Array<{ id: string; category: PerformanceTaskCategory }>,
): ScopeReversalSummary {
  let recordsWithEvidence = 0
  let measurableRecords = 0
  let singleCategoryRecords = 0
  const reversals: ScopeReversalEntry[] = []

  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    recordsWithEvidence++
    const rows = categoryTransfer(r.taskEvidence, tasks)
    if (rows.length === 0) continue
    measurableRecords++
    if (rows.length === 1) {
      singleCategoryRecords++
      continue
    }
    const positive = rows.filter((x) => x.delta > 0)
    const negative = rows.filter((x) => x.delta < 0)
    if (positive.length === 0 || negative.length === 0) continue
    reversals.push({
      recordId: r.id,
      skillName: r.skillName,
      timestamp: r.timestamp,
      verdict: r.verdict,
      categories: rows.map((x) => ({ category: x.category, delta: x.delta, tasks: x.tasks })),
      positiveCategories: positive.map((x) => x.category),
      negativeCategories: negative.map((x) => x.category),
    })
  }

  reversals.sort(
    (a, b) => b.timestamp.localeCompare(a.timestamp) || b.recordId.localeCompare(a.recordId),
  )
  return {
    recordsWithEvidence,
    measurableRecords,
    reversalRecords: reversals.length,
    reversals,
    singleCategoryRecords,
  }
}

export function renderScopeReversalReport(summary: ScopeReversalSummary): string {
  const lines: string[] = [
    '### 范围符号反转登记（RedRSI-Serve 作用域经验记忆，只读 · 未判定 · 不进闸门）',
  ]
  if (summary.recordsWithEvidence === 0) {
    lines.push('- 暂无范围符号反转读数（没有带 taskEvidence 的记录 —— 未测得 ≠ 无反转）。')
  } else {
    lines.push(
      `- 范围符号反转: ${summary.reversalRecords} / ${summary.measurableRecords} 条可计记录` +
        `（带 taskEvidence ${summary.recordsWithEvidence} 条 · 单类别可计 ${summary.singleCategoryRecords} 条无法比较符号 · 无可计类别 ${summary.recordsWithEvidence - summary.measurableRecords} 条记未测得）`,
    )
    for (const e of summary.reversals.slice(0, SCOPE_REVERSAL_MAX_LISTED)) {
      const parts = e.categories.map(
        (c) => `${c.category} ${c.delta >= 0 ? '+' : ''}${c.delta.toFixed(1)}（${c.tasks} 题）`,
      )
      lines.push(
        `  - ${e.timestamp.slice(0, 16).replace('T', ' ')} · skill「${e.skillName}」· ${e.recordId} · ${e.verdict} — ${parts.join(' · ')}`,
      )
    }
    if (summary.reversalRecords > SCOPE_REVERSAL_MAX_LISTED) {
      lines.push(`  … 另有 ${summary.reversalRecords - SCOPE_REVERSAL_MAX_LISTED} 条反转记录未列出`)
    }
  }
  lines.push(
    '只读提示：符号反转说明收益依赖范围 —— 可考虑收窄 rubric 的 applicableContext / 教训作用域，而不要当作全局规则；' +
      '只读、未判定、不进任何闸门 / 判定 / 试用期；缺席一律未测得、不补 0。',
  )
  return lines.join('\n')
}
