/**
 * 捕获率的编排层（有 LLM 调用、有子进程判定），算术全在 `capture-rate.ts`。
 *
 * 三臂：`off`（不注入）· `on`（注入被测 skill 文本）· `oracle`（手写参考解，
 * **零 LLM 调用**，本地跑该题的冻结测试）。sealed 只作为**旁证读数**给出，
 * 永不进入任何裁定。
 */

import type { Llm } from '../providers/llm'
import {
  abbaArmPlan,
  collectReportModels,
  loadPerformanceTasks,
  runTaskPerformance,
  taskOraclePasses,
  type PerformanceTask,
  type TaskPerformanceReport,
} from './task-performance'
import { evaluateArmModels, type ArmModelIdentity } from './crsi-instrument'
import { computeCapture, perTaskValue, type CaptureResult } from './capture-rate'
import { computeGeneralizationGap, type GeneralizationGap } from './crsi-generalization'

export interface CaptureMeasurement {
  /** 本轮 gate 池的题目 —— 分类表据此分组，调用方不再重复推导过滤条件。 */
  tasks: PerformanceTask[]
  /** k 次 off 运行（不注入）。 */
  off: TaskPerformanceReport[]
  /** k 次 on 运行（注入 skillText）。 */
  on: TaskPerformanceReport[]
  capture: CaptureResult
  /** 参考解是否全部通过自己的冻结测试。false ⇒ 上界不可信，整轮作废。 */
  oraclePassed: boolean
  /**
   * 正对照：把**同一臂**的读数喂给两侧，捕获率必须恰好为 0。
   * 不为 0 ⇒ 分子/分母/臂映射至少有一处接错了，整轮的其它读数都不可信。
   */
  controlRate: number | null
  /** sealed 池的同一套测量（每组 5 题；仍是过拟合旁证，不是第二读数）。 */
  sealed: { capture: CaptureResult; oraclePassed: boolean }
  /** RSI-Exam 泛化落差（只读旁证）：gate 与 sealed 的 on−off 配对增益差。 */
  generalization: GeneralizationGap
  /** 各臂仪器身份（gate off/on 臂请求观测到的解析模型）；不一致 ⇒ 本轮不是同一台仪器。 */
  armIdentity: ArmModelIdentity
}

interface Arms {
  off: TaskPerformanceReport[]
  on: TaskPerformanceReport[]
  capture: CaptureResult
  armIdentity: ArmModelIdentity
}

async function runArms(
  llm: Llm,
  tasks: PerformanceTask[],
  skillText: string,
  k: number,
  timeoutMs?: number,
): Promise<Arms> {
  const off: TaskPerformanceReport[] = new Array(k)
  const on: TaskPerformanceReport[] = new Array(k)
  const timeout = timeoutMs ? { timeoutMs } : {}
  // ABBA 配对臂序（RSI-Kernel 2612.33075）：每对重复 off→on→on→off 交错，
  // 让时间漂移在配对内抵消；数组仍按重复序号对齐。
  for (const step of abbaArmPlan(k, 'off' as const, 'on' as const)) {
    const report = await runTaskPerformance(llm, {
      tasks,
      ...(step.arm === 'on' ? { skillText } : {}),
      ...timeout,
    })
    if (step.arm === 'off') off[step.index] = report
    else on[step.index] = report
  }

  const toArm = (values: Map<string, number | null>) =>
    [...values].map(([taskId, value]) => ({ taskId, value }))

  const capture = computeCapture({
    off: toArm(
      perTaskValue(
        off.flatMap((r) => r.results),
        k,
      ),
    ),
    on: toArm(
      perTaskValue(
        on.flatMap((r) => r.results),
        k,
      ),
    ),
    total: tasks.length,
  })
  const armIdentity = evaluateArmModels(collectReportModels(off), collectReportModels(on))
  return { off, on, capture, armIdentity }
}

export async function measureCapture(
  llm: Llm,
  opts: { skillName: string; skillText: string; k?: number; timeoutMs?: number },
): Promise<CaptureMeasurement> {
  const k = opts.k ?? 3
  const all = loadPerformanceTasks({ pool: 'all' })
  const gateTasks = all.filter((t) => t.skill === opts.skillName && t.split === 'gate')
  const sealedTasks = all.filter((t) => t.skill === opts.skillName && t.split === 'sealed')

  const gate = await runArms(llm, gateTasks, opts.skillText, k, opts.timeoutMs)
  const sealed = await runArms(llm, sealedTasks, opts.skillText, k, opts.timeoutMs)

  // 正对照：同一臂两侧相等 ⇒ 率必须为 0。零成本，且能抓到臂接反/池映射错。
  // 取 **off 臂**：它的 headroom 正是真实率的分母，故真实率非 null 时这里必然也可算
  // （off 全满分的轮次本来就没有率，不需要另立一条「对照失效」的判据）。
  const offArm = [
    ...perTaskValue(
      gate.off.flatMap((r) => r.results),
      k,
    ),
  ].map(([taskId, value]) => ({
    taskId,
    value,
  }))
  const control = computeCapture({ off: offArm, on: offArm, total: gateTasks.length })

  const oraclePassed = gateTasks.every(taskOraclePasses)
  const sealedOraclePassed = sealedTasks.every(taskOraclePasses)
  const generalization = computeGeneralizationGap(
    {
      tasks: gateTasks,
      offResults: gate.off.flatMap((r) => r.results),
      onResults: gate.on.flatMap((r) => r.results),
      k,
    },
    {
      tasks: sealedTasks,
      offResults: sealed.off.flatMap((r) => r.results),
      onResults: sealed.on.flatMap((r) => r.results),
      k,
    },
  )

  return {
    tasks: gateTasks,
    off: gate.off,
    on: gate.on,
    capture: gate.capture,
    oraclePassed,
    controlRate: control.rate,
    sealed: { capture: sealed.capture, oraclePassed: sealedOraclePassed },
    generalization,
    armIdentity: gate.armIdentity,
  }
}

export interface SealedMeasurement {
  off: TaskPerformanceReport[]
  on: TaskPerformanceReport[]
  capture: CaptureResult
  /** 参考解是否全过自己的冻结测试。false ⇒ 读数不可信。 */
  oraclePassed: boolean
  /** 各臂仪器身份（只读；sealed/ood 不进裁定，故不用于作废）。 */
  armIdentity: ArmModelIdentity
}

/**
 * 只跑 sealed 池的独立读面（`/crsi bench --sealed`，设计 §4.3）。
 *
 * 它比 `--capture` 便宜（不跑 gate 臂），答的是同一个问题的一半：这份 skill 在
 * **没参与调参**的题上还吃得到多少。缺省 k=1 —— 它出的不是裁定数，是旁证数。
 */
export async function measureSealed(
  llm: Llm,
  opts: { skillName: string; skillText: string; k?: number; timeoutMs?: number },
): Promise<SealedMeasurement> {
  const k = opts.k ?? 1
  const tasks = loadPerformanceTasks({ pool: 'sealed' }).filter((t) => t.skill === opts.skillName)
  const arms = await runArms(llm, tasks, opts.skillText, k, opts.timeoutMs)
  const oraclePassed = tasks.every(taskOraclePasses)
  return {
    off: arms.off,
    on: arms.on,
    capture: arms.capture,
    oraclePassed,
    armIdentity: arms.armIdentity,
  }
}

/**
 * 只跑 ood 池的**跨任务族探针**（`/crsi bench --ood`）。
 *
 * 与 sealed 的关键差别：**不按 skill 绑定过滤**。OOD 要回答的正是「这份 skill 在它
 * 从未被绑定过的任务族上还吃得到多少」；按绑定过滤会把跨族读成同族。
 * 与 sealed 同一纪律：永不进裁定，样本小，只当探针读。
 */
export async function measureOod(
  llm: Llm,
  opts: { skillName: string; skillText: string; k?: number; timeoutMs?: number },
): Promise<SealedMeasurement> {
  const k = opts.k ?? 1
  const tasks = loadPerformanceTasks({ pool: 'ood' })
  const arms = await runArms(llm, tasks, opts.skillText, k, opts.timeoutMs)
  const oraclePassed = tasks.every(taskOraclePasses)
  return {
    off: arms.off,
    on: arms.on,
    capture: arms.capture,
    oraclePassed,
    armIdentity: arms.armIdentity,
  }
}
