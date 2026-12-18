/**
 * CRSI 退休候选报表 —— 只读、只列、不删。
 *
 * 依据：RRSI 的 pruner（2609.24972）在删除「太小/太贵/不再有用」的改动前先看一个
 * 窗口内的证据；ACE（2510.04618）提醒别把细节压没。这里的工程化选择是**不**做自动
 * 退休判定 —— 只把「有哪些教训、档位是谁定的、合并证据在哪、规则的有效性读数」摆出来，
 * 让人用同一份读数做决定。
 *
 * 粒度边界（必须写明，否则读者会把块级读数当逐条读数）：
 *   - `crsi-lessons.md` 不是 skill ⇒ `measureSkillDeltaRepeated` 返回 null ⇒
 *     **lesson 级没有 ImprovementRecord**。本报表因此不编造逐条 verdict。
 *   - 块级证据只有 handoff（整块 lessons 的配对读数），它不指向单条教训。
 *   - 逐条证据只有**合并决定**（`decisions.jsonl` 的 `problemKey` 精确匹配）。
 *
 * 「未测量 ≠ 无用」：没有证据只说明没测过；删除仍需人的判断。
 */
import { LESSONS_FILE, extractCrsiLessonSummaries, type CrsiLessonSummary } from './crsi-producer'
import {
  normalizeProblemKey,
  readDecisions,
  type CrsiDecision,
  type ImprovementRecord,
  type ImprovementVerdict,
} from './improvement-track'
import { MANAGED_RULES } from './crsi-managed-rules'
import { findLessonsFile } from './crsi-inbox'
import { readHandoffs } from './crsi-handoff'
import { readRegularFileSync } from '../shared/regular-file'
import { findSteppingStones } from './crsi-archive'

/** 块级 handoff 的最小读数 —— 只取报表要印的三格。 */
export interface RetirementHandoff {
  timestamp: string
  skillName: string
  verdict: string
}

/** 受管理规则的有效性读数（与 `RuleEffectiveness` 的同名子集）。 */
export interface RetirementRule {
  ruleId: string
  appliedCount: number
  successAfterCount: number
  status: 'active' | 'degrading' | 'disabled'
  lastEvaluatedAt: string
}

export interface RetirementEvidence {
  lessons: string
  decisions: CrsiDecision[]
  handoffs: RetirementHandoff[]
}

export interface RetirementReportInput extends RetirementEvidence {
  rules: RetirementRule[]
  /** 测量台账；pruner 段据此找「近期被编辑但没有正收益」的文件。 */
  records: ImprovementRecord[]
}

/** pruner 的观察窗（最近多少次测量）与最小尝试数。两者都是**读数参数**，不是判定。 */
export const PRUNE_WINDOW = 10
export const PRUNE_MIN_ATTEMPTS = 2

export interface StaleEdit {
  filePath: string
  attempts: number
  lastVerdict: ImprovementVerdict
  lastTimestamp: string
  /**
   * DGM 踏脚石旁证（只读、仅提示）：该文件上无收益的尝试，其后续 improved
   * 共享谱系（parentId 链）或 problemKey。缺席 = 未发现后续改进证据（不是「肯定不是」）。
   */
  steppingStone?: 'lineage' | 'problemKey'
  laterImprovedIds?: string[]
}

/**
 * pruner（RRSI ②）：最近 `window` 次测量里，同一文件被编辑 ≥ `minAttempts` 次，
 * 且没有一次 `improved` ⇒ 列为删除候选。
 *
 * 严格正收益 = `verdict === 'improved'`；`inconclusive` 不算收益。
 * 只回答「哪些文件在这个窗口里没带来正收益」，不做退休判定、不删除。
 */
export function recentEditsWithoutGain(
  records: ImprovementRecord[],
  opts: { window?: number; minAttempts?: number } = {},
): StaleEdit[] {
  const window = opts.window ?? PRUNE_WINDOW
  const minAttempts = opts.minAttempts ?? PRUNE_MIN_ATTEMPTS
  const recent = [...records].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-window)
  const groups = new Map<
    string,
    { attempts: number; improved: number; lastVerdict: ImprovementVerdict; lastTimestamp: string }
  >()
  for (const r of recent) {
    for (const filePath of new Set(r.changeSet)) {
      const g = groups.get(filePath) ?? {
        attempts: 0,
        improved: 0,
        lastVerdict: r.verdict,
        lastTimestamp: r.timestamp,
      }
      g.attempts += 1
      if (r.verdict === 'improved') g.improved += 1
      // recent 按时间升序 ⇒ 后写覆盖先写就是「最近一次」。
      g.lastVerdict = r.verdict
      g.lastTimestamp = r.timestamp
      groups.set(filePath, g)
    }
  }
  const stones = findSteppingStones(records)
  return [...groups.entries()]
    .filter(([, g]) => g.attempts >= minAttempts && g.improved === 0)
    .map(([filePath, g]) => {
      const fileRecordIds = new Set(
        records.filter((r) => r.changeSet.includes(filePath)).map((r) => r.id),
      )
      const matched = stones.filter((st) => fileRecordIds.has(st.recordId))
      const improved = [...new Set(matched.flatMap((st) => st.laterImprovedIds))].sort()
      const reason = matched.some((st) => st.reason === 'lineage')
        ? ('lineage' as const)
        : matched.length > 0
          ? ('problemKey' as const)
          : undefined
      return {
        filePath,
        attempts: g.attempts,
        lastVerdict: g.lastVerdict,
        lastTimestamp: g.lastTimestamp,
        ...(reason ? { steppingStone: reason } : {}),
        ...(improved.length > 0 ? { laterImprovedIds: improved } : {}),
      }
    })
    .sort((a, b) => b.attempts - a.attempts || a.filePath.localeCompare(b.filePath))
}

/**
 * 读三份来源：lessons 文件（从 `root` 向上找）、decisions、handoffs。
 *
 * 两个台账读取器可注入 —— 测试不必写真实 `~/.mipham/crsi/` 台账。
 * 找不到 lessons 文件时返回空串（报表会说「没有可列候选」），不抛。
 */
export function readRetirementEvidence(
  root = process.cwd(),
  deps: {
    readDecisions?: () => CrsiDecision[]
    readHandoffs?: () => RetirementHandoff[]
  } = {},
): RetirementEvidence {
  const lessonsPath = findLessonsFile(root)
  const lessons = lessonsPath ? (readRegularFileSync(lessonsPath) ?? '') : ''
  const readDec = deps.readDecisions ?? readDecisions
  const readHand =
    deps.readHandoffs ??
    (() =>
      readHandoffs().map((h) => ({
        timestamp: h.timestamp,
        skillName: h.skillName,
        verdict: h.aggregate.verdict,
      })))
  return { lessons, decisions: readDec(), handoffs: readHand() }
}

/**
 * 由教训标题反推 `/crsi propose` 的 lessons 路径 `problemKey`。
 *
 * 生产者写的是 `## <category>: <title>`（heading），提案描述是
 * `CRSI lesson: <category> — <title>`，`measureModification` 再对它做
 * `normalizeProblemKey`。三处必须同一口径，否则报表会把一条明明有批准记录的
 * 教训读成「无证据」。
 */
function lessonProblemKey(title: string): string | null {
  const sep = title.indexOf(': ')
  if (sep <= 0) return null
  return normalizeProblemKey(`CRSI lesson: ${title.slice(0, sep)} — ${title.slice(sep + 2)}`)
}

function latestByTimestamp<T extends { timestamp: string }>(items: T[]): T | undefined {
  return items.reduce<T | undefined>(
    (best, item) => (!best || item.timestamp > best.timestamp ? item : best),
    undefined,
  )
}

/** 默认落档、常驻的排前面：成本最高且没人判过档的最该先看。 */
function sortedLessons(summaries: CrsiLessonSummary[]): CrsiLessonSummary[] {
  const rank = (s: CrsiLessonSummary): number =>
    (s.severitySource === 'defaulted' ? 0 : 2) + (s.severity === 'critical' ? 0 : 1)
  return [...summaries].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title))
}

function formatLesson(summary: CrsiLessonSummary, decisions: CrsiDecision[]): string {
  const key = lessonProblemKey(summary.title)
  const matched = key ? latestByTimestamp(decisions.filter((d) => d.problemKey === key)) : undefined
  const source = summary.severitySource === 'defaulted' ? '默认落档' : '显式判定'
  const evidence = matched
    ? `${matched.decision} @ ${matched.timestamp.slice(0, 10)}` +
      (matched.source === 'gate' ? '（闸门）' : '')
    : '无逐条合并证据（可能经 inbox 批次或手工并入）'
  return `- ${summary.title} — ${summary.severity}（${source}）· 合并证据: ${evidence}`
}

function formatRule(ruleId: string, eff?: RetirementRule): string {
  if (!eff) return `- ${ruleId} — 无有效性记录（未触发过 ≠ 无用）`
  const rate =
    eff.appliedCount > 0 ? `${Math.round((eff.successAfterCount / eff.appliedCount) * 100)}%` : '—'
  const statusNote = eff.status !== 'active' ? '（状态非 active）' : ''
  return (
    `- ${ruleId} — 应用 ${eff.appliedCount} 次 · 成功 ${eff.successAfterCount} 次（${rate}）` +
    ` · 状态 ${eff.status} · 最近评估 ${eff.lastEvaluatedAt || '未评估'}${statusNote}`
  )
}

/**
 * 渲染「退休候选」段。纯函数：所有数据由调用方传入，不读盘、不下退休判定。
 *
 * 输出刻意分成三层，因为它们的粒度不同：
 *   1. 块级（handoff）—— 整块 lessons 的一个读数，不指向单条；
 *   2. 文件级（最近 lessons 决定）—— 证明合并发生过，但可能是一批；
 *   3. 逐条（problemKey 精确匹配）—— 唯一指向单条教训的证据。
 * 把三层压成一行会让「块级 not-better」被误读成「某条教训无效」。
 */
export function buildRetirementReport(input: RetirementReportInput): string {
  const summaries = extractCrsiLessonSummaries(input.lessons)
  const lessonDecisions = input.decisions.filter((d) => d.filePath === LESSONS_FILE)
  const fileDecision = latestByTimestamp(lessonDecisions)
  const handoff = latestByTimestamp(input.handoffs)

  const lines: string[] = ['### 退休候选（只列不删）', '']
  lines.push('只列候选，不删除；「未测量」≠「无用」—— 它只说明 lesson 级没有实测记录。')
  lines.push(
    'lesson 级不可测：`crsi-lessons.md` 不是 skill，测量路径返回 null；块级证据只有 handoff。',
  )

  if (summaries.length > 0) {
    lines.push('')
    lines.push(
      handoff
        ? `块级 handoff: ${handoff.verdict} @ ${handoff.timestamp.slice(0, 10)}` +
            `（skill ${handoff.skillName}；整块读数，不指向单条教训）`
        : '块级 handoff: 无记录（整块效果未测过 —— 不等于无效果）',
    )
    lines.push(
      fileDecision
        ? `最近 lessons 文件决定: ${fileDecision.decision} @ ${fileDecision.timestamp.slice(0, 10)}` +
            `（${fileDecision.description ?? '无描述'}）`
        : '最近 lessons 文件决定: 无记录（可能从未经闸门合并）',
    )
    lines.push('')
    for (const summary of sortedLessons(summaries)) {
      lines.push(formatLesson(summary, input.decisions))
    }
  } else {
    lines.push('')
    lines.push('没有可列候选：教训文件为空或未找到。')
  }

  lines.push('')
  lines.push('受管理规则（只列不删）：')
  if (MANAGED_RULES.length === 0) {
    lines.push('- 无受管理规则')
  } else {
    for (const rule of MANAGED_RULES) {
      lines.push(
        formatRule(
          rule.id,
          input.rules.find((r) => r.ruleId === rule.id),
        ),
      )
    }
  }

  lines.push('', '### 简化读数（只读 · 未判定）')
  const withNet = input.records.filter((r) => typeof r.netLines === 'number')
  if (withNet.length === 0) {
    lines.push('暂无净变化读数 —— 不是「没有简化胜利」（旧记录未记净变化，未测得）。')
  } else {
    const improved = withNet.filter((r) => r.verdict === 'improved')
    const win = improved.filter((r) => r.netLines! < 0)
    const cost = withNet.filter((r) => r.verdict !== 'improved' && r.netLines! > 0)
    const missing = input.records.length - withNet.length
    lines.push(
      `improved 且净删行: ${win.length}（有净变化读数的 improved ${improved.length} 条；` +
        `共 ${withNet.length}/${input.records.length} 条有读数` +
        `${missing > 0 ? `，${missing} 条旧记录缺净变化读数（未测得）` : ''}）`,
    )
    lines.push(`非 improved 且净增行（复杂度成本提示）: ${cost.length}`)
    lines.push('只读：机械净变化 + 实测 verdict 并列，不改判定或删除决定。')
  }

  lines.push('', '### 近期编辑无正收益（只列不删）')
  if (input.records.length === 0) {
    lines.push('暂无测量记录 —— 不是「没有无收益编辑」。')
  } else {
    const stale = recentEditsWithoutGain(input.records)
    if (stale.length === 0) {
      lines.push(
        `最近 ${PRUNE_WINDOW} 次测量里没有「≥${PRUNE_MIN_ATTEMPTS} 次测量且 0 improved」的文件。`,
      )
    } else {
      lines.push(
        `最近 ${PRUNE_WINDOW} 次测量里，以下文件被编辑 ≥${PRUNE_MIN_ATTEMPTS} 次且没有一次 improved：`,
      )
      for (const s of stale) {
        const stone =
          s.steppingStone !== undefined
            ? ` · 可能为踏脚石，仅提示（后续 improved 共享 ${s.steppingStone === 'lineage' ? '谱系' : 'problemKey'}: ${s.laterImprovedIds?.join(', ') ?? ''}）`
            : ''
        lines.push(
          `- ${s.filePath} — ${s.attempts} 次测量，0 improved（最近 ${s.lastVerdict} @ ${s.lastTimestamp.slice(0, 10)}）${stone}`,
        )
      }
      lines.push('未测量 ≠ 无用；这里只把候选摆出来，删除仍由人决定。')
    }
  }

  return lines.join('\n')
}
