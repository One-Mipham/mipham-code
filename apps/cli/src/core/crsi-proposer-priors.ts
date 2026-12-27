/**
 * prose proposer 的「注入先验」块组装 + 消融工具（只读 / 实验用）。
 *
 * 论文《When, Where, and How Experience Becomes Structure》(arXiv 2611) §9.4 / §10.1
 * （Table 7「Repeated updates: later updates with and without retained experience」）
 * 把「保留的经验是否让下一次改进更有效」列为独立评估问题。生产 prose 生成路径在
 * 提示词里内联了若干「先验块」：
 *   - sim            尝试史 / 预测命中（SIM，`renderSimBlock`）
 *   - direction      同一方向上的历史尝试与诊断（EvalOpt，`renderDirectionBlock`）
 *   - failureTraces  失败题上模型输出的有界摘录（ArtRL，`renderFailureTracesBlock`）
 *   - failureMap     跨台账失败机制地图（N1，`renderFailureMapBlock`）
 *   - peerMemory     当前 gate 电池基线摘要（A5，`renderPeerMemoryBlock`）
 *   - rubrics        行为 rubric 分层记忆 top-k（RHE，`rubricsBlock`）
 *   - errorBook      两项 ErrorBook（要修复的退化 / 要保留的收益，`errorBookBlock`）
 *   - gapBoard       能力缺口榜（gate 池弱类别/弱任务，`gapBoardBlock`）
 * （负结果登记只在 `/crsi propose --explore` 回执里打印，**不进** prose 生成提示词，
 *  故不在本清单内。）
 *
 * 本模块把这份组装逻辑收成一个共享函数 —— 生产 `commands.ts` 与
 * `crsi-proposer-ablation.ts` 的「有先验」臂共用同一份实现，避免实验与生产漂移；
 * 另提供纯函数 `ablateProposerPriors` / `describeProposerPriors` 供 A/B 消融。
 * 不是闸门：不改判定、不写台账（写台账是消融实验的职责）。
 */
import { readFileSync } from 'node:fs'
import {
  readDecisions,
  readImprovements,
  renderFailureTracesBlock,
  latestFailureTraces,
  renderSimBlock,
  type ImprovementRecord,
  type CrsiDecision,
} from './improvement-track'
import {
  findOpenDirection,
  readDirections,
  renderDirectionBlock,
  type CrsiDirection,
} from './crsi-direction'
import { filterIgnoredSignals, findLessonsFile, readSignals } from './crsi-inbox'
import { buildRubricBlockForProposal, readRubrics } from './crsi-rubrics'
import { buildFailureMap, renderFailureMapBlock } from './crsi-failure-map'
import { computePeerMemory, renderPeerMemoryBlock } from './crsi-peer-memory'
import { buildErrorBook, renderErrorBookBlock } from './crsi-error-book'
import { computeGapBoard, renderGapBoardBlock } from './crsi-gap-board'
import {
  JUDGE_VERSION,
  loadPerformanceTasks,
  performanceBatteryDigest,
  resolveSkillName,
} from './task-performance'
import {
  PROSE_GENERATE_PROMPT_VERSION,
  type CrsiSignal,
  type ProseTargetContext,
} from './crsi-producer'
import type { ModelTier } from '../shared/types'

/** 可消融的注入先验块（顺序即渲染/报告里的规范顺序）。 */
export const PROPOSER_PRIOR_BLOCKS = [
  'sim',
  'direction',
  'failureTraces',
  'failureMap',
  'peerMemory',
  'rubrics',
  'errorBook',
  'gapBoard',
] as const

export type ProposerPriorBlock = (typeof PROPOSER_PRIOR_BLOCKS)[number]

export const PROPOSER_PRIOR_LABELS: Record<ProposerPriorBlock, string> = {
  sim: 'SIM 尝试史',
  direction: 'Direction 延续',
  failureTraces: '失败轨迹摘录',
  failureMap: '失败机制地图',
  peerMemory: '同伴记忆',
  rubrics: '行为 rubric',
  errorBook: 'ErrorBook 两项台账',
  gapBoard: '能力缺口榜',
}

/** 解析 `--blocks <a,b,c>`：缺省 = 全部块；未知名字报错而不是静默忽略。 */
export function parseProposerPriorBlocks(
  raw: string | undefined,
): { ok: true; blocks: ProposerPriorBlock[] } | { ok: false; error: string } {
  if (raw === undefined || raw.trim() === '') {
    return { ok: true, blocks: [...PROPOSER_PRIOR_BLOCKS] }
  }
  const names = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (names.length === 0) {
    return { ok: false, error: `--blocks 为空；可用: ${PROPOSER_PRIOR_BLOCKS.join(', ')}` }
  }
  const unknown = names.filter((n) => !(PROPOSER_PRIOR_BLOCKS as readonly string[]).includes(n))
  if (unknown.length > 0) {
    return {
      ok: false,
      error: `未知的块名 ${unknown.join(', ')}；可用: ${PROPOSER_PRIOR_BLOCKS.join(', ')}`,
    }
  }
  const set = new Set(names as ProposerPriorBlock[])
  return { ok: true, blocks: PROPOSER_PRIOR_BLOCKS.filter((b) => set.has(b)) }
}

export interface ProposerPriorsInput {
  /** 仓库根（相对路径 filePath 的解析基准；也用于定位 lessons 文件）。 */
  root: string
  filePath: string
  originalContent: string
  signal: Pick<CrsiSignal, 'category' | 'title' | 'suggestion'>
  /** 方向台账的目标键（`normalizeProblemKey(`${category}: ${title}`)`）。 */
  targetKey: string
  /** `--continue <id>` 指定的方向；缺席 = 按 targetKey + filePath 查 open 方向。 */
  continuedDirection?: CrsiDirection
  /** 实测模型 id（SIM 设置轴；缺席 = 未知）。 */
  model?: string
  /** 实测模型档位（仅 provider 显式声明时；缺席 = 未知）。 */
  modelTier?: ModelTier
  /** 依赖注入（测试用）；缺席 = 生产默认读侧。 */
  deps?: {
    readDirections?: () => CrsiDirection[]
    readImprovements?: () => ImprovementRecord[]
    readDecisions?: () => CrsiDecision[]
    readSignals?: typeof readSignals
    readRubrics?: typeof readRubrics
  }
}

/**
 * 组装生产 prose 提示词的「目标上下文」（simBlock + 各先验块 + taskIds）。
 * 与 `commands.ts` 的 prose 路径逐字段同构 —— 两个调用点共用这一份实现。
 * 空块一律**不写键**（与既有「空串不占提示词行」的纯增量约定一致）。
 */
export function buildProposerPriors(input: ProposerPriorsInput): ProseTargetContext {
  const readDir = input.deps?.readDirections ?? readDirections
  const readImp = input.deps?.readImprovements ?? readImprovements
  const readDec = input.deps?.readDecisions ?? readDecisions
  const readSig = input.deps?.readSignals ?? readSignals
  const readRub = input.deps?.readRubrics ?? readRubrics

  const skill = resolveSkillName(input.filePath, input.originalContent)
  const directions = readDir()
  const directionForBlock =
    input.continuedDirection ?? findOpenDirection(directions, input.targetKey, input.filePath)
  const improvements = readImp()
  const currentDecisions = readDec()

  const failureTracesBlock = skill
    ? renderFailureTracesBlock(latestFailureTraces(improvements, skill))
    : ''

  let lessonsForMap = ''
  try {
    const lessonsPath = findLessonsFile(input.root)
    if (lessonsPath) lessonsForMap = readFileSync(lessonsPath, 'utf-8')
  } catch {
    // 教训文件不可读不阻断提示词组装；地图仍由其余台账构建
  }
  const failureMapBlock = renderFailureMapBlock(
    buildFailureMap({
      signals: filterIgnoredSignals(readSig()),
      records: improvements,
      decisions: currentDecisions,
      lessons: lessonsForMap,
    }),
  )

  const peerMemoryBlock = skill
    ? renderPeerMemoryBlock(
        computePeerMemory(
          improvements,
          skill,
          loadPerformanceTasks().filter((t) => t.skill === skill),
        ),
      )
    : ''

  const rubricsBlock = buildRubricBlockForProposal({
    directions,
    records: improvements,
    decisions: currentDecisions,
    stored: readRub(),
    ...(skill ? { skillName: skill } : {}),
    filePath: input.filePath,
    signalTitle: input.signal.title,
    signalSuggestion: input.signal.suggestion,
  })

  const errorBookBlock = skill
    ? renderErrorBookBlock(buildErrorBook(improvements, { skillName: skill }))
    : ''

  const gapBoardBlock = skill
    ? renderGapBoardBlock(computeGapBoard(loadPerformanceTasks(), improvements, currentDecisions), {
        skill,
      })
    : ''

  const taskIds = skill
    ? loadPerformanceTasks()
        .filter((t) => t.skill === skill)
        .map((t) => t.id)
    : []

  return {
    simBlock: renderSimBlock(
      improvements,
      undefined,
      {
        model: input.model,
        modelTier: input.modelTier,
        skill,
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
        promptVersion: PROSE_GENERATE_PROMPT_VERSION,
      },
      currentDecisions,
    ),
    taskIds,
    ...(directionForBlock ? { directionBlock: renderDirectionBlock(directionForBlock) } : {}),
    ...(failureTracesBlock ? { failureTracesBlock } : {}),
    ...(failureMapBlock ? { failureMapBlock } : {}),
    ...(peerMemoryBlock ? { peerMemoryBlock } : {}),
    ...(rubricsBlock ? { rubricsBlock } : {}),
    ...(errorBookBlock ? { errorBookBlock } : {}),
    ...(gapBoardBlock ? { gapBoardBlock } : {}),
  }
}

/**
 * 返回一份**去掉指定先验块**的目标上下文副本（缺席 = 屏蔽全部 `PROPOSER_PRIOR_BLOCKS`）。
 * taskIds 保留 —— 它是输出 schema 的允许清单，不是先验；其余未屏蔽的块原样保留。
 * `sim` 块屏蔽为空串；其余可选块删键（`buildGenerateProsePrompt` 对空串/缺席同处理）。
 */
export function ablateProposerPriors(
  target: ProseTargetContext,
  blocks: readonly ProposerPriorBlock[] = PROPOSER_PRIOR_BLOCKS,
): ProseTargetContext {
  const removed = new Set(blocks)
  const out: ProseTargetContext = {
    simBlock: removed.has('sim') ? '' : target.simBlock,
    taskIds: target.taskIds,
  }
  if (!removed.has('direction') && target.directionBlock !== undefined) {
    out.directionBlock = target.directionBlock
  }
  if (!removed.has('failureTraces') && target.failureTracesBlock !== undefined) {
    out.failureTracesBlock = target.failureTracesBlock
  }
  if (!removed.has('failureMap') && target.failureMapBlock !== undefined) {
    out.failureMapBlock = target.failureMapBlock
  }
  if (!removed.has('peerMemory') && target.peerMemoryBlock !== undefined) {
    out.peerMemoryBlock = target.peerMemoryBlock
  }
  if (!removed.has('rubrics') && target.rubricsBlock !== undefined) {
    out.rubricsBlock = target.rubricsBlock
  }
  if (!removed.has('errorBook') && target.errorBookBlock !== undefined) {
    out.errorBookBlock = target.errorBookBlock
  }
  if (!removed.has('gapBoard') && target.gapBoardBlock !== undefined) {
    out.gapBoardBlock = target.gapBoardBlock
  }
  return out
}

/** 各先验块的字符数（缺席/空串 = 0）—— 报告里用来看「这次消融到底屏蔽了什么」。 */
export function describeProposerPriors(
  target: ProseTargetContext,
): Record<ProposerPriorBlock, number> {
  return {
    sim: target.simBlock.length,
    direction: target.directionBlock?.length ?? 0,
    failureTraces: target.failureTracesBlock?.length ?? 0,
    failureMap: target.failureMapBlock?.length ?? 0,
    peerMemory: target.peerMemoryBlock?.length ?? 0,
    rubrics: target.rubricsBlock?.length ?? 0,
    errorBook: target.errorBookBlock?.length ?? 0,
    gapBoard: target.gapBoardBlock?.length ?? 0,
  }
}
