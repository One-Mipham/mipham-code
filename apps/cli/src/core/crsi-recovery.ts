/**
 * 回滚 / 恢复事件记账（论文 arXiv 2611 §10.2 / §10.5，只读报告 + 显式 / git-sync 事件写侧）。
 *
 * 试用期（probation）判为 `regressed` 时**只打印** `git revert <sha>` 建议，不执行任何 git
 * 命令；此前台账里没有「实际是否回滚、用什么方法、多久恢复」的记录。本模块补这一层：
 *   - 事件台账 `~/.mipham/crsi/recovery.jsonl`（append-only，0600）：`rollback`（撤销一次
 *     已合并变更）/ `recovery`（恢复到先前状态）。
 *   - 记录方式：显式 `--record`（人登记实际动作）或 `--sync`（从 `git log` 里扫标准
 *     `git revert` 提交，正文含 `This reverts commit <sha>.`；revert 的 revert 记为
 *     `recovery` 并记 `restoredTo`）。**不执行**任何 git 写操作。
 *   - 报告/`/crsi stats` 把 regressed 建议与事件按 commitHash / proposalId 精确 join，
 *     给出已记录 / 未记录（未记录 ≠ 未执行）、方法分布、recovery time（合并→首次回滚；
 *     有 `settledAt` 的新试用期记录另给 检出→首次回滚；旧记录缺 settledAt ⇒ 未测得）。
 *
 * 只记录、只读展示，不进任何判定 / 闸门 / 试用期 / 合并。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import { readProbations, type ProbationRecord } from './probation'

export type RecoveryEventKind = 'rollback' | 'recovery'

export const RECOVERY_EVENT_KINDS: readonly RecoveryEventKind[] = ['rollback', 'recovery']

export type RecoveryMethod =
  'git-revert' | 'manual-edit' | 'rule-disable' | 'rule-restore' | 'archived-branch' | 'other'

export const RECOVERY_METHODS: readonly RecoveryMethod[] = [
  'git-revert',
  'manual-edit',
  'rule-disable',
  'rule-restore',
  'archived-branch',
  'other',
]

export type RecoveryEventSource = 'manual' | 'git-log'

export interface RecoveryEvent {
  at: string
  kind: RecoveryEventKind
  method: RecoveryMethod
  /** 被回滚 / 恢复的变更提交（与 probation.commitHash / decision.commitHash 精确 join）。 */
  commitHash?: string
  /** 执行回滚产生的提交（git revert 的 HEAD）；用于去重与追溯。 */
  revertCommitHash?: string
  proposalId?: string
  skillName?: string
  filePath?: string
  /** 恢复到的目标（revert-of-revert 的原提交 / 归档分支 / 规则 id 等）。 */
  restoredTo?: string
  reason?: string
  /** 人工登记 vs 从 git 历史同步（缺席 = 旧记录 / 未标）。 */
  source?: RecoveryEventSource
}

export function isRecoveryEventKind(value: unknown): value is RecoveryEventKind {
  return value === 'rollback' || value === 'recovery'
}

export function isRecoveryMethod(value: unknown): value is RecoveryMethod {
  return typeof value === 'string' && (RECOVERY_METHODS as readonly string[]).includes(value)
}

export function recoveryPath(): string {
  return miphamHome('crsi', 'recovery.jsonl')
}

/** 提交哈希比较：大小写不敏感且允许 ≥7 位前缀（短 sha 与完整 sha 可互认）。 */
export function hashRefsMatch(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const x = a.toLowerCase()
  const y = b.toLowerCase()
  if (x === y) return true
  const shorter = x.length <= y.length ? x : y
  const longer = x.length <= y.length ? y : x
  return shorter.length >= 7 && longer.startsWith(shorter)
}

function parseRecoveryEvent(raw: unknown): RecoveryEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.at !== 'string' || !obj.at) return null
  if (!isRecoveryEventKind(obj.kind)) return null
  if (!isRecoveryMethod(obj.method)) return null
  const out: RecoveryEvent = { at: obj.at, kind: obj.kind, method: obj.method }
  if (typeof obj.commitHash === 'string' && obj.commitHash) out.commitHash = obj.commitHash
  if (typeof obj.revertCommitHash === 'string' && obj.revertCommitHash) {
    out.revertCommitHash = obj.revertCommitHash
  }
  if (typeof obj.proposalId === 'string' && obj.proposalId) out.proposalId = obj.proposalId
  if (typeof obj.skillName === 'string' && obj.skillName) out.skillName = obj.skillName
  if (typeof obj.filePath === 'string' && obj.filePath) out.filePath = obj.filePath
  if (typeof obj.restoredTo === 'string' && obj.restoredTo) out.restoredTo = obj.restoredTo
  if (typeof obj.reason === 'string') out.reason = obj.reason
  if (obj.source === 'manual' || obj.source === 'git-log') out.source = obj.source
  if (!out.commitHash && !out.proposalId && !out.restoredTo) return null
  return out
}

/** 读事件台账；坏行跳过（与其它台账同一容错口径）。 */
export function readRecoveryEvents(path = recoveryPath()): RecoveryEvent[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: RecoveryEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = parseRecoveryEvent(JSON.parse(trimmed))
      if (parsed) out.push(parsed)
    } catch {
      // 坏行跳过
    }
  }
  return out
}

/** 追加事件（0600）。空列表视为成功；路径不是普通文件时返回 false。 */
export function appendRecoveryEvents(
  events: readonly RecoveryEvent[],
  path = recoveryPath(),
): boolean {
  if (events.length === 0) return true
  mkdirSync(dirname(path), { recursive: true })
  const payload = events.map((e) => JSON.stringify(e)).join('\n') + '\n'
  return appendRegularFileSync(path, payload, { mode: 0o600 })
}

/** 去重：有 revertCommitHash 的按它判断；一侧缺席时退回 kind+method+commit+restoredTo。 */
export function findDuplicateRecoveryEvent(
  events: readonly RecoveryEvent[],
  candidate: RecoveryEvent,
): RecoveryEvent | undefined {
  return events.find((e) => {
    if (candidate.revertCommitHash && e.revertCommitHash) {
      return e.revertCommitHash.toLowerCase() === candidate.revertCommitHash.toLowerCase()
    }
    return (
      e.kind === candidate.kind &&
      e.method === candidate.method &&
      hashRefsMatch(e.commitHash, candidate.commitHash) &&
      (e.restoredTo ?? '') === (candidate.restoredTo ?? '')
    )
  })
}

function defaultKindForMethod(method: RecoveryMethod): RecoveryEventKind {
  return method === 'rule-restore' || method === 'archived-branch' ? 'recovery' : 'rollback'
}

export interface ManualRecoveryInput {
  at?: string
  kind?: RecoveryEventKind
  method: RecoveryMethod
  commit?: string
  proposal?: string
  revertCommitHash?: string
  restoredTo?: string
  reason?: string
}

export type ManualRecoveryBuildResult =
  { ok: true; event: RecoveryEvent; matched?: ProbationRecord } | { ok: false; error: string }

/**
 * 把人工登记的参数解析成事件：`--proposal <id>` 必须命中一条试用期记录（fail-closed），
 * `--commit <sha>` 命中则补齐 proposalId / skillName / filePath，未命中按通用事件记录。
 */
export function buildManualRecoveryEvent(
  input: ManualRecoveryInput,
  probations: readonly ProbationRecord[],
): ManualRecoveryBuildResult {
  if (!isRecoveryMethod(input.method)) {
    return { ok: false, error: `未知回滚 / 恢复方法：${String(input.method)}` }
  }
  if (input.kind && !isRecoveryEventKind(input.kind)) {
    return { ok: false, error: `未知事件类型：${String(input.kind)}` }
  }
  const commit = input.commit?.trim()
  const proposal = input.proposal?.trim()
  if (!commit && !proposal && !input.restoredTo?.trim()) {
    return {
      ok: false,
      error:
        '需要 --commit <sha>、--proposal <id> 或 --restored-to <target>（指定被回滚 / 恢复的变更）',
    }
  }
  let matched: ProbationRecord | undefined
  if (proposal) {
    matched = [...probations].reverse().find((p) => p.proposalId === proposal)
    if (!matched) return { ok: false, error: `未找到试用期记录（proposalId）：${proposal}` }
  } else if (commit) {
    matched = [...probations].reverse().find((p) => hashRefsMatch(p.commitHash, commit))
  }
  const commitHash = matched?.commitHash ?? commit
  const event: RecoveryEvent = {
    at: input.at ?? new Date().toISOString(),
    kind: input.kind ?? defaultKindForMethod(input.method),
    method: input.method,
    ...(commitHash ? { commitHash } : {}),
    ...(matched?.proposalId ? { proposalId: matched.proposalId } : {}),
    ...(matched?.skillName ? { skillName: matched.skillName } : {}),
    ...(matched?.filePath ? { filePath: matched.filePath } : {}),
    ...(input.revertCommitHash?.trim()
      ? { revertCommitHash: input.revertCommitHash.trim().toLowerCase() }
      : {}),
    ...(input.restoredTo?.trim() ? { restoredTo: input.restoredTo.trim() } : {}),
    ...(input.reason?.trim() ? { reason: input.reason.trim().slice(0, 500) } : {}),
    source: 'manual',
  }
  if (!event.commitHash && !event.proposalId && !event.restoredTo) {
    return { ok: false, error: '事件缺少目标（commitHash / proposalId / restoredTo）' }
  }
  return matched ? { ok: true, event, matched } : { ok: true, event }
}

// ── git 历史里的实际 revert（只读扫描；revert 的 revert 记为 recovery） ──

export interface GitRevertRecord {
  revertCommitHash: string
  revertedCommitHash: string
  at: string
}

export const GIT_REVERT_LOG_FORMAT = '%x1e%H%x1f%cI%x1f%B'

/** 读 git log（只读）。失败（非 git 仓库 / 无 git）返回 null，不抛。 */
export function collectGitRevertLog(repoRoot: string): string | null {
  try {
    return execFileSync('git', ['log', `--format=${GIT_REVERT_LOG_FORMAT}`], {
      cwd: repoRoot,
      encoding: 'utf-8',
      timeout: 10_000,
      maxBuffer: 32 * 1024 * 1024,
    })
  } catch {
    return null
  }
}

/** 解析 git log 输出：标准 `git revert` 正文含 `This reverts commit <sha>.`。 */
export function parseGitRevertLog(output: string): GitRevertRecord[] {
  const out: GitRevertRecord[] = []
  const seen = new Set<string>()
  for (const chunk of output.split('\x1e')) {
    if (!chunk.trim()) continue
    const parts = chunk.split('\x1f')
    if (parts.length < 3) continue
    const hash = parts[0]!.trim()
    const at = parts[1]!.trim()
    if (!hash || !at) continue
    const body = parts.slice(2).join('\x1f')
    const match = body.match(/This reverts commit ([0-9a-f]{7,40})/i)
    if (!match) continue
    const revertCommitHash = hash.toLowerCase()
    if (seen.has(revertCommitHash)) continue
    seen.add(revertCommitHash)
    out.push({
      revertCommitHash,
      revertedCommitHash: match[1]!.toLowerCase(),
      at,
    })
  }
  return out
}

function findRevertByHash(
  reverts: readonly GitRevertRecord[],
  hash: string,
): GitRevertRecord | undefined {
  return reverts.find((r) => hashRefsMatch(r.revertCommitHash, hash))
}

/**
 * 把 git revert 记录映射成事件：
 *   - 普通 revert → `rollback`；
 *   - revert 掉一条 revert 提交 → `recovery`（restoredTo = 原提交），恢复按原提交 join 建议。
 * 命中试用期记录（commitHash 匹配）则补齐 proposalId / skillName / filePath。
 */
export function gitRevertRecordsToEvents(
  reverts: readonly GitRevertRecord[],
  probations: readonly ProbationRecord[],
): RecoveryEvent[] {
  const events: RecoveryEvent[] = []
  for (const r of reverts) {
    const inner = findRevertByHash(reverts, r.revertedCommitHash)
    const isReapply = Boolean(inner)
    const targetHash = isReapply ? inner!.revertedCommitHash : r.revertedCommitHash
    const matched = [...probations].reverse().find((p) => hashRefsMatch(p.commitHash, targetHash))
    const commitHash = matched?.commitHash ?? targetHash
    events.push({
      at: r.at,
      kind: isReapply ? 'recovery' : 'rollback',
      method: 'git-revert',
      commitHash,
      revertCommitHash: r.revertCommitHash,
      ...(matched?.proposalId ? { proposalId: matched.proposalId } : {}),
      ...(matched?.skillName ? { skillName: matched.skillName } : {}),
      ...(matched?.filePath ? { filePath: matched.filePath } : {}),
      ...(isReapply ? { restoredTo: commitHash } : {}),
      source: 'git-log',
    })
  }
  return events
}

export interface RecoveryGitSyncResult {
  scanned: number
  appended: number
  skipped: number
  written: boolean
  error?: string
}

/**
 * `--sync`：扫 git log 的标准 revert 提交，把尚未记账的事件追加到 recovery.jsonl。
 * 台账里已有的（按 revertCommitHash 或 kind+method+commit+restoredTo 去重）跳过。
 */
export function syncRecoveryFromGit(
  opts: {
    repoRoot?: string
    probations?: readonly ProbationRecord[]
    events?: readonly RecoveryEvent[]
    path?: string
    /** 测试注入用：直接给出 git log 文本，不 spawn git。 */
    logText?: string
  } = {},
): RecoveryGitSyncResult {
  const path = opts.path ?? recoveryPath()
  const events = opts.events ?? readRecoveryEvents(path)
  const probations = opts.probations ?? readProbations()
  const logText =
    opts.logText !== undefined ? opts.logText : collectGitRevertLog(opts.repoRoot ?? process.cwd())
  if (logText === null) {
    return {
      scanned: 0,
      appended: 0,
      skipped: 0,
      written: false,
      error: 'git log 读取失败（不是 git 仓库或 git 不可用）',
    }
  }
  const reverts = parseGitRevertLog(logText)
  const candidates = gitRevertRecordsToEvents(reverts, probations)
  const known = [...events]
  const toAppend: RecoveryEvent[] = []
  let skipped = 0
  for (const candidate of candidates) {
    if (findDuplicateRecoveryEvent(known, candidate)) {
      skipped += 1
      continue
    }
    toAppend.push(candidate)
    known.push(candidate)
  }
  const written = appendRecoveryEvents(toAppend, path)
  return { scanned: reverts.length, appended: toAppend.length, skipped, written }
}

// ── 报告：regressed 建议 × 实际事件 ──

export interface RegressionSuggestionRow {
  probationId: string
  proposalId?: string
  skillName: string
  filePath: string
  commitHash: string
  mergedAt: string
  /** 试用期裁定时刻（新记录才有；旧记录缺 settledAt ⇒ 未测得）。 */
  detectedAt?: string
  suggestedCommand: string
  events: RecoveryEvent[]
  status: 'rolled-back' | 'recovered' | 'unrecorded'
  timeToRollbackSinceMergeMs?: number
  timeToRollbackSinceDetectionMs?: number
}

export interface DurationStats {
  count: number
  meanMs: number
  medianMs: number
}

export interface RecoverySummary {
  suggestions: number
  rolledBack: number
  recoveredOnly: number
  unrecorded: number
  events: number
  rollbackEvents: number
  recoveryEvents: number
  byMethod: Record<RecoveryMethod, number>
  unlinkedEvents: number
  timeToRollbackSinceMerge?: DurationStats
  timeToRollbackSinceDetection?: DurationStats
}

export interface RecoveryReport {
  suggestions: RegressionSuggestionRow[]
  events: RecoveryEvent[]
  summary: RecoverySummary
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length
}

function nonNegativeDiff(laterIso: string, earlierIso: string): number | undefined {
  const later = Date.parse(laterIso)
  const earlier = Date.parse(earlierIso)
  if (!Number.isFinite(later) || !Number.isFinite(earlier) || later < earlier) return undefined
  return later - earlier
}

function durationStats(values: readonly number[]): DurationStats | undefined {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const medianMs = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return { count: sorted.length, meanMs: mean(sorted), medianMs }
}

function eventMatchesProbation(event: RecoveryEvent, probation: ProbationRecord): boolean {
  if (probation.proposalId && event.proposalId && probation.proposalId === event.proposalId) {
    return true
  }
  return hashRefsMatch(event.commitHash, probation.commitHash)
}

export function buildRecoveryReport(sources: {
  probations: readonly ProbationRecord[]
  events: readonly RecoveryEvent[]
}): RecoveryReport {
  const events = sources.events
    .map((e, index) => ({ e, index }))
    .sort((a, b) => (a.e.at < b.e.at ? -1 : a.e.at > b.e.at ? 1 : a.index - b.index))
    .map((x) => ({ ...x.e }))
  const regressed = sources.probations
    .filter(
      (p) =>
        !p.noInstrument &&
        !p.invalidated &&
        p.verdict === 'regressed' &&
        typeof p.commitHash === 'string' &&
        p.commitHash.length > 0,
    )
    .sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0))

  const suggestions: RegressionSuggestionRow[] = regressed.map((p) => {
    const matched = events.filter((e) => eventMatchesProbation(e, p))
    const firstRollback = matched.find((e) => e.kind === 'rollback')
    const firstRecovery = matched.find((e) => e.kind === 'recovery')
    const status: RegressionSuggestionRow['status'] = firstRollback
      ? 'rolled-back'
      : firstRecovery
        ? 'recovered'
        : 'unrecorded'
    const sinceMerge = firstRollback ? nonNegativeDiff(firstRollback.at, p.timestamp) : undefined
    const sinceDetection =
      firstRollback && p.settledAt ? nonNegativeDiff(firstRollback.at, p.settledAt) : undefined
    return {
      probationId: p.id,
      ...(p.proposalId ? { proposalId: p.proposalId } : {}),
      skillName: p.skillName,
      filePath: p.filePath,
      commitHash: p.commitHash,
      mergedAt: p.timestamp,
      ...(p.settledAt ? { detectedAt: p.settledAt } : {}),
      suggestedCommand: `git revert ${p.commitHash}`,
      events: matched,
      status,
      ...(sinceMerge !== undefined ? { timeToRollbackSinceMergeMs: sinceMerge } : {}),
      ...(sinceDetection !== undefined ? { timeToRollbackSinceDetectionMs: sinceDetection } : {}),
    }
  })

  const byMethod = Object.fromEntries(RECOVERY_METHODS.map((m) => [m, 0])) as Record<
    RecoveryMethod,
    number
  >
  let rollbackEvents = 0
  let recoveryEvents = 0
  let unlinkedEvents = 0
  for (const event of events) {
    byMethod[event.method] += 1
    if (event.kind === 'rollback') rollbackEvents += 1
    else recoveryEvents += 1
    const linked = regressed.some((p) => eventMatchesProbation(event, p))
    if (!linked) unlinkedEvents += 1
  }

  const sinceMergeStats = durationStats(
    suggestions
      .map((s) => s.timeToRollbackSinceMergeMs)
      .filter((x): x is number => x !== undefined),
  )
  const sinceDetectionStats = durationStats(
    suggestions
      .map((s) => s.timeToRollbackSinceDetectionMs)
      .filter((x): x is number => x !== undefined),
  )
  const summary: RecoverySummary = {
    suggestions: suggestions.length,
    rolledBack: suggestions.filter((s) => s.status === 'rolled-back').length,
    recoveredOnly: suggestions.filter((s) => s.status === 'recovered').length,
    unrecorded: suggestions.filter((s) => s.status === 'unrecorded').length,
    events: events.length,
    rollbackEvents,
    recoveryEvents,
    byMethod,
    unlinkedEvents,
    ...(sinceMergeStats ? { timeToRollbackSinceMerge: sinceMergeStats } : {}),
    ...(sinceDetectionStats ? { timeToRollbackSinceDetection: sinceDetectionStats } : {}),
  }

  return { suggestions, events, summary }
}

// ── 渲染 ──

const RECOVERY_REPORT_LIMIT = 40
const RECOVERY_STATS_LIMIT = 8

function formatCommit(hash: string | undefined): string {
  if (!hash) return '—'
  return hash.length <= 12 ? hash : hash.slice(0, 12)
}

function formatIsoTime(iso: string | undefined): string {
  if (!iso) return '未测得'
  return iso.length >= 16 ? `${iso.slice(0, 16).replace('T', ' ')}` : iso
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`
  return `${(ms / 86_400_000).toFixed(1)}d`
}

function formatDurationStats(label: string, stats: DurationStats | undefined): string {
  if (!stats) return `${label}: 未测得`
  return (
    `${label}: 均值 ${formatDuration(stats.meanMs)} / 中位 ${formatDuration(stats.medianMs)}` +
    `（n=${stats.count}）`
  )
}

function methodSummary(byMethod: Record<RecoveryMethod, number>): string {
  const parts = RECOVERY_METHODS.filter((m) => byMethod[m] > 0).map((m) => `${m} ${byMethod[m]}`)
  return parts.length > 0 ? parts.join(', ') : '未测得'
}

function formatEventLine(event: RecoveryEvent): string {
  const parts = [
    `[${event.kind}]`,
    `${event.method} @ ${formatIsoTime(event.at)}`,
    `commit ${formatCommit(event.commitHash)}`,
  ]
  if (event.revertCommitHash) parts.push(`revert ${formatCommit(event.revertCommitHash)}`)
  if (event.restoredTo) parts.push(`restoredTo ${formatCommit(event.restoredTo)}`)
  if (event.skillName) parts.push(event.skillName)
  if (event.source) parts.push(`source=${event.source}`)
  if (event.reason) parts.push(`reason: ${event.reason}`)
  return `- ${parts.join(' · ')}`
}

function formatSuggestionLine(row: RegressionSuggestionRow): string {
  const head =
    `- [${row.status}] ${row.skillName} @ ${formatCommit(row.commitHash)} · ` +
    `建议 \`${row.suggestedCommand}\``
  if (row.status === 'unrecorded') {
    return `${head} · 未记录（未记录 ≠ 未执行；可用 /crsi recovery --record 或 --sync）`
  }
  const parts = [head]
  if (row.timeToRollbackSinceMergeMs !== undefined) {
    parts.push(`合并→回滚 ${formatDuration(row.timeToRollbackSinceMergeMs)}`)
  }
  if (row.timeToRollbackSinceDetectionMs !== undefined) {
    parts.push(`检出→回滚 ${formatDuration(row.timeToRollbackSinceDetectionMs)}`)
  }
  if (row.detectedAt === undefined) parts.push('检出时刻 未测得（旧记录缺 settledAt）')
  parts.push(
    `事件: ${row.events.map((e) => `${e.kind}/${e.method}@${formatIsoTime(e.at)}`).join('; ')}`,
  )
  return parts.join(' · ')
}

function summaryLines(report: RecoveryReport): string[] {
  const s = report.summary
  if (s.suggestions === 0 && s.events === 0) {
    return ['暂无可记条目（regressed 建议 0 条、回滚 / 恢复事件 0 条 —— 未测得 ≠ 无回滚）。']
  }
  return [
    `试用期 regressed 建议回退: ${s.suggestions} 条 · 已记录回滚 ${s.rolledBack} · 仅恢复 ${s.recoveredOnly} · ` +
      `未记录 ${s.unrecorded}（未记录 ≠ 未执行；执行后用 /crsi recovery --record 或 --sync 记账）`,
    `事件: 合计 ${s.events}（rollback ${s.rollbackEvents} · recovery ${s.recoveryEvents}）· ` +
      `方法: ${methodSummary(s.byMethod)} · 未关联建议的事件 ${s.unlinkedEvents} 条`,
    `recovery time · ${formatDurationStats('合并→首次回滚', s.timeToRollbackSinceMerge)} · ` +
      `${formatDurationStats('检出→首次回滚', s.timeToRollbackSinceDetection)}` +
      '（检出→回滚需新试用期记录带 settledAt；旧记录缺席 = 未测得，不补 0）',
  ]
}

export function renderRecoveryStats(report: RecoveryReport, limit = RECOVERY_STATS_LIMIT): string {
  const lines = ['### 回滚 / 恢复事件记账（只读 · 实际动作）', ...summaryLines(report)]
  if (report.suggestions.length > 0) {
    lines.push('', 'regressed 建议回退:')
    for (const row of report.suggestions.slice(0, limit)) lines.push(formatSuggestionLine(row))
    if (report.suggestions.length > limit) {
      lines.push(`… 另有 ${report.suggestions.length - limit} 条未列出`)
    }
  }
  if (report.events.length > 0) {
    lines.push('', '最近事件:')
    const recent = report.events.slice(-limit).reverse()
    for (const event of recent) lines.push(formatEventLine(event))
    if (report.events.length > limit) {
      lines.push(`… 另有 ${report.events.length - limit} 条更早事件未列出`)
    }
  }
  return lines.join('\n')
}

export function renderRecoveryReport(
  report: RecoveryReport,
  limit = RECOVERY_REPORT_LIMIT,
): string {
  const lines = ['## ↩️ 回滚 / 恢复事件记账（只读 · 实际动作）', ...summaryLines(report)]
  lines.push('', `试用期 regressed 建议（${report.suggestions.length}）:`)
  if (report.suggestions.length === 0) {
    lines.push('- （无）')
  } else {
    for (const row of report.suggestions.slice(0, limit)) lines.push(formatSuggestionLine(row))
    if (report.suggestions.length > limit) {
      lines.push(`… 另有 ${report.suggestions.length - limit} 条未列出`)
    }
  }
  lines.push('', `已记录事件（${report.events.length}）:`)
  if (report.events.length === 0) {
    lines.push('- （无）')
  } else {
    const recent = report.events.slice(-limit).reverse()
    for (const event of recent) lines.push(formatEventLine(event))
    if (report.events.length > limit) {
      lines.push(`… 另有 ${report.events.length - limit} 条更早事件未列出`)
    }
  }
  return lines.join('\n')
}
