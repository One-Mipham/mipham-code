import { describe, it, expect } from 'vitest'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { mkdirSync, mkdtempSync, symlinkSync, realpathSync, writeFileSync } from 'node:fs'
import {
  matchBashRule,
  wildcardMatch,
  compileRule,
  validateRulePattern,
  splitShellSegments,
  extractBashFileAccess,
  expandKnownPathVars,
  stripLeadingShellNoise,
  variableWildcardWarning,
  isUnboundedBashAllowRule,
} from '../../src/core/permission-rules'

describe('wildcardMatch', () => {
  it('matches exact strings', () => {
    expect(wildcardMatch('git status', 'git status')).toBe(true)
  })

  it('matches wildcard prefix', () => {
    expect(wildcardMatch('git:*', 'git status')).toBe(true)
    expect(wildcardMatch('git:*', 'git diff --cached')).toBe(true)
  })

  it('rejects non-matching wildcard', () => {
    expect(wildcardMatch('git:*', 'npm test')).toBe(false)
  })

  it('matches mid-pattern wildcard', () => {
    expect(wildcardMatch('npm *:*', 'npm test --coverage')).toBe(true)
  })
})

describe('matchBashRule', () => {
  it('matches plain tool name', () => {
    expect(matchBashRule('Bash', 'Bash', { command: 'anything' })).toBe(true)
    expect(matchBashRule('Bash', 'Write', {})).toBe(false)
  })

  it('matches Bash(command) pattern', () => {
    expect(matchBashRule('Bash(git:*)', 'Bash', { command: 'git status' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'rm -rf /' })).toBe(true)
  })

  it('matches Write(path) pattern', () => {
    expect(matchBashRule('Write(/etc/*)', 'Write', { file_path: '/etc/passwd' })).toBe(true)
    expect(matchBashRule('Write(/etc/*)', 'Write', { file_path: '/home/user/file' })).toBe(false)
  })

  it('handles missing command gracefully', () => {
    expect(matchBashRule('Bash(git:*)', 'Bash', {})).toBe(false)
  })

  it('judges a compound command by every segment under segmentMode "all"', () => {
    // 'any' (the default, used by deny/ask) is deliberately wide; 'all' (used
    // by allow) requires every segment, because an allow rule is a grant.
    const compound = { command: 'git status && rm -rf ./src' }

    expect(matchBashRule('Bash(git:*)', 'Bash', compound, 'any')).toBe(true)
    expect(matchBashRule('Bash(git:*)', 'Bash', compound, 'all')).toBe(false)

    // All segments matching still matches under 'all' — the rule is not dead.
    const allGit = { command: 'git status && git diff' }
    expect(matchBashRule('Bash(git:*)', 'Bash', allGit, 'all')).toBe(true)

    // A single-segment command is unaffected by the mode.
    expect(matchBashRule('Bash(git:*)', 'Bash', { command: 'git status' }, 'all')).toBe(true)
  })

  it('does not let an unmatched-empty segment list satisfy segmentMode "all"', () => {
    // `[].every()` is `true`, so without the length guard an allow rule would
    // be satisfied by a command that flattens to nothing — a fail-open of its
    // own, introduced by the very change that closes the compound-command one.
    for (const command of ['', '   ', '\n']) {
      expect(matchBashRule('Bash(git:*)', 'Bash', { command }, 'all')).toBe(false)
    }
  })

  it('judges extracted file access by every path under segmentMode "all"', () => {
    // Same direction, on the read-via-Bash branch: an allow rule for one path
    // must not cover a command that also touches another.
    const twoReads = { command: 'cat /tmp/ok.txt /etc/shadow' }
    expect(matchBashRule('Read(/tmp/*)', 'Bash', twoReads, 'any')).toBe(true)
    expect(matchBashRule('Read(/tmp/*)', 'Bash', twoReads, 'all')).toBe(false)

    const noAccess = { command: 'echo hi' }
    expect(matchBashRule('Read(/tmp/*)', 'Bash', noAccess, 'all')).toBe(false)
  })

  it('matches Read(file_path) pattern', () => {
    expect(
      matchBashRule('Read(**/.ssh/id_rsa)', 'Read', { file_path: '/home/u/.ssh/id_rsa' }),
    ).toBe(true)
    expect(matchBashRule('Read(**/.ssh/id_rsa)', 'Read', { file_path: '/home/u/app.ts' })).toBe(
      false,
    )
  })

  it('matches Grep(path) pattern', () => {
    expect(
      matchBashRule('Grep(**/node_modules)', 'Grep', { pattern: 'x', path: '/proj/node_modules' }),
    ).toBe(true)
    expect(
      matchBashRule('Grep(**/node_modules)', 'Grep', { pattern: 'x', path: '/proj/src' }),
    ).toBe(false)
  })

  it('matches Glob(path) pattern', () => {
    expect(matchBashRule('Glob(**/.ssh)', 'Glob', { pattern: '**', path: '/home/u/.ssh' })).toBe(
      true,
    )
    expect(matchBashRule('Glob(**/.ssh)', 'Glob', { pattern: '**', path: '/home/u/src' })).toBe(
      false,
    )
  })

  it('treats * as a single path segment (does not cross /)', () => {
    expect(matchBashRule('Read(/etc/*)', 'Read', { file_path: '/etc/passwd' })).toBe(true)
    expect(matchBashRule('Read(/etc/*)', 'Read', { file_path: '/etc/nginx/sites/foo' })).toBe(false)
  })

  it('matches Windows drive-letter paths literally (colon not mangled)', () => {
    expect(matchBashRule('Read(C:/Users/*)', 'Read', { file_path: 'C:/Users/alice' })).toBe(true)
    expect(matchBashRule('Read(C:/Users/*)', 'Read', { file_path: 'D:/other' })).toBe(false)
  })
})

describe('splitShellSegments', () => {
  it('splits a compound command on &&, ;, |, ||, and newline', () => {
    expect(splitShellSegments('foo && rm -rf /')).toEqual(['foo', 'rm -rf /'])
    expect(splitShellSegments('cd /tmp; rm -rf /')).toEqual(['cd /tmp', 'rm -rf /'])
    expect(splitShellSegments('git status | rm -rf /')).toEqual(['git status', 'rm -rf /'])
    expect(splitShellSegments('npm test || rm -rf /')).toEqual(['npm test', 'rm -rf /'])
    expect(splitShellSegments('a\nb')).toEqual(['a', 'b'])
  })

  it('keeps a single simple command intact', () => {
    expect(splitShellSegments('git status')).toEqual(['git status'])
  })

  it('returns [] for empty/whitespace input', () => {
    expect(splitShellSegments('')).toEqual([])
    expect(splitShellSegments('   ')).toEqual([])
  })
})

describe('extractBashFileAccess', () => {
  it('extracts read paths from reader commands', () => {
    expect(extractBashFileAccess('cat .git-credentials').read).toContain('.git-credentials')
    expect(extractBashFileAccess('tac .git-credentials').read).toContain('.git-credentials')
    expect(extractBashFileAccess('egrep pattern .git-credentials').read).toContain(
      '.git-credentials',
    )
  })

  it('extracts read paths from input redirects', () => {
    expect(extractBashFileAccess('cat < .git-credentials').read).toContain('.git-credentials')
    // No whitespace around the operator — the old separator requirement missed it.
    expect(extractBashFileAccess('cat<.git-credentials').read).toContain('.git-credentials')
  })

  it('does not report the redirect operator itself as a read path', () => {
    expect(extractBashFileAccess('cat < .git-credentials').read).not.toContain('<')
  })

  it.each([
    ['bare', 'echo x>.npmrc'],
    ['after a subshell', '(echo x)>.npmrc'],
    ['after a substitution', 'x=$(date)>.npmrc'],
  ])('extracts write paths from a no-space redirect (%s)', (_label, command) => {
    expect(extractBashFileAccess(command).write).toContain('.npmrc')
  })

  it('ignores process substitution as a redirect target', () => {
    expect(extractBashFileAccess('cat <(cat .git-credentials)').write).not.toContain('<')
    expect(extractBashFileAccess('cat <(cat .git-credentials)').read).toContain('.git-credentials')
  })

  it('extracts write paths from output redirects', () => {
    expect(extractBashFileAccess('echo x > .npmrc').write).toContain('.npmrc')
    expect(extractBashFileAccess('echo x >> .npmrc').write).toContain('.npmrc')
  })

  it('extracts write paths from in-place editors', () => {
    expect(extractBashFileAccess("sed -i 's/x/y/' .npmrc").write).toContain('.npmrc')
  })

  it('returns no paths for unrelated commands', () => {
    expect(extractBashFileAccess('echo hello')).toEqual({ read: [], write: [] })
    expect(extractBashFileAccess('git status').read).toEqual([])
  })

  it('extracts read paths from command substitution and backticks', () => {
    expect(extractBashFileAccess('echo $(cat .git-credentials)').read).toContain('.git-credentials')
    expect(extractBashFileAccess('echo `cat .git-credentials`').read).toContain('.git-credentials')
  })

  it('does not treat /dev/null and other device sinks as written files', () => {
    expect(extractBashFileAccess('ls -la 2>/dev/null').write).toEqual([])
    expect(extractBashFileAccess('cat /etc/hosts > /dev/null').write).toEqual([])
    expect(extractBashFileAccess('echo x 2>/dev/stderr').write).toEqual([])
  })

  it('does not read redirect operators inside quoted strings as file targets', () => {
    expect(extractBashFileAccess("sed -E 's/x/<masked>/' file.txt").write).toEqual([])
    expect(extractBashFileAccess('echo "a > b" file.txt').write).toEqual([])
    expect(extractBashFileAccess('echo "x > out.txt"').write).toEqual([])
  })

  it('still extracts a quoted redirect target', () => {
    expect(extractBashFileAccess('echo x > "/tmp/with space.txt"').write).toContain(
      '/tmp/with space.txt',
    )
  })

  it('does not treat heredoc bodies as commands or redirects', () => {
    const command = [
      "cat > /tmp/profile.yml <<'EOF'",
      '# names resolve under <name>.yml)',
      'name: default',
      'EOF',
    ].join('\n')
    expect(extractBashFileAccess(command).write).toEqual(['/tmp/profile.yml'])
  })

  it('still scans a heredoc that feeds a shell interpreter as code', () => {
    const command = ["bash <<'EOF'", 'echo hi > /tmp/real.txt', 'EOF'].join('\n')
    expect(extractBashFileAccess(command).write).toContain('/tmp/real.txt')
  })
})

describe('matchBashRule — Bash rules match compound-command segments', () => {
  it('matches a segment buried in a compound command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'foo && rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'cd /tmp; rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'git status | rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'npm test || rm -rf /' })).toBe(true)
  })

  it('does not match when no segment matches', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'git status && npm test' })).toBe(false)
  })
})

describe('matchBashRule — 引号与前缀不改变被执行的命令', () => {
  it('引号包住的参数仍命中原样的 deny 规则（319-033）', () => {
    expect(matchBashRule('Bash(rm -rf *)', 'Bash', { command: 'rm "-rf" /tmp' })).toBe(true)
    expect(matchBashRule('Bash(git push *)', 'Bash', { command: 'git "push" origin' })).toBe(true)
  })

  it('带空格的引号参数不被拆开重写 —— 不能凭「听起来像」就命中', () => {
    expect(matchBashRule('Bash(rm -rf *)', 'Bash', { command: 'rm "-r -f" /tmp' })).toBe(false)
  })

  it('env 的带空格引号赋值之后仍看得见真实命令（319-080）', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'env X="a b" rm -rf /tmp/x' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'env X="a b" echo safe' })).toBe(false)
  })
})

describe('matchBashRule — Bash rules recurse into command substitutions', () => {
  it('matches a $() substitution buried in a variable assignment', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'REPORTTIME=$(rm -rf ~)' })).toBe(true)
  })

  it('matches a backtick substitution', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'REPORTTIME=`rm -rf ~`' })).toBe(true)
  })

  it('matches a substitution inside a compound command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'foo && echo $(rm -rf ~)' })).toBe(true)
  })

  it('does not match when the substitution contains a different command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'REPORTTIME=$(git status)' })).toBe(false)
  })
})

describe('$$( is PID expansion + literal text, not a command substitution (354-078)', () => {
  it('does not treat $$(rm -rf /) as a command substitution', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'echo "$$(rm -rf /)"' })).toBe(false)
  })

  it('does not extract reader paths from $$(cat secret)', () => {
    expect(extractBashFileAccess('echo "$$(cat secret)"').read).not.toContain('secret')
  })

  it('positive control: a real $(...) substitution is still matched and extracted', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'echo "$(rm -rf /)"' })).toBe(true)
    expect(extractBashFileAccess('echo "$(cat secret)"').read).toContain('secret')
  })
})

describe('matchBashRule — Bash rules strip wrapper prefix commands', () => {
  it('matches a Bash(pattern) rule against a wrapped command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'sudo rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'timeout 5 rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'env -C /tmp rm -rf /' })).toBe(true)
    expect(matchBashRule('Bash(git:*)', 'Bash', { command: 'sudo git status' })).toBe(true)
  })

  it('matches a wrapped command inside a compound command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'git status && sudo rm -rf /' })).toBe(
      true,
    )
  })

  it('does not strip a non-wrapper command', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'echo rm -rf /' })).toBe(false)
  })
})

describe('matchBashRule — Read/Write/Edit rules match Bash file access', () => {
  it('matches a Read(path) rule against a reader command via Bash', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'cat .git-credentials' }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'tac .git-credentials' }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'egrep pattern .git-credentials',
      }),
    ).toBe(true)
  })

  it('matches a Read(path) rule against an input redirect via Bash', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'cat < .git-credentials' }),
    ).toBe(true)
  })

  it('matches a Write/Edit(path) rule against an output redirect via Bash', () => {
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command: 'echo x > .npmrc' })).toBe(true)
    expect(matchBashRule('Write(.npmrc)', 'Bash', { command: 'echo x >> .npmrc' })).toBe(true)
  })

  it.each([
    ['bare', 'echo x>.npmrc'],
    ['after a subshell', '(echo x)>.npmrc'],
    ['after a substitution', 'x=$(date)>.npmrc'],
  ])('matches a Write/Edit(path) rule against a no-space redirect (%s)', (_label, command) => {
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command })).toBe(true)
    expect(matchBashRule('Write(.npmrc)', 'Bash', { command })).toBe(true)
  })

  it('matches an Edit(path) rule against an in-place editor via Bash', () => {
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command: "sed -i 's/x/y/' .npmrc" })).toBe(true)
  })

  it('does not match an unrelated path', () => {
    expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: 'cat .npmrc' })).toBe(false)
    expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: 'echo hello' })).toBe(false)
  })

  it('matches a Read(path) rule against a command substitution via Bash', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'echo $(cat .git-credentials)' }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'echo `cat .git-credentials`' }),
    ).toBe(true)
  })
})

describe('matchBashRule — a Read deny/ask rule also covers Write and Edit on the same path', () => {
  it('matches Write/Edit against a Read(path) rule', () => {
    // A `Read` rule protects the path, not one tool: overwriting the file was
    // a way around a deny rule written to keep readers out of it.
    expect(
      matchBashRule('Read(.git-credentials)', 'Write', { file_path: '.git-credentials' }),
    ).toBe(true)
    expect(matchBashRule('Read(.git-credentials)', 'Edit', { file_path: '.git-credentials' })).toBe(
      true,
    )
  })

  it('does not match an unrelated path', () => {
    expect(matchBashRule('Read(.git-credentials)', 'Write', { file_path: '.npmrc' })).toBe(false)
  })

  it('does not widen an allow rule — segmentMode all stays out', () => {
    // allow Read(X) must not grant Write to X: bridging both directions would
    // be a privilege expansion the rule's author never asked for.
    expect(
      matchBashRule('Read(.git-credentials)', 'Write', { file_path: '.git-credentials' }, 'all'),
    ).toBe(false)
  })
})

describe('matchBashRule — prefix wrapper commands do not bypass Read/Write/Edit rules', () => {
  it('matches a reader command wrapped by sudo/env/timeout/nohup/command/eval/nice/xargs', () => {
    for (const cmd of [
      'sudo cat .git-credentials',
      'env cat .git-credentials',
      'timeout 5 cat .git-credentials',
      'nohup cat .git-credentials',
      'command cat .git-credentials',
      'eval cat .git-credentials',
      'nice cat .git-credentials',
      'xargs cat .git-credentials',
    ]) {
      expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: cmd })).toBe(true)
    }
  })

  it('matches a writer command wrapped by a prefix command', () => {
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command: 'sudo tee .npmrc' })).toBe(true)
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command: 'timeout 5 sed -i x .npmrc' })).toBe(
      true,
    )
  })

  it('matches through prefix options (env -C, sudo -u, nice -n)', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'env -C /tmp cat .git-credentials',
      }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'sudo -u root cat .git-credentials',
      }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'nice -n 5 cat .git-credentials',
      }),
    ).toBe(true)
  })

  it('does not treat a reader-named argument of a non-wrapper command as a command', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'echo cat .git-credentials' }),
    ).toBe(false)
  })

  it('boolean wrapper flags do not swallow the command (sudo -n / -E / -s)', () => {
    // These spellings are value-taking for *other* wrappers (`-n` = nice
    // --adjustment, `-E` = xargs --eof, `-s` = timeout --signal), so the shared
    // table ate the real command and a `Bash(rm:*)` deny never saw `rm`.
    for (const cmd of [
      'sudo -n rm -rf /tmp/x',
      'sudo -E rm -rf /tmp/x',
      'sudo -s rm -rf /tmp/x',
      'doas -n rm -rf /tmp/x',
    ]) {
      expect(matchBashRule('Bash(rm:*)', 'Bash', { command: cmd }), cmd).toBe(true)
    }
    // Positive control: a genuinely value-taking flag still consumes its value.
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'sudo -u root rm -rf /tmp/x' })).toBe(
      true,
    )
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'nice -n 5 rm -rf /tmp/x' })).toBe(true)
  })
})

describe('matchBashRule — xargs-supplied arguments are not covered by an allow rule', () => {
  // CC 2.1.347-064: `xargs` feeds its program arguments from stdin, so the
  // command text the rule matched (`rm`) is not the command that will run.
  it('does not let Bash(rm:*) / Bash(sed:*) cover the program xargs runs', () => {
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'xargs rm -rf build' }, 'all')).toBe(
      false,
    )
    expect(matchBashRule('Bash(sed:*)', 'Bash', { command: 'xargs sed -i s/a/b/ f' }, 'all')).toBe(
      false,
    )
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'sudo xargs rm -rf build' }, 'all')).toBe(
      false,
    )
  })

  it('a rule that names xargs itself still grants it', () => {
    expect(matchBashRule('Bash(xargs:*)', 'Bash', { command: 'xargs rm -rf build' }, 'all')).toBe(
      true,
    )
  })

  it('plain rm stays covered (positive control)', () => {
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'rm -rf node_modules' }, 'all')).toBe(
      true,
    )
  })

  it('deny/ask keeps the wide reading (unchanged)', () => {
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'xargs rm -rf build' }, 'any')).toBe(true)
  })
})

describe('matchBashRule — attached-wildcard allow rules stop at the word boundary', () => {
  it('Bash(ls*) grants ls but not lsof', () => {
    // `^ls.*$` also matched `lsof -i -P` — an allow rule handed over every
    // command that merely starts with the same letters.
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'ls -la' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'ls' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'lsof -i -P' }, 'all')).toBe(false)
  })

  it('deny/ask keeps the wide reading — there, matching more is the safe direction', () => {
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'lsof -i -P' }, 'any')).toBe(true)
  })

  it('patterns without an attached wildcard on the first word are unchanged', () => {
    expect(
      matchBashRule('Bash(npm run test:*)', 'Bash', { command: 'npm run test:unit' }, 'all'),
    ).toBe(true)
    expect(matchBashRule('Bash(git status)', 'Bash', { command: 'git status' }, 'all')).toBe(true)
  })
})

describe('matchBashRule — `:*` includes the no-argument form; a heredoc body is data', () => {
  // `tool:*)` names a program and any arguments — including none. Requiring a
  // separator after the last word made `Bash(ls:*)` refuse a bare `ls`.
  it('Bash(ls:*) grants bare `ls` but still not `lsof`', () => {
    expect(matchBashRule('Bash(ls:*)', 'Bash', { command: 'ls' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls:*)', 'Bash', { command: 'ls -la' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls:*)', 'Bash', { command: 'lsof -i' }, 'all')).toBe(false)
  })

  // A heredoc body is consumed by the command that declared it, not executed.
  // Splitting it into its own line-segment made `Bash(cat:*)` refuse the form.
  it('keeps a heredoc body attached (<< and <<- with a tab-stripped terminator)', () => {
    expect(matchBashRule('Bash(cat:*)', 'Bash', { command: 'cat <<EOF\nhello\nEOF' }, 'all')).toBe(
      true,
    )
    expect(
      matchBashRule('Bash(cat:*)', 'Bash', { command: 'cat <<-\tEOF\n\thello\n\tEOF' }, 'all'),
    ).toBe(true)
  })

  it('a heredoc fed to a shell keeps its body as commands', () => {
    // `bash <<EOF … EOF` runs the body. Folding it into the parent would hide it
    // from a deny rule — this half must keep the old line split.
    expect(
      matchBashRule('Bash(bash:*)', 'Bash', { command: 'bash <<EOF\nrm -rf /\nEOF' }, 'all'),
    ).toBe(false)
  })

  it('command substitution inside a heredoc body is still a command', () => {
    expect(
      matchBashRule('Bash(cat:*)', 'Bash', { command: 'cat <<EOF\n$(rm -rf /)\nEOF' }, 'all'),
    ).toBe(false)
  })

  it('a command after the terminator is its own segment', () => {
    // A line that only *starts* with the terminator does not end the heredoc
    // (bash keeps it in the body), so the `&&` case is the one that runs.
    expect(
      matchBashRule('Bash(cat:*)', 'Bash', { command: 'cat <<EOF && rm -rf /\nbody\nEOF' }, 'all'),
    ).toBe(false)
  })
})

describe('extractBashFileAccess — prefix wrapper commands', () => {
  it('extracts the file from a wrapped reader command', () => {
    expect(extractBashFileAccess('sudo cat .git-credentials').read).toContain('.git-credentials')
    expect(extractBashFileAccess('env -C /tmp cat .git-credentials').read).toContain(
      '.git-credentials',
    )
  })

  it('extracts the file from a reader inside a -c payload', () => {
    expect(extractBashFileAccess("bash -c 'cat .git-credentials'").read).toContain(
      '.git-credentials',
    )
    expect(extractBashFileAccess("sudo bash -c 'cat .git-credentials'").read).toContain(
      '.git-credentials',
    )
  })
})

describe('extractBashFileAccess — cp 的源只算读（346-032）', () => {
  it('cp 源进 read，只有目的地进 write', () => {
    const access = extractBashFileAccess('cp .env /tmp/')
    expect(access.read).toContain('.env')
    expect(access.write).not.toContain('.env')
    expect(access.write).toContain('/tmp/.env')
  })

  it('cp -t 的目的地不是源', () => {
    const access = extractBashFileAccess('cp -t /etc notes.txt')
    expect(access.read).toContain('notes.txt')
    expect(access.read).not.toContain('/etc')
    expect(access.write).toContain('/etc/notes.txt')
  })

  it('mv 仍是全写：改名同样动了源', () => {
    const access = extractBashFileAccess('mv passwd /etc/')
    expect(access.write).toContain('passwd')
  })
})

describe('extractBashFileAccess — cp/mv 写的是目录里的那个文件（321-006）', () => {
  it('目录目的地：写的是 `目录/源文件名`，不只是目录本身', () => {
    expect(extractBashFileAccess('cp notes.txt /etc/').write).toContain('/etc/notes.txt')
    expect(extractBashFileAccess('mv passwd /etc/').write).toContain('/etc/passwd')
  })

  it('`-t/--target-directory` 指定的目录同样算', () => {
    expect(extractBashFileAccess('cp -t /etc notes.txt').write).toContain('/etc/notes.txt')
    expect(extractBashFileAccess('mv --target-directory /etc passwd').write).toContain(
      '/etc/passwd',
    )
  })

  it('mv 一个目录进另一个目录：写的是里面的同名子目录', () => {
    expect(extractBashFileAccess('mv src /tmp/dest/').write).toContain('/tmp/dest/src')
  })

  it('目的地不是目录时不多写一条 —— `cp a b` 写的就是 b', () => {
    const access = extractBashFileAccess('cp a b')
    expect(access.write).toContain('b')
    expect(access.write).not.toContain('b/a')
  })

  it('deny 规则经由目录目的地命中真正被写的文件', () => {
    expect(matchBashRule('Write(/etc/passwd)', 'Bash', { command: 'cp passwd /etc/' })).toBe(true)
  })
})

describe('extractBashFileAccess — cd 之后的相对路径按新目录解析（321-005）', () => {
  it('reader：`cd /etc && cat passwd` 读的是 /etc/passwd，不是 ./passwd', () => {
    const access = extractBashFileAccess('cd /etc && cat passwd')
    expect(access.read).toContain('/etc/passwd')
    expect(access.read).not.toContain('passwd')
  })

  it('redirect：`cd /etc && echo x > shadow` 写的是 /etc/shadow', () => {
    expect(extractBashFileAccess('cd /etc && echo x > shadow').write).toContain('/etc/shadow')
  })

  it('writer 的目录目的地同样按新目录解析', () => {
    expect(extractBashFileAccess('cd /tmp && cp a b/').write).toContain('/tmp/b/a')
  })

  it('连续 cd 累积：`cd /tmp && cd sub && cat f` 读的是 /tmp/sub/f', () => {
    expect(extractBashFileAccess('cd /tmp && cd sub && cat f').read).toContain('/tmp/sub/f')
  })

  it('绝对路径与 ~ 开头的路径不受 cd 影响', () => {
    expect(extractBashFileAccess('cd /etc && cat /var/log/x').read).toContain('/var/log/x')
    // `~` expands at the exit of extraction, so compare the ending and make
    // sure the path was not glued onto the cd target.
    const read = extractBashFileAccess('cd /etc && cat ~/.git-credentials').read
    expect(read.some((p) => p.endsWith('/.git-credentials'))).toBe(true)
    expect(read.some((p) => p.startsWith('/etc/'))).toBe(false)
  })

  it('`cd -` 的去向不可知时保持相对路径原样（不猜）', () => {
    expect(extractBashFileAccess('cd - && cat f').read).toContain('f')
  })

  it('deny 规则看得见 cd 之后真正读写的文件', () => {
    expect(matchBashRule('Read(/etc/passwd)', 'Bash', { command: 'cd /etc && cat passwd' })).toBe(
      true,
    )
    expect(
      matchBashRule('Write(/etc/shadow)', 'Bash', { command: 'cd /etc && echo x > shadow' }),
    ).toBe(true)
  })
})

describe('matchBashRule — Read rules cover text/byte readers', () => {
  // A formatter reads its file argument and writes to stdout, so `fmt secret` /
  // `column -t secret` reached the file through the Bash tool while the checker
  // did not recognise the command as a reader — `Read(secret)` let it past.
  // Mipham's scanner already treats every non-flag argument of a known reader as
  // a path, so the missing piece was the command list itself.
  it('matches a Read(path) rule against a formatter that writes to stdout', () => {
    for (const cmd of [
      'fmt .git-credentials',
      'column -t .git-credentials',
      'pr .git-credentials',
      'fold -w 40 .git-credentials',
      'expand .git-credentials',
      'unexpand .git-credentials',
      'rev .git-credentials',
      'look .git-credentials',
      'bat .git-credentials',
    ]) {
      expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: cmd })).toBe(true)
    }
  })

  it('matches a Read(path) rule against a structured/byte reader', () => {
    for (const cmd of [
      'jq . .git-credentials',
      'yq . .git-credentials',
      'base64 .git-credentials',
      'md5sum .git-credentials',
      'sha256sum .git-credentials',
      'shasum .git-credentials',
      'cksum .git-credentials',
      'iconv -f utf-8 .git-credentials',
      'cmp .git-credentials /dev/null',
    ]) {
      expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: cmd })).toBe(true)
    }
  })

  it('finds the file even when it follows an unrecognized option', () => {
    // The upstream bug: an option the checker does not know about sat between
    // the command and the path, and the path was never scanned.
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'fmt -w 80 .git-credentials',
      }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'column -t -s, .git-credentials',
      }),
    ).toBe(true)
  })

  it('applies the same reader set behind a prefix wrapper', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'sudo fmt .git-credentials',
      }),
    ).toBe(true)
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: 'echo $(jq . .git-credentials)',
      }),
    ).toBe(true)
  })

  it('does not match an unrelated path', () => {
    expect(matchBashRule('Read(.git-credentials)', 'Bash', { command: 'fmt .npmrc' })).toBe(false)
  })

  it('does not treat the new readers as writers', () => {
    expect(extractBashFileAccess('md5sum .git-credentials').write).not.toContain('.git-credentials')
  })
})

describe('matchBashRule — Read/Write/Edit rules see through shell -c payloads', () => {
  // A shell's `-c` argument is itself a complete command line, so it must be
  // re-parsed rather than treated as an opaque operand: otherwise
  // `bash -c 'cat .git-credentials'` slips past a `Read(.git-credentials)` deny
  // rule by adding four characters in front.
  it('matches a Read(path) rule behind every common shell invocation', () => {
    for (const command of [
      "bash -c 'cat .git-credentials'",
      "sh -c 'cat .git-credentials'",
      "zsh -c 'cat .git-credentials'",
      'dash -c "cat .git-credentials"',
      'ksh -c "cat .git-credentials"',
      "bash -lc 'cat .git-credentials'", // merged short-option cluster
      "bash -ic 'cat .git-credentials'",
      "bash -xc 'cat .git-credentials'",
      "bash -o pipefail -c 'cat .git-credentials'", // -o takes a value
      "bash -euo pipefail -c 'cat .git-credentials'",
      "bash --norc -c 'cat .git-credentials'",
      "/bin/bash -c 'cat .git-credentials'", // basename, not the full path
      "env sh -c 'cat .git-credentials'",
      "sudo bash -c 'cat .git-credentials'",
      "sudo -u root sh -c 'cat .git-credentials'",
    ]) {
      expect(matchBashRule('Read(.git-credentials)', 'Bash', { command }), command).toBe(true)
    }
  })

  it('parses a payload that spans several whitespace tokens', () => {
    // The payload is one shell word but several whitespace tokens — taking only
    // the token right after `-c` would yield `'cat`, which is not a reader.
    expect(matchBashRule('Read(b)', 'Bash', { command: "bash -c 'cat a b'" })).toBe(true)
  })

  it('matches through a doubly nested shell', () => {
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: `bash -c 'bash -c "cat .git-credentials"'`,
      }),
    ).toBe(true)
  })

  it('matches an eval payload quoted as a single argument', () => {
    // `eval "cat X"` tokenizes to ['eval', '"cat', 'X"'] — the quotes land on
    // different tokens, so the base degrades to `"cat` and no reader is seen.
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', { command: 'eval "cat .git-credentials"' }),
    ).toBe(true)
  })

  it('propagates Write/Edit rules into a -c payload', () => {
    expect(matchBashRule('Write(.npmrc)', 'Bash', { command: "bash -c 'rm .npmrc'" })).toBe(true)
    expect(matchBashRule('Edit(.npmrc)', 'Bash', { command: "sh -c 'sed -i s/a/b/ .npmrc'" })).toBe(
      true,
    )
  })

  it('stops at the first operand so a script argument is not a payload', () => {
    // `-c` here belongs to the script, not to a shell: option parsing ended at
    // `script.sh`, so nothing is re-parsed.
    expect(
      matchBashRule('Read(.git-credentials)', 'Bash', {
        command: "bash script.sh -c 'cat .git-credentials'",
      }),
    ).toBe(false)
  })
})

describe('matchBashRule — Bash rules match -c payloads', () => {
  it('matches a Bash(pattern) rule against a payload', () => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: "bash -c 'rm -rf /'" })).toBe(true)
    expect(matchBashRule('Bash(git:*)', 'Bash', { command: 'bash -c "git status"' })).toBe(true)
  })

  it('bounds payload recursion', () => {
    const nest = (n: number) => {
      let s = 'rm -rf /'
      for (let i = 0; i < n; i++) s = `bash -c '${s}'`
      return s
    }
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: nest(3) })).toBe(true)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: nest(20) })).toBe(false)
  })
})

describe('matchBashRule — conservative scoping avoids upstream false positives', () => {
  // Claude Code 2.1.259 extended Read() deny rules to ALL Bash arguments, then
  // 2.1.260 REVERTED it: it denied `npm run build` under `Read(./**/build/**)`
  // in every mode and made `cd … && grep` prompt even in auto mode. Mipham's
  // version only scans reader/writer commands + redirects, so these do NOT match.
  it('does not match `npm run build` under a Read(./**/build/**) rule', () => {
    expect(matchBashRule('Read(./**/build/**)', 'Bash', { command: 'npm run build' })).toBe(false)
  })

  it('does not match `cd src && grep foo` under a Read(./**/build/**) rule', () => {
    expect(matchBashRule('Read(./**/build/**)', 'Bash', { command: 'cd src && grep foo' })).toBe(
      false,
    )
  })

  it('does not match a git subcommand under a Read rule (git is not a reader/writer)', () => {
    expect(matchBashRule('Read(./**/build/**)', 'Bash', { command: 'git grep foo ./src' })).toBe(
      false,
    )
  })

  // Re-parsing a `-c` payload must not turn a quoted string into a command:
  // the payload is only re-parsed when a shell actually runs it, never when it
  // is merely an argument to `echo`.
  it('does not treat a quoted -c string as a command', () => {
    expect(matchBashRule('Read(secret)', 'Bash', { command: `echo "bash -c 'cat secret'"` })).toBe(
      false,
    )
    expect(matchBashRule('Read(secret)', 'Bash', { command: `bash -c 'echo "cat secret"'` })).toBe(
      false,
    )
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: `bash -c 'echo "rm -rf /"'` })).toBe(
      false,
    )
  })

  it('does not extend a Read rule to every argument of a -c payload', () => {
    // Same shape as the 2.1.259→2.1.260 rollback above, one level deeper: the
    // payload's args are `npm`'s, not paths anyone is reading.
    expect(
      matchBashRule('Read(./**/build/**)', 'Bash', { command: "bash -c 'npm run build'" }),
    ).toBe(false)
  })
})

describe('validateRulePattern', () => {
  it('accepts a plain tool name', () => {
    expect(validateRulePattern('Bash')).toBeNull()
    expect(validateRulePattern('Write')).toBeNull()
  })

  it('accepts a well-formed parenthesized rule', () => {
    expect(validateRulePattern('Bash(git:*)')).toBeNull()
    expect(validateRulePattern('Read(**/.ssh/id_rsa)')).toBeNull()
    expect(validateRulePattern('Write(/etc/*)')).toBeNull()
  })

  it('accepts parentheses inside the path', () => {
    expect(validateRulePattern('Read(./dir/(name)/file)')).toBeNull()
  })

  it('flags an empty or whitespace-only pattern', () => {
    expect(validateRulePattern('')).not.toBeNull()
    expect(validateRulePattern('   ')).not.toBeNull()
  })

  it('flags an unclosed parenthesis', () => {
    expect(validateRulePattern('Read(foo')).not.toBeNull()
  })

  it('flags text after the closing parenthesis', () => {
    expect(validateRulePattern('Bash(ls) x')).not.toBeNull()
    expect(validateRulePattern('Read(/a/b) ')).not.toBeNull()
  })

  it('flags an empty parameter', () => {
    expect(validateRulePattern('Bash()')).not.toBeNull()
  })

  it('flags a non-word plain name', () => {
    expect(validateRulePattern('Bash x')).not.toBeNull()
  })

  // ── 裸名的**工具名存在性**：匹配走 `pattern === tool.name`，大小写敏感 ──
  //
  // 参数化分支早就查工具名（PARAMETERISED_TOOLS，注释也写着「校验的是结构 + 工具名」），
  // 裸名分支却只查 `^\w+$` —— 于是 `bash`（小写）与 `bahs`（拼错）结构合法、装得上、
  // 永远不命中，与「配了保护」在用户眼里同形。现场那两条正是这么躺在
  // `~/.mipham/settings.json` 里的：写了 allow、一条都没生效、一条错都不报。
  const KNOWN = new Set(['Bash', 'Read', 'Write', 'Edit', 'Grep', 'Glob', 'Git'])

  it('flags a plain name that is the wrong case, and names the right one', () => {
    // 大小写错的名字有唯一的正确写法，所以理由里必须带出来 —— 只说「未知工具」等于
    // 让用户自己去猜大小写，而拒绝消息的价值就在于照抄能work。
    expect(validateRulePattern('bash', KNOWN)).toContain('Bash')
    expect(validateRulePattern('git', KNOWN)).toContain('Git')
  })

  it('flags a plain name that matches no tool at all', () => {
    const reason = validateRulePattern('bahs', KNOWN)
    expect(reason).not.toBeNull()
    expect(reason).toContain('bahs')
    // 没有候选可选时不编一个「did you mean」——`bahs` 与 `Bash` 的编辑距离是 2，
    // 猜错会把用户引到另一个工具上，比不给建议坏。
    expect(reason).not.toContain('Bash')
  })

  it('accepts a correctly-cased tool name when the tool set is known', () => {
    expect(validateRulePattern('Bash', KNOWN)).toBeNull()
    expect(validateRulePattern('Git', KNOWN)).toBeNull()
  })

  it('accepts an mcp__ name — those tools register after the rules are read', () => {
    // MCP 服务器是后台异步连的（`connectMcpServers`），规则加载那一刻它们的工具还不在
    // 注册表里。按当时的注册表判存在性，会把每一条 mcp 规则都误报成「未知工具」。
    expect(validateRulePattern('mcp__obsidian__create_note', KNOWN)).toBeNull()
  })

  it('does not rule on existence when no tool set was handed in', () => {
    // 没拿到注册表的调用点维持旧有的「只判结构」结论，而不是凭空给一个存在性判决。
    expect(validateRulePattern('bash')).toBeNull()
  })
})

describe('compileRule', () => {
  it('compiles pattern to regex', () => {
    const rule = compileRule('Bash(git:*)', 'allow')
    expect(rule.level).toBe('allow')
    expect(rule.compiled.test('Bash(git status)')).toBe(true)
    expect(rule.invalid).toBeUndefined()
  })

  it('marks a malformed pattern invalid', () => {
    const rule = compileRule('Bash(ls) x', 'deny')
    expect(rule.invalid).toBeDefined()
  })
})

describe('基命令前的 shell 噪声 —— Bash 通配匹配', () => {
  const denyRm = (cmd: string) => matchBashRule('Bash(rm *)', 'Bash', { command: cmd })

  it.each([
    ['裸命令', 'rm -rf x'],
    ['圆括号分组', '( rm -rf x )'],
    ['花括号分组', '{ rm -rf x; }'],
    ['复合命令里的分组', 'echo hi && ( rm -rf x )'],
    ['前导赋值', 'FOO=bar rm -rf x'],
    ['IFS 赋值', 'IFS=x rm -rf x'],
    ['LD_PRELOAD 赋值', 'LD_PRELOAD=x rm -rf x'],
    ['前导赋值：双引号值含空白', 'X="a b" rm -rf x'],
    ['前导赋值：单引号值含空白', "X='a b' rm -rf x"],
    ['前导赋值：转义空格', 'X=a\\ b rm -rf x'],
    ['前导赋值：命令替换含空白', 'X=$(echo a b) rm -rf x'],
    ['取反', '! rm -rf x'],
    ['time 关键字', 'time -p rm -rf x'],
    ['for 循环体', 'for f in *; do rm -rf x; done'],
  ])('%s：%s 命中 Bash(rm *)', (_label, cmd) => {
    expect(denyRm(cmd)).toBe(true)
  })
})

describe('基命令前的 shell 噪声 —— Read 桥接', () => {
  const denyRead = (cmd: string) => matchBashRule('Read(secret)', 'Bash', { command: cmd })

  it.each([
    ['裸命令', 'cat secret'],
    ['前导赋值', 'FOO=bar cat secret'],
    ['IFS 赋值', 'IFS=x cat secret'],
    ['LD_PRELOAD 赋值', 'LD_PRELOAD=x cat secret'],
    ['前导赋值：双引号值含空白', 'X="a b" cat secret'],
    ['前导赋值：单引号值含空白', "X='a b' cat secret"],
    ['前导赋值：转义空格', 'X=a\\ b cat secret'],
    ['前导赋值：命令替换含空白', 'X=$(echo a b) cat secret'],
    ['取反', '! cat secret'],
    ['time 关键字', 'time -p cat secret'],
  ])('%s：%s 命中 Read(secret)', (_label, cmd) => {
    expect(denyRead(cmd)).toBe(true)
  })
})

describe('timeout 的位置参数只吃 duration', () => {
  it('带 duration：仍能认出真正的命令', () => {
    expect(matchBashRule('Read(secret)', 'Bash', { command: 'timeout 5 cat secret' })).toBe(true)
  })

  it('不带 duration、只有裸 flag：不能把命令当 duration 吃掉', () => {
    expect(
      matchBashRule('Read(secret)', 'Bash', { command: 'timeout --preserve-status cat secret' }),
    ).toBe(true)
  })

  it('duration 带单位后缀', () => {
    expect(matchBashRule('Read(secret)', 'Bash', { command: 'timeout 30s cat secret' })).toBe(true)
  })

  it('防回归：time -p 不把 -p 当取值选项（-p 是 sudo 的取值选项）', () => {
    expect(matchBashRule('Read(secret)', 'Bash', { command: 'time -p cat secret' })).toBe(true)
  })
})

describe('进程替换里的命令同样被解析', () => {
  it.each([
    ['读侧 <(...)', 'cat <(cat secret)'],
    ['写侧 >(...)', 'tee >(cat secret)'],
    ['嵌在复合命令里', 'echo hi && cat <(cat secret)'],
  ])('%s：%s 命中 Read(secret)', (_label, cmd) => {
    expect(matchBashRule('Read(secret)', 'Bash', { command: cmd })).toBe(true)
  })
})

describe('路径形规则：~ 与已知变量的展开', () => {
  const home = homedir()
  const target = join(home, '.ssh', 'id_rsa')

  it('~ 展开为 home，命中绝对路径形规则', () => {
    expect(matchBashRule(`Read(${target})`, 'Bash', { command: 'cat ~/.ssh/id_rsa' })).toBe(true)
  })

  it('$HOME 展开', () => {
    expect(matchBashRule(`Read(${target})`, 'Bash', { command: 'cat $HOME/.ssh/id_rsa' })).toBe(
      true,
    )
  })

  it('${HOME} 花括号形态', () => {
    expect(matchBashRule(`Read(${target})`, 'Bash', { command: 'cat ${HOME}/.ssh/id_rsa' })).toBe(
      true,
    )
  })

  it('路径通配规则对展开后的绝对路径依然有效', () => {
    expect(matchBashRule('Read(**/.ssh/*)', 'Bash', { command: 'cat ~/.ssh/id_rsa' })).toBe(true)
  })

  it('未知变量原样保留，不被展开成空串', () => {
    expect(extractBashFileAccess('cat $UNSET_VAR/secret').read).toContain('$UNSET_VAR/secret')
  })

  it('~ 只在开头展开，不在词中出现的位置展开', () => {
    expect(expandKnownPathVars('a/~/b')).toBe('a/~/b')
  })
})

describe('validateRulePattern 拒绝永不匹配的参数化规则', () => {
  it.each(['WebFetch(*)', 'Task(*)', 'MultiEdit(/x)', 'BashTool(*)'])(
    '%s：该工具的参数化规则永远匹配不上，必须报错',
    (pattern) => {
      const reason = validateRulePattern(pattern)
      expect(reason).not.toBeNull()
      expect(reason).toMatch(/not supported/i)
    },
  )

  it('mcp__ 工具的参数化规则须写成 mcp__server__tool(param:value*)', () => {
    expect(validateRulePattern('mcp__srv__tool(*)')).toMatch(/mcp__server__tool\(param:value\*\)/i)
  })

  it.each([
    'Bash(rm *)',
    'Read(**)',
    'Write(/etc/*)',
    'Edit(*.ts)',
    'Grep(**/vendor)',
    'Glob(**/.ssh)',
  ])('支持的工具名仍然合法：%s', (pattern) => {
    expect(validateRulePattern(pattern)).toBeNull()
  })

  it('裸工具名不受影响', () => {
    expect(validateRulePattern('Bash')).toBeNull()
    expect(validateRulePattern('WebFetch')).toBeNull()
  })
})

// ============================================================
// 两条匹配路径的一致性守卫（防「只接一条」）
// ============================================================

describe('两条匹配路径共用同一份归一化（防「只接一条」）', () => {
  // 同一段噪声，Bash 通配路径（flattenCommand）与 Read 桥接路径
  // （scanReaderWriterCommands）必须都看得见真命令。
  //
  // 为什么单列这个 describe：两条路径各解析各的，正是这一族绕过得以存在的结构
  // 原因。给两条路径接了同一份归一化之后，这个守卫把该约束固化下来 —— 后来者
  // 只改一条，这里必红。
  const NOISY = [
    '( cmd )',
    '{ cmd; }',
    '! cmd',
    'FOO=bar cmd',
    'IFS=x cmd',
    'X="a b" cmd',
    "X='a b' cmd",
    'X=a\\ b cmd',
    'X=$(echo a b) cmd',
    'time -p cmd',
  ]

  it.each(NOISY)('噪声形态 %s：Bash 通配路径看得见', (tpl) => {
    const command = tpl.replace('cmd', 'rm -rf x')
    expect(matchBashRule('Bash(rm *)', 'Bash', { command })).toBe(true)
  })

  it.each(NOISY)('噪声形态 %s：Read 桥接路径也看得见', (tpl) => {
    const command = tpl.replace('cmd', 'cat secret')
    expect(matchBashRule('Read(secret)', 'Bash', { command })).toBe(true)
    // 反面对照：噪声 token 自己不该被当成读目标。少了它，「两条路径都命中」
    // 也可能只是恰好都从噪声里捞到了同一个东西。
    expect(extractBashFileAccess(command).read).not.toContain('cmd')
  })

  it('归一化可反复施加（剥多了一律是过匹配，但重复施不该继续变化）', () => {
    for (const tpl of NOISY) {
      const once = stripLeadingShellNoise(tpl.replace('cmd', 'rm -rf x'))
      expect(stripLeadingShellNoise(once)).toBe(once)
    }
  })
})

// ============================================================
// 前导赋值的边界：谁算噪声、谁不算
// ============================================================

// `export`/`declare`/`readonly`/`typeset` 看着是 `FOO=bar` 的兄弟 —— 同样出现在命令
// 前、同样带赋值 —— 语义却相反：一条裸赋值把这段环境交给**后面的命令**，而这四个是
// bash 内建**命令本身**，其后的词全是它的参数。`export FOO=1 rm -rf x` 执行的是
// `export`，`rm` 一次都不跑。
//
// 实测（本机 bash，以 victim 文件是否还在为判据）：`X=1 rm -f victim` 把 victim 删了；
// `export`/`declare`/`readonly`/`typeset` 四种写法 victim 全在，只留下 "not a valid
// identifier" 的报错。所以把这四个词补进 LEADING_SHELL_KEYWORDS 不是补漏、是造错：
// 剥掉之后匹配器会声称一条**根本没跑**的命令在跑。
//
// 真正跑得起来的形态已经被别的机制覆盖 —— 把命令塞进它们的参数里求值只能靠命令替换，
// 而 `export FOO=$(rm -rf x)` 经 extractSubstitutions 照样露出 `rm`（下面钉住）。
describe('前导赋值的边界：裸赋值是噪声，`export`/`declare`/`readonly`/`typeset` 不是', () => {
  const BUILTIN_PREFIXES = ['export', 'declare', 'readonly', 'typeset']

  it.each(BUILTIN_PREFIXES)('%s 前缀不剥：`rm` 只是它的参数，一次都不跑', (kw) => {
    const command = `${kw} FOO=1 rm -rf x`
    expect(stripLeadingShellNoise(command)).toBe(command)
    expect(matchBashRule('Bash(rm *)', 'Bash', { command })).toBe(false)
  })

  // Read 桥接那条路径共用同一份归一化，边界也共用：`export … cat secret` 的 base 是
  // `export`，不是读命令，secret 不该被报成读目标。
  it.each(BUILTIN_PREFIXES)('%s 前缀不剥：其后的 `cat` 也不被报成读操作', (kw) => {
    const command = `${kw} FOO=1 cat secret`
    expect(extractBashFileAccess(command).read).not.toContain('secret')
    expect(matchBashRule('Read(secret)', 'Bash', { command })).toBe(false)
  })

  // 正对照：同一个位置换成裸赋值，`rm` 就真的跑了。少了它，上面那两条「不命中」
  // 也可能只是因为匹配器整体坏掉了 —— 那就成了假绿。
  it('裸赋值前缀照剥：`FOO=1 rm -rf x` 必须命中', () => {
    expect(stripLeadingShellNoise('FOO=1 rm -rf x')).toBe('rm -rf x')
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: 'FOO=1 rm -rf x' })).toBe(true)
    expect(extractBashFileAccess('FOO=1 cat secret').read).toContain('secret')
  })

  // 边界不制造新洞：真命令换个位置出现（子 shell 里、内建之后另起一段）照样命中。
  it.each(BUILTIN_PREFIXES)('%s 前缀之后的独立命令段照样命中', (kw) => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: `( ${kw} FOO=1; rm -rf x )` })).toBe(true)
  })

  it.each(BUILTIN_PREFIXES)('%s 的参数里的命令替换照旧露出 `rm`', (kw) => {
    expect(matchBashRule('Bash(rm *)', 'Bash', { command: `${kw} FOO=$(rm -rf x)` })).toBe(true)
  })
})

// 规则判定的是操作**落在哪里**，不只是模型把它拼成什么样。`notes.txt` 是指向
// `.env` 的符号链接时，「读 notes.txt」就是「读 .env」—— 而规则只看得到拼法。
//
// 这里只钉 deny/ask 方向（`segmentMode === 'any'`，也是默认值）：它漏一次就是
// 一个洞，而补上落点只会**多**命中、不会少 ⇒ 严格 fail-closed。
// allow 方向仍按字面拼法判，那是**已知缺口**不是疏漏 —— 要收紧它必须**同时**
// 规范化 pattern，理由见 `matchPathRule` 的注释。
describe('路径型规则按「落点」判定（deny/ask 方向）', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-rule-link-')))
  const secret = join(dir, '.env')
  const link = join(dir, 'notes.txt')
  const plain = join(dir, 'plain.txt')
  writeFileSync(secret, 'SECRET=1')
  writeFileSync(plain, 'nothing here')
  symlinkSync(secret, link)

  it('正对照：字面命中时照旧命中，无关路径照旧不命中', () => {
    // 少了这两条，下面「经链接也命中」只能证明这个函数对什么都返回真。
    expect(matchBashRule('Read(**/.env)', 'Read', { file_path: secret })).toBe(true)
    expect(matchBashRule('Read(**/.env)', 'Read', { file_path: join(dir, 'other.txt') })).toBe(
      false,
    )
  })

  it('Read：读一个指向 .env 的链接算命中（从前漏）', () => {
    expect(matchBashRule('Read(**/.env)', 'Read', { file_path: link })).toBe(true)
  })

  it('Bash：cat 一个指向 .env 的链接同样算命中（同一条规则、另一条分支）', () => {
    expect(matchBashRule('Read(**/.env)', 'Bash', { command: `cat ${link}` })).toBe(true)
  })

  it('Grep：根是链接、落点是 .env 也算命中', () => {
    expect(matchBashRule('Grep(**/.env)', 'Grep', { path: link })).toBe(true)
  })

  it('反面对照：落点**能**解析但与模式无关 ⇒ 仍不命中（不是恒真）', () => {
    expect(matchBashRule('Read(**/.env)', 'Read', { file_path: plain })).toBe(false)
  })

  it('反面对照：落点不存在（无 realpath）⇒ 只剩字面判据，仍不命中', () => {
    expect(matchBashRule('Read(**/.env)', 'Read', { file_path: join(dir, 'nope.txt') })).toBe(false)
  })
})

// allow 方向的同一个洞（`segmentMode === 'all'` —— permission.ts 用
// `rule.level === 'allow' ? 'all' : 'any'` 决定）。两个方向的账不一样：
// deny 方向补上落点只会**多**命中，allow 方向补上落点是**收紧** —— 多一个
// 「不匹配」就可能把「静默放行」换成「静默拒绝」。所以下面成对地钉：
// 经链接落到授权**外**的不再放行，而授权内 / 无链接 / macOS `/tmp`→`/private/tmp`
// / 尚不存在的叶子 —— **照旧放行**。
describe('路径型 allow 规则同样按「落点」判定', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-rule-allow-')))
  const secret = join(dir, '.env')
  const link = join(dir, 'notes.txt') // → .env
  const plain = join(dir, 'plain.txt')
  writeFileSync(secret, 'SECRET=1')
  writeFileSync(plain, 'nothing here')
  symlinkSync(secret, link)

  it('正对照：授权内、无链接 ⇒ 照旧放行', () => {
    // 少了这条，下面「经链接不放行」也可能只是这个方向恒假。
    expect(matchBashRule('Read(**/*.txt)', 'Read', { file_path: plain }, 'all')).toBe(true)
  })

  it('洞已堵：grant 了所有 .txt，不再顺带放行一个落到 .env 的 .txt 链接', () => {
    // 改前这里是 true。
    expect(matchBashRule('Read(**/*.txt)', 'Read', { file_path: link }, 'all')).toBe(false)
  })

  it('反面对照：被否决的是「落点在授权外」，不是「凡是链接就否决」', () => {
    // 同一条链接、同一个落点，只把授权换成**覆盖落点**的那条 ⇒ 仍放行。
    expect(matchBashRule(`Read(${dir}/*)`, 'Read', { file_path: link }, 'all')).toBe(true)
  })

  it('授权明确指向那个链接时，链接本身不被当成绕过 ⇒ 照旧放行', () => {
    // pattern 命名的 `linkdir` 就是链接，落在它下面正是用户授权的东西。
    const real2 = join(dir, 'real2')
    mkdirSync(real2)
    writeFileSync(join(real2, 'a.txt'), 'x')
    symlinkSync(real2, join(dir, 'linkdir'))
    expect(
      matchBashRule(
        `Read(${dir}/linkdir/**)`,
        'Read',
        { file_path: join(dir, 'linkdir/a.txt') },
        'all',
      ),
    ).toBe(true)
  })

  it('deny 方向的新增保护：叶子尚不存在、祖先却是链接 ⇒ 仍算命中', () => {
    // 从前 `realpathSync(整个路径)` 会抛（叶子没建），洞里漏过去；按**最长存在前缀**
    // 解析后才看得见落点。
    expect(
      matchBashRule(`Read(${dir}/real2/secret.txt)`, 'Read', {
        file_path: join(dir, 'linkdir/secret.txt'),
      }),
    ).toBe(true)
  })
})

// macOS 上 `/tmp`、`/etc`、`/var` 都是链接。只把**路径**规范化、不把 **pattern**
// 规范化，会让 `/tmp/**` 匹配不上自己的文件 —— 那是把「静默放行」换成「静默拒绝」。
// 这一组同时覆盖「叶子还没建」（pattern 与路径都只有前缀存在）。
describe('allow 方向：pattern 与路径按同一套规则规范化（macOS /tmp）', () => {
  const tmp = mkdtempSync('/tmp/mipham-rule-tmp-')
  const base = basename(tmp)

  it('授权内、无链接 ⇒ 照旧放行', () => {
    const f = join(tmp, 'x.txt')
    writeFileSync(f, 'x')
    expect(matchBashRule(`Write(/tmp/${base}/**)`, 'Write', { file_path: f }, 'all')).toBe(true)
  })

  it('叶子尚不存在（读取时还没有它）⇒ 照旧放行', () => {
    expect(
      matchBashRule(
        `Write(/tmp/${base}/new.txt)`,
        'Write',
        {
          file_path: `/tmp/${base}/new.txt`,
        },
        'all',
      ),
    ).toBe(true)
  })

  it('洞在这里同样堵上：/tmp 的授权不覆盖一个落到别处的链接', () => {
    const secret = join(tmp, '.env')
    const link = join(tmp, 'notes.txt')
    writeFileSync(secret, 'SECRET=1')
    symlinkSync(secret, link)
    expect(matchBashRule(`Read(/tmp/${base}/**)`, 'Read', { file_path: link }, 'all')).toBe(true)
    expect(matchBashRule(`Read(/tmp/${base}/*.txt)`, 'Read', { file_path: link }, 'all')).toBe(
      false,
    )
  })
})

describe('matchPathRule —— 相对路径规则按会话目录解析（325-064）', () => {
  const cwd = process.cwd()

  it('`Read(./.env)` 守住当前项目根下的 .env', () => {
    expect(matchBashRule('Read(./.env)', 'Read', { file_path: join(cwd, '.env') }, 'any')).toBe(
      true,
    )
  })

  it('`Read(./src/**)` 守住当前项目的子路径', () => {
    expect(
      matchBashRule('Read(./src/**)', 'Read', { file_path: join(cwd, 'src/a.ts') }, 'any'),
    ).toBe(true)
  })

  it('Bash 桥接：`cat .env` 也命中相对规则', () => {
    expect(matchBashRule('Read(./.env)', 'Bash', { command: 'cat .env' }, 'any')).toBe(true)
    expect(
      matchBashRule('Read(./secrets/api.key)', 'Bash', { command: 'cat ./secrets/api.key' }, 'any'),
    ).toBe(true)
  })

  it('正对照：无关文件不命中相对规则', () => {
    expect(
      matchBashRule('Read(./.env)', 'Read', { file_path: join(cwd, 'notes.txt') }, 'any'),
    ).toBe(false)
    expect(
      matchBashRule('Read(./secrets/**)', 'Read', { file_path: join(cwd, 'src/a.ts') }, 'any'),
    ).toBe(false)
  })

  it('basename 规则的既有语义不变：无分隔符仍按文件名到处命中', () => {
    expect(matchBashRule('Read(.env)', 'Read', { file_path: '/elsewhere/.env' }, 'any')).toBe(true)
  })
})

describe('matchBashRule —— allow 规则不能借内嵌命令跑别的程序（325-069/070）', () => {
  it('正对照：规则命名的程序照常放行', () => {
    expect(
      matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -name "*.ts" -print' }, 'all'),
    ).toBe(true)
    expect(matchBashRule('Bash(git:*)', 'Bash', { command: 'git log --oneline' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(awk:*)', 'Bash', { command: "awk '{print $1}' file" }, 'all')).toBe(
      true,
    )
  })

  it('find -exec 不得被 Bash(find:*) 放行', () => {
    expect(
      matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -name x -exec rm -rf {} +' }, 'all'),
    ).toBe(false)
    expect(
      matchBashRule(
        'Bash(find:*)',
        'Bash',
        { command: 'find . -name x -execdir rm -rf {} \\;' },
        'all',
      ),
    ).toBe(false)
  })

  it('git 的「跑一个程序」选项不得被 Bash(git:*) 放行', () => {
    expect(
      matchBashRule(
        'Bash(git:*)',
        'Bash',
        { command: 'git fetch --upload-pack="rm -rf /tmp/x" origin' },
        'all',
      ),
    ).toBe(false)
    expect(
      matchBashRule(
        'Bash(git:*)',
        'Bash',
        { command: 'git -c core.pager="rm -rf /tmp/x" log' },
        'all',
      ),
    ).toBe(false)
  })

  it('awk 的 system() 不得被 Bash(awk:*) 放行', () => {
    expect(
      matchBashRule(
        'Bash(awk:*)',
        'Bash',
        { command: 'awk "BEGIN{system(\\"rm -rf /tmp/x\\")}"' },
        'all',
      ),
    ).toBe(false)
  })
})

describe('variableWildcardWarning —— 变量值里的 * 是「每个值」而不是「那一个」', () => {
  it('Bash(PORT=* …) 的 allow 规则给出警告', () => {
    const w = variableWildcardWarning('Bash(PORT=* npm run dev)')
    expect(w).toBeTruthy()
    expect(w).toContain('PORT')
  })

  it('正对照：具体值 / 非 Bash / 普通通配都不警告', () => {
    expect(variableWildcardWarning('Bash(PORT=3000 npm run dev)')).toBeUndefined()
    expect(variableWildcardWarning('Read(**/.ssh/id_rsa)')).toBeUndefined()
    expect(variableWildcardWarning('Bash(ls*)')).toBeUndefined()
  })
})

describe('isUnboundedBashAllowRule —— 规则名的是「程序」，还是别的什么', () => {
  it('无界形态：裸通配 / 变量 / 路径 / 包运行器', () => {
    for (const rule of [
      'Bash(*)',
      'Bash(:*)',
      'Bash($HOME/bin/x)',
      'Bash(~/bin/x:*)',
      'Bash(/usr/bin/npm:*)',
      'Bash(./scripts/build.sh:*)',
      'Bash(../tools/x:*)',
      'Bash(.\\scripts\\build.ps1:*)',
      'Bash(C:\\tools\\x.exe:*)',
      'Bash(npx:*)',
      'Bash(bunx something)',
      'Bash(pnpm dlx *)',
      'Bash(pnpm exec *)',
      'Bash(yarn dlx *)',
      'Bash(npm exec *)',
      'Bash(uvx ruff)',
      'Bash(pipx run black)',
    ]) {
      expect(isUnboundedBashAllowRule(rule), rule).toBe(true)
    }
  })

  it('有界形态：点名了具体程序（含普通包脚本）', () => {
    for (const rule of [
      'Bash(git:*)',
      'Bash(npm test:*)',
      'Bash(npm run:*)',
      'Bash(pnpm test:*)',
      'Bash(ls*)',
      'Write(/etc/*)',
      'Read(./.env)',
    ]) {
      expect(isUnboundedBashAllowRule(rule), rule).toBe(false)
    }
  })
})

describe('CC 2.1.113-015 / -016 / 2.1.73-003: exec wrappers, find -delete, no regex backtracking', () => {
  it('deny rules see through watch / setsid / ionice', () => {
    for (const cmd of ['watch rm -rf x', 'setsid rm -rf x', 'ionice -c3 rm -rf x']) {
      expect(matchBashRule('Bash(rm:*)', 'Bash', { command: cmd }, 'any'), cmd).toBe(true)
    }
  })

  it('Bash(find:*) does not grant find -delete, but still grants a plain find', () => {
    expect(
      matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -name "*.log" -delete' }, 'all'),
    ).toBe(false)
    expect(matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -name "*.log"' }, 'all')).toBe(
      true,
    )
  })

  it('wildcard matching is not exponential on nested stars', () => {
    // The old regex (`.*` per star) backtracked exponentially: 200 'a's held a
    // permission prompt at 100 % CPU for minutes. If this regresses, the test
    // times out rather than failing an assertion.
    expect(wildcardMatch('git:*a*a*a*a*a*b', `git ${'a'.repeat(200)}`)).toBe(false)
    expect(wildcardMatch('git:*a*a*a*a*a*b', `git ${'a'.repeat(50)}b`)).toBe(true)
  })
})
