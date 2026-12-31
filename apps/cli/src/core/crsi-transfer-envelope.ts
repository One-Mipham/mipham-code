/**
 * 迁移包络分类：负迁移 / 衰减 / 保留 / 放大（RSI-Compass 论文 arXiv:2612.18769 的
 * 两个负面发现「激进更新触发负迁移」「harness 收益跨环境衰减」的只读落点）——
 * measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文的 Tier 1 读数里：Δself（Base 题上的增益）与 Δnear（Near 配对题上的增益）分开；
 * 增益跨环境衰减时近迁移只留下一点（如 +13.33 → +1.58，保留率约 0.1），激进更新
 * 还会出现 Δself > 0 而 Δnear < 0 的负迁移。Mipham 的对应读法（逐条带逐题
 * `taskEvidence` 的记录，用任务电池 `transferSet`/`pairedTaskId` 的 Base→Near 配对）：
 *   - Δself / Δnear = 配对题两臂通过率差均值（百分点，仅两臂都量到的题）；
 *   - Δself > 0 且 Δnear < 0            ⇒ negative-transfer（负迁移）；
 *   - Δself > 0 且 0 ≤ retention ≤ 0.2  ⇒ attenuated（衰减；retention = Δnear / Δself）；
 *   - Δself > 0 且 0.2 < retention ≤ 1  ⇒ retained（保留）；
 *   - Δself > 0 且 retention > 1        ⇒ amplified（放大）；
 *   - Δself ≤ 0                          ⇒ self-not-improved（不可归一化，单列）；
 *   - 无完整配对题读数                    ⇒ unmeasured（未测得 ≠ 0）。
 * 阈值 0.2 取自 RSI-Compass 报告的衰减量级区间，是只读启发式、不是证明。
 */
import type { ImprovementRecord } from './improvement-track'
import type { PerformanceTask } from './task-performance'
import { collectBaseNearPairs } from './crsi-tier2-protocol'

/** 衰减上限：0 ≤ Δnear/Δself ≤ 0.2（RSI-Compass 衰减读数约 0.1）。 */
export const TRANSFER_ATTENUATION_MAX_RETENTION = 0.2

export type TransferEnvelopeClass =
  'negative-transfer' | 'attenuated' | 'retained' | 'amplified' | 'self-not-improved' | 'unmeasured'

export interface TransferEnvelopeReading {
  recordId: string
  skillName: string
  deltaSelf: number | null
  deltaNear: number | null
  retention: number | null
  classification: TransferEnvelopeClass
  /** 进入读数的完整 Base→Near 配对数。 */
  pairs: number
}

export interface TransferEnvelopeSkillSummary {
  skillName: string
  readings: number
  negativeTransfer: number
  attenuated: number
  retained: number
  amplified: number
  selfNotImproved: number
  unmeasured: number
}

export interface TransferEnvelopeReport {
  measured: boolean
  /** 任务电池里的 Base→Near 配对数。 */
  taskPairs: number
  readings: TransferEnvelopeReading[]
  counts: Record<TransferEnvelopeClass, number>
  bySkill: TransferEnvelopeSkillSummary[]
  reason?: string
}

function emptyCounts(): Record<TransferEnvelopeClass, number> {
  return {
    'negative-transfer': 0,
    attenuated: 0,
    retained: 0,
    amplified: 0,
    'self-not-improved': 0,
    unmeasured: 0,
  }
}

function classify(
  deltaSelf: number | null,
  deltaNear: number | null,
): { classification: TransferEnvelopeClass; retention: number | null } {
  if (deltaSelf === null || deltaNear === null)
    return { classification: 'unmeasured', retention: null }
  if (!(deltaSelf > 0)) return { classification: 'self-not-improved', retention: null }
  const retention = deltaNear / deltaSelf
  if (deltaNear < 0) return { classification: 'negative-transfer', retention }
  if (retention > 1) return { classification: 'amplified', retention }
  if (retention <= TRANSFER_ATTENUATION_MAX_RETENTION)
    return { classification: 'attenuated', retention }
  return { classification: 'retained', retention }
}

export function computeTransferEnvelope(
  records: ImprovementRecord[],
  tasks: PerformanceTask[],
): TransferEnvelopeReport {
  const pairing = collectBaseNearPairs(tasks)
  const counts = emptyCounts()
  if (pairing.pairs.length === 0) {
    return {
      measured: false,
      taskPairs: 0,
      readings: [],
      counts,
      bySkill: [],
      reason: '任务电池未标注 transferSet / pairedTaskId 配对，迁移包络未测得',
    }
  }

  const readings: TransferEnvelopeReading[] = []
  for (const r of records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const byId = new Map(r.taskEvidence.map((e) => [e.id, e]))
    const selfDeltas: number[] = []
    const nearDeltas: number[] = []
    for (const pair of pairing.pairs) {
      const baseEv = byId.get(pair.baseId)
      const nearEv = byId.get(pair.nearId)
      if (!baseEv || !nearEv) continue
      const ok = (e: typeof baseEv): boolean =>
        Number.isFinite(e.baseSeen) &&
        Number.isFinite(e.postSeen) &&
        e.baseSeen > 0 &&
        e.postSeen > 0 &&
        Number.isFinite(e.basePass) &&
        Number.isFinite(e.postPass)
      if (!ok(baseEv) || !ok(nearEv)) continue
      const dSelf = (baseEv.postPass / baseEv.postSeen - baseEv.basePass / baseEv.baseSeen) * 100
      const dNear = (nearEv.postPass / nearEv.postSeen - nearEv.basePass / nearEv.baseSeen) * 100
      if (!Number.isFinite(dSelf) || !Number.isFinite(dNear)) continue
      selfDeltas.push(dSelf)
      nearDeltas.push(dNear)
    }
    const pairs = selfDeltas.length
    const deltaSelf = pairs > 0 ? selfDeltas.reduce((a, b) => a + b, 0) / pairs : null
    const deltaNear = pairs > 0 ? nearDeltas.reduce((a, b) => a + b, 0) / pairs : null
    const { classification, retention } = classify(deltaSelf, deltaNear)
    counts[classification]++
    readings.push({
      recordId: r.id,
      skillName: (r.skillName ?? '').trim() || '（未标 skill）',
      deltaSelf,
      deltaNear,
      retention,
      classification,
      pairs,
    })
  }

  const skillMap = new Map<string, TransferEnvelopeSkillSummary>()
  for (const rd of readings) {
    let s = skillMap.get(rd.skillName)
    if (!s) {
      s = {
        skillName: rd.skillName,
        readings: 0,
        negativeTransfer: 0,
        attenuated: 0,
        retained: 0,
        amplified: 0,
        selfNotImproved: 0,
        unmeasured: 0,
      }
      skillMap.set(rd.skillName, s)
    }
    s.readings++
    if (rd.classification === 'negative-transfer') s.negativeTransfer++
    else if (rd.classification === 'attenuated') s.attenuated++
    else if (rd.classification === 'retained') s.retained++
    else if (rd.classification === 'amplified') s.amplified++
    else if (rd.classification === 'self-not-improved') s.selfNotImproved++
    else s.unmeasured++
  }
  const bySkill = [...skillMap.values()].sort((a, b) => a.skillName.localeCompare(b.skillName))
  const measured = readings.length > 0
  return {
    measured,
    taskPairs: pairing.pairs.length,
    readings,
    counts,
    bySkill,
    ...(measured ? {} : { reason: '暂无带 Base→Near 配对题逐题读数的记录（未测得 ≠ 0）' }),
  }
}

function signedPp(x: number | null): string {
  return x === null ? '未测得' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
}

const CLASS_LABEL: Record<TransferEnvelopeClass, string> = {
  'negative-transfer': '负迁移',
  attenuated: '衰减',
  retained: '保留',
  amplified: '放大',
  'self-not-improved': 'Δself≤0 不可归一化',
  unmeasured: '未测得',
}

export function renderTransferEnvelopeReport(report: TransferEnvelopeReport): string {
  const lines: string[] = [
    '',
    '### 迁移包络分类：负迁移 / 衰减 / 保留 / 放大（RSI-Compass，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    `说明: 逐记录用任务电池 Base→Near 配对题的逐题两臂读数算 Δself 与 Δnear（百分点）；Δself>0 时 retention = Δnear/Δself。Δnear<0 ⇒ 负迁移；0 ≤ retention ≤ ${TRANSFER_ATTENUATION_MAX_RETENTION} ⇒ 衰减；>${TRANSFER_ATTENUATION_MAX_RETENTION} 且 ≤1 ⇒ 保留；>1 ⇒ 放大。阈值取自 RSI-Compass 报告量级，是只读启发式、不是证明；不改判定、不进闸门。`,
  )
  lines.push(`- 任务电池 Base→Near 配对: ${report.taskPairs} 对`)
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无带配对题读数的记录'}`)
    return lines.join('\n')
  }
  const c = report.counts
  lines.push(
    `- 总体（${report.readings.length} 条记录）: 负迁移 ${c['negative-transfer']} · 衰减 ${c.attenuated} · 保留 ${c.retained} · 放大 ${c.amplified} · Δself≤0（不可归一化） ${c['self-not-improved']} · 未测得 ${c.unmeasured}`,
  )
  for (const s of report.bySkill) {
    lines.push(
      `- ${s.skillName}（${s.readings} 条）: 负迁移 ${s.negativeTransfer} · 衰减 ${s.attenuated} · 保留 ${s.retained} · 放大 ${s.amplified} · Δself≤0 ${s.selfNotImproved} · 未测得 ${s.unmeasured}`,
    )
  }
  let shown = 0
  for (const rd of [...report.readings].reverse()) {
    if (shown >= 10) break
    lines.push(
      `  - ${rd.recordId} [${rd.skillName}]: Δself ${signedPp(rd.deltaSelf)} · Δnear ${signedPp(rd.deltaNear)} · retention ${rd.retention === null ? '未测得' : rd.retention.toFixed(2)} ⇒ ${CLASS_LABEL[rd.classification]}（${rd.pairs} 对）`,
    )
    shown++
  }
  if (report.readings.length > shown) {
    lines.push(`  - … 另有 ${report.readings.length - shown} 条未列出`)
  }
  return lines.join('\n')
}
