/**
 * CRSI handoff 点火量具 —— 比较合并前后两版常驻教训块作为「改进器」的产出质量。
 *
 * 证据只追加台账、不拦合并；判定四态，`null` 始终表示「未测得」而不是 0。
 * 设计见 `docs/superpowers/specs/2026-12-10-crsi-handoff-design.md`。
 */
import type { CrsiSignal } from './crsi-producer'
import {
  buildCrsiLessonsBlock,
  extractCrsiLessonSummaries,
  selectResidentLessons,
} from './crsi-producer'

export type HandoffVerdict = 'better' | 'not-better' | 'inconclusive' | 'unmeasurable'

export type Headroom = 'ok' | 'none' | 'unknown'

/** 规范化标题：小写、非字母数字压成空格、去首尾空白。中英文与数字保留。 */
export function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** 把一份教训文件渲染成常驻块 —— 与 `loadAlwaysOnLessonsBlock` 共用同一个择点。 */
export function renderLessonsBlock(content: string): string {
  return buildCrsiLessonsBlock(selectResidentLessons(extractCrsiLessonSummaries(content)).resident)
}

/**
 * 选出可用于 handoff 的信号：规范化标题不在旧/新任一版教训原文里的，才算「两臂都没见过」。
 *
 * 从文件末尾向前取（越近的失败越相关），取满 `limit` 即停；不足不补造。
 * 子串比较是保守方向：短标题可能因落在别的词里被排除，宁可少测也不让记忆泄漏。
 */
export function selectEligibleSignals(
  signals: CrsiSignal[],
  oldLessons: string,
  newLessons: string,
  limit: number,
): CrsiSignal[] {
  const oldText = normalizeTitle(oldLessons)
  const newText = normalizeTitle(newLessons)
  const picked: CrsiSignal[] = []
  for (let i = signals.length - 1; i >= 0 && picked.length < limit; i--) {
    const title = normalizeTitle(signals[i]!.title)
    if (title && (oldText.includes(title) || newText.includes(title))) continue
    picked.push(signals[i]!)
  }
  return picked
}
