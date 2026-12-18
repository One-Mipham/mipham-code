/**
 * `/crsi handoff` 的 CLI 接线：参数预检、默认值、dry-run 与台账追加边界。
 * 核心逻辑在 test/core/crsi-handoff.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const resolveTarget = vi.fn()
const prepare = vi.fn()
const run = vi.fn()
const append = vi.fn()
const renderReport = vi.fn()
const renderPreview = vi.fn()
const handoffPath = vi.fn()

vi.mock('../../src/core/crsi-handoff', () => ({
  resolveHandoffTarget: (...a: unknown[]) => resolveTarget(...a),
  prepareHandoff: (...a: unknown[]) => prepare(...a),
  runHandoff: (...a: unknown[]) => run(...a),
  appendHandoffRecord: (...a: unknown[]) => append(...a),
  renderHandoffReport: (...a: unknown[]) => renderReport(...a),
  renderHandoffPreview: (...a: unknown[]) => renderPreview(...a),
  handoffPath: () => handoffPath(),
}))

const readProbations = vi.fn()
vi.mock('../../src/core/probation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/probation')>()),
  readProbations: (...a: unknown[]) => readProbations(...a),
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

const handoff = () => getCommand('/crsi handoff')!

beforeEach(() => {
  resolveTarget.mockReset().mockReturnValue({
    ok: true,
    filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
    content: 'body',
  })
  prepare.mockReset().mockReturnValue({ ok: true, prepared: { skillName: 'safe-coding' } })
  run.mockReset().mockResolvedValue({ pairs: [], aggregate: { verdict: 'inconclusive' } })
  append.mockReset().mockReturnValue(true)
  renderReport.mockReset().mockReturnValue('REPORT')
  renderPreview.mockReset().mockReturnValue('PREVIEW dry-run 调用 未写台账')
  handoffPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/handoffs.jsonl')
  readProbations
    .mockReset()
    .mockReturnValue([{ filePath: 'apps/cli/crsi-lessons.md', commitHash: 'abc123' }])
})

describe('/crsi handoff', () => {
  it('缺 --skill ⇒ 用法提示，不调用 prepare', async () => {
    const { content } = await handoff()(mkCtx(), [])
    expect(content).toContain('--skill')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('未知 skill ⇒ 明确错误，不调用 prepare', async () => {
    resolveTarget.mockReturnValue({ ok: false, error: '未找到 skill: nope' })
    const { content } = await handoff()(mkCtx(), ['--skill', 'nope'])
    expect(content).toContain('未找到')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('无 --since 且 probation 无 lessons 记录 ⇒ 报错且不 append', async () => {
    readProbations.mockReturnValue([
      { filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md', commitHash: 'x' },
    ])
    const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding'])
    expect(content).toContain('--since')
    expect(append).not.toHaveBeenCalled()
  })

  it('--dry-run ⇒ 只预览，不 run、不 append', async () => {
    const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding', '--dry-run'])
    expect(content).toContain('dry-run')
    expect(run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('默认 k=5、signals=3；成功后 append 并渲染报告', async () => {
    const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding'])
    expect(run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ k: 5 }),
    )
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ requested: 3 }))
    expect(append).toHaveBeenCalledTimes(1)
    expect(content).toContain('台账')
  })

  it('--ablate-lessons ⇒ 传给 prepareHandoff；缺省为 false', async () => {
    await handoff()(mkCtx(), ['--skill', 'safe-coding', '--ablate-lessons'])
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ ablateLessons: true }))
    prepare.mockClear()
    await handoff()(mkCtx(), ['--skill', 'safe-coding'])
    expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ ablateLessons: false }))
  })

  it('台账路径不是普通文件 ⇒ 明说未写入，不印「台账: 路径」', async () => {
    append.mockReturnValue(false)
    const { content } = await handoff()(mkCtx(), ['--skill', 'safe-coding'])
    expect(content).toContain('台账未写入')
  })

  it('eligible=0 的读数仍追加台账（错误才不追加）', async () => {
    run.mockResolvedValue({
      pairs: [],
      aggregate: { verdict: 'unmeasurable' },
      reason: 'no-eligible-signals',
    })
    await handoff()(mkCtx(), ['--skill', 'safe-coding'])
    expect(append).toHaveBeenCalledTimes(1)
  })
})
