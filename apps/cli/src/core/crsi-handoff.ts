/**
 * CRSI handoff 点火量具 —— 比较合并前后两版常驻教训块作为「改进器」的产出质量。
 *
 * 证据只追加台账、不拦合并；判定四态，`null` 始终表示「未测得」而不是 0。
 * 设计见 `docs/superpowers/specs/2026-12-10-crsi-handoff-design.md`。
 */
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  buildCrsiLessonsBlock,
  collectSkillFiles,
  extractCrsiLessonSummaries,
  LESSONS_FILE,
  produceProseProposal,
  selectResidentLessons,
  type CrsiSignal,
  type ProseTargetContextProvider,
} from './crsi-producer'
import { filterIgnoredSignals, readSignals } from './crsi-inbox'
import {
  buildImprovementReport,
  computeMinEffect,
  normalizeProblemKey,
  readImprovements,
  renderSimBlock,
} from './improvement-track'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import {
  loadPerformanceTasks,
  measureSkillDeltaRepeated,
  resolveSkillName,
  performanceBatteryDigest,
  JUDGE_VERSION,
  type PerformanceTask,
  type SkillDeltaSample,
  type TaskEvidence,
} from './task-performance'
import type { Llm } from '../providers/llm'

export type HandoffVerdict = 'better' | 'not-better' | 'inconclusive' | 'unmeasurable'

export type Headroom = 'ok' | 'none' | 'unknown'

export type HandoffAblation = 'lessons-on-vs-off'

export type HandoffUnmeasurableReason =
  | 'identical-scaffold'
  | 'no-eligible-signals'
  | 'no-headroom'
  | 'all-pairs-unmeasurable'
  | 'budget-exhausted'

export interface HandoffPairReading {
  signalKey: string
  measurable: boolean
  reason?: 'proposal-null' | 'measure-null' | 'null-model'
  deltaOld: number | null
  deltaNew: number | null
  diff: number | null
  tokensOld: number | null
  tokensNew: number | null
  nullModel: 'passed' | 'failed' | 'untested'
  /** 次级读数（B）：丢失的通过题数；正 diff = 新臂少弄坏。永不进判定。 */
  damageOld: number | null
  damageNew: number | null
  damageDiff: number | null
}

export interface HandoffResetTarget {
  ref: string
  filePath: string
  /** 基线内容字符数（不落原文；只记录长度）。 */
  chars: number
}

export interface HandoffRecord {
  id: string
  timestamp: string
  skillName: string
  sinceCommit: string
  /** 消融模式：`lessons-on-vs-off` = 旧臂为空教训块、新臂为当前常驻块。缺席 = 常规新旧对比。 */
  ablation?: HandoffAblation
  /** ClinEvolve meta-level reset：两臂都从该基线任务程序内容生成新提案。缺席 = 未重置。 */
  resetTarget?: HandoffResetTarget
  oldLessons: { count: number; chars: number }
  newLessons: { count: number; chars: number; dirty: boolean }
  requested: number
  eligible: number
  measured: number
  k: number
  model?: string
  budget?: number
  budgetExhausted: boolean
  headroom: Headroom
  reason?: HandoffUnmeasurableReason
  pairs: HandoffPairReading[]
  aggregate: {
    meanDiff: number | null
    noise: number | null
    noiseUnestimated: boolean
    minEffect: number | null
    verdict: HandoffVerdict
    tokensOld: number | null
    tokensNew: number | null
    tokenAccounting: 'full' | 'partial' | 'none'
    /** 次级读数（B）：两臂伤害合计与差；null = 不可算。 */
    damageOld: number | null
    damageNew: number | null
    damageDiff: number | null
  }
}

/** 规范化标题：小写、非字母数字压成空格、去首尾空白。中英文与数字保留。 */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** 把一份教训文件渲染成常驻块 —— 与 `loadAlwaysOnLessonsBlock` 共用同一个择点。 */
export function renderLessonsBlock(content: string): string {
  return buildCrsiLessonsBlock(selectResidentLessons(extractCrsiLessonSummaries(content)).resident)
}

/**
 * 选出可用于 handoff 的信号：规范化标题不在旧/新任一版教训原文里的，才算「两臂都没见过」。
 *
 * 从文件末尾向前取（越近的失败越相关），取满 `limit` 即停；不足不补造。
 * 子串比较是保守方向：短标题可能因落在别的词里被排除，宁可少测也不让记忆泄漏。
 * 若提供目标 `skillName` 与任务 skill 映射，带可识别 `taskIds` 的信号还必须至少有一个
 * 任务属于目标 skill（全部指向其它 skill 的失败证据不能用来给目标 skill 生成候选；
 * 无 `taskIds` / 合成 id 不可知的旧信号仍保守保留）。
 */
export interface EligibleSignalOptions {
  skillName?: string
  taskSkills?: ReadonlyMap<string, string | undefined>
}

function signalMatchesSkill(signal: CrsiSignal, opts: EligibleSignalOptions | undefined): boolean {
  if (!opts?.skillName || !opts.taskSkills) return true
  const known = (signal.taskIds ?? [])
    .map((id) => opts.taskSkills!.get(id))
    .filter((s): s is string => typeof s === 'string')
  if (known.length === 0) return true
  return known.includes(opts.skillName)
}

export function selectEligibleSignals(
  signals: CrsiSignal[],
  oldLessons: string,
  newLessons: string,
  limit: number,
  opts?: EligibleSignalOptions,
): CrsiSignal[] {
  const oldText = normalizeTitle(oldLessons)
  const newText = normalizeTitle(newLessons)
  const picked: CrsiSignal[] = []
  for (let i = signals.length - 1; i >= 0 && picked.length < limit; i--) {
    const signal = signals[i]!
    const title = normalizeTitle(signal.title)
    if (title && (oldText.includes(title) || newText.includes(title))) continue
    if (!signalMatchesSkill(signal, opts)) continue
    picked.push(signal)
  }
  return picked
}

/**
 * 次级读数（已选 B）：本臂相对基线的伤害 = 丢失的通过次数。
 * 只算两臂都 `seen > 0` 的题；没有任何可算题 ⇒ null（不是 0）。
 * **永不进判定** —— 它只回答「哪一版破坏面更小」。
 */
export function computeDamage(evidence: TaskEvidence[] | undefined): number | null {
  if (!evidence) return null
  let damage = 0
  let counted = 0
  for (const e of evidence) {
    if (e.baseSeen <= 0 || e.postSeen <= 0) continue
    counted++
    damage += Math.max(0, e.basePass - e.postPass)
  }
  return counted > 0 ? damage : null
}

/** 配对差值的均值与样本标准差（n−1）。n=1 时噪声不可估，显式标记而不是当 0 用。 */
export function pairedStats(diffs: number[]): {
  mean: number | null
  noise: number | null
  n: number
  noiseUnestimated: boolean
} {
  const n = diffs.length
  if (n === 0) return { mean: null, noise: null, n: 0, noiseUnestimated: false }
  const mean = diffs.reduce((a, b) => a + b, 0) / n
  if (n === 1) return { mean, noise: 0, n: 1, noiseUnestimated: true }
  const variance = diffs.reduce((a, d) => a + (d - mean) ** 2, 0) / (n - 1)
  return { mean, noise: Math.sqrt(variance), n, noiseUnestimated: false }
}

/**
 * 点火判定：无 headroom / 无配对 ⇒ unmeasurable；单对 ⇒ inconclusive（方向性旁证，不是证据）；
 * 其余按 `max(20, 2×噪声)` 与配对均值差比较。伤害差不在入参里 —— 结构上不可能影响判定。
 */
export function classifyHandoff(input: {
  meanDiff: number | null
  noise: number | null
  n: number
  headroom: Headroom
  /**
   * 覆盖是否完整：预算截断或存在不可测对时，已测那部分只能作读数，
   * 不得给出 `better`/`not-better`（spec §5 反目标：截断/量具故障的运行给出 better 算失败）。
   */
  coverageComplete?: boolean
}): HandoffVerdict {
  if (input.headroom === 'none') return 'unmeasurable'
  if (input.n === 0 || input.meanDiff === null) return 'unmeasurable'
  if (input.n === 1) return 'inconclusive'
  const threshold = computeMinEffect(input.noise ?? 0)
  const directional: HandoffVerdict =
    input.meanDiff >= threshold
      ? 'better'
      : input.meanDiff <= -threshold
        ? 'not-better'
        : 'inconclusive'
  if ((input.coverageComplete ?? true) === false && directional !== 'inconclusive') {
    return 'inconclusive'
  }
  return directional
}

/** 台账路径：`~/.mipham/crsi/handoffs.jsonl`。 */
export function handoffPath(): string {
  return miphamHome('crsi', 'handoffs.jsonl')
}

/**
 * 追加一条读数。原子写、0600；每次运行一条，`id`/`timestamp` 区分。
 * 返回是否真的写入 —— 路径存在但不是普通文件时 `false`，调用方不得印「台账: 路径」。
 */
export function appendHandoffRecord(record: HandoffRecord, path = handoffPath()): boolean {
  mkdirSync(dirname(path), { recursive: true })
  return appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
}

/** 读台账；坏行跳过（与 signal-inbox 同一口径）。 */
export function readHandoffs(path = handoffPath()): HandoffRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: HandoffRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as HandoffRecord)
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

// ── 准备阶段：旧版教训、目标 skill、任务与信号 ──

export interface LessonsAtRef {
  /** null = 该提交尚无此文件（合法空态）；错误另见 `error`。 */
  content: string | null
  error?: string
}

export interface PreparedHandoff {
  root: string
  skillName: string
  sinceCommit: string
  targetFile: string
  oldContent: string | null
  newContent: string
  oldBlock: string
  newBlock: string
  identical: boolean
  oldLessons: { count: number; chars: number }
  newLessons: { count: number; chars: number; dirty: boolean }
  eligible: CrsiSignal[]
  requested: number
  tasks: PerformanceTask[]
  ablation?: HandoffAblation
  /** ClinEvolve meta-level reset：目标 skill 基线内容（两臂共用；不落台账原文）。 */
  resetTarget?: { ref: string; filePath: string; content: string }
}

export type PrepareResult = { ok: true; prepared: PreparedHandoff } | { ok: false; error: string }

function git(root: string, args: string[]): string {
  return execFileSync('git', args, { cwd: root, timeout: 5000, encoding: 'utf-8' }).trim()
}

function lessonsStats(content: string): { count: number; chars: number } {
  const resident = selectResidentLessons(extractCrsiLessonSummaries(content)).resident
  return { count: resident.length, chars: buildCrsiLessonsBlock(resident).length }
}

function defaultIsDirty(root: string, path: string): boolean {
  try {
    return git(root, ['status', '--porcelain', '--', path]).length > 0
  } catch {
    return false
  }
}

/**
 * 取 `commit` 父提交里的教训文件。四步分开：
 * 坏 commit / 无父提交 ⇒ `error`；文件在该提交不存在 ⇒ `content: null`（合法空态）；
 * 其余 git 失败 ⇒ `error`，不静默当空。
 */
export function readLessonsAt(root: string, commit: string): LessonsAtRef {
  try {
    git(root, ['cat-file', '-e', `${commit}^{commit}`])
  } catch {
    return { content: null, error: `since 提交不在本仓或不存在：${commit}` }
  }
  try {
    git(root, ['rev-parse', '--verify', `${commit}^^{commit}`])
  } catch {
    return { content: null, error: `since 是根提交，没有父提交：${commit}` }
  }
  try {
    git(root, ['cat-file', '-e', `${commit}^:${LESSONS_FILE}`])
  } catch {
    return { content: null }
  }
  try {
    return { content: git(root, ['show', `${commit}^:${LESSONS_FILE}`]) }
  } catch (err) {
    return {
      content: null,
      error: `读取旧版教训失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

/**
 * 读取 `ref:filePath` 的目标 skill 基线（ClinEvolve meta-level reset 用）。
 * 失败返回 error，不静默当空。
 */
export function readSkillAt(root: string, ref: string, filePath: string): LessonsAtRef {
  try {
    git(root, ['cat-file', '-e', `${ref}^{commit}`])
  } catch {
    return { content: null, error: `reset-target ref 不在本仓或不存在：${ref}` }
  }
  try {
    git(root, ['cat-file', '-e', `${ref}:${filePath}`])
  } catch {
    return { content: null, error: `reset-target 该提交没有目标文件：${ref}:${filePath}` }
  }
  try {
    return { content: git(root, ['show', `${ref}:${filePath}`]) }
  } catch (err) {
    return {
      content: null,
      error: `读取 reset-target 失败：${err instanceof Error ? err.message : String(err)}`,
    }
  }
}

/** 按 frontmatter `name` 找目标 skill 文件；0 个或多个同名都报错。 */
export function resolveHandoffTarget(
  root: string,
  skillName: string,
): { ok: true; filePath: string; content: string } | { ok: false; error: string } {
  const matches: Array<{ filePath: string; content: string }> = []
  for (const filePath of collectSkillFiles(root)) {
    let content: string
    try {
      content = readFileSync(join(root, filePath), 'utf-8')
    } catch {
      continue
    }
    if (resolveSkillName(filePath, content) === skillName) matches.push({ filePath, content })
  }
  if (matches.length === 0) return { ok: false, error: `未找到 skill: ${skillName}` }
  if (matches.length > 1) {
    return { ok: false, error: `skill 重名：${matches.map((m) => m.filePath).join(', ')}` }
  }
  return { ok: true, ...matches[0]! }
}

/**
 * 组装一次 handoff 的全部输入：两版常驻块、资格信号、gate 任务、脏工作树标记。
 * 空实验短路所需的 `identical` 在**渲染后**比较 —— 文件变了但新教训是 warning/被预算挤出时，
 * 常驻块逐字相同，跑配对只会烧钱。
 */
export function prepareHandoff(input: {
  root: string
  skillName: string
  targetFile: string
  sinceCommit: string
  requested: number
  /** Freehand 消融：旧臂改用空常驻教训块（新臂仍为当前块）。 */
  ablateLessons?: boolean
  /** ClinEvolve meta-level reset：两臂都从 `ref:targetFile` 的基线内容生成新提案。 */
  resetTargetRef?: string
  deps?: {
    readLessonsAt?: typeof readLessonsAt
    readSignals?: typeof readSignals
    readSkillAt?: typeof readSkillAt
    isDirty?: (root: string, path: string) => boolean
  }
}): PrepareResult {
  const readOld = input.deps?.readLessonsAt ?? readLessonsAt
  const readSig = input.deps?.readSignals ?? readSignals
  const readReset = input.deps?.readSkillAt ?? readSkillAt
  const isDirty = input.deps?.isDirty ?? defaultIsDirty

  const old = readOld(input.root, input.sinceCommit)
  if (old.error) return { ok: false, error: old.error }

  let newContent: string
  try {
    newContent = readFileSync(join(input.root, LESSONS_FILE), 'utf-8')
  } catch {
    return { ok: false, error: `读不了 ${LESSONS_FILE}：${input.root} 不是 mipham-code 仓库？` }
  }

  let resetTarget: PreparedHandoff['resetTarget']
  if (input.resetTargetRef) {
    const reset = readReset(input.root, input.resetTargetRef, input.targetFile)
    if (reset.error) return { ok: false, error: reset.error }
    if (reset.content === null) {
      return {
        ok: false,
        error: `reset-target 该提交没有目标文件：${input.resetTargetRef}:${input.targetFile}`,
      }
    }
    resetTarget = { ref: input.resetTargetRef, filePath: input.targetFile, content: reset.content }
  }

  const ablation: HandoffAblation | undefined = input.ablateLessons
    ? 'lessons-on-vs-off'
    : undefined
  // 消融下旧臂是「同一提交 + 空常驻块」，不是旧版教材；新臂仍是当前常驻块。
  const oldBlock = ablation ? '' : renderLessonsBlock(old.content ?? '')
  const newBlock = renderLessonsBlock(newContent)

  const all = loadPerformanceTasks()
  const tasks = all.filter((t) => t.skill === input.skillName)
  if (tasks.length === 0) {
    const measurable = [...new Set(all.map((t) => t.skill).filter((s): s is string => !!s))]
    return {
      ok: false,
      error: `skill "${input.skillName}" 没有绑定的 gate 题（可测：${measurable.join(', ')}）`,
    }
  }

  return {
    ok: true,
    prepared: {
      root: input.root,
      skillName: input.skillName,
      sinceCommit: input.sinceCommit,
      targetFile: input.targetFile,
      oldContent: old.content,
      newContent,
      oldBlock,
      newBlock,
      identical: oldBlock === newBlock,
      oldLessons: ablation ? { count: 0, chars: 0 } : lessonsStats(old.content ?? ''),
      newLessons: { ...lessonsStats(newContent), dirty: isDirty(input.root, LESSONS_FILE) },
      eligible: selectEligibleSignals(
        filterIgnoredSignals(readSig()),
        old.content ?? '',
        newContent,
        input.requested,
        {
          skillName: input.skillName,
          taskSkills: new Map(all.map((t) => [t.id, t.skill])),
        },
      ),
      requested: input.requested,
      tasks,
      ...(ablation ? { ablation } : {}),
      ...(resetTarget ? { resetTarget } : {}),
    },
  }
}

// ── 运行阶段：两臂、预算、headroom、聚合 ──

export interface HandoffRunOptions {
  k: number
  budget?: number
  model?: string
  now: string
  deps?: {
    produce?: typeof produceProseProposal
    measure?: typeof measureSkillDeltaRepeated
  }
}

/** 两臂 token 只有两个数组都在时才算数；缺席 = null（绝不补 0）。 */
function tokensOf(sample: SkillDeltaSample): number | null {
  if (!sample.baselineTokens || !sample.postTokens) return null
  return (
    sample.baselineTokens.reduce((a, b) => a + b, 0) + sample.postTokens.reduce((a, b) => a + b, 0)
  )
}

function signalKeyOf(signal: CrsiSignal): string {
  return `${signal.category}::${signal.title}`
}

/**
 * 跑一次 handoff：两臂只差 `lessonsBlock`，模型、目标 skill、SIM 块与任务电池全部冻住。
 * 证据只进台账；判定里的 `better` 要求 n≥2 且配对均值差过 `max(20, 2×噪声)`。
 */
export async function runHandoff(
  prepared: PreparedHandoff,
  llm: Llm,
  opts: HandoffRunOptions,
): Promise<HandoffRecord> {
  const base: HandoffRecord = {
    id: randomUUID(),
    timestamp: opts.now,
    skillName: prepared.skillName,
    sinceCommit: prepared.sinceCommit,
    ...(prepared.ablation ? { ablation: prepared.ablation } : {}),
    ...(prepared.resetTarget
      ? {
          resetTarget: {
            ref: prepared.resetTarget.ref,
            filePath: prepared.resetTarget.filePath,
            chars: prepared.resetTarget.content.length,
          },
        }
      : {}),
    oldLessons: prepared.oldLessons,
    newLessons: prepared.newLessons,
    requested: prepared.requested,
    eligible: prepared.eligible.length,
    measured: 0,
    k: opts.k,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
    budgetExhausted: false,
    headroom: 'unknown',
    pairs: [],
    aggregate: {
      meanDiff: null,
      noise: null,
      noiseUnestimated: false,
      minEffect: null,
      verdict: 'unmeasurable',
      tokensOld: null,
      tokensNew: null,
      tokenAccounting: 'none',
      damageOld: null,
      damageNew: null,
      damageDiff: null,
    },
  }

  if (prepared.identical) return { ...base, reason: 'identical-scaffold' }
  if (prepared.eligible.length === 0) return { ...base, reason: 'no-eligible-signals' }

  const produce = opts.deps?.produce ?? produceProseProposal
  const measure = opts.deps?.measure ?? measureSkillDeltaRepeated
  // 两臂共用同一份目标上下文 —— 唯一允许变化的只有 lessonsBlock。
  // SIM 块在开跑前**只读一次**（spec §8.3）：中途重读会让两臂看到不同的台账。
  const frozenTarget = {
    simBlock: renderSimBlock(readImprovements(), undefined, {
      model: opts.model,
      skill: prepared.skillName,
      batteryDigest: performanceBatteryDigest(),
      judge: JUDGE_VERSION,
    }),
    taskIds: prepared.tasks.map((t) => t.id),
  }
  const targetOf: ProseTargetContextProvider = () => frozenTarget

  const pairs: HandoffPairReading[] = []
  const diffs: number[] = []
  const countedEvidence: TaskEvidence[] = []
  let spent = 0
  let budgetExhausted = false

  for (const signal of prepared.eligible) {
    if (opts.budget !== undefined && spent >= opts.budget) {
      budgetExhausted = true
      break
    }

    const reading: HandoffPairReading = {
      signalKey: signalKeyOf(signal),
      measurable: false,
      deltaOld: null,
      deltaNew: null,
      diff: null,
      tokensOld: null,
      tokensNew: null,
      nullModel: 'untested',
      damageOld: null,
      damageNew: null,
      damageDiff: null,
    }

    let failed: HandoffPairReading['reason']
    const arms: Array<{ block: string; side: 'old' | 'new' }> = [
      { block: prepared.oldBlock, side: 'old' },
      { block: prepared.newBlock, side: 'new' },
    ]
    const armReadings: Array<{
      delta: number
      tokens: number | null
      damage: number | null
      nullModel: 'passed' | 'failed' | 'untested'
      evidence?: TaskEvidence[]
    }> = []
    const pairEvidence: TaskEvidence[] = []

    for (const arm of arms) {
      const proposal = await produce(
        signal,
        llm,
        [prepared.targetFile],
        (p) =>
          prepared.resetTarget && p === prepared.targetFile
            ? prepared.resetTarget.content
            : readFileSync(join(prepared.root, p), 'utf-8'),
        arm.block,
        targetOf,
      )
      if (!proposal) {
        failed = 'proposal-null'
        break
      }
      const sample = await measure(
        llm,
        {
          filePath: prepared.targetFile,
          originalContent: proposal.originalContent,
          newContent: proposal.newContent,
        },
        { k: opts.k },
      )
      if (!sample) {
        failed = 'measure-null'
        break
      }
      const report = buildImprovementReport(sample, [prepared.targetFile], undefined, {
        problemKey: normalizeProblemKey(`handoff: ${signal.category}: ${signal.title}`),
        rationale: 'handoff arm',
        ...(opts.model ? { model: opts.model } : {}),
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      })
      armReadings.push({
        delta: report.deltaMean,
        tokens: tokensOf(sample),
        damage: computeDamage(sample.taskEvidence),
        nullModel: report.nullModelGate ?? 'untested',
      })
      if (report.nullModelGate === 'failed') {
        failed = 'null-model'
        break
      }
      if (sample.taskEvidence) pairEvidence.push(...sample.taskEvidence)
    }

    if (failed) {
      reading.reason = failed
      pairs.push(reading)
      continue
    }

    const [oldR, newR] = armReadings as [(typeof armReadings)[0], (typeof armReadings)[0]]
    reading.measurable = true
    reading.deltaOld = oldR.delta
    reading.deltaNew = newR.delta
    reading.diff = newR.delta - oldR.delta
    reading.tokensOld = oldR.tokens
    reading.tokensNew = newR.tokens
    reading.nullModel =
      oldR.nullModel === 'passed' && newR.nullModel === 'passed' ? 'passed' : 'untested'
    reading.damageOld = oldR.damage
    reading.damageNew = newR.damage
    reading.damageDiff =
      oldR.damage !== null && newR.damage !== null ? oldR.damage - newR.damage : null
    pairs.push(reading)
    diffs.push(reading.diff)
    countedEvidence.push(...pairEvidence)
    spent += (oldR.tokens ?? 0) + (newR.tokens ?? 0)
  }

  const headroomEvidence = countedEvidence.filter((e) => e.baseSeen > 0)
  let headroom: Headroom = 'unknown'
  if (headroomEvidence.length > 0) {
    headroom = headroomEvidence.some((e) => e.basePass < e.baseSeen) ? 'ok' : 'none'
  }

  const stats = pairedStats(diffs)
  const countable = pairs.filter((p) => p.measurable)
  const tokenPairs = countable.map((p) => [p.tokensOld, p.tokensNew] as const)
  const allTokens = tokenPairs.length > 0 && tokenPairs.every(([a, b]) => a !== null && b !== null)
  const anyTokens = tokenPairs.some(([a, b]) => a !== null || b !== null)
  const tokenAccounting: HandoffRecord['aggregate']['tokenAccounting'] = allTokens
    ? 'full'
    : anyTokens
      ? 'partial'
      : 'none'
  const tokenSum = (side: 'tokensOld' | 'tokensNew'): number | null =>
    allTokens ? countable.reduce((acc, p) => acc + (p[side] ?? 0), 0) : null

  const damageSum = (side: 'damageOld' | 'damageNew'): number | null =>
    countable.length > 0 && countable.every((p) => p[side] !== null)
      ? countable.reduce((acc, p) => acc + (p[side] ?? 0), 0)
      : null
  const damageOld = damageSum('damageOld')
  const damageNew = damageSum('damageNew')
  const damageDiff = damageOld !== null && damageNew !== null ? damageOld - damageNew : null

  const coverageComplete = countable.length === prepared.eligible.length && !budgetExhausted
  const verdict = classifyHandoff({
    meanDiff: stats.mean,
    noise: stats.noise,
    n: stats.n,
    headroom,
    coverageComplete,
  })
  const reason: HandoffUnmeasurableReason | undefined =
    headroom === 'none'
      ? 'no-headroom'
      : stats.n === 0
        ? budgetExhausted
          ? 'budget-exhausted'
          : 'all-pairs-unmeasurable'
        : undefined

  return {
    ...base,
    measured: countable.length,
    budgetExhausted,
    headroom,
    ...(reason ? { reason } : {}),
    pairs,
    aggregate: {
      meanDiff: stats.mean,
      noise: stats.noise,
      noiseUnestimated: stats.noiseUnestimated,
      minEffect: stats.n === 0 ? null : computeMinEffect(stats.noise ?? 0),
      verdict,
      tokensOld: tokenSum('tokensOld'),
      tokensNew: tokenSum('tokensNew'),
      tokenAccounting,
      damageOld,
      damageNew,
      damageDiff,
    },
  }
}

// ── 渲染 ──

/** 两臂 token 预算对等上限：误差超过该比例即打 ⚠️（survey §10.2「匹配续跑预算」）。 */
export const HANDOFF_BUDGET_PARITY_MAX_ASYMMETRY_PCT = 10

export interface HandoffBudgetParity {
  measured: boolean
  tokensOld: number | null
  tokensNew: number | null
  /** |old − new| / max(old, new) × 100；读数缺失或 ≤0 = null。 */
  asymmetryPct: number | null
  /** 不对称超阈值或 token 记账不完整时打 ⚠️。 */
  warning: boolean
  reason?: string
}

export function summarizeHandoffBudgetParity(
  aggregate: HandoffRecord['aggregate'],
): HandoffBudgetParity {
  const old = aggregate.tokensOld
  const next = aggregate.tokensNew
  if (
    old === null ||
    next === null ||
    !Number.isFinite(old) ||
    !Number.isFinite(next) ||
    old <= 0 ||
    next <= 0
  ) {
    return {
      measured: false,
      tokensOld: old,
      tokensNew: next,
      asymmetryPct: null,
      warning: false,
      reason: '两臂 token 读数缺失或为零（未测得 ≠ 0）',
    }
  }
  const asymmetryPct = (Math.abs(old - next) / Math.max(old, next)) * 100
  const incomplete = aggregate.tokenAccounting !== 'full'
  return {
    measured: true,
    tokensOld: old,
    tokensNew: next,
    asymmetryPct,
    warning: asymmetryPct > HANDOFF_BUDGET_PARITY_MAX_ASYMMETRY_PCT || incomplete,
    ...(incomplete ? { reason: 'token 记账不完整' } : {}),
  }
}

function signed(n: number | null): string {
  if (n === null) return '未测得'
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
}

/**
 * 报告：判定、覆盖、逐对读数、伤害差（单独一行并标注「非点火证据」）、结尾诚实边界。
 * 台账路径由 CLI 追加 —— 渲染器不知道自己的调用方。
 */
export function renderHandoffReport(record: HandoffRecord): string {
  const lines: string[] = [
    `## 🔥 handoff 点火测试（skill: ${record.skillName}, since: ${record.sinceCommit.slice(0, 7)}, k=${record.k}）`,
    ...(record.ablation
      ? [`模式: 消融（${record.ablation}）— 旧臂为空常驻教训块，新臂为当前常驻教训块`]
      : []),
    ...(record.resetTarget
      ? [
          `目标任务程序重置: ${record.resetTarget.ref}:${record.resetTarget.filePath}（两臂都从该基线生成新提案）`,
        ]
      : []),
    `旧脚手架: ${record.oldLessons.count} 条常驻 / ${record.oldLessons.chars} 字符 · 新脚手架: ${record.newLessons.count} 条常驻 / ${record.newLessons.chars} 字符${record.newLessons.dirty ? '（工作树已修改）' : ''}`,
    `配对: requested ${record.requested} · eligible ${record.eligible} · measured ${record.measured}${record.budgetExhausted ? ' · 预算用尽' : ''}`,
  ]
  if (record.k < 3) {
    lines.push(`⚠ k=${record.k} < 3：统计功效不足（结论多为 inconclusive，属诚实读数）`)
  }

  record.pairs.forEach((p, i) => {
    if (!p.measurable) {
      lines.push(`  #${i + 1} [${p.signalKey}] 不可测（${p.reason ?? 'unknown'}）`)
      return
    }
    lines.push(
      `  #${i + 1} [${p.signalKey}] old ${signed(p.deltaOld)} | new ${signed(p.deltaNew)} | diff ${signed(p.diff)} · tokens ${p.tokensOld ?? '未测得'}/${p.tokensNew ?? '未测得'}`,
    )
  })

  const a = record.aggregate
  const reasonSuffix = record.reason ? `（${record.reason}）` : ''
  if (a.meanDiff === null) {
    lines.push(`均值差: 未测得${reasonSuffix}`)
  } else {
    const noise = a.noiseUnestimated ? '未估计（n=1）' : (a.noise ?? 0).toFixed(1)
    lines.push(
      `均值差: ${signed(a.meanDiff)} · 配对噪声: ${noise} · 阈值: ${(a.minEffect ?? 0).toFixed(1)} ⇒ ${a.verdict}${reasonSuffix}`,
    )
  }

  if (
    a.verdict === 'inconclusive' &&
    (record.measured < record.eligible || record.budgetExhausted)
  ) {
    lines.push('覆盖不完整（预算截断或存在不可测对）⇒ 判定上限 inconclusive，已测部分只作读数')
  }

  lines.push(
    `token 记账: ${a.tokenAccounting}${a.tokenAccounting === 'full' ? '' : '（不完整 ⇒ budget 只是近似止损）'}`,
  )
  const parity = summarizeHandoffBudgetParity(a)
  if (!parity.measured) {
    lines.push(`预算对等: 未测得（${parity.reason}；候选生成成本另计不进两臂）`)
  } else {
    lines.push(
      `预算对等: old ${parity.tokensOld} / new ${parity.tokensNew} token（不对称 ${parity.asymmetryPct!.toFixed(1)}%${parity.warning ? ` ⚠️ >${HANDOFF_BUDGET_PARITY_MAX_ASYMMETRY_PCT}% 或记账不完整` : ''}；候选生成成本另计不进两臂）`,
    )
  }

  if (a.damageOld !== null && a.damageNew !== null && a.damageDiff !== null) {
    const rel =
      a.damageDiff > 0
        ? `新臂少弄坏 ${a.damageDiff}`
        : a.damageDiff < 0
          ? `新臂多弄坏 ${-a.damageDiff}`
          : '两臂相同'
    lines.push(
      `伤害差（非点火证据）: old 丢失 ${a.damageOld} 题 · new 丢失 ${a.damageNew} 题（${rel}）`,
    )
  } else {
    lines.push('伤害差（非点火证据）: 未测得')
  }

  lines.push(
    '',
    `说明: better 才构成点火证据；inconclusive 是读数，不是失败；伤害差不是点火证据；防泄漏按规范化标题覆盖旧或新教训，教训被完全重写且标题词全不剩属残留风险（不假装覆盖）；本读数不拦合并。${record.ablation ? ' 消融模式下 diff = 有教训 − 无教训：正 diff 表示常驻块在帮忙，负 diff 表示它是负担。' : ''}`,
  )
  return lines.join('\n')
}

/** 预览：只读准备结果，不调 LLM、不写台账；先让人看清这次会烧多少调用。 */
export function renderHandoffPreview(prepared: PreparedHandoff, k: number): string {
  const tasks = prepared.tasks.length
  const estimated = prepared.eligible.length * 2 * (2 * k * tasks + 1)
  const eligible = prepared.eligible.map(signalKeyOf).join(', ') || '（无）'
  return [
    `## 🔎 handoff 预览（dry-run，skill: ${prepared.skillName}）`,
    ...(prepared.ablation
      ? [`模式: 消融（${prepared.ablation}）— 旧臂为空常驻教训块，新臂为当前常驻教训块`]
      : []),
    ...(prepared.resetTarget
      ? [
          `目标任务程序重置: ${prepared.resetTarget.ref}:${prepared.resetTarget.filePath}（两臂都从该基线生成新提案）`,
        ]
      : []),
    `旧常驻块: ${prepared.oldBlock.length} 字符 · 新常驻块: ${prepared.newBlock.length} 字符${prepared.identical ? '（相同 ⇒ 会短路，不跑）' : ''}`,
    `eligible 信号（${prepared.eligible.length}/${prepared.requested}）: ${eligible}`,
    `gate 题数: ${tasks} · k=${k} · 估算 ≈ ${estimated} 次 LLM 调用`,
    '',
    '说明: dry-run 未调用 LLM，未写台账。',
  ].join('\n')
}
