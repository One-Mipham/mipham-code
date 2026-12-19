/**
 * `/crsi review` 命令接线：报表只读，`--confirm` 才写台账。
 *
 * 核心计算在 `crsi-review.ts` 有自己的文件；这里只钉命令层：
 * 序号怎么取、越界怎么办、没有到期项时 `--confirm` 不许写。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const state = vi.hoisted(() => ({
  due: [] as Array<{ key: string; title: string; firstSeenAt: string; ageDays: number }>,
  recorded: [] as Array<{ key: string; title: string }>,
  synced: [] as string[],
}))

vi.mock('../../src/core/crsi-revocation', () => ({
  loadRevoked: () => new Set<string>(),
  revocationKey: (title: string, suggestion: string) => `${title}|${suggestion}`,
  syncRevocations: (lessons: string) => {
    state.synced.push(lessons)
    return { recorded: 0, total: 0, backfilled: 0 }
  },
}))

vi.mock('../../src/core/crsi-review', () => ({
  REVIEW_INTERVAL_DAYS: 30,
  dueLessons: () => {
    const due = [...state.due]
    return { due, total: due.length + 1, unknownAge: 0 }
  },
  buildReviewReport: () => 'REVIEW-REPORT',
  recordReviews: (entries: Array<{ key: string; title: string }>) => {
    state.recorded.push(...entries)
    return entries.length
  },
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const review = getCommand('/crsi review')!

function withDue(): void {
  state.due = [
    { key: 'k1', title: 'first lesson', firstSeenAt: '2026-01-01T00:00:00.000Z', ageDays: 40 },
    { key: 'k2', title: 'second lesson', firstSeenAt: '2026-01-02T00:00:00.000Z', ageDays: 31 },
  ]
}

beforeEach(() => {
  state.due = []
  state.recorded = []
  state.synced = []
})

describe('/crsi review', () => {
  it('仓库外找不到 lessons 文件：不同步撤回台账、不把存量教训记成撤回', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-review-'))
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    try {
      const result = await review({}, [])

      expect(state.synced).toEqual([])
      expect(result.content).toMatch(/找不到/)
    } finally {
      cwdSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('不带 --confirm：同步后出报表，不写复核台账', async () => {
    withDue()
    const result = await review({}, [])

    expect(result.content).toContain('REVIEW-REPORT')
    expect(state.synced).toHaveLength(1)
    expect(state.recorded).toEqual([])
  })

  it('--confirm all 记录全部到期项', async () => {
    withDue()
    const result = await review({}, ['--confirm', 'all'])

    expect(state.recorded.map((r) => r.key)).toEqual(['k1', 'k2'])
    expect(result.content).toContain('2')
  })

  it('--confirm <序号> 只记录对应项（序号与报表顺序一致）', async () => {
    withDue()
    await review({}, ['--confirm', '2'])
    expect(state.recorded.map((r) => r.key)).toEqual(['k2'])
  })

  it('序号越界 ⇒ 说清有效范围，且不写台账', async () => {
    withDue()
    const result = await review({}, ['--confirm', '9'])

    expect(result.content).toMatch(/1–2|1-2/)
    expect(state.recorded).toEqual([])
  })

  it('没有到期项时 --confirm 不写任何东西', async () => {
    const result = await review({}, ['--confirm', 'all'])
    expect(result.content).toMatch(/没有到期/)
    expect(state.recorded).toEqual([])
  })

  it('--confirm 缺参数 ⇒ 用法提示，不写台账', async () => {
    withDue()
    const result = await review({}, ['--confirm'])
    expect(result.content).toMatch(/用法/)
    expect(state.recorded).toEqual([])
  })
})
