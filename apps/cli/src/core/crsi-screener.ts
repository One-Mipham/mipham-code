/**
 * CRSI 内容闸 —— 写回常驻上下文之前的一道确定性筛查。
 *
 * 为什么需要：lessons / skill 正文会进入**每次请求的提示文本**（lessons 是常驻块），
 * 但 producer 的三条产出路径把失败信号直接写进去，core/ 下没有任何 sanitize 调用。
 * 论文（Terminal-RSI，RSR 的 leakage review）给的框架：递归写回知识库前必须过审查。
 *
 * 五条检查全是纯字符串运算、无网络、无 LLM：
 *   A 危险不可见字符（零宽/双向控制）
 *   B 凭据形状（复用已接线的 redactCredentialLeak，身份比较=检测）
 *   C 判题私有内容逐字泄漏（testCode / oracleCode 的**唯一** 40 字符窗口）
 *   E 基准特定标识（任务电池 id，按 token 边界，含 sealed）
 *   D 提示注入（只筛会进入提示文本的文件；skill 正文对代码段豁免）
 *
 * 另：`validateProposalOrigin`（P1b）在同一位置校验「声明的组件 = 改动的目标」，
 * 不属于内容筛查，故单独导出、由 `runCrsiModification` 作为第四道 pre-worktree 闸调用。
 *
 * **拒绝，不清洗**：清洗会让「合并进去的」与「人类审阅的」不同形。错误串只报类别与
 * 计数，绝不回显匹配文本（凭据/私有内容不能进日志与决定台账）。
 */

import { stripDangerousUnicode } from '../shared/sanitize'
import { SecurityGate } from '../security/gate'
import { LESSONS_FILE, MANAGED_RULES_FILE, isStructuralScopePath } from './crsi-files'
import { isSkillFile, loadPerformanceTasks } from './task-performance'
import type { CrsiProposalOrigin } from './improvement-track'

/** 私有内容的最小匹配窗口。40 字符 + 空白归一化把偶合压到可忽略。 */
const WINDOW = 40

export type ScreenIssueKind =
  | 'hidden-unicode'
  | 'credential-shape'
  | 'judge-private-leak'
  | 'prompt-injection'
  | 'suite-specific'

export interface ScreenIssue {
  kind: ScreenIssueKind
  count: number
}

export interface ScreenResult {
  ok: boolean
  issues: ScreenIssue[]
}

export interface ScreenableProposal {
  filePath: string
  newContent: string
  originalContent?: string
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

let windowCache: ReadonlySet<string> | undefined

/**
 * 判题评分的私有面：每题 `testCode`（select 题的隐藏套件就是它）与 `oracleCode`。
 * `prompt` / `visibleTestCode` / `options[].code` 是模型在 bench 里见过的公开面
 * （`renderTaskPrompt` 会渲染它们），**不进语料**。
 *
 * 两条过滤：
 *   1. **公开面减除**：只要窗口出现在任何题的公开文本里，就不是泄漏 —— 公开的
 *      复现测试或题面与隐藏套件逐字重合是常见的（generate 题的题面与参考解共享签名）。
 *      少了这一步，合法引用题面的教训会被误判为「隐藏测试泄漏」。
 *   2. **唯一性**：只保留恰好属于同一道题的私有窗口 —— 全部题共有的 `bun:test`
 *      import 前言与任何泄漏无关。整串匹配则只能抓住整份拷贝。
 */
export function uniqueJudgeWindows(): ReadonlySet<string> {
  if (windowCache) return windowCache
  const tasks = loadPerformanceTasks({ pool: 'all' })

  const publicWindows = new Set<string>()
  for (const task of tasks) {
    const surfaces =
      task.kind === 'select'
        ? [task.prompt, task.visibleTestCode, ...task.options.map((option) => option.code)]
        : [task.prompt]
    for (const surface of surfaces) {
      const normalized = normalizeWhitespace(surface)
      for (let start = 0; start + WINDOW <= normalized.length; start++) {
        publicWindows.add(normalized.slice(start, start + WINDOW))
      }
    }
  }

  const owner = new Map<string, number>()
  tasks.forEach((task, index) => {
    const sources = [task.testCode]
    if (task.kind !== 'select' && task.oracleCode) sources.push(task.oracleCode)
    for (const source of sources) {
      const normalized = normalizeWhitespace(source)
      for (let start = 0; start + WINDOW <= normalized.length; start++) {
        const window = normalized.slice(start, start + WINDOW)
        if (publicWindows.has(window)) continue
        const prev = owner.get(window)
        if (prev === undefined) owner.set(window, index)
        else if (prev !== index) owner.set(window, -2)
      }
    }
  })

  windowCache = new Set(
    [...owner.entries()].filter(([, index]) => index >= 0).map(([window]) => window),
  )
  return windowCache
}

/** 任务电池的任务 id（含 sealed），小写缓存。 */
let suiteIdCache: ReadonlySet<string> | undefined

/**
 * 任务 id 是**基准标识符**，不进公开面减除：`renderTaskPrompt` 从不渲染 id，
 * 它既没有「公开引用」的正当情形，也不该出现在任何交付的 Harness 内容里。
 */
function suiteSpecificIds(): ReadonlySet<string> {
  if (!suiteIdCache) {
    suiteIdCache = new Set(loadPerformanceTasks({ pool: 'all' }).map((t) => t.id.toLowerCase()))
  }
  return suiteIdCache
}

/**
 * 按 `[a-z0-9_-]` 划 token 计数：id 必须是独立 token，更长标识里的子串不算。
 * 大小写不敏感；中文与标点天然是分隔符。
 */
function countSuiteHits(delta: string): number {
  const ids = suiteSpecificIds()
  if (ids.size === 0) return 0
  let hits = 0
  for (const token of delta.toLowerCase().split(/[^a-z0-9_-]+/)) {
    if (ids.has(token)) hits++
  }
  return hits
}

/**
 * 只筛新增的行：`originalContent` 的行多重集合扣掉后剩下的 `newContent` 行。
 * 追加型教训提案因此不会把已接受的内容重筛一遍；原位修改的行算作新增。
 */
function addedLines(newContent: string, originalContent: string): string {
  if (!originalContent) return newContent
  const split = (text: string) => text.split(/\r?\n/)
  const remaining = new Map<string, number>()
  for (const line of split(originalContent)) {
    remaining.set(line, (remaining.get(line) ?? 0) + 1)
  }
  const added: string[] = []
  for (const line of split(newContent)) {
    const count = remaining.get(line) ?? 0
    if (count > 0) remaining.set(line, count - 1)
    else added.push(line)
  }
  return added.join('\n')
}

/** 会进入提示文本的目标：常驻 lessons 与 skill 正文。源码文件不在 D 的作用域内。 */
function isPromptTextFile(filePath: string): boolean {
  return filePath === LESSONS_FILE || filePath.startsWith('apps/cli/skills/')
}

/**
 * skill 文档用代码格式标注「示例」—— 围栏块与行内代码不算指令。
 *
 * 在**整份文件**上做遮蔽（保留行结构），再与原文做行差分：只看增量行会丢失
 * 「开围栏在未改动行上」的状态，进而把围栏块内的新行误当散文。
 * 未闭合的围栏按散文处理（保守）。
 */
function maskCodeSpans(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length))
}

export function screenProposalContent(
  newContent: string,
  originalContent: string,
  filePath: string,
): ScreenResult {
  const delta = addedLines(newContent, originalContent)
  const issues: ScreenIssue[] = []

  if (stripDangerousUnicode(delta) !== delta) {
    issues.push({ kind: 'hidden-unicode', count: 1 })
  }

  if (SecurityGate.redactCredentialLeak(delta) !== delta) {
    issues.push({ kind: 'credential-shape', count: 1 })
  }

  const normalized = normalizeWhitespace(delta)
  if (normalized.length >= WINDOW) {
    const windows = uniqueJudgeWindows()
    let hits = 0
    for (let start = 0; start + WINDOW <= normalized.length; start++) {
      if (windows.has(normalized.slice(start, start + WINDOW))) hits++
    }
    if (hits > 0) issues.push({ kind: 'judge-private-leak', count: hits })
  }

  const suiteHits = countSuiteHits(delta)
  if (suiteHits > 0) issues.push({ kind: 'suite-specific', count: suiteHits })

  if (isPromptTextFile(filePath)) {
    const promptText =
      filePath === LESSONS_FILE
        ? delta
        : addedLines(maskCodeSpans(newContent), maskCodeSpans(originalContent))
    if (SecurityGate.checkPromptInjection(promptText).blocked) {
      issues.push({ kind: 'prompt-injection', count: 1 })
    }
  }

  return { ok: issues.length === 0, issues }
}

/**
 * 渲染前探针：一段将写进 prompt-facing 教训文本的片段，是否过得了内容闸。
 * 与 {@link validateProposalContent} 同一套检查（空原内容）。producer 在渲染
 * `distinctTasks` 键列表与证据块前先问它 —— 会触发闸的内容不嵌入提示文本，
 * 只保留计数与收件箱指针（`signal-inbox.jsonl` 里仍有原文）。闸门本身仍原样
 * 保留为最终裁决，这里不放松任何一条规则。
 */
export function isLessonTextSafe(text: string): boolean {
  return screenProposalContent(text, '', LESSONS_FILE).ok
}

/**
 * 闸门入口：`null` = 通过；否则是**不含匹配文本**的拒绝原因。
 */
export function validateProposalContent(proposal: ScreenableProposal): string | null {
  const result = screenProposalContent(
    proposal.newContent,
    proposal.originalContent ?? '',
    proposal.filePath,
  )
  if (result.ok) return null
  const detail = result.issues.map((issue) => `${issue.kind} (${issue.count})`).join(', ')
  return `Content screen rejected: ${detail}`
}

/**
 * 外部 skill 安装的内容闸（SKILL-INJECT §7.5 / §10.3）：下载的 skill 正文
 * 会进入每次请求的提示文本，故写盘前过同一套确定性筛查（隐藏 Unicode / 凭据形状 /
 * 判题私有内容 / 基准任务 id / 提示注入；skill 正文的代码段按既有口径豁免注入检查）。
 * 用虚拟的 `apps/cli/skills/external/...` 路径让 D 检查生效（真实安装目录在
 * `~/.mipham/skills/`，不在 `isPromptTextFile` 作用域内）。`null` = 通过；
 * 否则只含类别与计数、不含匹配文本。
 */
export function validateExternalSkillContent(
  content: string,
  skillName = 'external-skill',
): string | null {
  const safe = skillName.replace(/[^A-Za-z0-9._-]+/g, '_') || 'external-skill'
  const result = screenProposalContent(content, '', `apps/cli/skills/external/${safe}.SKILL.md`)
  if (result.ok) return null
  const detail = result.issues.map((issue) => `${issue.kind} (${issue.count})`).join(', ')
  return `content screen rejected: ${detail}`
}

/**
 * P1b：声明组件必须与改动目标一致。
 *
 * `origin` 是提案的组件轴 —— 它决定归因、试用期与退休报表指向谁。声明 `rule`
 * 却改 lessons，会让这些下游读数全部指错对象；论文的 critic 也在评测前拒绝
 * 「声明的组件不是 diff 改的组件」。只约束有**唯一合法目标族**的来源：
 * `manual` / `integrate` 不声明组件，任意目标放行（不是漏检，是没有可对照的声明）。
 */
const ORIGIN_TARGETS: Partial<
  Record<CrsiProposalOrigin, { matches: (filePath: string) => boolean; want: string }>
> = {
  lessons: { matches: (p) => p === LESSONS_FILE, want: LESSONS_FILE },
  pending: { matches: (p) => p === LESSONS_FILE, want: LESSONS_FILE },
  crossover: { matches: (p) => p === LESSONS_FILE, want: LESSONS_FILE },
  rule: { matches: (p) => p === MANAGED_RULES_FILE, want: MANAGED_RULES_FILE },
  prose: { matches: isSkillFile, want: 'apps/cli/skills/<dir>/*.SKILL.md' },
  structural: {
    matches: isStructuralScopePath,
    want: 'apps/cli/skills/workflows/*.js or non-protected apps/cli/src/tools/**/*.ts',
  },
}

export function validateProposalOrigin(
  proposal: { filePath: string },
  origin?: CrsiProposalOrigin,
): string | null {
  if (!origin) return null
  const target = ORIGIN_TARGETS[origin]
  if (!target || target.matches(proposal.filePath)) return null
  return `Component mismatch: origin '${origin}' targets ${proposal.filePath}, but ${origin} proposals must target ${target.want}`
}
