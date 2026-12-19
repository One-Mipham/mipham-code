import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ADVISORY_NOTE_MAX,
  ADVISORY_REVIEWER_MAX,
  ADVISORY_TARGET_MAX,
  MAX_ADVISORY_ROWS,
  advisoryReviewsPath,
  formatAdvisorySummaryLine,
  loadAdvisoryReviews,
  recordAdvisoryReview,
  renderAdvisoryReport,
  reviewsForTarget,
  summarizeAdvisory,
  type AdvisoryReview,
} from '../../src/core/crsi-advisory'

const dirs: string[] = []
function tmpFile(name = 'advisory.jsonl'): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-advisory-gaps-'))
  dirs.push(dir)
  return join(dir, name)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('advisory 读写边界', () => {
  it('默认路径在 crsi/advisory-reviews.jsonl；缺失/坏行/无效轮次跳过', () => {
    expect(advisoryReviewsPath().endsWith(join('crsi', 'advisory-reviews.jsonl'))).toBe(true)
    expect(loadAdvisoryReviews(join(tmpdir(), 'definitely-missing-advisory.jsonl'))).toEqual([])
    const path = tmpFile('bad.jsonl')
    writeFileSync(
      path,
      [
        '',
        '   ',
        '{bad',
        'null',
        JSON.stringify({ targetId: '  ', round: 1, note: 'x' }),
        JSON.stringify({ targetId: 5, round: 1, note: 'x' }),
        JSON.stringify({ targetId: 't', round: Number.NaN, note: 'x' }),
        JSON.stringify({ targetId: 't', round: Number.POSITIVE_INFINITY, note: 'x' }),
        JSON.stringify({ targetId: 't', round: -1, note: 'x' }),
        JSON.stringify({ targetId: 't', round: 1, note: 123 }),
      ].join('\n'),
    )
    expect(loadAdvisoryReviews(path)).toEqual([])
  })

  it('load 规范化：targetId/note/reviewer 去空白截断，缺省 id 与 reviewer 与 at', () => {
    const path = tmpFile()
    writeFileSync(
      path,
      JSON.stringify({
        targetId: '  ' + 't'.repeat(ADVISORY_TARGET_MAX + 10) + '  ',
        round: 2,
        note: '  ' + 'n'.repeat(ADVISORY_NOTE_MAX + 10) + '  ',
        reviewer: '  ' + 'r'.repeat(ADVISORY_REVIEWER_MAX + 10) + '  ',
        at: 99,
      }) +
        '\n' +
        JSON.stringify({
          targetId: 'x',
          round: 1,
          note: 'ok',
          reviewer: '   ',
          id: '  custom  ',
          at: '2026-01-01',
        }) +
        '\n',
    )
    const loaded = loadAdvisoryReviews(path)
    expect(loaded).toHaveLength(2)
    expect(loaded[0]!.targetId).toHaveLength(ADVISORY_TARGET_MAX)
    expect(loaded[0]!.note).toHaveLength(ADVISORY_NOTE_MAX)
    expect(loaded[0]!.reviewer).toHaveLength(ADVISORY_REVIEWER_MAX)
    expect(loaded[0]!.id).toBe(`${loaded[0]!.targetId}#2`)
    expect(loaded[0]!.at).toBe('')
    expect(loaded[1]).toEqual({
      id: '  custom  ',
      targetId: 'x',
      round: 1,
      note: 'ok',
      reviewer: 'advisory',
      at: '2026-01-01',
    })
  })

  it('record：只按同 target 的最大轮次递增（跳号后 +1），自定义 reviewer/at 生效', () => {
    const path = tmpFile()
    const first = recordAdvisoryReview(
      { targetId: ' t ', note: '  note  ', reviewer: '  alice  ', at: '2026-01-01' },
      { path },
    )!
    expect(first).toEqual({
      id: 't#1',
      targetId: 't',
      round: 1,
      note: 'note',
      reviewer: 'alice',
      at: '2026-01-01',
    })
    writeFileSync(
      path,
      JSON.stringify({ id: 't#5', targetId: 't', round: 5, note: 'old', reviewer: 'x', at: 'a' }) +
        '\n',
    )
    const next = recordAdvisoryReview({ targetId: 't', note: 'new' }, { path })!
    expect(next.round).toBe(6)
    expect(next.id).toBe('t#6')
    expect(next.reviewer).toBe('advisory')
    expect(Number.isFinite(Date.parse(next.at))).toBe(true)
    const blankReviewer = recordAdvisoryReview(
      { targetId: 't', note: 'n', reviewer: '   ' },
      { path },
    )!
    expect(blankReviewer.reviewer).toBe('advisory')
    expect(blankReviewer.round).toBe(7)
  })

  it('record：note 截断后若为空则 null；targetId 截断 200', () => {
    const path = tmpFile()
    const longTarget = 't'.repeat(ADVISORY_TARGET_MAX + 5)
    const r = recordAdvisoryReview({ targetId: longTarget, note: 'n' }, { path })!
    expect(r.targetId).toHaveLength(ADVISORY_TARGET_MAX)
    expect(r.id).toBe(`${r.targetId}#1`)
    expect(recordAdvisoryReview({ targetId: 't', note: '   ' }, { path })).toBeNull()
  })
})

describe('advisory 排序、摘要与渲染边界', () => {
  const mk = (over: Partial<AdvisoryReview> & { id: string }): AdvisoryReview => ({
    targetId: 'a',
    round: 1,
    note: 'n',
    reviewer: 'advisory',
    at: '2026-01-01',
    ...over,
  })

  it('reviewsForTarget 同轮次按 at 排序；summarize 按最新时间降序、同时间按 targetId', () => {
    const reviews = [
      mk({ id: 'a2', targetId: 'a', round: 2, at: '2026-01-02', note: 'a2' }),
      mk({ id: 'a1', targetId: 'a', round: 1, at: '2026-01-01', note: 'a1' }),
      mk({ id: 'a1b', targetId: 'a', round: 1, at: '2026-01-00', note: 'a1b' }),
      mk({ id: 'b1', targetId: 'b', round: 1, at: '2026-01-02', note: 'b1' }),
      mk({ id: 'c1', targetId: 'c', round: 1, at: '2025-01-01', note: 'c1' }),
    ]
    expect(reviewsForTarget(reviews, 'a').map((r) => r.id)).toEqual(['a1b', 'a1', 'a2'])
    expect(summarizeAdvisory(reviews).map((s) => s.targetId)).toEqual(['a', 'b', 'c'])
    expect(summarizeAdvisory(reviews)[0]).toEqual({
      targetId: 'a',
      rounds: 3,
      latestRound: 2,
      latestNote: 'a2',
      latestAt: '2026-01-02',
    })
  })

  it('formatAdvisorySummaryLine 取最新轮，120 字符边界与省略号', () => {
    const exact = mk({ id: '1', note: 'n'.repeat(120) })
    const lineExact = formatAdvisorySummaryLine([exact], 'a')!
    expect(lineExact).toContain(`最新第 1 轮: ${'n'.repeat(120)}`)
    expect(lineExact).not.toContain(' …')
    const long = mk({ id: '2', round: 2, note: 'x'.repeat(121) })
    const lineLong = formatAdvisorySummaryLine([exact, long], 'a')!
    expect(lineLong).toContain(`最新第 2 轮: ${'x'.repeat(120)} …`)
    expect(lineLong).not.toContain('x'.repeat(121))
    expect(lineLong).toBe(
      `🗒️ 建议性评审（advisory · 不进闸门）: 2 轮 · 最新第 2 轮: ${'x'.repeat(120)} …`,
    )
  })

  it('render 空态逐字；有记录时 140 字符截断与时间未标', () => {
    const empty = renderAdvisoryReport([])
    expect(empty).toBe(
      '### 建议性评审轮次（N5 · advisory · 非闸门 · 只读）\n' +
        '暂无建议性评审记录（用 /crsi review --advisory <targetId> <note...> 记录）。\n' +
        'advisory 只记录，不参与批准 / 拒绝 / 任何闸门判定。',
    )
    const out = renderAdvisoryReport([
      mk({ id: '1', targetId: 'a', round: 1, note: 'y'.repeat(141), at: '' }),
      mk({ id: '2', targetId: 'a', round: 2, note: 'z'.repeat(140), at: '' }),
    ])
    expect(out).toContain(`- a: 2 轮 · 最新第 2 轮（时间未标）: ${'z'.repeat(140)}`)
    expect(out).not.toContain('z'.repeat(140) + ' …')
  })

  it('超过 15 个目标时截断并报告剩余数', () => {
    const reviews = Array.from({ length: MAX_ADVISORY_ROWS + 3 }, (_, i) =>
      mk({
        id: `${i}`,
        targetId: `t${String(i).padStart(2, '0')}`,
        at: `2026-01-${String(i + 1).padStart(2, '0')}`,
      }),
    )
    const out = renderAdvisoryReport(reviews)
    expect(out).toContain('共 18 轮 · 目标 18 个')
    expect(out).toContain('… 另有 3 个目标未列出')
  })
})
