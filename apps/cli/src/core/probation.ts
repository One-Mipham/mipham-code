/**
 * 试用期（probation）：合并之后、裁定之前。
 *
 * `/crsi modify --approve` 是终态 —— 合并后变坏只能靠人事后发现。本模块给
 * **有一次任务表现测量**的合并开一个观察窗：后续同口径重测满 N 次时出裁定；
 * 判为退化**只打印** `git revert <sha>`，**不执行**（破坏性 git 由人敲）。
 *
 * 边界（刻意）：没有随机信号就没有观察窗 —— `core/*.ts` 的合并不开窗，
 * 由 `/crsi stats` 明说「没有可用仪器」，而不是静默跳过。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import { classifyDelta, computeMinEffect, type ImprovementVerdict } from './improvement-track'

/** 观察窗长度：同一 skill、同一 gate 池、k≥3 的重测次数。 */
export const PROBATION_WINDOW = 3

/** 一次测量的仪器身份。**只比两边都已知的轴** —— 缺一侧 = 不可比，不当成不同。 */
export interface ProbationInstrument {
  model?: string
  batteryDigest?: string
  /** 判题器语义版本（`task-performance.ts` 的 `JUDGE_VERSION`）。 */
  judge?: string
}

/** 仪器轴，用于组合失效原因。 */
export type ProbationAxis = 'model' | 'battery' | 'judge'

/** 观察窗内仪器变了：窗口作废，不出一致性裁定。轴的每种组合各占一形。 */
export type ProbationInvalidation =
  | 'model-changed'
  | 'battery-changed'
  | 'judge-changed'
  | 'model-and-battery-changed'
  | 'model-and-judge-changed'
  | 'battery-and-judge-changed'
  | 'model-and-battery-and-judge-changed'

export interface ProbationRecord {
  id: string
  filePath: string
  skillName: string
  commitHash: string
  /**
   * 机制审计 join 键（RSI-Exam S3-2）：触发这次合并的决定 / 测量记录 id。
   * 缺席 = 旧记录 / 未标（不推断）。只记录、不进任何判定。
   */
  proposalId?: string
  /** 合并时的 k 个 post 臂采样（不是标量：噪声要用它估）。 */
  baselineScores: number[]
  /** 观察窗内每次同口径重测。 */
  checks: number[]
  /** 组内 gate 题数 —— 地板 = 两题步长 = `2 × (100 / poolSize)`。 */
  poolSize: number
  /** 合并时实测用的模型。缺席 = 无法确定（旧记录 / 挂载了不暴露模型的 llm）⇒ 不比。 */
  model?: string
  /** 合并时任务电池的内容摘要。缺席语义同 `model`。 */
  batteryDigest?: string
  /** 合并时的判题器语义版本（`JUDGE_VERSION`）。缺席语义同 `model`。 */
  judge?: string
  /** 窗口未满时**缺席**（与 `inconclusive` 不同形）。 */
  verdict?: ImprovementVerdict
  /** 裁定 / 作废写出时刻（回滚恢复时间从检出起算）；缺席 = 旧记录 / 窗口未结（未测得）。 */
  settledAt?: string
  /**
   * 观察窗内仪器变了 ⇒ 窗口作废，**不出** `improved`/`regressed`。
   * 与 `verdict: 'inconclusive'` 不同形：「没测出效果」≠「前后不是同一台仪器」。
   */
  invalidated?: ProbationInvalidation
  /**
   * 这次合并没有任何随机仪器可用（例如改了 `core/*.ts`）。
   * 登记它是为了**说出来** —— 静默跳过会让「没有仪器」和「没有合并」同形。
   */
  noInstrument?: true
  timestamp: string
}

export function probationPath(): string {
  return miphamHome('crsi', 'probation.jsonl')
}

export function readProbations(): ProbationRecord[] {
  const file = probationPath()
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as ProbationRecord]
      } catch {
        return [] // 残留坏行跳过，不抛（与引入台账同口径）
      }
    })
}

function writeProbations(records: ProbationRecord[]): void {
  mkdirSync(miphamHome('crsi'), { recursive: true })
  atomicWriteFileSync(
    probationPath(),
    records.map((r) => JSON.stringify(r)).join('\n') + (records.length > 0 ? '\n' : ''),
  )
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length
}

function stdDev(xs: number[]): number {
  if (xs.length < 2) return 0
  const m = mean(xs)
  const variance = xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)
  return Math.sqrt(variance)
}

/** 地板 = 两题步长（4 题池即 50）：单题翻转不判退化。 */
export function probationMinEffect(baseline: number[], checks: number[], poolSize: number): number {
  const noise = Math.max(stdDev(baseline), stdDev(checks))
  return computeMinEffect(noise, 2 * (100 / Math.max(1, poolSize)))
}

export function openProbation(
  rec: Omit<ProbationRecord, 'id' | 'checks' | 'verdict' | 'invalidated' | 'timestamp'>,
): void {
  const records = readProbations()
  records.push({
    ...rec,
    id: randomUUID(),
    checks: [],
    timestamp: new Date().toISOString(),
  })
  writeProbations(records)
}

/**
 * 登记一次「没有随机仪器」的合并。它没有基线、永远不会结算 —— 存在的唯一目的
 * 是让 `/crsi stats` 说得出这句话，而不是让这次合并从台账里消失。
 */
export function recordNoInstrument(rec: {
  filePath: string
  commitHash: string
  proposalId?: string
}): void {
  const records = readProbations()
  records.push({
    id: randomUUID(),
    filePath: rec.filePath,
    skillName: rec.filePath,
    commitHash: rec.commitHash,
    ...(rec.proposalId !== undefined ? { proposalId: rec.proposalId } : {}),
    baselineScores: [],
    checks: [],
    poolSize: 0,
    noInstrument: true,
    timestamp: new Date().toISOString(),
  })
  writeProbations(records)
}

/**
 * 只比**两边都已知**的轴：旧记录缺 `model` 时那条轴不可比，不许当成不同
 * （与 improvement-track 的 SIM 模型轴同一条尺子）。
 */
const AXIS_ORDER: ProbationAxis[] = ['model', 'battery', 'judge']
const AXIS_FIELD = { model: 'model', battery: 'batteryDigest', judge: 'judge' } as const

function instrumentMismatch(
  rec: ProbationRecord,
  now: ProbationInstrument | undefined,
): ProbationInvalidation | undefined {
  if (!now) return undefined
  const changed: ProbationAxis[] = []
  for (const axis of AXIS_ORDER) {
    const field = AXIS_FIELD[axis]
    const before = rec[field]
    const after = now[field]
    if (before !== undefined && after !== undefined && before !== after) changed.push(axis)
  }
  return invalidationFromAxes(changed)
}

/** 有序轴组合 → 字面量（无类型断言；7 种组合显式列出）。 */
function invalidationFromAxes(axes: ProbationAxis[]): ProbationInvalidation | undefined {
  const key = axes.join('+')
  switch (key) {
    case '':
      return undefined
    case 'model':
      return 'model-changed'
    case 'battery':
      return 'battery-changed'
    case 'judge':
      return 'judge-changed'
    case 'model+battery':
      return 'model-and-battery-changed'
    case 'model+judge':
      return 'model-and-judge-changed'
    case 'battery+judge':
      return 'battery-and-judge-changed'
    case 'model+battery+judge':
      return 'model-and-battery-and-judge-changed'
    default:
      // Axes 只可能按 AXIS_ORDER 生成，到这里说明调用点坏了。
      throw new Error(`unexpected instrument axes: ${key}`)
  }
}

const INVALIDATION_LABELS: Record<ProbationInvalidation, string> = {
  'model-changed': '模型变了',
  'battery-changed': '任务电池变了',
  'judge-changed': '判题器变了',
  'model-and-battery-changed': '模型与任务电池都变了',
  'model-and-judge-changed': '模型与判题器都变了',
  'battery-and-judge-changed': '任务电池与判题器都变了',
  'model-and-battery-and-judge-changed': '模型、任务电池与判题器都变了',
}

/** 作废原因的人话（stats 与 bench 行共用，避免两处各写一份映射）。 */
export function invalidationLabel(inv: ProbationInvalidation): string {
  // 台账可能被手改坏：未知值原样回显，不打印 undefined。
  return INVALIDATION_LABELS[inv] ?? inv
}

/**
 * 给最近一条未结的该 skill 记录追加一次读数。窗口满 N 次时写 verdict。
 * 若这次读数的仪器与合并时不同 ⇒ 窗口立即作废、不出 verdict（不是等满窗口才判）。
 * 没有未结窗口 ⇒ `null`（不是抛错：调用方可能对任何 bench 结果都调一次）。
 */
export function settleProbation(
  skillName: string,
  score: number,
  instrument?: ProbationInstrument,
): ProbationRecord | null {
  const records = readProbations()
  let idx = -1
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!
    if (
      !r.noInstrument &&
      r.skillName === skillName &&
      r.verdict === undefined &&
      r.invalidated === undefined
    ) {
      idx = i
      break
    }
  }
  if (idx < 0) return null

  const rec = records[idx]!
  const checks = [...rec.checks, score]
  const invalidated = instrumentMismatch(rec, instrument)
  const updated: ProbationRecord = {
    ...rec,
    checks,
    ...(invalidated ? { invalidated } : {}),
  }
  // 仪器变了 ⇒ 窗口作废（这次读数保留为作废依据，不再等满窗口、不出 verdict）。
  if (!invalidated && checks.length >= PROBATION_WINDOW) {
    const minEffect = probationMinEffect(rec.baselineScores, checks, rec.poolSize)
    updated.verdict = classifyDelta(mean(checks) - mean(rec.baselineScores), minEffect)
  }
  if (invalidated || updated.verdict !== undefined) {
    updated.settledAt = new Date().toISOString()
  }
  records[idx] = updated
  writeProbations(records)
  return updated
}

/** `/crsi stats` 的试用期段。空数组 = 没有试用期记录，不打任何行。 */
export function formatProbationLines(): string[] {
  const records = readProbations()
  if (records.length === 0) return []
  const lines = ['', '### 试用期（probation）', '']
  for (const r of records) {
    if (r.noInstrument) {
      lines.push(`- ${r.filePath}: no stochastic instrument for this merge`)
      continue
    }
    if (r.invalidated) {
      lines.push(
        `- ${r.skillName}: 仪器变更（${invalidationLabel(r.invalidated)}），观察窗作废（已收 ${r.checks.length} 次，不出裁定）`,
      )
      continue
    }
    const base = mean(r.baselineScores).toFixed(1)
    if (r.verdict === undefined) {
      lines.push(
        `- ${r.skillName}: ${r.checks.length}/${PROBATION_WINDOW}（基线 ${base}）—— 观察中`,
      )
      continue
    }
    lines.push(`- ${r.skillName}: ${r.verdict}（基线 ${base}，${r.checks.length} 次重测）`)
    if (r.verdict === 'regressed') {
      // 只打印。破坏性 git 操作由人执行 —— 本模块不调用任何 git 命令。
      lines.push(`  - 建议回退：\`git revert ${r.commitHash}\``)
    }
  }
  return lines
}
