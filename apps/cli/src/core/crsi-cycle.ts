/**
 * P0-5：`/crsi cycle` 的纯逻辑部分（有界、可测）。
 *
 * 顺序：结算试用期（调用方给测量回调）→ 处理收件箱 → 产出候选（调用方给 propose
 * 回调）→ 停待人工批准。**永不自动 merge**。所有步骤可独立失败；预算用尽即停。
 */
import type { ProbationRecord } from './probation'
import { PROBATION_WINDOW } from './probation'

export interface CrsiCycleBudget {
  /** 最多结算几个 open probation（默认 1）。0 = 不结算。 */
  maxSettle?: number
  /** 最多产出几个候选（默认 1）。0 = 不产出。 */
  maxPropose?: number
}

export interface CrsiCycleSteps {
  /** 到期待结算的试用期（非 noInstrument、无 verdict、未作废、窗口未满）。 */
  due: ProbationRecord[]
  /** 去重后的 skill 名（保持首次出现顺序）。 */
  skills: string[]
}

/** 哪些 probation 还开着、需要同口径重测。 */
export function openProbations(records: readonly ProbationRecord[]): ProbationRecord[] {
  return records.filter(
    (r) =>
      !r.noInstrument &&
      r.verdict === undefined &&
      r.invalidated === undefined &&
      r.checks.length < PROBATION_WINDOW,
  )
}

export function summarizeOpenProbations(records: readonly ProbationRecord[]): CrsiCycleSteps {
  const due = openProbations(records)
  const skills: string[] = []
  for (const r of due) {
    if (!skills.includes(r.skillName)) skills.push(r.skillName)
  }
  return { due, skills }
}

export interface CrsiCycleRunOptions {
  records: ProbationRecord[]
  budget?: CrsiCycleBudget
  /**
   * 对某 skill 跑一次同口径重测并结算；返回一条人读摘要（或 null = 跳过）。
   * 调用方负责预算（LLM / 任务电池）与异常捕获。
   */
  settleSkill?: (skillName: string) => Promise<string | null | undefined>
  /** 处理收件箱（刷新 pending）；返回 pending 条数。 */
  processInbox?: () => Promise<number> | number
  /**
   * 产出候选（`/crsi propose --pending` 等）；返回结果摘要。绝不直接 approve。
   */
  proposeCandidate?: () => Promise<string | null | undefined>
}

export interface CrsiCycleSummary {
  probationsDue: number
  probationsTried: number
  settleLines: string[]
  skippedNoInstrument: number
  pendingLessons: number
  proposalsTried: number
  proposalLines: string[]
}

/**
 * 跑一轮有界 cycle。只调用传入的回调，不碰 git / 不 approve / 不 merge。
 */
export async function runCrsiCycle(opts: CrsiCycleRunOptions): Promise<CrsiCycleSummary> {
  const budget = {
    maxSettle: Math.max(0, opts.budget?.maxSettle ?? 1),
    maxPropose: Math.max(0, opts.budget?.maxPropose ?? 1),
  }
  const { due, skills } = summarizeOpenProbations(opts.records)
  const skippedNoInstrument = opts.records.filter(
    (r) => r.noInstrument && r.verdict === undefined,
  ).length

  const settleLines: string[] = []
  let probationsTried = 0
  if (opts.settleSkill) {
    for (const skill of skills) {
      if (probationsTried >= budget.maxSettle) break
      probationsTried++
      try {
        const line = await opts.settleSkill(skill)
        if (line) settleLines.push(line)
      } catch (err) {
        settleLines.push(
          `⚠️ 试用期结算失败（${skill}）：${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }
  }

  let pendingLessons = 0
  if (opts.processInbox) {
    try {
      pendingLessons = await opts.processInbox()
    } catch (err) {
      settleLines.push(`⚠️ 收件箱处理失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const proposalLines: string[] = []
  let proposalsTried = 0
  if (opts.proposeCandidate && budget.maxPropose > 0 && pendingLessons > 0) {
    proposalsTried = 1
    try {
      const line = await opts.proposeCandidate()
      if (line) proposalLines.push(line)
    } catch (err) {
      proposalLines.push(`⚠️ 候选产出失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    probationsDue: due.length,
    probationsTried,
    settleLines,
    skippedNoInstrument,
    pendingLessons,
    proposalsTried,
    proposalLines,
  }
}

export function renderCrsiCycleSummary(summary: CrsiCycleSummary): string {
  const lines = [
    '## 🔄 CRSI cycle（有界 · 停待人工批准）',
    '',
    `试用期判到期: ${summary.probationsDue}（本次尝试结算 ${summary.probationsTried}）` +
      (summary.skippedNoInstrument > 0
        ? ` · 另有 ${summary.skippedNoInstrument} 条 noInstrument 不可结算`
        : ''),
  ]
  for (const l of summary.settleLines) lines.push(`- ${l}`)
  lines.push(`收件箱待并入教训: ${summary.pendingLessons}`)
  if (summary.proposalsTried === 0) {
    lines.push('候选产出: 无（没有待并入教训或预算为 0）')
  } else {
    lines.push('候选产出: 1')
    for (const l of summary.proposalLines) lines.push(`- ${l}`)
  }
  lines.push(
    '',
    '边界：本命令只做结算 / 收件箱刷新 / 产出候选；**不自动 approve、不自动 merge**。',
    '候选停止后需人工 `/crsi modify --approve` 或 `--reject`。',
  )
  return lines.join('\n')
}
