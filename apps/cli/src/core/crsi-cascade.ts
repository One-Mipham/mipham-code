/**
 * CRSI 评估级联 / 预筛（AlphaEvolve eval cascade / DGM staged evaluation 的 CRSI 落点）
 * —— measure-only，永不进任何 verdict / 闸门。
 *
 * 全量测量（`measureSkillDeltaRepeated`，默认 k=5 × 前/后两臂 × 全部绑定题）成本高。
 * 这里在它之前加一道**确定性的廉价预筛**：
 *   1. 从该 skill 绑定的 gate 题里按电池顺序取固定前 2 题（`CASCADE_SCREEN_MAX_TASKS`）；
 *   2. 只跑 post 臂 1 个采样（seed 0），拿到逐题结果分类；
 *   3. 只要**至少一题**产出可判分结果（通过或答错），预筛通过 → 照常跑全量 k=5；
 *   4. 只有**全部**预筛题都无可判分输出（空输出 / 截断 / 仪器故障）时才跳过全量，
 *      记一条 `CascadeSkipRecord`（`skipped: true`，**无 verdict**）。
 *
 * 纪律：
 *   - 预筛**从不推断** improved / regressed：它只看「有没有可判分的输出」，不看对错分数；
 *     全部答错也照常进入全量测量（那是质量信号，不是确定性的输出失效）。
 *   - 预筛样本**不复用**进全量样本：通过后全量重新采样（k 次两臂），预筛 token 单独记在
 *     `screenTokens`（records）或 `tokensUsed`（skip 台账）；缺席 = provider 未报 usage。
 *   - `sealed` / `ood` 永不进入预筛（`selectScreenTasks` 只认 gate 池）。
 *   - 不产 verdict、不进 `approvalBlockReason`、不改判定；跳过记录只供回执与 `/crsi stats`。
 *
 * 已知边界：预筛不解析 bun 的失败 stderr（那串文本不是稳定契约），因此「代码语法无效导致
 * 测试加载失败」在预筛里仍算 `wrong`（可判分输出），不会触发跳过 —— 只认空输出 / 截断 /
 * 仪器故障这三类确定性的「无可判分输出」。保守的代价是少数坏提案仍会进入全量测量。
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import type { Llm } from '../providers/llm'
import type { CrsiProposalOrigin, ImprovementRecord } from './improvement-track'
import {
  loadPerformanceTasks,
  measureSkillDeltaRepeated,
  resolveSkillProposal,
  runTaskPerformance,
  type PerformanceTask,
  type SkillDeltaSample,
  type TaskPerformanceResult,
} from './task-performance'

/** 预筛采样序号（第 1 次采样 = 0；全量测量的采样从 0 重新计，不复用预筛样本）。 */
export const CASCADE_SCREEN_SEED = 0
/** 固定预筛子集大小上限（按电池顺序取该 skill 绑定 gate 题的前 N 题）。 */
export const CASCADE_SCREEN_MAX_TASKS = 2

export type CascadeTaskOutcome = 'passed' | 'wrong' | 'truncated' | 'uncertain' | 'no-output'

export type CascadeScreenReason =
  'all-no-output' | 'all-truncated' | 'all-uncertain' | 'all-unusable' | 'no-tasks'

export interface CascadeScreenResult {
  skillName: string
  seed: number
  /** 预筛用到的 gate 题 id（固定子集，按电池顺序）。 */
  taskIds: string[]
  /** 是否通过预筛（只有通过才进入全量 k=5）。 */
  passed: boolean
  /** 未通过时的确定性原因；通过时缺席。 */
  reason?: CascadeScreenReason
  /** 逐题预筛分类（不含生成文本）。 */
  taskOutcomes: Array<{ id: string; outcome: CascadeTaskOutcome }>
  /** 预筛消耗的 token；缺席 = provider 未报 usage（不补 0）。只记录、不进判定。 */
  tokensUsed?: number
  durationMs: number
}

export type CascadeMeasurementResult =
  | { kind: 'not-applicable' }
  | { kind: 'screened'; screen: CascadeScreenResult }
  | { kind: 'measured'; screen: CascadeScreenResult; sample: SkillDeltaSample }
  | { kind: 'unmeasured'; screen: CascadeScreenResult }

/** 从任务集里选固定预筛子集：只认 gate 池、按电池顺序取前 N 题。 */
export function selectScreenTasks(tasks: PerformanceTask[], skillName: string): PerformanceTask[] {
  return tasks
    .filter((t) => (t.split ?? 'gate') === 'gate' && t.skill === skillName)
    .slice(0, CASCADE_SCREEN_MAX_TASKS)
}

/** 单题预筛分类：passed 优先；空输出与答错分开。 */
export function outcomeOfScreenedResult(r: TaskPerformanceResult): CascadeTaskOutcome {
  if (r.passed) return 'passed'
  if (r.uncertain) return 'uncertain'
  if (r.truncated) return 'truncated'
  if (r.noOutput) return 'no-output'
  return 'wrong'
}

/**
 * 纯判定：至少一题可判分（passed / wrong）即通过；全部无可判分输出时不通过并给确定性原因。
 * 这是「输出是否可用」的判据，不是质量判据 —— 绝不返回 improved / regressed。
 */
export function classifyScreen(outcomes: CascadeTaskOutcome[]): {
  passed: boolean
  reason?: CascadeScreenReason
} {
  if (outcomes.length === 0) return { passed: false, reason: 'no-tasks' }
  if (outcomes.some((o) => o === 'passed' || o === 'wrong')) return { passed: true }
  if (outcomes.every((o) => o === 'no-output')) return { passed: false, reason: 'all-no-output' }
  if (outcomes.every((o) => o === 'truncated')) return { passed: false, reason: 'all-truncated' }
  if (outcomes.every((o) => o === 'uncertain')) return { passed: false, reason: 'all-uncertain' }
  return { passed: false, reason: 'all-unusable' }
}

/**
 * 跑一次廉价预筛（post 臂、1 个 seed、固定子集）。
 * 返回 null = 不适用（非 skill 文件 / 无绑定 gate 题）—— 与 `measureSkillDeltaRepeated` 同门。
 */
export async function runCascadeScreen(
  llm: Llm,
  proposal: { filePath: string; originalContent?: string; newContent: string },
  opts?: { tasks?: PerformanceTask[] },
): Promise<CascadeScreenResult | null> {
  const resolved = resolveSkillProposal(proposal)
  if (!resolved) return null
  const tasks = selectScreenTasks(opts?.tasks ?? loadPerformanceTasks(), resolved.skillName)
  if (tasks.length === 0) return null
  const startedAt = Date.now()
  const report = await runTaskPerformance(llm, { tasks, skillText: resolved.postText })
  const taskOutcomes = report.results.map((r) => ({
    id: r.id,
    outcome: outcomeOfScreenedResult(r),
  }))
  const { passed, reason } = classifyScreen(taskOutcomes.map((x) => x.outcome))
  return {
    skillName: resolved.skillName,
    seed: CASCADE_SCREEN_SEED,
    taskIds: tasks.map((t) => t.id),
    passed,
    ...(reason ? { reason } : {}),
    taskOutcomes,
    ...(report.tokensUsed !== undefined ? { tokensUsed: report.tokensUsed } : {}),
    durationMs: Date.now() - startedAt,
  }
}

/**
 * 带评估级联的测量入口：预筛通过才跑全量 `measureSkillDeltaRepeated`；
 * 预筛不通过直接返回 `screened`（无 sample、无 verdict）。
 */
export async function measureSkillDeltaCascaded(
  llm: Llm,
  proposal: { filePath: string; originalContent?: string; newContent: string },
  opts?: { k?: number },
): Promise<CascadeMeasurementResult> {
  if (!resolveSkillProposal(proposal)) return { kind: 'not-applicable' }
  const screen = await runCascadeScreen(llm, proposal)
  if (!screen) return { kind: 'not-applicable' }
  if (!screen.passed) return { kind: 'screened', screen }
  const sample = await measureSkillDeltaRepeated(
    llm,
    proposal,
    opts?.k !== undefined ? { k: opts.k } : undefined,
  )
  if (!sample) return { kind: 'unmeasured', screen }
  return { kind: 'measured', screen, sample }
}

// ── 跳过台账（~/.mipham/crsi/cascade.jsonl；无 verdict） ──

export type CascadeSkipOutcome = 'failed' | 'unmeasured'

export interface CascadeSkipRecord {
  id: string
  timestamp: string
  skillName: string
  filePath: string
  description?: string
  origin?: CrsiProposalOrigin
  /** 预筛未通过的确定性原因（同 `CascadeScreenReason`）。 */
  reason: CascadeScreenReason
  /** failed = 候选输出不可用；unmeasured = 仪器故障 / 无预筛题。 */
  outcome: CascadeSkipOutcome
  screenSeed: number
  screenTaskIds: string[]
  taskOutcomes: Array<{ id: string; outcome: CascadeTaskOutcome }>
  /** 全量测量已跳过（无 verdict）；本记录专记跳过，恒为 true。 */
  skipped: true
  /** 预筛消耗的 token；缺席 = 未报 usage。 */
  tokensUsed?: number
  durationMs: number
}

export function screenOutcomeKind(reason: CascadeScreenReason): CascadeSkipOutcome {
  return reason === 'all-uncertain' || reason === 'no-tasks' ? 'unmeasured' : 'failed'
}

export function cascadeLedgerPath(): string {
  return miphamHome('crsi', 'cascade.jsonl')
}

export function readCascadeSkips(): CascadeSkipRecord[] {
  const file = cascadeLedgerPath()
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as CascadeSkipRecord]
      } catch {
        return [] // 坏行跳过：旁证台账不是裁决账本
      }
    })
}

export function appendCascadeSkip(record: CascadeSkipRecord): void {
  const file = cascadeLedgerPath()
  mkdirSync(miphamHome('crsi'), { recursive: true })
  const existing = readCascadeSkips()
  existing.push(record)
  atomicWriteFileSync(file, existing.map((r) => JSON.stringify(r)).join('\n') + '\n')
  try {
    chmodSync(file, 0o600)
  } catch {
    // best effort
  }
}

/** 由预筛结果构造跳过记录；预筛通过（或无原因）返回 null —— 不伪造跳过。 */
export function createCascadeSkipRecord(input: {
  screen: CascadeScreenResult
  filePath: string
  description?: string
  origin?: CrsiProposalOrigin
  now?: string
  id?: string
}): CascadeSkipRecord | null {
  const { screen } = input
  if (screen.passed || !screen.reason) return null
  return {
    id: input.id ?? randomUUID(),
    timestamp: input.now ?? new Date().toISOString(),
    skillName: screen.skillName,
    filePath: input.filePath,
    ...(input.description ? { description: input.description } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    reason: screen.reason,
    outcome: screenOutcomeKind(screen.reason),
    screenSeed: screen.seed,
    screenTaskIds: [...screen.taskIds],
    taskOutcomes: screen.taskOutcomes.map((t) => ({ ...t })),
    skipped: true,
    ...(screen.tokensUsed !== undefined ? { tokensUsed: screen.tokensUsed } : {}),
    durationMs: screen.durationMs,
  }
}

export function cascadeReasonLabel(reason: CascadeScreenReason): string {
  switch (reason) {
    case 'all-no-output':
      return '全部预筛题无可用输出'
    case 'all-truncated':
      return '全部预筛题被截断'
    case 'all-uncertain':
      return '全部预筛题未测得（仪器/上游故障）'
    case 'all-unusable':
      return '全部预筛题无可判分结果（混合失效）'
    case 'no-tasks':
      return '无可用预筛题'
  }
}

/** 回执上的只读跳过行；预筛通过返回 null（整行不打，回执不变）。 */
export function formatCascadeSkipLine(screen: CascadeScreenResult): string | null {
  if (screen.passed || !screen.reason) return null
  const tok = screen.tokensUsed !== undefined ? ` · 预筛 token ${screen.tokensUsed}` : ''
  return (
    `⏭️ 评估级联：预筛未通过（${cascadeReasonLabel(screen.reason)}；` +
    `seed ${screen.seed} × ${screen.taskIds.length} 题: ${screen.taskIds.join(', ')}${tok}）` +
    '——跳过全量测量（无 verdict；不进闸）。'
  )
}

// ── 只读统计（/crsi stats） ──

export interface CascadeSummary {
  recordsTotal: number
  recordsWithScreen: number
  recordsWithoutScreen: number
  skippedTotal: number
  skippedFailed: number
  skippedUnmeasured: number
  reasons: Record<CascadeScreenReason, number>
  screenTokens: { known: number; reported: number; unreported: number }
  skipTokens: { known: number; reported: number; unreported: number }
}

export function summarizeCascade(
  records: ImprovementRecord[],
  skips: CascadeSkipRecord[],
): CascadeSummary {
  const reasons: Record<CascadeScreenReason, number> = {
    'all-no-output': 0,
    'all-truncated': 0,
    'all-uncertain': 0,
    'all-unusable': 0,
    'no-tasks': 0,
  }
  const screenTokens = { known: 0, reported: 0, unreported: 0 }
  let recordsWithScreen = 0
  for (const r of records) {
    if (r.screenTaskIds === undefined && r.screenSeed === undefined) continue
    recordsWithScreen++
    if (r.screenTokens !== undefined) {
      screenTokens.known += r.screenTokens
      screenTokens.reported++
    } else {
      screenTokens.unreported++
    }
  }
  const skipTokens = { known: 0, reported: 0, unreported: 0 }
  let skippedFailed = 0
  let skippedUnmeasured = 0
  for (const s of skips) {
    reasons[s.reason] = (reasons[s.reason] ?? 0) + 1
    if (s.outcome === 'unmeasured') skippedUnmeasured++
    else skippedFailed++
    if (s.tokensUsed !== undefined) {
      skipTokens.known += s.tokensUsed
      skipTokens.reported++
    } else {
      skipTokens.unreported++
    }
  }
  return {
    recordsTotal: records.length,
    recordsWithScreen,
    recordsWithoutScreen: records.length - recordsWithScreen,
    skippedTotal: skips.length,
    skippedFailed,
    skippedUnmeasured,
    reasons,
    screenTokens,
    skipTokens,
  }
}

function fmtTokenTally(t: { known: number; reported: number; unreported: number }): string {
  if (t.reported === 0)
    return t.unreported === 0 ? '未测' : `未测得（0 条报 usage，${t.unreported} 条未报）`
  const unreported = t.unreported > 0 ? ` · ${t.unreported} 条未报 usage` : ''
  return `${t.known}（${t.reported} 条报 usage${unreported}）`
}

export function renderCascadeReport(
  records: ImprovementRecord[],
  skips: CascadeSkipRecord[],
): string {
  const s = summarizeCascade(records, skips)
  const lines: string[] = ['### 评估级联（AlphaEvolve / DGM，只读）']
  lines.push(
    `预筛：seed ${CASCADE_SCREEN_SEED} × 固定最多 ${CASCADE_SCREEN_MAX_TASKS} 题（post 臂、仅 gate 池）；` +
      '只有全部预筛题都无可判分输出（空输出/截断/仪器故障）才跳过全量 k=5。' +
      '预筛不产生 verdict、不进闸；预筛样本不复用进全量样本。',
  )
  lines.push(
    `全量测量: ${s.recordsTotal} 条（经预筛 ${s.recordsWithScreen} · 未走级联/旧记录 ${s.recordsWithoutScreen}）`,
  )
  const reasonPart = (Object.keys(s.reasons) as CascadeScreenReason[])
    .filter((k) => s.reasons[k] > 0)
    .map((k) => `${k} ${s.reasons[k]}`)
    .join(' · ')
  lines.push(
    `预筛跳过全量: ${s.skippedTotal} 次（failed ${s.skippedFailed} · unmeasured ${s.skippedUnmeasured}）` +
      (reasonPart ? `；原因: ${reasonPart}` : ''),
  )
  lines.push(
    `预筛 token: 记录侧 ${fmtTokenTally(s.screenTokens)}；跳过台账侧 ${fmtTokenTally(s.skipTokens)}`,
  )
  lines.push(
    '只读：跳过记录（skipped=true，无 verdict）落 `~/.mipham/crsi/cascade.jsonl`；不改判定、闸门或合并。',
  )
  return lines.join('\n')
}
