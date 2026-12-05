import type { StreamChunk } from '../shared'
import type { OutputFormat } from '../shared/arg-validation'

/**
 * 非交互模式（`-p/--print`）的流渲染与退出码。
 *
 * 与 Ink 完全无关：这里只消费 `engine.process()` 的 chunk，把同一份流分别渲染成
 * text / 单个 JSON 结果 / NDJSON 事件流。engine 的权限语义原样保留 —— 本模块从不
 * 调用 `setApprovalPrompter`，所以 `ask` 级调用在无 TTY 时仍是拒绝（不是挂起等输入）。
 */

export type { OutputFormat }

/** 引擎在 print 模式下唯一被使用的能力（测试用假对象即可，不碰网络）。 */
export interface PrintEngine {
  process(input: string, signal?: AbortSignal): AsyncIterable<StreamChunk>
}

export interface PrintIo {
  stdout(text: string): void
  stderr(text: string): void
}

export interface PrintOptions {
  prompt: string
  format: OutputFormat
  sessionId: string
  io?: PrintIo
  signal?: AbortSignal
}

export interface PrintOutcome {
  exitCode: number
  /** 会话产出的全部文本（json 模式 `result` 的同一个值）。 */
  text: string
  error?: string
}

const defaultIo: PrintIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
}

interface UsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** 把一次会话的 chunk 流渲染到 stdout/stderr，并给出进程退出码。 */
export async function runPrint(engine: PrintEngine, opts: PrintOptions): Promise<PrintOutcome> {
  const io = opts.io ?? defaultIo
  const prompt = opts.prompt

  // 空 prompt 不是「模型没话说」—— 请求根本没发出去。区分这两件事，
  // 脚本才不会把一次用法错误当成一次成功（退出码 0 + 空结果）。
  if (!prompt.trim()) {
    const message = 'No prompt provided. Usage: mipham -p "<prompt>" (or pipe stdin to -p)'
    io.stderr(`✗ ${message}\n`)
    return { exitCode: 1, text: '', error: message }
  }

  let text = ''
  let error: string | undefined
  const warnings: string[] = []
  const usage: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  const absorb = (chunk: StreamChunk): void => {
    if (chunk.type === 'text') {
      const content = chunk.content ?? ''
      text += content
      if (opts.format === 'text') io.stdout(content)
    } else if (chunk.type === 'warning') {
      const content = chunk.content ?? ''
      warnings.push(content)
      if (opts.format === 'text') io.stderr(`⚠ ${content}\n`)
    } else if (chunk.type === 'error') {
      error = chunk.error ?? 'unknown error'
      if (opts.format === 'text') io.stderr(`✗ ${error}\n`)
    } else if (chunk.type === 'usage') {
      usage.input += chunk.inputTokens ?? 0
      usage.output += chunk.outputTokens ?? 0
      usage.cacheRead += chunk.cacheReadTokens ?? 0
      usage.cacheWrite += chunk.cacheWriteTokens ?? 0
    }
  }

  try {
    for await (const chunk of engine.process(prompt, opts.signal)) {
      absorb(chunk)
      if (opts.format === 'stream-json') io.stdout(`${JSON.stringify(chunk)}\n`)
    }
  } catch (err) {
    // 未捕获的拒绝会让脚本看到一条 stack 而不是一个可判定的退出码；
    // 收敛成与 provider error 同一种结果。
    error = err instanceof Error ? err.message : String(err)
    if (opts.format === 'text') io.stderr(`✗ ${error}\n`)
  }

  if (opts.format === 'text') {
    if (text && !text.endsWith('\n')) io.stdout('\n')
  } else if (opts.format === 'json') {
    const payload: Record<string, unknown> = {
      type: 'result',
      subtype: error ? 'error' : 'success',
      is_error: error !== undefined,
      result: text,
      session_id: opts.sessionId,
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_read_input_tokens: usage.cacheRead,
        cache_creation_input_tokens: usage.cacheWrite,
      },
    }
    if (error) payload.error = error
    if (warnings.length > 0) payload.warnings = warnings
    io.stdout(`${JSON.stringify(payload)}\n`)
  }

  return { exitCode: error ? 1 : 0, text, error }
}
