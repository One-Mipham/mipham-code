/**
 * 平台期逃脱读数（RSI-Kernel 2612.33075 RQ2 的只读落点）—— measure-only，
 * 永不进任何 verdict / 闸门 / 试用期，也不自动停止或改路由。
 *
 * 论文读数：延长搜索能在深平台期后挖出结构性突破（4-bit matmul v64→v500 +10.19 分，
 * 15 次后段晋升），而显式条件规则把平台期逃脱成本从 7.5M 压到 1.2M token（6×）。
 * 这里把它落成对改进台账的确定性统计：
 *   - 按 skill 时间序，连续 ≥ patience 次「未 improved」的测量组成一个平台期；
 *   - 后续首次 improved 视为逃脱（escaped）；到台账末尾仍在进行 = open（未逃脱）；
 *   - 报告逃脱步数（含逃脱那一次）与 token 成本；任一尝试缺 token 读数 ⇒ 该平台期
 *     token 记未测得（null，不补 0），并记未测尝试数；
 *   - 只读：不判定、不停止、不写任何台账。
 */
import type { CrsiProposalOrigin, ImprovementRecord } from './improvement-track'

export const PLATEAU_PATIENCE_DEFAULT = 3
export const PLATEAU_MAX_LISTED_EPISODES = 10

export interface PlateauEpisode {
  skillName: string
  startTimestamp: string
  endTimestamp: string | null
  /** 平台期内连续未 improved 的测量次数（open 时 = 当前连续数）。 */
  stalledAttempts: number
  escaped: boolean
  /** 逃脱那次 improved 记录的来源；缺席 = 未标来源（不当作某一类）。 */
  escapeOrigin?: CrsiProposalOrigin
  /** 逃脱步数 = stalledAttempts + 1；未逃脱 = null（未测得，不是 0）。 */
  stepsToEscape: number | null
  /** 平台期各次尝试两臂 token 合计（含逃脱那一次）；任一尝试缺读数 ⇒ null。 */
  tokens: number | null
  /** 平台期内缺 token 读数的尝试数（未测得 ≠ 0）。 */
  tokensUnmeasuredAttempts: number
}

export interface PlateauEscapeSummary {
  patience: number
  episodes: PlateauEpisode[]
  totalEpisodes: number
  escaped: number
  open: number
  medianStepsToEscape: number | null
  meanTokensToEscape: number | null
  escapesWithTokenReading: number
  escapesWithoutTokenReading: number
}

function recordTokens(r: ImprovementRecord): number | null {
  if (!r.baselineTokens || !r.postTokens) return null
  return r.baselineTokens.reduce((a, b) => a + b, 0) + r.postTokens.reduce((a, b) => a + b, 0)
}

function buildEpisode(
  skillName: string,
  stalled: ImprovementRecord[],
  escape: ImprovementRecord | null,
): PlateauEpisode {
  const attempts = escape ? [...stalled, escape] : stalled
  let tokens = 0
  let unmeasured = 0
  for (const a of attempts) {
    const t = recordTokens(a)
    if (t === null) unmeasured++
    else tokens += t
  }
  const escaped = escape !== null
  return {
    skillName,
    startTimestamp: stalled[0]!.timestamp,
    endTimestamp: escape ? escape.timestamp : null,
    stalledAttempts: stalled.length,
    escaped,
    ...(escape?.origin ? { escapeOrigin: escape.origin } : {}),
    stepsToEscape: escaped ? stalled.length + 1 : null,
    tokens: unmeasured > 0 ? null : tokens,
    tokensUnmeasuredAttempts: unmeasured,
  }
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return (sorted[mid - 1]! + sorted[mid]!) / 2
}

export function detectPlateauEpisodes(
  records: ImprovementRecord[],
  opts?: { patience?: number },
): PlateauEscapeSummary {
  const patience = Math.max(1, Math.floor(opts?.patience ?? PLATEAU_PATIENCE_DEFAULT))
  const bySkill = new Map<string, ImprovementRecord[]>()
  for (const r of records) {
    const list = bySkill.get(r.skillName) ?? []
    list.push(r)
    bySkill.set(r.skillName, list)
  }
  const episodes: PlateauEpisode[] = []
  for (const [skillName, rows] of [...bySkill.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ordered = [...rows].sort(
      (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
    )
    let streak: ImprovementRecord[] = []
    for (const r of ordered) {
      if (r.verdict === 'improved') {
        if (streak.length >= patience) episodes.push(buildEpisode(skillName, streak, r))
        streak = []
      } else {
        streak.push(r)
      }
    }
    if (streak.length >= patience) episodes.push(buildEpisode(skillName, streak, null))
  }

  const escapedEpisodes = episodes.filter((e) => e.escaped)
  const steps = escapedEpisodes.map((e) => e.stepsToEscape).filter((v): v is number => v !== null)
  const escapeTokens = escapedEpisodes.map((e) => e.tokens).filter((v): v is number => v !== null)
  return {
    patience,
    episodes,
    totalEpisodes: episodes.length,
    escaped: escapedEpisodes.length,
    open: episodes.length - escapedEpisodes.length,
    medianStepsToEscape: median(steps),
    meanTokensToEscape:
      escapeTokens.length > 0
        ? Math.round(escapeTokens.reduce((a, b) => a + b, 0) / escapeTokens.length)
        : null,
    escapesWithTokenReading: escapeTokens.length,
    escapesWithoutTokenReading: escapedEpisodes.length - escapeTokens.length,
  }
}

export function renderPlateauEscapeReport(summary: PlateauEscapeSummary): string {
  const lines: string[] = [
    '### 平台期逃脱读数（RSI-Kernel 2612.33075 RQ2，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    `- 平台期定义: 同一 skill 按时间序连续 ≥ ${summary.patience} 次未 improved 的测量；其后首次 improved 记为逃脱。`,
  )
  if (summary.episodes.length === 0) {
    lines.push(
      `- 暂无平台期（连续 ≥ ${summary.patience} 次未 improved 的片段 0 个 —— 未测得 ≠ 没有平台期，可能只是样本还少）。`,
    )
  } else {
    lines.push(
      `- 平台期 ${summary.totalEpisodes} 个: 逃脱 ${summary.escaped} · 未逃脱（进行中）${summary.open}` +
        ` · 逃脱步数中位数 ${summary.medianStepsToEscape === null ? '未测得' : summary.medianStepsToEscape}` +
        ` · 逃脱 token 均值 ${summary.meanTokensToEscape === null ? '未测得' : summary.meanTokensToEscape.toLocaleString()}` +
        `（${summary.escapesWithTokenReading} 个有 token 读数 / ${summary.escapesWithoutTokenReading} 个未测得）`,
    )
    for (const e of summary.episodes.slice(0, PLATEAU_MAX_LISTED_EPISODES)) {
      const state = e.escaped
        ? `逃脱（步数 ${e.stepsToEscape}${e.escapeOrigin ? ` · 来源 ${e.escapeOrigin}` : ''}）`
        : '未逃脱（进行中）'
      const tok =
        e.tokens === null
          ? `token 未测得（${e.tokensUnmeasuredAttempts} 次尝试未报 usage）`
          : `token ${e.tokens.toLocaleString()}`
      lines.push(
        `  - ${e.skillName} · ${e.startTimestamp.slice(0, 16).replace('T', ' ')} 起 · 停滞 ${e.stalledAttempts} 次 · ${state} · ${tok}`,
      )
    }
    if (summary.episodes.length > PLATEAU_MAX_LISTED_EPISODES) {
      lines.push(`  … 另有 ${summary.episodes.length - PLATEAU_MAX_LISTED_EPISODES} 个平台期未列出`)
    }
  }
  lines.push(
    '只读：不改 verdict / 闸门 / 试用期，不自动停止或切换方向；token 缺席按未测得、不补 0。',
  )
  return lines.join('\n')
}
