import { describe, it, expect } from 'vitest'
import type { Llm } from '../../src/providers/llm'
import {
  EXPERIMENT_ATTEMPT_TIMEOUT_MS,
  ExperimentAttemptTimeoutError,
  runTaskPerformance,
  runTaskPerformanceAttempt,
  measureSkillDeltaRepeated,
  type PerformanceTask,
} from '../../src/core/task-performance'

const silentLlm: Llm = {
  chat: async function* () {
    yield { type: 'stop' }
  },
}
const toastedLlm: Llm = {
  chat: async function* () {
    yield { type: 'usage', inputTokens: 7, outputTokens: 0 }
    yield { type: 'stop' }
  },
}

describe('uncertain：仪器故障与答错不同形', () => {
  it('零文本 + 无 usage ⇒ 每题 uncertain，且不计入分数', async () => {
    const r = await runTaskPerformance(silentLlm)
    expect(r.uncertain).toBe(r.total)
    expect(r.score).toBe(100) // 没有可评分的题 ⇒ 不是 0
    expect(r.measurable).toBe(false) // 但这个 100 不许被当成「满分」
    expect(r.results.every((x) => x.uncertain === true && x.passed === false)).toBe(true)
    expect(r.results.every((x) => x.noOutput === undefined)).toBe(true)
  })

  it('零文本 + 有 usage ⇒ 记 fail，不算 uncertain', async () => {
    const r = await runTaskPerformance(toastedLlm)
    expect(r.uncertain).toBe(0)
    expect(r.score).toBe(0)
    expect(r.measurable).toBe(true)
    expect(r.results.some((x) => x.passed === false)).toBe(true)
    // 空输出标记只供评估级联预筛区分「空输出」与「答错」；不改变 passed / 分数语义
    expect(r.results.every((x) => x.noOutput === true)).toBe(true)
  })

  it('一次没测到的臂 ⇒ measureSkillDeltaRepeated 返回 null（不产出 100 的假样本）', async () => {
    const s = await measureSkillDeltaRepeated(
      silentLlm,
      {
        filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
        originalContent: '---\nname: safe-coding\n---\nold',
        newContent: '---\nname: safe-coding\n---\nnew',
      },
      { k: 1 },
    )
    expect(s).toBe(null)
  })
})

const RETRY_TASK: PerformanceTask = {
  id: 'retry-task',
  category: 'test-driven',
  prompt: '实现并导出 f 函数：export function f(): number，返回 1。只输出 TypeScript 代码。',
  testCode:
    "import { test, expect } from 'bun:test'\nimport { f } from './solution'\ntest('f', () => expect(f()).toBe(1))\n",
  oracleCode: 'export function f(): number { return 1 }\n',
  split: 'gate',
}

type ScriptedCall = { text?: string; usage?: boolean; truncated?: boolean; error?: string }

function scriptedLlm(script: ScriptedCall[]) {
  let i = 0
  let calls = 0
  const llm: Llm = {
    chat: async function* () {
      calls++
      const step = script[Math.min(i, script.length - 1)] ?? {}
      i++
      if (step.usage !== false) yield { type: 'usage', inputTokens: 10, outputTokens: 2 }
      if (step.text) yield { type: 'text', content: step.text }
      if (step.error) throw new Error(step.error)
      yield { type: 'stop', ...(step.truncated ? { truncated: true } : {}) }
    },
  }
  return { llm, calls: () => calls }
}

describe('空输出重试：一次瞬时空回答不记成答错', () => {
  it('首个回答为空（有 usage），重试成功 ⇒ 通过，并记录重试与两次 token', async () => {
    const l = scriptedLlm([
      { text: '', usage: true },
      { text: RETRY_TASK.oracleCode, usage: true },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.score).toBe(100)
    expect(r.passed).toBe(1)
    expect(r.results[0]!.passed).toBe(true)
    expect(r.emptyRetries).toBe(1)
    expect(r.tokensUsed).toBe(24)
    expect(l.calls()).toBe(2)
  })

  it('首个回答为空且无 usage（仪器故障），重试成功 ⇒ 仍可测到', async () => {
    const l = scriptedLlm([
      { text: '', usage: false },
      { text: RETRY_TASK.oracleCode, usage: true },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.score).toBe(100)
    expect(r.uncertain).toBe(0)
    expect(r.measurable).toBe(true)
    expect(r.emptyRetries).toBe(1)
    expect(l.calls()).toBe(2)
  })

  it('重试后仍为空 ⇒ 仍按原语义记空输出/答错，且只重试一次', async () => {
    const l = scriptedLlm([
      { text: '', usage: true },
      { text: '', usage: true },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.score).toBe(0)
    expect(r.results[0]!.passed).toBe(false)
    expect(r.results[0]!.noOutput).toBe(true)
    expect(r.emptyRetries).toBe(1)
    expect(l.calls()).toBe(2)
  })

  it('空输出且已截断 ⇒ 不重试', async () => {
    const l = scriptedLlm([{ text: '', usage: true, truncated: true }])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.results[0]!.truncated).toBe(true)
    expect(r.emptyRetries).toBeUndefined()
    expect(l.calls()).toBe(1)
  })

  it('非空答错 ⇒ 不重试', async () => {
    const l = scriptedLlm([{ text: 'export function f() { return 2 }', usage: true }])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.score).toBe(0)
    expect(r.emptyRetries).toBeUndefined()
    expect(l.calls()).toBe(1)
  })
})

describe('生成流异常：一次瞬时异常不中止整轮测量', () => {
  it('首次生成流异常，重试成功 ⇒ 通过且不算 uncertain/空输出重试', async () => {
    const l = scriptedLlm([
      { error: 'ECONNRESET', usage: false },
      { text: RETRY_TASK.oracleCode, usage: true },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.score).toBe(100)
    expect(r.passed).toBe(1)
    expect(r.results[0]!.passed).toBe(true)
    expect(r.uncertain).toBe(0)
    expect(r.emptyRetries).toBeUndefined()
    expect(r.generationErrors).toBeUndefined()
    expect(r.tokensUsed).toBe(12)
    expect(l.calls()).toBe(2)
  })

  it('两次生成流异常（即使带部分文本与 usage）⇒ 记 uncertain，不判成答错，token 保留', async () => {
    const l = scriptedLlm([
      { text: 'export function f() { return 2 }', usage: true, error: 'stream reset #1' },
      { text: 'export function f() { return 2 }', usage: true, error: 'stream reset #2' },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK] })
    expect(r.results[0]!.passed).toBe(false)
    expect(r.results[0]!.uncertain).toBe(true)
    expect(r.results[0]!.noOutput).toBeUndefined()
    expect(r.results[0]!.failureTrace).toBeUndefined()
    expect(r.results[0]!.detail).toContain('生成流异常')
    expect(r.results[0]!.detail).toContain('stream reset #2')
    expect(r.generationErrors).toBe(1)
    expect(r.uncertain).toBe(1)
    expect(r.measurable).toBe(false)
    expect(r.tokensUsed).toBe(24)
    expect(l.calls()).toBe(2)
  })

  it('单题生成流异常不中止整轮测量，其余题照常判定', async () => {
    const second: PerformanceTask = { ...RETRY_TASK, id: 'retry-task-2' }
    const l = scriptedLlm([
      { error: 'boom', usage: true },
      { error: 'boom', usage: true },
      { text: RETRY_TASK.oracleCode, usage: true },
    ])
    const r = await runTaskPerformance(l.llm, { tasks: [RETRY_TASK, second] })
    expect(r.total).toBe(2)
    expect(r.passed).toBe(1)
    expect(r.score).toBe(100)
    expect(r.measurable).toBe(true)
    expect(r.uncertain).toBe(1)
    expect(r.generationErrors).toBe(1)
    expect(r.results[0]!.uncertain).toBe(true)
    expect(r.results[1]!.passed).toBe(true)
    expect(l.calls()).toBe(3)
  })
})

describe('provider error chunk：流错误块按生成流异常处理', () => {
  it('首次 error chunk、重试成功 ⇒ 通过；两次 error chunk ⇒ uncertain + generationErrors', async () => {
    let calls = 0
    const llm: Llm = {
      chat: async function* () {
        calls++
        if (calls === 1) {
          yield { type: 'error', error: 'Stream stalled: timeout' }
          return
        }
        yield { type: 'usage', inputTokens: 5, outputTokens: 2 }
        yield { type: 'text', content: RETRY_TASK.oracleCode }
        yield { type: 'stop' }
      },
    }
    const ok = await runTaskPerformance(llm, { tasks: [RETRY_TASK] })
    expect(ok.passed).toBe(1)
    expect(ok.generationErrors).toBeUndefined()
    expect(calls).toBe(2)

    calls = 0
    const failing: Llm = {
      chat: async function* () {
        calls++
        yield { type: 'text', content: 'export function f() { return 2 }' }
        yield { type: 'usage', inputTokens: 5, outputTokens: 2 }
        yield { type: 'error', error: 'Stream stalled: timeout' }
      },
    }
    const bad = await runTaskPerformance(failing, { tasks: [RETRY_TASK] })
    expect(bad.results[0]!.uncertain).toBe(true)
    expect(bad.results[0]!.passed).toBe(false)
    expect(bad.generationErrors).toBe(1)
    expect(bad.uncertain).toBe(1)
    expect(bad.tokensUsed).toBe(14)
    expect(calls).toBe(2)
  })
})

describe('runTaskPerformanceAttempt：尝试级超时', () => {
  it('默认 12 分钟', () => {
    expect(EXPERIMENT_ATTEMPT_TIMEOUT_MS).toBe(12 * 60 * 1000)
  })

  it('超时抛 ExperimentAttemptTimeoutError，并向 provider 传中止信号', async () => {
    let signal: AbortSignal | undefined
    const hanging: Llm = {
      chat: async function* (req) {
        signal = req.signal
        yield { type: 'text', content: RETRY_TASK.oracleCode }
        await new Promise<void>((_, reject) => {
          req.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
    }
    const started = Date.now()
    await expect(
      runTaskPerformanceAttempt(hanging, { tasks: [RETRY_TASK], attemptTimeoutMs: 25 }),
    ).rejects.toBeInstanceOf(ExperimentAttemptTimeoutError)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(signal?.aborted).toBe(true)
  })

  it('忽略中止信号的挂起生成也会在超时后返回（不会无限等待）', async () => {
    const neverSettles: Llm = {
      chat: async function* () {
        await new Promise<void>(() => {})
      },
    }
    await expect(
      runTaskPerformanceAttempt(neverSettles, { tasks: [RETRY_TASK], attemptTimeoutMs: 20 }),
    ).rejects.toBeInstanceOf(ExperimentAttemptTimeoutError)
  })

  it('正常完成时返回报告并清除定时器', async () => {
    const l = scriptedLlm([{ text: RETRY_TASK.oracleCode, usage: true }])
    const r = await runTaskPerformanceAttempt(l.llm, {
      tasks: [RETRY_TASK],
      attemptTimeoutMs: 1000,
    })
    expect(r.passed).toBe(1)
    expect(r.uncertain).toBe(0)
  })

  it('非正数超时被拒绝（不是立即/永不超时）', async () => {
    await expect(
      runTaskPerformanceAttempt(silentLlm, { tasks: [RETRY_TASK], attemptTimeoutMs: 0 }),
    ).rejects.toBeInstanceOf(RangeError)
  })
})
