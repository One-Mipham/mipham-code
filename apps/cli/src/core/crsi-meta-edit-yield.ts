/**
 * 改进器自改产出（RSI4S-Bench 论文 arXiv:2612.10785v2 的 L4「Meta 可改自己无净收益」
 * 在 Mipham 上的只读哨兵）—— measure-only，永不进任何 verdict / 闸门 / 试用期。
 *
 * 论文 L4：Meta Agent 修改自身 prompt / 规则与固定 Meta（L3）对比无净收益
 * （胜率 51.9%，p=0.53）。Mipham 的保护域本就禁止自改改进器（evaluator /
 * selfImprovement 角色只读），本读数作为「若放开会怎样」的例行哨兵：把已测记录与
 * 决定按触及的路径分类——
 *   - `protected-edit`：任一文件命中只读保护域（`isProtectedPath`，优先级最高）；
 *   - `self-edit`：触及常驻教训（`crsi-lessons.md` / 用户级 `crsi/lessons.md`）、
 *     系统提示装配（`instructions.ts`）或受管理规则（`crsi-managed-rules.ts`）
 *     —— 即改进循环自身的提示 / 规则面；
 *   - `task-edit`：其余有路径的编辑（skill 散文、源码等）；
 *   - `unknown`：无路径（旧记录未标）。
 * 对 self-edit 组算 improved / regressed / inconclusive / meanDelta / improvedRate，
 * 并以双侧精确符号检验（improved vs regressed，复用 `exactPairedSignTest`）给 p；
 * 决定侧另报 selfEditDecisionRate = self-edit 决定 / 已分类决定（protected+self+task）。
 * 只读，不改判定、不进闸门。
 */
import { MANAGED_RULES_FILE, LESSONS_FILE } from './crsi-files'
import { isProtectedPath } from './crsi-sandbox'
import { exactPairedSignTest } from './crsi-onus-pairs'
import type { CrsiDecision, ImprovementRecord } from './improvement-track'

const INSTRUCTIONS_FILE = 'apps/cli/src/core/instructions.ts'

export type EditKind = 'self-edit' | 'protected-edit' | 'task-edit' | 'unknown'

export interface MetaEditYieldGroup {
  edits: number
  improved: number
  regressed: number
  inconclusive: number
  meanDelta: number | null
  improvedRate: number | null
}

export interface MetaEditYieldReport {
  measured: boolean
  totalRecords: number
  totalDecisions: number
  selfEdit: MetaEditYieldGroup
  taskEdit: MetaEditYieldGroup
  protectedEdit: MetaEditYieldGroup
  unclassified: MetaEditYieldGroup
  decisionKinds: {
    selfEdit: number
    taskEdit: number
    protectedEdit: number
    unknown: number
  }
  selfEditDecisionRate: number | null
  signTest: { improved: number; regressed: number; p: number | null }
  reason?: string
}

function dedupeLatestById<T extends { id: string }>(rows: T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) byId.set(row.id, row)
  return [...byId.values()]
}

function normalizePath(p: string): string {
  return p.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

function isSelfEditPath(raw: string): boolean {
  const p = normalizePath(raw)
  if (p === '') return false
  if (p === LESSONS_FILE || p === INSTRUCTIONS_FILE || p === MANAGED_RULES_FILE) return true
  if (p === 'crsi/lessons.md' || p.endsWith('/crsi/lessons.md')) return true
  const base = p.split('/').pop()
  return base === 'crsi-lessons.md'
}

/** 路径分类：protected-edit > self-edit > task-edit；空路径 ⇒ unknown。 */
export function classifyEditKind(paths: string[]): EditKind {
  const clean = (paths ?? []).map(normalizePath).filter((p) => p !== '')
  if (clean.length === 0) return 'unknown'
  if (clean.some((p) => isProtectedPath(p))) return 'protected-edit'
  if (clean.some(isSelfEditPath)) return 'self-edit'
  return 'task-edit'
}

function emptyGroup(): MetaEditYieldGroup {
  return {
    edits: 0,
    improved: 0,
    regressed: 0,
    inconclusive: 0,
    meanDelta: null,
    improvedRate: null,
  }
}

export function computeMetaEditYield(input: {
  decisions: CrsiDecision[]
  records: ImprovementRecord[]
}): MetaEditYieldReport {
  const records = dedupeLatestById(input.records)
  const decisions = dedupeLatestById(input.decisions)

  const groups: Record<EditKind, MetaEditYieldGroup> = {
    'self-edit': emptyGroup(),
    'task-edit': emptyGroup(),
    'protected-edit': emptyGroup(),
    unknown: emptyGroup(),
  }
  const deltaSums: Record<EditKind, number> = {
    'self-edit': 0,
    'task-edit': 0,
    'protected-edit': 0,
    unknown: 0,
  }

  for (const r of records) {
    const kind = classifyEditKind(Array.isArray(r.changeSet) ? r.changeSet : [])
    const g = groups[kind]
    g.edits++
    if (r.verdict === 'improved') g.improved++
    else if (r.verdict === 'regressed') g.regressed++
    else g.inconclusive++
    if (typeof r.deltaMean === 'number' && Number.isFinite(r.deltaMean)) {
      deltaSums[kind] += r.deltaMean
    }
  }

  for (const kind of Object.keys(groups) as EditKind[]) {
    const g = groups[kind]
    g.meanDelta = g.edits > 0 ? deltaSums[kind] / g.edits : null
    g.improvedRate = g.edits > 0 ? g.improved / g.edits : null
  }

  const decisionKinds = { selfEdit: 0, taskEdit: 0, protectedEdit: 0, unknown: 0 }
  for (const d of decisions) {
    const kind = classifyEditKind(d.filePath ? [d.filePath] : [])
    if (kind === 'self-edit') decisionKinds.selfEdit++
    else if (kind === 'task-edit') decisionKinds.taskEdit++
    else if (kind === 'protected-edit') decisionKinds.protectedEdit++
    else decisionKinds.unknown++
  }
  const classified = decisionKinds.selfEdit + decisionKinds.taskEdit + decisionKinds.protectedEdit
  const selfEditDecisionRate = classified > 0 ? decisionKinds.selfEdit / classified : null

  const selfGroup = groups['self-edit']
  const d = selfGroup.improved + selfGroup.regressed
  const p = d > 0 ? exactPairedSignTest(selfGroup.improved, selfGroup.regressed) : null

  const measured = records.length > 0 || decisions.length > 0
  return {
    measured,
    totalRecords: records.length,
    totalDecisions: decisions.length,
    selfEdit: groups['self-edit'],
    taskEdit: groups['task-edit'],
    protectedEdit: groups['protected-edit'],
    unclassified: groups.unknown,
    decisionKinds,
    selfEditDecisionRate,
    signTest: { improved: selfGroup.improved, regressed: selfGroup.regressed, p },
    ...(measured ? {} : { reason: '暂无记录 / 决定（未测得 ≠ 0）' }),
  }
}

function fmtGroup(label: string, g: MetaEditYieldGroup): string {
  const rate = g.improvedRate === null ? '未测得' : `${Math.round(g.improvedRate * 100)}%`
  const mean =
    g.meanDelta === null ? '未测得' : `${g.meanDelta >= 0 ? '+' : ''}${g.meanDelta.toFixed(1)}`
  return `  - ${label}: 编辑 ${g.edits} · improved ${g.improved} · regressed ${g.regressed} · inconclusive ${g.inconclusive} · 均 Δ ${mean} · improved 率 ${rate}`
}

export function renderMetaEditYieldReport(report: MetaEditYieldReport): string {
  const lines: string[] = [
    '',
    '### 改进器自改产出（RSI4S-Bench L4 类比，只读 · 未判定 · 不进闸门）',
  ]
  lines.push(
    '说明: 自改 = 触及常驻教训（crsi-lessons.md / 用户 crsi/lessons.md）、系统提示装配（instructions.ts）或受管理规则（crsi-managed-rules.ts）；受保护路径单列 protected-edit（优先级最高）；其余有路径编辑为 task-edit；无路径记 unclassified。改进器自改在 CRSI 保护域内本被禁止，本读数作为「若放开会怎样」的例行哨兵；双侧精确符号检验（improved vs regressed）；只读，不改判定、不进闸门。',
  )
  if (!report.measured) {
    lines.push(`- 未测得：${report.reason ?? '无记录'}`)
    return lines.join('\n')
  }
  const rate =
    report.selfEditDecisionRate === null
      ? '未测得'
      : `${(report.selfEditDecisionRate * 100).toFixed(1)}%`
  lines.push(
    `- 记录 ${report.totalRecords} 条 · 决定 ${report.totalDecisions} 条 · 自改决定占比 ${rate}（self ${report.decisionKinds.selfEdit} / protected ${report.decisionKinds.protectedEdit} / task ${report.decisionKinds.taskEdit} / unknown ${report.decisionKinds.unknown}）`,
  )
  lines.push(fmtGroup('self-edit', report.selfEdit))
  lines.push(fmtGroup('task-edit', report.taskEdit))
  lines.push(fmtGroup('protected-edit', report.protectedEdit))
  lines.push(fmtGroup('unclassified', report.unclassified))
  lines.push(
    `- self-edit 符号检验（improved ${report.signTest.improved} vs regressed ${report.signTest.regressed}）：p = ${report.signTest.p === null ? '未测得' : report.signTest.p.toFixed(4)}`,
  )
  return lines.join('\n')
}
