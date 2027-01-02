/**
 * P0-1：把真实 QueryEngine 工具循环（`--engine`）的读数接入改进台账。
 *
 * 此前 `/crsi bench --engine` 只打印编码链路读数，明说不进捕获率/试用期/改进台账；
 * 于是「真实执行的失败」永远不会成为下一轮信号或证据。本模块把 off（不注入 skill）
 * 与 on（注入 skill）两臂的 EngineEvalReport 合成同形 `ImprovementRecord` 并追加到
 * `improvements.jsonl`（只追加记录，不自动合并、不改任何批准闸）。
 */
import { randomUUID } from 'node:crypto'
import type { EngineEvalReport } from './crsi-engine-eval'
import type { TaskEvidence } from './task-performance'
import type { SkillDeltaSample } from './task-performance'
import { JUDGE_VERSION, performanceBatteryDigest } from './task-performance'
import {
  appendImprovement,
  buildImprovementReport,
  type ImprovementRecord,
} from './improvement-track'

export interface EngineSampleFromReportsInput {
  skillName: string
  baselineReports: EngineEvalReport[]
  postReports: EngineEvalReport[]
}

/**
 * 两臂报告 → SkillDeltaSample。任一臂不可测或为空 ⇒ null（不补 0、不造样本）。
 * 逐题读数排除 `uncertain` / `truncated`（没量到的轮次不算答错）。
 */
export function sampleFromEngineReports(
  input: EngineSampleFromReportsInput,
): SkillDeltaSample | null {
  const { baselineReports, postReports } = input
  if (baselineReports.length === 0 || postReports.length === 0) return null
  if (!baselineReports.every((r) => r.measurable) || !postReports.every((r) => r.measurable)) {
    return null
  }
  if (baselineReports.length !== postReports.length) return null

  const perTask = new Map<
    string,
    { baseSeen: number; basePass: number; postSeen: number; postPass: number }
  >()
  const acc = (phase: 'base' | 'post', report: EngineEvalReport): void => {
    for (const r of report.results) {
      if (r.truncated || r.uncertain) continue
      const s = perTask.get(r.id) ?? { baseSeen: 0, basePass: 0, postSeen: 0, postPass: 0 }
      if (phase === 'base') {
        s.baseSeen++
        if (r.passed) s.basePass++
      } else {
        s.postSeen++
        if (r.passed) s.postPass++
      }
      perTask.set(r.id, s)
    }
  }
  for (const r of baselineReports) acc('base', r)
  for (const r of postReports) acc('post', r)

  const fixedTasks = [...perTask.entries()]
    .filter(([, s]) => s.baseSeen > 0 && s.postSeen > 0 && s.basePass === 0 && s.postPass > 0)
    .map(([id]) => id)
  const brokenTasks = [...perTask.entries()]
    .filter(([, s]) => s.baseSeen > 0 && s.postSeen > 0 && s.basePass > 0 && s.postPass === 0)
    .map(([id]) => id)
  const taskEvidence: TaskEvidence[] = [...perTask.entries()]
    .filter(([, s]) => s.baseSeen > 0 && s.postSeen > 0)
    .map(([id, s]) => ({
      id,
      basePass: s.basePass,
      baseSeen: s.baseSeen,
      postPass: s.postPass,
      postSeen: s.postSeen,
    }))

  return {
    skillName: input.skillName,
    baselineScores: baselineReports.map((r) => r.score),
    postScores: postReports.map((r) => r.score),
    judge: JUDGE_VERSION,
    taskEvidence,
    fixedTasks,
    brokenTasks,
  }
}

export interface EngineMeasurementContext {
  /** 可选的模型 id（引擎若暴露）；缺席 = 未测得。 */
  model?: string
  /** 引擎循环标记：写入 rationale，便于读侧区分普通 skill 测量。 */
  loop?: 'engine'
}

/** 合成并追加同形 ImprovementRecord；不可测 ⇒ null（不写台账）。 */
export function recordEngineMeasurement(
  input: EngineSampleFromReportsInput,
  ctx: EngineMeasurementContext = {},
): ImprovementRecord | null {
  const sample = sampleFromEngineReports(input)
  if (!sample) return null
  const report = buildImprovementReport(sample, [], undefined, {
    problemKey: `engine-loop:${input.skillName}`,
    rationale: `真实编码循环测量（off vs on，skill: ${input.skillName}）`,
    ...(ctx.model ? { model: ctx.model } : {}),
    batteryDigest: performanceBatteryDigest(),
    judge: JUDGE_VERSION,
  })
  const record: ImprovementRecord = {
    ...report,
    id: randomUUID(),
    timestamp: new Date().toISOString(),
  }
  appendImprovement(record)
  return record
}
