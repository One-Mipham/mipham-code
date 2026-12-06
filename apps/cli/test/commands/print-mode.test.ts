import { describe, it, expect } from 'vitest'
import type { StreamChunk } from '../../src/shared'
import {
  runPrint,
  type PrintEngine,
  type PrintIo,
  type OutputFormat,
  UNCHECKED_ACTIONS_OPT_OUT_ENV,
} from '../../src/commands/print-mode'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { ProviderRegistry } from '../../src/providers/registry'
import { replayChunks } from '../../src/providers/llm-replay'

/** 假引擎：只喂 runPrint 真正消费的那一个方法（无网络、无 provider）。 */
function fakeEngine(chunks: StreamChunk[]): PrintEngine {
  return {
    async *process() {
      for (const chunk of chunks) yield chunk
    },
  }
}

/** 收集写入，不碰真 stdio —— 判据是「发了什么」，不是终端长什么样。 */
function capture(): { io: PrintIo; out: string[]; err: string[] } {
  const out: string[] = []
  const err: string[] = []
  return {
    io: {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
    },
    out,
    err,
  }
}

const run = (
  chunks: StreamChunk[],
  format: OutputFormat,
  prompt = 'do it',
  sessionId = 'session-1',
) => {
  const { io, out, err } = capture()
  return runPrint(fakeEngine(chunks), { prompt, format, sessionId, io }).then((result) => ({
    result,
    out: out.join(''),
    err: err.join(''),
  }))
}

describe('runPrint — text', () => {
  it('把 text 增量的内容原样写到 stdout，并以换行收尾', async () => {
    const { result, out } = await run(
      [{ type: 'text', content: 'hello ' }, { type: 'text', content: 'world' }, { type: 'stop' }],
      'text',
    )

    expect(result.exitCode).toBe(0)
    expect(out).toBe('hello world\n')
  })

  it('warning 走 stderr，不污染 stdout', async () => {
    const { result, out, err } = await run(
      [{ type: 'text', content: 'ok' }, { type: 'warning', content: 'heads up' }, { type: 'stop' }],
      'text',
    )

    expect(result.exitCode).toBe(0)
    expect(out).toBe('ok\n')
    expect(err).toContain('heads up')
  })

  it('error 走 stderr 并返回退出码 1，已产出的文本仍然保留', async () => {
    const { result, out, err } = await run(
      [
        { type: 'text', content: 'partial' },
        { type: 'error', error: 'provider failed' },
      ],
      'text',
    )

    expect(result.exitCode).toBe(1)
    expect(result.error).toContain('provider failed')
    expect(out).toBe('partial\n')
    expect(err).toContain('provider failed')
  })

  it('空 prompt 不调用引擎，直接报用法错误', async () => {
    const { result, out, err } = await run([{ type: 'text', content: 'never' }], 'text', '   ')

    expect(result.exitCode).toBe(1)
    expect(out).toBe('')
    expect(err).toContain('No prompt')
  })

  it('引擎抛错收敛成退出码 1，不做未捕获拒绝', async () => {
    const { io, out, err } = capture()
    const engine: PrintEngine = {
      async *process() {
        throw new Error('connection reset')
      },
    }

    const result = await runPrint(engine, {
      prompt: 'hi',
      format: 'text',
      sessionId: 's',
      io,
    })

    expect(result.exitCode).toBe(1)
    expect(result.error).toContain('connection reset')
    expect(out.join('')).toBe('')
    expect(err.join('')).toContain('connection reset')
  })
})

describe('runPrint — json', () => {
  it('stdout 恰好一个 JSON 对象，带结果、会话 id 与四桶用量', async () => {
    const { result, out } = await run(
      [
        { type: 'text', content: 'answer' },
        {
          type: 'usage',
          inputTokens: 10,
          outputTokens: 4,
          cacheReadTokens: 3,
          cacheWriteTokens: 2,
        },
        { type: 'stop' },
      ],
      'json',
    )

    expect(result.exitCode).toBe(0)
    const parsed = JSON.parse(out)
    expect(parsed).toMatchObject({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'answer',
      session_id: 'session-1',
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        cache_read_input_tokens: 3,
        cache_creation_input_tokens: 2,
      },
    })
  })

  it('error 时 is_error 为 true 且退出码为 1', async () => {
    const { result, out } = await run([{ type: 'error', error: 'boom' }], 'json')

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(out)
    expect(parsed.is_error).toBe(true)
    expect(parsed.subtype).toBe('error')
    expect(parsed.result).toBe('')
  })
})

describe('runPrint — 与真引擎的接缝', () => {
  it('真 QueryEngine + 回放流：text 契约与假引擎一致', async () => {
    // 假引擎证明的是渲染；这一条证明 `engine.process()` 实际交出的 chunk 形状
    // 也被同一份渲染正确消费 —— 接缝两侧各测一次。
    const registry = new ProviderRegistry(
      [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
      'test',
      'test-model',
    )
    registry.register('test', {
      config: {
        id: 'test',
        name: 'Test',
        protocol: 'openai-compatible',
        apiKey: 'key',
        models: [],
      },
      chat: async function* () {
        yield { type: 'text' as const, content: 'unused' }
      },
      listModels: async () => [],
      healthCheck: async () => true,
    } as never)

    const context = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    const engine = new QueryEngine(registry, context, new Map())
    engine.setLlm(
      replayChunks([
        [
          { type: 'text', content: 'from replay' },
          { type: 'usage', inputTokens: 1, outputTokens: 2 },
          { type: 'stop' },
        ],
      ]),
    )

    const { io, out } = capture()
    const result = await runPrint(engine, {
      prompt: 'hi',
      format: 'text',
      sessionId: 's',
      io,
    })

    expect(result.exitCode).toBe(0)
    expect(out.join('')).toBe('from replay\n')
  })
})

describe('runPrint — stream-json', () => {
  it('每个 chunk 一行 NDJSON，工具事件也在里面', async () => {
    const { result, out } = await run(
      [
        { type: 'text', content: 'a' },
        { type: 'tool_use', toolUse: { type: 'tool_use', id: 't1', name: 'Read', input: {} } },
        { type: 'stop' },
      ],
      'stream-json',
    )

    expect(result.exitCode).toBe(0)
    const lines = out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines.map((l) => l.type)).toEqual(['text', 'tool_use', 'stop'])
    expect(lines[1].toolUse.name).toBe('Read')
  })
})

describe('runPrint — unchecked auto-mode actions', () => {
  /** 假引擎：正常流 + 一个「本回合有过未检查动作」的计数。 */
  function engineWithUnchecked(chunks: StreamChunk[], count: number): PrintEngine {
    return {
      async *process() {
        for (const chunk of chunks) yield chunk
      },
      getUncheckedActionCount: () => count,
    }
  }

  const runEngine = (engine: PrintEngine, format: OutputFormat) => {
    const { io, out, err } = capture()
    return runPrint(engine, { prompt: 'do it', format, sessionId: 's', io }).then((result) => ({
      result,
      out: out.join(''),
      err: err.join(''),
    }))
  }

  it('有未检查动作时以退出码 1 结束，并在 stderr 说明原因', async () => {
    const { result, err } = await runEngine(
      engineWithUnchecked([{ type: 'text', content: 'done' }, { type: 'stop' }], 2),
      'text',
    )

    expect(result.exitCode).toBe(1)
    expect(result.error).toContain('did not run')
    expect(result.error).toContain('MIPHAM_DISABLE_UNCHECKED_ACTIONS_ERROR=1')
    expect(err).toContain('did not run')
  })

  it('json 模式下 is_error 为 true，且错误写进 payload', async () => {
    const { out } = await runEngine(
      engineWithUnchecked([{ type: 'text', content: 'done' }, { type: 'stop' }], 1),
      'json',
    )

    const payload = JSON.parse(out.trim())
    expect(payload.is_error).toBe(true)
    expect(payload.subtype).toBe('error')
    expect(payload.error).toContain('did not run')
  })

  it('计数为 0 时仍是成功（正对照）', async () => {
    const { result } = await runEngine(
      engineWithUnchecked([{ type: 'text', content: 'done' }, { type: 'stop' }], 0),
      'text',
    )

    expect(result.exitCode).toBe(0)
    expect(result.error).toBeUndefined()
  })

  it('设置 MIPHAM_DISABLE_UNCHECKED_ACTIONS_ERROR=1 时按成功处理', async () => {
    const previous = process.env[UNCHECKED_ACTIONS_OPT_OUT_ENV]
    process.env[UNCHECKED_ACTIONS_OPT_OUT_ENV] = '1'
    try {
      const { result } = await runEngine(
        engineWithUnchecked([{ type: 'text', content: 'done' }, { type: 'stop' }], 3),
        'text',
      )
      expect(result.exitCode).toBe(0)
    } finally {
      if (previous === undefined) delete process.env[UNCHECKED_ACTIONS_OPT_OUT_ENV]
      else process.env[UNCHECKED_ACTIONS_OPT_OUT_ENV] = previous
    }
  })
})
