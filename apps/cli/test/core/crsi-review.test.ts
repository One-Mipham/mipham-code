/**
 * 教训 30 天复核 —— 常驻教训的「年龄」必须有读数。
 *
 * 一条教训一旦写进 `crsi-lessons.md` 就每轮注入，而不变的注入面里最危险的是
 * 「曾经为真」：环境变了、代码变了，教训还在。本模块只把「驻留多久、上次复核何时」
 * 摆出来并把复核记录落台账；**不改内容、不拦注入**（与退休报表同一处置）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  REVIEW_INTERVAL_DAYS,
  buildReviewReport,
  dueLessons,
  loadReviews,
  recordReviews,
} from '../../src/core/crsi-review'
import { readResidentSnapshot, syncRevocations } from '../../src/core/crsi-revocation'
import { revocationKey } from '../../src/core/crsi-lesson-key'

const DAY = 86_400_000
const T0 = Date.parse('2026-11-01T00:00:00Z')
const iso = (ms: number): string => new Date(ms).toISOString()

function lesson(title: string, suggestion: string, severity = 'critical'): string {
  return `## ${title}\n- 建议: ${suggestion}\n- 严重度: ${severity}\n`
}

describe('crsi-review — 30 天复核', () => {
  let dir: string
  let snapshotPath: string
  let reviewsPath: string
  let ledgerPath: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mipham-crsi-review-'))
    snapshotPath = join(dir, 'snapshot.json')
    reviewsPath = join(dir, 'reviews.jsonl')
    ledgerPath = join(dir, 'revoked.jsonl')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('刚同步的教训不到期（钟从首次驻留起算）', () => {
    const text = lesson('build: tests hang', 'run tests with a timeout')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })

    const result = dueLessons(text, { now: T0 + 5 * DAY, snapshotPath, reviewsPath })
    expect(result.total).toBe(1)
    expect(result.due).toEqual([])
  })

  it('驻留满 30 天进入到期清单，并给出天数与首次时间', () => {
    const text = lesson('build: tests hang', 'run tests with a timeout')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })

    const result = dueLessons(text, {
      now: T0 + REVIEW_INTERVAL_DAYS * DAY,
      snapshotPath,
      reviewsPath,
    })
    expect(result.due).toHaveLength(1)
    expect(result.due[0]!.title).toBe('build: tests hang')
    expect(result.due[0]!.ageDays).toBe(REVIEW_INTERVAL_DAYS)
    expect(result.due[0]!.firstSeenAt).toBe(iso(T0))
  })

  it('记录复核会重置时钟（首次 40 天前，复核 10 天前 ⇒ 不到期）', () => {
    const text = lesson('build: tests hang', 'run tests with a timeout')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })
    const key = revocationKey('build: tests hang', 'run tests with a timeout')
    recordReviews([{ key, title: 'build: tests hang' }], {
      at: iso(T0 + 30 * DAY),
      path: reviewsPath,
    })

    const result = dueLessons(text, { now: T0 + 40 * DAY, snapshotPath, reviewsPath })
    expect(result.due).toEqual([])
    expect(loadReviews(reviewsPath).get(key)?.at).toBe(iso(T0 + 30 * DAY))
  })

  it('旧快照没有首见时间 ⇒ 不判到期，报告为「时钟从本次起算」', () => {
    const text = lesson('legacy: no clock', 'none yet')
    writeFileSync(
      snapshotPath,
      JSON.stringify({
        updatedAt: iso(T0),
        lessons: [
          { key: revocationKey('legacy: no clock', 'none yet'), title: 'legacy: no clock' },
        ],
      }),
      'utf-8',
    )

    const result = dueLessons(text, { now: T0 + 400 * DAY, snapshotPath, reviewsPath })
    expect(result.due).toEqual([])
    expect(result.unknownAge).toBe(1)
    expect(buildReviewReport(result, REVIEW_INTERVAL_DAYS)).toMatch(/时钟|未知/)
  })

  it('首见时间跨多次同步保留（同步只刷新快照，不重置年龄）', () => {
    const text = lesson('stable: keep the clock', 'do not reset')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })
    syncRevocations(text, { at: iso(T0 + 5 * DAY), snapshotPath, ledgerPath })

    const [entry] = readResidentSnapshot(snapshotPath)
    expect(entry!.firstSeenAt).toBe(iso(T0))

    const result = dueLessons(text, { now: T0 + 31 * DAY, snapshotPath, reviewsPath })
    expect(result.due).toHaveLength(1)
  })

  it('教训被改标题 ⇒ 新键、新钟；旧键不再列', () => {
    syncRevocations(lesson('old title', 'same advice'), {
      at: iso(T0),
      snapshotPath,
      ledgerPath,
    })
    const edited = lesson('new title', 'same advice')
    syncRevocations(edited, { at: iso(T0 + 2 * DAY), snapshotPath, ledgerPath })

    const result = dueLessons(edited, { now: T0 + 10 * DAY, snapshotPath, reviewsPath })
    expect(result.due).toEqual([])
    expect(result.total).toBe(1)
  })

  it('复核记录 0600，且同一键取最近一次', () => {
    recordReviews([{ key: 'k', title: 't' }], { at: iso(T0), path: reviewsPath })
    recordReviews([{ key: 'k', title: 't' }], { at: iso(T0 + DAY), path: reviewsPath })

    expect(statSync(reviewsPath).mode & 0o777).toBe(0o600)
    expect(loadReviews(reviewsPath).get('k')?.at).toBe(iso(T0 + DAY))
    expect(existsSync(reviewsPath)).toBe(true)
  })

  it('报表：到期项带序号与天数，并给出 --confirm 用法；无到期时明说', () => {
    const text = lesson('build: tests hang', 'run tests with a timeout')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })

    const due = dueLessons(text, { now: T0 + 40 * DAY, snapshotPath, reviewsPath })
    const report = buildReviewReport(due, REVIEW_INTERVAL_DAYS)
    expect(report).toContain('build: tests hang')
    expect(report).toContain('40')
    expect(report).toContain('--confirm')

    const fresh = dueLessons(text, { now: T0 + DAY, snapshotPath, reviewsPath })
    expect(buildReviewReport(fresh, REVIEW_INTERVAL_DAYS)).toMatch(/没有到期/)
  })

  it('间隔可覆盖（默认 30 天）', () => {
    const text = lesson('build: tests hang', 'run tests with a timeout')
    syncRevocations(text, { at: iso(T0), snapshotPath, ledgerPath })

    expect(REVIEW_INTERVAL_DAYS).toBe(30)
    const at7 = dueLessons(text, {
      now: T0 + 7 * DAY,
      snapshotPath,
      reviewsPath,
      intervalDays: 7,
    })
    expect(at7.due).toHaveLength(1)
  })
})
