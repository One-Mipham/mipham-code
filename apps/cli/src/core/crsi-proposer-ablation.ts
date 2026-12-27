/**
 * prose proposer 先验 A/B 消融 —— 只记台账、不拦合并、不进任何闸门。
 *
 * 问题（论文 arXiv 2611 §9.4 / §10.1 Table 7「Repeated updates」）：
 * 「保留下来的经验是否让**下一次改进**更有效？」我们已有 handoff 量测「常驻教训块
 * on/off 对产出质量的影响」；这里把同一把尺子移到 **proposer 注入的先验块**上
 * （失败机制地图 / 同伴记忆 / 行为 rubric / SIM 尝试史 / Direction 延续 / 失败轨迹摘录）：
 *   - 「有先验」臂：与生产 prose 路径完全相同的目标上下文（`buildProposerPriors`）。
 *   - 「无先验」臂：`ablateProposerPriors` 去掉选定的先验块，其余全部冻住
 *     （信号、目标 skill、原文、常驻教训块、taskIds、模型、任务电池、judge）。
 * 每臂各生成一份候选并各测一次 `measureSkillDeltaRepeated(k)`；配对差
 * `diff = deltaOn − deltaOff`，正 diff 表示先验块在帮忙。判定复用 handoff 口径
 * （n≥2 且配对均值差过 `max(20, 2×噪声)`；覆盖不完整上限 inconclusive；`null` = 未测得）。
 *
 * 另记**描述性**读数（不进判定）：两臂提案预筛通过数 —— 先验有内容时模型更可能产出
 * 通过结构预筛的非空改写；无先验臂常常产出空/原样（prefilter-rejected）。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  loadAlwaysOnLessonsBlock,
  produceProseProposal,
  PROSE_GENERATE_PROMPT_VERSION,
  LESSONS_FILE,
  type CrsiSignal,
  type ProseTargetContext,
} from './crsi-producer'
import { filterIgnoredSignals, readSignals } from './crsi-inbox'
import {
  classifyHandoff,
  computeDamage,
  pairedStats,
  resolveHandoffTarget,
  selectEligibleSignals,
  type HandoffVerdict,
  type Headroom,
} from './crsi-handoff'
import {
  buildImprovementReport,
  computeMinEffect,
  normalizeProblemKey,
  type ImprovementReport,
} from './improvement-track'
import { prefilterProposal } from './proposal-guard'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import {
  loadPerformanceTasks,
  measureSkillDeltaRepeated,
  performanceBatteryDigest,
  JUDGE_VERSION,
  type PerformanceTask,
  type SkillDeltaSample,
  type TaskEvidence,
} from './task-performance'
import {
  ablateProposerPriors,
  buildProposerPriors,
  describeProposerPriors,
  PROPOSER_PRIOR_BLOCKS,
  type ProposerPriorBlock,
} from './crsi-proposer-priors'
import type { Llm } from '../providers/llm'
import type { ModelTier } from '../shared/types'

export type ProposerAblationVerdict = HandoffVerdict

export type ProposerAblationReason =
  | 'identical-prompt'
  | 'no-eligible-signals'
  | 'no-headroom'
  | 'budget-exhausted'
  | 'all-pairs-unmeasurable'

export type ProposerAblationArmStatus =
  'measured' | 'proposal-null' | 'prefilter-rejected' | 'measure-null' | 'null-model'

export interface ProposerAblationArmReading {
  status: ProposerAblationArmStatus
  /** 是否产出并通过结构预筛；null = 没有产出候选。 */
  prefilterPassed: boolean | null
  prefilterReasons?: string[]
  delta: number | null
  tokens: number | null
  damage: number | null
  nullModel: 'passed' | 'failed' | 'untested'
  proposalTokens: number | null
  newContentChars: number | null
}

export interface ProposerAblationPairReading {
  signalKey: string
  measurable: boolean
  /** 不可测原因（identical-prompt / on-prefilter-rejected / off-proposal-null …）。 */
  reason?: string
  priorChars: Record<ProposerPriorBlock, number>
  on: ProposerAblationArmReading
  off: ProposerAblationArmReading
  deltaOn: number | null
  deltaOff: number | null
  /** 有先验 − 无先验；正数 = 先验在帮忙。 */
  diff: number | null
  tokensOn: number | null
  tokensOff: number | null
  nullModel: 'passed' | 'failed' | 'untested'
  damageOn: number | null
  damageOff: number | null
  damageDiff: number | null
}

export interface ProposerAblationRecord {
  id: string
  timestamp: string
  skillName: string
  targetFile: string
  ablatedBlocks: ProposerPriorBlock[]
  requested: number
  eligible: number
  measured: number
  k: number
  model?: string
  budget?: number
  budgetExhausted: boolean
  headroom: Headroom
  reason?: ProposerAblationReason
  pairs: ProposerAblationPairReading[]
  aggregate: {
    meanDiff: number | null
    noise: number | null
    noiseUnestimated: boolean
    minEffect: number | null
    verdict: ProposerAblationVerdict
    tokensOn: number | null
    tokensOff: number | null
    tokenAccounting: 'full' | 'partial' | 'none'
    damageOn: number | null
    damageOff: number | null
    damageDiff: number | null
    /** 实际跑了两臂的配对数（不含 identical-prompt 短路）。 */
    attempted: number
    /** 描述性读数（不进判定）：两臂各自产出并通过结构预筛的次数。 */
    prefilterPassOn: number
    prefilterPassOff: number
  }
}

function emptyArm(): ProposerAblationArmReading {
  return {
    status: 'proposal-null',
    prefilterPassed: null,
    delta: null,
    tokens: null,
    damage: null,
    nullModel: 'untested',
    proposalTokens: null,
    newContentChars: null,
  }
}

function signalKeyOf(signal: CrsiSignal): string {
  return `${signal.category}::${signal.title}`
}

/** 两臂 token 只有两个数组都在时才算数；缺席 = null（绝不补 0）。 */
function tokensOf(sample: SkillDeltaSample): number | null {
  if (!sample.baselineTokens || !sample.postTokens) return null
  return (
    sample.baselineTokens.reduce((a, b) => a + b, 0) + sample.postTokens.reduce((a, b) => a + b, 0)
  )
}

export interface PreparedProposerAblation {
  root: string
  skillName: string
  targetFile: string
  originalContent: string
  /** 两臂共享的常驻教训块（与生产 prose 路径同一渲染）。 */
  lessonsBlock: string
  eligible: CrsiSignal[]
  requested: number
  tasks: PerformanceTask[]
  ablateBlocks: ProposerPriorBlock[]
}

export type PrepareProposerAblationResult =
  { ok: true; prepared: PreparedProposerAblation } | { ok: false; error: string }

/** 准备一次消融：目标 skill、常驻教训块、资格信号、gate 题。 */
export function prepareProposerAblation(input: {
  root: string
  skillName: string
  requested: number
  blocks?: readonly ProposerPriorBlock[]
  deps?: {
    readSignals?: typeof readSignals
    resolveTarget?: typeof resolveHandoffTarget
  }
}): PrepareProposerAblationResult {
  const resolve = input.deps?.resolveTarget ?? resolveHandoffTarget
  const readSig = input.deps?.readSignals ?? readSignals

  const target = resolve(input.root, input.skillName)
  if (!target.ok) return { ok: false, error: target.error }

  try {
    readFileSync(join(input.root, LESSONS_FILE), 'utf-8')
  } catch {
    return { ok: false, error: `读不了 ${LESSONS_FILE}：${input.root} 不是 mipham-code 仓库？` }
  }
  const lessonsBlock = loadAlwaysOnLessonsBlock(join(input.root, LESSONS_FILE))

  const all = loadPerformanceTasks()
  const tasks = all.filter((t) => t.skill === input.skillName)
  if (tasks.length === 0) {
    const measurable = [...new Set(all.map((t) => t.skill).filter((s): s is string => !!s))]
    return {
      ok: false,
      error: `skill "${input.skillName}" 没有绑定的 gate 题（可测：${measurable.join(', ')}）`,
    }
  }

  const eligible = selectEligibleSignals(filterIgnoredSignals(readSig()), '', '', input.requested, {
    skillName: input.skillName,
    taskSkills: new Map(all.map((t) => [t.id, t.skill])),
  })

  return {
    ok: true,
    prepared: {
      root: input.root,
      skillName: input.skillName,
      targetFile: target.filePath,
      originalContent: target.content,
      lessonsBlock,
      eligible,
      requested: input.requested,
      tasks,
      ablateBlocks: [...(input.blocks ?? PROPOSER_PRIOR_BLOCKS)],
    },
  }
}

export interface ProposerAblationRunOptions {
  k: number
  budget?: number
  model?: string
  modelTier?: ModelTier
  now: string
  deps?: {
    produce?: typeof produceProseProposal
    measure?: typeof measureSkillDeltaRepeated
    priorsFor?: (signal: CrsiSignal) => ProseTargetContext
  }
}

async function runArm(input: {
  side: 'on' | 'off'
  signal: CrsiSignal
  prepared: PreparedProposerAblation
  target: ProseTargetContext
  llm: Llm
  opts: ProposerAblationRunOptions
  produce: typeof produceProseProposal
  measure: typeof measureSkillDeltaRepeated
}): Promise<{ reading: ProposerAblationArmReading; sample: SkillDeltaSample | null }> {
  const { signal, prepared, target, llm, opts, produce, measure } = input
  const proposal = await produce(
    signal,
    llm,
    [prepared.targetFile],
    (p) => readFileSync(join(prepared.root, p), 'utf-8'),
    prepared.lessonsBlock,
    () => target,
  )
  if (!proposal) {
    return { reading: emptyArm(), sample: null }
  }

  const prefilter = prefilterProposal({
    id: `prior-ablation:${input.side}:${signalKeyOf(signal)}`,
    filePath: proposal.filePath,
    kind: 'skill',
    newContent: proposal.newContent,
    originalContent: proposal.originalContent,
    ...(proposal.scaffoldChange ? { scaffoldDeclaration: proposal.scaffoldChange } : {}),
  })
  const proposalTokens = proposal.proposalTokens ?? null
  if (!prefilter.pass) {
    return {
      reading: {
        status: 'prefilter-rejected',
        prefilterPassed: false,
        prefilterReasons: prefilter.reasons.slice(0, 3).map((r) => r.slice(0, 200)),
        delta: null,
        tokens: null,
        damage: null,
        nullModel: 'untested',
        proposalTokens,
        newContentChars: proposal.newContent.length,
      },
      sample: null,
    }
  }

  const sample = await measure(
    llm,
    {
      filePath: proposal.filePath,
      originalContent: proposal.originalContent,
      newContent: proposal.newContent,
    },
    { k: opts.k },
  )
  if (!sample) {
    return {
      reading: {
        status: 'measure-null',
        prefilterPassed: true,
        delta: null,
        tokens: null,
        damage: null,
        nullModel: 'untested',
        proposalTokens,
        newContentChars: proposal.newContent.length,
      },
      sample: null,
    }
  }

  const report: ImprovementReport = buildImprovementReport(sample, [proposal.filePath], undefined, {
    problemKey: normalizeProblemKey(`prior-ablation: ${signal.category}: ${signal.title}`),
    rationale: 'proposer prior ablation arm',
    ...(opts.model ? { model: opts.model } : {}),
    batteryDigest: performanceBatteryDigest(),
    judge: JUDGE_VERSION,
    promptVersion: PROSE_GENERATE_PROMPT_VERSION,
  })
  const nullModelGate = report.nullModelGate ?? 'untested'
  const status: ProposerAblationArmStatus = nullModelGate === 'failed' ? 'null-model' : 'measured'
  return {
    reading: {
      status,
      prefilterPassed: true,
      delta: report.deltaMean,
      tokens: tokensOf(sample),
      damage: computeDamage(sample.taskEvidence),
      nullModel: nullModelGate,
      proposalTokens,
      newContentChars: proposal.newContent.length,
    },
    sample,
  }
}

/**
 * 跑一次 proposer 先验 A/B 消融。两臂只差被消融的先验块；模型、目标 skill、
 * 常驻教训块、taskIds 与任务电池全部冻住。证据只进台账，永不拦合并。
 */
export async function runProposerAblation(
  prepared: PreparedProposerAblation,
  llm: Llm,
  opts: ProposerAblationRunOptions,
): Promise<ProposerAblationRecord> {
  const base: ProposerAblationRecord = {
    id: randomUUID(),
    timestamp: opts.now,
    skillName: prepared.skillName,
    targetFile: prepared.targetFile,
    ablatedBlocks: [...prepared.ablateBlocks],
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
      tokensOn: null,
      tokensOff: null,
      tokenAccounting: 'none',
      damageOn: null,
      damageOff: null,
      damageDiff: null,
      attempted: 0,
      prefilterPassOn: 0,
      prefilterPassOff: 0,
    },
  }

  if (prepared.eligible.length === 0) return { ...base, reason: 'no-eligible-signals' }

  const produce = opts.deps?.produce ?? produceProseProposal
  const measure = opts.deps?.measure ?? measureSkillDeltaRepeated
  const priorsFor =
    opts.deps?.priorsFor ??
    ((signal: CrsiSignal) =>
      buildProposerPriors({
        root: prepared.root,
        filePath: prepared.targetFile,
        originalContent: prepared.originalContent,
        signal,
        targetKey: normalizeProblemKey(`${signal.category}: ${signal.title}`),
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.modelTier ? { modelTier: opts.modelTier } : {}),
      }))

  const pairs: ProposerAblationPairReading[] = []
  const diffs: number[] = []
  const countedEvidence: TaskEvidence[] = []
  let spent = 0
  let budgetExhausted = false
  let attempted = 0
  let prefilterPassOn = 0
  let prefilterPassOff = 0

  for (const signal of prepared.eligible) {
    if (opts.budget !== undefined && spent >= opts.budget) {
      budgetExhausted = true
      break
    }

    const priors = priorsFor(signal)
    const priorChars = describeProposerPriors(priors)
    const offTarget = ablateProposerPriors(priors, prepared.ablateBlocks)
    const reading: ProposerAblationPairReading = {
      signalKey: signalKeyOf(signal),
      measurable: false,
      priorChars,
      on: emptyArm(),
      off: emptyArm(),
      deltaOn: null,
      deltaOff: null,
      diff: null,
      tokensOn: null,
      tokensOff: null,
      nullModel: 'untested',
      damageOn: null,
      damageOff: null,
      damageDiff: null,
    }

    const ablatedChars = prepared.ablateBlocks.reduce((sum, b) => sum + priorChars[b], 0)
    if (ablatedChars === 0) {
      reading.reason = 'identical-prompt'
      pairs.push(reading)
      continue
    }

    attempted += 1
    const onRes = await runArm({
      side: 'on',
      signal,
      prepared,
      target: priors,
      llm,
      opts,
      produce,
      measure,
    })
    const offRes = await runArm({
      side: 'off',
      signal,
      prepared,
      target: offTarget,
      llm,
      opts,
      produce,
      measure,
    })
    reading.on = onRes.reading
    reading.off = offRes.reading
    reading.deltaOn = onRes.reading.delta
    reading.deltaOff = offRes.reading.delta
    reading.tokensOn = onRes.reading.tokens
    reading.tokensOff = offRes.reading.tokens
    reading.damageOn = onRes.reading.damage
    reading.damageOff = offRes.reading.damage
    if (onRes.reading.prefilterPassed === true) prefilterPassOn += 1
    if (offRes.reading.prefilterPassed === true) prefilterPassOff += 1

    if (onRes.reading.status !== 'measured' || offRes.reading.status !== 'measured') {
      reading.reason =
        onRes.reading.status !== 'measured'
          ? `on-${onRes.reading.status}`
          : `off-${offRes.reading.status}`
      pairs.push(reading)
      continue
    }

    reading.measurable = true
    reading.diff = (onRes.reading.delta ?? 0) - (offRes.reading.delta ?? 0)
    reading.nullModel =
      onRes.reading.nullModel === 'passed' && offRes.reading.nullModel === 'passed'
        ? 'passed'
        : 'untested'
    reading.damageDiff =
      onRes.reading.damage !== null && offRes.reading.damage !== null
        ? onRes.reading.damage - offRes.reading.damage
        : null
    pairs.push(reading)
    diffs.push(reading.diff)
    if (onRes.sample?.taskEvidence) countedEvidence.push(...onRes.sample.taskEvidence)
    if (offRes.sample?.taskEvidence) countedEvidence.push(...offRes.sample.taskEvidence)
    spent += (onRes.reading.tokens ?? 0) + (offRes.reading.tokens ?? 0)
  }

  const headroomEvidence = countedEvidence.filter((e) => e.baseSeen > 0)
  let headroom: Headroom = 'unknown'
  if (headroomEvidence.length > 0) {
    headroom = headroomEvidence.some((e) => e.basePass < e.baseSeen) ? 'ok' : 'none'
  }

  const stats = pairedStats(diffs)
  const countable = pairs.filter((p) => p.measurable)
  const tokenPairs = countable.map((p) => [p.tokensOn, p.tokensOff] as const)
  const allTokens = tokenPairs.length > 0 && tokenPairs.every(([a, b]) => a !== null && b !== null)
  const anyTokens = tokenPairs.some(([a, b]) => a !== null || b !== null)
  const tokenAccounting: ProposerAblationRecord['aggregate']['tokenAccounting'] = allTokens
    ? 'full'
    : anyTokens
      ? 'partial'
      : 'none'
  const tokenSum = (side: 'tokensOn' | 'tokensOff'): number | null =>
    allTokens ? countable.reduce((acc, p) => acc + (p[side] ?? 0), 0) : null

  const damageSum = (side: 'damageOn' | 'damageOff'): number | null =>
    countable.length > 0 && countable.every((p) => p[side] !== null)
      ? countable.reduce((acc, p) => acc + (p[side] ?? 0), 0)
      : null
  const damageOn = damageSum('damageOn')
  const damageOff = damageSum('damageOff')
  const damageDiff = damageOn !== null && damageOff !== null ? damageOn - damageOff : null

  const coverageComplete = countable.length === prepared.eligible.length && !budgetExhausted
  const verdict = classifyHandoff({
    meanDiff: stats.mean,
    noise: stats.noise,
    n: stats.n,
    headroom,
    coverageComplete,
  })
  const allIdentical = pairs.length > 0 && pairs.every((p) => p.reason === 'identical-prompt')
  const reason: ProposerAblationReason | undefined =
    headroom === 'none'
      ? 'no-headroom'
      : stats.n === 0
        ? budgetExhausted
          ? 'budget-exhausted'
          : allIdentical
            ? 'identical-prompt'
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
      tokensOn: tokenSum('tokensOn'),
      tokensOff: tokenSum('tokensOff'),
      tokenAccounting,
      damageOn,
      damageOff,
      damageDiff,
      attempted,
      prefilterPassOn,
      prefilterPassOff,
    },
  }
}

// ── 台账 ──

/** 台账路径：`~/.mipham/crsi/prior-ablations.jsonl`。 */
export function proposerAblationPath(): string {
  return miphamHome('crsi', 'prior-ablations.jsonl')
}

export function appendProposerAblationRecord(
  record: ProposerAblationRecord,
  path = proposerAblationPath(),
): boolean {
  mkdirSync(dirname(path), { recursive: true })
  return appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
}

export function readProposerAblations(path = proposerAblationPath()): ProposerAblationRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: ProposerAblationRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as ProposerAblationRecord)
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

// ── 渲染 ──

function signed(n: number | null): string {
  if (n === null) return '未测得'
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
}

function blocksLabel(blocks: readonly ProposerPriorBlock[]): string {
  return blocks.length === 0 ? '（无）' : blocks.join(', ')
}

export function renderProposerAblationReport(record: ProposerAblationRecord): string {
  const lines: string[] = [
    `## 🧪 proposer 先验 A/B 消融（skill: ${record.skillName}, k=${record.k}）`,
    `消融块（无先验臂屏蔽）: ${blocksLabel(record.ablatedBlocks)} — 两臂共享常驻教训块与任务电池，唯一变量 = 上述先验块的有/无`,
    `配对: requested ${record.requested} · eligible ${record.eligible} · attempted ${record.aggregate.attempted} · measured ${record.measured}${record.budgetExhausted ? ' · 预算用尽' : ''}`,
  ]
  if (record.k < 3) {
    lines.push(`⚠ k=${record.k} < 3：统计功效不足（结论多为 inconclusive，属诚实读数）`)
  }

  record.pairs.forEach((p, i) => {
    const chars = PROPOSER_PRIOR_BLOCKS.filter((b) => record.ablatedBlocks.includes(b))
      .map((b) => `${b}=${p.priorChars[b]}`)
      .join(' ')
    if (p.reason === 'identical-prompt') {
      lines.push(`  #${i + 1} [${p.signalKey}] 跳过（identical-prompt：消融块全为空）`)
      return
    }
    if (!p.measurable) {
      lines.push(
        `  #${i + 1} [${p.signalKey}] 不可测（${p.reason ?? 'unknown'} · 预筛 on=${statusMark(p.on)} off=${statusMark(p.off)}）`,
      )
      return
    }
    lines.push(
      `  #${i + 1} [${p.signalKey}] on ${signed(p.deltaOn)} | off ${signed(p.deltaOff)} | diff ${signed(p.diff)} · tokens ${p.tokensOn ?? '未测得'}/${p.tokensOff ?? '未测得'} · 先验字符 ${chars}`,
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

  if (a.attempted > 0) {
    lines.push(
      `提案预筛通过（描述性 · 不进判定）: on ${a.prefilterPassOn}/${a.attempted} · off ${a.prefilterPassOff}/${a.attempted}`,
    )
  }

  lines.push(
    `token 记账: ${a.tokenAccounting}${a.tokenAccounting === 'full' ? '' : '（不完整 ⇒ budget 只是近似止损）'}`,
  )

  if (a.damageOn !== null && a.damageOff !== null && a.damageDiff !== null) {
    const rel =
      a.damageDiff > 0
        ? `无先验臂多弄坏 ${a.damageDiff}`
        : a.damageDiff < 0
          ? `有先验臂多弄坏 ${-a.damageDiff}`
          : '两臂相同'
    lines.push(
      `伤害差（非点火证据）: on 丢失 ${a.damageOn} 题 · off 丢失 ${a.damageOff} 题（${rel}）`,
    )
  } else {
    lines.push('伤害差（非点火证据）: 未测得')
  }

  lines.push(
    '',
    '说明: diff = 有先验 − 无先验（正 = 先验块在帮忙，负 = 是负担）；verdict 口径同 handoff（n≥2 且配对均值差过 max(20, 2×噪声)，覆盖不完整上限 inconclusive）；预筛通过数是描述性读数、不进判定；本读数只记台账、不拦合并、不进任何闸门。',
  )
  return lines.join('\n')
}

function statusMark(arm: ProposerAblationArmReading): string {
  switch (arm.status) {
    case 'measured':
      return '✓'
    case 'prefilter-rejected':
      return '预筛拒'
    case 'proposal-null':
      return '无产出'
    case 'measure-null':
      return '测量null'
    case 'null-model':
      return '空模型闸'
  }
}

/** 预览：只读准备结果，不调 LLM、不写台账。 */
export function renderProposerAblationPreview(
  prepared: PreparedProposerAblation,
  k: number,
): string {
  const tasks = prepared.tasks.length
  const estimated = prepared.eligible.length * 2 * (2 * k * tasks + 1)
  const eligible = prepared.eligible.map(signalKeyOf).join(', ') || '（无）'
  return [
    `## 🔎 proposer 先验 A/B 消融预览（dry-run，skill: ${prepared.skillName}）`,
    `消融块（无先验臂屏蔽）: ${blocksLabel(prepared.ablateBlocks)}`,
    `eligible 信号（${prepared.eligible.length}/${prepared.requested}）: ${eligible}`,
    `gate 题数: ${tasks} · k=${k} · 估算 ≈ ${estimated} 次 LLM 调用`,
    '',
    '说明: dry-run 未调用 LLM，未写台账；两臂共享常驻教训块与任务电池，唯一变量 = 先验块的有/无。',
  ].join('\n')
}
