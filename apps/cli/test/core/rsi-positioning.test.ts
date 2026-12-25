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

  it('humanBaseline 缺席 ⇒ 无人类基线（不伪造对照读数）', () => {
    const s = buildRsiPositioning(input())
    expect(s).toContain('无人类基线')
    expect(s).not.toContain('人类基线 1 条')
  })

  it('humanBaseline 有 manual 读数 ⇒ 展示基线计数/verdict/最新 Δ/台账出处；不自动宣称 Level 1', () => {
    const s = buildRsiPositioning(
      input({
        humanBaseline: {
          count: 2,
          verdicts: { inconclusive: 2 },
          latestTimestamp: '2026-12-20T10:45:16.457Z',
          latestSkill: 'tdd',
          latestVerdict: 'inconclusive',
          latestDeltaMean: 4,
        },
      }),
    )
    expect(s).toContain(
      '人类基线 2 条（manual 直写 · inconclusive 2；最新 tdd inconclusive Δ+4.0）',
    )
    expect(s).toContain('ledger:improvements.jsonl@2026-12-20T10:45:16.457Z')
    expect(s).toContain('Level 1 未建立')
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

import { buildRecursionEvidenceTable } from '../../src/core/rsi-positioning'

describe('B0–L5 递归证据表（结构 vs 有效）', () => {
  const wiringAll = {
    execution: true,
    strategy: true,
    experience: true,
    retention: true,
    mechanismRevision: true,
  }

  it('全证据：L1/L2/L4/L5 结构成立，有效列只认 handoff/试用期读数', () => {
    const s = buildRsiPositioning(
      input({
        improvements: {
          count: 3,
          verdicts: { improved: 2, regressed: 1 },
          latestTimestamp: '2026-12-18T00:00:00.000Z',
        },
        handoffs: {
          count: 2,
          verdicts: { better: 1, inconclusive: 1 },
          latestTimestamp: '2026-12-18T01:00:00.000Z',
        },
        recursion: {
          wiring: wiringAll,
          probation: {
            count: 1,
            verdicts: { improved: 1 },
            latestTimestamp: '2026-12-18T02:00:00.000Z',
          },
          directions: { count: 2, latestTimestamp: '2026-12-18T03:00:00.000Z' },
          inbox: { signals: 5, ready: 2, belowThreshold: 3 },
          activation: { firing: 4, dormant: 0, missing: 0, unknown: 0, total: 4 },
          originsSeen: ['prose', 'rule', 'manual'],
        },
      }),
    )
    expect(s).toContain('#### 🪜 B0–L5 递归证据表（结构 vs 有效，只读）')
    expect(s).toContain(
      '| L1 执行（sandbox / modify） | structural | effective | sandbox/modify 模块在位（静态存在；非调用计数）；改进台账 3 条（improved 2）',
    )
    expect(s).toContain('| L2 策略（producer / explore / crossover） | structural | effective |')
    expect(s).toContain('已见机制族 origin: prose、rule；方向台账 2 条')
    expect(s).toContain(
      '| L3 经验选择（收件箱过滤） | partial | unmeasured | 仅收件箱复现过滤（信号 5 条：ready 2 / 低于门槛 3）',
    )
    expect(s).toContain('| L4 部署保留（probation / retirement） | structural | effective |')
    expect(s).toContain('试用期 1 条（improved 1）')
    expect(s).toContain('| L5 机制修订（经验层 / 激活） | structural | effective |')
    expect(s).toContain('受管理规则激活 4/4（dormant 0 · missing 0）')
    expect(s).toContain('更高层级 ≠ 更好的改进过程；结构递归 ≠ 有效递归')
    expect(s).toContain('匹配预算 / 独立评估下读到后继增益读数')
    expect(s).toContain('Duan L3 行是声明式档位，两者并列、互不换算')
  })

  it('无接线无台账 ⇒ 结构 absent / 有效 unmeasured，不把缺席写成失败或正读数', () => {
    const s = buildRsiPositioning(
      input({
        recursion: {
          wiring: {
            execution: false,
            strategy: false,
            experience: false,
            retention: false,
            mechanismRevision: false,
          },
        },
      }),
    )
    expect(s).toContain('| L1 执行（sandbox / modify） | absent | unmeasured |')
    expect(s).toContain('| L2 策略（producer / explore / crossover） | absent | unmeasured |')
    expect(s).toContain('| L3 经验选择（收件箱过滤） | absent | unmeasured |')
    expect(s).toContain('| L4 部署保留（probation / retirement） | absent | unmeasured |')
    expect(s).toContain('| L5 机制修订（经验层 / 激活） | absent | unmeasured |')
    expect(s).toContain('| B0 任务内精修（基线） | —（基线） | 不适用 |')
  })

  it('接线在位但无调用锚点 ⇒ partial；有读数无正读数 ⇒ inconclusive', () => {
    const s = buildRsiPositioning(
      input({
        handoffs: {
          count: 1,
          verdicts: { inconclusive: 1 },
          latestTimestamp: '2026-12-18T01:00:00.000Z',
        },
        recursion: { wiring: wiringAll },
      }),
    )
    expect(s).toContain('| L1 执行（sandbox / modify） | partial | unmeasured |')
    expect(s).toContain('| L2 策略（producer / explore / crossover） | partial | inconclusive |')
    expect(s).toContain('| L4 部署保留（probation / retirement） | structural | unmeasured |')
    expect(s).toContain('| L5 机制修订（经验层 / 激活） | partial | inconclusive |')
  })

  it('L5 有效列在 handoff 无正读数时回退试用期 improved；激活有缺口 ⇒ partial', () => {
    const s = buildRsiPositioning(
      input({
        recursion: {
          wiring: wiringAll,
          probation: {
            count: 2,
            verdicts: { improved: 1, regressed: 1 },
            latestTimestamp: '2026-12-18T02:00:00.000Z',
          },
          activation: { firing: 3, dormant: 1, missing: 1, unknown: 2, total: 5 },
          originsSeen: ['rule'],
        },
      }),
    )
    expect(s).toContain(
      '| L5 机制修订（经验层 / 激活） | partial | effective | 受管理规则激活 3/5（dormant 1 · missing 1 · unknown 2）',
    )
    expect(s).toContain('| L4 部署保留（probation / retirement） | structural | effective |')
    expect(s).toContain('| L2 策略（producer / explore / crossover） | structural | effective |')
  })

  it('buildRecursionEvidenceTable 可单独调用（纯函数）', () => {
    const lines = buildRecursionEvidenceTable(input())
    expect(lines[0]).toBe('#### 🪜 B0–L5 递归证据表（结构 vs 有效，只读）')
    expect(lines).toHaveLength(14)
  })

  it('结构列明确标为静态在位（不是调用或激活证据），并指向 activation 一栏', () => {
    const s = buildRsiPositioning(input({ recursion: { wiring: wiringAll } }))
    expect(s).toContain('sandbox/modify 模块在位（静态存在；非调用计数）')
    expect(s).toContain('producer/explore/crossover 模块在位（静态存在；非调用计数）')
    expect(s).toContain('试用期/退休/台账 模块在位（静态存在；非调用计数）')
    expect(s).toContain('不是调用次数或激活证据')
    expect(s).toContain('activation（firing / dormant / missing）')
  })
})
