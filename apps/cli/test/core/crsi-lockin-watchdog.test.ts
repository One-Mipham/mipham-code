import { describe, it, expect } from 'vitest'
import {
  computeLockInWatchdog,
  prplEbSequence,
  renderLockInWatchdogReport,
} from '../../src/core/crsi-lockin-watchdog'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { TaskEvidence } from '../../src/core/task-performance'

const ev = (id: string, base: [number, number], post: [number, number]): TaskEvidence => ({
  id,
  basePass: base[0],
  baseSeen: base[1],
  postPass: post[0],
  postSeen: post[1],
})

const rec = (over: Partial<ImprovementRecord> & { id: string }): ImprovementRecord =>
  ({
    timestamp: '2026-12-27T00:00:00Z',
    skillName: 'safe-coding',
    changeSet: ['apps/cli/skills/standard/safe-coding.SKILL.md'],
    causal: true,
    baselineScores: [80],
    postScores: [85],
    deltaMean: 5,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive',
    ...over,
  }) as ImprovementRecord

describe('prplEbSequence（PrPl-EB 任意时刻有效置信序列）', () => {
  it('空序列返回空数组；每步下界 ≤ 上界且落在 [−1,1]', () => {
    expect(prplEbSequence([])).toEqual([])
    const steps = prplEbSequence([0.1, -0.2, 0.3, 0.05])
    expect(steps).toHaveLength(4)
    for (const s of steps) {
      expect(s.lower).toBeLessThanOrEqual(s.upper)
      expect(s.lower).toBeGreaterThanOrEqual(-1)
      expect(s.upper).toBeLessThanOrEqual(1)
    }
    // 第一步极端宽（初始零残差 + 很宽的序列界），必然含 0
    expect(steps[0]!.lower).toBeLessThan(0)
    expect(steps[0]!.upper).toBeGreaterThan(0)
  })

  it('持续强正残差 ⇒ 最终下界 > 0；持续强负残差 ⇒ 最终上界 < 0', () => {
    const pos = prplEbSequence(Array.from({ length: 200 }, () => 0.5))
    expect(pos[pos.length - 1]!.lower).toBeGreaterThan(0)
    const neg = prplEbSequence(Array.from({ length: 200 }, () => -0.5))
    expect(neg[neg.length - 1]!.upper).toBeLessThan(0)
  })

  it('δ / J_max 越小序列越宽（族错误预算收紧 ⇒ 更保守）', () => {
    const xs = Array.from({ length: 40 }, () => 0.4)
    const wide = prplEbSequence(xs, { delta: 0.01, jMax: 200 })
    const narrow = prplEbSequence(xs, { delta: 0.05, jMax: 10 })
    const w = wide[wide.length - 1]!
    const n = narrow[narrow.length - 1]!
    expect(w.upper - w.lower).toBeGreaterThan(n.upper - n.lower)
  })
})

describe('computeLockInWatchdog（Skill Lock-In 只读看门狗）', () => {
  it('正向残差序列 ⇒ certified-helpful；负向 ⇒ certified-negative', () => {
    const good = computeLockInWatchdog([
      rec({
        id: 'good',
        skillName: 'good-skill',
        taskEvidence: Array.from({ length: 200 }, (_, i) => ev(`t${i}`, [0, 1], [1, 1])),
      }),
      rec({
        id: 'bad',
        skillName: 'bad-skill',
        taskEvidence: Array.from({ length: 200 }, (_, i) => ev(`t${i}`, [1, 1], [0, 1])),
      }),
    ])
    const goodRow = good.rows.find((r) => r.skillName === 'good-skill')!
    const badRow = good.rows.find((r) => r.skillName === 'bad-skill')!
    expect(goodRow.status).toBe('certified-helpful')
    expect(goodRow.anytimeLower!).toBeGreaterThan(0)
    expect(badRow.status).toBe('certified-negative')
    expect(badRow.anytimeUpper!).toBeLessThan(0)
    expect(good.counts.certifiedHelpful).toBe(1)
    expect(good.counts.certifiedNegative).toBe(1)
  })

  it('固定-look 区间排除 0 而任意时刻序列仍含 0 ⇒ 标 ⚠️ 重复检查失效风险', () => {
    // 30 个围绕 +0.2 的小幅波动：固定样本 t 检验显著，但序列界还很宽。
    const residuals = Array.from({ length: 30 }, (_, i) => (i % 2 === 0 ? 0.19 : 0.21))
    const evidence = residuals.map((d, i) => ev(`t${i}`, [0, 1], [d > 0 ? 1 : 0, 1]))
    // 用更精确的残差：直接构造 base=0.5 → post=0.5+d 的 10 次重复
    const precise = residuals.map((d, i) => ({
      id: `p${i}`,
      basePass: 5,
      baseSeen: 10,
      postPass: Math.round((0.5 + d) * 10),
      postSeen: 10,
    }))
    expect(evidence.length).toBe(30)
    const report = computeLockInWatchdog([rec({ id: 'r', taskEvidence: precise })])
    const row = report.rows[0]!
    expect(row.naiveExcludesZero).toBe(true)
    expect(row.anytimeLower!).toBeLessThan(0)
    expect(row.anytimeUpper!).toBeGreaterThan(0)
    expect(row.repeatedInspectionRisk).toBe(true)
    expect(row.status).toBe('unresolved')
    expect(report.counts.repeatedInspectionRisk).toBe(1)
  })

  it('准入条 b 改变认证：负容差可把轻微正值判为认证帮助', () => {
    const precise = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      basePass: 5,
      baseSeen: 10,
      postPass: i % 2 === 0 ? 6 : 7,
      postSeen: 10,
    }))
    const strict = computeLockInWatchdog([rec({ id: 'r', taskEvidence: precise })])
    expect(strict.rows[0]!.status).toBe('unresolved')
    const relaxed = computeLockInWatchdog([rec({ id: 'r', taskEvidence: precise })], {
      admissionBar: -0.9,
    })
    expect(relaxed.rows[0]!.status).toBe('certified-helpful')
  })

  it('按 skill 分组、按时间序累积、坏数据记排除、无题记未测得', () => {
    const report = computeLockInWatchdog([
      rec({
        id: 'later',
        skillName: 's1',
        timestamp: '2026-12-27T02:00:00Z',
        taskEvidence: [ev('t1', [0, 1], [1, 1]), ev('t2', [0, 1], [1, 1])],
      }),
      rec({
        id: 'earlier',
        skillName: 's1',
        timestamp: '2026-12-27T01:00:00Z',
        taskEvidence: [
          ev('t1', [0, 1], [0, 1]),
          ev('t2', [1, 1], [1, 1]),
          ev('bad', [1, 0], [1, 1]),
        ],
      }),
      rec({ id: 'unmeasured', skillName: 'empty', taskEvidence: [ev('x', [0, 0], [0, 0])] }),
    ])
    const s1 = report.rows.find((r) => r.skillName === 's1')!
    expect(s1.records).toBe(2)
    expect(s1.observations).toBe(4)
    expect(s1.excludedTasks).toBe(1)
    expect(s1.meanResidual).toBeCloseTo(0.5)
    expect(report.rows.find((r) => r.skillName === 'empty')!.status).toBe('unmeasured')
    expect(report.counts.unmeasured).toBe(1)
  })
})

describe('renderLockInWatchdogReport', () => {
  it('空输入明说未测得', () => {
    expect(renderLockInWatchdogReport([])).toContain('暂无带 taskEvidence 的 skill 记录')
  })

  it('渲染头部、状态与重复检查风险标记', () => {
    const precise = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      basePass: 5,
      baseSeen: 10,
      postPass: i % 2 === 0 ? 6 : 7,
      postSeen: 10,
    }))
    const out = renderLockInWatchdogReport([rec({ id: 'r', taskEvidence: precise })])
    expect(out).toContain('### 🐕 技能锁死看门狗')
    expect(out).toContain('anytime')
    expect(out).toContain('重复检查失效风险')
    expect(out).toContain('只读')
  })
})
