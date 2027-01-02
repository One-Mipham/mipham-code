import { homedir, tmpdir } from 'node:os'
import { join, parse, win32 } from 'node:path'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import type { ToolDefinition, CredentialMaskingConfig } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'
import { maskSearchOutput } from '../../core/credential-masker'
import { matchPath } from '../../core/credential-masker/matcher'
import { internalProcessEnv } from '../../shared/git-env'

/** Grep stall guard: a search over a huge tree (or a pathological regex) must
 *  not hang the session for minutes. Matches the Bash tool's 120s ceiling. */
const GREP_TIMEOUT_MS = 120_000

/** How long `runSearch` waits after SIGTERM before escalating to SIGKILL. */
const KILL_GRACE_MS = 2_000

/**
 * How long the pipes may stay open after the escalate-to-SIGKILL deadline before
 * the search is abandoned outright.
 *
 * SIGKILL ends the child, but a *grandchild* that inherited the write end keeps
 * EOF from ever arriving, and `new Response(pipe).text()` has no timeout of its
 * own. Without this bound the tool's own "timed out" report would itself hang.
 */
const PIPE_DRAIN_GRACE_MS = 2_000

/**
 * Normalize the `include` argument into individual `--glob` patterns.
 *
 * Accepts a comma-separated list (`*.ts,*.tsx`) without splitting the commas
 * inside a brace alternation (`*.{ts,tsx}`), and strips a leading `./` — both
 * forms were passed verbatim to ripgrep and matched nothing.
 */
export function splitGlobList(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    const ch = list[i]
    if (ch === '{') depth++
    else if (ch === '}') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      out.push(list.slice(start, i))
      start = i + 1
    }
  }
  out.push(list.slice(start))
  return out.map((s) => s.trim().replace(/^\.\//, '')).filter((s) => s.length > 0)
}

/** Run a search command with a kill-timer; report whether the timeout fired. */
export interface SearchFallbackOptions {
  platform?: NodeJS.Platform
  pattern: string
  searchPath: string
  /** Windows only: file holding the pattern, passed to findstr as `/G:<file>`. */
  patternFile?: string
  /** Windows only: whether `searchPath` is a directory (then it gets `\*`). */
  isDirectory?: boolean
}

export type SearchFallback = { ok: true; cmd: string[] } | { ok: false; error: string }

/**
 * The command used when ripgrep is unavailable.
 *
 * POSIX keeps `find -exec grep`. On Windows `find` is a different program — the
 * cmd built-in that searches text — so the old fallback could never work there.
 * `findstr /S /N /R` has the same `path:line:text` output the caller parses.
 * The pattern travels through a temp file (`/G:`) rather than argv: Windows
 * re-parses its command line, and a pattern with spaces or quotes would not
 * survive it intact.
 */
export function buildSearchFallback(opts: SearchFallbackOptions): SearchFallback {
  const platform = opts.platform ?? process.platform
  if (platform !== 'win32') {
    return {
      ok: true,
      cmd: ['find', opts.searchPath, '-type', 'f', '-exec', 'grep', '-Hn', opts.pattern, '{}', '+'],
    }
  }

  if (!opts.patternFile) {
    return {
      ok: false,
      error: 'Windows search fallback needs a pattern file (findstr /G:); refusing to run find.',
    }
  }

  const target = opts.isDirectory ? win32.join(opts.searchPath, '*') : opts.searchPath
  return {
    ok: true,
    cmd: ['findstr', '/S', '/N', '/R', `/G:${opts.patternFile}`, target],
  }
}

export async function runSearch(
  cmd: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; timedOut: boolean; exitCode: number | null }> {
  // Same reasoning as `internalGitEnv`: this search is ours, not the user's
  // shell — ripgrep never needs an API key, and handing one down only makes it
  // reachable from a config file or a `--pre` child of the search.
  //
  // `RIPGREP_CONFIG_PATH` is the user's *global* ripgrep configuration: it can
  // inject `--glob` / `--type` / `--ignore-file` flags that silently change or
  // empty every search this tool performs. The args here are fixed, so the
  // config file is the only other input — a search must answer for the
  // repository being searched, not for a file the user forgot about.
  const env = internalProcessEnv()
  delete env.RIPGREP_CONFIG_PATH
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe', env })
  let timedOut = false
  const timers: ReturnType<typeof setTimeout>[] = []
  timers.push(
    setTimeout(() => {
      timedOut = true
      // SIGTERM first: rg releases its walker and flushes what it has. A process
      // that ignores it (or is stuck in uninterruptible I/O) would otherwise keep
      // the pipes open forever — the timeout would never reach the caller.
      proc.kill()
      timers.push(setTimeout(() => proc.kill(9), KILL_GRACE_MS))
    }, timeoutMs),
  )
  // 两条管道必须**并发**读。先读满 stdout 再读 stderr 会在子进程写满
  // stderr（~64 KB 管道缓冲）时死锁：它阻塞在 write 上不退出，stdout 也就
  // 永远读不到 EOF —— 只能等超时兜底，而超时会把「慢」和「错」说成同一件事。
  const finished = (async () => {
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    await proc.exited
    return { stdout, stderr, exitCode: proc.exitCode }
  })()

  const abandoned = new Promise<null>((resolve) => {
    timers.push(setTimeout(() => resolve(null), timeoutMs + KILL_GRACE_MS + PIPE_DRAIN_GRACE_MS))
  })

  const result = await Promise.race([finished, abandoned])
  for (const t of timers) clearTimeout(t)
  if (result === null) {
    // Nothing readable came back and the process would not die. Report it as the
    // timeout it is instead of waiting on fds nobody owns anymore.
    return { stdout: '', stderr: '', timedOut: true, exitCode: null }
  }
  return { ...result, timedOut }
}

/** grep 输出上限：超过则显式截断并附标记（不能静默丢内容——模型会误以为看全了）。 */
const GREP_MAX_OUTPUT_CHARS = 50_000

/** 截断 grep 输出：超限时加 "(truncated)" 标记，避免静默截断。 */
export function truncateGrepOutput(stdout: string): string {
  const out = stdout || '(no matches)'
  if (out.length <= GREP_MAX_OUTPUT_CHARS) return out
  return `${out.slice(0, GREP_MAX_OUTPUT_CHARS)}\n\n... (truncated)`
}

/**
 * 判断搜索根是否是「顶层目录」（家目录或文件系统根）。这类范围扫描的是海量
 * 文件树（macOS ~/Library 有数百万受保护文件），会让 rg exit 2、find 回退卡
 * 满 120s。顶层范围应 fail-fast，让模型指定项目目录，而不是静默全盘扫。
 */
export function isTopLevelScope(searchPath: string, home = homedir()): boolean {
  return searchPath === home || searchPath === parse(searchPath).root
}

/** 把未知异常变成一句可读的原因（`code` 才是可操作的部分：ENOENT / EAGAIN）。 */
function describeError(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? `${code}: ${err.message}` : err.message
  }
  return String(err)
}

/**
 * 只有「rg 不在 PATH」才该回退到 `find`。别的异常（EAGAIN / EPERM / spawn
 * 失败）说明 rg 装了却起不来 —— 那不是回退能解决的问题，再起一个 find 只会
 * 换来第二个失败，而错误信息里的「去装 ripgrep」会把排查方向整条带偏。
 */
function isMissingBinary(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if ((err as { code?: unknown }).code === 'ENOENT') return true
  // 有些抛出方只给句子不给 code。
  return /ENOENT|not found|no such file or directory/i.test(err.message)
}

export function createGrepTool(credentialConfig?: CredentialMaskingConfig): ToolDefinition {
  return {
    name: 'Grep',
    description:
      'Search file contents using ripgrep (rg) — the recommended code search tool. ' +
      '~10× faster than grep, with automatic fallback to grep if rg is unavailable. ' +
      'Use this for single-shot regex searches across files. ' +
      'Prefer Grep over Bash grep/rg for code search; use Bash only for complex ' +
      'multi-step pipelines (e.g., pipe to sort/uniq/wc, or chained find+xargs). ' +
      'Best practice: narrow scope with `path` (directory/file) and `include` ' +
      '(glob pattern, e.g. "*.ts") before searching. ' +
      'The `pattern` parameter accepts full regex syntax (e.g., "log.*Error", "\\bclass\\s+\\w+").',
    category: 'file',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search for' },
        path: { type: 'string', description: 'Directory or file to search in' },
        file_path: {
          type: 'string',
          description:
            'Alias for "path" — accepted so a caller that names the search root the way Read/Write/Edit do still lands where it meant to.',
        },
        include: { type: 'string', description: 'File pattern to include (e.g., "*.ts")' },
      },
      required: ['pattern'],
    },
    async execute(params, ctx) {
      const pattern = params.pattern as string
      // `file_path` is the alias callers reach for (Read/Write/Edit all use it).
      // Without it the value is dropped and the search silently falls back to `cwd`
      // — answering a question about the wrong tree without saying so.
      const explicitPath = (params.path as string) || (params.file_path as string) || undefined
      const searchPath = resolveSafe(ctx.cwd, explicitPath || '.', ctx.workspaceDirs)
      const include = params.include as string | undefined

      // Scope guard: a top-level search root (home or filesystem root) scans an
      // enormous tree and stalls the find fallback for minutes. Fail fast and
      // ask for a project-scoped path instead of silently scanning everything.
      if (!explicitPath && isTopLevelScope(searchPath)) {
        return {
          success: false,
          content: '',
          error:
            `Search scope is the home directory / filesystem root (${searchPath}) — too large ` +
            'and contains protected directories. Specify a project directory with "path", ' +
            'or cd into the project first.',
        }
      }

      // 1. ripgrep (fast path)
      // `.jj`/`.sl` are Jujutsu/Sapling metadata; ripgrep only ignores `.git`,
      // `.hg`, `.svn` and `.bzr` by default, so a search would descend into the
      // other VCS's copy of the worktree (CC 2.1.86-002). First, so an explicit
      // `include` can still name them.
      const rgArgs = [
        'rg',
        '-n',
        '--heading',
        '--color=never',
        // Without this, ripgrep treats the trailing `\r` of a CRLF line as part
        // of the line, so an end-of-line anchor (`foo$`) never matches on a
        // Windows file. Measured with rg 15.1.0: `printf 'foo\r\n' | rg 'foo$'`
        // misses, and matches with `--crlf` (CC 2.1.346-016).
        '--crlf',
        '-M',
        '500',
        '--glob',
        '!.jj',
        '--glob',
        '!.sl',
        pattern,
      ]
      // A comma-separated list is legal, and a brace alternation contains
      // commas of its own. Passing the raw string made both forms match
      // nothing (`*.{ts,tsx},*.js`, or any leading `./`) (CC 2.1.334-096).
      if (include) {
        for (const glob of splitGlobList(include)) rgArgs.push('--glob', glob)
      }
      rgArgs.push(searchPath)
      try {
        const { stdout, stderr, timedOut, exitCode } = await runSearch(
          rgArgs,
          ctx.cwd,
          GREP_TIMEOUT_MS,
        )
        if (timedOut) {
          return {
            success: false,
            content: '',
            error: `Grep timed out after ${GREP_TIMEOUT_MS / 1000}s — narrow scope with "path" and "include".`,
          }
        }
        if (exitCode === 1) return { success: true, content: '(no matches)' }
        if (exitCode === 0) {
          return {
            success: true,
            content: truncateGrepOutput(
              maskSearchOutput(stdout || '(no matches)', credentialConfig, 'heading'),
            ),
          }
        }
        // rg exit 2 (error, e.g. permission denied on protected dirs) — do NOT
        // fall back to the slow `find -type f` scan (it hits the same unreadable
        // paths and stalls on huge trees). Return partial matches if any, else
        // a clear narrow-scope error.
        if (stdout && stdout.trim()) {
          return {
            success: true,
            // 先截断正文、再拼注解：注解拼在截断之内的话，它自己会被切掉，
            // 模型拿到的就是一句没头没尾的提示。
            content:
              truncateGrepOutput(maskSearchOutput(stdout, credentialConfig, 'heading')) +
              '\n\n(rg exited 2 — some paths unreadable; narrow scope for complete results)',
          }
        }
        // The server's own reason, not a guess. A rejected pattern (a literal
        // line break without multiline mode, an unbalanced bracket) is exit 2
        // with empty stdout exactly like a permission error is — and telling
        // the caller "likely permission denied" sends it to narrow a path when
        // what it has to fix is the pattern.
        const reason = stderr.trim()
        if (reason) {
          return {
            success: false,
            content: '',
            error: `rg rejected the search: ${reason.slice(0, 500)}`,
          }
        }
        return {
          success: false,
          content: '',
          error:
            'rg error (exit 2) — likely permission denied on a large/protected tree. ' +
            'Narrow scope with "path" (project directory) and "include".',
        }
      } catch (err) {
        if (!isMissingBinary(err)) {
          return {
            success: false,
            content: '',
            error: `ripgrep failed: ${describeError(err)}`,
          }
        }
        // rg not installed → fall through to grep (find + grep fallback)
      }

      // 2. fallback: `find -type f -exec grep -Hn {} +`
      //    `-type f` skips symlinks (file and dir) so the fallback can't follow
      //    one out of the workspace — macOS BSD `grep -r` follows symlinks and
      //    would leak target contents, unlike ripgrep's default no-follow.
      let patternDir: string | undefined
      let isDirectory = true
      if (process.platform === 'win32') {
        patternDir = mkdtempSync(join(tmpdir(), 'mipham-grep-'))
        writeFileSync(join(patternDir, 'pattern.txt'), `${pattern}\n`, { mode: 0o600 })
        try {
          isDirectory = statSync(searchPath).isDirectory()
        } catch {
          // Missing path: findstr will report it; no need to guess here.
        }
      }
      const fallback = buildSearchFallback({
        pattern,
        searchPath,
        patternFile: patternDir ? join(patternDir, 'pattern.txt') : undefined,
        isDirectory,
      })
      if (!fallback.ok) {
        if (patternDir) rmSync(patternDir, { recursive: true, force: true })
        return { success: false, content: '', error: fallback.error }
      }
      try {
        const { stdout, stderr, timedOut, exitCode } = await runSearch(
          fallback.cmd,
          ctx.cwd,
          GREP_TIMEOUT_MS,
        )
        if (timedOut) {
          return {
            success: false,
            content: '',
            error: `Grep timed out after ${GREP_TIMEOUT_MS / 1000}s — narrow scope with "path" and "include".`,
          }
        }
        // 退出码 1 在 find 这里是**两件事**：真的没搜到，和「根本没搜成」
        // —— 目录不可读、grep 正则非法、grep 不在 PATH，BSD find 全都退 1。
        // 后者一律伴随 stderr，所以用 stderr 而非退出码分辨；不加这一刀，
        // 模型会被告知「没有匹配」，而真相是这次搜索压根没跑起来。
        if (exitCode === 1) {
          const err = stderr.trim()
          if (err) {
            return { success: false, content: '', error: `Search failed: ${err.slice(0, 500)}` }
          }
          return { success: true, content: '(no matches)' }
        }
        if (exitCode === 0) {
          // `find` cannot take ripgrep's `--glob`, so the fallback used to
          // ignore `include` entirely and report matches from files the caller
          // had excluded. Filter the `path:line:text` lines by the same globs.
          let text = stdout
          if (include) {
            const globs = splitGlobList(include)
            text = stdout
              .split('\n')
              .filter((line) => {
                if (!line) return false
                const m = /^(.+?):\d+:/.exec(line)
                if (!m) return true
                return globs.some((glob) => matchPath(m[1]!, glob))
              })
              .join('\n')
          }
          if (!text.trim()) return { success: true, content: '(no matches)' }
          return {
            success: true,
            content: truncateGrepOutput(maskSearchOutput(text, credentialConfig, 'filename')),
          }
        }
        return {
          success: false,
          content: '',
          error:
            `grep failed (exit ${exitCode})` +
            (stderr.trim() ? `: ${stderr.trim().slice(0, 500)}` : '') +
            (process.platform === 'win32'
              ? '. Install ripgrep: winget install BurntSushi.ripgrep.MSVC'
              : '. Install ripgrep: brew install ripgrep'),
        }
      } catch (err) {
        // 这里回退自己起不来 —— 报回退的真实原因，别再断言「rg 没装」
        // （走到这一步的路径本来就有「rg 没装」和「装了但起不来」两种）。
        return {
          success: false,
          content: '',
          error: `Search failed to start: ${describeError(err)}`,
        }
      } finally {
        if (patternDir) rmSync(patternDir, { recursive: true, force: true })
      }
    },
  }
}

export const grepToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('Grep'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(toolKey('Grep'), withValidation(createGrepTool(credentialConfig)))
  },
}
