/**
 * 受管理规则的**行为激活闸**（RRSI activation gate 的自家版本）。
 *
 * 问题不是「规则有没有被声明」，而是「它会不会真的被选中」：一条 `match` 永假的规则
 * 在源码、清单、批准台账里都与一条有效规则同形，只有拿真实参数跑一遍才分得开。
 *
 * 这里给每条受管理规则一份**应当命中**的样本，由完整性测试执行 `match`：
 * 没有样本（新增规则忘了配）、样本不命中（规则事实上休眠）、样本指向不存在的规则
 * （改名后的孤儿）都算红灯。样本是测试夹具，不进生产路径，也不改变任何判定。
 */
import type { ToolRule } from './rule-engine'
import { MANAGED_RULES } from './crsi-managed-rules'

export interface ActivationSample {
  ruleId: string
  /** 应当让该规则 `match` 返回 `true` 的工具参数。 */
  params: Record<string, unknown>
}

/**
 * 每条受管理规则的激活样本。**新增规则必须同时配一条** —— 完整性测试会红。
 * 样本要落在规则**真的**该拦的场景里，不是随便一个能过匹配的字符串。
 */
export const ACTIVATION_SAMPLES: ActivationSample[] = [
  {
    ruleId: 'managed-tool-params-dangerous-commands',
    params: { command: 'rm -rf /tmp/crsi-activation-sample' },
  },
]

export interface ActivationReport {
  /** 有样本且命中：规则在至少一个真实输入上会被选中。 */
  firing: string[]
  /** 有样本但 `match` 返回 false：规则事实上永远选不中。 */
  dormant: string[]
  /** 没有激活样本的规则（新增规则忘了配样本）。 */
  missing: string[]
  /** 样本指向不存在的规则（改名后留下的孤儿）。 */
  unknown: string[]
}

/**
 * 执行一次激活检查。纯函数：规则与样本都可注入，测试不必依赖真实 MANAGED_RULES。
 * 同一规则配多条样本时，任一条命中即算 `firing`。
 */
export function inspectActivation(
  rules: ToolRule[] = MANAGED_RULES,
  samples: ActivationSample[] = ACTIVATION_SAMPLES,
): ActivationReport {
  const ruleIds = new Set(rules.map((r) => r.id))
  const report: ActivationReport = { firing: [], dormant: [], missing: [], unknown: [] }
  for (const sample of samples) {
    if (!ruleIds.has(sample.ruleId)) report.unknown.push(sample.ruleId)
  }
  for (const rule of rules) {
    const own = samples.filter((s) => s.ruleId === rule.id)
    if (own.length === 0) {
      report.missing.push(rule.id)
      continue
    }
    if (own.some((s) => rule.match(s.params))) report.firing.push(rule.id)
    else report.dormant.push(rule.id)
  }
  return report
}
