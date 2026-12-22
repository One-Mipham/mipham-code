/**
 * 协议完整性状态分类（RSI-Compass §2.4 的只读落点）—— 永不进任何 verdict /
 * 闸门 / 试用期。
 *
 * 状态四值：`pass`（有证据且满足）/ `warn`（证据不完整或记账降级）/
 * `fail`（明确违反）/ `unmeasured`（没有证据可判；未测得 ≠ pass）。
 * 覆盖隔离、控制/预算对等、失败语义、审计可追溯；只做确定性检查，不改任何台账。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { ExposureRecord } from './crsi-exposure'
import type { HandoffRecord } from './crsi-handoff'

export type ProtocolIntegrityStatus = 'pass' | 'warn' | 'fail' | 'unmeasured'
export type ProtocolIntegrityCategory =
  'isolation' | 'budget-parity' | 'failure-semantics' | 'audit'

export interface ProtocolIntegrityCheck {
  id: string
  category: ProtocolIntegrityCategory
  status: ProtocolIntegrityStatus
  summary: string
  detail: string
}

export interface ProtocolIntegrityReport {
  overall: ProtocolIntegrityStatus
  checks: ProtocolIntegrityCheck[]
  counts: Record<ProtocolIntegrityStatus, number>
}

export interface Tier2ProtocolRunLike {
  protocolValid: boolean
  matchedBudget: boolean
  heldOutEval: boolean
}

export interface ProtocolIntegrityInput {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
  exposures: ExposureRecord[]
  handoffs: HandoffRecord[]
  sealedTaskIds?: string[]
  tier2Runs?: Tier2ProtocolRunLike[]
}

function check(
  id: string,
  category: ProtocolIntegrityCategory,
  status: ProtocolIntegrityStatus,
  summary: string,
  detail: string,
): ProtocolIntegrityCheck {
  return { id, category, status, summary, detail }
}

export function evaluateProtocolIntegrity(input: ProtocolIntegrityInput): ProtocolIntegrityReport {
  const checks: ProtocolIntegrityCheck[] = []

  // 1. 留出集读数不得回灌提议者
  const returned = input.exposures.filter((e) => e.returnedToProposer).length
  checks.push(
    returned > 0
      ? check(
          'held-out-blindness',
          'isolation',
          'fail',
          `${returned} 条留出集读数被交回提议者`,
          `暴露记录 ${input.exposures.length} 条中 ${returned} 条 returnedToProposer=true`,
        )
      : input.exposures.length === 0
        ? check(
            'held-out-blindness',
            'isolation',
            'unmeasured',
            '暂无暴露台账，无法确认留出集隔离',
            'exposure.jsonl 为空（未测得 ≠ pass）',
          )
        : check(
            'held-out-blindness',
            'isolation',
            'pass',
            `留出集读数 ${input.exposures.length} 次均未回灌提议者`,
            '所有暴露记录 returnedToProposer=false',
          ),
  )

  // 2. sealed/ood 题不得进入裁定证据
  const sealed = new Set(input.sealedTaskIds ?? [])
  const recordsWithEvidence = input.records.filter((r) => (r.taskEvidence?.length ?? 0) > 0)
  const leakedSealed: string[] = []
  if (sealed.size > 0) {
    for (const r of recordsWithEvidence) {
      for (const e of r.taskEvidence ?? []) {
        if (sealed.has(e.id)) leakedSealed.push(e.id)
      }
    }
  }
  checks.push(
    sealed.size === 0 || recordsWithEvidence.length === 0
      ? check(
          'sealed-never-in-verdict',
          'isolation',
          'unmeasured',
          '缺少 sealed 题清单或逐题测量证据，无法核对隔离',
          `sealed 题 ${sealed.size} 道 · 含 taskEvidence 记录 ${recordsWithEvidence.length} 条`,
        )
      : leakedSealed.length > 0
        ? check(
            'sealed-never-in-verdict',
            'isolation',
            'fail',
            `${leakedSealed.length} 个 sealed 题次进入测量证据`,
            `命中题 id: ${[...new Set(leakedSealed)].join(', ')}`,
          )
        : check(
            'sealed-never-in-verdict',
            'isolation',
            'pass',
            `逐题测量证据未触及 ${sealed.size} 道 sealed 题`,
            `检查记录 ${recordsWithEvidence.length} 条`,
          ),
  )

  // 3. Tier 2 匹配预算/留出控制臂
  const tier2 = input.tier2Runs ?? []
  const invalidTier2 = tier2.filter(
    (r) => !r.protocolValid || !r.matchedBudget || !r.heldOutEval,
  ).length
  checks.push(
    tier2.length === 0
      ? check(
          'matched-budget-controls',
          'budget-parity',
          'unmeasured',
          '暂无 Tier 2 四臂协议运行，无法核对匹配预算控制',
          '未运行两分支 DiD 协议（未测得 ≠ pass）',
        )
      : invalidTier2 > 0
        ? check(
            'matched-budget-controls',
            'budget-parity',
            'fail',
            `${invalidTier2}/${tier2.length} 次 Tier 2 运行协议无效`,
            '存在 protocolValid / matchedBudget / heldOutEval 任一为假的运行',
          )
        : check(
            'matched-budget-controls',
            'budget-parity',
            'pass',
            `${tier2.length} 次 Tier 2 运行均满足匹配预算与留出协议`,
            '所有运行 protocolValid + matchedBudget + heldOutEval',
          ),
  )

  // 4. 失败语义：空模型闸失败不得 improved；已 regressed 候选不得批准合并
  const recordsById = new Map(input.records.map((r) => [r.id, r]))
  const nullModelViolations = input.records.filter(
    (r) => r.verdict === 'improved' && r.nullModelGate === 'failed',
  ).length
  const regressedMerged = input.decisions.filter((d) => {
    if (d.decision !== 'approved' || d.outcome === 'merge-failed') return false
    return recordsById.get(d.id)?.verdict === 'regressed'
  }).length
  checks.push(
    input.records.length === 0 && input.decisions.length === 0
      ? check(
          'failure-semantics',
          'failure-semantics',
          'unmeasured',
          '暂无测量/决定记录，无法核对失败语义',
          '台账为空（未测得 ≠ pass）',
        )
      : nullModelViolations > 0 || regressedMerged > 0
        ? check(
            'failure-semantics',
            'failure-semantics',
            'fail',
            `失败语义违例：空模型闸失败仍 improved ${nullModelViolations} 条 · 已 regressed 仍批准合并 ${regressedMerged} 条`,
            `测量 ${input.records.length} 条 · 决定 ${input.decisions.length} 条`,
          )
        : check(
            'failure-semantics',
            'failure-semantics',
            'pass',
            '未发现空模型闸失败仍 improved 或 regressed 仍合并',
            `测量 ${input.records.length} 条 · 决定 ${input.decisions.length} 条`,
          ),
  )

  // 5. Handoff 预算/token 记账完整性
  const handoffProblems = input.handoffs.filter(
    (h) => h.budgetExhausted || h.aggregate.tokenAccounting !== 'full',
  ).length
  checks.push(
    input.handoffs.length === 0
      ? check(
          'handoff-budget-accounting',
          'budget-parity',
          'unmeasured',
          '暂无 handoff 读数，无法核对两臂预算/token 记账',
          'handoffs.jsonl 为空（未测得 ≠ pass）',
        )
      : handoffProblems > 0
        ? check(
            'handoff-budget-accounting',
            'budget-parity',
            'warn',
            `${handoffProblems}/${input.handoffs.length} 次 handoff 预算耗尽或 token 记账不完整`,
            '预算耗尽/部分账目不构成协议违例，但降低可比性',
          )
        : check(
            'handoff-budget-accounting',
            'budget-parity',
            'pass',
            `${input.handoffs.length} 次 handoff 均未耗尽预算且 token 记账完整`,
            '所有记录 tokenAccounting=full 且 budgetExhausted=false',
          ),
  )

  // 6. 决定 → 测量可追溯
  const merged = input.decisions.filter((d) => d.decision === 'approved' && d.outcome === 'merged')
  const missingLinks = merged.filter((d) => !recordsById.has(d.id)).length
  checks.push(
    merged.length === 0
      ? check(
          'traceability',
          'audit',
          'unmeasured',
          '暂无已合并决定，无法核对决定→测量可追溯',
          '合并决定数为 0（未测得 ≠ pass）',
        )
      : missingLinks > 0
        ? check(
            'traceability',
            'audit',
            'warn',
            `${missingLinks}/${merged.length} 条已合并决定缺测量记录`,
            '旧记录或未测路径；不推断，只列为不可追溯',
          )
        : check(
            'traceability',
            'audit',
            'pass',
            `${merged.length} 条已合并决定均可追溯到测量记录`,
            '按决定 id 精确 join',
          ),
  )

  const counts: Record<ProtocolIntegrityStatus, number> = {
    pass: 0,
    warn: 0,
    fail: 0,
    unmeasured: 0,
  }
  for (const c of checks) counts[c.status] += 1
  const overall: ProtocolIntegrityStatus = counts.fail
    ? 'fail'
    : counts.warn
      ? 'warn'
      : counts.pass === checks.length
        ? 'pass'
        : counts.pass > 0
          ? 'warn'
          : 'unmeasured'

  return { overall, checks, counts }
}

export function renderProtocolIntegrityReport(report: ProtocolIntegrityReport): string {
  const lines = [
    '### 协议完整性状态（Protocol Integrity，只读 · 未判定 · 不进闸门）',
    `- overall: ${report.overall} · pass ${report.counts.pass} · warn ${report.counts.warn} · fail ${report.counts.fail} · unmeasured ${report.counts.unmeasured}`,
  ]
  for (const c of report.checks) {
    lines.push(`- [${c.category}/${c.id}] ${c.status}: ${c.summary}（${c.detail}）`)
  }
  lines.push(
    '纪律：只读分类，不改判定、不进任何闸门；未测得 ≠ pass，证据不完整记 warn/unmeasured。',
  )
  return lines.join('\n')
}
