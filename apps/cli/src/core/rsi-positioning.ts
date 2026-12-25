/**
 * RSI 档位自评 —— 四把尺子，互不换算。
 *
 * - 结构（Alibaba L1–L5）：改进机制 Imp 是否在保护域。这里**机械判定**：
 *   只要 `PROTECTED_PATHS` 少一个机制文件，结构档位就不再是 L3。
 * - 自主性（Duan B0–L5）：执行/策略/经验已接；L4 部署反馈、L5 元改进未接。
 * - 效果（Weco 0–3）：人类基线 = manual 直写修改的实测记录（control reading）；
 *   缺席 ⇒ Level 1 不宣称，有基线读数也只展示、不自动宣称 Level 1；Level 2 只读 handoff 台账。
 * - 人机分工（Anthropic AL0–5）：不测、不宣称，避免把类比当读数。
 *
 * 自评不是认证。每个数字带 `now(...)` 或 `ledger:<文件>@<时间>` 出处。
 */

/** 改进机制的关键文件；少一个就不算 L3。 */
export const RSI_MECHANISM_FILES = [
  'apps/cli/src/core/crsi-modify.ts',
  'apps/cli/src/core/crsi-producer.ts',
  'apps/cli/src/core/crsi-screener.ts',
  'apps/cli/src/core/crsi-sandbox.ts',
  'apps/cli/src/core/eval-harness.ts',
] as const

export interface RsiLedgerSummary {
  count: number
  verdicts: Record<string, number>
  latestTimestamp: string
}

/**
 * 机制在位性（静态）：模块/保护域/输入是否在场。**不是**调用次数或激活证据 ——
 * 静态 import 在编译通过时恒真，所以表格里如实标为「模块在位（静态存在；非调用计数）」，
 * 激活读数看 L5 的 activation（firing / dormant / missing）。
 */
export interface RecursionWiring {
  execution: boolean
  strategy: boolean
  experience: boolean
  retention: boolean
  mechanismRevision: boolean
}

/** B0–L5 递归证据表的机械输入（survey §3.6.5/§3.7 / RSI-Exam S1-9）。 */
export interface RecursionEvidenceInput {
  wiring?: RecursionWiring
  /** 试用期台账汇总（verdicts 含 improved/regressed/inconclusive 等）。 */
  probation?: RsiLedgerSummary
  /** 方向台账（EvalOpt 延续）。 */
  directions?: { count: number; latestTimestamp?: string }
  /** 收件箱信号计数（L3 经验选择：仅复现过滤）。 */
  inbox?: { signals: number; ready: number; belowThreshold: number }
  /** 受管理规则激活（L5 结构锚点）。 */
  activation?: {
    firing: number
    dormant: number
    missing: number
    unknown?: number
    total: number
  }
  /** 改进/决定台账里出现过的 origin（策略机制族的调用锚点）。 */
  originsSeen?: readonly string[]
}

export interface RsiHumanBaselineSummary {
  count: number
  verdicts: Record<string, number>
  latestTimestamp: string
  latestSkill?: string
  latestVerdict?: string
  latestDeltaMean?: number
}

export interface RsiPositioningInput {
  /** 保护域全集（`PROTECTED_PATHS`）。 */
  protectedPaths: readonly string[]
  improvements?: RsiLedgerSummary
  handoffs?: RsiLedgerSummary
  /** 人类基线：`origin === 'manual'` 的实测记录（人工直写一版的对照读数）。 */
  humanBaseline?: RsiHumanBaselineSummary
  /** B0–L5 结构 vs 有效递归证据表输入；缺席时仅按保护域/已有台账推导。 */
  recursion?: RecursionEvidenceInput
}

function ledgerSuffix(file: string, timestamp?: string): string {
  return timestamp ? `；ledger:${file}@${timestamp}` : `；ledger:${file}`
}

function formatVerdicts(verdicts: Record<string, number>): string {
  const keys = Object.keys(verdicts).sort()
  return keys.length > 0 ? keys.map((k) => `${k} ${verdicts[k]}`).join(' / ') : '无判定'
}

function describeHumanBaseline(hb?: RsiHumanBaselineSummary): string {
  if (!hb || hb.count === 0) return '无人类基线'
  const latestParts: string[] = []
  if (hb.latestSkill) latestParts.push(hb.latestSkill)
  if (hb.latestVerdict) latestParts.push(hb.latestVerdict)
  if (hb.latestDeltaMean !== undefined) {
    const sign = hb.latestDeltaMean >= 0 ? '+' : ''
    latestParts.push(`Δ${sign}${hb.latestDeltaMean.toFixed(1)}`)
  }
  const latest = latestParts.length > 0 ? `；最新 ${latestParts.join(' ')}` : ''
  return `人类基线 ${hb.count} 条（manual 直写 · ${formatVerdicts(hb.verdicts)}${latest}）${ledgerSuffix('improvements.jsonl', hb.latestTimestamp)}`
}

const AI_MECHANISM_ORIGINS = ['lessons', 'rule', 'prose', 'crossover', 'pending'] as const

/**
 * B0–L5 递归证据表（survey §3.6.5/§3.7 / RSI-Exam S1-9）—— 两列分开：
 *
 *   - **结构（structural）**：机制在位且有调用锚点（模块接线 + 保护域 + 台账证据
 *     / 激活样本），不声称效果；
 *   - **有效（effective）**：在匹配预算与独立评估下读到后继增益（`effective`），
 *     有读数但无正读数（`inconclusive`），或无任何读数（`unmeasured`）。
 *
 * 机械、只读，不参与任何 verdict / 闸门；证据缺席 → `unmeasured`，不补 0。
 */
export function buildRecursionEvidenceTable(input: RsiPositioningInput): string[] {
  const rec = input.recursion ?? {}
  const im = input.improvements
  const hf = input.handoffs
  const pr = rec.probation
  const dir = rec.directions
  const inbox = rec.inbox
  const act = rec.activation
  const protectedSet = new Set(input.protectedPaths)

  const wiring: RecursionWiring = rec.wiring ?? {
    execution:
      protectedSet.has('apps/cli/src/core/crsi-sandbox.ts') &&
      protectedSet.has('apps/cli/src/core/crsi-modify.ts'),
    strategy: protectedSet.has('apps/cli/src/core/crsi-producer.ts'),
    experience: inbox !== undefined,
    retention: pr !== undefined || hf !== undefined || inbox !== undefined,
    mechanismRevision: act !== undefined,
  }

  const improved = im?.verdicts.improved ?? 0
  const hfCount = hf?.count ?? 0
  const hfBetter = hf?.verdicts.better ?? 0
  const prCount = pr?.count ?? 0
  const prImproved = pr?.verdicts.improved ?? 0

  const handoffText = hf
    ? `handoff ${hf.count} 条（better ${hfBetter}）${ledgerSuffix('handoffs.jsonl', hf.latestTimestamp)}`
    : 'handoff 无记录'
  const probationText = pr
    ? `试用期 ${pr.count} 条（improved ${prImproved}）${ledgerSuffix('probation.jsonl', pr.latestTimestamp)}`
    : '试用期 无记录'

  const structuralState = (wired: boolean, anchor: boolean): string =>
    !wired ? 'absent' : anchor ? 'structural' : 'partial'
  const presentText = (wired: boolean): string =>
    wired ? '模块在位（静态存在；非调用计数）' : '模块缺失'

  const handoffOrProbationEffective = (): string => {
    if (hfBetter > 0 || prImproved > 0) return 'effective'
    if (hfCount > 0 || prCount > 0) return 'inconclusive'
    return 'unmeasured'
  }

  const origins = rec.originsSeen ?? []
  const aiOrigins = origins.filter((o) => (AI_MECHANISM_ORIGINS as readonly string[]).includes(o))
  const dirText = dir
    ? `方向台账 ${dir.count} 条${ledgerSuffix('directions.jsonl', dir.latestTimestamp)}`
    : '方向台账 无记录'

  // ── B0 基线 ──
  const persistentCounts = (im?.count ?? 0) + (dir?.count ?? 0) + (inbox?.signals ?? 0)
  const b0Basis =
    persistentCounts > 0
      ? `对照基线：无跨任务持久学习；CRSI 已有持久台账（改进 ${im?.count ?? 0} / 方向 ${dir?.count ?? 0} / 收件箱 ${inbox?.signals ?? 0}）`
      : '对照基线：无跨任务持久学习（CRSI 台账尚无记录）'

  // ── L1 执行（sandbox / modify） ──
  const l1Anchor = (im?.count ?? 0) > 0
  const l1Structural = structuralState(wiring.execution, l1Anchor)
  const l1Effective = !im ? 'unmeasured' : improved > 0 ? 'effective' : 'inconclusive'
  const l1Basis =
    `sandbox/modify ${presentText(wiring.execution)}；` +
    (im
      ? `改进台账 ${im.count} 条（improved ${improved}）${ledgerSuffix('improvements.jsonl', im.latestTimestamp)}`
      : '改进台账 无记录')

  // ── L2 策略（producer / explore / crossover） ──
  const l2Anchor = aiOrigins.length > 0 || (dir?.count ?? 0) > 0
  const l2Structural = structuralState(wiring.strategy, l2Anchor)
  const l2Effective = handoffOrProbationEffective()
  const l2Basis =
    `producer/explore/crossover ${presentText(wiring.strategy)}；` +
    `已见机制族 origin: ${aiOrigins.length > 0 ? aiOrigins.join('、') : '无'}；` +
    `${dirText}；${handoffText}；${probationText}`

  // ── L3 经验选择（仅收件箱复现过滤 —— 有意只给 partial，不冒充完整 L3） ──
  const l3Structural = wiring.experience ? 'partial' : 'absent'
  const l3Effective = 'unmeasured'
  const l3Basis =
    (inbox
      ? `仅收件箱复现过滤（信号 ${inbox.signals} 条：ready ${inbox.ready} / 低于门槛 ${inbox.belowThreshold}）；`
      : '仅收件箱复现过滤（未读收件箱）；') + '无课程/学习数据源选择；无对照读数'

  // ── L4 部署保留（probation / retirement / 台账） ──
  const l4Anchor = prCount > 0 || hfCount > 0 || (inbox?.signals ?? 0) > 0
  const l4Structural = structuralState(wiring.retention, l4Anchor)
  const l4Effective =
    !pr || prCount === 0 ? 'unmeasured' : prImproved > 0 ? 'effective' : 'inconclusive'
  const l4Basis = `试用期/退休/台账 ${presentText(wiring.retention)}；${probationText}；${handoffText}；退休/pruner 只列不删`

  // ── L5 机制修订（经验层可改 + 激活验证；改进器/评估器代码在保护域只读） ──
  const actStrong =
    act !== undefined && act.total > 0 && act.firing === act.total && act.missing === 0
  const l5Structural = !wiring.mechanismRevision ? 'absent' : actStrong ? 'structural' : 'partial'
  const l5Effective = handoffOrProbationEffective()
  const l5Basis =
    `受管理规则激活 ${
      act
        ? `${act.firing}/${act.total}（dormant ${act.dormant} · missing ${act.missing}${act.unknown ? ` · unknown ${act.unknown}` : ''}）`
        : '未测'
    }；可改经验层（教训/skill/规则），评估器与改进器代码在保护域只读（now：PROTECTED_ROLES）；` +
    `${handoffText}；${probationText}`

  return [
    '#### 🪜 B0–L5 递归证据表（结构 vs 有效，只读）',
    '',
    '| 层级 | 结构（structural） | 有效（effective） | 依据 |',
    '| --- | --- | --- | --- |',
    `| B0 任务内精修（基线） | —（基线） | 不适用 | ${b0Basis} |`,
    `| L1 执行（sandbox / modify） | ${l1Structural} | ${l1Effective} | ${l1Basis} |`,
    `| L2 策略（producer / explore / crossover） | ${l2Structural} | ${l2Effective} | ${l2Basis} |`,
    `| L3 经验选择（收件箱过滤） | ${l3Structural} | ${l3Effective} | ${l3Basis} |`,
    `| L4 部署保留（probation / retirement） | ${l4Structural} | ${l4Effective} | ${l4Basis} |`,
    `| L5 机制修订（经验层 / 激活） | ${l5Structural} | ${l5Effective} | ${l5Basis} |`,
    '',
    '> 结构 = 机制在位且有调用锚点；有效 = 在匹配预算 / 独立评估下读到后继增益读数（handoff / 试用期），否则未测得或 inconclusive。',
    '> 层级是责任分类、不是能力或质量排序：更高层级 ≠ 更好的改进过程；结构递归 ≠ 有效递归（survey）。',
    '> 结构列的「模块在位」是静态存在性（保护域 / 模块在场 / 输入可得），不是调用次数或激活证据；激活读数看 L5 的 activation（firing / dormant / missing）。',
  ]
}

export function buildRsiPositioning(input: RsiPositioningInput): string {
  const missing = RSI_MECHANISM_FILES.filter((f) => !input.protectedPaths.includes(f))
  const structureLevel = missing.length === 0 ? 'L3' : 'L4 或未知'
  const structureBasis =
    missing.length === 0
      ? `改进机制 ${RSI_MECHANISM_FILES.length}/${RSI_MECHANISM_FILES.length} 在保护域（now：PROTECTED_ROLES）`
      : `保护域缺 ${missing.join('、')}（now：PROTECTED_ROLES）`

  const im = input.improvements
  const improved = im?.verdicts.improved ?? 0
  const level0 = im ? 'Level 0 有证据' : 'Level 0 无证据'
  const improvementBasis = im
    ? `改进台账 ${im.count} 条（improved ${improved}）${ledgerSuffix('improvements.jsonl', im.latestTimestamp)}`
    : '改进台账 无记录'

  const hf = input.handoffs
  const better = hf?.verdicts.better ?? 0
  const level2 = !hf
    ? 'Level 2 未测得'
    : better > 0
      ? 'Level 2 有正读数'
      : 'Level 2 仪器在，无正读数'
  const handoffBasis = hf
    ? `handoff ${hf.count} 条（better ${better}）${ledgerSuffix('handoffs.jsonl', hf.latestTimestamp)}`
    : 'handoff 无记录'

  const humanBaselineBasis = describeHumanBaseline(input.humanBaseline)
  const lines = [
    '### 🧭 RSI 档位自评（四把尺子，互不换算）',
    '',
    '| 尺子 | 自评 | 依据 |',
    '|------|------|------|',
    `| 结构（Alibaba L1–L5） | ${structureLevel} | ${structureBasis} |`,
    '| 自主性（Duan B0–L5） | L3 | 执行/策略/经验已接；L4 部署反馈、L5 元改进未接（声明式） |',
    `| 效果（Weco 0–3） | ${level0}；Level 1 未建立；${level2} | ${improvementBasis}；${humanBaselineBasis}；${handoffBasis} |`,
    '| 人机分工（Anthropic AL0–5） | 未测量 | 不做自评，避免把类比当读数 |',
  ]

  if (missing.length > 0) {
    lines.push(
      '',
      `> ⚠️ 结构档位不再是 L3：保护域缺 ${missing.join('、')}。这是保护域漂移，不是能力升级。`,
    )
  }

  lines.push(
    '',
    ...buildRecursionEvidenceTable(input),
    '',
    '> 上表为机械证据视图；Duan L3 行是声明式档位，两者并列、互不换算。',
    '> 自评不是认证；四把尺子互不换算。结构 L3 = 改进机制仍在保护域，不代表效果已到 Level 1/2。',
  )

  return lines.join('\n')
}
