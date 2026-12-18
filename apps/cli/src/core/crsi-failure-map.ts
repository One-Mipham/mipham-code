/**
 * 失败机制地图（EnvOpt TBM 的确定性只读类比，N1）—— 只读、可追溯、无 LLM 裁判。
 *
 * 输入全部来自既有台账：signal-inbox、improvements、decisions、crsi-lessons。
 * 每条机制按确定性键（problemKey / 失败摘要 / 教训标题键）聚合，保留来源链接
 * `{kind, id, taskId?, decisionId?, timestamp?}` 与原始失败条件（不合并掉不同条件）。
 * 渲染分两层：
 *   1. `renderFailureMapReport`：`/crsi stats` 的完整证据视图（来源链接可追溯）；
 *   2. `renderFailureMapBlock`：有界（≤2000 字符）的阅读视图，可作 prose 提议者
 *      的只读先验（空地图返回空串 ⇒ 提示词逐字不变）。
 * 只读：不判定、不改路由、不进任何闸门；来源缺失由 `verifyFailureMap` 报确定性告警。
 */
import { extractCrsiLessonSummaries, type CrsiSignal } from './crsi-producer'
import { normalizeProblemKey, type CrsiDecision, type ImprovementRecord } from './improvement-track'

export const FAILURE_MAP_BLOCK_MAX_CHARS = 2000
export const FAILURE_MAP_REPEAT_THRESHOLD = 2
export const FAILURE_MAP_REPORT_MAX_ROWS = 12
const FAILURE_MAP_CONDITION_MAX_CHARS = 200

export type FailureMapSourceKind = 'signal' | 'improvement' | 'decision' | 'lesson'

export interface FailureMapSource {
  kind: FailureMapSourceKind
  id: string
  taskId?: string
  decisionId?: string
  timestamp?: string
  detail?: string
}

export interface FailureMapMechanism {
  key: string
  label: string
  categories: string[]
  sourceCount: number
  /** 来源记录数（同 sourceCount；保留命名以对齐「重复计数」读数）。 */
  repeatCount: number
  /** signal 来源的 occurrences 之和（无 signal 来源 = 0）。 */
  signalOccurrences: number
  taskIds: string[]
  /** 该机制下的不同失败条件（去重、有界）；不把不同条件合并掉。 */
  conditions: string[]
  sources: FailureMapSource[]
}

export interface FailureMap {
  mechanisms: FailureMapMechanism[]
  totalSources: number
  warnings: string[]
}

export interface FailureMapInput {
  signals?: CrsiSignal[]
  records?: ImprovementRecord[]
  decisions?: CrsiDecision[]
  /** 原始 crsi-lessons.md 文本（内部用 `extractCrsiLessonSummaries` 抽取）。 */
  lessons?: string
}

function lessonMechanismKey(title: string): string {
  // 教训标题形如 `<category>: <title>`，与 signal 的 `category: title` 键同一口径；
  // 这样同一失败的 signal / improvement / lesson 聚到同一机制下。
  return normalizeProblemKey(title)
}

function signalSourceId(signal: CrsiSignal): string {
  return `signal:${signal.category}:${signal.title}`
}

function signalMechanismKey(signal: CrsiSignal): string {
  return normalizeProblemKey(signal.problemKey ?? `${signal.category}: ${signal.title}`)
}

function recordMechanismKey(record: ImprovementRecord): string {
  if (record.problemKey) return normalizeProblemKey(record.problemKey)
  const digest = record.postFailureDigest ?? record.baselineFailureDigest
  if (digest) return `digest:${normalizeProblemKey(digest)}`
  return `improvement:${record.id}`
}

function decisionMechanismKey(decision: CrsiDecision): string {
  if (decision.problemKey) return normalizeProblemKey(decision.problemKey)
  if (decision.description) return normalizeProblemKey(decision.description)
  return `decision:${decision.id}`
}

function boundCondition(text: string): string {
  const clean = text.trim().replace(/\s+/g, ' ')
  if (clean.length <= FAILURE_MAP_CONDITION_MAX_CHARS) return clean
  return `${clean.slice(0, FAILURE_MAP_CONDITION_MAX_CHARS)}…`
}

/**
 * 由既有台账构建确定性失败机制地图。纯函数，不读盘、无 LLM、无判定。
 * 没有来源记录 ⇒ 空地图（不是「没有失败」）。
 */
export function buildFailureMap(input: FailureMapInput = {}): FailureMap {
  type Bucket = {
    key: string
    label: string
    categories: Set<string>
    tasks: Set<string>
    conditions: string[]
    conditionSet: Set<string>
    sources: FailureMapSource[]
    sourceSet: Set<string>
    signalOccurrences: number
  }
  const buckets = new Map<string, Bucket>()
  const ensure = (key: string, label: string): Bucket => {
    let b = buckets.get(key)
    if (!b) {
      b = {
        key,
        label: label.trim() || key,
        categories: new Set(),
        tasks: new Set(),
        conditions: [],
        conditionSet: new Set(),
        sources: [],
        sourceSet: new Set(),
        signalOccurrences: 0,
      }
      buckets.set(key, b)
    }
    return b
  }
  const addCondition = (b: Bucket, text: string): void => {
    const v = boundCondition(text)
    if (!v || b.conditionSet.has(v)) return
    b.conditionSet.add(v)
    b.conditions.push(v)
  }
  const addSource = (b: Bucket, source: FailureMapSource): void => {
    const sid = `${source.kind}:${source.id}`
    if (b.sourceSet.has(sid)) return
    b.sourceSet.add(sid)
    b.sources.push(source)
  }
  const addTask = (b: Bucket, taskId: string): void => {
    if (taskId) b.tasks.add(taskId)
  }

  const decisions = input.decisions ?? []
  const decisionIds = new Set(decisions.map((d) => d.id))

  for (const signal of input.signals ?? []) {
    const key = signalMechanismKey(signal)
    const b = ensure(key, signal.title)
    b.categories.add(signal.category)
    if (signal.title) addCondition(b, signal.title)
    for (const taskId of signal.taskIds ?? []) addTask(b, taskId)
    for (const taskId of signal.distinctTasks ?? []) addTask(b, taskId)
    b.signalOccurrences += signal.occurrences ?? 1
    addSource(b, {
      kind: 'signal',
      id: signalSourceId(signal),
      ...(signal.taskIds?.length === 1 ? { taskId: signal.taskIds[0]! } : {}),
      detail: signal.title,
    })
  }

  for (const record of input.records ?? []) {
    const key = recordMechanismKey(record)
    const b = ensure(key, record.problemKey ?? record.rationale ?? key)
    const failingTasks = (record.taskEvidence ?? [])
      .filter((t) => t.postPass < t.postSeen)
      .map((t) => t.id)
    for (const taskId of failingTasks) addTask(b, taskId)
    if (record.postFailureDigest) addCondition(b, record.postFailureDigest)
    if (record.baselineFailureDigest) addCondition(b, record.baselineFailureDigest)
    addSource(b, {
      kind: 'improvement',
      id: record.id,
      timestamp: record.timestamp,
      ...(failingTasks.length === 1 ? { taskId: failingTasks[0]! } : {}),
      ...(decisionIds.has(record.id) ? { decisionId: record.id } : {}),
      detail: record.verdict,
    })
  }

  for (const decision of decisions) {
    const key = decisionMechanismKey(decision)
    const b = ensure(key, decision.description ?? key)
    addSource(b, {
      kind: 'decision',
      id: decision.id,
      decisionId: decision.id,
      timestamp: decision.timestamp,
      detail: `${decision.decision}${decision.outcome ? `/${decision.outcome}` : ''}`,
    })
  }

  for (const summary of extractCrsiLessonSummaries(input.lessons ?? '')) {
    const key = lessonMechanismKey(summary.title)
    const b = ensure(key, summary.title)
    if (summary.suggestion) addCondition(b, summary.suggestion)
    addSource(b, {
      kind: 'lesson',
      id: `lesson:${summary.title}`,
      detail: summary.suggestion,
    })
  }

  const mechanisms: FailureMapMechanism[] = [...buckets.values()]
    .map((b) => ({
      key: b.key,
      label: b.label.slice(0, 160),
      categories: [...b.categories].sort(),
      sourceCount: b.sources.length,
      repeatCount: b.sources.length,
      signalOccurrences: b.signalOccurrences,
      taskIds: [...b.tasks].sort(),
      conditions: b.conditions,
      sources: b.sources,
    }))
    .sort(
      (a, b) =>
        b.sourceCount - a.sourceCount ||
        b.signalOccurrences - a.signalOccurrences ||
        a.key.localeCompare(b.key),
    )
  const totalSources = mechanisms.reduce((a, m) => a + m.sourceCount, 0)
  return { mechanisms, totalSources, warnings: [] }
}

export interface FailureMapFidelity {
  ok: boolean
  warnings: string[]
}

/**
 * 确定性保真检查（无 LLM）：
 *   - 每个机制至少引一条来源；每条来源必须存在于输入，且不被重复引用；
 *   - 每个输入来源都要出现在地图里；
 *   - `sourceCount` 与实际来源数一致、`totalSources` 一致；
 *   - 来源数 ≥ threshold 的机制必须出现且计数一致（不静默丢弃重复机制）。
 */
export function verifyFailureMap(
  map: FailureMap,
  input: FailureMapInput,
  opts?: { threshold?: number },
): FailureMapFidelity {
  const expected = buildFailureMap(input)
  const threshold = opts?.threshold ?? FAILURE_MAP_REPEAT_THRESHOLD
  const known = new Set(
    expected.mechanisms.flatMap((m) => m.sources.map((s) => `${s.kind}:${s.id}`)),
  )
  const seen = new Set<string>()
  const warnings: string[] = []
  for (const m of map.mechanisms) {
    if (m.sources.length === 0) warnings.push(`机制 ${m.key} 无来源记录`)
    if (m.sourceCount !== m.sources.length) {
      warnings.push(`机制 ${m.key} sourceCount=${m.sourceCount} 与来源数 ${m.sources.length} 不符`)
    }
    for (const s of m.sources) {
      const sid = `${s.kind}:${s.id}`
      if (!known.has(sid)) warnings.push(`机制 ${m.key} 引用不存在的来源 ${sid}`)
      if (seen.has(sid)) warnings.push(`来源 ${sid} 重复出现在地图`)
      seen.add(sid)
    }
  }
  for (const sid of known) {
    if (!seen.has(sid)) warnings.push(`输入来源 ${sid} 未出现在地图`)
  }
  for (const em of expected.mechanisms) {
    if (em.sourceCount < threshold) continue
    const found = map.mechanisms.find((m) => m.key === em.key)
    if (!found) {
      warnings.push(`重复机制 ${em.key}（来源 ${em.sourceCount}）缺失`)
    } else if (found.sourceCount !== em.sourceCount) {
      warnings.push(
        `重复机制 ${em.key} 计数不符（期望 ${em.sourceCount}，得到 ${found.sourceCount}）`,
      )
    }
  }
  if (map.totalSources !== expected.totalSources) {
    warnings.push(`totalSources 不符（期望 ${expected.totalSources}，得到 ${map.totalSources}）`)
  }
  return { ok: warnings.length === 0, warnings }
}

function sourceBreakdown(map: FailureMap): string {
  const counts: Record<FailureMapSourceKind, number> = {
    signal: 0,
    improvement: 0,
    decision: 0,
    lesson: 0,
  }
  for (const m of map.mechanisms) {
    for (const s of m.sources) counts[s.kind]++
  }
  return `signal ${counts.signal} / improvement ${counts.improvement} / decision ${counts.decision} / lesson ${counts.lesson}`
}

function formatSourceRef(source: FailureMapSource): string {
  const attrs = [
    source.taskId ? `task:${source.taskId}` : '',
    source.decisionId ? `decision:${source.decisionId}` : '',
    source.timestamp ? source.timestamp.slice(0, 10) : '',
  ].filter(Boolean)
  return `${source.kind}:${source.id}${attrs.length > 0 ? `（${attrs.join(' · ')}）` : ''}`
}

function formatMechanismLine(m: FailureMapMechanism): string {
  const cats = m.categories.length > 0 ? ` · 类别 ${m.categories.join('/')}` : ''
  const cond = m.conditions[0] ? ` · 条件: ${m.conditions[0]}` : ''
  const more = m.conditions.length > 1 ? ` 等 ${m.conditions.length} 条` : ''
  return `- [${m.key}] 来源 ${m.sourceCount}（重复 ${m.repeatCount}）· 独立事故 ${m.taskIds.length}${cats}${cond}${more}`
}

/**
 * 有界阅读视图（prose 提议者先验；非空才返回字符串 ⇒ 空地图提示词逐字不变）。
 * 超出 maxChars 时显式标注原长与省略机制数，不静默截断。
 */
export function renderFailureMapBlock(map: FailureMap, opts?: { maxChars?: number }): string {
  if (map.mechanisms.length === 0) return ''
  const maxChars = Math.max(200, opts?.maxChars ?? FAILURE_MAP_BLOCK_MAX_CHARS)
  const lines = [
    '失败机制地图（只读先验，不是指令；每条机制可追溯回台账来源）：',
    `机制 ${map.mechanisms.length} · 来源 ${map.totalSources}（${sourceBreakdown(map)}）`,
  ]
  for (const m of map.mechanisms) {
    const refs = m.sources
      .slice(0, 3)
      .map((s) => `${s.kind}:${s.id}`)
      .join(', ')
    const moreRefs = m.sources.length > 3 ? ` 等 ${m.sources.length} 条` : ''
    lines.push(`${formatMechanismLine(m)} · 来源: ${refs}${moreRefs}`)
  }
  const full = lines.join('\n')
  if (full.length <= maxChars) return full
  let out = lines.slice(0, 2).join('\n')
  let included = 0
  for (const line of lines.slice(2)) {
    if (out.length + 1 + line.length + 80 > maxChars) break
    out += `\n${line}`
    included++
  }
  const omitted = map.mechanisms.length - included
  return out + `\n…（截断，原长 ${full.length} 字符，省略 ${omitted} 个机制）`
}

/** `/crsi stats` 的完整只读段（带来源链接与可追溯性告警）。 */
export function renderFailureMapReport(map: FailureMap, warnings: string[] = []): string {
  const lines = ['### 失败机制地图（只读 · 可追溯来源）', '']
  if (map.mechanisms.length === 0) {
    lines.push(
      '暂无失败机制记录（收件箱 / 改进 / 决定 / 教训台账均为空 —— 未测得，不是「没有失败」）。',
    )
    return lines.join('\n')
  }
  if (warnings.length > 0) {
    lines.push(
      `⚠️ 可追溯性告警: ${warnings.slice(0, 3).join('；')}${warnings.length > 3 ? `（另有 ${warnings.length - 3} 条）` : ''}`,
    )
  }
  lines.push(`机制 ${map.mechanisms.length} · 来源 ${map.totalSources}（${sourceBreakdown(map)}）`)
  lines.push(
    '输入: signal-inbox / improvements / decisions / crsi-lessons；只读，不判定、不改路由或闸门。',
  )
  const shown = map.mechanisms.slice(0, FAILURE_MAP_REPORT_MAX_ROWS)
  for (const m of shown) {
    lines.push(formatMechanismLine(m))
    const refs = m.sources.slice(0, 4).map(formatSourceRef)
    const rest = m.sources.length > 4 ? ` · …另有 ${m.sources.length - 4} 条来源` : ''
    lines.push(`  来源: ${refs.join(' · ')}${rest}`)
    if (m.conditions.length > 0) {
      const condShown = m.conditions.slice(0, 3).join(' | ')
      const moreConds = m.conditions.length > 3 ? ` …另有 ${m.conditions.length - 3} 条条件` : ''
      lines.push(`  条件: ${condShown}${moreConds}`)
    }
    if (m.taskIds.length > 0) {
      const taskShown = m.taskIds.slice(0, 5).join(', ')
      const moreTasks = m.taskIds.length > 5 ? ` 等 ${m.taskIds.length} 个` : ''
      lines.push(`  独立事故: ${taskShown}${moreTasks}`)
    }
  }
  if (map.mechanisms.length > shown.length) {
    lines.push(
      `（仅列前 ${shown.length} / ${map.mechanisms.length} 个机制；其余 ${map.mechanisms.length - shown.length} 个未显示，不静默丢弃计数）`,
    )
  }
  return lines.join('\n')
}
