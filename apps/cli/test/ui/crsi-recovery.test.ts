/**
 * `/crsi recovery` 的 CLI 接线：只读报告、--sync（git log 只读扫描）、--record 的参数预检与
 * 台账写入边界。核心逻辑在 test/core/crsi-recovery.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const appendEvents = vi.fn()
const buildManual = vi.fn()
const buildReport = vi.fn()
const findDuplicate = vi.fn()
const readEvents = vi.fn()
const rPath = vi.fn()
const renderReport = vi.fn()
const renderStats = vi.fn()
const sync = vi.fn()
const probations = vi.hoisted(() => [] as unknown[])

vi.mock('../../src/core/crsi-recovery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-recovery')>()
  return {
    ...actual,
    appendRecoveryEvents: (...a: unknown[]) => appendEvents(...a),
    buildManualRecoveryEvent: (...a: unknown[]) => buildManual(...a),
    buildRecoveryReport: (...a: unknown[]) => buildReport(...a),
    findDuplicateRecoveryEvent: (...a: unknown[]) => findDuplicate(...a),
    readRecoveryEvents: (...a: unknown[]) => readEvents(...a),
    recoveryPath: () => rPath(),
    renderRecoveryReport: (...a: unknown[]) => renderReport(...a),
    renderRecoveryStats: (...a: unknown[]) => renderStats(...a),
    syncRecoveryFromGit: (...a: unknown[]) => sync(...a),
  }
})

vi.mock('../../src/core/probation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/probation')>()
  return { ...actual, readProbations: () => probations }
})

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = () => ({}) as unknown
const recovery = () => getCommand('/crsi recovery')!

const manualEvent = {
  at: '2026-12-26T12:00:00.000Z',
  kind: 'rollback',
  method: 'git-revert',
  commitHash: 'aaaa1111bbbb2222',
  source: 'manual',
}

beforeEach(() => {
  appendEvents.mockReset().mockReturnValue(true)
  buildManual.mockReset().mockReturnValue({
    ok: true,
    event: manualEvent,
    matched: { skillName: 'safe-coding', commitHash: 'aaaa1111bbbb2222' },
  })
  buildReport.mockReset().mockReturnValue({ suggestions: [], events: [], summary: {} })
  findDuplicate.mockReset().mockReturnValue(undefined)
  readEvents.mockReset().mockReturnValue([])
  rPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/recovery.jsonl')
  renderReport.mockReset().mockReturnValue('RECOVERY_REPORT')
  renderStats.mockReset().mockReturnValue('RECOVERY_STATS')
  sync.mockReset().mockReturnValue({ scanned: 2, appended: 1, skipped: 1, written: true })
})

describe('/crsi recovery', () => {
  it('默认只读报告：不写台账、不调 sync', async () => {
    const { content } = await recovery()(mkCtx(), [])
    expect(content).toBe('RECOVERY_REPORT')
    expect(buildReport).toHaveBeenCalledWith({ probations, events: [] })
    expect(appendEvents).not.toHaveBeenCalled()
    expect(sync).not.toHaveBeenCalled()
  })

  it('--sync ⇒ 调 syncRecoveryFromGit 并打印计数、台账行与报告', async () => {
    const { content } = await recovery()(mkCtx(), ['--sync'])
    expect(sync).toHaveBeenCalledWith(
      expect.objectContaining({ repoRoot: expect.any(String), probations, events: [] }),
    )
    expect(content).toContain('扫到 revert 2 条 · 新增 1 · 跳过重复 1')
    expect(content).toContain('台账: /home/me/.mipham/crsi/recovery.jsonl')
    expect(content).toContain('RECOVERY_REPORT')
  })

  it('--sync 读取 git log 失败 ⇒ 报错，不渲染报告', async () => {
    sync.mockReturnValue({
      scanned: 0,
      appended: 0,
      skipped: 0,
      written: false,
      error: 'git log 读取失败（不是 git 仓库或 git 不可用）',
    })
    const { content } = await recovery()(mkCtx(), ['--sync'])
    expect(content).toContain('❌ git log 读取失败')
    expect(renderReport).not.toHaveBeenCalled()
    expect(appendEvents).not.toHaveBeenCalled()
  })

  it('--sync --repo 缺值 ⇒ 用法；给值则传给 sync', async () => {
    expect((await recovery()(mkCtx(), ['--sync', '--repo'])).content).toContain('--sync')
    expect(sync).not.toHaveBeenCalled()
    await recovery()(mkCtx(), ['--sync', '--repo', '/tmp/some-repo'])
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ repoRoot: '/tmp/some-repo' }))
  })

  it('--record 缺 method / 未知 method / 未知 kind ⇒ 用法，不构造事件', async () => {
    expect((await recovery()(mkCtx(), ['--record', '--commit', 'abc1234'])).content).toContain(
      '--method',
    )
    expect(
      (await recovery()(mkCtx(), ['--record', '--method', 'bogus', '--commit', 'abc1234'])).content,
    ).toContain('--method')
    expect(
      (
        await recovery()(mkCtx(), [
          '--record',
          '--method',
          'git-revert',
          '--kind',
          'bogus',
          '--commit',
          'abc1234',
        ])
      ).content,
    ).toContain('--kind')
    expect(buildManual).not.toHaveBeenCalled()
  })

  it('--record 构造失败 ⇒ 报错，不写台账', async () => {
    buildManual.mockReturnValue({ ok: false, error: '未找到试用期记录（proposalId）：nope' })
    const { content } = await recovery()(mkCtx(), [
      '--record',
      '--method',
      'manual-edit',
      '--proposal',
      'nope',
    ])
    expect(content).toContain('❌ 未找到试用期记录')
    expect(appendEvents).not.toHaveBeenCalled()
  })

  it('--record 重复事件 ⇒ 拒绝，不重复追加', async () => {
    findDuplicate.mockReturnValue(manualEvent)
    const { content } = await recovery()(mkCtx(), [
      '--record',
      '--method',
      'git-revert',
      '--commit',
      'aaaa1111',
    ])
    expect(content).toContain('已记录过同一回滚 / 恢复事件')
    expect(appendEvents).not.toHaveBeenCalled()
  })

  it('--record 成功 ⇒ 追加事件并打印台账行与试用期关联', async () => {
    const { content } = await recovery()(mkCtx(), [
      '--record',
      '--method',
      'git-revert',
      '--commit',
      'aaaa1111',
      '--revert-commit',
      'bbbb2222',
      '--reason',
      'regression',
    ])
    expect(buildManual).toHaveBeenCalledWith(
      {
        method: 'git-revert',
        commit: 'aaaa1111',
        revertCommitHash: 'bbbb2222',
        reason: 'regression',
      },
      probations,
    )
    expect(appendEvents).toHaveBeenCalledWith([manualEvent])
    expect(content).toContain('✅ 已记录 rollback：git-revert · aaaa1111bbbb2222')
    expect(content).toContain('台账: /home/me/.mipham/crsi/recovery.jsonl')
    expect(content).toContain('关联试用期：safe-coding')
  })

  it('--record 未匹配试用期 ⇒ 明确说按通用记录', async () => {
    buildManual.mockReturnValue({ ok: true, event: manualEvent })
    const { content } = await recovery()(mkCtx(), [
      '--record',
      '--method',
      'other',
      '--commit',
      'ffff9999',
      '--kind',
      'recovery',
      '--restored-to',
      'old-branch',
    ])
    expect(buildManual).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'other',
        commit: 'ffff9999',
        kind: 'recovery',
        restoredTo: 'old-branch',
      }),
      probations,
    )
    expect(content).toContain('未匹配到试用期台账')
  })

  it('台账不是普通文件 ⇒ 明说未写入，不印「台账: 路径」', async () => {
    appendEvents.mockReturnValue(false)
    const { content } = await recovery()(mkCtx(), [
      '--record',
      '--method',
      'git-revert',
      '--commit',
      'aaaa1111',
    ])
    expect(content).toContain('台账未写入')
    expect(content).not.toContain('台账: /home/me')
  })
})
