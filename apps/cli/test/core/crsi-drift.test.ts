import { describe, it, expect } from 'vitest'
import {
  detectBaselineDrift,
  renderBaselineDriftReport,
  DRIFT_MIN_MEASURED_REJECTS,
  DRIFT_DEFICIT_MIN_PCT,
  DRIFT_DEFICIT_MAX_PCT,
  DRIFT_MAX_SPREAD_PCT,
  DRIFT_WINDOW,
} from '../../src/core/crsi-drift'
import type { ImprovementRecord, ImprovementVerdict } from '../../src/core/improvement-track'

let seq = 0
const ts = (n: number) => `2026-12-28T00:${String(n).padStart(2, '0')}:00.000Z`

function rec(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  seq++
  return {
    id: `d-${seq}`,
    timestamp: ts(seq),
    skillName: 'safe-coding',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [70],
    postScores: [70],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive' as ImprovementVerdict,
    ...over,
  }
}

describe('detectBaselineDrift（RedRSI-Serve stagnation doctor 只读类比）', () => {
  it('锚点后 ≥4 条可测 baseline 臂均值紧贴锚点下方窄带且极差 ≤2.2% ⇒ 怀疑基线漂移', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [92], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [99.0], postScores: [99.2] }),
      rec({ timestamp: ts(3), baselineScores: [98.2], postScores: [98.4] }),
      rec({ timestamp: ts(4), baselineScores: [97.5], postScores: [97.7] }),
      rec({ timestamp: ts(5), baselineScores: [98.1], postScores: [98.3] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.suspectedCount).toBe(1)
    expect(s.noAnchorSkills).toBe(0)
    const r = s.readings[0]!
    expect(r.skillName).toBe('safe-coding')
    expect(r.anchorScore).toBe(100)
    expect(r.postAnchorRejects).toBe(4)
    expect(r.measured).toBe(4)
    expect(r.unmeasured).toBe(0)
    expect(r.deficitsPct).toHaveLength(4)
    // 每个 deficit 都落在 [0.5%, 5.8%]
    for (const d of r.deficitsPct) {
      expect(d).toBeGreaterThanOrEqual(DRIFT_DEFICIT_MIN_PCT)
      expect(d).toBeLessThanOrEqual(DRIFT_DEFICIT_MAX_PCT)
    }
    expect(r.spreadPct).not.toBeNull()
    expect(r.spreadPct!).toBeLessThanOrEqual(DRIFT_MAX_SPREAD_PCT)
    expect(r.suspected).toBe(true)
    expect(r.reason).toContain('怀疑基线漂移')
  })

  it('deficit 超出窄带（如 −10%）⇒ 不判漂移', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [90], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [90], postScores: [90] }),
      rec({ timestamp: ts(3), baselineScores: [90.1], postScores: [90] }),
      rec({ timestamp: ts(4), baselineScores: [90.2], postScores: [90] }),
      rec({ timestamp: ts(5), baselineScores: [90.1], postScores: [90] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.suspectedCount).toBe(0)
    const r = s.readings[0]!
    expect(r.measured).toBe(4)
    expect(r.suspected).toBe(false)
    expect(r.reason).toContain('窄带')
  })

  it('全部落在窄带但彼此极差 > 2.2% ⇒ 离散度太大，不判漂移', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [90], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [99.0], postScores: [99] }),
      rec({ timestamp: ts(3), baselineScores: [94.2], postScores: [94] }),
      rec({ timestamp: ts(4), baselineScores: [98.0], postScores: [98] }),
      rec({ timestamp: ts(5), baselineScores: [97.0], postScores: [97] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.suspectedCount).toBe(0)
    const r = s.readings[0]!
    expect(r.spreadPct).not.toBeNull()
    expect(r.spreadPct!).toBeGreaterThan(DRIFT_MAX_SPREAD_PCT)
    expect(r.suspected).toBe(false)
    expect(r.reason).toContain('极差')
  })

  it('可测不足 4 条 ⇒ 不硬判（未测得）；缺 baseline 读数单列、不补 0', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [90], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [99.0], postScores: [99] }),
      rec({ timestamp: ts(3), baselineScores: [98.2], postScores: [98] }),
      rec({
        timestamp: ts(4),
        baselineScores: undefined as unknown as number[],
        postScores: [98],
      }),
      rec({ timestamp: ts(5), baselineScores: [97.9], postScores: [98] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.suspectedCount).toBe(0)
    const r = s.readings[0]!
    expect(r.postAnchorRejects).toBe(4)
    expect(r.measured).toBe(3)
    expect(r.unmeasured).toBe(1)
    expect(r.measured).toBeLessThan(DRIFT_MIN_MEASURED_REJECTS)
    expect(r.suspected).toBe(false)
    expect(r.reason).toContain('未测得')
    expect(r.spreadPct).not.toBeNull()
  })

  it('只看锚点之后最近 6 条窗口（更早的离群读数不进判定）', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [90], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [50], postScores: [50] }), // 窗口外
      rec({ timestamp: ts(3), baselineScores: [99.0], postScores: [99] }),
      rec({ timestamp: ts(4), baselineScores: [98.2], postScores: [98] }),
      rec({ timestamp: ts(5), baselineScores: [97.5], postScores: [97] }),
      rec({ timestamp: ts(6), baselineScores: [98.1], postScores: [98] }),
      rec({ timestamp: ts(7), baselineScores: [98.4], postScores: [98] }),
      rec({ timestamp: ts(8), baselineScores: [98.0], postScores: [98] }),
    ]
    const s = detectBaselineDrift(records)
    const r = s.readings[0]!
    expect(r.postAnchorRejects).toBe(7)
    expect(r.measured).toBe(DRIFT_WINDOW)
    expect(r.deficitsPct.every((d) => d <= DRIFT_DEFICIT_MAX_PCT)).toBe(true)
    expect(r.suspected).toBe(true)
  })

  it('无 improved 锚点 ⇒ 不产读数（noAnchorSkills 计数，渲染明示未测得）', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive', baselineScores: [99], postScores: [99] }),
      rec({ timestamp: ts(2), verdict: 'regressed', baselineScores: [98], postScores: [98] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.readings).toEqual([])
    expect(s.noAnchorSkills).toBe(1)
    expect(s.suspectedCount).toBe(0)
    const out = renderBaselineDriftReport(s)
    expect(out).toContain('只读 · 未判定 · 不进闸门')
    expect(out).toContain('未测得')
  })

  it('多个 skill 各自独立判定；锚点取最近一条 improved 记录', () => {
    const records = [
      rec({
        skillName: 'safe-coding',
        timestamp: ts(1),
        verdict: 'improved',
        baselineScores: [90],
        postScores: [100],
      }),
      rec({
        skillName: 'safe-coding',
        timestamp: ts(2),
        verdict: 'improved',
        baselineScores: [95],
        postScores: [100],
      }),
      rec({ skillName: 'safe-coding', timestamp: ts(3), baselineScores: [99.0], postScores: [99] }),
      rec({ skillName: 'safe-coding', timestamp: ts(4), baselineScores: [98.2], postScores: [98] }),
      rec({ skillName: 'safe-coding', timestamp: ts(5), baselineScores: [97.5], postScores: [97] }),
      rec({ skillName: 'safe-coding', timestamp: ts(6), baselineScores: [98.1], postScores: [98] }),
      rec({
        skillName: 'tdd',
        timestamp: ts(7),
        verdict: 'improved',
        baselineScores: [80],
        postScores: [90],
      }),
      rec({ skillName: 'tdd', timestamp: ts(8), baselineScores: [89.0], postScores: [89] }),
    ]
    const s = detectBaselineDrift(records)
    expect(s.readings.map((r) => r.skillName)).toEqual(['safe-coding', 'tdd'])
    expect(s.readings[0]!.suspected).toBe(true)
    expect(s.readings[1]!.measured).toBe(1)
    expect(s.readings[1]!.suspected).toBe(false)
    expect(s.suspectedCount).toBe(1)
  })

  it('渲染：怀疑行带 ⚠️，纪律行说明启发式与不补 0', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'improved', baselineScores: [90], postScores: [100] }),
      rec({ timestamp: ts(2), baselineScores: [99.0], postScores: [99] }),
      rec({ timestamp: ts(3), baselineScores: [98.2], postScores: [98] }),
      rec({ timestamp: ts(4), baselineScores: [97.5], postScores: [97] }),
      rec({ timestamp: ts(5), baselineScores: [98.1], postScores: [98] }),
    ]
    const out = renderBaselineDriftReport(detectBaselineDrift(records))
    expect(out).toContain('怀疑基线漂移')
    expect(out).toContain('⚠️')
    expect(out).toContain('启发式不是证明')
    expect(out).toContain('不补 0')
  })
})
