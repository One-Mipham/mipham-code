import { homedir } from 'node:os'
import { isAbsolute, join, normalize } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import type { PermissionRuleEntry } from '../shared/index.ts'
import { expandHome, matchPath } from './credential-masker/matcher'

// ── Bash command analysis (Read/Write/Edit deny-rule extension) ──
//
// A Read(/etc/passwd) deny rule must also refuse Bash commands that read that
// file (`cat /etc/passwd`, `tac /etc/passwd`, `grep x /etc/passwd`,
// `< /etc/passwd`) — not only the Read tool. Same for Write/Edit rules and
// `> file` redirects / in-place editors. These helpers map a Bash command to
// the file paths it touches, conservatively: over-matching is the safe
// direction for a deny rule, under-matching is not.

/** Commands that read a file and print its contents (bypass Read() rules today). */
const READER_COMMANDS = new Set([
  'cat',
  'tac',
  'head',
  'tail',
  'less',
  'more',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'sed',
  'perl',
  'awk',
  'nl',
  'sort',
  'uniq',
  'cut',
  'diff',
  'comm',
  'join',
  'paste',
  'file',
  'stat',
  'xxd',
  'od',
  'hexdump',
  'strings',
  'wc',
  'view',
  'zcat',
  'bzcat',
  // Text formatters/transforms that take an input file and write to stdout.
  // These were missing, so `Read(secret)` was bypassed by `fmt secret` /
  // `column -t secret` — the file sits after the command's own options.
  'fmt',
  'column',
  'pr',
  'fold',
  'expand',
  'unexpand',
  'rev',
  'look',
  'bat',
  // Structured readers and byte-level utilities that read their file argument.
  'jq',
  'yq',
  'base64',
  'md5sum',
  'sha1sum',
  'sha256sum',
  'shasum',
  'cksum',
  'sum',
  'cmp',
  'iconv',
])

/** Commands that write/modify a file (bypass Write()/Edit() rules today). */
const WRITER_COMMANDS = new Set([
  'tee',
  'touch',
  'nano',
  'vi',
  'vim',
  'emacs',
  'ed',
  'ex',
  'cp',
  'mv',
  'rm',
  'dd',
  'install',
  'truncate',
])

/**
 * Commands that wrap another command as their payload. A Read/Edit deny rule
 * must still apply when the reader/writer is wrapped (`sudo cat X`, `env -C / X`,
 * `timeout 5 X`) — otherwise the wrapper silently bypasses the rule.
 */
const PREFIX_COMMANDS = new Set([
  'sudo',
  'doas',
  'nohup',
  'command',
  'exec',
  'nice',
  'timeout',
  'env',
  'xargs',
  'eval',
  'stdbuf',
  // Schedulers/session leaders: they run the command that follows. Without
  // these, `watch rm -rf x` / `setsid rm -rf x` / `ionice -c3 rm -rf x` ran
  // past a deny rule that named `rm` (CC 2.1.113-015).
  'watch',
  'setsid',
  'ionice',
])

/** `timeout` 的 duration 形态：`5` / `0.5` / `30s` / `2m` / `1h` / `1d`。 */
const TIMEOUT_DURATION_RE = /^\d+(\.\d+)?[smhd]?$/

/** Value-taking options of wrapper commands (consume the following token). */
const PREFIX_VALUE_OPTIONS = new Set([
  '-u',
  '--user',
  '-g',
  '--group',
  '-h',
  '--host',
  '-p',
  '--prompt', // sudo/doas
  '-n',
  '--adjustment', // nice (and xargs --max-args)
  '-k',
  '--kill-after',
  '-s',
  '--signal', // timeout
  '-C',
  '--chdir',
  '--unset',
  '-S',
  '--split-string', // env
  '-a',
  '--arg-file',
  '-E',
  '--eof',
  '-I',
  '--replace',
  '-P',
  '--max-procs', // xargs
])

/**
 * Flags that collide with a value-taking option spelling but are booleans for
 * this wrapper. The shared table made `sudo -n rm -rf /tmp/x` consume `rm` as
 * `-n`'s value, so the base command came out as `-rf` and a `Bash(rm:*)` deny
 * never saw the command at all. `sudo -E` (xargs' `--eof`) and `sudo -s`
 * (timeout's `--signal`) fail the same way. A boolean flag never takes the next
 * token; without this, the real command is one token further along than the
 * matcher looks.
 */
const WRAPPER_BOOLEAN_OPTIONS: Record<string, ReadonlySet<string>> = {
  sudo: new Set([
    '-n',
    '--non-interactive',
    '-E',
    '--preserve-env',
    '-H',
    '--set-home',
    '-A',
    '--askpass',
    '-b',
    '--background',
    '-S',
    '--stdin',
    '-s',
    '--shell',
    '-i',
    '--login',
    '-K',
    '--remove-timestamp',
  ]),
  doas: new Set(['-n', '--non-interactive', '-s', '--shell']),
}

/**
 * Shell interpreters whose `-c` argument is itself a complete command line.
 *
 * Deliberately NOT added to PREFIX_COMMANDS: that table shares
 * PREFIX_VALUE_OPTIONS, where `-s` means `timeout --signal` — a shell's option
 * grammar (`-c`, merged clusters like `-lc`, `-o <name>`) has nothing in common
 * with a wrapper's value-taking options, and its payload is a *new command line*
 * to re-parse rather than "the real command".
 *
 * This table is a security surface, not a compatibility surface: every name
 * added is another matching path. Deliberately excluded — interpreters that
 * evaluate *another language* (`node -e`, `python -c`, `awk`), remote execution
 * (`ssh host '…'`, `docker exec`), script files (`bash x.sh`, `source x.sh`,
 * whose payload is a file rather than a command line), and `find -exec`.
 */
const SHELL_COMMANDS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash'])

/** Shell short-option letters that consume the next token as a value (`-o pipefail`). */
const SHELL_VALUE_LETTERS = 'o'

/** Shell long options that consume the next token as a value. */
const SHELL_VALUE_OPTIONS = new Set(['--init-file', '--rcfile'])

/** How many `-c` / `$()` payload levels are re-parsed. Shared by both recursion
 *  paths — a single counter is what makes the bound hold; separate counters
 *  would let `bash -c 'bash -c "$(…)"'` alternate past it. */
const MAX_COMMAND_DEPTH = 5

/**
 * Split a (possibly compound) shell command into simple-command segments, so a
 * Bash(pattern) rule matches any segment rather than only the whole string
 * (`rm -rf /` buried in `foo && rm -rf /` must still match).
 *
 * Separators: `&&` `||` `;` `|` `&` and newline. Redirect operators (`>`,
 * `>>`, `<`) are NOT separators — they belong to the same simple command.
 * Quoting is not parsed (a `&` inside quotes still splits), which only
 * over-matches — the safe direction for deny rules.
 */
export function splitShellSegments(command: string): string[] {
  return command
    .split(/&&|\|\||;|\||&|\n|\r/g)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function stripQuotes(s: string): string {
  if (s.length >= 2) {
    const first = s[0]
    const last = s[s.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return s.slice(1, -1)
    }
  }
  return s
}

/** Shell 结构符号：分组与取反 —— 它们自身不是命令，紧跟其后的是。 */
const LEADING_SHELL_PUNCT = new Set(['(', '{', '!'])

/**
 * Shell 关键字：其后才是真正的命令（`do rm -rf x` 执行的命令是 `rm`）。
 *
 * **`export` / `declare` / `readonly` / `typeset` 刻意不在表里**，尽管它们同样出现在
 * 命令前。区别在语义：一条裸赋值把这段环境交给**后面的命令**，而这四个是 bash 内建
 * **命令本身**，其后的词全是它的参数 —— `export FOO=1 rm -rf x` 执行的是 `export`，
 * `rm` 一次都不跑（本机实测，用 victim 文件作判据：`X=1 rm -f victim` 删掉了 victim；
 * `export`/`declare`/`readonly`/`typeset` 四种写法 victim 全在，只有 "not a valid
 * identifier" 的报错）。剥掉它们不会补上漏洞，只会让匹配器声称一条**没跑过**的命令
 * 在跑。命令替换形态（`export FOO=$(rm -rf x)`）由 `extractSubstitutions` 覆盖，
 * 与这四个词在不在表里无关。边界用例见 `test/core/permission-rules.test.ts`
 * 「前导赋值的边界」。
 */
const LEADING_SHELL_KEYWORDS = new Set([
  'do',
  'then',
  'else',
  'elif',
  'if',
  'while',
  'until',
  'for',
  'case',
  'time',
  'coproc',
])

/** 一条前导赋值：`NAME=value`（name 是合法标识符，`=` 前无引号）。 */
const LEADING_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * 剥掉一段 shell 片段**前导**的噪声 token，露出真正的基命令。
 *
 * 为什么需要它：`Bash(rm *)` / `Read(secret)` 这类规则要匹配的是**命令本身**，
 * 而 shell 允许在命令前放赋值（`IFS=x rm -rf x`）、分组符号（`( rm -rf x )`）、
 * 关键字（`for …; do rm -rf x; done`）。这些都不改变「执行了什么命令」，却足以
 * 让匹配器看不到 `rm`，于是 deny 规则被一个空格级的改写绕过。
 *
 * 只剥前导、可反复剥（`FOO=1 ! rm …`）。剥多了一律是过匹配，而 deny 规则的过
 * 匹配是安全方向。关键字自己的裸 flag 也一并剥掉（`time -p rm …` 里的 `-p`），
 * 否则关键字被剥走后会剩下 `-p rm …`，仍然看不见 `rm`。
 *
 * 不剥尾随符号（`rm -rf x )` 里的 `)`）：`wildcardMatch` 的 `*` 已经吃掉它。
 */
export function stripLeadingShellNoise(segment: string): string {
  const n = segment.length
  let i = 0
  let stripped = false
  const skipSpace = (): void => {
    while (i < n && /\s/.test(segment[i]!)) i++
  }

  /**
   * Consume one `NAME=value`, returning the index just past the value.
   *
   * Splitting on whitespace was the bug: `X="a b" rm …` became the tokens
   * `['X="a', 'b"', 'rm', …]`, so stripping the first "assignment" left
   * `b" rm …` — and the real command vanished from every gate that reads this
   * normalized form (parameterized deny rules, dangerous `rm`, world-writable
   * `chmod`). Values therefore have to be scanned with shell quoting rules,
   * not tokenized by spaces.
   */
  const consumeAssignment = (start: number): number | null => {
    const m = LEADING_ASSIGNMENT_RE.exec(segment.slice(start))
    if (!m) return null
    let j = start + m[0].length
    while (j < n) {
      const c = segment[j]!
      if (/\s/.test(c)) break
      if (c === '\\') {
        j += 2
        continue
      }
      if (c === "'") {
        j++
        while (j < n && segment[j] !== "'") j++
        if (j < n) j++
        continue
      }
      if (c === '"') {
        j++
        while (j < n) {
          if (segment[j] === '\\') {
            j += 2
            continue
          }
          if (segment[j] === '"') {
            j++
            break
          }
          j++
        }
        continue
      }
      if (c === '`') {
        j++
        while (j < n && segment[j] !== '`') {
          if (segment[j] === '\\') j++
          j++
        }
        if (j < n) j++
        continue
      }
      if (c === '$' && segment[j + 1] === '(') {
        j += 2
        let depth = 1
        while (j < n && depth > 0) {
          if (segment[j] === '(') depth++
          else if (segment[j] === ')') depth--
          j++
        }
        continue
      }
      if (c === '$' && segment[j + 1] === '{') {
        j += 2
        while (j < n && segment[j] !== '}') j++
        if (j < n) j++
        continue
      }
      if (c === '(') {
        // Array assignment (`arr=(a b) cmd`): the whole parenthesized list is
        // the value, spaces included.
        let depth = 0
        while (j < n) {
          if (segment[j] === '(') depth++
          else if (segment[j] === ')') {
            depth--
            if (depth === 0) {
              j++
              break
            }
          }
          j++
        }
        continue
      }
      j++
    }
    return j
  }

  for (;;) {
    skipSpace()
    if (i >= n) break
    const c = segment[i]!

    // Grouping / negation punctuation. Consume runs (`(!` / `((`).
    if (LEADING_SHELL_PUNCT.has(c)) {
      i++
      stripped = true
      continue
    }

    const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(segment.slice(i))?.[0]
    if (word) {
      const after = i + word.length
      const atBoundary = after === n || /\s/.test(segment[after]!)
      if (LEADING_SHELL_KEYWORDS.has(word) && atBoundary) {
        i = after
        stripped = true
        // `time -p rm …` — the keyword's own bare flags are not the command.
        for (;;) {
          skipSpace()
          if (i < n && segment[i] === '-' && /[A-Za-z]/.test(segment[i + 1] ?? '')) {
            while (i < n && !/\s/.test(segment[i]!)) i++
            continue
          }
          break
        }
        continue
      }
    }

    const assignmentEnd = consumeAssignment(i)
    if (assignmentEnd !== null) {
      i = assignmentEnd
      stripped = true
      continue
    }

    break
  }

  return stripped ? segment.slice(i).trim() : segment
}

function uniq(items: string[]): string[] {
  return [...new Set(items)]
}

/**
 * Remove quotes that wrap a single, metacharacter-free token.
 *
 * `rm "-rf" /tmp` and `git "push" origin` run the same commands as their
 * unquoted spellings; the quotes only reached the matcher. Tokens that contain
 * whitespace or shell syntax are left alone — de-quoting those would rewrite
 * token boundaries and could turn one segment into a different command.
 */
function dequoteSimpleTokens(segment: string): string {
  // The three quote characters are written as \x27 / \x22 / \x60 on purpose:
  // the tool-reference integrity guard's literal lexer has no regex-literal
  // support, and a raw one here opens a string it never closes — the rest of
  // the file is then scanned as one literal (this file was the first to trip it).
  return segment.replace(/([\x27\x22])([^\x27\x22\x60;&|<>()\s]*?)\1/g, '$2')
}

/** File paths a Bash command reads or writes. */
export interface BashFileAccess {
  read: string[]
  write: string[]
}

/**
 * 展开候选路径里**已知**的变量：前导 `~`、`$HOME`/`${HOME}`。
 *
 * 为什么需要：规则里写的是绝对路径（`Read(/Users/me/.ssh/id_rsa)`），而用户敲的
 * 是同一个文件的另一种拼法（`cat ~/.ssh/id_rsa`）—— 不展开即等于放行。展开后
 * 两种拼法落到同一个字符串上，绝对路径形与路径通配形（如「.ssh 下任意文件」）
 * 规则都能命中。
 *
 * **只展开 HOME**。`$FOO` 这类未知变量原样保留：展开它需要求值环境，静默展开成
 * 空串会让 `/x/$FOO/y` 变成 `/x//y` —— 那是**新增**一个漏判方向，比不展开更坏。
 * `$PWD` 同理需要 cwd，而 `matchBashRule` 的调用点拿不到 cwd，故未覆盖。这两条
 * 都是本函数已知的边界，不是遗漏。
 *
 * `~` 只在**开头**展开（`a/~/b` 里的 `~` 是普通字符，shell 也不展开它）。
 */
export function expandKnownPathVars(p: string): string {
  const home = homedir() // 每次取，不在模块加载时绑定（HOME 可能被测试隔离改写）
  let out = p
  if (out === '~') out = home
  else if (out.startsWith('~/')) out = join(home, out.slice(2))
  return out.replace(/\$\{?HOME\}?/g, home)
}

/**
 * Extract the file paths a Bash command reads or writes, so Read()/Write()/
 * Edit() deny rules also apply to Bash (not just the Read/Write/Edit tools).
 * Covers redirects (`<` reads, `>`/`>>` writes) and reader/writer command
 * arguments — including inside `$(...)` and backtick substitutions. Deliberately
 * conservative, not a full shell parser.
 */
export function extractBashFileAccess(command: string): BashFileAccess {
  const read: string[] = []
  const write: string[] = []

  // Redirect targets and reader/writer arguments are collected in **one** pass,
  // because both have to resolve relative paths against the folder the shell is
  // in at that point in the command line. Splitting them into two passes is how
  // `cd /etc && cat passwd` and `cd /etc && echo x > passwd` would disagree
  // about where `passwd` is (321-005). Redirect notes from the dedicated pass
  // still apply: `> file`, `>file`, and the same operators right after a
  // substitution/subshell (`(echo x)>file`, `x=$(date)>file`) all count;
  // heredocs (`<<`) and fd-dup targets (`2>&1`) are skipped — their "target" is
  // a delimiter or file descriptor, not a path.
  scanReaderWriterCommands(command, read, write)

  // 展开放在出口这一处，而不是每个 push 点 —— 重定向与读/写命令、以及它们的
  // 递归内层都汇进这两个数组，一处展开即全覆盖。
  const clean = (paths: string[]): string[] =>
    uniq(paths.map(expandKnownPathVars).filter((p) => !isDeviceSinkPath(p)))
  return { read: clean(read), write: clean(write) }
}

/**
 * Character-device paths that are never a file write: `/dev/null` (and the
 * stdio aliases) are sinks, not files. Counting them as writes made a read-only
 * command like `ls 2>/dev/null` look like a file edit — the review gate then
 * opened a review round on a turn that changed nothing.
 */
const DEVICE_SINK_PATHS = new Set([
  '/dev/null',
  '/dev/stdout',
  '/dev/stderr',
  '/dev/stdin',
  '/dev/tty',
])

function isDeviceSinkPath(p: string): boolean {
  return DEVICE_SINK_PATHS.has(p) || p.startsWith('/dev/fd/')
}

/**
 * Remove heredoc bodies from a command before it is scanned as shell syntax.
 *
 * `splitShellSegments` splits on every newline, so body lines like
 * `# resolves under <name>.yml)` were scanned as commands and their `<`/`>`
 * characters read as redirects. The body is data, not a command — except when
 * the heredoc feeds a shell interpreter (`bash <<EOF`), where it *is* code and
 * is handed back for recursive scanning.
 */
function stripHeredocBodies(command: string): { text: string; shellBodies: string[] } {
  const lines = command.split(/\r?\n/)
  const kept: string[] = []
  const shellBodies: string[] = []
  const pending: Array<{
    delim: string
    stripTabs: boolean
    feedsShell: boolean
    body: string[]
  }> = []

  for (const line of lines) {
    if (pending.length > 0) {
      const head = pending[0]!
      const candidate = head.stripTabs ? line.replace(/^\t+/, '') : line
      if (candidate === head.delim) {
        pending.shift()
        if (head.feedsShell) shellBodies.push(head.body.join('\n'))
      } else {
        head.body.push(line)
      }
      continue
    }
    kept.push(line)
    const specs = heredocSpecs(line)
    if (specs.length === 0) continue
    const base = (effectiveCommand(line.split(/\s+/).filter(Boolean)).base || '').split('/').pop()
    const feedsShell = !!base && SHELL_INTERPRETERS.has(base)
    for (const spec of specs) pending.push({ ...spec, feedsShell, body: [] })
  }
  // An unterminated heredoc's body is still data the command consumed; for a
  // shell interpreter keep it so the recursion can judge it.
  for (const head of pending) {
    if (head.feedsShell) shellBodies.push(head.body.join('\n'))
  }
  return { text: kept.join('\n'), shellBodies }
}

/**
 * Scan a segment for redirect targets with quote awareness.
 *
 * The old regex ran over the raw segment, so `sed 's/x/<masked>/'` and
 * `echo "a > b"` yielded fake write paths (`/'`, `b`) that reached the review
 * gate's changed-file list. Quotes suppress redirect syntax in a shell; a
 * quoted redirect target (`> "/tmp/my file"`) is still one file path.
 */
function scanRedirects(
  seg: string,
  resolve: (p: string) => string,
  read: string[],
  write: string[],
): void {
  const n = seg.length
  let i = 0

  /** Read one shell word starting at `start` (quotes removed, spaces in quotes kept). */
  const readWord = (start: number): { word: string; end: number } => {
    let j = start
    let word = ''
    let quote: string | null = null
    while (j < n) {
      const c = seg[j]!
      if (quote) {
        if (c === '\\' && quote === '"' && j + 1 < n) {
          word += seg[j + 1]!
          j += 2
          continue
        }
        if (c === quote) {
          quote = null
          j++
          continue
        }
        word += c
        j++
        continue
      }
      if (c === '\\' && j + 1 < n) {
        word += seg[j + 1]!
        j += 2
        continue
      }
      if (c === "'" || c === '"') {
        quote = c
        j++
        continue
      }
      if (/[\s;|&<>()]/.test(c)) break
      word += c
      j++
    }
    return { word, end: j }
  }

  while (i < n) {
    const c = seg[i]!
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === "'" || c === '"' || c === '`') {
      const q = c
      i++
      while (i < n) {
        if (seg[i] === '\\' && q === '"' && i + 1 < n) {
          i += 2
          continue
        }
        if (seg[i] === q) {
          i++
          break
        }
        i++
      }
      continue
    }

    let op: '>' | '>>' | '<' | null = null
    let opLen = 0
    if (c === '&' && seg[i + 1] === '>') {
      op = seg[i + 2] === '>' ? '>>' : '>'
      opLen = op === '>>' ? 3 : 2
    } else if (c === '>') {
      op = seg[i + 1] === '>' ? '>>' : '>'
      opLen = op === '>>' ? 2 : 1
    } else if (c === '<') {
      if (seg[i + 1] === '<') {
        // `<<<` here-string / `<<` heredoc: the following word is data or a
        // delimiter, never a path.
        i += seg[i + 2] === '<' ? 3 : 2
        while (i < n && /\s/.test(seg[i]!)) i++
        i = readWord(i).end
        continue
      }
      op = '<'
      opLen = 1
    }
    if (!op) {
      i++
      continue
    }
    i += opLen
    // `2>&1`, `>&2`, `<&0` duplicate a file descriptor; not a path. `>&file`
    // redirects both streams to a file, so a non-fd word after `&` is a target.
    if (seg[i] === '&') {
      const after = seg[i + 1]
      if (after === '-' || (after !== undefined && /[0-9]/.test(after))) {
        i += 2
        while (i < n && /[0-9-]/.test(seg[i]!)) i++
        continue
      }
      i++
    }
    while (i < n && /\s/.test(seg[i]!)) i++
    if (i >= n) break
    if (/[;|&<>()]/.test(seg[i]!)) continue
    const { word, end } = readWord(i)
    i = end
    if (!word) continue
    const target = resolve(word)
    if (op === '<') read.push(target)
    else write.push(target)
  }
}

/** Extract the inner commands of `$(...)` and backtick substitutions. */
function extractSubstitutions(command: string): string[] {
  const inners: string[] = []
  let m: RegExpExecArray | null
  // `$(...)` — non-nested groups; deeper nesting is handled by the recursion
  // in scanReaderWriterCommands (each level is extracted on the next pass).
  const dollarParen = /\$\(([^()]*)\)/g
  while ((m = dollarParen.exec(command)) !== null) {
    // `$$(` is the PID (`$$`) followed by literal text — the regex's second `$`
    // looks like `$(`. A run of dollars before `(` is a substitution only when
    // the run length is odd (`$((...)` arithmetic aside); an odd number of
    // *preceding* dollars means the whole run is even, e.g. `$$(`.
    let precedingDollars = 0
    for (let i = m.index - 1; i >= 0 && command[i] === '$'; i--) precedingDollars++
    if (precedingDollars % 2 === 1) continue
    inners.push(m[1]!)
  }
  const backtick = /`([^`]*)`/g
  while ((m = backtick.exec(command)) !== null) inners.push(m[1]!)
  // 进程替换 `<(cmd)` / `>(cmd)`：`cat <(cat secret)` 里读 secret 的是里层的
  // `cat`，外层只是把它的 stdout 当成一个文件名。参数排除 `<>` 是因为
  // `<(cat secret)` 的捕获若允许 `>`，遇到 `>(...)` 形态会被提前截断；非嵌套组
  // 由调用方的递归处理。
  const procSub = /[<>]\(([^()<>]*)\)/g
  while ((m = procSub.exec(command)) !== null) inners.push(m[1]!)
  return inners
}

/**
 * Index just past one `VAR=value` assignment in an `env` token list, following
 * shell quoting so a value containing spaces is consumed whole.
 */
function skipEnvAssignment(tokens: string[], start: number): number {
  let quote: string | null = null
  for (let i = start; i < tokens.length; i++) {
    for (const ch of tokens[i]!) {
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      }
    }
    if (quote === null) return i + 1
  }
  return tokens.length
}

/**
 * Flatten a command into every matchable sub-command: its shell segments plus
 * the commands nested inside `$(...)`/backtick substitutions and shell `-c`
 * payloads (recursively, bounded by MAX_COMMAND_DEPTH). So a `Bash(rm *)` deny
 * rule also matches `REPORTTIME=$(rm -rf ~)` — zsh evaluates substitutions in
 * REPORTTIME/REPORTMEMORY/DIRSTACKSIZE assignments immediately — and
 * `bash -c 'rm -rf /'`. Over-matching is the safe direction for a deny rule.
 */
export function flattenCommand(command: string, depth = 0): string[] {
  return flattenCommandGroups(command, depth).flatMap((group) => group.variants)
}

/** One shell segment plus every normalized reading of it. */
export interface CommandSegmentGroup {
  /** The segment as written — guards about what the command *really* runs judge this. */
  raw: string
  /** Readings of the same segment; a rule matching **any** of them matches the segment. */
  variants: string[]
}

/**
 * Like `flattenCommand`, but keeps each command segment's normalizations
 * together.
 *
 * Why the grouping matters for an **allow** rule: a rule is a grant, and a
 * compound command must satisfy it in every segment. The normalizations of one
 * segment are alternative readings of the *same* command, so the grant needs
 * only one of them to match — flattening everything into one list made the raw
 * spelling mandatory too, and `NODE_ENV=production npm run build` stopped
 * matching `Bash(npm:*)` (nor did `sudo npm run build`).
 *
 * The raw spelling is still what the foreign-command guard reads (see
 * `matchBashRule`): stripping `--exec-path=…` must not let the normalized form
 * pass a grant the raw form was refused.
 */
export function flattenCommandGroups(command: string, depth = 0): CommandSegmentGroup[] {
  const groups: CommandSegmentGroup[] = []
  for (const seg of splitSegmentsForMatching(joinLineContinuations(command))) {
    const variants: string[] = [seg]
    // The shell removes quotes before running the command, so `rm "-rf" /tmp`
    // *is* `rm -rf /tmp` — but the rule text is written without quotes, so the
    // quoted spelling used to slip past `Bash(rm -rf *)`.
    const push = (v: string) => {
      if (v !== seg && !variants.includes(v)) variants.push(v)
    }
    push(dequoteSimpleTokens(seg))
    push(stripPrefixCommand(seg))
    // 剥掉前导噪声后的形态也要参与匹配：`IFS=x rm -rf x` / `( rm -rf x )` /
    // `for …; do rm -rf x; done` 执行的仍是 `rm`，规则必须看得见它。同一个函数
    // 也被 scanReaderWriterCommands 用（Read/Write/Edit 桥接那条路径）—— 两条
    // 路径共用一份归一化，只接一条就是只修一半。
    push(stripLeadingShellNoise(seg))
    // Wrapper prefixes (`env`, `sudo`, `timeout`, …) are not the command being
    // run. Without their removal `env X="a b" rm -rf /` matched no `rm …`
    // rule at all, because the matcher never saw past the assignment.
    const { base, args, payload } = effectiveCommand(seg.split(/\s+/).filter(Boolean))
    if (base) push([base, ...args].join(' '))
    // Global options before a subcommand (`git -C /path log`). The allow rule
    // `Bash(git log:*)` names the subcommand, and the option only decides where
    // it runs — not which program does. Guarded variants are judged on `raw`.
    const subcommand = stripGlobalOptions(seg)
    if (subcommand) push(subcommand)

    groups.push({ raw: seg, variants })

    for (const inner of extractSubstitutions(seg)) {
      groups.push(...flattenCommandGroups(inner, depth + 1))
    }
    // A shell `-c` payload is a command line in its own right, so `Bash(rm *)`
    // must also match `bash -c 'rm -rf /'`. Past the depth bound recursion stops
    // outright rather than pushing the raw payload: the raw text
    // (`bash -c 'rm -rf /'`) matches no `rm …` pattern anyway, and stopping
    // keeps the boundary predictable.
    if (payload && depth < MAX_COMMAND_DEPTH)
      groups.push(...flattenCommandGroups(payload, depth + 1))
  }
  return groups
}

/**
 * Remove backslash-newline continuations before splitting a command into
 * segments.
 *
 * `splitShellSegments` splits on `\n`, but a shell removes `\` + newline
 * *before* parsing, so `npm install \⏎left-pad` is one command. Splitting first
 * produced two segments — the first (`npm install \`) matched no allow rule and
 * the whole command fell back to "ask". Inside single quotes the backslash is
 * literal, so the pair stays.
 */
export function joinLineContinuations(command: string): string {
  let out = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === '\\' && quote !== "'") {
      if (command[i + 1] === '\n') {
        i += 1
        continue
      }
      if (command[i + 1] === '\r' && command[i + 2] === '\n') {
        i += 2
        continue
      }
      // Any other escaped character: keep both, and do not let the escaped
      // character toggle quote state (`\"` is a literal quote).
      out += ch
      if (i + 1 < command.length) {
        out += command[i + 1]
        i += 1
      }
      continue
    }
    if (ch === "'" && quote !== '"') {
      quote = quote === "'" ? null : "'"
    } else if (ch === '"' && quote !== "'") {
      quote = quote === '"' ? null : '"'
    }
    out += ch
  }
  return out
}

/** Commands whose heredoc body is itself shell code, not data. */
const SHELL_INTERPRETERS = new Set([
  'bash',
  'sh',
  'zsh',
  'ksh',
  'dash',
  'fish',
  'eval',
  'source',
  '.',
])

/**
 * Heredoc delimiters declared on one line (`cat <<EOF`, `cat <<-'EOF'`).
 *
 * Scanned with quote state rather than a bare regex: `echo "a << b"` mentions a
 * heredoc without opening one, and a regex would take `b` for the delimiter.
 */
function heredocSpecs(line: string): Array<{ delim: string; stripTabs: boolean }> {
  const specs: Array<{ delim: string; stripTabs: boolean }> = []
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      continue
    }
    if (ch === '\\') {
      i += 1
      continue
    }
    // `<<<` is a here-string, not a heredoc.
    if (ch !== '<' || line[i + 1] !== '<' || line[i + 2] === '<') continue
    let j = i + 2
    let stripTabs = false
    if (line[j] === '-') {
      stripTabs = true
      j += 1
    }
    while (line[j] === ' ' || line[j] === '\t') j += 1
    let delimQuote: string | null = null
    if (line[j] === "'" || line[j] === '"') {
      delimQuote = line[j]!
      j += 1
    }
    const start = j
    while (j < line.length) {
      const c = line[j]!
      if (delimQuote) {
        if (c === delimQuote) break
        j += 1
      } else if (/[A-Za-z0-9_]/.test(c)) j += 1
      else break
    }
    const delim = line.slice(start, j)
    if (delim) {
      specs.push({ delim, stripTabs })
      i = j
    }
  }
  return specs
}

/**
 * Split a command for **permission matching**, keeping a heredoc body attached
 * to the command that reads it.
 *
 * `splitShellSegments` splits on every newline, so `cat <<EOF\nhello\nEOF`
 * became three segments and an allow rule `Bash(cat:*)` required `hello` to
 * match it too — the rule that names the command never matched its most common
 * form (same class as the no-argument case in `wildcardMatch`). The body of a
 * heredoc is data the command consumes, not another command.
 *
 * The exception is a heredoc that feeds a shell interpreter (`bash <<EOF …`):
 * that body *is* shell code, and folding it into the parent segment would hide
 * `rm -rf /` from a deny rule. Those keep the plain line split, i.e. today's
 * conservative behaviour.
 */
export function splitSegmentsForMatching(command: string): string[] {
  const lines = command.split(/\r?\n/)
  // A heredoc that feeds a shell interpreter keeps the plain split for the
  // whole command: its body is executable and must stay visible to deny rules.
  const feedsShell = (line: string): boolean => {
    if (heredocSpecs(line).length === 0) return false
    const base = (effectiveCommand(line.split(/\s+/).filter(Boolean)).base || '').split('/').pop()
    return !!base && SHELL_INTERPRETERS.has(base)
  }
  if (lines.some(feedsShell)) return splitShellSegments(command)

  const out: string[] = []
  // Heredoc-declaring segments still waiting for their body lines. The body
  // belongs to the segment that declared it — `cat <<EOF && rm -rf /` runs `rm`
  // *after* cat, so that half must stay its own segment.
  const pending: Array<{ lines: string[]; delims: Array<{ delim: string; stripTabs: boolean }> }> =
    []
  for (const line of lines) {
    if (pending.length > 0) {
      const head = pending[0]!
      head.lines.push(line)
      const spec = head.delims[0]!
      const candidate = spec.stripTabs ? line.replace(/^\t+/, '') : line
      if (candidate === spec.delim) {
        head.delims.shift()
        if (head.delims.length === 0) {
          out.push(head.lines.join('\n').trim())
          pending.shift()
        }
      }
      continue
    }
    for (const part of line.split(/&&|\|\||;|\||&/)) {
      const seg = part.trim()
      if (!seg) continue
      const specs = heredocSpecs(seg)
      if (specs.length > 0) pending.push({ lines: [seg], delims: specs })
      else out.push(seg)
    }
  }
  // An unterminated heredoc still has to be judged: keep what was read.
  for (const p of pending) out.push(p.lines.join('\n').trim())
  return out.filter((s) => s.length > 0)
}

/** git global options that consume the next token. */
const GIT_GLOBAL_WITH_ARG = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
  '--config-env',
  '--super-prefix',
])
/** git global options that stand alone. */
const GIT_GLOBAL_FLAGS = new Set([
  '-p',
  '--paginate',
  '-P',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--no-optional-locks',
  '--no-advice',
  '--no-lazy-fetch',
])

/**
 * Normalize a known command by dropping global options that precede its
 * subcommand (`git -C /path log` → `git log`).
 *
 * Only commands whose global-option grammar is known are normalized — a generic
 * "skip everything that starts with -" would drop flags that *are* the command's
 * behaviour. Returns null when there is nothing to strip.
 */
export function stripGlobalOptions(segment: string): string | null {
  const tokens = segment.trim().split(/\s+/)
  if (tokens[0] !== 'git') return null
  let i = 1
  while (i < tokens.length) {
    const token = tokens[i]!
    if (GIT_GLOBAL_FLAGS.has(token)) {
      i += 1
      continue
    }
    if (GIT_GLOBAL_WITH_ARG.has(token)) {
      i += 2
      continue
    }
    if ([...GIT_GLOBAL_WITH_ARG].some((opt) => token.startsWith(`${opt}=`))) {
      i += 1
      continue
    }
    break
  }
  if (i === 1 || i >= tokens.length) return null
  return ['git', ...tokens.slice(i)].join(' ')
}

/**
 * Resolve the effective command and its arguments after any wrapper prefix
 * commands (`sudo`, `env`, `timeout`, …). Skips the wrapper and its own options
 * (flags, the values of value-taking flags, `env`'s `VAR=value` assignments, and
 * `timeout`'s positional duration) to reach the real command. Conservative, not a
 * full parser: only recognized wrappers are stripped, so an unrecognized token is
 * always treated as the command (never skipped) — which over-matches, the safe
 * direction for a deny rule.
 */
function effectiveCommand(tokens: string[]): {
  base: string
  args: string[]
  payload: string | null
  wrappers: string[]
} {
  let i = 0
  let payload: string | null = null
  const wrappers: string[] = []
  while (i < tokens.length) {
    const name = (tokens[i] || '').split('/').pop() || ''
    if (!PREFIX_COMMANDS.has(name)) break
    wrappers.push(name)
    i++ // skip the wrapper
    while (i < tokens.length && tokens[i]!.startsWith('-')) {
      const opt = tokens[i]!
      i++
      // A flag that is a boolean for *this* wrapper never consumes the next
      // token, even though another wrapper's table calls the same spelling
      // value-taking (see WRAPPER_BOOLEAN_OPTIONS).
      if (
        PREFIX_VALUE_OPTIONS.has(opt) &&
        !WRAPPER_BOOLEAN_OPTIONS[name]?.has(opt) &&
        i < tokens.length
      ) {
        i++ // skip the flag's value
      }
    }
    if (name === 'env') {
      // `VAR=value` assignments. A quoted value spans several whitespace-split
      // tokens (`X="a b"` → `X="a` + `b"`), so skipping one token per `=` left
      // the base command as `b"` and every gate reading this normalized form
      // missed the real command afterwards (319-080).
      while (i < tokens.length && tokens[i]!.includes('=')) i = skipEnvAssignment(tokens, i)
    }
    // `timeout` 的位置参数是 duration，**不是**必然存在：`timeout 5 cmd` 有，
    // `timeout --preserve-status cmd` 没有。无条件 `i++` 会把后者真正的命令
    // （`cat`）当成 duration 吃掉，基命令退化成它的第一个参数。
    if (name === 'timeout' && i < tokens.length && TIMEOUT_DURATION_RE.test(tokens[i]!)) i++
    // `eval`'s remaining arguments are themselves a command line, and must be
    // captured here rather than via the SHELL_COMMANDS branch below: `eval "cat
    // secret"` tokenizes to ['eval', '"cat', 'secret"'], so the base degrades to
    // `"cat` — a name no command set contains. The quotes land on *different*
    // tokens, so de-quoting a single token cannot recover it either.
    if (name === 'eval' && payload === null && i < tokens.length) {
      payload = stripQuotes(tokens.slice(i).join(' '))
    }
  }
  if (i >= tokens.length) return { base: '', args: [], payload, wrappers }
  const base = (tokens[i] || '').split('/').pop() || ''
  if (payload === null && SHELL_COMMANDS.has(base)) payload = shellPayload(tokens, i)
  return { base, args: tokens.slice(i + 1), payload, wrappers }
}

/**
 * True when a wrapper chain in the segment includes `xargs` — the one prefix
 * command whose arguments for the inner program come from stdin rather than
 * from the command text an allow rule matched (CC 2.1.347-064).
 */
function runsViaXargs(segment: string): boolean {
  const tokens = stripLeadingShellNoise(segment).split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return false
  return effectiveCommand(tokens).wrappers.includes('xargs')
}

/**
 * The command string a shell runs via `-c` (`bash -c 'cat X'`). Only `-c` yields
 * a nested command line — a script-file operand (`bash x.sh`) does not — so the
 * scan stops at the first non-flag token, per getopt: `bash script.sh -c foo` is
 * NOT a payload. Short options are walked as a cluster because shells accept
 * `-lc` / `-xc` / `-euo pipefail`, which a flat option table (PREFIX_VALUE_OPTIONS)
 * can never match.
 *
 * The payload is reassembled from every remaining token rather than taken from
 * the one right after `-c`: it is a single shell word that routinely contains
 * spaces (`'while read f; do cat "$f"; done'`), so whitespace tokenization has
 * split it apart.
 */
function shellPayload(tokens: string[], start: number): string | null {
  let i = start + 1
  while (i < tokens.length) {
    const t = tokens[i]!
    if (!/^[-+]/.test(t) || t === '-' || t === '+') return null // first operand ends option parsing
    if (t === '--') return null
    if (t.startsWith('--')) {
      i += SHELL_VALUE_OPTIONS.has(t) ? 2 : 1
      continue
    }
    const body = t.slice(1)
    let consumed = 0
    let inline: string | null = null
    for (let k = 0; k < body.length; k++) {
      const letter = body[k]!
      if (letter === 'c') {
        inline = body.slice(k + 1) // `-c'cat X'` attaches the payload to the flag
        break
      }
      if (SHELL_VALUE_LETTERS.includes(letter)) {
        if (k + 1 >= body.length) consumed = 1 // value is the next token
        break
      }
    }
    if (inline !== null) {
      const tail = tokens.slice(i + 1).join(' ')
      return stripQuotes([inline, tail].filter(Boolean).join(' ')) || null
    }
    i += 1 + consumed
  }
  return null
}

/** A command with any wrapper prefix commands stripped, so `sudo rm -rf /`
 *  matches a `Bash(rm *)` rule. Returns the input unchanged when there is no
 *  wrapper (or nothing but wrappers). */
function stripPrefixCommand(command: string): string {
  const tokens = command.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return command
  const { base, args } = effectiveCommand(tokens)
  if (!base) return command
  return [base, ...args].join(' ')
}

/**
 * Whether a writer command's destination names a directory — in which case the
 * file actually written is `dest/basename(src)`, not the directory itself.
 */
function isDirectoryTarget(path: string): boolean {
  // A trailing slash (or `.`/`..`) is taken at its word: `cp` treats it as a
  // directory even when nothing is there yet. Otherwise ask the disk.
  if (path.endsWith('/') || path === '.' || path === '..') return true
  try {
    return statSync(expandHome(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * The folder a `cd` segment moves the shell into, or `undefined` when the
 * segment is not a `cd`. `null` means the destination cannot be known
 * (`cd -`), and later relative paths stay as written.
 */
function cdDestination(segment: string): string | null | undefined {
  const tokens = stripLeadingShellNoise(segment).split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return undefined
  const { base, args } = effectiveCommand(tokens)
  if (base !== 'cd') return undefined
  const target = args[0]
  if (target === '-') return null
  if (!target || target === '~' || target.startsWith('~/')) return expandHome(target ?? '~')
  return stripQuotes(target)
}

/**
 * Detect reader/writer commands at the front of each shell segment and recurse
 * into command substitutions and shell `-c` payloads, so both
 * `echo $(cat .git-credentials)` and `bash -c 'cat .git-credentials'` are caught.
 *
 * `cwd` is the folder a relative path in this segment resolves against: the
 * shell evaluates a command line left to right, so a `cd` in an earlier segment
 * moves everything after it. Without that, `cd /etc && cat passwd` looked like a
 * read of `./passwd`, and a `Read(/etc/passwd)` deny rule never saw it
 * (321-005). A `cd` inside a substitution or `-c` payload is scoped to that
 * recursion — the shell runs it in a subshell / child process — which is why
 * the tracker is passed down by value.
 */
function scanReaderWriterCommands(
  command: string,
  read: string[],
  write: string[],
  depth = 0,
  cwd: string | null = null,
): void {
  const resolve = (p: string): string =>
    cwd && !isAbsolute(p) && !p.startsWith('~') ? join(cwd, p) : p

  const { text, shellBodies } = stripHeredocBodies(command)

  for (const seg of splitShellSegments(text)) {
    const dest = cdDestination(seg)
    if (dest !== undefined) {
      cwd = dest === null ? null : isAbsolute(dest) ? dest : cwd ? join(cwd, dest) : dest
      continue
    }
    // Redirect targets. Handles `> file`, `>file`, and the same operators right
    // after a substitution/subshell (`(echo x)>file`, `x=$(date)>file`).
    // Quote-aware so quoted text containing `<`/`>` is not read as a redirect;
    // heredocs (`<<`) and fd-dup targets (`2>&1`) are skipped — their "target"
    // is a delimiter or file descriptor, not a path.
    scanRedirects(seg, resolve, read, write)
    // 先剥前导噪声再 tokenize：`IFS=x cat secret` / `! cat secret` /
    // `time -p cat secret` 读的是同一个文件，Read() 规则必须看得见 `cat`。
    // 与 flattenCommand 共用 stripLeadingShellNoise —— 两条路径一份归一化。
    const tokens = stripLeadingShellNoise(seg).split(/\s+/).filter(Boolean)
    if (tokens.length > 0) {
      const { base, args, payload } = effectiveCommand(tokens)
      if (READER_COMMANDS.has(base)) {
        // `sed -i` / `perl -i` read AND write their file args.
        const inPlace = args.some((a) => a === '-i' || a.startsWith('--in-place'))
        for (const arg of args) {
          // Redirection operators are syntax, not paths: `cat < /etc/hosts`
          // already contributed `/etc/hosts` in the redirect pass. Keeping the
          // bare `<` here made it look like a read target of its own.
          if (/^[0-9]*[<>]{1,2}&?[0-9-]*$/.test(arg)) continue
          if (arg.startsWith('-')) {
            // `--include=*secret*` / `--file=.env`: the option VALUE is a path the
            // reader opens, but the `-` guard used to drop the whole token, so a
            // Read() deny rule never saw it. Pull the value after the first `=`
            // and treat it as a path candidate. (`--opt value` needs nothing here
            // — the value is already a separate, non-`-` token handled below.)
            const eq = arg.indexOf('=')
            if (eq === -1) continue
            const raw = stripQuotes(arg.slice(eq + 1))
            if (raw === '' || raw.startsWith('-')) continue
            const v = resolve(raw)
            read.push(v)
            if (inPlace) write.push(v)
            continue
          }
          const p = resolve(stripQuotes(arg))
          read.push(p)
          if (inPlace) write.push(p)
        }
      } else if (WRITER_COMMANDS.has(base)) {
        // Positionals are tracked apart from option values: `cp` only *reads*
        // its source files, so a `Write(...)`/`Edit(...)` ask rule over the
        // source directory must not fire on a pure read (CC 2.1.346-032).
        const paths: string[] = []
        const positionals: string[] = []
        for (const arg of args) {
          if (arg.startsWith('-')) {
            const eq = arg.indexOf('=')
            if (eq === -1) continue
            const raw = stripQuotes(arg.slice(eq + 1))
            if (raw === '' || raw.startsWith('-')) continue
            paths.push(resolve(raw))
            continue
          }
          const p = resolve(stripQuotes(arg))
          paths.push(p)
          positionals.push(p)
        }
        // `cp x /etc/` writes `/etc/x`, not `/etc/` — recording only the
        // directory let a `Write(/etc/*)` deny rule (and the protected-file
        // prompt) miss the file that was actually created. The destination is
        // the `-t` option value when given, otherwise the last positional path
        // (321-006).
        const tIdx = args.findIndex((a) => a === '-t' || a === '--target-directory')
        const tRaw = tIdx !== -1 ? stripQuotes(args[tIdx + 1] ?? '') : ''
        const tPath = tIdx !== -1 && tRaw !== '' ? resolve(tRaw) : undefined
        // The `-t` value is a positional token too; drop that one occurrence so
        // it cannot be mistaken for a source.
        if (tPath !== undefined) {
          const at = positionals.indexOf(tPath)
          if (at !== -1) positionals.splice(at, 1)
        }
        const dest =
          tPath ??
          (base === 'cp' || base === 'mv' ? positionals[positionals.length - 1] : undefined)
        // `cp` reads its sources and writes only the destination. `mv` also
        // mutates the source (the rename removes it), so it stays all-write.
        // With `-t`, every positional is a source; otherwise the last one is
        // the destination and needs at least one source before it.
        const cpSourcesOnly =
          base === 'cp' && (tPath !== undefined ? positionals.length >= 1 : positionals.length >= 2)
        const sources = cpSourcesOnly
          ? tPath !== undefined
            ? positionals
            : positionals.slice(0, -1)
          : []
        if (cpSourcesOnly) {
          read.push(...sources)
          if (dest) write.push(dest)
        } else {
          write.push(...paths)
        }
        if ((base === 'cp' || base === 'mv') && dest && isDirectoryTarget(dest)) {
          const srcList = cpSourcesOnly ? sources : paths
          for (const src of srcList) {
            if (src === dest) continue
            const name = src.replace(/\/+$/, '').split('/').pop()
            if (name && name !== '.' && name !== '..') write.push(join(dest, name))
          }
        }
      }
      // Re-parse a shell `-c` payload: `bash -c 'cat secret'` reads `secret`
      // just as directly as `cat secret` does.
      if (payload && depth < MAX_COMMAND_DEPTH) {
        scanReaderWriterCommands(payload, read, write, depth + 1, cwd)
      }
    }
    for (const inner of extractSubstitutions(seg)) {
      scanReaderWriterCommands(inner, read, write, depth + 1, cwd)
    }
  }
  // Heredoc bodies that feed a shell interpreter are code: scan them too.
  if (depth < MAX_COMMAND_DEPTH) {
    for (const body of shellBodies) {
      scanReaderWriterCommands(body, read, write, depth + 1, cwd)
    }
  }
}

/** File paths touched by an ApplyPatch call (sources + move destinations). */
export function extractApplyPatchPaths(toolInput: Record<string, unknown>): string[] {
  const operations = toolInput.operations
  if (!Array.isArray(operations)) return []
  const paths: string[] = []
  for (const raw of operations) {
    if (!raw || typeof raw !== 'object') continue
    const op = raw as { path?: unknown; to?: unknown; type?: unknown }
    if (typeof op.path === 'string' && op.path.length > 0) paths.push(op.path)
    if (op.type === 'move' && typeof op.to === 'string' && op.to.length > 0) paths.push(op.to)
  }
  return paths
}

/**
 * `matchBashRule` 真正会按参数匹配工具名的集合。**与 matchBashRule 的分支一一
 * 对应** —— 那里 `return false` 的工具，参数化规则在 validateRulePattern 里必须
 * 被拒（否则规则永远不命中，是静默空防护）。改一边必须改另一边。
 */
const PARAMETERISED_TOOLS = new Set(['Bash', 'Read', 'Write', 'Edit', 'Grep', 'Glob'])

/**
 * The **landing** spelling of a path *or a pattern*: the realpath of its
 * longest **existing** prefix, with everything after that prefix kept verbatim.
 * Returns the input unchanged when nothing along it exists.
 *
 * A prefix walk rather than a bare `realpathSync`, for two reasons:
 *
 * - A rule may legitimately name a leaf that does not exist yet
 *   (`Write(/tmp/new.txt)`) — `realpathSync` on it throws, so a leaf-only
 *   resolve would decide that a path the tool is about to create has no
 *   landing at all.
 * - macOS resolves `/tmp` → `/private/tmp` (likewise `/etc`, `/var`), so a
 *   pattern has to be resolved **the same way as the path** or `/tmp/**` stops
 *   matching its own files. Resolving only one side is what turns a tightening
 *   into a silent refusal.
 *
 * A prefix whose segments carry a glob metacharacter is not a path on disk
 * (`/tmp/*` denotes "whatever is under /tmp"), so the walk steps over it: the
 * glob-free prefix gets resolved and `*` / `**` / `?` survive verbatim.
 */
function resolveLanding(p: string): string {
  const parts = expandHome(p).replace(/\\/g, '/').split('/')
  for (let i = parts.length; i > 0; i--) {
    const prefix = parts.slice(0, i).join('/')
    if (!prefix || /[*?]/.test(prefix)) continue
    try {
      const real = realpathSync(prefix)
      const rest = parts.slice(i).join('/')
      return rest ? `${real}/${rest}` : real
    } catch {
      // Not on disk — try its parent.
    }
  }
  return p
}

/**
 * Where `p` would read if nothing along it were a symlink — the same string
 * spelled without touching the disk. Used only to ask "did resolving this path
 * change anything", never as a match candidate.
 */
function lexicallySpelled(p: string): string {
  const expanded = expandHome(p).replace(/\\/g, '/')
  if (isAbsolute(expanded) || /^[A-Za-z]:\//.test(expanded)) return normalize(expanded)
  return normalize(join(process.cwd(), expanded))
}

/**
 * Match a path rule against the path an operation *lands* on, not just the one
 * it was spelled with. `notes.txt` symlinked to `.env` **is** a read of `.env`,
 * and the rule only ever sees the spelling the model sent.
 *
 * Deny/ask (`segmentMode === 'any'`): a miss is a hole, and the resolved form
 * can only *add* matches — this direction is strictly fail-closed, and cannot
 * un-protect anything protected today.
 *
 * Allow (`'all'`) is the direction where a grant can leak, so the landing has to
 * be inside the same grant: an allow rule granting every `.txt` file no longer
 * auto-approves a `.txt` symlink that lands on `.env`. The extra judgement is
 * gated on the path actually having been redirected — if resolving it changes
 * nothing, there is no second spelling to disagree about and the decision is
 * identical to the literal one. Patterns are resolved on the same axes as paths
 * precisely so that gate does not misfire on `/tmp/**`, on a pattern naming a
 * symlink on purpose, or on a leaf that does not exist yet.
 */
function matchPathRule(path: string, pattern: string, segmentMode: 'any' | 'all'): boolean {
  // The pattern side already gets a second, anchored spelling from
  // `resolveLanding` below; the **path** side did not. A relative path reaches
  // here from two places: a tool call the model spelled relatively, and — the
  // case that was silently open — a Bash argument extracted by
  // `extractBashFileAccess` (`cat .env` yields `.env`). A deny rule written as
  // `Read(./.env)` therefore matched an absolute `Read` but missed the same
  // file read through the shell. Under deny/ask an extra spelling can only
  // *add* matches, so this direction stays fail-closed; the allow direction is
  // deliberately left alone (a grant is the direction where a second spelling
  // widens what runs).
  const pathSpellings =
    segmentMode === 'any' && !isAbsolutePath(path) ? [path, lexicallySpelled(path)] : [path]

  const literal = pathSpellings.some((p) => matchPath(p, pattern))
  // The pattern canonicalised on the same axes as the path (`/tmp/**` →
  // `/private/tmp/**`). `expandHome` first: `matchPath` expands the pattern but
  // never the path, so a `~` pattern has to be absolute before it is resolved.
  const canon = resolveLanding(expandHome(pattern))

  if (segmentMode === 'all') {
    if (!literal) return false
    const landing = resolveLanding(path)
    if (landing === lexicallySpelled(path)) return true
    return matchPath(landing, canon)
  }

  if (literal) return true
  for (const p of pathSpellings) {
    if (matchPath(resolveLanding(p), canon)) return true
    try {
      // The pre-existing check, kept verbatim so this direction stays a
      // mechanical superset of what it used to match (it differs only for a path
      // whose own name contains a glob character).
      if (matchPath(realpathSync(p), expandHome(pattern))) return true
    } catch {
      // Nothing on disk to resolve (ENOENT, EACCES, a path the model invented) —
      // there is no second spelling to try, and the literal already missed.
    }
  }
  return false
}

/** Absolute in either spelling the tools accept (POSIX `/…` or Windows `C:\…`). */
function isAbsolutePath(p: string): boolean {
  return isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p)
}

/**
 * A reader/writer argument that still carries shell wildcards is **unresolved**:
 * the shell expands it to a file set the extracted token does not name. Used to
 * fail a deny/ask rule closed rather than let the anchored path match miss it.
 */
function hasGlobMeta(path: string): boolean {
  return /[*?[\]]/.test(path)
}
//
// Pattern formats:
//   "Bash"              → matches any Bash call
//   "Bash(git:*)"       → matches "git status", "git diff --cached", etc.
//   "Bash(npm test:*)"  → matches "npm test -- --coverage"
//   "Write(/etc/*)"     → matches Write to /etc/passwd, /etc/hosts, etc.
//   "Read(**/.ssh/*)"   → matches Read of any path under .ssh
//   "Grep(**/vendor)"   → matches Grep rooted under a vendor directory
//   "Glob(**/.ssh)"     → matches Glob rooted under a .ssh directory
export function matchBashRule(
  pattern: string,
  toolName: string,
  toolInput: Record<string, unknown>,
  segmentMode: 'any' | 'all' = 'any',
): boolean {
  // Check if pattern has a parenthesized sub-pattern
  const parenMatch = pattern.match(/^(\w+)\((.+)\)$/)
  if (!parenMatch) {
    // Plain tool name match: "Bash", "Write"
    return toolName === pattern
  }

  const [, baseTool, subPattern] = parenMatch

  // How a *compound* command is judged when only some parts match:
  //   'any' (deny / ask) — one matching part is enough. Deliberately wide: a
  //     deny rule that misses a part is a hole, so `foo && rm -rf /` must be
  //     caught by `Bash(rm *)`.
  //   'all' (allow) — every part must match. An allow rule is a *grant*, and
  //     granting on one matching part hands over the whole compound command:
  //     `Bash(git:*)` plus `git status && rm -rf ./src` used to return
  //     `bypass` with no prompt at all.
  // The `length > 0` guard is load-bearing: `[].every()` is `true`, so a
  // command with no matchable segment (or no extracted file access) would
  // otherwise satisfy **any** allow rule — a fail-open of its own.
  const qualifies = <T>(items: T[], match: (item: T) => boolean): boolean =>
    segmentMode === 'all' ? items.length > 0 && items.every(match) : items.some(match)

  // A Read/Write/Edit rule must also refuse a Bash command that touches the
  // same file (via a reader/editor command or a redirect), not only the
  // Read/Write/Edit tool itself. Otherwise `cat .git-credentials` bypasses a
  // `Read(.git-credentials)` deny rule.
  if (toolName === 'Bash' && (baseTool === 'Read' || baseTool === 'Write' || baseTool === 'Edit')) {
    const cmd = String(toolInput.command || '')
    const access = extractBashFileAccess(cmd)
    const paths = baseTool === 'Read' ? access.read : access.write
    // A shell glob in a reader/writer argument expands to an unknown file set —
    // `cat *secret*` reads files the literal argument `*secret*` does not name —
    // so the anchored path match below would miss a `Read(**/secret*)` deny
    // entirely. Fail closed: under deny/ask (`'any'`) an unresolved glob counts
    // as a match (refuse). Under allow (`'all'`) a glob path cannot satisfy a
    // concrete grant anyway, so the grant direction already fails closed. This
    // is deliberately blunt — one extra ask beats reading a file a deny rule was
    // written to protect.
    if (segmentMode !== 'all' && paths.some(hasGlobMeta)) return true
    return qualifies(paths, (p) => matchPathRule(p, subPattern!, segmentMode))
  }

  // ApplyPatch can touch any of its operation paths; deny/ask Write/Edit/Read
  // path rules must govern it too, otherwise a patch bypasses a path denial
  // aimed at the single-file writers.
  if (
    segmentMode !== 'all' &&
    toolName === 'ApplyPatch' &&
    (baseTool === 'Read' || baseTool === 'Write' || baseTool === 'Edit')
  ) {
    return extractApplyPatchPaths(toolInput).some((p) => matchPathRule(p, subPattern!, segmentMode))
  }
  // A `Read` deny/ask rule protects the *path*, not one tool: Write and Edit
  // touch the same file the rule was written to keep off-limits, so routing
  // around it by overwriting the file left `Read(secrets/**)` enforceable only
  // against readers. Only the deny/ask direction bridges — an `allow` bridge
  // would be a privilege expansion (`Read(X)` never granted Write to X).
  if (
    segmentMode !== 'all' &&
    baseTool === 'Read' &&
    (toolName === 'Write' || toolName === 'Edit')
  ) {
    return matchPathRule(String(toolInput.file_path || ''), subPattern!, segmentMode)
  }

  if (toolName !== baseTool!) return false

  // For Bash: match against the command string (any segment of a compound
  // command — `rm -rf /` buried in `foo && rm -rf /` still matches — or a
  // `$(...)`/backtick substitution, so `Bash(rm *)` catches `x=$(rm -rf ~)`).
  if (baseTool === 'Bash') {
    const cmd = String(toolInput.command || '')
    // An allow rule whose first word ends in an attached wildcard (`ls*`) is a
    // grant bounded by that word — but `^ls.*$` also matched `lsof -i -P`, so
    // the rule handed over every command that merely starts with the same
    // letters. Under deny/ask the wide reading stays: there, matching more is
    // the safe direction.
    const anchored = segmentMode === 'all' ? /^([\w./-]+)\*/.exec(subPattern!) : null
    const firstWord = anchored?.[1]
    // The wildcard has to start at a word boundary in the command: `ls`
    // exactly, or `ls` followed by whitespace/`:` — not the `ls` inside
    // `lsof`.
    const boundary = firstWord
      ? new RegExp('^' + firstWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[:\\s])')
      : null
    return qualifies(flattenCommandGroups(cmd), (group) => {
      // An allow rule names a program; these options make that program run a
      // **different** one (`find -exec rm`, `git --upload-pack=…`,
      // `awk system(…)`). Matching the outer word alone would hand over the
      // inner command too, so the segment is not covered by the grant. This
      // list is a floor, not a ceiling — every entry is a construct that
      // executes a command the rule did not name.
      //
      // Judged on the segment **as written**: the normalized variants exist to
      // let benign prefixes match, and letting them carry a stripped
      // `--exec-path=…` past this guard would turn the fix into a bypass.
      if (segmentMode === 'all' && embedsForeignCommand(group.raw)) return false
      // `xargs` supplies its program's arguments from stdin, so a grant naming
      // the inner program (`Bash(rm:*)`, `Bash(sed:*)`) would authorize a
      // command whose operands never appear in the text the rule matched. Only
      // the segment as written may satisfy an allow rule here — a rule that
      // names `xargs` itself still matches it (CC 2.1.347-064).
      const variants =
        segmentMode === 'all' && runsViaXargs(group.raw) ? [group.raw] : group.variants
      // The variants are alternative readings of *this* command — any one of
      // them matching is enough. (Across segments the caller still applies
      // 'all' / 'any'; this is the within-segment OR.)
      return variants.some(
        (seg) => (!boundary || boundary.test(seg)) && wildcardMatch(subPattern!, seg),
      )
    })
  }

  // For Write/Edit/Read: match against the file_path with path-glob semantics.
  // Use matchPath (NOT wildcardMatch): wildcardMatch is tuned for Bash commands
  // (`:` → colon-or-whitespace, `*` → `.*`), which is wrong for filesystem
  // paths — `*` would cross `/` and Windows drive letters like `C:\` get mangled.
  if (baseTool === 'Write' || baseTool === 'Edit' || baseTool === 'Read') {
    const path = String(toolInput.file_path || '')
    return matchPathRule(path, subPattern!, segmentMode)
  }

  // For Grep/Glob: match against the base search path (a directory)
  if (baseTool === 'Grep' || baseTool === 'Glob') {
    const path = String(toolInput.path || '')
    return matchPathRule(path, subPattern!, segmentMode)
  }

  return false
}

/**
 * A command segment that runs a program other than the one an allow rule named.
 *
 * `Bash(find:*)` is a grant for `find`, not for whatever `-exec` names;
 * `Bash(git:*)` is not a grant for `--upload-pack`'s payload. The inner command
 * is never a separate shell segment, so the per-segment allow test sees only
 * the outer word and passes it. Under deny/ask the wide reading stays — that
 * direction is about not missing a match.
 *
 * Deliberately a short list of *demonstrated* forms rather than every
 * exec-capable flag in Unix; widening it is safe (the failure mode is one extra
 * prompt), but an entry that misfires on an ordinary argument would make allow
 * rules unusable, so each pattern requires the option spelling, not a bare
 * word.
 */
function embedsForeignCommand(segment: string): boolean {
  return (
    // find(1): -exec / -execdir / -ok / -okdir take a command; -delete removes
    // files outright. `Bash(find:*)` granted `find . -name '*.log' -delete` —
    // a deletion the rule never named (CC 2.1.113-016).
    /\s-(?:exec|execdir|ok|okdir|delete)(?:\s|$)/.test(segment) ||
    // git(1) / tar(1): options that name a program to run.
    /--(?:upload-pack|receive-pack|exec-path|to-command|checkpoint-action)(?:=|\s)/.test(segment) ||
    // git(1) `-c core.pager=…`-style config that ends in an executed command.
    /\bcore\.(?:pager|sshcommand|editor)\s*=/i.test(segment) ||
    // awk(1): system() runs a shell command.
    /\bsystem\s*\(/.test(segment)
  )
}

/**
 * Match one rule pattern against a command, **without a regex**.
 *
 * The pattern used to be compiled to a regex with every `*` becoming `.*`.
 * Nested wildcards (`git:*a*a*a*a*a*b`) then backtracked exponentially: a
 * 200-character argument held the permission prompt at 100 % CPU for minutes —
 * a freeze reachable from the command line the rule was supposed to guard
 * (CC 2.1.73-003). This is the classic two-pointer wildcard match: `*` may
 * match any run (newlines included), `?` exactly one character, and `:` one
 * colon or whitespace. It is O(pattern × input) with no backtracking tree.
 *
 * A trailing `:*` also matches the **no-argument** form: `Bash(ls:*)` grants
 * `ls` itself, not only `ls -la`.
 */
export function wildcardMatch(pattern: string, input: string): boolean {
  const chars = Array.from(pattern)
  const subject = Array.from(input)
  let p = 0
  let s = 0
  let star = -1
  let mark = 0
  while (s < subject.length) {
    if (p < chars.length && chars[p] === '*') {
      star = p
      mark = s
      p += 1
      continue
    }
    if (p < chars.length && tokenMatches(chars[p]!, subject[s]!)) {
      p += 1
      s += 1
      continue
    }
    if (star !== -1) {
      // Extend the last `*` by one and retry from just after it.
      p = star + 1
      mark += 1
      s = mark
      continue
    }
    return false
  }
  // `foo:*` also matches a bare `foo`: a separator at the very end is optional.
  while (p < chars.length && (chars[p] === '*' || chars[p] === ':')) p += 1
  return p === chars.length
}

function tokenMatches(patternChar: string, inputChar: string): boolean {
  if (patternChar === '?') return true
  if (patternChar === ':') return inputChar === ':' || /\s/.test(inputChar)
  return patternChar === inputChar
}

/**
 * Validate a rule pattern string's structure, mirroring exactly what
 * `matchBashRule` / `ruleMatches` will actually match. A pattern that is
 * syntactically valid but never matches (e.g. `Bash(ls) x`, `Read(foo`,
 * `Bash()`) is silently dead today — this returns a human-readable reason so
 * the caller can report it as an invalid setting instead of ignoring it.
 *
 * 校验的是**结构 + 工具名**（后者见 PARAMETERISED_TOOLS）。**不**校验子模式本身
 * 能否匹配任何东西 —— `Bash(zzz *)` 合法、装得上、只是不会命中，那是用户自己的
 * 选择，不是配置错误。
 *
 * `knownTools` —— 注册表里实际存在的工具名集合（可选）。给了它，裸名分支才会判
 * **存在性**：裸名的匹配是大小写敏感的 `pattern === tool.name`，所以 `bash` / `bahs`
 * 与 `Bash(ls) x` 是同一类**静默空防护**（语法合法、装得上、永远不命中，而用户以为
 * 配了保护）。不给它则只判结构（拿不到注册表的调用点不凭空给存在性判决）。
 *
 * **`mcp__` 前缀一律放行**：MCP 服务器是后台异步连接的（`connectMcpServers`），
 * 规则加载那一刻它们的工具还没进注册表 —— 按当时的注册表判，会把每条 mcp 规则
 * 都误报成「未知工具」。
 *
 * Returns null when the pattern is valid, or a reason string when malformed.
 */
/**
 * An MCP tool rule narrowed to one parameter: `mcp__server__tool(repo:acme*)`.
 *
 * Deny and ask rules use it to guard a single action on one MCP tool without
 * blocking the rest of the tool's calls (CC 2.1.352-002). The pattern is a
 * wildcard over the parameter's value, matched with the same non-backtracking
 * matcher Bash rules use. Returns null when the shape is not this form.
 */
export interface McpParameterRule {
  /** Normalized registered tool name (`mcp__<lowercased server>__<lowercased tool>`). */
  toolName: string
  param: string
  pattern: string
}

export function parseMcpParameterRule(pattern: string): McpParameterRule | null {
  const trimmed = pattern.trim()
  const open = trimmed.indexOf('(')
  if (open <= 0 || !trimmed.endsWith(')')) return null
  const head = trimmed.slice(0, open)
  if (!head.startsWith('mcp__')) return null
  const rest = head.slice('mcp__'.length)
  const sep = rest.indexOf('__')
  if (sep <= 0) return null
  const server = rest.slice(0, sep)
  const tool = rest.slice(sep + 2)
  if (!/^[A-Za-z0-9_-]+$/.test(server) || !/^[A-Za-z0-9_-]+$/.test(tool)) return null
  const inner = trimmed.slice(open + 1, -1)
  const colon = inner.indexOf(':')
  if (colon <= 0) return null
  const param = inner.slice(0, colon)
  const valuePattern = inner.slice(colon + 1)
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(param) || valuePattern === '') return null
  return {
    toolName: `mcp__${server.toLowerCase()}__${tool.toLowerCase()}`,
    param,
    pattern: valuePattern,
  }
}

export function matchMcpParameterRule(
  pattern: string,
  toolName: string,
  toolInput: Record<string, unknown>,
): boolean {
  const rule = parseMcpParameterRule(pattern)
  if (!rule || rule.toolName !== toolName.toLowerCase()) return false
  const raw = toolInput[rule.param]
  if (raw === undefined || raw === null) return false
  const value =
    typeof raw === 'string'
      ? raw
      : typeof raw === 'number' || typeof raw === 'boolean'
        ? String(raw)
        : JSON.stringify(raw)
  return typeof value === 'string' && wildcardMatch(rule.pattern, value)
}

export function validateRulePattern(
  pattern: string,
  knownTools?: ReadonlySet<string>,
): string | null {
  if (!pattern.trim()) return 'rule pattern is empty'

  if (pattern.includes('(')) {
    if (!pattern.includes(')')) return 'unclosed parenthesis'
    // Empty parameter: `Bash()` or `Bash( )`
    if (/\(\s*\)$/.test(pattern)) return 'empty parameter'
    // MCP parameterised rules have their own shape and matcher.
    if (pattern.startsWith('mcp__')) {
      if (parseMcpParameterRule(pattern)) return null
      return 'MCP parameterised rules must have the form mcp__server__tool(param:value*)'
    }
    // Must be exactly `ToolName(param)` with nothing before or after.
    const shape = pattern.match(/^(\w+)\((.+)\)$/)
    if (!shape) {
      return 'unexpected text after the closing parenthesis'
    }
    // 工具名必须落在 matchBashRule 真正会按参数匹配的那一集合里，否则这条规则是
    // **静默空防护**：语法合法、装得上、永远不命中，而用户以为配了保护。
    const tool = shape[1]!
    if (!PARAMETERISED_TOOLS.has(tool)) {
      return `parameterised rules are not supported for tool "${tool}" (it would never match)`
    }
    return null
  }

  // Whole-server MCP rules (`mcp__server`, `mcp__server__*`) are valid and are
  // compiled as a prefix match — see `mcpServerPrefix`. Before this they either
  // failed `^\w+$` (the wildcard form, warned as invalid) or compiled to an
  // exact regex that could never equal `mcp__server__tool` (silent dead rule).
  if (mcpServerPrefix(pattern)) return null

  // No parenthesis → must be a plain tool name (matched via `pattern === tool.name`).
  if (!/^\w+$/.test(pattern)) return 'not a single tool name'
  if (knownTools && !pattern.startsWith('mcp__')) {
    if (knownTools.has(pattern)) return null
    // 大小写错的名字有唯一的正确写法，把它带出来 —— 拒绝消息的价值就在于照抄能用。
    // 只在**全名大小写相等**时给建议：那是个恒等改写，不可能指错工具。更远的东西
    // （`bahs` → `Bash`）不猜，猜错会把用户引到另一个工具上。
    const exact = [...knownTools].find((t) => t.toLowerCase() === pattern.toLowerCase())
    return exact
      ? `unknown tool "${pattern}" — tool names are case-sensitive; did you mean "${exact}"?`
      : `unknown tool "${pattern}"`
  }
  return null
}

/**
 * Recognize an **MCP whole-server** rule and return its tool-name prefix.
 *
 * `mcp__server` and `mcp__server__*` both mean "every tool on that server".
 * Full tool names (`mcp__server__tool`) are not whole-server rules and return
 * null — they stay exact matches. Server names are lowercased because
 * `sanitizeName` (mcp/registry.ts) lowercases them when building tool names;
 * without this, `mcp__MyServer` would compile to a rule that can never match.
 */
export function mcpServerPrefix(pattern: string): string | null {
  const base = pattern.endsWith('__*') ? pattern.slice(0, -3) : pattern
  if (!base.startsWith('mcp__')) return null
  const server = base.slice('mcp__'.length)
  // A second `__` means this is a full tool name, not a whole-server rule.
  if (!server || server.includes('__')) return null
  // Same charset `sanitizeName` leaves intact (it maps everything else to `_`).
  if (!/^[A-Za-z0-9-]+$/.test(server)) return null
  return `mcp__${server.toLowerCase()}__`
}

/**
 * A Bash **allow** rule that puts a `*` inside a variable's *value*
 * (`Bash(PORT=* npm run dev)`) is a grant nobody means: the `*` is a wildcard
 * over the whole assignment, so the rule matches **every** value. Returns the
 * warning text, or `undefined`.
 *
 * Deny/ask rules are deliberately not warned — there, a wider match is the safe
 * direction. This is a warning and not a rejection: the pattern is structurally
 * valid and the author may genuinely want the wildcard.
 */
export function variableWildcardWarning(pattern: string): string | undefined {
  const shape = pattern.match(/^Bash\((.+)\)$/)
  if (!shape) return undefined
  const hit = /(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=[^\s]*\*/.exec(shape[1]!)
  if (!hit) return undefined
  return (
    `allow rule "${pattern}" puts a * in the value of ${hit[1]}: ` +
    `it matches every value, not one — write the concrete value if that is what you mean`
  )
}

/** Runners for which *every* invocation fetches and runs a package (`uvx`, `npx`…). */
const ALWAYS_PACKAGE_RUNNERS = new Set(['npx', 'bunx', 'uvx'])

/** Runners that only do so through a named subcommand (`pnpm dlx`, `pipx run`…). */
const PACKAGE_RUNNERS = new Set(['pnpm', 'yarn', 'npm', 'bun', 'pipx', ...ALWAYS_PACKAGE_RUNNERS])

/** Their subcommands that run a package the rule did not name. */
const RUNNER_EXEC_SUBS = new Set(['dlx', 'exec', 'x'])

/** `pipx run <package>` — `run` is pipx's own spelling, not `npm run`'s script. */
const PIPX_EXEC_SUBS = new Set(['run'])

/**
 * Does this **Bash allow** rule grant more than "the program it names"?
 *
 * `auto` mode hands everything it is unsure about to the safety classifier — but
 * an allow rule short-circuits *ahead* of that classifier, so a rule that names
 * no program at all (`Bash(*)`), names a **path or variable** instead of a
 * program (`Bash($HOME/bin/…)`, `Bash(/usr/bin/npm:*)`), or names a **package
 * runner** whose subcommand fetches and runs arbitrary code (`Bash(pnpm dlx *)`)
 * would silently disable the mode's one safety check for every command it
 * matches. The rule is still honored in every other mode; only `auto` declines
 * to read it as a grant, so its commands go to the classifier.
 *
 * Deliberately narrow: a rule that names a concrete program (`Bash(npm test:*)`)
 * keeps granting. The named shapes are ones where the *program* is not decided
 * by the rule.
 */
export function isUnboundedBashAllowRule(pattern: string): boolean {
  const shape = /^Bash\((.+)\)$/.exec(pattern)
  if (!shape) return false
  const sub = shape[1]!.trim()
  if (sub === '' || sub === '*') return true

  // A drive-letter path carries a colon of its own; judging the drive before the
  // `:`-as-separator split keeps `Bash(C:\tools\x.exe:*)` a path, not a program
  // called `C`.
  if (/^[A-Za-z]:[\\/]/.test(sub)) return true

  const words = sub.split(/[:\s]+/).filter(Boolean)
  const first = words[0] ?? ''
  if (first === '' || first === '*') return true

  // A variable or a path decides *where* a program lives (or which value is
  // used), not which program runs — and a shell wildcard inside it can make the
  // outer match accept a command the author never looked at.
  if (/^[$~]/.test(first)) return true
  if (/^\.{0,2}[\\/]/.test(first)) return true
  if (/^[A-Za-z]:[\\/]/.test(first)) return true

  const program = first.toLowerCase()
  if (ALWAYS_PACKAGE_RUNNERS.has(program)) return true
  if (!PACKAGE_RUNNERS.has(program)) return false
  const second = words[1]?.toLowerCase()
  // `Bash(npx:*)` names the runner and nothing else; `Bash(pnpm dlx *)` names the
  // one subcommand whose entire job is "fetch this package and run it".
  if (second === undefined) return true
  return program === 'pipx' ? PIPX_EXEC_SUBS.has(second) : RUNNER_EXEC_SUBS.has(second)
}

/**
 * Compile a rule pattern string into a PermissionRuleEntry.
 */
export function compileRule(
  pattern: string,
  level: 'allow' | 'deny' | 'ask',
  knownTools?: ReadonlySet<string>,
): PermissionRuleEntry {
  const invalid = validateRulePattern(pattern, knownTools)
  const serverPrefix = mcpServerPrefix(pattern)
  const mcpParam = !serverPrefix && pattern.includes('(') ? parseMcpParameterRule(pattern) : null
  const source = serverPrefix ? `${serverPrefix}*` : mcpParam ? mcpParam.toolName : pattern
  const regexStr =
    '^' +
    source
      .replace(/[.+^${}()|[\]\\*?]/g, '\\$&')
      .replace(/:/g, '[:\\s]')
      .replace(/\\\*/g, '.*')
      .replace(/\\\?/g, '.') +
    '$'
  return { pattern, level, compiled: new RegExp(regexStr), ...(invalid ? { invalid } : {}) }
}
