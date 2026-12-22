/**
 * RHE 双轨候选（guidance + structural）与 combined 整合的确定性骨架（只读/提议辅助）——
 * 不进任何 verdict / 闸门 / 试用期。
 *
 *   - guidance 轨道改指令/记忆/skill 散文（`.md`），structural 轨道改可执行组件（代码）；
 *   - 同父本下两条轨道可各自产出独立候选；只有互补且机械兼容（同目标文件、无冲突）
 *     才合成一个 combined 候选，并单独评估、不继承任何独立候选分数；
 *   - 不可兼容/冲突/冗余时不强行合并：保留独立候选并说明原因；
 *   - 选择规则：候选必须严格优于父本才替换，并列优先 combined，否则保留父本。
 */
import { integrateProposals, type IntegrationConflict } from './proposal-integration'
import type { RubricRealizationKind } from './crsi-rubrics'

export type DualCandidateKind = 'guidance' | 'structural'
export type DualCandidateTrack = DualCandidateKind | 'combined'

export interface DualCandidateManifest {
  id: string
  kind: DualCandidateKind
  targetFile: string
  content: string
  rubricIds: string[]
  summary?: string
}

export interface DualCandidateTrackPlan {
  kind: DualCandidateTrack
  available: boolean
  targetFile: string | null
  rubricIds: string[]
  reason?: string
}

export interface DualCandidatePlan {
  rubricIds: string[]
  tracks: DualCandidateTrackPlan[]
  combinedAvailable: boolean
}

export function classifyRealizationKind(filePath: string | undefined): RubricRealizationKind {
  if (!filePath) return 'guidance'
  return filePath.toLowerCase().endsWith('.md') ? 'guidance' : 'structural'
}

export function planDualCandidates(input: {
  skillFilePath?: string | null
  structuralFilePath?: string | null
  rubricIds?: string[]
}): DualCandidatePlan {
  const rubricIds = input.rubricIds ?? []
  const skillFile = input.skillFilePath?.trim() || null
  const structuralFile = input.structuralFilePath?.trim() || null
  const guidanceAvailable = skillFile !== null
  const structuralAvailable = structuralFile !== null
  const combinedAvailable = guidanceAvailable && structuralAvailable

  const guidance: DualCandidateTrackPlan = {
    kind: 'guidance',
    available: guidanceAvailable,
    targetFile: skillFile,
    rubricIds,
    ...(guidanceAvailable ? {} : { reason: '未提供 guidance（skill/memory）目标文件' }),
  }
  const structural: DualCandidateTrackPlan = {
    kind: 'structural',
    available: structuralAvailable,
    targetFile: structuralFile,
    rubricIds,
    ...(structuralAvailable ? {} : { reason: '未提供 structural（可执行组件）目标文件' }),
  }
  const combined: DualCandidateTrackPlan = {
    kind: 'combined',
    available: combinedAvailable,
    targetFile: combinedAvailable ? skillFile : null,
    rubricIds,
    ...(combinedAvailable
      ? {}
      : {
          reason: !guidanceAvailable
            ? '缺少 guidance 轨道，无法构造 combined 候选'
            : '缺少 structural 轨道，无法构造 combined 候选',
        }),
  }
  return {
    rubricIds,
    tracks: [guidance, structural, combined],
    combinedAvailable,
  }
}

export interface DualIntegrationResult {
  ok: boolean
  outcome:
    'combined' | 'guidance-only' | 'incompatible-targets' | 'conflict' | 'redundant' | 'error'
  content: string | null
  retained: DualCandidateKind[]
  conflicts: IntegrationConflict[]
  reason: string
}

export function integrateDualCandidates(input: {
  originalContent: string
  guidance: DualCandidateManifest
  structural?: DualCandidateManifest | null
}): DualIntegrationResult {
  const { originalContent, guidance, structural } = input
  if (!structural) {
    return {
      ok: false,
      outcome: 'guidance-only',
      content: null,
      retained: ['guidance'],
      conflicts: [],
      reason: '未提供 structural 候选，只保留 guidance 独立候选（不额外评估组合）',
    }
  }
  if (guidance.targetFile !== structural.targetFile) {
    return {
      ok: false,
      outcome: 'incompatible-targets',
      content: null,
      retained: ['guidance', 'structural'],
      conflicts: [],
      reason: '双轨目标文件不同：当前单文件整合器不能合并多文件候选，两者保留为独立候选分别评估',
    }
  }
  const result = integrateProposals(originalContent, [
    { name: 'guidance', content: guidance.content },
    { name: 'structural', content: structural.content },
  ])
  if (result.error) {
    return {
      ok: false,
      outcome: 'error',
      content: null,
      retained: ['guidance', 'structural'],
      conflicts: [],
      reason: `整合器未能运行：${result.error}`,
    }
  }
  if (result.conflicts.length > 0) {
    return {
      ok: false,
      outcome: 'conflict',
      content: null,
      retained: ['guidance', 'structural'],
      conflicts: result.conflicts,
      reason: '双轨候选修改同一段且内容不同，默认不强行合并；保留独立候选分别评估',
    }
  }
  if (result.merged.length === 2 && result.content !== null) {
    return {
      ok: true,
      outcome: 'combined',
      content: result.content,
      retained: ['guidance', 'structural'],
      conflicts: [],
      reason: '互补且无冲突：已合成 combined 候选（需独立评估，不继承独立候选分数）',
    }
  }
  const retained: DualCandidateKind[] = []
  if (
    result.merged.includes('guidance') ||
    (guidance.content !== originalContent && structural.content === originalContent)
  ) {
    retained.push('guidance')
  }
  if (
    result.merged.includes('structural') ||
    (structural.content !== originalContent && guidance.content === originalContent)
  ) {
    retained.push('structural')
  }
  if (retained.length === 0) {
    if (guidance.content !== originalContent) retained.push('guidance')
    else if (structural.content !== originalContent) retained.push('structural')
  }
  return {
    ok: false,
    outcome: 'redundant',
    content: null,
    retained,
    conflicts: [],
    reason: '至少一个候选与父本或另一候选重复，未新增 combined 候选；复用独立候选及其既有读数',
  }
}

export interface DualCandidateScore {
  kind: DualCandidateTrack
  score: number
}

export interface DualSelectionResult {
  selected: 'parent' | DualCandidateTrack
  selectedScore: number
  improved: boolean
  reason: string
}

const TRACK_PRIORITY: Record<DualCandidateTrack, number> = {
  combined: 3,
  guidance: 2,
  structural: 1,
}

export function selectDualCandidate(
  parentScore: number,
  candidates: DualCandidateScore[],
): DualSelectionResult {
  const valid = candidates.filter((c) => Number.isFinite(c.score))
  if (valid.length === 0) {
    return {
      selected: 'parent',
      selectedScore: parentScore,
      improved: false,
      reason: '无有效候选读数，保留父本',
    }
  }
  const max = Math.max(...valid.map((c) => c.score))
  if (max <= parentScore) {
    return {
      selected: 'parent',
      selectedScore: parentScore,
      improved: false,
      reason: '没有候选严格优于父本，保留父本（不因并列替换）',
    }
  }
  const best = valid
    .filter((c) => c.score === max)
    .sort((a, b) => TRACK_PRIORITY[b.kind] - TRACK_PRIORITY[a.kind])[0]!
  return {
    selected: best.kind,
    selectedScore: best.score,
    improved: true,
    reason: `选中 ${best.kind}（${best.score} > 父本 ${parentScore}）；同分按 combined > guidance > structural 确定性取舍`,
  }
}
