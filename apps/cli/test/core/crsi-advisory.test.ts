import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ADVISORY_NOTE_MAX,
  formatAdvisorySummaryLine,
  loadAdvisoryReviews,
  recordAdvisoryReview,
  renderAdvisoryReport,
  reviewsForTarget,
  summarizeAdvisory,
} from '../../src/core/crsi-advisory'

const dirs: string[] = []
function tmpFile(name = 'advisory.jsonl'): string {
  const dir = mkdtempSync(join(tmpdir(), 'crsi-advisory-'))
  dirs.push(dir)
  return join(dir, name)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('recordAdvisoryReview / loadAdvisoryReviews（N5 advisory · 非闸门）', () => {
  it('按 targetId 自动递增轮次、append-only、0600', () => {
    const path = tmpFile()
    const r1 = recordAdvisoryReview({ targetId: 'rec-1', note: '第一轮：注意边界' }, { path })
    const r2 = recordAdvisoryReview({ targetId: 'rec-1', note: '第二轮：仍可接受' }, { path })
    const other = recordAdvisoryReview({ targetId: 'rec-2', note: '另一个目标' }, { path })
    expect(r1).toMatchObject({ targetId: 'rec-1', round: 1, note: '第一轮：注意边界' })
    expect(r2).toMatchObject({ targetId: 'rec-1', round: 2 })
    expect(other).toMatchObject({ targetId: 'rec-2', round: 1 })
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(loadAdvisoryReviews(path).map((r) => `${r.targetId}#${r.round}`)).toEqual([
      'rec-1#1',
      'rec-1#2',
      'rec-2#1',
    ])
  })

  it('空目标/空备注 ⇒ null 且不写盘；长文本截断到有界长度', () => {
    const path = tmpFile()
    expect(recordAdvisoryReview({ targetId: ' ', note: 'x' }, { path })).toBeNull()
    expect(recordAdvisoryReview({ targetId: 't', note: '   ' }, { path })).toBeNull()
    const rec = recordAdvisoryReview(
      { targetId: 't', note: 'n'.repeat(ADVISORY_NOTE_MAX + 50), reviewer: 'r'.repeat(200) },
      { path },
    )!
    expect(rec.note).toHaveLength(ADVISORY_NOTE_MAX)
    expect(rec.reviewer.length).toBeLessThanOrEqual(80)
    expect(loadAdvisoryReviews(path)).toHaveLength(1)
  })

  it('读侧跳过坏行与无效轮次', () => {
    const path = tmpFile('bad.jsonl')
    writeFileSync(
      path,
      [
        'not json',
        JSON.stringify({ targetId: 't', round: 0, note: 'x' }),
        JSON.stringify({ targetId: 't', round: 1.5, note: 'x' }),
        JSON.stringify({ targetId: 't', round: 2, note: 5 }),
        JSON.stringify({ targetId: 't', round: 3, note: 'ok', at: '2026-01-01' }),
        '',
      ].join('\n'),
    )
    const loaded = loadAdvisoryReviews(path)
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({ targetId: 't', round: 3, note: 'ok' })
  })

  it('读写失败不抛异常（只记录，非闸门）', () => {
    // 路径落在一个文件下面 ⇒ mkdir/append 会失败 ⇒ 返回 null 而不是抛
    const filePath = tmpFile()
    writeFileSync(filePath, 'x')
    expect(
      recordAdvisoryReview(
        { targetId: 't', note: 'n' },
        { path: join(filePath, 'sub', 'a.jsonl') },
      ),
    ).toBeNull()
  })
})

describe('汇总 / 渲染', () => {
  const reviews = [
    { id: 'a#1', targetId: 'a', round: 1, note: 'first', reviewer: 'advisory', at: '2026-01-01' },
    { id: 'a#2', targetId: 'a', round: 2, note: 'second', reviewer: 'advisory', at: '2026-01-02' },
    { id: 'b#1', targetId: 'b', round: 1, note: 'only', reviewer: 'advisory', at: '2026-01-03' },
  ]

  it('reviewsForTarget 按轮次排序；summary 报轮数/最新轮', () => {
    expect(reviewsForTarget(reviews, 'a').map((r) => r.note)).toEqual(['first', 'second'])
    expect(summarizeAdvisory(reviews)).toEqual([
      { targetId: 'b', rounds: 1, latestRound: 1, latestNote: 'only', latestAt: '2026-01-03' },
      {
        targetId: 'a',
        rounds: 2,
        latestRound: 2,
        latestNote: 'second',
        latestAt: '2026-01-02',
      },
    ])
  })

  it('formatAdvisorySummaryLine：无记录 null；有记录只展示、明说 advisory 不进闸门', () => {
    expect(formatAdvisorySummaryLine(reviews, 'missing')).toBeNull()
    const line = formatAdvisorySummaryLine(reviews, 'a')!
    expect(line).toContain('2 轮')
    expect(line).toContain('最新第 2 轮')
    expect(line).toContain('second')
    expect(line).toContain('不进闸门')
  })

  it('renderAdvisoryReport 空态与有记录形态都带只读/非闸门脚注', () => {
    expect(renderAdvisoryReport([])).toContain('暂无建议性评审记录')
    expect(renderAdvisoryReport([])).toContain('不参与批准 / 拒绝 / 任何闸门判定')
    const out = renderAdvisoryReport(reviews)
    expect(out).toContain('### 建议性评审轮次（N5 · advisory · 非闸门 · 只读）')
    expect(out).toContain('共 3 轮 · 目标 2 个')
    expect(out).toContain('- a: 2 轮 · 最新第 2 轮')
    expect(out).toContain('只读：advisory 只记录，不参与批准 / 拒绝 / 任何闸门判定。')
  })
})
