/**
 * 层级演化空间诊断（arXiv:2612.45391 §3.3 / 设计原则 2 的只读落点）——
 * measure-only，永不进任何 verdict / 闸门 / 试用期，不写任何台账。
 *
 * 论文主张：把生产策略的修订限制在行为指令这一层，解不了低层机制问题；演化空间
 * 应当分层 —— 行为指令（instruction）→ 可复用工具与代码库（tool）→ 流程/编排重写
 * （workflow），同一次修订可以跨多层。Mipham 的对应读法：把每条改进记录按改动路径
 * 做确定性归类：
 *   - instruction：技能散文 / 常驻教训 / prompt / memory（沿用跨组件归因的路径判据：
 *     skill、prompt、memory 三类组件，以及其余 .md/.txt 指令文件）；
 *   - workflow：编排 / 规则 / 配置 / 守护进程等运行时结构路径（workflows、agents、
 *     commands、hooks、rules、policies、daemon、engine、schedul…/orchestrat… 目录或
 *     文件），以及 origin=rule（受管理规则 = 运行时强制）；其余非指令非代码路径
 *     （配置等运行时结构）也归这一层；
 *   - tool：可复用工具与代码库路径（.ts/.tsx/.js/.jsx/.mjs/.cjs/.py/.sh/.rb/.go/.rs），
 *     且不在 workflow 目录下；
 *   - unknown：无路径且 origin 不足以判层（未测得，不补默认值）。
 * 读数：各层 attempts / improved / regressed / inconclusive / 均值 Δ、跨多层修订数、
 * instruction-only 占比；当全部可判层修订都停在 instruction 层时给出只读提示（演化
 * 空间单一）。只读计数，不改判定、不进闸门。
 */
import type {
  CrsiDecision,
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from './improvement-track'

export type EvolutionLevel = 'instruction' | 'tool' | 'workflow'

export const EVOLUTION_LEVELS: readonly EvolutionLevel[] = ['instruction', 'tool', 'workflow']

export interface EvolutionLevelStats {
  attempts: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
}

export interface EvolutionSpaceReport {
  measured: boolean
  totalRecords: number
  knownRecords: number
  unknownRecords: number
  /** 决定台账里的结构层尝试数（structural / rule，未跑任务电池，计 inconclusive）。 */
  decisionAttempts: number
  byLevel: Record<EvolutionLevel, EvolutionLevelStats>
  /** 同一次修订跨 ≥2 层的记录数。 */
  multiLevelAttempts: number
  /** 只落在 instruction 层的记录数。 */
  instructionOnlyAttempts: number
  /** instruction-only 占可判层记录的比例；不可定义 = null。 */
  instructionOnlyShare: number | null
  levelsCovered: number
  /** 可判层记录 >0 且 tool / workflow 均 0 尝试（演化空间单一）。 */
  instructionOnly: boolean
  reason?: string
}

const INSTRUCTION_EXT_RE = /\.(?:md|mdx|txt|mdc)$/i
const CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|sh|rb|go|rs)$/i
const WORKFLOW_PATH_RE =
  /(?:^|\/)(?:workflows?|agents?|commands?|hooks?|rules?|policies|policy|daemon|engines?|orchestrat[\w-]*|schedul[\w-]*)(?:\/|\.|$)/i

function isInstructionPath(path: string): boolean {
  return (
    /\.(?:SKILL|mipham-skill)\.md$/i.test(path) ||
    /(?:^|\/)skills\//i.test(path) ||
    /(?:^|\/)crsi-lessons\.md$/i.test(path) ||
    /(?:^|\/)(?:CLAUDE|MIPHAM|AGENTS)(?:\.[\w-]+)?\.md$/i.test(path) ||
    /(?:^|\/)rubrics\.jsonl$/i.test(path) ||
    /(?:^|\/)memory\//i.test(path)
  )
}

/** 单路径确定性分层；无法判定默认落 workflow（其余 harness 路径 = 运行时结构）。 */
export function classifyEvolutionLevelPath(path: string): EvolutionLevel {
  const p = path.trim().replace(/\\/g, '/')
  // workflow 目录优先于 instruction：`apps/cli/skills/workflows/*.js` 是编排脚本，
  // 不是行为指令散文（两者都在 `skills/` 下，只看 skills/ 会把结构层误归 instruction）。
  if (WORKFLOW_PATH_RE.test(p)) return 'workflow'
  if (isInstructionPath(p)) return 'instruction'
  if (CODE_EXT_RE.test(p)) return 'tool'
  if (INSTRUCTION_EXT_RE.test(p)) return 'instruction'
  return 'workflow'
}

function levelsForOrigin(origin?: CrsiProposalOrigin): EvolutionLevel[] {
  switch (origin) {
    case 'lessons':
    case 'pending':
    case 'crossover':
    case 'prose':
      return ['instruction']
    case 'rule':
    case 'structural':
      return ['workflow']
    default:
      return []
  }
}

/**
 * 把一次修订映射到层级集合（规范顺序去重）。路径优先（changeSet，其次 filePath）；
 * 无可用路径时退回 origin；两者都不足以判定 ⇒ 空数组（unknown，未测得）。
 */
export function classifyEvolutionLevels(input: {
  changeSet?: string[]
  filePath?: string
  origin?: CrsiProposalOrigin
}): EvolutionLevel[] {
  const paths = [...(input.changeSet ?? []), ...(input.filePath ? [input.filePath] : [])]
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
  const set = new Set<EvolutionLevel>()
  if (paths.length > 0) {
    for (const p of paths) set.add(classifyEvolutionLevelPath(p))
  } else {
    for (const level of levelsForOrigin(input.origin)) set.add(level)
  }
  return EVOLUTION_LEVELS.filter((l) => set.has(l))
}

function emptyLevelStats(): EvolutionLevelStats {
  return { attempts: 0, improved: 0, regressed: 0, inconclusive: 0, meanDelta: null }
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function countVerdict(stats: EvolutionLevelStats, verdict: ImprovementVerdict): void {
  stats.attempts++
  if (verdict === 'improved') stats.improved++
  else if (verdict === 'regressed') stats.regressed++
  else stats.inconclusive++
}

const DECISION_ATTEMPT_ORIGINS: ReadonlySet<CrsiProposalOrigin> = new Set(['structural', 'rule'])

export function computeEvolutionSpace(
  records: ImprovementRecord[],
  decisions: readonly CrsiDecision[] = [],
): EvolutionSpaceReport {
  const rows = dedupeLatestById(records)
  const byLevel: Record<EvolutionLevel, EvolutionLevelStats> = {
    instruction: emptyLevelStats(),
    tool: emptyLevelStats(),
    workflow: emptyLevelStats(),
  }
  const deltaSums: Record<EvolutionLevel, { sum: number; n: number }> = {
    instruction: { sum: 0, n: 0 },
    tool: { sum: 0, n: 0 },
    workflow: { sum: 0, n: 0 },
  }
  let knownRecords = 0
  let unknownRecords = 0
  let decisionAttempts = 0
  let multiLevelAttempts = 0
  let instructionOnlyAttempts = 0

  for (const r of rows) {
    const levels = classifyEvolutionLevels({
      ...(r.changeSet ? { changeSet: r.changeSet } : {}),
      ...(r.origin ? { origin: r.origin } : {}),
    })
    if (levels.length === 0) {
      unknownRecords++
      continue
    }
    knownRecords++
    if (levels.length > 1) multiLevelAttempts++
    if (levels.length === 1 && levels[0] === 'instruction') instructionOnlyAttempts++
    for (const level of levels) {
      countVerdict(byLevel[level], r.verdict)
      if (Number.isFinite(r.deltaMean)) {
        deltaSums[level].sum += r.deltaMean
        deltaSums[level].n++
      }
    }
  }

  // 决定台账里的结构层尝试（structural / rule）：这些路径没有任务电池测量，
  // 如实计 inconclusive、不进均值 Δ；只读计数，让演化空间看得到结构层确实被走过。
  for (const d of dedupeLatestById([...decisions])) {
    if (!d.origin || !DECISION_ATTEMPT_ORIGINS.has(d.origin)) continue
    const levels =
      d.origin === 'rule'
        ? levelsForOrigin(d.origin)
        : classifyEvolutionLevels({
            ...(d.filePath ? { filePath: d.filePath } : {}),
            origin: d.origin,
          })
    if (levels.length === 0) continue
    decisionAttempts++
    for (const level of levels) countVerdict(byLevel[level], 'inconclusive')
  }

  for (const level of EVOLUTION_LEVELS) {
    const d = deltaSums[level]
    byLevel[level].meanDelta = d.n > 0 ? d.sum / d.n : null
  }

  const knownAttempts = knownRecords + decisionAttempts
  const levelsCovered = EVOLUTION_LEVELS.filter((l) => byLevel[l].attempts > 0).length
  const instructionOnly =
    knownAttempts > 0 && byLevel.tool.attempts === 0 && byLevel.workflow.attempts === 0
  const measured = knownAttempts > 0
  return {
    measured,
    totalRecords: rows.length,
    knownRecords,
    unknownRecords,
    decisionAttempts,
    byLevel,
    multiLevelAttempts,
    instructionOnlyAttempts,
    instructionOnlyShare: knownAttempts > 0 ? instructionOnlyAttempts / knownAttempts : null,
    levelsCovered,
    instructionOnly,
    ...(measured
      ? {}
      : {
          reason:
            rows.length === 0
              ? '改进台账为空（未测得 ≠ 0）'
              : '记录均缺路径与可判来源（未测得 ≠ 0）',
        }),
  }
}

function pct(x: number | null): string {
  return x === null ? '未测得' : `${(x * 100).toFixed(1)}%`
}

function levelLine(level: EvolutionLevel, s: EvolutionLevelStats): string {
  const mean =
    s.meanDelta === null ? '未测得' : `${s.meanDelta >= 0 ? '+' : ''}${s.meanDelta.toFixed(1)}`
  return `${level} ${s.attempts} 次（improved ${s.improved} · regressed ${s.regressed} · inconclusive ${s.inconclusive} · 均值 Δ ${mean}）`
}

export function renderEvolutionSpaceReport(report: EvolutionSpaceReport): string {
  const lines: string[] = ['### 层级演化空间（arXiv:2612.45391，只读 · 未判定 · 不进闸门）']
  lines.push(
    '说明: 按改动路径把每次 CRSI 修订归到粒度层 —— instruction（行为指令/散文/教训/记忆）/ tool（可复用工具与代码库）/ workflow（编排/规则/配置/工作流）；一次修订可跨多层。只读计数，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无可判层记录'}`)
    return lines.join('\n')
  }
  lines.push(
    `- 可判层记录 ${report.knownRecords} / ${report.totalRecords} 条（unknown ${report.unknownRecords} 条）`,
  )
  for (const level of EVOLUTION_LEVELS) {
    lines.push(`- ${levelLine(level, report.byLevel[level])}`)
  }
  lines.push(
    `- 多层级联合修订: ${report.multiLevelAttempts} 条 · 覆盖层级: ${report.levelsCovered}/3 · instruction-only 占比: ${pct(report.instructionOnlyShare)}`,
  )
  if (report.decisionAttempts > 0) {
    lines.push(
      `- 含决定台账结构尝试 ${report.decisionAttempts} 条（structural/rule，未跑任务电池 ⇒ 计 inconclusive、不进均值 Δ）`,
    )
  }
  if (report.instructionOnly) {
    lines.push(
      '- ⚠️ 全部可判层修订都停在 instruction 层（tool 0 · workflow 0）—— 设计原则 2 建议把演化空间扩到工具/代码库与流程层（只读提示）。',
    )
  }
  lines.push(
    '只读提示：这是词汇/路径层启发式分层，不是语义判定；缺席一律未测得、不补 0；不进任何 verdict / 闸门 / 试用期。',
  )
  return lines.join('\n')
}
