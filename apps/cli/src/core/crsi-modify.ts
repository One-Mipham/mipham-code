/**
 * CRSI Self-Modification Seam — 给 CrsiSandbox 一个真实入口。
 *
 * CrsiSandbox 是一个「等输入的消费者」：它做 worktree → 改文件 → 跑测试 →
 * 人类批准 → merge，但此前没有任何东西产出它的输入 `CrsiModification`。
 *
 * 本模块补上「入口」这一端：
 *   - `runCrsiModification` 编排完整 5 阶段，是程序化 seam（未来的 producer 直接调它）。
 *   - `approvePending` / `rejectPending` 实现「人类批准/拒绝」的两阶段闸门。
 *
 * 注意：merge 只发生在显式 `approvePending` 之后——人类门保留。本模块
 * 不自动产出改动候选（producer 是独立的下一步）。
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { CrsiSandbox, validateBlastRadius, validateMergeConvergence } from './crsi-sandbox'
import {
  appendDecision,
  contentHash,
  normalizeProblemKey,
  readDecisions,
  resolveParentDecisionId,
  setPendingVerdict,
  type CrsiDecision,
  type CrsiDecisionTarget,
  type CrsiProposalOrigin,
} from './improvement-track'
import type { CrsiModification, CrsiModificationResult } from './crsi-sandbox'
import { countExposures } from './crsi-exposure'
import {
  appendEvalScore,
  getContractHistory,
  getLastEvalScore,
  instrumentFailure,
  directionalRegret,
  softHurtGate,
  formatRegretNote,
  regressedAnchors,
} from './eval-harness'
import { mechanismSentinel, type RewardFn, type ScoreReport } from './reward-fn'
import { openProbation, recordNoInstrument } from './probation'
import { validateProposalContent, validateProposalOrigin } from './crsi-screener'
import { recordDirectionDecision, type CrsiDirection } from './crsi-direction'
import type { MechanismCheck } from './crsi-proposal-checks'
import type { RubricRealizationKind } from './crsi-rubrics'
import { LESSONS_FILE } from './crsi-files'

export interface CrsiProposal {
  /** 人类可读的改动说明 */
  description: string
  /** 目标文件（相对仓库根，如 apps/cli/src/foo.ts） */
  filePath: string
  /** 改动后的完整文件内容 */
  newContent: string
  /** 改动前内容（用于安全性校验；空 = 宽松跳过） */
  originalContent?: string
  /** RHE 实现族；缺席 = 未标。只记录、不进闸门。 */
  realizationKind?: RubricRealizationKind
  /** 关联的行为 rubric id；缺席 = 未链接。只记录、不进闸门。 */
  rubricIds?: string[]
  /** 触发此改动的 CRSI insight id */
  crsiInsightId?: string
  /**
   * 完整覆盖（blast radius）：此改动触及的**所有**代码路径（文件列表）。
   *
   * 源于 2026-08-26 教训：修「思考转储」只接实时指示器、漏历史行冲刷路径——
   * 局部正确、全局遗漏。自修改前必须摸清并声明全部受影响路径，否则 fail-closed 拒绝。
   */
  blastRadius?: string[]
  /**
   * ε：提交者**事前**写下的预期效果（任务表现提升点数）。
   * 缺席 = 不预测。判定见 improvement-track 的 predictionHit。
   */
  expectedEffect?: number
  /** R：风险声明（这次改动可能在哪方面变差）。缺席 = 未声明。 */
  risk?: string
  /** 泛化声明（S1-7，有界文本）；缺席 = 未提供。只记录、不进闸门。 */
  generalizationPlan?: string
  /** 事前预测会被修好的题 id（P4 / 目标台账）；缺席 = 未提供。 */
  expectedFixes?: string[]
  /** 与目标相关的可测题 id（E5 / 目标台账）；缺席 = 未提供。 */
  relevantTaskIds?: string[]
  /** E4：预计不会被弄坏的对比题 id；缺席 = 未声明。只记录、不进闸门。 */
  contrastTaskIds?: string[]
  /** E4：事前机制读数预期；缺席 = 未声明。只记录、不进闸门。 */
  mechanismChecks?: MechanismCheck[]
  /**
   * 声明这是一次**合并型**提案（整合已有内容，而非新增）。
   * 只有它为 true 时 `validateMergeConvergence` 才开火 —— 学习本身就是增长，
   * 对新增型设非增长约束等于永久禁掉 `/crsi propose`。
   */
  merge?: boolean
  /**
   * 归档分支（`--from`）：闸门拒绝决定也把 parentId 记到这个显式基点
   * （缺席 = 按同文件上一条已合并决定解析）。
   */
  branchParentId?: string | null
}

// ── Pending proposal registry (两阶段闸门) ──
// 模块级单例：成功跑完测试的修改停在这里，等待人类 approve / reject。
let pendingSandbox: CrsiSandbox | null = null

/**
 * 与 `pendingSandbox` 同生命周期的试用期基线。
 *
 * **为什么由调用方事后设置**：真实调用顺序是 `runCrsiModification` → `measureModification`
 * （测量排在沙箱之后，避免 failed proposal 白跑 LLM）。所以基线不可能作为
 * `runCrsiModification` 的入参 —— 它在那一刻还不存在。
 */
export interface PendingProbation {
  filePath: string
  skillName: string
  baselineScores: number[]
  poolSize: number
  /** 合并时实测用的模型；缺席 = 无法确定（观察窗不比较这条轴）。 */
  model?: string
  /** 合并时任务电池摘要；缺席语义同 `model`。 */
  batteryDigest?: string
  /** 合并时的判题器语义版本；缺席语义同 `model`。 */
  judge?: string
}

let pendingProbation: PendingProbation | null = null

/** 待合并改动的目标文件 —— `approvePending` 用它登记「没有随机仪器」的那句话。 */
let pendingFilePath: string | null = null

/**
 * 待批准的这次改动要记进哪条决定（测量记录的 id，或未测量路径的 proposal id）。
 * 与 `pendingSandbox` 同生命周期；`approvePending` / `rejectPending` 消费后清空。
 */
export interface PendingDecisionTarget {
  id: string
  filePath?: string
  description?: string
  problemKey?: string
  /** 提案产出者（与 source 的判定者轴正交）；缺席 = 该调用点未标。 */
  origin?: CrsiProposalOrigin
  /** RHE 实现族；缺席 = 未标。只记录、不进闸门。 */
  realizationKind?: RubricRealizationKind
  /** 关联的行为 rubric id；缺席 = 未链接。只记录、不进闸门。 */
  rubricIds?: string[]
  /** EvalOpt Direction：本次决定要回写到的方向 id；缺席 = 该调用点未接方向。 */
  directionId?: string
  /** DGM/AIDE² 谱系：父决定 id（null = 显式根；缺席 = 未标）。 */
  parentId?: string | null
  baseContentHash?: string
  candidateContentHash?: string
  /** 提案侧生成 token（S1-4）；缺席 = 未测得，0 = 无 LLM 调用的模板/手工路径。 */
  proposalTokens?: number
  /** 泛化声明（S1-7，有界文本）；缺席 = 非 prose / 模型没写。只记录、不进闸门。 */
  generalizationPlan?: string
  /** 目标条件记录（E5 / N4）；缺席 = 未提供。只记录、不进闸门。 */
  target?: CrsiDecisionTarget
  /** E4 事前声明（只记录、不进闸门）；缺席 = 未声明。 */
  contrastTaskIds?: string[]
  mechanismChecks?: MechanismCheck[]
}

let pendingDecisionTarget: PendingDecisionTarget | null = null

/** 用户级 lessons 待批准提案（安装版用户没有 git 仓库可走 worktree 沙箱）。 */
export interface PendingUserLessonsProposal {
  filePath: string
  originalContent: string
  newContent: string
  description: string
}

export interface StagePendingUserLessonsInput extends PendingUserLessonsProposal {
  origin?: CrsiProposalOrigin
  proposalTokens?: number
  decisionTarget: PendingDecisionTarget
}

let pendingUserLessons: PendingUserLessonsProposal | null = null

export function setPendingDecisionTarget(target: PendingDecisionTarget | null): void {
  pendingDecisionTarget = target
}

/** 当前待批准/拒绝的决定目标（批准回执读泛化声明用）；无 ⇒ null。 */
export function getPendingDecisionTarget(): PendingDecisionTarget | null {
  return pendingDecisionTarget
}

/** 当前待批准修改的内容（批准回执做只读启发式用）；无待批准修改 ⇒ null。 */
export function getPendingModification(): CrsiModification | null {
  if (pendingSandbox) return pendingSandbox.getCurrentModification() ?? null
  if (pendingUserLessons) {
    return {
      id: `crsi-user-lessons-${createHash('sha1').update(pendingUserLessons.filePath).digest('hex').slice(0, 8)}`,
      description: pendingUserLessons.description,
      filePath: pendingUserLessons.filePath,
      newContent: pendingUserLessons.newContent,
      originalContent: pendingUserLessons.originalContent,
      timestamp: new Date().toISOString(),
    }
  }
  return null
}

/**
 * 为用户级 lessons 提案建立待批准状态。内容仍过同一内容闸与来源一致性闸
 * （按仓库内 LESSONS_FILE 的提示文本口径检查），但不走 worktree 沙箱 ——
 * 安装版用户的项目通常不是 mipham-code 仓库，没有可用的测试/合并环境。
 */
export function stagePendingUserLessons(
  input: StagePendingUserLessonsInput,
): { ok: true } | { ok: false; error: string } {
  const proposal: CrsiProposal = {
    description: input.description,
    filePath: input.filePath,
    originalContent: input.originalContent,
    newContent: input.newContent,
    blastRadius: [LESSONS_FILE],
  }
  const screenProposal: CrsiProposal = { ...proposal, filePath: LESSONS_FILE }
  const contentError = validateProposalContent(screenProposal)
  if (contentError) {
    recordGateDecision(proposal, contentError, input.origin, input.proposalTokens)
    return { ok: false, error: contentError }
  }
  const originError = validateProposalOrigin(screenProposal, input.origin)
  if (originError) {
    recordGateDecision(proposal, originError, input.origin, input.proposalTokens)
    return { ok: false, error: originError }
  }
  pendingSandbox = null
  pendingProbation = null
  pendingFilePath = input.filePath
  pendingUserLessons = {
    filePath: input.filePath,
    originalContent: input.originalContent,
    newContent: input.newContent,
    description: input.description,
  }
  pendingDecisionTarget = input.decisionTarget
  setPendingVerdict(null)
  return { ok: true }
}

/** 清空用户级待批准状态（测试 / 拒绝 / 批准后统一清理）。 */
export function clearPendingUserLessons(): void {
  pendingUserLessons = null
}

/** 未测量路径（--pending / --rule / --crossover / 默认 lessons）的提议级 id。 */
export function proposalDecisionId(filePath: string, newContent: string): string {
  return `proposal:${createHash('sha1').update(filePath).update('\0').update(newContent).digest('hex')}`
}

function gateDecisionId(filePath: string, newContent: string): string {
  return `gate:${createHash('sha1').update(filePath).update('\0').update(newContent).digest('hex')}`
}

/**
 * 截至此刻的留出集暴露查询累计数（S1-3）。读盘失败 → undefined：省略字段，
 * 不把「没读到」写成 0（缺席 ≠ 0）。
 */
function currentEvalQueries(): number | undefined {
  try {
    return countExposures()
  } catch {
    return undefined
  }
}

/** 从提案固化目标条件块（E5 / N4）；全部字段缺席 ⇒ undefined（不写空对象）。 */
function targetFromProposal(proposal: CrsiProposal): CrsiDecisionTarget | undefined {
  const target: CrsiDecisionTarget = {
    ...(proposal.description ? { targetFailure: proposal.description.slice(0, 300) } : {}),
    ...(proposal.expectedEffect !== undefined ? { expectedEffect: proposal.expectedEffect } : {}),
    ...(proposal.expectedFixes !== undefined
      ? { expectedFixes: proposal.expectedFixes.slice(0, 30) }
      : {}),
    ...(proposal.relevantTaskIds !== undefined
      ? { relevantTaskIds: proposal.relevantTaskIds.slice(0, 50) }
      : {}),
  }
  return Object.keys(target).length > 0 ? target : undefined
}

/**
 * 闸门拒绝落账。只用于**候选质量问题** —— 量具不可用 / 仪器故障不是候选的负证据，
 * 不在这里记（否则会把一次基础设施事故喂成「这个方向被拒过」）。
 */
function recordGateDecision(
  proposal: CrsiProposal,
  reason: string,
  origin?: CrsiProposalOrigin,
  proposalTokens?: number,
): void {
  let parentId: string | null | undefined
  if (proposal.branchParentId !== undefined) {
    parentId = proposal.branchParentId
  } else {
    try {
      parentId = resolveParentDecisionId(readDecisions(), proposal.filePath)
    } catch {
      parentId = undefined
    }
  }
  const evalQueries = currentEvalQueries()
  const target = targetFromProposal(proposal)
  const decision: CrsiDecision = {
    id: gateDecisionId(proposal.filePath, proposal.newContent),
    source: 'gate',
    decision: 'rejected',
    reason: reason.slice(0, 200),
    ...(origin ? { origin } : {}),
    ...(proposal.realizationKind ? { realizationKind: proposal.realizationKind } : {}),
    ...(proposal.rubricIds !== undefined && proposal.rubricIds.length > 0
      ? { rubricIds: proposal.rubricIds }
      : {}),
    ...(proposal.description ? { problemKey: normalizeProblemKey(proposal.description) } : {}),
    filePath: proposal.filePath,
    description: proposal.description,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(proposal.originalContent !== undefined
      ? { baseContentHash: contentHash(proposal.originalContent) }
      : {}),
    candidateContentHash: contentHash(proposal.newContent),
    ...(proposalTokens !== undefined ? { proposalTokens } : {}),
    ...(proposal.generalizationPlan ? { generalizationPlan: proposal.generalizationPlan } : {}),
    ...(proposal.contrastTaskIds !== undefined && proposal.contrastTaskIds.length > 0
      ? { contrastTaskIds: proposal.contrastTaskIds }
      : {}),
    ...(proposal.mechanismChecks !== undefined && proposal.mechanismChecks.length > 0
      ? { mechanismChecks: proposal.mechanismChecks }
      : {}),
    ...(target ? { target } : {}),
    ...(evalQueries !== undefined ? { evalQueries } : {}),
    timestamp: new Date().toISOString(),
  }
  try {
    appendDecision(decision)
  } catch {
    // 台账是旁证，写入失败不改变裁定
  }
}

/** 设置/清空待合并的试用期基线（清空用 `null`）。 */
export function setPendingProbation(probation: PendingProbation | null): void {
  pendingProbation = probation
}

/**
 * 编排完整 5 阶段：createWorktree → applyModification → runTests →（失败自动
 * rollback）→ getDiff。测试通过后暂存为 pending，返回 diff 供人类审阅。
 */
export async function runCrsiModification(
  proposal: CrsiProposal,
  sandbox: CrsiSandbox = new CrsiSandbox(),
  opts?: { rewardFn?: RewardFn; origin?: CrsiProposalOrigin; proposalTokens?: number },
): Promise<CrsiModificationResult> {
  // 新改动开始 ⇒ 上一条 pending 的决定目标已失效；本路径若被闸门拒绝会另记 gate 决定。
  pendingDecisionTarget = null
  pendingUserLessons = null
  // 上一轮的测量读数同样失效：pending-verdict.json 是磁盘状态，进程退出后仍在，
  // 而 pendingSandbox（内存单例）已不在 ⇒ 不清就会拿旧测量判新候选。
  setPendingVerdict(null)
  const origin = opts?.origin
  const proposalTokens = opts?.proposalTokens
  // 完整覆盖闸：自修改必须声明 blastRadius，否则 fail-closed（在 worktree 之前，零副作用）。
  const blastRadiusError = validateBlastRadius(proposal)
  if (blastRadiusError) {
    recordGateDecision(proposal, blastRadiusError, origin, proposalTokens)
    return {
      modification: {
        id: 'crsi-mod-rejected-blast-radius',
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent ?? '',
        crsiInsightId: proposal.crsiInsightId,
        timestamp: new Date().toISOString(),
      },
      applied: false,
      phase: 'failed',
      error: blastRadiusError,
    }
  }

  // B_H 收敛闸：合并型提案不得抬高脚手架成本。
  // 位置与 blast radius 闸同序 —— 都在 worktree 之前，纯字符串比较、零磁盘 I/O、零副作用。
  const convergenceError = validateMergeConvergence(proposal)
  if (convergenceError) {
    recordGateDecision(proposal, convergenceError, origin, proposalTokens)
    return {
      modification: {
        id: 'crsi-mod-rejected-merge-convergence',
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent ?? '',
        crsiInsightId: proposal.crsiInsightId,
        timestamp: new Date().toISOString(),
      },
      applied: false,
      phase: 'failed',
      error: convergenceError,
    }
  }

  // 内容闸（第三道 pre-worktree 闸）：写回进常驻上下文的内容必须过确定性筛查。
  // 位置与 blast radius / 收敛闸同序 —— 纯字符串比较、零磁盘 I/O、零副作用。
  const contentError = validateProposalContent(proposal)
  if (contentError) {
    recordGateDecision(proposal, contentError, origin, proposalTokens)
    return {
      modification: {
        id: 'crsi-mod-rejected-content-screen',
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent ?? '',
        crsiInsightId: proposal.crsiInsightId,
        timestamp: new Date().toISOString(),
      },
      applied: false,
      phase: 'failed',
      error: contentError,
    }
  }

  // 组件一致性闸（P1b）：声明的来源必须是该来源唯一合法的目标文件族。
  // 位置与前三道同序 —— 纯字符串比较、零磁盘 I/O、零副作用。
  const originError = validateProposalOrigin(proposal, origin)
  if (originError) {
    recordGateDecision(proposal, originError, origin, proposalTokens)
    return {
      modification: {
        id: 'crsi-mod-rejected-origin-mismatch',
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent ?? '',
        crsiInsightId: proposal.crsiInsightId,
        timestamp: new Date().toISOString(),
      },
      applied: false,
      phase: 'failed',
      error: originError,
    }
  }

  // 新的修改使上一次的测量失效 —— 不让旧基线挂到新合并上。
  pendingProbation = null
  pendingFilePath = proposal.filePath
  sandbox.createWorktree()

  const applied = sandbox.applyModification({
    id: `crsi-mod-${randomUUID().slice(0, 8)}`,
    description: proposal.description,
    filePath: proposal.filePath,
    newContent: proposal.newContent,
    originalContent: proposal.originalContent ?? '',
    crsiInsightId: proposal.crsiInsightId,
    timestamp: new Date().toISOString(),
  })

  // apply 失败（受保护路径 / 路径穿越 / 内容不一致）——不跑测试，直接回滚。
  if (!applied.applied) {
    recordGateDecision(proposal, applied.error ?? 'apply failed', origin, proposalTokens)
    sandbox.rollback()
    applied.phase = 'failed' // rollback() 会把 phase 置为 'rolled-back'；恢复为 'failed'
    return applied
  }

  const testResult = sandbox.runTests()
  applied.testResult = testResult

  if (!testResult.passed) {
    sandbox.rollback()
    applied.phase = 'failed'
    // 把沙箱的读数带出去：没有这一行，调用方只显示「❌ 修改未通过（phase: failed）。」
    // 而没有任何原因 —— 真实运行（2026-11-25）里那条原因正是
    // `sh: vitest: command not found`，被吞掉后修复无从下手。
    applied.error = `Sandbox tests failed (${testResult.failedTests} failed):\n${testResult.output.slice(-1500)}`
    recordGateDecision(
      proposal,
      `Sandbox tests failed (${testResult.failedTests} failed)`,
      origin,
      proposalTokens,
    )
    return applied
  }

  // Reward gate：奖励分数不得低于上次记录（防跨合并退化）。
  // 默认机制哨兵；可插拔——调用方传 opts.rewardFn 换用其他奖励源（如任务表现）。
  const rewardFn = opts?.rewardFn ?? mechanismSentinel()

  // 三态，不是两态：判了它差 / 判了它好 / **没能判**。
  // 「没能判」必须走自己的名字 —— 否则量具故障会被读成候选缺陷，把一次
  // 基础设施事故说成「这次改动让它退化了」。
  let report: ScoreReport
  try {
    report = await rewardFn.evaluate()
  } catch (err) {
    // 此前这个 await 裸在外面：抛错会穿出本函数，`createWorktree` 建的
    // worktree 永不回收，调用方拿到的是异常而不是裁定。
    sandbox.rollback()
    applied.phase = 'failed'
    applied.error = `Harness unavailable (${rewardFn.name}): ${
      err instanceof Error ? err.message : String(err)
    } —— 未判定改动本身`
    return applied
  }

  // 量具先自证：分数只在「电池确实跑满了」时才可采信。
  // 缺了它，`score` 的 `results.length > 0 ? … : 100` 会让**空结果集读作满分**。
  if (report.results) {
    const unusable = instrumentFailure(report, rewardFn.minContracts)
    if (unusable) {
      sandbox.rollback()
      applied.phase = 'failed'
      applied.error = `Harness unavailable (${rewardFn.name}): ${unusable} —— 未判定改动本身`
      return applied
    }
  } else {
    applied.rewardNote = `${rewardFn.name} 不提供逐契约结果 ⇒ anchor 闸未施加`
  }

  // 细粒度防回退：anchor 契约（安全/机制不变量）任一翻转 PASS→FAIL 即拒，
  // 即使总分因新增契约而上升也被拦（比「总分不退化」更严格）。
  // 注意：奖励源不报逐契约结果时这里恒为空 —— 该情形已由上面的 rewardNote 声明。
  const anchors = regressedAnchors(report.results ?? [])
  if (anchors.length > 0) {
    sandbox.rollback()
    applied.phase = 'failed'
    applied.error = `Anchor regression: ${anchors.join(', ')}`
    recordGateDecision(proposal, applied.error, origin, proposalTokens)
    return applied
  }
  // 第二道闸（GUARD，2611.23476）：有逐契约历史时看**方向性 regret** ——
  // 收益必须超过回归；没有历史（首跑）或契约集合变了（新增/移除）时方向性比较
  // 不成立，退回标量分数闸（分母变了，分数不可比）。
  const history = getContractHistory(rewardFn.name, 1)
  const comparable =
    report.results !== undefined && history.length > 0
      ? directionalRegret(report.results, history)
      : null
  const setChanged =
    comparable !== null && (comparable.newContracts.length > 0 || comparable.gone.length > 0)

  if (comparable && !setChanged) {
    const gate = softHurtGate(comparable)
    if (!gate.pass) {
      sandbox.rollback()
      applied.phase = 'failed'
      applied.error = `Directional regret gate (${rewardFn.name}): ${gate.reason}`
      recordGateDecision(proposal, applied.error, origin, proposalTokens)
      return applied
    }
    // 过闸也要让人看见两侧的数：修好 3 条、弄坏 1 条是**放行**，但读者有权知道
    // 那 1 条是什么这次弄坏的。两侧全零（或只有抖动）不占一行。
    if (
      comparable.newlyBroken.length +
        comparable.newlyFixed.length +
        comparable.stillFailing.length >
      0
    ) {
      applied.regretNote = formatRegretNote(comparable)
    }
  } else {
    const last = getLastEvalScore(rewardFn.name)
    if (last !== null && report.score < last) {
      sandbox.rollback()
      applied.phase = 'failed'
      applied.error = `Reward regression (${rewardFn.name}): score ${report.score} < last ${last}`
      recordGateDecision(proposal, applied.error, origin, proposalTokens)
      return applied
    }
  }
  appendEvalScore(rewardFn.name, report)

  applied.phase = 'passed'
  applied.diff = sandbox.getDiff()
  pendingSandbox = sandbox
  return applied
}

/** 是否有待批准的修改（仓库沙箱或用户级 lessons 提案）。 */
export function hasPending(): boolean {
  return pendingSandbox !== null || pendingUserLessons !== null
}

/** 人类批准：merge 进仓库并清理 worktree；成功且有测量时开试用期。 */
export function approvePending(opts?: { forceReason?: string }): {
  success: boolean
  message: string
  probationOpened?: boolean
  direction?: CrsiDirection
} {
  const forceReason = opts?.forceReason?.trim()
  const forceFields = forceReason
    ? { forced: true as const, forceReason: forceReason.slice(0, 500) }
    : {}
  if (!pendingSandbox && pendingUserLessons) {
    const pending = pendingUserLessons
    const target = pendingDecisionTarget
    pendingUserLessons = null
    pendingProbation = null
    pendingFilePath = null
    pendingDecisionTarget = null
    let written = false
    let writeError = ''
    try {
      mkdirSync(dirname(pending.filePath), { recursive: true })
      atomicWriteFileSync(pending.filePath, pending.newContent, { mode: 0o600 })
      written = true
    } catch (err) {
      writeError = err instanceof Error ? err.message : String(err)
    }
    if (target) {
      const evalQueries = currentEvalQueries()
      try {
        appendDecision({
          id: target.id,
          source: 'human',
          decision: 'approved',
          outcome: written ? 'merged' : 'merge-failed',
          ...forceFields,
          ...(target.origin ? { origin: target.origin } : {}),
          ...(target.realizationKind ? { realizationKind: target.realizationKind } : {}),
          ...(target.problemKey ? { problemKey: target.problemKey } : {}),
          ...(target.filePath ? { filePath: target.filePath } : {}),
          ...(target.description ? { description: target.description } : {}),
          ...(target.baseContentHash ? { baseContentHash: target.baseContentHash } : {}),
          ...(target.candidateContentHash
            ? { candidateContentHash: target.candidateContentHash }
            : {}),
          ...(target.proposalTokens !== undefined ? { proposalTokens: target.proposalTokens } : {}),
          ...(target.target ? { target: target.target } : {}),
          ...(evalQueries !== undefined ? { evalQueries } : {}),
          timestamp: new Date().toISOString(),
        })
      } catch {
        // 台账写入失败不改变结果
      }
    }
    if (!written) {
      return { success: false, message: `写入用户级教训失败：${writeError}` }
    }
    return { success: true, message: `已写入用户级教训文件：${pending.filePath}` }
  }
  if (!pendingSandbox) {
    return { success: false, message: '没有待批准的修改。先运行 /crsi modify。' }
  }
  const sandbox = pendingSandbox
  const probation = pendingProbation
  const filePath = pendingFilePath
  const target = pendingDecisionTarget
  pendingSandbox = null
  pendingProbation = null
  pendingFilePath = null
  pendingDecisionTarget = null
  const merged = sandbox.merge()
  sandbox.finalize()
  // 决定先于试用期登记：即使 merge 失败，人类「批准过」这个事实也要留下。
  let direction: CrsiDirection | undefined
  if (target) {
    const evalQueries = currentEvalQueries()
    try {
      appendDecision({
        id: target.id,
        source: 'human',
        decision: 'approved',
        outcome: merged.success && merged.commitHash ? 'merged' : 'merge-failed',
        ...forceFields,
        ...(merged.success && merged.commitHash ? { commitHash: merged.commitHash } : {}),
        ...(target.origin ? { origin: target.origin } : {}),
        ...(target.realizationKind ? { realizationKind: target.realizationKind } : {}),
        ...(target.rubricIds !== undefined && target.rubricIds.length > 0
          ? { rubricIds: target.rubricIds }
          : {}),
        ...(target.problemKey ? { problemKey: target.problemKey } : {}),
        ...(target.filePath ? { filePath: target.filePath } : {}),
        ...(target.description ? { description: target.description } : {}),
        ...(target.parentId !== undefined ? { parentId: target.parentId } : {}),
        ...(target.baseContentHash ? { baseContentHash: target.baseContentHash } : {}),
        ...(target.candidateContentHash
          ? { candidateContentHash: target.candidateContentHash }
          : {}),
        ...(target.proposalTokens !== undefined ? { proposalTokens: target.proposalTokens } : {}),
        ...(target.generalizationPlan ? { generalizationPlan: target.generalizationPlan } : {}),
        ...(target.contrastTaskIds !== undefined && target.contrastTaskIds.length > 0
          ? { contrastTaskIds: target.contrastTaskIds }
          : {}),
        ...(target.mechanismChecks !== undefined && target.mechanismChecks.length > 0
          ? { mechanismChecks: target.mechanismChecks }
          : {}),
        ...(target.target ? { target: target.target } : {}),
        ...(evalQueries !== undefined ? { evalQueries } : {}),
        timestamp: new Date().toISOString(),
      })
    } catch {
      // 台账写入失败不改变合并结果
    }
    if (target.directionId) {
      try {
        direction =
          recordDirectionDecision(target.directionId, {
            proposalId: target.id,
            decision: 'approved',
            outcome: merged.success && merged.commitHash ? 'merged' : 'merge-failed',
          }) ?? undefined
      } catch {
        // 方向台账是旁证，写入失败不改变合并结果
      }
    }
  }
  if (merged.success && merged.commitHash) {
    if (probation) {
      openProbation({
        ...probation,
        commitHash: merged.commitHash,
        ...(target ? { proposalId: target.id } : {}),
      })
      return { ...merged, probationOpened: true, ...(direction ? { direction } : {}) }
    }
    // 没有随机仪器也要**说出来**：静默跳过会让这次合并在 stats 里完全消失。
    if (filePath) {
      recordNoInstrument({
        filePath,
        commitHash: merged.commitHash,
        ...(target ? { proposalId: target.id } : {}),
      })
    }
  }
  return { ...merged, ...(direction ? { direction } : {}) }
}

/** 人类拒绝：丢弃 worktree；`reason` 可选，落进决定台账供下一次提议参考。 */
export function rejectPending(reason?: string): {
  success: boolean
  message: string
  direction?: CrsiDirection
} {
  if (!pendingSandbox && pendingUserLessons) {
    const target = pendingDecisionTarget
    pendingUserLessons = null
    pendingProbation = null
    pendingFilePath = null
    pendingDecisionTarget = null
    if (target) {
      const evalQueries = currentEvalQueries()
      try {
        appendDecision({
          id: target.id,
          source: 'human',
          decision: 'rejected',
          ...(reason ? { reason: reason.slice(0, 200) } : {}),
          ...(target.origin ? { origin: target.origin } : {}),
          ...(target.realizationKind ? { realizationKind: target.realizationKind } : {}),
          ...(target.problemKey ? { problemKey: target.problemKey } : {}),
          ...(target.filePath ? { filePath: target.filePath } : {}),
          ...(target.description ? { description: target.description } : {}),
          ...(target.proposalTokens !== undefined ? { proposalTokens: target.proposalTokens } : {}),
          ...(target.target ? { target: target.target } : {}),
          ...(evalQueries !== undefined ? { evalQueries } : {}),
          timestamp: new Date().toISOString(),
        })
      } catch {
        // 台账写入失败不改变拒绝结果
      }
    }
    return { success: true, message: '已丢弃用户级教训提案。' }
  }
  if (!pendingSandbox) {
    return { success: false, message: '没有待批准的修改。先运行 /crsi modify。' }
  }
  const sandbox = pendingSandbox
  const target = pendingDecisionTarget
  pendingSandbox = null
  pendingProbation = null
  pendingFilePath = null
  pendingDecisionTarget = null
  let direction: CrsiDirection | undefined
  if (target) {
    const evalQueries = currentEvalQueries()
    try {
      appendDecision({
        id: target.id,
        source: 'human',
        decision: 'rejected',
        ...(target.origin ? { origin: target.origin } : {}),
        ...(target.realizationKind ? { realizationKind: target.realizationKind } : {}),
        ...(target.rubricIds !== undefined && target.rubricIds.length > 0
          ? { rubricIds: target.rubricIds }
          : {}),
        ...(reason ? { reason: reason.slice(0, 200) } : {}),
        ...(target.problemKey ? { problemKey: target.problemKey } : {}),
        ...(target.filePath ? { filePath: target.filePath } : {}),
        ...(target.description ? { description: target.description } : {}),
        ...(target.parentId !== undefined ? { parentId: target.parentId } : {}),
        ...(target.baseContentHash ? { baseContentHash: target.baseContentHash } : {}),
        ...(target.candidateContentHash
          ? { candidateContentHash: target.candidateContentHash }
          : {}),
        ...(target.proposalTokens !== undefined ? { proposalTokens: target.proposalTokens } : {}),
        ...(target.generalizationPlan ? { generalizationPlan: target.generalizationPlan } : {}),
        ...(target.contrastTaskIds !== undefined && target.contrastTaskIds.length > 0
          ? { contrastTaskIds: target.contrastTaskIds }
          : {}),
        ...(target.mechanismChecks !== undefined && target.mechanismChecks.length > 0
          ? { mechanismChecks: target.mechanismChecks }
          : {}),
        ...(target.target ? { target: target.target } : {}),
        ...(evalQueries !== undefined ? { evalQueries } : {}),
        timestamp: new Date().toISOString(),
      })
    } catch {
      // 台账写入失败不改变拒绝结果
    }
    if (target.directionId) {
      try {
        direction =
          recordDirectionDecision(target.directionId, {
            proposalId: target.id,
            decision: 'rejected',
            ...(reason ? { reason } : {}),
          }) ?? undefined
      } catch {
        // 方向台账是旁证，写入失败不改变拒绝结果
      }
    }
  }
  return { ...sandbox.rollback(), ...(direction ? { direction } : {}) }
}
