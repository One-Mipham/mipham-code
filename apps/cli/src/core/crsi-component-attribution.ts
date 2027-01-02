/**
 * 跨组件归因（cross-component attribution）只读诊断 —— 永不进任何 verdict / 闸门 /
 * 试用期。
 *
 * 论文《When, Where, and How Experience Becomes Structure》(arXiv 2611) §3 把可编辑
 * 的 agent 状态按「保留内容如何影响执行」分为四类：
 *   - Prompt  = 直接进入上下文的指令/示例（我们的常驻教训块 crsi-lessons.md、指令文件）
 *   - Memory  = 可寻址、按条件召回的记录（rubrics.jsonl、memory 目录）
 *   - Skill   = 被选中并调用的过程（apps/cli/skills/** 的 SKILL.md）
 *   - Harness = 运行时结构 / 接口 / 编排 / 治理（源码、受管理规则、配置等）
 * §3.1：评估一次更新必须识别**哪个组件变了**；§7.4：一次任务表现提高可能来自
 * Skill 内容、选择、执行器或组合，必须分开看。本模块只把改进记录与决定台账按
 * 文件路径（changeSet / filePath）+ origin 做确定性归类，报告各组件
 * improved / regressed / inconclusive 与均值 Δ，并给两类混杂提示：
 *   1. 同一次编辑跨 ≥2 组件（changeSet 覆盖多个组件）——效果不可归因到单一组件；
 *   2. 同一 skill 的测量记录跨 ≥2 组件 —— 该 skill 的累计读数不可归因到单一组件。
 * 缺路径且 origin 不足以判定 ⇒ unknown（未测得，不补 0）；只读、不进任何闸门。
 */
import type {
  CrsiDecision,
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'

export type ComponentKind = 'prompt' | 'memory' | 'skill' | 'harness'
export type ComponentBucket = ComponentKind | 'mixed' | 'unknown'

export const COMPONENT_KINDS: readonly ComponentKind[] = ['prompt', 'memory', 'skill', 'harness']
const BUCKETS: readonly ComponentBucket[] = [
  'prompt',
  'memory',
  'skill',
  'harness',
  'mixed',
  'unknown',
]

export interface ComponentOutcomeStats {
  attempts: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
}

export interface ComponentAttributionRow {
  id: string
  skillName: string
  timestamp: string
  bucket: ComponentBucket
  components: ComponentKind[]
  origin?: CrsiProposalOrigin
  verdict: ImprovementVerdict
  deltaMean: number
}

export interface CrossComponentSkill {
  skillName: string
  components: ComponentKind[]
  recordIds: string[]
}

export interface CouplingSide {
  attempts: number
  improved: number
  regressed: number
  inconclusive: number
  improvedRate: number | null
  regressedRate: number | null
  meanDelta: number | null
}

/** RSD（arXiv 2612.31822）耦合对比：同次编辑跨 ≥2 组件（mixed）vs 单组件。 */
export interface ComponentCouplingContrast {
  single: CouplingSide
  mixed: CouplingSide
  /** mixed − single 的均值 Δ 差（两侧都有记录才有值）。 */
  meanDeltaGap: number | null
  /** mixed − single 的 improved 率差（百分点）。 */
  improvedRateGapPp: number | null
  /** mixed − single 的 regressed 率差（百分点）。 */
  regressedRateGapPp: number | null
  /** mixed 的回归率严格高于单组件（观察性读数，不是因果结论）。 */
  mixedRegressExcess: boolean | null
  reason?: string
}

export interface ComponentAttributionReport {
  rows: ComponentAttributionRow[]
  byBucket: Record<ComponentBucket, ComponentOutcomeStats>
  /** mixed vs 单组件耦合对比（只读观察性；两侧不足记未测得）。 */
  coupling: ComponentCouplingContrast
  /** 决定台账（含闸门拒绝 / 人类拒绝 / 未测量）按组件计数；未提供决定台账 = null。 */
  decisionCounts: Record<ComponentBucket, number> | null
  /** 同一次编辑跨 ≥2 组件的记录（效果不可归因到单一组件）。 */
  multiComponentEdits: ComponentAttributionRow[]
  /** 测量记录横跨 ≥2 组件的 skill（累计读数不可归因到单一组件）。 */
  crossComponentSkills: CrossComponentSkill[]
  /** 至少有一条记录能映射到已知组件。 */
  measured: boolean
  reason?: string
}

function isSkillPath(path: string): boolean {
  return /\.(?:SKILL|mipham-skill)\.md$/.test(path) || /(?:^|\/)skills\//.test(path)
}

function isPromptPath(path: string): boolean {
  return (
    /(?:^|\/)crsi-lessons\.md$/.test(path) ||
    /(?:^|\/)(?:CLAUDE|MIPHAM|AGENTS)(?:\.[\w-]+)?\.md$/.test(path)
  )
}

function isMemoryPath(path: string): boolean {
  return /(?:^|\/)rubrics\.jsonl$/.test(path) || /(?:^|\/)memory\//.test(path)
}

/**
 * 单路径确定性分类：Skill / Prompt / Memory 按文件名与目录识别；其余仓库内路径
 * （源码、受管理规则、配置等）⇒ Harness（运行时结构 / 接口 / 编排 / 治理）。
 */
export function classifyComponentPath(path: string): ComponentKind {
  if (isSkillPath(path)) return 'skill'
  if (isPromptPath(path)) return 'prompt'
  if (isMemoryPath(path)) return 'memory'
  return 'harness'
}

function componentsForOrigin(origin?: CrsiProposalOrigin): ComponentKind[] {
  switch (origin) {
    case 'lessons':
    case 'pending':
    case 'crossover':
      return ['prompt']
    case 'rule':
    case 'structural':
      return ['harness']
    case 'prose':
      return ['skill']
    default:
      return []
  }
}

/**
 * 把一次编辑映射到四组件（按规范顺序去重）。路径优先（changeSet，其次 filePath）；
 * 没有可用路径时退回 origin；两者都不足以判定 ⇒ 空数组（unknown，未测得）。
 */
export function classifyComponents(input: {
  changeSet?: string[]
  filePath?: string
  origin?: CrsiProposalOrigin
}): ComponentKind[] {
  const paths = [...(input.changeSet ?? []), ...(input.filePath ? [input.filePath] : [])]
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  const set = new Set<ComponentKind>()
  if (paths.length > 0) {
    for (const p of paths) set.add(classifyComponentPath(p))
  } else {
    for (const c of componentsForOrigin(input.origin)) set.add(c)
  }
  return COMPONENT_KINDS.filter((k) => set.has(k))
}

export function classifyComponentBucket(components: ComponentKind[]): ComponentBucket {
  if (components.length === 0) return 'unknown'
  if (components.length === 1) return components[0]!
  return 'mixed'
}

function emptyStats(): ComponentOutcomeStats {
  return { attempts: 0, improved: 0, regressed: 0, inconclusive: 0, meanDelta: null }
}

function emptyBuckets<T>(make: () => T): Record<ComponentBucket, T> {
  return {
    prompt: make(),
    memory: make(),
    skill: make(),
    harness: make(),
    mixed: make(),
    unknown: make(),
  }
}

function sideFromBuckets(buckets: ComponentOutcomeStats[]): CouplingSide {
  const attempts = buckets.reduce((sum, b) => sum + b.attempts, 0)
  const improved = buckets.reduce((sum, b) => sum + b.improved, 0)
  const regressed = buckets.reduce((sum, b) => sum + b.regressed, 0)
  const inconclusive = buckets.reduce((sum, b) => sum + b.inconclusive, 0)
  let deltaSum = 0
  let deltaCount = 0
  for (const b of buckets) {
    if (b.meanDelta !== null && b.attempts > 0) {
      deltaSum += b.meanDelta * b.attempts
      deltaCount += b.attempts
    }
  }
  return {
    attempts,
    improved,
    regressed,
    inconclusive,
    improvedRate: attempts > 0 ? improved / attempts : null,
    regressedRate: attempts > 0 ? regressed / attempts : null,
    meanDelta: deltaCount > 0 ? deltaSum / deltaCount : null,
  }
}

/**
 * RSD 耦合对比：把 4 个单组件桶合计为「单组件」，与 mixed（≥2 组件）桶对比。
 * 只读、观察性 —— 不是受控单机制运行，也不是路径分解；任一侧无记录即记未测得。
 */
export function computeCouplingContrast(
  byBucket: Record<ComponentBucket, ComponentOutcomeStats>,
): ComponentCouplingContrast {
  const single = sideFromBuckets([
    byBucket.prompt,
    byBucket.memory,
    byBucket.skill,
    byBucket.harness,
  ])
  const mixed = sideFromBuckets([byBucket.mixed])
  if (single.attempts === 0 || mixed.attempts === 0) {
    return {
      single,
      mixed,
      meanDeltaGap: null,
      improvedRateGapPp: null,
      regressedRateGapPp: null,
      mixedRegressExcess: null,
      reason: '单组件或 mixed 任一侧无测量记录（耦合对比未测得 —— 不补 0）',
    }
  }
  const meanDeltaGap =
    single.meanDelta !== null && mixed.meanDelta !== null
      ? mixed.meanDelta - single.meanDelta
      : null
  const improvedRateGapPp =
    single.improvedRate !== null && mixed.improvedRate !== null
      ? (mixed.improvedRate - single.improvedRate) * 100
      : null
  const regressedRateGapPp =
    single.regressedRate !== null && mixed.regressedRate !== null
      ? (mixed.regressedRate - single.regressedRate) * 100
      : null
  return {
    single,
    mixed,
    meanDeltaGap,
    improvedRateGapPp,
    regressedRateGapPp,
    mixedRegressExcess:
      single.regressedRate !== null &&
      mixed.regressedRate !== null &&
      mixed.regressedRate > single.regressedRate,
  }
}

export function classifyComponentAttribution(input: {
  records: ImprovementRecord[]
  decisions?: CrsiDecision[]
}): ComponentAttributionReport {
  const rows: ComponentAttributionRow[] = input.records
    .map((r) => {
      const components = classifyComponents({ changeSet: r.changeSet, origin: r.origin })
      return {
        id: r.id,
        skillName: r.skillName,
        timestamp: r.timestamp,
        bucket: classifyComponentBucket(components),
        components,
        ...(r.origin ? { origin: r.origin } : {}),
        verdict: r.verdict,
        deltaMean: r.deltaMean,
      }
    })
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id))

  const byBucket = emptyBuckets(emptyStats)
  const deltaSums = emptyBuckets(() => 0)
  for (const row of rows) {
    const s = byBucket[row.bucket]
    s.attempts += 1
    s[row.verdict] += 1
    deltaSums[row.bucket] += row.deltaMean
  }
  for (const bucket of BUCKETS) {
    if (byBucket[bucket].attempts > 0) {
      byBucket[bucket].meanDelta = deltaSums[bucket] / byBucket[bucket].attempts
    }
  }

  const decisionCounts: Record<ComponentBucket, number> | null = input.decisions
    ? emptyBuckets(() => 0)
    : null
  if (input.decisions && decisionCounts) {
    for (const d of input.decisions) {
      const components = classifyComponents({ filePath: d.filePath, origin: d.origin })
      decisionCounts[classifyComponentBucket(components)] += 1
    }
  }

  const multiComponentEdits = rows.filter((r) => r.components.length > 1)

  const bySkill = new Map<string, { components: Set<ComponentKind>; recordIds: string[] }>()
  for (const row of rows) {
    if (row.components.length === 0) continue
    const entry = bySkill.get(row.skillName) ?? { components: new Set(), recordIds: [] }
    for (const c of row.components) entry.components.add(c)
    entry.recordIds.push(row.id)
    bySkill.set(row.skillName, entry)
  }
  const crossComponentSkills: CrossComponentSkill[] = [...bySkill.entries()]
    .filter(([, entry]) => entry.components.size > 1)
    .map(([skillName, entry]) => ({
      skillName,
      components: COMPONENT_KINDS.filter((k) => entry.components.has(k)),
      recordIds: entry.recordIds,
    }))
    .sort((a, b) => a.skillName.localeCompare(b.skillName))

  const coupling = computeCouplingContrast(byBucket)
  const measured = rows.some((r) => r.components.length > 0)
  if (rows.length === 0) {
    return {
      rows,
      byBucket,
      coupling,
      decisionCounts,
      multiComponentEdits,
      crossComponentSkills,
      measured: false,
      reason: '暂无改进记录（跨组件归因未测得 —— 缺席 ≠ 0）',
    }
  }
  if (!measured) {
    return {
      rows,
      byBucket,
      coupling,
      decisionCounts,
      multiComponentEdits,
      crossComponentSkills,
      measured: false,
      reason: '改进记录缺少可分类路径与 origin（跨组件归因未测得 —— 不补 0）',
    }
  }
  return {
    rows,
    byBucket,
    coupling,
    decisionCounts,
    multiComponentEdits,
    crossComponentSkills,
    measured: true,
  }
}

function fmt(value: number | null, digits = 2): string {
  return value === null ? '未测得' : value.toFixed(digits)
}

const COMPONENT_LABEL: Record<ComponentKind, string> = {
  prompt: 'Prompt（直接入上下文的指令/示例）',
  memory: 'Memory（可寻址、按条件召回的经验记录）',
  skill: 'Skill（被选中并调用的过程）',
  harness: 'Harness（运行时结构/接口/治理）',
}

function bucketLine(bucket: ComponentBucket, s: ComponentOutcomeStats): string {
  const label = bucket === 'mixed' || bucket === 'unknown' ? bucket : COMPONENT_LABEL[bucket]
  return (
    `- ${label}: 尝试 ${s.attempts}（improved ${s.improved} / regressed ${s.regressed} / ` +
    `inconclusive ${s.inconclusive}）· gate 均 Δ=${fmt(s.meanDelta)}`
  )
}

export function renderComponentAttributionReport(report: ComponentAttributionReport): string {
  const lines = [
    '### 跨组件归因（Prompt / Memory / Skill / Harness，只读 · 未判定 · 不进任何闸门）',
  ]
  if (report.rows.length === 0 || !report.measured) {
    lines.push(`- ${report.reason ?? '未测得'}`)
  }
  if (report.rows.length > 0) {
    lines.push(
      `- 测量记录 ${report.rows.length} 条：prompt ${report.byBucket.prompt.attempts} · memory ${report.byBucket.memory.attempts} · ` +
        `skill ${report.byBucket.skill.attempts} · harness ${report.byBucket.harness.attempts} · ` +
        `mixed ${report.byBucket.mixed.attempts} · unknown ${report.byBucket.unknown.attempts}`,
    )
    for (const bucket of BUCKETS) {
      lines.push(bucketLine(bucket, report.byBucket[bucket]))
    }
  }
  const cpl = report.coupling
  const sideText = (s: CouplingSide): string =>
    `n=${s.attempts}（improved ${s.improved} / regressed ${s.regressed} / inconclusive ${s.inconclusive}）· ` +
    `improved 率 ${fmt(s.improvedRate === null ? null : s.improvedRate * 100, 1)}% · ` +
    `regressed 率 ${fmt(s.regressedRate === null ? null : s.regressedRate * 100, 1)}% · ` +
    `均 Δ=${fmt(s.meanDelta)}`
  lines.push(
    `- 耦合对比（RSD，只读 · 观察性）: 单组件 ${sideText(cpl.single)} ｜ mixed（≥2 组件） ${sideText(cpl.mixed)}`,
  )
  if (cpl.reason) {
    lines.push(`- 耦合差: 未测得（${cpl.reason}）`)
  } else {
    const pp = (v: number | null): string =>
      v === null ? '未测得' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}pp`
    const delta = (v: number | null): string =>
      v === null ? '未测得' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`
    lines.push(
      `- 耦合差（mixed − 单组件）: 均 Δ 差=${delta(cpl.meanDeltaGap)} · improved 率差=${pp(cpl.improvedRateGapPp)} · ` +
        `regressed 率差=${pp(cpl.regressedRateGapPp)}${cpl.mixedRegressExcess ? ' ⚠️ mixed 回归率更高' : ''}（观察性，不是受控单机制运行或路径分解）`,
    )
  }
  if (report.decisionCounts) {
    const c = report.decisionCounts
    const total = BUCKETS.reduce((sum, b) => sum + c[b], 0)
    lines.push(
      `- 决定记录（含未测量/拒绝）${total} 条：prompt ${c.prompt} · memory ${c.memory} · skill ${c.skill} · ` +
        `harness ${c.harness} · mixed ${c.mixed} · unknown ${c.unknown}`,
    )
  }
  if (report.multiComponentEdits.length > 0) {
    const list = report.multiComponentEdits
      .slice(0, 5)
      .map((r) => `${r.id}[${r.components.join('+')}]`)
      .join('、')
    const more =
      report.multiComponentEdits.length > 5 ? ` …等 ${report.multiComponentEdits.length} 条` : ''
    lines.push(
      `⚠️ 同次编辑跨 ≥2 组件 ${report.multiComponentEdits.length} 条（效果不可归因到单一组件）：${list}${more}`,
    )
  }
  if (report.crossComponentSkills.length > 0) {
    const list = report.crossComponentSkills
      .slice(0, 5)
      .map((s) => `${s.skillName}[${s.components.join('+')}]`)
      .join('、')
    const more =
      report.crossComponentSkills.length > 5 ? ` …等 ${report.crossComponentSkills.length} 个` : ''
    lines.push(
      `⚠️ 同一 skill 的测量跨 ≥2 组件 ${report.crossComponentSkills.length} 个（累计读数不可归因到单一组件）：${list}${more}`,
    )
  }
  lines.push(
    '只读：不改判定、不进任何闸门；路径映射为确定性规则（其余仓库内路径 ⇒ Harness）；缺路径且 origin 不足以判定 ⇒ unknown（未测得，不补 0）。',
  )
  return lines.join('\n')
}
