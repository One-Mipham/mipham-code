import { describe, it, expect } from 'vitest'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import {
  compileRule,
  expandKnownPathVars,
  extractBashFileAccess,
  flattenCommandGroups,
  isUnboundedBashAllowRule,
  joinLineContinuations,
  matchBashRule,
  matchMcpParameterRule,
  mcpServerPrefix,
  parseMcpParameterRule,
  splitSegmentsForMatching,
  splitShellSegments,
  stripGlobalOptions,
  stripLeadingShellNoise,
  validateRulePattern,
  variableWildcardWarning,
  wildcardMatch,
} from '../../src/core/permission-rules'

describe('splitShellSegments', () => {
  it('按 && || ; | & 换行 回车 切分并去空白', () => {
    expect(splitShellSegments('a && b || c ; d | e & f\ng\rh')).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
    ])
    expect(splitShellSegments('   ')).toEqual([])
  })
})

describe('stripLeadingShellNoise —— 赋值与 shell 语法', () => {
  it('双引号值里的空格不切断赋值', () => {
    expect(stripLeadingShellNoise('X="a b" rm -rf x')).toBe('rm -rf x')
  })

  it('单引号值里的空格不切断赋值', () => {
    expect(stripLeadingShellNoise("X='a b' rm -rf x")).toBe('rm -rf x')
  })

  it('双引号里的转义引号不提前结束引号', () => {
    expect(stripLeadingShellNoise('X="a\\"b c" rm x')).toBe('rm x')
  })

  it('反引号值（含空格与转义）整体被吃掉', () => {
    expect(stripLeadingShellNoise('X=`echo a b` rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('X=`echo \\` a b` rm x')).toBe('rm x')
  })

  it('$() 值支持嵌套括号', () => {
    expect(stripLeadingShellNoise('X=$(echo $(date)) rm x')).toBe('rm x')
  })

  it('${} 值整体被吃掉', () => {
    expect(stripLeadingShellNoise('X=${FOO:-a b} rm x')).toBe('rm x')
  })

  it('数组赋值 (a b) 里的空格不切断', () => {
    expect(stripLeadingShellNoise('arr=(a b) rm x')).toBe('rm x')
  })

  it('转义空格属于赋值的一部分', () => {
    expect(stripLeadingShellNoise('X=a\\ b rm x')).toBe('rm x')
  })

  it('前导分组符与否定符被反复剥掉', () => {
    expect(stripLeadingShellNoise('(! rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('{ rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('FOO=1 ! rm x')).toBe('rm x')
  })

  it('关键字及其裸 flag 被剥掉（time -p / do / then）', () => {
    expect(stripLeadingShellNoise('time -p rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('do rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('then rm x')).toBe('rm x')
  })

  it('关键字必须是独立词：timeout / doo / export 不剥', () => {
    expect(stripLeadingShellNoise('timeout 5 rm x')).toBe('timeout 5 rm x')
    expect(stripLeadingShellNoise('doo rm x')).toBe('doo rm x')
    expect(stripLeadingShellNoise('export FOO=1 rm -rf x')).toBe('export FOO=1 rm -rf x')
  })

  it('没有前导噪声时逐字返回原串', () => {
    expect(stripLeadingShellNoise('  rm x')).toBe('  rm x')
    expect(stripLeadingShellNoise('')).toBe('')
  })
})

describe('expandKnownPathVars', () => {
  it('只在开头展开 ~，并在任意位置展开 $HOME / ${HOME}', () => {
    const home = homedir()
    expect(expandKnownPathVars('~')).toBe(home)
    expect(expandKnownPathVars('~/a')).toBe(join(home, 'a'))
    expect(expandKnownPathVars('a/~/b')).toBe('a/~/b')
    expect(expandKnownPathVars('$HOME/x')).toBe(`${home}/x`)
    expect(expandKnownPathVars('${HOME}/x')).toBe(`${home}/x`)
    expect(expandKnownPathVars('/x/$FOO/y')).toBe('/x/$FOO/y')
  })
})

describe('extractBashFileAccess —— 重定向、读写命令与 cd', () => {
  it('重定向：< 读，> 与 >> 写；无空格也识别；fd 复制与 heredoc 跳过', () => {
    const out = extractBashFileAccess('cat <in >out >>app')
    expect(out.read).toContain('in')
    expect(out.write).toEqual(['out', 'app'])
    expect(extractBashFileAccess('echo hi>out').write).toEqual(['out'])
    const heredoc = extractBashFileAccess('echo hi <<EOF\nbody\nEOF')
    expect(heredoc).toEqual({ read: [], write: [] })
    expect(extractBashFileAccess('cat <<EOF\nhi\nEOF').write).toEqual([])
    expect(extractBashFileAccess('echo hi 2>&1').write).toEqual([])
    const procSub = extractBashFileAccess('cat <(cat secret)')
    expect(procSub.read).toContain('secret')
    expect(procSub.write).not.toContain('(cat')
    expect(extractBashFileAccess('echo x >(cat secret)').write).not.toContain('(cat')
  })

  it('引号与 sed -i / perl -i 同时记读写', () => {
    expect(extractBashFileAccess('cat "file"').read).toEqual(['file'])
    expect(extractBashFileAccess('sed -i file')).toEqual({ read: ['file'], write: ['file'] })
    expect(extractBashFileAccess('perl --in-place file')).toEqual({
      read: ['file'],
      write: ['file'],
    })
  })

  it('选项值里的路径也计入（--include= / --file=），纯短 flag 跳过', () => {
    expect(extractBashFileAccess('grep --include=*secret* x dir').read).toContain('*secret*')
    expect(extractBashFileAccess('cat --file=.env').read).toContain('.env')
    expect(extractBashFileAccess('cat -n file').read).toEqual(['file'])
    expect(extractBashFileAccess('cat --empty=-x').read).toEqual([])
    expect(extractBashFileAccess('sed -i --suffix=-x file').write).toEqual(['file'])
    expect(extractBashFileAccess('sed -i --suffix=backup file').write).toEqual(['backup', 'file'])
  })

  it('cp：源只读，目标是写；目标为目录时补出 dest/basename', () => {
    expect(extractBashFileAccess('cp a b')).toEqual({ read: ['a'], write: ['b'] })
    expect(extractBashFileAccess('cp a b dir/')).toEqual({
      read: ['a', 'b'],
      write: ['dir/', 'dir/a', 'dir/b'],
    })
    expect(extractBashFileAccess('cp a b a').read).toEqual(['a', 'b'])
  })

  it('cp -t 目标目录：所有 positional 是源', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rules-cp-'))
    try {
      const out = extractBashFileAccess(`cp -t ${dir} a b`)
      expect(out.read).toEqual(['a', 'b'])
      expect(out.write).toContain(dir)
      expect(out.write).toContain(join(dir, 'a'))
      expect(out.write).toContain(join(dir, 'b'))
      expect(extractBashFileAccess(`cp --target-directory ${dir} a`).read).toEqual(['a'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('mv 同时写源与目标；tee 写参数', () => {
    expect(extractBashFileAccess('mv a b')).toEqual({ read: [], write: ['a', 'b'] })
    expect(extractBashFileAccess('tee out').write).toEqual(['out'])
    expect(extractBashFileAccess('tee -a --file=out').write).toEqual(['out'])
  })

  it('cd 影响后续相对路径，且 cd - 清空 cwd 认知', () => {
    expect(extractBashFileAccess('cd /etc && cat passwd').read).toEqual(['/etc/passwd'])
    expect(extractBashFileAccess('cd /etc && echo x > passwd').write).toEqual(['/etc/passwd'])
    expect(extractBashFileAccess('cd - && cat passwd').read).toEqual(['passwd'])
    expect(extractBashFileAccess('cd && cat passwd').read).toEqual([join(homedir(), 'passwd')])
    expect(extractBashFileAccess('cd a && cd b && cat f').read).toEqual(['a/b/f'])
    expect(extractBashFileAccess('cd /x && cd sub && cat f').read).toEqual(['/x/sub/f'])
  })

  it('命令替换、反引号、进程替换与 bash -c 都被递归扫描', () => {
    expect(extractBashFileAccess('echo $(cat secret)').read).toEqual(['secret'])
    expect(extractBashFileAccess('echo `cat secret`').read).toEqual(['secret'])
    expect(extractBashFileAccess("bash -c 'cat secret'").read).toEqual(['secret'])
    expect(extractBashFileAccess('bash -lc "cat secret"').read).toEqual(['secret'])
    expect(extractBashFileAccess('bash script.sh -c "cat secret"').read).toEqual([])
    expect(extractBashFileAccess('bash -o pipefail -c "cat secret"').read).toEqual(['secret'])
    expect(extractBashFileAccess('bash --rcfile x -c "cat secret"').read).toEqual(['secret'])
    expect(extractBashFileAccess('eval "cat secret"').read).toEqual(['secret'])
  })

  it('包装命令 env/sudo/timeout 被剥掉，env 赋值支持带空格引号', () => {
    expect(extractBashFileAccess('sudo cat secret').read).toEqual(['secret'])
    expect(extractBashFileAccess('env X="a b" cat secret').read).toEqual(['secret'])
    expect(extractBashFileAccess('env X=1 Y=2 cat secret').read).toEqual(['secret'])
    expect(extractBashFileAccess('timeout 5 cat secret').read).toEqual(['secret'])
    expect(extractBashFileAccess('timeout --preserve-status cat secret').read).toEqual(['secret'])
  })
})

describe('joinLineContinuations', () => {
  it('反斜杠换行与 CRLF 续行被拼接', () => {
    expect(joinLineContinuations('npm install \\\nleft-pad')).toBe('npm install left-pad')
    expect(joinLineContinuations('a \\\r\nb')).toBe('a b')
  })

  it('单引号内反斜杠是字面量，双引号内仍续行', () => {
    expect(joinLineContinuations("echo 'a\\\nb'")).toBe("echo 'a\\\nb'")
    expect(joinLineContinuations('echo "a\\\nb"')).toBe('echo "ab"')
  })

  it('其它转义字符成对保留，且不切换引号状态', () => {
    expect(joinLineContinuations('a\\b')).toBe('a\\b')
    expect(joinLineContinuations('echo "a\\"b" c')).toBe('echo "a\\"b" c')
    expect(joinLineContinuations('abc\\')).toBe('abc\\')
  })

  it('引号成对切换（单引号内的双引号不切换）', () => {
    expect(joinLineContinuations("'a\"b' c\\\nd")).toBe("'a\"b' cd")
  })
})

describe('splitSegmentsForMatching —— heredoc', () => {
  it('普通 heredoc 正文与声明行合成一段', () => {
    expect(splitSegmentsForMatching('cat <<EOF\nhello\nEOF')).toEqual(['cat <<EOF\nhello\nEOF'])
  })

  it('<<- 去除行首制表符后匹配定界符', () => {
    expect(splitSegmentsForMatching('cat <<-EOF\n\thello\n\tEOF')).toEqual([
      'cat <<-EOF\n\thello\n\tEOF',
    ])
  })

  it('带引号的定界符与带空格的 << 箭头', () => {
    expect(splitSegmentsForMatching("cat << 'END'\nhi\nEND")).toEqual(["cat << 'END'\nhi\nEND"])
    expect(splitSegmentsForMatching('cat <<"END"\nhi\nEND')).toEqual(['cat <<"END"\nhi\nEND'])
    expect(splitSegmentsForMatching('cat <<   END\nhi\nEND')).toEqual(['cat <<   END\nhi\nEND'])
  })

  it('同一行的 && 后半段保持独立段', () => {
    const out = splitSegmentsForMatching('cat <<EOF && rm -rf /\nhello\nEOF')
    expect(out).toContain('rm -rf /')
    expect(out).toContain('cat <<EOF\nhello\nEOF')
    expect(out).toHaveLength(2)
  })

  it('未终止的 heredoc 仍保留已读内容', () => {
    expect(splitSegmentsForMatching('cat <<EOF\nhello')).toEqual(['cat <<EOF\nhello'])
  })

  it('here-string <<< 不算 heredoc；引号里的 << 不算 heredoc', () => {
    expect(splitSegmentsForMatching('cat <<< "hi"')).toEqual(['cat <<< "hi"'])
    expect(splitSegmentsForMatching('echo "a << b" && rm x')).toEqual(['echo "a << b"', 'rm x'])
  })

  it('喂给 shell 解释器的 heredoc 保留逐行切分', () => {
    expect(splitSegmentsForMatching('bash <<EOF\nrm -rf /\nEOF')).toEqual([
      'bash <<EOF',
      'rm -rf /',
      'EOF',
    ])
    expect(splitSegmentsForMatching('/bin/sh <<EOF\nrm x\nEOF')).toEqual([
      '/bin/sh <<EOF',
      'rm x',
      'EOF',
    ])
  })

  it('一行声明多个 heredoc 时逐个定界符结束', () => {
    const out = splitSegmentsForMatching('cat <<A <<B\nx\nA\ny\nB')
    expect(out).toEqual(['cat <<A <<B\nx\nA\ny\nB'])
  })
})

describe('stripGlobalOptions', () => {
  it('非 git 或无全局选项返回 null', () => {
    expect(stripGlobalOptions('ls -la')).toBeNull()
    expect(stripGlobalOptions('git status')).toBeNull()
    expect(stripGlobalOptions('git -C /tmp')).toBeNull()
  })

  it('剥掉独立 flag、带参选项、= 形式并保留子命令', () => {
    expect(stripGlobalOptions('git -C /tmp status')).toBe('git status')
    expect(stripGlobalOptions('git --git-dir=/tmp log')).toBe('git log')
    expect(stripGlobalOptions('git -p --no-pager status')).toBe('git status')
    expect(stripGlobalOptions('git -c core.pager=cat diff')).toBe('git diff')
    expect(stripGlobalOptions('git --namespace ns show')).toBe('git show')
    expect(stripGlobalOptions('git --exec-path=/x log')).toBe('git log')
  })
})

describe('wildcardMatch 与 MCP 参数规则', () => {
  it('* 跨换行、? 单字符、: 匹配冒号或空白、尾部 :* 可省略', () => {
    expect(wildcardMatch('a*b', 'a\nb')).toBe(true)
    expect(wildcardMatch('a?c', 'abc')).toBe(true)
    expect(wildcardMatch('a?c', 'ac')).toBe(false)
    expect(wildcardMatch('a?c', 'a\nc')).toBe(true)
    expect(wildcardMatch('git:*', 'git status')).toBe(true)
    expect(wildcardMatch('git:*', 'git:status')).toBe(true)
    expect(wildcardMatch('git:*', 'git')).toBe(true)
    expect(wildcardMatch('git:*', 'gitx')).toBe(false)
    expect(wildcardMatch('ab*', 'ab')).toBe(true)
    expect(wildcardMatch('ab:', 'ab')).toBe(true)
    expect(wildcardMatch('ab:*', 'ab')).toBe(true)
    expect(wildcardMatch('*b', 'aab')).toBe(true)
    expect(wildcardMatch('a*b*c', 'aXbYc')).toBe(true)
    expect(wildcardMatch('*x', 'abc')).toBe(false)
    expect(wildcardMatch('ab', 'abc')).toBe(false)
  })

  it('parseMcpParameterRule 解析合法形态并规范大小写', () => {
    expect(parseMcpParameterRule('  mcp__MySrv__MyTool(repo:acme*)  ')).toEqual({
      toolName: 'mcp__mysrv__mytool',
      param: 'repo',
      pattern: 'acme*',
    })
    expect(parseMcpParameterRule('mcp__s__t(p:*)')?.pattern).toBe('*')
  })

  it('parseMcpParameterRule 拒绝所有畸形形态', () => {
    for (const bad of [
      'mcp__s__t',
      'mcp__s__t()',
      '(mcp__s__t(p:v))',
      'mcp__s__t(p:v',
      'mcp__',
      'mcp____t(p:v)',
      'mcp__s__t(p)',
      'mcp__s__t(:v)',
      'mcp__s__t(1p:v)',
      'mcp__s__t(p:)',
      'notmcp__s__t(p:v)',
      'mcp__bad!__t(p:v)',
      'mcp__s__bad!(p:v)',
    ]) {
      expect(parseMcpParameterRule(bad)).toBeNull()
    }
  })

  it('matchMcpParameterRule 处理字符串/数字/布尔/对象与缺失值', () => {
    const p = 'mcp__srv__tool(mode:sa*)'
    expect(matchMcpParameterRule(p, 'mcp__srv__tool', { mode: 'safe' })).toBe(true)
    expect(matchMcpParameterRule(p, 'MCP__SRV__TOOL', { mode: 'safe' })).toBe(true)
    expect(matchMcpParameterRule(p, 'mcp__other__tool', { mode: 'safe' })).toBe(false)
    expect(matchMcpParameterRule(p, 'mcp__srv__tool', {})).toBe(false)
    expect(matchMcpParameterRule(p, 'mcp__srv__tool', { mode: null })).toBe(false)
    expect(matchMcpParameterRule('mcp__s__t(n:1*)', 'mcp__s__t', { n: 123 })).toBe(true)
    expect(matchMcpParameterRule('mcp__s__t(b:tr*)', 'mcp__s__t', { b: true })).toBe(true)
    expect(matchMcpParameterRule('mcp__s__t(o:{"a":1})', 'mcp__s__t', { o: { a: 1 } })).toBe(true)
    expect(matchMcpParameterRule('bad', 'mcp__s__t', { x: 'y' })).toBe(false)
  })
})

describe('validateRulePattern / mcpServerPrefix / variableWildcardWarning', () => {
  it('validateRulePattern 的各类拒绝原因', () => {
    expect(validateRulePattern('')).toBe('rule pattern is empty')
    expect(validateRulePattern('   ')).toBe('rule pattern is empty')
    expect(validateRulePattern('Read(foo')).toBe('unclosed parenthesis')
    expect(validateRulePattern('Bash()')).toBe('empty parameter')
    expect(validateRulePattern('Bash(   )')).toBe('empty parameter')
    expect(validateRulePattern('Bash(ls) x')).toBe('unexpected text after the closing parenthesis')
    expect(validateRulePattern('Foo(x)')).toBe(
      'parameterised rules are not supported for tool "Foo" (it would never match)',
    )
    expect(validateRulePattern('mcp__srv__tool(bad)')).toBe(
      'MCP parameterised rules must have the form mcp__server__tool(param:value*)',
    )
    expect(validateRulePattern('not a tool')).toBe('not a single tool name')
  })

  it('validateRulePattern 接受合法形态与已知工具检查', () => {
    for (const good of [
      'Bash(ls:*)',
      'Read(**/.ssh/*)',
      'Write(/etc/*)',
      'Edit(x)',
      'Grep(a)',
      'Glob(b)',
    ]) {
      expect(validateRulePattern(good)).toBeNull()
    }
    expect(validateRulePattern('mcp__srv__tool(p:v)')).toBeNull()
    expect(validateRulePattern('mcp__srv')).toBeNull()
    expect(validateRulePattern('mcp__srv__*')).toBeNull()

    const known = new Set(['Bash', 'Read'])
    expect(validateRulePattern('Bash', known)).toBeNull()
    expect(validateRulePattern('bash', known)).toBe(
      'unknown tool "bash" — tool names are case-sensitive; did you mean "Bash"?',
    )
    expect(validateRulePattern('bahs', known)).toBe('unknown tool "bahs"')
    expect(validateRulePattern('mcp__anything', known)).toBeNull()
    expect(validateRulePattern('bash')).toBeNull()
  })

  it('mcpServerPrefix 识别整服务器规则并规范化', () => {
    expect(mcpServerPrefix('mcp__srv')).toBe('mcp__srv__')
    expect(mcpServerPrefix('mcp__MySrv__*')).toBe('mcp__mysrv__')
    expect(mcpServerPrefix('mcp__srv-1')).toBe('mcp__srv-1__')
    expect(mcpServerPrefix('mcp__srv__tool')).toBeNull()
    expect(mcpServerPrefix('mcp__')).toBeNull()
    expect(mcpServerPrefix('mcp__a__b')).toBeNull()
    expect(mcpServerPrefix('mcp__bad!')).toBeNull()
    expect(mcpServerPrefix('other')).toBeNull()
  })

  it('variableWildcardWarning 只在 Bash allow 且变量值含 * 时给出精确告警', () => {
    expect(variableWildcardWarning('Bash(PORT=* npm run dev)')).toBe(
      'allow rule "Bash(PORT=* npm run dev)" puts a * in the value of PORT: ' +
        'it matches every value, not one — write the concrete value if that is what you mean',
    )
    expect(variableWildcardWarning('Bash(env PORT=bar* run)')).toContain('PORT')
    expect(variableWildcardWarning('Bash(PORT=3000 npm run dev)')).toBeUndefined()
    expect(variableWildcardWarning('Bash(PORT= npm run dev)')).toBeUndefined()
    expect(variableWildcardWarning('Write(PORT=*)')).toBeUndefined()
    expect(variableWildcardWarning('Bash(PORT=*) trailing')).toBeUndefined()
  })
})

describe('isUnboundedBashAllowRule', () => {
  it('无法决定程序本身的形式返回 true', () => {
    for (const p of [
      'Bash(*)',
      'Bash( )',
      'Bash(C:\\tools\\x.exe:*)',
      'Bash($HOME/bin/x)',
      'Bash(~/.local/bin/x)',
      'Bash(./script)',
      'Bash(../x)',
      'Bash(/usr/bin/npm:*)',
      'Bash(\\x)',
    ]) {
      expect(isUnboundedBashAllowRule(p), p).toBe(true)
    }
  })

  it('包运行器：始终执行包或特定 exec 子命令为 true，普通子命令为 false', () => {
    for (const p of [
      'Bash(npx)',
      'Bash(bunx foo)',
      'Bash(uvx x)',
      'Bash(npm)',
      'Bash(npm dlx foo)',
      'Bash(yarn exec x)',
      'Bash(bun x y)',
      'Bash(Pnpm DLX x)',
      'Bash(pipx)',
      'Bash(pipx run pkg)',
    ]) {
      expect(isUnboundedBashAllowRule(p), p).toBe(true)
    }
    for (const p of [
      'Bash(npm test:*)',
      'Bash(npm run build)',
      'Bash(pipx install pkg)',
      'Bash(git status:*)',
      'Bash(npm:*)',
      'Bash(pipx:*)',
    ]) {
      expect(isUnboundedBashAllowRule(p), p).toBe(false)
    }
    expect(isUnboundedBashAllowRule('Write(*)')).toBe(false)
  })
})

describe('compileRule', () => {
  it('转义正则字符并展开通配符与冒号', () => {
    const plain = compileRule('a.b', 'deny')
    expect(plain.compiled.test('a.b')).toBe(true)
    expect(plain.compiled.test('axb')).toBe(false)
    const bash = compileRule('Bash(ls:*)', 'allow')
    expect(bash.compiled.test('Bash(ls -la)')).toBe(true)
    expect(bash.compiled.test('Bash(ls)')).toBe(false)
    const q = compileRule('Bash(ls?)', 'allow')
    expect(q.compiled.test('Bash(lsx)')).toBe(true)
  })

  it('整服务器与 MCP 参数规则编译为对应工具名，并保留 invalid 原因', () => {
    const srv = compileRule('mcp__MySrv__*', 'deny')
    expect(srv.compiled.test('mcp__mysrv__tool')).toBe(true)
    expect(srv.compiled.test('mcp__other__tool')).toBe(false)
    const param = compileRule('mcp__Srv__Tool(mode:sa*)', 'ask')
    expect(param.compiled.test('mcp__srv__tool')).toBe(true)
    expect(param.compiled.test('mcp__srv__other')).toBe(false)
    const bad = compileRule('Bash(ls) x', 'deny')
    expect(bad.invalid).toBe('unexpected text after the closing parenthesis')
  })
})

describe('matchBashRule —— 形状、桥接与 allow 保护', () => {
  it('参数化形状必须整体匹配（前导/尾随文本不调用参数分支）', () => {
    expect(matchBashRule('prefix Bash(ls)', 'Bash', { command: 'ls' })).toBe(false)
    expect(matchBashRule('Bash(ls) x', 'Bash', { command: 'ls' })).toBe(false)
    expect(matchBashRule('Bash', 'Bash', { command: 'ls' })).toBe(true)
    expect(matchBashRule('Bash', 'Read', { command: 'ls' })).toBe(false)
  })

  it('缺失字段时按空串处理，不会拿占位字面量去匹配', () => {
    expect(matchBashRule('Bash(Stryker was here!)', 'Bash', {})).toBe(false)
    expect(matchBashRule('Write(Stryker was here!)', 'Write', {})).toBe(false)
    expect(matchBashRule('Grep(Stryker was here!)', 'Grep', {})).toBe(false)
    expect(matchBashRule('Read(Stryker was here!)', 'Read', {})).toBe(false)
  })

  it('Read 规则桥接 Bash 读、Write/Edit 写，且 allow 方向不桥接', () => {
    expect(matchBashRule('Read(.env)', 'Bash', { command: 'cat .env' })).toBe(true)
    expect(matchBashRule('Write(.env)', 'Bash', { command: 'echo x > .env' })).toBe(true)
    expect(matchBashRule('Edit(.env)', 'Bash', { command: 'sed -i s/a/b/ .env' })).toBe(true)
    expect(matchBashRule('Read(secret)', 'Write', { file_path: 'secret' })).toBe(true)
    expect(matchBashRule('Read(secret)', 'Edit', { file_path: 'secret' })).toBe(true)
    expect(matchBashRule('Read(secret)', 'Write', { file_path: 'secret' }, 'all')).toBe(false)
    expect(matchBashRule('Read(secret)', 'Bash', { command: 'cat secret' }, 'all')).toBe(true)
    expect(matchBashRule('Read(secret)', 'Bash', { command: 'echo hi' })).toBe(false)
  })

  it('Bash 参数里的未解析 glob 在 deny/ask 方向 fail-closed', () => {
    expect(matchBashRule('Read(**/secret*)', 'Bash', { command: 'cat *secret*' })).toBe(true)
    expect(matchBashRule('Read(*)', 'Bash', { command: 'cat *.env' })).toBe(true)
  })

  it('Bash 参数化 allow 的首词边界防止 ls* 放行 lsof', () => {
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'lsof -i' }, 'all')).toBe(false)
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'ls -la' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'ls' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(ls*)', 'Bash', { command: 'lsof -i' }, 'any')).toBe(true)
  })

  it('Grep/Glob 对 path 应用路径匹配，普通工具名直接相等', () => {
    expect(matchBashRule('Grep(secrets/**)', 'Grep', { path: 'secrets/a/b' })).toBe(true)
    expect(matchBashRule('Glob(secrets/**)', 'Glob', { path: 'secrets/a' })).toBe(true)
    expect(matchBashRule('Grep(secrets/**)', 'Grep', { path: 'src' })).toBe(false)
    expect(matchBashRule('Bash', 'Bash', {})).toBe(true)
  })

  it('内嵌其它命令的选项在 allow 方向让规则失效（find/git/awk）', () => {
    for (const command of [
      'find . -exec rm {} \\;',
      'find . -execdir rm {} \\;',
      'find . -ok rm {} \\;',
      'find . -okdir rm {} \\;',
      'find . -delete',
      'git --upload-pack=/x status',
      'git --receive-pack=x status',
      'git --exec-path=/x status',
      'tar --to-command=x -x',
      'git --checkpoint-action=x status',
      'git -c core.pager=less log',
      'git -c core.ssHCommand=x status',
      'git -c core.editor=vim commit',
      'awk \'BEGIN {system("rm x")}\'',
    ]) {
      expect(matchBashRule('Bash(find:*)', 'Bash', { command }, 'all'), command).toBe(false)
    }
    expect(matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -name x' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(find:*)', 'Bash', { command: 'find . -delete' }, 'any')).toBe(true)
  })

  it('xargs 只允许字面命名 xargs 的 allow 规则，deny 方向仍匹配内层', () => {
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'xargs rm' }, 'all')).toBe(false)
    expect(matchBashRule('Bash(xargs:*)', 'Bash', { command: 'xargs rm' }, 'all')).toBe(true)
    expect(matchBashRule('Bash(rm:*)', 'Bash', { command: 'xargs rm' }, 'any')).toBe(true)
  })
})

describe('路径匹配（经由 matchBashRule）', () => {
  it('deny 方向对相对路径多试一个当前目录拼写', () => {
    const cwd = process.cwd()
    expect(matchBashRule('Read(./.env)', 'Read', { file_path: join(cwd, '.env') })).toBe(true)
    expect(matchBashRule('Read(./.env)', 'Bash', { command: 'cat .env' })).toBe(true)
    expect(matchBashRule('Read(.env)', 'Bash', { command: 'cat ./sub/x' })).toBe(false)
  })

  it('allow 方向不跟随符号链接到授权外目标', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rules-symlink-'))
    try {
      writeFileSync(join(dir, '.env'), 'SECRET=1')
      const loop = join(dir, 'loop')
      mkdirSync(loop)
      symlinkSync(join(dir, '.env'), join(loop, 'notes.txt'))
      expect(
        matchBashRule('Read(**/*.txt)', 'Read', { file_path: join(loop, 'notes.txt') }, 'all'),
      ).toBe(false)
      expect(
        matchBashRule('Read(**/*)', 'Read', { file_path: join(loop, 'notes.txt') }, 'all'),
      ).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('flattenCommandGroups 变体', () => {
  it('去引号、去包装、去前导噪声、去 git 全局选项都成为额外变体', () => {
    const variants = flattenCommandGroups('IFS=x rm "-rf" /tmp').map((g) => g.variants)
    const all = variants.flat()
    expect(all).toContain('IFS=x rm "-rf" /tmp')
    expect(all).toContain('IFS=x rm -rf /tmp')
    expect(all).toContain('rm "-rf" /tmp')
  })

  it('raw 保留原文，变体包含包装命令剥除后的基命令', () => {
    const [group] = flattenCommandGroups('env X="a b" rm -rf /')
    expect(group!.raw).toBe('env X="a b" rm -rf /')
    expect(group!.variants.some((v) => v.startsWith('rm '))).toBe(true)
  })
})

describe('stripLeadingShellNoise —— 未闭合引号与边界', () => {
  it('未闭合的双引号/单引号/反引号/$/数组赋值吃掉余下全部内容', () => {
    for (const s of ['X="abc', "X='abc", 'X=`abc', 'X=${abc', 'X=$(abc', 'arr=(a b', 'X=a\\']) {
      expect(stripLeadingShellNoise(s), s).toBe('')
    }
  })

  it('反引号内转义的反引号不提前结束', () => {
    expect(stripLeadingShellNoise('X=`a\\`b` rm x')).toBe('rm x')
  })

  it('嵌套括号在 $() 与数组赋值里都按深度配对', () => {
    expect(stripLeadingShellNoise('X=$(a (b) c) rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('arr=(a (b) c) rm x')).toBe('rm x')
  })

  it('关键字后跟裸 - 时不剥（只剥带字母的 flag）', () => {
    expect(stripLeadingShellNoise('time -x rm x')).toBe('rm x')
    expect(stripLeadingShellNoise('time - rm x')).toBe('- rm x')
  })
})

describe('joinLineContinuations 与 heredoc 补充边界', () => {
  it('引号内转义的引号不切换引号状态', () => {
    expect(joinLineContinuations('echo "a\\" << b" && cat <<EOF\nx\nEOF')).toBe(
      'echo "a\\" << b" && cat <<EOF\nx\nEOF',
    )
  })

  it('未加 - 的 heredoc 遇到制表符前缀的定界符不结束', () => {
    expect(splitSegmentsForMatching('cat <<EOF\nhi\n\tEOF\nls')).toEqual([
      'cat <<EOF\nhi\n\tEOF\nls',
    ])
  })

  it('带非字母数字字符的引号定界符完整保留', () => {
    expect(splitSegmentsForMatching("cat <<'E-ND'\nhi\nE-ND")).toEqual(["cat <<'E-ND'\nhi\nE-ND"])
  })

  it('空定界符（<<""）不开启 heredoc', () => {
    expect(splitSegmentsForMatching('cat <<""\nhi\nEOF')).toEqual(['cat <<""', 'hi', 'EOF'])
  })

  it('env 包装的 shell 解释器 heredoc 仍逐行切分', () => {
    expect(splitSegmentsForMatching('env bash <<EOF\nrm x\nEOF')).toEqual([
      'env bash <<EOF',
      'rm x',
      'EOF',
    ])
  })
})

describe('isUnboundedBashAllowRule / validate / warning 补充边界', () => {
  it('Bash() / 空白 / 相对路径 / 盘符 / 运行器冒号形态', () => {
    expect(isUnboundedBashAllowRule('Bash()')).toBe(false)
    expect(isUnboundedBashAllowRule('Bash(  *)')).toBe(true)
    expect(isUnboundedBashAllowRule('Bash(.x)')).toBe(false)
    expect(isUnboundedBashAllowRule('Bash(..\\x)')).toBe(true)
    expect(isUnboundedBashAllowRule('Bash(c:/x)')).toBe(true)
    expect(isUnboundedBashAllowRule('Bash(C:x)')).toBe(false)
    expect(isUnboundedBashAllowRule('Bash($x)')).toBe(true)
    expect(isUnboundedBashAllowRule('Bash(~/x)')).toBe(true)
    expect(isUnboundedBashAllowRule('Bash(a/b)')).toBe(false)
    expect(isUnboundedBashAllowRule('Bash(pnpm:dlx)')).toBe(true)
  })

  it('validateRulePattern 的空括号判断锚定在结尾', () => {
    expect(validateRulePattern('Bash() x')).toBe('unexpected text after the closing parenthesis')
    expect(validateRulePattern('x Bash(ls)')).toBe('unexpected text after the closing parenthesis')
    expect(validateRulePattern('Bash(x)')).toBeNull()
  })

  it('variableWildcardWarning 要求 Bash( 在开头，且值里的 * 在同一个空白词内', () => {
    expect(variableWildcardWarning('prefix Bash(PORT=*)')).toBeUndefined()
    expect(variableWildcardWarning('Bash(x PORT=* y)')).toContain('PORT')
    expect(variableWildcardWarning('Bash(PORT=a b*)')).toBeUndefined()
  })

  it('parseMcpParameterRule 对参数名/服务器名/工具名的边界字符拒绝', () => {
    expect(parseMcpParameterRule('mcp__s__t.x(p:v)')).toBeNull()
    expect(parseMcpParameterRule('mcp__s__t(p!:v)')).toBeNull()
    expect(parseMcpParameterRule('mcp__s.v__t(p:v)')).toBeNull()
  })
})

describe('compileRule / stripGlobalOptions / 读取命令补充', () => {
  it('编译出的正则尾部锚定，不接受前缀匹配的工具名', () => {
    const param = compileRule('mcp__srv__tool(mode:sa*)', 'ask')
    expect(param.compiled.test('mcp__srv__toolx')).toBe(false)
    expect(param.compiled.test('mcp__srv__tool')).toBe(true)
  })

  it('多个 git 全局选项混合（带参 + 独立 + = 形式）', () => {
    expect(stripGlobalOptions('git -C x -c y=z --bare status')).toBe('git status')
  })
})
