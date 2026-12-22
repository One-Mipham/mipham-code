/**
 * 电池准入闸（RSI-Compass §3.2 四道 Pilot Admission Gates 的只读落点）——
 * 永不进任何 verdict / 闸门 / 试用期。
 *
 * 四闸：非饱和（可验证 headroom）/ 信噪比（重复测量）/ 跨层隔离（Base↔Near 不共享
 * 测试项）/ 显式失败语义（构成账自洽）。任一闸非 `pass` ⇒ `admitted=false`
 * （fail-closed：未测得也不准入）。只读诊断，不改任务电池、不改判定。
 */
import type { ImprovementRecord } from './improvement-track'
import type { PerformanceTask } from './task-performance'
import type { ProtocolIntegrityStatus } from './crsi-protocol-integrity'
import { collectBaseNearPairs } from './crsi-tier2-protocol'

export type BatteryAdmissionGateId =
  'non-saturation' | 'signal-to-noise' | 'cross-tier-isolation' | 'failure-semantics'

export interface BatteryAdmissionGate {
  id: BatteryAdmissionGateId
  label: string
  status: ProtocolIntegrityStatus
  summary: string
  detail: string
}

export interface BatteryAdmissionReport {
  admitted: boolean
  overall: ProtocolIntegrityStatus
  gates: BatteryAdmissionGate[]
  counts: Record<ProtocolIntegrityStatus, number>
}

function gate(
  id: BatteryAdmissionGateId,
  label: string,
  status: ProtocolIntegrityStatus,
  summary: string,
  detail: string,
): BatteryAdmissionGate {
  return { id, label, status, summary, detail }
}

export function evaluateBatteryAdmission(input: {
  tasks: PerformanceTask[]
  records: ImprovementRecord[]
  minRepeats?: number
}): BatteryAdmissionReport {
  const minRepeats = input.minRepeats ?? 2
  const gates: BatteryAdmissionGate[] = []

  // 1. Non-saturation with verifiable headroom (from observed baseline task evidence)
  const observations = input.records.flatMap((r) =>
    (r.taskEvidence ?? []).filter((e) => e.baseSeen > 0),
  )
  const saturated = observations.filter((e) => e.basePass >= e.baseSeen)
  if (observations.length === 0) {
    gates.push(
      gate(
        'non-saturation',
        '非饱和（可验证 headroom）',
        'unmeasured',
        '暂无逐题基线读数，无法确认非饱和',
        'taskEvidence 中 baseSeen>0 的题次为 0（未测得 ≠ pass）',
      ),
    )
  } else if (saturated.length > 0) {
    gates.push(
      gate(
        'non-saturation',
        '非饱和（可验证 headroom）',
        'fail',
        `${saturated.length} 个题次基线已饱和`,
        `basePass=baseSeen 的题 id: ${[...new Set(saturated.map((e) => e.id))].join(', ')}`,
      ),
    )
  } else {
    const maxRate = Math.max(...observations.map((e) => e.basePass / e.baseSeen))
    gates.push(
      gate(
        'non-saturation',
        '非饱和（可验证 headroom）',
        'pass',
        `基线未触顶，观测 ${observations.length} 个题次`,
        `最大基线通过率 ${(maxRate * 100).toFixed(1)}%，headroom ${(100 - maxRate * 100).toFixed(1)} 点`,
      ),
    )
  }

  // 2. Signal-to-noise reliability (repeated arm samples)
  const armRecords = input.records.filter(
    (r) => r.baselineScores.length > 0 && r.postScores.length > 0,
  )
  const underRepeated = armRecords.filter(
    (r) => r.baselineScores.length < minRepeats || r.postScores.length < minRepeats,
  )
  if (armRecords.length === 0) {
    gates.push(
      gate(
        'signal-to-noise',
        '信噪比（重复测量）',
        'unmeasured',
        '暂无两臂重复采样记录，无法核对信噪比',
        '无 baselineScores + postScores 非空的记录（未测得 ≠ pass）',
      ),
    )
  } else if (underRepeated.length > 0) {
    gates.push(
      gate(
        'signal-to-noise',
        '信噪比（重复测量）',
        'warn',
        `${underRepeated.length}/${armRecords.length} 条记录重复数不足 ${minRepeats}`,
        '需要在上报均值同时给样本量与离散度',
      ),
    )
  } else {
    gates.push(
      gate(
        'signal-to-noise',
        '信噪比（重复测量）',
        'pass',
        `${armRecords.length} 条测量均达到最少重复数 ${minRepeats}`,
        `最小重复数 = ${Math.min(
          ...armRecords.flatMap((r) => [r.baselineScores.length, r.postScores.length]),
        )}`,
      ),
    )
  }

  // 3. Cross-tier isolation (Base↔Near pair distinctness)
  const pairing = collectBaseNearPairs(input.tasks)
  const tagged = input.tasks.filter((t) => t.transferSet !== undefined).length
  const duplicateIds = input.tasks.length - new Set(input.tasks.map((t) => t.id)).size
  const sharedCode = pairing.pairs.filter((p) => {
    if (p.base.id === p.near.id) return true
    if (p.base.testCode === p.near.testCode) return true
    if (
      p.base.kind === 'select' &&
      p.near.kind === 'select' &&
      p.base.visibleTestCode === p.near.visibleTestCode
    ) {
      return true
    }
    return p.base.prompt === p.near.prompt
  }).length
  if (tagged === 0) {
    gates.push(
      gate(
        'cross-tier-isolation',
        '跨层隔离',
        'unmeasured',
        '任务电池未标注 Base→Near 配对，无法核对跨层隔离',
        '没有 transferSet 标注（未测得 ≠ pass）',
      ),
    )
  } else if (duplicateIds > 0 || sharedCode > 0) {
    gates.push(
      gate(
        'cross-tier-isolation',
        '跨层隔离',
        'fail',
        `跨层隔离违例：重复 id ${duplicateIds} · 共享题面/测试 ${sharedCode}`,
        `配对数 ${pairing.pairs.length} · 未配对 ${pairing.unpaired.length}`,
      ),
    )
  } else if (pairing.unpaired.length > 0) {
    gates.push(
      gate(
        'cross-tier-isolation',
        '跨层隔离',
        'warn',
        `${pairing.unpaired.length} 个标注任务未配对`,
        `合法配对 ${pairing.pairs.length} 个`,
      ),
    )
  } else {
    gates.push(
      gate(
        'cross-tier-isolation',
        '跨层隔离',
        'pass',
        `${pairing.pairs.length} 对 Base→Near 任务 id 与题面/测试互不共享`,
        `标注任务 ${tagged} 个，全部配对`,
      ),
    )
  }

  // 4. Explicit failure semantics (composition accounting)
  const compositions = input.records.flatMap((r) =>
    [r.baselineComposition, r.postComposition].filter(
      (c): c is NonNullable<typeof c> => c !== undefined,
    ),
  )
  const badCompositions = compositions.filter(
    (c) =>
      !Number.isFinite(c.seen) ||
      c.seen < 0 ||
      c.passed < 0 ||
      c.wrong < 0 ||
      c.truncated < 0 ||
      c.uncertain < 0 ||
      c.seen !== c.passed + c.wrong,
  ).length
  if (compositions.length === 0) {
    gates.push(
      gate(
        'failure-semantics',
        '失败语义',
        'unmeasured',
        '暂无失败构成读数，无法核对显式失败语义',
        '无 baselineComposition/postComposition（未测得 ≠ pass）',
      ),
    )
  } else if (badCompositions > 0) {
    gates.push(
      gate(
        'failure-semantics',
        '失败语义',
        'fail',
        `${badCompositions}/${compositions.length} 条失败构成账不自洽`,
        '要求 seen = passed + wrong 且计数非负',
      ),
    )
  } else {
    gates.push(
      gate(
        'failure-semantics',
        '失败语义',
        'pass',
        `${compositions.length} 条失败构成账自洽（seen = passed + wrong）`,
        '无效提交/截断/仪器故障单列且不缩分母',
      ),
    )
  }

  const counts: Record<ProtocolIntegrityStatus, number> = {
    pass: 0,
    warn: 0,
    fail: 0,
    unmeasured: 0,
  }
  for (const g of gates) counts[g.status] += 1
  const overall: ProtocolIntegrityStatus = counts.fail
    ? 'fail'
    : counts.warn
      ? 'warn'
      : counts.pass === gates.length
        ? 'pass'
        : counts.pass > 0
          ? 'warn'
          : 'unmeasured'

  return {
    admitted: gates.every((g) => g.status === 'pass'),
    overall,
    gates,
    counts,
  }
}

export function renderBatteryAdmissionReport(report: BatteryAdmissionReport): string {
  const lines = [
    '### 电池准入闸（Battery Admission Gates，只读 · 未判定 · 不进任何闸门）',
    `- admitted=${report.admitted} · overall=${report.overall} · pass ${report.counts.pass} · warn ${report.counts.warn} · fail ${report.counts.fail} · unmeasured ${report.counts.unmeasured}`,
  ]
  for (const g of report.gates) {
    lines.push(`- [${g.id}] ${g.label} — ${g.status}: ${g.summary}（${g.detail}）`)
  }
  lines.push(
    '纪律：四道准入闸任一非 pass 即不准入（fail-closed）；只读诊断，不改任务电池、不改变任何判定或闸门。',
  )
  return lines.join('\n')
}
