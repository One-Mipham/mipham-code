import { describe, it, expect, vi, beforeEach } from 'vitest'

const factory = vi.fn()
const runEval = vi.fn()
vi.mock('../../src/core/crsi-engine-eval', () => ({
  createEngineLoopFactory: (...a: unknown[]) => factory(...a),
  runEngineEval: (...a: unknown[]) => runEval(...a),
  formatEngineEvalReport: (report: { score: number }, label: string) => [
    `### ${label}`,
    `score=${report.score}`,
  ],
}))

const { getCommand } = (await import('../../src/ui/commands')) as unknown as {
  getCommand: (
    name: string,
  ) => ((ctx: unknown, args: string[]) => Promise<{ content: string }>) | undefined
}

const registry = { marker: 'registry' }
const tools = new Map()
const llm = { marker: 'llm' }
const ruleEngine = { marker: 'rule' }
const constitutionLoader = { marker: 'constitution' }
const sentinelFactory = () => 'engine-sentinel'

const mkCtx = () =>
  ({
    engine: {
      getContext: () => ({ getSystemPrompt: () => 'HOST PROMPT' }),
      getTools: () => tools,
      getRegistry: () => registry,
      getLlm: () => llm,
      getRuleEngine: () => ruleEngine,
      getConstitutionLoader: () => constitutionLoader,
    },
    skillsLoader: { get: () => ({ body: 'SKILL BODY' }) },
  }) as unknown

beforeEach(() => {
  factory.mockReset()
  runEval.mockReset()
  factory.mockReturnValue(sentinelFactory)
  runEval.mockResolvedValue({
    total: 1,
    passed: 1,
    score: 100,
    measurable: true,
    results: [],
    toolCalls: 2,
    durationMs: 3,
  })
})

describe('/crsi bench --engine', () => {
  it('wires the live engine prompt/tools/registry and skill text into the engine-eval factory', async () => {
    const cmd = getCommand('/crsi bench')!
    const res = await cmd(mkCtx(), ['--engine', '--skill', 'safe-coding'])
    // P0-1: off（不注入 skill）vs on（注入 skill）两臂各建一次 factory。
    expect(factory).toHaveBeenCalledTimes(2)
    expect(factory.mock.calls[0]![0]).toEqual({
      baseSystemPrompt: 'HOST PROMPT',
      tools,
      registry,
      llm,
      ruleEngine,
      constitutionLoader,
    })
    expect(factory).toHaveBeenCalledWith({
      baseSystemPrompt: 'HOST PROMPT',
      skillText: 'SKILL BODY',
      tools,
      registry,
      llm,
      ruleEngine,
      constitutionLoader,
    })
    const evalArg = runEval.mock.calls[0]![0] as {
      tasks: Array<{ skill?: string }>
      createEngine: unknown
    }
    expect(evalArg.tasks.length).toBeGreaterThan(0)
    expect(evalArg.tasks.every((t) => t.skill === 'safe-coding')).toBe(true)
    expect(evalArg.createEngine).toBe(sentinelFactory)
    expect(res.content).toContain('QueryEngine + 真实工具')
    expect(res.content).toContain('skill: safe-coding')
    expect(res.content).toContain('score=100')
    expect(res.content).toContain('已写入改进台账')
  })

  it('runs unbound gate tasks with no skillText when no --skill is given', async () => {
    const cmd = getCommand('/crsi bench')!
    const res = await cmd(mkCtx(), ['--engine'])
    const opts = factory.mock.calls[0]![0] as Record<string, unknown>
    expect('skillText' in opts).toBe(false)
    const tasks = (runEval.mock.calls[0]![0] as { tasks: Array<{ skill?: string }> }).tasks
    expect(tasks.length).toBeGreaterThan(0)
    expect(tasks.every((t) => t.skill === undefined)).toBe(true)
    expect(res.content).toContain('无 skill')
  })

  it('reports missing skill without invoking the evaluator', async () => {
    const cmd = getCommand('/crsi bench')!
    const res = await cmd(
      {
        engine: { getLlm: () => llm, getRegistry: () => registry },
        skillsLoader: { get: () => undefined },
      } as unknown,
      ['--engine', '--skill', 'nope'],
    )
    expect(res.content).toContain('未找到 skill: nope')
    expect(factory).not.toHaveBeenCalled()
    expect(runEval).not.toHaveBeenCalled()
  })
})
