/**
 * `/crsi prior-ablation` 的 CLI 接线：参数预检、默认值、dry-run 与台账追加边界。
 * 核心逻辑在 test/core/crsi-proposer-ablation.test.ts；这里只钉命令面。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const prepare = vi.fn()
const run = vi.fn()
const append = vi.fn()
const renderReport = vi.fn()
const renderPreview = vi.fn()
const ledgerPath = vi.fn()

vi.mock('../../src/core/crsi-proposer-ablation', () => ({
  prepareProposerAblation: (...a: unknown[]) => prepare(...a),
  runProposerAblation: (...a: unknown[]) => run(...a),
  appendProposerAblationRecord: (...a: unknown[]) => append(...a),
  renderProposerAblationReport: (...a: unknown[]) => renderReport(...a),
  renderProposerAblationPreview: (...a: unknown[]) => renderPreview(...a),
  proposerAblationPath: () => ledgerPath(),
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

const ablate = () => getCommand('/crsi prior-ablation')!

beforeEach(() => {
  prepare.mockReset().mockReturnValue({
    ok: true,
    prepared: {
      skillName: 'tdd',
      ablateBlocks: ['sim', 'direction', 'failureTraces', 'failureMap', 'peerMemory', 'rubrics'],
    },
  })
  run.mockReset().mockResolvedValue({ pairs: [], aggregate: { verdict: 'inconclusive' } })
  append.mockReset().mockReturnValue(true)
  renderReport.mockReset().mockReturnValue('REPORT')
  renderPreview.mockReset().mockReturnValue('PREVIEW dry-run 未调用 LLM')
  ledgerPath.mockReset().mockReturnValue('/home/me/.mipham/crsi/prior-ablations.jsonl')
})

describe('/crsi prior-ablation', () => {
  it('缺 --skill ⇒ 用法提示，不调用 prepare', async () => {
    const { content } = await ablate()(mkCtx(), [])
    expect(content).toContain('--skill')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('未知块名 ⇒ 报错，不调用 prepare', async () => {
    const { content } = await ablate()(mkCtx(), ['--skill', 'tdd', '--blocks', 'nope'])
    expect(content).toContain('nope')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('prepare 失败 ⇒ 明确错误，不 run、不 append', async () => {
    prepare.mockReturnValue({ ok: false, error: '未找到 skill: nope' })
    const { content } = await ablate()(mkCtx(), ['--skill', 'nope'])
    expect(content).toContain('未找到')
    expect(run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('--dry-run ⇒ 只预览，不 run、不 append', async () => {
    const { content } = await ablate()(mkCtx(), ['--skill', 'tdd', '--dry-run'])
    expect(content).toContain('dry-run')
    expect(renderPreview).toHaveBeenCalledWith(expect.anything(), 5)
    expect(run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('默认 k=5、signals=3、全部先验块；成功后 append 并渲染报告', async () => {
    const { content } = await ablate()(mkCtx(), ['--skill', 'tdd'])
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        skillName: 'tdd',
        requested: 3,
        blocks: [
          'sim',
          'direction',
          'failureTraces',
          'failureMap',
          'peerMemory',
          'rubrics',
          'errorBook',
          'gapBoard',
        ],
      }),
    )
    expect(run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ k: 5 }),
    )
    expect(append).toHaveBeenCalledTimes(1)
    expect(content).toContain('REPORT')
    expect(content).toContain('台账: /home/me/.mipham/crsi/prior-ablations.jsonl')
  })

  it('--blocks 传子集、--k / --signals / --budget 透传', async () => {
    await ablate()(mkCtx(), [
      '--skill',
      'tdd',
      '--blocks',
      'rubrics,failureMap',
      '--k',
      '3',
      '--signals',
      '2',
      '--budget',
      '500',
    ])
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ requested: 2, blocks: ['failureMap', 'rubrics'] }),
    )
    expect(run).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ k: 3, budget: 500 }),
    )
  })

  it('台账路径不是普通文件 ⇒ 明说未写入，不印「台账: 路径」', async () => {
    append.mockReturnValue(false)
    const { content } = await ablate()(mkCtx(), ['--skill', 'tdd'])
    expect(content).toContain('台账未写入')
    expect(content).not.toContain('台账: /home/me')
  })
})
