import type { FailureComposition } from './task-performance'

/**
 * 一次测量的失败去向。CoEvo-RSI（arXiv 2612.06756）的「model vs harness」在本仓
 * 改成三态：模型外部不可训，能决定的只是「这次该不该为它提案、往哪提案」。
 */
export type FailureRoute = 'harness-fixable' | 'model-bound' | 'instrument'

export interface FailureRouting {
  route: FailureRoute
  /** 行为变化读数（沿用两臂，不另算分母）。 */
  behavioral: { wrongDelta: number; truncatedDelta: number; seenDelta: number }
  /** 阶段一恒为 'rule'；阶段二才可能 'self-judgment'。 */
  source: 'rule' | 'self-judgment'
  /** 一行人类可读理由（只写类目与计数，不回显题目内容）。 */
  reason: string
}

export interface RouteOptions {
  fixedSeparated?: number
  brokenSeparated?: number
  nullModelGateFailed?: boolean
}

/**
 * 确定性失败路由（report-only，不进闸）。
 *
 * 优先级见设计 §4.2：缺席/空模型闸 → 仪器 → 截断未减少 → 修好了 → churn → 回归 → 严格相等未变。
 * 关键是「未变」只有在**确实量到内容失败**时才叫 model-bound；0/0、回归、churn、seen=0 都返回 null，
 * 宁可不出结论，也不把健康或变坏的测量标成 harness 杠杆有限。
 */
export function routeFailure(
  baseline: FailureComposition | undefined,
  post: FailureComposition | undefined,
  opts: RouteOptions = {},
): FailureRouting | null {
  // 缺席 = 不路由（absent ≠ flat）。
  if (!baseline || !post) return null
  // 空模型闸失败的测量，改进本身不可归因；路由不得与旁边的警告矛盾。
  if (opts.nullModelGateFailed) return null

  const behavioral = {
    wrongDelta: post.wrong - baseline.wrong,
    truncatedDelta: post.truncated - baseline.truncated,
    seenDelta: post.seen - baseline.seen,
  }

  // 仪器故障（未测）优先：不把上游事故读成候选缺陷。
  if (baseline.uncertain > 0 || post.uncertain > 0) {
    return {
      route: 'instrument',
      behavioral,
      source: 'rule',
      reason: `未测 ${baseline.uncertain}→${post.uncertain}，先修仪器`,
    }
  }

  // 过程失败（截断）未减少：先修输出上限。
  if (post.truncated > 0 && post.truncated >= baseline.truncated) {
    return {
      route: 'instrument',
      behavioral,
      source: 'rule',
      reason: `截断 ${baseline.truncated}→${post.truncated} 未减少，先修输出上限`,
    }
  }

  // 改动真的减少了答错，且不是靠缩小分母。
  if (baseline.wrong > 0 && post.wrong < baseline.wrong && post.seen >= baseline.seen) {
    return {
      route: 'harness-fixable',
      behavioral,
      source: 'rule',
      reason: `答错 ${baseline.wrong}→${post.wrong}，分母未缩`,
    }
  }

  // churn：聚合计数相等，但逐题修好/弄坏都有 —— 归因交给方向闸，不冒充 model-bound。
  if ((opts.brokenSeparated ?? 0) > 0 || (opts.fixedSeparated ?? 0) > 0) return null

  // 回归不是「没动」：交给 verdict / 方向闸，不标 model-bound。
  if (post.wrong > baseline.wrong) return null

  // 严格相等、确实量到了内容失败，且两臂截断都没变 → harness 杠杆预期有限。
  // 截断减少是过程改善（可能把截断题转成通过），不能仅凭 wrong 不变就说「没动」。
  if (
    post.wrong === baseline.wrong &&
    baseline.wrong > 0 &&
    post.seen > 0 &&
    post.truncated === baseline.truncated
  ) {
    return {
      route: 'model-bound',
      behavioral,
      source: 'rule',
      reason: `答错 ${baseline.wrong}→${post.wrong} 未变，harness 杠杆预期有限`,
    }
  }

  return null
}

/** 一行展示（report-only）；`null` 进、`null` 出，缺席不是「没有路由」的读数。 */
export function formatFailureRouting(routing: FailureRouting | null): string | null {
  if (!routing) return null
  return `📍 路由: ${routing.route}（${routing.reason}）`
}

/** 仅在 model-bound 时给出行动建议（prose 提案回执用）；其余 route 只打事实行。 */
export function formatRoutingAdvice(routing: FailureRouting | null): string | null {
  return routing?.route === 'model-bound'
    ? '⚠️ 建议人工 reject：该改动未改变答错数，harness 杠杆预期有限'
    : null
}
