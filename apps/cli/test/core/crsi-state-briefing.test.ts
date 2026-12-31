import { describe, it, expect } from 'vitest'
import {
  STATE_BRIEFING_MAX_CHARS,
  buildConditionedNegativeResults,
  buildCrsiStateBriefing,
} from '../../src/core/crsi-state-briefing'
import type { ImprovementRecord } from '../../src/core/improvement-track'
import type { CrsiDirection } from '../../src/core/crsi-direction'

function record(over: Partial<ImprovementRecord> = {}): ImprovementRecord {
  return {
    id: 'r1',
    timestamp: '2026-12-01T00:00:00.000Z',
    skillName: 'tdd',
    changeSet: ['f.md'],
    causal: true,
    baselineScores: [50, 50],
    postScores: [70, 70],
    deltaMean: 20,
    noise: 0,
    minEffect: 20,
    verdict: 'improved',
    ...over,
  }
}

const CURRENT = { model: 'm1', batteryDigest: 'b1', judge: 'j4' }

describe('crsi-state-briefing — 条件化负结果', () => {
  it('同仪器已测负 ⇒ tested-negative；仪器轴变化 / 后续 improved ⇒ re-evaluable；无可比轴 ⇒ unmeasured', () => {
    const rows = buildConditionedNegativeResults(
      [
        record({
          id: 'n1',
          timestamp: '2026-12-02T00:00:00.000Z',
          skillName: 'tdd',
          verdict: 'regressed',
          deltaMean: -10,
          model: 'm1',
          batteryDigest: 'b1',
          judge: 'j4',
        }),
        record({
          id: 'n2',
          timestamp: '2026-12-02T00:00:00.000Z',
          skillName: 'safe-coding',
          verdict: 'regressed',
          deltaMean: -5,
          model: 'm1',
          batteryDigest: 'b1',
          judge: 'j3',
        }),
        record({
          id: 'n3',
          timestamp: '2026-12-02T00:00:00.000Z',
          skillName: 'no-instrument',
          verdict: 'regressed',
          deltaMean: -1,
        }),
        record({
          id: 'n4',
          timestamp: '2026-12-01T00:00:00.000Z',
          skillName: 'changed-skill',
          verdict: 'regressed',
          deltaMean: -3,
          model: 'm1',
          batteryDigest: 'b1',
          judge: 'j4',
        }),
        record({
          id: 'n5',
          timestamp: '2026-12-03T00:00:00.000Z',
          skillName: 'changed-skill',
          verdict: 'improved',
          deltaMean: 8,
          model: 'm1',
          batteryDigest: 'b1',
          judge: 'j4',
        }),
      ],
      CURRENT,
    )
    const bySkill = new Map(rows.map((r) => [r.skillName, r]))
    expect(bySkill.get('tdd')!.status).toBe('tested-negative')
    expect(bySkill.get('safe-coding')!.status).toBe('re-evaluable')
    expect(bySkill.get('safe-coding')!.changedAxes).toEqual(['judge'])
    expect(bySkill.get('no-instrument')!.status).toBe('unmeasured')
    expect(bySkill.get('changed-skill')!.status).toBe('re-evaluable')
    expect(bySkill.get('changed-skill')!.laterImproved).toBe(true)
  })

  it('无负记录 ⇒ 空数组', () => {
    expect(buildConditionedNegativeResults([record()], CURRENT)).toEqual([])
  })
})

describe('crsi-state-briefing — 简报', () => {
  const directions: CrsiDirection[] = [
    {
      id: 'dir-1',
      target: 't',
      correction: 'c',
      status: 'open',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    {
      id: 'dir-2',
      target: 't2',
      correction: 'c2',
      status: 'ended',
      endReason: 'explicit',
      consecutiveRejections: 0,
      attempts: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ]

  it('包含当前仪器、逐 skill 最新测量、负结果、开放方向、待批准测量', () => {
    const briefing = buildCrsiStateBriefing({
      records: [
        record({ id: 'r1', skillName: 'tdd', verdict: 'improved', deltaMean: 20 }),
        record({
          id: 'r2',
          skillName: 'safe-coding',
          verdict: 'regressed',
          deltaMean: -10,
          model: 'm1',
          batteryDigest: 'b1',
          judge: 'j4',
          timestamp: '2026-12-02T00:00:00.000Z',
        }),
      ],
      decisions: [],
      directions,
      current: CURRENT,
      pending: { verdict: 'inconclusive', skillName: 'tdd' },
    })
    expect(briefing.text).toContain('CRSI 实验状态简报')
    expect(briefing.text).toContain('model=m1 · batteryDigest=b1 · judge=j4')
    expect(briefing.text).toContain('safe-coding: 最新 regressed Δ-10.0')
    expect(briefing.text).toContain('已测负勿重试 1')
    expect(briefing.text).toContain('开放方向: 1 条（dir-1）')
    expect(briefing.text).toContain('待批准测量: tdd verdict=inconclusive')
    expect(briefing.text.length).toBeLessThanOrEqual(STATE_BRIEFING_MAX_CHARS)
    expect(briefing.truncated).toBe(false)
    expect(briefing.skills).toBe(2)
  })

  it('按 skill 过滤只列该 skill；空台账明说未测得', () => {
    const briefing = buildCrsiStateBriefing({
      records: [
        record({ id: 'r1', skillName: 'tdd' }),
        record({ id: 'r2', skillName: 'safe-coding', timestamp: '2026-12-02T00:00:00.000Z' }),
      ],
      decisions: [],
      directions,
      current: CURRENT,
      skillName: 'tdd',
    })
    expect(briefing.text).toContain('tdd: 最新')
    expect(briefing.text).not.toContain('safe-coding: 最新')
    expect(briefing.skills).toBe(1)

    const empty = buildCrsiStateBriefing({
      records: [],
      decisions: [],
      directions: [],
      current: CURRENT,
    })
    expect(empty.text).toContain('未测得')
    expect(empty.skills).toBe(0)
  })

  it('超长显式截断并标原长，最终不超过上限', () => {
    const records = Array.from({ length: 20 }, (_, i) =>
      record({
        id: `r${i}`,
        skillName: `skill-${String(i).padStart(2, '0')}`,
        timestamp: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
      }),
    )
    const briefing = buildCrsiStateBriefing({
      records,
      decisions: [],
      directions: [],
      current: CURRENT,
      maxChars: 200,
    })
    expect(briefing.truncated).toBe(true)
    expect(briefing.text.length).toBeLessThanOrEqual(200)
    expect(briefing.text).toContain(`截断：原长 ${briefing.originalChars} 字符`)
  })

  it('默认上限为 1200 字符', () => {
    expect(STATE_BRIEFING_MAX_CHARS).toBe(1200)
  })
})
