/**
 * 人裁–测量一致度 2×3（RSI Arena 论文 arXiv:2610.33624 的「人类偏好与基准/测量相关
 * 性可低至 ρ=0.30」在 Mipham 上的只读落点）—— measure-only，永不进任何 verdict /
 * 闸门 / 试用期。
 *
 * 读法：只看 `source === 'human'` 的决定（gate 决定不计入），按 id 与测量记录 join
 * （同 id 后写覆盖）：
 *   - 行 = 批准 / 拒绝；列 = improved / regressed / inconclusive；
 *   - 一致 = 批准且 improved，或拒绝且非 improved（regressed/inconclusive）；
 *   - 批准精确率 = approved&improved / 已测批准的占比；拒绝精确率 = rejected&非improved /
 *     已测拒绝的占比；
 *   - 无测量记录的人类决定单列 `unmeasuredApproved` / `unmeasuredRejected`，不进一致率
 *     分母（未测得 ≠ 0）。
 * 这是对齐读数不是评分；只读，不改判定、不进闸门。
 */
import type { CrsiDecision, ImprovementRecord, ImprovementVerdict } from './improvement-track'

export interface ApprovalConcordanceMatrix {
  approvedImproved: number
  approvedRegressed: number
  approvedInconclusive: number
  rejectedImproved: number
  rejectedRegressed: number
  rejectedInconclusive: number
}

export interface ApprovalConcordanceReport {
  measured: boolean
  humanDecisions: number
  /** 与测量记录按 id 关联上的人类决定数。 */
  joined: number
  unmeasuredApproved: number
  unmeasuredRejected: number
  matrix: ApprovalConcordanceMatrix
  concordant: number
  discordant: number
  concordanceRate: number | null
  approvalPrecision: number | null
  rejectionPrecision: number | null
  approvedButRegressed: number
  rejectedButImproved: number
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function validVerdict(v: unknown): v is ImprovementVerdict {
  return v === 'improved' || v === 'regressed' || v === 'inconclusive'
}

export function computeApprovalConcordance(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
}): ApprovalConcordanceReport {
  const decisions = dedupeLatestById(input.decisions)
  const records = dedupeLatestById(input.records)
  const recordById = new Map(records.map((r) => [r.id, r]))

  const human = decisions.filter((d) => d.source === 'human')
  if (human.length === 0) {
    return {
      measured: false,
      humanDecisions: 0,
      joined: 0,
      unmeasuredApproved: 0,
      unmeasuredRejected: 0,
      matrix: {
        approvedImproved: 0,
        approvedRegressed: 0,
        approvedInconclusive: 0,
        rejectedImproved: 0,
        rejectedRegressed: 0,
        rejectedInconclusive: 0,
      },
      concordant: 0,
      discordant: 0,
      concordanceRate: null,
      approvalPrecision: null,
      rejectionPrecision: null,
      approvedButRegressed: 0,
      rejectedButImproved: 0,
      reason: '暂无人类决定（未测得 ≠ 0）',
    }
  }

  const matrix: ApprovalConcordanceMatrix = {
    approvedImproved: 0,
    approvedRegressed: 0,
    approvedInconclusive: 0,
    rejectedImproved: 0,
    rejectedRegressed: 0,
    rejectedInconclusive: 0,
  }
  let joined = 0
  let unmeasuredApproved = 0
  let unmeasuredRejected = 0

  for (const d of human) {
    if (d.decision !== 'approved' && d.decision !== 'rejected') continue
    const r = recordById.get(d.id)
    if (!r || !validVerdict(r.verdict)) {
      if (d.decision === 'approved') unmeasuredApproved++
      else unmeasuredRejected++
      continue
    }
    joined++
    const approved = d.decision === 'approved'
    if (approved && r.verdict === 'improved') matrix.approvedImproved++
    else if (approved && r.verdict === 'regressed') matrix.approvedRegressed++
    else if (approved) matrix.approvedInconclusive++
    else if (r.verdict === 'improved') matrix.rejectedImproved++
    else if (r.verdict === 'regressed') matrix.rejectedRegressed++
    else matrix.rejectedInconclusive++
  }

  const approvedJoined =
    matrix.approvedImproved + matrix.approvedRegressed + matrix.approvedInconclusive
  const rejectedJoined =
    matrix.rejectedImproved + matrix.rejectedRegressed + matrix.rejectedInconclusive
  const concordant =
    matrix.approvedImproved + matrix.rejectedRegressed + matrix.rejectedInconclusive
  const discordant =
    matrix.approvedRegressed + matrix.approvedInconclusive + matrix.rejectedImproved
  const judged = concordant + discordant

  return {
    measured: true,
    humanDecisions: human.length,
    joined,
    unmeasuredApproved,
    unmeasuredRejected,
    matrix,
    concordant,
    discordant,
    concordanceRate: judged > 0 ? concordant / judged : null,
    approvalPrecision: approvedJoined > 0 ? matrix.approvedImproved / approvedJoined : null,
    rejectionPrecision:
      rejectedJoined > 0
        ? (matrix.rejectedRegressed + matrix.rejectedInconclusive) / rejectedJoined
        : null,
    approvedButRegressed: matrix.approvedRegressed,
    rejectedButImproved: matrix.rejectedImproved,
  }
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${Math.round(x * 100)}%`
}

export function renderApprovalConcordanceReport(report: ApprovalConcordanceReport): string {
  const lines: string[] = ['', '### 人裁–测量一致度（RSI Arena，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 只看 source=human 的决定并按 id 与测量记录 join（gate 决定不计入）；一致 = 批准且 improved 或拒绝且非 improved（regressed/inconclusive）；无测量记录的人类决定单列 unmeasured、不进一致率分母；这是对齐读数不是评分，只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无人类决定'}`)
    return lines.join('\n')
  }
  const m = report.matrix
  lines.push(
    `- 人类决定 ${report.humanDecisions} 条 · 已测关联 ${report.joined} 条（批准未测 ${report.unmeasuredApproved} · 拒绝未测 ${report.unmeasuredRejected}）`,
  )
  lines.push(
    `  - 批准: improved ${m.approvedImproved} · regressed ${m.approvedRegressed} · inconclusive ${m.approvedInconclusive}（批准精确率 ${pct(report.approvalPrecision)}）`,
  )
  lines.push(
    `  - 拒绝: improved ${m.rejectedImproved} · regressed ${m.rejectedRegressed} · inconclusive ${m.rejectedInconclusive}（拒绝精确率 ${pct(report.rejectionPrecision)}）`,
  )
  lines.push(
    `- 一致 ${report.concordant} · 不一致 ${report.discordant} · 一致率 ${pct(report.concordanceRate)} · 批准但 regressed ${report.approvedButRegressed} 条 · 拒绝但 improved ${report.rejectedButImproved} 条`,
  )
  return lines.join('\n')
}
