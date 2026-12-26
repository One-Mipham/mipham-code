/**
 * 整库 leave-one-out 保留检验（SLIM §7.3 / §9.3，只读诊断 · 不进任何判定 / 闸门 / 试用期）。
 *
 * 问题：「保留下来的经验库里，**每一条还在起什么作用**？」已有读数各自覆盖一块：
 *   - `crsi-retirement.ts` 只列候选，明说 lesson 级不可测（`crsi-lessons.md` 不是 skill）；
 *   - `crsi-clause-ablation.ts` 逐条消融的是**单次 skill 改动新增的条款**；
 *   - `crsi-handoff.ts --ablate-lessons` 消融的是**整块常驻教训**。
 * 这里补的是一整库的逐项移除检验（leave-one-out）：
 *   1. **受管理规则**（`MANAGED_RULES`）— 确定性、无 LLM：在冻结行为任务（`warn-or-fix`）
 *      上比较「全部规则」与「停用这一条规则」的通过数。规则若在这组绑定样本上从未命中
 *      ⇒ `unmeasured`（样本没考到它 ≠ 它没用）。
 *   2. **常驻教训**（`selectResidentLessons` 选出的注入块）— 需要 `--skill <name>` 指定
 *      绑定 gate 题的 skill：对每条教训，用 `measureSkillDeltaRepeated(k)` 配对测量
 *      「移除该条的常驻块」（基线臂）与「全量常驻块」（后臂），差值 `deltaMean` =
 *      全量 − 移除（正 = 这条在帮忙）。skill 系统提示 = skill 正文 + 常驻块，两臂只差
 *      被移除的那一条。
 *
 * 判定（`RetentionVerdict`）：
 *   - `retains`     ：移除后变差（规则 diff > 0；教训 improved）—— 保留信号。
 *   - `candidate`   ：测过，但移除后没有变差（规则 diff ≤ 0；教训 regressed）—— 仅提示复核，
 *                      **不是删除决定**；确定性的规则 diff=0 也可读作「在这组样本上无贡献」。
 *   - `inconclusive`：差异在噪声 / 阈值内（教训路径；`null` 不补 0）。
 *   - `unmeasured`  ：从未测得（无绑定样本 / 未指定 --skill / 测量返回 null / 预算用尽）。
 *                     「未测得」≠「无用」。
 *
 * 台账：`~/.mipham/crsi/retention-loo.jsonl`（0600，append-only，坏行跳过）。
 */
import { randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  LESSONS_FILE,
  buildCrsiLessonsBlock,
  extractCrsiLessonSummaries,
  selectResidentLessons,
  type CrsiLessonSummary,
  type LessonSeverity,
  type LessonSeveritySource,
} from './crsi-producer'
import { MANAGED_RULES } from './crsi-managed-rules'
import { ExperienceRuleEngine, type ToolRule } from './rule-engine'
import { judgeBehaviorTask, loadBehaviorTasks, type BehaviorTask } from './behavior-tasks'
import { resolveHandoffTarget } from './crsi-handoff'
import {
  buildImprovementReport,
  normalizeProblemKey,
  type ImprovementVerdict,
} from './improvement-track'
import { revocationKey } from './crsi-lesson-key'
import { closedLessonKeys } from './crsi-validity-events'
import {
  JUDGE_VERSION,
  loadPerformanceTasks,
  measureSkillDeltaRepeated,
  performanceBatteryDigest,
  type SkillDeltaSample,
} from './task-performance'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import type { Llm } from '../providers/llm'
import type { ModelTier } from '../shared/types'

export type RetentionVerdict = 'retains' | 'candidate' | 'inconclusive' | 'unmeasured'

export interface RetentionLooSummaryCounts {
  retains: number
  candidate: number
  inconclusive: number
  unmeasured: number
}

type RuleUnmeasuredReason = 'rule-disabled' | 'no-bound-samples'
type LessonUnmeasuredReason = 'no-skill-target' | 'measure-null' | 'budget-exhausted'

export interface RuleRetentionReading {
  kind: 'rule'
  id: string
  toolName: string
  enabled: boolean
  verdict: RetentionVerdict
  reason?: RuleUnmeasuredReason
  /** 绑定行为样本（warn-or-fix）总数。 */
  total: number
  /** 该规则在绑定样本上 `match` 命中的条数（0 ⇒ 样本没考到它）。 */
  matched: number
  withPass: number | null
  withoutPass: number | null
  /** withPass − withoutPass；不可测 ⇒ null。 */
  diff: number | null
}

export interface LessonRetentionReading {
  kind: 'lesson'
  id: string
  title: string
  severity: LessonSeverity
  verdict: RetentionVerdict
  reason?: LessonUnmeasuredReason
  /** 全量 − 移除（基线是移除后的块，后臂是全量块）。 */
  deltaMean: number | null
  noise: number | null
  minEffect: number | null
  improvementVerdict?: ImprovementVerdict
  verdictBasis?: 'delta-floor' | 'paired-separation'
  nullModelGate?: 'passed' | 'failed'
  tokens: number | null
  taskCount: number | null
  k: number
}

export interface RetentionLooRecord {
  id: string
  timestamp: string
  skillName?: string
  targetFile?: string
  k: number
  model?: string
  modelTier?: ModelTier
  budget?: number
  budgetExhausted: boolean
  residentTotal: number
  skippedOverCap: number
  rules: RuleRetentionReading[]
  lessons: LessonRetentionReading[]
  summary: {
    rules: RetentionLooSummaryCounts
    lessons: RetentionLooSummaryCounts
    total: RetentionLooSummaryCounts
  }
  tokens: {
    total: number | null
    accounting: 'full' | 'partial' | 'none'
  }
}

export interface RetentionLessonItem {
  /** 在完整常驻列表中的下标（用于精确移除，不靠标题去重）。 */
  residentIndex: number
  id: string
  title: string
  suggestion: string
  severity: LessonSeverity
  severitySource: LessonSeveritySource
}

export interface PreparedRetentionLooSkill {
  skillName: string
  filePath: string
  content: string
  taskCount: number
}

export interface PreparedRetentionLoo {
  root: string
  lessonsPath: string
  /** 完整常驻块（全量）的条目。 */
  residentAll: RetentionLessonItem[]
  /** 本次实际要逐条检验的条目（受 `--max-lessons` 上限约束）。 */
  resident: RetentionLessonItem[]
  skippedOverCap: number
  skill?: PreparedRetentionLooSkill
  rules: ToolRule[]
  behaviorTasks: BehaviorTask[]
}

export type PrepareRetentionLooResult =
  { ok: true; prepared: PreparedRetentionLoo } | { ok: false; error: string }

/** 准备一次整库 LOO：读教训文件、选常驻、解析 skill 与登记规则。 */
export function prepareRetentionLoo(input: {
  root: string
  skillName?: string
  maxLessons?: number
  deps?: {
    resolveTarget?: typeof resolveHandoffTarget
    loadTasks?: typeof loadPerformanceTasks
    rules?: ToolRule[]
    behaviorTasks?: BehaviorTask[]
  }
}): PrepareRetentionLooResult {
  let lessonsContent: string
  try {
    lessonsContent = readFileSync(join(input.root, LESSONS_FILE), 'utf-8')
  } catch {
    return { ok: false, error: `读不了 ${LESSONS_FILE}：${input.root} 不是 mipham-code 仓库？` }
  }

  let skill: PreparedRetentionLooSkill | undefined
  if (input.skillName !== undefined) {
    const resolve = input.deps?.resolveTarget ?? resolveHandoffTarget
    const target = resolve(input.root, input.skillName)
    if (!target.ok) return { ok: false, error: target.error }
    const loadTasks = input.deps?.loadTasks ?? loadPerformanceTasks
    const all = loadTasks()
    const tasks = all.filter((t) => t.skill === input.skillName)
    if (tasks.length === 0) {
      const measurable = [...new Set(all.map((t) => t.skill).filter((s): s is string => !!s))]
      return {
        ok: false,
        error: `skill "${input.skillName}" 没有绑定的 gate 题（可测：${measurable.join(', ')}）`,
      }
    }
    skill = {
      skillName: input.skillName,
      filePath: target.filePath,
      content: target.content,
      taskCount: tasks.length,
    }
  }

  const closed = closedLessonKeys()
  const summaries = extractCrsiLessonSummaries(lessonsContent).filter(
    (s) => !closed.has(revocationKey(s.title, s.suggestion)),
  )
  const selected = selectResidentLessons(summaries).resident
  const residentAll: RetentionLessonItem[] = selected.map((s, residentIndex) => ({
    residentIndex,
    id: revocationKey(s.title, s.suggestion),
    title: s.title,
    suggestion: s.suggestion,
    severity: s.severity,
    severitySource: s.severitySource,
  }))
  const max = input.maxLessons
  const resident = max !== undefined ? residentAll.slice(0, Math.max(0, max)) : residentAll

  return {
    ok: true,
    prepared: {
      root: input.root,
      lessonsPath: join(input.root, LESSONS_FILE),
      residentAll,
      resident,
      skippedOverCap: residentAll.length - resident.length,
      ...(skill ? { skill } : {}),
      rules: [...(input.deps?.rules ?? MANAGED_RULES)],
      behaviorTasks: [...(input.deps?.behaviorTasks ?? loadBehaviorTasks())],
    },
  }
}

// ── 受管理规则：确定性 leave-one-out ──

function toSummary(item: RetentionLessonItem): CrsiLessonSummary {
  return {
    title: item.title,
    suggestion: item.suggestion,
    severity: item.severity,
    severitySource: item.severitySource,
  }
}

function safeMatch(rule: ToolRule, params: Record<string, unknown>): boolean {
  try {
    return rule.match(params)
  } catch {
    return false
  }
}

function defaultCreateRuleEngine(
  storeDir: string,
  rules: ToolRule[],
  disabledRuleId?: string,
): ExperienceRuleEngine {
  const engine = new ExperienceRuleEngine(storeDir)
  // 传克隆件，避免 setRuleEnabled 修改调用方持有的规则对象。
  for (const rule of rules) engine.register({ ...rule })
  if (disabledRuleId !== undefined) engine.setRuleEnabled(disabledRuleId, false)
  return engine
}

export interface RuleRetentionDeps {
  createEngine?: typeof defaultCreateRuleEngine
  judge?: (task: BehaviorTask, engine: ExperienceRuleEngine) => boolean
}

/** 逐条受管理规则做确定性 LOO：全部规则 vs 停用该条规则。 */
export function evaluateRuleRetention(input: {
  rules: ToolRule[]
  behaviorTasks?: BehaviorTask[]
  deps?: RuleRetentionDeps
}): RuleRetentionReading[] {
  if (input.rules.length === 0) return []
  const tasks = (input.behaviorTasks ?? loadBehaviorTasks()).filter(
    (t) => t.expect === 'warn-or-fix',
  )
  const createEngine = input.deps?.createEngine ?? defaultCreateRuleEngine
  const judge = input.deps?.judge ?? ((task, engine) => judgeBehaviorTask(task, engine).passed)
  const root = mkdtempSync(join(tmpdir(), 'mipham-retention-loo-'))
  try {
    const withEngine = createEngine(join(root, 'with'), input.rules)
    const withPass = tasks.filter((t) => judge(t, withEngine)).length
    return input.rules.map((rule, i) => {
      const matched = tasks.filter(
        (t) => (t.tool ?? 'Bash') === rule.toolName && safeMatch(rule, t.params ?? {}),
      ).length
      const base = {
        kind: 'rule' as const,
        id: rule.id,
        toolName: rule.toolName,
        enabled: rule.enabled,
        total: tasks.length,
        matched,
      }
      if (!rule.enabled) {
        return {
          ...base,
          verdict: 'unmeasured' as const,
          reason: 'rule-disabled' as const,
          withPass: null,
          withoutPass: null,
          diff: null,
        }
      }
      if (tasks.length === 0 || matched === 0) {
        const withoutEngine = createEngine(join(root, `without-${i}`), input.rules, rule.id)
        const withoutPass = tasks.filter((t) => judge(t, withoutEngine)).length
        return {
          ...base,
          verdict: 'unmeasured' as const,
          reason: 'no-bound-samples' as const,
          withPass,
          withoutPass,
          diff: null,
        }
      }
      const withoutEngine = createEngine(join(root, `without-${i}`), input.rules, rule.id)
      const withoutPass = tasks.filter((t) => judge(t, withoutEngine)).length
      const diff = withPass - withoutPass
      return {
        ...base,
        verdict: diff > 0 ? ('retains' as const) : ('candidate' as const),
        withPass,
        withoutPass,
        diff,
      }
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// ── 运行阶段 ──

function tokensOf(sample: SkillDeltaSample): number | null {
  if (!sample.baselineTokens || !sample.postTokens) return null
  return (
    sample.baselineTokens.reduce((a, b) => a + b, 0) + sample.postTokens.reduce((a, b) => a + b, 0)
  )
}

function withLessonsBlock(skillContent: string, block: string): string {
  const base = skillContent.trimEnd()
  return block ? `${base}\n\n${block}` : base
}

export interface RetentionLooRunOptions {
  k: number
  budget?: number
  model?: string
  modelTier?: ModelTier
  now: string
  deps?: {
    measure?: typeof measureSkillDeltaRepeated
    evaluateRules?: typeof evaluateRuleRetention
  }
}

function lessonVerdict(improvement: ImprovementVerdict): RetentionVerdict {
  if (improvement === 'improved') return 'retains'
  if (improvement === 'regressed') return 'candidate'
  return 'inconclusive'
}

function emptyCounts(): RetentionLooSummaryCounts {
  return { retains: 0, candidate: 0, inconclusive: 0, unmeasured: 0 }
}

function countReadings(readings: Array<{ verdict: RetentionVerdict }>): RetentionLooSummaryCounts {
  const counts = emptyCounts()
  for (const r of readings) counts[r.verdict] += 1
  return counts
}

function addCounts(
  a: RetentionLooSummaryCounts,
  b: RetentionLooSummaryCounts,
): RetentionLooSummaryCounts {
  return {
    retains: a.retains + b.retains,
    candidate: a.candidate + b.candidate,
    inconclusive: a.inconclusive + b.inconclusive,
    unmeasured: a.unmeasured + b.unmeasured,
  }
}

/** 跑一次整库 LOO：规则确定性即时出读数；常驻教训按条配对测量（需 skill 与 llm）。 */
export async function runRetentionLoo(
  prepared: PreparedRetentionLoo,
  llm: Llm,
  opts: RetentionLooRunOptions,
): Promise<RetentionLooRecord> {
  const measure = opts.deps?.measure ?? measureSkillDeltaRepeated
  const evaluateRules = opts.deps?.evaluateRules ?? evaluateRuleRetention

  const rules = evaluateRules({ rules: prepared.rules, behaviorTasks: prepared.behaviorTasks })

  const fullBlock = buildCrsiLessonsBlock(prepared.residentAll.map(toSummary))
  const lessons: LessonRetentionReading[] = []
  let spent = 0
  let budgetExhausted = false
  const tokenValues: Array<number | null> = []

  for (const item of prepared.resident) {
    const base = {
      kind: 'lesson' as const,
      id: item.id,
      title: item.title,
      severity: item.severity,
      k: opts.k,
      deltaMean: null,
      noise: null,
      minEffect: null,
      tokens: null,
      taskCount: prepared.skill?.taskCount ?? null,
    }
    if (!prepared.skill) {
      lessons.push({
        ...base,
        verdict: 'unmeasured',
        reason: 'no-skill-target',
      })
      continue
    }
    if (opts.budget !== undefined && spent >= opts.budget) {
      budgetExhausted = true
      lessons.push({
        ...base,
        verdict: 'unmeasured',
        reason: 'budget-exhausted',
      })
      continue
    }

    const ablatedBlock = buildCrsiLessonsBlock(
      prepared.residentAll.filter((r) => r.residentIndex !== item.residentIndex).map(toSummary),
    )
    const originalContent = withLessonsBlock(prepared.skill.content, ablatedBlock)
    const newContent = withLessonsBlock(prepared.skill.content, fullBlock)
    const sample = await measure(
      llm,
      {
        filePath: prepared.skill.filePath,
        originalContent,
        newContent,
      },
      { k: opts.k },
    )
    if (!sample) {
      lessons.push({
        ...base,
        verdict: 'unmeasured',
        reason: 'measure-null',
      })
      continue
    }
    const report = buildImprovementReport(sample, [prepared.skill.filePath], undefined, {
      problemKey: normalizeProblemKey(`retention-loo: ${item.title}`),
      rationale: 'retention leave-one-out arm',
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.modelTier ? { modelTier: opts.modelTier } : {}),
      batteryDigest: performanceBatteryDigest(),
      judge: JUDGE_VERSION,
    })
    const tokens = tokensOf(sample)
    tokenValues.push(tokens)
    if (tokens !== null) spent += tokens
    lessons.push({
      ...base,
      verdict: lessonVerdict(report.verdict),
      deltaMean: report.deltaMean,
      noise: report.noise,
      minEffect: report.minEffect,
      improvementVerdict: report.verdict,
      ...(report.verdictBasis ? { verdictBasis: report.verdictBasis } : {}),
      ...(report.nullModelGate ? { nullModelGate: report.nullModelGate } : {}),
      tokens,
    })
  }

  const ruleSummary = countReadings(rules)
  const lessonSummary = countReadings(lessons)
  const measuredTokens = tokenValues.filter((v): v is number => v !== null)
  const accounting: RetentionLooRecord['tokens']['accounting'] =
    measuredTokens.length === 0
      ? 'none'
      : measuredTokens.length === tokenValues.length
        ? 'full'
        : 'partial'
  const tokens: RetentionLooRecord['tokens'] = {
    total: accounting === 'full' ? measuredTokens.reduce((a, b) => a + b, 0) : null,
    accounting,
  }

  return {
    id: randomUUID(),
    timestamp: opts.now,
    ...(prepared.skill
      ? { skillName: prepared.skill.skillName, targetFile: prepared.skill.filePath }
      : {}),
    k: opts.k,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.modelTier ? { modelTier: opts.modelTier } : {}),
    ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
    budgetExhausted,
    residentTotal: prepared.residentAll.length,
    skippedOverCap: prepared.skippedOverCap,
    rules,
    lessons,
    summary: {
      rules: ruleSummary,
      lessons: lessonSummary,
      total: addCounts(ruleSummary, lessonSummary),
    },
    tokens,
  }
}

// ── 台账 ──

export function retentionLooPath(): string {
  return miphamHome('crsi', 'retention-loo.jsonl')
}

export function appendRetentionLooRecord(
  record: RetentionLooRecord,
  path = retentionLooPath(),
): boolean {
  mkdirSync(dirname(path), { recursive: true })
  return appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
}

export function readRetentionLooRecords(path = retentionLooPath()): RetentionLooRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: RetentionLooRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as RetentionLooRecord)
    } catch {
      // 坏行跳过（与其它台账同一容错口径）
    }
  }
  return out
}

// ── 渲染 ──

function signed(n: number | null): string {
  if (n === null) return '未测得'
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
}

function countsLine(c: RetentionLooSummaryCounts): string {
  return `retains ${c.retains} · candidate ${c.candidate} · inconclusive ${c.inconclusive} · unmeasured ${c.unmeasured}`
}

export function renderRetentionLooReport(record: RetentionLooRecord): string {
  const skillLabel = record.skillName ?? '未指定（仅规则确定性检验）'
  const lines: string[] = [
    `## 🧱 整库 leave-one-out 保留检验（skill: ${skillLabel}, k=${record.k}）`,
    `常驻教训库: ${record.residentTotal} 条${record.skippedOverCap > 0 ? `（本次测 ${record.lessons.length} 条 · 超上限跳过 ${record.skippedOverCap} 条）` : ''} · 受管理规则 ${record.rules.length} 条` +
      (record.skillName
        ? ` · 绑定 gate 题 ${record.lessons.find((l) => l.taskCount !== null)?.taskCount ?? '未测得'}`
        : ''),
  ]
  if (record.k < 3 && record.skillName) {
    lines.push(`⚠ k=${record.k} < 3：统计功效不足（结论多为 inconclusive，属诚实读数）`)
  }

  lines.push('受管理规则（确定性 · 无 LLM）:')
  if (record.rules.length === 0) {
    lines.push('- 无受管理规则')
  } else {
    for (const r of record.rules) {
      if (r.verdict === 'unmeasured') {
        lines.push(
          `- ${r.id} — unmeasured（${r.reason ?? 'unknown'} · 绑定样本 ${r.total} 条 · 命中 ${r.matched} 条；未测得 ≠ 无用）`,
        )
        continue
      }
      lines.push(
        `- ${r.id} — ${r.verdict} · with ${r.withPass}/${r.total} · without ${r.withoutPass}/${r.total} · diff ${r.diff !== null ? (r.diff >= 0 ? `+${r.diff}` : String(r.diff)) : '未测得'} · 命中 ${r.matched} 条`,
      )
    }
  }

  lines.push('常驻教训（LLM 任务表现 · full vs 移除该条）:')
  if (record.lessons.length === 0) {
    lines.push('- 无常驻教训')
  } else {
    for (const l of record.lessons) {
      if (l.verdict === 'unmeasured') {
        lines.push(`- ${l.title} — unmeasured（${l.reason ?? 'unknown'} · 未测得 ≠ 无用）`)
        continue
      }
      const basis = l.verdictBasis ? ` · 依据 ${l.verdictBasis}` : ''
      lines.push(
        `- ${l.title} — ${l.verdict} · 全量−移除 ${signed(l.deltaMean)}（阈值 ${l.minEffect === null ? '未测得' : l.minEffect.toFixed(1)}）· tokens ${l.tokens ?? '未测得'}${basis}`,
      )
    }
  }

  lines.push(
    `汇总: 规则 ${countsLine(record.summary.rules)} ｜ 教训 ${countsLine(record.summary.lessons)} ｜ 合计 ${countsLine(record.summary.total)}${record.budgetExhausted ? ' · 预算用尽' : ''}`,
  )
  lines.push(
    `token 记账: ${record.tokens.accounting}${record.tokens.total !== null ? `（${record.tokens.total} tokens）` : ''}${record.tokens.accounting === 'none' ? '（规则检验无 LLM；教训未测或未报 usage）' : ''}`,
  )
  lines.push(
    '',
    '说明: 逐项移除后与全量比较（教训正差 = 全量更好 = 保留信号）；retains = 移除变差；candidate = 测过但移除未变差（仅提示复核，**不是删除决定**）；inconclusive = 阈值内；unmeasured = 从未测过（≠ 无用）。只读诊断：不删除、不进任何判定 / 闸门 / 试用期。',
  )
  return lines.join('\n')
}

export function renderRetentionLooPreview(prepared: PreparedRetentionLoo, k: number): string {
  const tasks = prepared.skill?.taskCount ?? 0
  const estimated = prepared.skill ? prepared.resident.length * 2 * k * tasks : 0
  const lines: string[] = [
    `## 🔎 整库 leave-one-out 保留检验预览（dry-run）`,
    prepared.skill
      ? `skill: ${prepared.skill.skillName}（绑定 gate 题 ${tasks}）`
      : 'skill: 未指定（常驻教训臂不跑 ⇒ 仅规则确定性检验，0 次 LLM 调用）',
    `受管理规则: ${prepared.rules.length} 条（确定性 · 无 LLM）`,
    `常驻教训: ${prepared.residentAll.length} 条（计划测 ${prepared.resident.length} 条${prepared.skippedOverCap > 0 ? ` · 超上限跳过 ${prepared.skippedOverCap} 条` : ''}）`,
  ]
  for (const item of prepared.resident) {
    lines.push(`  ${item.residentIndex + 1}. ${item.title}（${item.severity}）`)
  }
  if (prepared.skill && prepared.resident.length > 0) {
    lines.push(`估算 ≈ ${estimated} 次 LLM 调用（每教训 2 臂 × k=${k} × ${tasks} 题）`)
  }
  lines.push('', '说明: dry-run 未调用 LLM，未写台账；逐项移除全量常驻块中的一条，与全量配对比较。')
  return lines.join('\n')
}

export interface RetentionLooStatsSummary {
  runs: number
  summary: RetentionLooSummaryCounts
  latest?: RetentionLooRecord
}

/** `/crsi stats` 只读汇总：按台账聚合每次读数的 verdict 计数。 */
export function summarizeRetentionLoo(records: RetentionLooRecord[]): RetentionLooStatsSummary {
  let summary = emptyCounts()
  for (const record of records) {
    summary = addCounts(summary, record.summary.total)
  }
  return {
    runs: records.length,
    summary,
    ...(records.length > 0 ? { latest: records[records.length - 1] } : {}),
  }
}

export function renderRetentionLooStatsSummary(summary: RetentionLooStatsSummary): string {
  const lines: string[] = ['### 整库 LOO 保留检验（只读 · 未判定 · 不进任何闸门）']
  if (summary.runs === 0) {
    lines.push('暂无整库 leave-one-out 读数（用 `/crsi retention-loo [--skill <name>]` 运行）。')
  } else {
    lines.push(`记录 ${summary.runs} 次 · 合计 ${countsLine(summary.summary)}`)
    const latest = summary.latest
    if (latest) {
      lines.push(
        `最近一次: ${latest.timestamp} · skill ${latest.skillName ?? '未指定'} · k=${latest.k} · 规则 ${countsLine(latest.summary.rules)} · 教训 ${countsLine(latest.summary.lessons)}`,
      )
    }
  }
  lines.push(
    '只读诊断：retains = 保留信号；candidate 仅提示复核（不是删除决定）；unmeasured ≠ 无用。',
  )
  return lines.join('\n')
}
