/**
 * CRSI 可复现报告包（论文 arXiv 2611 §10.5 清单，只读导出）。
 *
 * 把分散在多个台账里的实验事实打包成**一份可复现报告**（`mipham-crsi-repro/v1`）：
 *   - 模型 / 组件 / 工具 / 任务（instruments + components + tasks）
 *   - 经验与反馈来源（experienceSources）
 *   - 每轮编辑（edits）与候选选择（candidateSelection）
 *   - 各阶段可用数据（ledgers 清单 + `unmeasured` 缺口；缺席 = 未测得，不补 0）
 *   - 组件版本与编辑历史（skills / rules / rubrics / lessons + edits.changeSet）
 *   - 更新与验证成本（costs：提案 / 测量 / 预筛 / 判题 token）
 *   - 变化度（variation：verdict 计数与 deltaMean 分布）
 *   - 失败与回滚（failures + recovery：实际用过的方法）
 *
 * 纯函数 `buildReproReport(input)` 便于测试；`collectReproReportInput` 只做磁盘读取。
 * 本模块不写任何台账、不改任何判定；写文件由命令层负责（0600 原子写）。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { miphamHome } from './paths'
import { MANAGED_RULES } from './crsi-managed-rules'
import {
  collectDependencySkillFiles,
  fingerprintSkill,
  type DependencySkillFile,
} from './crsi-dependencies'
import {
  extractCrsiLessonSummaries,
  selectResidentLessons,
  PROSE_GENERATE_PROMPT_VERSION,
  type CrsiSignal,
} from './crsi-producer'
import { readSignals } from './crsi-inbox'
import { readDirections, type CrsiDirection } from './crsi-direction'
import { readRetentionLooRecords, type RetentionLooRecord } from './crsi-retention-loo'
import { readHandoffs, type HandoffRecord } from './crsi-handoff'
import { readRecoveryEvents, buildRecoveryReport, type RecoveryEvent } from './crsi-recovery'
import { readRubrics, type BehavioralRubric } from './crsi-rubrics'
import { readProbations, type ProbationRecord } from './probation'
import {
  readImprovements,
  readDecisions,
  type CrsiDecision,
  type ImprovementRecord,
  type ImprovementVerdict,
} from './improvement-track'
import { readCascadeSkips, type CascadeSkipRecord } from './crsi-cascade'
import { loadReviews } from './crsi-review'
import { JUDGE_VERSION, loadPerformanceTasks, performanceBatteryDigest } from './task-performance'

export const REPRO_REPORT_FORMAT = 'mipham-crsi-repro/v1'

const REASON_CAP = 300
const TEXT_CAP = 300
const MIN_SHA_LEN = 16

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sha16(text: string): string {
  return sha256(text).slice(0, MIN_SHA_LEN)
}

function bounded(text: string | undefined, cap = REASON_CAP): string | undefined {
  if (text === undefined) return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  return trimmed.length > cap ? `${trimmed.slice(0, cap)}…（原长 ${text.length}）` : trimmed
}

export interface ReproLedgerEntry {
  name: string
  path: string
  exists: boolean
  bytes: number | null
  records: number | null
  sha256: string | null
}

const REPRO_LEDGER_FILES = [
  'improvements.jsonl',
  'decisions.jsonl',
  'directions.jsonl',
  'signal-inbox.jsonl',
  'probation.jsonl',
  'handoffs.jsonl',
  'retention-loo.jsonl',
  'rubrics.jsonl',
  'reviews.jsonl',
  'cascade.jsonl',
  'validity.jsonl',
  'recovery.jsonl',
  'dependency-snapshots.jsonl',
  'prior-ablations.jsonl',
  'clause-ablations.jsonl',
  'prompt-eval-samples.jsonl',
  'fresh-confirmations.jsonl',
  'generalization.jsonl',
  'exposure.jsonl',
] as const

/** 台账清单：存在的记字节 / 非空行数 / sha256；缺席 = exists false + null（不当作空）。 */
export function collectLedgerManifest(crsiDir = miphamHome('crsi')): ReproLedgerEntry[] {
  return REPRO_LEDGER_FILES.map((name) => {
    const path = join(crsiDir, name)
    try {
      if (!existsSync(path)) {
        return { name, path, exists: false, bytes: null, records: null, sha256: null }
      }
      const raw = readFileSync(path, 'utf-8')
      const records = raw.split('\n').filter((line) => line.trim() !== '').length
      return {
        name,
        path,
        exists: true,
        bytes: Buffer.byteLength(raw, 'utf8'),
        records,
        sha256: sha256(raw),
      }
    } catch {
      return { name, path, exists: false, bytes: null, records: null, sha256: null }
    }
  })
}

export interface ReproReportInput {
  now?: string
  packageVersion?: string | null
  root: string
  lessonsContent?: string | null
  skillFiles?: DependencySkillFile[]
  rubrics: BehavioralRubric[]
  improvements: ImprovementRecord[]
  decisions: CrsiDecision[]
  probations: ProbationRecord[]
  handoffs: HandoffRecord[]
  directions: CrsiDirection[]
  signals: CrsiSignal[]
  retentionLoo: RetentionLooRecord[]
  recoveryEvents: RecoveryEvent[]
  cascadeSkips: CascadeSkipRecord[]
  reviewCount: number
  ledgers: ReproLedgerEntry[]
}

export interface ReproLessonSummary {
  present: boolean
  contentHash: string | null
  chars: number | null
  summaryCount: number | null
  residentCount: number | null
  demotedCount: number | null
}

export interface ReproSkillComponent {
  name: string
  filePath: string
  version?: string
  contentHash: string
  clauseCount: number
}

export interface ReproComponents {
  lessons: ReproLessonSummary
  skills: ReproSkillComponent[]
  rules: Array<{ id: string; toolName: string; category: string; enabled: boolean; source: string }>
  rubrics: Array<{
    id: string
    skillName: string
    desiredBehavior: string
    updatedAt: string
    evidenceRefs: number
    realizations: number
  }>
}

export interface ReproInstruments {
  judgeVersion: string
  batteryDigest: string
  prosePromptVersion: string
  models: string[]
  batteries: string[]
  judgeVersions: string[]
  promptVersions: string[]
}

export interface ReproEdit {
  id: string
  timestamp: string
  skillName: string
  filePath?: string
  changeSet: string[]
  origin?: string
  verdict: ImprovementVerdict
  deltaMean: number
  noise: number
  minEffect: number
  verdictBasis?: string
  baselineScores?: number[]
  postScores?: number[]
  model?: string
  modelTier?: string
  batteryDigest?: string
  judge?: string
  promptVersion?: string
  parentId?: string | null
  netLines?: number
  netChars?: number
  decision?: 'approved' | 'rejected'
  decisionSource?: 'human' | 'gate'
  decisionOutcome?: 'merged' | 'merge-failed'
  decisionReason?: string
  commitHash?: string
  screenSeed?: number
  screenTaskIds?: string[]
  screenTokens?: number
  proposalTokens?: number
}

export interface ReproCandidate {
  id: string
  timestamp: string
  source: 'human' | 'gate'
  decision: 'approved' | 'rejected'
  outcome?: 'merged' | 'merge-failed'
  reason?: string
  description?: string
  filePath?: string
  origin?: string
  proposalTokens?: number
  evalQueries?: number
  commitHash?: string
  targetFailure?: string
  expectedEffect?: number
  hasMeasurement: boolean
}

export interface ReproVariation {
  verdicts: Record<ImprovementVerdict, number>
  deltaMean: {
    n: number
    min: number | null
    max: number | null
    mean: number | null
    stddev: number | null
  }
  noise: { n: number; mean: number | null }
  minEffect: { n: number; mean: number | null }
  abbaRecords: number
  legacyArmOrderRecords: number
}

export interface ReproFailures {
  regressed: Array<{ id: string; skillName: string; deltaMean: number; timestamp: string }>
  decisions: { gateRejected: number; humanRejected: number; mergeFailed: number }
  judge: { errors: number; timeouts: number; truncated: number; uncertain: number }
  cascadeSkipped: number
  nullModelFailed: number
  unmeasuredCandidates: number
}

export interface ReproCosts {
  update: {
    proposalTokens: number | null
    reportedCount: number
    unmeasuredCount: number
  }
  verification: {
    measurementTokens: number | null
    reportedRecords: number
    unmeasuredRecords: number
    screenTokens: number | null
    screenRecords: number
    judgeTokens: number | null
    judgeRecords: number
    tokensPerImproved: number | null
    improvedRecordsWithTokens: number
    totalReportedTokens: number | null
  }
}

export interface ReproRecoveryEvent {
  at: string
  kind: string
  method: string
  source?: string
  commitHash?: string
  revertCommitHash?: string
  proposalId?: string
  restoredTo?: string
  skillName?: string
  filePath?: string
  reason?: string
}

export interface ReproRecovery {
  summary: ReturnType<typeof buildRecoveryReport>['summary']
  events: ReproRecoveryEvent[]
}

export interface ReproReport {
  format: typeof REPRO_REPORT_FORMAT
  generatedAt: string
  packageVersion: string | null
  root: string
  instruments: ReproInstruments
  tasks: { total: number; gate: number; sealed: number; ood: number; batteryDigest: string }
  components: ReproComponents
  experienceSources: {
    improvements: number
    decisions: number
    directions: number
    openDirections: number
    directionAttempts: number
    signals: number
    readySignals: number
    handoffs: number
    retentionLoo: number
    recoveryEvents: number
    reviews: number
    rubrics: number
  }
  edits: ReproEdit[]
  candidateSelection: ReproCandidate[]
  variation: ReproVariation
  failures: ReproFailures
  costs: ReproCosts
  recovery: ReproRecovery
  ledgers: ReproLedgerEntry[]
  unmeasured: string[]
}

function uniqueSorted(values: Array<string | undefined>): string[] {
  return [
    ...new Set(values.filter((v): v is string => typeof v === 'string' && v.trim() !== '')),
  ].sort()
}

function numericStats(values: number[]): {
  n: number
  min: number | null
  max: number | null
  mean: number | null
  stddev: number | null
} {
  const clean = values.filter((v) => Number.isFinite(v))
  if (clean.length === 0) return { n: 0, min: null, max: null, mean: null, stddev: null }
  const mean = clean.reduce((a, b) => a + b, 0) / clean.length
  const variance = clean.reduce((a, b) => a + (b - mean) ** 2, 0) / clean.length
  return {
    n: clean.length,
    min: Math.min(...clean),
    max: Math.max(...clean),
    mean,
    stddev: Math.sqrt(variance),
  }
}

function compositionTotals(records: ImprovementRecord[]): ReproFailures['judge'] {
  let errors = 0
  let timeouts = 0
  let truncated = 0
  let uncertain = 0
  for (const record of records) {
    for (const comp of [record.baselineComposition, record.postComposition]) {
      if (!comp) continue
      errors += comp.judgeErrors ?? 0
      timeouts += comp.judgeTimeouts ?? 0
      truncated += comp.truncated
      uncertain += comp.uncertain
    }
  }
  return { errors, timeouts, truncated, uncertain }
}

function sumTokens(record: ImprovementRecord): number | null {
  if (!Array.isArray(record.baselineTokens) || !Array.isArray(record.postTokens)) return null
  const all = [...record.baselineTokens, ...record.postTokens].filter((v) => Number.isFinite(v))
  if (all.length === 0) return null
  return all.reduce((a, b) => a + b, 0)
}

/**
 * 组装可复现报告（纯函数，所有台账/来源来自输入）。
 * 缺席一律 null / 0 计未测得并以 `unmeasured` 明说，不补 0 冒充完整。
 */
export function buildReproReport(input: ReproReportInput): ReproReport {
  const generatedAt = input.now ?? new Date().toISOString()
  const improvements = [...input.improvements].sort((a, b) =>
    a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
  )
  const decisions = [...input.decisions].sort((a, b) =>
    a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0,
  )
  const decisionById = new Map(decisions.map((d) => [d.id, d] as const))
  const improvementById = new Map(improvements.map((r) => [r.id, r] as const))

  const allTasks = loadPerformanceTasks({ pool: 'all' })
  const countPool = (pool: 'gate' | 'sealed' | 'ood') =>
    allTasks.filter((t) => (t.split ?? 'gate') === pool).length
  const batteryDigest = performanceBatteryDigest()
  const tasks = {
    total: allTasks.length,
    gate: countPool('gate'),
    sealed: countPool('sealed'),
    ood: countPool('ood'),
    batteryDigest,
  }

  const skillFiles = input.skillFiles ?? []
  const skills: ReproSkillComponent[] = skillFiles.map((file) => {
    const fp = fingerprintSkill(file.filePath, file.content)
    return {
      name: fp.skillName,
      filePath: fp.filePath,
      ...(fp.version ? { version: fp.version } : {}),
      contentHash: fp.contentHash,
      clauseCount: fp.clauseCount,
    }
  })

  let lessons: ReproLessonSummary = {
    present: false,
    contentHash: null,
    chars: null,
    summaryCount: null,
    residentCount: null,
    demotedCount: null,
  }
  if (typeof input.lessonsContent === 'string') {
    const summaries = extractCrsiLessonSummaries(input.lessonsContent)
    const selection = selectResidentLessons(summaries)
    lessons = {
      present: true,
      contentHash: sha16(input.lessonsContent),
      chars: input.lessonsContent.length,
      summaryCount: summaries.length,
      residentCount: selection.resident.length,
      demotedCount: selection.demoted.length,
    }
  }

  const components: ReproComponents = {
    lessons,
    skills,
    rules: MANAGED_RULES.map((r) => ({
      id: r.id,
      toolName: r.toolName,
      category: r.category,
      enabled: r.enabled,
      source: r.source,
    })),
    rubrics: input.rubrics.map((r) => ({
      id: r.id,
      skillName: r.skillName,
      desiredBehavior: r.desiredBehavior,
      updatedAt: r.updatedAt,
      evidenceRefs: r.evidenceRefs.length,
      realizations: r.realizations.length,
    })),
  }

  const edits: ReproEdit[] = improvements.map((record) => {
    const decision = decisionById.get(record.id)
    const filePath = decision?.filePath ?? record.changeSet[0]
    return {
      id: record.id,
      timestamp: record.timestamp,
      skillName: record.skillName,
      ...(filePath ? { filePath } : {}),
      changeSet: [...record.changeSet],
      ...(record.origin ? { origin: record.origin } : {}),
      verdict: record.verdict,
      deltaMean: record.deltaMean,
      noise: record.noise,
      minEffect: record.minEffect,
      ...(record.verdictBasis ? { verdictBasis: record.verdictBasis } : {}),
      ...(record.baselineScores ? { baselineScores: [...record.baselineScores] } : {}),
      ...(record.postScores ? { postScores: [...record.postScores] } : {}),
      ...(record.model ? { model: record.model } : {}),
      ...(record.modelTier ? { modelTier: record.modelTier } : {}),
      ...(record.batteryDigest ? { batteryDigest: record.batteryDigest } : {}),
      ...(record.judge ? { judge: record.judge } : {}),
      ...(record.promptVersion ? { promptVersion: record.promptVersion } : {}),
      ...(record.parentId !== undefined ? { parentId: record.parentId } : {}),
      ...(record.netLines !== undefined ? { netLines: record.netLines } : {}),
      ...(record.netChars !== undefined ? { netChars: record.netChars } : {}),
      ...(decision
        ? {
            decision: decision.decision,
            decisionSource: decision.source,
            ...(decision.outcome ? { decisionOutcome: decision.outcome } : {}),
            ...(bounded(decision.reason) ? { decisionReason: bounded(decision.reason) } : {}),
            ...(decision.commitHash ? { commitHash: decision.commitHash } : {}),
          }
        : {}),
      ...(record.screenSeed !== undefined ? { screenSeed: record.screenSeed } : {}),
      ...(record.screenTaskIds ? { screenTaskIds: [...record.screenTaskIds] } : {}),
      ...(record.screenTokens !== undefined ? { screenTokens: record.screenTokens } : {}),
      ...(record.proposalTokens !== undefined ? { proposalTokens: record.proposalTokens } : {}),
    }
  })

  const candidateSelection: ReproCandidate[] = decisions.map((decision) => {
    const reason = bounded(decision.reason)
    const description = bounded(decision.description, TEXT_CAP)
    const targetFailure = bounded(decision.target?.targetFailure, TEXT_CAP)
    return {
      id: decision.id,
      timestamp: decision.timestamp,
      source: decision.source,
      decision: decision.decision,
      ...(decision.outcome ? { outcome: decision.outcome } : {}),
      ...(reason ? { reason } : {}),
      ...(description ? { description } : {}),
      ...(decision.filePath ? { filePath: decision.filePath } : {}),
      ...(decision.origin ? { origin: decision.origin } : {}),
      ...(decision.proposalTokens !== undefined ? { proposalTokens: decision.proposalTokens } : {}),
      ...(decision.evalQueries !== undefined ? { evalQueries: decision.evalQueries } : {}),
      ...(decision.commitHash ? { commitHash: decision.commitHash } : {}),
      ...(targetFailure ? { targetFailure } : {}),
      ...(decision.target?.expectedEffect !== undefined
        ? { expectedEffect: decision.target.expectedEffect }
        : {}),
      hasMeasurement: improvementById.has(decision.id),
    }
  })

  const verdicts: Record<ImprovementVerdict, number> = {
    improved: 0,
    regressed: 0,
    inconclusive: 0,
  }
  for (const record of improvements) verdicts[record.verdict] += 1
  const deltaStats = numericStats(improvements.map((r) => r.deltaMean))
  const noiseStats = numericStats(improvements.map((r) => r.noise))
  const minEffectStats = numericStats(improvements.map((r) => r.minEffect))
  const variation: ReproVariation = {
    verdicts,
    deltaMean: deltaStats,
    noise: { n: noiseStats.n, mean: noiseStats.mean },
    minEffect: { n: minEffectStats.n, mean: minEffectStats.mean },
    abbaRecords: improvements.filter((r) => r.armOrder === 'abba').length,
    legacyArmOrderRecords: improvements.filter((r) => r.armOrder !== 'abba').length,
  }

  const judge = compositionTotals(improvements)
  const failures: ReproFailures = {
    regressed: improvements
      .filter((r) => r.verdict === 'regressed')
      .map((r) => ({
        id: r.id,
        skillName: r.skillName,
        deltaMean: r.deltaMean,
        timestamp: r.timestamp,
      })),
    decisions: {
      gateRejected: decisions.filter((d) => d.source === 'gate' && d.decision === 'rejected')
        .length,
      humanRejected: decisions.filter((d) => d.source === 'human' && d.decision === 'rejected')
        .length,
      mergeFailed: decisions.filter((d) => d.outcome === 'merge-failed').length,
    },
    judge,
    cascadeSkipped: input.cascadeSkips.length,
    nullModelFailed: improvements.filter((r) => r.nullModelGate === 'failed').length,
    unmeasuredCandidates: decisions.filter((d) => !improvementById.has(d.id)).length,
  }

  // ── 成本：缺席记未测得，不补 0 ──
  const proposalEntries = new Map<string, number | undefined>()
  for (const decision of decisions) {
    proposalEntries.set(decision.id, decision.proposalTokens)
  }
  for (const record of improvements) {
    if (!proposalEntries.has(record.id) || proposalEntries.get(record.id) === undefined) {
      proposalEntries.set(record.id, record.proposalTokens)
    }
  }
  let proposalSum = 0
  let proposalReported = 0
  let proposalUnmeasured = 0
  for (const value of proposalEntries.values()) {
    if (value !== undefined && Number.isFinite(value)) {
      proposalSum += value
      proposalReported += 1
    } else {
      proposalUnmeasured += 1
    }
  }

  let measurementSum = 0
  let measurementReported = 0
  let screenSum = 0
  let screenReported = 0
  let judgeSum = 0
  let judgeReported = 0
  let improvedTokensSum = 0
  let improvedWithTokens = 0
  for (const record of improvements) {
    const tokens = sumTokens(record)
    if (tokens !== null) {
      measurementSum += tokens
      measurementReported += 1
      if (record.verdict === 'improved') {
        improvedTokensSum += tokens
        improvedWithTokens += 1
      }
    }
    if (record.screenTokens !== undefined && Number.isFinite(record.screenTokens)) {
      screenSum += record.screenTokens
      screenReported += 1
    }
    if (record.judgeTokens !== undefined && Number.isFinite(record.judgeTokens)) {
      judgeSum += record.judgeTokens
      judgeReported += 1
    }
  }
  const measurementUnmeasured = improvements.length - measurementReported
  const reportedParts = [
    measurementReported > 0 ? measurementSum : null,
    screenReported > 0 ? screenSum : null,
    judgeReported > 0 ? judgeSum : null,
  ].filter((v): v is number => v !== null)
  const costs: ReproCosts = {
    update: {
      proposalTokens: proposalReported > 0 ? proposalSum : null,
      reportedCount: proposalReported,
      unmeasuredCount: proposalUnmeasured,
    },
    verification: {
      measurementTokens: measurementReported > 0 ? measurementSum : null,
      reportedRecords: measurementReported,
      unmeasuredRecords: measurementUnmeasured,
      screenTokens: screenReported > 0 ? screenSum : null,
      screenRecords: screenReported,
      judgeTokens: judgeReported > 0 ? judgeSum : null,
      judgeRecords: judgeReported,
      tokensPerImproved: improvedWithTokens > 0 ? improvedTokensSum / improvedWithTokens : null,
      improvedRecordsWithTokens: improvedWithTokens,
      totalReportedTokens:
        reportedParts.length > 0 ? reportedParts.reduce((a, b) => a + b, 0) : null,
    },
  }

  const recoveryReport = buildRecoveryReport({
    probations: input.probations,
    events: input.recoveryEvents,
  })
  const recovery: ReproRecovery = {
    summary: recoveryReport.summary,
    events: input.recoveryEvents.map((event) => ({
      at: event.at,
      kind: event.kind,
      method: event.method,
      source: event.source,
      ...(event.commitHash ? { commitHash: event.commitHash } : {}),
      ...(event.revertCommitHash ? { revertCommitHash: event.revertCommitHash } : {}),
      ...(event.proposalId ? { proposalId: event.proposalId } : {}),
      ...(event.restoredTo ? { restoredTo: event.restoredTo } : {}),
      ...(event.skillName ? { skillName: event.skillName } : {}),
      ...(event.filePath ? { filePath: event.filePath } : {}),
      ...(bounded(event.reason) ? { reason: bounded(event.reason) } : {}),
    })),
  }

  const instruments: ReproInstruments = {
    judgeVersion: JUDGE_VERSION,
    batteryDigest,
    prosePromptVersion: PROSE_GENERATE_PROMPT_VERSION,
    models: uniqueSorted(
      improvements.flatMap(
        (r) => [r.model, r.baselineModel, r.postModel] as Array<string | undefined>,
      ),
    ),
    batteries: uniqueSorted(improvements.map((r) => r.batteryDigest)),
    judgeVersions: uniqueSorted(improvements.map((r) => r.judge)),
    promptVersions: uniqueSorted(improvements.map((r) => r.promptVersion)),
  }

  const experienceSources: ReproReport['experienceSources'] = {
    improvements: improvements.length,
    decisions: decisions.length,
    directions: input.directions.length,
    openDirections: input.directions.filter((d) => d.status === 'open').length,
    directionAttempts: input.directions.reduce((sum, d) => sum + d.attempts.length, 0),
    signals: input.signals.length,
    readySignals: input.signals.filter(
      (s) => (s.occurrences ?? 1) >= 2 || s.severity === 'critical',
    ).length,
    handoffs: input.handoffs.length,
    retentionLoo: input.retentionLoo.length,
    recoveryEvents: input.recoveryEvents.length,
    reviews: input.reviewCount,
    rubrics: input.rubrics.length,
  }

  const unmeasured: string[] = []
  if (!lessons.present) unmeasured.push('lessons 文件不可读（未测得）')
  if (skills.length === 0) unmeasured.push('未收集到 skill 文件（未测得）')
  if (improvements.length === 0) unmeasured.push('没有测量记录（verdict / 变化度未测得）')
  const missingModels = improvements.filter(
    (r) => !r.model && !r.baselineModel && !r.postModel,
  ).length
  if (missingModels > 0) unmeasured.push(`${missingModels} 条测量记录缺模型出处（未测得）`)
  if (proposalUnmeasured > 0)
    unmeasured.push(`${proposalUnmeasured} 个候选缺提案 token（未测得，不补 0）`)
  if (measurementUnmeasured > 0) {
    unmeasured.push(`${measurementUnmeasured} 条记录缺测量两臂 token（未测得，不补 0）`)
  }
  const screenMissing = improvements.length - screenReported
  if (screenMissing > 0) {
    unmeasured.push(`${screenMissing} 条记录无预筛 token 读数（未走级联或 provider 未报 usage）`)
  }
  const judgeMissing = improvements.length - judgeReported
  if (judgeMissing > 0) unmeasured.push(`${judgeMissing} 条记录无判题 token 读数（未测得）`)
  const missingLedgers = input.ledgers.filter((l) => !l.exists).map((l) => l.name)
  if (missingLedgers.length > 0) {
    unmeasured.push(
      `${missingLedgers.length} 个台账文件不存在：${missingLedgers.join(', ')}（未测得，不当作空）`,
    )
  }
  if (failures.unmeasuredCandidates > 0) {
    unmeasured.push(`${failures.unmeasuredCandidates} 条决定没有对应测量记录（未测量 / 被拒提案）`)
  }

  return {
    format: REPRO_REPORT_FORMAT,
    generatedAt,
    packageVersion: input.packageVersion ?? null,
    root: input.root,
    instruments,
    tasks,
    components,
    experienceSources,
    edits,
    candidateSelection,
    variation,
    failures,
    costs,
    recovery,
    ledgers: input.ledgers,
    unmeasured,
  }
}

/** 从磁盘收集全部报告输入（只读；坏行由各自 reader 跳过）。 */
export function collectReproReportInput(opts: {
  root: string
  now?: string
  packageVersion?: string | null
  lessonsContent?: string | null
}): ReproReportInput {
  let lessonsContent = opts.lessonsContent
  if (lessonsContent === undefined) {
    try {
      lessonsContent = readFileSync(join(opts.root, 'crsi-lessons.md'), 'utf-8')
    } catch {
      lessonsContent = null
    }
  }
  return {
    ...(opts.now ? { now: opts.now } : {}),
    packageVersion: opts.packageVersion ?? null,
    root: opts.root,
    lessonsContent,
    skillFiles: collectDependencySkillFiles(opts.root),
    rubrics: readRubrics(),
    improvements: readImprovements(),
    decisions: readDecisions(),
    probations: readProbations(),
    handoffs: readHandoffs(),
    directions: readDirections(),
    signals: readSignals(),
    retentionLoo: readRetentionLooRecords(),
    recoveryEvents: readRecoveryEvents(),
    cascadeSkips: readCascadeSkips(),
    reviewCount: loadReviews().size,
    ledgers: collectLedgerManifest(),
  }
}

export function defaultReproReportPath(now: number | string = Date.now()): string {
  const iso = typeof now === 'number' ? new Date(now).toISOString() : now
  return join(process.cwd(), `mipham-crsi-repro-${iso.replace(/[:.]/g, '-')}.json`)
}

function fmtNum(value: number | null): string {
  return value === null ? '未测得' : Number.isInteger(value) ? String(value) : value.toFixed(2)
}

export function formatReproSummary(report: ReproReport, path: string): string {
  const v = report.variation
  const c = report.costs
  const f = report.failures
  const usedMethods = Object.entries(report.recovery.summary.byMethod)
    .filter(([, count]) => count > 0)
    .map(([method, count]) => `${method}×${count}`)
  const lines = [
    `📦 CRSI 可复现报告已写入：${path}`,
    `format=${report.format} · generatedAt=${report.generatedAt} · package=${report.packageVersion ?? '未测得'}`,
    `root: ${report.root}`,
    `仪器: judge=${report.instruments.judgeVersion} · battery=${report.instruments.batteryDigest} · prosePrompt=${report.instruments.prosePromptVersion} · models=${report.instruments.models.join(', ') || '未测得'}`,
    `任务电池: ${report.tasks.total} 题（gate ${report.tasks.gate} / sealed ${report.tasks.sealed} / ood ${report.tasks.ood}）`,
    `组件: skills ${report.components.skills.length} · rules ${report.components.rules.length}（enabled ${report.components.rules.filter((r) => r.enabled).length}）· rubrics ${report.components.rubrics.length} · lessons ${report.components.lessons.present ? `${report.components.lessons.residentCount}/${report.components.lessons.summaryCount} 常驻` : '未测得'}`,
    `经验来源: signals ${report.experienceSources.signals}（ready ${report.experienceSources.readySignals}）· directions ${report.experienceSources.directions}（open ${report.experienceSources.openDirections}）· handoffs ${report.experienceSources.handoffs} · retention-loo ${report.experienceSources.retentionLoo} · reviews ${report.experienceSources.reviews}`,
    `编辑: ${report.edits.length} 条 · improved ${v.verdicts.improved} / regressed ${v.verdicts.regressed} / inconclusive ${v.verdicts.inconclusive} · deltaMean n=${v.deltaMean.n} mean=${fmtNum(v.deltaMean.mean)} min=${fmtNum(v.deltaMean.min)} max=${fmtNum(v.deltaMean.max)} sd=${fmtNum(v.deltaMean.stddev)} · 候选 ${report.candidateSelection.length}`,
    `失败: regressed ${f.regressed.length} · gateRejected ${f.decisions.gateRejected} · humanRejected ${f.decisions.humanRejected} · mergeFailed ${f.decisions.mergeFailed} · judgeErrors ${f.judge.errors} · judgeTimeouts ${f.judge.timeouts} · cascadeSkipped ${f.cascadeSkipped}`,
    `成本: 提案 token ${fmtNum(c.update.proposalTokens)}（${c.update.reportedCount} 报告 / ${c.update.unmeasuredCount} 未测得）· 测量 token ${fmtNum(c.verification.measurementTokens)}（${c.verification.reportedRecords} 报告 / ${c.verification.unmeasuredRecords} 未测得）· 预筛 ${fmtNum(c.verification.screenTokens)} · 判题 ${fmtNum(c.verification.judgeTokens)} · 每 improved ${fmtNum(c.verification.tokensPerImproved)}`,
    `回滚/恢复: 事件 ${report.recovery.events.length}（${report.recovery.summary.rollbackEvents} rollback / ${report.recovery.summary.recoveryEvents} recovery）· 实际方法: ${usedMethods.join(', ') || '无'} · 未记录 ${report.recovery.summary.unrecorded}（未记录 ≠ 未执行）`,
  ]
  if (report.unmeasured.length > 0) {
    lines.push(`未测得（${report.unmeasured.length}）: ${report.unmeasured.join('；')}`)
  }
  return lines.join('\n')
}
