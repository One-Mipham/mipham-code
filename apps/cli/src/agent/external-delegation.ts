/**
 * Explicit delegation to a locally installed external coding CLI (`codex` or
 * `claude`). Opt-in per call through the Agent tool's `external_cli` field.
 *
 * Uses `spawn` with an argv array (no shell), so the prompt is never
 * interpreted as shell syntax. Output is bounded and the child is killed on
 * timeout. There is no fallback to a shell or to a network service.
 */
import { spawn } from 'node:child_process'

export type ExternalCli = 'codex' | 'claude'

const MAX_OUTPUT_CHARS = 1_000_000
const DEFAULT_TIMEOUT_MS = 300_000

export function buildExternalCommand(
  cli: ExternalCli,
  prompt: string,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; args: string[] } {
  if (cli === 'codex') {
    return { command: env.MIPHAM_EXTERNAL_CODEX_BIN || 'codex', args: ['exec', prompt] }
  }
  return { command: env.MIPHAM_EXTERNAL_CLAUDE_BIN || 'claude', args: ['-p', prompt] }
}

export interface ExternalAgentResult {
  success: boolean
  output: string
  error?: string
  exitCode?: number | null
  truncated?: boolean
}

export function runExternalAgent(
  cli: ExternalCli,
  prompt: string,
  opts: { cwd: string; timeoutMs?: number; signal?: AbortSignal } = { cwd: process.cwd() },
): Promise<ExternalAgentResult> {
  const { command, args } = buildExternalCommand(cli, prompt)
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    let child: ReturnType<typeof spawn>
    const finish = (result: ExternalAgentResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const append = (current: string, chunk: string): string => {
      if (current.length >= MAX_OUTPUT_CHARS) {
        truncated = true
        return current
      }
      const next = current + chunk
      if (next.length > MAX_OUTPUT_CHARS) {
        truncated = true
        return next.slice(0, MAX_OUTPUT_CHARS)
      }
      return next
    }
    const timer = setTimeout(() => {
      try {
        child?.kill('SIGTERM')
      } catch {
        /* already exited */
      }
      finish({
        success: false,
        output: stdout,
        error: `External CLI "${cli}" timed out after ${timeoutMs}ms.`,
        truncated,
      })
    }, timeoutMs)
    const onAbort = (): void => {
      try {
        child?.kill('SIGTERM')
      } catch {
        /* already exited */
      }
      finish({ success: false, output: stdout, error: `External CLI "${cli}" was cancelled.` })
    }
    if (opts.signal?.aborted) {
      onAbort()
      return
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      child = spawn(command, args, {
        cwd: opts.cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (err) {
      finish({
        success: false,
        output: '',
        error: `Could not start external CLI "${cli}": ${err instanceof Error ? err.message : String(err)}`,
      })
      return
    }
    child.stdout?.on('data', (data: Buffer) => {
      stdout = append(stdout, data.toString('utf8'))
    })
    child.stderr?.on('data', (data: Buffer) => {
      stderr = append(stderr, data.toString('utf8'))
    })
    child.on('error', (err: NodeJS.ErrnoException) => {
      const hint =
        err.code === 'ENOENT'
          ? ` External CLI "${cli}" was not found on PATH. Install it or set MIPHAM_EXTERNAL_${cli.toUpperCase()}_BIN.`
          : ''
      finish({
        success: false,
        output: stdout,
        error: `Could not run external CLI "${cli}": ${err.message}.${hint}`,
      })
    })
    child.on('close', (code) => {
      const output = stdout.trim()
      const errText = stderr.trim()
      if (code === 0) {
        finish({ success: true, output, truncated, exitCode: 0 })
      } else {
        finish({
          success: false,
          output,
          exitCode: code,
          truncated,
          error:
            `External CLI "${cli}" exited with code ${code ?? 'unknown'}` +
            (errText ? `: ${errText.slice(-2000)}` : ''),
        })
      }
    })
  })
}
