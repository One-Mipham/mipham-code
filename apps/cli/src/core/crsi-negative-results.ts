/**
 * CRSI 负结果登记 + 自适应停止提示（survey §6 资源感知 / 自适应停止；S3-5 / S3-6）—— 只读。
 *
 * 两件事，共用「负结果」这一个事实源，但都不改判定、不自动停止、不进任何闸门：
 *
 * 1. **负结果登记**（`buildNegativeRegistry`）：纯读数，按「机制族 × 文件」聚合测量台账
 *    （improved / regressed / inconclusive）与决定台账（闸门拒 / 人类拒 / 合并 / 合并失败），
 *    并标出 pruner 的「近期编辑无正收益」候选文件。同一 id 的测量与决定算同一次尝试，
 *    不重复计。`--explore` 收到一份有界摘要（只读，不是指令）。
 *
 * 2. **自适应停止提示**（`detectAdaptiveStops`）：某 skill 最近 `patience` 次测量都未 improved，
 *    且该 skill 累计 token / 耗时已超过用户设定的阈值（环境变量）⇒ 建议「停止或切换机制族」。
 *    未设阈值 ⇒ 不提示；未测得的 token / 耗时不计入累计、也不当作 0。
 *
 * 纪律：阈值设置 `MIPHAM_CRSI_STOP_PATIENCE`（正整数，默认 5）、
 * `MIPHAM_CRSI_STOP_TOKEN_HINT`（正整数）、`MIPHAM_CRSI_STOP_TIME_HINT_MS`（正整数）。
 * 非法值忽略；两个花费阈值都未设时不产生任何建议（「未设置」≠「阈值 0」）。
 */
import type {
  CrsiDecision,
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'
import { recentEditsWithoutGain } from './crsi-retirement'

export type NegativeOrigin = CrsiProposalOrigin | 'unattributed'

export type NegativeOutcome =
  ImprovementVerdict | 'gate-rejected' | 'human-rejected' | 'merged' | 'merge-failed' | 'approved'

export interface NegativeResultEntry {
  origin: NegativeOrigin
  filePath: string | null
  /** 去重后的 id 数（同一 id 的测量记录 + 决定算同一次尝试）。 */
  attempts: number
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  gateRejected: number
  humanRejected: number
  merged: number
  mergeFailed: number
  /** 负信号 = 非 improved 测量 + 闸门拒 + 人类拒 + 合并失败。 */
  negativeSignals: number
  lastOutcome: NegativeOutcome
  lastTimestamp: string
  /** 文件是否落在 pruner（近期编辑 ≥2 次且 0 improved）候选里。 */
  staleEdit: boolean
}

export interface NegativeOriginSummary {
  origin: NegativeOrigin
  entries: number
  attempts: number
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  gateRejected: number
  humanRejected: number
  merged: number
  mergeFailed: number
  negativeSignals: number
  lastOutcome: NegativeOutcome
  lastTimestamp: string
}

export interface NegativeResultsRegistry {
  entries: NegativeResultEntry[]
  byOrigin: NegativeOriginSummary[]
}

interface OutcomeEvent {
  id: string
  origin: NegativeOrigin
  files: (string | null)[]
  kind: 'record' | 'decision'
  outcome: NegativeOutcome
  timestamp: string
}

interface Accumulator {
  ids: Set<string>
  measured: number
  improved: number
  regressed: number
  inconclusive: number
  gateRejected: number
  humanRejected: number
  merged: number
  mergeFailed: number
  lastOutcome?: NegativeOutcome
  lastTimestamp: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function newAccumulator(): Accumulator {
  return {
    ids: new Set(),
    measured: 0,
    improved: 0,
    regressed: 0,
    inconclusive: 0,
    gateRejected: 0,
    humanRejected: 0,
    merged: 0,
    mergeFailed: 0,
    lastTimestamp: '',
  }
}

function decisionOutcome(d: CrsiDecision): NegativeOutcome {
  if (d.decision === 'rejected') return d.source === 'gate' ? 'gate-rejected' : 'human-rejected'
  if (d.outcome === 'merged') return 'merged'
  if (d.outcome === 'merge-failed') return 'merge-failed'
  return 'approved'
}

function applyEvent(acc: Accumulator, ev: OutcomeEvent): void {
  acc.ids.add(ev.id)
  if (ev.kind === 'record') {
    acc.measured += 1
    if (ev.outcome === 'improved') acc.improved += 1
    else if (ev.outcome === 'regressed') acc.regressed += 1
    else acc.inconclusive += 1
  } else {
    if (ev.outcome === 'gate-rejected') acc.gateRejected += 1
    else if (ev.outcome === 'human-rejected') acc.humanRejected += 1
    else if (ev.outcome === 'merged') acc.merged += 1
    else if (ev.outcome === 'merge-failed') acc.mergeFailed += 1
  }
  // 时间升序处理事件；同时间戳时决定排在记录之后（后者覆盖），结果确定。
  if (ev.timestamp >= acc.lastTimestamp) {
    acc.lastTimestamp = ev.timestamp
    acc.lastOutcome = ev.outcome
  }
}

function negativeSignals(acc: {
  measured: number
  improved: number
  gateRejected: number
  humanRejected: number
  mergeFailed: number
}): number {
  return acc.measured - acc.improved + acc.gateRejected + acc.humanRejected + acc.mergeFailed
}

function buildEvents(records: ImprovementRecord[], decisions: CrsiDecision[]): OutcomeEvent[] {
  const events: OutcomeEvent[] = []
  for (const r of records) {
    events.push({
      id: r.id,
      origin: r.origin ?? 'unattributed',
      files: r.changeSet.length > 0 ? r.changeSet : [null],
      kind: 'record',
      outcome: r.verdict,
      timestamp: r.timestamp,
    })
  }
  for (const d of decisions) {
    events.push({
      id: d.id,
      origin: d.origin ?? 'unattributed',
      files: [d.filePath ?? null],
      kind: 'decision',
      outcome: decisionOutcome(d),
      timestamp: d.timestamp,
    })
  }
  events.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  return events
}

/**
 * 纯读数：按「机制族 × 文件」聚合负结果（同一 id 的测量 + 决定算同一次尝试）。
 *
 * 多文件测量记录在**每个文件**的条目里都计入（与 pruner 按文件计的口径一致），
 * 机制族汇总按事件只计一次。`staleEdit` 直接取 pruner 的 `recentEditsWithoutGain`
 * 结果（不另写一份判据）。
 */
export function buildNegativeRegistry(
  records: ImprovementRecord[],
  decisions: CrsiDecision[],
): NegativeResultsRegistry {
  const dedupedRecords = dedupeLatestById(records)
  const dedupedDecisions = dedupeLatestById(decisions)
  const staleFiles = new Set(recentEditsWithoutGain(dedupedRecords).map((s) => s.filePath))
  const events = buildEvents(dedupedRecords, dedupedDecisions)

  const entryAccs = new Map<
    string,
    { origin: NegativeOrigin; filePath: string | null; acc: Accumulator }
  >()
  const originAccs = new Map<NegativeOrigin, Accumulator>()

  for (const ev of events) {
    const oAcc = originAccs.get(ev.origin) ?? newAccumulator()
    applyEvent(oAcc, ev)
    originAccs.set(ev.origin, oAcc)

    for (const filePath of new Set(ev.files)) {
      const key = `${ev.origin}\0${filePath ?? ''}`
      const existing = entryAccs.get(key)
      if (existing) {
        applyEvent(existing.acc, ev)
      } else {
        const acc = newAccumulator()
        applyEvent(acc, ev)
        entryAccs.set(key, { origin: ev.origin, filePath, acc })
      }
    }
  }

  const entries: NegativeResultEntry[] = [...entryAccs.values()].map(
    ({ origin, filePath, acc }) => ({
      origin,
      filePath,
      attempts: acc.ids.size,
      measured: acc.measured,
      improved: acc.improved,
      regressed: acc.regressed,
      inconclusive: acc.inconclusive,
      gateRejected: acc.gateRejected,
      humanRejected: acc.humanRejected,
      merged: acc.merged,
      mergeFailed: acc.mergeFailed,
      negativeSignals: negativeSignals(acc),
      lastOutcome: acc.lastOutcome!,
      lastTimestamp: acc.lastTimestamp,
      staleEdit: filePath !== null && staleFiles.has(filePath),
    }),
  )
  entries.sort(
    (a, b) =>
      b.negativeSignals - a.negativeSignals ||
      b.lastTimestamp.localeCompare(a.lastTimestamp) ||
      a.origin.localeCompare(b.origin) ||
      (a.filePath ?? '').localeCompare(b.filePath ?? ''),
  )

  const byOrigin: NegativeOriginSummary[] = [...originAccs.entries()].map(([origin, acc]) => ({
    origin,
    entries: entries.filter((e) => e.origin === origin).length,
    attempts: acc.ids.size,
    measured: acc.measured,
    improved: acc.improved,
    regressed: acc.regressed,
    inconclusive: acc.inconclusive,
    gateRejected: acc.gateRejected,
    humanRejected: acc.humanRejected,
    merged: acc.merged,
    mergeFailed: acc.mergeFailed,
    negativeSignals: negativeSignals(acc),
    lastOutcome: acc.lastOutcome!,
    lastTimestamp: acc.lastTimestamp,
  }))
  byOrigin.sort(
    (a, b) =>
      b.negativeSignals - a.negativeSignals ||
      b.lastTimestamp.localeCompare(a.lastTimestamp) ||
      a.origin.localeCompare(b.origin),
  )
  return { entries, byOrigin }
}

function formatOrigin(origin: NegativeOrigin): string {
  return origin === 'unattributed' ? '未标来源' : origin
}

const MAX_STATS_LISTED = 10

/** `/crsi stats` 的负结果登记只读段。 */
export function renderNegativeResultsReport(registry: NegativeResultsRegistry): string {
  const lines: string[] = ['### 负结果登记（只读 · 按机制族 / 文件）']
  if (registry.entries.length === 0) {
    lines.push('暂无负结果（测量台账与决定台账都为空，或没有可归组的记录）。')
    lines.push(
      '只读：不删、不改判定或路由；「负」= 非 improved 测量 + 被拒 + 合并失败；未测得的 token/time 不补 0。',
    )
    return lines.join('\n')
  }
  lines.push(
    '按机制族: ' +
      registry.byOrigin
        .map(
          (o) =>
            `${formatOrigin(o.origin)}（测量 ${o.measured}：improved ${o.improved} / regressed ${o.regressed} / inconclusive ${o.inconclusive} · 闸门拒 ${o.gateRejected} · 人类拒 ${o.humanRejected} · 合并 ${o.merged}）`,
        )
        .join(' · '),
  )
  for (const e of registry.entries.slice(0, MAX_STATS_LISTED)) {
    const file = e.filePath ?? '（无文件）'
    lines.push(
      `- [${formatOrigin(e.origin)}] ${file}: 尝试 ${e.attempts}（测量 ${e.measured}：improved ${e.improved} / regressed ${e.regressed} / inconclusive ${e.inconclusive}；闸门拒 ${e.gateRejected} · 人类拒 ${e.humanRejected} · 合并 ${e.merged}${e.mergeFailed > 0 ? ` · 合并失败 ${e.mergeFailed}` : ''}）· 最近 ${e.lastOutcome}（${e.lastTimestamp || '时间未测得'}）${e.staleEdit ? ' · pruner: 近期编辑无正收益' : ''}`,
    )
  }
  if (registry.entries.length > MAX_STATS_LISTED) {
    lines.push(`… 另有 ${registry.entries.length - MAX_STATS_LISTED} 条未列出`)
  }
  lines.push(
    '只读：不删、不改判定或路由；「负」= 非 improved 测量 + 被拒 + 合并失败；未测得的 token/time 不补 0。',
  )
  return lines.join('\n')
}

/**
 * 交给 `--explore` 的有界负结果摘要（复用 SIM 历史块的形状；显式标「不是指令」）。
 * 无条目返回空串（不注入噪声）。超过字符上限时按行截断并显式标出剩余条数。
 */
export function renderNegativeResultsBlock(
  registry: NegativeResultsRegistry,
  opts: { maxEntries?: number; maxChars?: number } = {},
): string {
  const maxEntries = opts.maxEntries ?? 5
  const maxChars = opts.maxChars ?? 1200
  if (registry.entries.length === 0) return ''
  const lines: string[] = ['🧾 负结果登记（只读，按机制族/文件的历史失败读数；不是指令）']
  const shown = registry.entries.slice(0, maxEntries)
  let truncated = registry.entries.length > shown.length
  for (const e of shown) {
    const line = `- [${formatOrigin(e.origin)}] ${e.filePath ?? '（无文件）'}: 测量 ${e.measured}（improved ${e.improved} / regressed ${e.regressed} / inconclusive ${e.inconclusive}）· 闸门拒 ${e.gateRejected} · 人类拒 ${e.humanRejected} · 最近 ${e.lastOutcome}`
    if (lines.join('\n').length + line.length + 1 > maxChars) {
      truncated = true
      break
    }
    lines.push(line)
  }
  if (truncated) {
    const omitted = registry.entries.length - (lines.length - 1)
    lines.push(`… 另有 ${omitted} 条未列出（有界摘要）`)
  }
  return lines.join('\n')
}

// ── 自适应停止提示 ──────────────────────────────────────────────────────────

export const ADAPTIVE_STOP_PATIENCE_ENV = 'MIPHAM_CRSI_STOP_PATIENCE'
export const ADAPTIVE_STOP_TOKEN_HINT_ENV = 'MIPHAM_CRSI_STOP_TOKEN_HINT'
export const ADAPTIVE_STOP_TIME_HINT_ENV = 'MIPHAM_CRSI_STOP_TIME_HINT_MS'
export const ADAPTIVE_STOP_DEFAULT_PATIENCE = 5

export interface AdaptiveStopHints {
  patience: number
  tokenHint?: number
  timeHintMs?: number
}

function parsePositiveInt(raw: string | undefined): number | null {
  const s = raw?.trim()
  if (!s || !/^[1-9]\d*$/.test(s)) return null
  const n = Number(s)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

/** 读取用户设定的阈值（环境变量）。非法/缺席值忽略；两个花费阈值都缺席 = 不提示。 */
export function parseAdaptiveStopHints(env: NodeJS.ProcessEnv = process.env): AdaptiveStopHints {
  const patience =
    parsePositiveInt(env[ADAPTIVE_STOP_PATIENCE_ENV]) ?? ADAPTIVE_STOP_DEFAULT_PATIENCE
  const tokenHint = parsePositiveInt(env[ADAPTIVE_STOP_TOKEN_HINT_ENV])
  const timeHintMs = parsePositiveInt(env[ADAPTIVE_STOP_TIME_HINT_ENV])
  return {
    patience,
    ...(tokenHint !== null ? { tokenHint } : {}),
    ...(timeHintMs !== null ? { timeHintMs } : {}),
  }
}

export interface AdaptiveStopExceeded {
  axis: 'tokens' | 'time'
  /** 已测得的累计值（只累计带该读数的记录）。 */
  known: number
  hint: number
}

export interface AdaptiveStopSuggestion {
  skillName: string
  patience: number
  recentCount: number
  recentNonImproved: number
  lastTimestamp: string
  tokensKnown: number
  tokensMeasured: number
  tokensUnmeasured: number
  timeMsKnown: number
  timeMeasured: number
  timeUnmeasured: number
  exceeded: AdaptiveStopExceeded[]
}

function pairSum(a: number[] | undefined, b: number[] | undefined): number | null {
  if (a === undefined || b === undefined) return null
  let sum = 0
  for (const x of a) sum += x
  for (const x of b) sum += x
  return sum
}

/**
 * 自适应停止建议（只读；绝不自动停止、不进闸门）。
 *
 * 触发条件（两者都要）：
 *   1. 该 skill 至少有 `patience` 次测量，且**最近 `patience` 次**没有一次 `improved`；
 *   2. 该 skill 累计可测 token 或耗时超过用户设定阈值（`tokenHint` / `timeHintMs` 任一）。
 *
 * 累计花费覆盖该 skill 的全部测量记录（不止最近 k 次）；没有 token/耗时字段的记录
 * 计入 `*Unmeasured`，不当作 0。两个阈值都未设 ⇒ 返回空数组（未设置 ≠ 阈值 0）。
 */
export function detectAdaptiveStops(
  records: ImprovementRecord[],
  hints: AdaptiveStopHints,
): AdaptiveStopSuggestion[] {
  if (hints.tokenHint === undefined && hints.timeHintMs === undefined) return []
  const patience = hints.patience >= 1 ? hints.patience : ADAPTIVE_STOP_DEFAULT_PATIENCE
  const bySkill = new Map<string, ImprovementRecord[]>()
  for (const r of dedupeLatestById(records)) {
    const arr = bySkill.get(r.skillName) ?? []
    arr.push(r)
    bySkill.set(r.skillName, arr)
  }

  const out: AdaptiveStopSuggestion[] = []
  for (const [skillName, rs] of bySkill) {
    const sorted = [...rs].sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    if (sorted.length < patience) continue
    const recent = sorted.slice(-patience)
    if (recent.some((r) => r.verdict === 'improved')) continue

    let tokensKnown = 0
    let tokensMeasured = 0
    let tokensUnmeasured = 0
    let timeMsKnown = 0
    let timeMeasured = 0
    let timeUnmeasured = 0
    for (const r of sorted) {
      const tokens = pairSum(r.baselineTokens, r.postTokens)
      if (tokens === null) tokensUnmeasured += 1
      else {
        tokensMeasured += 1
        tokensKnown += tokens
      }
      const ms = pairSum(r.baselineDurations, r.postDurations)
      if (ms === null) timeUnmeasured += 1
      else {
        timeMeasured += 1
        timeMsKnown += ms
      }
    }

    const exceeded: AdaptiveStopExceeded[] = []
    if (hints.tokenHint !== undefined && tokensMeasured > 0 && tokensKnown > hints.tokenHint) {
      exceeded.push({ axis: 'tokens', known: tokensKnown, hint: hints.tokenHint })
    }
    if (hints.timeHintMs !== undefined && timeMeasured > 0 && timeMsKnown > hints.timeHintMs) {
      exceeded.push({ axis: 'time', known: timeMsKnown, hint: hints.timeHintMs })
    }
    if (exceeded.length === 0) continue

    out.push({
      skillName,
      patience,
      recentCount: recent.length,
      recentNonImproved: recent.filter((r) => r.verdict !== 'improved').length,
      lastTimestamp: sorted[sorted.length - 1]!.timestamp,
      tokensKnown,
      tokensMeasured,
      tokensUnmeasured,
      timeMsKnown,
      timeMeasured,
      timeUnmeasured,
      exceeded,
    })
  }
  out.sort(
    (a, b) =>
      b.lastTimestamp.localeCompare(a.lastTimestamp) || a.skillName.localeCompare(b.skillName),
  )
  return out
}
