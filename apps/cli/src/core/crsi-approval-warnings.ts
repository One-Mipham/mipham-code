/**
 * 批准前的只读多维护栏警告（P1-1）。
 *
 * 把三份只读诊断里「整体指标看起来好、但单维/质量证据亮红灯」的读数汇总到批准现场：
 *   - `crsi-selection-guard`：status = masked（verdict improved 但通过率/耗时/token/
 *     严重失败至少一维越界）；
 *   - `crsi-aux-checks`：指标–质量背离（verdict improved 但至少一项辅检失败）；
 *   - `crsi-onus-pairs`：脆弱正增益（deltaMean > 0 但差异对 d < 6，精确检验到不了 0.05）。
 *
 * 本模块只产生警告文本；是否拦下由批准命令决定（默认要求 `--force <理由>` 越权并落账）。
 * 缺席 / 旧记录没有足够字段 ⇒ 不产生警告（未测得 ≠ 通过，也 ≠ 越界）。
 */
import type { ImprovementRecord } from './improvement-track'
import { computeSelectionGuard } from './crsi-selection-guard'
import { computeAuxChecks } from './crsi-aux-checks'
import { computeExactPairsRecords, ONUS_MIN_DISCORDANT_PAIRS } from './crsi-onus-pairs'

export interface ApprovalAdvisoryWarning {
  kind: 'selection-masked' | 'aux-divergence' | 'onus-fragile'
  message: string
}

function signed(n: number, digits = 1): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}`
}

/** 对单条测量记录计算批准前警告；无记录/不可测维度 ⇒ 空数组。 */
export function approvalAdvisoryWarnings(
  record: ImprovementRecord | undefined,
): ApprovalAdvisoryWarning[] {
  if (!record) return []
  const warnings: ApprovalAdvisoryWarning[] = []

  const guard = computeSelectionGuard([record])
  const masked = guard.maskedRecords.find((row) => row.recordId === record.id)
  if (masked) {
    const beyond = masked.readings
      .filter((r) => r.beyondEpsilon)
      .map((r) => {
        if (r.unit === 'count') return `${r.dimension} ${r.delta} 题`
        return `${r.dimension} ${signed(r.delta)}${r.unit === 'pp' ? 'pp' : '%'}`
      })
      .join(' · ')
    warnings.push({
      kind: 'selection-masked',
      message: `多维选择护栏越界（verdict=improved 但单维下滑）: ${beyond}`,
    })
  }

  const aux = computeAuxChecks([record])
  const auxRow = aux.rows.find((row) => row.recordId === record.id)
  if (auxRow?.metricDivergence) {
    warnings.push({
      kind: 'aux-divergence',
      message: `辅检指标–质量背离: ${auxRow.failedChecks.join(', ')}`,
    })
  }

  const pairsRow = computeExactPairsRecords([record]).find((row) => row.recordId === record.id)
  if (pairsRow?.fragilePositive) {
    warnings.push({
      kind: 'onus-fragile',
      message: `精确检验证据不足（脆弱正增益）: 差异对 d=${pairsRow.discordantPairs} < ${ONUS_MIN_DISCORDANT_PAIRS}`,
    })
  }

  return warnings
}

export function formatApprovalWarnings(warnings: ApprovalAdvisoryWarning[]): string {
  if (warnings.length === 0) return ''
  return warnings.map((w) => `  - ⚠️ ${w.message}`).join('\n')
}

/** 一步到位：从记录列表里按 id 取待批准记录并算警告（缺 id / 记录缺失 ⇒ []）。 */
export function approvalAdvisoryWarningsForId(
  records: ImprovementRecord[],
  id: string | undefined,
): ApprovalAdvisoryWarning[] {
  if (!id) return []
  return approvalAdvisoryWarnings(records.find((r) => r.id === id))
}
