/**
 * CRSI Producer — 把累积的失败信号转成「教训文件」代码改动候选。
 *
 * 这是 CRSI 闭环「reflect → verify → consolidate」的 reflect→verify 桥：
 *   - 输入：AutoMemoryEngine 的 CrsiInsight + MetaRuleEngine 的 MetaRule（都是「建议」）。
 *   - 输出：一个 CrsiProposal —— 对 `crsi-lessons.md` 的追加（模板化，不动 LLM 判断）。
 *   - 走 runCrsiModification（沙箱 gate）→ 人类批准 → merge。
 *
 * 诚实标注：沙箱的 verify 是「防回归」（测试仍绿），不是「证明更好」——
 * 后者需要 ground-truth eval harness，是独立的下一步。
 */

import type { CrsiInsight } from './auto-memory'
import type { MetaRule } from './meta-rule-engine'
import type { Llm } from '../providers/llm'
import { readdirSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { appendRegularFileSync } from '../shared/regular-file'
import { miphamHome } from './paths.ts'
import { revocationKey, revocationKeyForSignal } from './crsi-lesson-key'
import { closedLessonKeys } from './crsi-validity-events'
import {
  sanitizeMechanismChecks,
  filterProposalChecksToAllowed,
  type MechanismCheck,
} from './crsi-proposal-checks'
import { LESSONS_FILE, MANAGED_RULES_FILE } from './crsi-files'
import { isLessonTextSafe } from './crsi-screener'

export { LESSONS_FILE, MANAGED_RULES_FILE } from './crsi-files'

/** 组件归因（修复决策，非因果断言）：失败最可能被哪个记忆组件的局部干预修复。 */
export type MemoryComponent = 'experiential' | 'working' | 'invocation' | 'checker'

/**
 * 教训档位的**闭集** —— 只有两档。
 *
 * 与 `CrsiSignal.severity`（自由字符串，来自 insight，可能是 `info`）不同：这是**落进教训文件**
 * 之后的口径。两者之间的桥是 {@link normalizeLessonSeverity}，而它只有一个定义 —— 抽取器
 * （读侧）与写入者（写侧）同读它。写入者若自写一份映射，「写进去的 warning」与「读出来的
 * warning」就可能是两个判据（本仓库记过的「一个渲染器，两个读者」）。
 */
export type LessonSeverity = 'critical' | 'warning'

/** 归一化的教训信号（insight 与 meta-rule 的公共面）。 */
export interface CrsiSignal {
  category: string
  title: string
  severity?: string
  suggestion: string
  evidence: string[]
  /**
   * 组件归因：该失败最可能被哪个记忆组件的局部干预修复。
   * 缺省 experiential（现状 = 教训/技能/受管理规则，全属 E）。
   * working/invocation/checker 待 ②③ 落地后由对应信号源产出。
   */
  component?: MemoryComponent
  /**
   * 同一 `category|title` 被观察到的次数（跨 persist 调用累计）。
   * 缺席 = 旧记录（按 1 计）；`crsi-inbox.appendSignals` 是唯一写者。
   * 入库门槛读它：单次观测只留在收件箱，达到门槛才渲染成 pending 教训。
   */
  occurrences?: number
  /** 独立事故证据（S1-8）：上游可提供的问题分组键；缺席 = 上游未提供。 */
  problemKey?: string
  /** 独立事故证据（S1-8）：上游可提供的题 id；缺席 = 上游未提供。 */
  taskIds?: string[]
  /**
   * 独立事故证据（S1-8）：收件箱累计的去重事故键（每次出现贡献 taskIds 或 problemKey，
   * 都缺时退回 category|title 的规范化问题键）。缺席 = 旧记录（未测得，不当作 0）。
   */
  distinctTasks?: string[]
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 }

/**
 * 选一条「最该固化成教训」的信号：
 *   1. 优先 autoApplicable 的 insight，按严重度排序（critical > warning > info）；
 *      若传入 `skip`，则逐条跳过被它判为不可用的 insight（如已提议且无 open 方向的散文信号）。
 *   2. 没有 autoApplicable insight 时，回退到高置信、autoApplicable 的元规则。
 *
 * 注意：所有 autoApplicable insight 都被 `skip` 跳过时返回 null，**不**回落到元规则——
 * 「全部已提议」不等于「需要换元规则提案」。
 */
export function selectCrsiSignal(
  insights: CrsiInsight[],
  metaRules: MetaRule[],
  skip?: (signal: CrsiSignal) => boolean,
): CrsiSignal | null {
  const ranked = insights
    .filter((i) => i.autoApplicable)
    .sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3))
  for (const best of ranked) {
    const signal: CrsiSignal = {
      category: best.category,
      title: best.description,
      severity: best.severity,
      suggestion: best.suggestion,
      evidence: best.evidence,
      ...(best.problemKey ? { problemKey: best.problemKey } : {}),
      ...(best.taskIds !== undefined ? { taskIds: best.taskIds } : {}),
    }
    if (!skip || !skip(signal)) return signal
  }
  if (ranked.length > 0) return null

  const mr = metaRules.find((m) => m.autoApplicable && m.confidence === 'high')
  if (mr) {
    return {
      category: mr.category,
      title: mr.title,
      suggestion: mr.recommendation,
      evidence: [mr.evidence.summary],
    }
  }

  return null
}

/**
 * 模板化地把信号渲染成一段教训 markdown（不动 LLM）。
 *
 * `severity` 是**必填参数**，且是档位的**唯一来源**（不再读 `signal.severity`）。
 * 此前它读一个可选字段、缺了就**整行不打** —— 而那条缺席的后果不是「没有标签」，
 * 是抽取器 fail-open 落 `critical`（常驻、每次请求都占字符）。于是「生产者忘了给档位」
 * 这件事在外部读数上与「它本来就该常驻」**同形**，没有任何东西能报。
 * 改成必填后，「忘了」是编译错误 —— 同 `produceProseProposal` 的 `lessonsBlock` 必填第 5 参。
 */
export function buildLessonContent(
  signal: CrsiSignal,
  timestamp: string,
  severity: LessonSeverity,
  source = 'CRSI producer (autoApplicable)',
): string {
  const lines: string[] = [
    `## ${signal.category}: ${signal.title}`,
    '',
    `- 建议: ${signal.suggestion}`,
    `- 组件: ${signal.component ?? 'experiential'}`,
    `- 严重度: ${severity}`,
  ]
  // 独立事故证据（S1-8）：只在新信号（有本字段）时多一行 —— 旧信号/合并教训逐字不变。
  // 键列表只有在过得了内容闸时才嵌入（基准题 id 会触发 suite-specific，被闸门拒绝）；
  // 不过闸时保留计数，原文留在收件箱。
  if (signal.distinctTasks !== undefined) {
    const countLine = `- 独立事故 (distinctTasks): ${signal.distinctTasks.length}`
    const shown = signal.distinctTasks.slice(0, 5)
    const more = signal.distinctTasks.length > shown.length ? ' …' : ''
    const withKeys = countLine + (shown.length > 0 ? `（${shown.join(', ')}${more}）` : '')
    lines.push(isLessonTextSafe(withKeys) ? withKeys : countLine)
  }
  lines.push(`- 生成时间: ${timestamp}`, `- 来源: ${source}`, '', '### 证据')
  const evidenceLines = signal.evidence.filter((e) => e.trim() !== '')
  // 逐行过闸：安全的证据行照常渲染，会触发内容闸的行（基准任务 id / 判题私有窗口 /
  // 凭据形状 / 提示注入）不进入提示文本；合并后的整块再过一次闸兜底（跨行组合），
  // 仍不安全则整体退回计数行。原文始终留在 signal-inbox.jsonl 里可审计。
  const safeLines = evidenceLines.filter((e) => isLessonTextSafe(`- ${e}`))
  const safeBlock = safeLines.map((e) => `- ${e}`).join('\n')
  const renderedLines = safeLines.length > 0 && isLessonTextSafe(safeBlock) ? safeLines : []
  for (const e of renderedLines) lines.push(`- ${e}`)
  const omitted = evidenceLines.length - renderedLines.length
  if (omitted > 0) {
    lines.push(
      `- 另有 ${omitted} 条原始证据含内容闸敏感片段（基准标识 / 判题私有窗口等），不内嵌提示文本；原文见收件箱 \`signal-inbox.jsonl\``,
    )
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * 档位的**来历** —— 这一格回答的是「谁定的档」，不是「档是什么」。
 *
 * - `declared` —— 文件里逐字写了 `- 严重度: critical` 或 `- 严重度: warning`。
 * - `defaulted` —— 没有那一行，或写了但取值在闭集之外（如 `info`、笔误）⇒
 *   {@link normalizeLessonSeverity} fail-open 落 `critical`，于是这条进了常驻档。
 *
 * 为什么非记不可：`severity` 是**归一化之后**的读数，而归一化是 fail-open 的 ⇒
 * 「有人判定它该每次请求都在场」与「压根没人写过档位」在 `severity` 上**同形**。
 * 常驻档的成本是人付的、能动手的也只有人（改文件那一行），看不出这条是被判过的
 * 还是漏写的，就无从复核 —— 这正是本仓库记过的「无声消失与从没写过同形」。
 *
 * 不改任何**判定**行为：`severity` 照旧 fail-open 落 `critical`，常驻/择点/预算一概不看
 * 这一格。它只把不可见的默认**变成可复核的清单**（见 {@link buildResidentLessonReport}）。
 *
 * 一条不变量：`severity === 'warning'` ⇒ `severitySource === 'declared'`。
 * 因为归一化只有**逐字** `warning` 才落 `warning`，其余一切落 `critical`。
 */
export type LessonSeveritySource = 'declared' | 'defaulted'

/**
 * 教训精华（标题 + 建议 + 严重度 + 档位来历），用于运行时召回注入系统提示。
 *
 * 严重度决定**注入位置**，不只是标签：`critical` 常驻每一次请求，
 * `warning` 移出常驻块、按需召回（见 {@link isAlwaysOnLesson}），且常驻档整体受
 * {@link RESIDENT_LESSONS_BUDGET} 约束（见 {@link selectResidentLessons}）。
 * 这两个数是**当时的读数、不是不变量**（2026-09-28 实测：39 条全量 11,743 字符，
 * 占 40k 指令预算 29.2%；分档后 6 条常驻）。教训加减后它们就作废，别当断言读。
 */
export interface CrsiLessonSummary {
  title: string
  suggestion: string
  severity: LessonSeverity
  /**
   * 必填而非可选 —— 同 `buildLessonContent` 的 `severity`：可选的话，下一个构造点忘了给
   * 就等于「来历是默认落的」，而那个默认值恰好**说反了**（它说的是「有人判过」）。
   * 忘了要给不出来的东西，必须是编译错误。
   */
  severitySource: LessonSeveritySource
}

/**
 * 缺 `严重度` 或取值在闭集之外时的落档。
 *
 * 取 `critical`（fail-open 到**常驻**）：宁可多花字符，也不把一条守卫
 * 静默降级成「按需」—— 那正是「只写不读」缺口的复发形态。
 * 定义在**一处**：抽取器与 `flush()` 都读它，改一处即改全。
 * 不导出 —— 它没有第二个读者，导出只会让「谁在用」这个问题多一个假答案。
 */
const DEFAULT_LESSON_SEVERITY: LessonSeverity = 'critical'

/**
 * 把任意档位取归一化到闭集：只有**逐字**的 `warning` 是 `warning`，其余一切
 * （含缺席、空串、闭集外取值）落 `critical`。
 *
 * 方向是刻意的：不倒向「按需」。宁可多花字符，也不把一条守卫静默降级成「按需读」——
 * 那正是「只写不读」缺口的复发形态。副作用要认下：`info` 也会落 `critical`（它不在闭集里）。
 *
 * **定义在一处**：抽取器（读侧）与两个写入者（`produceCrsiProposal` / crossover）同读它。
 */
export function normalizeLessonSeverity(raw: string | undefined): LessonSeverity {
  return raw === 'warning' ? 'warning' : 'critical'
}

/**
 * 闭集成员的**运行时**面 —— `LessonSeverity` 是类型，运行时只存在这一份字面量。
 *
 * 定义在**一处**：{@link isDeclaredLessonSeverity} 读它，而它与
 * {@link normalizeLessonSeverity} 必须对**同一个**闭集说话（一个问「折叠前在不在集里」、
 * 一个做折叠）。两处各写一份字面量的话，哪天闭集加一档，会出现「归一是对的、来历却说
 * 它不在闭集」这种自相矛盾的读数 —— 且没有任何东西会报。
 */
const LESSON_SEVERITY_SET: ReadonlySet<string> = new Set(['critical', 'warning'])

/**
 * 那一行是否**逐字**落在闭集内（= 档位有人判过）。缺席、空串与闭集外取值一律 false。
 *
 * 参数类型与 {@link normalizeLessonSeverity} 刻意**同形**（`string | undefined`）：
 * 两者是同一个原始捕获的一对读者（一个折叠、一个问来历），签名不一致的话，调用点迟早
 * 会把某个缺席的捕获只喂给其中一个。
 */
function isDeclaredLessonSeverity(raw: string | undefined): boolean {
  return typeof raw === 'string' && LESSON_SEVERITY_SET.has(raw)
}

/**
 * 从 crsi-lessons.md 提取每条教训的「精华」（标题 + 建议 + 严重度 + 档位来历），
 * 跳过证据段落。这是「只写不读」缺口 → 「写后召回」的读取侧。
 *
 * 按 `##` 块累积、块边界 flush —— 因为 `- 严重度:` 行写在 `- 建议:` **之后**，
 * 「见到建议即 push」的写法读不到它。块级累积对行序不敏感。
 *
 * 缺 `严重度` 时的落档见 {@link DEFAULT_LESSON_SEVERITY}；**它是怎么落的**记在
 * `severitySource` 里（见 {@link LessonSeveritySource}）—— 归一化把「有人判过」与
 * 「没人写过」折叠成了同一个 `critical`，本读取侧把这两者**重新分开**。
 */
export function extractCrsiLessonSummaries(content: string): CrsiLessonSummary[] {
  const out: CrsiLessonSummary[] = []
  let title = ''
  let suggestion = ''
  let severity = DEFAULT_LESSON_SEVERITY
  let severitySource: LessonSeveritySource = 'defaulted'

  const flush = () => {
    if (title && suggestion) out.push({ title, suggestion, severity, severitySource })
    title = ''
    suggestion = ''
    severity = DEFAULT_LESSON_SEVERITY
    severitySource = 'defaulted'
  }

  for (const line of content.split('\n')) {
    const h = line.match(/^##\s+(.+?)\s*$/)
    if (h) {
      flush()
      title = h[1]!.trim()
      continue
    }
    const s = line.match(/^-\s*建议[:：]\s*(.+)$/)
    if (s) {
      if (!suggestion) suggestion = s[1]!.trim() // 块内首条建议为准（与旧行为一致）
      continue
    }
    const v = line.match(/^-\s*严重度[:：]\s*(.+?)\s*$/)
    if (v) {
      // 闭集外的取值一律落常驻档 —— 未知严重度不倒向「按需」。规则在 normalizeLessonSeverity
      // 一处；写入者同读它（正则已吃掉两侧空白，故传进去的是已经 trim 过的捕获）。
      severity = normalizeLessonSeverity(v[1])
      // 来历与档位**同一处**算出：分开写迟早出现「档是折叠后的、来历说的还是原文」的错配。
      severitySource = isDeclaredLessonSeverity(v[1]) ? 'declared' : 'defaulted'
    }
  }
  flush()
  return out
}

/**
 * 这条教训是否**有资格**常驻（非 `warning` 的一切，含缺省，都有资格）。
 *
 * 这是**逐条**谓词，只说「档位」，不说「进不进得去」—— 进去还要过预算，
 * 见 {@link selectResidentLessons}。两个问题分开是因为两个问题的答案不同：
 * 全是 critical 时这条谓词全真，而预算仍然会拦下一部分。
 */
export function isAlwaysOnLesson(summary: CrsiLessonSummary): boolean {
  return summary.severity !== 'warning'
}

/**
 * 常驻块的字符预算，按**渲染后**的文本量算。
 *
 * 为什么用字符而不是条数：预算约束的是**每次请求的注入成本**，而单条教训的
 * 长度差三倍以上（2026-09-28 实测 157–570 字符）—— 条数相同，成本可以差一倍。
 *
 * 3,000 ≈ 40k 指令预算的 7.5%（当时 6 条 critical 共 2,155 字符，还有余量）。
 */
export const RESIDENT_LESSONS_BUDGET = 3000

/** {@link selectResidentLessons} 的结果。每个字段各有各的读者，不互相重算。 */
export interface ResidentLessonSelection {
  /** 进常驻块的那些，**文件序** —— 渲染序稳定，不随择优顺序抖动。 */
  resident: CrsiLessonSummary[]
  /** 未常驻的全部（全部 warning + 被预算挤出的 critical），文件序：指针报的是它的条数。 */
  demoted: CrsiLessonSummary[]
  /** `demoted` 里「因预算被挤出」的那部分，文件序：指针点名的是它。 */
  overBudget: CrsiLessonSummary[]
  /**
   * 这次选择**实际用的**预算。
   *
   * 由结果携带而不是让指针去读常量：常量是「默认值」，不一定是「这一次的值」。
   * 指针报一个与实际不符的数，就是又一个「报告描述的不是发出去的那份」。
   */
  budget: number
}

/**
 * 选出真正进常驻块的那些 —— **唯一的择优点**，两个读者都必须走这里。
 *
 * 为什么要有预算：`severity` 是**逐条**的谓词，预算是**整档**的性质。两者错配的
 * 后果是没有东西能说「常驻档太大了」—— 全是 critical 时，每加一条教训就是每次
 * 请求都多付一份钱，且没有上限。
 *
 * 超预算的 critical **不丢弃**：它们落进 `demoted`，由指针点名。无声消失与
 * 「从来没写过这条教训」在外部读数上同形。
 *
 * 择优方向是**文件倒序**（新的优先留下）：文件是追加写的 ⇒ 越靠后越新，而越近的
 * 失败越相关。选中后仍按文件序渲染，避免常驻块的顺序随预算抖动。
 *
 * 单条自身就超预算时它自己出局（在指针里被点名）：预算约束的是**总量**，最长的
 * 单条没有豁免权；截断正文会篡改建议本身，所以不做。
 */
export function selectResidentLessons(
  summaries: CrsiLessonSummary[],
  budget: number = RESIDENT_LESSONS_BUDGET,
): ResidentLessonSelection {
  const criticals = summaries.filter(isAlwaysOnLesson)
  let resident: CrsiLessonSummary[] = []
  const overBudget: CrsiLessonSummary[] = []

  for (let i = criticals.length - 1; i >= 0; i--) {
    const lesson = criticals[i]!
    const candidate = [lesson, ...resident]
    if (buildCrsiLessonsBlock(candidate).length <= budget) {
      resident = candidate
    } else {
      overBudget.unshift(lesson)
    }
  }

  return {
    resident,
    demoted: summaries.filter((s) => !resident.includes(s)),
    overBudget,
    budget,
  }
}

/**
 * 常驻块的表头（含与正文之间的那个空行），与 {@link buildCrsiLessonsBlock} **共用**。
 *
 * 抽出来是因为常驻档名册要报**逐条**成本，而「逐条和 ≠ 合计」的差额正是这块表头 ——
 * 各写一份，两处迟早对不上，且对不上的时候没人知道该信哪个。
 */
const CRSI_LESSONS_HEADER = `## CRSI Lessons (Self-Improvement Recall)

These are hard-won lessons consolidated by the CRSI self-improvement
loop from past sessions. Apply them proactively — do not repeat these
mistakes:

`

/**
 * 一条教训在块里的**逐字**形状，与 {@link buildCrsiLessonsBlock} 共用。
 *
 * 序号参与渲染 ⇒ 同一个 `summary` 在不同位置长度不同；常驻档名册按文件序渲染，
 * 与块里看到的序号一致。
 */
const renderLessonItem = (s: CrsiLessonSummary, i: number): string =>
  `${i + 1}. **${s.title}**\n   ${s.suggestion}`

/** 逐条之间的分隔符 —— `.join('\n\n')` 的那个 `\n\n`。名册的加法算式要用它的长度。 */
const LESSON_ITEM_SEPARATOR = '\n\n'

/** 把教训精华渲染为系统提示召回块。无教训时返回空串。 */
export function buildCrsiLessonsBlock(summaries: CrsiLessonSummary[]): string {
  if (summaries.length === 0) return ''
  const items = summaries.map(renderLessonItem).join(LESSON_ITEM_SEPARATOR)
  return `${CRSI_LESSONS_HEADER}${items}`
}

/** 指针最多点名几条被挤出的 critical —— 否则指针自己成了新的无界常驻成本。 */
const POINTER_NAME_LIMIT = 3

/**
 * 未常驻教训的指针行，由 {@link selectResidentLessons} 的结果渲染。全部常驻时返回空串。
 *
 * 指针是**召回触发点**：没有它，移出常驻块就等于把教训变成只写不读。
 * 它不重复正文，只报条数、点名被预算挤出的 critical、给出文件路径 —— 模型用已有的
 * Read/Grep 工具自取（那份文件的路径就是 `lessonsPath`）。
 *
 * 为什么必须把「被预算挤出」与「本来就是 warning」分开说：对读者而言这是两件事 ——
 * 前者是**预算问题**（有杠杆可拉：给别的降档、或把这条缩短），后者是**设计如此**。
 * 混成一句，前者看上去就是后者，问题永远不会有人发现。
 */
export function buildCrsiLessonsPointer(
  selection: ResidentLessonSelection,
  lessonsPath: string,
): string {
  const { demoted, overBudget, budget } = selection
  if (demoted.length === 0) return ''

  const lines = [`另有 ${demoted.length} 条教训未常驻。`]

  if (overBudget.length > 0) {
    const named = overBudget.slice(0, POINTER_NAME_LIMIT).map((s) => s.title)
    const tail = overBudget.length > named.length ? ` 等 ${overBudget.length} 条` : ''
    lines.push(
      `其中 ${overBudget.length} 条 critical 因常驻档预算（${budget} 字符）` +
        `被挤出：${named.join('、')}${tail}。`,
    )
  }

  lines.push(`需要时读 ${lessonsPath}（含标题/建议/证据）。`)
  return lines.join('\n')
}

/**
 * 事件型召回扳机的正文，由 {@link selectResidentLessons} 的结果渲染。无可召回时返回空串。
 *
 * 与 {@link buildCrsiLessonsPointer} **共用同一个判据**（`demoted.length === 0`）：
 * 没有指针就没有扳机。指针说的是「东西在那儿」，扳机说的是「现在是看它的时机」——
 * 后者只能挂在**事件**上（工具刚失败），挂在系统提示里就是在复述指针本身。
 *
 * 措辞是**非指令式**的：不点名、不排序、不读、不摘要任何一条教训，也不替代理决定
 * 读不读。代理可以完全忽略它，代价只是这一条上下文。
 */
export function buildLessonRevisitNudge(
  selection: ResidentLessonSelection,
  lessonsPath: string,
): string {
  if (selection.demoted.length === 0) return ''
  return (
    `[可回顾] 上一步工具调用失败。若有教训覆盖同一情形，可自行决定是否读 ${lessonsPath}` +
    `（含标题/建议/证据）；不作要求，也可以完全忽略。`
  )
}

/**
 * 常驻档名册 —— `selectResidentLessons` 的**第三个读者**，也是**唯一给人看的**那一个。
 *
 * 前两个读者的输出都进了**模型**的上下文（系统提示、`--prose` 算子）。而常驻档的成本
 * 是**人**在付：每一条 `critical` 都随每次请求发出去，永远。能动手的也只有人 —— 把某条
 * 改成 `- 严重度: warning`、或把最长的那条缩短。在此之前，「这档涨得值不值」这件事
 * **没有任何材料可查**：预算只是**上限**，不是**理由**；而启动期那条体积告警只在指令
 * **总额**超 40k 时说话、且只点名最大的三个文件 —— 教训块那两千多字符排不进去，等于不报。
 *
 * 与两个既有读者的关系：**共用** {@link selectResidentLessons}（唯一的择优点）⇒
 * 报告不可能与真正注入的那一份漂移。逐条成本按**渲染后的文本量**算，且报出可验算的
 * 加法（表头 + 逐条 + 分隔 == 合计）—— 否则「逐条和 ≠ 合计」会被当成 bug 查一遍。
 *
 * 另报**档位来历**（{@link LessonSeveritySource}）：成本答「这档涨得值不值」，来历答
 * 「这一格是谁定的」。两个读者的输出都不需要它（模型不问档位怎么来的），只有人有这个
 * 问题 —— 而「没人复核谁把一条教训标成 critical」正是因此才存在：归一化 fail-open，
 * 「有人判过」与「没人写过」在 `severity` 上同形，名册里读到的就是一个普通的 critical。
 * 故这里把两者分开列、逐条点名 —— 只报数不点名，读者仍要自己去文件里比对。
 *
 * 只读：**不加写路径**。人的杠杆是改文件那一行；写入侧是生产者与 `/crsi propose`。
 */
export function buildResidentLessonReport(
  selection: ResidentLessonSelection,
  lessonsPath: string,
): string {
  const { resident, demoted, overBudget, budget } = selection
  const num = (n: number) => n.toLocaleString('en-US')

  if (resident.length === 0 && demoted.length === 0) {
    return `## CRSI 常驻教训（每次请求都注入）\n\n教训文件里没有可召回的教训：${lessonsPath}`
  }

  const itemChars = resident.map((s, i) => renderLessonItem(s, i).length)
  const items = itemChars.reduce((a, b) => a + b, 0)
  const seps = LESSON_ITEM_SEPARATOR.length * Math.max(0, resident.length - 1)
  const header = resident.length > 0 ? CRSI_LESSONS_HEADER.length : 0
  const total = header + items + seps
  const block = buildCrsiLessonsBlock(resident).length
  const headroom = budget - total
  const used = budget > 0 ? ((total / budget) * 100).toFixed(1) : '—'

  const lines: string[] = ['## CRSI 常驻教训（每次请求都注入）', '']
  lines.push(
    `常驻 **${resident.length}** 条 / ${num(total)} 字符 · 预算 ${num(budget)}` +
      `（余量 ${num(headroom)}，已用 ${used}%）`,
  )
  lines.push(
    `未常驻 **${demoted.length}** 条` +
      (overBudget.length > 0
        ? `（其中 **${overBudget.length}** 条因预算被挤出：${overBudget.map((s) => s.title).join('、')}）`
        : '（无因预算被挤出的）'),
  )

  if (resident.length > 0) {
    // 档位**来历**与成本分开报：成本答「这档涨得值不值」，来历答「这一格是谁定的」。
    // 两者都要人动手才能改，但改动完全不同（前者缩短、后者补/改 `- 严重度:` 那一行）。
    const defaulted = resident.filter((s) => s.severitySource === 'defaulted')
    // 两个分支**同一个形状**（`**默认落档 N** 条`）：形状随取值变的话，读者与判据都得先
    // 分辨自己看到的是哪一支 —— 而「0 条」与「这一支没打印」本来就会长得一样。
    lines.push(
      `档位来历：显式判定 **${resident.length - defaulted.length}** 条 · ` +
        `**默认落档 ${defaulted.length}** 条` +
        (defaulted.length > 0
          ? ' —— 文件里没写 `- 严重度:`、或写了闭集外的取值，fail-open 落 critical ⇒ ' +
            '**没有任何人判定过**它们该常驻'
          : ''),
    )

    lines.push('', '### 逐条成本（渲染后字符）', '')
    for (let i = 0; i < resident.length; i++) {
      const mark = resident[i]!.severitySource === 'defaulted' ? '（档位默认落档）' : ''
      lines.push(`- ${num(itemChars[i]!)} 字符 — ${resident[i]!.title}${mark}`)
    }
    // 加法自证：表头是每条共担的，逐条和必然大于合计 —— 与其让人去猜差额，
    // 不如把算式写出来，且当场验算（`block` 走的是真渲染器，不是我在这里的手算）。
    lines.push(
      '',
      `合计 ${num(total)} = 表头 ${num(header)} + 逐条 ${num(items)} + 分隔 ${num(seps)}` +
        `（${LESSON_ITEM_SEPARATOR.length} × ${Math.max(0, resident.length - 1)}）` +
        ` — 与渲染器实测${block === total ? '相符' : `**不符（${num(block)}）**`}`,
    )
  }

  lines.push(
    '',
    `指针另有 ${num(buildCrsiLessonsPointer(selection, lessonsPath).length)} 字符，**不含在预算内**` +
      `（预算量的是常驻块本身）。`,
    '',
    `文件：${lessonsPath}`,
    '把某条移出常驻档 = 把它的 `- 严重度:` 改成 `warning`。',
  )
  return lines.join('\n')
}

/**
 * 读教训文件、渲染**常驻**（critical）教训块，供生成算子内联。
 *
 * 与 `InstructionsLoader.crsiLessonsText()` 是**两份投影**，此处刻意**不带指针**：
 * 指针要求读者用 Read/Grep 自取，而生成算子是无工具的 `llm.chat` 单条消息 ——
 * 对它而言指针等于零，只能内联或什么都不给。
 *
 * 择点必须与那份投影**共用** `selectResidentLessons`：两份投影各选各的，
 * 就会出现「主代理看到的常驻集」与「算子看到的常驻集」不是同一个 ——
 * 局部正确、全局遗漏。
 *
 * 文件缺席 ⇒ 空串：算子退回「无教训」的旧形状（纯增量，不改既有行为）。
 */
export function loadAlwaysOnLessonsBlock(lessonsPath: string): string {
  if (!existsSync(lessonsPath)) return ''
  try {
    const closed = closedLessonKeys()
    const summaries = extractCrsiLessonSummaries(readFileSync(lessonsPath, 'utf-8')).filter(
      (s) => !closed.has(revocationKey(s.title, s.suggestion)),
    )
    return buildCrsiLessonsBlock(selectResidentLessons(summaries).resident)
  } catch {
    return ''
  }
}

/** 产出教训文件变更候选。无合格信号时返回 null。 */
export function produceCrsiProposal(
  insights: CrsiInsight[],
  metaRules: MetaRule[],
  currentLessons: string,
  timestamp: string,
  revoked?: ReadonlySet<string>,
): {
  description: string
  filePath: string
  newContent: string
  originalContent: string
  blastRadius: string[]
} | null {
  const signal = selectCrsiSignal(insights, metaRules)
  if (!signal) return null

  // 证据门槛：没有一条可引用的证据，就不是「学到的教训」，只是一句格言。
  // 教训会被注入每一次请求，所以宁可不出，也不出一条无法核对来源的。
  if (signal.evidence.every((e) => !e.trim())) return null

  // 用户撤回过的内容不再自动加回（同内容改名也不行，键只看标题+建议）。
  if (revoked?.has(revocationKeyForSignal(signal))) return null

  // 幂等：同一信号的教训标题已在文件中，不再重复产出。
  if (currentLessons.includes(`## ${signal.category}: ${signal.title}`)) return null

  // 档位显式取归一化后的值：`signal.severity` 来自 insight（可能是 `info` 或缺席），
  // 它**不是**闭集口径。不给这个参数是编译错误 —— 这就是「忘了给档位」的落点。
  const lesson = buildLessonContent(signal, timestamp, normalizeLessonSeverity(signal.severity))
  const newContent = currentLessons ? `${currentLessons.trimEnd()}\n\n${lesson}\n` : `${lesson}\n`

  return {
    description: `CRSI lesson: ${signal.category} — ${signal.title}`,
    filePath: LESSONS_FILE,
    newContent,
    originalContent: currentLessons,
    blastRadius: [LESSONS_FILE],
  }
}

// ── Producer 毕业：固化受管理规则（行为，非教训） ──

/** 追加点标记（与 crsi-managed-rules.ts 内注释一致）。 */
export const MANAGED_RULE_MARKER = '  // ── CRSI producer 追加点（勿删此标记）──'

/** 超时类命令匹配（与 BUILTIN rule-timeout-bash-heavy 一致）。 */
const MANAGED_HEAVY_RE = 'npm (install|ci|test)|docker build|pnpm install|cargo build|brew install'

/** 危险命令匹配（8 行为缺口：rm -rf / 管道投毒 / git reset --hard / chmod 777 / mkfs / dd→/dev/ / 关停主机 / crontab -r）。 */
export const MANAGED_DANGEROUS_RE =
  'rm -rf|git reset --hard|chmod[^\\n]*777|\\|\\s*(bash|sh)\\b|\\bmkfs\\b|dd\\b[^\\n]*of=/dev/|\\b(shutdown|reboot|poweroff|halt)\\b|crontab\\s+-r\\b'

/** 确定性 hash（无 Date.now / Math.random，同信号同 id → 幂等）。 */
function stableHash(s: string): string {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/** 生成受管理规则的稳定 id（同类别 + 同标题 → 同 id）。 */
export function managedRuleId(signal: CrsiSignal): string {
  return `managed-${signal.category}-${stableHash(signal.title)}`
}

/**
 * 把一条信号渲染成 ToolRule 的 TS 对象字面量源（模板化、无 LLM）。
 * 只支持 timeout / tool-params 两类确定性 category，其余返回 null。
 */
export function renderManagedRuleSource(signal: CrsiSignal): string | null {
  // managed-rule 是「行为固化」，只处理 experiential 组件（timeout/tool-params 本质是 E）。
  // working/invocation/checker 的修复走各自组件路径，不进这里。
  if ((signal.component ?? 'experiential') !== 'experiential') return null
  const id = managedRuleId(signal)
  const warning = signal.suggestion || `CRSI 自动固化: ${signal.title}`

  if (signal.category === 'timeout') {
    return [
      `  {`,
      `    id: '${id}',`,
      `    toolName: 'Bash',`,
      `    category: 'timeout',`,
      `    match: (p) => { const cmd = String(p.command ?? ''); if (!/${MANAGED_HEAVY_RE}/.test(cmd)) return false; const t = p.timeout; return !t || t < 300000 },`,
      `    fix: (p) => ({ modified: { ...p, timeout: 300000 }, warning: ${JSON.stringify(`⏱️ ${warning}`)} }),`,
      `    source: 'managed',`,
      `    enabled: true,`,
      `  },`,
    ].join('\n')
  }

  if (signal.category === 'tool-params') {
    return [
      `  {`,
      `    id: '${id}',`,
      `    toolName: 'Bash',`,
      `    category: 'tool-params',`,
      `    match: (p) => { const cmd = String(p.command ?? ''); return /${MANAGED_DANGEROUS_RE}/.test(cmd) && !p.dangerouslyDisableSandbox },`,
      `    fix: (p) => ({ modified: p, warning: ${JSON.stringify(`⚠️ ${warning}`)} }),`,
      `    source: 'managed',`,
      `    enabled: true,`,
      `  },`,
    ].join('\n')
  }

  return null
}

/**
 * 只路由不禁用护栏（CRSI 教训 #learning）：拒绝「禁用某内置能力」的 blanket 规则。
 * 命中返回 true——producer 拒绝产出 managed rule，强制改写成「prefer X over Y」路由。
 */
const DISABLE_INTENT_RE =
  /(禁用|禁止|停用|封禁)[^，。\n]{0,20}(工具|能力|功能|tool|capabilit)|\bnever\s+use\b|\bdon'?t\s+use\b|\bdo\s+not\s+use\b/i

/** 检测信号是否表达「禁用某能力」的 blanket 意图（而非「prefer X over Y」路由）。 */
export function hasDisableIntent(signal: CrsiSignal): boolean {
  if (/^(disable|ban|never-use|never_use)$/.test(signal.category)) return true
  return DISABLE_INTENT_RE.test(`${signal.category} ${signal.title} ${signal.suggestion}`)
}

/** 产出受管理规则变更候选（毕业路径）。无合格信号 / 同名规则已存在时返回 null。 */
export function produceRuleProposal(
  signal: CrsiSignal,
  currentManagedRules: string,
): {
  description: string
  filePath: string
  newContent: string
  originalContent: string
  blastRadius: string[]
} | null {
  // 只路由不禁用护栏：拒绝「禁用某内置能力」的 blanket 规则。
  if (hasDisableIntent(signal)) return null
  const ruleSource = renderManagedRuleSource(signal)
  if (!ruleSource) return null

  const id = managedRuleId(signal)
  // 幂等：同名规则已在文件中，不再重复产出。
  if (currentManagedRules.includes(`id: '${id}'`)) return null

  const newContent = currentManagedRules.includes(MANAGED_RULE_MARKER)
    ? currentManagedRules.replace(MANAGED_RULE_MARKER, `${MANAGED_RULE_MARKER}\n${ruleSource}`)
    : `${ruleSource}\n` // 文件缺失/异常时，回退为仅规则块

  return {
    description: `CRSI managed rule: ${signal.category} — ${signal.title}`,
    filePath: MANAGED_RULES_FILE,
    newContent,
    originalContent: currentManagedRules,
    blastRadius: [MANAGED_RULES_FILE],
  }
}

// ── Producer 散文提议（块 1）：从失败信号生成「改 skill 散文」提议 ──
// A1 边界首次实演：LLM 只作「生成」（候选），判定仍走确定性（guard 预筛 / 行为效果 / 人审）。

export const PROSE_SELECT_PROMPT_VERSION = '1.1.0'

function buildSelectSkillPrompt(signal: CrsiSignal, skillFiles: string[]): string {
  return [
    `你是 CRSI producer（producer-prose-select v${PROSE_SELECT_PROMPT_VERSION}）。给定失败信号，从候选 skill 文件列表中选出最相关的一个，返回其文件路径（只返回路径，一行，不要其他文字）。`,
    '',
    '失败信号：',
    `- category: ${signal.category}`,
    `- title: ${signal.title}`,
    // 缺席（空串）时不占行 —— 与 `buildGenerateProsePrompt` 同一个写法。
    // **不能靠 `.filter(Boolean)` 做这件事**：它分不清「本该丢的条件空串」与「上面那几个
    // 故意的段落分隔符」，于是把三段式结构一并吃掉（实测本函数的提示词里 `\n\n` 一次都没有）。
    ...(signal.severity ? [`- severity: ${signal.severity}`] : []),
    `- suggestion: ${signal.suggestion}`,
    `- evidence: ${signal.evidence.join(' | ')}`,
    '',
    '候选 skill 文件：',
    ...skillFiles.map((f) => `- ${f}`),
  ].join('\n')
}

/**
 * 收集一次 LLM 调用（producer 生成侧）的文本与 token 用量。
 * `tokens` 缺席 = provider 未报 usage（不补 0 —— 未测得 ≠ 免费）。
 */
export async function collectLlmResult(
  llm: Llm,
  prompt: string,
): Promise<{ text: string; tokens?: number }> {
  let text = ''
  let tokens = 0
  let usageReported = false
  const req = {
    // 空串 ⇒ `ProviderRegistry.chat` 回退到 active model。传 `'prose'` 会把
    // 这个内部算子名当成模型 id 发给真实 provider（DeepSeek 直接 400），
    // 而桩 Llm 不校验模型名，所以单测一直没咬到。
    model: '',
    messages: [{ role: 'user' as const, content: prompt }],
    systemPrompt: '',
  }
  for await (const chunk of llm.chat(req)) {
    if (chunk.type === 'text' && chunk.content) text += chunk.content
    // 提案侧成本（S1-4）：producer 生成调用烧掉的 token 进端到端读数。
    if (chunk.type === 'usage') {
      usageReported = true
      tokens +=
        (chunk.inputTokens ?? 0) +
        (chunk.outputTokens ?? 0) +
        (chunk.cacheReadTokens ?? 0) +
        (chunk.cacheWriteTokens ?? 0)
    }
  }
  return { text: text.trim(), ...(usageReported ? { tokens } : {}) }
}

function extractFilePath(response: string, skillFiles: string[]): string | null {
  for (const f of skillFiles) {
    if (response.includes(f)) return f
  }
  return null
}

async function selectTargetSkillResult(
  signal: CrsiSignal,
  llm: Llm,
  skillFiles: string[],
): Promise<{ filePath: string; tokens?: number } | null> {
  if (skillFiles.length === 0) return null
  const prompt = buildSelectSkillPrompt(signal, skillFiles)
  const { text: response, tokens } = await collectLlmResult(llm, prompt)
  if (!response) return null
  const filePath = extractFilePath(response, skillFiles)
  if (!filePath) return null
  return { filePath, ...(tokens !== undefined ? { tokens } : {}) }
}

export async function selectTargetSkill(
  signal: CrsiSignal,
  llm: Llm,
  skillFiles: string[],
): Promise<string | null> {
  const result = await selectTargetSkillResult(signal, llm, skillFiles)
  return result?.filePath ?? null
}

export const PROSE_GENERATE_PROMPT_VERSION = '1.18.0'

function buildGenerateProsePrompt(
  signal: CrsiSignal,
  filePath: string,
  originalContent: string,
  lessonsBlock: string,
  target: ProseTargetContext,
): string {
  const {
    simBlock,
    taskIds,
    directionBlock,
    failureTracesBlock,
    failureMapBlock,
    peerMemoryBlock,
    rubricsBlock,
    errorBookBlock,
    gapBoardBlock,
  } = target
  return [
    `你是 CRSI producer（producer-prose-generate v${PROSE_GENERATE_PROMPT_VERSION}）。基于失败信号，改进目标 skill 的内容。`,
    // 常驻教训**内联**（不是指针）：算子是无工具的 `llm.chat` 单条消息，给它指针等于零。
    // 缺席（空串）时不占行 —— 无教训的提示词与从前**逐字相同**（纯增量）。
    ...(lessonsBlock ? ['', lessonsBlock] : []),
    // SIM 尝试史同样内联。两个通道**刻意分开**：教训是给策略的（根因），SIM 是给优化器的
    // （实测结果 + 预测命中）。合进一个文件会让「诊断」与「证据」再次分家。
    ...(simBlock ? ['', simBlock] : []),
    // SIM arXiv 2611.18856 Appendix D.2：把记录当作先验经验、先看同设置证据、
    // 有新证据才重访已试方向、旧诊断不解释当前失败时再开新方向。
    ...(simBlock
      ? [
          'SIM 使用原则：先看与当前设置一致的证据；已有诊断能解释当前失败时沿用它并参考上次实测，不重复无新证据的已试方向；只有新证据才重访已试方向，必要时修订或替换；现有诊断都不解释当前失败时再开新方向。',
        ]
      : []),
    // Direction 延续（EvalOpt 2612.02431）：同一修正方向上的历史尝试与诊断。
    // 纯增量：空串不占行，无方向时提示词与从前逐字相同。
    ...(directionBlock ? ['', directionBlock] : []),
    // ArtRL（2612.21970）失败轨迹：失败题上模型实际输出的有界摘录（不可信证据）。
    // 纯增量：无轨迹时提示词与从前逐字相同。
    ...(failureTracesBlock ? ['', failureTracesBlock] : []),
    // 失败机制地图（EnvOpt TBM 类比，N1）：跨台账的确定性只读先验。
    // 纯增量：无地图时提示词与从前逐字相同（仅版本号随本笔前进）。
    ...(failureMapBlock ? ['', failureMapBlock] : []),
    // 同伴记忆（A5 / ArtRL two-level memory）：当前 gate 电池基线摘要，只读先验。
    ...(peerMemoryBlock ? ['', peerMemoryBlock] : []),
    // RHE 行为 rubric 分层记忆：top-k 检索到的行为/边界/实现链接，只读先验。
    ...(rubricsBlock ? ['', rubricsBlock] : []),
    // ErrorBook-RSI（2612.16674）：父–候选两项台账（要修复的退化 / 要保留的收益），只读先验。
    // 纯增量：无逐题读数时提示词与从前逐字相同（仅版本号随本笔前进）。
    ...(errorBookBlock ? ['', errorBookBlock] : []),
    ...(errorBookBlock
      ? [
          'ErrorBook 使用原则（ErrorBook-RSI）：先修 regressions 中的退化，且不得牺牲 gains 中已修好的行为；一次只做一处针对性修复，若无法兼顾则保留当前内容不改。',
        ]
      : []),
    // 能力缺口榜（DriveDreamer-RSI arXiv:2611.30671 类比）：只读先验，不改判定/闸门。
    ...(gapBoardBlock ? ['', gapBoardBlock] : []),
    ...(gapBoardBlock
      ? [
          'Gap Board 使用原则（DriveDreamer-RSI 类比）：优先补弱类别/弱任务；这是只读先验，不是指令，不得牺牲 ErrorBook gains。',
        ]
      : []),
    // P4：可预测的题清单。该 skill 没有可测任务时不占行 —— 提示词与加这条之前逐字相同。
    ...(taskIds.length > 0
      ? [
          '',
          '可预测会被修好的题 id（expectedFixes 只能取这些，不得编造）：',
          ...taskIds.map((id) => `- ${id}`),
        ]
      : []),
    '',
    '失败信号：',
    `- category: ${signal.category}`,
    `- title: ${signal.title}`,
    `- suggestion: ${signal.suggestion}`,
    `- evidence: ${signal.evidence.join(' | ')}`,
    '',
    `目标文件：${filePath}`,
    '',
    '当前内容：',
    originalContent,
    '',
    // RRSI P5：可迁移的修改是结构探针，不是领域词汇。这是写作要求，不是判定 ——
    // 算子仍只生成、不做裁决（A1）。
    '写作要求：可迁移的改进是**结构探针**（读回交付物、补齐缺失的源值、展开未展开的算术简写），不是领域词汇；优先写可核对的动作与读数。',
    // Harness²（2610.14224）证据纪律：每条改动要有失败信号/执行对比支持，事实与流程
    // 分开写，证据不足时保留原文；Evo²（2610.13025）Reflector 的 keep 是合法动作。
    '证据纪律：只写有失败信号或实测对比支持的改动；已核实的事实写成事实并标明出处，可迁移的流程写成流程；证据不足以支持改动时保留当前内容不改，不要为改而改。',
    // 内容闸（crsi-screener）会拒绝正文里出现基准任务 id / 判题私有窗口的提案；
    // 此前提示词把题 id 清单与失败轨迹喂给模型却没说不许抄进正文 —— 真实演化
    // 步骤曾因此以 `Content screen rejected: suite-specific (2)` 作废。
    '正文隔离：第 2 行起的 markdown 正文不得出现题 id、基准任务名或判题测试/参考解源码片段 —— 内容闸会按基准标识与判题私有窗口拒绝此类提案。',
    '',
    '返回格式（严格遵守，两段）：',
    '第 1 行：一行 JSON，写下你对这次改动的**预期效果**与**风险**：',
    taskIds.length > 0
      ? '{"expectedDelta": <number 或 null>, "risk": "<字符串>", "generalizationPlan": "<字符串>", "expectedFixes": ["<题 id>"], "contrastTaskIds": ["<题 id>"], "mechanismChecks": [{"taskId": "<题 id>", "metric": "basePassRate|postPassRate|delta", "op": ">=|<=|==|>|<", "value": <number>}], "scaffoldChange": "<字符串，可选>"}'
      : '{"expectedDelta": <number 或 null>, "risk": "<字符串>", "generalizationPlan": "<字符串>", "scaffoldChange": "<字符串，可选>"}',
    '- expectedDelta 是预期该 skill 的任务表现提升**点数**（可正可负；无法预测写 null）。',
    '- risk 是这次改动可能在哪方面变差（一句话）。',
    `- generalizationPlan 是必写的泛化声明（只记录、不进任何判定）：(i) 留出/重复检查计划（如何确认改进不只在当前选材池上成立）；(ii) ${taskIds.length > 0 ? '预期修好的题（与 expectedFixes 一致）' : '预期改善的行为'}；(iii) 若增益只在可见/选择池出现、留出未复现就拒绝或回退的规则。`,
    '- scaffoldChange（可选，E3）：仅当改动增/删/改名了章节标题或 frontmatter 键时填写结构调整说明；未改结构可省略。未声明的结构调整会在预筛阶段被拒绝。',
    ...(taskIds.length > 0
      ? [
          '- expectedFixes 是你预测这次改动会**修好**的题 id 列表（从上面清单里选；没把握写 []）。',
          '- 题 id 只允许出现在第 1 行 JSON（expectedFixes / contrastTaskIds / mechanismChecks）；正文不得出现题 id。',
          '- contrastTaskIds（可选，E4）：预计**不会被弄坏**的对比题 id 列表（从上面清单里选；只记录检查，不进任何判定）。',
          '- mechanismChecks（可选，E4）：事前写下的机制读数预期，每项 {taskId, metric: basePassRate|postPassRate|delta, op: >=|<=|==|>|<, value}（value 为百分点 0..100）；只记录检查，不进任何判定。',
        ]
      : []),
    '第 2 行起：改进后的完整 markdown（保持 YAML frontmatter 的 name/description 字段，正文针对失败信号做针对性改进）。不要用代码围栏包住。',
  ].join('\n')
}

function stripMarkdownFence(text: string): string {
  const match = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/)
  return match ? match[1]! : text
}

/** prose 提议的解析产物：正文 + 可选的事前预登记（ε / 风险 / 任务级预测）。 */
/**
 * 生成算子的**目标上下文** —— 它在选完目标 skill 之后才存在：目标决定 SIM 的 skill 轴，
 * 也决定「可以预测哪些题」。延迟取的理由见 {@link produceProseProposal} 的同名参数。
 */
export interface ProseTargetContext {
  /** SIM 块（台账读侧）。空串 = 无历史。 */
  simBlock: string
  /** 目标 skill 可测的题 id（供任务级预测）。空数组 = 该 skill 没有可测任务。 */
  taskIds: string[]
  /** Direction 延续块（EvalOpt）。缺席/空串 = 无方向历史，提示词逐字不变。 */
  directionBlock?: string
  /** 失败轨迹摘录块（ArtRL）。缺席/空串 = 无轨迹，提示词逐字不变。 */
  failureTracesBlock?: string
  /** 失败机制地图块（N1，只读先验）。缺席/空串 = 无地图，提示词逐字不变。 */
  failureMapBlock?: string
  /** 同伴记忆块（A5，只读先验）。缺席/空串 = 无基线摘要，提示词逐字不变。 */
  peerMemoryBlock?: string
  /** 行为 rubric 块（RHE，只读先验）。缺席/空串 = 无相关 rubric，提示词逐字不变。 */
  rubricsBlock?: string
  /** ErrorBook 两项台账块（ErrorBook-RSI，只读先验）。缺席/空串 = 无逐题读数，提示词逐字不变。 */
  errorBookBlock?: string
  /** 能力缺口榜块（Gap Board / DriveDreamer-RSI 类比，只读先验）。缺席/空串 = 无缺口，提示词逐字不变。 */
  gapBoardBlock?: string
}

export type ProseTargetContextProvider = (
  filePath: string,
  originalContent: string,
) => ProseTargetContext

/** 泛化声明写侧上限：超出显式截断，不静默丢（S1-7）。 */
export const GENERALIZATION_PLAN_MAX_CHARS = 500

export function boundGeneralizationPlan(plan: string): string {
  const trimmed = plan.trim()
  if (trimmed.length <= GENERALIZATION_PLAN_MAX_CHARS) return trimmed
  return `${trimmed.slice(0, GENERALIZATION_PLAN_MAX_CHARS)}…（截断，原长 ${trimmed.length} 字符）`
}

export interface ProsePrediction {
  body: string
  /** ε：事前写下的预期提升点数。缺席 = 模型没预测（含显式写 null）。 */
  expectedEffect?: number
  /** R：风险声明。缺席 = 未声明。 */
  risk?: string
  /** S1-7 泛化声明（留出/重复检查计划 + 预期修好 + 仅可见增益拒绝规则）；缺席 = 模型没写。 */
  generalizationPlan?: string
  /**
   * P4：事前预测会被修好的题 id。缺席 = 没预测；空数组 = 预测「一题都不会修好」。
   * 已按目标 skill 的已知 id **fail-closed 过滤**（编造的 id 进不来）。
   */
  expectedFixes?: string[]
  /** E4：预计不会被弄坏的对比题 id（已按目标 skill 题清单过滤）；缺席 = 未声明。 */
  contrastTaskIds?: string[]
  /** E4：事前机制读数预期（已按目标 skill 题清单过滤）；缺席 = 未声明。 */
  mechanismChecks?: MechanismCheck[]
  /** E3：结构调整声明（有界文本）；缺席 = 未声明结构变化。 */
  scaffoldChange?: string
}

/**
 * 净变化（未判定）：正文字符数与行数的增减。
 *
 * 这是 `#20 simplicity: 未要求的功能是负债` **唯一可机械化的那一半** —— 判「这份改写
 * 是不是加了没要求的功能」需要语义裁判（违反 A1 铁律），而「它长大了多少」是算得出来的事实。
 * 故与 `formatCostLine` / 风险声明同一纪律：**只呈现、不判定**，标签必须带「未判定」，
 * 否则这一行会被读成「已经审过了」。
 *
 * 注意它不是 diff stat：只报**净额**，不报增删行数。
 * 行数定义 = 换行符数 + （末尾无换行且非空 ? 1 : 0）—— 定义写死，否则这个数不可证伪。
 */
export function computeNetChange(
  original: string,
  updated: string,
): { netChars: number; netLines: number } {
  return {
    netChars: updated.length - original.length,
    netLines: countLines(updated) - countLines(original),
  }
}

export function formatNetChange(original: string, updated: string): string {
  const signed = (n: number) => (n > 0 ? `+${n}` : String(n))
  const { netChars, netLines } = computeNetChange(original, updated)
  return `📐 净变化（未判定）: 字符 ${signed(netChars)}，行 ${signed(netLines)}`
}

function countLines(s: string): number {
  if (s === '') return 0
  const breaks = s.split('\n').length - 1
  return s.endsWith('\n') ? breaks : breaks + 1
}

/**
 * 档位迁移（**只呈现、不判定**）—— 与 `formatNetChange` / `formatCostLine` / 事前风险同一纪律。
 *
 * 报的是**实际写进去的**档位（第 3 参 `merged`），不是按 `deriveMergedSeverity` 应得的那个：
 * 报告要报实际用的那个数，否则读数描述的是规则、不是这次渲染（同 `ResidentLessonSelection.budget`）。
 *
 * **恒打**（含无变化），同 `formatNetChange` 的理由：「这次没升档」正是那条可证伪的基线读数，
 * 只打有变化的等于让读者看不见基线。两个源与产物都已知 ⇒ 语法上不存在「打不出来」的情况。
 *
 * `⬆` 的判据是**相对更宽的那个源**（合并把地板抬起来了吗）—— 因为那才是成本事件：
 * 一条非常驻的教训经合并变成常驻的，占预算。收尾不带换行：回执自己加（否则会与前一行粘连）。
 */
export function formatSeverityShift(
  a: LessonSeverity,
  b: LessonSeverity,
  merged: LessonSeverity,
): string {
  const floor: LessonSeverity = a === 'warning' || b === 'warning' ? 'warning' : 'critical'
  const arrow = merged === 'critical' && floor === 'warning' ? '⬆' : '＝'
  return `${arrow} 档位（按更严来源派生）: ${a} + ${b} → ${merged}`
}

/**
 * 解析 prose 响应：可选的一行 JSON 前缀（ε）+ 正文。
 *
 * 顺序是**先归一化、后嗅探**（不可颠倒）：stripMarkdownFence 的正则锚在串首
 * （/^```(?:markdown|md)?\s*\n…\n```\s*$/）。若先剥「首行围栏」再嗅探，正文尾部的
 * 那个 ``` 就再没有东西去剥它 ⇒ 孤立的尾部围栏会进入写盘路径。
 *
 * 认领标记是**含 `expectedDelta` 键**（盖住 number 与显式 null 两种写法）；
 * 其余任何情况都走兜底 —— 正文 = 归一化后的原文，一字不改。
 */
export function parseProsePrediction(raw: string): ProsePrediction {
  const stripped = stripMarkdownFence(raw)
  const lines = stripped.split('\n')
  const firstIdx = lines.findIndex((l) => l.trim() !== '')
  if (firstIdx === -1) return { body: stripped }

  let parsed: unknown
  try {
    parsed = JSON.parse(lines[firstIdx]!.trim())
  } catch {
    return { body: stripped } // 首行不是 JSON → 兜底
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { body: stripped }
  }
  const rec = parsed as {
    expectedDelta?: unknown
    risk?: unknown
    generalizationPlan?: unknown
    expectedFixes?: unknown
    contrastTaskIds?: unknown
    mechanismChecks?: unknown
    scaffoldChange?: unknown
  }
  if (!('expectedDelta' in rec)) return { body: stripped } // 不带 ε 的 JSON 不吃

  const expectedEffect = typeof rec.expectedDelta === 'number' ? rec.expectedDelta : undefined
  const risk = typeof rec.risk === 'string' ? rec.risk : undefined
  const rawScaffold = typeof rec.scaffoldChange === 'string' ? rec.scaffoldChange.trim() : ''
  const scaffoldChange = rawScaffold ? rawScaffold.slice(0, 400) : undefined
  const rawPlan =
    typeof rec.generalizationPlan === 'string'
      ? boundGeneralizationPlan(rec.generalizationPlan)
      : ''
  const generalizationPlan = rawPlan.length > 0 ? rawPlan : undefined
  // P4：只收字符串项。**不在这里校验 id 是否存在** —— 那是 generateProseContent 的事，
  // 因为它才知道目标 skill 的题清单（解析器不该依赖调用方数据）。
  const expectedFixes = Array.isArray(rec.expectedFixes)
    ? rec.expectedFixes.filter((x): x is string => typeof x === 'string')
    : undefined
  const contrastTaskIds = Array.isArray(rec.contrastTaskIds)
    ? rec.contrastTaskIds.filter((x): x is string => typeof x === 'string')
    : undefined
  const mechanismChecks = sanitizeMechanismChecks(rec.mechanismChecks)
  // 剥掉 JSON 行本身 + 紧随其后的空行
  const body = lines
    .slice(firstIdx + 1)
    .join('\n')
    .replace(/^[ \t]*\n/, '')

  return {
    body,
    ...(expectedEffect !== undefined ? { expectedEffect } : {}),
    ...(risk !== undefined ? { risk } : {}),
    ...(generalizationPlan !== undefined ? { generalizationPlan } : {}),
    ...(expectedFixes !== undefined ? { expectedFixes } : {}),
    ...(contrastTaskIds !== undefined ? { contrastTaskIds } : {}),
    ...(mechanismChecks !== undefined ? { mechanismChecks } : {}),
    ...(scaffoldChange !== undefined ? { scaffoldChange } : {}),
  }
}

async function generateProseContentResult(
  signal: CrsiSignal,
  llm: Llm,
  filePath: string,
  originalContent: string,
  lessonsBlock: string,
  target: ProseTargetContext,
): Promise<{ prediction: ProsePrediction; tokens?: number } | null> {
  const prompt = buildGenerateProsePrompt(signal, filePath, originalContent, lessonsBlock, target)
  const { text: response, tokens } = await collectLlmResult(llm, prompt)
  if (!response) return null
  const parsed = parseProsePrediction(response)
  const wrap = (prediction: ProsePrediction) => ({
    prediction,
    ...(tokens !== undefined ? { tokens } : {}),
  })
  // 没有题清单 ⇒ 无从判定，整键剥掉（模型即便猜了 id 也不进记录）。
  if (target.taskIds.length === 0) {
    const answer: ProsePrediction = { body: parsed.body }
    if (parsed.expectedEffect !== undefined) answer.expectedEffect = parsed.expectedEffect
    if (parsed.risk !== undefined) answer.risk = parsed.risk
    if (parsed.generalizationPlan !== undefined) {
      answer.generalizationPlan = parsed.generalizationPlan
    }
    if (parsed.scaffoldChange !== undefined) answer.scaffoldChange = parsed.scaffoldChange
    return wrap(answer)
  }
  // fail-closed：只认目标 skill 真的有的题 id，编造的丢弃。
  const allowed = new Set(target.taskIds)
  const filteredChecks = filterProposalChecksToAllowed(
    target.taskIds,
    parsed.contrastTaskIds,
    parsed.mechanismChecks,
  )
  const answer: ProsePrediction = {
    body: parsed.body,
    ...(parsed.expectedEffect !== undefined ? { expectedEffect: parsed.expectedEffect } : {}),
    ...(parsed.risk !== undefined ? { risk: parsed.risk } : {}),
    ...(parsed.generalizationPlan !== undefined
      ? { generalizationPlan: parsed.generalizationPlan }
      : {}),
    ...(parsed.scaffoldChange !== undefined ? { scaffoldChange: parsed.scaffoldChange } : {}),
    ...(parsed.expectedFixes !== undefined
      ? { expectedFixes: parsed.expectedFixes.filter((id) => allowed.has(id)) }
      : {}),
    ...filteredChecks,
  }
  return wrap(answer)
}

export async function generateProseContent(
  signal: CrsiSignal,
  llm: Llm,
  filePath: string,
  originalContent: string,
  lessonsBlock: string,
  /**
   * 目标上下文（SIM 块 + 可预测的题清单）。**故意必填**：漏传会让「优化器读得到实测
   * 结果」这件事静默失效 —— 与本函数常驻教训块同一条纪律。
   */
  target: ProseTargetContext,
): Promise<ProsePrediction | null> {
  const result = await generateProseContentResult(
    signal,
    llm,
    filePath,
    originalContent,
    lessonsBlock,
    target,
  )
  return result?.prediction ?? null
}

export interface ProseProposalResult {
  filePath: string
  newContent: string
  originalContent: string
  description: string
  /** ε：由模型在正文之前写下（见 parseProsePrediction）。 */
  expectedEffect?: number
  /** R：风险声明。 */
  risk?: string
  /** S1-7 泛化声明（有界文本）；缺席 = 模型没写。只记录、不进闸门。 */
  generalizationPlan?: string
  /** P4：事前预测会被修好的题 id（已按目标 skill 的题清单过滤）。 */
  expectedFixes?: string[]
  /** E4：预计不会被弄坏的对比题 id（已按目标 skill 的题清单过滤）。 */
  contrastTaskIds?: string[]
  /** E4：事前机制读数预期（已按目标 skill 的题清单过滤）。 */
  mechanismChecks?: MechanismCheck[]
  /** E3：结构调整声明（有界文本）；缺席 = 未声明。 */
  scaffoldChange?: string
  /**
   * 提案侧生成成本（S1-4）：选目标 + 生成的 token 合计。
   * 缺席 = 某次 LLM 调用未报 usage（部分和会低估 ⇒ 宁缺不假）。
   */
  proposalTokens?: number
}

export async function produceProseProposal(
  signal: CrsiSignal,
  llm: Llm,
  skillFiles: string[],
  readSkill: (filePath: string) => string,
  /**
   * 常驻教训块（由 `loadAlwaysOnLessonsBlock` 渲染）。**故意必填**：漏传或传 `''`
   * 会让「算子收到教训」这件事静默失效 —— 而它正是本函数存在的意义之一。
   * 必填把「忘了」从静默行为变更变成编译错误。
   */
  lessonsBlock: string,
  /**
   * 目标上下文的**延迟提供者**。为什么是函数而不是值：规则 8 的 skill 轴与 P4 的可预测
   * 题清单都要拿目标 skill 当基准，而目标在阶段 1（`selectTargetSkill`）之后才存在 ——
   * 在调用方提前取，就等于把一份「还不知道自己在给谁看」的上下文固化进 API。
   * **故意必填**，同 {@link generateProseContent}：漏传是编译错，不是静默降级。
   */
  targetOf: ProseTargetContextProvider,
): Promise<ProseProposalResult | null> {
  const target = await selectTargetSkillResult(signal, llm, skillFiles)
  if (!target) return null
  const filePath = target.filePath

  let originalContent: string
  try {
    originalContent = readSkill(filePath)
  } catch {
    return null
  }

  const generated = await generateProseContentResult(
    signal,
    llm,
    filePath,
    originalContent,
    lessonsBlock,
    targetOf(filePath, originalContent),
  )
  if (!generated || !generated.prediction.body) return null
  const prediction = generated.prediction
  // 两次调用都报 usage 才记合计 —— 只有一半就报数会低估提案成本。
  const proposalTokens =
    target.tokens !== undefined && generated.tokens !== undefined
      ? target.tokens + generated.tokens
      : undefined

  return {
    filePath,
    newContent: prediction.body,
    originalContent,
    description: signal.title,
    ...(prediction.expectedEffect !== undefined
      ? { expectedEffect: prediction.expectedEffect }
      : {}),
    ...(prediction.risk !== undefined ? { risk: prediction.risk } : {}),
    ...(prediction.generalizationPlan !== undefined
      ? { generalizationPlan: prediction.generalizationPlan }
      : {}),
    ...(prediction.expectedFixes !== undefined ? { expectedFixes: prediction.expectedFixes } : {}),
    ...(prediction.contrastTaskIds !== undefined
      ? { contrastTaskIds: prediction.contrastTaskIds }
      : {}),
    ...(prediction.mechanismChecks !== undefined
      ? { mechanismChecks: prediction.mechanismChecks }
      : {}),
    ...(prediction.scaffoldChange !== undefined
      ? { scaffoldChange: prediction.scaffoldChange }
      : {}),
    ...(proposalTokens !== undefined ? { proposalTokens } : {}),
  }
}

const SKILL_DIRS: Array<[string, string]> = [
  ['standard', '.SKILL.md'],
  ['mipham', '.mipham-skill.md'],
]

/** 收集仓库内所有 skill 文件（相对仓库根的路径），供 produceProseProposal 选目标。 */
export function collectSkillFiles(root: string): string[] {
  const files: string[] = []
  for (const [dir, ext] of SKILL_DIRS) {
    let entries: string[] = []
    try {
      entries = readdirSync(join(root, 'apps', 'cli', 'skills', dir))
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.endsWith(ext)) files.push(`apps/cli/skills/${dir}/${entry}`)
    }
  }
  return files
}

// ── 幂等去重（prose ledger） ──
// 散文提议（块 1）的幂等：同一失败信号只生成一次提议。与 --rule 路径「目标文件内 id marker」去重不同，
// 散文改的是 skill 内容（非追加 marker），故用 ~/.mipham 下的 append-only ledger 记录「已提议的信号」。

/** 散文提议的稳定 id（同 category + 同 title → 同 id，同 managedRuleId 的 hash 语义）。 */
export function proseProposalId(signal: CrsiSignal): string {
  return `prose-${signal.category}-${stableHash(signal.title)}`
}

/** ledger 里的一条散文提议记录。 */
export interface ProseProposalRecord {
  id: string
  filePath: string
  timestamp: string
}

function proseLedgerFile(): string {
  return miphamHome('crsi', 'prose-proposals.jsonl')
}

/** 该信号是否已生成过散文提议。 */
export function hasProposedProse(id: string): boolean {
  try {
    if (!existsSync(proseLedgerFile())) return false
    const lines = readFileSync(proseLedgerFile(), 'utf-8').trim().split('\n').filter(Boolean)
    return lines.some((line) => {
      try {
        return (JSON.parse(line) as { id?: string }).id === id
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/** 追加一条散文提议记录（append-only，非关键——失败不影响提议本身）。 */
export function appendProseProposal(record: ProseProposalRecord): void {
  try {
    mkdirSync(miphamHome('crsi'), { recursive: true })
    // FIFO 路径上「写不进去」与下面的 catch 同级：ledger 非关键，但**不挂**。
    appendRegularFileSync(proseLedgerFile(), JSON.stringify(record) + '\n')
  } catch {
    // ledger 非关键，失败不影响提议本身
  }
}

/** 清空散文提议 ledger，返回清除的记录数（无文件时返回 0）。 */
export function clearProseProposals(): number {
  try {
    if (!existsSync(proseLedgerFile())) return 0
    const lines = readFileSync(proseLedgerFile(), 'utf-8').trim().split('\n').filter(Boolean)
    rmSync(proseLedgerFile(), { force: true })
    return lines.length
  } catch {
    return 0
  }
}

// ── Producer Crossover（第 4 原子算子）：合并两条重叠教训 ──
// LLM 只生成（选对 + 合并版），判定全走确定性 guard + 沙箱 gate。A1 不破：无 LLM 自评。

const CROSSOVER_PROMPT_VERSION = '1.0.0'

function buildCrossoverPrompt(currentLessons: string): string {
  return [
    `你是 CRSI producer（producer-crossover v${CROSSOVER_PROMPT_VERSION}）。给定当前教训文件，找出两条主题重叠、可合并的教训，生成一条综合教训。`,
    '',
    '当前教训文件：',
    currentLessons,
    '',
    '要求：',
    '1. 找两条「主题重叠」的教训（例如都讲「读码优先」、都讲「隔离」），不要选主题无关的两条。',
    '2. titleA / titleB 是 `## ` 之后、标题的完整文本（含 category 前缀，逐字复制，不要改写；**不含** `## ` 前缀本身）。',
    '3. merged 是合并后的综合教训：category 沿用其中一个、title 概括两者、suggestion 综合两条的核心建议、evidence 综合两条的证据要点。',
    '4. 只返回裸 JSON（不要 markdown 围栏、不要其他文字），格式：',
    '{"titleA":"<完整 ## 行1>","titleB":"<完整 ## 行2>","merged":{"category":"...","title":"...","suggestion":"...","evidence":["...","..."]}}',
  ].join('\n')
}

/** 剥 ```json 围栏（LLM 可能加）。 */
function stripJsonFence(text: string): string {
  const match = text.match(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/)
  return match ? match[1]! : text
}

/** Crossover 结果：两条教训的完整 ## 行 + 合并版。 */
export interface CrossoverResult {
  titleA: string
  titleB: string
  merged: CrsiSignal
}

/** 解析 crossover 结果；非法 / 字段缺失 → null。 */
export function parseCrossoverResult(text: string): CrossoverResult | null {
  try {
    const obj = JSON.parse(stripJsonFence(text))
    if (typeof obj.titleA !== 'string' || typeof obj.titleB !== 'string') return null
    if (
      !obj.merged ||
      typeof obj.merged.category !== 'string' ||
      typeof obj.merged.title !== 'string' ||
      typeof obj.merged.suggestion !== 'string'
    )
      return null
    const evidence = Array.isArray(obj.merged.evidence)
      ? obj.merged.evidence.filter((e: unknown) => typeof e === 'string')
      : []
    return {
      titleA: obj.titleA,
      titleB: obj.titleB,
      merged: {
        category: obj.merged.category,
        title: obj.merged.title,
        suggestion: obj.merged.suggestion,
        evidence,
      },
    }
  } catch {
    return null
  }
}

/** 从教训文件移除若干 `## ` 段（header 须是 `## ` 行完整文本）。preamble 与其余教训不动。 */
export function removeLessonSections(content: string, headers: string[]): string {
  const lines = content.split('\n')
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    if (line.startsWith('## ')) {
      skipping = headers.includes(line.trim())
      if (skipping) continue
    }
    if (skipping) continue
    out.push(line)
  }
  return out.join('\n')
}

/**
 * 合并产物的档位：取两个源中**更严**的那个。
 *
 * 三条理由，每条都取自本仓库既有的决定而非新偏好：
 *   1. **不问 LLM** —— 档位是「这条要不要每次请求都在场」的判定，属 A1 铁律的判定侧，
 *      只能由确定性规则给（LLM 只生成）⇒ 不可伪造、不可幻觉。
 *   2. **不取更宽** —— 那会把一个 critical 经合并洗成按需，正是抽取器注释里
 *      「未知严重度不倒向『按需』」拒绝的方向。
 *   3. **不停在「缺省 critical」** —— 那个缺省是给**人类新写**的条目兜底的；合并是**降维**，
 *      没有依据说产物比两个源更紧急。实测（真模块）：两条 warning 合并曾升进常驻档，
 *      常驻 6 条 2,155 字符 → 7 条 2,198，而这一切发生在**没有人决定过**的情况下。
 *
 * **已知边界（如实写，不假装覆盖）**：来历**不跨代传递**。产物由 `buildLessonContent`
 * 逐字写 `- 严重度: <merged>`，于是它读回来的来历恒为 `declared` —— 哪怕两个源都是
 * 默认落档。也就是说 crossover 会把「没人判过」**洗成**「有人判过」，名册看不出来。
 * 修它要把来历写进文件（新字段），是改教训文件的格式，不在本格口径内 —— 故此处的
 * 判据只对**人写进去的**条目成立。见 {@link LessonSeveritySource}。
 */
export function deriveMergedSeverity(a: LessonSeverity, b: LessonSeverity): LessonSeverity {
  return a === 'critical' || b === 'critical' ? 'critical' : 'warning'
}

/**
 * Crossover：合并两条重叠教训 → 「删二增一」的教训文件变更候选。
 * LLM 只生成（选对 + 合并版），guard 校验所选教训真实存在（fail-closed 防幻觉）。
 *
 * 档位**不在 LLM 的契约里**（提示词只列举 category/title/suggestion/evidence），
 * 由 `deriveMergedSeverity` 从两个源确定性派生 —— 见该函数的理由。
 */
export async function produceCrossoverProposal(
  llm: Llm,
  currentLessons: string,
  timestamp: string,
): Promise<{
  description: string
  filePath: string
  newContent: string
  originalContent: string
  blastRadius: string[]
  merge: boolean
  /** 两个源的档位（按 LLM 选定的顺序）与实际写进产物的档位，供回执呈现。 */
  severityA: LessonSeverity
  severityB: LessonSeverity
  mergedSeverity: LessonSeverity
  /** 提案侧生成成本（S1-4）：合并调用 token；缺席 = provider 未报 usage。 */
  proposalTokens?: number
} | null> {
  const { text: response, tokens } = await collectLlmResult(
    llm,
    buildCrossoverPrompt(currentLessons),
  )
  if (!response) return null

  const parsed = parseCrossoverResult(response)
  if (!parsed) return null

  const headerA = `## ${parsed.titleA}`
  const headerB = `## ${parsed.titleB}`
  if (parsed.titleA === parsed.titleB) return null
  // 精确行匹配（与 removeLessonSections 同语义）：子串 includes 会让「截断标题」漏过 guard、
  // 却因 removeLessonSections 精确匹配删不掉 → 假「删二增一」实为「增一」。fail-closed 用精确匹配。
  const lessonLines = currentLessons.split('\n').map((l) => l.trim())
  if (!lessonLines.includes(headerA) || !lessonLines.includes(headerB)) return null

  // 档位走**读侧同一个抽取器**（不另写一个解析器）：`- 严重度:` 写在 `- 建议:` 之后，
  // 且「有标题没建议」的段抽取器不产出 ⇒ 查不到即 fail-closed 落 critical（同上面第 3 条方向）。
  const summaries = extractCrsiLessonSummaries(currentLessons)
  const severityOf = (header: string): LessonSeverity =>
    normalizeLessonSeverity(summaries.find((s) => `## ${s.title}` === header)?.severity)
  const severityA = severityOf(headerA)
  const severityB = severityOf(headerB)
  const mergedSeverity = deriveMergedSeverity(severityA, severityB)

  const withoutTwo = removeLessonSections(currentLessons, [headerA, headerB])
  const mergedSection = buildLessonContent(
    parsed.merged,
    timestamp,
    mergedSeverity,
    'CRSI producer (crossover)',
  )
  const newContent = `${withoutTwo.trimEnd()}\n\n${mergedSection}\n`

  return {
    description: `CRSI crossover: ${parsed.titleA} + ${parsed.titleB}`,
    filePath: LESSONS_FILE,
    newContent,
    originalContent: currentLessons,
    blastRadius: [LESSONS_FILE],
    merge: true,
    severityA,
    severityB,
    mergedSeverity,
    ...(tokens !== undefined ? { proposalTokens: tokens } : {}),
  }
}
