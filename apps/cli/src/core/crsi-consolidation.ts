/**
 * 巩固打包（Robota-RSI，arXiv 2612.13193v1，只读 · 未判定）。
 *
 * Robota-RSI 把自改进 harness 写成 (P 策略, L 可执行库)，并新增「巩固」阶段：
 * 把反复出现的工具组合打包成带检查与有界恢复的技能（暴露为原生工具），目标是在
 * **成功率不降**的前提下降低期望执行成本 C(H)（按未缓存输入 / 缓存输入 / 输出
 * token 计价）。论文实测巩固让每决策输出 token 从约 2,840 降到 325，同解布局上
 * 时间 10.12→6.81 分钟、模型成本 −45.5%（决策数反升 6.35→17.99 也不碍事）。
 * 技能形态是 ⟨(g_i 原语, v_i 检查, ρ_i 有界恢复 ≤ R_i)⟩，失败时返回失败阶段与原因。
 *
 * 本模块做确定性只读近似：
 *   1. 会话日志挖「重复成功工具序列」（2–5 步、≥2 次出现、至少两个不同工具）——
 *      候选可打包为技能/脚本/命令的过程单元；报出现次数、会话数、平均返回字符
 *      （成本代理：日志无逐调用 usage，不冒充美元）。
 *   2. 会话日志挖「恢复调用对」（失败调用紧接成功调用，≥2 次）—— 有界恢复 ρ
 *      的候选素材。
 *   3. 改进台账的巩固选择（Eq. 1）：两臂总 token 齐全的记录按「成本降 + 成功率
 *      保持/提升（verdict ≠ regressed）」分类为 consolidation-win 等。
 * 只读：不打印任何输入/输出正文，不写台账、不进任何 verdict / 闸门 / 试用期。
 */
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'
import { interruptedCallNotice, interruptedEffectNotice } from './session-log'
import {
  loadSessionLogs,
  type LoadedSessionLogs,
  type SessionInsightsInput,
} from './session-insights'

export const CONSOLIDATION_MIN_NGRAM = 2
export const CONSOLIDATION_MAX_NGRAM = 5
export const CONSOLIDATION_MIN_OCCURRENCES = 2
export const CONSOLIDATION_TOP_N = 10

export type CallOutcome = 'ok' | 'fail' | 'unknown'

export interface ToolCallFact {
  name: string
  outcome: CallOutcome
  resultChars: number
}

function safeToolName(name: unknown): string {
  if (typeof name !== 'string' || name.length === 0) return '(unknown tool)'
  // 控制字符剥掉再截断；工具名来自日志，不能让它破坏单行报告。
  return name.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 80)
}

function isUnknownNotice(content: string): boolean {
  return content === interruptedCallNotice() || content === interruptedEffectNotice()
}

/**
 * 每个会话按时间序抽出工具调用事实（名字 / 结果三态 / 结果字符数）。
 * 与 `crsi-session-failures.ts` 同一双形状口径：`tool/call` + `tool/result` 为主，
 * 旧日志缺 `tool/call` 时退回 assistant `tool_use` 块的顺序。
 * 没有结果的调用记 `unknown`（不当作成功也不当作失败）。
 */
export function extractToolCallFacts(inputs: SessionInsightsInput[]): ToolCallFact[][] {
  const sessions: ToolCallFact[][] = []
  for (const input of inputs) {
    const facts: ToolCallFact[] = []
    const indexById = new Map<string, number>()
    for (const event of input.events) {
      if (event.type !== 'tool/call') continue
      indexById.set(event.id, facts.length)
      facts.push({ name: safeToolName(event.name), outcome: 'unknown', resultChars: 0 })
    }
    if (facts.length === 0) {
      for (const event of input.events) {
        if (event.type !== 'assistant/message' || !Array.isArray(event.message.content)) continue
        for (const block of event.message.content) {
          if (block.type !== 'tool_use') continue
          indexById.set(block.id, facts.length)
          facts.push({ name: safeToolName(block.name), outcome: 'unknown', resultChars: 0 })
        }
      }
    }
    for (const event of input.events) {
      if (event.type === 'tool/result') {
        const idx = indexById.get(event.id)
        if (idx === undefined) continue
        const fact = facts[idx]!
        const content = (event.result.content ?? '') || (event.result.error ?? '')
        fact.resultChars = content.length
        if (event.result.outcome === 'unknown' || isUnknownNotice(content)) {
          fact.outcome = 'unknown'
        } else {
          fact.outcome = event.result.success !== false ? 'ok' : 'fail'
        }
      } else if (event.type === 'user/message' && Array.isArray(event.message.content)) {
        for (const block of event.message.content) {
          if (block.type !== 'tool_result') continue
          const idx = indexById.get(block.tool_use_id)
          if (idx === undefined) continue
          const fact = facts[idx]!
          const content = block.content ?? ''
          fact.resultChars = content.length
          if (isUnknownNotice(content)) fact.outcome = 'unknown'
          else fact.outcome = block.is_error === true ? 'fail' : 'ok'
        }
      } else if (event.type === 'tool/outcome') {
        const idx = indexById.get(event.id)
        if (idx === undefined) continue
        const fact = facts[idx]!
        if (event.outcome === 'unknown') fact.outcome = 'unknown'
        else fact.outcome = event.success ? 'ok' : 'fail'
      }
    }
    sessions.push(facts)
  }
  return sessions
}

export interface ConsolidationCandidate {
  sequence: string[]
  occurrences: number
  sessions: number
  callsPerOccurrence: number
  /** 每次出现的平均返回字符数（成本代理）；无字符读数 ⇒ null。 */
  avgResultChars: number | null
  totalResultChars: number
}

export interface RecoveryMotif {
  failedTool: string
  recoveredBy: string
  count: number
  sessions: number
}

export interface ConsolidationMining {
  sessions: number
  calls: number
  unknownOutcomes: number
  /** 通过门槛的候选总数（`candidates` 可能只保留 top-N）。 */
  candidateTotal: number
  candidates: ConsolidationCandidate[]
  recoveryTotal: number
  recoveries: RecoveryMotif[]
}

interface CandidateAcc {
  sequence: string[]
  occurrences: number
  sessions: Set<string>
  totalResultChars: number
  charObservations: number
}

/** 从会话工具调用事实挖重复成功序列与恢复调用对（纯函数、只读）。 */
export function mineConsolidation(
  inputs: SessionInsightsInput[],
  opts: { topN?: number } = {},
): ConsolidationMining {
  const topN = opts.topN ?? CONSOLIDATION_TOP_N
  const factsBySession = extractToolCallFacts(inputs)
  let calls = 0
  let unknownOutcomes = 0
  const cands = new Map<string, CandidateAcc>()
  const recs = new Map<
    string,
    { failedTool: string; recoveredBy: string; count: number; sessions: Set<string> }
  >()

  for (let s = 0; s < factsBySession.length; s++) {
    const facts = factsBySession[s]!
    const sessionName = inputs[s]?.name ?? `session-${s}`
    calls += facts.length
    for (const f of facts) if (f.outcome === 'unknown') unknownOutcomes += 1

    // 连续成功段 → n-gram（2..5 步）。
    let i = 0
    while (i < facts.length) {
      if (facts[i]!.outcome !== 'ok') {
        i += 1
        continue
      }
      let j = i
      while (j < facts.length && facts[j]!.outcome === 'ok') j += 1
      const run = facts.slice(i, j)
      for (let len = CONSOLIDATION_MIN_NGRAM; len <= CONSOLIDATION_MAX_NGRAM; len++) {
        for (let start = 0; start + len <= run.length; start++) {
          const window = run.slice(start, start + len)
          const names = window.map((w) => w.name)
          if (new Set(names).size <= 1) continue
          const key = names.join('\u0000')
          const acc =
            cands.get(key) ??
            ({
              sequence: names,
              occurrences: 0,
              sessions: new Set<string>(),
              totalResultChars: 0,
              charObservations: 0,
            } satisfies CandidateAcc)
          acc.occurrences += 1
          acc.sessions.add(sessionName)
          for (const w of window) {
            acc.totalResultChars += w.resultChars
            acc.charObservations += 1
          }
          cands.set(key, acc)
        }
      }
      i = j
    }

    // 恢复调用对：失败调用后紧接成功调用。
    for (let k = 0; k + 1 < facts.length; k++) {
      const a = facts[k]!
      const b = facts[k + 1]!
      if (a.outcome !== 'fail' || b.outcome !== 'ok') continue
      const key = `${a.name}\u0000${b.name}`
      const acc = recs.get(key) ?? {
        failedTool: a.name,
        recoveredBy: b.name,
        count: 0,
        sessions: new Set<string>(),
      }
      acc.count += 1
      acc.sessions.add(sessionName)
      recs.set(key, acc)
    }
  }

  const candidatesAll: Array<ConsolidationCandidate & { key: string }> = [...cands.entries()]
    .map(([key, acc]) => ({
      sequence: acc.sequence,
      occurrences: acc.occurrences,
      sessions: acc.sessions.size,
      callsPerOccurrence: acc.sequence.length,
      avgResultChars: acc.charObservations > 0 ? acc.totalResultChars / acc.charObservations : null,
      totalResultChars: acc.totalResultChars,
      key,
    }))
    .filter((c) => c.occurrences >= CONSOLIDATION_MIN_OCCURRENCES)
    .sort(
      (a, b) =>
        b.occurrences - a.occurrences ||
        b.totalResultChars - a.totalResultChars ||
        b.sequence.length - a.sequence.length ||
        a.key.localeCompare(b.key),
    )
  const recoveriesAll: Array<RecoveryMotif & { key: string }> = [...recs.entries()]
    .map(([key, acc]) => ({
      failedTool: acc.failedTool,
      recoveredBy: acc.recoveredBy,
      count: acc.count,
      sessions: acc.sessions.size,
      key,
    }))
    .filter((r) => r.count >= CONSOLIDATION_MIN_OCCURRENCES)
    .sort((a, b) => b.count - a.count || b.sessions - a.sessions || a.key.localeCompare(b.key))

  const strip = <T extends { key: string }>(rows: T[]): Array<Omit<T, 'key'>> =>
    rows.slice(0, topN).map(({ key: _key, ...rest }) => rest)

  const candidates = strip(candidatesAll) as ConsolidationCandidate[]
  const recoveries = strip(recoveriesAll) as RecoveryMotif[]
  return {
    sessions: factsBySession.length,
    calls,
    unknownOutcomes,
    candidateTotal: candidatesAll.length,
    candidates,
    recoveryTotal: recoveriesAll.length,
    recoveries,
  }
}

/** 从真实会话日志收集（默认 `~/.mipham/sessions`，与失败信号共用 loadSessionLogs 预算）。 */
export function collectConsolidationCandidates(loaded: LoadedSessionLogs = loadSessionLogs()): {
  report: ConsolidationMining
  skippedFiles: number
  skippedLines: number
} {
  return {
    report: mineConsolidation(loaded.inputs),
    skippedFiles: loaded.skippedFiles,
    skippedLines: loaded.skippedLines,
  }
}

export type ConsolidationSelectionClass =
  'consolidation-win' | 'cheaper-regressed' | 'gain-without-cost-drop' | 'other'

export interface ConsolidationSelectionRow {
  recordId: string
  skillName?: string
  timestamp?: string
  verdict: ImprovementVerdict
  baselineTokens: number
  postTokens: number
  tokenDeltaPct: number
  class: ConsolidationSelectionClass
}

export interface ConsolidationSelectionSummary {
  records: number
  measurable: number
  tokenUnmeasured: number
  consolidationWins: number
  cheaperRegressed: number
  gainWithoutCostDrop: number
  rows: ConsolidationSelectionRow[]
}

function tokenSum(arr: number[] | undefined): number | null {
  if (!Array.isArray(arr) || arr.length === 0) return null
  if (!arr.every((x) => typeof x === 'number' && Number.isFinite(x))) return null
  return arr.reduce((a, b) => a + b, 0)
}

/**
 * 台账侧「巩固选择」读数：Eq. 1 的确定性近似 —— 两臂总 token 齐全时，看成本降低
 * 是否与成功率保持/提升同时成立。token 缺席 = 未测得（不补 0）；不进任何判定。
 */
export function computeConsolidationSelection(
  records: ImprovementRecord[],
): ConsolidationSelectionSummary {
  const byId = new Map<string, ImprovementRecord>()
  for (const r of records) byId.set(r.id, r)
  const deduped = [...byId.values()]
  const rows: ConsolidationSelectionRow[] = []
  for (const r of deduped) {
    const base = tokenSum(r.baselineTokens)
    const post = tokenSum(r.postTokens)
    if (base === null || post === null || base <= 0) continue
    const costLower = post < base
    const maintained = r.verdict !== 'regressed'
    const cls: ConsolidationSelectionClass =
      costLower && maintained
        ? 'consolidation-win'
        : costLower && r.verdict === 'regressed'
          ? 'cheaper-regressed'
          : !costLower && r.verdict === 'improved'
            ? 'gain-without-cost-drop'
            : 'other'
    rows.push({
      recordId: r.id,
      ...(r.skillName ? { skillName: r.skillName } : {}),
      ...(r.timestamp ? { timestamp: r.timestamp } : {}),
      verdict: r.verdict,
      baselineTokens: base,
      postTokens: post,
      tokenDeltaPct: Math.round(((post - base) / base) * 1000) / 10,
      class: cls,
    })
  }
  rows.sort(
    (a, b) =>
      (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.recordId.localeCompare(b.recordId),
  )
  return {
    records: deduped.length,
    measurable: rows.length,
    tokenUnmeasured: deduped.length - rows.length,
    consolidationWins: rows.filter((r) => r.class === 'consolidation-win').length,
    cheaperRegressed: rows.filter((r) => r.class === 'cheaper-regressed').length,
    gainWithoutCostDrop: rows.filter((r) => r.class === 'gain-without-cost-drop').length,
    rows,
  }
}

function charText(n: number | null): string {
  return n === null ? '—' : `${Math.round(n)}`
}

export function renderConsolidationReport(
  mining: ConsolidationMining,
  selection: ConsolidationSelectionSummary,
  loaded: { skippedFiles?: number; skippedLines?: number } = {},
): string {
  const lines: string[] = ['', '### 🧩 巩固打包（Robota-RSI，只读 · 未判定）']
  lines.push(
    '说明: Robota-RSI（arXiv 2612.13193v1）的「巩固」把反复出现的工具组合打包成带检查与有界恢复的技能（原生工具），选择目标是在成功率不降的前提下最小化期望执行成本 C(H)（按输入/缓存/输出 token 计价；论文实测输出 token/决策 2,840→325、成本 −45.5%）。本读数做确定性近似：会话日志挖重复成功工具序列（2–5 步）与「失败→成功」恢复调用对（只露工具名与计数，不露输入/输出正文）；改进台账按两臂总 token 与 verdict 分类「成本降且成功率保持/提升」。日志无逐调用 usage，token 只记未测得、以返回字符数作代理。只读，不写台账、不进任何 verdict / 闸门 / 试用期。',
  )
  const skipped =
    loaded.skippedFiles || loaded.skippedLines
      ? `（跳过文件 ${loaded.skippedFiles ?? 0} · 行 ${loaded.skippedLines ?? 0}）`
      : ''
  lines.push(
    `- 会话读数: ${mining.sessions} 个会话 · ${mining.calls} 次工具调用 · 结果未知 ${mining.unknownOutcomes} 次${skipped}`,
  )

  lines.push(
    `- 成功序列候选（长度 ${CONSOLIDATION_MIN_NGRAM}–${CONSOLIDATION_MAX_NGRAM} · ≥${CONSOLIDATION_MIN_OCCURRENCES} 次出现 · 至少两个不同工具）:`,
  )
  if (mining.candidates.length === 0) {
    lines.push('  - 未发现重复成功序列（未测得 ≠ 0）。')
  } else {
    lines.push('  ', '  | 序列 | 出现 | 会话数 | 均返回字符 |', '  |------|------|------|------|')
    for (const c of mining.candidates) {
      lines.push(
        `  | ${c.sequence.join(' → ')} | ${c.occurrences} | ${c.sessions} | ${charText(c.avgResultChars)} |`,
      )
    }
    if (mining.candidateTotal > mining.candidates.length) {
      lines.push(`    … 另有 ${mining.candidateTotal - mining.candidates.length} 条未列出`)
    }
  }

  lines.push(`- 恢复调用对（失败调用后紧接成功调用 · ≥${CONSOLIDATION_MIN_OCCURRENCES} 次）:`)
  if (mining.recoveries.length === 0) {
    lines.push('  - 未发现重复恢复调用对（未测得 ≠ 0）。')
  } else {
    for (const r of mining.recoveries) {
      lines.push(
        `  - \`${r.failedTool}\` 失败 → \`${r.recoveredBy}\` 成功 × ${r.count}（${r.sessions} 会话）`,
      )
    }
    if (mining.recoveryTotal > mining.recoveries.length) {
      lines.push(`    … 另有 ${mining.recoveryTotal - mining.recoveries.length} 条未列出`)
    }
  }

  lines.push('- 台账巩固选择（成功率保持/提升且两臂总 token 下降）:')
  if (selection.measurable === 0) {
    lines.push(
      `  - 暂无两臂 token 齐全的可计记录（token 未测得 ${selection.tokenUnmeasured}/${selection.records} 条）。`,
    )
  } else {
    lines.push(
      `  - 可计记录 ${selection.measurable}/${selection.records} · consolidation-win ${selection.consolidationWins} · 降价但 regressed ${selection.cheaperRegressed} · 增益但成本未降 ${selection.gainWithoutCostDrop} · token 未测得 ${selection.tokenUnmeasured}`,
    )
    for (const r of selection.rows.slice(0, 6)) {
      const sign = r.tokenDeltaPct >= 0 ? '+' : ''
      lines.push(
        `  - ${r.recordId}${r.skillName ? ` · ${r.skillName}` : ''} [${r.verdict}] · tokens ${r.baselineTokens} → ${r.postTokens}（${sign}${r.tokenDeltaPct.toFixed(1)}%）· ${r.class}`,
      )
    }
    if (selection.rows.length > 6) {
      lines.push(`    … 另有 ${selection.rows.length - 6} 条未列出`)
    }
  }
  return lines.join('\n')
}
