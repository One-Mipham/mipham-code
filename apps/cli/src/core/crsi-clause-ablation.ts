/**
 * 单条款消融（per-clause ablation，只读诊断 / 测量工具）—— 永不进 verdict / 闸门 /
 * 试用期。
 *
 * 已有 `crsi-clause-effect.ts` 只把整次 skill 改动的所有新增条款当成一组，比较整块
 * 的失败签名变化；这里进一步把**每条新增条款单独删掉**，在冻结任务电池上做配对测量
 * （全量 skill vs 删去一条的 skill），报告该条款相对全量的贡献方向：
 *   - helps   ：全量 − 消融 ≥ 阈值（删掉它变差 ⇒ 条款在帮忙）
 *   - harms   ：全量 − 消融 ≤ −阈值（删掉它变好 ⇒ 条款是负担）
 *   - inconclusive：变化落在噪声/阈值内
 *   - unmeasured   ：该条款测量失败（不补 0）
 *
 * 复用量具 `measureSkillDeltaRepeated`（自带仪器一致性检查与可测门），
 * 每条款独立一条记录，写入 `~/.mipham/crsi/clause-ablations.jsonl`（0600）。
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { miphamHome } from './paths'
import { appendRegularFileSync, readRegularFileSync } from '../shared/regular-file'
import { buildImprovementReport, contentHash, type ImprovementVerdict } from './improvement-track'
import { measureSkillDeltaRepeated, type SkillDeltaSample } from './task-performance'
import type { Llm } from '../providers/llm'

export const CLAUSE_ABLATION_MAX_CLAUSES = 5

export interface ClauseAblationVariant {
  clauseHash: string
  clauseText: string
  clauseChars: number
  lineNumber: number
  ablatedContent: string
}

function splitSkillContent(content: string): { prefix: string; body: string } {
  const match = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/)
  if (!match) return { prefix: '', body: content }
  return { prefix: match[0], body: content.slice(match[0].length) }
}

function trimmedNonEmpty(lines: string[]): string[] {
  return lines.map((l) => l.trim()).filter((l) => l.length > 0)
}

/**
 * 从 old → new 中逐条列出新增条款（与 `extractChangedClauseLines` 同一计数口径），
 * 为每条生成一份「只删掉这一行」的 new 内容。重复新增行删除任意一次产生相同文本时
 * 只保留一个变体。只删除不改写 ⇒ 空数组。
 */
export function planClauseAblations(
  originalContent: string,
  newContent: string,
): ClauseAblationVariant[] {
  const oldBody = splitSkillContent(originalContent).body
  const { prefix, body } = splitSkillContent(newContent)
  const oldCounts = new Map<string, number>()
  for (const line of trimmedNonEmpty(oldBody.split('\n'))) {
    oldCounts.set(line, (oldCounts.get(line) ?? 0) + 1)
  }
  const lines = body.split('\n')
  const addedIndices: number[] = []
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i]!.trim()
    if (!trimmed) continue
    const remaining = oldCounts.get(trimmed) ?? 0
    if (remaining > 0) oldCounts.set(trimmed, remaining - 1)
    else addedIndices.push(i)
  }
  const prefixLineCount = prefix.length === 0 ? 0 : prefix.split('\n').length - 1
  const seen = new Set<string>()
  const variants: ClauseAblationVariant[] = []
  for (const idx of addedIndices) {
    const clauseText = lines[idx]!.trim()
    const ablatedBody = lines.filter((_, i) => i !== idx).join('\n')
    const ablatedContent = prefix + ablatedBody
    if (ablatedContent === newContent || seen.has(ablatedContent)) continue
    seen.add(ablatedContent)
    variants.push({
      clauseHash: contentHash(clauseText),
      clauseText,
      clauseChars: clauseText.length,
      lineNumber: prefixLineCount + idx + 1,
      ablatedContent,
    })
  }
  return variants
}

export type ClauseAttribution = 'helps' | 'harms' | 'inconclusive' | 'unmeasured'

export interface ClauseAblationReading {
  clauseHash: string
  clauseText: string
  clauseChars: number
  lineNumber: number
  measurable: boolean
  reason?: 'measure-null'
  deltaMean: number | null
  noise: number | null
  minEffect: number | null
  verdict: ImprovementVerdict | null
  attribution: ClauseAttribution
}

export interface ClauseAblationSummaryCounts {
  helps: number
  harms: number
  inconclusive: number
  unmeasured: number
}

export interface ClauseAblationRecord {
  id: string
  timestamp: string
  skillName: string
  filePath: string
  sinceRef?: string
  k: number
  model?: string
  fullClauseCount: number
  planned: number
  measured: number
  skippedOverCap: number
  readings: ClauseAblationReading[]
  summary: ClauseAblationSummaryCounts
  reason?: 'no-changed-clauses'
}

export interface ClauseAblationRunOptions {
  k?: number
  now: string
  model?: string
  maxClauses?: number
  deps?: {
    measure?: typeof measureSkillDeltaRepeated
  }
}

function emptyCounts(): ClauseAblationSummaryCounts {
  return { helps: 0, harms: 0, inconclusive: 0, unmeasured: 0 }
}

function attributionOf(verdict: ImprovementVerdict): ClauseAttribution {
  if (verdict === 'improved') return 'helps'
  if (verdict === 'regressed') return 'harms'
  return 'inconclusive'
}

export async function runClauseAblation(
  input: {
    skillName: string
    filePath: string
    originalContent: string
    fullContent: string
    sinceRef?: string
  },
  llm: Llm,
  opts: ClauseAblationRunOptions,
): Promise<ClauseAblationRecord> {
  const k = opts.k ?? 3
  const measure = opts.deps?.measure ?? measureSkillDeltaRepeated
  const allVariants = planClauseAblations(input.originalContent, input.fullContent)
  const base = {
    id: randomUUID(),
    timestamp: opts.now,
    skillName: input.skillName,
    filePath: input.filePath,
    ...(input.sinceRef ? { sinceRef: input.sinceRef } : {}),
    k,
    ...(opts.model ? { model: opts.model } : {}),
  }
  if (allVariants.length === 0) {
    return {
      ...base,
      fullClauseCount: 0,
      planned: 0,
      measured: 0,
      skippedOverCap: 0,
      readings: [],
      summary: emptyCounts(),
      reason: 'no-changed-clauses',
    }
  }
  const maxClauses = Math.max(1, opts.maxClauses ?? CLAUSE_ABLATION_MAX_CLAUSES)
  const variants = allVariants.slice(0, maxClauses)
  const readings: ClauseAblationReading[] = []
  const summary = emptyCounts()
  let measured = 0
  for (const variant of variants) {
    const baseReading = {
      clauseHash: variant.clauseHash,
      clauseText: variant.clauseText,
      clauseChars: variant.clauseChars,
      lineNumber: variant.lineNumber,
    }
    const sample: SkillDeltaSample | null = await measure(
      llm,
      {
        filePath: input.filePath,
        originalContent: variant.ablatedContent,
        newContent: input.fullContent,
      },
      { k },
    )
    if (!sample) {
      summary.unmeasured += 1
      readings.push({
        ...baseReading,
        measurable: false,
        reason: 'measure-null',
        deltaMean: null,
        noise: null,
        minEffect: null,
        verdict: null,
        attribution: 'unmeasured',
      })
      continue
    }
    const report = buildImprovementReport(sample, [input.filePath], undefined, {
      ...(opts.model ? { model: opts.model } : {}),
    })
    const attribution = attributionOf(report.verdict)
    summary[attribution] += 1
    measured += 1
    readings.push({
      ...baseReading,
      measurable: true,
      deltaMean: report.deltaMean,
      noise: report.noise,
      minEffect: report.minEffect,
      verdict: report.verdict,
      attribution,
    })
  }
  return {
    ...base,
    fullClauseCount: allVariants.length,
    planned: variants.length,
    measured,
    skippedOverCap: allVariants.length - variants.length,
    readings,
    summary,
  }
}

export function clauseAblationsPath(): string {
  return miphamHome('crsi', 'clause-ablations.jsonl')
}

export function appendClauseAblationRecord(
  record: ClauseAblationRecord,
  path = clauseAblationsPath(),
): boolean {
  mkdirSync(dirname(path), { recursive: true })
  return appendRegularFileSync(path, JSON.stringify(record) + '\n', { mode: 0o600 })
}

export function readClauseAblations(path = clauseAblationsPath()): ClauseAblationRecord[] {
  const raw = readRegularFileSync(path)
  if (!raw) return []
  const out: ClauseAblationRecord[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      out.push(JSON.parse(trimmed) as ClauseAblationRecord)
    } catch {
      // 坏行跳过（与其它台账同一容错口径）
    }
  }
  return out
}

export interface ClauseAblationSummary {
  records: number
  clauses: number
  helps: number
  harms: number
  inconclusive: number
  unmeasured: number
  rows: Array<{ record: ClauseAblationRecord; reading: ClauseAblationReading }>
}

export function summarizeClauseAblations(records: ClauseAblationRecord[]): ClauseAblationSummary {
  const rows: Array<{ record: ClauseAblationRecord; reading: ClauseAblationReading }> = []
  let helps = 0
  let harms = 0
  let inconclusive = 0
  let unmeasured = 0
  for (const record of records) {
    for (const reading of record.readings ?? []) {
      rows.push({ record, reading })
      if (reading.attribution === 'helps') helps += 1
      else if (reading.attribution === 'harms') harms += 1
      else if (reading.attribution === 'inconclusive') inconclusive += 1
      else unmeasured += 1
    }
  }
  return {
    records: records.length,
    clauses: rows.length,
    helps,
    harms,
    inconclusive,
    unmeasured,
    rows,
  }
}

const CLAUSE_ABLATION_REPORT_LIMIT = 10

function signed(value: number | null): string {
  if (value === null) return '未测得'
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}`
}

export function renderClauseAblationReport(summary: ClauseAblationSummary): string {
  const lines: string[] = ['### 单条款消融（只读 · 未判定 · 不进任何闸门）']
  if (summary.records === 0) {
    lines.push(
      '暂无单条款消融读数（用 `/crsi handoff --skill <name> --since <sha> --ablate-clauses` 运行）。',
    )
  } else {
    lines.push(
      `记录 ${summary.records} 次 · 条款 ${summary.clauses} 条 · helps ${summary.helps} · harms ${summary.harms} · inconclusive ${summary.inconclusive} · unmeasured ${summary.unmeasured}`,
    )
    for (const { record, reading } of summary.rows.slice(0, CLAUSE_ABLATION_REPORT_LIMIT)) {
      lines.push(
        `- skill「${record.skillName}」 ${record.timestamp}: #${reading.clauseHash} ${reading.clauseText.slice(0, 60)}` +
          ` · 全量−消融 ${signed(reading.deltaMean)}（阈值 ${reading.minEffect === null ? '未测得' : reading.minEffect.toFixed(1)}）` +
          ` ⇒ ${reading.attribution}`,
      )
    }
    if (summary.rows.length > CLAUSE_ABLATION_REPORT_LIMIT) {
      lines.push(`… 另有 ${summary.rows.length - CLAUSE_ABLATION_REPORT_LIMIT} 条未列出`)
    }
  }
  lines.push(
    '只读：正差 = 删掉该条款使全量相对变差（条款在帮忙）；负差 = 条款是负担；未测得 ≠ 0，不进任何闸门。',
  )
  return lines.join('\n')
}
