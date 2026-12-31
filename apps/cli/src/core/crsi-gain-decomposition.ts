/**
 * 增益分解：放大 vs 导入（MetaRSI-v1 论文 arXiv:2609.06396v2 的 Law 5
 * 「放大器不是来源」的只读落点）—— measure-only，不进任何 verdict / 闸门 / 试用期。
 *
 * 论文的主张：自改进循环通常只是在**放大**已有能力，而不是**创造**新能力；若某题的
 * 基线从未通过（`basePass === 0`），候选在这些题上的通过就不能来自对既有成功行为的
 * 放大（只能是对新行为的「导入」，其可迁移性需另行怀疑）。Mipham 的对应读法：
 *   - 逐条带 `taskEvidence` 的记录，逐题算两臂通过率差 Δpp = (postPass/postSeen −
 *     basePass/baseSeen) × 100；
 *   - **放大（amplification）** = 基线已过题（`basePass > 0`）；
 *   - **导入（import）** = 基线从未过题（`basePass === 0`）；
 *   - 任一臂 `seen <= 0` 或非有限值 ⇒ 该题未测得（不补 0）；
 *   - importShare = 导入分桶 Δ 合计 ÷ 全题 Δ 合计（合计 ≤ 0 时不可定义 ⇒ null）。
 *
 * 只读读数、不是因果证明；缺失一律未测得（null），不补 0。
 */
import type { ImprovementRecord } from './improvement-track'

export interface GainBucket {
  tasks: number
  /** 该桶逐题 Δpp 之和（百分点）。 */
  deltaSumPp: number
  /** 该桶逐题 Δpp 均值；无题 = null。 */
  meanDeltaPp: number | null
  /** 该桶 Δpp > 0 的题数（严格改善）。 */
  improvedTasks: number
}

export interface GainDecompositionReading {
  recordId: string
  skillName: string
  amplification: GainBucket
  import: GainBucket
  /** 两臂任一侧 seen <= 0 或非有限值、未进入任何桶的题数（未测得 ≠ 0）。 */
  unmeasuredTasks: number
  /** 可测题 Δpp 合计（放大 + 导入；无题 = null）。 */
  totalDeltaSumPp: number | null
  /** 导入占可测 Δ 合计的比例；合计 ≤ 0 或不可定义 = null。 */
  importShare: number | null
}

export interface GainDecompositionTotals {
  records: number
  amplification: GainBucket
  import: GainBucket
  unmeasuredTasks: number
  totalDeltaSumPp: number | null
  importShare: number | null
}

export interface GainDecompositionSkillSummary {
  skillName: string
  records: number
  amplification: GainBucket
  import: GainBucket
  unmeasuredTasks: number
  totalDeltaSumPp: number | null
  importShare: number | null
}

export interface GainDecompositionReport {
  measured: boolean
  readings: GainDecompositionReading[]
  bySkill: GainDecompositionSkillSummary[]
  totals: GainDecompositionTotals
  /** 带 taskEvidence 但没有可测题的记录数；无任何 taskEvidence 的记录数单列。 */
  recordsWithoutTaskEvidence: number
  recordsWithOnlyUnmeasuredTasks: number
  reason?: string
}

function emptyBucket(): GainBucket {
  return { tasks: 0, deltaSumPp: 0, meanDeltaPp: null, improvedTasks: 0 }
}

function finalizeBucket(b: GainBucket): GainBucket {
  return { ...b, meanDeltaPp: b.tasks > 0 ? b.deltaSumPp / b.tasks : null }
}

function share(importSum: number, total: number | null): number | null {
  if (total === null || !(total > 0)) return null
  return importSum / total
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

export function computeGainDecomposition(records: ImprovementRecord[]): GainDecompositionReport {
  const readings: GainDecompositionReading[] = []
  let recordsWithoutTaskEvidence = 0
  let recordsWithOnlyUnmeasuredTasks = 0

  for (const r of dedupeLatestById(records)) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) {
      recordsWithoutTaskEvidence++
      continue
    }
    const amp = emptyBucket()
    const imp = emptyBucket()
    let unmeasured = 0
    let measuredTasks = 0
    for (const e of r.taskEvidence) {
      const valid =
        e &&
        Number.isFinite(e.baseSeen) &&
        Number.isFinite(e.postSeen) &&
        e.baseSeen > 0 &&
        e.postSeen > 0 &&
        Number.isFinite(e.basePass) &&
        Number.isFinite(e.postPass)
      const baseRate = valid ? e.basePass / e.baseSeen : null
      const postRate = valid ? e.postPass / e.postSeen : null
      const deltaPp = baseRate !== null && postRate !== null ? (postRate - baseRate) * 100 : null
      if (deltaPp === null || !Number.isFinite(deltaPp)) {
        unmeasured++
        continue
      }
      measuredTasks++
      const bucket = e.basePass > 0 ? amp : imp
      bucket.tasks++
      bucket.deltaSumPp += deltaPp
      if (deltaPp > 0) bucket.improvedTasks++
    }
    if (measuredTasks === 0) {
      recordsWithOnlyUnmeasuredTasks++
      continue
    }
    const amplification = finalizeBucket(amp)
    const imported = finalizeBucket(imp)
    const totalDeltaSumPp = amplification.deltaSumPp + imported.deltaSumPp
    readings.push({
      recordId: r.id,
      skillName: (r.skillName ?? '').trim() || '（未标 skill）',
      amplification,
      import: imported,
      unmeasuredTasks: unmeasured,
      totalDeltaSumPp,
      importShare: share(imported.deltaSumPp, totalDeltaSumPp),
    })
  }

  const skillAcc = new Map<
    string,
    {
      records: number
      amp: GainBucket
      imp: GainBucket
      unmeasured: number
    }
  >()
  for (const rd of readings) {
    let a = skillAcc.get(rd.skillName)
    if (!a) {
      a = { records: 0, amp: emptyBucket(), imp: emptyBucket(), unmeasured: 0 }
      skillAcc.set(rd.skillName, a)
    }
    a.records++
    a.unmeasured += rd.unmeasuredTasks
    a.amp.tasks += rd.amplification.tasks
    a.amp.deltaSumPp += rd.amplification.deltaSumPp
    a.amp.improvedTasks += rd.amplification.improvedTasks
    a.imp.tasks += rd.import.tasks
    a.imp.deltaSumPp += rd.import.deltaSumPp
    a.imp.improvedTasks += rd.import.improvedTasks
  }

  const bySkill: GainDecompositionSkillSummary[] = [...skillAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([skillName, a]) => {
      const amplification = finalizeBucket(a.amp)
      const imported = finalizeBucket(a.imp)
      const total = amplification.deltaSumPp + imported.deltaSumPp
      return {
        skillName,
        records: a.records,
        amplification,
        import: imported,
        unmeasuredTasks: a.unmeasured,
        totalDeltaSumPp: total,
        importShare: share(imported.deltaSumPp, total),
      }
    })

  const totalsAmp = emptyBucket()
  const totalsImp = emptyBucket()
  let unmeasuredTasks = 0
  for (const rd of readings) {
    unmeasuredTasks += rd.unmeasuredTasks
    totalsAmp.tasks += rd.amplification.tasks
    totalsAmp.deltaSumPp += rd.amplification.deltaSumPp
    totalsAmp.improvedTasks += rd.amplification.improvedTasks
    totalsImp.tasks += rd.import.tasks
    totalsImp.deltaSumPp += rd.import.deltaSumPp
    totalsImp.improvedTasks += rd.import.improvedTasks
  }
  const amplification = finalizeBucket(totalsAmp)
  const imported = finalizeBucket(totalsImp)
  const totalDeltaSumPp =
    readings.length > 0 ? amplification.deltaSumPp + imported.deltaSumPp : null
  const measured = readings.length > 0
  const totals: GainDecompositionTotals = {
    records: readings.length,
    amplification,
    import: imported,
    unmeasuredTasks,
    totalDeltaSumPp,
    importShare: share(imported.deltaSumPp, totalDeltaSumPp),
  }

  return {
    measured,
    readings,
    bySkill,
    totals,
    recordsWithoutTaskEvidence,
    recordsWithOnlyUnmeasuredTasks,
    ...(measured ? {} : { reason: '暂无带两臂逐题读数（taskEvidence）的测量记录（未测得 ≠ 0）' }),
  }
}

function signedPp(x: number): string {
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${(x * 100).toFixed(1)}%`
}

function bucketText(label: string, b: GainBucket): string {
  return (
    `${label}: ${b.tasks} 题 · Δ合计 ${signedPp(b.deltaSumPp)}pp` +
    `（均值 ${b.meanDeltaPp === null ? '未测得' : signedPp(b.meanDeltaPp)}pp · 改善 ${b.improvedTasks} 题）`
  )
}

export function renderGainDecompositionReport(report: GainDecompositionReport): string {
  const lines: string[] = [
    '',
    '### 增益分解：放大 vs 导入（MetaRSI Law 5，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    '说明: 放大 = 基线已过题（basePass > 0）上的 Δpp；导入 = 基线从未过题（basePass = 0）上的 Δpp（循环不能创造能力，只能放大或导入，导入份额高时迁移需另行怀疑）。逐题 Δpp = (postPass/postSeen − basePass/baseSeen) × 100；缺读数 = 未测得（不补 0）。只读读数、不是因果证明。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无带 taskEvidence 的有效测量记录'}`)
    if (report.recordsWithoutTaskEvidence > 0) {
      lines.push(`- 无 taskEvidence 的记录: ${report.recordsWithoutTaskEvidence} 条`)
    }
    if (report.recordsWithOnlyUnmeasuredTasks > 0) {
      lines.push(`- 有 taskEvidence 但无可测题的记录: ${report.recordsWithOnlyUnmeasuredTasks} 条`)
    }
    return lines.join('\n')
  }

  const t = report.totals
  lines.push(
    `- 总体（${t.records} 条记录）: ${bucketText('放大', t.amplification)}；${bucketText('导入', t.import)}`,
  )
  lines.push(
    `- 导入份额: ${pct(t.importShare)}（导入 Δ 合计 ÷ 全题 Δ 合计；合计 ≤ 0 或不可定义 = 未测得）· 未测得题 ${t.unmeasuredTasks} 道`,
  )
  for (const s of report.bySkill) {
    lines.push(
      `- ${s.skillName}（${s.records} 条）: ${bucketText('放大', s.amplification)}；${bucketText('导入', s.import)} · 导入份额 ${pct(s.importShare)}`,
    )
  }
  if (report.recordsWithoutTaskEvidence > 0) {
    lines.push(`- 无 taskEvidence 的记录: ${report.recordsWithoutTaskEvidence} 条（未测得）`)
  }
  if (report.recordsWithOnlyUnmeasuredTasks > 0) {
    lines.push(
      `- 有 taskEvidence 但无可测题的记录: ${report.recordsWithOnlyUnmeasuredTasks} 条（未测得）`,
    )
  }
  lines.push('- 纪律：只读读数，不改 verdict / 闸门 / 试用期；放大与导入只是分桶，不是因果归因。')
  return lines.join('\n')
}
