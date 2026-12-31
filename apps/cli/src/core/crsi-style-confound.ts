/**
 * 风格混杂代理读数（RSI Arena 论文 arXiv:2610.33624 的「回答长度等风格特征可解释
 * 偏好差异」在 Mipham 上的只读代理）—— measure-only，永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * CRSI 没有人类偏好票源、也没有 LLM 评委，故这里不能用 Arena 的 Bradley–Terry +
 * 四特征回归；只用台账里已有的两臂 **token 数（响应长度代理）** 与 **耗时**：
 *   - 逐记录（同 id 后写覆盖）：两臂数组齐全且基线总和 > 0 时算
 *     tokenRatio = postSum / baseSum、tokenDelta = postSum − baseSum（tokenRecords）；
 *     耗时同理（durationRecords）；
 *   - 汇总 meanTokenRatio、improved vs 非 improved 各自的 mean tokenRatio；
 *   - Pearson 相关：tokenDelta（及 durationDelta）与 deltaMean 的相关（n ≥ 3 且方差 > 0
 *     才可计，否则未测得）。
 * 正相关 = 改得越长分数越高 —— 只是混杂线索，不是因果证明；只读，不改判定、不进闸门。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'

export interface StyleConfoundRow {
  recordId: string
  skillName?: string
  verdict: ImprovementVerdict
  deltaMean: number
  tokenRatio: number | null
  tokenDelta: number | null
  durationRatio: number | null
  durationDeltaMs: number | null
}

export interface StyleConfoundReport {
  measured: boolean
  tokenRecords: number
  durationRecords: number
  meanTokenRatio: number | null
  improvedMeanTokenRatio: number | null
  nonImprovedMeanTokenRatio: number | null
  tokenDeltaCorrelation: number | null
  durationDeltaCorrelation: number | null
  rows: StyleConfoundRow[]
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function finiteSum(xs: unknown): number | null {
  if (!Array.isArray(xs) || xs.length === 0) return null
  let sum = 0
  let n = 0
  for (const x of xs) {
    if (typeof x === 'number' && Number.isFinite(x)) {
      sum += x
      n++
    }
  }
  return n > 0 ? sum : null
}

function mean(xs: number[]): number | null {
  return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length
}

function pearson(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 3) return null
  const mx = mean(xs)!
  const my = mean(ys)!
  let cov = 0
  let vx = 0
  let vy = 0
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - mx
    const dy = ys[i]! - my
    cov += dx * dy
    vx += dx * dx
    vy += dy * dy
  }
  if (vx <= 0 || vy <= 0) return null
  return cov / Math.sqrt(vx * vy)
}

export function computeStyleConfound(records: ImprovementRecord[]): StyleConfoundReport {
  const deduped = dedupeLatestById(records)
  const rows: StyleConfoundRow[] = []

  for (const r of deduped) {
    const baseTok = finiteSum(r.baselineTokens)
    const postTok = finiteSum(r.postTokens)
    const tokenOk = baseTok !== null && postTok !== null && baseTok > 0
    const baseDur = finiteSum(r.baselineDurations)
    const postDur = finiteSum(r.postDurations)
    const durOk = baseDur !== null && postDur !== null && baseDur > 0
    if (!tokenOk && !durOk) continue
    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      verdict: r.verdict,
      deltaMean: r.deltaMean,
      tokenRatio: tokenOk ? postTok / baseTok : null,
      tokenDelta: tokenOk ? postTok - baseTok : null,
      durationRatio: durOk ? postDur / baseDur : null,
      durationDeltaMs: durOk ? postDur - baseDur : null,
    })
  }

  const tokenRows = rows.filter((r) => r.tokenRatio !== null)
  const durRows = rows.filter((r) => r.durationRatio !== null)
  const tokenRatioValues = tokenRows.map((r) => r.tokenRatio as number)
  const improvedRatios = tokenRows
    .filter((r) => r.verdict === 'improved')
    .map((r) => r.tokenRatio as number)
  const nonImprovedRatios = tokenRows
    .filter((r) => r.verdict !== 'improved')
    .map((r) => r.tokenRatio as number)

  const tokenDeltaPairs = tokenRows.filter(
    (r) => r.tokenDelta !== null && Number.isFinite(r.deltaMean),
  )
  const durDeltaPairs = durRows.filter(
    (r) => r.durationDeltaMs !== null && Number.isFinite(r.deltaMean),
  )
  const tokenDeltaCorrelation = pearson(
    tokenDeltaPairs.map((r) => r.tokenDelta as number),
    tokenDeltaPairs.map((r) => r.deltaMean),
  )
  const durationDeltaCorrelation = pearson(
    durDeltaPairs.map((r) => r.durationDeltaMs as number),
    durDeltaPairs.map((r) => r.deltaMean),
  )

  const measured = rows.length > 0
  return {
    measured,
    tokenRecords: tokenRows.length,
    durationRecords: durRows.length,
    meanTokenRatio: mean(tokenRatioValues),
    improvedMeanTokenRatio: mean(improvedRatios),
    nonImprovedMeanTokenRatio: mean(nonImprovedRatios),
    tokenDeltaCorrelation,
    durationDeltaCorrelation,
    rows,
    ...(measured ? {} : { reason: '暂无两臂 token / 耗时数组（未测得 ≠ 0）' }),
  }
}

function num(x: number | null, digits: number): string {
  return x === null ? '未测得' : x.toFixed(digits)
}

export function renderStyleConfoundReport(report: StyleConfoundReport): string {
  const lines: string[] = ['', '### 风格混杂代理读数（RSI Arena，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: CRSI 无人类偏好票源 / 无 LLM 评委，故不做 Bradley–Terry 回归；只用台账里两臂 token（响应长度代理）与耗时。逐记录算 post/base 比值与差值，报均值、improved vs 非 improved 的 token 比值，以及 Δtoken / Δ耗时 与 deltaMean 的 Pearson 相关（n≥3 且方差>0 才可计）。正相关只是混杂线索、不是因果证明；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- token（响应长度代理）: 可计 ${report.tokenRecords} 条 · 平均 post/base 比值 ${num(report.meanTokenRatio, 2)} · improved ${num(report.improvedMeanTokenRatio, 2)} vs 非 improved ${num(report.nonImprovedMeanTokenRatio, 2)} · Δtoken–Δ分 相关 ${num(report.tokenDeltaCorrelation, 2)}`,
  )
  lines.push(
    `- 耗时: 可计 ${report.durationRecords} 条 · Δ耗时–Δ分 相关 ${num(report.durationDeltaCorrelation, 2)}`,
  )
  return lines.join('\n')
}
