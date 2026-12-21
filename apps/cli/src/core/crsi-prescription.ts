/**
 * Freehand 预设负担审计（只读 · 未判定）。
 *
 * Freehand 论文（arXiv 2612.02442）的核心发现：预设散文（A1 指导）在弱模型上是拐杖、
 * 在强模型上可能变成笼子；CRSI 的可编辑面恰恰是 prose skill 与常驻教训，却从未
 * 统计过自己往里面堆了多少祈使/禁止措辞，也没有按模型档位看效果。
 *
 * 本模块只读：纯算术，无 LLM，不改任何 verdict / 闸门 / 合并流程。
 * 缺席的档位记为「未知」，不冒充 `standard`。
 */
import type { ModelTier } from '../shared/types'
import type { ImprovementRecord } from './improvement-track'

export interface DuplicateGroup {
  normalized: string
  count: number
  lineNumbers: number[]
}

export interface NearDuplicatePair {
  a: string
  b: string
  /** 字符二元组 Jaccard 相似度（0–1）。 */
  similarity: number
}

export interface TextPrescriptionAudit {
  chars: number
  /** 字符数 ÷ 4 的粗估（不是 tokenizer 计数）。 */
  approxTokens: number
  /** 非代码围栏内的列表行（指令候选）。 */
  instructionLines: number
  /** 命中祈使/必然标记的行数（must / always / 必须 / 务必 …）。 */
  imperativeLines: number
  /** 命中禁止/限定标记的行数（never / do not / only / 禁止 / 不要 …）。 */
  prohibitiveLines: number
  duplicates: DuplicateGroup[]
  nearDuplicates: NearDuplicatePair[]
}

export interface PrescriptiveLoadAudit {
  skill: TextPrescriptionAudit
  lessons: TextPrescriptionAudit
  combined: TextPrescriptionAudit
  /** 实际注入每请求的常驻教训块（仅 resident 条）；缺席 = 未提供渲染输入，不是 0。 */
  residentLessons?: TextPrescriptionAudit
}

export interface TierOutcome {
  tier: ModelTier | 'unknown'
  records: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
}

export const PRESCRIPTION_TIER_ORDER: ReadonlyArray<ModelTier | 'unknown'> = [
  'frontier',
  'standard',
  'small',
  'unknown',
]

/** 祈使/禁止行相对基线增长达到该百分比即视为「急增」（启发式，只提示）。 */
export const PRESCRIPTIVE_GROWTH_THRESHOLD_PCT = 50

export interface PrescriptionDelta {
  before: TextPrescriptionAudit
  after: TextPrescriptionAudit
  /** 新增的非空内容行里命中祈使标记的行数。 */
  addedImperative: number
  /** 新增的非空内容行里命中禁止标记的行数。 */
  addedProhibitive: number
  /** 新增禁止行中命中「无差别/绝对」措辞的条数（never / always / any / 任何 / 所有 …）。 */
  addedBlanketProhibitions: number
  imperativeDelta: number
  prohibitiveDelta: number
  /** 基线为 0 时无百分比可算（null，不冒充 0% 或 ∞%）。 */
  imperativeGrowthPct: number | null
  prohibitiveGrowthPct: number | null
  /** 新增 blanket 禁止行样本（去空白原文，最多 3 条）。 */
  blanketSamples: string[]
  /** 是否触发启发式提示（只读提示，不是拒绝）。 */
  flagged: boolean
}

const IMPERATIVE_PATTERNS: readonly RegExp[] = [
  /\bmust\b/i,
  /\balways\b/i,
  /\brequired?\b/i,
  /必须/,
  /务必/,
  /始终/,
  /总是/,
  /一定/,
]

const PROHIBITIVE_PATTERNS: readonly RegExp[] = [
  /\bnever\b/i,
  /\bdo\s+not\b/i,
  /\bdon't\b/i,
  /\bavoid\b/i,
  /\bonly\b/i,
  /禁止/,
  /绝不/,
  /严禁/,
  /请勿/,
  /不要/,
  /不可/,
  /不得/,
  /不能/,
  /只能/,
  /只用/,
  /仅用/,
  /仅限/,
]

const LIST_LINE = /^(?:[-*+]|\d+[.)])\s+(.+)$/
/**
 * 「无差别禁止」措辞的启发式判据：绝对词（never/always）或全称量词
 * （all/any/every/任何/所有/一律…）。这是提示措辞风险的粗筛，不是语义判断。
 */
const BLANKET_PATTERNS: readonly RegExp[] = [
  /\bnever\b/i,
  /\balways\b/i,
  /\b(?:all|any|every|everything|nothing)\b/i,
  /任何/,
  /所有/,
  /一律/,
  /永远/,
  /全部/,
  /总是/,
  /绝不/,
  /严禁/,
]

function normalizeInstruction(line: string): string {
  return line
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function bigrams(s: string): Set<string> {
  const out = new Set<string>()
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2))
  return out
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const union = a.size + b.size - inter
  return union === 0 ? 0 : inter / union
}

/** 逐行抽取：跳过 frontmatter 与 fenced code block。 */
function contentLines(text: string): Array<{ lineNumber: number; raw: string }> {
  const rawLines = text.split(/\r?\n/)
  const out: Array<{ lineNumber: number; raw: string }> = []
  let i = 0
  if (rawLines[0]?.trim() === '---') {
    i = 1
    while (i < rawLines.length && rawLines[i]!.trim() !== '---') i++
    if (i < rawLines.length) i++
  }
  let inFence = false
  let fenceMarker = ''
  for (; i < rawLines.length; i++) {
    const raw = rawLines[i]!
    const trimmed = raw.trim()
    const fence = /^(```+|~~~+)/.exec(trimmed)
    if (fence) {
      const marker = fence[1]![0]!
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        inFence = false
        fenceMarker = ''
      }
      continue
    }
    if (inFence) continue
    out.push({ lineNumber: i + 1, raw })
  }
  return out
}

export function auditTextPrescription(text: string): TextPrescriptionAudit {
  const lines = contentLines(text)
  const instructionByNorm = new Map<string, number[]>()
  let instructionLines = 0
  let imperativeLines = 0
  let prohibitiveLines = 0

  for (const { lineNumber, raw } of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (IMPERATIVE_PATTERNS.some((re) => re.test(trimmed))) imperativeLines++
    if (PROHIBITIVE_PATTERNS.some((re) => re.test(trimmed))) prohibitiveLines++
    const m = LIST_LINE.exec(trimmed)
    if (!m) continue
    instructionLines++
    const normalized = normalizeInstruction(m[1]!)
    if (!normalized) continue
    const bucket = instructionByNorm.get(normalized) ?? []
    bucket.push(lineNumber)
    instructionByNorm.set(normalized, bucket)
  }

  const duplicates: DuplicateGroup[] = []
  for (const [normalized, lineNumbers] of instructionByNorm) {
    if (lineNumbers.length >= 2) {
      duplicates.push({ normalized, count: lineNumbers.length, lineNumbers })
    }
  }
  duplicates.sort((a, b) => b.count - a.count || a.normalized.localeCompare(b.normalized))

  // 先为每条指令预计算一次二元组；近重复比较前按长度比剪枝 —— 逐对重建集合
  // 在几百条指令上是平方级的（实测全量 skill 文本约 0.9s/次）。
  const distinct = [...instructionByNorm.keys()]
    .filter((s) => s.length >= 12)
    .map((s) => ({ s, grams: bigrams(s) }))
  const nearDuplicates: NearDuplicatePair[] = []
  for (let i = 0; i < distinct.length; i++) {
    const ai = distinct[i]!
    for (let j = i + 1; j < distinct.length; j++) {
      const bj = distinct[j]!
      const maxLen = Math.max(ai.s.length, bj.s.length)
      if (Math.abs(ai.s.length - bj.s.length) / maxLen > 0.5) continue
      const sim = jaccard(ai.grams, bj.grams)
      if (sim >= 0.8) nearDuplicates.push({ a: ai.s, b: bj.s, similarity: sim })
    }
  }
  nearDuplicates.sort(
    (x, y) => y.similarity - x.similarity || x.a.localeCompare(y.a) || x.b.localeCompare(y.b),
  )

  return {
    chars: text.length,
    approxTokens: Math.ceil(text.length / 4),
    instructionLines,
    imperativeLines,
    prohibitiveLines,
    duplicates,
    nearDuplicates,
  }
}

export function assessPrescriptiveLoad(
  skillText: string,
  lessonsText: string,
  residentLessonsText?: string,
): PrescriptiveLoadAudit {
  const skill = auditTextPrescription(skillText)
  const lessons = auditTextPrescription(lessonsText)
  const combined = auditTextPrescription(`${skillText}\n${lessonsText}`)
  return {
    skill,
    lessons,
    combined,
    ...(residentLessonsText !== undefined
      ? { residentLessons: auditTextPrescription(residentLessonsText) }
      : {}),
  }
}

/** 按模型档位汇总改进台账；缺席档位归入 `unknown`（不是 `standard`）。 */
export function summarizeTierOutcomes(
  records: ReadonlyArray<Pick<ImprovementRecord, 'verdict' | 'deltaMean' | 'modelTier'>>,
): TierOutcome[] {
  if (records.length === 0) return []
  const buckets = new Map<ModelTier | 'unknown', TierOutcome>()
  for (const r of records) {
    const tier: ModelTier | 'unknown' = r.modelTier ?? 'unknown'
    let bucket = buckets.get(tier)
    if (!bucket) {
      bucket = {
        tier,
        records: 0,
        improved: 0,
        regressed: 0,
        inconclusive: 0,
        meanDelta: null,
      }
      buckets.set(tier, bucket)
    }
    bucket.records++
    if (r.verdict === 'improved') bucket.improved++
    else if (r.verdict === 'regressed') bucket.regressed++
    else bucket.inconclusive++
    const prev = bucket.meanDelta ?? 0
    bucket.meanDelta = prev + r.deltaMean
  }
  const out: TierOutcome[] = []
  for (const tier of PRESCRIPTION_TIER_ORDER) {
    const bucket = buckets.get(tier)
    if (!bucket) continue
    bucket.meanDelta = bucket.records > 0 ? bucket.meanDelta! / bucket.records : null
    out.push(bucket)
  }
  return out
}

function lineMatchesAny(line: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(line))
}

/**
 * 两份文本之间的预设负担变化（Freehand 启发式，只读）。
 *
 * 只在**新增**内容行里数祈使/禁止：删掉旧规则不算「新增负担」。触发条件：
 *   - 新增了 blanket（绝对/全称）禁止行；或
 *   - 新增了祈使/禁止行且该侧增长 ≥ 50%（基线为 0 时要求该侧至少新增 2 行）。
 * 触发与否都不改变任何闸门；仅用于回执上提醒人类注意误拒风险。
 */
export function assessPrescriptionDelta(
  originalText: string,
  updatedText: string,
): PrescriptionDelta {
  const before = auditTextPrescription(originalText)
  const after = auditTextPrescription(updatedText)

  const beforeLines = new Set(
    contentLines(originalText)
      .map((l) => normalizeInstruction(l.raw))
      .filter((s) => s.length > 0),
  )
  let addedImperative = 0
  let addedProhibitive = 0
  let addedBlanketProhibitions = 0
  const blanketSamples: string[] = []
  for (const { raw } of contentLines(updatedText)) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const normalized = normalizeInstruction(trimmed)
    if (!normalized || beforeLines.has(normalized)) continue
    const imperative = lineMatchesAny(trimmed, IMPERATIVE_PATTERNS)
    const prohibitive = lineMatchesAny(trimmed, PROHIBITIVE_PATTERNS)
    if (imperative) addedImperative++
    if (prohibitive) {
      addedProhibitive++
      if (lineMatchesAny(trimmed, BLANKET_PATTERNS)) {
        addedBlanketProhibitions++
        if (blanketSamples.length < 3) blanketSamples.push(trimmed)
      }
    }
  }

  const imperativeDelta = after.imperativeLines - before.imperativeLines
  const prohibitiveDelta = after.prohibitiveLines - before.prohibitiveLines
  const growthPct = (b: number, a: number): number | null => (b === 0 ? null : ((a - b) / b) * 100)
  const imperativeGrowthPct = growthPct(before.imperativeLines, after.imperativeLines)
  const prohibitiveGrowthPct = growthPct(before.prohibitiveLines, after.prohibitiveLines)

  const sharp = (
    beforeCount: number,
    afterCount: number,
    delta: number,
    pct: number | null,
  ): boolean => {
    if (delta <= 0) return false
    if (beforeCount === 0) return afterCount >= 2
    return (pct ?? 0) >= PRESCRIPTIVE_GROWTH_THRESHOLD_PCT
  }
  const flagged =
    addedBlanketProhibitions > 0 ||
    sharp(before.imperativeLines, after.imperativeLines, addedImperative, imperativeGrowthPct) ||
    sharp(before.prohibitiveLines, after.prohibitiveLines, addedProhibitive, prohibitiveGrowthPct)

  return {
    before,
    after,
    addedImperative,
    addedProhibitive,
    addedBlanketProhibitions,
    imperativeDelta,
    prohibitiveDelta,
    imperativeGrowthPct,
    prohibitiveGrowthPct,
    blanketSamples,
    flagged,
  }
}

function pctLabel(pct: number | null): string {
  if (pct === null) return '基线 0'
  const rounded = Math.round(pct)
  return `${rounded >= 0 ? '+' : ''}${rounded}%`
}

/**
 * 回执上的预设负担启发式一行（只读 · 未判定）。未触发返回 `null` ⇒ 回执逐字不变。
 * 触发时明确写出「启发式 / 只提示、不进闸」，不冒充语义判断。
 */
export function formatPrescriptionDeltaHeuristic(
  originalText: string,
  updatedText: string,
): string | null {
  const d = assessPrescriptionDelta(originalText, updatedText)
  if (!d.flagged) return null
  const parts: string[] = []
  if (d.addedProhibitive > 0) {
    const blanket =
      d.addedBlanketProhibitions > 0 ? `（其中 blanket ${d.addedBlanketProhibitions} 条）` : ''
    parts.push(`新增禁止 ${d.addedProhibitive} 条${blanket}`)
  }
  if (d.addedImperative > 0) parts.push(`新增祈使 ${d.addedImperative} 条`)
  parts.push(
    `祈使行 ${d.before.imperativeLines}→${d.after.imperativeLines}（${pctLabel(d.imperativeGrowthPct)}）`,
  )
  parts.push(
    `禁止行 ${d.before.prohibitiveLines}→${d.after.prohibitiveLines}（${pctLabel(d.prohibitiveGrowthPct)}）`,
  )
  const sample = d.blanketSamples.length > 0 ? ` · 例:「${short(d.blanketSamples[0]!, 40)}」` : ''
  return `⚠️ 预设负担启发式（只读 · 未判定）: ${parts.join('；')}${sample} · 可能诱发误拒（Freehand）；只提示、不进闸`
}

function short(s: string, max = 48): string {
  return s.length > max ? `${s.slice(0, max)}…` : s
}

function formatTextAudit(label: string, a: TextPrescriptionAudit): string {
  return `| ${label} | ${a.chars} | ≈${a.approxTokens} | ${a.instructionLines} | ${a.imperativeLines} | ${a.prohibitiveLines} |`
}

export function renderPrescriptiveLoadReport(
  audit: PrescriptiveLoadAudit,
  outcomes: TierOutcome[] = [],
): string {
  const lines: string[] = [
    '### 预设负担审计（只读 · 未判定）',
    '',
    '说明: 统计 skill、教训全文与常驻教训块（每请求实际注入）里的祈使/禁止措辞、重复指令与按档位产出；只读，不影响任何判定、闸门或合并（缺席档位记为未知，不冒充 standard）。',
    '',
    '| 文本 | 字符 | ≈tokens | 指令行 | 祈使行 | 禁止行 |',
    '|------|------|---------|--------|--------|--------|',
    formatTextAudit('skill', audit.skill),
    formatTextAudit('教训', audit.lessons),
  ]
  if (audit.residentLessons) {
    lines.push(formatTextAudit('常驻教训块（实际注入）', audit.residentLessons))
  }
  lines.push(formatTextAudit('合计', audit.combined))
  if (audit.residentLessons) {
    lines.push(
      '注: 教训全文含元数据/证据（按需读取）；常驻教训块才是每请求实际注入的 critical 选择。',
    )
  }

  const dup = audit.combined.duplicates
  lines.push(
    dup.length === 0
      ? '重复指令: 无'
      : `重复指令: ${dup.length} 组 — ${dup
          .slice(0, 3)
          .map((d) => `「${short(d.normalized)}」×${d.count}`)
          .join('；')}${dup.length > 3 ? ` … 另 ${dup.length - 3} 组` : ''}`,
  )
  const near = audit.combined.nearDuplicates
  lines.push(
    near.length === 0
      ? '近重复指令: 无'
      : `近重复指令: ${near.length} 对 — ${near
          .slice(0, 2)
          .map((p) => `「${short(p.a, 24)}」≈「${short(p.b, 24)}」(${p.similarity.toFixed(2)})`)
          .join('；')}${near.length > 2 ? ` … 另 ${near.length - 2} 对` : ''}`,
  )

  lines.push('按模型档位产出（来自改进台账）:')
  if (outcomes.length === 0) {
    lines.push('  - 尚无改进记录（未测得）')
  } else {
    for (const o of outcomes) {
      const mean =
        o.meanDelta === null ? '未测得' : `${o.meanDelta >= 0 ? '+' : ''}${o.meanDelta.toFixed(1)}`
      lines.push(
        `  - ${o.tier}: ${o.records} 条 · improved ${o.improved} / regressed ${o.regressed} / inconclusive ${o.inconclusive} · 均值 Δ ${mean}`,
      )
    }
  }
  return lines.join('\n')
}
