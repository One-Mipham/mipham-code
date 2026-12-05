/**
 * CLI argument validation for the `mipham` entry point.
 *
 * After every known subcommand (`update`, `daemon`, `attach`, ...) has been
 * dispatched, any remaining argument is a likely typo. This module classifies
 * a leftover argument as an unknown command (positional) or unknown option
 * (leading `-`/`--`) and suggests the closest known alternative via
 * Levenshtein distance, instead of silently launching the interactive CLI.
 *
 * It also owns the **value** domain of the one flag whose value is a named thing:
 * `parsePermissionFlag` below. Keeping the flag's spelling and its accepted values in
 * one module is what stops "the flag is known" and "the flag's value is understood"
 * from drifting apart.
 */

import { ALL_MODES } from '../core/permission-config'
import type { PermissionMode, SandboxMode } from './types'

export interface UnknownArgument {
  kind: 'command' | 'option'
  arg: string
  suggestions: string[]
}

const KNOWN_COMMANDS = [
  'update',
  'upgrade',
  'plugin',
  'workflow',
  'daemon',
  'attach',
  'agents',
  'agent',
  'goal',
  'schedule',
  'token',
  'help',
]

const KNOWN_FLAGS = [
  '--version',
  '-v',
  '-V',
  '--help',
  '-h',
  '--dump-config',
  '--profile',
  '--safe-mode',
  '--resume',
  '--continue',
  '--permission',
  '--provider',
  '--model',
  '-p',
  '--print',
  '--output-format',
  '--input-format',
  '--max-turns',
  '--max-cost',
  '--max-cost-currency',
  '--cwd',
  '--sandbox',
]

/**
 * Flags that consume the **next** argument as their value. That value is not a
 * command, so it must not go through the unknown-command check: with
 * `mipham --resume "my session"` the old scan found the first token that didn't
 * start with `-`, concluded the user had typed a command, and reported
 * `Unknown command: mipham my session` — blaming the session name and never
 * mentioning `--resume`, the one argument that was actually wrong.
 *
 * `--permission` is here for the same reason and for one more: `mipham attach <id>
 * --permission plan` reads the session id through `firstPositional`, and without this
 * entry it would have taken `plan` for a session id.
 *
 * `--provider`/`--model` are the same defect a third time, and here it was *measured*
 * rather than reasoned about: both shipped IDE integrations build
 * `mipham --provider <id> --model <id>` from their settings (`infrastructure/vscode/
 * extension.js`, `MiphamAction.kt`), and that command was answered with
 * `Unknown command: mipham deepseek` — the provider *value* blamed, the flag that was
 * actually wrong never mentioned, exit 1, no CLI. Their values are open (a provider may
 * be user-defined), so — unlike `--permission` — this module owns only their spelling.
 */
const VALUE_FLAGS = [
  '--resume',
  '--permission',
  '--provider',
  '--model',
  '--profile',
  '-p',
  '--print',
  '--output-format',
  '--input-format',
  '--max-turns',
  '--max-cost',
  '--max-cost-currency',
  '--cwd',
  '--sandbox',
]

/**
 * The first token that would be read as a command, skipping flags and the values
 * of value-taking flags. `null` when there is none.
 *
 * Exported for `bin/mipham.ts`'s attach path, which picks its session id the same
 * way: `args[1]` alone is wrong as soon as a value-taking flag comes first.
 */
export function firstPositional(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg.startsWith('-')) {
      // Only consume the next token when it can actually be a value. A bare
      // `-p --provider bogus` means "prompt from stdin": blindly `i++` would eat
      // `--provider` as the prompt and then report `bogus` as an unknown command.
      if (VALUE_FLAGS.includes(arg) && args[i + 1] && !args[i + 1]!.startsWith('-')) i++
      continue
    }
    return arg
  }
  return null
}

/** Levenshtein edit distance between two strings. */
function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i]![0] = i
  for (let j = 0; j <= n; j++) dp[0]![j] = j
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i]![j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1]![j - 1]!
          : 1 + Math.min(dp[i - 1]![j]!, dp[i]![j - 1]!, dp[i - 1]![j - 1]!)
  return dp[m]![n]!
}

/** Closest candidates within `maxDist` edits, nearest first. */
function closest(target: string, candidates: string[], maxDist = 3): string[] {
  return candidates
    .map((c) => ({ c, dist: levenshtein(target, c) }))
    .filter((x) => x.dist <= maxDist)
    .sort((a, b) => a.dist - b.dist)
    .map((x) => x.c)
}

/**
 * Return the first unknown argument (command or option), or null if all
 * arguments are recognized. Positional commands are checked first so an
 * unknown command keeps its existing message; unknown options (e.g.
 * `--cersion`, a typo of `--version`) are reported when no positional
 * command is present, instead of falling through to the interactive CLI.
 */
export function detectUnknownArgument(args: string[]): UnknownArgument | null {
  const firstArg = firstPositional(args)
  if (firstArg && !KNOWN_COMMANDS.includes(firstArg)) {
    return { kind: 'command', arg: firstArg, suggestions: closest(firstArg, KNOWN_COMMANDS) }
  }

  const unknownFlag = args.find((a) => a.startsWith('-') && !KNOWN_FLAGS.includes(a))
  if (unknownFlag) {
    return { kind: 'option', arg: unknownFlag, suggestions: closest(unknownFlag, KNOWN_FLAGS) }
  }

  return null
}

/**
 * `--permission <mode>` — the mode the session starts in.
 *
 * The accepted set is `ALL_MODES`, i.e. **exactly what the daemon accepts over the
 * wire** (its `set_mode` whitelist, pinned equal by
 * `test/integrity/permission-status-parity.test.ts` P7e). One set, three doors —
 * `config.yml`, this flag, the attach protocol — so a value legal at one door cannot be
 * silently illegal at another. The list itself is never written out here: it is derived
 * from `ALL_MODES` in both the message and `mipham --help`, because a hand-kept copy is
 * what drifts the day a mode is added.
 *
 * Deliberately **not** the legacy three-level spellings (`self`/`ask`/`bypass`) that
 * `setDefaultLevel` still maps. A flag is typed by the person reading its error message,
 * which names the spellings it takes; and `bypass` is a value the daemon rejects, so
 * accepting it here would make the same flag work locally and fail under
 * `mipham attach` — silently, since the daemon's answer is a correction, not an error.
 *
 * An unrecognized value is an **error**, never a fallback to `default`: `default` is
 * *wider* than most of what a user would have meant (`plan`, `acceptEdits`), so falling
 * back is a silent widening — the fail-open shape this file exists to prevent. Same
 * reasoning as bin's `--resume` guard, which refuses an unknown session name rather than
 * quietly starting a fresh one.
 *
 * Space form only (`--permission plan`), like `--resume`. The `=` form is refused **here**
 * rather than left to `detectUnknownArgument`, because `mipham attach` never runs that
 * scan (it returns before it) — without this line `mipham attach <id> --permission=plan`
 * would attach with the flag silently doing nothing, on the one path where nothing else
 * would have caught it.
 */
export function parsePermissionFlag(
  args: string[],
): { kind: 'absent' } | { kind: 'ok'; mode: PermissionMode } | { kind: 'error'; message: string } {
  const eqForm = args.find((a) => a.startsWith('--permission='))
  if (eqForm) {
    return {
      kind: 'error',
      message: `--permission takes its value as a separate argument: mipham --permission <mode> (got "${eqForm}")`,
    }
  }

  const at = args.indexOf('--permission')
  if (at === -1) return { kind: 'absent' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return { kind: 'error', message: `Usage: mipham --permission <${ALL_MODES.join('|')}>` }
  }
  if (!ALL_MODES.includes(raw as PermissionMode)) {
    return {
      kind: 'error',
      message: `Unknown permission mode: ${raw}\nValid modes: ${ALL_MODES.join(', ')}`,
    }
  }
  return { kind: 'ok', mode: raw as PermissionMode }
}

// ── 非交互模式（`-p/--print`）────────────────────────────────────────────────

/** `-p/--print` 的解析结果。`stdin` = flag 出现但没带 prompt，从管道读。 */
export type PrintFlag = { kind: 'none' } | { kind: 'stdin' } | { kind: 'prompt'; prompt: string }

/**
 * Parse `-p/--print`.
 *
 * The prompt is a **value**, not a command — it is listed in `VALUE_FLAGS` so the
 * unknown-command scan skips it, the same defect `--resume "my session"` had.
 * A following flag (or nothing) means "read the prompt from stdin": consuming it
 * would silently swallow `-p --safe-mode` as a prompt.
 */
export function parsePrintFlag(args: string[]): PrintFlag {
  const at = args.findIndex((a) => a === '-p' || a === '--print')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) return { kind: 'stdin' }
  return { kind: 'prompt', prompt: raw }
}

/** `--output-format` 的取值。 */
export type OutputFormat = 'text' | 'json' | 'stream-json'

export type ParsedOutputFormat =
  { kind: 'none' } | { kind: 'ok'; format: OutputFormat } | { kind: 'error'; message: string }

const OUTPUT_FORMATS: OutputFormat[] = ['text', 'json', 'stream-json']

/** Parse `--output-format`. Unknown or missing values are errors, never a fallback. */
export function parseOutputFormat(args: string[]): ParsedOutputFormat {
  const at = args.indexOf('--output-format')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return {
      kind: 'error',
      message: `Usage: mipham -p "<prompt>" --output-format <${OUTPUT_FORMATS.join('|')}>`,
    }
  }
  if (!OUTPUT_FORMATS.includes(raw as OutputFormat)) {
    return {
      kind: 'error',
      message: `Unknown output format: ${raw}\nValid formats: ${OUTPUT_FORMATS.join(', ')}`,
    }
  }
  return { kind: 'ok', format: raw as OutputFormat }
}

// ── CI 编排（`--continue` / `--max-turns` / `--input-format` / `--cwd`）──
//
// 四个 flag 有同一个要求：值域闭合、错误必说、互斥关系在**解析阶段**就拒绝。
// 「静默选一个」在脚本里等于把一个错误的编排当成成功的编排。

export type ContinueFlag = { kind: 'absent' } | { kind: 'ok' } | { kind: 'error'; message: string }

/**
 * `--continue`：续最近更新的会话。
 *
 * 与 `--resume <name>` 互斥 —— 两个都给了而静默让其中一个赢，脚本会以为
 * 续的是自己想要的那个会话。名字由调用方从 `SessionStore.getLatest()` 取。
 */
export function parseContinueFlag(args: string[]): ContinueFlag {
  if (!args.includes('--continue')) return { kind: 'absent' }
  if (args.includes('--resume')) {
    return {
      kind: 'error',
      message:
        'Use either --continue or --resume, not both.\n' +
        '--continue resumes the most recently updated session; --resume names one.',
    }
  }
  return { kind: 'ok' }
}

const MIN_MAX_TURNS = 1
const MAX_MAX_TURNS = 1_000

export type ParsedMaxTurns =
  { kind: 'none' } | { kind: 'ok'; turns: number } | { kind: 'error'; message: string }

/** `--max-turns <1..1000>`：一次用户回合内最多执行多少轮工具调用。 */
export function parseMaxTurnsFlag(args: string[]): ParsedMaxTurns {
  const eqForm = args.find((a) => a.startsWith('--max-turns='))
  if (eqForm) {
    return {
      kind: 'error',
      message: `--max-turns takes its value as a separate argument: mipham --max-turns <n> (got "${eqForm}")`,
    }
  }

  const at = args.indexOf('--max-turns')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return {
      kind: 'error',
      message: `Usage: mipham --max-turns <${MIN_MAX_TURNS}..${MAX_MAX_TURNS}>`,
    }
  }
  const turns = Number(raw)
  if (!Number.isInteger(turns) || turns < MIN_MAX_TURNS || turns > MAX_MAX_TURNS) {
    return {
      kind: 'error',
      message: `--max-turns must be an integer between ${MIN_MAX_TURNS} and ${MAX_MAX_TURNS} (got "${raw}")`,
    }
  }
  return { kind: 'ok', turns }
}

export type ParsedMaxCost =
  | { kind: 'none' }
  | { kind: 'ok'; amount: number; currency: 'USD' | 'CNY' }
  | { kind: 'error'; message: string }

/**
 * `--max-cost <amount> [--max-cost-currency USD|CNY]`: stop before the next
 * model request once this much has been spent. Zero is legal and means "send no
 * requests at all" — an odd choice, but a deliberate one, and refusing it here
 * would be inventing a different rule.
 *
 * The currency defaults to USD and must match the user's `pricing.json` entries;
 * a model priced in the other currency is refused rather than converted at a
 * rate we invented. The currency is a separate flag rather than a suffix on the
 * amount — `--max-cost 70cny` is a value this parser would otherwise have to
 * half-read.
 */
export function parseMaxCostFlag(args: string[]): ParsedMaxCost {
  for (const name of ['--max-cost', '--max-cost-currency'] as const) {
    const eqForm = args.find((a) => a.startsWith(`${name}=`))
    if (eqForm) {
      return {
        kind: 'error',
        message: `${name} takes its value as a separate argument (got "${eqForm}")`,
      }
    }
  }

  const at = args.indexOf('--max-cost')
  const currencyAt = args.indexOf('--max-cost-currency')
  if (at === -1) {
    if (currencyAt !== -1) {
      return { kind: 'error', message: '--max-cost-currency only applies with --max-cost' }
    }
    return { kind: 'none' }
  }

  const raw = args[at + 1]
  if (raw === undefined || raw.startsWith('-') || raw.trim() === '') {
    return { kind: 'error', message: 'Usage: mipham --max-cost <amount> (a finite number >= 0)' }
  }
  const amount = Number(raw.trim())
  if (!Number.isFinite(amount) || amount < 0) {
    return {
      kind: 'error',
      message: `--max-cost must be a finite number >= 0 (got "${raw}")`,
    }
  }

  let currency: 'USD' | 'CNY' = 'USD'
  if (currencyAt !== -1) {
    const rawCurrency = args[currencyAt + 1]
    if (rawCurrency !== 'USD' && rawCurrency !== 'CNY') {
      return {
        kind: 'error',
        message: `--max-cost-currency must be USD or CNY (got "${rawCurrency ?? ''}")`,
      }
    }
    currency = rawCurrency
  }

  return { kind: 'ok', amount, currency }
}

export type InputFormat = 'text' | 'stream-json'

export type ParsedInputFormat =
  { kind: 'none' } | { kind: 'ok'; format: InputFormat } | { kind: 'error'; message: string }

const INPUT_FORMATS: InputFormat[] = ['text', 'stream-json']

/** `--input-format text|stream-json`：`-p` 的输入是整段文本还是一行一条消息的 NDJSON。 */
export function parseInputFormat(args: string[]): ParsedInputFormat {
  const eqForm = args.find((a) => a.startsWith('--input-format='))
  if (eqForm) {
    return {
      kind: 'error',
      message: `--input-format takes its value as a separate argument: mipham --input-format <${INPUT_FORMATS.join('|')}> (got "${eqForm}")`,
    }
  }

  const at = args.indexOf('--input-format')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return {
      kind: 'error',
      message: `Usage: mipham -p --input-format <${INPUT_FORMATS.join('|')}>`,
    }
  }
  if (!INPUT_FORMATS.includes(raw as InputFormat)) {
    return {
      kind: 'error',
      message: `Unknown input format: ${raw}\nValid formats: ${INPUT_FORMATS.join(', ')}`,
    }
  }
  return { kind: 'ok', format: raw as InputFormat }
}

export type ParsedCwd =
  { kind: 'none' } | { kind: 'ok'; path: string } | { kind: 'error'; message: string }

/**
 * `--cwd <dir>`：在启动前切换会话目录。
 *
 * 它与 `--resume` / `--continue` 互斥：恢复会把记录的 cwd 装回去，两个都收下
 * 就只能静默让一个赢 —— 而用户无从知道赢的是哪个。
 *
 * 注意这里**不是**上游的 `--add-dir`：本构建的读取边界就是**一个**工作区目录
 * （`security/path.ts` 的 `resolveSafe`），没有多根白名单。加多根是安全模型的
 * 改动，不是一个 flag 的事；`--cwd` 解决的是「换一个 checkout 跑」这个真实需求。
 */
export function parseCwdFlag(args: string[]): ParsedCwd {
  const eqForm = args.find((a) => a.startsWith('--cwd='))
  if (eqForm) {
    return {
      kind: 'error',
      message: `--cwd takes its value as a separate argument: mipham --cwd <dir> (got "${eqForm}")`,
    }
  }

  const at = args.indexOf('--cwd')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return { kind: 'error', message: 'Usage: mipham --cwd <dir>' }
  }
  if (args.includes('--resume') || args.includes('--continue')) {
    return {
      kind: 'error',
      message:
        'Use either --cwd or --resume/--continue, not both.\n' +
        'A resumed session restores the working directory recorded in its log.',
    }
  }
  return { kind: 'ok', path: raw }
}

// ── 沙箱模式（`--sandbox`）──

export type ParsedSandbox =
  { kind: 'none' } | { kind: 'ok'; mode: SandboxMode } | { kind: 'error'; message: string }

const SANDBOX_MODES: readonly SandboxMode[] = ['off', 'workspace', 'strict']

/**
 * `--sandbox off|workspace|strict`。
 *
 * 与 `--permission` 同形：值域闭合、拼错拒绝。**不**把未知值退回 `off` ——
 * 一个拼错的沙箱开关被静默当成「关」，正是这个开关最危险的失效方式。
 */
export function parseSandboxFlag(args: string[]): ParsedSandbox {
  const eqForm = args.find((a) => a.startsWith('--sandbox='))
  if (eqForm) {
    return {
      kind: 'error',
      message: `--sandbox takes its value as a separate argument: mipham --sandbox <off|workspace|strict> (got "${eqForm}")`,
    }
  }

  const at = args.indexOf('--sandbox')
  if (at === -1) return { kind: 'none' }

  const raw = args[at + 1]
  if (!raw || raw.startsWith('-')) {
    return { kind: 'error', message: `Usage: mipham --sandbox <${SANDBOX_MODES.join('|')}>` }
  }
  if (!SANDBOX_MODES.includes(raw as SandboxMode)) {
    return {
      kind: 'error',
      message: `Unknown sandbox mode: ${raw}\nValid modes: ${SANDBOX_MODES.join(', ')}`,
    }
  }
  return { kind: 'ok', mode: raw as SandboxMode }
}
