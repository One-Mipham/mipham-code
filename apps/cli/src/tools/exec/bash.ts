import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import type { ToolDefinition, CredentialMaskingConfig } from '../../shared/index.ts'
import { replaceNullBytes, sanitizeCommand } from '../../shared/sanitize.ts'
import {
  DANGEROUS_GIT_PATTERNS,
  gitPatternSurface,
  detectSharedRefRewriteArgv,
  findProgramExecutingArg,
} from './git.ts'
import { getMetrics } from '../../core/metrics'
import { isUncOrDevicePath, isWithin } from '../../security/path.ts'
import { findWorktreeMarker } from '../../core/paths.ts'
import { getSandboxCommand } from '../../security/sandbox'
import { killProcessTree } from '../../security/process-kill'
import { startBackgroundShell } from './background-shells'
import { resolveShellCommand } from './shell'
import { splitShellSegments, expandKnownPathVars } from '../../core/permission-rules'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'

// ── Dangerous command patterns ──
//
// The `rm` patterns below end the operand with a separator class `(?=[\s;&|>]|$)`
// rather than `$`. Anchoring to end-of-string made the refusal depend on the
// target being the last thing on the line, so `rm -rf /*` was refused while
// `rm -rf /* > log`, `rm -rf /* foo` and `rm -rf /*; echo x` — the same
// deletion — were not.
// Any spelling of the recursive flag: `-rf`, `-fr`, `-r`, `-R`, `--recursive`.
// Another flag may sit on either side (`-f -r`, `-i -r -v`), because the shell
// does not care about flag order or which letters share a cluster.
//
// Matching only `-rf`/`-fr` made the refusal a spelling test rather than a
// behaviour test: `rm -r /Volumes` deletes exactly what `rm -rf /Volumes` does
// and passed. Every guard below needs the same fragment, so it is written once.
const RM_OTHER_FLAGS = String.raw`(?:-[A-Za-z]+|--[a-z][a-z-]*)`
const RM_RECURSIVE = String.raw`(?:-[A-Za-z]*[rR][A-Za-z]*|--recursive)`
const RM_LEAD = String.raw`\brm\s+(?:${RM_OTHER_FLAGS}\s+)*${RM_RECURSIVE}(?:\s+${RM_OTHER_FLAGS})*(?:\s+--)*\s+`

/** `rm` with the recursive flag in any spelling, followed by `target`. */
function rmRecursiveOn(target: string, flags = ''): RegExp {
  return new RegExp(RM_LEAD + target, flags)
}

// ── Windows native recursive deletion ──
//
// The `rm` patterns above match a POSIX spelling. On Windows the Bash tool runs
// PowerShell (pwsh / powershell.exe) or falls back to cmd (tools/exec/shell.ts),
// where the same deletion is `Remove-Item -Recurse` or `rd /s`. Before these
// patterns, `Remove-Item -Recurse -Force C:\Users\me` and `rd /s /q C:\` passed
// `isBlocked` with no guard at all while the POSIX spelling of the same target
// was refused.
//
// PowerShell cmdlets are case-insensitive, accept the `-r` prefix, and let the
// target sit on either side of the switches; cmd spells the recursive switch
// `/s`. The targets mirror the `rm` set: root, home, cwd glob / cwd, drive root,
// profile directory, and the cmd home variables.
const WIN_RM_COMMAND = String.raw`\b(?:Remove-Item|ri|rd|rmdir|del|erase)\b`
const WIN_RM_RECURSIVE = String.raw`(?:-recurse\b|-rec\b|-r\b|\s\/s\b)`

function winRecursiveOn(target: string): RegExp {
  // The switch and the target may appear in either order within one command
  // segment; the lookahead keeps both inside that segment so a `;` cannot
  // borrow a switch from a preceding command.
  return new RegExp(
    WIN_RM_COMMAND + `(?=[^\\n;&|]*(?:${WIN_RM_RECURSIVE}))[^\\n;&|]*?` + target,
    'i',
  )
}

const WINDOWS_RM_PATTERNS = [
  winRecursiveOn(String.raw`['"]?\*(?=["'\s;&|>]|$)`),
  winRecursiveOn(String.raw`['"]?\.\.?(?:[\\/])?(?=["'\s;&|>]|$)`),
  winRecursiveOn(String.raw`['"]?~(?:["'\s\\/]|$)`),
  winRecursiveOn(String.raw`['"]?\$\{?HOME\}?(?:["'\s\\/]|$)`),
  winRecursiveOn(String.raw`['"]?\$env:(?:USERPROFILE|HOME)(?:["'\s\\/]|$)`),
  winRecursiveOn(String.raw`['"]?%(?:USERPROFILE|HOMEPATH|HOMEDRIVE)%`),
  winRecursiveOn(String.raw`['"]?[A-Za-z]:(?:[\\/](?=["'\s;&|>]|$)|(?=["'\s;&|>]|$))`),
  winRecursiveOn(
    String.raw`['"]?[A-Za-z]:[\\/]Users(?:[\\/](?:[^\\/\s"']+(?:[\\/])?)?)?(?=["'\s;&|>*]|$)`,
  ),
  winRecursiveOn(String.raw`['"]?\/(?=["'\s]|$)`),
  winRecursiveOn(String.raw`['"]?\\+(?=["'\s;&|>]|$)`),
]

const BLOCKED_PATTERNS = [
  // Recursive root deletion without preserve-root safeguard.
  // The operand may be quoted: `rm -rf '/'` reaches the same path as `rm -rf /`, so
  // the quote belongs to the *delimiter* class, not to the path — `['"]?` opens the
  // operand and the lookahead accepts the closing quote.
  rmRecursiveOn(String.raw`['"]?\/(?=["'\s]|$)`),
  rmRecursiveOn(String.raw`['"]?\/\*(?=["'\s;&|>]|$)`),
  /\bsudo\s+rm\s+.*\//,
  // rm -rf on home directory or any absolute path (relative dirs like node_modules stay allowed)
  rmRecursiveOn(String.raw`['"]?~(?:["'\s\/]|$)`),
  rmRecursiveOn(String.raw`['"]?\/(?![\s*])`),
  // rm -rf on dangerous cwd globs
  rmRecursiveOn(String.raw`['"]?\*(?=["'\s;&|>]|$)`),
  // `rm -rf .` and its path spellings `./` and `../` delete the working directory;
  // `./build` and `../vendor` name an entry inside it and stay allowed.
  rmRecursiveOn(String.raw`['"]?\.\.?(?:\/)?(?=["'\s;&|>]|$)`),
  // The home directory under another name is still the home directory. `$HOME`
  // expands to the same tree as `~`; on Windows `C:\Users\<name>` *is* the profile
  // directory, long or in its 8.3 short form (`C:\Users\GUOHUA~1`). Guarding only
  // the literal spellings above leaves each of these a one-word bypass.
  rmRecursiveOn(String.raw`['"]?\$\{?HOME\}?(?:["'\s/]|$)`),
  rmRecursiveOn(String.raw`['"]?[A-Za-z]:[\\/](?=["'\s;&|>]|$)`),
  // `C:\Users` itself is the parent of every profile on the drive — the drive's
  // equivalent of `/home`, so the profile name is optional rather than required.
  rmRecursiveOn(
    String.raw`['"]?[A-Za-z]:[\\/]Users(?:[\\/](?:[^\\/\s"']+(?:[\\/])?)?)?(?=["'\s;&|>]|$)`,
    'i',
  ),
  // cmd.exe spells the same directories with percent signs; in scope whenever a
  // command hands off to cmd (`cmd /c …`).
  rmRecursiveOn(String.raw`['"]?%(?:USERPROFILE|HOMEPATH|HOMEDRIVE)%`, 'i'),
  ...WINDOWS_RM_PATTERNS,
  // Filesystem manipulation
  /\bmkfs\./,
  // A `dd` whose *source* is a raw disk reads the whole device (exfiltration);
  // one whose *destination* is a raw disk destroys it. `/dev/zero`,
  // `/dev/urandom` and `/dev/null` are ordinary helpers and stay allowed —
  // the previous blanket `dd if=` refused `dd if=/dev/zero of=./image`, which
  // is how a floor gets switched off.
  /\bdd\b[^\n;&|]*\bif=\s*['"]?\/dev\/(?:rdisk|sd|hd|vd|xvd|nvme|mmcblk|disk|loop|ram|fd|mapper|dm-|zvol)/,
  /\bdd\b[^\n;&|]*\bof=\s*['"]?\/dev\/(?:rdisk|sd|hd|vd|xvd|nvme|mmcblk|disk|loop|ram|fd|mapper|dm-|zvol)/,
  // Fork bomb
  /:\s*\(\s*\)\s*\{\s*:\s*\|/,
  // Recursive root chmod
  /\bchmod\s+.*(?:777|o\+w|a\+w)\s+\//,
  // Direct block device write
  />\s*\/dev\/sd[a-z]/,
  // Device erasure and partition-table destruction.
  /\b(?:wipefs|blkdiscard)\b/,
  /\bdiskutil\s+(?:eraseDisk|eraseVolume|partitionDisk|zeroDisk|secureErase|reformat)\b/i,
  /\bzpool\s+destroy\b/,
  /\bparted\b[^\n;&|]*\s(?:mklabel|mktable|rm)\b/,
  /\bnvme\s+format\b/,
  /\bsgdisk\b[^\n;&|]*(?:--zap|--clear)\b/,
  /\bmdadm\b[^\n;&|]*--zero-superblock\b/,
  /\bcryptsetup\s+(?:erase|luksErase)\b/i,
  // `env -S "cmd args"` splits the string into the command and its arguments,
  // so the command name sits inside a quoted token the word scanner skips.
  // The pattern names the blocklist commands that have no other text signature.
  /\benv\s+(?:-S|--split-string)(?:=|\s+)[^\n;&|]*\b(?:shutdown|reboot|halt|poweroff|init|telinit|mkfs|mkswap|wipefs|blkdiscard)\b/,
  // `crontab -r` removes every crontab for the user. `-l` / `-e` / installing a
  // file are ordinary and stay allowed.
  /\bcrontab\b[^\n;&|]*\s-[A-Za-z]*r[A-Za-z]*(?=\s|$)/,
  // SSH private key theft
  /\bcat\s+.*\/\.ssh\/id_/,
  // NOTE: command substitution ($( … ) / `…`) is a legitimate Bash feature, so it is
  // NOT blocked wholesale. The dangerous content inside a substitution (curl|sh,
  // base64 -d, python -c, eval, bash -c, source, …) is still caught by the specific
  // patterns below, which test the whole command string including inside $().
  // Interpreter code execution. Match the *behaviour* (an interpreter and an
  // eval flag), not one spelling: versioned interpreters (`python3.11`), long
  // options (`--eval`, `--print`), flag clusters (`-wE`, `-uc`) and `deno eval`
  // all run code exactly like `python -c` or `node -e`.
  /\bpython[\d.]*(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+-[A-Za-z]*c[A-Za-z]*\b/,
  /\bpython[\d.]*(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+-[A-Za-z]*m[A-Za-z]*\b/,
  /\bperl(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+-[A-Za-z]*[eE][A-Za-z]*\b/,
  /\bruby(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+(?:-[A-Za-z]*e[A-Za-z]*|--eval\b)/,
  /\b(?:node|nodejs|bun)(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+(?:-[A-Za-z]*[ep][A-Za-z]*|--eval\b|--print\b)/,
  /\bdeno(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+eval\b/,
  /\bphp(?:\s+-{1,2}[A-Za-z][\w=.-]*)*\s+-[A-Za-z]*r[A-Za-z]*\b/,
  // Reverse shell patterns
  /\bnc\s+.*-e\b/,
  /\bncat\s+.*-e\b/,
  /\bexec\s+\d+<>/,
  // Download + pipe to interpreter. `sh` and `bash` were the only shells
  // covered; `| zsh` runs the same payload. The optional path accepts
  // `/bin/zsh` and friends.
  /\b(?:curl|wget)\s+[^\n;&|]*\|\s*(?:\S*\/)?(?:ba|z|da|k|a|fi|c|tc)?sh\b/,
  /\bcurl\s+.*\|\s*python/,
  /\bwget\s+.*\|\s*python/,
  // Download + execute
  /\bcurl\s+.*-O\s+\/tmp\/.*\s*&&/,
  /\bwget\s+.*-O\s+\/tmp\/.*\s*&&/,
  // Data exfiltration via curl file://
  /\bcurl\s+file:\/\//,
  // SCP exfiltration of sensitive files
  /\bscp\s+.*(?:\.ssh|\.aws|\.env)/,
  // Write to system paths
  />\s*\/(?:etc|usr|boot|sys|proc)\//,
  // P0 hardening — ANSI-C quoting bypass (e.g. $'\x72\x6d' = rm)
  /\$'\\x[0-9a-fA-F]{2}/,
  // P0 hardening — nested interpreter invocation.
  // The interpreter word may be separated from `-c` by any run of options, and `-c`
  // may sit inside a cluster (`-lc`, `-ec`) — `bash -lc 'rm -rf /'` runs the same
  // command as `bash -c 'rm -rf /'`. `ash`, `fish`, `csh` and `tcsh` are added
  // because the payload only has to be a POSIX-ish shell, not bash.
  /\b(?:bash|sh|zsh|dash|ksh|ash|fish|csh|tcsh)\b(?:\s+-{1,2}[\w=.-]+)*\s+-[A-Za-z]*c[A-Za-z]*\b/,
  // P0 hardening — exec redirect bypass (e.g. exec >/dev/sda)
  /\bexec\s+\d*>/,
  // `eval` / `source` are handled by `commandWords()` below, not as substring
  // patterns: the word appearing in an argument is not the builtin running
  // (`git commit -m "source config cleanup"`).
  // P0 hardening — base64 decode + pipe
  /\bbase64\s+(?:-d|--decode)\b/,
]

const BLOCKED_COMMANDS = [
  'mkfs',
  'mkfs.ext2',
  'mkfs.ext3',
  'mkfs.ext4',
  'mkfs.xfs',
  'mkfs.btrfs',
  'mkfs.fat',
  'mkfs.vfat',
  'mkswap',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'init',
  'telinit',
  'systemctl',
  'eval',
  'exec',
  'source',
  '.',
]

/**
 * Normalize ANSI-C escape sequences ($'...') in a command string.
 * Converts hex escapes (\xHH) back to literal characters so that
 * existing patterns (e.g. rm -rf /) still catch obfuscated payloads.
 */
function normalizeEscapes(command: string): string {
  return command.replace(/\$'([^']*)'/g, (_, inner: string) =>
    inner.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    ),
  )
}

type BlockReason = 'blocked-command' | 'dangerous-git' | 'unc-path' | 'blocked-pattern'

interface BlockVerdict {
  reason: BlockReason
  message: string
}

/**
 * The command name without its directory or Windows extension.
 *
 * `/sbin/shutdown` runs exactly the `shutdown` the blocklist names; matching only
 * the bare spelling left every absolute path a one-word bypass.
 */
function commandBase(word: string): string {
  const trimmed = word.replace(/[\\/]+$/, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = cut >= 0 ? trimmed.slice(cut + 1) : trimmed
  return base.replace(/\.exe$/i, '')
}

/**
 * Classify a command against the static policy, keeping *which* rule fired.
 *
 * The reason is the point: a bare "rejected by security policy" is
 * indistinguishable from the SIS / permission gates, so whoever reports on the
 * rejection has to guess — and named the wrong subsystem on 2026-11-26.
 */
function classifyBlocked(command: string): BlockVerdict | null {
  // Normalize ANSI-C escape sequences for defense-in-depth
  const normalized = normalizeEscapes(command)
  // P0-1: Also sanitize for permission check (strips invisible chars, normalizes homoglyphs)
  const sanitized = sanitizeCommand(command)
  const surfaces = [
    ...patternSurfaces(command),
    ...patternSurfaces(normalized),
    ...patternSurfaces(sanitized),
  ]

  // Check every simple command's base word, not a substring of the line: the
  // word may be a quoted argument (`git commit -m "source config cleanup"`),
  // and a compound command may hide it after a separator (`ok && source x`).
  // Command substitutions are scanned too (`echo "$(eval …)"`).
  for (const word of [
    ...commandWords(command),
    ...commandWords(normalized),
    ...commandWords(sanitized),
  ]) {
    const base = commandBase(word)
    if (BLOCKED_COMMANDS.includes(word) || BLOCKED_COMMANDS.includes(base)) {
      return {
        reason: 'blocked-command',
        message: `Command "${base}" rejected by security policy.`,
      }
    }
  }

  // Detect dangerous git operations invoked via Bash — anywhere in the command,
  // so `echo ok && git push --force` is still caught (not just `^git`).
  // Match only actual git invocations, tokenized so quoted commit messages or
  // grep patterns cannot trigger a rule for a different subcommand.
  for (const surface of surfaces) {
    for (const tokens of gitInvocationTokenLists(surface)) {
      const gitSurface = gitPatternSurface(tokens)
      for (const { pattern, description } of DANGEROUS_GIT_PATTERNS) {
        if (pattern.test(gitSurface)) {
          return {
            reason: 'dangerous-git',
            message: `Dangerous git command blocked: "${description}". Run manually if intended.`,
          }
        }
      }
      const execArg = findProgramExecutingArg(tokens.slice(1))
      if (execArg) {
        return {
          reason: 'dangerous-git',
          message: `Dangerous git command blocked: "${execArg}" makes git run an arbitrary program. Run manually if intended.`,
        }
      }
    }
  }

  // Reject UNC / device-namespace paths — accessing one triggers SMB negotiation
  // on Windows and silently leaks NTLM credentials (Claude Code 2.1.233 CVE-class fix).
  if (surfaces.some((surface) => isUncOrDevicePath(surface))) {
    return {
      reason: 'unc-path',
      message: `Command rejected: references a UNC or device-namespace path (blocked to prevent NTLM credential leakage).`,
    }
  }

  // Check dangerous patterns (on original, normalized, and sanitized)
  for (const pattern of BLOCKED_PATTERNS) {
    if (surfaces.some((surface) => pattern.test(surface))) {
      return {
        reason: 'blocked-pattern',
        message: `Command rejected by security policy (pattern: ${pattern.source}).`,
      }
    }
  }

  return null // safe
}

/** The user-facing rejection message, or null when the command may run. */
export function isBlocked(command: string): string | null {
  return classifyBlocked(command)?.message ?? null
}

/**
 * Git commands that rewrite refs a worktree **shares with the main checkout**.
 *
 * A worktree is not a sandbox for `.git`: every worktree of one repository reads
 * and writes the same `refs/` (and the same `packed-refs`). A subagent isolated
 * in a worktree can therefore move `main` — delete it, force it, point it at a
 * different commit — and the main checkout follows, without a single file in the
 * worktree changing. The `cd` escape guard does not see this: the command runs
 * inside the worktree and reaches out through git's own directories.
 *
 * Only judged for **subagents inside a worktree**: the main session in a
 * worktree is the user's own checkout and keeps every command it had. This list
 * is a floor of demonstrated forms; widening it costs one blocked command.
 */
/** First shared-ref rewrite in `command`, or `null`. */
export function detectSharedRefRewrite(command: string): { description: string } | null {
  for (const surface of patternSurfaces(command)) {
    for (const tokens of gitInvocationTokenLists(surface)) {
      const rewrite = detectSharedRefRewriteArgv(tokens.slice(1))
      if (rewrite) return rewrite
    }
  }
  return null
}

/**
 * Detect sandbox violations from stderr output.
 * Parses common OS-level error patterns indicating denied access.
 */
export function detectViolations(stderr: string): string[] {
  const violations: string[] = []

  // File access violations
  const accessPatterns = /(?:Permission denied|EACCES|EPERM|Operation not permitted)/gi
  const accessMatches = stderr.match(accessPatterns)
  if (accessMatches && accessMatches.length > 0) {
    // Extract file paths from error messages
    const pathPattern =
      /(?:Permission denied|EACCES|EPERM|Operation not permitted).*?['"]?(\/[^\s'"]+)['"]?/gi
    const paths: string[] = []
    let match: RegExpExecArray | null
    while ((match = pathPattern.exec(stderr)) !== null) {
      paths.push(match[1]!)
    }

    if (paths.length > 0) {
      violations.push(`  File access denied: ${paths.join(', ')}`)
    } else {
      violations.push(`  File access denied (${accessMatches.length} occurrence(s))`)
    }
  }

  // Network access violations
  const netPatterns =
    /(?:Network is unreachable|Connection refused|ECONNREFUSED|ENETUNREACH|Could not resolve host|Name or service not known|ETIMEDOUT|Connection timed out)/gi
  const netMatches = stderr.match(netPatterns)
  if (netMatches && netMatches.length > 0) {
    // Extract host:port from error messages
    const hostPattern =
      /(?:connect to|Could not resolve host|Failed to connect to)\s+([^\s:]+(?::\d+)?)/gi
    const hosts: string[] = []
    let match: RegExpExecArray | null
    while ((match = hostPattern.exec(stderr)) !== null) {
      hosts.push(match[1]!)
    }

    if (hosts.length > 0) {
      violations.push(`  Network access denied: ${hosts.join(', ')}`)
    } else {
      violations.push(`  Network access denied (${netMatches.length} occurrence(s))`)
    }
  }

  return violations
}

/**
 * Vibe coding: Parse stderr output for error locations (file path + line + column).
 * Supports common tool formats: TypeScript, ESLint, pytest, Rust, Go, Prettier, etc.
 * Returns up to 10 unique locations sorted by file then line.
 */
interface ErrorLocation {
  file: string
  line: number
  col?: number
  message?: string
}

function parseErrorLocations(stderr: string): ErrorLocation[] {
  const locations: ErrorLocation[] = []

  // TypeScript / ESLint / Prettier: path(line,col): message
  // e.g., src/foo.ts(42,10): error TS2304: Cannot find name 'foo'
  const tsPattern = /([^\s(]+)\((\d+),(\d+)\):\s*(.+)/g
  let match: RegExpExecArray | null
  let m: RegExpExecArray | null
  while ((m = tsPattern.exec(stderr)) !== null) {
    locations.push({
      file: m[1]!,
      line: parseInt(m[2]!),
      col: parseInt(m[3]!),
      message: (m[4] || '').slice(0, 120),
    })
  }

  // pytest / Python: path:line: message
  // e.g., tests/test_foo.py:42: AssertionError: ...
  const pyPattern = /([^\s:]+\.py):(\d+):\s*(.+)/g
  while ((match = pyPattern.exec(stderr)) !== null) {
    const pm = match
    locations.push({
      file: pm[1]!,
      line: parseInt(pm[2]!),
      message: (pm[3] || '').slice(0, 120),
    })
  }

  // Rust: --> path:line:col
  // e.g., --> src/main.rs:42:10
  const rustPattern = /-->\s*([^\s:]+):(\d+):(\d+)/g
  while ((match = rustPattern.exec(stderr)) !== null) {
    const rm = match
    locations.push({
      file: rm[1]!,
      line: parseInt(rm[2]!),
      col: parseInt(rm[3]!),
    })
  }

  // Go: path:line:col: message
  // e.g., ./main.go:42:10: undefined: foo
  const goPattern = /([^\s:]+\.go):(\d+):(\d+):\s*(.+)/g
  while ((match = goPattern.exec(stderr)) !== null) {
    const gm2 = match
    locations.push({
      file: gm2[1]!,
      line: parseInt(gm2[2]!),
      col: parseInt(gm2[3]!),
      message: (gm2[4] || '').slice(0, 120),
    })
  }

  // Generic: path:line (any file extension)
  // e.g., src/foo.ts:42
  const genericPattern = /([^\s:]+\.[a-zA-Z]{1,6}):(\d+)\b/g
  while ((match = genericPattern.exec(stderr)) !== null) {
    const gm = match
    const file = gm[1]!
    // Skip if we already have this exact location from a more specific pattern
    const alreadyHave = locations.some((l) => l.file === file && l.line === parseInt(gm[2]!))
    if (!alreadyHave) {
      locations.push({ file, line: parseInt(match[2]!) })
    }
  }

  // Deduplicate and sort: same file+line → keep first
  const seen = new Set<string>()
  const unique: ErrorLocation[] = []
  for (const loc of locations) {
    const key = `${loc.file}:${loc.line}`
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(loc)
    }
  }

  // Sort by file path then line number
  unique.sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file)
    return fileCmp !== 0 ? fileCmp : a.line - b.line
  })

  return unique.slice(0, 10)
}

/**
 * 找出命令里第一个 `cd` 到工作区之外的**目标原样字符串**（供错误文案用）；
 * 无逃逸返回 null。判定边界是 `worktreeRoot`（项目根），不是 `cwd` ——
 * 既有行为即如此：`cd <项目内其它目录>` 放行（见 test/tools/exec.test.ts
 * 「allows cd inside the project from a .mipham worktree」）。
 *
 * 此前三个缺陷，其中两个是活的绕过：
 *  - 相对路径用字符串拼接而非 `resolve`：`cd ../../../..` 拼出来的串仍以
 *    cwd 开头，于是被当成「在区内」放行 —— **活绕过**；
 *  - `command.match(...)` 非全局，只看第一个 `cd`，`cd sub && cd /etc` 的
 *    后半段完全不检查 —— **活绕过**；
 *  - 归属判定用 `resolved.startsWith(cwd)` 字符串前缀比较，`/proj/w1-evil`
 *    会被判成「在 /proj/w1 里」；它只被 root 那个析取项兜住才没显形，故一并
 *    改成按路径分段比较的 `isWithin`。
 */
export function resolveWorktreeEscape(
  cwd: string,
  worktreeRoot: string,
  command: string,
): string | null {
  for (const segment of splitShellSegments(command)) {
    for (const target of changeDirectoryTargets(expandWrapperPayloads(shellWords(segment)))) {
      // `resolve` does not expand `~` or `$HOME`: `cd ~` would otherwise be
      // resolved as a directory literally named `~` under the worktree, i.e.
      // "inside", while the shell lands in the home directory.
      const resolved = resolve(cwd, expandKnownPathVars(target))
      if (!isWithin(resolved, cwd) && !isWithin(resolved, worktreeRoot)) return target
    }
  }
  return null
}

/** Shell structure that can precede the command word without being one. */
const LEADING_SHELL_PUNCT = new Set(['(', '{', '!', ')', '}'])
/** Keywords after which the *next* word is the command (`if cd /x; then`). */
const LEADING_SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'while',
  'until',
  'do',
  'for',
  'time',
  'coproc',
])
/**
 * Wrappers that run a command of their own; the wrapped words are re-scanned.
 *
 * `command` / `builtin` were the only entries, so `sudo shutdown -h now` produced
 * the command word `sudo` and the blocklist never saw `shutdown`. The option
 * sets below are the options that consume a following argument (`sudo -u root`,
 * `env -u VAR`, `nice -n 10`); without them the argument would be mistaken for
 * the command word.
 */
const WRAPPERS = new Set([
  'command',
  'builtin',
  'sudo',
  'doas',
  'env',
  'nohup',
  'nice',
  'ionice',
  'stdbuf',
  'xargs',
  'timeout',
  'watch',
  'setsid',
  'runuser',
  'strace',
  'ltrace',
  'taskset',
  'chrt',
  'flock',
])

/** `timeout`'s positional duration: `5` / `0.5` / `30s` / `2m` / `1h` / `1d`. */
const TIMEOUT_DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/

const WRAPPER_OPTIONS_WITH_ARG: Record<string, ReadonlySet<string>> = {
  sudo: new Set([
    '-u',
    '--user',
    '-g',
    '--group',
    '-p',
    '--prompt',
    '-C',
    '--close-from',
    '-h',
    '--host',
    '-r',
    '--role',
    '-t',
    '--type',
    '-U',
    '--other-user',
    '-D',
    '--chdir',
  ]),
  doas: new Set(['-u', '-C']),
  env: new Set(['-u', '--unset', '-C', '--chdir', '-S', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set([
    '-c',
    '--class',
    '-n',
    '--classdata',
    '-p',
    '--pid',
    '-P',
    '--pgid',
    '-u',
    '--uid',
  ]),
  stdbuf: new Set(['-i', '-o', '-e', '--input', '--output', '--error']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal']),
  watch: new Set(['-n', '--interval', '--equexit']),
  runuser: new Set(['-u', '--user', '-g', '--group', '-G', '--supp-group', '-s', '--shell']),
  strace: new Set([
    '-e',
    '--trace',
    '-o',
    '--output',
    '-p',
    '--attach',
    '-s',
    '--string-limit',
    '-u',
    '--user',
    '-a',
    '--columns',
    '-b',
    '--buffer-size',
    '-E',
    '--env',
  ]),
  ltrace: new Set(['-e', '-o', '-p', '-s', '-u', '-l', '-x']),
  taskset: new Set(['-c', '--cpu-list', '-p', '--pid']),
  flock: new Set(['-w', '--timeout', '-E', '--conflict-exit-code']),
  xargs: new Set([
    '-n',
    '--max-args',
    '-I',
    '--replace',
    '-P',
    '--max-procs',
    '-L',
    '--max-lines',
    '-s',
    '--max-chars',
    '-E',
    '-e',
    '--eof',
    '-d',
    '--delimiter',
    '-a',
    '--arg-file',
  ]),
}

/** Skip a wrapper's own options (and their arguments) to reach its command word. */
function skipWrapperOptions(tokens: string[], start: number, wrapper: string): number {
  const withArg = WRAPPER_OPTIONS_WITH_ARG[wrapper]
  let i = start
  while (i < tokens.length) {
    const token = tokens[i]!
    if (LEADING_ASSIGNMENT.test(token)) {
      i++
      continue
    }
    if (token === '--') {
      i++
      break
    }
    // `command -v name` / `-V name` only queries where a command would resolve;
    // it does not execute `name`.
    if (wrapper === 'command' && /^-[A-Za-z]*[vV]/.test(token)) return tokens.length
    if (!token.startsWith('-')) break
    i += withArg?.has(token) && i + 1 < tokens.length ? 2 : 1
  }
  // `timeout DURATION CMD` — the positional duration comes after options.
  if (wrapper === 'timeout' && i < tokens.length && TIMEOUT_DURATION_RE.test(tokens[i]!)) {
    i++
  }
  // `chrt [options] PRIORITY CMD` — numeric priority precedes the command.
  if (wrapper === 'chrt' && i < tokens.length && /^-?\d+$/.test(tokens[i]!)) {
    i++
  }
  // `flock [options] FILE CMD` — the lock target precedes the command.
  if (wrapper === 'flock' && i < tokens.length) {
    i++
  }
  return i
}
const LEADING_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const CD_COMMANDS = new Set(['cd', 'pushd'])

/** Wrappers that execute a shell command string passed to `-c`/`--command`. */
const SHELL_STRING_WRAPPERS = new Set(['su', 'runuser', 'script', 'flock'])

/**
 * `env -S "cmd args"` / `env --split-string=...` and shell-string wrappers
 * (`su -c`, `script -c`, `flock ... -c`) all split a string into the command
 * and its arguments before executing it. Replace the wrapper option (and its
 * argument) with those words so the command-word scanners see what actually
 * runs; pattern rules still read the raw command surface.
 */
function expandWrapperPayloads(tokens: string[], depth = 0): string[] {
  if (depth > 3) return tokens
  const out: string[] = []
  let i = 0
  while (i < tokens.length) {
    const token = tokens[i]!
    const base = commandBase(token).toLowerCase()
    if (base === 'env') {
      out.push(token)
      i++
      while (i < tokens.length) {
        const opt = tokens[i]!
        if (LEADING_ASSIGNMENT.test(opt)) {
          out.push(opt)
          i++
          continue
        }
        if (opt === '--') {
          out.push(opt)
          i++
          break
        }
        const splitArg =
          opt === '-S' || opt === '--split-string'
            ? tokens[i + 1]
            : opt.startsWith('--split-string=')
              ? opt.slice('--split-string='.length)
              : undefined
        if (splitArg !== undefined) {
          i += opt.startsWith('--split-string=') ? 1 : 2
          out.push(...expandWrapperPayloads(shellWords(splitArg), depth + 1))
          break
        }
        if (opt === '-u' || opt === '--unset' || opt === '-C' || opt === '--chdir') {
          out.push(opt)
          i++
          if (i < tokens.length) {
            out.push(tokens[i]!)
            i++
          }
          continue
        }
        if (opt.startsWith('-')) {
          out.push(opt)
          i++
          continue
        }
        break
      }
      continue
    }
    if (SHELL_STRING_WRAPPERS.has(base)) {
      let j = i + 1
      let payload: string | undefined
      let payloadEnd = j
      while (j < tokens.length) {
        const opt = tokens[j]!
        if (opt === '-c' || opt === '--command') {
          if (j + 1 < tokens.length) {
            payload = tokens[j + 1]
            payloadEnd = j + 2
          }
          break
        }
        if (opt.startsWith('--command=')) {
          payload = opt.slice('--command='.length)
          payloadEnd = j + 1
          break
        }
        j++
      }
      if (payload !== undefined) {
        out.push(...expandWrapperPayloads(shellWords(payload), depth + 1))
        i = payloadEnd
        continue
      }
    }
    out.push(token)
    i++
  }
  return out
}

/** Index of the command word after assignments, shell noise and wrappers. */
function commandWordIndex(tokens: string[]): number {
  let i = 0
  for (;;) {
    while (i < tokens.length && LEADING_ASSIGNMENT.test(tokens[i]!)) i++
    const word = tokens[i]
    if (word === undefined) return i
    if (LEADING_SHELL_PUNCT.has(word)) {
      i++
      continue
    }
    if (LEADING_SHELL_KEYWORDS.has(word)) {
      i++
      while (i < tokens.length && /^-[A-Za-z]+$/.test(tokens[i]!)) i++
      continue
    }
    if (WRAPPERS.has(word)) {
      i = skipWrapperOptions(tokens, i + 1, word)
      continue
    }
    return i
  }
}

/** Commands run by `find -exec/-execdir/-ok/-okdir` until `;` or `+`. */
function findExecCommandLists(tokens: string[]): string[][] {
  const out: string[][] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token !== '-exec' && token !== '-execdir' && token !== '-ok' && token !== '-okdir') {
      continue
    }
    const start = i + 1
    let end = start
    while (end < tokens.length && tokens[end] !== ';' && tokens[end] !== '+') end++
    if (end > start) out.push(tokens.slice(start, end))
    i = end
  }
  return out
}

function gitTokenListsFromTokens(tokens: string[], depth: number): string[][] {
  const out: string[][] = []
  const at = commandWordIndex(tokens)
  const word = tokens[at]
  if (word === undefined) return out
  if (commandBase(word) === 'git') {
    out.push(tokens.slice(at))
  } else if (commandBase(word).toLowerCase() === 'find' && depth < 3) {
    for (const nested of findExecCommandLists(tokens)) {
      out.push(...gitTokenListsFromTokens(nested, depth + 1))
    }
  }
  return out
}

/**
 * Pattern-surface text for each real `git` invocation in one simple command
 * segment. A segment whose command word is not `git` (e.g. `echo hi git push
 * --force`) is not an invocation and produces nothing.
 */
function gitInvocationTokenLists(surface: string, depth = 0): string[][] {
  const out: string[][] = []
  for (const segment of splitUnquotedSegments(surface)) {
    const tokens = expandWrapperPayloads(shellWords(segment))
    out.push(...gitTokenListsFromTokens(tokens, 0))
  }
  // Double-quoted command substitutions run too; single-quoted text is literal
  // and substitutionBodies skips it.
  if (depth < 3) {
    for (const body of substitutionBodies(surface)) {
      out.push(...gitInvocationTokenLists(body, depth + 1))
    }
  }
  return out
}

/**
 * Quote-aware word split of one simple command, with the quotes removed.
 *
 * The previous implementation matched `\bcd\s+` against the raw text. A quoted
 * **command word** (`'cd' /etc`, `"cd" /etc`, `\cd /etc`) is still the `cd`
 * builtin to bash, but there is no word boundary followed by whitespace in
 * that spelling, so the guard never saw it. Reconstructing the words first also
 * lets `pushd` and `env -C` be recognized as what they are.
 *
 * Over-splitting is the safe direction here: a word that is not really a
 * command word simply fails to match `cd`.
 */
export function shellWords(segment: string): string[] {
  const words: string[] = []
  let cur = ''
  let started = false
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i]!
    if (quote === "'") {
      if (ch === "'") quote = null
      else cur += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\' && i + 1 < segment.length) cur += segment[++i]
      else cur += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      started = true
    } else if (ch === '\\' && i + 1 < segment.length) {
      cur += segment[++i]
      started = true
    } else if (/\s/.test(ch)) {
      if (started) {
        words.push(cur)
        cur = ''
        started = false
      }
    } else {
      cur += ch
      started = true
    }
  }
  if (started) words.push(cur)
  return words
}

/**
 * Split a command into simple commands on **unquoted** separators.
 *
 * Deliberately different from `splitShellSegments` (permission-rules), which
 * splits regardless of quoting: over-matching is the safe direction for a
 * *deny* rule, but here it is the bug — `rg 'eval|source'` is one command with
 * a quoted argument, not two commands.
 */
function splitUnquotedSegments(command: string): string[] {
  const segments: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (quote === "'") {
      cur += ch
      if (ch === "'") quote = null
      continue
    }
    if (quote === '"') {
      cur += ch
      if (ch === '\\' && i + 1 < command.length) cur += command[++i]
      else if (ch === '"') quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      cur += ch + command[++i]
      continue
    }
    if (
      ch === ';' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '|' ||
      ch === '&' ||
      ch === '(' ||
      ch === ')'
    ) {
      segments.push(cur)
      cur = ''
      if ((ch === '&' || ch === '|') && command[i + 1] === ch) i++
      continue
    }
    cur += ch
  }
  segments.push(cur)
  return segments.map((s) => s.trim()).filter((s) => s.length > 0)
}

/**
 * Bodies of command substitutions — `$(…)`, `` `…` ``, `<(…)` and `>(…)`.
 *
 * They run commands too, and they can sit inside double quotes:
 * `echo "$(eval …)"` executes `eval` even though the outer command word is
 * `echo`. Single-quoted text is skipped because it is literal there.
 * Nested groups are left to the caller's recursion.
 */
function substitutionBodies(command: string, honorSingleQuotes = true): string[] {
  const bodies: string[] = []
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === '\\') {
      i++
      continue
    }
    if (honorSingleQuotes && ch === "'") {
      const end = command.indexOf("'", i + 1)
      if (end === -1) break
      i = end
      continue
    }
    const isDollarParen = ch === '$' && command[i + 1] === '('
    const isProcSub = (ch === '<' || ch === '>') && command[i + 1] === '('
    if (ch === '`') {
      const end = command.indexOf('`', i + 1)
      if (end === -1) break
      bodies.push(command.slice(i + 1, end))
      i = end
      continue
    }
    if (!isDollarParen && !isProcSub) continue
    let depth = 1
    let j = i + 2
    let quote: '"' | "'" | null = null
    for (; j < command.length; j++) {
      const c = command[j]!
      if (c === '\\') {
        j++
        continue
      }
      if (quote === "'") {
        if (c === "'") quote = null
        continue
      }
      if (quote === '"') {
        if (c === '"') quote = null
        continue
      }
      if (c === "'" || c === '"') {
        quote = c
        continue
      }
      if (c === '(') depth++
      else if (c === ')') {
        depth--
        if (depth === 0) break
      }
    }
    if (j < command.length) {
      bodies.push(command.slice(i + 2, j))
      i = j
    }
  }
  return bodies
}

interface PendingHeredoc {
  delimiter: string
  stripLeadingTabs: boolean
  quoted: boolean
}

/** Shell interpreters whose stdin heredoc body is shell code to execute. */
const SHELL_INTERPRETERS = new Set([
  'bash',
  'sh',
  'zsh',
  'dash',
  'ksh',
  'ash',
  'fish',
  'csh',
  'tcsh',
  '$shell',
  '${shell}',
])

/** Does a command line invoke a shell interpreter (directly or via wrapper/path)? */
function lineRunsShellInterpreter(line: string): boolean {
  for (const segment of splitUnquotedSegments(line)) {
    for (const token of expandWrapperPayloads(shellWords(segment))) {
      if (SHELL_INTERPRETERS.has(commandBase(token).toLowerCase())) return true
    }
  }
  return false
}

/**
 * Parse the delimiter word after `<<` / `<<-` and return where it ends.
 *
 * Shell quote removal applies to the delimiter word: `<<'EOF'`, `<<"EOF"`
 * and `<<\EOF` all name `EOF`, and all three suppress expansion in the body.
 * The `quoted` flag records whether any quoting was present.
 */
function parseHeredocDelimiter(
  command: string,
  start: number,
): { delimiter: string; quoted: boolean; end: number } | null {
  let delimiter = ''
  let quoted = false
  let i = start
  while (i < command.length) {
    const ch = command[i]!
    if (ch === "'") {
      const close = command.indexOf("'", i + 1)
      if (close === -1) return null
      quoted = true
      delimiter += command.slice(i + 1, close)
      i = close + 1
      continue
    }
    if (ch === '"') {
      quoted = true
      i++
      while (i < command.length && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < command.length) {
          delimiter += command[i + 1]
          i += 2
        } else {
          delimiter += command[i]
          i++
        }
      }
      if (i >= command.length) return null
      i++
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      quoted = true
      delimiter += command[i + 1]
      i += 2
      continue
    }
    if (/[\s;&|<>()]/.test(ch)) break
    delimiter += ch
    i++
  }
  if (delimiter.length === 0) return null
  return { delimiter, quoted, end: i }
}

/** Read one heredoc body starting at the line after its opener. */
function readHeredocBody(
  command: string,
  start: number,
  heredoc: PendingHeredoc,
): { text: string; end: number; terminated: boolean } {
  let pos = start
  let text = ''
  while (pos <= command.length) {
    const lineEnd = command.indexOf('\n', pos)
    const rawLine = lineEnd === -1 ? command.slice(pos) : command.slice(pos, lineEnd)
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    const compared = heredoc.stripLeadingTabs ? line.replace(/^\t+/, '') : line
    if (compared === heredoc.delimiter) {
      return {
        text,
        end: lineEnd === -1 ? command.length : lineEnd + 1,
        terminated: true,
      }
    }
    text += lineEnd === -1 ? rawLine : `${rawLine}\n`
    if (lineEnd === -1) break
    pos = lineEnd + 1
  }
  return { text, end: command.length, terminated: false }
}

/** Skip balanced parentheses starting at an arithmetic expansion (`$((`). */
function skipParenthesized(command: string, start: number): number {
  let depth = 0
  for (let i = start; i < command.length; i++) {
    const ch = command[i]!
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return command.length
}

/**
 * Separate shell code from heredoc body data.
 *
 * Heredoc bodies are stdin for the command, not commands for the shell. The
 * old word scanner tokenized the body too, so a Python probe containing
 * `init = {…}` inside `<<'EOF'` was refused as `Command "init" rejected by
 * security policy.` Bodies with an unquoted delimiter still undergo command
 * substitution, so those bodies are returned separately for substitution
 * scanning; quoted bodies are literal and never scanned.
 */
function splitHeredocData(command: string): { code: string; expandedBodies: string[] } {
  let code = ''
  const expandedBodies: string[] = []
  let pending: PendingHeredoc[] = []
  let quote: '"' | "'" | null = null
  let i = 0
  let lineStart = 0
  while (i < command.length) {
    const ch = command[i]!
    if (quote === "'") {
      code += ch
      if (ch === "'") quote = null
      i++
      continue
    }
    if (quote === '"') {
      code += ch
      if (ch === '\\' && i + 1 < command.length) {
        code += command[++i]
      } else if (ch === '"') {
        quote = null
      }
      i++
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      code += ch
      i++
      continue
    }
    if (ch === '\\' && i + 1 < command.length) {
      code += ch + command[++i]
      i++
      continue
    }
    if (ch === '#' && (i === 0 || /[\s;&|()]/.test(command[i - 1]!))) {
      while (i < command.length && command[i] !== '\n') code += command[i++]
      continue
    }
    if (ch === '$' && command[i + 1] === '(' && command[i + 2] === '(') {
      const end = skipParenthesized(command, i + 1)
      code += command.slice(i, end)
      i = end
      continue
    }
    if (ch === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      let j = i + 2
      let stripLeadingTabs = false
      if (command[j] === '-') {
        stripLeadingTabs = true
        j++
      }
      while (j < command.length && (command[j] === ' ' || command[j] === '\t')) j++
      const parsed = parseHeredocDelimiter(command, j)
      if (parsed) {
        pending.push({
          delimiter: parsed.delimiter,
          stripLeadingTabs,
          quoted: parsed.quoted,
        })
        code += command.slice(i, parsed.end)
        i = parsed.end
        continue
      }
    }
    if (ch === '\n') {
      code += ch
      i++
      if (pending.length > 0) {
        const shellTarget = lineRunsShellInterpreter(command.slice(lineStart, i - 1))
        for (const heredoc of pending) {
          const body = readHeredocBody(command, i, heredoc)
          if (shellTarget) {
            // `bash <<EOF` executes the body as shell code: keep it in the
            // scanned surface instead of treating it as data.
            code += body.text
          } else if (!heredoc.quoted) {
            expandedBodies.push(body.text)
          }
          i = body.end
          if (body.terminated) code += '\n'
        }
        pending = []
      }
      lineStart = i
      continue
    }
    code += ch
    i++
  }
  return { code, expandedBodies }
}

/**
 * Texts the pattern rules may match for one command variant: shell code
 * (including bodies fed to a shell) plus command substitutions that run from
 * unquoted data heredocs. Data-heredoc bodies stay out of pattern matching.
 */
function patternSurfaces(variant: string): string[] {
  const { code, expandedBodies } = splitHeredocData(variant)
  const surfaces = [code]
  for (const body of expandedBodies) {
    for (const sub of substitutionBodies(body, false)) surfaces.push(sub)
  }
  return surfaces
}

/**
 * The base command word of every simple command in `command`, including
 * commands run inside substitutions (recursively, depth-limited).
 *
 * This is what tells a *mention* from an *invocation*: `git commit -m "source
 * config cleanup"` has the command word `git`; `echo ok && source /etc/x` has
 * `echo` and `source`. Prior to this, `eval` / `source` were matched anywhere
 * in the string and refused ordinary commands that merely quoted the words
 * (CC 1.0.73: "reduced false security warnings").
 */
function commandWordsFromTokens(tokens: string[], depth: number): string[] {
  const words: string[] = []
  const at = commandWordIndex(tokens)
  const word = tokens[at]
  if (word === undefined) return words
  words.push(word)
  if (commandBase(word).toLowerCase() === 'find' && depth < 3) {
    for (const nested of findExecCommandLists(tokens)) {
      words.push(...commandWordsFromTokens(nested, depth + 1))
    }
  }
  return words
}

export function commandWords(command: string, depth = 0): string[] {
  const words: string[] = []
  const { code, expandedBodies } = splitHeredocData(command)
  for (const segment of splitUnquotedSegments(code)) {
    const tokens = expandWrapperPayloads(shellWords(segment))
    words.push(...commandWordsFromTokens(tokens, depth))
  }
  // A substitution can nest (`$( … $( … ) … )`); three levels is enough to
  // reach any spelling a guard needs to see, and bounds the recursion.
  if (depth < 3) {
    const substitutions = substitutionBodies(code)
    // In an unquoted heredoc the body is still expanded even inside single
    // quotes — quote characters in the body are data, not shell syntax.
    for (const body of expandedBodies) substitutions.push(...substitutionBodies(body, false))
    for (const body of substitutions) {
      words.push(...commandWords(body, depth + 1))
    }
  }
  return words
}

/**
 * Every directory this simple command changes the shell's cwd to.
 *
 * A bare `cd` goes to `$HOME`, which is outside any worktree — it is reported
 * as the home directory rather than skipped. Re-scanning wrapped words is what
 * catches `env A=1 -C /etc cd /tmp`: both directories are candidates, and
 * either one leaving the worktree is enough to refuse the command.
 */
function changeDirectoryTargets(words: string[], depth = 0): string[] {
  if (depth > 4) return []
  const out: string[] = []
  let i = 0
  const skipNoise = (): void => {
    for (;;) {
      while (i < words.length && LEADING_ASSIGNMENT.test(words[i]!)) i++
      const word = words[i]
      if (word === undefined) return
      if (LEADING_SHELL_PUNCT.has(word)) {
        i++
        continue
      }
      if (LEADING_SHELL_KEYWORDS.has(word)) {
        i++
        // A keyword's own flags (`time -p rm …`) are not the command word.
        while (i < words.length && /^-[A-Za-z]+$/.test(words[i]!)) i++
        continue
      }
      return
    }
  }

  skipNoise()
  const cmd = words[i]
  if (cmd === undefined) return out

  // `env` has its own `-C` / `--chdir` handling and must be read before the
  // generic wrapper branch below: `env` is itself a wrapper now, so the generic
  // branch would skip its options and never inspect the `-C` target.
  if (cmd === 'env') {
    i++
    while (i < words.length) {
      const w = words[i]!
      if (w === '-C' || w === '--chdir') {
        const dir = words[i + 1]
        if (dir !== undefined) out.push(dir)
        i += 2
        continue
      }
      if (w.startsWith('--chdir=')) {
        out.push(w.slice('--chdir='.length))
        i++
        continue
      }
      if (w === '-u' || w === '--unset') {
        i += 2 // takes an argument
        continue
      }
      if (LEADING_ASSIGNMENT.test(w)) {
        i++ // `env A=1 -C /etc cmd` — assignments may sit among the options
        continue
      }
      if (w === '-S' || w === '--split-string' || w === '--') break
      if (w.startsWith('-')) {
        i++
        continue
      }
      break
    }
    return out.concat(changeDirectoryTargets(words.slice(i), depth + 1))
  }

  if (WRAPPERS.has(cmd)) {
    const next = skipWrapperOptions(words, i + 1, cmd)
    return changeDirectoryTargets(words.slice(next), depth + 1)
  }

  if (!CD_COMMANDS.has(cmd)) return out

  let j = i + 1
  while (j < words.length && /^-[A-Za-z]+$/.test(words[j]!)) j++
  if (words[j] === '--') j++
  const target = words[j]
  if (target === undefined) {
    // `cd` / `pushd` alone: `cd` goes home. (`pushd` with no argument swaps the
    // directory stack, which cannot leave the shell it is already in.)
    if (cmd === 'cd') out.push('~')
  } else {
    out.push(target)
  }
  return out
}

/** Commands whose exit code 1 means "answered, found nothing" — not failure. */
const NO_MATCH_READERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack'])
/** Commands whose exit code 1 means "the files differ" — not failure. */
const NO_DIFF_COMMANDS = new Set(['diff', 'cmp'])

/**
 * Resolve the base command of the first shell segment, skipping leading
 * assignments, wrappers and their options.
 */
function firstCommandWords(command: string): string[] {
  const seg = splitShellSegments(command).find((s) => s.trim().length > 0)
  if (!seg) return []
  const words = seg.trim().split(/\s+/)
  let i = 0
  while (
    i < words.length &&
    (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!) ||
      ['sudo', 'doas', 'env', 'command', 'exec', 'time', 'nice', 'nohup'].includes(words[i]!))
  ) {
    i += 1
  }
  while (i < words.length && words[i]!.startsWith('-')) i += 1
  return words.slice(i)
}

/**
 * Does exit code 1 from this command mean "no matches / no differences"?
 *
 * `grep` answered the question and found nothing; `git diff` found no change.
 * Reporting those as command failures made the model retry a search that had
 * already succeeded, and taught it to read exit 1 as breakage. The detection is
 * deliberately narrow: the command must be a known reader/differ, the exit code
 * exactly 1, and stderr empty (a real error — unreadable file, bad regex — also
 * exits non-zero but writes a diagnostic).
 *
 * Returns the note to attach, or null when this is an ordinary failure.
 */
export function noMatchExitNote(command: string, exitCode: number, stderr: string): string | null {
  if (exitCode !== 1 || stderr.trim() !== '') return null
  const words = firstCommandWords(command)
  const base = (words[0] || '').split('/').pop()
  if (!base) return null
  if (NO_MATCH_READERS.has(base)) return 'no matches found'
  if (NO_DIFF_COMMANDS.has(base)) return 'no differences found'
  if (base === 'git') {
    let j = 1
    while (j < words.length && words[j]!.startsWith('-')) {
      const opt = words[j]!
      j += 1
      if (['-C', '-c', '--git-dir', '--work-tree'].includes(opt) && j < words.length) j += 1
    }
    const sub = (words[j] || '').split('/').pop()
    if (sub === 'grep') return 'no matches found'
    if (sub === 'diff') return 'no differences found'
  }
  return null
}

const MAX_SUCCESS_OUTPUT_CHARS = 100_000
const MAX_ERROR_OUTPUT_CHARS = 5_000

/**
 * Slice `text` to at most `maxChars`, reserving room for a notice that names
 * the original length. A silent slice makes the model believe the command
 * produced only what it can see (CC 2.1.354-085).
 */
function sliceWithTruncationNotice(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  let kept = maxChars
  for (let i = 0; i < 4; i++) {
    const suffix = `\n[output truncated: kept the first ${kept} of ${text.length} characters]`
    const next = Math.max(0, maxChars - suffix.length)
    if (next === kept) break
    kept = next
  }
  const suffix = `\n[output truncated: kept the first ${kept} of ${text.length} characters]`
  return text.slice(0, kept) + suffix
}

export function createBashTool(credentialConfig?: CredentialMaskingConfig): ToolDefinition {
  return {
    name: 'Bash',
    description:
      'Execute a bash command. Returns stdout and stderr. Timeout: 120s (max 600000ms). ' +
      'Set run_in_background for servers or long runs: it returns immediately with an id; ' +
      'read incremental output with BashOutput and stop it there with kill:true.',
    category: 'exec',
    permission: 'ask',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The bash command to execute' },
        description: {
          type: 'string',
          description: 'What this command does, in plain words (do not echo the command itself)',
        },
        timeout: {
          type: 'integer',
          description: 'Timeout in milliseconds (max 600000; not valid with run_in_background)',
        },
        run_in_background: {
          type: 'boolean',
          description:
            'Start the command in the background and return an id immediately. ' +
            'Read with BashOutput; stop with BashOutput kill:true.',
        },
      },
      required: ['command'],
    },
    async execute(params, ctx) {
      const command = params.command as string
      const requestedTimeout = params.timeout as number | undefined
      // A negative timeout is not "no timeout". `Math.min(-1 || 120_000, 600_000)` is `-1`,
      // and `setTimeout(fn, -1)` is clamped to **1 ms** — so the command is group-killed on
      // the spot and reported as a bare `Exit code 137` (measured with real bun). Node does
      // warn, but only on stderr, where the model never sees it. Refuse rather than silently
      // reinterpret; `0`, `NaN` and `undefined` already fall back to the default via `||`.
      if (typeof requestedTimeout === 'number' && requestedTimeout < 0) {
        return {
          success: false,
          content: '',
          error:
            `timeout must not be negative (got ${requestedTimeout}ms). ` +
            `Omit it for the 120000ms default.`,
        }
      }
      const runInBackground = params.run_in_background === true
      if (runInBackground && requestedTimeout !== undefined) {
        // Accepting a timeout here would advertise a bound that never fires:
        // background shells run until they exit or are stopped.
        return {
          success: false,
          content: '',
          error:
            'timeout cannot be used with run_in_background (background shells run until stopped).',
        }
      }
      const timeout = Math.min(requestedTimeout || 120_000, 600_000)

      // P0-4: Worktree isolation — block cd escape attempts
      // 标记取自 core/paths.ts：新目录与历史 .claude/worktrees/ 都认，
      // 隔离度只增不减（只认新前缀会让旧工作树失去保护）。
      const worktreeMarker = findWorktreeMarker(ctx.cwd)
      if (worktreeMarker) {
        const escapeTarget = resolveWorktreeEscape(ctx.cwd, worktreeMarker.root, command)
        if (escapeTarget !== null) {
          return {
            success: false,
            content: '',
            error:
              `Worktree isolation: cannot cd outside worktree directory. ` +
              `Attempted: ${escapeTarget}. Use tools within the worktree only.`,
          }
        }
        // Worktrees share `refs/` with the main checkout, so "stay inside the
        // directory" is not enough: `git update-ref refs/heads/main …` moves a
        // branch the main checkout is standing on. A subagent gets no vote on
        // shared refs; the main session in a worktree keeps its own commands.
        if (ctx.isSubAgent) {
          const rewrite = detectSharedRefRewrite(command)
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
      }

      // Security: check command against deny list
      // Counted at the enforcement point, not inside `isBlocked`: the red team and
      // tests call `isBlocked` for diagnosis, and those are not real blocks.
      const blocked = classifyBlocked(command)
      if (blocked) {
        getMetrics().policyBlockInterceptions.inc({ reason: blocked.reason })
        return { success: false, content: '', error: blocked.message }
      }

      try {
        // ── Credential masking: filter sensitive env vars ──
        let spawnEnv: Record<string, string | undefined> = {
          ...(process.env as Record<string, string | undefined>),
        }
        // bash reads these *before* it runs the command, so an exported one
        // silently reconfigures every command we start:
        //   SHELLOPTS — `set -o` options. Exported `errexit` stops a whole
        //     script at its first failing statement (`a; false; b` printed only
        //     `a`, exit 1), which reads as "the command did less than asked".
        //   BASHOPTS — the `shopt` equivalents (`nullglob`, `globstar`, …).
        //   BASH_ENV — a file non-interactive bash sources first: arbitrary
        //     code from the parent process ahead of the user's command.
        // The parent's shell is not the model's shell; the tool's contract is
        // that the command runs as written.
        for (const key of ['SHELLOPTS', 'BASHOPTS', 'BASH_ENV']) delete spawnEnv[key]
        if (credentialConfig?.enabled && credentialConfig.env_filter.enabled) {
          const { filterEnv } = await import('../../core/credential-masker')
          spawnEnv = filterEnv(spawnEnv, credentialConfig)
        }

        // OS-level confinement, when the operator asked for it. A requested
        // sandbox that cannot be built refuses the command — running it bare
        // would be the one thing the operator explicitly did not choose.
        // Platform shell: `bash -c` on POSIX; PowerShell/cmd on Windows. A
        // missing shell is named here, before spawn, instead of surfacing as
        // `posix_spawn 'bash'` (which reads as "the command failed").
        const shell = resolveShellCommand(command)
        if (!shell.ok) {
          return { success: false, content: '', error: shell.error }
        }
        const sandboxed = ctx.workspaceDirs?.length
          ? getSandboxCommand(shell.shell.file, shell.shell.args, ctx.cwd, ctx.workspaceDirs)
          : getSandboxCommand(shell.shell.file, shell.shell.args, ctx.cwd)
        if (!sandboxed.ok) {
          return { success: false, content: '', error: sandboxed.error }
        }

        if (runInBackground) {
          // Same wrapper and the same filtered environment as a foreground
          // command — only the lifecycle differs. No turn signal, no timeout:
          // BashOutput owns stopping it, and process exit kills the group.
          const started = startBackgroundShell({
            file: sandboxed.file,
            args: sandboxed.args,
            cwd: ctx.cwd,
            env: spawnEnv,
            owner: ctx.sessionId,
          })
          if (!started.ok) {
            return { success: false, content: '', error: started.error }
          }
          return {
            success: true,
            content:
              `Background shell started: ${started.id}` +
              `${started.pid !== undefined ? ` (pid ${started.pid})` : ''}\n` +
              `Read with BashOutput { "task_id": "${started.id}" }; stop with kill: true.`,
          }
        }

        const proc = Bun.spawn([sandboxed.file, ...sandboxed.args], {
          cwd: ctx.cwd,
          stdout: 'pipe',
          stderr: 'pipe',
          env: spawnEnv,
          // Own process group. Required for the group kill below to reach
          // grandchildren — and for it to target *our* group at all: without
          // this the child inherits the parent's pgid, so `kill(-pid)` aims at
          // the wrong group and fails (or, worse, hits the parent's).
          detached: true,
        })
        // Tracked until it exits: `detached` also means the group is not taken
        // down when this process goes away (see `liveProcessGroups`).
        trackProcessGroup(proc.pid)

        // Start reading at once — a child that fills the pipe buffer blocks on
        // write and would then never exit — but do **not** await here: if a
        // descendant inherits the pipe and outlives the shell, EOF never comes,
        // and awaiting this before `exited` is what hung the call for good.
        const stdoutRead = new Response(proc.stdout).text()
        const stderrRead = new Response(proc.stderr).text()

        // Remember whether we were the ones who killed it: the exit code is 137 and
        // stderr is empty either way, so the model cannot tell a timeout from the
        // command's own failure (measured with real bun — both are `Exit code 137: `).
        // Record the FIRST stop cause that fires: once a timer or an abort has
        // killed the group, a later signal must not relabel the outcome. A timeout
        // followed a moment later by a user cancel is still the timeout that
        // stopped the command; and a signal after the process settled is ignored.
        let stopCause: 'timeout' | 'abort' | null = null
        let settled = false
        const timer = setTimeout(() => {
          if (settled || stopCause !== null) return
          stopCause = 'timeout'
          killProcessGroup(proc.pid)
        }, timeout)

        // Cancellation. The turn's signal used to stop at the approval prompt and the
        // model stream, so a long-running command had no way to be stopped: nothing
        // it received ever changed. Abort has to reach the process group, or Escape
        // kills the turn while the command keeps writing to the user's disk.
        const onAbort = () => {
          if (settled || stopCause !== null) return
          stopCause = 'abort'
          killProcessGroup(proc.pid)
        }
        if (ctx.signal) {
          if (ctx.signal.aborted) onAbort()
          else ctx.signal.addEventListener('abort', onAbort, { once: true })
        }

        const exitCode = await proc.exited
        settled = true
        liveProcessGroups.delete(proc.pid)
        clearTimeout(timer)
        ctx.signal?.removeEventListener('abort', onAbort)
        const timedOut = stopCause === 'timeout'
        const aborted = stopCause === 'abort'

        // The shell is gone, so only a pipe-holding descendant can still be
        // holding these up. Released by the group kill, at most once.
        let released = false
        const release = () => {
          if (released) return
          released = true
          killProcessGroup(proc.pid)
        }
        const rawOutput = await settlePipe(stdoutRead, release)
        // Read stderr for violation detection and error reporting
        const rawStderr = await settlePipe(stderrRead, release)

        // ── Credential masking: scrub output ──
        let output = rawOutput
        if (credentialConfig?.enabled && credentialConfig.output_scrubbing.enabled) {
          const { maskOutput } = await import('../../core/credential-masker')
          output = maskOutput(rawOutput, credentialConfig)
        }

        // ── Sandbox violation detection ──
        const violations = detectViolations(rawStderr)

        // Mask stderr once, for both outcomes. It used to be masked only on the
        // failure path, so a credential echoed to stderr by a command that then
        // exited 0 would reach the model unmasked.
        const maskedStderr =
          credentialConfig?.enabled && credentialConfig.output_scrubbing.enabled
            ? (await import('../../core/credential-masker')).maskOutput(rawStderr, credentialConfig)
            : rawStderr
        output = replaceNullBytes(output)
        const stderr = replaceNullBytes(maskedStderr)

        // `grep`/`git diff` exit 1 when they answered and found nothing. That is
        // a result, not a failure (CC 2.1.144-012).
        const noMatchNote = aborted || timedOut ? null : noMatchExitNote(command, exitCode, stderr)

        if (exitCode !== 0 && !noMatchNote) {
          let errorContent = sliceWithTruncationNotice(output, MAX_ERROR_OUTPUT_CHARS)
          if (violations.length > 0) {
            errorContent += '\n\n── Sandbox Violations ──\n' + violations.join('\n')
          }
          // Vibe coding fix: auto-parse error locations from stderr
          const errorLocations = parseErrorLocations(rawStderr)
          if (errorLocations.length > 0) {
            errorContent +=
              '\n\n── Error Locations (for quick fix) ──\n' +
              errorLocations
                .map(
                  (l) =>
                    `  ${l.file}:${l.line}` +
                    (l.col ? `:${l.col}` : '') +
                    (l.message ? ` — ${l.message}` : ''),
                )
                .join('\n')
          }
          // A full disk is the one failure whose raw form (`ENOSPC … /some/path`)
          // reads like a *path* problem, so the model starts checking permissions
          // on a path that is fine. Say what happened instead.
          const diskFull = /ENOSPC|No space left on device/i.test(stderr)
          return {
            success: false,
            content: errorContent,
            error: aborted
              ? `Command cancelled (SIGKILL to its process group)`
              : timedOut
                ? `Command timed out after ${timeout}ms (killed): ${stderr.slice(0, 1_000)}`
                : diskFull
                  ? `The disk is full (ENOSPC) — the command could not finish, and anything it had written may be partial: ${stderr.slice(0, 1_000)}`
                  : stderr.trim()
                    ? `Exit code ${exitCode}: ${stderr.slice(0, 1_000)}`
                    : `Exit code ${exitCode}`,
          }
        }

        // An aborted command may also exit 0 (SIGKILL raced the natural exit). Report
        // the cancellation either way, so a half-finished command is never handed back
        // as a clean success.
        if (aborted) {
          return {
            success: false,
            content: sliceWithTruncationNotice(output, MAX_ERROR_OUTPUT_CHARS),
            error: 'Command cancelled',
          }
        }

        let successContent = sliceWithTruncationNotice(output, MAX_SUCCESS_OUTPUT_CHARS)
        // Exit 0 does not mean stderr was noise: `git clone` progress, package
        // manager peer warnings and deprecation notices all land there, and the
        // tool advertises "Returns stdout and stderr". Dropping it left the
        // model reading a clean success where the warning it needed sat one
        // stream over (CC 1.0.77 stderr handling).
        const stderrText =
          stderr.length > 5_000 ? stderr.slice(0, 5_000) + '\n[stderr truncated]' : stderr
        if (stderrText.trim().length > 0) {
          successContent +=
            (successContent.length > 0 ? '\n\n' : '') + '── stderr ──\n' + stderrText
        }
        if (successContent.length === 0) successContent = '(no output)'
        if (noMatchNote) {
          successContent += `\n\n[exit code 1: ${noMatchNote} — not a failure]`
        }
        if (violations.length > 0) {
          successContent += '\n\n── Sandbox Violations ──\n' + violations.join('\n')
        }
        return { success: true, content: successContent }
      } catch (err) {
        // A missing `cwd` and a missing `bash` both surface as the *same*
        // `ENOENT: no such file or directory, posix_spawn 'bash'` (measured), which reads
        // as "bash is not installed" and points the model at the wrong root cause. The cwd
        // is the one we can actually check — so check it, and only claim it when it is
        // genuinely absent, or a truly missing bash would get relabelled as a bad cwd.
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        return {
          success: false,
          content: '',
          error:
            code === 'ENOENT' && !existsSync(ctx.cwd)
              ? `Working directory does not exist: ${ctx.cwd}`
              : `Command failed: ${String(err)}`,
        }
      }
    },
  }
}

/** Grace given to a descendant still holding the output pipe after the shell itself has exited. */
const PIPE_GRACE_MS = 1_000

/**
 * Process groups this tool spawned that have not exited yet.
 *
 * `detached: true` is what makes the group kill work — and it is also what lets
 * the command outlive the CLI: the group is no longer in our process group, so
 * nothing is delivered to it when the parent goes away. A long `build` or
 * `npm test` started a second before Ctrl+C keeps writing to the user's disk
 * with no CLI attached, and the next run finds a locked directory it cannot
 * explain. Killing these on `exit` is the only cleanup that can still run there
 * (the handler must be synchronous, and `killProcessGroup` is).
 */
const liveProcessGroups = new Set<number>()

/** Kill every still-running group. Registered once against `process.on('exit')`. */
export function killLiveProcessGroups(): void {
  for (const pid of liveProcessGroups) killProcessGroup(pid)
  liveProcessGroups.clear()
}

/** How many groups are currently tracked (test observability). */
export function liveProcessGroupCount(): number {
  return liveProcessGroups.size
}

let exitHookInstalled = false

/** Start tracking a freshly spawned group; installs the exit handler on first use. */
function trackProcessGroup(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) return
  liveProcessGroups.add(pid)
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.on('exit', killLiveProcessGroups)
}

/**
 * Kill a whole process tree. `proc.kill()` reaches only the direct child, so a
 * shell that spawned its own children leaves them orphaned and unnotified.
 * POSIX addresses the detached process group by negative pid; Windows has no
 * group signal, so `security/process-kill.ts` uses `taskkill /T`.
 */
export function killProcessGroup(pid: number | undefined): void {
  killProcessTree(pid)
}

/**
 * Await an already-started pipe read, but not forever. A descendant that
 * inherited the pipe keeps EOF from arriving, and that read is what used to
 * hang the call after the command itself had finished. Once the grace expires,
 * take the group down — which closes the pipe — and finish the read.
 */
async function settlePipe<T>(read: Promise<T>, release: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PIPE_GRACE_MS)
  })
  const winner = await Promise.race([read, stalled])
  clearTimeout(timer)
  if (winner !== null) return winner
  release()
  return read
}

export const bashToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('Bash'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(toolKey('Bash'), withValidation(createBashTool(credentialConfig)))
  },
}
