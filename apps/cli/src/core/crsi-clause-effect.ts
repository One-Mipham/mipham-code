/**
 * 技能散文激活 / 如实用法读数（survey §6「Harness Updating Is Not Harness Benefit」/ S3-3）—— 只读。
 *
 * 把两件事分开，避免把「条款进了提示词」读成「条款起了作用」：
 *   1. **激活**（`activated`）：改动条款是否出现在 on 臂提示词里。skill 正文整份注入 ⇒
 *      构造上为 true；这里仍按条款文本在 newContent 中实际核对后写入。
 *   2. **如实用法**（`benefit`）：失败签名 `wrong / seen` 是否随改动变化
 *      （benefited / worsened / unchanged / unmeasured）。用既有 `FailureComposition`
 *      做确定性算术，不含任何 LLM 判断。
 *
 * 边界：`wrong/seen` 是整次测量的失败签名代理，不是「条款被逐字遵守」的因果证明；
 * 未测得的臂记 null（不补 0），`clauseEffect` 字段缺席也不等于「未激活」。
 * 只记录、只渲染，不进 verdict / 闸门 / 试用期。
 */
import type { ClauseEffect, ImprovementRecord } from './improvement-track'
import { contentHash } from './improvement-track'
import type { FailureComposition } from './task-performance'

function splitNonEmptyTrimmed(content: string): string[] {
  return content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
}

/**
 * 确定性提取新增/变更条款行：原内容按出现次数消耗，新内容中多出来的非空行
 * （trim 后）即条款行。顺序保留；只删除不改写时返回空数组。
 */
export function extractChangedClauseLines(originalContent: string, newContent: string): string[] {
  const oldCounts = new Map<string, number>()
  for (const line of splitNonEmptyTrimmed(originalContent)) {
    oldCounts.set(line, (oldCounts.get(line) ?? 0) + 1)
  }
  const added: string[] = []
  for (const line of splitNonEmptyTrimmed(newContent)) {
    const remaining = oldCounts.get(line) ?? 0
    if (remaining > 0) {
      oldCounts.set(line, remaining - 1)
    } else {
      added.push(line)
    }
  }
  return added
}

function wrongSeen(composition: FailureComposition | undefined): number | null {
  if (!composition || composition.seen <= 0) return null
  return composition.wrong / composition.seen
}

function classifyBenefit(delta: number | null): ClauseEffect['benefit'] {
  if (delta === null) return 'unmeasured'
  if (delta < 0) return 'benefited'
  if (delta > 0) return 'worsened'
  return 'unchanged'
}

/**
 * 从 `originalContent → newContent` 的条款行 + 两臂失败构成算出 `clauseEffect`。
 * 没有新增/变更条款行时返回 null（不写该字段 —— 缺席 ≠ 未激活）。
 */
export function computeClauseEffect(input: {
  originalContent?: string
  newContent: string
  baselineComposition?: FailureComposition
  postComposition?: FailureComposition
}): ClauseEffect | null {
  const clauseLines = extractChangedClauseLines(input.originalContent ?? '', input.newContent)
  if (clauseLines.length === 0) return null
  const clauseText = clauseLines.join('\n')
  const activated = clauseLines.every((line) => input.newContent.includes(line))
  const baselineWrongSeen = wrongSeen(input.baselineComposition)
  const postWrongSeen = wrongSeen(input.postComposition)
  const wrongSeenDelta =
    baselineWrongSeen !== null && postWrongSeen !== null ? postWrongSeen - baselineWrongSeen : null
  return {
    clauseLines: clauseLines.length,
    clauseChars: clauseLines.reduce((sum, line) => sum + line.length, 0),
    clauseHash: contentHash(clauseText),
    activated,
    baselineWrongSeen,
    postWrongSeen,
    wrongSeenDelta,
    benefit: classifyBenefit(wrongSeenDelta),
  }
}

export interface ClauseEffectRow {
  id: string
  skillName: string
  timestamp: string
  effect: ClauseEffect
}

export interface ClauseEffectSummary {
  /** 带 clauseEffect 的记录数（按 id 去重，最新行胜出）。 */
  records: number
  /** 缺 clauseEffect 的记录数（旧记录 / 非正文改动 / 无新增条款 —— 未测得 ≠ 未激活）。 */
  withoutClauseEffect: number
  activated: number
  notActivated: number
  benefited: number
  worsened: number
  unchanged: number
  unmeasured: number
  /** activated 但 benefit !== benefited 的条数。 */
  activatedNotBenefited: number
  rows: ClauseEffectRow[]
}

function dedupeLatestById(records: ImprovementRecord[]): ImprovementRecord[] {
  const byId = new Map<string, ImprovementRecord>()
  for (const r of records) byId.set(r.id, r)
  return [...byId.values()]
}

export function summarizeClauseEffects(records: ImprovementRecord[]): ClauseEffectSummary {
  const deduped = dedupeLatestById(records)
  const rows: ClauseEffectRow[] = []
  let withoutClauseEffect = 0
  for (const r of deduped) {
    if (!r.clauseEffect) {
      withoutClauseEffect += 1
      continue
    }
    rows.push({
      id: r.id,
      skillName: r.skillName,
      timestamp: r.timestamp,
      effect: r.clauseEffect,
    })
  }
  rows.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || a.id.localeCompare(b.id))

  let activated = 0
  let notActivated = 0
  let benefited = 0
  let worsened = 0
  let unchanged = 0
  let unmeasured = 0
  let activatedNotBenefited = 0
  for (const { effect } of rows) {
    if (effect.activated) activated += 1
    else notActivated += 1
    if (effect.benefit === 'benefited') benefited += 1
    else if (effect.benefit === 'worsened') worsened += 1
    else if (effect.benefit === 'unchanged') unchanged += 1
    else unmeasured += 1
    if (effect.activated && effect.benefit !== 'benefited') activatedNotBenefited += 1
  }
  return {
    records: rows.length,
    withoutClauseEffect,
    activated,
    notActivated,
    benefited,
    worsened,
    unchanged,
    unmeasured,
    activatedNotBenefited,
    rows,
  }
}

export const CLAUSE_EFFECT_LIST_LIMIT = 10

function formatRate(rate: number | null): string {
  return rate === null ? '未测得' : `${(rate * 100).toFixed(1)}%`
}

function formatDeltaPp(delta: number | null): string {
  if (delta === null) return '未测得'
  const sign = delta > 0 ? '+' : ''
  return `${sign}${(delta * 100).toFixed(1)}pp`
}

/** `/crsi stats` 的技能散文激活 / 如实用法只读段。 */
export function renderClauseEffectReport(summary: ClauseEffectSummary): string {
  const lines: string[] = ['### 技能散文激活 / 如实用法（只读）']
  if (summary.records === 0) {
    lines.push(
      `暂无 clauseEffect 读数（${summary.withoutClauseEffect} 条记录缺字段 —— 缺席 ≠ 未激活）。`,
    )
  } else {
    lines.push(
      `激活: activated ${summary.activated} / not-activated ${summary.notActivated}` +
        `（共 ${summary.records} 条带读数，另有 ${summary.withoutClauseEffect} 条缺字段 —— 未测得）`,
    )
    lines.push(
      `如实用法（失败签名 wrong/seen 变化）: benefited ${summary.benefited} · worsened ${summary.worsened} · unchanged ${summary.unchanged} · unmeasured ${summary.unmeasured}`,
    )
    lines.push(
      `activated 但未 benefited: ${summary.activatedNotBenefited} 条（只读代理读数：失败签名未下降 ≠ 没按条款做）`,
    )
    for (const row of summary.rows.slice(0, CLAUSE_EFFECT_LIST_LIMIT)) {
      const e = row.effect
      lines.push(
        `- skill「${row.skillName}」 ${row.timestamp}: clause ${e.clauseLines} 行 / ${e.clauseChars} 字符（#${e.clauseHash}）` +
          ` · activated=${e.activated} · wrong/seen ${formatRate(e.baselineWrongSeen)} → ${formatRate(e.postWrongSeen)}` +
          `（Δ ${formatDeltaPp(e.wrongSeenDelta)}）· ${e.benefit}`,
      )
    }
    if (summary.rows.length > CLAUSE_EFFECT_LIST_LIMIT) {
      lines.push(`… 另有 ${summary.rows.length - CLAUSE_EFFECT_LIST_LIMIT} 条未列出`)
    }
  }
  lines.push(
    '只读：不判定、不进闸门，无 LLM 判断；失败签名 = wrong/seen 全测量代理（不是逐条款因果）；未测得的两臂不补 0。',
  )
  return lines.join('\n')
}
