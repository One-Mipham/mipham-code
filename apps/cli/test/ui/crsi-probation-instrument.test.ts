/**
 * 仪器钉住的**落点**：手工 `/crsi modify` 的测量必须把「模型 + 任务电池摘要」
 * 交给待批试用期，否则观察窗根本没有可比较的仪器身份（新字段永远是缺席）。
 *
 * 与 `crsi-bench-capture.test.ts` 分居两侧：那边钉结算（bench → settle），
 * 这边钉开窗（modify 测量 → setPendingProbation）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  setPendingProbation: vi.fn(),
  runCrsiModification: vi.fn(),
  measure: vi.fn(),
}))

vi.mock('../../src/core/crsi-modify', () => ({
  runCrsiModification: h.runCrsiModification,
  approvePending: vi.fn(),
  rejectPending: vi.fn(),
  hasPending: vi.fn(() => false),
  setPendingProbation: h.setPendingProbation,
  setPendingDecisionTarget: vi.fn(),
  proposalDecisionId: vi.fn(() => 'proposal:test'),
}))

vi.mock('../../src/core/task-performance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/task-performance')>()),
  measureSkillDeltaRepeated: h.measure,
}))

vi.mock('../../src/core/crsi-cascade', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/crsi-cascade')>()
  return {
    ...actual,
    measureSkillDeltaCascaded: async (llm: unknown, proposal: unknown) => {
      const sample = await h.measure(llm, proposal)
      const screen = {
        skillName: 'safe-coding',
        seed: 0,
        taskIds: ['perf-safe-parse-positive', 'perf-safe-parse-int'],
        passed: true,
        taskOutcomes: [],
        durationMs: 0,
      }
      return sample ? { kind: 'measured', screen, sample } : { kind: 'unmeasured', screen }
    },
  }
})

vi.mock('../../src/core/improvement-track', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/improvement-track')>()),
  appendImprovement: vi.fn(),
  setPendingVerdict: vi.fn(),
  readImprovements: vi.fn(() => []),
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const SAMPLE = { skillName: 'safe-coding', baselineScores: [50, 50, 50], postScores: [57, 57, 57] }

/** 注册表暴露 active model；`getLlm` 缺席 = 量的是注册表本身。 */
const mkCtx = (llm: unknown = undefined) =>
  ({
    engine: {
      getLlm: () => llm,
      getRegistry: () => ({ getActiveModel: () => 'model-x' }),
    },
  }) as unknown

beforeEach(() => {
  h.setPendingProbation.mockReset()
  h.runCrsiModification.mockReset().mockResolvedValue({
    phase: 'passed',
    applied: true,
    diff: 'DIFF',
  })
  h.measure.mockReset().mockResolvedValue(SAMPLE)
})

describe('手工 modify 的开窗仪器', () => {
  it('测量成功后把模型与电池摘要交给待批试用期', async () => {
    await getCommand('/crsi modify')!(mkCtx(), ['改动说明', 'a.ts', 'x'])

    expect(h.setPendingProbation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        skillName: 'safe-coding',
        model: 'model-x',
        batteryDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
        judge: expect.stringMatching(/^judge\/\d+$/),
      }),
    )
  })

  it('测量样本带各臂模型 ⇒ 开窗钉的是该模型（优先于注册表当前模型）', async () => {
    h.measure.mockResolvedValue({
      ...SAMPLE,
      baselineModel: 'arm-pinned',
      postModel: 'arm-pinned',
    })
    await getCommand('/crsi modify')!(mkCtx(), ['改动说明', 'a.ts', 'x'])
    expect(h.setPendingProbation).toHaveBeenLastCalledWith(
      expect.objectContaining({ model: 'arm-pinned' }),
    )
  })

  it('挂载自定义 llm ⇒ 模型记为缺席，不拿注册表当前模型冒充', async () => {
    await getCommand('/crsi modify')!(mkCtx({ chat: async () => '' }), ['改动说明', 'a.ts', 'x'])

    const arg = h.setPendingProbation.mock.calls.at(-1)?.[0] as Record<string, unknown>
    expect('model' in arg).toBe(false)
    expect(arg.batteryDigest).toMatch(/^[0-9a-f]{16}$/)
  })
})
