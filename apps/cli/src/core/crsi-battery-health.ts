/**
 * 完整电池健康审计（RSI-Exam S1-5 + EnvOpt E6，只读 · 不进闸）。
 *
 * 把任务电池与改进台账的逐题读数合起来回答「哪些题还能提供信号」：
 *   - `always-pass`（饱和 / 无 headroom）
 *   - `always-fail`（恒败：可能是任务/判题问题，**不是** model-bound 结论）
 *   - `variable`（可变 / learnable）
 *   - `partial`（旧记录/只见到 fixed/broken 事件，缺完整逐题读数）
 *   - `unobserved`（零观察迭代 ⇒ 标怀疑任务未覆盖/损坏，待人工检查）
 *
 * 缺席值按缺席处理（不补 0，也不冒充 learnable）；本模块纯算术、只读，不改任何
 * verdict、闸门或合并流程。
 */
import type { ImprovementRecord } from './improvement-track'

export interface BatteryTaskInfo {
  id: string
  skill?: string
  category: string
  split?: 'gate' | 'sealed' | 'ood'
  prompt?: string
}

export type TaskHealthClass = 'always-pass' | 'always-fail' | 'variable' | 'partial' | 'unobserved'

export interface TaskHealth {
  id: string
  skill?: string
  category: string
  pool: 'gate' | 'sealed' | 'ood'
  status: TaskHealthClass
  /** 基线（off）通过率；无 base 读数 ⇒ null。 */
  offPassRate: number | null
  /** 改动后（on）通过率；无 post 读数 ⇒ null。 */
  onPassRate: number | null
  basePass: number
  baseSeen: number
  postPass: number
  postSeen: number
  /** 是否存在 headroom（off 未全过）；无 off 读数 ⇒ null。 */
  headroom: boolean | null
  /** 台账中出现该题的记录数（逐题读数或旧 fixed/broken 字段都算）。 */
  observedRecords: number
  fixedEvents: number
  brokenEvents: number
  /** 零观察迭代：台账没有任何一条记录触达此题（疑似未覆盖或任务损坏，待人工检查）。 */
  zeroWithoutIteration: boolean
}

export interface BatterySkillSummary {
  skill: string
  total: number
  alwaysPass: number
  alwaysFail: number
  variable: number
  partial: number
  unobserved: number
  measured: number
  learnableRate: number | null
}

export interface BatteryHealthReport {
  tasks: TaskHealth[]
  counts: {
    total: number
    alwaysPass: number
    alwaysFail: number
    variable: number
    partial: number
    unobserved: number
    /** 同时有 base 与 post 读数的题数（always-pass/fail/variable）。 */
    measured: number
    /** variable / measured；无已测题 ⇒ null（不是 0）。 */
    learnableRate: number | null
  }
  skills: BatterySkillSummary[]
  duplicateTaskIds: string[]
  duplicatePromptGroups: string[][]
  /** 台账里出现、但不在电池中的题 id（串错/旧 id），只列不处理。 */
  orphanTaskIds: string[]
  recordsTotal: number
  recordsWithTaskEvidence: number
}

interface Acc {
  basePass: number
  baseSeen: number
  postPass: number
  postSeen: number
  observedRecords: number
  fixedEvents: number
  brokenEvents: number
}

function normalizePrompt(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

export function auditBatteryHealth(
  tasks: BatteryTaskInfo[],
  records: ImprovementRecord[],
): BatteryHealthReport {
  const taskById = new Map<string, BatteryTaskInfo>()
  for (const t of tasks) if (!taskById.has(t.id)) taskById.set(t.id, t)
  const accById = new Map<string, Acc>()
  for (const id of taskById.keys()) {
    accById.set(id, {
      basePass: 0,
      baseSeen: 0,
      postPass: 0,
      postSeen: 0,
      observedRecords: 0,
      fixedEvents: 0,
      brokenEvents: 0,
    })
  }
  const orphans = new Set<string>()
  let recordsWithTaskEvidence = 0

  for (const r of records) {
    if (r.taskEvidence !== undefined) recordsWithTaskEvidence++
    const evidenceById = new Map((r.taskEvidence ?? []).map((e) => [e.id, e]))
    const fixed = new Set(r.fixedTasks ?? [])
    const broken = new Set(r.brokenTasks ?? [])
    const seenIds = new Set<string>([...evidenceById.keys(), ...fixed, ...broken])
    for (const id of seenIds) {
      const acc = accById.get(id)
      if (!acc) {
        orphans.add(id)
        continue
      }
      acc.observedRecords++
      const e = evidenceById.get(id)
      if (e) {
        acc.basePass += e.basePass
        acc.baseSeen += e.baseSeen
        acc.postPass += e.postPass
        acc.postSeen += e.postSeen
      }
      const isFixed =
        r.fixedTasks !== undefined
          ? fixed.has(id)
          : e !== undefined &&
            e.baseSeen > 0 &&
            e.postSeen > 0 &&
            e.basePass === 0 &&
            e.postPass > 0
      const isBroken =
        r.brokenTasks !== undefined
          ? broken.has(id)
          : e !== undefined &&
            e.baseSeen > 0 &&
            e.postSeen > 0 &&
            e.basePass > 0 &&
            e.postPass === 0
      if (isFixed) acc.fixedEvents++
      if (isBroken) acc.brokenEvents++
    }
  }

  const health: TaskHealth[] = tasks.map((t) => {
    const acc = accById.get(t.id)!
    const offPassRate = acc.baseSeen > 0 ? acc.basePass / acc.baseSeen : null
    const onPassRate = acc.postSeen > 0 ? acc.postPass / acc.postSeen : null
    const hasBoth = acc.baseSeen > 0 && acc.postSeen > 0
    let status: TaskHealthClass
    if (acc.observedRecords === 0) status = 'unobserved'
    else if (!hasBoth) status = 'partial'
    else if (acc.basePass === acc.baseSeen && acc.postPass === acc.postSeen) status = 'always-pass'
    else if (acc.basePass === 0 && acc.postPass === 0) status = 'always-fail'
    else status = 'variable'
    return {
      id: t.id,
      ...(t.skill ? { skill: t.skill } : {}),
      category: t.category,
      pool: t.split ?? 'gate',
      status,
      offPassRate,
      onPassRate,
      basePass: acc.basePass,
      baseSeen: acc.baseSeen,
      postPass: acc.postPass,
      postSeen: acc.postSeen,
      headroom: offPassRate === null ? null : offPassRate < 1,
      observedRecords: acc.observedRecords,
      fixedEvents: acc.fixedEvents,
      brokenEvents: acc.brokenEvents,
      zeroWithoutIteration: status === 'unobserved',
    }
  })

  const count = (s: TaskHealthClass): number => health.filter((h) => h.status === s).length
  const alwaysPass = count('always-pass')
  const alwaysFail = count('always-fail')
  const variable = count('variable')
  const partial = count('partial')
  const unobserved = count('unobserved')
  const measured = alwaysPass + alwaysFail + variable
  const learnableRate = measured > 0 ? variable / measured : null

  const skillNames = [...new Set(health.map((h) => h.skill ?? '(none)'))].sort((a, b) =>
    a.localeCompare(b),
  )
  const skills: BatterySkillSummary[] = skillNames.map((skill) => {
    const rows = health.filter((h) => (h.skill ?? '(none)') === skill)
    const c = (s: TaskHealthClass) => rows.filter((h) => h.status === s).length
    const skMeasured = c('always-pass') + c('always-fail') + c('variable')
    return {
      skill,
      total: rows.length,
      alwaysPass: c('always-pass'),
      alwaysFail: c('always-fail'),
      variable: c('variable'),
      partial: c('partial'),
      unobserved: c('unobserved'),
      measured: skMeasured,
      learnableRate: skMeasured > 0 ? c('variable') / skMeasured : null,
    }
  })

  const idCounts = new Map<string, number>()
  for (const t of tasks) idCounts.set(t.id, (idCounts.get(t.id) ?? 0) + 1)
  const duplicateTaskIds = [...idCounts.entries()]
    .filter(([, n]) => n > 1)
    .map(([id]) => id)
    .sort()

  const promptBuckets = new Map<string, string[]>()
  for (const t of tasks) {
    if (!t.prompt) continue
    const key = `${t.skill ?? ''}::${normalizePrompt(t.prompt)}`
    const ids = promptBuckets.get(key) ?? []
    ids.push(t.id)
    promptBuckets.set(key, ids)
  }
  const duplicatePromptGroups = [...promptBuckets.values()]
    .filter((ids) => ids.length > 1)
    .map((ids) => [...ids].sort())

  return {
    tasks: health,
    counts: {
      total: health.length,
      alwaysPass,
      alwaysFail,
      variable,
      partial,
      unobserved,
      measured,
      learnableRate,
    },
    skills,
    duplicateTaskIds,
    duplicatePromptGroups,
    orphanTaskIds: [...orphans].sort(),
    recordsTotal: records.length,
    recordsWithTaskEvidence,
  }
}

function fmtRate(pass: number, seen: number): string {
  if (seen === 0) return '未测'
  return `${pass}/${seen} = ${((pass / seen) * 100).toFixed(0)}%`
}

function fmtMetricRate(rate: number | null): string {
  return rate === null ? '未测得' : `${(rate * 100).toFixed(0)}%`
}

const STATUS_LABEL: Record<TaskHealthClass, string> = {
  'always-pass': '饱和(always-pass)',
  'always-fail': '恒败(疑任务/判题)',
  variable: '可变(learnable)',
  partial: '逐题读数缺失(partial)',
  unobserved: '⚠️ 零观察迭代',
}

export function renderBatteryHealthReport(report: BatteryHealthReport): string {
  const c = report.counts
  const lines: string[] = [
    '',
    '### 电池健康审计（只读 · RSI-Exam / EnvOpt）',
    '',
    '说明: 汇总 gate 电池任务与改进台账逐题读数（新记录带 taskEvidence；旧记录无逐题读数记为 partial，不补 0）。always-pass = 饱和无 headroom；always-fail = 可能任务/判题问题，不是 model-bound 结论；零观察迭代标 ⚠️（疑似未覆盖或任务损坏，待人工检查）。只读，不改判定、闸门或合并。',
    '',
  ]
  if (c.total === 0) {
    lines.push('电池为空（未测得）。')
    return lines.join('\n')
  }
  lines.push(
    `电池: ${c.total} 题 · 饱和 ${c.alwaysPass} · 恒败 ${c.alwaysFail} · 可变 ${c.variable} · 无逐题读数 ${c.partial} · 零观察迭代 ${c.unobserved} · learnable 率 ${fmtMetricRate(c.learnableRate)}（分母=已测 ${c.measured} 题，仅统计同时有 base/post 读数的题）`,
  )
  lines.push(
    `记录覆盖: 带逐题读数 ${report.recordsWithTaskEvidence}/${report.recordsTotal} 条（缺席 = 旧记录 / 该路径未带逐题读数，不补 0）`,
  )
  lines.push('')
  lines.push('| 题 | skill | 类别 | off 通过 | on 通过 | 状态 | 固定/弄坏 | 观察记录 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const t of report.tasks) {
    lines.push(
      `| ${t.id} | ${t.skill ?? '—'} | ${t.category} | ${fmtRate(t.basePass, t.baseSeen)} | ${fmtRate(t.postPass, t.postSeen)} | ${STATUS_LABEL[t.status]} | ${t.fixedEvents}/${t.brokenEvents} | ${t.observedRecords} |`,
    )
  }
  if (c.unobserved > 0) {
    lines.push(
      '',
      `⚠️ 零观察迭代（零通过且无观察迭代 ⇒ 疑似任务/量具未覆盖或损坏，待人工检查；不是恒败判定）: ${report.tasks
        .filter((t) => t.zeroWithoutIteration)
        .map((t) => t.id)
        .join('、')}`,
    )
  }
  if (c.alwaysFail > 0) {
    lines.push(
      `恒败题（可能任务/判题问题，不是 model-bound 结论）: ${report.tasks
        .filter((t) => t.status === 'always-fail')
        .map((t) => t.id)
        .join('、')}`,
    )
  }
  lines.push('')
  lines.push('按 skill:')
  for (const s of report.skills) {
    lines.push(
      `- ${s.skill}: ${s.total} 题 · 饱和 ${s.alwaysPass} · 恒败 ${s.alwaysFail} · 可变 ${s.variable} · 无逐题读数 ${s.partial} · 零观察 ${s.unobserved} · learnable 率 ${fmtMetricRate(s.learnableRate)}（已测 ${s.measured}）`,
    )
  }
  const dupParts: string[] = []
  if (report.duplicateTaskIds.length > 0) {
    dupParts.push(`重复 id: ${report.duplicateTaskIds.join(', ')}`)
  }
  for (const group of report.duplicatePromptGroups) {
    dupParts.push(`重复 prompt: ${group.join(' / ')}`)
  }
  lines.push(dupParts.length > 0 ? `重复任务: ${dupParts.join('；')}` : '重复任务: 无')
  if (report.orphanTaskIds.length > 0) {
    lines.push(`台账中不在电池的题 id: ${report.orphanTaskIds.join(', ')}`)
  }
  return lines.join('\n')
}
