/**
 * 路由天花板读数（The Trinity 论文 arXiv:2610.36077v3 的 Capability-Aware Harness
 * Router 思路在 Mipham 上的只读类比）—— measure-only，永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * 论文用 actual / router / random / oracle 四读数区分「模块不够好」还是「选配不够好」：
 *   - 配置（config）= 同一 skill 的测量记录（每个候选版本）；
 *   - **actual** = 该题上最新一条记录（当前最新配置）的 post 通过率（%）；
 *   - **random** = 该题上各配置 post 通过率的均值；
 *   - **oracle** = 该题上各配置 post 通过率的最大值（回溯上界，不是可部署决策依据）；
 *   - **router** = 只用公开任务信息（类别）与**其他题**的已验证经验（leave-one-task-out，
 *     排除该题自身的读数）选出配置 c（其他同类别题上 post 通过率均值最高），再取 c 在
 *     该题上的 post 通过率；没有任何配置在其他同类别题上有读数 ⇒ router 未测得。
 * 可计条件：该题至少有 `minConfigs`（默认 2）个配置有 post 读数；router 可测才进聚合。
 * 仅计 postSeen > 0 且读数合法的题；缺失 = 未测得（不补 0）；小样本不是决策依据。
 */
import type { ImprovementRecord } from './improvement-track'
import type { PerformanceTask, PerformanceTaskCategory } from './task-performance'

/** 路由可计所需的最少配置数（单配置无路由可言）。 */
export const ROUTER_CEILING_MIN_CONFIGS = 2

const TASK_CATEGORIES: readonly PerformanceTaskCategory[] = ['test-driven', 'bug-fix', 'judgment']

export interface RouterCeilingTaskReading {
  taskId: string
  skillName: string
  category: PerformanceTaskCategory
  configs: number
  actual: number | null
  router: number | null
  random: number | null
  oracle: number | null
  /** router 选中的配置记录 id；router 未测得时缺席。 */
  routerRecordId?: string
}

export interface RouterCeilingAggregate {
  eligibleTasks: number
  actual: number | null
  router: number | null
  random: number | null
  oracle: number | null
  oracleMinusRouter: number | null
  routerMinusRandom: number | null
}

export interface RouterCeilingSkillSummary {
  skillName: string
  overall: RouterCeilingAggregate
  byCategory: Array<{ category: PerformanceTaskCategory; aggregate: RouterCeilingAggregate }>
}

export interface RouterCeilingReport {
  measured: boolean
  minConfigs: number
  tasksSeen: number
  insufficientTasks: number
  readings: RouterCeilingTaskReading[]
  bySkill: RouterCeilingSkillSummary[]
  overall: RouterCeilingAggregate
  reason?: string
}

interface ConfigReading {
  recordId: string
  timestamp: string
  score: number
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function aggregate(readings: RouterCeilingTaskReading[]): RouterCeilingAggregate {
  const eligible = readings.filter((r) => r.router !== null)
  const avg = (pick: (r: RouterCeilingTaskReading) => number | null): number | null =>
    mean(eligible.map(pick).filter((v): v is number => v !== null))
  const oracle = avg((r) => r.oracle)
  const router = avg((r) => r.router)
  const random = avg((r) => r.random)
  return {
    eligibleTasks: eligible.length,
    actual: avg((r) => r.actual),
    router,
    random,
    oracle,
    oracleMinusRouter: oracle !== null && router !== null ? oracle - router : null,
    routerMinusRandom: router !== null && random !== null ? router - random : null,
  }
}

export function computeRouterCeiling(input: {
  records: ImprovementRecord[]
  tasks: PerformanceTask[]
  minConfigs?: number
}): RouterCeilingReport {
  const minConfigs = input.minConfigs ?? ROUTER_CEILING_MIN_CONFIGS
  const taskById = new Map(input.tasks.map((t) => [t.id, t]))

  // (skill, taskId) → 各记录的 post 读数
  const bySkillTask = new Map<string, Map<string, ConfigReading[]>>()
  for (const r of input.records) {
    if (!Array.isArray(r.taskEvidence) || r.taskEvidence.length === 0) continue
    const skillName = (r.skillName ?? '').trim() || '（未标 skill）'
    for (const e of r.taskEvidence) {
      if (!e || !(e.postSeen > 0)) continue
      if (!Number.isFinite(e.postPass) || e.postPass < 0 || e.postPass > e.postSeen) continue
      const task = taskById.get(e.id)
      if (!task) continue
      const score = (e.postPass / e.postSeen) * 100
      let perSkill = bySkillTask.get(skillName)
      if (!perSkill) {
        perSkill = new Map()
        bySkillTask.set(skillName, perSkill)
      }
      const list = perSkill.get(e.id) ?? []
      list.push({ recordId: r.id, timestamp: r.timestamp, score })
      perSkill.set(e.id, list)
    }
  }

  const readings: RouterCeilingTaskReading[] = []
  let tasksSeen = 0
  let insufficientTasks = 0

  for (const [skillName, perSkill] of [...bySkillTask.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    for (const [taskId, configsRaw] of [...perSkill.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      tasksSeen++
      // 同 id 记录只保留最新一条（后写覆盖先写）
      const byRecord = new Map<string, ConfigReading>()
      for (const c of configsRaw) byRecord.set(c.recordId, c)
      const configs = [...byRecord.values()]
      const task = taskById.get(taskId)!
      if (configs.length < minConfigs) {
        insufficientTasks++
        continue
      }
      const sorted = [...configs].sort(
        (a, b) => a.timestamp.localeCompare(b.timestamp) || a.recordId.localeCompare(b.recordId),
      )
      const actual = sorted[sorted.length - 1]!.score
      const scores = configs.map((c) => c.score)
      const random = mean(scores)!
      const oracle = Math.max(...scores)

      // router：只用同 skill、同类别的其他题读数（排除本题）给每个配置打质量分
      let router: number | null = null
      let routerRecordId: string | undefined
      let bestQuality: number | null = null
      for (const config of sorted) {
        const quality: number[] = []
        for (const [otherId, otherConfigs] of perSkill) {
          if (otherId === taskId) continue
          const otherTask = taskById.get(otherId)
          if (!otherTask || otherTask.category !== task.category) continue
          const hit = otherConfigs.find((c) => c.recordId === config.recordId)
          if (hit) quality.push(hit.score)
        }
        if (quality.length === 0) continue
        const q = mean(quality)!
        // 质量高者优先；同分取时间更晚（timestamp/recordId 更大）的配置
        if (
          bestQuality === null ||
          q > bestQuality ||
          (q === bestQuality && routerRecordId !== undefined && config.recordId > routerRecordId)
        ) {
          bestQuality = q
          router = config.score
          routerRecordId = config.recordId
        }
      }
      readings.push({
        taskId,
        skillName,
        category: task.category,
        configs: configs.length,
        actual,
        router,
        random,
        oracle,
        ...(routerRecordId !== undefined ? { routerRecordId } : {}),
      })
    }
  }

  const skillNames = [...new Set(readings.map((r) => r.skillName))].sort((a, b) =>
    a.localeCompare(b),
  )
  const bySkill: RouterCeilingSkillSummary[] = skillNames.map((skillName) => {
    const rows = readings.filter((r) => r.skillName === skillName)
    const byCategory = TASK_CATEGORIES.map((category) => ({
      category,
      aggregate: aggregate(rows.filter((r) => r.category === category)),
    }))
    return { skillName, overall: aggregate(rows), byCategory }
  })

  const measured = readings.length > 0
  return {
    measured,
    minConfigs,
    tasksSeen,
    insufficientTasks,
    readings,
    bySkill,
    overall: aggregate(readings),
    ...(measured
      ? {}
      : {
          reason:
            tasksSeen === 0
              ? '暂无带 post 读数的 taskEvidence 记录（未测得 ≠ 0）'
              : `所有题的可计配置数 < ${minConfigs}（无可路由题）`,
        }),
  }
}

function fmt(x: number | null): string {
  return x === null ? '未测得' : x.toFixed(1)
}

function gapText(x: number | null): string {
  if (x === null) return '未测得'
  return `${x >= 0 ? '+' : ''}${x.toFixed(1)}pp`
}

export function renderRouterCeilingReport(report: RouterCeilingReport): string {
  const lines: string[] = ['', '### 路由天花板读数（The Trinity，只读 · 未判定 · 不进闸门）']
  lines.push(
    `说明: 配置 = 同一 skill 的测量记录（候选版本）。actual=本题最新配置 post 通过率；router=只用同类别其他题的已验证经验（leave-one-task-out）选配置后本题得分；random=配置均值；oracle=本题历史最佳（回溯上界，不是可部署决策依据）。可计要求 ≥${report.minConfigs} 个配置且 router 可测；缺失 = 未测得。只读，不改判定、不进闸门。`,
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无可计题'}`)
    return lines.join('\n')
  }
  const o = report.overall
  lines.push(
    `- 总体: 可计题 ${o.eligibleTasks}（每题不足 ${report.minConfigs} 配置 ${report.insufficientTasks} 题）· actual ${fmt(o.actual)} · router ${fmt(o.router)} · random ${fmt(o.random)} · oracle ${fmt(o.oracle)} · oracle−router ${gapText(o.oracleMinusRouter)} · router−random ${gapText(o.routerMinusRandom)}`,
  )
  for (const s of report.bySkill) {
    const cats = s.byCategory
      .filter((c) => c.aggregate.eligibleTasks > 0)
      .map(
        (c) =>
          `${c.category}(n=${c.aggregate.eligibleTasks}): actual ${fmt(c.aggregate.actual)} / router ${fmt(c.aggregate.router)} / random ${fmt(c.aggregate.random)} / oracle ${fmt(c.aggregate.oracle)}，oracle−router ${gapText(c.aggregate.oracleMinusRouter)}`,
      )
      .join('；')
    lines.push(`- ${s.skillName}: 可计题 ${s.overall.eligibleTasks}${cats ? ` — ${cats}` : ''}`)
  }
  let shown = 0
  for (const r of [...report.readings].reverse()) {
    if (shown >= 10) break
    lines.push(
      `  - ${r.taskId} [${r.skillName}/${r.category}]（${r.configs} 配置）: actual ${fmt(r.actual)} · router ${fmt(r.router)} · random ${fmt(r.random)} · oracle ${fmt(r.oracle)}`,
    )
    shown++
  }
  if (report.readings.length > shown) {
    lines.push(`  - … 另有 ${report.readings.length - shown} 题未列出`)
  }
  return lines.join('\n')
}
