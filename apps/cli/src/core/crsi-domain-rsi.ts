/**
 * 领域 RSI 四判据 + 经验资产 KPI（贴文/调研 2607.07663、2507.21046）——
 * 只读、确定性；不进任何 verdict / 闸门 / 试用期。
 *
 * 四判据：
 *   1. 改进对象是系统自身（资产文件，不是当前回答）；
 *   2. 改进持久化并可复用（已合并资产被后续尝试再次使用）；
 *   3. 下一轮改进更便宜或更准（handoff 读数 + 单位改进成本）；
 *   4. 收益可独立复现且不牺牲旧能力（留出集读数 + regressed/broken 检查）。
 *
 * 三项 KPI（贴文：考核不能只看任务分数）：
 *   - 技能/资产复用率：已合并资产路径中被后续同路径尝试复用的比例（台账代理）；
 *   - 失败案例复用率：失败机制中已产出 improved/merged 结果的比例（台账代理）；
 *   - 单位改进成本：端到端 token ÷ improved（复用 crsi-funnel 的严格口径）。
 *
 * 纪律：证据缺席记 `unmeasured`，无分母的比率记 null，不补 0。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { FailureMap } from './crsi-failure-map'
import type { EndToEndCostSummary } from './crsi-funnel'
import { summarizeEndToEndCost } from './crsi-funnel'
import {
  classifyComponentBucket,
  classifyComponents,
  type ComponentBucket,
} from './crsi-component-attribution'

export type DomainRsiCriterionId =
  'self-target' | 'persisted-reusable' | 'next-round-improves' | 'independent-no-regression'

export type DomainRsiCriterionStatus = 'met' | 'partial' | 'unmeasured'

export interface DomainRsiCriterion {
  id: DomainRsiCriterionId
  label: string
  status: DomainRsiCriterionStatus
  evidence: string
}

export interface AssetReuseKpi {
  mergedAssets: number
  reusedAssets: number
  /** 合并后针对同一路径的复用事件（按 attempt id + path 去重）。 */
  reuseEvents: number
  /** reusedAssets / mergedAssets；无合并资产 ⇒ null（未测得，不是 0）。 */
  rate: number | null
}

export interface FailureCaseReuseKpi {
  mechanisms: number
  capturedMechanisms: number
  /** capturedMechanisms / mechanisms；无机制 ⇒ null（未测得，不是 0）。 */
  rate: number | null
}

export interface DomainRsiKpis {
  assetReuse: AssetReuseKpi
  failureCaseReuse: FailureCaseReuseKpi
  unitImprovementCost: EndToEndCostSummary
}

export interface DomainRsiVerifierProfile {
  records: number
  executableTestRecords: number
  judgeVersions: string[]
  /** 当前裁定器强度档（贴文：可执行测试强于 rubric/评分模型/内在自评）。 */
  tier: 'executable-test' | 'unmeasured'
}

export interface DomainRsiLayerProfile {
  mergedDecisions: Record<ComponentBucket, number>
  measuredRecords: Record<ComponentBucket, number>
}

export interface DomainRsiReport {
  criteria: DomainRsiCriterion[]
  kpis: DomainRsiKpis
  verifier: DomainRsiVerifierProfile
  layers: DomainRsiLayerProfile
}

export interface DomainRsiInput {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  failureMap?: FailureMap
  handoffs?: ReadonlyArray<{ aggregate: { verdict: string } }>
  generalization?: ReadonlyArray<{ gap: number | null }>
}

function emptyBuckets(): Record<ComponentBucket, number> {
  return { prompt: 0, memory: 0, skill: 0, harness: 0, mixed: 0, unknown: 0 }
}

function pct(rate: number | null): string {
  return rate === null ? '未测得' : `${(rate * 100).toFixed(1)}%`
}

function mechanismCaptured(mechanism: FailureMap['mechanisms'][number]): boolean {
  return mechanism.sources.some(
    (s) =>
      (s.kind === 'improvement' && s.detail === 'improved') ||
      (s.kind === 'decision' && s.detail === 'approved/merged'),
  )
}

function computeAssetReuse(records: ImprovementRecord[], decisions: CrsiDecision[]): AssetReuseKpi {
  const merged = decisions.filter((d) => d.decision === 'approved' && d.outcome === 'merged')
  const firstMergeAt = new Map<string, string>()
  for (const d of merged) {
    const path = d.filePath?.trim()
    if (!path) continue
    const existing = firstMergeAt.get(path)
    if (!existing || d.timestamp < existing) firstMergeAt.set(path, d.timestamp)
  }
  const mergedAssets = firstMergeAt.size
  if (mergedAssets === 0) {
    return { mergedAssets: 0, reusedAssets: 0, reuseEvents: 0, rate: null }
  }

  const eventKeys = new Set<string>()
  const reusedPaths = new Set<string>()
  const noteEvent = (id: string, timestamp: string, paths: Iterable<string>): void => {
    for (const raw of paths) {
      const path = raw.trim()
      if (!path) continue
      const mergeAt = firstMergeAt.get(path)
      if (!mergeAt || timestamp <= mergeAt) continue
      eventKeys.add(`${id}\0${path}`)
      reusedPaths.add(path)
    }
  }
  for (const r of records) {
    noteEvent(r.id, r.timestamp, r.changeSet ?? [])
  }
  for (const d of decisions) {
    if (d.filePath) noteEvent(d.id, d.timestamp, [d.filePath])
  }

  return {
    mergedAssets,
    reusedAssets: reusedPaths.size,
    reuseEvents: eventKeys.size,
    rate: reusedPaths.size / mergedAssets,
  }
}

function computeFailureCaseReuse(failureMap?: FailureMap): FailureCaseReuseKpi {
  const mechanisms = failureMap?.mechanisms ?? []
  if (mechanisms.length === 0) {
    return { mechanisms: 0, capturedMechanisms: 0, rate: null }
  }
  const captured = mechanisms.filter(mechanismCaptured).length
  return {
    mechanisms: mechanisms.length,
    capturedMechanisms: captured,
    rate: captured / mechanisms.length,
  }
}

function computeLayers(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): DomainRsiLayerProfile {
  const mergedDecisions = emptyBuckets()
  for (const d of decisions) {
    if (d.decision !== 'approved' || d.outcome !== 'merged') continue
    const bucket = classifyComponentBucket(
      classifyComponents({ ...(d.filePath ? { filePath: d.filePath } : {}), origin: d.origin }),
    )
    mergedDecisions[bucket] += 1
  }
  const measuredRecords = emptyBuckets()
  for (const r of records) {
    const bucket = classifyComponentBucket(
      classifyComponents({ changeSet: r.changeSet, origin: r.origin }),
    )
    measuredRecords[bucket] += 1
  }
  return { mergedDecisions, measuredRecords }
}

function renderBuckets(b: Record<ComponentBucket, number>): string {
  return (['prompt', 'memory', 'skill', 'harness', 'mixed', 'unknown'] as const)
    .map((k) => `${k} ${b[k]}`)
    .join(' · ')
}

/** 计算领域 RSI 四判据 + 三项 KPI。纯函数、只读、不读盘。 */
export function computeDomainRsiReport(input: DomainRsiInput): DomainRsiReport {
  const records = input.records
  const decisions = input.decisions
  const assetReuse = computeAssetReuse(records, decisions)
  const failureCaseReuse = computeFailureCaseReuse(input.failureMap)
  const unitCost = summarizeEndToEndCost(records)

  const mergedDecisions = decisions.filter(
    (d) => d.decision === 'approved' && d.outcome === 'merged',
  )
  const mergedWithPath = mergedDecisions.filter((d) => (d.filePath ?? '').trim().length > 0)
  const uniqueMergedPaths = new Set(mergedWithPath.map((d) => d.filePath!.trim()))

  const selfTarget: DomainRsiCriterion =
    mergedWithPath.length > 0
      ? {
          id: 'self-target',
          label: '对象是系统自身',
          status: 'met',
          evidence: `已合并 ${mergedWithPath.length} 条系统资产改动（${uniqueMergedPaths.size} 个路径）`,
        }
      : decisions.length > 0 || records.length > 0
        ? {
            id: 'self-target',
            label: '对象是系统自身',
            status: 'partial',
            evidence: `有 ${decisions.length} 条决定 / ${records.length} 条测量记录，但 0 条已合并系统资产改动`,
          }
        : {
            id: 'self-target',
            label: '对象是系统自身',
            status: 'unmeasured',
            evidence: '无决定/测量记录（未测得）',
          }

  const persistedReusable: DomainRsiCriterion =
    assetReuse.mergedAssets === 0
      ? {
          id: 'persisted-reusable',
          label: '持久化并可复用',
          status: 'unmeasured',
          evidence: '无可判定的已合并资产路径（未测得）',
        }
      : assetReuse.reusedAssets > 0
        ? {
            id: 'persisted-reusable',
            label: '持久化并可复用',
            status: 'met',
            evidence: `已合并 ${assetReuse.mergedAssets} 个资产路径，其中 ${assetReuse.reusedAssets} 个被后续同路径尝试复用（复用率 ${pct(assetReuse.rate)}）`,
          }
        : {
            id: 'persisted-reusable',
            label: '持久化并可复用',
            status: 'partial',
            evidence: `已合并 ${assetReuse.mergedAssets} 个资产路径，尚无合并后的同路径尝试（复用率 0.0%）`,
          }

  const handoffTotal = input.handoffs?.length ?? 0
  const handoffBetter = input.handoffs?.filter((h) => h.aggregate.verdict === 'better').length ?? 0
  const costText =
    unitCost.tokensPerImproved === null
      ? '单位改进成本未测得'
      : `单位改进成本 ${unitCost.tokensPerImproved.toLocaleString()} token/improved`
  const nextRound: DomainRsiCriterion =
    handoffTotal === 0
      ? {
          id: 'next-round-improves',
          label: '下一轮改进更便宜/更准',
          status: 'unmeasured',
          evidence: `handoff 无记录（未测得）；${costText}`,
        }
      : handoffBetter > 0
        ? {
            id: 'next-round-improves',
            label: '下一轮改进更便宜/更准',
            status: 'met',
            evidence: `handoff ${handoffTotal} 条，better ${handoffBetter} 条；${costText}`,
          }
        : {
            id: 'next-round-improves',
            label: '下一轮改进更便宜/更准',
            status: 'partial',
            evidence: `handoff ${handoffTotal} 条，better 0 条；${costText}`,
          }

  const genTotal = input.generalization?.length ?? 0
  const genMeasured = input.generalization?.filter((g) => g.gap !== null).length ?? 0
  const regressedRecords = records.filter((r) => r.verdict === 'regressed').length
  const brokenRecords = records.filter((r) => (r.brokenTasks?.length ?? 0) > 0).length
  const independent: DomainRsiCriterion =
    records.length === 0 && genMeasured === 0
      ? {
          id: 'independent-no-regression',
          label: '独立可复现且不牺牲旧能力',
          status: 'unmeasured',
          evidence: '无测量/留出集读数（未测得）',
        }
      : genMeasured > 0 && regressedRecords === 0 && brokenRecords === 0
        ? {
            id: 'independent-no-regression',
            label: '独立可复现且不牺牲旧能力',
            status: 'met',
            evidence: `独立留出集读数 ${genMeasured}/${genTotal} 条可计；regressed 0 · broken 0`,
          }
        : genMeasured > 0
          ? {
              id: 'independent-no-regression',
              label: '独立可复现且不牺牲旧能力',
              status: 'partial',
              evidence: `独立留出集读数 ${genMeasured}/${genTotal} 条可计；但存在回归信号：regressed ${regressedRecords} · broken ${brokenRecords}`,
            }
          : {
              id: 'independent-no-regression',
              label: '独立可复现且不牺牲旧能力',
              status: 'partial',
              evidence: `仅有 gate/测量读数 ${records.length} 条，缺独立留出集可计读数（${genTotal} 条记录 / 0 可计）`,
            }

  const executableTestRecords = records.filter(
    (r) =>
      Array.isArray(r.baselineScores) &&
      r.baselineScores.length > 0 &&
      Array.isArray(r.postScores) &&
      r.postScores.length > 0,
  ).length
  const judgeVersions = [
    ...new Set(records.map((r) => r.judge).filter((v): v is string => typeof v === 'string')),
  ].sort()

  return {
    criteria: [selfTarget, persistedReusable, nextRound, independent],
    kpis: {
      assetReuse,
      failureCaseReuse,
      unitImprovementCost: unitCost,
    },
    verifier: {
      records: records.length,
      executableTestRecords,
      judgeVersions,
      tier: executableTestRecords > 0 ? 'executable-test' : 'unmeasured',
    },
    layers: computeLayers(records, decisions),
  }
}

/** 渲染 `/crsi stats` 只读段（无判定、无闸门、不补 0）。 */
export function renderDomainRsiReport(report: DomainRsiReport): string {
  const { assetReuse, failureCaseReuse, unitImprovementCost: cost } = report.kpis
  const lines: string[] = [
    '### 🧭 领域 RSI 四判据与经验资产 KPI（只读 · 未判定 · 不进任何闸门）',
    '判据（贴文：对象是自身 / 持久可复用 / 下一轮更便宜更准 / 独立可复现且不退化）:',
    ...report.criteria.map((c) => `- [${c.status}] ${c.label} — ${c.evidence}`),
    'KPI:',
    assetReuse.rate === null
      ? '- 技能/资产复用率: 未测得（无可判定的已合并资产路径；复用事件 0）'
      : `- 技能/资产复用率: ${assetReuse.reusedAssets}/${assetReuse.mergedAssets} = ${pct(assetReuse.rate)}（台账代理：已合并路径被后续同路径尝试复用的比例；复用事件 ${assetReuse.reuseEvents}）`,
    failureCaseReuse.rate === null
      ? '- 失败案例复用率: 未测得（无失败机制）'
      : `- 失败案例复用率: ${failureCaseReuse.capturedMechanisms}/${failureCaseReuse.mechanisms} = ${pct(failureCaseReuse.rate)}（台账代理：失败机制已链接 improved 记录 / merged 决定的比例；仅沉淀 lesson 不算复用）`,
  ]
  if (cost.tokensPerImproved !== null) {
    lines.push(
      `- 单位改进成本: ${cost.tokensPerImproved.toLocaleString()} token/improved（端到端合计 ${cost.endToEndTotalTokens.toLocaleString()} ÷ ${cost.endToEndImproved} 次带端到端读数的 improved）`,
    )
  } else {
    lines.push(
      `- 单位改进成本: 未测得（端到端完整读数 ${cost.endToEndRecords}/${cost.records} 条；${cost.improvedWithoutEndToEnd} 次 improved 缺端到端读数）`,
    )
  }
  if (report.verifier.tier === 'executable-test') {
    const versions =
      report.verifier.judgeVersions.length > 0
        ? report.verifier.judgeVersions.join(' / ')
        : '未标版本'
    lines.push(
      `验证器强度: 可执行测试（第 2 档；judge ${versions}；${report.verifier.executableTestRecords}/${report.verifier.records} 条带冻结测试分数；裁定不使用内在自评）`,
    )
  } else {
    lines.push('验证器强度: 未测得（无冻结测试分数记录）')
  }
  lines.push(
    `反馈延迟层级（组件归因）: 已合并决定 ${renderBuckets(report.layers.mergedDecisions)}；测量记录 ${renderBuckets(report.layers.measuredRecords)}；模型权重层不在 CRSI 编辑路径（只改文本资产）`,
    '只读领域 RSI 自检：不改判定、不进任何闸门或试用期；无分母的比率/成本记未测得，不补 0。',
  )
  return lines.join('\n')
}
