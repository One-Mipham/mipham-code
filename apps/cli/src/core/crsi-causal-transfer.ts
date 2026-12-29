/**
 * 因果继承（Causal Transfer）只读诊断 —— SIM（arXiv 2611.18856 v2）的核心主张：
 * 持续演化的 Agent 不应只把代码传给下一代，还要把每一次改动的「病因、假设与
 * 验证因果」一起传下去；代码可以被继承，试错的经验更应该被继承。
 *
 * 论文 D.3 的记录结构里，每条尝试承载三类因果信息：
 *   - 病因（root-cause hypothesis）：problem 的 `name` —— 复发问题的根因假设；
 *   - 假设（hypothesis）：`predicted`（预测修好的题）与事前预期；
 *   - 验证因果（verified causality）：`fixed` / `missed` / `passed` / `total` 等
 *     实测结果与接受/拒绝决定。
 *
 * 本模块只做确定性只读抽取：对每条**已合并决定**（decision=approved 且
 * outcome=merged —— 代码真的被继承了）串起两本台账（decisions ↔ improvements），
 * 给出三元组完整度、缺失项、是否能随 SIM 传给下一代（有 problemKey 才能进入
 * SIM 问题分组），以及两类继承线索：
 *   - 病因复用：同一 problemKey 跨多个 skill（经验可迁移复用）；
 *   - 别名候选：同一基线失败签名对应不同 problemKey（SIM `aliases` 的线索）。
 * 缺席一律记「未测得」不补 0；只读，不改判定、不进任何闸门 / 试用期。
 */
import type { CrsiDecision, ImprovementRecord, ImprovementVerdict } from './improvement-track'

export type CausalPart = 'cause' | 'hypothesis' | 'verification'
export const CAUSAL_PARTS: readonly CausalPart[] = ['cause', 'hypothesis', 'verification']

export interface CausalCause {
  /** 病因 / 复发问题键（根因假设）；缺席 = 未测得。 */
  problemKey: string | null
  /** 基线失败构成（来自测量记录）；缺席 = 未测得。 */
  baselineFailure: {
    wrong: number
    seen: number
    truncated: number
    uncertain: number
  } | null
  /** 基线失败题摘要（有界）；缺席 = 未测得。 */
  baselineFailureDigest: string | null
  /** 本次改动的理由 / 描述；缺席 = 未测得。 */
  rationale: string | null
}

export interface CausalHypothesis {
  /** 事前预测的 Δ 点数；缺席 = 未预测（null ≠ 0）。 */
  predictedDelta: number | null
  /** 事前预测修好的题数；缺席 = 未预测（null ≠ 0）。 */
  predictedFixes: number | null
  /** 泛化声明（有界文本）；缺席 = 未声明。 */
  generalizationPlan: string | null
}

export interface CausalVerification {
  verdict: ImprovementVerdict | null
  deltaMean: number | null
  predictionHit: boolean | null
  fixedTasks: number | null
  missedFixes: number | null
  brokenTasks: number | null
  taskEvidenceCount: number | null
  proposalChecks: { satisfied: number; violated: number; unmeasured: number } | null
  clauseEffectBenefit: string | null
  decisionReason: string | null
  commitHash: string | null
  /** 是否有测量记录承接验证因果（false = 只合并了代码、没有实测记录）。 */
  measured: boolean
}

export interface CausalTransferRecord {
  id: string
  skillName: string
  filePath?: string
  timestamp: string
  origin?: CrsiDecision['origin']
  cause: CausalCause
  hypothesis: CausalHypothesis
  verification: CausalVerification
  present: Record<CausalPart, boolean>
  missing: CausalPart[]
  completeness: 'complete' | 'partial' | 'unmeasured'
  /** 有 problemKey 的测量记录才能进入 SIM 分组，随下一代提议者看到。 */
  carriedBySim: boolean
}

export interface CausalAliasCandidate {
  failureDigest: string
  problemKeys: string[]
  recordIds: string[]
}

export interface CrossSkillCause {
  problemKey: string
  skills: string[]
  recordIds: string[]
}

export interface CausalTransferReport {
  /** 已合并（代码已被继承）的决定数。 */
  mergedChanges: number
  records: CausalTransferRecord[]
  complete: number
  partial: number
  unmeasured: number
  missingCause: number
  missingHypothesis: number
  missingVerification: number
  /** 经验能随 SIM 传给下一代（已测量且带 problemKey）的条数。 */
  carriedBySim: number
  /** 代码已继承、但试错经验进不了 SIM 的已合并决定 id。 */
  notCarriedIds: string[]
  aliasCandidates: CausalAliasCandidate[]
  crossSkillCauses: CrossSkillCause[]
}

function nonEmpty(value: string | undefined | null): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function buildRecord(d: CrsiDecision, record: ImprovementRecord | undefined): CausalTransferRecord {
  const problemKey = nonEmpty(record?.problemKey ?? d.problemKey)
  const baselineFailure = record?.baselineComposition
    ? {
        wrong: record.baselineComposition.wrong,
        seen: record.baselineComposition.seen,
        truncated: record.baselineComposition.truncated,
        uncertain: record.baselineComposition.uncertain,
      }
    : null
  const cause: CausalCause = {
    problemKey,
    baselineFailure,
    baselineFailureDigest: nonEmpty(record?.baselineFailureDigest),
    rationale: nonEmpty(record?.rationale ?? d.description),
  }

  const predictedDelta = record?.predictedDelta ?? d.target?.expectedEffect ?? null
  const predictedFixes =
    record?.predictedFixes !== undefined
      ? record.predictedFixes.length
      : d.target?.expectedFixes !== undefined
        ? d.target.expectedFixes.length
        : null
  const hypothesis: CausalHypothesis = {
    predictedDelta,
    predictedFixes,
    generalizationPlan: nonEmpty(d.generalizationPlan),
  }

  const checks = record?.proposalChecks
  const proposalChecks = checks
    ? {
        satisfied: checks.filter((c) => c.status === 'satisfied').length,
        violated: checks.filter((c) => c.status === 'violated').length,
        unmeasured: checks.filter((c) => c.status === 'unmeasured').length,
      }
    : null
  const verification: CausalVerification = {
    verdict: record?.verdict ?? null,
    deltaMean: record?.deltaMean ?? null,
    predictionHit: record?.predictionHit ?? null,
    fixedTasks: record?.fixedTasks !== undefined ? record.fixedTasks.length : null,
    missedFixes: record?.missedFixes !== undefined ? record.missedFixes.length : null,
    brokenTasks: record?.brokenTasks !== undefined ? record.brokenTasks.length : null,
    taskEvidenceCount: record?.taskEvidence !== undefined ? record.taskEvidence.length : null,
    proposalChecks,
    clauseEffectBenefit: record?.clauseEffect?.benefit ?? null,
    decisionReason: nonEmpty(d.reason),
    commitHash: nonEmpty(d.commitHash),
    measured: record !== undefined,
  }

  const present: Record<CausalPart, boolean> = {
    cause: cause.problemKey !== null,
    hypothesis:
      hypothesis.predictedDelta !== null ||
      hypothesis.predictedFixes !== null ||
      hypothesis.generalizationPlan !== null,
    verification: verification.measured,
  }
  const missing = CAUSAL_PARTS.filter((p) => !present[p])
  const completeness =
    missing.length === 0
      ? 'complete'
      : !present.cause && !present.hypothesis && !present.verification
        ? 'unmeasured'
        : 'partial'

  return {
    id: record?.id ?? d.id,
    skillName: record?.skillName ?? '未测得',
    ...(d.filePath ? { filePath: d.filePath } : {}),
    timestamp: record?.timestamp ?? d.timestamp,
    ...(d.origin ? { origin: d.origin } : {}),
    cause,
    hypothesis,
    verification,
    present,
    missing,
    completeness,
    carriedBySim: record !== undefined && problemKey !== null,
  }
}

export function buildCausalTransferReport(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
}): CausalTransferReport {
  const recordById = new Map<string, ImprovementRecord>()
  for (const r of input.records) recordById.set(r.id, r)
  const mergedById = new Map<string, CrsiDecision>()
  for (const d of input.decisions) {
    if (d.decision !== 'approved' || d.outcome !== 'merged') continue
    mergedById.set(d.id, d)
  }
  const records = [...mergedById.values()]
    .map((d) => buildRecord(d, recordById.get(d.id)))
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  const complete = records.filter((r) => r.completeness === 'complete').length
  const partial = records.filter((r) => r.completeness === 'partial').length
  const unmeasured = records.filter((r) => r.completeness === 'unmeasured').length
  const missingCause = records.filter((r) => r.missing.includes('cause')).length
  const missingHypothesis = records.filter((r) => r.missing.includes('hypothesis')).length
  const missingVerification = records.filter((r) => r.missing.includes('verification')).length
  const carriedBySim = records.filter((r) => r.carriedBySim).length
  const notCarriedIds = records.filter((r) => !r.carriedBySim).map((r) => r.id)

  // 别名候选：同一基线失败签名却挂在不同 problemKey 下（SIM D.3 `aliases` 的线索）。
  const byDigest = new Map<string, { problemKeys: Set<string>; recordIds: string[] }>()
  for (const r of records) {
    const digest = r.cause.baselineFailureDigest
    if (!digest || !r.cause.problemKey) continue
    const entry = byDigest.get(digest) ?? { problemKeys: new Set(), recordIds: [] }
    entry.problemKeys.add(r.cause.problemKey)
    entry.recordIds.push(r.id)
    byDigest.set(digest, entry)
  }
  const aliasCandidates: CausalAliasCandidate[] = [...byDigest.entries()]
    .filter(([, e]) => e.problemKeys.size >= 2)
    .map(([failureDigest, e]) => ({
      failureDigest,
      problemKeys: [...e.problemKeys].sort(),
      recordIds: e.recordIds,
    }))
    .sort((a, b) => a.failureDigest.localeCompare(b.failureDigest))

  // 病因复用：同一 problemKey 跨多个 skill（试错经验可迁移）。
  const byProblem = new Map<string, { skills: Set<string>; recordIds: string[] }>()
  for (const r of records) {
    if (!r.cause.problemKey) continue
    const entry = byProblem.get(r.cause.problemKey) ?? { skills: new Set(), recordIds: [] }
    entry.recordIds.push(r.id)
    if (r.skillName !== '未测得') entry.skills.add(r.skillName)
    byProblem.set(r.cause.problemKey, entry)
  }
  const crossSkillCauses: CrossSkillCause[] = [...byProblem.entries()]
    .filter(([, e]) => e.skills.size >= 2)
    .map(([problemKey, e]) => ({
      problemKey,
      skills: [...e.skills].sort(),
      recordIds: e.recordIds,
    }))
    .sort((a, b) => a.problemKey.localeCompare(b.problemKey))

  return {
    mergedChanges: records.length,
    records,
    complete,
    partial,
    unmeasured,
    missingCause,
    missingHypothesis,
    missingVerification,
    carriedBySim,
    notCarriedIds,
    aliasCandidates,
    crossSkillCauses,
  }
}

function signed1(n: number | null): string {
  if (n === null) return '未测得'
  const s = n.toFixed(1)
  return n > 0 ? `+${s}` : s
}

function formatCause(c: CausalCause): string {
  if (!c.problemKey) return '未测得'
  const parts = [c.problemKey]
  if (c.baselineFailure) {
    const extra: string[] = []
    if (c.baselineFailure.truncated > 0) extra.push(`截断 ${c.baselineFailure.truncated}`)
    if (c.baselineFailure.uncertain > 0) extra.push(`未测 ${c.baselineFailure.uncertain}`)
    parts.push(
      `基线失败 ${c.baselineFailure.wrong}/${c.baselineFailure.seen}${
        extra.length > 0 ? `（${extra.join(' · ')}）` : ''
      }`,
    )
  }
  return parts.join('；')
}

function formatHypothesis(h: CausalHypothesis): string {
  const parts: string[] = []
  if (h.predictedDelta !== null) parts.push(`预测 Δ ${signed1(h.predictedDelta)}`)
  if (h.predictedFixes !== null) parts.push(`预测修好 ${h.predictedFixes} 题`)
  if (h.generalizationPlan !== null) parts.push('含泛化声明')
  return parts.length > 0 ? parts.join(' · ') : '未测得'
}

function formatVerification(v: CausalVerification): string {
  if (!v.measured) return '未测得（无测量记录）'
  const parts: string[] = []
  if (v.verdict !== null) parts.push(`${v.verdict} Δ ${signed1(v.deltaMean)}`)
  if (v.predictionHit !== null) parts.push(v.predictionHit ? '预测命中' : '预测未命中')
  const outcomes: string[] = []
  if (v.fixedTasks !== null) outcomes.push(`修好 ${v.fixedTasks}`)
  if (v.missedFixes !== null) outcomes.push(`漏 ${v.missedFixes}`)
  if (v.brokenTasks !== null) outcomes.push(`弄坏 ${v.brokenTasks}`)
  if (outcomes.length > 0) parts.push(outcomes.join('/'))
  if (v.proposalChecks) {
    parts.push(
      `声明检查 满足${v.proposalChecks.satisfied}/违反${v.proposalChecks.violated}/未测${v.proposalChecks.unmeasured}`,
    )
  }
  if (v.clauseEffectBenefit !== null) parts.push(`条款效果 ${v.clauseEffectBenefit}`)
  if (v.commitHash) parts.push(`commit ${v.commitHash.slice(0, 8)}`)
  return parts.join(' · ')
}

export function renderCausalTransferReport(report: CausalTransferReport): string {
  const lines = ['### 🧬 因果继承（病因 · 假设 · 验证因果，只读 · 未判定）']
  lines.push(
    '说明: SIM（arXiv 2611.18856 v2）主张 —— 持续演化的 Agent 不应只把代码传给下一代，还要把每次改动的「病因（根因假设）、假设（事前预测）、验证因果（实测结果＋决定）」一起传下去；代码可以被继承，试错的经验更应该被继承。本段只从已合并决定与改进台账做确定性抽取，不改任何判定。',
  )
  if (report.mergedChanges === 0) {
    lines.push('- 暂无已合并决定（没有代码被继承 ⇒ 因果继承未测得 —— 缺席 ≠ 0）。')
    lines.push('只读：不改判定、不进任何闸门 / 试用期。')
    return lines.join('\n')
  }
  lines.push(
    `- 已合并决定（代码已被继承）${report.mergedChanges} 条：三元组完整 ${report.complete} · 部分 ${report.partial} · 未测得 ${report.unmeasured}`,
  )
  lines.push(
    `- 缺失项：病因 ${report.missingCause} 条 · 假设 ${report.missingHypothesis} 条 · 验证因果 ${report.missingVerification} 条（缺席记未测得，不补 0）`,
  )
  const notCarried =
    report.notCarriedIds.length > 0
      ? `（${report.notCarriedIds.slice(0, 5).join('、')}${report.notCarriedIds.length > 5 ? ` …等 ${report.notCarriedIds.length} 条` : ''}）`
      : ''
  lines.push(
    `- 试错经验可随 SIM 传给下一代（已测量且有 problemKey）${report.carriedBySim} 条；代码已继承但经验进不了 SIM ${report.notCarriedIds.length} 条${notCarried}`,
  )
  if (report.crossSkillCauses.length > 0) {
    const list = report.crossSkillCauses
      .slice(0, 5)
      .map((c) => `${c.problemKey}[${c.skills.join('+')}]`)
      .join('、')
    const more =
      report.crossSkillCauses.length > 5 ? ` …等 ${report.crossSkillCauses.length} 个` : ''
    lines.push(
      `- 病因复用（同一 problemKey 跨 ≥2 个 skill）${report.crossSkillCauses.length} 个：${list}${more}`,
    )
  }
  if (report.aliasCandidates.length > 0) {
    const list = report.aliasCandidates
      .slice(0, 5)
      .map((c) => `${c.problemKeys.join(' ↔ ')}`)
      .join('、')
    const more = report.aliasCandidates.length > 5 ? ` …等 ${report.aliasCandidates.length} 组` : ''
    lines.push(
      `⚠️ 别名候选（同一基线失败签名 → 不同 problemKey，SIM aliases 线索）${report.aliasCandidates.length} 组：${list}${more}`,
    )
  }
  lines.push('- 因果记录（最近 8 条）：')
  for (const r of report.records.slice(-8).reverse()) {
    lines.push(
      `  - [${r.id}] ${r.skillName} · 病因: ${formatCause(r.cause)} → 假设: ${formatHypothesis(r.hypothesis)} → 验证因果: ${formatVerification(r.verification)}`,
    )
  }
  lines.push(
    '只读：不改判定、不进任何闸门 / 试用期；三元组缺席一律记未测得（不补 0）；别名候选只是线索，不自动合并 problemKey。',
  )
  return lines.join('\n')
}
