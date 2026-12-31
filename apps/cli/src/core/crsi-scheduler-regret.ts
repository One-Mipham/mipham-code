/**
 * 调度悔值（MetaRSI-v1 论文 arXiv:2609.06396v2 的「事后最优臂 vs 实际调度臂序」在
 * Mipham 上的只读落点）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 读法：只看四条可路由策略臂（`lessons` / `rule` / `prose` / `crossover`，复用
 * `crsi-arms` 的 `STRATEGY_ORIGINS`）；`pending` / `manual` / `integrate` 等非策略臂
 * 与无 origin 记录单列、不入统计（未测得 ≠ 0）。逐 skill（同 id 后写覆盖）：
 *   - realizedMeanDelta = 该 skill 全部策略臂实测 deltaMean 的均值；
 *   - 每臂均值 = 该臂 deltaMean 的均值；oracle 臂 = 均值最高者（并列按 STRATEGY_ORIGINS
 *     固定顺序：lessons → rule → prose → crossover）；
 *   - regretPoints = oracleMean − realizedMean；oracleMean > 0 时
 *     regretPct = regretPoints / oracleMean × 100，否则 null（不可归一化，不补 0）。
 * 总体 = 可归一化 skill 按尝试数加权的 regretPct 与简单均值（可归一化 skill < 1 ⇒ null）。
 * oracle 是事后回溯上界（不是可达上限，小样本下偏高），只读，不改路由/判定、不进闸门。
 */
import { STRATEGY_ORIGINS, type StrategyArmOrigin } from './crsi-arms'
import type { ImprovementRecord } from './improvement-track'

export interface SchedulerArmMean {
  origin: StrategyArmOrigin
  tries: number
  meanDelta: number | null
}

export interface SchedulerRegretSkillReading {
  skillName: string
  attempts: number
  arms: SchedulerArmMean[]
  realizedMeanDelta: number | null
  oracleArm: StrategyArmOrigin | null
  oracleMeanDelta: number | null
  regretPoints: number | null
  regretPct: number | null
  reason: string
}

export interface SchedulerRegretReport {
  measured: boolean
  bySkill: SchedulerRegretSkillReading[]
  overall: {
    attempts: number
    skills: number
    measurableSkills: number
    weightedRegretPct: number | null
    meanRegretPct: number | null
  }
  excludedNonStrategy: number
  missingOrigin: number
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function isStrategyOrigin(origin: unknown): origin is StrategyArmOrigin {
  return (STRATEGY_ORIGINS as readonly string[]).includes(origin as string)
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function mean(xs: number[]): number | null {
  return xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length
}

export function computeSchedulerRegret(records: ImprovementRecord[]): SchedulerRegretReport {
  const deduped = dedupeLatestById(records)
  let excludedNonStrategy = 0
  let missingOrigin = 0
  const skillAcc = new Map<
    string,
    { attempts: number; sum: number; arms: Map<StrategyArmOrigin, { tries: number; sum: number }> }
  >()

  for (const r of deduped) {
    if (!r.origin) {
      missingOrigin++
      continue
    }
    if (!isStrategyOrigin(r.origin)) {
      excludedNonStrategy++
      continue
    }
    if (!finite(r.deltaMean)) continue
    const skillName = (r.skillName ?? '').trim() || '（未标 skill）'
    let acc = skillAcc.get(skillName)
    if (!acc) {
      acc = { attempts: 0, sum: 0, arms: new Map() }
      skillAcc.set(skillName, acc)
    }
    acc.attempts++
    acc.sum += r.deltaMean
    let arm = acc.arms.get(r.origin)
    if (!arm) {
      arm = { tries: 0, sum: 0 }
      acc.arms.set(r.origin, arm)
    }
    arm.tries++
    arm.sum += r.deltaMean
  }

  if (skillAcc.size === 0) {
    return {
      measured: false,
      bySkill: [],
      overall: {
        attempts: 0,
        skills: 0,
        measurableSkills: 0,
        weightedRegretPct: null,
        meanRegretPct: null,
      },
      excludedNonStrategy,
      missingOrigin,
      reason: '暂无带策略臂 origin 的测量记录（未测得 ≠ 0）',
    }
  }

  const bySkill: SchedulerRegretSkillReading[] = [...skillAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([skillName, acc]) => {
      const arms: SchedulerArmMean[] = STRATEGY_ORIGINS.map((origin) => {
        const a = acc.arms.get(origin)
        return {
          origin,
          tries: a?.tries ?? 0,
          meanDelta: a ? a.sum / a.tries : null,
        }
      })
      const realizedMeanDelta = acc.sum / acc.attempts
      let oracleArm: StrategyArmOrigin | null = null
      let oracleMeanDelta: number | null = null
      for (const a of arms) {
        if (a.meanDelta === null) continue
        if (oracleMeanDelta === null || a.meanDelta > oracleMeanDelta) {
          oracleArm = a.origin
          oracleMeanDelta = a.meanDelta
        }
      }
      if (oracleMeanDelta === null) {
        return {
          skillName,
          attempts: acc.attempts,
          arms,
          realizedMeanDelta,
          oracleArm: null,
          oracleMeanDelta: null,
          regretPoints: null,
          regretPct: null,
          reason: '无可用策略臂读数（未测得）',
        }
      }
      const regretPoints = oracleMeanDelta - realizedMeanDelta
      const regretPct = oracleMeanDelta > 0 ? (regretPoints / oracleMeanDelta) * 100 : null
      const reason =
        regretPct === null
          ? `oracle 均值 ${oracleMeanDelta.toFixed(1)} ≤ 0（不可归一化）`
          : `实际均 Δ ${realizedMeanDelta.toFixed(1)} vs 事后最佳臂 ${oracleArm} ${oracleMeanDelta.toFixed(1)}`
      return {
        skillName,
        attempts: acc.attempts,
        arms,
        realizedMeanDelta,
        oracleArm,
        oracleMeanDelta,
        regretPoints,
        regretPct,
        reason,
      }
    })

  const measurable = bySkill.filter((s) => s.regretPct !== null)
  const measurableAttempts = measurable.reduce((sum, s) => sum + s.attempts, 0)
  const weightedRegretPct =
    measurableAttempts > 0
      ? measurable.reduce((sum, s) => sum + s.attempts * (s.regretPct as number), 0) /
        measurableAttempts
      : null
  const meanRegretPct = mean(measurable.map((s) => s.regretPct as number))

  return {
    measured: true,
    bySkill,
    overall: {
      attempts: bySkill.reduce((sum, s) => sum + s.attempts, 0),
      skills: bySkill.length,
      measurableSkills: measurable.length,
      weightedRegretPct,
      meanRegretPct,
    },
    excludedNonStrategy,
    missingOrigin,
  }
}

function signed(x: number | null, digits: number): string {
  if (x === null) return '未测得'
  return `${x >= 0 ? '+' : ''}${x.toFixed(digits)}`
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${x.toFixed(1)}%`
}

export function renderSchedulerRegretReport(report: SchedulerRegretReport): string {
  const lines: string[] = ['', '### 调度悔值（MetaRSI，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 只看四条策略臂（lessons/rule/prose/crossover），非策略臂与缺 origin 单列；逐 skill 算 realized 均 Δ 与事后最佳臂（oracle）均 Δ，regret=(oracle−realized)/oracle（oracle ≤0 不可归一化记未测得）；总体为可归一化 skill 按尝试数加权。oracle 是事后回溯上界（不是可达上限，小样本下偏高）；只读，不改路由/判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 策略臂尝试 ${report.overall.attempts} 条 · skill ${report.overall.skills} 个（可归一化 ${report.overall.measurableSkills}）· 加权 regret ${pct(report.overall.weightedRegretPct)} · 均值 regret ${pct(report.overall.meanRegretPct)} · 排除非策略臂 ${report.excludedNonStrategy} 条 · 缺 origin ${report.missingOrigin} 条`,
  )
  for (const s of report.bySkill) {
    const armText = s.arms
      .filter((a) => a.tries > 0)
      .map((a) => `${a.origin} ${a.tries}（${signed(a.meanDelta, 1)}）`)
      .join(' / ')
    lines.push(
      `  - ${s.skillName}: 尝试 ${s.attempts}（${armText}）· 实际均 Δ ${signed(s.realizedMeanDelta, 1)} · oracle ${s.oracleArm ?? '未测得'} ${signed(s.oracleMeanDelta, 1)} · regret ${signed(s.regretPoints, 1)} 分（${pct(s.regretPct)}）— ${s.reason}`,
    )
  }
  return lines.join('\n')
}
