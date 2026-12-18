/**
 * 多指标 Pareto 只读视图（AlphaEvolve 多分目标思想，只读 · 不进闸）。
 *
 * 把改进台账里同时存在的指标放在一张前沿里看：
 *   - `deltaMean` 越高越好；
 *   - 验证 token 总量（两臂之和）越低越好；
 *   - 两臂耗时总量（ms）越低越好；
 *   - 弄坏题数 `brokenTasks.length` 越少越好。
 *
 * 缺席值按缺席处理（不补 0、不参与该轴的支配比较）；支配关系只在双方都已知的轴上
 * 比较，因此旧记录不会因为「没记 token」而被当成最省成本的记录。
 * 完全只读：不改任何 verdict / 闸门 / 合并流程。
 */
import type { CrsiProposalOrigin, ImprovementRecord, ImprovementVerdict } from './improvement-track'

export interface ParetoPoint {
  id: string
  timestamp: string
  skillName: string
  verdict: ImprovementVerdict
  origin?: CrsiProposalOrigin
  deltaMean: number
  /** 两臂 token 总量；任一侧缺席 ⇒ null（不是 0）。 */
  totalTokens: number | null
  /** 两臂耗时总量 ms；任一侧缺席 ⇒ null（不是 0）。 */
  totalDuration: number | null
  /** 弄坏题数；字段缺席 ⇒ null（不是 0）。 */
  brokenTasks: number | null
  /** 该记录在所属 skill 组内是否非支配（Pareto 前沿）。 */
  nondominated: boolean
}

export interface ParetoGroup {
  skillName: string
  points: ParetoPoint[]
  frontier: ParetoPoint[]
  /** deltaMean 最高者；空组 ⇒ null。 */
  bestScore: ParetoPoint | null
  /** 在 token 读数已知者中 totalTokens 最小者；无 token 读数 ⇒ null。 */
  bestCost: ParetoPoint | null
  /** `improved` 但 token 与耗时两项读数都缺席 —— 成本不可见，不冒充免费。 */
  costInvisible: ParetoPoint[]
}

export interface ParetoReport {
  groups: ParetoGroup[]
}

function dedupeLatestById(records: ImprovementRecord[]): ImprovementRecord[] {
  const byId = new Map<string, ImprovementRecord>()
  for (const r of records) byId.set(r.id, r)
  return [...byId.values()]
}

function pairSum(a: number[] | undefined, b: number[] | undefined): number | null {
  if (a === undefined || b === undefined) return null
  let sum = 0
  for (const x of a) sum += x
  for (const x of b) sum += x
  return sum
}

function toPoint(r: ImprovementRecord): ParetoPoint {
  return {
    id: r.id,
    timestamp: r.timestamp,
    skillName: r.skillName,
    verdict: r.verdict,
    ...(r.origin ? { origin: r.origin } : {}),
    deltaMean: r.deltaMean,
    totalTokens: pairSum(r.baselineTokens, r.postTokens),
    totalDuration: pairSum(r.baselineDurations, r.postDurations),
    brokenTasks: r.brokenTasks === undefined ? null : r.brokenTasks.length,
    nondominated: false,
  }
}

/**
 * A 支配 B：在双方都已知的每个轴上 A 不差于 B、至少一个轴严格更好。
 * 某轴任一方缺席 ⇒ 该轴不参与比较（缺席不是 0，也不是「更好」）。
 */
export function dominates(a: ParetoPoint, b: ParetoPoint): boolean {
  let strict = false
  // deltaMean 越高越好（总是已知）
  if (a.deltaMean < b.deltaMean) return false
  if (a.deltaMean > b.deltaMean) strict = true
  const lowerIsBetter: Array<[number | null, number | null]> = [
    [a.totalTokens, b.totalTokens],
    [a.totalDuration, b.totalDuration],
    [a.brokenTasks, b.brokenTasks],
  ]
  for (const [va, vb] of lowerIsBetter) {
    if (va === null || vb === null) continue
    if (va > vb) return false
    if (va < vb) strict = true
  }
  return strict
}

/** 越小越好的可缺席数值：缺席排在已知值之后（不拿 0/Infinity 参与运算）。 */
function cmpNullableLower(a: number | null, b: number | null): number {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

function compareBestScore(a: ParetoPoint, b: ParetoPoint): number {
  return (
    b.deltaMean - a.deltaMean ||
    cmpNullableLower(a.totalTokens, b.totalTokens) ||
    b.timestamp.localeCompare(a.timestamp) ||
    a.id.localeCompare(b.id)
  )
}

function compareBestCost(a: ParetoPoint, b: ParetoPoint): number {
  return (
    a.totalTokens! - b.totalTokens! ||
    cmpNullableLower(a.totalDuration, b.totalDuration) ||
    b.deltaMean - a.deltaMean ||
    b.timestamp.localeCompare(a.timestamp) ||
    a.id.localeCompare(b.id)
  )
}

export function computeParetoFrontier(records: ImprovementRecord[]): ParetoReport {
  const bySkill = new Map<string, ParetoPoint[]>()
  for (const r of dedupeLatestById(records)) {
    const point = toPoint(r)
    const bucket = bySkill.get(r.skillName) ?? []
    bucket.push(point)
    bySkill.set(r.skillName, bucket)
  }

  const groups: ParetoGroup[] = []
  for (const skillName of [...bySkill.keys()].sort((a, b) => a.localeCompare(b))) {
    const points = bySkill.get(skillName)!
    for (let i = 0; i < points.length; i++) {
      const p = points[i]!
      const dominated = points.some((q, j) => j !== i && dominates(q, p))
      p.nondominated = !dominated
    }
    const frontier = points
      .filter((p) => p.nondominated)
      .sort(
        (a, b) =>
          b.deltaMean - a.deltaMean ||
          cmpNullableLower(a.totalTokens, b.totalTokens) ||
          b.timestamp.localeCompare(a.timestamp) ||
          a.id.localeCompare(b.id),
      )
    const bestScore = points.length > 0 ? [...points].sort(compareBestScore)[0]! : null
    const withTokens = points.filter((p) => p.totalTokens !== null)
    const bestCost = withTokens.length > 0 ? [...withTokens].sort(compareBestCost)[0]! : null
    const costInvisible = points
      .filter((p) => p.verdict === 'improved' && p.totalTokens === null && p.totalDuration === null)
      .sort(
        (a, b) =>
          b.deltaMean - a.deltaMean ||
          b.timestamp.localeCompare(a.timestamp) ||
          a.id.localeCompare(b.id),
      )
    groups.push({ skillName, points, frontier, bestScore, bestCost, costInvisible })
  }
  return { groups }
}

const PARETO_RENDER_FRONTIER_MAX = 8
const PARETO_RENDER_INVISIBLE_MAX = 5

function fmtMetrics(p: ParetoPoint): string {
  const tokens = p.totalTokens === null ? 'token 未测' : `token ${p.totalTokens.toLocaleString()}`
  const duration =
    p.totalDuration === null ? '耗时 未测' : `耗时 ${p.totalDuration.toLocaleString()}ms`
  const broken = p.brokenTasks === null ? '弄坏 未测' : `弄坏 ${p.brokenTasks}`
  return `${tokens} · ${duration} · ${broken}`
}

function signed(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
}

function fmtPoint(p: ParetoPoint): string {
  return `[${p.verdict}] ${p.id} · Δ${signed(p.deltaMean)} · ${fmtMetrics(p)}${p.origin ? ` · origin ${p.origin}` : ''}`
}

export function renderParetoReport(report: ParetoReport): string {
  const lines: string[] = [
    '',
    '### 多指标 Pareto 视图（只读 · AlphaEvolve）',
    '',
    '说明: 按 skill 分组；支配比较只在双方都已知的轴上做（Δ 越高越好，token / 耗时 / 弄坏题越少越好）；缺席不补 0、不参与该轴比较。只读，不改判定、闸门或合并。',
  ]
  if (report.groups.length === 0) {
    lines.push('', '暂无改进记录（未测得）。')
    return lines.join('\n')
  }
  for (const g of report.groups) {
    lines.push('')
    const best = g.bestScore
    const cost = g.bestCost
    const scoreText = best
      ? `${best.id}（Δ${signed(best.deltaMean)}；${fmtMetrics(best)}）`
      : '未测得'
    const costText = cost
      ? `${cost.id}（Δ${signed(cost.deltaMean)}；${fmtMetrics(cost)}）`
      : '未测得（无 token 读数）'
    const same = best && cost && best.id === cost.id ? '（同一条）' : ''
    lines.push(
      `- skill「${g.skillName}」: 前沿 ${g.frontier.length}/${g.points.length} 条 · 最佳分 ${scoreText} · 最佳成本 ${costText}${same}`,
    )
    for (const p of g.frontier.slice(0, PARETO_RENDER_FRONTIER_MAX)) {
      lines.push(`  - 前沿 ${fmtPoint(p)}`)
    }
    if (g.frontier.length > PARETO_RENDER_FRONTIER_MAX) {
      lines.push(`  - … 另 ${g.frontier.length - PARETO_RENDER_FRONTIER_MAX} 条前沿记录未展示`)
    }
    if (g.costInvisible.length > 0) {
      const sample = g.costInvisible
        .slice(0, PARETO_RENDER_INVISIBLE_MAX)
        .map((p) => p.id)
        .join('、')
      const more =
        g.costInvisible.length > PARETO_RENDER_INVISIBLE_MAX
          ? ` 等 ${g.costInvisible.length} 条`
          : ''
      lines.push(`  - 成本不可见（improved 但 token 与耗时均缺席，缺席 ≠ 免费）: ${sample}${more}`)
    }
  }
  return lines.join('\n')
}
