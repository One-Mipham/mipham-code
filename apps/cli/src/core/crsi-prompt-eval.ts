/**
 * CRSI producer 提示词离线评估（A6 / InBand 式：冻结历史样本 + 确定性评分）。
 *
 * 只读评估、不是 LLM 闸：
 *   - **冻结**：把历史 prose 测量记录里与提示词版本相关的读数快照进
 *     `~/.mipham/crsi/prompt-eval-samples.jsonl`（0600，原子写）。同一条记录 id 只冻结
 *     一次；之后台账改动不会改写已冻结的样本（跨版本比较的样本集才稳定）。
 *   - **确定性评分**：按 `promptVersion` 分组，用固定整数算术给出
 *     `确定性分数 = round(((improved − regressed) / n) × 100)`（inconclusive 计 0）。
 *     这是**读数**，不是显著性检验，也不调用模型做裁判。
 *   - 缺席字段（deltaMean / predictionHit / netLines）如实记「未测得」，不补 0。
 *   - 只读：不改 verdict、不进任何闸门、不是 LLM 闸。
 */
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { miphamHome } from './paths'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { readRegularFileSync } from '../shared/regular-file'
import type { ImprovementRecord, ImprovementVerdict } from './improvement-track'

export interface PromptEvalSample {
  id: string
  promptVersion: string
  verdict: ImprovementVerdict
  skillName?: string
  problemKey?: string
  deltaMean?: number
  expectedEffect?: number
  predictionHit?: boolean
  netLines?: number
  netChars?: number
  timestamp?: string
}

export interface PromptVersionScore {
  promptVersion: string
  samples: number
  improved: number
  regressed: number
  inconclusive: number
  improvedRate: number | null
  netWins: number
  /** (improved − regressed) / n × 100，四舍五入为整数；n=0 ⇒ null（未测得）。 */
  deterministicScore: number | null
  deltaMeasured: number
  meanDelta: number | null
  predictionJudged: number
  predictionHits: number
  predictionHitRate: number | null
  netLinesMeasured: number
  meanNetLines: number | null
}

export function promptEvalSamplesPath(): string {
  return miphamHome('crsi', 'prompt-eval-samples.jsonl')
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** 从一条改进记录抽冻结样本；没有 promptVersion 或 id/verdict 无效 ⇒ null。 */
export function sampleFromImprovement(record: ImprovementRecord): PromptEvalSample | null {
  if (typeof record.id !== 'string' || !record.id.trim()) return null
  if (typeof record.promptVersion !== 'string' || !record.promptVersion.trim()) return null
  if (
    record.verdict !== 'improved' &&
    record.verdict !== 'regressed' &&
    record.verdict !== 'inconclusive'
  ) {
    return null
  }
  const deltaMean = finiteNumber(record.deltaMean)
  const expectedEffect = finiteNumber(record.predictedDelta)
  const netLines = finiteNumber(record.netLines)
  const netChars = finiteNumber(record.netChars)
  return {
    id: record.id,
    promptVersion: record.promptVersion.trim(),
    verdict: record.verdict,
    ...(record.skillName ? { skillName: record.skillName } : {}),
    ...(record.problemKey ? { problemKey: record.problemKey } : {}),
    ...(deltaMean !== undefined ? { deltaMean } : {}),
    ...(expectedEffect !== undefined ? { expectedEffect } : {}),
    ...(typeof record.predictionHit === 'boolean' ? { predictionHit: record.predictionHit } : {}),
    ...(netLines !== undefined ? { netLines } : {}),
    ...(netChars !== undefined ? { netChars } : {}),
    ...(record.timestamp ? { timestamp: record.timestamp } : {}),
  }
}

export function loadFrozenPromptSamples(path = promptEvalSamplesPath()): PromptEvalSample[] {
  const raw = readRegularFileSync(path) ?? ''
  const out: PromptEvalSample[] = []
  const seen = new Set<string>()
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const p = JSON.parse(trimmed) as Partial<PromptEvalSample>
      if (typeof p.id !== 'string' || !p.id.trim() || seen.has(p.id)) continue
      if (typeof p.promptVersion !== 'string' || !p.promptVersion.trim()) continue
      if (p.verdict !== 'improved' && p.verdict !== 'regressed' && p.verdict !== 'inconclusive') {
        continue
      }
      const deltaMean = finiteNumber(p.deltaMean)
      const expectedEffect = finiteNumber(p.expectedEffect)
      const netLines = finiteNumber(p.netLines)
      const netChars = finiteNumber(p.netChars)
      seen.add(p.id)
      out.push({
        id: p.id,
        promptVersion: p.promptVersion.trim(),
        verdict: p.verdict,
        ...(typeof p.skillName === 'string' ? { skillName: p.skillName } : {}),
        ...(typeof p.problemKey === 'string' ? { problemKey: p.problemKey } : {}),
        ...(deltaMean !== undefined ? { deltaMean } : {}),
        ...(expectedEffect !== undefined ? { expectedEffect } : {}),
        ...(typeof p.predictionHit === 'boolean' ? { predictionHit: p.predictionHit } : {}),
        ...(netLines !== undefined ? { netLines } : {}),
        ...(netChars !== undefined ? { netChars } : {}),
        ...(typeof p.timestamp === 'string' ? { timestamp: p.timestamp } : {}),
      })
    } catch {
      // 坏行：跳过
    }
  }
  return out
}

/**
 * 冻结当前台账里尚未冻结的 prose 样本（同 id 只冻结一次；已冻结的字节保持不变）。
 */
export function freezePromptSamples(
  records: ImprovementRecord[],
  opts: { path?: string } = {},
): { added: number; total: number; addedIds: string[] } {
  const path = opts.path ?? promptEvalSamplesPath()
  const existing = loadFrozenPromptSamples(path)
  const seen = new Set(existing.map((s) => s.id))
  const additions: PromptEvalSample[] = []
  const addedIds: string[] = []
  for (const record of records) {
    const sample = sampleFromImprovement(record)
    if (!sample || seen.has(sample.id)) continue
    seen.add(sample.id)
    additions.push(sample)
    addedIds.push(sample.id)
  }
  if (additions.length > 0) {
    mkdirSync(dirname(path), { recursive: true })
    const payload = [...existing, ...additions].map((s) => JSON.stringify(s)).join('\n') + '\n'
    atomicWriteFileSync(path, payload, { mode: 0o600 })
  }
  return { added: additions.length, total: existing.length + additions.length, addedIds }
}

export function countUnfrozenPromptRecords(
  records: ImprovementRecord[],
  samples: PromptEvalSample[],
): number {
  const frozen = new Set(samples.map((s) => s.id))
  const ids = new Set<string>()
  for (const r of records) {
    const s = sampleFromImprovement(r)
    if (s && !frozen.has(s.id)) ids.add(s.id)
  }
  return ids.size
}

function mean(xs: number[]): number | null {
  if (xs.length === 0) return null
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

/** 按提示词版本做确定性评分（不调 LLM、不做显著性声明）。 */
export function scorePromptVersions(samples: PromptEvalSample[]): PromptVersionScore[] {
  const groups = new Map<string, PromptEvalSample[]>()
  for (const s of samples) {
    const list = groups.get(s.promptVersion) ?? []
    list.push(s)
    groups.set(s.promptVersion, list)
  }
  const out: PromptVersionScore[] = []
  for (const [promptVersion, list] of groups) {
    const n = list.length
    const improved = list.filter((s) => s.verdict === 'improved').length
    const regressed = list.filter((s) => s.verdict === 'regressed').length
    const inconclusive = list.filter((s) => s.verdict === 'inconclusive').length
    const deltas = list
      .map((s) => s.deltaMean)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const judged = list.filter((s) => typeof s.predictionHit === 'boolean')
    const hits = judged.filter((s) => s.predictionHit === true).length
    const netLines = list
      .map((s) => s.netLines)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    out.push({
      promptVersion,
      samples: n,
      improved,
      regressed,
      inconclusive,
      improvedRate: n > 0 ? improved / n : null,
      netWins: improved - regressed,
      deterministicScore: n > 0 ? Math.round(((improved - regressed) / n) * 100) : null,
      deltaMeasured: deltas.length,
      meanDelta: mean(deltas),
      predictionJudged: judged.length,
      predictionHits: hits,
      predictionHitRate: judged.length > 0 ? hits / judged.length : null,
      netLinesMeasured: netLines.length,
      meanNetLines: mean(netLines),
    })
  }
  return out.sort((a, b) => {
    if (a.deterministicScore === null && b.deterministicScore === null) {
      return b.samples - a.samples || a.promptVersion.localeCompare(b.promptVersion)
    }
    if (a.deterministicScore === null) return 1
    if (b.deterministicScore === null) return -1
    return (
      b.deterministicScore - a.deterministicScore ||
      b.samples - a.samples ||
      a.promptVersion.localeCompare(b.promptVersion)
    )
  })
}

const fmtFixed = (v: number | null, digits = 1): string =>
  v === null ? '未测得' : v.toFixed(digits)

export function renderPromptEvalReport(
  samples: PromptEvalSample[],
  opts: { unfrozenCount?: number } = {},
): string {
  const lines = ['### producer 提示词离线评估（A6 / InBand 式 · 冻结样本 · 确定性评分 · 只读）']
  if (samples.length === 0) {
    lines.push(
      '暂无冻结样本（用 /crsi eval --freeze-prose-samples 冻结历史 prose 测量；' +
        '未冻结的历史记录不参与比较）。',
    )
    lines.push('只读：不重跑模型、不做 LLM 闸、不改 verdict / 任何闸门。')
    return lines.join('\n')
  }
  const scores = scorePromptVersions(samples)
  const unfrozen = opts.unfrozenCount ?? 0
  lines.push(
    `冻结样本 ${samples.length} 条 · 提示词版本 ${scores.length} 个` +
      (unfrozen > 0 ? ` · 另有 ${unfrozen} 条实时 prose 记录未冻结（未测得，不计入）` : ''),
  )
  for (const s of scores) {
    lines.push(
      `- v${s.promptVersion}: n=${s.samples} · improved/regressed/inconclusive=${s.improved}/${s.regressed}/${s.inconclusive}` +
        ` · 确定性分数 ${s.deterministicScore ?? '未测得'}（(improved−regressed)/n×100，未判定）` +
        ` · meanDelta ${fmtFixed(s.meanDelta)}（${s.deltaMeasured}/${s.samples} 条测得）` +
        ` · 预测命中 ${s.predictionHits}/${s.predictionJudged}` +
        ` · meanNetLines ${fmtFixed(s.meanNetLines)}（${s.netLinesMeasured}/${s.samples} 条测得）`,
    )
  }
  lines.push(
    '只读：不重跑模型、不做 LLM 闸、不改 verdict / 任何闸门；冻结样本同 id 只写入一次，缺席字段记未测得。',
  )
  return lines.join('\n')
}
