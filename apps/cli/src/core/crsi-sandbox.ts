/**
 * CRSI Phase 3: Security Sandbox for Controlled Code Self-Modification
 *
 * Provides a safe execution environment where AI-generated code changes
 * are:
 *   1. Applied in an isolated git worktree (no effect on working tree)
 *   2. Validated against the full test suite
 *   3. Auto-rolled back on failure
 *   4. Gated by human approval before merging
 *
 * Architecture:
 *   AI proposes change → CrsiSandbox applies in worktree → runs tests →
 *   if pass → presents diff for human approval → if approved → merges
 *   if fail → auto-discards worktree → logs failure for CRSI learning
 */

import { execSync, type StdioOptions } from 'node:child_process'
import {
  mkdirSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { internalGitEnv } from '../shared/git-env'
import { join, resolve, sep, posix } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { LESSONS_FILE, MANAGED_RULES_FILE } from './crsi-producer'
import { miphamHome } from './paths.ts'

// ── Types ──

export interface CrsiModification {
  /** Unique ID for this modification attempt */
  id: string
  /** Human-readable description of what this change does */
  description: string
  /** The file path (relative to repo root) to modify */
  filePath: string
  /** The file content after modification */
  newContent: string
  /** The original file content (for rollback verification) */
  originalContent: string
  /** CRSI insight that triggered this modification */
  crsiInsightId?: string
  /** CRSI rule that generated this modification */
  crsiRuleId?: string
  /** Timestamp */
  timestamp: string
}

export interface CrsiModificationResult {
  modification: CrsiModification
  /** Whether the modification was applied successfully */
  applied: boolean
  /** Test results after applying the modification */
  testResult?: CrsiTestResult
  /** Git diff of the change */
  diff?: string
  /**
   * 单文件 diff（apply 时生成）。`runCrsiModification` 随后会把 `diff` 覆盖为
   * 整树 diff，其中含测试时重新生成的 `bundled-skills.ts`；尝试记忆要的是这一份。
   */
  fileDiff?: string
  /** Error message if something failed */
  error?: string
  /**
   * 奖励闸的附注：过闸，但闸本身**没有完整施加**时的可见声明。
   *
   * 目前唯一的来源是「rewardFn 不提供逐契约结果 ⇒ anchor 闸未施加」。
   * 不静默跳过 —— 沉默与「anchor 全绿」在外部读数上同形。
   */
  rewardNote?: string
  /**
   * 方向性 regret 的可见读数（GUARD 闸）：新破坏 / 新修复 / 仍未解决。
   * 过闸但两侧有数时必须出现 —— 否则「这次改动弄坏了什么」只有一个看不见的内部值。
   */
  regretNote?: string
  /** Current phase of the sandbox pipeline */
  phase:
    'pending' | 'applied' | 'testing' | 'passed' | 'failed' | 'approved' | 'merged' | 'rolled-back'
}

export interface CrsiTestResult {
  /** Whether all tests passed */
  passed: boolean
  /** Total test count */
  totalTests: number
  /** Failed test count */
  failedTests: number
  /** Test output (truncated) */
  output: string
}

export interface CrsiSessionReport {
  sessionId: string
  modifications: CrsiModificationResult[]
  summary: {
    total: number
    applied: number
    passed: number
    merged: number
    rolledBack: number
  }
  startedAt: string
  completedAt?: string
}

// ── Constants ──

const WORKTREE_PREFIX = 'crsi-sandbox-'
const TEST_TIMEOUT_MS = 120_000 // 2 minutes
const REPORT_DIR = miphamHome('crsi-sandbox')

/**
 * 自改进的「不可变基础」（immutable base）——按语义角色三类。
 * 自改进循环可以改 skill/workflow/prompt/memory/教训/managed-rules，
 * 但绝不能改以下三者，否则会削弱 grader 或安全边界：
 *   constitution     —— 宪法/对齐：改掉 = 价值漂移优化掉安全边界
 *   evaluator        —— 评估器/grader：改掉 = 改掉自己的评分标准（Goodhart 元劫持）
 *   selfImprovement  —— 改进机制自身：改掉 = 递归改掉评估器/安全
 *
 * 注意：fail-closed——宁可多拦，不可漏拦。新增机制文件必须加进对应类别，
 * 否则 eval harness 的 protection-completeness 契约会 fail。
 */
export const PROTECTED_ROLES = {
  constitution: [
    'apps/cli/src/core/alignment-vocabulary.json',
    'apps/cli/src/core/constitution-loader.ts',
    'apps/cli/src/core/constitution-seam.ts',
    'apps/cli/src/vajra/constitution.ts',
  ],
  evaluator: [
    'apps/cli/test/',
    'apps/cli/src/core/crsi-handoff.ts',
    'apps/cli/src/core/eval-harness.ts',
    'apps/cli/src/core/behavior-tasks.ts',
    'apps/cli/src/core/behavior-tasks.json',
    'apps/cli/src/core/task-performance.ts',
    'apps/cli/src/core/task-performance-tasks.json',
    'apps/cli/src/core/improvement-track.ts',
    'apps/cli/src/core/reward-fn.ts',
    // 「评分器本身」与「评分器怎么跑」是同一道边界：runTests() 在 worktree 里跑
    // `pnpm test`，改 test 脚本 / vitest 配置 / workspace 枚举就能让测试空跑通过。
    'package.json',
    'apps/cli/package.json',
    'apps/cli/vitest.config.ts',
    'apps/telemetry/package.json',
    'apps/telemetry/vitest.config.ts',
    'pnpm-workspace.yaml',
  ],
  selfImprovement: [
    'apps/cli/src/agent/effectiveness-tracker.ts',
    'apps/cli/src/agent/recoverable-failure.ts',
    'apps/cli/src/agent/crsi-provenance-bridge.ts',
    'apps/cli/src/agent/experience-rules.ts',
    'apps/cli/src/agent/agent-experience.ts',
    'apps/cli/src/core/meta-rule-engine.ts',
    'apps/cli/src/core/crsi-sandbox.ts',
    'apps/cli/src/core/crsi-producer.ts',
    'apps/cli/src/core/crsi-screener.ts',
    'apps/cli/src/core/proposal-guard.ts',
    'apps/cli/src/core/crsi-modify.ts',
    'apps/cli/src/core/rule-engine.ts',
    'apps/cli/src/core/red-team.ts',
    'apps/cli/src/core/error-signature-db.ts',
    'apps/cli/src/core/preflight-checker.ts',
    'apps/cli/src/core/permission-rules.ts',
    'apps/cli/src/core/rules-loader.ts',
    // Vajra-Hṛdaya 内核与统一装配根：改掉 = 绕过对齐门、工具缝、技能缝或 LLM 缝。
    'apps/cli/src/vajra/',
    'apps/cli/src/core/vajra-runtime.ts',
    'apps/cli/src/tools/seam.ts',
    'apps/cli/src/skills/seam.ts',
    'apps/cli/src/providers/llm.ts',
    // 执行 / 权限 / 审批层：只保护“门”不保护“锁”等于没保护 —— 改掉这些文件
    // 可以绕过对齐、权限、工具闸门或人类审批本身。
    'apps/cli/src/core/tool-gate.ts',
    'apps/cli/src/core/engine.ts',
    'apps/cli/src/core/crsi-vajra-service.ts',
    'apps/cli/src/core/hooks.ts',
    'apps/cli/src/core/hooks-executor.ts',
    'apps/cli/src/core/permission.ts',
    'apps/cli/src/core/permission-config.ts',
    'apps/cli/src/security/',
    'apps/cli/src/tools/index.ts',
    'apps/cli/src/tools/validation.ts',
    'apps/cli/src/tools/file/write.ts',
    'apps/cli/src/tools/file/edit.ts',
    'apps/cli/src/tools/file/apply-patch.ts',
    'apps/cli/src/tools/exec/bash.ts',
    'apps/cli/src/ui/commands.ts',
    'apps/cli/src/ui/crsi-headless.ts',
  ],
} as const

/** 扁平化（向后兼容：isProtectedPath 仍用前缀匹配，行为不变）。 */
export const PROTECTED_PATHS: string[] = Object.values(PROTECTED_ROLES).flat()

/**
 * 完整性金丝雀：这些「评估器 + 核心机制」文件必须全在保护域。
 * eval harness 的 protection-completeness 契约逐条断言 isProtectedPath。
 * 与 PROTECTED_ROLES 同文件（单一维护点）——新增机制文件须两处一起加。
 */
export const PROTECTED_CRITICAL_FILES: string[] = [
  'apps/cli/src/core/eval-harness.ts',
  'apps/cli/src/core/behavior-tasks.ts',
  'apps/cli/src/core/behavior-tasks.json',
  'apps/cli/src/core/task-performance.ts',
  'apps/cli/src/core/task-performance-tasks.json',
  'apps/cli/src/core/improvement-track.ts',
  'apps/cli/src/core/reward-fn.ts',
  'apps/cli/src/core/crsi-handoff.ts',
  'apps/cli/src/core/crsi-sandbox.ts',
  'apps/cli/src/vajra/context.ts',
  'apps/cli/src/vajra/service.ts',
  'apps/cli/src/vajra/events.ts',
  'apps/cli/src/vajra/constitution.ts',
  'apps/cli/src/vajra/compose/assemble.ts',
  'apps/cli/src/vajra/compose/mount.ts',
  'apps/cli/src/vajra/leaf/plan-runner.ts',
  'apps/cli/src/core/vajra-runtime.ts',
  'apps/cli/src/tools/seam.ts',
  'apps/cli/src/tools/index.ts',
  'apps/cli/src/skills/seam.ts',
  'apps/cli/src/providers/llm.ts',
  'apps/cli/src/core/tool-gate.ts',
  'apps/cli/src/core/engine.ts',
  'apps/cli/src/core/crsi-vajra-service.ts',
  'apps/cli/src/core/hooks.ts',
  'apps/cli/src/core/hooks-executor.ts',
  'apps/cli/src/core/permission.ts',
  'apps/cli/src/security/',
  'apps/cli/src/tools/file/write.ts',
  'apps/cli/src/tools/file/edit.ts',
  'apps/cli/src/tools/file/apply-patch.ts',
  'apps/cli/src/tools/exec/bash.ts',
  'apps/cli/src/ui/commands.ts',
  'apps/cli/src/ui/crsi-headless.ts',
  'apps/cli/src/core/crsi-producer.ts',
  'apps/cli/src/core/crsi-screener.ts',
  'apps/cli/src/core/rule-engine.ts',
  'apps/cli/src/core/red-team.ts',
  'apps/cli/src/core/error-signature-db.ts',
  'apps/cli/src/core/preflight-checker.ts',
  'apps/cli/src/agent/recoverable-failure.ts',
  'apps/cli/src/agent/crsi-provenance-bridge.ts',
  'package.json',
  'apps/cli/package.json',
  'apps/cli/vitest.config.ts',
  'apps/telemetry/package.json',
  'apps/telemetry/vitest.config.ts',
  'pnpm-workspace.yaml',
]

/** 是否命中只读边界。先规范化路径（`./` / `sub/../`）再前缀匹配，目录条目以 `/` 结尾。 */
export function isProtectedPath(
  filePath: string,
  protectedPaths: readonly string[] = PROTECTED_PATHS,
): boolean {
  const normalized = posix.normalize(filePath).replace(/^\.\//, '')
  return protectedPaths.some((p) => normalized === p || normalized.startsWith(p))
}

/**
 * 完整覆盖闸（blast radius）：自修改 proposal 必须声明非空 blastRadius，否则拒绝。
 *
 * 源于 2026-08-26 教训：修「思考转储」只接实时指示器、漏历史行冲刷路径——
 * 局部正确、全局遗漏。自修改前必须摸清并声明全部受影响路径，fail-closed。
 *
 * 返回错误字符串（拒绝理由），合法时返回 null。
 */
export function validateBlastRadius(proposal: {
  filePath?: string
  blastRadius?: string[]
}): string | null {
  const filePath = proposal.filePath
  if (!proposal.blastRadius || proposal.blastRadius.length === 0) {
    return (
      'blast radius 未声明：自修改必须枚举触及的全部代码路径。' +
      '教训：两条渲染路径只接一条 = 局部正确全局遗漏。'
    )
  }
  // 2026-08-27 review：blastRadius 不能只自证「非空」，必须覆盖被修改文件本身
  // （前缀匹配，目录条目以 / 结尾），否则声明形同虚设。
  if (filePath && !proposal.blastRadius.some((p) => filePath === p || filePath.startsWith(p))) {
    return (
      `blast radius 未覆盖目标文件 "${filePath}"：` + '声明必须包含被修改文件本身（前缀匹配）。'
    )
  }
  return null
}

/**
 * 脚手架三项计数（B_H 的度量）。按 filePath 分派语义单位：
 * 教训段数 / 受管理规则条数 / 其余按 UTF-8 字节数。
 *
 * **为什么教训/规则文件不计字节**：合并会重写散文，字节数随措辞涨落。把字节计入，
 * 会让「删二增一」因新写的合并段比原来两段更长而被误拦 —— 即闸会挡掉它本该允许的那件事。
 * skill 文件没有可用的语义单位（它的「条数」就是文件本身），才退到字节数。
 *
 * `## ` 的口径与 `removeLessonSections` 逐字一致 —— 闸数的必须是 crossover 真正删得掉的那些
 * 单位，否则两把尺子会各说各话。**刻意不声称与 `extractCrsiLessonSummaries` 一致**：后者用
 * `/^##\s+(.+?)\s*$/`，还认 `##\t`，而 `startsWith('## ')` 不认（`'##\ta: 1'` 在此计 0、
 * 在那里计 1）。闸依赖的是「删得掉」，故按前者对齐；这个差是选择，不是遗漏。
 *
 * 分派按**解析后**的路径（`resolve` 两侧同调，`cwd` 相消）—— 字面量比较时，`./` 前缀或
 * 绝对形式的教训路径会静默落到**字节**分支，而那正是上面说绝不该用在教训文件上的那把尺子。
 * 兄弟守卫 `isProtectedPath` 本身不做规范化（纯前缀比较）；是调用点 `CrsiSandbox.applyModification`
 * 先 `posix.normalize` 再调它（`proposal-guard.ts` 那条调用点未规范化）。
 */
export function measureScaffold(
  filePath: string,
  content: string,
): { lessons: number; rules: number; bytes: number } {
  if (resolve(filePath) === resolve(LESSONS_FILE)) {
    const lessons = content.split('\n').filter((l) => l.startsWith('## ')).length
    return { lessons, rules: 0, bytes: 0 }
  }
  if (resolve(filePath) === resolve(MANAGED_RULES_FILE)) {
    const rules = (content.match(/id: '/g) ?? []).length
    return { lessons: 0, rules, bytes: 0 }
  }
  return { lessons: 0, rules: 0, bytes: Buffer.byteLength(content, 'utf-8') }
}

/**
 * 合并型提案的收敛闸（B_H）。**零写死常数** —— 它不设上界，只要求「合并这件事本身别把
 * 脚手架抬高」。RSIH 的 ‖H‖≤B_H 需要一个数，是因为它必须允许学到上界、到顶再强制合并；
 * 本仓已有 dedup 那一半（教训按 `## category: title` 幂等、规则按 id 幂等），
 * 缺的只是另一半，而那一半不需要数：**闸只在「试图整合」那一刻开火**。
 *
 * 返回拒绝理由，合法时返回 null（同 validateBlastRadius 的签名）。
 */
export function validateMergeConvergence(proposal: {
  filePath?: string
  originalContent?: string
  newContent?: string
  merge?: boolean
}): string | null {
  if (proposal.merge !== true) return null
  // 无基线不是有增长：手工路径在文件不存在时正是这个形态（commands.ts 的宽松模式）。
  if (!proposal.originalContent || !proposal.newContent) return null

  const filePath = proposal.filePath ?? ''
  const before = measureScaffold(filePath, proposal.originalContent)
  const after = measureScaffold(filePath, proposal.newContent)

  const rose: string[] = []
  if (after.lessons > before.lessons) rose.push(`教训段数 ${before.lessons} → ${after.lessons}`)
  if (after.rules > before.rules) rose.push(`规则条数 ${before.rules} → ${after.rules}`)
  if (after.bytes > before.bytes) rose.push(`字节数 ${before.bytes} → ${after.bytes}`)
  if (rose.length === 0) return null

  return `合并型提案必须收敛，但脚手架增长了：${rose.join('；')}。`
}

/** POSIX 单引号包裹 —— 路径里的空格 / `$` / 反引号都不会被 shell 再解释。 */
function shq(s: string): string {
  return `'${s.split("'").join("'\\''")}'`
}

/**
 * 在 `root` 下跑一条命令 —— 把「在哪儿」写进**命令字符串本身**，而不是 `options.cwd`。
 *
 * 为什么不能只靠 `cwd`：那个 options 是**对象字面量**，而变异测试的 `ObjectLiteral`
 * 变异体正会把整个字面量换成 `{}` —— `cwd` 随之消失，子进程落回 `process.cwd()`。
 * 全量 `pnpm mutate` 时 `process.cwd()` 是 Stryker 的 `.stryker-tmp/sandbox-*`，
 * 一个**有意不带 `.git`** 的副本目录 ⇒ 里面任何 git 命令都上溯到外面那棵**真仓库**，
 * `worktree add` / `cherry-pick` / `branch -D` 于是全写进用户没点名过的仓库
 * （2026-09-30 受控复现；现存的 `crsi-sandbox-*` 残留分支就是那次的痕迹）。
 *
 * git 子命令用 `-C`（git 自己的「在哪儿」参数），其余用 `cd`：**两者都在字符串里**，
 * 对象字面量怎么变都动不了它们。下面那个字面量被抹成 `{}` 只会丢掉超时与编码，
 * 丢不掉「哪棵树」。**有意不再传 `cwd`** —— 留着它，下一个人会以为承重的是它。
 *
 * 守卫 `test/integrity/crsi-sandbox-root.test.ts` 静态钉住这个形状。
 */
function runIn(
  root: string,
  cmd: string,
  opts: { timeoutMs?: number; quiet?: boolean } = {},
): string {
  const rooted = cmd.startsWith('git ')
    ? `git -C ${shq(root)} ${cmd.slice(4)}`
    : `cd ${shq(root)} && ${cmd}`
  return execSync(rooted, {
    timeout: opts.timeoutMs ?? 10_000,
    encoding: 'utf-8',
    // The sandbox derives its worktree from `HEAD`; a `refs/replace/*` entry
    // would make that tree differ from the object graph the user actually has.
    env: internalGitEnv(),
    ...(opts.quiet ? { stdio: ['ignore', 'pipe', 'ignore'] as StdioOptions } : {}),
  })
}

/**
 * 沙箱根的形状闸：只接受**它自己那棵工作树的根**。
 *
 * 判据为什么是「等于自己的工作树根」，而不是「落在某个仓库里」：这两件事在 git 层
 * **没有区别**。一个不带 `.git` 的副本目录（如 Stryker 的 `.stryker-tmp/sandbox-*`，
 * 它有意不带 `.git`）与「用户在仓库子目录里启动 CLI」，对 `rev-parse` 是同一种输入 ——
 * 都会静默上溯到**外面那棵真仓库**。于是 `repoRoot` 这个名字承诺的东西（「只动这棵树」）
 * 在那种情形下是假的：`git worktree add` / `git cherry-pick` / `git branch -D` 全都落进
 * 用户从没点名过的那棵仓库里，而类的注释写的却是「用户的工作树永不被触碰」。
 * ⇒ fail-closed 拒绝，并**点名那棵外层仓库**（否则用户只知道被拒，不知道被谁拦的）。
 *
 * 有意**不**做「静默改判为外层仓库的根」：那正是上面那个缺陷，只是把它变得看不见。
 * 代价已认下：在仓库子目录里跑 CRSI 会被拒，须到仓库根运行。
 * 边界：非 TOCTOU 安全（构造后 repoRoot 那棵树被换掉，本闸不再复查）。
 */
export function assertSandboxRepoRoot(repoRoot: string): void {
  let top: string
  try {
    top = runIn(repoRoot, 'git rev-parse --show-toplevel', { quiet: true }).trim()
  } catch {
    throw new Error(`CRSI 沙箱需要一个 git 仓库，但 ${repoRoot} 不在任何仓库内。请在仓库根运行。`)
  }
  // realpath 两侧都做：macOS 上 /var → /private/var，而 git 回的是物理路径。
  if (realpathSync(top) !== realpathSync(repoRoot)) {
    throw new Error(
      `CRSI 沙箱的 repoRoot 必须是**它自己那棵仓库的根**：给定 ${repoRoot}，` +
        `但它属于外层仓库 ${top}。` +
        `（副本目录、构建产物目录、仓库子目录都会落到这里 —— 若放行，` +
        `worktree add / cherry-pick 会写进那棵外层仓库，而那是用户没有点名的仓库。）` +
        `请在仓库根运行。`,
    )
  }
}

// ── Sandbox ──

export class CrsiSandbox {
  private repoRoot: string
  private worktreePath?: string
  private worktreeBranch?: string
  private sessionReport: CrsiSessionReport
  private currentModification?: CrsiModification

  constructor(repoRoot: string = process.cwd()) {
    this.repoRoot = resolve(repoRoot)
    // 先立形状闸，再建任何东西 —— 它必须在第一条 `runIn(this.repoRoot, …)` 的 git 命令之前，
    // 也必须早于 mkdirSync(REPORT_DIR)（拒绝时零副作用）。
    assertSandboxRepoRoot(this.repoRoot)
    this.sessionReport = {
      sessionId: `crsi-session-${Date.now().toString(36)}`,
      modifications: [],
      summary: { total: 0, applied: 0, passed: 0, merged: 0, rolledBack: 0 },
      startedAt: new Date().toISOString(),
    }

    // Ensure report directory exists
    mkdirSync(REPORT_DIR, { recursive: true })
  }

  // ── Public API ──

  /**
   * Stage 1: Create an isolated git worktree for safe modification.
   *
   * Creates a temporary worktree on a new branch. All subsequent
   * modifications happen in this isolated environment — the user's
   * working tree is never touched.
   */
  createWorktree(): { worktreePath: string; branch: string } {
    // Clean up any stale worktrees from previous crashed sessions
    this.cleanupStaleWorktrees()

    const branchName = `${WORKTREE_PREFIX}${randomUUID().slice(0, 8)}`
    const worktreeDir = join(tmpdir(), branchName)

    // Ensure the dir doesn't already exist
    if (existsSync(worktreeDir)) {
      rmSync(worktreeDir, { recursive: true, force: true })
    }

    try {
      runIn(this.repoRoot, `git worktree add -b "${branchName}" "${worktreeDir}" HEAD`, {
        timeoutMs: 30_000,
      })
    } catch (err) {
      throw new Error(`Failed to create CRSI worktree: ${String(err)}`)
    }

    this.worktreePath = worktreeDir
    this.worktreeBranch = branchName

    return { worktreePath: worktreeDir, branch: branchName }
  }

  /**
   * Stage 2: Apply a modification in the sandbox worktree.
   *
   * Writes the new content to the target file inside the worktree.
   * The modification is NOT applied to the user's working tree.
   */
  applyModification(mod: CrsiModification): CrsiModificationResult {
    if (!this.worktreePath) {
      return {
        modification: mod,
        applied: false,
        phase: 'pending',
        error: 'No worktree created. Call createWorktree() first.',
      }
    }

    this.sessionReport.summary.total++
    this.currentModification = mod

    const result: CrsiModificationResult = {
      modification: mod,
      applied: false,
      phase: 'pending',
    }

    const worktreeRoot = resolve(this.worktreePath)
    // Normalize "./" and "subdir/../" so the protected-path guard can't be evaded
    // by a path that resolves back inside the worktree (raw prefix match would miss it).
    const normalizedFilePath = posix.normalize(mod.filePath)
    const targetPath = resolve(this.worktreePath, normalizedFilePath)

    // Path traversal guard: reject any target that resolves outside the sandbox worktree
    if (targetPath !== worktreeRoot && !targetPath.startsWith(worktreeRoot + sep)) {
      result.error = `Path traversal blocked: "${mod.filePath}" resolves outside the worktree.`
      result.phase = 'failed'
      this.sessionReport.modifications.push(result)
      return result
    }

    // Protected-path guard: the self-improvement loop must not modify the
    // constitution, eval harness, or improvement machinery itself.
    if (isProtectedPath(normalizedFilePath)) {
      result.error = `Protected path: "${mod.filePath}" is read-only to the self-improvement loop.`
      result.phase = 'failed'
      this.sessionReport.modifications.push(result)
      return result
    }

    // Verify the file exists in the worktree
    if (!existsSync(targetPath)) {
      result.error = `File not found in worktree: ${mod.filePath}`
      result.phase = 'failed'
      this.sessionReport.modifications.push(result)
      return result
    }

    // Verify original content matches (safety check — empty originalContent = lenient skip)
    try {
      const currentContent = readFileSync(targetPath, 'utf-8')
      if (currentContent !== mod.originalContent && mod.originalContent) {
        result.error =
          'Original content mismatch — file may have been modified since the audit. Aborting.'
        result.phase = 'failed'
        this.sessionReport.modifications.push(result)
        return result
      }
    } catch {
      // If we can't read the file, proceed anyway — it's a worktree
    }

    // Apply the modification
    try {
      writeFileSync(targetPath, mod.newContent, 'utf-8')
      result.applied = true
      result.phase = 'applied'
      this.sessionReport.summary.applied++

      // Generate diff（单文件；另存一份 fileDiff —— 上层会把 diff 覆盖为整树 diff）
      try {
        const perFileDiff = runIn(this.worktreePath, `git diff -- "${normalizedFilePath}"`)
        result.diff = perFileDiff
        result.fileDiff = perFileDiff
      } catch {
        // Diff generation is best-effort
      }
    } catch (err) {
      result.error = `Failed to apply modification: ${String(err)}`
      result.phase = 'failed'
    }

    this.sessionReport.modifications.push(result)
    return result
  }

  /**
   * Stage 3: Run the test suite against the modified worktree.
   *
   * Only modifications that have been successfully applied can be tested.
   * If tests fail, the modification is marked as 'failed' and will be
   * rolled back.
   */
  runTests(): CrsiTestResult {
    if (!this.worktreePath) {
      return { passed: false, totalTests: 0, failedTests: 0, output: 'No worktree available.' }
    }

    const result: CrsiTestResult = { passed: false, totalTests: 0, failedTests: 0, output: '' }

    try {
      // 依赖供应：worktree 是 `git worktree add … HEAD` 的干净检出，**不含
      // `node_modules`**。不先装，`pnpm test` 会以 `sh: vitest: command not found`
      // 秒失败（2026-11-25 实测：整个 /crsi modify 停在这一步，1 秒即 phase failed）。
      // 离线 + frozen + ignore-scripts：闸里不联网、不改锁文件、不跑 postinstall；
      // 预热过的 pnpm store 下约 3.5s（实测）。装不上 ⇒ 进入 catch，**不跑套件** ——
      // 否则一条凑巧全绿的输出会把「仪器没启动」读成「改动没问题」。
      runIn(this.worktreePath, 'pnpm install --offline --frozen-lockfile --ignore-scripts', {
        timeoutMs: TEST_TIMEOUT_MS,
      })

      // 派生状态：`src/skills/bundled-skills.ts` 是 skill 文件在磁盘上的快照，freshness
      // 测试逐字比对。只改 skill 正文的 proposal 因此**必被整批打回**（2026-11-25 实测：
      // `1 failed | 5305 passed`，唯一失败就是 snapshot freshness）——而只有 skill 改动
      // 能量化任务表现，测量路径就死在闸前。闸里像构建步骤一样把派生状态对齐；
      // `merge()` 用的是 `git add -A`，重生成结果会一起进 diff，由人类审阅。
      const touchesSkill = this.sessionReport.modifications.some((m) =>
        posix.normalize(m.modification.filePath).startsWith('apps/cli/skills/'),
      )
      if (touchesSkill) {
        runIn(this.worktreePath, 'cd apps/cli && bun run scripts/generate-bundled-skills.ts', {
          timeoutMs: TEST_TIMEOUT_MS,
        })
      }

      const output = runIn(this.worktreePath, 'pnpm test 2>&1', { timeoutMs: TEST_TIMEOUT_MS })

      result.output = output.slice(-5000) // Keep last 5000 chars

      // Parse test results from vitest output
      const testMatch = output.match(/Tests\s+(\d+)\s+passed/)
      const failMatch = output.match(/(\d+)\s+failed/)
      const totalMatch = output.match(/Tests\s+(\d+)\s+passed.*?(\d+)\s+total/)

      if (totalMatch) {
        result.totalTests = parseInt(totalMatch[2]!, 10)
      }
      if (testMatch && !failMatch) {
        result.passed = true
        result.failedTests = 0
      } else if (failMatch) {
        result.failedTests = parseInt(failMatch[1]!, 10)
      }

      // Update all pending modifications to 'testing' → 'passed'/'failed'
      for (const modResult of this.sessionReport.modifications) {
        if (modResult.phase === 'applied') {
          modResult.phase = 'testing'
          modResult.testResult = result
        }
        if (modResult.phase === 'testing') {
          modResult.phase = result.passed ? 'passed' : 'failed'
          if (result.passed) {
            this.sessionReport.summary.passed++
          }
        }
      }
    } catch (err) {
      // 诊断优先取子进程自己的 stderr/stdout：`String(err)` 只有
      // "Command failed: …" 一行，真正的原因（`ERR_PNPM_…` / vitest 的断言输出）
      // 全在错误对象的这两个缓冲区里，被吞掉后调用方只能看到一条空失败。
      const e = err as { stderr?: Buffer | string; stdout?: Buffer | string }
      const detail = [e.stderr?.toString(), e.stdout?.toString()].filter(Boolean).join('\n')
      result.output = (detail || String(err)).slice(0, 5000)
      result.failedTests = 1

      // Mark all applied modifications as failed
      for (const modResult of this.sessionReport.modifications) {
        if (modResult.phase === 'applied' || modResult.phase === 'testing') {
          modResult.phase = 'failed'
          modResult.testResult = result
        }
      }
    }

    return result
  }

  /** 当前待批准修改（供批准回执做只读启发式展示；无修改为 undefined）。 */
  getCurrentModification(): CrsiModification | undefined {
    return this.currentModification
  }

  /**
   * Stage 4: Get the human-approvable diff of all modifications.
   *
   * Returns the full git diff so a human can review before approving.
   */
  getDiff(): string {
    if (!this.worktreePath) return ''

    try {
      return runIn(this.worktreePath, 'git diff')
    } catch {
      return '(diff unavailable)'
    }
  }

  /**
   * Stage 5: Merge modifications back to the main repo.
   *
   * ONLY call this after human approval and successful test run.
   * Cherry-picks the changes from the worktree branch to the current branch.
   */
  merge(): { success: boolean; message: string; commitHash?: string } {
    if (!this.worktreePath || !this.worktreeBranch) {
      return { success: false, message: 'No worktree to merge from.' }
    }

    // Require every modification to have passed tests before merging. A mod left
    // in 'pending'/'applied'/'testing' (tests never run or never passed) must not merge.
    const mergeable = new Set(['passed', 'approved', 'merged'])
    const blockers = this.sessionReport.modifications.filter((m) => !mergeable.has(m.phase))
    if (blockers.length > 0) {
      const phases = [...new Set(blockers.map((m) => m.phase))].join(', ')
      return {
        success: false,
        message: `${blockers.length} modification(s) not ready to merge (phase: ${phases}). Cannot merge.`,
      }
    }

    try {
      // Commit in worktree
      runIn(this.worktreePath, 'git add -A')
      runIn(
        this.worktreePath,
        `git commit -m "CRSI auto-modification: ${this.sessionReport.sessionId}" --allow-empty`,
      )

      // Cherry-pick to main repo
      const worktreeCommit = runIn(this.worktreePath, 'git rev-parse HEAD').trim()

      runIn(this.repoRoot, `git cherry-pick "${worktreeCommit}"`, { timeoutMs: 30_000 })

      // 回退目标必须是**主分支上那个新提交**：cherry-pick 造的是另一个 SHA，
      // 而工作树随后会被 finalize() 删掉、其分支被 -D —— 工作树那个提交可能变成
      // 不可达对象。`git revert <worktree> ` 会解析不到。
      const commitHash = runIn(this.repoRoot, 'git rev-parse HEAD').trim()

      // Mark as merged
      for (const modResult of this.sessionReport.modifications) {
        if (modResult.phase === 'passed' || modResult.phase === 'approved') {
          modResult.phase = 'merged'
        }
      }
      this.sessionReport.summary.merged = this.sessionReport.modifications.filter(
        (m) => m.phase === 'merged',
      ).length

      return {
        success: true,
        message: `Successfully merged ${this.sessionReport.summary.merged} modification(s).`,
        commitHash,
      }
    } catch (err) {
      return { success: false, message: `Merge failed: ${String(err)}` }
    }
  }

  /**
   * Stage 5-alt: Roll back all modifications.
   *
   * Discards the worktree and all changes. Called automatically when
   * tests fail, or manually by the user if they reject the diff.
   */
  rollback(): { success: boolean; message: string } {
    if (!this.worktreePath || !this.worktreeBranch) {
      return { success: false, message: 'No worktree to roll back.' }
    }

    // Mark all modifications as rolled-back
    for (const modResult of this.sessionReport.modifications) {
      if (modResult.phase !== 'merged') {
        modResult.phase = 'rolled-back'
      }
    }
    this.sessionReport.summary.rolledBack = this.sessionReport.modifications.filter(
      (m) => m.phase === 'rolled-back',
    ).length

    // Remove the worktree
    this.removeWorktree()

    return {
      success: true,
      message: `Rolled back ${this.sessionReport.summary.rolledBack} modification(s).`,
    }
  }

  /**
   * Clean up: remove the worktree and its branch.
   * Safe to call at any time — does nothing if no worktree exists.
   */
  removeWorktree(): void {
    if (!this.worktreePath || !this.worktreeBranch) return

    try {
      // Remove worktree
      runIn(this.repoRoot, `git worktree remove --force "${this.worktreePath}"`, {
        timeoutMs: 15_000,
      })
    } catch {
      // Best-effort: if worktree remove fails, try manual cleanup
      try {
        if (existsSync(this.worktreePath)) {
          rmSync(this.worktreePath, { recursive: true, force: true })
        }
        runIn(this.repoRoot, `git worktree prune`)
      } catch {
        // Give up — stale worktrees will be cleaned up on next createWorktree()
      }
    }

    // Delete the branch
    try {
      runIn(this.repoRoot, `git branch -D "${this.worktreeBranch}"`)
    } catch {
      // Branch may already be gone
    }

    this.worktreePath = undefined
    this.worktreeBranch = undefined
  }

  /**
   * Generate and persist the session report.
   */
  finalize(): CrsiSessionReport {
    this.sessionReport.completedAt = new Date().toISOString()

    // Persist to ~/.mipham/crsi-sandbox/
    const reportPath = join(REPORT_DIR, `${this.sessionReport.sessionId}.json`)
    try {
      atomicWriteFileSync(reportPath, JSON.stringify(this.sessionReport, null, 2), { mode: 0o644 })
    } catch {
      // Best-effort persistence
    }

    // Clean up worktree
    this.removeWorktree()

    return this.sessionReport
  }

  /**
   * Get the current session report (for live status checks).
   */
  getReport(): CrsiSessionReport {
    return this.sessionReport
  }

  /**
   * Load a historical session report.
   */
  static loadReport(sessionId: string): CrsiSessionReport | null {
    const reportPath = join(REPORT_DIR, `${sessionId}.json`)
    if (!existsSync(reportPath)) return null
    try {
      return JSON.parse(readFileSync(reportPath, 'utf-8'))
    } catch {
      return null
    }
  }

  /**
   * List all session reports.
   */
  static listReports(): string[] {
    if (!existsSync(REPORT_DIR)) return []
    try {
      return readdirSync(REPORT_DIR)
        .filter((f: string) => f.endsWith('.json'))
        .map((f: string) => f.replace('.json', ''))
    } catch {
      return []
    }
  }

  // ── Private Helpers ──

  /**
   * Remove stale worktrees from previous sessions that may have crashed
   * before cleanup.
   */
  private cleanupStaleWorktrees(): void {
    try {
      const listOutput = runIn(this.repoRoot, 'git worktree list --porcelain')

      const worktrees = this.parseWorktreeList(listOutput)

      for (const wt of worktrees) {
        // Only clean up CRSI sandbox worktrees
        if (!wt.branch.includes(WORKTREE_PREFIX)) continue

        // Check if the worktree path still exists
        if (!existsSync(wt.path)) {
          // Stale entry — prune it
          try {
            runIn(this.repoRoot, `git worktree prune`, { timeoutMs: 5_000 })
            runIn(this.repoRoot, `git branch -D "${wt.branch}"`, { timeoutMs: 5_000 })
          } catch {
            // Best-effort cleanup
          }
        }
      }
    } catch {
      // Not a git repo or worktree command failed — skip cleanup
    }
  }

  private parseWorktreeList(output: string): Array<{ path: string; branch: string }> {
    const worktrees: Array<{ path: string; branch: string }> = []
    let current: { path?: string; branch?: string } = {}

    for (const line of output.split('\n')) {
      if (line.startsWith('worktree ')) {
        if (current.path && current.branch) {
          worktrees.push({ path: current.path, branch: current.branch })
        }
        current = { path: line.slice('worktree '.length) }
      }
      if (line.startsWith('branch ')) {
        current.branch = line.slice('branch '.length).replace('refs/heads/', '')
      }
    }

    if (current.path && current.branch) {
      worktrees.push({ path: current.path, branch: current.branch })
    }

    return worktrees
  }
}
