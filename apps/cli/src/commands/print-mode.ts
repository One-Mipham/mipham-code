import type { StreamChunk } from '../shared'
import type { OutputFormat } from '../shared/arg-validation'

/**
 * 非交互模式（`-p/--print`）的流渲染与退出码。
 *
 * 与 Ink 完全无关：这里只消费 `engine.process()` 的 chunk，把同一份流分别渲染成
 * text / 单个 JSON 结果 / NDJSON 事件流。engine 的权限语义原样保留 —— 本模块从不
 * 调用 `setApprovalPrompter`，所以 `ask` 级调用在无 TTY 时仍是拒绝（不是挂起等输入）。
 *
 * 两种输入共用同一套回合渲染：
 * - `runPrint`：一条 prompt（参数或 stdin 全文）。
 * - `runPrintStream`：一串 prompt（`--input-format stream-json`），在同一会话里顺序执行。
 */

export type { OutputFormat }

/** 引擎在 print 模式下唯一被使用的能力（测试用假对象即可，不碰网络）。 */
export interface PrintEngine {
  process(input: string, signal?: AbortSignal): AsyncIterable<StreamChunk>
  /**
   * How many tool calls the last turn held back because `auto` mode's safety
   * check could not run. Optional so test doubles (and engines that predate the
   * counter) keep compiling; absent is treated as zero.
   */
  getUncheckedActionCount?(): number
}

/**
 * Opt out of failing a run whose actions were never checked.
 *
 * The default is to fail: a caller that asked for work and got exit 0 should be
 * able to trust that nothing was silently skipped. A caller who genuinely does
 * not care can say so explicitly rather than getting a false success.
 */
export const UNCHECKED_ACTIONS_OPT_OUT_ENV = 'MIPHAM_DISABLE_UNCHECKED_ACTIONS_ERROR'

/** The error text for a run with unchecked actions, or undefined when there are none. */
function uncheckedActionsError(engine: PrintEngine): string | undefined {
  const count = engine.getUncheckedActionCount?.() ?? 0
  if (count <= 0) return undefined
  if (process.env[UNCHECKED_ACTIONS_OPT_OUT_ENV] === '1') return undefined
  return (
    `${count} tool call${count === 1 ? '' : 's'} did not run because auto mode's safety ` +
    `check could not run (classifier unreachable, timed out, or unreadable). The result ` +
    `is incomplete. Set ${UNCHECKED_ACTIONS_OPT_OUT_ENV}=1 to treat this as success.`
  )
}

/** Turn an unchecked-action count into this turn's error, if any. */
function noteUncheckedActions(
  engine: PrintEngine,
  turn: TurnResult,
  io: PrintIo,
  format: OutputFormat,
): void {
  if (turn.error) return
  const message = uncheckedActionsError(engine)
  if (!message) return
  turn.error = message
  if (format === 'text') io.stderr(`✗ ${message}\n`)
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

export interface PrintStreamOptions {
  prompts: AsyncIterable<string>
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

export interface PrintStreamOutcome {
  exitCode: number
  /** 实际执行的回合数（不含解析失败、尚未开始的那些）。 */
  turns: number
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

interface TurnResult {
  text: string
  error?: string
  warnings: string[]
  usage: UsageTotals
}

/** 跑一个回合，并按输出格式渲染；不写 JSON 汇总（由调用方按单轮/多轮决定）。 */
async function consumeTurn(
  engine: PrintEngine,
  prompt: string,
  format: OutputFormat,
  io: PrintIo,
  signal?: AbortSignal,
): Promise<TurnResult> {
  let text = ''
  let error: string | undefined
  const warnings: string[] = []
  const usage: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  const absorb = (chunk: StreamChunk): void => {
    if (chunk.type === 'text') {
      const content = chunk.content ?? ''
      text += content
      if (format === 'text') io.stdout(content)
    } else if (chunk.type === 'warning') {
      const content = chunk.content ?? ''
      warnings.push(content)
      if (format === 'text') io.stderr(`⚠ ${content}\n`)
    } else if (chunk.type === 'error') {
      error = chunk.error ?? 'unknown error'
      if (format === 'text') io.stderr(`✗ ${error}\n`)
    } else if (chunk.type === 'usage') {
      usage.input += chunk.inputTokens ?? 0
      usage.output += chunk.outputTokens ?? 0
      usage.cacheRead += chunk.cacheReadTokens ?? 0
      usage.cacheWrite += chunk.cacheWriteTokens ?? 0
    }
  }

  try {
    for await (const chunk of engine.process(prompt, signal)) {
      absorb(chunk)
      if (format === 'stream-json') io.stdout(`${JSON.stringify(chunk)}\n`)
    }
  } catch (err) {
    // 未捕获的拒绝会让脚本看到一条 stack 而不是一个可判定的退出码；
    // 收敛成与 provider error 同一种结果。
    error = err instanceof Error ? err.message : String(err)
    if (format === 'text') io.stderr(`✗ ${error}\n`)
  }

  if (format === 'text') {
    if (text && !text.endsWith('\n')) io.stdout('\n')
  }

  return { text, error, warnings, usage }
}

function jsonResult(
  sessionId: string,
  turn: TurnResult,
  extra: Record<string, unknown> = {},
): string {
  const payload: Record<string, unknown> = {
    type: 'result',
    subtype: turn.error ? 'error' : 'success',
    is_error: turn.error !== undefined,
    result: turn.text,
    session_id: sessionId,
    usage: {
      input_tokens: turn.usage.input,
      output_tokens: turn.usage.output,
      cache_read_input_tokens: turn.usage.cacheRead,
      cache_creation_input_tokens: turn.usage.cacheWrite,
    },
    ...extra,
  }
  if (turn.error) payload.error = turn.error
  if (turn.warnings.length > 0) payload.warnings = turn.warnings
  return `${JSON.stringify(payload)}\n`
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

  const turn = await consumeTurn(engine, prompt, opts.format, io, opts.signal)
  noteUncheckedActions(engine, turn, io, opts.format)
  if (opts.format === 'json') io.stdout(jsonResult(opts.sessionId, turn))

  return { exitCode: turn.error ? 1 : 0, text: turn.text, error: turn.error }
}

/**
 * 多轮非交互：每个 prompt 走一个回合，同一引擎/会话。
 *
 * 某轮出错即停 —— 后续 prompt 可能依赖这一轮的产出，继续跑等于把错误往下传。
 * json 输出是 **NDJSON**：每轮一行 `type:"result"`，脚本按行读。
 */
export async function runPrintStream(
  engine: PrintEngine,
  opts: PrintStreamOptions,
): Promise<PrintStreamOutcome> {
  const io = opts.io ?? defaultIo
  let turns = 0

  try {
    for await (const prompt of opts.prompts) {
      if (opts.signal?.aborted) return { exitCode: 0, turns }

      if (!prompt.trim()) {
        const message = 'No prompt provided. Usage: mipham -p --input-format stream-json'
        io.stderr(`✗ ${message}\n`)
        return { exitCode: 1, turns, error: message }
      }

      const turn = await consumeTurn(engine, prompt, opts.format, io, opts.signal)
      turns++
      noteUncheckedActions(engine, turn, io, opts.format)
      if (opts.format === 'json') io.stdout(jsonResult(opts.sessionId, turn, { turn: turns }))
      if (turn.error) return { exitCode: 1, turns, error: turn.error }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    io.stderr(`✗ ${message}\n`)
    return { exitCode: 1, turns, error: message }
  }

  // An empty stream ran nothing. Reporting that as success is the shape this
  // repo keeps removing: the caller sees rc=0 and concludes work happened.
  if (turns === 0) {
    const message = 'No user messages on stdin. Usage: mipham -p --input-format stream-json'
    io.stderr(`✗ ${message}\n`)
    return { exitCode: 1, turns: 0, error: message }
  }

  return { exitCode: 0, turns }
}
