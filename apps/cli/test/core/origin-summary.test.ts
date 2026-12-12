import { describe, it, expect } from 'vitest'
import { summarizeByOrigin, rateWithCI } from '../../src/core/improvement-track'
import type { CrsiDecision, ImprovementRecord } from '../../src/core/improvement-track'

const dec = (over: Partial<CrsiDecision>): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'approved',
  timestamp: '2026-12-12T00:00:00.000Z',
  ...over,
})
const rec = (over: Partial<ImprovementRecord>): ImprovementRecord => ({
  id: 'r1',
  timestamp: '2026-12-12T00:00:00.000Z',
  skillName: 'research',
  changeSet: [],
  causal: true,
  baselineScores: [],
  postScores: [],
  deltaMean: 0,
  noise: 0,
  minEffect: 0,
  verdict: 'inconclusive',
  ...over,
})

describe('rateWithCI', () => {
  it('total 为 0 ⇒ null（不是 0）', () => {
    expect(rateWithCI(0, 0)).toEqual({ rate: null, lo: null, hi: null })
  })
  it('有样本 ⇒ 率与 Wilson 区间', () => {
    const r = rateWithCI(2, 4)
    expect(r.rate).toBeCloseTo(0.5, 6)
    expect(r.lo).toBeGreaterThan(0)
    expect(r.hi).toBeLessThan(1)
  })
})

describe('summarizeByOrigin', () => {
  it('按来源分组：人类批准/拒绝、闸门拒绝、测量改进各归各位', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'a', origin: 'prose', decision: 'approved', outcome: 'merged' }),
        dec({ id: 'b', origin: 'prose', decision: 'rejected' }),
        dec({ id: 'c', origin: 'prose', source: 'gate', decision: 'rejected' }),
        dec({ id: 'd', origin: 'lessons', decision: 'approved', outcome: 'merge-failed' }),
      ],
      [
        rec({ id: 'm1', origin: 'prose', verdict: 'improved' }),
        rec({ id: 'm2', origin: 'prose', verdict: 'regressed' }),
      ],
    )
    const prose = out.origins.find((o) => o.origin === 'prose')!
    expect(prose.human).toEqual({ approved: 1, rejected: 1, total: 2 })
    expect(prose.gateRejected).toBe(1) // 闸门拒绝不进 human.total
    expect(prose.measured).toEqual({ total: 2, improved: 1 })
    const lessons = out.origins.find((o) => o.origin === 'lessons')!
    expect(lessons.human.approved).toBe(1) // merge-failed 仍算批准
    expect(lessons.gateRejected).toBe(0)
    expect(lessons.measured.total).toBe(0)
  })

  it('同一 id 多行取最新一条（重试的 gate:/proposal: 不重复计数）', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'g', origin: 'rule', source: 'gate', decision: 'rejected' }),
        dec({ id: 'g', origin: 'rule', source: 'gate', decision: 'rejected' }),
      ],
      [],
    )
    expect(out.origins.find((o) => o.origin === 'rule')!.gateRejected).toBe(1)
  })

  it('实测重跑的新 id 各算一次尝试（不复用内容合并）', () => {
    const out = summarizeByOrigin(
      [
        dec({ id: 'u1', origin: 'prose', decision: 'approved' }),
        dec({ id: 'u2', origin: 'prose', decision: 'approved' }),
      ],
      [],
    )
    expect(out.origins.find((o) => o.origin === 'prose')!.human.total).toBe(2)
  })

  it('缺席 origin 只计入 missing，不产生来源行', () => {
    const out = summarizeByOrigin([dec({ id: 'old1' }), dec({ id: 'old2' })], [rec({ id: 'oldr' })])
    expect(out.origins).toEqual([])
    expect(out.missing).toEqual({ decisions: 2, records: 1 })
  })

  it('零计数桶不返回（gate 但 decision 非 rejected 的行不产生来源行）', () => {
    const out = summarizeByOrigin(
      [dec({ id: 'x', origin: 'rule', source: 'gate', decision: 'approved' })],
      [],
    )
    expect(out.origins).toEqual([])
    expect(out.missing).toEqual({ decisions: 0, records: 0 })
  })

  it('空台账 ⇒ 空 origins、missing 0/0', () => {
    expect(summarizeByOrigin([], [])).toEqual({
      origins: [],
      missing: { decisions: 0, records: 0 },
    })
  })
})
