/**
 * 受管理规则的**行为激活闸**（RRSI activation gate 的自家版本）。
 *
 * 静态检查只能证明规则被声明；声明了但 `match` 永假 ⇒ 「promoted but nothing ever
 * selects it」。这里拿一份真实工具参数跑 `match`：样本必须命中，没样本的规则即红灯。
 * 样本是测试夹具，不进生产路径。
 */
import { describe, it, expect } from 'vitest'
import { MANAGED_RULES } from '../../src/core/crsi-managed-rules'
import { ACTIVATION_SAMPLES, inspectActivation } from '../../src/core/crsi-activation'

const DANGEROUS = 'managed-tool-params-dangerous-commands'

describe('受管理规则的激活行为闸', () => {
  it('每条受管理规则至少有一个真实样本能命中（promoted ⇒ 真的会被选中）', () => {
    const report = inspectActivation()
    expect(report.missing, '新增规则没有配激活样本').toEqual([])
    expect(report.dormant, '样本命中不了 —— 这条规则事实上永远选不中').toEqual([])
    expect(report.firing.sort()).toEqual(MANAGED_RULES.map((r) => r.id).sort())
  })

  it('没有孤儿样本（规则改名后样本必须跟着走）', () => {
    expect(inspectActivation().unknown).toEqual([])
  })

  it('负控：普通命令不命中 —— match 不是恒真', () => {
    const rule = MANAGED_RULES.find((r) => r.id === DANGEROUS)!
    expect(rule.match({ command: 'ls -la' })).toBe(false)
  })

  it('负控：显式关沙箱时不命中（规则尊重逃生口）', () => {
    const rule = MANAGED_RULES.find((r) => r.id === DANGEROUS)!
    expect(rule.match({ command: 'rm -rf /tmp/x', dangerouslyDisableSandbox: true })).toBe(false)
  })

  it('样本本身不是恒真夹具：换成普通命令，dormant 立即出现', () => {
    const poisoned = ACTIVATION_SAMPLES.map((s) =>
      s.ruleId === DANGEROUS ? { ...s, params: { command: 'ls -la' } } : s,
    )
    expect(inspectActivation(MANAGED_RULES, poisoned).dormant).toContain(DANGEROUS)
  })
})
