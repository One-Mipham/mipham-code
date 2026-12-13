/**
 * RSI 档位自评 —— 四把尺子，互不换算。
 *
 * - 结构（Alibaba L1–L5）：改进机制 Imp 是否在保护域。这里**机械判定**：
 *   只要 `PROTECTED_PATHS` 少一个机制文件，结构档位就不再是 L3。
 * - 自主性（Duan B0–L5）：执行/策略/经验已接；L4 部署反馈、L5 元改进未接。
 * - 效果（Weco 0–3）：无人类基线 ⇒ Level 1 永远不宣称；Level 2 只读 handoff 台账。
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

export interface RsiPositioningInput {
  /** 保护域全集（`PROTECTED_PATHS`）。 */
  protectedPaths: readonly string[]
  improvements?: RsiLedgerSummary
  handoffs?: RsiLedgerSummary
}

function ledgerSuffix(file: string, timestamp?: string): string {
  return timestamp ? `；ledger:${file}@${timestamp}` : `；ledger:${file}`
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

  const lines = [
    '### 🧭 RSI 档位自评（四把尺子，互不换算）',
    '',
    '| 尺子 | 自评 | 依据 |',
    '|------|------|------|',
    `| 结构（Alibaba L1–L5） | ${structureLevel} | ${structureBasis} |`,
    '| 自主性（Duan B0–L5） | L3 | 执行/策略/经验已接；L4 部署反馈、L5 元改进未接（声明式） |',
    `| 效果（Weco 0–3） | ${level0}；Level 1 未建立；${level2} | ${improvementBasis}；无人类基线；${handoffBasis} |`,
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
    '> 自评不是认证；四把尺子互不换算。结构 L3 = 改进机制仍在保护域，不代表效果已到 Level 1/2。',
  )

  return lines.join('\n')
}
