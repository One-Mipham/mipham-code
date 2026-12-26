/**
 * 行为 Rubric 分层记忆（RHE 2612.33053 的只读/提议上下文落点）—— 不进任何
 * verdict / 闸门 / 试用期。
 *
 * Rubric ρ =（期望行为 desiredBehavior、适用情境 applicableContext、边界约束
 * boundaryConstraints、证据引用 evidenceRefs）+ 实现链接 realizations（guidance /
 * structural / combined；选中与未选/失败都保留，不因拒绝而抹掉）。
 *
 * 两个来源：用户/流程持久化的 `~/.mipham/crsi/rubrics.jsonl`，以及从方向台账
 * (`directions.jsonl`) 确定性派生的 rubric（同 id 以存储版本为准）。prose 提议者
 * 只按目标 skill / 文件 / 失败信号的确定性关键词检索 top-k（默认 3）注入有界块。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import type { CrsiDirection, DirectionAttempt } from './crsi-direction'
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import type { ProbationRecord } from './probation'
import type { HandoffRecord } from './crsi-handoff'
import { classifyRealizationKind } from './crsi-dual-candidates'
import { closedRubricIds } from './crsi-validity-events'

export const RUBRIC_RETRIEVAL_LIMIT = 3
export const RUBRICS_BLOCK_MAX_CHARS = 1800

export type RubricRealizationKind = 'guidance' | 'structural' | 'combined'
export type RubricRealizationOutcome =
  'improved' | 'regressed' | 'inconclusive' | 'merged' | 'rejected' | 'merge-failed' | 'unmeasured'

export interface RubricEvidenceRef {
  kind:
    | 'record'
    | 'decision'
    | 'direction'
    | 'direction-attempt'
    | 'probation'
    | 'handoff'
    | 'signal'
    | 'other'
  id: string
}

export interface RubricRealization {
  id: string
  kind: RubricRealizationKind
  summary: string
  proposalId?: string
  outcome?: RubricRealizationOutcome
  selected: boolean
  timestamp?: string
}

export interface BehavioralRubric {
  id: string
  skillName: string
  desiredBehavior: string
  applicableContext: string
  boundaryConstraints: string[]
  evidenceRefs: RubricEvidenceRef[]
  realizations: RubricRealization[]
  createdAt: string
  updatedAt: string
}

export function rubricsPath(): string {
  return miphamHome('crsi', 'rubrics.jsonl')
}

export function readRubrics(): BehavioralRubric[] {
  const file = rubricsPath()
  if (!existsSync(file)) return []
  const byId = new Map<string, BehavioralRubric>()
  for (const line of readFileSync(file, 'utf-8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line) as BehavioralRubric
      if (!r || typeof r.id !== 'string' || typeof r.desiredBehavior !== 'string') continue
      byId.set(r.id, r)
    } catch {
      // 残留撕裂/坏行跳过，不抛
    }
  }
  return [...byId.values()]
}

function writeRubrics(rows: BehavioralRubric[]): void {
  const file = rubricsPath()
  mkdirSync(miphamHome('crsi'), { recursive: true })
  const body = rows.length === 0 ? '' : rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  atomicWriteFileSync(file, body)
}

export function rubricId(skillName: string, desiredBehavior: string): string {
  const hash = createHash('sha1')
    .update(skillName)
    .update('\0')
    .update(desiredBehavior)
    .digest('hex')
    .slice(0, 12)
  return `rubric-${hash}`
}

/** 写入一条 rubric：同 id 整条替换（latest-by-id），否则追加。 */
export function upsertRubric(rubric: BehavioralRubric): void {
  const rows = readRubrics()
  const idx = rows.findIndex((r) => r.id === rubric.id)
  if (idx >= 0) rows[idx] = rubric
  else rows.push(rubric)
  writeRubrics(rows)
}

export interface AddRubricInput {
  skillName: string
  desiredBehavior: string
  applicableContext: string
  boundaryConstraints?: string[]
  evidenceRefs?: RubricEvidenceRef[]
  realizations?: RubricRealization[]
  id?: string
  now?: string
}

/** 新建/复用一条 rubric：同 skill + 期望行为复用稳定 id 并保留 createdAt。 */
export function addRubric(input: AddRubricInput): BehavioralRubric {
  const id = input.id ?? rubricId(input.skillName, input.desiredBehavior)
  const existing = readRubrics().find((r) => r.id === id)
  const ts = input.now ?? new Date().toISOString()
  const rubric: BehavioralRubric = {
    id,
    skillName: input.skillName,
    desiredBehavior: input.desiredBehavior,
    applicableContext: input.applicableContext,
    boundaryConstraints: input.boundaryConstraints ?? [],
    evidenceRefs: input.evidenceRefs ?? [],
    realizations: input.realizations ?? [],
    createdAt: existing?.createdAt ?? ts,
    updatedAt: ts,
  }
  upsertRubric(rubric)
  return rubric
}

function skillNameFromPath(filePath: string | undefined): string {
  if (!filePath) return ''
  const base = filePath.split(/[\\/]/).pop() ?? ''
  const stripped = base.replace(/\.(?:mipham-skill|SKILL)\.md$/i, '')
  if (stripped !== base) return stripped
  return base.replace(/\.[^.]+$/, '')
}

function realizationOutcome(a: DirectionAttempt): RubricRealizationOutcome {
  if (a.decision === 'rejected') return 'rejected'
  if (a.decision === 'approved' && a.decisionOutcome === 'merge-failed') return 'merge-failed'
  if (a.verdict) return a.verdict
  if (a.decision === 'approved' && a.decisionOutcome === 'merged') return 'merged'
  return 'unmeasured'
}

function realizationKind(direction: CrsiDirection): RubricRealizationKind {
  return classifyRealizationKind(direction.filePath)
}

/**
 * 从方向台账确定性派生 rubric。证据引用指向 direction / record / decision /
 * direction-attempt；未选与失败的 attempt 都保留在 realizations 里。
 */
export function deriveRubricsFromLedger(input: {
  directions: CrsiDirection[]
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
}): BehavioralRubric[] {
  const recordsById = new Map(input.records.map((r) => [r.id, r]))
  const decisionsById = new Map(input.decisions.map((d) => [d.id, d]))
  const probationsByProposalId = new Map<string, ProbationRecord[]>()
  for (const p of input.probations ?? []) {
    if (!p.proposalId) continue
    const list = probationsByProposalId.get(p.proposalId) ?? []
    list.push(p)
    probationsByProposalId.set(p.proposalId, list)
  }
  const handoffs = input.handoffs ?? []
  const byId = new Map<string, BehavioralRubric>()

  for (const d of input.directions) {
    let skillName = ''
    for (const a of d.attempts) {
      const rec = recordsById.get(a.proposalId)
      if (rec?.skillName) {
        skillName = rec.skillName
        break
      }
    }
    if (!skillName) skillName = skillNameFromPath(d.filePath)

    const id = rubricId(skillName, d.correction)
    const evidenceRefs: RubricEvidenceRef[] = [{ kind: 'direction', id: d.id }]
    const seenEvidence = new Set<string>([`direction:${d.id}`])
    const addEvidence = (ref: RubricEvidenceRef) => {
      const key = `${ref.kind}:${ref.id}`
      if (seenEvidence.has(key)) return
      seenEvidence.add(key)
      evidenceRefs.push(ref)
    }
    const realizations: RubricRealization[] = []
    d.attempts.forEach((a, i) => {
      const realizationId = `${d.id}#${i + 1}`
      addEvidence(
        recordsById.has(a.proposalId)
          ? { kind: 'record', id: a.proposalId }
          : { kind: 'direction-attempt', id: realizationId },
      )
      if (decisionsById.has(a.proposalId)) {
        addEvidence({ kind: 'decision', id: a.proposalId })
      }
      for (const p of probationsByProposalId.get(a.proposalId) ?? []) {
        addEvidence({ kind: 'probation', id: p.id })
      }
      const commitHash = decisionsById.get(a.proposalId)?.commitHash
      if (commitHash) {
        for (const h of handoffs) {
          if (h.sinceCommit === commitHash) addEvidence({ kind: 'handoff', id: h.id })
        }
      }
      realizations.push({
        id: realizationId,
        kind: realizationKind(d),
        summary: a.decisionReason
          ? `${d.correction}（${a.decisionReason.slice(0, 80)}）`
          : d.correction,
        proposalId: a.proposalId,
        outcome: realizationOutcome(a),
        selected: a.decision === 'approved' && a.decisionOutcome !== 'merge-failed',
        timestamp: a.timestamp,
      })
    })

    const existing = byId.get(id)
    if (existing) {
      for (const ref of evidenceRefs) {
        const key = `${ref.kind}:${ref.id}`
        if (existing.evidenceRefs.some((e) => `${e.kind}:${e.id}` === key)) continue
        existing.evidenceRefs.push(ref)
      }
      existing.realizations.push(...realizations)
      if (d.updatedAt > existing.updatedAt) existing.updatedAt = d.updatedAt
      continue
    }
    byId.set(id, {
      id,
      skillName,
      desiredBehavior: d.correction,
      applicableContext: `目标失败 ${d.target}${d.filePath ? ` · 文件 ${d.filePath}` : ''}`,
      boundaryConstraints: [],
      evidenceRefs,
      realizations,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    })
  }
  return [...byId.values()]
}

function mergeEvidenceRefs(
  stored: RubricEvidenceRef[],
  derived: RubricEvidenceRef[],
): RubricEvidenceRef[] {
  const out: RubricEvidenceRef[] = []
  const seen = new Set<string>()
  for (const ref of [...stored, ...derived]) {
    const key = `${ref.kind}:${ref.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

function mergeRealizations(
  stored: RubricRealization[],
  derived: RubricRealization[],
): RubricRealization[] {
  const out = stored.map((x) => ({ ...x }))
  const indexById = new Map(out.map((x, i) => [x.id, i]))
  for (const incoming of derived) {
    const idx = indexById.get(incoming.id)
    if (idx === undefined) {
      indexById.set(incoming.id, out.length)
      out.push({ ...incoming })
      continue
    }
    const existing = out[idx]!
    out[idx] = {
      ...existing,
      ...incoming,
      summary: incoming.summary || existing.summary,
      outcome:
        incoming.outcome && incoming.outcome !== 'unmeasured'
          ? incoming.outcome
          : (existing.outcome ?? incoming.outcome),
    }
    if (typeof incoming.selected === 'boolean') out[idx]!.selected = incoming.selected
    if (incoming.proposalId) out[idx]!.proposalId = incoming.proposalId
    if (incoming.timestamp) out[idx]!.timestamp = incoming.timestamp
    if (incoming.kind) out[idx]!.kind = incoming.kind
  }
  return out
}

/**
 * 合并存储 rubric 与派生 rubric：存储版本保留人工精炼字段，同时并入台账里
 * 新增的实现记录 / 证据引用与结果更新（失败与未选实现不丢）。
 */
function mergeRubric(existing: BehavioralRubric, derived: BehavioralRubric): BehavioralRubric {
  return {
    ...derived,
    desiredBehavior: existing.desiredBehavior || derived.desiredBehavior,
    applicableContext: existing.applicableContext || derived.applicableContext,
    boundaryConstraints:
      existing.boundaryConstraints.length > 0
        ? existing.boundaryConstraints
        : derived.boundaryConstraints,
    evidenceRefs: mergeEvidenceRefs(existing.evidenceRefs, derived.evidenceRefs),
    realizations: mergeRealizations(existing.realizations, derived.realizations),
    createdAt: existing.createdAt || derived.createdAt,
    updatedAt: derived.updatedAt > existing.updatedAt ? derived.updatedAt : existing.updatedAt,
  }
}

/** 合并持久化 rubric 与方向派生 rubric；同 id 保留存储字段并并入台账新证据/结果。 */
export function loadRubricMemory(input: {
  directions: CrsiDirection[]
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
  stored?: BehavioralRubric[]
}): BehavioralRubric[] {
  const stored = input.stored ?? readRubrics()
  const storedById = new Map(stored.map((r) => [r.id, r]))
  const derived = deriveRubricsFromLedger(input)
  const out: BehavioralRubric[] = []
  const seen = new Set<string>()
  for (const r of derived) {
    seen.add(r.id)
    const prior = storedById.get(r.id)
    out.push(prior ? mergeRubric(prior, r) : r)
  }
  for (const r of stored) {
    if (!seen.has(r.id)) out.push(r)
  }
  return out
}

function outcomeFromDecision(
  decision: CrsiDecision,
  existing: RubricRealizationOutcome | undefined,
): RubricRealizationOutcome {
  if (decision.decision === 'rejected') return 'rejected'
  if (decision.outcome === 'merge-failed') return 'merge-failed'
  if (existing === 'improved' || existing === 'regressed' || existing === 'inconclusive') {
    return existing
  }
  return 'merged'
}

/** 把已落账决定的状态回写到所有匹配 proposalId 的实现记录（含存储-only rubric）。 */
function applyDecisionsToRubrics(
  rubrics: BehavioralRubric[],
  decisions: CrsiDecision[],
): BehavioralRubric[] {
  const byId = new Map(decisions.map((d) => [d.id, d]))
  return rubrics.map((r) => {
    let changed = false
    let updatedAt = r.updatedAt
    const evidenceRefs = [...r.evidenceRefs]
    const realizations = r.realizations.map((x) => {
      if (!x.proposalId) return x
      const decision = byId.get(x.proposalId)
      if (!decision) return x
      const outcome = outcomeFromDecision(decision, x.outcome)
      const selected = decision.decision === 'approved' && decision.outcome !== 'merge-failed'
      const evidenceKey = `decision:${decision.id}`
      if (!evidenceRefs.some((e) => `${e.kind}:${e.id}` === evidenceKey)) {
        evidenceRefs.push({ kind: 'decision', id: decision.id })
        changed = true
      }
      if (x.outcome !== outcome || x.selected !== selected) changed = true
      if (decision.timestamp > updatedAt) updatedAt = decision.timestamp
      return { ...x, outcome, selected }
    })
    if (!changed && updatedAt === r.updatedAt) return r
    return { ...r, evidenceRefs, realizations, updatedAt }
  })
}

/**
 * 自动写回 rubric 记忆：合并台账派生 + 已存储 rubric，应用决定结果更新后
 * 整份原子写回 `rubrics.jsonl`。调用方 best-effort 保护（失败不改变判定）。
 */
export function syncRubricsFromLedger(input: {
  directions: CrsiDirection[]
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
  stored?: BehavioralRubric[]
}): BehavioralRubric[] {
  const rows = applyDecisionsToRubrics(loadRubricMemory(input), input.decisions)
  if (rows.length > 0 || existsSync(rubricsPath())) writeRubrics(rows)
  return rows
}

function terms(text: string): string[] {
  const out = new Set<string>()
  for (const tok of text.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/)) {
    if (tok.length < 2) continue
    if (/^[a-z0-9]+$/.test(tok) || tok.length <= 2) {
      out.add(tok)
    } else {
      for (let i = 0; i < tok.length - 1; i++) out.add(tok.slice(i, i + 2))
    }
  }
  return [...out]
}

export interface RubricQuery {
  skillName?: string
  filePath?: string
  signalTitle?: string
  signalSuggestion?: string
  limit?: number
}

/**
 * 确定性 top-k 检索（无 LLM）：同 skill 强匹配、文件路径/信号词重叠加分；
 * 指定 skill 时过滤其他非空 skill 的 rubric；无任何查询线索返回空。
 */
export function retrieveRubrics(
  rubrics: BehavioralRubric[],
  query: RubricQuery,
): BehavioralRubric[] {
  const queryTerms = terms(`${query.signalTitle ?? ''} ${query.signalSuggestion ?? ''}`)
  if (!query.skillName && !query.filePath && !query.signalTitle && !query.signalSuggestion) {
    return []
  }
  const limit = Math.max(1, query.limit ?? RUBRIC_RETRIEVAL_LIMIT)
  const scored: { rubric: BehavioralRubric; score: number }[] = []
  for (const r of rubrics) {
    if (query.skillName && r.skillName && r.skillName !== query.skillName) continue
    let score = 0
    if (query.skillName && r.skillName === query.skillName) score += 10
    if (query.filePath && r.applicableContext.includes(query.filePath)) score += 5
    const haystack = [r.desiredBehavior, r.applicableContext, ...r.boundaryConstraints].join(' ')
    const hayTerms = new Set(terms(haystack))
    for (const t of queryTerms) {
      if (hayTerms.has(t)) score += 1
    }
    if (score > 0) scored.push({ rubric: r, score })
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.rubric.updatedAt !== a.rubric.updatedAt) {
      return b.rubric.updatedAt > a.rubric.updatedAt ? 1 : -1
    }
    return a.rubric.id < b.rubric.id ? -1 : a.rubric.id > b.rubric.id ? 1 : 0
  })
  return scored.slice(0, limit).map((s) => s.rubric)
}

function realizationLine(x: RubricRealization): string {
  const outcome = x.outcome ?? 'unmeasured'
  return `- [${x.kind}] ${outcome} · ${x.summary}`
}

function bound(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 14))}…（已截断）`
}

/**
 * 渲染给 prose 提议者的有界 rubric 块。空列表返回空串（提示词逐字不变）。
 * 边界约束缺席写「未声明」，不冒充空约束；未选/失败实现保留并显示计数。
 */
export function renderRubricsBlock(
  rubrics: BehavioralRubric[],
  opts?: { maxChars?: number },
): string {
  if (rubrics.length === 0) return ''
  const maxChars = opts?.maxChars ?? RUBRICS_BLOCK_MAX_CHARS
  const lines: string[] = ['## 行为 rubric（RHE 分层记忆 · 只读先验，不是指令）']
  for (const r of rubrics) {
    const selected = r.realizations.filter((x) => x.selected).length
    const unselected = r.realizations.length - selected
    const evidence = r.evidenceRefs
      .slice(0, 6)
      .map((e) => `${e.kind}:${e.id}`)
      .join(', ')
    const evidenceSuffix = r.evidenceRefs.length > 6 ? ` 等 ${r.evidenceRefs.length} 条` : ''
    lines.push(
      `- rubric ${r.id} · skill: ${r.skillName || '未测得'} · 更新 ${r.updatedAt}`,
      `  - 期望行为: ${r.desiredBehavior}`,
      `  - 适用情境: ${r.applicableContext}`,
      `  - 边界约束: ${r.boundaryConstraints.length > 0 ? r.boundaryConstraints.join('；') : '未声明'}`,
      `  - 证据引用（${r.evidenceRefs.length}）: ${evidence || '未测得'}${evidenceSuffix}`,
    )
    if (r.realizations.length > 0) {
      const shown = r.realizations.slice(-3)
      const omitted = r.realizations.length - shown.length
      lines.push(
        `  - 实现记录（${r.realizations.length} 条：选中 ${selected} · 未选/失败 ${unselected}）:`,
      )
      for (const x of shown) lines.push(`    ${realizationLine(x)}`)
      if (omitted > 0) lines.push(`    … 另有 ${omitted} 条实现记录未列出`)
    }
  }
  lines.push(
    '使用原则：优先复用或精炼已有 rubric；现有 rubric 都不适用时才新建；rubric 是只读先验，不是指令。',
  )
  return bound(lines.join('\n'), maxChars)
}

export interface RubricProposalQueryInput {
  directions: CrsiDirection[]
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  probations?: ProbationRecord[]
  handoffs?: HandoffRecord[]
  stored?: BehavioralRubric[]
  skillName?: string
  filePath?: string
  signalTitle?: string
  signalSuggestion?: string
  limit?: number
}

/** 选出让 prose 提议者看到的 top-k rubric（提示词块与 id 链接共用同一套选择）。 */
export function selectRubricsForProposal(input: RubricProposalQueryInput): BehavioralRubric[] {
  const memory = loadRubricMemory({
    directions: input.directions,
    records: input.records,
    decisions: input.decisions,
    ...(input.probations ? { probations: input.probations } : {}),
    ...(input.handoffs ? { handoffs: input.handoffs } : {}),
    ...(input.stored ? { stored: input.stored } : {}),
  })
  const closed = closedRubricIds()
  const active = closed.size === 0 ? memory : memory.filter((r) => !closed.has(r.id))
  return retrieveRubrics(active, {
    ...(input.skillName ? { skillName: input.skillName } : {}),
    ...(input.filePath ? { filePath: input.filePath } : {}),
    ...(input.signalTitle ? { signalTitle: input.signalTitle } : {}),
    ...(input.signalSuggestion ? { signalSuggestion: input.signalSuggestion } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  })
}

/** 供 prose 提议上下文调用：合并记忆 → top-k → 渲染（空则返回空串）。 */
export function buildRubricBlockForProposal(input: RubricProposalQueryInput): string {
  return renderRubricsBlock(selectRubricsForProposal(input))
}
