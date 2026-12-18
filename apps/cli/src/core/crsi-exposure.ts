/**
 * CRSI sealed/ood 暴露与查询记账（RSI-Exam S1-3 / survey L2 eval）—— measure-only、只读。
 *
 * 留出集（sealed / ood）的读数一旦被打印出来，就可能进入同一个人类/agent 后续编辑
 * 所依据的上下文；survey §6 指出自适应访问会把 benchmark 变成优化面的一部分。
 * 本模块不阻止查询、不改任何行为，只把「看过几次」记下来：
 *
 *   - 每次 `/crsi bench --sealed` / `--ood`，以及 `--capture` 附带的 sealed 旁证读数，
 *     向 `~/.mipham/crsi/exposure.jsonl` 追加一条暴露事件（skill / 任务池 / 题 id /
 *     时间戳 / 来源 / 是否交回提议者上下文）；
 *   - 决定记录（`decisions.jsonl`）带 `evalQueries`：截至该决定时已记录的暴露事件累计数
 *     （缺席 = 旧记录 / 未记账，不补 0）；
 *   - `/crsi stats` 输出只读段：「sealed queries: N（n=M tasks；读数一旦用于指导编辑就
 *     成为优化面的一部分）」、按池/skill/来源分解、以及决定是否在暴露后做出。
 *
 * 已知边界：只记账经 `/crsi bench` 命令产生的读数；人工直接打开任务电池文件或台账
 * 不在此账上（本模块不是安全边界，是披露账）。
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from './paths.ts'
import type { CrsiDecision } from './improvement-track'

export type ExposurePool = 'sealed' | 'ood'
export type ExposureSource = 'bench-sealed' | 'bench-ood' | 'bench-capture'

/**
 * 当前 sealed/ood 读数**不进** prose 提议者的提示词（prose 提示词里的任务 id 只取 gate 池，
 * 测量记录也只含 gate 读数）—— 它们只出现在命令回执（调用方/人类/会话可见）。
 * 若未来把留出读数注入提议者上下文，必须改这里，让账本如实反映。
 */
export const EXPOSURE_RETURNED_TO_PROPOSER = false

export interface ExposureRecord {
  id: string
  timestamp: string
  skillName: string
  pool: ExposurePool
  source: ExposureSource
  /** 本次读数覆盖的留出题 id（去重、按电池顺序）。 */
  taskIds: string[]
  k: number
  /** 读数已打印回命令调用方（本模块只记录已揭示的读数，恒 true）。 */
  disclosed: boolean
  /** 读数是否被放进提议者上下文（见 `EXPOSURE_RETURNED_TO_PROPOSER`）。 */
  returnedToProposer: boolean
}

export function exposureLedgerPath(): string {
  return miphamHome('crsi', 'exposure.jsonl')
}

export function readExposures(): ExposureRecord[] {
  const file = exposureLedgerPath()
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf-8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        const parsed = JSON.parse(line) as ExposureRecord
        return parsed && typeof parsed.id === 'string' ? [parsed] : []
      } catch {
        return [] // 坏行跳过：披露账不是裁决账本
      }
    })
}

export function appendExposure(record: ExposureRecord): void {
  const file = exposureLedgerPath()
  mkdirSync(miphamHome('crsi'), { recursive: true })
  const existing = readExposures()
  existing.push(record)
  atomicWriteFileSync(file, existing.map((r) => JSON.stringify(r)).join('\n') + '\n')
  try {
    chmodSync(file, 0o600)
  } catch {
    // best effort
  }
}

/** 构造一条暴露事件；缺省 id/timestamp 由调用时生成。 */
export function createExposureRecord(input: {
  skillName: string
  pool: ExposurePool
  source: ExposureSource
  taskIds: string[]
  k: number
  now?: string
  id?: string
}): ExposureRecord {
  return {
    id: input.id ?? randomUUID(),
    timestamp: input.now ?? new Date().toISOString(),
    skillName: input.skillName,
    pool: input.pool,
    source: input.source,
    taskIds: [...new Set(input.taskIds)],
    k: input.k,
    disclosed: true,
    returnedToProposer: EXPOSURE_RETURNED_TO_PROPOSER,
  }
}

/** 截至此刻的暴露事件累计数；读盘失败抛错，调用方决定省略字段（不假记 0）。 */
export function countExposures(): number {
  return readExposures().length
}

export interface ExposureSkillRow {
  skillName: string
  sealed: number
  ood: number
  total: number
}

export interface ExposureSummary {
  total: number
  byPool: Record<ExposurePool, number>
  bySource: Record<ExposureSource, number>
  returnedToProposer: number
  /** 曾被暴露过的留出题 id（去重）数，按池分开。 */
  tasksSeen: Record<ExposurePool, number>
  bySkill: ExposureSkillRow[]
  decisions: {
    total: number
    withEvalQueries: number
    withoutEvalQueries: number
    afterExposure: number
    maxEvalQueries: number
  }
}

export function summarizeExposure(
  exposures: ExposureRecord[],
  decisions: CrsiDecision[] = [],
): ExposureSummary {
  const byPool: Record<ExposurePool, number> = { sealed: 0, ood: 0 }
  const bySource: Record<ExposureSource, number> = {
    'bench-sealed': 0,
    'bench-ood': 0,
    'bench-capture': 0,
  }
  const taskSets: Record<ExposurePool, Set<string>> = { sealed: new Set(), ood: new Set() }
  const skillMap = new Map<string, ExposureSkillRow>()
  let returnedToProposer = 0
  for (const e of exposures) {
    byPool[e.pool] = (byPool[e.pool] ?? 0) + 1
    bySource[e.source] = (bySource[e.source] ?? 0) + 1
    if (e.returnedToProposer) returnedToProposer++
    for (const id of e.taskIds) taskSets[e.pool].add(id)
    const row = skillMap.get(e.skillName) ?? { skillName: e.skillName, sealed: 0, ood: 0, total: 0 }
    row[e.pool]++
    row.total++
    skillMap.set(e.skillName, row)
  }
  const bySkill = [...skillMap.values()].sort(
    (a, b) => b.total - a.total || a.skillName.localeCompare(b.skillName),
  )
  const decisionsWith: number[] = decisions
    .map((d) => d.evalQueries)
    .filter((q): q is number => typeof q === 'number')
  const afterExposure = decisionsWith.filter((q) => q > 0).length
  return {
    total: exposures.length,
    byPool,
    bySource,
    returnedToProposer,
    tasksSeen: { sealed: taskSets.sealed.size, ood: taskSets.ood.size },
    bySkill,
    decisions: {
      total: decisions.length,
      withEvalQueries: decisionsWith.length,
      withoutEvalQueries: decisions.length - decisionsWith.length,
      afterExposure,
      maxEvalQueries: decisionsWith.length > 0 ? Math.max(...decisionsWith) : 0,
    },
  }
}

const MAX_LISTED_SKILLS = 10

/** `/crsi stats` 的 sealed/ood 暴露与查询记账只读段。 */
export function renderExposureReport(
  exposures: ExposureRecord[],
  decisions: CrsiDecision[] = [],
): string {
  const s = summarizeExposure(exposures, decisions)
  const lines: string[] = ['### sealed/ood 暴露与查询记账（只读）']
  lines.push(
    `sealed queries: ${s.byPool.sealed}（n=${s.tasksSeen.sealed} tasks；读数一旦用于指导编辑就变成优化面的一部分）`,
  )
  lines.push(`ood queries: ${s.byPool.ood}（n=${s.tasksSeen.ood} tasks）`)
  lines.push(
    `来源: --sealed ${s.bySource['bench-sealed']} · --ood ${s.bySource['bench-ood']} · --capture 的 sealed 旁证 ${s.bySource['bench-capture']}`,
  )
  if (s.bySkill.length === 0) {
    lines.push('按 skill: 暂无暴露记录')
  } else {
    const rows = s.bySkill
      .slice(0, MAX_LISTED_SKILLS)
      .map((r) => `${r.skillName}(sealed ${r.sealed} · ood ${r.ood})`)
      .join(' · ')
    const more =
      s.bySkill.length > MAX_LISTED_SKILLS
        ? ` … 另有 ${s.bySkill.length - MAX_LISTED_SKILLS} 个`
        : ''
    lines.push(`按 skill: ${rows}${more}`)
  }
  lines.push(
    `交给提议者上下文: ${s.returnedToProposer} 条（当前 sealed/ood 只到命令回执，不进 prose 提议者提示词）`,
  )
  const d = s.decisions
  lines.push(
    `决定记录带 evalQueries: ${d.withEvalQueries}/${d.total} 条` +
      (d.withoutEvalQueries > 0 ? `（${d.withoutEvalQueries} 条旧记录缺字段 —— 缺席 ≠ 0）` : '') +
      `；其中 ${d.afterExposure} 条在已有暴露之后做出` +
      (d.withEvalQueries > 0 ? `（最高累计 ${d.maxEvalQueries}）` : ''),
  )
  lines.push(
    '只读：不改 verdict / 闸门 / 试用期，不阻止重查；只记账经 /crsi bench 命令揭示的读数（人工直接读电池文件不在此账上）。',
  )
  return lines.join('\n')
}
