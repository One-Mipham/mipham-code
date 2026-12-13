import { describe, it, expect } from 'vitest'
import {
  buildRsiPositioning,
  RSI_MECHANISM_FILES,
  type RsiPositioningInput,
} from '../../src/core/rsi-positioning'

const ALL = [...RSI_MECHANISM_FILES]

const input = (overrides: Partial<RsiPositioningInput> = {}): RsiPositioningInput => ({
  protectedPaths: ALL,
  ...overrides,
})

describe('buildRsiPositioning：四把尺子互不换算', () => {
  it('五个改进机制文件都在保护域 ⇒ 结构 L3', () => {
    const s = buildRsiPositioning(input())
    expect(s).toContain('### 🧭 RSI 档位自评')
    expect(s).toContain('| 结构（Alibaba L1–L5） | L3 |')
    expect(s).toContain(`改进机制 ${ALL.length}/${ALL.length} 在保护域`)
    expect(s).toContain('now：PROTECTED_ROLES')
  })

  it('保护域缺一个机制文件 ⇒ 不再是 L3，并点名缺谁（这条检查必须能失败）', () => {
    const missing = 'apps/cli/src/core/crsi-modify.ts'
    const s = buildRsiPositioning(input({ protectedPaths: ALL.filter((p) => p !== missing) }))
    expect(s).toContain('L4 或未知')
    expect(s).toContain(`保护域缺 ${missing}`)
    expect(s).toContain('不是能力升级')
  })

  it('无台账 ⇒ Level 1 未建立、Level 2 未测得；不造 Level 2 读数', () => {
    const s = buildRsiPositioning(input())
    expect(s).toContain('Level 0 无证据')
    expect(s).toContain('Level 1 未建立')
    expect(s).toContain('Level 2 未测得')
    expect(s).toContain('handoff 无记录')
    expect(s).toContain('改进台账 无记录')
  })

  it('handoff 有 better ⇒ Level 2 有正读数，并带台账出处', () => {
    const s = buildRsiPositioning(
      input({
        handoffs: {
          count: 2,
          verdicts: { better: 1, inconclusive: 1 },
          latestTimestamp: '2026-12-13T01:02:03.000Z',
        },
      }),
    )
    expect(s).toContain('Level 2 有正读数')
    expect(s).toContain('handoff 2 条（better 1）')
    expect(s).toContain('ledger:handoffs.jsonl@2026-12-13T01:02:03.000Z')
  })

  it('handoff 只有 inconclusive ⇒ 仪器在、无正读数（不把未测得写成失败）', () => {
    const s = buildRsiPositioning(
      input({
        handoffs: {
          count: 1,
          verdicts: { inconclusive: 1 },
          latestTimestamp: '2026-12-13T01:02:03.000Z',
        },
      }),
    )
    expect(s).toContain('Level 2 仪器在，无正读数')
    expect(s).toContain('handoff 1 条（better 0）')
    expect(s).not.toContain('Level 2 有正读数')
  })

  it('改进台账有 improved ⇒ Level 0 有证据，并带台账出处', () => {
    const s = buildRsiPositioning(
      input({
        improvements: {
          count: 3,
          verdicts: { improved: 2, regressed: 1 },
          latestTimestamp: '2026-12-13T02:03:04.000Z',
        },
      }),
    )
    expect(s).toContain('Level 0 有证据')
    expect(s).toContain('改进台账 3 条（improved 2）')
    expect(s).toContain('ledger:improvements.jsonl@2026-12-13T02:03:04.000Z')
  })

  it('Duan 列 L3、AL 列未测量；所有档位都不宣称 L4/L5 或 AL 读数', () => {
    const s = buildRsiPositioning(
      input({
        improvements: {
          count: 1,
          verdicts: { improved: 1 },
          latestTimestamp: '2026-12-13T02:03:04.000Z',
        },
        handoffs: {
          count: 1,
          verdicts: { better: 1 },
          latestTimestamp: '2026-12-13T01:02:03.000Z',
        },
      }),
    )
    expect(s).toContain('| 自主性（Duan B0–L5） | L3 |')
    expect(s).toContain('L4 部署反馈、L5 元改进未接')
    expect(s).toContain('| 人机分工（Anthropic AL0–5） | 未测量 |')
    expect(s).toContain('自评不是认证')
  })
})
