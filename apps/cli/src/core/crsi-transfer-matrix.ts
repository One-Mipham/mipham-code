/**
 * RSIBench（arXiv 2612.41450）跨域迁移矩阵（只读 · 未判定）。
 *
 * RSIBench 把 harness 在一个源域演化后放到所有目标域评测，用源域 × 目标域
 * 矩阵看增益是否只落在单一域。Mipham 的对应读法：
 *   - 源域 = 改进记录所属 skill（`skillName`）；
 *   - 目标域 = 任务类别（`taskEvidence` 经任务电池映射 `test-driven / bug-fix / judgment`）；
 *   - 单元格 = 该源 skill 的所有记录在该类别题上的两臂通过率差均值（百分点）。
 * 仅计两臂都量到的题；缺格 / 缺 taskEvidence = 未测得（不补 0）。
 * 只读、不进任何 verdict / 闸门 / 试用期。
 */
import type { ImprovementRecord } from './improvement-track'
import type { PerformanceTaskCategory } from './task-performance'

export const TRANSFER_MATRIX_CATEGORIES: readonly PerformanceTaskCategory[] = [
  'test-driven',
  'bug-fix',
  'judgment',
]

export interface TransferMatrixCell {
  /** 两臂逐题通过率差的均值（百分点）；无可计样本 = null（未测得 ≠ 0）。 */
  deltaMean: number | null
  /** 可计的记录×题样本数。 */
  observations: number
  /** 贡献过可计样本的 distinct 记录数。 */
  records: number
}

export interface TransferMatrixRow {
  sourceSkill: string
  cells: Record<PerformanceTaskCategory, TransferMatrixCell>
  /** 非空目标域单元格的等权均值；无已测格 = null。 */
  rowMean: number | null
  coveredCategories: number
}

export interface TransferMatrixReport {
  rows: TransferMatrixRow[]
  /** 所有非空单元格的等权均值；无已测格 = null。 */
  overallMean: number | null
  measuredCells: number
}

export function computeTransferMatrix(
  records: ImprovementRecord[],
  tasks: Array<{ id: string; category: PerformanceTaskCategory }>,
): TransferMatrixReport {
  const categoryById = new Map(tasks.map((t) => [t.id, t.category]))
  interface Acc {
    sum: number
    observations: number
    recordIds: Set<string>
  }
  const acc = new Map<string, Acc>()
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const skill = (r.skillName ?? '').trim() || '（未标 skill）'
    for (const e of r.taskEvidence) {
      if (!e || !(e.baseSeen > 0) || !(e.postSeen > 0)) continue
      const category = categoryById.get(e.id)
      if (!category) continue
      const delta = (e.postPass / e.postSeen - e.basePass / e.baseSeen) * 100
      if (!Number.isFinite(delta)) continue
      const key = `${skill}\u0000${category}`
      let a = acc.get(key)
      if (!a) {
        a = { sum: 0, observations: 0, recordIds: new Set() }
        acc.set(key, a)
      }
      a.sum += delta
      a.observations += 1
      a.recordIds.add(r.id)
    }
  }
  const skills = [...new Set([...acc.keys()].map((k) => k.split('\u0000')[0]!))].sort((a, b) =>
    a.localeCompare(b),
  )
  const rows: TransferMatrixRow[] = skills.map((sourceSkill) => {
    const cells = {} as Record<PerformanceTaskCategory, TransferMatrixCell>
    for (const category of TRANSFER_MATRIX_CATEGORIES) {
      const a = acc.get(`${sourceSkill}\u0000${category}`)
      cells[category] = {
        deltaMean: a && a.observations > 0 ? a.sum / a.observations : null,
        observations: a?.observations ?? 0,
        records: a?.recordIds.size ?? 0,
      }
    }
    const measured = TRANSFER_MATRIX_CATEGORIES.map((c) => cells[c].deltaMean).filter(
      (d): d is number => d !== null,
    )
    return {
      sourceSkill,
      cells,
      rowMean: measured.length > 0 ? measured.reduce((x, y) => x + y, 0) / measured.length : null,
      coveredCategories: measured.length,
    }
  })
  const allMeasured = rows.flatMap((r) =>
    TRANSFER_MATRIX_CATEGORIES.map((c) => r.cells[c].deltaMean).filter(
      (d): d is number => d !== null,
    ),
  )
  return {
    rows,
    overallMean:
      allMeasured.length > 0 ? allMeasured.reduce((x, y) => x + y, 0) / allMeasured.length : null,
    measuredCells: allMeasured.length,
  }
}

function signedPp(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
}

export function renderTransferMatrixReport(report: TransferMatrixReport): string {
  const lines: string[] = ['', '### 跨域迁移矩阵（RSIBench，只读 · 未判定）']
  lines.push(
    '说明: 源域 = 改进记录所属 skill；目标域 = 任务类别；单元格 = 两臂逐题通过率差均值（百分点，仅两臂都量到的题）；缺格 = 未测得（不补 0）。行均值/总均值为非空格等权均值。',
  )
  if (report.rows.length === 0) {
    lines.push('- 暂无带 taskEvidence 的可计记录（未测得 ≠ 0）。')
    return lines.join('\n')
  }
  const header = `| 源域 \\ 目标域 | ${TRANSFER_MATRIX_CATEGORIES.join(' | ')} | 行均值 |`
  const sep = `| --- | ${TRANSFER_MATRIX_CATEGORIES.map(() => '---').join(' | ')} | --- |`
  lines.push(header, sep)
  for (const row of report.rows) {
    const cells = TRANSFER_MATRIX_CATEGORIES.map((c) => {
      const cell = row.cells[c]
      return cell.deltaMean === null
        ? '—'
        : `${signedPp(cell.deltaMean)}（n=${cell.observations}，${cell.records} 条）`
    })
    const rowMean =
      row.rowMean === null
        ? '未测得'
        : `${signedPp(row.rowMean)}（覆盖 ${row.coveredCategories}/${TRANSFER_MATRIX_CATEGORIES.length}）`
    lines.push(`| ${row.sourceSkill} | ${cells.join(' | ')} | ${rowMean} |`)
  }
  lines.push(
    report.overallMean === null
      ? '- 跨源域/目标域总均值: 未测得'
      : `- 跨源域/目标域总均值: ${signedPp(report.overallMean)} pp（${report.measuredCells} 个已测单元格，等权）`,
  )
  return lines.join('\n')
}
