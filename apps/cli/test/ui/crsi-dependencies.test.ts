/**
 * `/crsi dependencies` 的 CLI 接线：只读报告、--sync、--rebaseline 参数预检与
 * 台账写入边界。核心逻辑在 test/core/crsi-dependencies.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const buildReport = vi.fn()
const dPath = vi.fn()
const findRoot = vi.fn()
const rebaseline = vi.fn()
const renderReport = vi.fn()
const renderStats = vi.fn()
const sync = vi.fn()

vi.mock('../../src/core/crsi-dependencies', () => ({
  buildDependencyReport: (...a: unknown[]) => buildReport(...a),
  dependencySnapshotsPath: () => dPath(),
  findDependencyRepoRoot: (...a: unknown[]) => findRoot(...a),
  rebaselineDependency: (...a: unknown[]) => rebaseline(...a),
  renderDependencyReport: (...a: unknown[]) => renderReport(...a),
  renderDependencyStats: (...a: unknown[]) => renderStats(...a),
  syncDependencySnapshots: (...a: unknown[]) => sync(...a),
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = () => ({}) as unknown
const dependencies = () => getCommand('/crsi dependencies')!

beforeEach(() => {
  buildReport.mockReset().mockReturnValue({ rows: [], summary: {} })
  dPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/dependency-snapshots.jsonl')
  findRoot.mockReset().mockReturnValue('/repo')
  rebaseline.mockReset().mockReturnValue({
    ok: true,
    snapshot: {
      at: '2026-12-27T00:00:00.000Z',
      entityKind: 'rubric',
      entityId: 'rubric-aaaa1111bbbb',
      title: 'demo',
      deps: [],
    },
  })
  renderReport.mockReset().mockReturnValue('DEPENDENCY_REPORT')
  renderStats.mockReset().mockReturnValue('DEPENDENCY_STATS')
  sync.mockReset().mockReturnValue({
    observed: 2,
    unchanged: 0,
    changed: 0,
    untracked: 1,
    missingSkill: 0,
    written: true,
  })
})

describe('/crsi dependencies', () => {
  it('默认只读报告：读当前仓库依赖图、不写台账、不调 sync / rebaseline', async () => {
    const { content } = await dependencies()(mkCtx(), [])
    expect(content).toBe('DEPENDENCY_REPORT')
    expect(buildReport).toHaveBeenCalledWith({ root: '/repo' })
    expect(sync).not.toHaveBeenCalled()
    expect(rebaseline).not.toHaveBeenCalled()
  })

  it('仓库根找不到时回退 cwd 传给 buildDependencyReport', async () => {
    findRoot.mockReturnValue(null)
    await dependencies()(mkCtx(), [])
    expect(buildReport).toHaveBeenCalledWith({ root: expect.any(String) })
  })

  it('--sync ⇒ 调 syncDependencySnapshots 并打印计数、台账行与报告', async () => {
    const { content } = await dependencies()(mkCtx(), ['--sync'])
    expect(sync).toHaveBeenCalledWith({ root: '/repo' })
    expect(content).toContain(
      '依赖基线同步：新建 2 · 一致 0 · 依赖已变待复验 0 · 无依赖 1 · skill 缺失 0',
    )
    expect(content).toContain('台账: /home/me/.mipham/crsi/dependency-snapshots.jsonl')
    expect(content).toContain('DEPENDENCY_REPORT')
    expect(buildReport).toHaveBeenCalledWith({ root: '/repo' })
  })

  it('--sync 台账未写入 ⇒ 明确提示且仍渲染报告', async () => {
    sync.mockReturnValue({
      observed: 1,
      unchanged: 0,
      changed: 0,
      untracked: 0,
      missingSkill: 0,
      written: false,
    })
    const { content } = await dependencies()(mkCtx(), ['--sync'])
    expect(content).toContain('台账未写入')
    expect(content).toContain('DEPENDENCY_REPORT')
  })

  it('--rebaseline 缺 selector / 后接 flag ⇒ 用法，不调用 rebaseline', async () => {
    expect((await dependencies()(mkCtx(), ['--rebaseline'])).content).toContain('--rebaseline')
    expect((await dependencies()(mkCtx(), ['--rebaseline', '--reason', 'x'])).content).toContain(
      '--rebaseline',
    )
    expect(rebaseline).not.toHaveBeenCalled()
  })

  it('--rebaseline 成功 ⇒ 传 selector/root/reason，打印基线与报告', async () => {
    const { content } = await dependencies()(mkCtx(), [
      '--rebaseline',
      'rubric:aaaa1111',
      '--reason',
      '人工复验',
      '通过',
    ])
    expect(rebaseline).toHaveBeenCalledWith(
      'rubric:aaaa1111',
      { root: '/repo' },
      { reason: '人工复验 通过' },
    )
    expect(content).toContain('已重建依赖基线：rubric:rubric-aaaa1111bbbb')
    expect(content).toContain('台账: /home/me/.mipham/crsi/dependency-snapshots.jsonl')
    expect(content).toContain('DEPENDENCY_REPORT')
  })

  it('--rebaseline 无 reason ⇒ 不传 reason 键', async () => {
    await dependencies()(mkCtx(), ['--rebaseline', 'rubric-aaaa1111bbbb'])
    expect(rebaseline).toHaveBeenCalledWith('rubric-aaaa1111bbbb', { root: '/repo' }, {})
  })

  it('--rebaseline 失败 ⇒ 报错，不渲染报告', async () => {
    rebaseline.mockReturnValue({ ok: false, error: '未找到实体：nope' })
    const { content } = await dependencies()(mkCtx(), ['--rebaseline', 'nope'])
    expect(content).toBe('❌ 未找到实体：nope')
    expect(renderReport).not.toHaveBeenCalled()
  })
})
