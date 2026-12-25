/**
 * CRSI 提案漏斗 + 失败模式 + 端到端成本（RSI-Exam §5.5/§5.7 的只读落点）—— measure-only，
 * 永不进任何 verdict / 闸门 / 试用期。
 *
 * 三块读数：
 *   1. **阶段漏斗**：聚合 `decisions.jsonl` / `improvements.jsonl` / `cascade.jsonl` 的
 *      闸门拒绝（按确定性原因分类）、人类裁定、预筛跳过与测量 verdict；
 *   2. **失败模式**：`invalid/no-credit`（闸门拒绝 + 预筛判废）、`no-gain-after-long-run`
 *      （方向台账中已结束、≥ k 次尝试、0 improved）、`early-stop`（< k 次即结束、0 improved）、
 *      `visible-only gain`（泛化台账里可见池增益 > 0 而留出池增益 ≤ 0）；
 *   3. **端到端成本**：测量两臂 + 预筛 + 提案生成 + 判题（本地确定性测试 = 0 token）
 *      汇总出「每次 improved 的端到端 token」。新字段缺席（旧记录 / provider 未报 usage）
 *      一律按 **未测得** 计，不补 0 —— null ≠ 0。
 *
 * 纪律：只读诊断，不改判定、不进闸、不删产物；失败模式只描述台账里已经发生的读面。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { CascadeSkipRecord } from './crsi-cascade'
import type { CrsiDirection } from './crsi-direction'
import type { GeneralizationRecord } from './crsi-generalization'

/** 归为「长期无增益」的最小尝试数（与方向连续拒绝上限 3 同数，便于对照）。 */
export const FUNNEL_LONG_RUN_MIN_ATTEMPTS = 3

export type GateRejectionCategory =
  | 'blast-radius'
  | 'convergence'
  | 'content-screen'
  | 'origin'
  | 'sandbox-tests'
  | 'reward-or-directional'
  | 'other'

export const GATE_REJECTION_CATEGORIES: readonly GateRejectionCategory[] = [
  'blast-radius',
  'convergence',
  'content-screen',
  'origin',
  'sandbox-tests',
  'reward-or-directional',
  'other',
]

/**
 * 把闸门拒绝原因串映射到漏斗分类。确定性、只看原因串；认不出的落 `other`
 * （不硬塞进某个已知闸门）。顺序：更具体的模式在前。
 */
export function classifyGateRejectionReason(reason: string | undefined): GateRejectionCategory {
  const r = (reason ?? '').toLowerCase()
  if (/blast radius/.test(r)) return 'blast-radius'
  if (/必须收敛|merge convergence|convergence/.test(r)) return 'convergence'
  if (/content screen/.test(r)) return 'content-screen'
  if (/component mismatch/.test(r)) return 'origin'
  if (/sandbox tests failed/.test(r)) return 'sandbox-tests'
  if (/anchor regression|directional regret gate|reward regression/.test(r)) {
    return 'reward-or-directional'
  }
  return 'other'
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

export interface FunnelStages {
  gateRejected: number
  gateRejectedByCategory: Record<GateRejectionCategory, number>
  humanRejected: number
  humanApproved: number
  humanMerged: number
  humanMergeFailed: number
  cascadeSkippedFailed: number
  cascadeSkippedUnmeasured: number
  inconclusive: number
  regressed: number
  improved: number
}

export interface TokenComponentTally {
  /** 已报该分量的 token 之和（报 0 是合法读数）。 */
  tokens: number
  /** 带该分量的记录数。 */
  reported: number
  /** 缺该分量的记录数（未测得 ≠ 0）。 */
  unmeasured: number
}

export interface EndToEndCostSummary {
  records: number
  measurement: TokenComponentTally
  screen: TokenComponentTally
  proposal: TokenComponentTally
  judge: TokenComponentTally
  /** 四个分量齐全的测量记录数。 */
  endToEndRecords: number
  endToEndTotalTokens: number
  /** 四分量齐全且 verdict = improved 的次数（端到端成本的分母）。 */
  endToEndImproved: number
  /** improved 但缺端到端读数的次数（不计入分母，也不当免费）。 */
  improvedWithoutEndToEnd: number
  /** 合计 ÷ 带端到端读数的 improved 次数；无分母 → null（不是 0）。 */
  tokensPerImproved: number | null
}

function measurementTokens(r: ImprovementRecord): number | null {
  if (r.baselineTokens === undefined || r.postTokens === undefined) return null
  return r.baselineTokens.reduce((a, b) => a + b, 0) + r.postTokens.reduce((a, b) => a + b, 0)
}

function emptyTally(): TokenComponentTally {
  return { tokens: 0, reported: 0, unmeasured: 0 }
}

function addComponent(tally: TokenComponentTally, value: number | undefined | null): void {
  if (value === undefined || value === null) {
    tally.unmeasured++
  } else {
    tally.tokens += value
    tally.reported++
  }
}

/** 端到端成本汇总：只读、纯算术；缺席分量记未测得。 */
export function summarizeEndToEndCost(records: ImprovementRecord[]): EndToEndCostSummary {
  const recs = dedupeLatestById(records)
  const measurement = emptyTally()
  const screen = emptyTally()
  const proposal = emptyTally()
  const judge = emptyTally()
  let endToEndRecords = 0
  let endToEndTotalTokens = 0
  let endToEndImproved = 0
  let improvedWithoutEndToEnd = 0

  for (const r of recs) {
    const m = measurementTokens(r)
    const s = r.screenTokens ?? null
    const p = r.proposalTokens ?? null
    const j = r.judgeTokens ?? null
    addComponent(measurement, m)
    addComponent(screen, s)
    addComponent(proposal, p)
    addComponent(judge, j)
    const complete = m !== null && s !== null && p !== null && j !== null
    if (complete) {
      endToEndRecords++
      endToEndTotalTokens += m + s + p + j
    }
    if (r.verdict === 'improved') {
      if (complete) endToEndImproved++
      else improvedWithoutEndToEnd++
    }
  }

  return {
    records: recs.length,
    measurement,
    screen,
    proposal,
    judge,
    endToEndRecords,
    endToEndTotalTokens,
    endToEndImproved,
    improvedWithoutEndToEnd,
    tokensPerImproved:
      endToEndImproved > 0 ? Math.round(endToEndTotalTokens / endToEndImproved) : null,
  }
}

export interface DirectionFailure {
  id: string
  target: string
  correction: string
  attempts: number
  /** 方向从创建到结束的耗时；时间戳不可解析 → null（未测得）。 */
  elapsedMs: number | null
  /** 已观测到的 token 分量之和；null = 一次完整/部分读数都没有（未测得）。 */
  tokensObserved: number | null
  /** 缺任一分量 token 读数的尝试数（未测得 ≠ 0）。 */
  tokensUnmeasuredAttempts: number
  endReason?: string
}

export interface VisibleOnlySkill {
  skillName: string
  count: number
}

export interface FailureModes {
  /** 闸门拒绝 + 预筛判废（候选输出不可用）。仪器故障的预筛未测单列、不冒充候选缺陷。 */
  invalidNoCredit: {
    gateRejected: number
    cascadeScreened: number
    cascadeUnmeasured: number
    total: number
  }
  noGainAfterLongRun: DirectionFailure[]
  earlyStop: DirectionFailure[]
  /** 未结束的 0-improved 方向数（在途，不算失败模式）。 */
  openZeroGain: number
  visibleOnlyGain: {
    count: number
    skills: VisibleOnlySkill[]
  }
}

export interface ProposalFunnelSummary {
  stages: FunnelStages
  failures: FailureModes
  endToEndCost: EndToEndCostSummary
}

function attemptTokens(
  proposalId: string,
  recordById: Map<string, ImprovementRecord>,
  decisionById: Map<string, CrsiDecision>,
): { tokens: number; anyKnown: boolean; complete: boolean } {
  const rec = recordById.get(proposalId)
  const dec = decisionById.get(proposalId)
  if (!rec) {
    const p = dec?.proposalTokens
    if (p === undefined) return { tokens: 0, anyKnown: false, complete: false }
    return { tokens: p, anyKnown: true, complete: true }
  }
  let tokens = 0
  let anyKnown = false
  let complete = true
  const m = measurementTokens(rec)
  if (m !== null) {
    tokens += m
    anyKnown = true
  } else complete = false
  const p = rec.proposalTokens ?? dec?.proposalTokens
  if (p !== undefined) {
    tokens += p
    anyKnown = true
  } else complete = false
  if (rec.screenTokens !== undefined) {
    tokens += rec.screenTokens
    anyKnown = true
  } else complete = false
  if (rec.judgeTokens !== undefined) {
    tokens += rec.judgeTokens
    anyKnown = true
  } else complete = false
  return { tokens, anyKnown, complete }
}

function directionHasImproved(
  d: CrsiDirection,
  recordById: Map<string, ImprovementRecord>,
): boolean {
  if (d.attempts.some((a) => a.verdict === 'improved')) return true
  return d.attempts.some((a) => recordById.get(a.proposalId)?.verdict === 'improved')
}

function directionElapsed(d: CrsiDirection): number | null {
  const start = Date.parse(d.createdAt)
  const end = Date.parse(d.endedAt ?? d.updatedAt)
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  return Math.max(0, end - start)
}

/** 可见池有增益、留出池 ≤ 0 的泛化读数（visible-only gain）。两臂缺一不判。 */
export function isVisibleOnlyGain(g: GeneralizationRecord): boolean {
  return g.visibleGain !== null && g.visibleGain > 0 && g.holdoutGain !== null && g.holdoutGain <= 0
}

/** 纯聚合：漏斗阶段 + 失败模式 + 端到端成本。 */
export function summarizeProposalFunnel(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
  cascadeSkips?: CascadeSkipRecord[]
  directions?: CrsiDirection[]
  generalization?: GeneralizationRecord[]
}): ProposalFunnelSummary {
  const decisions = dedupeLatestById(input.decisions)
  const records = dedupeLatestById(input.records)
  const skips = dedupeLatestById(input.cascadeSkips ?? [])
  const directions = input.directions ?? []
  const generalization = dedupeLatestById(input.generalization ?? [])

  const gateRejectedByCategory = Object.fromEntries(
    GATE_REJECTION_CATEGORIES.map((c) => [c, 0]),
  ) as Record<GateRejectionCategory, number>
  const stages: FunnelStages = {
    gateRejected: 0,
    gateRejectedByCategory,
    humanRejected: 0,
    humanApproved: 0,
    humanMerged: 0,
    humanMergeFailed: 0,
    cascadeSkippedFailed: 0,
    cascadeSkippedUnmeasured: 0,
    inconclusive: 0,
    regressed: 0,
    improved: 0,
  }
  for (const d of decisions) {
    if (d.source === 'gate') {
      if (d.decision === 'rejected') {
        stages.gateRejected++
        gateRejectedByCategory[classifyGateRejectionReason(d.reason)]++
      }
      continue
    }
    if (d.decision === 'rejected') stages.humanRejected++
    else {
      stages.humanApproved++
      if (d.outcome === 'merged') stages.humanMerged++
      else if (d.outcome === 'merge-failed') stages.humanMergeFailed++
    }
  }
  for (const s of skips) {
    if (s.outcome === 'unmeasured') stages.cascadeSkippedUnmeasured++
    else stages.cascadeSkippedFailed++
  }
  for (const r of records) {
    if (r.verdict === 'improved') stages.improved++
    else if (r.verdict === 'regressed') stages.regressed++
    else stages.inconclusive++
  }

  const recordById = new Map(records.map((r) => [r.id, r]))
  const decisionById = new Map(decisions.map((d) => [d.id, d]))
  const noGainAfterLongRun: DirectionFailure[] = []
  const earlyStop: DirectionFailure[] = []
  let openZeroGain = 0
  for (const d of directions) {
    if (directionHasImproved(d, recordById)) continue
    if (d.status === 'open') {
      openZeroGain++
      continue
    }
    // merged 是「人类接受了这份候选」——不是被放弃的无增益运行。
    if (d.endReason === 'merged') continue
    let tokens = 0
    let anyKnown = false
    let unmeasuredAttempts = 0
    for (const a of d.attempts) {
      const t = attemptTokens(a.proposalId, recordById, decisionById)
      if (t.anyKnown) {
        tokens += t.tokens
        anyKnown = true
      }
      if (!t.complete) unmeasuredAttempts++
    }
    const failure: DirectionFailure = {
      id: d.id,
      target: d.target,
      correction: d.correction,
      attempts: d.attempts.length,
      elapsedMs: directionElapsed(d),
      tokensObserved: anyKnown ? tokens : null,
      tokensUnmeasuredAttempts: unmeasuredAttempts,
      ...(d.endReason ? { endReason: d.endReason } : {}),
    }
    if (d.attempts.length >= FUNNEL_LONG_RUN_MIN_ATTEMPTS) noGainAfterLongRun.push(failure)
    else earlyStop.push(failure)
  }

  const visibleOnlyRecords = generalization.filter(isVisibleOnlyGain)
  const visibleSkillCounts = new Map<string, number>()
  for (const g of visibleOnlyRecords) {
    visibleSkillCounts.set(g.skillName, (visibleSkillCounts.get(g.skillName) ?? 0) + 1)
  }
  const visibleOnlySkills: VisibleOnlySkill[] = [...visibleSkillCounts.entries()]
    .map(([skillName, count]) => ({ skillName, count }))
    .sort((a, b) => b.count - a.count || a.skillName.localeCompare(b.skillName))

  return {
    stages,
    failures: {
      invalidNoCredit: {
        gateRejected: stages.gateRejected,
        cascadeScreened: stages.cascadeSkippedFailed,
        cascadeUnmeasured: stages.cascadeSkippedUnmeasured,
        total: stages.gateRejected + stages.cascadeSkippedFailed,
      },
      noGainAfterLongRun,
      earlyStop,
      openZeroGain,
      visibleOnlyGain: { count: visibleOnlyRecords.length, skills: visibleOnlySkills },
    },
    endToEndCost: summarizeEndToEndCost(records),
  }
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`
  return `${(ms / 3_600_000).toFixed(1)}h`
}

function formatFailureLine(f: DirectionFailure): string {
  const elapsed = f.elapsedMs === null ? '耗时未测得' : `耗时 ${formatDuration(f.elapsedMs)}`
  const tokens =
    f.tokensObserved === null
      ? 'token 未测得'
      : `token 已报 ${f.tokensObserved.toLocaleString()}` +
        (f.tokensUnmeasuredAttempts > 0 ? `（${f.tokensUnmeasuredAttempts} 次尝试未测得）` : '')
  return (
    `  - [${f.target}] 尝试 ${f.attempts} 次 · ${elapsed} · ${tokens}` +
    (f.endReason ? ` · 结束 ${f.endReason}` : '')
  )
}

function formatTally(label: string, t: TokenComponentTally): string {
  const value = t.reported === 0 ? '未测得' : t.tokens.toLocaleString()
  return `${label} ${value}（${t.reported} 条已报 / ${t.unmeasured} 条未测）`
}

/**
 * 端到端成本行（挂进 `/crsi stats` 的 RSI Tax 段）。
 * 没有测量记录时返回空数组（RSI Tax 段自己会说「暂无记录」）。
 */
export function formatEndToEndCostLines(cost: EndToEndCostSummary): string[] {
  if (cost.records === 0) return []
  const lines: string[] = []
  if (cost.tokensPerImproved !== null) {
    const missing =
      cost.improvedWithoutEndToEnd > 0
        ? `；另有 ${cost.improvedWithoutEndToEnd} 次 improved 缺端到端读数，未计入`
        : ''
    lines.push(
      `💸 端到端每次 improved 的 token: ${cost.tokensPerImproved.toLocaleString()}（合计 ${cost.endToEndTotalTokens.toLocaleString()} ÷ ${cost.endToEndImproved} 次带端到端读数的 improved${missing}；测量两臂 + 预筛 + 提案产出 + 判题）`,
    )
  } else if (cost.improvedWithoutEndToEnd > 0) {
    lines.push(
      `💸 端到端每次 improved 的 token: 未测得（${cost.improvedWithoutEndToEnd} 次 improved 缺端到端 token 读数）`,
    )
  } else {
    lines.push(
      '💸 端到端每次 improved 的 token: 暂无（0 次带端到端读数的 improved —— 未测得 ≠ 便宜）',
    )
  }
  lines.push(
    `   分量（缺席按未测得、不补 0；端到端完整读数 ${cost.endToEndRecords}/${cost.records} 条）: ` +
      [
        formatTally('测量两臂', cost.measurement),
        formatTally('预筛', cost.screen),
        formatTally('提案产出', cost.proposal),
        formatTally('判题', cost.judge),
      ].join(' · '),
  )
  return lines
}

export interface PolicyAmortizationSummary {
  /** 政策获取（提案产出）token 合计：去重后的决定 ∪ 测量记录上已报的 proposalTokens。 */
  acquisitionTokens: number
  acquisitionReported: number
  acquisitionUnmeasured: number
  /** 部署数 = 去重测量记录数。 */
  deployments: number
  /** acquisitionTokens ÷ deployments；无部署或 0 条已报 ⇒ null（未测得，不是 0）。 */
  amortizedPerDeployment: number | null
}

/**
 * 政策获取成本摊销（RSI-Kernel 2612.33075 的等预算记账，只读）：
 * 论文把策略学习成本（全量开发搜索 + 规则合成）在部署前一次性计入预算，并摊到每次部署上
 * （16M ÷ 两次部署 = 8M 每次）；这里把 CRSI 的「政策获取」取成提案产出 token
 * （proposalTokens，含被闸门拒绝的提案），除以测量记录数给出每次部署的摊销读数。
 * 缺席按未测得、不补 0；只读、不进任何判定。
 */
export function summarizePolicyAmortization(input: {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
}): PolicyAmortizationSummary {
  const recs = dedupeLatestById(input.records)
  const decisions = dedupeLatestById(input.decisions)
  const recById = new Map(recs.map((r) => [r.id, r]))
  const decById = new Map(decisions.map((d) => [d.id, d]))
  const ids = new Set([...decisions.map((d) => d.id), ...recs.map((r) => r.id)])
  let acquisitionTokens = 0
  let acquisitionReported = 0
  let acquisitionUnmeasured = 0
  for (const id of ids) {
    const p = recById.get(id)?.proposalTokens ?? decById.get(id)?.proposalTokens
    if (p === undefined) acquisitionUnmeasured++
    else {
      acquisitionTokens += p
      acquisitionReported++
    }
  }
  const deployments = recs.length
  return {
    acquisitionTokens,
    acquisitionReported,
    acquisitionUnmeasured,
    deployments,
    amortizedPerDeployment:
      deployments > 0 && acquisitionReported > 0
        ? Math.round(acquisitionTokens / deployments)
        : null,
  }
}

/** 政策获取成本摊销行（挂进 RSI Tax 段，只读）。 */
export function formatPolicyAmortizationLine(a: PolicyAmortizationSummary): string {
  if (a.acquisitionReported === 0) {
    return (
      `📉 政策获取成本摊销（只读 · RSI-Kernel 等预算记账）: 未测得` +
      `（0 条提案 token 读数 / ${a.acquisitionUnmeasured} 条未测；未测得 ≠ 免费）`
    )
  }
  const per =
    a.amortizedPerDeployment === null
      ? '未测得'
      : `${a.amortizedPerDeployment.toLocaleString()} token`
  return (
    `📉 政策获取成本摊销（只读 · RSI-Kernel 等预算记账）: 获取 ${a.acquisitionTokens.toLocaleString()} token` +
    `（${a.acquisitionReported} 条已报 / ${a.acquisitionUnmeasured} 条未测）` +
    ` ÷ ${a.deployments} 次测量部署 ⇒ 每次约 ${per}（未报按未测得、不补 0；不是裁定）`
  )
}

const MAX_LISTED_FAILURES = 10

/** `/crsi stats` 的「提案漏斗」只读段。 */
export function renderProposalFunnelReport(summary: ProposalFunnelSummary): string {
  const { stages, failures, endToEndCost } = summary
  const lines: string[] = ['### 提案漏斗（只读 · 不进任何 verdict / 闸门）']
  lines.push(
    `阶段: 闸门拒绝 ${stages.gateRejected} · 人类拒绝 ${stages.humanRejected} · 人类批准 ${stages.humanApproved}（已合并 ${stages.humanMerged} · 合并失败 ${stages.humanMergeFailed}）· 预筛跳过 ${stages.cascadeSkippedFailed + stages.cascadeSkippedUnmeasured} · inconclusive ${stages.inconclusive} · regressed ${stages.regressed} · improved ${stages.improved}`,
  )
  if (stages.gateRejected === 0) {
    lines.push('闸门拒绝分类: 无')
  } else {
    const parts = GATE_REJECTION_CATEGORIES.filter((c) => stages.gateRejectedByCategory[c] > 0).map(
      (c) => `${c} ${stages.gateRejectedByCategory[c]}`,
    )
    lines.push(`闸门拒绝分类: ${parts.join(' · ')}`)
  }

  const inv = failures.invalidNoCredit
  lines.push(
    `- invalid/no-credit: ${inv.total}（闸门拒绝 ${inv.gateRejected} + 预筛判废 ${inv.cascadeScreened}` +
      (inv.cascadeUnmeasured > 0
        ? `；另有预筛未测得/仪器故障 ${inv.cascadeUnmeasured} 未计入`
        : '') +
      '）',
  )
  const vog = failures.visibleOnlyGain
  if (vog.count === 0) {
    lines.push(
      '- visible-only gain: 0 轮（泛化台账里没有「可见池增益 > 0 且留出池增益 ≤ 0」的读数 —— 缺 holdout 读数不判）',
    )
  } else {
    const skills = vog.skills
      .slice(0, MAX_LISTED_FAILURES)
      .map((s) => `${s.skillName} ${s.count}`)
      .join(' · ')
    const more =
      vog.skills.length > MAX_LISTED_FAILURES
        ? ` … 另有 ${vog.skills.length - MAX_LISTED_FAILURES} 个 skill`
        : ''
    lines.push(`- visible-only gain: ${vog.count} 轮（${skills}${more}）`)
  }
  lines.push(
    `- no-gain-after-long-run（方向台账已结束、≥ ${FUNNEL_LONG_RUN_MIN_ATTEMPTS} 次尝试、0 improved）: ${failures.noGainAfterLongRun.length} 个` +
      (failures.openZeroGain > 0
        ? `（另有 ${failures.openZeroGain} 个在途 open 方向，不算失败）`
        : ''),
  )
  for (const f of failures.noGainAfterLongRun.slice(0, MAX_LISTED_FAILURES)) {
    lines.push(formatFailureLine(f))
  }
  if (failures.noGainAfterLongRun.length > MAX_LISTED_FAILURES) {
    lines.push(`  … 另有 ${failures.noGainAfterLongRun.length - MAX_LISTED_FAILURES} 个未列出`)
  }
  lines.push(
    `- early-stop（方向台账已结束、< ${FUNNEL_LONG_RUN_MIN_ATTEMPTS} 次尝试即放弃、0 improved）: ${failures.earlyStop.length} 个`,
  )
  for (const f of failures.earlyStop.slice(0, MAX_LISTED_FAILURES)) {
    lines.push(formatFailureLine(f))
  }
  if (failures.earlyStop.length > MAX_LISTED_FAILURES) {
    lines.push(`  … 另有 ${failures.earlyStop.length - MAX_LISTED_FAILURES} 个未列出`)
  }
  lines.push(
    `端到端成本：${endToEndCost.endToEndRecords}/${endToEndCost.records} 条测量有完整读数（见 RSI Tax 段）。`,
  )
  lines.push(
    '只读说明：失败模式只描述台账里已发生的事；token 缺席记未测得、不补 0；判题 = 冻结本地测试（0 token）。',
  )
  return lines.join('\n')
}
