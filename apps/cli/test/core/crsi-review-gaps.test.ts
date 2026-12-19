import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  REVIEW_INTERVAL_DAYS,
  buildReviewReport,
  dueLessons,
  loadReviews,
  recordReviews,
  reviewsPath,
} from '../../src/core/crsi-review'
import { syncRevocations } from '../../src/core/crsi-revocation'
import { revocationKey } from '../../src/core/crsi-lesson-key'

const DAY = 86_400_000
const T0 = Date.parse('2026-11-01T00:00:00Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const lesson = (title: string, suggestion: string): string =>
  `## ${title}\n- 建议: ${suggestion}\n- 严重度: critical\n`

const dirs: string[] = []
function mkdir(): string {
  const d = mkdtempSync(join(tmpdir(), 'mipham-crsi-review-gaps-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('crsi-review 台账读写边界', () => {
  it('reviewsPath 默认位于 crsi/reviews.jsonl；缺失文件返回空 Map', () => {
    expect(reviewsPath().endsWith(join('crsi', 'reviews.jsonl'))).toBe(true)
    expect(loadReviews(join(mkdir(), 'none.jsonl')).size).toBe(0)
  })

  it('loadReviews 跳过坏行/空键，缺 title/at 取空串，仅更新的 at 才覆盖（严格 >）', () => {
    const path = join(mkdir(), 'reviews.jsonl')
    writeFileSync(
      path,
      [
        '',
        '   ',
        '{bad',
        JSON.stringify({ key: '', at: '2030', title: 'skip' }),
        JSON.stringify({ key: 123, at: '2030', title: 'skip' }),
        JSON.stringify({ key: 'k', at: '2026-01-02', title: 'newer' }),
        JSON.stringify({ key: 'k', at: '2026-01-02', title: 'same-time-ignored' }),
        JSON.stringify({ key: 'k', at: '2026-01-01', title: 'older-ignored' }),
        JSON.stringify({ key: 'plain', at: 9, title: 9 }),
      ].join('\n'),
    )
    const loaded = loadReviews(path)
    expect(loaded.get('k')).toEqual({ key: 'k', title: 'newer', at: '2026-01-02' })
    expect(loaded.get('plain')).toEqual({ key: 'plain', title: '', at: '' })
    expect(loaded.size).toBe(2)
  })

  it('recordReviews 空数组不写文件；多条追加；缺末换行时补换行；缺省 at 为 ISO', () => {
    const path = join(join(mkdir(), 'nested'), 'reviews.jsonl')
    expect(recordReviews([], { path })).toBe(0)
    expect(existsSync(path)).toBe(false)

    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, '{"key":"old","title":"o","at":"2026-01-01"}')
    expect(
      recordReviews(
        [
          { key: 'a', title: 'A' },
          { key: 'b', title: 'B' },
        ],
        { at: '2026-02-02', path },
      ),
    ).toBe(2)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(loadReviews(path).get('old')?.title).toBe('o')
    expect(loadReviews(path).get('a')?.at).toBe('2026-02-02')
    expect(loadReviews(path).get('b')?.title).toBe('B')

    const fresh = join(mkdir(), 'fresh.jsonl')
    recordReviews([{ key: 'c', title: 'C' }], { path: fresh })
    const at = loadReviews(fresh).get('c')!.at
    expect(Number.isFinite(Date.parse(at))).toBe(true)
  })
})

describe('dueLessons 时钟边界', () => {
  it('恰好间隔到期；差 1ms 不到期；未来复核时间锚定后 ageDays 归 0', () => {
    const dir = mkdir()
    const snapshotPath = join(dir, 'snap.json')
    const reviewsPath = join(dir, 'rev.jsonl')
    const ledgerPath = join(dir, 'revoked.jsonl')
    const text = lesson('t: edge', 'advice')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })

    expect(
      dueLessons(text, { now: T0 + REVIEW_INTERVAL_DAYS * DAY, snapshotPath, reviewsPath }).due,
    ).toHaveLength(1)
    expect(
      dueLessons(text, {
        now: T0 + REVIEW_INTERVAL_DAYS * DAY - 1,
        snapshotPath,
        reviewsPath,
      }).due,
    ).toHaveLength(0)

    // 未来复核记录：anchor 晚于 now ⇒ ageDays 0，不到期
    const key = revocationKey('t: edge', 'advice')
    recordReviews([{ key, title: 't: edge' }], { at: iso(T0 + 100 * DAY), path: reviewsPath })
    const future = dueLessons(text, { now: T0 + 50 * DAY, snapshotPath, reviewsPath })
    expect(future.due).toEqual([])
  })

  it('复核早于首见时间时锚定首见时间；到期项带 lastReviewedAt', () => {
    const dir = mkdir()
    const snapshotPath = join(dir, 'snap.json')
    const reviewsPath = join(dir, 'rev.jsonl')
    const ledgerPath = join(dir, 'revoked.jsonl')
    const text = lesson('t: early-review', 'advice')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })
    const key = revocationKey('t: early-review', 'advice')

    // 早于首见：anchor = T0
    recordReviews([{ key, title: 't: early-review' }], {
      at: iso(T0 - 10 * DAY),
      path: reviewsPath,
    })
    const early = dueLessons(text, { now: T0 + 30 * DAY, snapshotPath, reviewsPath })
    expect(early.due[0]).toMatchObject({
      key,
      ageDays: 30,
      lastReviewedAt: iso(T0 - 10 * DAY),
    })

    // 晚于首见的复核：anchor = 复核时间，并保留 lastReviewedAt
    recordReviews([{ key, title: 't: early-review' }], { at: iso(T0 + 1 * DAY), path: reviewsPath })
    const later = dueLessons(text, { now: T0 + 40 * DAY, snapshotPath, reviewsPath })
    expect(later.due[0]).toMatchObject({
      ageDays: 39,
      firstSeenAt: iso(T0),
      lastReviewedAt: iso(T0 + 1 * DAY),
    })
  })

  it('多条到期按 ageDays 降序、同天按标题升序；unknownAge 只计数不列出', () => {
    const dir = mkdir()
    const snapshotPath = join(dir, 'snap.json')
    const reviewsPath = join(dir, 'rev.jsonl')
    const ledgerPath = join(dir, 'revoked.jsonl')
    syncRevocations(lesson('b: same day', 'x'), {
      at: iso(T0 + 2 * DAY),
      snapshotPath,
      ledgerPath,
    })
    syncRevocations(
      [lesson('b: same day', 'x'), lesson('a: same day', 'y'), lesson('oldest: z', 'z')].join('\n'),
      { at: iso(T0), snapshotPath, ledgerPath },
    )
    const text = [
      lesson('unknown: one', 'u'),
      lesson('b: same day', 'x'),
      lesson('a: same day', 'y'),
      lesson('oldest: z', 'z'),
    ].join('\n')
    const res = dueLessons(text, { now: T0 + 40 * DAY, snapshotPath, reviewsPath })
    expect(res.total).toBe(4)
    expect(res.unknownAge).toBe(1)
    // b 在首轮同步已存在 ⇒ 保留 T0+2 的首见；a/oldest 为 T0 ⇒ 40 天，同天按标题 a 先于 oldest
    expect(res.due.map((d) => d.title)).toEqual(['a: same day', 'oldest: z', 'b: same day'])
    expect(res.due[0]!.ageDays).toBe(40)
    expect(res.due[1]!.ageDays).toBe(40)
    expect(res.due[2]!.ageDays).toBe(38)
  })
})

describe('buildReviewReport 格式边界', () => {
  it('无到期但有未知年龄：先报未知再报无到期，间隔可覆盖', () => {
    const text = buildReviewReport({ due: [], total: 3, unknownAge: 2 }, 14)
    expect(text.split('\n')).toEqual([
      '### 教训复核（每 14 天一次，只列不删）',
      '',
      '3 条常驻教训；0 条到期未复核。',
      '其中 2 条没有驻留时间（旧快照或尚未同步）—— 时钟从下一次同步起算，本次不判到期。',
      '',
      '没有到期未复核的教训（间隔 14 天）。',
    ])
  })

  it('无未知年龄时不打未知行；到期列表区分从未复核/上次复核日期与序号', () => {
    const text = buildReviewReport({
      due: [
        {
          key: 'k1',
          title: 'first',
          firstSeenAt: '2026-10-01T12:34:56Z',
          ageDays: 45,
        },
        {
          key: 'k2',
          title: 'second',
          firstSeenAt: '2026-11-01T00:00:00Z',
          lastReviewedAt: '2026-12-01T08:00:00Z',
          ageDays: 30,
        },
      ],
      total: 5,
      unknownAge: 0,
    })
    expect(text).not.toContain('没有驻留时间')
    expect(text).toContain('5 条常驻教训；2 条到期未复核。')
    expect(text).toContain('1. first — 驻留 45 天（首次 2026-10-01；从未复核）')
    expect(text).toContain('2. second — 驻留 30 天（首次 2026-11-01；上次复核 2026-12-01）')
    expect(text).toContain('用 `/crsi review --confirm <序号|all>` 记录复核。')
    expect(text).toContain('要删教训请手工编辑 crsi-lessons.md')
  })
})
