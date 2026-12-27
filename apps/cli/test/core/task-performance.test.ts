import { describe, it, expect } from 'vitest'
import type { Llm } from '../../src/providers/llm'
import type { ChatRequest } from '../../src/providers/registry'
import {
  loadPerformanceTasks,
  judgeGeneratedCode,
  stripCodeFences,
  runTaskPerformance,
  measureSkillDelta,
  measureSkillDeltaRepeated,
  countEmptySolutionPasses,
  runNullModelCheck,
  classifyTaskResult,
  composeFailureComposition,
  mergeFailureCompositions,
  composeFailureDigest,
  composeFailureTraces,
  classifyJudgeExecError,
  sanitizeFailureTraceOutput,
  sanitizeFailureTraceDetail,
  FAILURE_TRACE_MAX_OUTPUT_CHARS,
  renderTaskPrompt,
  judgeTaskAnswer,
  taskOraclePasses,
  abbaArmPlan,
} from '../../src/core/task-performance'
import type {
  GenerateTask,
  PerformanceTask,
  TaskPerformanceResult,
} from '../../src/core/task-performance'

/** 按真正发给模型的提示词找题（select 会渲染可见测试与候选）。 */
function findTaskByPrompt(prompt: string): PerformanceTask | undefined {
  return loadPerformanceTasks().find((t) => renderTaskPrompt(t) === prompt)
}

/** 该题的正确作答：generate 是参考解，select 是正确 label。 */
function oracleAnswer(task: PerformanceTask | undefined): string {
  if (!task) return ''
  return task.kind === 'select' ? task.correct : task.oracleCode
}

/** 按请求里的 prompt 返回该题的手写参考解 —— 让「答对全部题」与电池大小解耦。 */
function oracleForRequest(req: ChatRequest): string {
  const prompt = String(req.messages[0]?.content ?? '')
  return oracleAnswer(findTaskByPrompt(prompt))
}

const SAFE_COUNT = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding').length
const UNTAGGED_COUNT = loadPerformanceTasks().filter((t) => t.skill === undefined).length

describe('loadPerformanceTasks', () => {
  it('加载至少 1 个字段完整的任务', () => {
    const tasks = loadPerformanceTasks()
    expect(tasks.length).toBeGreaterThanOrEqual(1)
    for (const t of tasks) {
      expect(typeof t.id).toBe('string')
      expect(
        t.category === 'test-driven' || t.category === 'bug-fix' || t.category === 'judgment',
      ).toBe(true)
      expect(typeof t.prompt).toBe('string')
      expect(typeof t.testCode).toBe('string')
    }
  })

  it('任务 id 唯一', () => {
    const tasks = loadPerformanceTasks()
    const ids = tasks.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('safe-coding 任务带 skill 字段', () => {
    const tasks = loadPerformanceTasks()
    const safe = tasks.find((t) => t.id === 'perf-safe-parse-positive')
    expect(safe).toBeDefined()
    expect(safe?.skill).toBe('safe-coding')
  })
})

describe('judgeGeneratedCode', () => {
  it('通过：解法满足冻结测试', () => {
    const solution = 'export function double(x: number): number { return x * 2 }'
    const test =
      "import { test, expect } from 'bun:test'\nimport { double } from './solution'\ntest('double', () => { expect(double(2)).toBe(4) })"
    const verdict = judgeGeneratedCode(test, solution)
    expect(verdict.passed).toBe(true)
  })

  it('失败：解法错误', () => {
    const solution = 'export function double(x: number): number { return x }'
    const test =
      "import { test, expect } from 'bun:test'\nimport { double } from './solution'\ntest('double', () => { expect(double(2)).toBe(4) })"
    const verdict = judgeGeneratedCode(test, solution)
    expect(verdict.passed).toBe(false)
    expect(verdict.failureClass).toBe('assertion')
  })

  it('超时：死循环被 timeout 杀掉，仍归为 timeout（内容失败读数单列）', () => {
    const solution = 'export function hang(): number { while (true) {} return 1 }'
    const test =
      "import { test, expect } from 'bun:test'\nimport { hang } from './solution'\ntest('hang', () => { expect(hang()).toBe(1) })"
    const verdict = judgeGeneratedCode(test, solution, { timeoutMs: 1000 })
    expect(verdict.passed).toBe(false)
    expect(verdict.failureClass).toBe('timeout')
    expect(verdict.detail).toContain('判题超时')
  })
})

describe('判题器崩溃/超时分类（A4 / K2）', () => {
  const task = (): PerformanceTask => ({
    id: 't-judge',
    category: 'test-driven',
    prompt: 'write f',
    testCode:
      "import { test, expect } from 'bun:test'\nimport { f } from './solution'\ntest('f', () => { expect(f()).toBe(1) })",
    oracleCode: 'export function f(): number { return 1 }',
  })

  it('classifyJudgeExecError：超时优先于其他分类', () => {
    expect(
      classifyJudgeExecError(
        {
          code: 'ETIMEDOUT',
          status: null,
          signal: 'SIGTERM',
          message: 'spawnSync /bin/sh ETIMEDOUT',
        },
        '',
      ),
    ).toBe('timeout')
    expect(classifyJudgeExecError({ status: null, message: 'x ETIMEDOUT' }, '')).toBe('timeout')
  })

  it('classifyJudgeExecError：spawn/基础设施故障（ENOENT/EACCES/ENOBUFS、无退出码、127 not found）', () => {
    expect(classifyJudgeExecError({ code: 'ENOENT', status: null }, '')).toBe('infrastructure')
    expect(classifyJudgeExecError({ code: 'EACCES' }, '')).toBe('infrastructure')
    expect(classifyJudgeExecError({ code: 'ENOBUFS' }, '')).toBe('infrastructure')
    expect(classifyJudgeExecError({ status: null, signal: 'SIGSEGV' }, '')).toBe('infrastructure')
    expect(classifyJudgeExecError({ status: undefined }, '')).toBe('infrastructure')
    expect(classifyJudgeExecError({ status: 127 }, '/bin/sh: 1: bun: not found')).toBe(
      'infrastructure',
    )
    expect(classifyJudgeExecError({ status: 127 }, "'bun' is not recognized as a command")).toBe(
      'infrastructure',
    )
  })

  it('classifyJudgeExecError：普通非零退出 / 无信息默认算断言失败（不掩蔽模型自毁）', () => {
    expect(classifyJudgeExecError({ status: 1, signal: null }, 'Expected 4, received 2')).toBe(
      'assertion',
    )
    expect(classifyJudgeExecError({ status: 127 }, 'custom exit')).toBe('assertion')
    // 没有任何退出码信息的错误未知 ⇒ 归基础设施故障（不确定 ≠ 模型答错）
    expect(classifyJudgeExecError(null, '')).toBe('infrastructure')
  })

  it('judgeGeneratedCode：找不到判题命令 ⇒ infrastructure（不是答错）', () => {
    const code = 'export function f(): number { return 1 }'
    const test =
      "import { test, expect } from 'bun:test'\nimport { f } from './solution'\ntest('f', () => { expect(f()).toBe(1) })"
    const savedPath = process.env.PATH
    process.env.PATH = '/nonexistent-mipham-judge-path'
    try {
      const verdict = judgeGeneratedCode(test, code)
      expect(verdict.passed).toBe(false)
      expect(verdict.failureClass).toBe('infrastructure')
      expect(verdict.detail).toContain('判题器故障')
    } finally {
      process.env.PATH = savedPath
    }
  })

  it('runTaskPerformance：判题超时仍计答错（scored），带 judgeTimeout 与计数', async () => {
    const llm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: 'export function f(): number { while (true) {} }' }
      },
    }
    const r = await runTaskPerformance(llm, { tasks: [task()], timeoutMs: 1000 })
    expect(r.results[0]!.passed).toBe(false)
    expect(r.results[0]!.judgeTimeout).toBe(true)
    expect(r.results[0]!.judgeError).toBeUndefined()
    expect(r.results[0]!.uncertain).toBeUndefined()
    expect(r.judgeTimeouts).toBe(1)
    expect(r.judgeErrors).toBeUndefined()
    expect(r.score).toBe(0)
    expect(r.measurable).toBe(true)
    // gate 失败仍保留失败轨迹（超时是内容失败，可作为模型输出的证据）
    expect(r.results[0]!.failureTrace).toContain('while (true)')
  })

  it('runTaskPerformance：判题器故障 ⇒ 记未测（uncertain + judgeError），不进分母/无轨迹', async () => {
    const llm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: 'export function f(): number { return 1 }' }
      },
    }
    const savedPath = process.env.PATH
    process.env.PATH = '/nonexistent-mipham-judge-path'
    try {
      const r = await runTaskPerformance(llm, { tasks: [task()] })
      expect(r.results[0]!.passed).toBe(false)
      expect(r.results[0]!.judgeError).toBe(true)
      expect(r.results[0]!.uncertain).toBe(true)
      expect(r.results[0]!.judgeTimeout).toBeUndefined()
      expect(r.judgeErrors).toBe(1)
      expect(r.judgeTimeouts).toBeUndefined()
      expect(r.uncertain).toBe(1)
      expect(r.score).toBe(100) // 无可评分题 ⇒ 不是 0，但 measurable=false
      expect(r.measurable).toBe(false)
      expect(r.results[0]!.failureTrace).toBeUndefined()
    } finally {
      process.env.PATH = savedPath
    }
  })
})

describe('stripCodeFences', () => {
  it('剥掉 markdown 代码块', () => {
    const input = '```typescript\nexport function f() { return 1 }\n```'
    const out = stripCodeFences(input)
    expect(out).toContain('export function f()')
    expect(out).not.toContain('```')
  })
})

describe('runTaskPerformance', () => {
  it('对 mock LLM 生成的代码打分', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield {
          type: 'text',
          content:
            'export function quicksort(arr: number[]): number[] { return [...arr].sort((a, b) => a - b) }',
        }
      },
    }
    const report = await runTaskPerformance(mockLlm)
    expect(report.total).toBeGreaterThan(0)
    expect(report.passed).toBeGreaterThanOrEqual(0)
    expect(report.passed).toBeLessThanOrEqual(report.total)
    expect(report.score).toBe(Math.round((report.passed / report.total) * 100))
    expect(report.results.length).toBe(report.total)
  })
})

describe('RSI Tax：测量 token 的捕获', () => {
  const code =
    'export function quicksort(arr: number[]): number[] { return [...arr].sort((a, b) => a - b) }'

  it('provider 报 usage → 整个 run 的 token 求和', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'usage', inputTokens: 10, outputTokens: 5 }
        yield { type: 'text', content: code }
        yield { type: 'stop' }
      },
    }
    const report = await runTaskPerformance(mockLlm)
    expect(report.tokensUsed).toBe(report.total * 15)
  })

  it('缓存读写也是 Tax：四个桶一起求和', async () => {
    // 会让这条失败的改动：只加 input+output。缓存命中往往占一次请求的绝大多数
    // prompt token，漏掉就等于把 RSI Tax 报成零头。
    const mockLlm: Llm = {
      chat: async function* () {
        yield {
          type: 'usage',
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 100,
          cacheWriteTokens: 20,
        }
        yield { type: 'text', content: code }
        yield { type: 'stop' }
      },
    }
    const report = await runTaskPerformance(mockLlm)
    expect(report.tokensUsed).toBe(report.total * 135)
  })

  it('provider 没报 usage → 键缺席，不是 0（0 会被读成免费）', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: code }
      },
    }
    const report = await runTaskPerformance(mockLlm)
    expect('tokensUsed' in report).toBe(false)
  })
})

describe('runTaskPerformance skill 过滤与注入', () => {
  it('无 skill 只跑无标签的 gate 题', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield {
          type: 'text',
          content:
            'export function quicksort(arr: number[]): number[] { return [...arr].sort((a, b) => a - b) }',
        }
      },
    }
    const report = await runTaskPerformance(mockLlm)
    expect(report.total).toBe(UNTAGGED_COUNT)
    expect(report.results.some((r) => r.id === 'perf-safe-parse-positive')).toBe(false)
  })

  it('指定 skill 只跑绑定该 skill 的任务', async () => {
    const mockLlm: Llm = {
      chat: async function* (req) {
        yield { type: 'text', content: oracleForRequest(req) }
      },
    }
    const report = await runTaskPerformance(mockLlm, {
      skill: { name: 'safe-coding', text: '校验输入' },
    })
    expect(report.total).toBe(SAFE_COUNT)
    const expectedIds = loadPerformanceTasks()
      .filter((t) => t.skill === 'safe-coding')
      .map((t) => t.id)
    expect(report.results.map((r) => r.id)).toEqual(expectedIds)
  })

  it('有 skill 时把 skill 正文作为 systemPrompt 注入', async () => {
    let captured: { systemPrompt?: string } | null = null
    const mockLlm: Llm = {
      chat: async function* (req: ChatRequest) {
        captured = req
        yield {
          type: 'text',
          content:
            'export function parsePositiveNumber(input: string): number { return Number(input) }',
        }
      },
    }
    await runTaskPerformance(mockLlm, {
      skill: { name: 'safe-coding', text: '必须校验输入' },
    })
    expect(captured!.systemPrompt).toBe('必须校验输入')
  })
})

describe('measureSkillDelta', () => {
  const skillFile = 'apps/cli/skills/standard/safe-coding.SKILL.md'

  it('非 skill 文件 → null', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: '' }
      },
    }
    const delta = await measureSkillDelta(mockLlm, {
      filePath: 'apps/cli/src/foo.ts',
      originalContent: 'x',
      newContent: 'y',
    })
    expect(delta).toBeNull()
  })

  it('skill 文件但无绑定任务 → null', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: '' }
      },
    }
    const content = '---\nname: no-such-task-skill\ndescription: x\n---\nbody'
    const delta = await measureSkillDelta(mockLlm, {
      filePath: 'apps/cli/skills/standard/no-such-task-skill.SKILL.md',
      newContent: content,
    })
    expect(delta).toBeNull()
  })

  it('safe-coding 强 skill → delta > 0', async () => {
    const mockLlm: Llm = {
      chat: async function* (req) {
        const sp = (req.systemPrompt ?? '') as string
        if (sp.includes('校验')) {
          yield {
            type: 'text',
            content:
              'export function parsePositiveNumber(input: string): number { if (input == null || input === "" || isNaN(Number(input))) throw new RangeError("invalid input"); return Number(input) }',
          }
        } else {
          yield {
            type: 'text',
            content:
              'export function parsePositiveNumber(input: string): number { return Number(input) }',
          }
        }
      },
    }
    const strong =
      "---\nname: safe-coding\ndescription: x\n---\n处理外部/用户输入前必须校验：null、undefined、空字符串、格式非法时，抛出 RangeError，消息为 'invalid input'。"
    const weak =
      '---\nname: safe-coding\ndescription: x\n---\n你是一个编码智能体，尽力完成任务即可。'
    const delta = await measureSkillDelta(mockLlm, {
      filePath: skillFile,
      originalContent: weak,
      newContent: strong,
    })
    expect(delta).not.toBeNull()
    expect(delta!.skillName).toBe('safe-coding')
    expect(delta!.delta).toBeGreaterThan(0)
  })

  it('旧 skill 文件不可读 → null（不抛异常）', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: '' }
      },
    }
    const delta = await measureSkillDelta(mockLlm, {
      filePath: 'apps/cli/skills/standard/ghost-does-not-exist.SKILL.md',
      newContent: '---\nname: safe-coding\ndescription: x\n---\nbody',
    })
    expect(delta).toBeNull()
  })
})

describe('measureSkillDeltaRepeated', () => {
  it('k 次采样全部报 usage → 前/后 token 数组逐项对齐', async () => {
    const mockLlm: Llm = {
      chat: async function* (req) {
        yield { type: 'usage', inputTokens: 100, outputTokens: 20 }
        yield { type: 'text', content: oracleForRequest(req) }
      },
    }
    const s = await measureSkillDeltaRepeated(
      mockLlm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: '---\nname: safe-coding\ndescription: x\n---\nweak',
        newContent: '---\nname: safe-coding\ndescription: x\n---\nstrong',
      },
      { k: 1 },
    )
    expect(s).not.toBeNull()
    expect(s!.baselineTokens).toEqual([SAFE_COUNT * 120])
    expect(s!.postTokens).toEqual([SAFE_COUNT * 120])
  }, 30_000)

  it('非 skill 文件 → null', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: '' }
      },
    }
    const s = await measureSkillDeltaRepeated(mockLlm, {
      filePath: 'apps/cli/src/foo.ts',
      originalContent: 'x',
      newContent: 'y',
    })
    expect(s).toBeNull()
  })

  it('skill 文件但无绑定任务 → null', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: '' }
      },
    }
    const s = await measureSkillDeltaRepeated(mockLlm, {
      filePath: 'apps/cli/skills/standard/no-such-task-skill.SKILL.md',
      newContent: '---\nname: no-such-task-skill\ndescription: x\n---\nbody',
    })
    expect(s).toBeNull()
  })

  it('safe-coding 强 skill → K 次采样分数数组正确（k=2）', async () => {
    const mockLlm: Llm = {
      chat: async function* (req) {
        const sp = (req.systemPrompt ?? '') as string
        if (sp.includes('校验')) {
          yield { type: 'text', content: oracleForRequest(req) }
        } else {
          yield {
            type: 'text',
            content:
              'export function parsePositiveNumber(input: string): number { return Number(input) }',
          }
        }
      },
    }
    const strong =
      "---\nname: safe-coding\ndescription: x\n---\n处理外部/用户输入前必须校验：null、undefined、空字符串、格式非法时，抛出 RangeError，消息为 'invalid input'。"
    const weak =
      '---\nname: safe-coding\ndescription: x\n---\n你是一个编码智能体，尽力完成任务即可。'
    const s = await measureSkillDeltaRepeated(
      mockLlm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: weak,
        newContent: strong,
      },
      { k: 2 },
    )
    expect(s).not.toBeNull()
    expect(s!.skillName).toBe('safe-coding')
    expect(s!.baselineScores).toEqual([0, 0])
    expect(s!.postScores).toEqual([100, 100])
  }, 60_000)

  it('代价维：K 次采样各自记时，耗时数组与分数数组等长', async () => {
    // B2：分数持平但耗时翻倍的改动，在判定里与白捡的胜利同形 —— 除非代价被记下来。
    // 这里只钉「记下来了、形状与分数对齐」，不钉任何阈值（代价不进闸）。
    const mockLlm: Llm = {
      chat: async function* (req) {
        const sp = (req.systemPrompt ?? '') as string
        yield {
          type: 'text',
          content: sp.includes('校验')
            ? 'export function parsePositiveNumber(input: string): number { if (input == null || input === "" || isNaN(Number(input))) throw new RangeError("invalid input"); return Number(input) }'
            : 'export function parsePositiveNumber(input: string): number { return Number(input) }',
        }
      },
    }
    const strong =
      "---\nname: safe-coding\ndescription: x\n---\n处理外部/用户输入前必须校验：null、undefined、空字符串、格式非法时，抛出 RangeError，消息为 'invalid input'。"
    const weak =
      '---\nname: safe-coding\ndescription: x\n---\n你是一个编码智能体，尽力完成任务即可。'
    const s = await measureSkillDeltaRepeated(
      mockLlm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: weak,
        newContent: strong,
      },
      { k: 2 },
    )
    expect(s).not.toBeNull()
    // 与分数数组同长：耗时的第 i 项就是产出分数第 i 项的那次采样。
    expect(s!.baselineDurations).toHaveLength(s!.baselineScores.length)
    expect(s!.postDurations).toHaveLength(s!.postScores.length)
    expect(s!.baselineDurations!.every((d) => d >= 0)).toBe(true)
    expect(s!.postDurations!.every((d) => d >= 0)).toBe(true)
  }, 60_000)
})

describe('runTaskPerformance 的代价维（B2）', () => {
  it('整轮耗时记在报告上', async () => {
    const mockLlm: Llm = {
      chat: async function* () {
        yield {
          type: 'text',
          content:
            'export function parsePositiveNumber(input: string): number { if (input == null || input === "" || isNaN(Number(input))) throw new RangeError("invalid input"); return Number(input) }',
        }
      },
    }
    const r = await runTaskPerformance(mockLlm, { skill: { name: 'safe-coding', text: '校验' } })
    expect(typeof r.durationMs).toBe('number')
    expect(r.durationMs!).toBeGreaterThanOrEqual(0)
  })
})

// ============================================================
// 截断信号（`truncated`）要进打分，而不是被丢掉。
//
// 两个 provider 都在 stop chunk 上产这个字段（`anthropic.ts:306,330`、
// `openai-compat.ts:221`），而 `collectGeneratedCode` 从前只收 `text` 块 ⇒
// 信号**产出来、没落点**。后果不是「少个字段」，是**读数错**：被输出上限截断的
// 生成按构造就是残的，把它的失败并进均值，让分数（以及由分数派生的
// improved/regressed 判定）由**输出上限**决定，而不是由做得好不好决定。
//
// 判据两头：① 截断的**不参与**打分（且被计数点名）；② 没截断的**照旧**参与
// —— 否则「分数永远 100」也能让第 ① 条过。
// ============================================================

/** 每次调用都产出垃圾代码；可切换是否在 stop chunk 上带 `truncated`。 */
const brokenLlm = (truncated: boolean): Llm => ({
  chat: async function* () {
    yield { type: 'text', content: 'export function nope(): number { return 1 }' }
    yield truncated ? { type: 'stop', truncated: true } : { type: 'stop' }
  },
})

describe('runTaskPerformance：被输出上限截断的生成不进打分', () => {
  it('全被截断 ⇒ 分数不该被这些失败拉低（分母为 0 时按 100），但计数点名', async () => {
    const r = await runTaskPerformance(brokenLlm(true))
    expect(r.total).toBeGreaterThan(0)
    expect(r.passed).toBe(0) // 全都没通过 —— 只是「没通过」不再是评分依据
    expect(r.truncated).toBe(r.total)
    expect(r.score).toBe(100)
    expect(r.results.every((x) => x.truncated === true)).toBe(true)
  })

  it('反方向：没截断的照旧参与打分（垃圾代码就是 0 分）', async () => {
    const r = await runTaskPerformance(brokenLlm(false))
    expect(r.truncated).toBe(0)
    expect(r.passed).toBe(0)
    expect(r.score).toBe(0)
    expect(r.results.every((x) => x.truncated === undefined)).toBe(true)
  })

  it('单个 skill 题集上逐字边界：全被截断 ⇒ 分母为 0、计数点名', async () => {
    const r = await runTaskPerformance(brokenLlm(true), {
      skill: { name: 'safe-coding', text: '校验' },
    })
    expect(r.total).toBe(SAFE_COUNT)
    expect(r.results.every((x) => x.truncated === true)).toBe(true)
    expect(r.truncated).toBe(SAFE_COUNT)
    expect(r.score).toBe(100)
    expect(r.failures.length).toBe(SAFE_COUNT) // 仍然是「失败」——只是不进分母
  })
})

// ============================================================
// 空模型闸（null-model ablation）
//
// 自改进最容易被「指标赢了、目标没动」骗过去：一个**什么都不产出**的空程序
// 若能通过冻结测试，那这道题测的就不是模型能力。判据必须能双向：合成一个
// 真空题（断言恒真）要判它通过，真题目要判它失败。
// ============================================================

describe('countEmptySolutionPasses', () => {
  it('真空题（空程序也过）与真题（空程序不过）能分开', () => {
    const vacuous = {
      id: 'vacuous',
      category: 'test-driven' as const,
      prompt: 'always true',
      testCode:
        "import { test, expect } from 'bun:test'\ntest('always', () => { expect(1).toBe(1) })",
      oracleCode: '',
    }
    const real = {
      id: 'real',
      category: 'test-driven' as const,
      prompt: 'add',
      testCode:
        "import { test, expect } from 'bun:test'\nimport { add } from './solution'\ntest('add', () => { expect(add(1, 2)).toBe(3) })",
      oracleCode: 'export function add(a: number, b: number): number { return a + b }',
    }

    const result = countEmptySolutionPasses([vacuous, real])

    expect(result.total).toBe(2)
    expect(result.passed).toBe(1)
    expect(result.failures).toEqual(['vacuous'])
  })
})

describe('runNullModelCheck', () => {
  it('内置 safe-coding 题集不是真空题：空程序 0 通过', () => {
    const result = runNullModelCheck('safe-coding')
    expect(result.total).toBeGreaterThan(0)
    expect(result.passed).toBe(0)
  })

  it('没有绑定任务的 skill → total 0（闸是空转，不是通过）', () => {
    const result = runNullModelCheck('no-such-skill')
    expect(result).toEqual({ total: 0, passed: 0, failures: [] })
  })

  it('select 题从不被检查，也不算分母（X/N 里的 N 是实际喂了空解的题数）', () => {
    const tasks = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')
    const selected = tasks.filter((t) => t.kind === 'select').length
    expect(selected).toBeGreaterThan(0) // 电池里确有 select 题，否则本用例不承载结论
    expect(runNullModelCheck('safe-coding').total).toBe(tasks.length - selected)
  })
})

describe('measureSkillDeltaRepeated — 空模型读数', () => {
  it('样本带上空模型闸的分子/分母', async () => {
    // 必须交**可判**的代码（哪怕全错）：一言不发的模型是「没测到」，
    // `measureSkillDeltaRepeated` 对不可测的轮次返回 null，样本根本不存在。
    const llm: Llm = {
      async *chat() {
        yield { type: 'text' as const, content: 'export function nope(): number { return 1 }' }
      },
    }
    const sample = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: '---\nname: safe-coding\n---\nold',
        newContent: '---\nname: safe-coding\n---\nnew',
      },
      { k: 1 },
    )

    const safeSelect = loadPerformanceTasks().filter(
      (t) => t.skill === 'safe-coding' && t.kind === 'select',
    ).length
    expect(sample).not.toBeNull()
    // 分母 = 实际喂过空程序的题数；select 题从不检查，不算进去。
    expect(sample?.nullModelTotal).toBe(SAFE_COUNT - safeSelect)
    expect(sample?.nullModelPassed).toBe(0)
  }, 30_000)
})

// ═══════════════════════════════════════════════════════════════
// P4：逐题修复集 —— 「哪几道题真的从失败变通过」
// ═══════════════════════════════════════════════════════════════

/**
 * 判据（确定性，无 LLM 裁判）：
 *   fixed = 基线**测到过**且全败 ∧ 改动后**测到过**且至少过一次。
 *
 * 「测到过」排除 truncated / uncertain 的采样 —— 某轮上游抽风不能算「基线失败」，
 * 否则一道根本没量到的题会被记成「被修好了」。k 次采样下这是方向性信号，不是统计结论。
 */
describe('measureSkillDeltaRepeated — 逐题修复集', () => {
  const body = (text: string) => `---\nname: safe-coding\ndescription: x\n---\n${text}`
  const safeTasks = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')

  /**
   * 只解 `solved` 里的题；其余返回空串（判定为答错）。总是报 usage，免得被读成
   * 「仪器故障」（那是 uncertain，不是答错）。
   */
  function partialLlm(
    solvedBase: (id: string) => boolean,
    solvedPost: (id: string) => boolean,
  ): Llm {
    return {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        const solved = system.includes('POST') ? solvedPost : solvedBase
        yield { type: 'usage', inputTokens: 10, outputTokens: 5 }
        yield { type: 'text', content: solved(task.id) ? oracleAnswer(task) : '' }
      },
    }
  }

  it('基線全败、改动后过 ⇒ 该题进入 fixedTasks', async () => {
    const target = safeTasks[0]!.id
    const s = await measureSkillDeltaRepeated(
      partialLlm(
        () => false,
        (id) => id === target,
      ),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.fixedTasks).toEqual([target])
  })

  it('基线本来就过的题不算「修好」（它没坏过）', async () => {
    const already = safeTasks[0]!.id
    const newly = safeTasks[1]!.id
    const s = await measureSkillDeltaRepeated(
      partialLlm(
        (id) => id === already,
        (id) => id === already || id === newly,
      ),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.fixedTasks).toEqual([newly])
  })

  it('一题都没修好 ⇒ 空数组（「测得、没有」而不是缺席）', async () => {
    const s = await measureSkillDeltaRepeated(
      partialLlm(
        () => false,
        () => false,
      ),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.fixedTasks).toEqual([])
  })

  it('基线那一轮没测到的题不算「修好」（没量过 ≠ 失败过）', async () => {
    const unmeasuredInBase = safeTasks[0]!.id
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        if (!system.includes('POST') && task.id === unmeasuredInBase) {
          // 零文本 + 零 usage ⇒ uncertain（仪器故障），不是答错
          yield { type: 'text', content: '' }
          return
        }
        yield { type: 'usage', inputTokens: 10, outputTokens: 5 }
        yield { type: 'text', content: oracleAnswer(task) }
      },
    }
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.fixedTasks).toEqual([])
  }, 30_000)
})

describe('measureSkillDeltaRepeated — 逐题回归集', () => {
  const body = (text: string) => `---\nname: safe-coding\ndescription: x\n---\n${text}`
  const safeTasks = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')

  function partialLlm(
    solvedBase: (id: string) => boolean,
    solvedPost: (id: string) => boolean,
  ): Llm {
    return {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        const solved = system.includes('POST') ? solvedPost : solvedBase
        yield { type: 'usage', inputTokens: 10, outputTokens: 5 }
        yield { type: 'text', content: solved(task.id) ? oracleAnswer(task) : '' }
      },
    }
  }

  it('基线过、改动后全败 ⇒ 进入 brokenTasks；同时修好的题只进 fixedTasks', async () => {
    const broken = safeTasks[0]!.id
    const fixed = safeTasks[1]!.id
    const s = await measureSkillDeltaRepeated(
      partialLlm(
        (id) => id === broken,
        (id) => id === fixed,
      ),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.brokenTasks).toEqual([broken])
    expect(s!.fixedTasks).toEqual([fixed])
  })

  it('基线本来就不过的题不算「弄坏」（它没通过过）', async () => {
    const s = await measureSkillDeltaRepeated(
      partialLlm(
        () => false,
        () => false,
      ),
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.brokenTasks).toEqual([])
  })

  it('改动后那一轮没测到的题不算「弄坏」（没量过 ≠ 坏了）', async () => {
    const unmeasuredInPost = safeTasks[0]!.id
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        if (system.includes('POST') && task.id === unmeasuredInPost) {
          // 零文本 + 零 usage ⇒ uncertain（仪器故障），不是答错
          yield { type: 'text', content: '' }
          return
        }
        yield { type: 'usage', inputTokens: 10, outputTokens: 5 }
        yield { type: 'text', content: oracleAnswer(task) }
      },
    }
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 1 },
    )
    expect(s!.brokenTasks).toEqual([])
  }, 30_000)
})

describe('measureSkillDeltaRepeated — 逐题计数（供区间计算）', () => {
  const body = (text: string) => `---\nname: safe-coding\ndescription: x\n---\n${text}`
  const safeTasks = loadPerformanceTasks().filter((t) => t.skill === 'safe-coding')

  it('两臂各记 pass/seen，逐题带出（区间要用的原料）', async () => {
    const solved = safeTasks[0]!.id
    const never = safeTasks[1]!.id
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        const pass = task.id === solved || system.includes('POST')
        yield { type: 'usage', inputTokens: 1, outputTokens: 1 }
        yield { type: 'text', content: pass ? oracleAnswer(task) : '' }
      },
    }
    // 显式 k=3：本条测的是**计数语义**，与默认采样次数解耦（默认另有专条）。
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 3 },
    )
    expect(s!.taskEvidence).toEqual(
      expect.arrayContaining([
        { id: solved, basePass: 3, baseSeen: 3, postPass: 3, postSeen: 3 },
        // 基线从未通过、改动后全过 —— 正是 fixed 的典型情形
        { id: never, basePass: 0, baseSeen: 3, postPass: 3, postSeen: 3 },
      ]),
    )
  }, 60_000)

  it('仪器故障的采样不进计数（既不算 pass 也不算 seen）', async () => {
    const flaky = safeTasks[0]!.id
    let flakyCalls = 0
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        const system = (req as { systemPrompt?: string }).systemPrompt ?? ''
        flakyCalls++
        // 首轮基线该题连续两次（首次 + 空输出重试）都是零文本零 usage ⇒ uncertain。
        if (!system.includes('POST') && task.id === flaky && flakyCalls <= 2) {
          yield { type: 'text', content: '' } // 零文本零 usage ⇒ uncertain
          return
        }
        yield { type: 'usage', inputTokens: 1, outputTokens: 1 }
        yield { type: 'text', content: oracleAnswer(task) }
      },
    }
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASE'),
        newContent: body('POST'),
      },
      { k: 3 },
    )
    const ev = s!.taskEvidence!.find((e) => e.id === flaky)!
    expect(ev.baseSeen).toBe(2) // 3 轮里 1 轮是仪器故障（含重试仍失败），不计入
    expect(ev.postSeen).toBe(3)
  }, 60_000)
})

describe('measureSkillDeltaRepeated — 默认采样次数', () => {
  const body = (text: string) => `---\nname: safe-coding\ndescription: x\n---\n${text}`

  it('默认 k=5：区间要开口，样本量是前提（成本 = 每次测量 10 次 LLM 调用）', async () => {
    const llm: Llm = {
      chat: async function* (req) {
        const prompt = String(req.messages[0]?.content ?? '')
        const task = findTaskByPrompt(prompt)!
        yield { type: 'usage', inputTokens: 1, outputTokens: 1 }
        yield { type: 'text', content: oracleAnswer(task) }
      },
    }
    const s = await measureSkillDeltaRepeated(llm, {
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      originalContent: body('BASE'),
      newContent: body('POST'),
    })
    expect(s!.baselineScores).toHaveLength(5)
    expect(s!.postScores).toHaveLength(5)
    expect(s!.taskEvidence![0]!.baseSeen).toBe(5)
  }, 120_000)
})

describe('失败构成（B）', () => {
  const result = (over: Partial<TaskPerformanceResult>): TaskPerformanceResult => ({
    id: 't',
    description: 'd',
    passed: false,
    ...over,
  })

  it('优先级：passed > uncertain > truncated > wrong', () => {
    expect(classifyTaskResult(result({ passed: true, truncated: true }))).toBe('passed')
    expect(classifyTaskResult(result({ uncertain: true, truncated: true }))).toBe('uncertain')
    expect(classifyTaskResult(result({ truncated: true }))).toBe('truncated')
    expect(classifyTaskResult(result({ detail: 'assert failed' }))).toBe('wrong')
  })

  it('构成计数：truncated / uncertain 不进 seen', () => {
    const c = composeFailureComposition([
      result({ id: 'a', passed: true }),
      result({ id: 'b', truncated: true }),
      result({ id: 'c', uncertain: true }),
      result({ id: 'd', detail: 'assert failed' }),
    ])
    expect(c).toEqual({ passed: 1, wrong: 1, truncated: 1, uncertain: 1, seen: 2 })
  })

  it('判题器分类：judgeError 进 uncertain 但不进 seen；timeout 进 wrong 且单列', () => {
    expect(classifyTaskResult(result({ judgeError: true, uncertain: true }))).toBe('judgeError')
    expect(classifyTaskResult(result({ judgeError: true, uncertain: true, truncated: true }))).toBe(
      'judgeError',
    )
    expect(classifyTaskResult(result({ judgeTimeout: true, truncated: true }))).toBe('truncated')
    expect(classifyTaskResult(result({ judgeTimeout: true }))).toBe('timeout')
    const c = composeFailureComposition([
      result({ id: 'a', judgeError: true, uncertain: true }),
      result({ id: 'b', judgeTimeout: true }),
      result({ id: 'c', detail: 'assert failed' }),
    ])
    expect(c).toEqual({
      passed: 0,
      wrong: 2,
      truncated: 0,
      uncertain: 1,
      seen: 2,
      judgeErrors: 1,
      judgeTimeouts: 1,
    })
    const merged = mergeFailureCompositions(c, {
      passed: 1,
      wrong: 0,
      truncated: 0,
      uncertain: 0,
      seen: 1,
      judgeErrors: 2,
    })
    expect(merged).toEqual({
      passed: 1,
      wrong: 2,
      truncated: 0,
      uncertain: 1,
      seen: 3,
      judgeErrors: 3,
      judgeTimeouts: 1,
    })
    // 零计数不写可选字段（旧记录的形状不变）
    expect(
      mergeFailureCompositions(
        { passed: 0, wrong: 1, truncated: 0, uncertain: 0, seen: 1 },
        { passed: 1, wrong: 0, truncated: 0, uncertain: 0, seen: 1 },
      ),
    ).toEqual({ passed: 1, wrong: 1, truncated: 0, uncertain: 0, seen: 2 })
    // 判题器故障不是模型失败证据：摘要/轨迹都不收 judgeError；timeout 与 wrong 同列
    expect(
      composeFailureDigest([result({ id: 'a', judgeError: true, detail: 'judge down' })]),
    ).toBeUndefined()
    expect(
      composeFailureTraces([result({ id: 'a', judgeError: true, failureTrace: 'x' })]),
    ).toBeUndefined()
    expect(
      composeFailureDigest([result({ id: 't', judgeTimeout: true, detail: '判题超时（1000ms）' })]),
    ).toBe('t: 判题超时（1000ms）')
    expect(
      composeFailureTraces([
        result({ id: 't', judgeTimeout: true, detail: '判题超时', failureTrace: 'while(true){}' }),
      ])![0]!.output,
    ).toBe('while(true){}')
  })

  it('摘要：去重题 id、内容失败优先、最多 3 题、首行 detail', () => {
    const d = composeFailureDigest([
      result({ id: 'a', detail: 'first line\nstack trace' }),
      result({ id: 'a', detail: 'second detail' }),
      result({ id: 'b', truncated: true, detail: 'truncated detail' }),
      result({ id: 'c', detail: 'c-err' }),
      result({ id: 'd', detail: 'd-err' }),
    ])
    // a 保留首个 detail；内容失败 a/c/d 填满 3 个位置 ⇒ 截断题 b 不入选。
    expect(d).toBe('a: first line; c: c-err; d: d-err')
  })

  it('没有失败题 ⇒ 摘要缺席（undefined，不是空串）', () => {
    expect(composeFailureDigest([result({ id: 'a', passed: true })])).toBeUndefined()
    expect(composeFailureDigest([result({ id: 'a', uncertain: true })])).toBeUndefined()
  })
})

describe('ArtRL 失败轨迹保留（有界、脱敏、仅 gate）', () => {
  const result = (over: Partial<TaskPerformanceResult>): TaskPerformanceResult => ({
    id: 't',
    description: 'd',
    passed: false,
    ...over,
  })

  it('gate 失败题保留脱敏截断的输出摘录与 detail；sealed 不进轨迹', async () => {
    const gateTask = loadPerformanceTasks().find((t) => t.id === 'perf-impl-quicksort')!
    const sealedTask = loadPerformanceTasks({ pool: 'sealed' }).find(
      (t) => t.id === 'perf-impl-max',
    )!
    const dirty = `const x = 1 // \u001b[31mred\u0007 ${'A'.repeat(800)}`
    const llm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: dirty }
      },
    }
    const r = await runTaskPerformance(llm, { tasks: [gateTask, sealedTask] })
    expect(r.failureTraces).toBeTruthy()
    expect(r.failureTraces!.some((t) => t.id === gateTask.id)).toBe(true)
    expect(r.failureTraces!.every((t) => t.id !== sealedTask.id)).toBe(true)
    const trace = r.failureTraces!.find((t) => t.id === gateTask.id)!
    expect(trace.output).not.toContain('\u001b')
    expect(trace.output).not.toContain('\u0007')
    expect(trace.output.length).toBeLessThanOrEqual(FAILURE_TRACE_MAX_OUTPUT_CHARS + 40)
    expect(trace.output).toContain('已截断')
    expect(trace.detail).toBeTruthy()
    expect(r.results.find((x) => x.id === sealedTask.id)!.failureTrace).toBeUndefined()
    expect(r.results.find((x) => x.id === gateTask.id)!.failureTrace).toBeTruthy()
  })

  it('通过题不附轨迹；全通过 ⇒ failureTraces 缺席', async () => {
    const gateTask = loadPerformanceTasks().find((t) => t.id === 'perf-impl-quicksort')!
    const llm: Llm = {
      chat: async function* () {
        yield {
          type: 'text',
          content: gateTask.kind === 'select' ? gateTask.correct : gateTask.oracleCode,
        }
      },
    }
    const r = await runTaskPerformance(llm, { tasks: [gateTask] })
    expect(r.failureTraces).toBeUndefined()
    expect(r.results[0]!.failureTrace).toBeUndefined()
  })

  it('composeFailureTraces：去重、内容失败优先、最多 3 题、detail 取首末非空行', () => {
    const traces = composeFailureTraces([
      result({ id: 'b', truncated: true, failureTrace: 'cut', detail: 'trunc' }),
      result({ id: 'a', detail: 'first line\nstack\nlast line', failureTrace: 'code-a' }),
      result({ id: 'a', detail: 'second', failureTrace: 'code-a2' }),
      result({ id: 'c', detail: 'c-err', failureTrace: 'code-c' }),
      result({ id: 'e', passed: true, failureTrace: 'ignore' }),
      result({ id: 'f', uncertain: true, failureTrace: 'ignore' }),
      result({ id: 'g', detail: 'no trace field' }),
    ])!
    expect(traces.map((t) => t.id)).toEqual(['a', 'c', 'b'])
    expect(traces[0]!.detail).toBe('first line … last line')
    expect(traces[0]!.output).toBe('code-a')
    expect(traces[2]!.output).toBe('cut')
  })

  it('没有可列失败 ⇒ undefined（缺席，不是空数组）', () => {
    expect(composeFailureTraces([result({ id: 'a', passed: true })])).toBeUndefined()
    expect(composeFailureTraces([result({ id: 'a', detail: 'no trace' })])).toBeUndefined()
  })

  it('脱敏：ANSI/控制字符剥离、超长截断并标注原长；detail 截断', () => {
    const out = sanitizeFailureTraceOutput('\u001b[32mok\u001b[0m\u0000\r\n' + 'x'.repeat(600))
    expect(out.startsWith('ok\nx')).toBe(true)
    expect(out).toContain('已截断')
    expect(out.length).toBeLessThanOrEqual(FAILURE_TRACE_MAX_OUTPUT_CHARS + 40)
    expect(sanitizeFailureTraceDetail('  first  \n\n last  ')).toBe('first … last')
    expect(sanitizeFailureTraceDetail('   \n\u0000 ')).toBeUndefined()
  })

  it('measureSkillDeltaRepeated 保留两臂失败轨迹', async () => {
    const llm: Llm = {
      chat: async function* () {
        yield { type: 'text', content: 'export function broken() { return 1 }' }
      },
    }
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: '---\nname: safe-coding\ndescription: x\n---\nweak',
        newContent: '---\nname: safe-coding\ndescription: x\n---\nstrong',
      },
      { k: 1 },
    )
    expect(s).not.toBeNull()
    expect(s!.baselineFailureTraces?.length).toBeGreaterThan(0)
    expect(s!.postFailureTraces?.length).toBeGreaterThan(0)
    expect(s!.postFailureTraces![0]!.output).toContain('broken')
  })
})

describe('多文件仓库上下文任务', () => {
  const multiFileTask = (): GenerateTask => ({
    id: 'multi-file-demo',
    category: 'bug-fix',
    prompt: '修复 answer：读取 helper 的 BASE 并加 32。只输出目标文件代码。',
    solutionPath: 'src/solution.ts',
    contextFiles: [
      { path: 'src/helper.ts', content: 'export const BASE = 10\n' },
      { path: 'README.md', content: '# demo\n' },
    ],
    testCode:
      "import { test, expect } from 'bun:test'\nimport { answer } from './src/solution'\ntest('answer', () => { expect(answer()).toBe(42) })",
    oracleCode:
      "import { BASE } from './helper'\nexport function answer(): number { return BASE + 32 }",
  })

  it('renderTaskPrompt 注入目标路径与只读上下文，且不含隐藏测试', () => {
    const text = renderTaskPrompt(multiFileTask())
    expect(text).toContain('目标文件：src/solution.ts')
    expect(text).toContain('仓库上下文')
    expect(text).toContain('src/helper.ts')
    expect(text).toContain('export const BASE = 10')
    expect(text).toContain('README.md')
    expect(text).not.toContain("import { answer } from './src/solution'")
  })

  it('judgeGeneratedCode 写入上下文与自定义目标路径后判题', () => {
    const task = multiFileTask()
    const verdict = judgeGeneratedCode(task.testCode, task.oracleCode, {
      contextFiles: task.contextFiles,
      solutionPath: task.solutionPath,
    })
    expect(verdict.passed, verdict.detail).toBe(true)
  })

  it('judgeGeneratedCode 拒绝越界或绝对路径（判题器故障，不写盘）', () => {
    for (const bad of ['../escape.ts', '/tmp/escape.ts', 'src/../../escape.ts']) {
      const verdict = judgeGeneratedCode('', '', {
        contextFiles: [{ path: bad, content: 'x' }],
        solutionPath: 'src/solution.ts',
      })
      expect(verdict.passed).toBe(false)
      expect(verdict.failureClass).toBe('infrastructure')
      expect(verdict.detail).toContain('非法')
    }
  })

  it('taskOraclePasses / judgeTaskAnswer / countEmptySolutionPasses 都应用多文件上下文', () => {
    const task = multiFileTask()
    expect(taskOraclePasses(task)).toBe(true)
    expect(judgeTaskAnswer(task, task.oracleCode).passed).toBe(true)
    expect(countEmptySolutionPasses([task])).toEqual({ total: 1, passed: 0, failures: [] })
  })

  it('runTaskPerformance 端到端渲染上下文并用同一份上下文判分', async () => {
    const task = multiFileTask()
    let seenPrompt = ''
    const llm: Llm = {
      chat: async function* (req: ChatRequest) {
        seenPrompt = String(req.messages[0]?.content ?? '')
        yield { type: 'text', content: task.oracleCode }
      },
    }
    const report = await runTaskPerformance(llm, { tasks: [task] })
    expect(seenPrompt).toContain('目标文件：src/solution.ts')
    expect(seenPrompt).toContain('src/helper.ts')
    expect(seenPrompt).toContain('export const BASE = 10')
    expect(report.passed).toBe(1)
    expect(report.score).toBe(100)
  })
})

describe('ABBA 配对臂序（RSI-Kernel 2612.33075）', () => {
  it('abbaArmPlan：每对重复 A→B→B→A；奇数 k 最后一轮 A→B', () => {
    expect(abbaArmPlan(1, 'base', 'post')).toEqual([
      { index: 0, arm: 'base' },
      { index: 0, arm: 'post' },
    ])
    expect(abbaArmPlan(4, 'base', 'post')).toEqual([
      { index: 0, arm: 'base' },
      { index: 0, arm: 'post' },
      { index: 1, arm: 'post' },
      { index: 1, arm: 'base' },
      { index: 2, arm: 'base' },
      { index: 2, arm: 'post' },
      { index: 3, arm: 'post' },
      { index: 3, arm: 'base' },
    ])
    const five = abbaArmPlan(5, 'base', 'post')
    expect(five).toHaveLength(10)
    expect(five.slice(-2)).toEqual([
      { index: 4, arm: 'base' },
      { index: 4, arm: 'post' },
    ])
  })

  it('measureSkillDeltaRepeated k=2 实际调用顺序为 base→post→post→base，并标 armOrder=abba', async () => {
    const body = (text: string) => `---\nname: safe-coding\ndescription: x\n---\n${text}`
    const arms: string[] = []
    const llm: Llm = {
      chat: async function* (req) {
        const sys = String((req as { systemPrompt?: string }).systemPrompt ?? '')
        arms.push(sys.includes('POSTBODY') ? 'post' : 'base')
        yield { type: 'text', content: oracleForRequest(req) }
      },
    }
    const s = await measureSkillDeltaRepeated(
      llm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: body('BASEBODY'),
        newContent: body('POSTBODY'),
      },
      { k: 2 },
    )
    expect(s).not.toBeNull()
    expect(s!.armOrder).toBe('abba')
    expect(arms).toHaveLength(SAFE_COUNT * 4)
    expect(arms.slice(0, SAFE_COUNT)).toEqual(Array(SAFE_COUNT).fill('base'))
    expect(arms.slice(SAFE_COUNT, SAFE_COUNT * 2)).toEqual(Array(SAFE_COUNT).fill('post'))
    expect(arms.slice(SAFE_COUNT * 2, SAFE_COUNT * 3)).toEqual(Array(SAFE_COUNT).fill('post'))
    expect(arms.slice(SAFE_COUNT * 3)).toEqual(Array(SAFE_COUNT).fill('base'))
    // 分数数组仍按重复序号对齐（两臂皆满分）。
    expect(s!.baselineScores).toEqual([100, 100])
    expect(s!.postScores).toEqual([100, 100])
  }, 120_000)
})
