import { describe, it, expect } from 'vitest'
import type { StreamChunk } from '../../src/shared'
import {
  runPrintStream,
  type PrintEngine,
  type PrintIo,
  type OutputFormat,
} from '../../src/commands/print-mode'

/** 假引擎：每个 prompt 回一组预置 chunk，并记录调用顺序。 */
function fakeEngine(byPrompt: Record<string, StreamChunk[]>): PrintEngine & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    async *process(prompt: string) {
      calls.push(prompt)
      for (const chunk of byPrompt[prompt] ?? []) yield chunk
    },
  }
}

function capture(): { io: PrintIo; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return {
    io: { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
    out,
    err,
  }
}

async function* prompts(items: string[]) {
  for (const item of items) yield item
}

function run(
  engine: PrintEngine,
  items: AsyncIterable<string>,
  format: OutputFormat = 'json',
  io: PrintIo,
) {
  return runPrintStream(engine, { prompts: items, format, sessionId: 's-1', io })
}

describe('runPrintStream — 多轮', () => {
  it('json 每轮一行结果，同一会话内顺序执行', async () => {
    const engine = fakeEngine({
      one: [{ type: 'text', content: 'first' }, { type: 'stop' }],
      two: [{ type: 'text', content: 'second' }, { type: 'stop' }],
    })
    const { io, out } = capture()

    const result = await run(engine, prompts(['one', 'two']), 'json', io)

    expect(result).toEqual({ exitCode: 0, turns: 2 })
    expect(engine.calls).toEqual(['one', 'two'])
    const lines = out
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ type: 'result', subtype: 'success', result: 'first' })
    expect(lines[1]).toMatchObject({ type: 'result', subtype: 'success', result: 'second' })
  })

  it('text 每轮以换行收尾', async () => {
    const engine = fakeEngine({
      one: [{ type: 'text', content: 'first' }],
      two: [{ type: 'text', content: 'second' }],
    })
    const { io, out } = capture()

    const result = await run(engine, prompts(['one', 'two']), 'text', io)

    expect(result.exitCode).toBe(0)
    expect(out.join('')).toBe('first\nsecond\n')
  })

  it('某轮出错即停：后面的 prompt 不再执行，退出码 1', async () => {
    const engine = fakeEngine({
      one: [{ type: 'text', content: 'ok' }],
      two: [{ type: 'error', error: 'boom' }],
      three: [{ type: 'text', content: 'never' }],
    })
    const { io, out } = capture()

    const result = await run(engine, prompts(['one', 'two', 'three']), 'json', io)

    expect(result.exitCode).toBe(1)
    expect(result.turns).toBe(2)
    expect(engine.calls).toEqual(['one', 'two'])
    const lines = out
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines[1]).toMatchObject({ is_error: true, error: 'boom' })
  })

  it('输入解析失败时已跑的回合结果保留，退出码 1 并报出行号', async () => {
    const engine = fakeEngine({ one: [{ type: 'text', content: 'ok' }] })
    const { io, out, err } = capture()

    async function* bad() {
      yield 'one'
      throw new Error('line 2: not valid JSON')
    }

    const result = await run(engine, bad(), 'json', io)

    expect(result.exitCode).toBe(1)
    expect(out.join('')).toContain('"result":"ok"')
    expect(err.join('')).toContain('line 2')
  })

  it('空 prompt 是用法错误', async () => {
    const engine = fakeEngine({})
    const { io, err } = capture()

    const result = await run(engine, prompts(['  ']), 'text', io)

    expect(result.exitCode).toBe(1)
    expect(engine.calls).toEqual([])
    expect(err.join('')).toContain('No prompt provided')
  })

  it('空输入不算成功（0 回合 = 什么都没跑）', async () => {
    const engine = fakeEngine({})
    const { io, err } = capture()

    const result = await run(engine, prompts([]), 'json', io)

    expect(result).toEqual({
      exitCode: 1,
      turns: 0,
      error: expect.stringContaining('No user messages'),
    })
    expect(err.join('')).toContain('No user messages')
  })
})
