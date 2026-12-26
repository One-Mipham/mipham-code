/**
 * `/crsi validity` 的 CLI 接线：只读报告、--sync、--validate / --invalidate / --supersede
 * 的参数预检、台账写入边界。核心逻辑在 test/core/crsi-validity.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const buildReport = vi.fn()
const renderReport = vi.fn()
const renderStats = vi.fn()
const resolve = vi.fn()
const sync = vi.fn()
const appendEvents = vi.fn()
const vPath = vi.fn()

vi.mock('../../src/core/crsi-validity', () => ({
  buildRetainedValidity: (...a: unknown[]) => buildReport(...a),
  formatValidityRow: (r: { kind: string; id: string }) => `ROW:${r.kind}:${r.id}`,
  renderValidityReport: (...a: unknown[]) => renderReport(...a),
  renderValidityStats: (...a: unknown[]) => renderStats(...a),
  resolveEntitySelector: (...a: unknown[]) => resolve(...a),
  syncValidity: (...a: unknown[]) => sync(...a),
}))

vi.mock('../../src/core/crsi-validity-events', () => ({
  appendValidityEvents: (...a: unknown[]) => appendEvents(...a),
  validityPath: () => vPath(),
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = () => ({}) as unknown
const validity = () => getCommand('/crsi validity')!

const lessonRow = {
  kind: 'lesson' as const,
  id: 'abcdef0123456789abcdef0123456789',
  title: 'demo: lesson A',
  inLibrary: true,
  current: true,
  intervals: [],
  validFrom: '2026-12-01T00:00:00.000Z',
  lastValidatedAt: '2026-12-10T00:00:00.000Z',
}
const ruleRow = {
  kind: 'rule' as const,
  id: 'managed-tool-params-dangerous-commands',
  title: 'Bash',
  inLibrary: true,
  current: true,
  intervals: [],
}
const rubricRow = {
  kind: 'rubric' as const,
  id: 'rubric-abcdef123456',
  title: 'behaviour',
  inLibrary: true,
  current: true,
  intervals: [],
}

beforeEach(() => {
  buildReport.mockReset().mockReturnValue({
    rows: [lessonRow, ruleRow, rubricRow],
    summary: {
      current: { lesson: 1, rule: 1, rubric: 1 },
      history: { lesson: 0, rule: 0, rubric: 0 },
      superseded: 0,
      validated: 0,
      total: 3,
    },
  })
  renderReport.mockReset().mockReturnValue('REPORT')
  renderStats.mockReset().mockReturnValue('STATS')
  resolve.mockReset()
  sync.mockReset().mockReturnValue({ reported: 2, observed: 2, invalidated: 0, written: true })
  appendEvents.mockReset().mockReturnValue(true)
  vPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/validity.jsonl')
})

describe('/crsi validity', () => {
  it('默认只读报告：不写台账、不调用 resolve', async () => {
    const { content } = await validity()(mkCtx(), [])
    expect(content).toBe('REPORT')
    expect(buildReport).toHaveBeenCalledWith(
      expect.objectContaining({ lessonsContent: expect.any(String) }),
    )
    expect(appendEvents).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('--sync ⇒ 调 syncValidity 并打印计数与台账行', async () => {
    const { content } = await validity()(mkCtx(), ['--sync'])
    expect(sync).toHaveBeenCalledWith(
      expect.objectContaining({ lessonsContent: expect.any(String) }),
      expect.objectContaining({ now: expect.any(String) }),
    )
    expect(content).toContain('observed 2 · invalidated 0')
    expect(content).toContain('台账: /home/me/.mipham/crsi/validity.jsonl')
    expect(content).toContain('REPORT')
  })

  it('--validate 缺 id ⇒ 用法；有效 id ⇒ 追加 validated 事件并回显', async () => {
    expect((await validity()(mkCtx(), ['--validate'])).content).toContain('--validate')
    expect(appendEvents).not.toHaveBeenCalled()

    resolve.mockReturnValue({ ok: true, row: lessonRow })
    const { content } = await validity()(mkCtx(), ['--validate', 'abcdef01'])
    expect(resolve).toHaveBeenCalledWith(expect.any(Array), 'abcdef01')
    expect(appendEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'lesson',
        id: lessonRow.id,
        title: 'demo: lesson A',
        event: 'validated',
        at: expect.any(String),
      }),
    ])
    expect(content).toContain('已记录验证')
    expect(content).toContain(`ROW:lesson:${lessonRow.id}`)
  })

  it('--validate 选择器未命中 ⇒ 报错，不写台账', async () => {
    resolve.mockReturnValue({ ok: false, error: '未找到实体：nope' })
    const { content } = await validity()(mkCtx(), ['--validate', 'nope'])
    expect(content).toContain('未找到实体')
    expect(appendEvents).not.toHaveBeenCalled()
  })

  it('--invalidate ⇒ 追加 invalidated 事件（可带 --reason）；规则留在库里时给 enabled 提示', async () => {
    resolve.mockReturnValue({ ok: true, row: ruleRow })
    const { content } = await validity()(mkCtx(), [
      '--invalidate',
      'rule:managed',
      '--reason',
      'stale',
      'rule',
    ])
    expect(appendEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'rule',
        id: ruleRow.id,
        event: 'invalidated',
        reason: 'stale rule',
      }),
    ])
    expect(content).toContain('已作废')
    expect(content).toContain('MANAGED_RULES')
  })

  it('--invalidate 已关闭实体 ⇒ 拒绝，不重复追加', async () => {
    resolve.mockReturnValue({ ok: true, row: { ...rubricRow, current: false } })
    const { content } = await validity()(mkCtx(), ['--invalidate', 'rubric-abcdef'])
    expect(content).toContain('已关闭')
    expect(appendEvents).not.toHaveBeenCalled()
  })

  it('--supersede 缺 --by ⇒ 用法；成功 ⇒ supersededBy 写新实体 id；同一实体拒绝', async () => {
    expect((await validity()(mkCtx(), ['--supersede', 'old'])).content).toContain('--by')
    expect(appendEvents).not.toHaveBeenCalled()

    resolve.mockReturnValueOnce({ ok: true, row: rubricRow })
    resolve.mockReturnValueOnce({ ok: true, row: lessonRow })
    const { content } = await validity()(mkCtx(), [
      '--supersede',
      'rubric-abcdef',
      '--by',
      'abcdef01',
      '--reason',
      'merged into lesson',
    ])
    expect(resolve).toHaveBeenNthCalledWith(2, expect.any(Array), 'abcdef01')
    expect(appendEvents).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'rubric',
        id: rubricRow.id,
        event: 'superseded',
        supersededBy: lessonRow.id,
        reason: 'merged into lesson',
      }),
    ])
    expect(content).toContain('已记录取代')

    resolve.mockReset()
    resolve.mockReturnValueOnce({ ok: true, row: rubricRow })
    resolve.mockReturnValueOnce({ ok: true, row: rubricRow })
    const same = await validity()(mkCtx(), [
      '--supersede',
      'rubric-abcdef',
      '--by',
      'rubric-abcdef',
    ])
    expect(same.content).toContain('不能是同一实体')
  })

  it('台账不是普通文件 ⇒ 明说未写入，不印「台账: 路径」', async () => {
    appendEvents.mockReturnValue(false)
    resolve.mockReturnValue({ ok: true, row: lessonRow })
    const { content } = await validity()(mkCtx(), ['--validate', 'abcdef01'])
    expect(content).toContain('台账未写入')
    expect(content).not.toContain('台账: /home/me')

    sync.mockReturnValue({ reported: 1, observed: 1, invalidated: 0, written: false })
    const synced = await validity()(mkCtx(), ['--sync'])
    expect(synced.content).toContain('台账未写入')
  })
})
