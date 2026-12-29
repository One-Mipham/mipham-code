/**
 * CoEvo-RSI 体验路由 / 共进化只读诊断 —— 永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文《CoEvo-RSI: A Recursive Self-Improvement Framework for Long-Horizon
 * Model–Harness Co-Evolution》（arXiv 2612.06756）指出：模型与 harness 必须一起
 * 进化，但有两种典型死法：
 *   1. 冲突适应（conflict adaptation）：把全部轨迹经验同时喂给两边，两边各自
 *      适配，互相拆掉对方刚建好的适配；
 *   2. 错位（misalignment）：用固定规则路由经验（例如失败一律归 harness），可失败
 *      的责任会随训练漂移，路由慢慢失准。
 * 经验（rollout）稀缺：喂错对象不只浪费，还会主动制造互绊。
 *
 * 本仓模型权重冻结、不能训练，故把「经验接受方」落成两根轴：
 *   - `model`：直接进入冻结模型上下文的适配层（Prompt / Memory / Skill，沿用
 *     跨组件归因的确定性路径分类）；
 *   - `harness`：确定性运行时结构（源码 / 受管理规则 / 配置等组件 Harness）；
 *   - `both`：同一次编辑同时改两边（同一份经验同时喂给两个接受方，冲突风险）；
 *   - `unknown`：路径与 origin 都不足以判定（未测得，不补默认值）。
 *
 * 读数全部只读、观察性：
 *   - 各接受方 attempts / improved / regressed / inconclusive / 均值 Δ / token；
 *   - 冲突适应：both 编辑、同一 problemKey 被路由到两边的共享经验、同一 skill
 *     跨接受方转场与「先 improved 后 regressed」互绊候选（对比同接受方转场）；
 *   - 错位：固定规则 `routeFailure` 判 `model-bound` 后同一 skill 后续又出现
 *     improved（规则与后续证据矛盾），以及各接受方最近窗口收益对比（drift 候选）。
 */
import { classifyComponents, type ComponentKind } from './crsi-component-attribution'
import { routeFailure } from './failure-routing'
import type {
  CrsiDecision,
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'

export type CoevolutionRecipient = 'model' | 'harness' | 'both' | 'unknown'

export const COEVOLUTION_RECIPIENTS: readonly CoevolutionRecipient[] = [
  'model',
  'harness',
  'both',
  'unknown',
]

/** 每个接受方最近窗口大小（drift 读数用）。 */
export const DRIFT_TRAILING_WINDOW = 3

const MODEL_FACING_COMPONENTS: ReadonlySet<ComponentKind> = new Set(['prompt', 'memory', 'skill'])

/** 组件集合 ⇒ 经验接受方（确定性；空集合 ⇒ unknown，不补默认值）。 */
export function classifyCoevolutionRecipient(components: ComponentKind[]): CoevolutionRecipient {
  if (components.length === 0) return 'unknown'
  const hasModel = components.some((c) => MODEL_FACING_COMPONENTS.has(c))
  const hasHarness = components.includes('harness')
  if (hasModel && hasHarness) return 'both'
  return hasHarness ? 'harness' : 'model'
}

export interface CoevolutionRouteRow {
  id: string
  skillName: string
  timestamp: string
  recipient: CoevolutionRecipient
  components: ComponentKind[]
  problemKey?: string
  origin?: CrsiProposalOrigin
  verdict: ImprovementVerdict
  deltaMean: number
  /** 两臂测量 token 合计；缺席 = 未测得（不补 0）。 */
  tokens: number | null
}

export interface RecipientStats {
  attempts: number
  improved: number
  regressed: number
  inconclusive: number
  improvedRate: number | null
  meanDelta: number | null
  tokenMeasuredAttempts: number
  tokenUnmeasuredAttempts: number
  totalTokens: number | null
}

export interface TransitionSummary {
  total: number
  improved: number
  regressed: number
  inconclusive: number
  regressionRate: number | null
  /** 前一次 improved、这一次 regressed（互绊候选计数）。 */
  improvedThenRegressed: number
}

export interface SharedExperienceKey {
  problemKey: string
  recordIds: string[]
  recipients: ('model' | 'harness')[]
}

export interface InterferenceCandidate {
  previousId: string
  recordId: string
  skillName: string
  from: 'model' | 'harness'
  to: 'model' | 'harness'
}

export interface CoevolutionConflict {
  /** 同次编辑同时改两边（recipient = both）。 */
  sharedEdits: CoevolutionRouteRow[]
  /** 同一 problemKey 被路由到 model 与 harness 两边的共享经验。 */
  sharedExperienceKeys: SharedExperienceKey[]
  transitions: {
    sameRecipient: TransitionSummary
    crossRecipient: TransitionSummary
  }
  /** 跨接受方且前一次 improved、这一次 regressed 的互绊候选（只读观察性）。 */
  interferenceCandidates: InterferenceCandidate[]
}

export interface RecipientDrift {
  attempts: number
  earlierAttempts: number
  earlierImprovedRate: number | null
  trailingAttempts: number
  trailingImprovedRate: number | null
}

export interface CoevolutionMisalignment {
  /** 可计算 routeFailure 的记录数（缺两臂失败构成 = 未测得）。 */
  routableRecords: number
  /** routeFailure 判 model-bound 的记录数。 */
  modelBoundRoutes: number
  /** 判 model-bound 后，同一 skill 后续又出现 improved 的记录对。 */
  contradictions: Array<{ recordId: string; skillName: string; laterImprovedId: string }>
  drift: {
    model: RecipientDrift
    harness: RecipientDrift
    /** 任一侧最近窗口无记录 ⇒ null（未测得）。 */
    candidate: boolean | null
    reason?: string
  }
}

export interface CoevolutionReport {
  rows: CoevolutionRouteRow[]
  byRecipient: Record<CoevolutionRecipient, RecipientStats>
  decisionCounts: Record<CoevolutionRecipient, number> | null
  conflict: CoevolutionConflict
  misalignment: CoevolutionMisalignment
  measured: boolean
  reason?: string
}

function emptyStats(): RecipientStats {
  return {
    attempts: 0,
    improved: 0,
    regressed: 0,
    inconclusive: 0,
    improvedRate: null,
    meanDelta: null,
    tokenMeasuredAttempts: 0,
    tokenUnmeasuredAttempts: 0,
    totalTokens: null,
  }
}

function emptyRecipients<T>(make: () => T): Record<CoevolutionRecipient, T> {
  return {
    model: make(),
    harness: make(),
    both: make(),
    unknown: make(),
  }
}

function emptyTransition(): TransitionSummary {
  return {
    total: 0,
    improved: 0,
    regressed: 0,
    inconclusive: 0,
    regressionRate: null,
    improvedThenRegressed: 0,
  }
}

function sumReportedTokens(r: ImprovementRecord): number | null {
  const arrays: number[][] = []
  if (Array.isArray(r.baselineTokens)) arrays.push(r.baselineTokens)
  if (Array.isArray(r.postTokens)) arrays.push(r.postTokens)
  if (arrays.length === 0) return null
  let total = 0
  let seen = 0
  for (const arr of arrays) {
    for (const v of arr) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        total += v
        seen += 1
      }
    }
  }
  return seen > 0 ? total : null
}

function isSingleRecipient(r: CoevolutionRecipient): r is 'model' | 'harness' {
  return r === 'model' || r === 'harness'
}

function routeOf(r: ImprovementRecord) {
  return routeFailure(r.baselineComposition, r.postComposition, {
    ...(r.fixedSeparated !== undefined ? { fixedSeparated: r.fixedSeparated.length } : {}),
    ...(r.brokenSeparated !== undefined ? { brokenSeparated: r.brokenSeparated.length } : {}),
    nullModelGateFailed: r.nullModelGate === 'failed',
  })
}

function computeTransitions(rows: CoevolutionRouteRow[]) {
  const bySkill = new Map<string, CoevolutionRouteRow[]>()
  for (const row of rows) {
    if (!row.skillName) continue
    const arr = bySkill.get(row.skillName) ?? []
    arr.push(row)
    bySkill.set(row.skillName, arr)
  }
  const same = emptyTransition()
  const cross = emptyTransition()
  const interferenceCandidates: InterferenceCandidate[] = []
  for (const skillRows of bySkill.values()) {
    for (let i = 1; i < skillRows.length; i++) {
      const prev = skillRows[i - 1]!
      const curr = skillRows[i]!
      // both/unknown 打断邻接：不是干净的单一接受方转场。
      if (!isSingleRecipient(prev.recipient) || !isSingleRecipient(curr.recipient)) continue
      const bucket = prev.recipient === curr.recipient ? same : cross
      bucket.total += 1
      bucket[curr.verdict] += 1
      if (prev.verdict === 'improved' && curr.verdict === 'regressed') {
        bucket.improvedThenRegressed += 1
        if (bucket === cross) {
          interferenceCandidates.push({
            previousId: prev.id,
            recordId: curr.id,
            skillName: curr.skillName,
            from: prev.recipient,
            to: curr.recipient,
          })
        }
      }
    }
  }
  for (const b of [same, cross]) {
    b.regressionRate = b.total > 0 ? b.regressed / b.total : null
  }
  return { sameRecipient: same, crossRecipient: cross, interferenceCandidates }
}

function sharedExperienceKeys(rows: CoevolutionRouteRow[]): SharedExperienceKey[] {
  const byProblem = new Map<string, { recordIds: string[]; recipients: Set<'model' | 'harness'> }>()
  for (const row of rows) {
    if (!row.problemKey) continue
    if (!isSingleRecipient(row.recipient)) continue
    const entry = byProblem.get(row.problemKey) ?? { recordIds: [], recipients: new Set() }
    entry.recordIds.push(row.id)
    entry.recipients.add(row.recipient)
    byProblem.set(row.problemKey, entry)
  }
  return [...byProblem.entries()]
    .filter(([, entry]) => entry.recipients.has('model') && entry.recipients.has('harness'))
    .map(([problemKey, entry]) => ({
      problemKey,
      recordIds: entry.recordIds,
      recipients: (['model', 'harness'] as const).filter((r) => entry.recipients.has(r)),
    }))
    .sort((a, b) => a.problemKey.localeCompare(b.problemKey))
}

function computeDrift(rows: CoevolutionRouteRow[], recipient: 'model' | 'harness'): RecipientDrift {
  const rs = rows.filter((r) => r.recipient === recipient)
  const trailing = rs.slice(-DRIFT_TRAILING_WINDOW)
  const earlier = rs.slice(0, -DRIFT_TRAILING_WINDOW)
  const rate = (xs: CoevolutionRouteRow[]): number | null =>
    xs.length > 0 ? xs.filter((r) => r.verdict === 'improved').length / xs.length : null
  return {
    attempts: rs.length,
    earlierAttempts: earlier.length,
    earlierImprovedRate: rate(earlier),
    trailingAttempts: trailing.length,
    trailingImprovedRate: rate(trailing),
  }
}

export function classifyCoevolution(input: {
  records: ImprovementRecord[]
  decisions?: CrsiDecision[]
}): CoevolutionReport {
  const rows: CoevolutionRouteRow[] = input.records
    .map((r) => {
      const components = classifyComponents({ changeSet: r.changeSet, origin: r.origin })
      const recipient = classifyCoevolutionRecipient(components)
      return {
        id: r.id,
        skillName: r.skillName,
        timestamp: r.timestamp,
        recipient,
        components,
        ...(r.problemKey ? { problemKey: r.problemKey } : {}),
        ...(r.origin ? { origin: r.origin } : {}),
        verdict: r.verdict,
        deltaMean: r.deltaMean,
        tokens: sumReportedTokens(r),
      }
    })
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  const byRecipient = emptyRecipients(emptyStats)
  const deltaSums = emptyRecipients(() => 0)
  for (const row of rows) {
    const s = byRecipient[row.recipient]
    s.attempts += 1
    s[row.verdict] += 1
    deltaSums[row.recipient] += row.deltaMean
    if (row.tokens === null) {
      s.tokenUnmeasuredAttempts += 1
    } else {
      s.tokenMeasuredAttempts += 1
      s.totalTokens = (s.totalTokens ?? 0) + row.tokens
    }
  }
  for (const recipient of COEVOLUTION_RECIPIENTS) {
    const s = byRecipient[recipient]
    if (s.attempts > 0) {
      s.improvedRate = s.improved / s.attempts
      s.meanDelta = deltaSums[recipient] / s.attempts
    }
  }

  const decisionCounts: Record<CoevolutionRecipient, number> | null = input.decisions
    ? emptyRecipients(() => 0)
    : null
  if (input.decisions && decisionCounts) {
    for (const d of input.decisions) {
      const components = classifyComponents({ filePath: d.filePath, origin: d.origin })
      decisionCounts[classifyCoevolutionRecipient(components)] += 1
    }
  }

  const transitions = computeTransitions(rows)
  const conflict: CoevolutionConflict = {
    sharedEdits: rows.filter((r) => r.recipient === 'both'),
    sharedExperienceKeys: sharedExperienceKeys(rows),
    transitions: {
      sameRecipient: transitions.sameRecipient,
      crossRecipient: transitions.crossRecipient,
    },
    interferenceCandidates: transitions.interferenceCandidates,
  }

  // 错位：固定规则 routeFailure 判 model-bound 后，同一 skill 后续又出现 improved。
  let routableRecords = 0
  let modelBoundRoutes = 0
  const contradictions: Array<{ recordId: string; skillName: string; laterImprovedId: string }> = []
  const routeById = new Map<string, ReturnType<typeof routeOf>>()
  for (const r of input.records) {
    const route = routeOf(r)
    if (route) routableRecords += 1
    routeById.set(r.id, route)
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (routeById.get(row.id)?.route !== 'model-bound') continue
    modelBoundRoutes += 1
    if (!row.skillName) continue
    for (let j = i + 1; j < rows.length; j++) {
      const later = rows[j]!
      if (later.skillName !== row.skillName) continue
      if (later.verdict !== 'improved') continue
      contradictions.push({
        recordId: row.id,
        skillName: row.skillName,
        laterImprovedId: later.id,
      })
      break
    }
  }
  const modelDrift = computeDrift(rows, 'model')
  const harnessDrift = computeDrift(rows, 'harness')
  let candidate: boolean | null = null
  let reason: string | undefined
  if (modelDrift.trailingAttempts === 0 || harnessDrift.trailingAttempts === 0) {
    reason = '任一侧最近窗口无记录（drift 未测得 —— 不补 0）'
  } else if (
    modelDrift.trailingImprovedRate === null ||
    harnessDrift.trailingImprovedRate === null
  ) {
    reason = '最近窗口收益未测得'
  } else {
    candidate =
      (modelDrift.trailingImprovedRate === 0 && harnessDrift.trailingImprovedRate > 0) ||
      (harnessDrift.trailingImprovedRate === 0 && modelDrift.trailingImprovedRate > 0)
  }
  const misalignment: CoevolutionMisalignment = {
    routableRecords,
    modelBoundRoutes,
    contradictions,
    drift: {
      model: modelDrift,
      harness: harnessDrift,
      candidate,
      ...(reason ? { reason } : {}),
    },
  }

  const measured = rows.some((r) => r.recipient !== 'unknown')
  if (rows.length === 0) {
    return {
      rows,
      byRecipient,
      decisionCounts,
      conflict,
      misalignment,
      measured: false,
      reason: '暂无改进记录（CoEvo-RSI 体验路由未测得 —— 缺席 ≠ 0）',
    }
  }
  if (!measured) {
    return {
      rows,
      byRecipient,
      decisionCounts,
      conflict,
      misalignment,
      measured: false,
      reason: '改进记录缺少可分类路径与 origin（CoEvo-RSI 体验路由未测得 —— 不补 0）',
    }
  }
  return { rows, byRecipient, decisionCounts, conflict, misalignment, measured: true }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

function fmtRate(value: number | null): string {
  return value === null ? '未测得' : `${(value * 100).toFixed(1)}%`
}

function recipientLine(recipient: CoevolutionRecipient, s: RecipientStats): string {
  const label =
    recipient === 'model'
      ? 'model 接受方（进入冻结模型上下文的 Prompt/Memory/Skill）'
      : recipient === 'harness'
        ? 'harness 接受方（确定性运行时结构）'
        : recipient === 'both'
          ? 'both（同次编辑两边同时适配）'
          : 'unknown（未测得）'
  const tokenPart =
    s.tokenMeasuredAttempts === 0
      ? 'token 未测得（无 usage 报告，不补 0）'
      : `token 合计 ${s.totalTokens}（${s.tokenMeasuredAttempts} 条已报${
          s.tokenUnmeasuredAttempts > 0 ? `，${s.tokenUnmeasuredAttempts} 条未测得` : ''
        }）`
  return (
    `- ${label}: 尝试 ${s.attempts}（improved ${s.improved} / regressed ${s.regressed} / ` +
    `inconclusive ${s.inconclusive}）· improved 率 ${fmtRate(s.improvedRate)} · gate 均 Δ=${fmt(s.meanDelta)} · ${tokenPart}`
  )
}

function transitionText(label: string, t: TransitionSummary): string {
  return (
    `${label} ${t.total} 次（regressed ${t.regressed} · 回归率 ${fmtRate(t.regressionRate)} · ` +
    `先 improved 后 regressed ${t.improvedThenRegressed} 次）`
  )
}

export function renderCoevolutionReport(report: CoevolutionReport): string {
  const lines = [
    '### 🧬 CoEvo-RSI 体验路由（model-facing vs harness，只读 · 未判定 · 不进任何闸门）',
  ]
  lines.push(
    '说明: CoEvo-RSI（arXiv 2612.06756）指出模型与 harness 共进化时的两种典型死法 —— 冲突适应（同一份轨迹经验同时喂给两边，互相拆掉对方刚建好的适配）与错位（固定规则路由经验，责任随训练漂移后路由失准）；经验稀缺，喂错对象会主动制造互绊。本仓模型权重冻结，故「model 接受方」= 进入冻结模型上下文的适配层（Prompt/Memory/Skill），「harness 接受方」= 确定性运行时结构（源码/受管理规则/配置）；两者同次编辑 = both。读数均为确定性、观察性、只读。',
  )
  if (report.rows.length === 0 || !report.measured) {
    lines.push(`- ${report.reason ?? '未测得'}`)
  }
  if (report.rows.length > 0) {
    const b = report.byRecipient
    lines.push(
      `- 测量记录 ${report.rows.length} 条：model ${b.model.attempts} · harness ${b.harness.attempts} · both ${b.both.attempts} · unknown ${b.unknown.attempts}`,
    )
    for (const recipient of COEVOLUTION_RECIPIENTS) {
      lines.push(recipientLine(recipient, b[recipient]))
    }
  }
  if (report.decisionCounts) {
    const c = report.decisionCounts
    const total = COEVOLUTION_RECIPIENTS.reduce((sum, r) => sum + c[r], 0)
    lines.push(
      `- 决定记录（含未测量/拒绝）${total} 条：model ${c.model} · harness ${c.harness} · both ${c.both} · unknown ${c.unknown}`,
    )
  }

  const conflict = report.conflict
  lines.push(
    `- 冲突适应: 同次编辑同时改两边（both）${conflict.sharedEdits.length} 条${
      conflict.sharedEdits.length > 0
        ? `（${conflict.sharedEdits
            .slice(0, 5)
            .map((r) => r.id)
            .join(
              '、',
            )}${conflict.sharedEdits.length > 5 ? ` …等 ${conflict.sharedEdits.length} 条` : ''}）`
        : ''
    }`,
  )
  if (conflict.sharedExperienceKeys.length > 0) {
    const list = conflict.sharedExperienceKeys
      .slice(0, 5)
      .map((k) => `${k.problemKey}[${k.recordIds.join(',')}]`)
      .join('、')
    const more =
      conflict.sharedExperienceKeys.length > 5
        ? ` …等 ${conflict.sharedExperienceKeys.length} 个`
        : ''
    lines.push(
      `⚠️ 同一 problemKey 被路由到两边的共享经验 ${conflict.sharedExperienceKeys.length} 个（同一份经验喂给两个接受方）：${list}${more}`,
    )
  }
  lines.push(
    `- 接受方转场（同一 skill 相邻记录，both/unknown 打断邻接）: ${transitionText('跨接受方', conflict.transitions.crossRecipient)} vs ${transitionText('同接受方', conflict.transitions.sameRecipient)}（观察性，不推断因果）`,
  )
  if (conflict.interferenceCandidates.length > 0) {
    const list = conflict.interferenceCandidates
      .slice(0, 5)
      .map((c) => `${c.previousId}→${c.recordId}（${c.from}→${c.to}）`)
      .join('、')
    const more =
      conflict.interferenceCandidates.length > 5
        ? ` …等 ${conflict.interferenceCandidates.length} 条`
        : ''
    lines.push(
      `⚠️ 跨接受方互绊候选（先 improved 后 regressed）${conflict.interferenceCandidates.length} 条：${list}${more}`,
    )
  }

  const m = report.misalignment
  if (m.routableRecords === 0) {
    lines.push('- 固定规则错位: 未测得（没有带两臂失败构成的可路由记录 —— 不补 0）')
  } else {
    lines.push(
      `- 固定规则错位: 可路由记录 ${m.routableRecords} 条，routeFailure 判 model-bound ${m.modelBoundRoutes} 条；随后同 skill 又出现 improved（矛盾）${m.contradictions.length} 条`,
    )
    if (m.contradictions.length > 0) {
      const list = m.contradictions
        .slice(0, 5)
        .map((c) => `${c.recordId}→${c.laterImprovedId}（${c.skillName}）`)
        .join('、')
      const more = m.contradictions.length > 5 ? ` …等 ${m.contradictions.length} 条` : ''
      lines.push(
        `⚠️ 固定规则判 model-bound（harness 杠杆预期有限），但同 skill 后续实测 improved（规则与后续证据矛盾，只读观察性）：${list}${more}`,
      )
    }
  }
  const d = m.drift
  const driftLine =
    `- 近期接受方收益（最近 ${DRIFT_TRAILING_WINDOW} 条/接受方）: ` +
    `model ${fmtRate(d.model.trailingImprovedRate)}（n=${d.model.trailingAttempts}，更早 ${fmtRate(d.model.earlierImprovedRate)}，n=${d.model.earlierAttempts}） vs ` +
    `harness ${fmtRate(d.harness.trailingImprovedRate)}（n=${d.harness.trailingAttempts}，更早 ${fmtRate(d.harness.earlierImprovedRate)}，n=${d.harness.earlierAttempts}）`
  lines.push(driftLine)
  if (d.candidate === true) {
    lines.push(
      '⚠️ 固定路由错位候选：一侧近期收益为 0、另一侧 > 0，但固定 origin→接受方映射仍在分配经验（观察性、小样本不作结论）',
    )
  } else if (d.candidate === null) {
    lines.push(`- 近期接受方收益对比: 未测得（${d.reason ?? '数据不足'}）`)
  }
  lines.push(
    '只读：不改判定、不进任何闸门 / 试用期；路径映射为确定性规则，缺路径且 origin 不足以判定 ⇒ unknown（未测得，不补 0）；token 缺席按未测得，不补 0。',
  )
  return lines.join('\n')
}
