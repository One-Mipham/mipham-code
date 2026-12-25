import { describe, it, expect } from 'vitest'
import {
  detectPlateauEpisodes,
  renderPlateauEscapeReport,
  PLATEAU_PATIENCE_DEFAULT,
  PLATEAU_MAX_LISTED_EPISODES,
} from '../../src/core/crsi-plateau'
import type {
  CrsiProposalOrigin,
  ImprovementRecord,
  ImprovementVerdict,
} from '../../src/core/improvement-track'

let seq = 0
function rec(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  seq++
  return {
    id: `p-${seq}`,
    timestamp: `2026-12-20T00:${String(seq).padStart(2, '0')}:00.000Z`,
    skillName: 'safe-coding',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50],
    postScores: [50],
    deltaMean: 0,
    noise: 0,
    minEffect: 20,
    verdict: 'inconclusive' as ImprovementVerdict,
    baselineTokens: [100],
    postTokens: [100],
    ...over,
  }
}

const ts = (n: number) => `2026-12-20T00:${String(n).padStart(2, '0')}:00.000Z`

describe('detectPlateauEpisodes', () => {
  it('连续未 improved 达到 patience 后首次 improved ⇒ 一个逃脱的平台期（步数含逃脱那次）', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive', baselineTokens: [100], postTokens: [100] }),
      rec({ timestamp: ts(2), verdict: 'regressed', baselineTokens: [50], postTokens: [50] }),
      rec({ timestamp: ts(3), verdict: 'inconclusive', baselineTokens: [30], postTokens: [30] }),
      rec({
        timestamp: ts(4),
        verdict: 'improved',
        origin: 'prose' as CrsiProposalOrigin,
        baselineTokens: [10],
        postTokens: [20],
      }),
    ]
    const s = detectPlateauEpisodes(records)
    expect(s.patience).toBe(PLATEAU_PATIENCE_DEFAULT)
    expect(s.totalEpisodes).toBe(1)
    expect(s.escaped).toBe(1)
    expect(s.open).toBe(0)
    const e = s.episodes[0]!
    expect(e.skillName).toBe('safe-coding')
    expect(e.startTimestamp).toBe(ts(1))
    expect(e.endTimestamp).toBe(ts(4))
    expect(e.stalledAttempts).toBe(3)
    expect(e.escaped).toBe(true)
    expect(e.stepsToEscape).toBe(4)
    expect(e.escapeOrigin).toBe('prose')
    expect(e.tokens).toBe(390)
    expect(e.tokensUnmeasuredAttempts).toBe(0)
    expect(s.medianStepsToEscape).toBe(4)
    expect(s.meanTokensToEscape).toBe(390)
    expect(s.escapesWithTokenReading).toBe(1)
    expect(s.escapesWithoutTokenReading).toBe(0)
  })

  it('短于 patience 的连续失败不构成平台期', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive' }),
      rec({ timestamp: ts(2), verdict: 'regressed' }),
      rec({ timestamp: ts(3), verdict: 'improved' }),
    ]
    const s = detectPlateauEpisodes(records)
    expect(s.totalEpisodes).toBe(0)
    expect(s.medianStepsToEscape).toBeNull()
    expect(s.meanTokensToEscape).toBeNull()
  })

  it('到台账末尾仍未 improved ⇒ open 平台期，步数与逃脱 token 未测得（null 不是 0）', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive' }),
      rec({ timestamp: ts(2), verdict: 'inconclusive' }),
      rec({ timestamp: ts(3), verdict: 'inconclusive' }),
    ]
    const s = detectPlateauEpisodes(records)
    expect(s.totalEpisodes).toBe(1)
    expect(s.escaped).toBe(0)
    expect(s.open).toBe(1)
    const e = s.episodes[0]!
    expect(e.escaped).toBe(false)
    expect(e.stepsToEscape).toBeNull()
    expect(e.endTimestamp).toBeNull()
    expect(e.tokens).toBe(600)
    expect(s.medianStepsToEscape).toBeNull()
  })

  it('任一尝试缺 token 读数 ⇒ 该平台期 token 未测得，并记未测尝试数（不补 0）', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive' }),
      rec({
        timestamp: ts(2),
        verdict: 'inconclusive',
        baselineTokens: undefined,
        postTokens: undefined,
      }),
      rec({ timestamp: ts(3), verdict: 'inconclusive' }),
      rec({ timestamp: ts(4), verdict: 'improved' }),
    ]
    const s = detectPlateauEpisodes(records)
    expect(s.totalEpisodes).toBe(1)
    const e = s.episodes[0]!
    expect(e.escaped).toBe(true)
    expect(e.stepsToEscape).toBe(4)
    expect(e.tokens).toBeNull()
    expect(e.tokensUnmeasuredAttempts).toBe(1)
    expect(s.escapesWithTokenReading).toBe(0)
    expect(s.escapesWithoutTokenReading).toBe(1)
    expect(s.meanTokensToEscape).toBeNull()
  })

  it('按时间排序、按 skill 分开计数；improved 重置连续段', () => {
    const records = [
      // 故意乱序传入
      rec({ timestamp: ts(5), skillName: 'tdd', verdict: 'improved' }),
      rec({ timestamp: ts(2), skillName: 'tdd', verdict: 'inconclusive' }),
      rec({ timestamp: ts(1), skillName: 'tdd', verdict: 'inconclusive' }),
      rec({ timestamp: ts(3), skillName: 'tdd', verdict: 'inconclusive' }),
      rec({ timestamp: ts(4), skillName: 'tdd', verdict: 'regressed' }),
      rec({ timestamp: ts(1), skillName: 'safe-coding', verdict: 'inconclusive' }),
      rec({ timestamp: ts(2), skillName: 'safe-coding', verdict: 'improved' }),
    ]
    const s = detectPlateauEpisodes(records)
    // tdd 按时间排序后：ts1..ts4 连续 4 次未 improved，ts5 improved ⇒ 停滞 4 次、逃脱步数 5。
    expect(s.totalEpisodes).toBe(1)
    expect(s.episodes[0]!.skillName).toBe('tdd')
    expect(s.episodes[0]!.stalledAttempts).toBe(4)
    expect(s.episodes[0]!.stepsToEscape).toBe(5)
  })

  it('patience 可配置；长平台期按上限显著省略', () => {
    const two = [
      rec({ timestamp: ts(1), verdict: 'inconclusive' }),
      rec({ timestamp: ts(2), verdict: 'inconclusive' }),
      rec({ timestamp: ts(3), verdict: 'improved' }),
    ]
    expect(detectPlateauEpisodes(two, { patience: 2 }).totalEpisodes).toBe(1)
    expect(detectPlateauEpisodes(two, { patience: 3 }).totalEpisodes).toBe(0)

    const many: ImprovementRecord[] = []
    for (let i = 0; i < PLATEAU_MAX_LISTED_EPISODES + 2; i++) {
      many.push(
        rec({ timestamp: ts(i), skillName: `skill-${i}`, verdict: 'inconclusive' }),
        rec({ timestamp: ts(i), skillName: `skill-${i}`, verdict: 'inconclusive' }),
        rec({ timestamp: ts(i), skillName: `skill-${i}`, verdict: 'inconclusive' }),
      )
    }
    const summary = detectPlateauEpisodes(many)
    expect(summary.totalEpisodes).toBe(PLATEAU_MAX_LISTED_EPISODES + 2)
    const out = renderPlateauEscapeReport(summary)
    expect(out).toContain(`… 另有 2 个平台期未列出`)
  })
})

describe('renderPlateauEscapeReport', () => {
  it('空台账：明说暂无平台期，标签带只读 / 未判定 / 不进闸门', () => {
    const out = renderPlateauEscapeReport(detectPlateauEpisodes([]))
    expect(out).toContain(
      '### 平台期逃脱读数（RSI-Kernel 2612.33075 RQ2，只读 · 未判定 · 不进闸门）',
    )
    expect(out).toContain('暂无平台期')
    expect(out).toContain('未测得 ≠ 没有平台期')
    expect(out).toContain('不自动停止或切换方向')
    expect(out).toContain('不进闸门')
  })

  it('有逃脱与未测 token 时逐条列出，未测不补 0', () => {
    const records = [
      rec({ timestamp: ts(1), verdict: 'inconclusive' }),
      rec({ timestamp: ts(2), verdict: 'inconclusive' }),
      rec({ timestamp: ts(3), verdict: 'inconclusive' }),
      rec({
        timestamp: ts(4),
        verdict: 'improved',
        origin: 'rule' as CrsiProposalOrigin,
        baselineTokens: undefined,
        postTokens: undefined,
      }),
    ]
    const out = renderPlateauEscapeReport(detectPlateauEpisodes(records))
    expect(out).toContain('平台期 1 个: 逃脱 1')
    expect(out).toContain('逃脱（步数 4 · 来源 rule）')
    expect(out).toContain('token 未测得（1 次尝试未报 usage）')
    expect(out).toContain('token 缺席按未测得、不补 0')
  })
})
