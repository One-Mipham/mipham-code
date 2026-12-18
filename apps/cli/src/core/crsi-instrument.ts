/**
 * CRSI 仪器身份与证据新鲜度（RSI-Exam App. A；survey L4 复验）—— 只读 / 测量有效性守卫。
 *
 * 两个问题：
 *   1. **各臂仪器身份**：一次测量里，基线臂与改动后臂是否由同一个解析后的模型服务？
 *      记录不暴露模型 ⇒ 缺席（未知），不当作一致也不当作不同；两侧都已知且不同，
 *      或单臂内观测到多个模型 ⇒ 该测量是仪器故障，不是 delta（宁可不出 verdict）。
 *   2. **证据新鲜度**：已合并的决定所依据的测量记录带 (model / batteryDigest / judge)
 *      三元组；与当前仪器比较，列出陈旧的合并产物作为**复验候选**（只列不重验、
 *      不改判定、不删除任何产物）。只比较两侧都已知的轴 —— 缺席 = 未知，
 *      不当作不同也不当作新鲜。
 *
 * 纪律：纯算术，无 LLM 裁判；不进任何 verdict / 闸门 / 自动重验。
 */
import type { CrsiDecision, CrsiProposalOrigin, ImprovementRecord } from './improvement-track'

export const INSTRUMENT_AXES = ['model', 'batteryDigest', 'judge'] as const
export type InstrumentAxis = (typeof INSTRUMENT_AXES)[number]

export interface InstrumentTuple {
  model?: string
  batteryDigest?: string
  judge?: string
}

/** 两臂模型身份不一致的确定性原因。 */
export type ArmModelMismatch = 'baseline-multi-model' | 'post-multi-model' | 'arm-models-differ'

export interface ArmModelIdentity {
  /** 基线臂各次请求观测到的模型（去重、按出现顺序；空 = llm 不暴露模型）。 */
  baselineModels: string[]
  /** 改动后臂同形。 */
  postModels: string[]
  /** 仅当该臂恰好观测到一个模型时给出；多模型/未观测到 ⇒ 缺席。 */
  baselineModel?: string
  postModel?: string
  /**
   * true = 两臂均观测到同一单一模型；false = 仪器身份不一致（臂内多变或两臂不同）；
   * null = 至少一侧未观测到模型（不可判 —— 未知不当成一致或不同）。
   */
  consistent: boolean | null
  mismatch?: ArmModelMismatch
}

function uniqueModels(xs: string[]): string[] {
  const out: string[] = []
  for (const x of xs) {
    if (typeof x === 'string' && x.length > 0 && !out.includes(x)) out.push(x)
  }
  return out
}

/** 纯算术：由两臂观测到的模型序列给出身份判定。 */
export function evaluateArmModels(
  baselineModels: string[],
  postModels: string[],
): ArmModelIdentity {
  const base = uniqueModels(baselineModels)
  const post = uniqueModels(postModels)
  const baseOne = base.length === 1 ? base[0] : undefined
  const postOne = post.length === 1 ? post[0] : undefined
  const baseFields = {
    baselineModels: base,
    postModels: post,
    ...(baseOne ? { baselineModel: baseOne } : {}),
    ...(postOne ? { postModel: postOne } : {}),
  }
  if (base.length > 1) {
    return { ...baseFields, consistent: false, mismatch: 'baseline-multi-model' }
  }
  if (post.length > 1) {
    return { ...baseFields, consistent: false, mismatch: 'post-multi-model' }
  }
  if (baseOne && postOne) {
    if (baseOne !== postOne) {
      return { ...baseFields, consistent: false, mismatch: 'arm-models-differ' }
    }
    return { ...baseFields, consistent: true }
  }
  return { ...baseFields, consistent: null }
}

/** 两臂共同确认的单一模型；一臂缺席而另一臂已知时给已知者；两臂不同给 undefined。 */
export function commonArmModel(baselineModel?: string, postModel?: string): string | undefined {
  if (baselineModel && postModel) return baselineModel === postModel ? baselineModel : undefined
  return baselineModel ?? postModel
}

export function armMismatchLabel(mismatch: ArmModelMismatch): string {
  switch (mismatch) {
    case 'baseline-multi-model':
      return '基线臂观测到多个模型'
    case 'post-multi-model':
      return '改动后臂观测到多个模型'
    case 'arm-models-differ':
      return '两臂模型不一致'
  }
}

/** 仪器身份不一致的一行说明；一致或不可判返回 null（不打行）。 */
export function formatArmIdentityIssue(identity: ArmModelIdentity | undefined): string | null {
  if (!identity || identity.consistent !== false) return null
  const base = identity.baselineModels.length > 0 ? identity.baselineModels.join(', ') : '未知'
  const post = identity.postModels.length > 0 ? identity.postModels.join(', ') : '未知'
  const why = identity.mismatch ? armMismatchLabel(identity.mismatch) : '两臂模型不一致'
  return `⚠️ 仪器身份不一致（${why}）：基线模型 [${base}] / 改动后模型 [${post}] ⇒ 这不是同一台仪器上的 delta，本轮读数不可归因`
}

/** 从一条测量记录里取仪器三元组（缺席的轴不补）。 */
export function evidenceInstrument(record: ImprovementRecord): InstrumentTuple {
  const armModel = commonArmModel(record.baselineModel, record.postModel)
  const model = record.model ?? armModel
  return {
    ...(model !== undefined ? { model } : {}),
    ...(record.batteryDigest !== undefined ? { batteryDigest: record.batteryDigest } : {}),
    ...(record.judge !== undefined ? { judge: record.judge } : {}),
  }
}

export interface FreshnessEntry {
  decisionId: string
  recordId: string
  filePath?: string
  skillName?: string
  description?: string
  origin?: CrsiProposalOrigin
  timestamp: string
  recorded: InstrumentTuple
  /** 两侧都已知、真正参与比较的轴。 */
  comparableAxes: InstrumentAxis[]
  /** 两侧都已知且不同的轴。 */
  staleAxes: InstrumentAxis[]
  /**
   * true = 至少一个共同已知轴且无不同（新鲜）；false = 有轴不同（复验候选）；
   * null = 无可比轴（未知 —— 不当作新鲜也不当作陈旧）。
   */
  stale: boolean | null
}

export interface InstrumentFreshnessReport {
  current: InstrumentTuple
  entries: FreshnessEntry[]
  /** 已合并（human approved + outcome merged）决定数。 */
  mergedTotal: number
  /** 其中能按 id 关联到测量记录的。 */
  mergedWithEvidence: number
  /** 其中没有测量记录的（未测 ≠ 新鲜，也不当作陈旧）。 */
  mergedWithoutEvidence: number
  freshCount: number
  staleCount: number
  unknownCount: number
}

/**
 * 只读：把已合并决定与测量记录按 id 关联，比较记录的仪器三元组与当前仪器。
 * 只比较两侧都已知的轴（缺席 = 未知，不比较也不补 0）。
 */
export function computeEvidenceFreshness(
  decisions: CrsiDecision[],
  records: ImprovementRecord[],
  current: InstrumentTuple,
): InstrumentFreshnessReport {
  // 同一 id 后写覆盖先写（台账按时间追加）。
  const merged = new Map<string, CrsiDecision>()
  for (const d of decisions) {
    if (d.source === 'human' && d.decision === 'approved' && d.outcome === 'merged') {
      merged.set(d.id, d)
    }
  }
  const recordsById = new Map<string, ImprovementRecord>()
  for (const r of records) recordsById.set(r.id, r)

  const entries: FreshnessEntry[] = []
  let mergedWithEvidence = 0
  let freshCount = 0
  let staleCount = 0
  let unknownCount = 0

  for (const [id, d] of merged) {
    const record = recordsById.get(id)
    if (!record) continue
    mergedWithEvidence++
    const recorded = evidenceInstrument(record)
    const comparableAxes: InstrumentAxis[] = []
    const staleAxes: InstrumentAxis[] = []
    for (const axis of INSTRUMENT_AXES) {
      const before = recorded[axis]
      const after = current[axis]
      if (before === undefined || after === undefined) continue
      comparableAxes.push(axis)
      if (before !== after) staleAxes.push(axis)
    }
    const stale = comparableAxes.length === 0 ? null : staleAxes.length > 0
    if (stale === true) staleCount++
    else if (stale === false) freshCount++
    else unknownCount++
    entries.push({
      decisionId: d.id,
      recordId: record.id,
      ...(d.filePath !== undefined ? { filePath: d.filePath } : {}),
      ...(record.skillName !== undefined ? { skillName: record.skillName } : {}),
      ...(d.description !== undefined ? { description: d.description } : {}),
      ...(d.origin !== undefined ? { origin: d.origin } : {}),
      timestamp: d.timestamp,
      recorded,
      comparableAxes,
      staleAxes,
      stale,
    })
  }

  return {
    current,
    entries,
    mergedTotal: merged.size,
    mergedWithEvidence,
    mergedWithoutEvidence: merged.size - mergedWithEvidence,
    freshCount,
    staleCount,
    unknownCount,
  }
}

function fmtAxisValue(v: string | undefined): string {
  return v === undefined ? '未知' : v
}

export function renderFreshnessReport(report: InstrumentFreshnessReport): string {
  const lines: string[] = ['### 证据新鲜度（只读 · 复验候选）']
  const c = report.current
  lines.push(
    `当前仪器: model ${fmtAxisValue(c.model)} · batteryDigest ${fmtAxisValue(c.batteryDigest)} · judge ${fmtAxisValue(c.judge)}`,
  )
  lines.push(
    `已合并决定: ${report.mergedTotal} 条（有测量记录 ${report.mergedWithEvidence} · 无测量记录 ${report.mergedWithoutEvidence} —— 未测 ≠ 新鲜）`,
  )
  lines.push(
    `新鲜 ${report.freshCount} · 陈旧（复验候选） ${report.staleCount} · 不可判（无两侧共同已知轴） ${report.unknownCount}`,
  )
  const staleEntries = report.entries.filter((e) => e.stale === true)
  if (staleEntries.length > 0) {
    lines.push('', '复验候选（只列不重验、不删产物）:')
    for (const e of staleEntries) {
      const target = e.filePath ?? e.skillName ?? e.decisionId
      const axes = e.staleAxes
        .map(
          (axis) =>
            `${axis} ${fmtAxisValue(e.recorded[axis])} → 当前 ${fmtAxisValue(report.current[axis])}`,
        )
        .join(' · ')
      lines.push(`- ⚠️ ${target}：${axes}（记录 ${e.recordId} @ ${e.timestamp.slice(0, 10)}）`)
    }
  }
  lines.push(
    '只读：只列复验候选，不自动重验、不改判定、不删除任何产物；只比较两侧都已知的轴（缺席 = 未知，不当作不同也不当作新鲜）。',
  )
  return lines.join('\n')
}
