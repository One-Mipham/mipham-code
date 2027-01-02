/**
 * 策略臂 UCB 诊断（AIDE² 多臂思想，只读 · 不进闸）。
 *
 * 回答「四条可路由机制族各自试了多少、变好多少、探索份额多少」：
 * `lessons` / `rule` / `prose` / `crossover`。人类裁定与闸门拒绝**单列**，
 * 不并入 `tries`（未测量 ≠ 零分）；没有尝试的臂显示「未试」（`null`，不是 0）。
 *
 * 同时给两个读数：
 *   - `wilsonLo`：Wilson 95% 下界 —— **保守排序**用它，低样本不会因 1/1 冲顶；
 *   - `ucb`：UCB1 上界 `mean + sqrt(2·ln N / n)` —— 天然偏爱低样本探索，仅作参考。
 * 两者都不改任何判定或闸门；`--explore` 只读取同一份读数排序可行臂（见 rankExploreArms），
 * 不替人做选择。
 */
import {
  wilsonInterval,
  type CrsiDecision,
  type CrsiProposalOrigin,
  type ImprovementRecord,
} from './improvement-track'

export const STRATEGY_ORIGINS = ['lessons', 'rule', 'prose', 'crossover'] as const
export type StrategyArmOrigin = (typeof STRATEGY_ORIGINS)[number]

/** UCB1 的探索系数（标准写法：sqrt(2·ln N / n)）。 */
export const UCB_EXPLORATION_SCALE = 2
/** 低于该测量次数标「低样本」（与按来源表的 n<5 门槛一致）。 */
export const ARM_LOW_SAMPLE_THRESHOLD = 5

export interface ArmStat {
  origin: StrategyArmOrigin
  /** 实测尝试数（按 id 去重，后写覆盖先写）；被拒/未测提案不并入。 */
  tries: number
  improved: number
  regressed: number
  inconclusive: number
  /** 实测平均奖励 = improved / tries；无尝试 ⇒ null（缺席 ≠ 0）。 */
  meanReward: number | null
  /** 实测尝试占全部策略臂的比例；无任何实测 ⇒ null。 */
  explorationShare: number | null
  /** Wilson 95% 下界（保守读数）；无尝试 ⇒ null。 */
  wilsonLo: number | null
  /** UCB1 上界；无尝试 ⇒ null。低样本的探索奖励会偏高，不用于排序。 */
  ucb: number | null
  humanApproved: number
  humanRejected: number
  gateRejected: number
  lowSample: boolean
}

export interface ArmDiagnostics {
  arms: ArmStat[]
  totalTries: number
  totalImproved: number
  /** 全部策略臂合计 improved / tries；无实测 ⇒ null。 */
  overallImprovedRate: number | null
  /** 保守读数最高（Wilson 下界）的已试臂；无已试臂 ⇒ null。只读参考。 */
  conservativeTop: { origin: StrategyArmOrigin; wilsonLo: number } | null
  /** 无 origin 的旧记录数：不并入任何臂。 */
  missing: { decisions: number; records: number }
  /** 不属于可路由策略臂（pending/manual/integrate）的记录数：单列，不并入 UCB。 */
  nonStrategy: { decisions: number; records: number }
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function isStrategyOrigin(origin: CrsiProposalOrigin): origin is StrategyArmOrigin {
  return (STRATEGY_ORIGINS as readonly string[]).includes(origin)
}

export function computeArmDiagnostics(
  decisions: CrsiDecision[],
  records: ImprovementRecord[],
): ArmDiagnostics {
  const buckets = new Map<StrategyArmOrigin, ArmStat>()
  for (const origin of STRATEGY_ORIGINS) {
    buckets.set(origin, {
      origin,
      tries: 0,
      improved: 0,
      regressed: 0,
      inconclusive: 0,
      meanReward: null,
      explorationShare: null,
      wilsonLo: null,
      ucb: null,
      humanApproved: 0,
      humanRejected: 0,
      gateRejected: 0,
      lowSample: false,
    })
  }

  const missing = { decisions: 0, records: 0 }
  const nonStrategy = { decisions: 0, records: 0 }

  for (const r of dedupeLatestById(records)) {
    if (!r.origin) {
      missing.records++
      continue
    }
    if (!isStrategyOrigin(r.origin)) {
      nonStrategy.records++
      continue
    }
    const arm = buckets.get(r.origin)!
    arm.tries++
    if (r.verdict === 'improved') arm.improved++
    else if (r.verdict === 'regressed') arm.regressed++
    else arm.inconclusive++
  }

  for (const d of dedupeLatestById(decisions)) {
    if (!d.origin) {
      missing.decisions++
      continue
    }
    if (!isStrategyOrigin(d.origin)) {
      nonStrategy.decisions++
      continue
    }
    const arm = buckets.get(d.origin)!
    if (d.source === 'gate') {
      if (d.decision === 'rejected') arm.gateRejected++
      continue
    }
    if (d.decision === 'approved') arm.humanApproved++
    else arm.humanRejected++
  }

  const arms = STRATEGY_ORIGINS.map((o) => buckets.get(o)!)
  const totalTries = arms.reduce((sum, a) => sum + a.tries, 0)
  const totalImproved = arms.reduce((sum, a) => sum + a.improved, 0)

  for (const arm of arms) {
    if (arm.tries === 0) continue
    arm.meanReward = arm.improved / arm.tries
    arm.explorationShare = totalTries > 0 ? arm.tries / totalTries : null
    arm.wilsonLo = wilsonInterval(arm.improved, arm.tries).lo
    const bonus =
      totalTries > 1 ? Math.sqrt((UCB_EXPLORATION_SCALE * Math.log(totalTries)) / arm.tries) : 0
    arm.ucb = arm.meanReward + bonus
    arm.lowSample = arm.tries < ARM_LOW_SAMPLE_THRESHOLD
  }

  let conservativeTop: ArmDiagnostics['conservativeTop'] = null
  for (const arm of arms) {
    if (arm.tries === 0 || arm.wilsonLo === null) continue
    if (
      !conservativeTop ||
      arm.wilsonLo > conservativeTop.wilsonLo ||
      (arm.wilsonLo === conservativeTop.wilsonLo &&
        arm.tries > (buckets.get(conservativeTop.origin)?.tries ?? 0))
    ) {
      conservativeTop = { origin: arm.origin, wilsonLo: arm.wilsonLo }
    }
  }

  return {
    arms,
    totalTries,
    totalImproved,
    overallImprovedRate: totalTries > 0 ? totalImproved / totalTries : null,
    conservativeTop,
    missing,
    nonStrategy,
  }
}

function num(n: number | null, digits = 3): string {
  return n === null ? '—' : n.toFixed(digits)
}

export function renderArmDiagnostics(d: ArmDiagnostics): string {
  const lines: string[] = [
    '',
    '### 策略臂 UCB 诊断（只读 · 不进闸）',
    '',
    '说明: 只统计实测尝试（按 id 去重）；人类拒绝 / 闸门拒绝单列、不并入尝试；未试臂显示「未试」（缺席 ≠ 0）。UCB 上界低样本会天然偏高，保守排序看 Wilson 下界；本段不改判定或闸门；--explore 用同一读数排序可行臂。',
    '',
    '| 臂 | 尝试 | improved | regressed | inconclusive | 均值奖励 | 探索份额 | Wilson 下界 | UCB 上界 | 人类批/拒 | 闸门拒 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const a of d.arms) {
    if (a.tries === 0) {
      lines.push(
        `| ${a.origin} | 0（未试） | — | — | — | — | — | — | — | ${a.humanApproved}/${a.humanRejected} | ${a.gateRejected} |`,
      )
      continue
    }
    const tries = a.lowSample ? `${a.tries} ⚠️低样本` : String(a.tries)
    lines.push(
      `| ${a.origin} | ${tries} | ${a.improved} | ${a.regressed} | ${a.inconclusive} | ${num(a.meanReward)} | ${num(a.explorationShare)} | ${num(a.wilsonLo)} | ${num(a.ucb)} | ${a.humanApproved}/${a.humanRejected} | ${a.gateRejected} |`,
    )
  }
  if (d.totalTries === 0) {
    lines.push('', '尚无策略臂实测记录（未测得；缺席 ≠ 0，不自动推荐）。')
  } else {
    lines.push(
      '',
      `策略臂合计实测 ${d.totalTries} 次 · improved ${d.totalImproved}（总体改进率 ${num(d.overallImprovedRate)}）`,
    )
    lines.push(
      d.conservativeTop
        ? `保守读数最高（Wilson 下界）: ${d.conservativeTop.origin}（${num(d.conservativeTop.wilsonLo)}）—— 只读参考，不改路由`
        : '保守读数: 未测得',
    )
  }
  lines.push(
    `无来源记录：决定 ${d.missing.decisions} 条、测量 ${d.missing.records} 条（不并入任何臂）；非策略臂（pending/manual/integrate）：决定 ${d.nonStrategy.decisions} 条、测量 ${d.nonStrategy.records} 条（不计入 UCB）`,
  )
  return lines.join('\n')
}

export interface ExploreArmRank {
  origin: StrategyArmOrigin
  /** Wilson 95% 下界；未试臂为 null（按 0 参与保守排序）。 */
  wilsonLo: number | null
  /** 实测尝试占全部策略臂的比例；未试臂为 null（按 0 = 最缺探索参与排序）。 */
  explorationShare: number | null
  tries: number
}

/**
 * `--explore` 的可行臂排序：Wilson 下界降序（只在低样本不会 1/1 冲顶）+ 探索份额升序
 * （同下界时优先更少被试的臂）；再平局保持传入的固定顺序（lessons → rule → prose → crossover）。
 * 只读，不改任何判定/闸门。
 */
export function rankExploreArms(
  origins: readonly StrategyArmOrigin[],
  diagnostics: ArmDiagnostics,
): ExploreArmRank[] {
  const byOrigin = new Map(diagnostics.arms.map((a) => [a.origin, a] as const))
  const order = new Map(origins.map((o, i) => [o, i] as const))
  return origins
    .map((origin): ExploreArmRank => {
      const stat = byOrigin.get(origin)
      return {
        origin,
        wilsonLo: stat?.wilsonLo ?? null,
        explorationShare: stat?.explorationShare ?? null,
        tries: stat?.tries ?? 0,
      }
    })
    .sort((a, b) => {
      const loDiff = (b.wilsonLo ?? 0) - (a.wilsonLo ?? 0)
      if (loDiff !== 0) return loDiff
      const shareDiff = (a.explorationShare ?? 0) - (b.explorationShare ?? 0)
      if (shareDiff !== 0) return shareDiff
      return (order.get(a.origin) ?? 0) - (order.get(b.origin) ?? 0)
    })
}
