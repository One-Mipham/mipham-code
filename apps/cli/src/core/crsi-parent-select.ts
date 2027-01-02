/**
 * 父本选择（P1-4）：`/crsi propose --parent <best|stepstone|champion|<id>>` 与
 * `/crsi modify --parent ...` 的解析与解析侧。
 *
 * 默认仍保底 `resolveParentDecisionId`（同文件上一条已合并决定，无则显式根 null）；
 * 显式选项只做一件事：把已经存在的归档读数（最佳分支、踏脚石、选择护栏维度冠军）
 * 或人工给定的决定/记录 id 变成 lineage.parentId，**不**自动改任何判定或闸门。
 */
import { findBestBranch, findSteppingStones } from './crsi-archive'
import { computeSelectionGuard } from './crsi-selection-guard'
import {
  resolveParentDecisionId,
  type CrsiDecision,
  type ImprovementRecord,
} from './improvement-track'

export type ParentSource = 'default' | 'best' | 'stepstone' | 'champion' | 'explicit'

export interface ParentSelection {
  ok: true
  parentId: string | null
  source: ParentSource
  /** 给回执看的短标签（如 `best(<id>)` / `last-merged`）。 */
  label: string
}

export type ParentSelectionResult = ParentSelection | { ok: false; error: string }

/** 从参数数组取出 `--parent <spec>` / `--parent=<spec>`，返回剩余参数与值。 */
export function extractParentFlag(args: string[]): {
  args: string[]
  spec?: string
  error?: string
} {
  const out: string[] = []
  let spec: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--parent') {
      const next = args[i + 1]
      if (!next || next.startsWith('--')) {
        return {
          args,
          error: '`--parent` 需要值：best | stepstone | champion | <decisionId|recordId>。',
        }
      }
      if (spec !== undefined) return { args, error: '`--parent` 只能给一次。' }
      spec = next.trim()
      i++
      continue
    }
    if (arg.startsWith('--parent=')) {
      if (spec !== undefined) return { args, error: '`--parent` 只能给一次。' }
      spec = arg.slice('--parent='.length).trim()
      if (!spec) {
        return {
          args,
          error: '`--parent` 需要值：best | stepstone | champion | <decisionId|recordId>。',
        }
      }
      continue
    }
    out.push(arg)
  }
  return { args: out, ...(spec !== undefined ? { spec } : {}) }
}

export function resolveParentChoice(
  spec: string | undefined,
  decisions: CrsiDecision[],
  records: ImprovementRecord[],
  filePath: string,
): ParentSelectionResult {
  const trimmed = spec?.trim()
  if (!trimmed) {
    const parentId = resolveParentDecisionId(decisions, filePath)
    return { ok: true, parentId, source: 'default', label: 'last-merged' }
  }
  if (trimmed === 'best') {
    const best = findBestBranch(records, decisions)
    if (!best) return { ok: false, error: '没有可用的最佳分支（台账里没有带 postScores 的记录）。' }
    return { ok: true, parentId: best.id, source: 'best', label: `best(${best.id})` }
  }
  if (trimmed === 'stepstone') {
    const stones = findSteppingStones(records)
    if (stones.length === 0) {
      return { ok: false, error: '没有可用的踏脚石候选（无「无收益但后继 improved」的测量记录）。' }
    }
    const match = stones.find((s) => s.filePath === filePath) ?? stones[0]!
    return {
      ok: true,
      parentId: match.recordId,
      source: 'stepstone',
      label: `stepstone(${match.recordId})`,
    }
  }
  if (trimmed === 'champion') {
    const guard = computeSelectionGuard(records)
    if (!guard.measured || guard.champions.length === 0) {
      return { ok: false, error: '没有可用的维度冠军（选择护栏回放无可测维度）。' }
    }
    const champion = guard.champions[0]!
    return {
      ok: true,
      parentId: champion.recordId,
      source: 'champion',
      label: `champion:${champion.dimension}(${champion.recordId})`,
    }
  }
  const exists = decisions.some((d) => d.id === trimmed) || records.some((r) => r.id === trimmed)
  if (!exists) {
    return {
      ok: false,
      error: `找不到父本 id「${trimmed}」（需为 best | stepstone | champion 或台账中已有的决定/记录 id）。`,
    }
  }
  return { ok: true, parentId: trimmed, source: 'explicit', label: `id(${trimmed})` }
}

export function formatParentSelection(p: ParentSelection): string {
  return p.source === 'default'
    ? `🌿 父本: last-merged（${p.parentId ?? '显式根 null'}）`
    : `🌿 父本: ${p.label} [--parent ${p.source}]`
}
