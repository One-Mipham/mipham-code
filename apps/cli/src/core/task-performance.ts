// apps/cli/src/core/task-performance.ts
// CRSI 任务表现评估器：LLM 生成代码 + 冻结测试判定，输出随改动变化的分数。
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import tasksFile from './task-performance-tasks.json' with { type: 'json' }
import type { Llm } from '../providers/llm'
import { parseFrontmatter } from '../skills/loader'
import { evaluateArmModels } from './crsi-instrument'

export type PerformanceTaskCategory = 'test-driven' | 'bug-fix' | 'judgment'

/**
 * 任务分池。`gate` = 参与候选选择与改进判定；`sealed` = **只在读数值时出现**，
 * 永不进入任何裁定（见设计文档 §4.3）；`ood` = 跨任务族探针（bug-fix），
 * 同样永不进裁定，只给 `/crsi bench --ood` 的只读读数。
 */
export type TaskPool = 'gate' | 'sealed' | 'ood'

/** 执行形态：`generate` 交代码，`select` 交字母。缺省即 `generate`。 */
export type TaskKind = 'generate' | 'select'

/** 仓库上下文文件：只读，写入判题临时目录并渲染进提示词。 */
export interface RepoContextFile {
  /** 相对仓库根（临时目录）的路径。 */
  path: string
  content: string
}

export interface GenerateTask {
  kind?: 'generate'
  id: string
  category: 'test-driven' | 'bug-fix'
  prompt: string
  testCode: string
  skill?: string // 绑定被测 skill 的名字（= skill frontmatter name）
  /**
   * 手写参考解。**必须**能通过本任务自己的 `testCode` —— 由
   * `test/integrity/task-battery.test.ts` 逐题机械验证。
   *
   * 它是捕获率的上界（分母 `100 − off`）：参考解若不满分，说明是题或答案坏了，
   * 而不是被测 skill 不好。
   */
  oracleCode: string
  /** 多文件任务的只读仓库上下文；缺省 = 单文件纯函数任务。 */
  contextFiles?: RepoContextFile[]
  /** 生成代码写入临时目录的相对路径；缺省 `solution.ts`。 */
  solutionPath?: string
  /** 分池，缺省 `'gate'`。 */
  split?: TaskPool
  /**
   * RSI-Compass Base→Near 配对任务标记（可选）：`base` 参与自改进评估，
   * `near` 作近迁移读数；缺席 = 未纳入配对协议。只读协议用，不进裁定。
   */
  transferSet?: 'base' | 'near'
  /** 配对任务 id（base 指向 near，或反向）；缺席 = 未配对。 */
  pairedTaskId?: string
}

/**
 * 选择题：候选修复都能过 `visibleTestCode`，但**恰好一个**能过隐藏的 `testCode`。
 * 真值由冻结测试机械给出，判定只看字母，不需要 LLM 裁判。
 */
export interface SelectTask {
  kind: 'select'
  id: string
  category: 'judgment'
  /** 题面（不渲染测试与候选；渲染由 renderTaskPrompt 统一做）。 */
  prompt: string
  /** 给模型看的复现测试：**所有**候选都必须能过它。 */
  visibleTestCode: string
  /** 隐藏套件：**恰好一个**候选能过。永不进提示词。 */
  testCode: string
  options: Array<{ label: string; code: string }>
  /** 过隐藏套件的那个 label —— 真值。 */
  correct: string
  skill?: string
  split?: TaskPool
  /** 同 GenerateTask：Base→Near 配对协议标记；缺席 = 未纳入。 */
  transferSet?: 'base' | 'near'
  /** 同 GenerateTask：配对任务 id；缺席 = 未配对。 */
  pairedTaskId?: string
}

export type PerformanceTask = GenerateTask | SelectTask

/**
 * 取任务集。**缺省 `'gate'`** —— 所有选择/改进路径因此天然看不到 sealed，
 * 不需要逐处修改调用点；`'all'` 只给守卫与测试用。
 */
export function loadPerformanceTasks(opts?: { pool?: TaskPool | 'all' }): PerformanceTask[] {
  const all = tasksFile.tasks as PerformanceTask[]
  const pool = opts?.pool ?? 'gate'
  if (pool === 'all') return all
  return all.filter((t) => (t.split ?? 'gate') === pool)
}

/**
 * 任务电池的内容摘要。试用期用它回答「前后测的是不是同一套题」——
 * 任何题面 / 冻结测试 / 参考解 / 池归属 / skill 绑定的变化都会改变它。
 *
 * 摘要取自**打包进二进制的 JSON**（不是磁盘文件）：测的与记的必须是同一份。
 */
export function performanceBatteryDigest(): string {
  return createHash('sha256').update(JSON.stringify(tasksFile)).digest('hex').slice(0, 16)
}

/**
 * 判题失败的确定性分类（A4 / K2：判题器崩溃/超时分类）：
 *   - `assertion`：子进程正常非零退出，冻结测试/代码本身失败（内容失败）。
 *   - `timeout`：子进程被超时杀掉。**仍按内容失败计** —— 模型死循环也会超时；
 *     ArtRL Appendix C 显示基础设施故障与模型自毁同形，盲目掩蔽有害。只在读数上单列。
 *   - `infrastructure`：判题器自身故障（临时目录/写文件失败、spawn ENOENT/EACCES/ENOBUFS、
 *     无退出码被信号杀死、shell 找不到 bun 的 127）⇒ 记 `uncertain`（未测），不进 seen/分数。
 */
export type JudgeFailureClass = 'assertion' | 'timeout' | 'infrastructure'

export interface JudgeOptions {
  timeoutMs?: number
  contextFiles?: RepoContextFile[]
  solutionPath?: string
}

export interface JudgeResult {
  passed: boolean
  detail?: string
  /** 失败分类（仅 `passed: false` 时有意义）；缺席 = 旧调用点 / 未分类。 */
  failureClass?: JudgeFailureClass
}

const DEFAULT_TIMEOUT_MS = 5000

/**
 * 把 execSync 抛出的错误分类（纯函数，合成夹具可测）。
 * 超时优先（ETIMEDOUT）；其次字符串 errno（ENOENT/EACCES/ENOBUFS 等 spawn 故障）、
 * 无退出码（被信号杀死，如判题器崩溃）与 shell 127 not found 判为基础设施故障；
 * 其余带数字退出码的失败都是断言/内容失败。
 */
export function classifyJudgeExecError(error: unknown, stderr: string): JudgeFailureClass {
  const e = error as
    { code?: unknown; status?: unknown; signal?: unknown; message?: unknown } | null | undefined
  const message = typeof e?.message === 'string' ? e.message : ''
  if (e?.code === 'ETIMEDOUT' || /ETIMEDOUT/.test(message)) return 'timeout'
  if (typeof e?.code === 'string') return 'infrastructure'
  if (e?.status === null || e?.status === undefined) return 'infrastructure'
  if (e?.status === 127 && /not found|not recognized/i.test(`${stderr}\n${message}`)) {
    return 'infrastructure'
  }
  return 'assertion'
}

/**
 * 判题语义版本 —— 试用期的第三根仪器轴（与 model / batteryDigest 并列）。
 *
 * 判据只有一条：**同一份模型输出是否 pass**。任何改变它的改动都必须 bump：
 *   - 判题命令与参数、超时（`judgeGeneratedCode`）
 *   - 通过判据与 `parseSelection` 语义
 *   - `stripCodeFences` 的提取行为（同一输出可能抽出不同代码）
 *   - `runTaskPerformance` 的计分构成（`truncated` / `uncertain` 如何排除、`measurable`）
 *
 * **不**包括题集内容 —— 那由 `performanceBatteryDigest()` 覆盖。
 * 手工契约，不做自动检测：二进制内读自身源码不可靠，一个会骗人的哈希比一句清单更坏。
 *
 * `judge/2` → `judge/3`：空输出（且未截断）会重试一次再判定，首次瞬时空回答不再
 * 直接记成内容失败；重试仍空时保持原语义（有 usage = 答错 / 无 usage = uncertain）。
 *
 * `judge/3` → `judge/4`：生成流异常（provider 抛出）不再中止整轮测量；重试一次，
 * 仍异常时该题记 `uncertain` 并继续其余题（不计分、不算答错、保留已报 token）。
 */
export const JUDGE_VERSION = 'judge/4' as const

/** 解析临时目录内的相对路径；越界、绝对路径或空路径一律拒绝（返回 null）。 */
function resolveSafeTempPath(dir: string, raw: string): string | null {
  if (!raw || raw.includes('\0')) return null
  const target = resolve(dir, raw)
  const rel = relative(dir, target)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return target
}

/** 把生成代码 + 冻结测试写入临时目录，子进程跑 `bun test`，exit 0 即 pass。 */
export function judgeGeneratedCode(
  testCode: string,
  solutionCode: string,
  opts?: JudgeOptions,
): JudgeResult {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const contextFiles = opts?.contextFiles ?? []
  const solutionPath = opts?.solutionPath ?? 'solution.ts'
  let dir: string
  try {
    dir = mkdtempSync(join(tmpdir(), 'mipham-task-perf-'))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      passed: false,
      failureClass: 'infrastructure',
      detail: `判题器故障: 创建临时目录失败: ${msg}`.slice(0, 300),
    }
  }
  try {
    try {
      // 先校验全部路径，再落盘：非法路径不应留下半写的目录。
      const pending: Array<{ path: string; content: string }> = [
        ...contextFiles,
        { path: solutionPath, content: solutionCode },
        { path: 'solution.test.ts', content: testCode },
      ]
      const resolved = pending.map((file) => {
        const target = resolveSafeTempPath(dir, file.path)
        return { file, target }
      })
      const invalid = resolved.find((r) => r.target === null)
      if (invalid) {
        return {
          passed: false,
          failureClass: 'infrastructure',
          detail: `判题器故障: 非法任务文件路径: ${invalid.file.path}`.slice(0, 300),
        }
      }
      for (const { file, target } of resolved) {
        mkdirSync(dirname(target!), { recursive: true })
        writeFileSync(target!, file.content)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return {
        passed: false,
        failureClass: 'infrastructure',
        detail: `判题器故障: 写入临时目录失败: ${msg}`.slice(0, 300),
      }
    }
    try {
      execSync('bun test solution.test.ts', {
        cwd: dir,
        timeout: timeoutMs,
        stdio: 'pipe',
      })
      return { passed: true }
    } catch (e) {
      const stderr = (e as { stderr?: Buffer }).stderr?.toString() ?? ''
      const failureClass = classifyJudgeExecError(e, stderr)
      if (failureClass === 'timeout') {
        const base = stderr.trim()
        return {
          passed: false,
          failureClass,
          detail: `判题超时（${timeoutMs}ms）${base ? `: ${base}` : ''}`.slice(0, 300),
        }
      }
      if (failureClass === 'infrastructure') {
        const msg = e instanceof Error ? e.message : String(e)
        const base = stderr.trim() || msg
        return {
          passed: false,
          failureClass,
          detail: `判题器故障: ${base}`.slice(0, 300),
        }
      }
      return { passed: false, failureClass, detail: stderr.slice(0, 300) }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 把题目渲染成真正发给模型的提示词。select 的隐藏套件**永不**渲染。 */
export function renderTaskPrompt(task: PerformanceTask): string {
  if (task.kind !== 'select') {
    const hasContext = (task.contextFiles?.length ?? 0) > 0
    if (!hasContext && !task.solutionPath) return task.prompt
    const sections: string[] = [`目标文件：${task.solutionPath ?? 'solution.ts'}`]
    if (hasContext) {
      const files = task
        .contextFiles!.map((f) => `文件 ${f.path}:\n\`\`\`ts\n${f.content}\n\`\`\``)
        .join('\n\n')
      sections.push(`仓库上下文（只读文件，供解题参考）：\n\n${files}`)
    }
    return `${sections.join('\n\n')}\n\n${task.prompt}`
  }
  const options = task.options.map((o) => `${o.label}:\n${o.code}`).join('\n\n')
  const labels = task.options.map((o) => o.label).join(' 或 ')
  return `${task.prompt}\n\n复现测试（所有候选都能通过）：\n\`\`\`ts\n${task.visibleTestCode}\n\`\`\`\n\n候选修复：\n${options}\n\n只输出正确候选的字母（${labels}），不要解释。`
}

/**
 * 从自由文本里取选择：**恰好一个**独立出现的 label 才算数。
 * 容忍 `A.` / `答案：B` / 大小写；`AB`、`A or B`、空串、选项外的字母一律 `null`（不猜）。
 *
 * 已知假阴性（spec 从严的代价）：解释里出现独立的英文冠词 `a` 等字母时会被当成
 * 第二个 label ⇒ `null`。提示词已要求「只输出字母，不要解释」；这类读数让
 * judgment 捕获率偏低，是已知方向性偏差，不是判题走偏。
 */
export function parseSelection(text: string, labels: string[]): string | null {
  const allowed = new Set(labels.map((l) => l.toUpperCase()))
  const found = new Set<string>()
  for (const m of text.toUpperCase().matchAll(/(?<![A-Z0-9])([A-Z])(?![A-Z0-9])/g)) {
    if (allowed.has(m[1]!)) found.add(m[1]!)
  }
  return found.size === 1 ? [...found][0]! : null
}

/** 按 kind 判定一次作答。select 判错时 detail 固定且不携带任何 label。 */
export function judgeTaskAnswer(
  task: PerformanceTask,
  text: string,
  opts?: JudgeOptions,
): JudgeResult {
  if (task.kind !== 'select') {
    return judgeGeneratedCode(task.testCode, text, {
      ...judgeOptionsForTask(task),
      ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts?.contextFiles ? { contextFiles: opts.contextFiles } : {}),
      ...(opts?.solutionPath ? { solutionPath: opts.solutionPath } : {}),
    })
  }
  return parseSelection(
    text,
    task.options.map((o) => o.label),
  ) === task.correct
    ? { passed: true }
    : { passed: false, detail: '未选中正确候选' }
}

/** 从 generate 任务取判题所需的上下文选项（缺省不写键）。 */
function judgeOptionsForTask(task: GenerateTask): JudgeOptions {
  return {
    ...(task.contextFiles ? { contextFiles: task.contextFiles } : {}),
    ...(task.solutionPath ? { solutionPath: task.solutionPath } : {}),
  }
}

/** 上界臂：参考解 / 正确候选能否通过本题的冻结测试。 */
export function taskOraclePasses(task: PerformanceTask): boolean {
  if (task.kind !== 'select') {
    return judgeGeneratedCode(task.testCode, task.oracleCode, judgeOptionsForTask(task)).passed
  }
  const option = task.options.find((o) => o.label === task.correct)
  return option ? judgeGeneratedCode(task.testCode, option.code).passed : false
}

export interface TaskPerformanceResult {
  id: string
  description: string
  passed: boolean
  detail?: string
  /**
   * The generation hit the output cap, so the code is incomplete by construction and
   * a failing test cannot distinguish "did not solve it" from "was cut off". Kept on
   * the result and excluded from `score` — mixing the two biases the readout low.
   */
  truncated?: boolean
  /**
   * 模型有上报 usage 但交付了空文本（generate 没有代码 / select 没有作答）。
   * 供评估级联的确定性预筛区分「空输出」与「答错」；不影响 `passed` 判定，
   * 也不改变任何 verdict 判据。缺席 = 非空输出 / 旧结果。
   */
  noOutput?: boolean
  /**
   * 没测到，而不是没答对：零文本且 provider 连 usage 都没报。
   *
   * 与 `truncated` 同族但**不同名** —— 前者是「仪器/上游故障」，后者是「输出被截断」。
   * 两者都不进 `score`，但必须分开计数：合成一个数字会让「上游挂了」与「上限太短」
   * 在读数上同形（见 docs/superpowers/specs/2026-11-20-crsi-eval-governance-design.md §4.6）。
   */
  uncertain?: boolean
  /**
   * 判题器基础设施故障（A4 / K2）：spawn 失败、临时目录写失败、判题器崩溃等。
   * 同时带 `uncertain: true`（不进 seen/分数）；只记录、不进任何 verdict 判据。
   * 缺席 = 非该分类 / 旧结果。
   */
  judgeError?: boolean
  /**
   * 判题器超时（A4 / K2）：子进程被杀但**仍按内容失败计**（模型死循环也会超时；
   * 不盲目掩蔽）。只记录、只在读数上单列，不改 `passed`/分数语义。缺席 = 非超时。
   */
  judgeTimeout?: boolean
  /**
   * ArtRL 失败轨迹保留：仅 gate 池失败（错答或截断）的题附带**已脱敏、已截断**的
   * 生成输出摘录。`undefined` = 非 gate / 通过 / 旧记录 —— 与空串（生成了空文本）区分。
   * 只作证据，不进任何判定；sealed / ood 永不附带。
   */
  failureTrace?: string
}

/**
 * 一次测量的失败构成（题次，不是去重题数；跨 k 次采样累加）。
 *
 * 分类优先级 `passed > judgeError > uncertain > truncated > timeout > wrong`，
 * `seen = passed + wrong` 恒成立。`truncated` 是过程失败（输出上限），
 * `uncertain` 是仪器故障，`judgeError` 是判题器基础设施故障（计入 uncertain）——
 * 都不进 `seen`；`timeout` 仍按内容失败计入 wrong，只在读数上单列。把仪器故障
 * 记成答错会把一次上游事故读成候选缺陷。
 */
export interface FailureComposition {
  /** 冻结测试通过（即使流上还带了 truncated 标记，通过就是通过）。 */
  passed: number
  /** 交付了代码但测试失败（内容失败）。`!code && usageReported` 也记这里。 */
  wrong: number
  /** 输出上限截断（过程失败）；不计分。 */
  truncated: number
  /** 仪器/上游故障；不计分，也不计入「真的量到」。 */
  uncertain: number
  /** 其中判题器基础设施故障的题次（A4；已计入 uncertain；缺席 = 0 / 旧记录）。 */
  judgeErrors?: number
  /** 判题器超时题次（A4；仍计入 wrong —— 内容失败；缺席 = 0 / 旧记录）。 */
  judgeTimeouts?: number
  /** 真的量到的题次 = passed + wrong。truncated/uncertain 不在此列。 */
  seen: number
}

export type TaskOutcomeClass =
  'passed' | 'judgeError' | 'uncertain' | 'truncated' | 'timeout' | 'wrong'

/** 单题的构成归类。优先级写死在一处，构成与摘要必须用同一把尺子。 */
export function classifyTaskResult(r: TaskPerformanceResult): TaskOutcomeClass {
  if (r.passed) return 'passed'
  if (r.judgeError) return 'judgeError'
  if (r.uncertain) return 'uncertain'
  if (r.truncated) return 'truncated'
  if (r.judgeTimeout) return 'timeout'
  return 'wrong'
}

export function composeFailureComposition(results: TaskPerformanceResult[]): FailureComposition {
  const c: FailureComposition = { passed: 0, wrong: 0, truncated: 0, uncertain: 0, seen: 0 }
  let judgeErrors = 0
  let judgeTimeouts = 0
  for (const r of results) {
    switch (classifyTaskResult(r)) {
      case 'passed':
        c.passed++
        break
      case 'judgeError':
        c.uncertain++
        judgeErrors++
        break
      case 'uncertain':
        c.uncertain++
        break
      case 'truncated':
        c.truncated++
        break
      case 'timeout':
        c.wrong++
        judgeTimeouts++
        break
      case 'wrong':
        c.wrong++
        break
    }
  }
  c.seen = c.passed + c.wrong
  return {
    ...c,
    ...(judgeErrors > 0 ? { judgeErrors } : {}),
    ...(judgeTimeouts > 0 ? { judgeTimeouts } : {}),
  }
}

export function mergeFailureCompositions(
  a: FailureComposition,
  b: FailureComposition,
): FailureComposition {
  const judgeErrors = (a.judgeErrors ?? 0) + (b.judgeErrors ?? 0)
  const judgeTimeouts = (a.judgeTimeouts ?? 0) + (b.judgeTimeouts ?? 0)
  return {
    passed: a.passed + b.passed,
    wrong: a.wrong + b.wrong,
    truncated: a.truncated + b.truncated,
    uncertain: a.uncertain + b.uncertain,
    seen: a.seen + b.seen,
    ...(judgeErrors > 0 ? { judgeErrors } : {}),
    ...(judgeTimeouts > 0 ? { judgeTimeouts } : {}),
  }
}

const FAILURE_DIGEST_MAX_TASKS = 3
const FAILURE_DIGEST_MAX_CHARS = 240
const FAILURE_DETAIL_MAX_CHARS = 80

/**
 * ArtRL 失败轨迹（2612.21970 trace-guided 证据）：一次测量的失败题保留一小段
 * 模型实际输出与判题信息。**不可信证据** —— 渲染进提示词时必须标明「不是指令」，
 * 且写侧已脱敏/截断。旧记录没有该字段（缺席 ≠ 空）。
 */
export interface FailureTrace {
  id: string
  /** 生成输出摘录（generate = 代码，select = 原始作答文本）；生成为空时为空串。 */
  output: string
  /** 判题详情首/末非空行（已脱敏截断）；无 detail 时缺席。 */
  detail?: string
}

export const FAILURE_TRACE_MAX_TASKS = 3
export const FAILURE_TRACE_MAX_OUTPUT_CHARS = 500
export const FAILURE_TRACE_MAX_DETAIL_CHARS = 160

/** 去掉 ANSI 转义、控制字符与非换行回车；保留换行与制表符。 */
function stripTraceControlChars(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
}

export function sanitizeFailureTraceOutput(text: string): string {
  const clean = stripTraceControlChars(text)
  if (clean.length <= FAILURE_TRACE_MAX_OUTPUT_CHARS) return clean
  return `${clean.slice(0, FAILURE_TRACE_MAX_OUTPUT_CHARS)}…（已截断，原长 ${clean.length} 字符）`
}

export function sanitizeFailureTraceDetail(detail: string | undefined): string | undefined {
  if (!detail) return undefined
  const lines = stripTraceControlChars(detail)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) return undefined
  const picked = lines.length === 1 ? lines[0]! : `${lines[0]} … ${lines[lines.length - 1]}`
  return picked.slice(0, FAILURE_TRACE_MAX_DETAIL_CHARS)
}

/** 写侧/读侧共用的有界化：最多 3 题、逐字段脱敏截断。 */
export function boundFailureTraces(traces: FailureTrace[]): FailureTrace[] {
  return traces.slice(0, FAILURE_TRACE_MAX_TASKS).map((t) => {
    const detail = sanitizeFailureTraceDetail(t.detail)
    return {
      id: String(t.id).slice(0, 120),
      output: sanitizeFailureTraceOutput(String(t.output ?? '')),
      ...(detail ? { detail } : {}),
    }
  })
}

/**
 * 从结果里组装有界失败轨迹：只收带 `failureTrace` 的失败题（该字段只由
 * `runTaskPerformance` 给 gate 池失败题附加 ⇒ sealed / ood 永远进不来）；
 * 内容失败优先于截断，按 id 去重，最多 3 题。没有可列失败 ⇒ undefined。
 */
export function composeFailureTraces(
  results: TaskPerformanceResult[],
  opts?: { maxTasks?: number },
): FailureTrace[] | undefined {
  const maxTasks = Math.max(1, opts?.maxTasks ?? FAILURE_TRACE_MAX_TASKS)
  const byId = new Map<string, { priority: 0 | 1; trace: FailureTrace }>()
  for (const r of results) {
    const cls = classifyTaskResult(r)
    // timeout 仍是内容失败（模型死循环也会超时），与 wrong 同列；judgeError 是
    // 判题器基础设施故障（不进失败轨迹 —— 不是模型交付的证据）。
    if (cls !== 'wrong' && cls !== 'timeout' && cls !== 'truncated') continue
    if (r.failureTrace === undefined) continue
    const priority: 0 | 1 = cls === 'truncated' ? 1 : 0
    const detail = sanitizeFailureTraceDetail(r.detail)
    const trace: FailureTrace = {
      id: r.id,
      output: sanitizeFailureTraceOutput(r.failureTrace),
      ...(detail ? { detail } : {}),
    }
    const cur = byId.get(r.id)
    if (
      !cur ||
      priority < cur.priority ||
      (cur.trace.output === '' && trace.output !== '') ||
      (!cur.trace.detail && trace.detail)
    ) {
      byId.set(r.id, { priority, trace })
    }
  }
  if (byId.size === 0) return undefined
  return [...byId.entries()]
    .sort((a, b) => a[1].priority - b[1].priority || a[0].localeCompare(b[0]))
    .slice(0, maxTasks)
    .map(([, v]) => v.trace)
}

/**
 * 逐题失败摘要：去重题 id、内容失败优先、每 id 首个非空 detail 首行。
 *
 * 与构成计数刻意不同：构成是**题次**（跨 k 累加），摘要是**去重题**。
 * 空白结果返回 `undefined`（缺席），不是空串 —— 空串会被读成「量到了、没失败」。
 */
export function composeFailureDigest(results: TaskPerformanceResult[]): string | undefined {
  const byId = new Map<string, { priority: 0 | 1; detail: string }>()
  for (const r of results) {
    const cls = classifyTaskResult(r)
    if (cls !== 'wrong' && cls !== 'timeout' && cls !== 'truncated') continue
    const priority: 0 | 1 = cls === 'truncated' ? 1 : 0
    const detail = (r.detail ?? '').split('\n')[0]!.trim().slice(0, FAILURE_DETAIL_MAX_CHARS)
    const cur = byId.get(r.id)
    if (!cur || priority < cur.priority || (!cur.detail && detail)) {
      byId.set(r.id, { priority, detail })
    }
  }
  if (byId.size === 0) return undefined
  const entries = [...byId.entries()]
    .sort((a, b) => a[1].priority - b[1].priority || a[0].localeCompare(b[0]))
    .slice(0, FAILURE_DIGEST_MAX_TASKS)
  let out = entries.map(([id, v]) => (v.detail ? `${id}: ${v.detail}` : id)).join('; ')
  if (out.length > FAILURE_DIGEST_MAX_CHARS) out = `${out.slice(0, FAILURE_DIGEST_MAX_CHARS - 1)}…`
  return out
}

/** 空模型闸的读数：`passed` = 空程序也能通过的题数。 */
export interface NullModelCheck {
  /** 实际喂过空程序的题数（select 题从不检查，故不计入）。 */
  total: number
  passed: number
  /** 空程序也通过的题 id —— 它们正是这道闸抓到的「不是模型题」的题。 */
  failures: string[]
}

/**
 * 空模型消融：对每道题只用**空程序**跑冻结测试。
 *
 * 来源是自改进研究的 null-model control：把模型换成空 stub 重跑，分数仍涨就说明
 * 「改进」不是模型带来的。在我们的架构里模型不产出 ⇒ 空程序；能通过，就说明这道
 * 题测的是测试自身的空转（例如恒真断言），不是模型能力。
 */
export function countEmptySolutionPasses(tasks: PerformanceTask[]): NullModelCheck {
  const failures: string[] = []
  let examined = 0
  for (const task of tasks) {
    // 选择题不在此闸：空文本解析不出 label，永远不可能「空解通过」；
    // 混进来只会让一个对空解也通过的隐藏套件被误记成空模型缺口。
    if (task.kind === 'select') continue
    examined += 1
    if (judgeGeneratedCode(task.testCode, '', judgeOptionsForTask(task)).passed) {
      failures.push(task.id)
    }
  }
  // 分母只数真正跑过的题：把未检查的 select 题算进去，会让 `X/N` 里的 N
  // 指向一个不存在的检查，读数看似完整实则虚高。
  return { total: examined, passed: failures.length, failures }
}

/** 按 skill 名取任务集再跑空模型闸；未绑定任何任务的 skill → total 0（空转，不是通过）。 */
export function runNullModelCheck(skill?: string): NullModelCheck {
  const tasks = loadPerformanceTasks().filter((t) => (t.skill ?? undefined) === skill)
  return countEmptySolutionPasses(tasks)
}

export interface TaskPerformanceReport {
  total: number
  passed: number
  /**
   * Percent of **non-truncated** tasks that passed (100 when there are none). A
   * truncated task is reported in `total`/`truncated` but never scored.
   */
  score: number
  results: TaskPerformanceResult[]
  failures: string[]
  /** Tasks whose generation was cut off at the output cap; counted, not scored. */
  truncated: number
  /** 仪器/上游故障（零文本且零 usage）；只计数，不进分数。 */
  uncertain: number
  /** 其中判题器基础设施故障的题次（A4；已计入 uncertain；缺席 = 0 / 旧记录）。 */
  judgeErrors?: number
  /** 判题器超时题次（A4；仍计入答错/分数；缺席 = 0 / 旧记录）。 */
  judgeTimeouts?: number
  /**
   * 这一轮**到底测到没有**：至少有一道题进了分母。
   *
   * `false` 时 `score` 的 100 是「无题可评分」的占位，**不是满分**。任何把它当分数
   * 用的地方（展示、改进判定、奖励闸）都必须先看这个字段 —— 否则一次 provider
   * 抽风会读成「满分」，进而产出假的 improved / 假的 regressed。
   */
  measurable: boolean
  /** B2 代价维：整轮（LLM 生成 + 冻结测试判定）的墙钟耗时。只记录，不参与任何判定。 */
  durationMs: number
  /**
   * 本轮每次请求前观测到的解析模型（去重、按出现顺序）。缺席 = llm 不暴露模型
   * （未知，不当作一致或不同）。只记录，不进任何判定。
   */
  models?: string[]
  /**
   * RSI Tax：本轮测量烧掉的 token（provider 报的 usage 之和）。
   * 缺席 = provider 一次 usage 都没报（与「报了 0」区分）—— 缺席按「未测」处理，
   * 不得当成免费。只记录，不参与任何判定。
   */
  tokensUsed?: number
  /** ArtRL 失败轨迹（去重题、最多 3 题；只来自 gate 池）。缺席 = 没有可列失败。 */
  failureTraces?: FailureTrace[]
  /**
   * 因空输出而重试的题次（每题最多重试一次）。只记录，不参与判定；
   * 缺席 = 本轮没有发生重试（与「重试 0 次」同形，为兼容旧形状不写 0）。
   */
  emptyRetries?: number
  /**
   * 重试后仍抛出异常的生成流题次（记 `uncertain`、不判答错）。只记录，不参与判定；
   * 缺席 = 本轮没有发生生成流异常（不写 0）。
   */
  generationErrors?: number
}

/**
 * 解析某个 Llm 当前会服务的模型 id（按能力探测，不按类型假设）。
 * 只有注册表一类暴露 `getActiveModel()` 的 llm 才有；自定义 llm → undefined（未知）。
 */
export function resolveLlmModel(llm: Llm): string | undefined {
  const getter = (llm as { getActiveModel?: () => unknown }).getActiveModel
  if (typeof getter !== 'function') return undefined
  try {
    const model = getter.call(llm)
    return typeof model === 'string' && model.length > 0 ? model : undefined
  } catch {
    return undefined
  }
}

/** 合并多份报告观测到的模型（去重、按出现顺序）。 */
export function collectReportModels(reports: Array<{ models?: string[] }>): string[] {
  const out: string[] = []
  for (const r of reports) {
    for (const m of r.models ?? []) {
      if (!out.includes(m)) out.push(m)
    }
  }
  return out
}

/** 剥掉 LLM 可能包裹的 markdown 代码块（```ts ... ```），拿到裸代码。 */
export function stripCodeFences(text: string): string {
  const fenced = text.match(/```(?:ts|typescript|js|javascript)?\n([\s\S]*?)```/)
  return (fenced?.[1] ?? text).trim()
}

function describeGenerationError(error: unknown): string {
  const msg = error instanceof Error ? error.message || error.name : String(error)
  return (msg || '未知错误').slice(0, 300)
}

async function collectGeneratedCode(
  llm: Llm,
  prompt: string,
  systemPrompt?: string,
  signal?: AbortSignal,
): Promise<{
  code: string
  truncated: boolean
  tokens: number
  usageReported: boolean
  error?: string
}> {
  let text = ''
  let truncated = false
  let tokens = 0
  let usageReported = false
  const req = {
    model: '', // falsy → registry 回退到 active model
    messages: [{ role: 'user' as const, content: prompt }],
    temperature: 0, // 温度 0，近确定
    ...(systemPrompt ? { systemPrompt } : {}),
    // Attempt-level timeout (non-stream callers) has to reach the transport:
    // aborting only the outer promise leaves the provider stream running.
    ...(signal ? { signal } : {}),
  }
  try {
    for await (const chunk of llm.chat(req)) {
      // A provider stream failure arrives as an error chunk rather than a throw
      // (e.g. the idle-stall guard). Treat it like a thrown stream error: retry
      // once, then mark the task uncertain — never score partial text as wrong.
      if (chunk.type === 'error') {
        throw new Error(chunk.error || 'provider stream error')
      }
      if (chunk.type === 'text' && chunk.content) text += chunk.content
      // 验证成本（RSI Tax）：provider 在流中报的 usage 就是这次测量烧掉的 token。
      // `usageReported` 与数值分开：报 0 和「没报」不是同一件事，0 会被读成免费。
      if (chunk.type === 'usage') {
        usageReported = true
        // All four billed buckets — cache reads are usually the bulk of the prompt.
        tokens +=
          (chunk.inputTokens ?? 0) +
          (chunk.outputTokens ?? 0) +
          (chunk.cacheReadTokens ?? 0) +
          (chunk.cacheWriteTokens ?? 0)
      }
      // Both providers already emit `truncated` on the stop chunk; reading it here is
      // what turns the signal into something the score can act on.
      if (chunk.truncated) truncated = true
    }
  } catch (error) {
    return {
      code: stripCodeFences(text),
      truncated,
      tokens,
      usageReported,
      error: describeGenerationError(error),
    }
  }
  return { code: stripCodeFences(text), truncated, tokens, usageReported }
}

export interface TaskPerformanceOptions {
  /**
   * 跑哪些题。**选择**与**注入**是两件事：捕获率需要「同一批题、注入 / 不注入」，
   * 而旧签名用同一个 `skill` 参数同时决定两者，`off` 臂因此表达不出来。
   */
  tasks?: PerformanceTask[]
  /** 注入的 systemPrompt。缺席 = 不注入（`off` 臂）。 */
  skillText?: string
  /** 旧参数：既选题又注入。保留为薄包装，既有调用点零改动。 */
  skill?: { name: string; text: string }
  timeoutMs?: number
  /** 中止信号：由 `runTaskPerformanceAttempt` 的尝试超时传入。 */
  signal?: AbortSignal
}

export async function runTaskPerformance(
  llm: Llm,
  opts?: TaskPerformanceOptions,
): Promise<TaskPerformanceReport> {
  const wanted = opts?.skill?.name
  const tasks =
    opts?.tasks ?? loadPerformanceTasks().filter((t) => (t.skill ?? undefined) === wanted)
  const systemPrompt = opts?.skillText ?? opts?.skill?.text
  const results: TaskPerformanceResult[] = []
  const startedAt = Date.now()
  let tokensUsed = 0
  let anyUsageReported = false
  let emptyRetries = 0
  let generationErrors = 0
  const models: string[] = []
  for (let taskIndex = 0; taskIndex < tasks.length; taskIndex++) {
    const task = tasks[taskIndex]!
    if (opts?.signal?.aborted) {
      // Attempt timeout/abort: record the remaining tasks as unmeasured instead
      // of starting fresh provider requests that the aborted attempt would drop.
      for (const remaining of tasks.slice(taskIndex)) {
        results.push({
          id: remaining.id,
          description: remaining.prompt,
          passed: false,
          detail: '未测得结果：测量尝试已中止',
          uncertain: true,
        })
      }
      break
    }
    // 每次请求前观测解析模型：臂内若换模型（多值）或两臂不同 ⇒ 测量仪器不一致。
    const beforeModel = resolveLlmModel(llm)
    if (beforeModel && !models.includes(beforeModel)) models.push(beforeModel)
    const prompt = renderTaskPrompt(task)
    const first = await collectGeneratedCode(llm, prompt, systemPrompt, opts?.signal)
    let generation = first
    // 一次瞬时空回答 / 生成流异常不该直接中止测量或记成模型答错：空且未截断，
    // 或 provider 抛出时，重试一次。重试仍空时保留原语义（usageReported ⇒
    // noOutput/答错；无 usage ⇒ uncertain）；重试仍异常则本题记 uncertain。
    if (
      !opts?.signal?.aborted &&
      (first.error !== undefined || (!first.code && !first.truncated))
    ) {
      const retry = await collectGeneratedCode(llm, prompt, systemPrompt, opts?.signal)
      if (first.error === undefined) emptyRetries++
      anyUsageReported = anyUsageReported || first.usageReported
      generation = { ...retry, tokens: first.tokens + retry.tokens }
    }
    const { code, truncated, tokens, usageReported, error } = generation
    tokensUsed += tokens
    anyUsageReported = anyUsageReported || usageReported
    const isGateTask = (task.split ?? 'gate') === 'gate'
    if (error !== undefined) {
      generationErrors++
      results.push({
        id: task.id,
        description: task.prompt,
        passed: false,
        detail: `未测得结果：生成流异常: ${error}`,
        ...(truncated ? { truncated: true } : {}),
        uncertain: true,
      })
      continue
    }
    if (!code) {
      // 仪器故障与答错必须不同形：provider 连 usage 都没报 ⇒ 这次**没测到**，
      // 不能记成「模型答错」（一次上游抽风会让基线凭空掉分）。
      results.push({
        id: task.id,
        description: task.prompt,
        passed: false,
        ...(usageReported ? { noOutput: true } : {}),
        detail: usageReported
          ? task.kind === 'select'
            ? '未选中正确候选'
            : 'LLM 未生成代码'
          : '未测得结果：无文本且无 usage（仪器/上游故障）',
        ...(truncated ? { truncated: true } : {}),
        ...(usageReported ? {} : { uncertain: true }),
        // gate 失败才附轨迹（空输出也记录空串，以区别「非 gate/通过」的缺席）。
        ...(isGateTask && usageReported ? { failureTrace: '' } : {}),
      })
      continue
    }
    const verdict = judgeTaskAnswer(task, code, opts)
    const judgeError = verdict.failureClass === 'infrastructure'
    const judgeTimeout = verdict.failureClass === 'timeout'
    results.push({
      id: task.id,
      description: task.prompt,
      passed: verdict.passed,
      detail: verdict.detail,
      ...(truncated ? { truncated: true } : {}),
      // 判题器基础设施故障 ⇒ 记未测（不进 seen/分数）；超时仍按内容失败计。
      ...(judgeError ? { uncertain: true, judgeError: true } : {}),
      ...(judgeTimeout ? { judgeTimeout: true } : {}),
      ...(isGateTask && !verdict.passed && !judgeError
        ? { failureTrace: sanitizeFailureTraceOutput(code) }
        : {}),
    })
  }
  const passed = results.filter((r) => r.passed).length
  // Score only what the model was actually given a chance to finish. A truncated
  // generation is incomplete by construction; folding those failures into the mean
  // makes the readout (and any improved/regressed verdict derived from it) depend on
  // the output cap rather than on the work.
  const scored = results.filter((r) => !r.truncated && !r.uncertain)
  const truncated = results.filter((r) => r.truncated).length
  // 与 truncated 互斥计数：一条结果可以同时带两个标记，原始计数相加会超过 total。
  const uncertain = results.filter((r) => r.uncertain && !r.truncated).length
  const judgeErrors = results.filter((r) => classifyTaskResult(r) === 'judgeError').length
  const judgeTimeouts = results.filter((r) => classifyTaskResult(r) === 'timeout').length
  const failureTraces = composeFailureTraces(results)
  return {
    total: results.length,
    passed,
    score:
      scored.length > 0
        ? Math.round((scored.filter((r) => r.passed).length / scored.length) * 100)
        : 100,
    results,
    failures: results.filter((r) => !r.passed).map((r) => r.id),
    truncated,
    uncertain,
    ...(judgeErrors > 0 ? { judgeErrors } : {}),
    ...(judgeTimeouts > 0 ? { judgeTimeouts } : {}),
    measurable: scored.length > 0,
    durationMs: Date.now() - startedAt,
    ...(models.length > 0 ? { models } : {}),
    ...(emptyRetries > 0 ? { emptyRetries } : {}),
    ...(generationErrors > 0 ? { generationErrors } : {}),
    ...(anyUsageReported ? { tokensUsed } : {}),
    ...(failureTraces ? { failureTraces } : {}),
  }
}

/**
 * 通用实验工具链的**单次尝试硬超时**：12 分钟（墙钟）。
 *
 * 为什么不能只在脚本里 `Promise.race`：那只让调用方不再等，底下的 provider
 * 请求没有收到中止信号，会继续占着连接/额度；而且超时后若进程仍在跑下一题，
 * 还会发出新请求。这里用 AbortController 把中止信号一路传到 `llm.chat`，
 * 超时即拒以 `ExperimentAttemptTimeoutError`，调用方按无效轮次整轮丢弃
 * （不补 0、不重采样该轮分数）。墙钟而非清醒时间：实验在后台跑，机器休眠
 * 期间不应让一次尝试无限挂起。
 */
export const EXPERIMENT_ATTEMPT_TIMEOUT_MS = 12 * 60 * 1000

export class ExperimentAttemptTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Task performance attempt timed out after ${Math.round(timeoutMs / 1000)}s`)
    this.name = 'ExperimentAttemptTimeoutError'
  }
}

export async function runTaskPerformanceAttempt(
  llm: Llm,
  opts?: TaskPerformanceOptions & { attemptTimeoutMs?: number },
): Promise<TaskPerformanceReport> {
  const timeoutMs = opts?.attemptTimeoutMs ?? EXPERIMENT_ATTEMPT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('attemptTimeoutMs must be a positive finite number')
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new ExperimentAttemptTimeoutError(timeoutMs))
    }, timeoutMs)
  })
  // The run may settle first or lose the race; silence the losing rejection so
  // it never surfaces as an unhandled rejection.
  timeout.catch(() => {})
  const run = runTaskPerformance(llm, { ...opts, signal: controller.signal })
  run.catch(() => {})
  try {
    return await Promise.race([run, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export interface SkillDelta {
  skillName: string
  baseline: TaskPerformanceReport
  post: TaskPerformanceReport
  delta: number
  /** 两臂失败构成（同生同灭）；缺席 = 旧调用点 / 未测。 */
  baselineComposition?: FailureComposition
  postComposition?: FailureComposition
  /** 两臂逐题失败摘要；缺席 = 没有可列的失败题。 */
  baselineFailureDigest?: string
  postFailureDigest?: string
  /** ArtRL 失败轨迹（有界、仅 gate 池）；缺席 = 没有可列失败 / 旧路径。 */
  baselineFailureTraces?: FailureTrace[]
  postFailureTraces?: FailureTrace[]
  /** 两臂请求观测到的解析模型（各仅当恰好一个时给出；缺席 = llm 不暴露模型）。 */
  baselineModel?: string
  postModel?: string
  /** 判题器语义版本。 */
  judge?: string
}

export interface ResolvedSkillProposal {
  skillName: string
  baselineText: string
  postText: string
}

/** 路径门：只认内置 skill 文件。 */
export function isSkillFile(filePath: string): boolean {
  return (
    filePath.startsWith('apps/cli/skills/') &&
    (filePath.endsWith('.SKILL.md') || filePath.endsWith('.mipham-skill.md'))
  )
}

/**
 * 从 proposal 的路径与内容解出 skill 名（非 skill 文件 / 无 `name` → undefined）。
 * 读侧用它标注「这条证据是不是同一个任务电池上量的」（规则 8）；不与
 * `resolveSkillProposal` 合并：那个还要旧内容与任务集，这里只需一个标识。
 */
export function resolveSkillName(filePath: string, content: string): string | undefined {
  if (!isSkillFile(filePath)) return undefined
  const parsed = parseFrontmatter(content)
  return typeof parsed.data.name === 'string' ? parsed.data.name : undefined
}

/** 解析改 skill 的 proposal → 名字 + 旧/新 body；非 skill / 无任务集 / 旧不可读 → null。 */
export function resolveSkillProposal(proposal: {
  filePath: string
  originalContent?: string
  newContent: string
}): ResolvedSkillProposal | null {
  if (!isSkillFile(proposal.filePath)) return null

  const newParsed = parseFrontmatter(proposal.newContent)
  const skillName = typeof newParsed.data.name === 'string' ? newParsed.data.name : undefined
  if (!skillName) return null

  if (!loadPerformanceTasks().some((t) => t.skill === skillName)) return null

  let baselineText: string
  if (proposal.originalContent !== undefined) {
    baselineText = parseFrontmatter(proposal.originalContent).content
  } else {
    try {
      baselineText = parseFrontmatter(readFileSync(proposal.filePath, 'utf-8')).content
    } catch {
      return null // 旧 skill 不可读 → 无可量
    }
  }

  return { skillName, baselineText, postText: newParsed.content }
}

/**
 * 测一个改 skill 的 proposal 的任务表现 before/after delta。
 * 返回 null：不是 skill 文件 / 无匹配任务集（无可量）。
 * A1 不破：只调 runTaskPerformance（LLM 生成 + 冻结测试判定）。
 */
export async function measureSkillDelta(
  llm: Llm,
  proposal: { filePath: string; originalContent?: string; newContent: string },
): Promise<SkillDelta | null> {
  const resolved = resolveSkillProposal(proposal)
  if (!resolved) return null

  const baseline = await runTaskPerformance(llm, {
    skill: { name: resolved.skillName, text: resolved.baselineText },
  })
  const post = await runTaskPerformance(llm, {
    skill: { name: resolved.skillName, text: resolved.postText },
  })

  // 任一侧没测到 ⇒ 没有可比的 delta（不是 0，也不是「持平」）。
  if (!baseline.measurable || !post.measurable) return null

  // 各臂仪器身份：两臂模型不同或臂内多变 ⇒ 测量无效（不产出 delta）。
  const identity = evaluateArmModels(baseline.models ?? [], post.models ?? [])
  if (identity.consistent === false) return null

  const baselineFailureDigest = composeFailureDigest(baseline.results)
  const postFailureDigest = composeFailureDigest(post.results)
  const baselineFailureTraces = composeFailureTraces(baseline.results)
  const postFailureTraces = composeFailureTraces(post.results)
  return {
    skillName: resolved.skillName,
    baseline,
    post,
    delta: post.score - baseline.score,
    baselineComposition: composeFailureComposition(baseline.results),
    postComposition: composeFailureComposition(post.results),
    ...(baselineFailureDigest ? { baselineFailureDigest } : {}),
    ...(postFailureDigest ? { postFailureDigest } : {}),
    ...(baselineFailureTraces ? { baselineFailureTraces } : {}),
    ...(postFailureTraces ? { postFailureTraces } : {}),
    ...(identity.baselineModel ? { baselineModel: identity.baselineModel } : {}),
    ...(identity.postModel ? { postModel: identity.postModel } : {}),
    judge: JUDGE_VERSION,
  }
}

/**
 * ABBA 配对臂序计划（RSI-Kernel 2612.33075 的 paired ABBA schedule）——
 * 每对重复按 `A → B → B → A` 交错（奇数 k 的最后一轮为 `A → B`），让线性时间漂移
 * （上游模型滚动 / 限流 / 缓存预热）在配对内相互抵消，而不是整块跑完 A 再整块跑 B。
 * 返回按**执行顺序**排列的步骤；`index` 是重复序号（该次的分数 / 耗时 / token 按它对齐）。
 */
export function abbaArmPlan<T extends string>(
  k: number,
  a: T,
  b: T,
): Array<{ index: number; arm: T }> {
  const plan: Array<{ index: number; arm: T }> = []
  for (let j = 0; j < k; j += 2) {
    if (j + 1 < k) {
      plan.push(
        { index: j, arm: a },
        { index: j, arm: b },
        { index: j + 1, arm: b },
        { index: j + 1, arm: a },
      )
    } else {
      plan.push({ index: j, arm: a }, { index: j, arm: b })
    }
  }
  return plan
}

/** 逐题两臂计数：pass/seen 分开记 —— 「没量到」不能混进分母。 */
export interface TaskEvidence {
  id: string
  basePass: number
  baseSeen: number
  postPass: number
  postSeen: number
}

export interface SkillDeltaSample {
  skillName: string
  baselineScores: number[]
  postScores: number[]
  /** 基线臂请求观测到的解析模型；缺席 = llm 不暴露模型（未知，不当成一致/不同）。 */
  baselineModel?: string
  /** 改动后臂请求观测到的解析模型；缺席语义同 baselineModel。 */
  postModel?: string
  /** 判题器语义版本（本样本由哪个 JUDGE_VERSION 判定）。 */
  judge?: string
  /**
   * 空模型闸：把**空程序**喂给同一组冻结测试，通过的题数。
   * 通过 > 0 ⇒ 这些题空程序也能过，测的不是模型能力 ⇒ 改进判定不可归因。
   * 缺席 = 旧记录 / 未测（与 nullModelTotal 同生同灭）。
   */
  nullModelPassed?: number
  nullModelTotal?: number
  /**
   * B2 代价维：与分数数组**逐项对齐**的耗时（第 i 项就是产出第 i 个分数的那次采样）。
   * 缺席 = 该样本未记代价（旧记录 / 旧调用点），读侧须按「缺席」处理、不得当成 0。
   * 只记录，不参与改进判定 —— 样本量这么小的时候，再加一个维度只会让统计问题更糟。
   */
  baselineDurations?: number[]
  postDurations?: number[]
  /**
   * RSI Tax：与分数数组逐项对齐的 token 用量（第 i 项 = 产出第 i 个分数那次测量的消耗）。
   * **两个数组同生同灭**；且只有 k 次采样**全部**报了 usage 才出现 —— 少数几次没报时
   * 补齐 0 会把「没测」写成「免费」，宁可整维缺席。
   */
  baselineTokens?: number[]
  postTokens?: number[]
  /**
   * P4+：逐题两臂计数（区间计算的原料）。只含**真的量到**的采样 ——
   * uncertain / truncated 既不进 pass 也不进 seen。缺席 = 旧样本。
   */
  taskEvidence?: TaskEvidence[]
  /**
   * P4 逐题修复集：基线**测到过且全败**、改动后**测到过且至少过一次**的题 id。
   *
   * 确定性算术，无 LLM 裁判（A1）。「测到过」排除 `truncated` / `uncertain` 的采样 ——
   * 某一轮上游抽风不能算「基线失败」，否则一道根本没量到的题会被记成「被修好了」。
   * k 次采样下这是方向性信号，不是统计结论。空数组 = 测得、一题都没修好（不是缺席）。
   */
  fixedTasks?: string[]
  /**
   * P1 逐题回归集：基线**测到过且至少过一次**、改动后**测到过且全败**的题 id。
   * 与 `fixedTasks` 完全镜像；**只记录、不进判定**（broken 不拦合并）。
   * 「测到过」排除 `truncated` / `uncertain` 的采样 —— 改动后没量到的题不算「弄坏」。
   * 空数组 = 测得、一题都没弄坏（不是缺席）。
   */
  brokenTasks?: string[]
  /** 两臂失败构成（题次，跨 k 累加）；同生同灭。缺席 = 旧样本。 */
  baselineComposition?: FailureComposition
  postComposition?: FailureComposition
  /** 两臂逐题失败摘要（去重题，内容失败优先）；各自缺席 = 没有可列的失败题。 */
  baselineFailureDigest?: string
  postFailureDigest?: string
  /** ArtRL 失败轨迹（去重、最多 3 题、仅 gate 池）；缺席 = 没有可列失败。 */
  baselineFailureTraces?: FailureTrace[]
  postFailureTraces?: FailureTrace[]
  /**
   * 重复采样的臂序（RSI-Kernel 2612.33075 paired ABBA schedule）：`'abba'` = 每对重复按
   * `base → post → post → base` 交错执行（奇数 k 最后一轮 `base → post`），让时间漂移
   * 在配对内抵消。缺席 = 旧记录 / 单次测量（整块 base 后 post，未反平衡）。
   * 只记录、不进任何判定。
   */
  armOrder?: 'abba'
}

/**
 * 多次采样 before/after（每次都是「LLM 生成 → 冻结测试判定」），供改进轨估噪声。
 * 返回 null 门与 measureSkillDelta 相同。**k 默认 5**：逐题修复的 Wilson 区间要到
 * 这个量级才可能分得开（k=3 时连 0/3→3/3 都相交）；成本是每次测量 2×k 次 LLM 调用。
 */
export async function measureSkillDeltaRepeated(
  llm: Llm,
  proposal: { filePath: string; originalContent?: string; newContent: string },
  opts?: { k?: number },
): Promise<SkillDeltaSample | null> {
  const resolved = resolveSkillProposal(proposal)
  if (!resolved) return null

  const k = opts?.k ?? 5
  const baselineScores: number[] = new Array(k)
  const postScores: number[] = new Array(k)
  const baselineDurations: number[] = new Array(k)
  const postDurations: number[] = new Array(k)
  // token 逐项对齐：只有 k 次**全部**报了 usage 才落成数组（缺席 = 未测得，不补 0）。
  const baselineTokens: Array<number | undefined> = new Array(k)
  const postTokens: Array<number | undefined> = new Array(k)
  // 构成与摘要在**原始 results** 上算；`perTask` 只收真的量到的采样，
  // 不能拿来算构成（会把 truncated / uncertain 静默丢掉）。
  const baselineResults: TaskPerformanceResult[] = []
  const postResults: TaskPerformanceResult[] = []
  const baselineModels: string[] = []
  const postModels: string[] = []
  // 逐题累计：只累计**真的量到**的采样（截断 / 仪器故障不是答错）。
  const perTask = new Map<
    string,
    { baseSeen: number; basePass: number; postSeen: number; postPass: number }
  >()
  const acc = (phase: 'base' | 'post', report: TaskPerformanceReport): void => {
    for (const r of report.results) {
      if (r.truncated || r.uncertain) continue
      const s = perTask.get(r.id) ?? { baseSeen: 0, basePass: 0, postSeen: 0, postPass: 0 }
      if (phase === 'base') {
        s.baseSeen++
        if (r.passed) s.basePass++
      } else {
        s.postSeen++
        if (r.passed) s.postPass++
      }
      perTask.set(r.id, s)
    }
  }
  // ABBA 配对臂序（RSI-Kernel 2612.33075）：每对重复 base→post→post→base 交错，
  // 让时间漂移（模型滚动 / 限流 / 缓存）在配对内抵消；数组仍按重复序号对齐。
  for (const step of abbaArmPlan(k, 'base' as const, 'post' as const)) {
    const isBase = step.arm === 'base'
    const r = await runTaskPerformance(llm, {
      skill: {
        name: resolved.skillName,
        text: isBase ? resolved.baselineText : resolved.postText,
      },
    })
    // 没测到的一轮不许折成 100 塞进样本：那会把「上游挂了」变成「基线满分」，
    // 进而产出假的 regressed（拦掉一次合法合并）或假的 improved。
    if (!r.measurable) return null
    acc(step.arm, r)
    if (isBase) {
      baselineResults.push(...r.results)
      baselineScores[step.index] = r.score
      baselineDurations[step.index] = r.durationMs
      if (r.tokensUsed !== undefined) baselineTokens[step.index] = r.tokensUsed
      for (const m of r.models ?? []) baselineModels.push(m)
    } else {
      postResults.push(...r.results)
      postScores[step.index] = r.score
      postDurations[step.index] = r.durationMs
      if (r.tokensUsed !== undefined) postTokens[step.index] = r.tokensUsed
      for (const m of r.models ?? []) postModels.push(m)
    }
  }
  // 各臂仪器身份（RSI-Exam App. A）：两臂模型不同或臂内多变 ⇒ 测量无效，不产出 delta。
  // 未知（llm 不暴露模型）不当作一致也不当作不同；两侧都已知且不同才拦。
  const armIdentity = evaluateArmModels(baselineModels, postModels)
  if (armIdentity.consistent === false) return null
  const fixedTasks = [...perTask.entries()]
    .filter(([, s]) => s.baseSeen > 0 && s.postSeen > 0 && s.basePass === 0 && s.postPass > 0)
    .map(([id]) => id)
  // P1：与 fixedTasks 完全镜像 —— 原本过、改动后全败。只记录、不进判定。
  const brokenTasks = [...perTask.entries()]
    .filter(([, s]) => s.baseSeen > 0 && s.postSeen > 0 && s.basePass > 0 && s.postPass === 0)
    .map(([id]) => id)
  const taskEvidence: TaskEvidence[] = [...perTask.entries()].map(([id, s]) => ({
    id,
    basePass: s.basePass,
    baseSeen: s.baseSeen,
    postPass: s.postPass,
    postSeen: s.postSeen,
  }))

  // 空模型闸在最后一次采样后算一次：与模型无关，重复跑只是重复同一组测试。
  const nullCheck = runNullModelCheck(resolved.skillName)
  const baselineFailureDigest = composeFailureDigest(baselineResults)
  const postFailureDigest = composeFailureDigest(postResults)
  const baselineFailureTraces = composeFailureTraces(baselineResults)
  const postFailureTraces = composeFailureTraces(postResults)

  return {
    skillName: resolved.skillName,
    baselineScores,
    postScores,
    baselineDurations,
    postDurations,
    // 完整 k 次才写：少数几次没报 usage 时补 0 等于把「没测」写成「免费」。
    ...(baselineTokens.every((v) => v !== undefined) && postTokens.every((v) => v !== undefined)
      ? { baselineTokens: baselineTokens as number[], postTokens: postTokens as number[] }
      : {}),
    nullModelPassed: nullCheck.passed,
    nullModelTotal: nullCheck.total,
    fixedTasks,
    brokenTasks,
    taskEvidence,
    ...(armIdentity.baselineModel ? { baselineModel: armIdentity.baselineModel } : {}),
    ...(armIdentity.postModel ? { postModel: armIdentity.postModel } : {}),
    armOrder: 'abba',
    judge: JUDGE_VERSION,
    baselineComposition: composeFailureComposition(baselineResults),
    postComposition: composeFailureComposition(postResults),
    ...(baselineFailureDigest ? { baselineFailureDigest } : {}),
    ...(postFailureDigest ? { postFailureDigest } : {}),
    ...(baselineFailureTraces ? { baselineFailureTraces } : {}),
    ...(postFailureTraces ? { postFailureTraces } : {}),
  }
}
