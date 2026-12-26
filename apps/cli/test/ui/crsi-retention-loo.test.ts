/**
 * `/crsi retention-loo` 的 CLI 接线：参数预检、默认值、dry-run 与台账追加边界。
 * 核心逻辑在 test/core/crsi-retention-loo.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const prepare = vi.fn()
const run = vi.fn()
const append = vi.fn()
const renderReport = vi.fn()
const renderPreview = vi.fn()
const ledgerPath = vi.fn()

vi.mock('../../src/core/crsi-retention-loo', () => ({
  prepareRetentionLoo: (...a: unknown[]) => prepare(...a),
  runRetentionLoo: (...a: unknown[]) => run(...a),
  appendRetentionLooRecord: (...a: unknown[]) => append(...a),
  renderRetentionLooReport: (...a: unknown[]) => renderReport(...a),
  renderRetentionLooPreview: (...a: unknown[]) => renderPreview(...a),
  retentionLooPath: () => ledgerPath(),
  readRetentionLooRecords: () => [],
  summarizeRetentionLoo: () => ({ runs: 0, summary: {} }),
  renderRetentionLooStatsSummary: () => 'STATS',
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const mkCtx = () =>
  ({
    engine: {
      getLlm: () => ({ chat: async () => '' }),
      getRegistry: () => ({ chat: async () => '' }),
    },
  }) as unknown

const loo = () => getCommand('/crsi retention-loo')!

beforeEach(() => {
  prepare.mockReset().mockReturnValue({
    ok: true,
    prepared: { skillName: undefined },
  })
  run.mockReset().mockResolvedValue({
    rules: [],
    lessons: [],
    summary: { rules: {}, lessons: {}, total: {} },
    tokens: { accounting: 'none', total: null },
  })
  append.mockReset().mockReturnValue(true)
  renderReport.mockReset().mockReturnValue('REPORT')
  renderPreview.mockReset().mockReturnValue('PREVIEW dry-run 未调用 LLM')
  ledgerPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/retention-loo.jsonl')
})

describe('/crsi retention-loo', () => {
  it('--skill 缺值 ⇒ 用法提示，不调用 prepare', async () => {
    const { content } = await loo()(mkCtx(), ['--skill'])
    expect(content).toContain('--skill')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('prepare 失败 ⇒ 明确错误，不 run、不 append', async () => {
    prepare.mockReturnValue({ ok: false, error: '未找到 skill: nope' })
    const { content } = await loo()(mkCtx(), ['--skill', 'nope'])
    expect(content).toContain('未找到')
    expect(run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('--dry-run ⇒ 只预览，不 run、不 append；默认 k=3', async () => {
    const { content } = await loo()(mkCtx(), ['--dry-run'])
    expect(content).toContain('dry-run')
    expect(renderPreview).toHaveBeenCalledWith(expect.anything(), 3)
    expect(prepare).toHaveBeenCalledWith(
      expect.not.objectContaining({ skillName: expect.anything() }),
    )
    expect(run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('不传 --skill：只跑规则确定性检验路径；成功后 append 并渲染报告', async () => {
    const { content } = await loo()(mkCtx(), [])
    expect(prepare).toHaveBeenCalledWith(
      expect.not.objectContaining({ skillName: expect.anything() }),
    )
    expect(run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ k: 3 }),
    )
    expect(append).toHaveBeenCalledTimes(1)
    expect(content).toContain('REPORT')
    expect(content).toContain('台账: /home/me/.mipham/crsi/retention-loo.jsonl')
  })

  it('--skill / --k / --max-lessons / --budget 透传', async () => {
    await loo()(mkCtx(), ['--skill', 'demo', '--k', '5', '--max-lessons', '2', '--budget', '500'])
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ skillName: 'demo', maxLessons: 2 }),
    )
    expect(run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ k: 5, budget: 500 }),
    )
  })

  it('台账路径不是普通文件 ⇒ 明说未写入，不印「台账: 路径」', async () => {
    append.mockReturnValue(false)
    const { content } = await loo()(mkCtx(), [])
    expect(content).toContain('台账未写入')
    expect(content).not.toContain('台账: /home/me')
  })
})
