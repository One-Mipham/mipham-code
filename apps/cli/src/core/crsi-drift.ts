/**
 * 系统基线漂移检测（RedRSI-Serve stagnation doctor 的只读类比）—— measure-only，
 * 永不进任何 verdict / 闸门 / 试用期，不写任何台账。
 *
 * 论文/仓库出处：RedRSI-Serve（arXiv:2612.18163）`stagnation_doctor.py` 的
 * `detect_systematic_baseline_drift`：当最近 ≥4 次被拒候选的实测主指标紧贴在
 * 已接受锚点下方的窄带里（相对锚点 −5.8%..−0.5%，极差 ≤ 2.2%）时，怀疑是
 * 基线漂移（热/分配器等系统漂移）而不是候选真的变差 → 建议重校准已接受基线。
 *
 * Mipham 的对应读法：CRSI 每轮配对重测「当前已接受状态」（baseline 臂）。
 *   - 锚点 = 该 skill 最近一条 verdict=improved 记录的 post 臂均值；
 *   - 看锚点之后非 improved 记录的 baseline 臂均值（当前状态的重测值）与锚点之比；
 *   - 最近 6 条里取 ≥4 条可测读数（baselineScores 非空且均值有限 > 0）：
 *     全部落在相对锚点 deficit ∈ [0.5%, 5.8%] 的带上、且彼此极差/均值 ≤ 2.2%
 *     ⇒ 标记基线漂移怀疑。
 * 缺失（无锚点 / 可测不足 4 条 / 锚点 ≤0）⇒ 未测得（null），不补 0、不硬判。
 * 阈值借用 RedRSI-Serve，是只读启发式、不是证明。
 */
import type { ImprovementRecord } from './improvement-track'

/** 最近窗口内至少要有的可测读数条数（论文阈值）。 */
export const DRIFT_MIN_MEASURED_REJECTS = 4
/** 只看锚点之后最近这么多条非 improved 记录（论文阈值）。 */
export const DRIFT_WINDOW = 6
/** 相对锚点的 deficit 带宽（%）：论文 −5.8%..−0.5% 取负号。 */
export const DRIFT_DEFICIT_MIN_PCT = 0.5
export const DRIFT_DEFICIT_MAX_PCT = 5.8
/** 窗口内彼此极差上限（% of mean）。 */
export const DRIFT_MAX_SPREAD_PCT = 2.2
/** 浮点边界容差（inclusive 判定）。 */
const DRIFT_EPS = 1e-9

export interface BaselineDriftSkillReading {
  skillName: string
  anchorRecordId: string
  anchorTimestamp: string
  /** 锚点 post 臂均值；该 skill 不产读数时不会出现在 readings 里。 */
  anchorScore: number
  /** 锚点之后的非 improved 记录数。 */
  postAnchorRejects: number
  /** 进入判定的可测读数条数（baseline 臂均值可用）。 */
  measured: number
  /** 窗口内各 baseline 臂均值相对锚点的 deficit（%）：(anchor − v) / anchor × 100。 */
  deficitsPct: number[]
  /** 窗口内 baseline 臂均值的极差/均值（%）；可测不足 2 条 ⇒ null。 */
  spreadPct: number | null
  /** 是否命中漂移怀疑（所有条件满足才为 true；可测不足 ⇒ 不命中）。 */
  suspected: boolean
  /** 窗口内缺 baseline 读数而未进入判定的记录数（未测得 ≠ 0）。 */
  unmeasured: number
  /** 一行可读理由。 */
  reason: string
}

export interface BaselineDriftSummary {
  readings: BaselineDriftSkillReading[]
  suspectedCount: number
  /** 有记录但找不到可用 improved 锚点的 skill 数。 */
  noAnchorSkills: number
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  let sum = 0
  for (const x of xs) {
    if (!Number.isFinite(x)) return null
    sum += x
  }
  return sum / xs.length
}

function armMean(scores: unknown): number | null {
  if (!Array.isArray(scores) || scores.length === 0) return null
  const m = mean(scores as number[])
  if (m === null || !Number.isFinite(m)) return null
  return m
}

function inBand(x: number, lo: number, hi: number): boolean {
  return x >= lo - DRIFT_EPS && x <= hi + DRIFT_EPS
}

/**
 * 逐 skill 检测基线漂移怀疑。纯函数、只读。
 * 返回的 readings 只含有 improved 锚点且锚点后至少有 1 条非 improved 记录的 skill。
 */
export function detectBaselineDrift(records: ImprovementRecord[]): BaselineDriftSummary {
  const bySkill = new Map<string, ImprovementRecord[]>()
  for (const r of records) {
    if (!r.skillName) continue
    const list = bySkill.get(r.skillName) ?? []
    list.push(r)
    bySkill.set(r.skillName, list)
  }

  const readings: BaselineDriftSkillReading[] = []
  let noAnchorSkills = 0
  for (const [skillName, rows] of [...bySkill.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ordered = [...rows].sort(
      (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
    )
    // 锚点 = 最近一条 improved 且 post 臂均值可用的记录（无则记 noAnchor）。
    let anchorIdx = -1
    let anchorScore: number | null = null
    for (let i = ordered.length - 1; i >= 0; i--) {
      const r = ordered[i]!
      if (r.verdict !== 'improved') continue
      const m = armMean(r.postScores)
      if (m === null || m <= 0) continue
      anchorIdx = i
      anchorScore = m
      break
    }
    if (anchorIdx < 0 || anchorScore === null) {
      noAnchorSkills++
      continue
    }
    const anchor = ordered[anchorIdx]!
    const after = ordered.slice(anchorIdx + 1).filter((r) => r.verdict !== 'improved')
    if (after.length === 0) continue

    const window = after.slice(-DRIFT_WINDOW)
    const values: number[] = []
    let unmeasured = 0
    for (const r of window) {
      const v = armMean(r.baselineScores)
      if (v === null || v <= 0) {
        unmeasured++
        continue
      }
      values.push(v)
    }

    const deficitsPct = values.map((v) => ((anchorScore - v) / anchorScore) * 100)
    let spreadPct: number | null = null
    if (values.length >= 2) {
      const vMean = mean(values)
      if (vMean !== null && vMean > 0) {
        spreadPct = ((Math.max(...values) - Math.min(...values)) / vMean) * 100
      }
    }

    let suspected = false
    let reason: string
    if (values.length < DRIFT_MIN_MEASURED_REJECTS) {
      reason = `窗口可测 ${values.length} 条 < ${DRIFT_MIN_MEASURED_REJECTS}（未测得，不硬判）`
    } else if (!deficitsPct.every((d) => inBand(d, DRIFT_DEFICIT_MIN_PCT, DRIFT_DEFICIT_MAX_PCT))) {
      reason = `deficit 未全部落在 ${DRIFT_DEFICIT_MIN_PCT}%..${DRIFT_DEFICIT_MAX_PCT}% 窄带（未见漂移模式）`
    } else if (spreadPct === null || spreadPct > DRIFT_MAX_SPREAD_PCT + DRIFT_EPS) {
      reason =
        spreadPct === null
          ? '极差未测得'
          : `极差 ${spreadPct.toFixed(2)}% > ${DRIFT_MAX_SPREAD_PCT}%（离散度太大，不判漂移）`
    } else {
      suspected = true
      reason = `窗口 ${values.length} 条可测重测都紧贴锚点下方 ${DRIFT_DEFICIT_MIN_PCT}%..${DRIFT_DEFICIT_MAX_PCT}%，极差 ${spreadPct.toFixed(2)}% ≤ ${DRIFT_MAX_SPREAD_PCT}% ⇒ 怀疑基线漂移，先重测/重校锚点`
    }

    readings.push({
      skillName,
      anchorRecordId: anchor.id,
      anchorTimestamp: anchor.timestamp,
      anchorScore,
      postAnchorRejects: after.length,
      measured: values.length,
      deficitsPct,
      spreadPct,
      suspected,
      unmeasured,
      reason,
    })
  }

  return {
    readings,
    suspectedCount: readings.filter((r) => r.suspected).length,
    noAnchorSkills,
  }
}

function fmt(value: number | null): string {
  return value === null ? '未测得' : value.toFixed(2)
}

export function renderBaselineDriftReport(summary: BaselineDriftSummary): string {
  const lines: string[] = [
    '### 系统基线漂移检测（RedRSI-Serve stagnation doctor，只读 · 未判定 · 不进闸门）',
  ]
  if (summary.readings.length === 0) {
    lines.push(
      `- 暂无基线漂移读数（没有「带 improved 锚点且其后有非 improved 测量」的 skill；无锚点 skill ${summary.noAnchorSkills} 个 —— 未测得 ≠ 无漂移）。`,
    )
  } else {
    for (const r of summary.readings) {
      const defMin = r.deficitsPct.length > 0 ? Math.min(...r.deficitsPct) : null
      const defMax = r.deficitsPct.length > 0 ? Math.max(...r.deficitsPct) : null
      lines.push(
        `- skill「${r.skillName}」: 锚点 ${r.anchorRecordId}（post 均分 ${r.anchorScore.toFixed(2)}）之后 ` +
          `${r.postAnchorRejects} 次未 improved；窗口可测 ${r.measured}（未测得 ${r.unmeasured}）· ` +
          `deficit ${defMin === null ? '未测得' : `${defMin.toFixed(2)}%..${defMax!.toFixed(2)}%`} · ` +
          `极差 ${fmt(r.spreadPct)}% · ${r.suspected ? '⚠️ 怀疑基线漂移' : '未见漂移模式'}`,
      )
    }
    lines.push(
      `- 怀疑基线漂移: ${summary.suspectedCount}/${summary.readings.length} 个 skill` +
        (summary.noAnchorSkills > 0
          ? `（另有 ${summary.noAnchorSkills} 个 skill 无 improved 锚点，未测得）`
          : ''),
    )
  }
  lines.push(
    '只读提示：怀疑基线漂移时先重测/重校锚点（如新鲜确认 / 重跑），不要把成簇的窄幅回落当作 model-bound；' +
      `阈值借用 RedRSI-Serve stagnation doctor（相对锚点 −${DRIFT_DEFICIT_MAX_PCT}%..−${DRIFT_DEFICIT_MIN_PCT}% 窄带、极差 ≤ ${DRIFT_MAX_SPREAD_PCT}%、最近 ${DRIFT_WINDOW} 条里 ≥ ${DRIFT_MIN_MEASURED_REJECTS} 条可测），是启发式不是证明；` +
      '缺席一律未测得、不补 0。不改任何判定、闸门或试用期。',
  )
  return lines.join('\n')
}
