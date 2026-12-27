import { describe, it, expect } from 'vitest'
import {
  computeNewlyWrong,
  computeNewlyWrongRecords,
  formatNewlyWrongLine,
  renderNewlyWrongReport,
  NEWLY_WRONG_EXCESS_THRESHOLD,
} from '../../src/core/crsi-displacement'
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

describe('computeNewlyWrong（ClinEvolve 新错率 vs 不变臂噪声地板）', () => {
  it('按 basePass 加权的新错率、噪声地板与 excess', () => {
    const s = computeNewlyWrong([ev('t1', [5, 5], [4, 5]), ev('t2', [4, 5], [5, 5])])
    expect(s.eligibleTasks).toBe(2)
    expect(s.excludedTasks).toBe(0)
    expect(s.baselineCorrectMass).toBe(9)
    expect(s.newlyWrongRate).toBeCloseTo(1 / 9)
    expect(s.noiseFloor).toBeCloseTo(0.8 / 9)
    expect(s.excess).toBeCloseTo(0.2 / 9)
    expect(s.exceedsThreshold).toBe(false)
  })

  it('新错率显著高于噪声地板 ⇒ 标 ⚠️（只读，不进闸）', () => {
    const s = computeNewlyWrong([ev('t1', [5, 5], [2, 5])])
    expect(s.newlyWrongRate).toBeCloseTo(0.6)
    expect(s.noiseFloor).toBe(0)
    expect(s.excess).toBeCloseTo(0.6)
    expect(s.exceedsThreshold).toBe(true)
    expect(s.excess!).toBeGreaterThan(NEWLY_WRONG_EXCESS_THRESHOLD)
  })

  it('basePass=0 不算 initially correct；缺 postSeen 的题计入排除且不补 0', () => {
    const s = computeNewlyWrong([
      ev('never-correct', [0, 5], [0, 5]),
      ev('missing-post', [3, 3], [0, 0]),
      ev('good', [2, 2], [2, 2]),
    ])
    expect(s.eligibleTasks).toBe(1)
    expect(s.excludedTasks).toBe(1)
    expect(s.baselineCorrectMass).toBe(2)
    expect(s.newlyWrongRate).toBe(0)
    expect(s.noiseFloor).toBe(0)
  })

  it('无可计题 ⇒ 各率为 null（未测得 ≠ 0）', () => {
    const s = computeNewlyWrong(undefined)
    expect(s.eligibleTasks).toBe(0)
    expect(s.newlyWrongRate).toBeNull()
    expect(s.noiseFloor).toBeNull()
    expect(s.excess).toBeNull()
    expect(s.exceedsThreshold).toBeNull()
    expect(formatNewlyWrongLine(undefined)).toBeNull()
  })
})

describe('newly-wrong 报告与回执行', () => {
  it('formatNewlyWrongLine 有可计题时输出百分比与 excess', () => {
    const line = formatNewlyWrongLine([ev('t1', [5, 5], [2, 5])])!
    expect(line).toContain('newly-wrong 位移')
    expect(line).toContain('60.0%')
    expect(line).toContain('+60.0pp')
    expect(line).toContain('⚠️ > 5pp')
  })

  it('computeNewlyWrongRecords 跳过无 taskEvidence 记录；报告标出超过地板计数', () => {
    const records = [
      rec({ id: 'bad', taskEvidence: [ev('t1', [5, 5], [2, 5])] }),
      rec({
        id: 'ok',
        timestamp: '2026-12-27T02:00:00Z',
        taskEvidence: [ev('t2', [5, 5], [5, 5])],
      }),
      rec({ id: 'no-evidence' }),
    ]
    const rows = computeNewlyWrongRecords(records)
    expect(rows.map((r) => r.recordId)).toEqual(['bad', 'ok'])
    const out = renderNewlyWrongReport(records)
    expect(out).toContain('### newly-wrong 位移与 unchanged-agent 噪声地板')
    expect(out).toContain('超过 5pp 地板: 1/2 条可计记录')
    expect(out).toContain('⚠️ > 5pp')
  })

  it('报告空输入明说未测得', () => {
    expect(renderNewlyWrongReport([])).toContain('暂无带 taskEvidence 的可计记录')
  })
})
