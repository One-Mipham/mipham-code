/**
 * 观察式项目验证基线：从清单文件推导「该项目应有的机械检查」，再用**本轮
 * 实际执行过的命令**去比对。这里只读文件与命令字符串，不执行任何项目代码。
 *
 * 失败方向是刻意选的：匹配太严 ⇒ 多问一次；匹配太松 ⇒ 把没跑的检查当成
 * 跑过了。后者正是这道基线要消灭的静默放过。
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export type ProjectKind = 'rust' | 'node' | 'python' | 'go'

export interface CheckMatcher {
  /** 命令段开头的 token，逐字相同。 */
  prefix: string[]
  /** 其他同样算数的段首形式（如无锁文件时任一包管理器）。 */
  prefixAlternatives?: string[][]
  /** 还必须出现在段内的标志位（如 `--check`）。 */
  requiredFlags?: string[]
}

export interface ExpectedCheck {
  id: string
  /** 给人看的命令形态，也是报告里的「缺失项」名字。 */
  label: string
  matcher: CheckMatcher
}

export interface ProjectBaseline {
  kind: ProjectKind
  manifest: string
  sourceExtensions: string[]
  checks: ExpectedCheck[]
}

export interface TurnCommand {
  command: string
  ok: boolean
  seq: number
}

/** Engine-side config. `cwd` is resolved at check time so `/cd` is followed. */
export interface VerificationBaselineConfig {
  enabled: boolean
  cwd: string | (() => string)
}

export interface BaselineReport {
  expected: string[]
  ran: Array<{ command: string; ok: boolean; stale: boolean }>
  missing: string[]
}

const PACKAGE_RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun'])

function readable(path: string): string | null {
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return null
  }
}

function check(
  id: string,
  label: string,
  prefix: string[],
  requiredFlags?: string[],
): ExpectedCheck {
  return { id, label, matcher: { prefix, ...(requiredFlags ? { requiredFlags } : {}) } }
}

function detectRust(cwd: string): ProjectBaseline | null {
  if (!existsSync(join(cwd, 'Cargo.toml'))) return null
  const content = readable(join(cwd, 'Cargo.toml'))
  if (content === null) return null
  // Garbage in the manifest means no baseline: the derived commands could
  // never describe this directory.
  if (!/^\s*\[(?:package|workspace)\]/m.test(content)) return null
  return {
    kind: 'rust',
    manifest: 'Cargo.toml',
    sourceExtensions: ['.rs'],
    checks: [
      check('rust-fmt', 'cargo fmt --check', ['cargo', 'fmt'], ['--check']),
      check('rust-clippy', 'cargo clippy', ['cargo', 'clippy']),
      check('rust-test', 'cargo test', ['cargo', 'test']),
    ],
  }
}

const LOCK_RUNNERS: Array<[string, string]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['bun.lock', 'bun'],
]

/**
 * runner 取自**最近的**锁文件。只找 cwd 会把 monorepo 的子包（锁文件在
 * 仓库根）误判成 npm，于是 `pnpm test` 永远对不上 `npm test` —— 默认开启
 * 时这是每个写码轮次都误报。走到文件系统根为止；找不到返回 null（任一
 * 包管理器都算数）。
 */
function findNodeRunner(cwd: string): string | null {
  let dir = resolve(cwd)
  for (;;) {
    for (const [file, runner] of LOCK_RUNNERS) {
      if (existsSync(join(dir, file))) return runner
    }
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

function detectNode(cwd: string): ProjectBaseline | null {
  const raw = readable(join(cwd, 'package.json'))
  if (raw === null) return null
  let scripts: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw) as { scripts?: Record<string, unknown> }
    scripts = parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {}
  } catch {
    return null
  }

  const runner = findNodeRunner(cwd)
  const checks: ExpectedCheck[] = []
  const addScript = (id: string, script: string): void => {
    if (typeof scripts[script] !== 'string') return
    if (runner) {
      checks.push(check(id, `${runner} ${script}`, [runner, script]))
      return
    }
    // No lockfile anywhere: any of the four runners is a legitimate way to run
    // the script, so accept all of them.
    checks.push({
      id,
      label: `npm ${script}`,
      matcher: {
        prefix: ['npm', script],
        prefixAlternatives: [
          ['pnpm', script],
          ['yarn', script],
          ['bun', script],
        ],
      },
    })
  }
  addScript('node-test', 'test')
  addScript('node-lint', 'lint')
  if (typeof scripts.typecheck === 'string') {
    addScript('node-typecheck', 'typecheck')
  } else if (existsSync(join(cwd, 'tsconfig.json'))) {
    checks.push(check('node-tsc', 'tsc --noEmit', ['tsc'], ['--noEmit']))
  }
  addScript('node-format', 'format:check')

  return {
    kind: 'node',
    manifest: 'package.json',
    sourceExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
    checks,
  }
}

function detectPython(cwd: string): ProjectBaseline | null {
  if (!existsSync(join(cwd, 'pyproject.toml'))) return null
  const content = readable(join(cwd, 'pyproject.toml'))
  if (content === null) return null
  if (!/^\s*\[(?:project|tool\.)/m.test(content)) return null
  return {
    kind: 'python',
    manifest: 'pyproject.toml',
    sourceExtensions: ['.py'],
    checks: [
      check('python-ruff-check', 'ruff check', ['ruff', 'check']),
      check('python-ruff-format', 'ruff format --check', ['ruff', 'format'], ['--check']),
      check('python-pytest', 'pytest', ['pytest']),
    ],
  }
}

function detectGo(cwd: string): ProjectBaseline | null {
  if (!existsSync(join(cwd, 'go.mod'))) return null
  const content = readable(join(cwd, 'go.mod'))
  if (content === null) return null
  if (!/^\s*module\s+/m.test(content)) return null
  return {
    kind: 'go',
    manifest: 'go.mod',
    sourceExtensions: ['.go'],
    checks: [
      check('go-fmt', 'gofmt -l', ['gofmt'], ['-l']),
      check('go-vet', 'go vet', ['go', 'vet']),
      check('go-test', 'go test', ['go', 'test']),
    ],
  }
}

/** 先命中先得；任何读取/解析失败都返回 null（基线静默不启用）。 */
export function detectProjectBaseline(cwd: string): ProjectBaseline | null {
  return detectRust(cwd) ?? detectNode(cwd) ?? detectPython(cwd) ?? detectGo(cwd)
}

function commandSegments(command: string): string[][] {
  return command
    .split(/[;&|]{1,2}/)
    .map((segment) => segment.trim().split(/\s+/).filter(Boolean))
    .filter((tokens) => tokens.length > 0)
}

/**
 * 命令是否覆盖某个检查。按 `&&`/`||`/`;`/`|` 切段后做段首前缀匹配；
 * 含 `--help`/`-h` 的段不算执行。包管理器的可选 `run` 跳过（`pnpm run test`
 * 等价 `pnpm test`），且只对包管理器生效。
 */
export function commandCovers(matcher: CheckMatcher, command: string): boolean {
  const prefixes = [matcher.prefix, ...(matcher.prefixAlternatives ?? [])]
  for (const original of commandSegments(command)) {
    if (original.includes('--help') || original.includes('-h')) continue
    for (const prefix of prefixes) {
      let tokens = original
      if (PACKAGE_RUNNERS.has(prefix[0] ?? '') && tokens[1] === 'run') {
        tokens = [tokens[0]!, ...tokens.slice(2)]
      }
      if (!prefix.every((token, i) => tokens[i] === token)) continue
      if (
        matcher.requiredFlags &&
        !matcher.requiredFlags.every((flag) => original.includes(flag))
      ) {
        continue
      }
      return true
    }
  }
  return false
}

/** 本轮是否写了该项目的源码文件（只认扩展名）。 */
export function hasSourceWrite(baseline: ProjectBaseline, paths: Iterable<string>): boolean {
  for (const path of paths) {
    const lower = path.toLowerCase()
    if (baseline.sourceExtensions.some((ext) => lower.endsWith(ext))) return true
  }
  return false
}

/**
 * 汇总本轮命令。`stale` 的命令仍然列出来（作者需要看到自己跑过什么），
 * 但只有发生在最近一次源码写入之后的命中才算覆盖。
 */
export function evaluateBaseline(
  baseline: ProjectBaseline,
  commands: TurnCommand[],
  lastSourceWriteSeq: number,
): BaselineReport {
  const ran: BaselineReport['ran'] = []
  const covered = new Set<string>()

  for (const command of commands) {
    const matched = baseline.checks.filter((c) => commandCovers(c.matcher, command.command))
    if (matched.length === 0) continue
    const stale = command.seq <= lastSourceWriteSeq
    ran.push({ command: command.command, ok: command.ok, stale })
    if (!stale) for (const c of matched) covered.add(c.label)
  }

  return {
    expected: baseline.checks.map((c) => c.label),
    ran,
    missing: baseline.checks.filter((c) => !covered.has(c.label)).map((c) => c.label),
  }
}
