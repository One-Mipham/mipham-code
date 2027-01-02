import { resolve } from 'node:path'
import type { CredentialMaskingConfig, ToolDefinition } from '../../shared/index.ts'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../../config/defaults'
import { findWorktreeMarker } from '../../core/paths.ts'
import { isWithin } from '../../security/path.ts'
import { getSandboxCommand } from '../../security/sandbox'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'

/** Generous enough for a clone or fetch, short enough to bound a hung git. */
const GIT_TIMEOUT_MS = 120_000

// P0-4 (v2.1.222 alignment): Regex-based word-boundary patterns replace
// fragile substring matching. Each pattern describes what it blocks.
export const DANGEROUS_GIT_PATTERNS: Array<{ pattern: RegExp; description: string }> = [
  // Destructive push
  { pattern: /\bpush\s+[^\u0000]*--force(?:-with-lease)?\b/, description: 'push --force' },
  { pattern: /\bpush\s+[^\u0000]*-[fF]\b/, description: 'push -f (force)' },
  { pattern: /\bpush\s+--delete\b/, description: 'push --delete (remote branch deletion)' },
  { pattern: /\bpush\s+--mirror\b/, description: 'push --mirror' },
  // Destructive reset
  { pattern: /\breset\s+--hard\b/, description: 'reset --hard' },
  { pattern: /\breset\s+--merge\b/, description: 'reset --merge' },
  { pattern: /\breset\s+--keep\b/, description: 'reset --keep' },
  // Destructive clean
  { pattern: /\bclean\s+-[a-z]*f[a-z]*d[a-z]*\b/, description: 'clean -fd' },
  { pattern: /\bclean\s+-[a-z]*d[a-z]*f[a-z]*\b/, description: 'clean -fd' },
  { pattern: /\bclean\s+-[a-z]*x[a-z]*\b/, description: 'clean -x (remove ignored files)' },
  // Force-delete branch
  { pattern: /\bbranch\s+-D\b/, description: 'branch -D (force delete)' },
  { pattern: /\bbranch\s+--delete\s+--force\b/, description: 'branch --delete --force' },
  // Rebase (potentially destructive)
  { pattern: /\brebase\s+--onto\b/, description: 'rebase --onto' },
  // Force checkout (overwrites local changes)
  { pattern: /\bcheckout\s+[^\u0000]*(?:--force|-f)\b/, description: 'checkout --force' },
  // Stash manipulation
  { pattern: /\bstash\s+drop\b/, description: 'stash drop' },
  { pattern: /\bstash\s+clear\b/, description: 'stash clear' },
  // Identity spoofing via config — writes only. Reading (`git config user.name`,
  // `git config --get user.email`, `--list`) is routine diagnostics, not spoofing;
  // the old `config\s+.*user\.` refused every read of the identity too.
  {
    pattern:
      /(?:^|\s)config\s+[^;&|\n\u0000]*\buser\.[A-Za-z0-9._-]+["']?(?:\s*=\s*[^\s;&|#]+|\s+(?!-{1,2}[A-Za-z])(?!\d*[<>])[^\s;&|#]+)/,
    description: 'config user.* (identity spoofing)',
  },
  {
    pattern:
      /(?:^|\s)config\s+(?=[^;&|\n\u0000]*(?:--unset(?:-all)?|--replace-all|--add|--rename-section|--remove-section|--edit|-e)\b)[^;&|\n\u0000]*\buser\./,
    description: 'config user.* (identity spoofing)',
  },
  // Remote manipulation (repo redirection / exfiltration)
  { pattern: /\bremote\s+(?:add|set-url|rename)\b/, description: 'remote add/set-url/rename' },
  // History rewrite
  { pattern: /\bcommit\s+[^\u0000]*--amend\b/, description: 'commit --amend (history rewrite)' },
  {
    pattern: /\bcommit\s+[^\u0000]*(?:--no-verify|-n)\b/,
    description: 'commit --no-verify/-n (hook bypass)',
  },
  // Command-execution vectors via git config
  {
    pattern: /(?:-c\s+|--config[=\s]|config\s+)core\.(?:sshCommand|pager|askpass|editor)/,
    description: 'git core.* command execution (sshCommand/pager/askpass/editor)',
  },
  {
    pattern: /(?:-c\s+|--config[=\s]|config\s+)(?:alias\.|credential\.helper)/,
    description: 'git alias/credential.helper command execution',
  },
]

/**
 * Render argv tokens for DANGEROUS_GIT_PATTERNS: structural spaces separate
 * tokens, while whitespace *inside* a token (a quoted commit message or grep
 * pattern) becomes NUL so `.*` / `\s+` cannot match across its words.
 */
export function gitPatternSurface(tokens: string[]): string {
  return tokens.map((token) => token.replace(/\s+/g, '\u0000')).join(' ')
}

/**
 * Check if the command references paths outside the current working directory
 * when operating in a worktree context.
 */
function isOutsideWorktree(argv: string[], cwd: string): string | null {
  // 标记取自 core/paths.ts：新目录与历史 .claude/worktrees/ 都认，隔离度只增不减。
  const marker = findWorktreeMarker(cwd)
  if (!marker) return null

  // Extract the project root (everything before the worktree marker)
  const worktreeRoot = marker.root

  // Read path-valued options from argv rather than raw text: quoted paths
  // (`--work-tree="/other"`) and separate-argument forms (`-C /other`,
  // `--work-tree /other`) are the same option to git but were missed by the
  // old raw regex. A value hidden inside a quoted message stays one token.
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    let refPath: string | undefined
    for (const opt of ['--work-tree', '--git-dir']) {
      if (arg === opt) {
        refPath = argv[i + 1]
        i++
        break
      }
      if (arg.startsWith(`${opt}=`)) {
        refPath = arg.slice(opt.length + 1)
        break
      }
    }
    if (refPath === undefined && arg === '-C') {
      refPath = argv[i + 1]
      i++
    } else if (refPath === undefined && arg.startsWith('-C') && arg.length > 2) {
      refPath = arg.slice(2)
    }
    if (refPath === undefined) continue

    // 归一后按**路径分段**判归属，不用字符串前缀：此前 `refPath.startsWith(cwd)`
    // 从不解析 `..`，`--work-tree=/proj/../etc` 因为「以 /proj/ 开头」被放行，
    // 而 git 拿到的是 /etc。判据与 Bash 守卫（resolveWorktreeEscape）同一套。
    const resolved = resolve(cwd, refPath)
    if (!isWithin(resolved, cwd) && !isWithin(resolved, worktreeRoot)) {
      return `Git command references path outside worktree: ${refPath}`
    }
  }

  return null
}

/**
 * Git options whose value is a program git will execute. The regex list above
 * covers command execution reached through config keys; these are the ones it
 * does not name at all, and each was confirmed to run an arbitrary local
 * program: `ls-remote --upload-pack=/tmp/x.sh <path>`, `push --receive-pack=…`,
 * and `--exec-path=<dir>` followed by a planted `<dir>/git-<subcommand>`.
 */
const PROGRAM_EXECUTING_OPTIONS = ['--upload-pack', '--receive-pack', '--exec-path']

/**
 * `git filter-branch` options whose value is a shell command. `--subdirectory-filter`
 * is deliberately absent: it names a directory, not a program.
 */
const FILTER_BRANCH_EXEC_OPTIONS = new Set([
  '--setup',
  '--env-filter',
  '--tree-filter',
  '--index-filter',
  '--parent-filter',
  '--msg-filter',
  '--commit-filter',
  '--tag-name-filter',
])

/** Options that consume the next argv token and take no value of interest here. */
const GLOBAL_OPTIONS_WITH_VALUE = new Set([
  '-c',
  '--config',
  '-C',
  '--git-dir',
  '--work-tree',
  '--namespace',
])

/** Index of the git subcommand, skipping global options and their values. */
function subcommandIndex(argv: string[]): number {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (GLOBAL_OPTIONS_WITH_VALUE.has(arg)) {
      i++
      continue
    }
    if (arg.startsWith('-')) continue
    return i
  }
  return -1
}

/**
 * Shared-ref rewrite judgement on git argv (without the leading `git` word).
 *
 * Worktrees share `refs/` with the main checkout, so a subagent isolated in a
 * worktree can still move `main` through git itself. Matching parsed tokens,
 * not raw text, keeps quoted commit messages / grep patterns from looking like
 * subcommands while covering wrappers and global options at the call site.
 */
export function detectSharedRefRewriteArgv(argv: string[]): { description: string } | null {
  const at = subcommandIndex(argv)
  if (at === -1) return null
  const sub = argv[at]!
  const rawArgs = argv.slice(at + 1)
  const endOfOptions = rawArgs.indexOf('--')
  const args = endOfOptions === -1 ? rawArgs : rawArgs.slice(0, endOfOptions)
  const has = (...flags: string[]): boolean => args.some((arg) => flags.includes(arg))

  if (sub === 'update-ref') {
    return { description: 'update-ref (writes a ref directly)' }
  }
  if (sub === 'symbolic-ref') {
    return { description: 'symbolic-ref (repoints a ref)' }
  }
  if (sub === 'branch' && has('-f', '--force', '-m', '-M', '--move', '-d', '-D', '--delete')) {
    return { description: 'branch -f/-m/-d (force-move, rename or delete a branch)' }
  }
  if (sub === 'checkout' && has('-B')) {
    return { description: 'checkout -B (reset a branch)' }
  }
  if (sub === 'switch' && has('-C')) {
    return { description: 'switch -C (reset a branch)' }
  }
  if (sub === 'worktree' && has('remove', 'prune')) {
    return { description: 'worktree remove/prune (removes a sibling checkout)' }
  }
  if (sub === 'tag' && has('-f', '--force', '-d', '--delete')) {
    return { description: 'tag -f/-d (force-move or delete a tag)' }
  }
  return null
}

/**
 * Subcommands whose *own* argument is a program for git to run:
 * `bisect run <cmd>`, `submodule foreach <cmd>`, `rebase --exec <cmd>`,
 * and `filter-branch`'s `--*-filter <cmd>` options. Like the option list above,
 * these are code execution reached without the approval prompt Bash would have
 * shown. `maintenance register` only takes a config file; `scalar` is not a git
 * subcommand, so neither is listed.
 */
function findProgramExecutingSubcommand(argv: string[]): string | null {
  const at = subcommandIndex(argv)
  if (at === -1) return null
  const sub = argv[at]!
  const next = argv[at + 1]

  if (sub === 'bisect' && next === 'run') {
    return `bisect run ${argv[at + 2] ?? ''}`.trim()
  }

  if ((sub === 'submodule' || sub === 'submodule--helper') && next === 'foreach') {
    return `${sub} foreach ${argv[at + 2] ?? ''}`.trim()
  }

  if (sub === 'rebase') {
    for (const arg of argv.slice(at + 1)) {
      // `-x` and `--exec` run a command; short flags may be combined (`-ix`).
      if (arg === '--exec' || /^-[a-zA-Z]*x[a-zA-Z]*$/.test(arg)) return `rebase ${arg}`
      if (arg.startsWith('--exec=')) return arg
    }
  }

  if (sub === 'filter-branch') {
    for (const arg of argv.slice(at + 1)) {
      const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (FILTER_BRANCH_EXEC_OPTIONS.has(name)) return `filter-branch ${arg}`
    }
  }

  return null
}

/** Config keys whose value git runs as a program. */
const PROGRAM_EXECUTING_CONFIG_KEY =
  /^(?:core\.(?:sshCommand|pager|askpass|editor)|alias\.|credential\.helper)/i

/**
 * Find an argv entry that makes git execute a program the caller named.
 *
 * This runs on the parsed argv rather than the raw command string. The regex
 * list above is organised by *spelling*, so it has to anticipate every way the
 * text can be written — `" -c " + "core.pager=…" ` written with quotes between
 * the two halves never matches it, yet git receives the same two tokens. argv
 * is what git actually gets, so it has no such gap.
 */
export function findProgramExecutingArg(argv: string[]): string | null {
  const subcommand = findProgramExecutingSubcommand(argv)
  if (subcommand !== null) return subcommand

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!

    for (const opt of PROGRAM_EXECUTING_OPTIONS) {
      // `--upload-pack=<exec>` and `--upload-pack <exec>` are both accepted.
      if (arg === opt) return `${arg} ${argv[i + 1] ?? ''}`
      if (arg.startsWith(`${opt}=`)) return arg
    }

    // `--config-env=<key>=<env-var>` sets a config key from the environment;
    // the key is still what decides whether git runs a program.
    if (arg.startsWith('--config-env=')) {
      const spec = arg.slice('--config-env='.length)
      const eq = spec.indexOf('=')
      const key = eq === -1 ? spec : spec.slice(0, eq)
      if (PROGRAM_EXECUTING_CONFIG_KEY.test(key)) return arg
    }

    // `-c<key>=<value>` / `--config=<key>=<value>`. `--config=…` is checked
    // first so `/^-c[^-]/` cannot swallow it.
    const attached = arg.startsWith('--config=')
      ? arg.slice('--config='.length)
      : /^-c[^-]/.test(arg)
        ? arg.slice(2)
        : null
    if (attached !== null && PROGRAM_EXECUTING_CONFIG_KEY.test(attached)) return arg

    // `-c <key>=<value>` / `--config <key>=<value>`. A bare `-c` also means
    // "reuse this commit" for `git commit`, but that value never contains `=`,
    // so the config read cannot swallow it.
    if ((arg === '-c' || arg === '--config') && i + 1 < argv.length) {
      const next = argv[i + 1]!
      if (next.includes('=') && PROGRAM_EXECUTING_CONFIG_KEY.test(next)) {
        return `${arg} ${next}`
      }
    }
  }

  // `git config [--global|--local|…] <key> <value>`: options between the
  // subcommand and the key used to break the spelling-based patterns, so
  // `config --global alias.x !sh` slipped through. Inspect the parsed
  // subcommand's arguments, where ordering/options cannot hide the key.
  const at = subcommandIndex(argv)
  if (at !== -1 && argv[at] === 'config') {
    for (const arg of argv.slice(at + 1)) {
      if (PROGRAM_EXECUTING_CONFIG_KEY.test(arg)) return `config ${arg}`
    }
  }
  return null
}

/**
 * Split a git command string into argv tokens, honoring shell-style quoting
 * (single quotes, double quotes, and backslash escapes). Unlike a naive
 * `split(/\s+/)`, this keeps `-m "multi word message"` as a single argument
 * instead of splitting it into separate tokens.
 */
/**
 * Detect unquoted shell control operators in the command string.
 *
 * The Git tool executes `git` directly via argv (never through a shell) for safety.
 * Models nevertheless write pipelines/chains/redirections into `command`
 * (real-session signals: 12 failures like `push 2>&1 | tail -5`). Passing those
 * operators to git produces cryptic `unknown switch`/`pathspec` errors; reject
 * them explicitly and point at Bash instead. Quoted/escaped operators (e.g. in a
 * commit message) are ordinary characters and allowed.
 */
export function findUnquotedShellOperator(command: string): string | null {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (inSingle) {
      if (ch === "'") inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '\\') {
        i++
        continue
      }
      if (ch === '"') inDouble = false
      continue
    }
    if (ch === "'") {
      inSingle = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '\n' || ch === '\r') {
      if (command.slice(0, i).trim() !== '' && command.slice(i + 1).trim() !== '') {
        return 'newline'
      }
      continue
    }
    if (ch === '&') return command[i + 1] === '&' ? '&&' : '&'
    if (ch === '|') return command[i + 1] === '|' ? '||' : '|'
    if (ch === ';' || ch === '>' || ch === '<' || ch === '`') return ch
    if (ch === '$' && command[i + 1] === '(') return '$('
  }
  return null
}

export function splitCommand(command: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!

    if (inSingle) {
      if (ch === "'") inSingle = false
      else current += ch
      continue
    }

    if (inDouble) {
      if (ch === '"') inDouble = false
      else if (ch === '\\' && i + 1 < command.length && '$`"\\'.includes(command[i + 1]!)) {
        current += command[++i]!
      } else {
        current += ch
      }
      continue
    }

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
      continue
    }

    if (ch === "'") {
      inSingle = true
    } else if (ch === '"') {
      inDouble = true
    } else if (ch === '\\' && i + 1 < command.length) {
      current += command[++i]!
    } else {
      current += ch
    }
  }

  if (current !== '') tokens.push(current)
  return tokens
}

export function createGitTool(
  credentialConfig: CredentialMaskingConfig = DEFAULT_CREDENTIAL_MASKING_CONFIG,
): ToolDefinition {
  return {
    name: 'Git',
    description:
      'Execute git commands directly (no shell). Dangerous operations (force push, hard reset) are blocked. Shell operators (|, &&, ;, >, etc.) are not supported — use the Bash tool for pipelines, redirection, or chained commands.',
    category: 'exec',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'Git subcommand + args (e.g., "status", "log --oneline")',
        },
      },
      required: ['command'],
    },
    async execute(params, ctx) {
      const command = params.command as string

      const argv = splitCommand(command)

      // Match the git invocation's argv tokens, not dangerous-looking text
      // quoted inside a commit message or grep pattern.
      const patternSurface = gitPatternSurface(argv)
      for (const { pattern, description } of DANGEROUS_GIT_PATTERNS) {
        if (pattern.test(patternSurface)) {
          return {
            success: false,
            content: '',
            error: `Dangerous git command blocked: "${description}". Run manually if intended.`,
          }
        }
      }

      // P0-4: Worktree isolation — block commands referencing outside paths
      const worktreeErr = isOutsideWorktree(argv, ctx.cwd)
      if (worktreeErr) {
        return {
          success: false,
          content: '',
          error: `Worktree isolation: ${worktreeErr}. Blocked for safety.`,
        }
      }

      // Same shared-ref floor as Bash: a subagent in a worktree gets no vote
      // on refs the main checkout is standing on, whichever tool runs git.
      if (findWorktreeMarker(ctx.cwd) && ctx.isSubAgent) {
        const rewrite = detectSharedRefRewriteArgv(argv)
        if (rewrite) {
          return {
            success: false,
            content: '',
            error:
              `Worktree isolation: "${rewrite.description}" rewrites a ref shared with the ` +
              `main checkout. Ask the main session to run it if that is what you intend.`,
          }
        }
      }

      // Git runs without an approval prompt (`permission: 'self'`), so an option
      // that names a program to execute is a code-execution path Bash would have
      // had to ask for. Checked on argv, which is what git is handed below.
      const execArg = findProgramExecutingArg(argv)
      if (execArg) {
        return {
          success: false,
          content: '',
          error: `Dangerous git option blocked: "${execArg}" makes git run an arbitrary program. Run manually if intended.`,
        }
      }

      const shellOperator = findUnquotedShellOperator(command)
      if (shellOperator) {
        return {
          success: false,
          content: '',
          error: `Shell operator "${shellOperator}" is not supported by the Git tool (git is executed directly, without a shell). Use the Bash tool for pipelines, redirection, or chained commands.`,
        }
      }

      try {
        // The environment a git child gets is the same contract Bash's children
        // get: sensitive variables are replaced by the sentinel, never handed
        // over in the clear. This is not a cosmetic difference — `pre-commit`
        // hooks, `filter.*` drivers and credential helpers are repository-
        // supplied code, and the model can run any of them by asking for
        // `git checkout` / `git commit` in a cloned repository.
        let spawnEnv: Record<string, string | undefined> = process.env as Record<
          string,
          string | undefined
        >
        if (credentialConfig.enabled && credentialConfig.env_filter.enabled) {
          const { filterEnv } = await import('../../core/credential-masker')
          spawnEnv = filterEnv(spawnEnv, credentialConfig)
        }

        // Git hooks, filter drivers and credential helpers are repository-
        // supplied code — the same arbitrary execution Bash gets. Wrap it too.
        const sandboxed = ctx.workspaceDirs?.length
          ? getSandboxCommand('git', argv, ctx.cwd, ctx.workspaceDirs)
          : getSandboxCommand('git', argv, ctx.cwd)
        if (!sandboxed.ok) {
          return { success: false, content: '', error: sandboxed.error }
        }

        const proc = Bun.spawn([sandboxed.file, ...sandboxed.args], {
          cwd: ctx.cwd,
          stdout: 'pipe',
          stderr: 'pipe',
          env: spawnEnv,
        })

        // Bounded like Bash: a git command that blocks on a pager, a credential
        // prompt, or an unreachable remote would otherwise hang the turn forever.
        const timer = setTimeout(() => proc.kill(), GIT_TIMEOUT_MS)
        const output = await new Response(proc.stdout).text()
        const exitCode = await proc.exited
        clearTimeout(timer)

        // Output scrubbing, for the same reason `Read`/`Grep`/`Bash` scrub:
        // `git show HEAD:.env` returns a secret verbatim, and a masked read of
        // the same file would not. One contract, every path.
        const scrub = async (text: string): Promise<string> =>
          credentialConfig.enabled && credentialConfig.output_scrubbing.enabled
            ? (await import('../../core/credential-masker')).maskOutput(text, credentialConfig)
            : text

        if (exitCode !== 0) {
          const stderr = await new Response(proc.stderr).text()
          // `git diff` exits 1 when the trees differ and `git grep` exits 1 when
          // nothing matched. Both answered the question; neither is a failure
          // (CC 2.1.144-012). A real error also exits non-zero but writes a
          // diagnostic to stderr, so that half stays on the error path.
          const sub = argv[subcommandIndex(argv)]
          if (exitCode === 1 && stderr.trim() === '' && (sub === 'diff' || sub === 'grep')) {
            return {
              success: true,
              content: (await scrub(output)).slice(0, 50_000) || '(no output)',
            }
          }
          return {
            success: false,
            content: '',
            error: `Git error (exit ${exitCode}): ${(await scrub(stderr)).slice(0, 1000)}`,
          }
        }

        return {
          success: true,
          content: (await scrub(output)).slice(0, 50_000) || '(no output)',
        }
      } catch (err) {
        return {
          success: false,
          content: '',
          error: `Git execution failed: ${String(err)}`,
        }
      }
    },
  }
}

/** Registry entry with credential masking, handed in the same way as Bash's. */
export const gitToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('Git'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(toolKey('Git'), withValidation(createGitTool(credentialConfig)))
  },
}

/** Unwrapped tool for callers that build a registry by hand (tests). */
export const gitTool: ToolDefinition = createGitTool()
