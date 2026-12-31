/**
 * CRSI 实验状态简报 + 条件化负结果（Anydev-Auto 论文 arXiv:2612.10445v2 的
 * 「压缩后恢复简报」与「负结果连同条件保留」在 Mipham 上的只读类比）——
 * measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文的 worker 在上下文压缩后会忘掉已测负结果、反复重试同一失败实验；缓解是压缩后
 * 注入一份确定性的实验状态简报。Mipham 的对应读法：
 *   - **条件化负结果**：逐 skill 取最近一条 `verdict = regressed` 记录，记录其仪器
 *     三元组（model / batteryDigest / judge）与时间戳；与当前仪器逐轴比较（两侧都已知
 *     的轴才比）：
 *       · 之后同 skill 有 improved 记录（技能已变）或任一可比轴变化 ⇒ `re-evaluable`（可复评）；
 *       · 可比轴全同且至少一轴可比 ⇒ `tested-negative`（同仪器下已测负，勿原样重试）；
 *       · 无可比轴 ⇒ `unmeasured`（未知，不当作已测负也不当作可复评）。
 *   - **状态简报**：确定性拼装、**≤1200 字符**（超长显式截断并标原长）的只读文本：
 *     当前仪器、逐 skill 最新测量（verdict / Δ / 仪器）、条件化负结果计数、开放方向、
 *     待批准测量。`/crsi briefing [skill]` 输出；不自动注入任何提示词。
 * 缺失一律未测得（不补 0）。
 */
import type { CrsiDecision, ImprovementRecord } from './improvement-track'
import { getPendingMeasurement, readDecisions, readImprovements } from './improvement-track'
import type { CrsiDirection } from './crsi-direction'
import { readDirections } from './crsi-direction'
import {
  evidenceInstrument,
  INSTRUMENT_AXES,
  type InstrumentAxis,
  type InstrumentTuple,
} from './crsi-instrument'

/** 简报字符上限（论文的压缩后简报是有界块）。 */
export const STATE_BRIEFING_MAX_CHARS = 1200

export type NegativeConditionStatus = 'tested-negative' | 're-evaluable' | 'unmeasured'

export interface ConditionedNegative {
  skillName: string
  recordId: string
  timestamp: string
  deltaMean: number
  recordedInstrument: InstrumentTuple
  comparableAxes: InstrumentAxis[]
  changedAxes: InstrumentAxis[]
  /** 该负记录之后同 skill 是否出现过 improved 记录（技能已变）。 */
  laterImproved: boolean
  status: NegativeConditionStatus
  reason: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function compareInstrument(
  recorded: InstrumentTuple,
  current: InstrumentTuple,
): { comparableAxes: InstrumentAxis[]; changedAxes: InstrumentAxis[] } {
  const comparableAxes: InstrumentAxis[] = []
  const changedAxes: InstrumentAxis[] = []
  for (const axis of INSTRUMENT_AXES) {
    const before = recorded[axis]
    const after = current[axis]
    if (before === undefined || after === undefined) continue
    comparableAxes.push(axis)
    if (before !== after) changedAxes.push(axis)
  }
  return { comparableAxes, changedAxes }
}

/** 只读：逐 skill 最近一条负结果（regressed）按当前仪器条件化。 */
export function buildConditionedNegativeResults(
  records: ImprovementRecord[],
  current: InstrumentTuple,
): ConditionedNegative[] {
  const deduped = dedupeLatestById(records)
  const bySkill = new Map<string, ImprovementRecord[]>()
  for (const r of deduped) {
    const skill = (r.skillName ?? '').trim() || '（未标 skill）'
    const list = bySkill.get(skill) ?? []
    list.push(r)
    bySkill.set(skill, list)
  }
  const out: ConditionedNegative[] = []
  for (const [skillName, rows] of [...bySkill.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ordered = [...rows].sort(
      (a, b) => a.timestamp.localeCompare(b.timestamp) || a.id.localeCompare(b.id),
    )
    let neg: ImprovementRecord | null = null
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (ordered[i]!.verdict === 'regressed') {
        neg = ordered[i]!
        break
      }
    }
    if (!neg) continue
    const recordedInstrument = evidenceInstrument(neg)
    const { comparableAxes, changedAxes } = compareInstrument(recordedInstrument, current)
    const laterImproved = ordered.some(
      (r) => r.timestamp > neg!.timestamp && r.verdict === 'improved',
    )
    let status: NegativeConditionStatus
    let reason: string
    if (laterImproved) {
      status = 're-evaluable'
      reason = '之后同 skill 出现过 improved 记录（技能已变，可复评）'
    } else if (changedAxes.length > 0) {
      status = 're-evaluable'
      reason = `仪器轴已变（${changedAxes.join('、')}），可复评`
    } else if (comparableAxes.length > 0) {
      status = 'tested-negative'
      reason = '同仪器下已测负：勿原样重试'
    } else {
      status = 'unmeasured'
      reason = '无可比仪器轴（未知，不当作已测负）'
    }
    out.push({
      skillName,
      recordId: neg.id,
      timestamp: neg.timestamp,
      deltaMean: neg.deltaMean,
      recordedInstrument,
      comparableAxes,
      changedAxes,
      laterImproved,
      status,
      reason,
    })
  }
  return out
}

export interface CrsiStateBriefingInput {
  records: ImprovementRecord[]
  decisions: CrsiDecision[]
  directions: CrsiDirection[]
  current: InstrumentTuple
  pending?: { verdict?: string; skillName?: string } | null
  skillName?: string
  maxChars?: number
}

export interface CrsiStateBriefing {
  text: string
  skills: number
  truncated: boolean
  originalChars: number
}

function axisText(tuple: InstrumentTuple): string {
  return INSTRUMENT_AXES.map((axis) => `${axis}=${tuple[axis] ?? '未知'}`).join(' · ')
}

function signed(n: number): string {
  if (!Number.isFinite(n)) return '未测得'
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}`
}

/** 确定性拼装有界（≤ maxChars）只读简报；超长显式截断并标原长。 */
export function buildCrsiStateBriefing(input: CrsiStateBriefingInput): CrsiStateBriefing {
  const maxChars = input.maxChars ?? STATE_BRIEFING_MAX_CHARS
  const skillFilter = input.skillName?.trim()
  const deduped = dedupeLatestById(input.records)
  const skillSet = new Set<string>()
  for (const r of deduped) skillSet.add((r.skillName ?? '').trim() || '（未标 skill）')
  const skills = [...skillSet].sort((a, b) => a.localeCompare(b))

  const lines: string[] = ['## CRSI 实验状态简报（只读 · 未判定 · 不进闸门）']
  lines.push(`- 当前仪器: ${axisText(input.current)}`)

  const latestBySkill = new Map<string, ImprovementRecord>()
  for (const r of deduped) {
    const skill = (r.skillName ?? '').trim() || '（未标 skill）'
    if (skillFilter && skill !== skillFilter) continue
    const prev = latestBySkill.get(skill)
    if (
      !prev ||
      r.timestamp > prev.timestamp ||
      (r.timestamp === prev.timestamp && r.id > prev.id)
    ) {
      latestBySkill.set(skill, r)
    }
  }
  const listed = [...latestBySkill.entries()].sort(([a], [b]) => a.localeCompare(b))
  const shownSkills = listed.slice(0, 5)
  if (shownSkills.length === 0) {
    lines.push(
      skillFilter ? `- 无 ${skillFilter} 的测量记录（未测得）` : '- 暂无测量记录（未测得）',
    )
  }
  for (const [skill, r] of shownSkills) {
    lines.push(
      `- ${skill}: 最新 ${r.verdict} Δ${signed(r.deltaMean)} · 仪器 ${axisText(evidenceInstrument(r))}`,
    )
  }
  if (listed.length > shownSkills.length) {
    lines.push(`- … 另有 ${listed.length - shownSkills.length} 个 skill 未列出`)
  }

  const negatives = buildConditionedNegativeResults(input.records, input.current).filter(
    (n) => !skillFilter || n.skillName === skillFilter,
  )
  if (negatives.length > 0) {
    const tested = negatives.filter((n) => n.status === 'tested-negative')
    const reeval = negatives.filter((n) => n.status === 're-evaluable')
    const unknown = negatives.filter((n) => n.status === 'unmeasured')
    lines.push(
      `- 负结果（条件化）: 已测负勿重试 ${tested.length} · 可复评 ${reeval.length} · 未测得 ${unknown.length}`,
    )
    if (tested.length > 0) {
      lines.push(
        `  - 已测负: ${tested
          .slice(0, 3)
          .map((n) => n.skillName)
          .join('、')}`,
      )
    }
    if (reeval.length > 0) {
      lines.push(
        `  - 可复评: ${reeval
          .slice(0, 3)
          .map((n) => n.skillName)
          .join('、')}`,
      )
    }
  } else {
    lines.push('- 负结果（条件化）: 无已测负记录（未测得 ≠ 无风险）')
  }

  if (!skillFilter) {
    const open = input.directions.filter((d) => d.status === 'open')
    lines.push(
      `- 开放方向: ${open.length} 条${
        open.length > 0
          ? `（${open
              .slice(0, 3)
              .map((d) => d.id)
              .join(', ')}${open.length > 3 ? '…' : ''}）`
          : ''
      }`,
    )
  }

  if (input.pending && (!skillFilter || input.pending.skillName === skillFilter)) {
    lines.push(
      `- 待批准测量: ${input.pending.skillName ?? '未标 skill'} verdict=${input.pending.verdict ?? '未测'}`,
    )
  }
  lines.push('- 纪律：只读简报（确定性拼装），不改判定、不进闸门；缺失 = 未测得。')

  const joined = lines.join('\n')
  const originalChars = joined.length
  const skillCount = skillFilter ? (skillSet.has(skillFilter) ? 1 : 0) : skills.length
  if (joined.length <= maxChars) {
    return { text: joined, skills: skillCount, truncated: false, originalChars }
  }
  const marker = `\n…（截断：原长 ${originalChars} 字符）`
  const keep = Math.max(0, maxChars - marker.length)
  const text = joined.slice(0, keep) + marker
  return { text, skills: skillCount, truncated: true, originalChars }
}

export interface CollectBriefingOptions {
  current: InstrumentTuple
  skillName?: string
  maxChars?: number
}

/** 只读收集三个台账 + 待批准测量并生成简报。 */
export function collectCrsiStateBriefing(opts: CollectBriefingOptions): CrsiStateBriefing {
  const pending = getPendingMeasurement()
  return buildCrsiStateBriefing({
    records: readImprovements(),
    decisions: readDecisions(),
    directions: readDirections(),
    current: opts.current,
    pending: pending
      ? {
          verdict: pending.verdict,
          ...(pending.skillName ? { skillName: pending.skillName } : {}),
        }
      : null,
    ...(opts.skillName ? { skillName: opts.skillName } : {}),
    ...(opts.maxChars ? { maxChars: opts.maxChars } : {}),
  })
}
