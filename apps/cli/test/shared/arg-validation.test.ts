import { describe, it, expect } from 'vitest'
import {
  detectUnknownArgument,
  firstPositional,
  parseContinueFlag,
  parseCwdFlag,
  parseInputFormat,
  parseMaxCostFlag,
  parseMaxTurnsFlag,
  parsePermissionFlag,
  parseOutputFormat,
  parsePrintFlag,
  parseSandboxFlag,
} from '../../src/shared/arg-validation'
import { ALL_MODES } from '../../src/core/permission-config'

describe('detectUnknownArgument — unknown options', () => {
  it('flags a typo of --version as an unknown option', () => {
    const result = detectUnknownArgument(['--cersion'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('option')
    expect(result!.arg).toBe('--cersion')
    expect(result!.suggestions).toContain('--version')
  })

  it('flags an unrecognized flag with no close match', () => {
    const result = detectUnknownArgument(['--totally-unknown'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('option')
    expect(result!.arg).toBe('--totally-unknown')
    expect(result!.suggestions).toEqual([])
  })

  it('flags an unknown option even after a known flag', () => {
    const result = detectUnknownArgument(['--safe-mode', '--cersion'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('option')
    expect(result!.arg).toBe('--cersion')
  })

  it('accepts known top-level flags', () => {
    for (const flag of [
      '--version',
      '-v',
      '-V',
      '--help',
      '-h',
      '--dump-config',
      '--profile',
      '--safe-mode',
      '--resume',
      '--permission',
      '--provider',
      '--model',
    ]) {
      expect(detectUnknownArgument([flag])).toBeNull()
    }
  })

  it('`--dump-config --profile <name>` is not read as a command', () => {
    // `--profile` 只与 `--dump-config` 配对；`--help` 现在写着它、bin 也接受它，
    // 所以它必须同时是「已知 flag」和「吃值 flag」—— 否则 profile 名会被当成命令。
    expect(detectUnknownArgument(['--dump-config', '--profile', 'staging'])).toBeNull()
    expect(detectUnknownArgument(['--profile', 'staging', '--dump-config'])).toBeNull()
  })
})

describe('detectUnknownArgument — value-taking flags', () => {
  // `mipham --resume "my session"`：值本身不是命令。旧扫描会挑出第一个不以 `-` 开头的
  // token，报 `Unknown command: mipham my session` —— 怪罪会话名，且从不提真正写错的
  // 那个参数（`--resume` 当时压根不在 KNOWN_FLAGS 里）。这几条钉住修正后的判据。
  it("does not read a value-flag's value as a command", () => {
    expect(detectUnknownArgument(['--resume', 'my-session'])).toBeNull()
  })

  it('skips exactly one token — a real stray command after the value is still caught', () => {
    // 判别力所在：若实现改成「`-` 之后的 token 一律跳过」，这条会变绿，而它必须红。
    const result = detectUnknownArgument(['--resume', 'my-session', 'bogus'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('command')
    expect(result!.arg).toBe('bogus')
  })

  it('a value flag with no value is still a known flag (bin prints usage itself)', () => {
    // 缺值由 bin/mipham.ts 报 `Usage: mipham --resume "<session-name>"`；这里不该
    // 抢先说成 `Unknown option` —— 那会把「忘写值」误导成「flag 不存在」。
    expect(detectUnknownArgument(['--resume'])).toBeNull()
  })

  it('the `--resume=<name>` form is not a known flag (space form only)', () => {
    // 只支持 `--resume <name>` 这一种写法（`--help` 里也只写这一种）。`=` 形式会走到
    // 未知选项那条路：报错**点名**了那个参数，所以 `=` 是问题所在看得出来。
    // 但**没有**建议：`closest` 的阈值是 3 次编辑，而 `--resume=my-session` 与
    // `--resume` 的距离是 11 ⇒ 命中不了。这是如实记下的行为，不是期望的行为。
    const result = detectUnknownArgument(['--resume=my-session'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('option')
    expect(result!.arg).toBe('--resume=my-session')
    expect(result!.suggestions).toEqual([])
  })

  it('两个 IDE 插件拼出来的那条命令原样放行（这是实测到的形状）', () => {
    // `infrastructure/vscode/extension.js` 的 buildFlags() 与 `MiphamAction.kt` 的
    // buildCommand() 都拼 `mipham --provider <id> --model <id>`。修之前，这条命令的
    // 回答是 `Unknown command: mipham deepseek`（rc=1，CLI 根本起不来）—— 怪的是
    // provider 的**值**，只因为 `--provider` 当时不在 VALUE_FLAGS 里，值就落进了
    // 位置参数。这条就是那次事故的回归位。
    expect(detectUnknownArgument(['--provider', 'deepseek', '--model', 'deepseek-chat'])).toBeNull()
    // 单给一个也要放行：插件只填了 provider（model 留空）是常态。
    expect(detectUnknownArgument(['--provider', 'deepseek'])).toBeNull()
    expect(detectUnknownArgument(['--model', 'deepseek-chat'])).toBeNull()
  })

  it('两个 flag 的顺序无关，且值后面的真·野命令仍会被抓', () => {
    // 与上面 `--resume` 那条同一个判别力要求：实现若退化成「`-` 之后的都跳过」，
    // 后半条会变绿 —— 而它必须红。
    expect(detectUnknownArgument(['--model', 'x', '--provider', 'y'])).toBeNull()
    const result = detectUnknownArgument(['--provider', 'deepseek', 'bogus'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('command')
    expect(result!.arg).toBe('bogus')
  })
})

describe('detectUnknownArgument — unknown commands', () => {
  it('flags an unknown positional command', () => {
    const result = detectUnknownArgument(['foo'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('command')
    expect(result!.arg).toBe('foo')
  })

  it('suggests the closest known command for a typo', () => {
    const result = detectUnknownArgument(['updat'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('command')
    expect(result!.suggestions).toContain('update')
  })

  it('reports the positional command, not trailing flags', () => {
    const result = detectUnknownArgument(['foo', '--bar'])
    expect(result).not.toBeNull()
    expect(result!.kind).toBe('command')
    expect(result!.arg).toBe('foo')
  })

  it('accepts known commands', () => {
    for (const cmd of ['update', 'daemon', 'attach', 'agent', 'workflow']) {
      expect(detectUnknownArgument([cmd])).toBeNull()
    }
  })
})

describe('firstPositional — attach 的会话 id 也走这条判据', () => {
  // `bin/mipham.ts` 的 attach 分支原先取 `args[1]`，一旦带值 flag 排在前头就会把 flag 的
  // **值**当成会话 id（`mipham attach --permission plan` ⇒ 去找一个叫 `plan` 的会话）。
  it('skips flag values, in either order', () => {
    expect(firstPositional(['--permission', 'plan', 'sess-1'])).toBe('sess-1')
    expect(firstPositional(['sess-1', '--permission', 'plan'])).toBe('sess-1')
    expect(firstPositional(['--safe-mode', 'sess-1'])).toBe('sess-1')
  })

  it('returns null when there is no positional at all', () => {
    expect(firstPositional(['--permission', 'plan'])).toBeNull()
    expect(firstPositional([])).toBeNull()
  })
})

describe('parsePermissionFlag — 取值域恰好就是 ALL_MODES', () => {
  it('accepts every mode ALL_MODES accepts', () => {
    for (const mode of ALL_MODES) {
      expect(parsePermissionFlag(['--permission', mode])).toEqual({ kind: 'ok', mode })
    }
  })

  it('returns absent when the flag is not there', () => {
    expect(parsePermissionFlag([])).toEqual({ kind: 'absent' })
    expect(parsePermissionFlag(['--safe-mode', 'foo'])).toEqual({ kind: 'absent' })
  })

  it('an unknown value is an error, never a fallback to `default`', () => {
    // 这条是本模块存在的理由：`default` 比用户十有八九想说的那一档（`plan` /
    // `acceptEdits`）**更宽**，回退就是一次静默放宽 —— 与 bin 的 `--resume` 拒绝
    // 未知会话名形同。
    const result = parsePermissionFlag(['--permission', 'nonsense'])
    expect(result.kind).toBe('error')
    expect(result).not.toEqual({ kind: 'ok', mode: 'default' })
  })

  it('the error message lists the valid modes, derived from ALL_MODES', () => {
    const result = parsePermissionFlag(['--permission', 'nonsense'])
    expect(result.kind).toBe('error')
    const message = result.kind === 'error' ? result.message : ''
    expect(message).toContain('nonsense')
    expect(message).toContain(ALL_MODES.join(', '))
  })

  it('refuses the legacy spellings setDefaultLevel would have mapped', () => {
    // `setDefaultLevel` 还认 `self`/`ask`/`bypass`。flag 不认：报错信息点名的就是它收的
    // 那几种拼法，而 `bypass` 根本不在 daemon 的 `set_mode` 白名单里 —— 收下它，同一个
    // flag 会本地可用、`mipham attach` 下被静默钳到别处。
    for (const legacy of ['self', 'ask', 'bypass']) {
      expect(parsePermissionFlag(['--permission', legacy]).kind).toBe('error')
    }
  })

  it('is case-sensitive and matches whole tokens', () => {
    for (const near of ['Plan', 'PLAN', 'plan-mode', 'auto ']) {
      expect(parsePermissionFlag(['--permission', near]).kind).toBe('error')
    }
  })

  it('a missing value is a usage error, not `ok` and not an unknown option', () => {
    const result = parsePermissionFlag(['--permission'])
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('Usage')
  })

  it('a flag-shaped value is refused instead of being eaten as a mode', () => {
    // `mipham --permission --safe-mode`：把 `--safe-mode` 当成档名会报「未知模式
    // --safe-mode」，读起来像那个 flag 不存在 —— 而真正的问题是 `--permission` 没拿到值。
    const result = parsePermissionFlag(['--permission', '--safe-mode'])
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('Usage')
  })

  it('the `=` form is refused here, not left to detectUnknownArgument', () => {
    // attach 分支**从不**跑 detectUnknownArgument（它在未知参数扫描之前就返回了），
    // 所以只靠那一处，`mipham attach <id> --permission=plan` 会是唯一的静默无操作路径。
    const result = parsePermissionFlag(['--permission=plan'])
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('--permission=plan')
    expect(result).not.toEqual({ kind: 'ok', mode: 'plan' })
  })

  it('the first occurrence wins (documented, not incidental)', () => {
    expect(parsePermissionFlag(['--permission', 'plan', '--permission', 'auto'])).toEqual({
      kind: 'ok',
      mode: 'plan',
    })
  })
})

describe('detectUnknownArgument — empty input', () => {
  it('returns null when there are no arguments', () => {
    expect(detectUnknownArgument([])).toBeNull()
  })
})

// ── 非交互模式：`-p/--print` 与 `--output-format` ──
//
// prompt 是**值**，不是命令：不把它登记进 VALUE_FLAGS 的话，
// `mipham -p "修一下测试"` 会被报成 `Unknown command: mipham 修一下测试` ——
// 和 `--resume "my session"` 当年同一种错。

describe('parsePrintFlag', () => {
  it('-p 把下一段当作 prompt', () => {
    expect(parsePrintFlag(['-p', '修一下测试'])).toEqual({ kind: 'prompt', prompt: '修一下测试' })
  })

  it('--print 是同一个 flag', () => {
    expect(parsePrintFlag(['--print', 'hello'])).toEqual({ kind: 'prompt', prompt: 'hello' })
  })

  it('裸 -p 表示从 stdin 读 prompt', () => {
    expect(parsePrintFlag(['-p'])).toEqual({ kind: 'stdin' })
  })

  it('没有 -p 时返回 none', () => {
    expect(parsePrintFlag(['--safe-mode'])).toEqual({ kind: 'none' })
  })

  it('prompt 不会被当成未知命令', () => {
    expect(detectUnknownArgument(['-p', '修一下测试'])).toBeNull()
    expect(detectUnknownArgument(['--print', 'hello'])).toBeNull()
  })

  it('firstPositional 跳过 -p 的值', () => {
    expect(firstPositional(['-p', 'hello'])).toBeNull()
  })

  it('裸 -p 后面跟另一个 flag 时不吞掉那个 flag', () => {
    // `-p --provider bogus`：prompt 来自 stdin，`bogus` 是 --provider 的值，
    // 不是命令。无条件 i++ 会把 --provider 当成 prompt，再报 `bogus` 未知命令。
    expect(
      detectUnknownArgument(['-p', '--provider', 'bogus', '--output-format', 'json']),
    ).toBeNull()
    expect(firstPositional(['-p', '--provider', 'bogus'])).toBeNull()
  })
})

describe('parseOutputFormat', () => {
  it('接受三种格式', () => {
    for (const format of ['text', 'json', 'stream-json'] as const) {
      expect(parseOutputFormat(['--output-format', format])).toEqual({ kind: 'ok', format })
    }
  })

  it('未知格式是错误，不静默退回 text', () => {
    const result = parseOutputFormat(['--output-format', 'yaml'])
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toContain('yaml')
  })

  it('缺值是错误', () => {
    expect(parseOutputFormat(['--output-format']).kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseOutputFormat(['-p', 'hi'])).toEqual({ kind: 'none' })
  })
})

// ── CI 编排：`--continue` / `--max-turns` / `--input-format` / `--cwd` ──

describe('parseContinueFlag', () => {
  it('没有 --continue 时返回 absent', () => {
    expect(parseContinueFlag(['--safe-mode'])).toEqual({ kind: 'absent' })
  })

  it('--continue 不带值', () => {
    expect(parseContinueFlag(['--continue', '-p', 'hi'])).toEqual({ kind: 'ok' })
  })

  it('与 --resume 同时出现是错误，不静默二选一', () => {
    const result = parseContinueFlag(['--continue', '--resume', 'old'])
    expect(result.kind).toBe('error')
    expect(result.kind === 'error' ? result.message : '').toMatch(/--continue.*--resume/)
  })

  it('不会被当成未知选项', () => {
    expect(detectUnknownArgument(['--continue'])).toBeNull()
  })
})

describe('parseMaxTurnsFlag', () => {
  it('接受 1..1000 的整数', () => {
    expect(parseMaxTurnsFlag(['--max-turns', '1'])).toEqual({ kind: 'ok', turns: 1 })
    expect(parseMaxTurnsFlag(['--max-turns', '1000'])).toEqual({ kind: 'ok', turns: 1000 })
  })

  it('0 / 负数 / 非整数 / 超上限都是错误', () => {
    for (const bad of ['0', '-1', '2.5', '1001', 'lots']) {
      const result = parseMaxTurnsFlag(['--max-turns', bad])
      expect(result.kind, bad).toBe('error')
    }
  })

  it('缺值是错误', () => {
    expect(parseMaxTurnsFlag(['--max-turns']).kind).toBe('error')
  })

  it('= 形式是错误（与 --permission 一致）', () => {
    const result = parseMaxTurnsFlag(['--max-turns=5'])
    expect(result.kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseMaxTurnsFlag(['-p', 'hi'])).toEqual({ kind: 'none' })
  })

  it('值不会被当成未知命令', () => {
    expect(detectUnknownArgument(['--max-turns', '5', '-p', 'hi'])).toBeNull()
    expect(firstPositional(['--max-turns', '5', '-p', 'hi'])).toBeNull()
  })
})

describe('parseMaxCostFlag', () => {
  it('接受非负金额，默认 USD', () => {
    expect(parseMaxCostFlag(['--max-cost', '0'])).toEqual({
      kind: 'ok',
      amount: 0,
      currency: 'USD',
    })
    expect(parseMaxCostFlag(['--max-cost', '2.50'])).toEqual({
      kind: 'ok',
      amount: 2.5,
      currency: 'USD',
    })
  })

  it('可以用 --max-cost-currency 指定 CNY（国内价格表口径）', () => {
    expect(parseMaxCostFlag(['--max-cost', '70', '--max-cost-currency', 'CNY'])).toEqual({
      kind: 'ok',
      amount: 70,
      currency: 'CNY',
    })
  })

  it('负数 / 非数 / 空串 / 未知币种 都是错误', () => {
    for (const bad of ['-1', 'lots', '  ']) {
      expect(parseMaxCostFlag(['--max-cost', bad]).kind, bad).toBe('error')
    }
    expect(parseMaxCostFlag(['--max-cost', '10', '--max-cost-currency', 'EUR']).kind).toBe('error')
  })

  it('缺值与 = 形式是错误（两个 flag 都是）', () => {
    expect(parseMaxCostFlag(['--max-cost']).kind).toBe('error')
    expect(parseMaxCostFlag(['--max-cost=5']).kind).toBe('error')
    expect(parseMaxCostFlag(['--max-cost', '5', '--max-cost-currency']).kind).toBe('error')
    expect(parseMaxCostFlag(['--max-cost', '5', '--max-cost-currency=CNY']).kind).toBe('error')
  })

  it('只给币种、不给金额是错误（否则「设了帽子」的假象）', () => {
    expect(parseMaxCostFlag(['--max-cost-currency', 'CNY']).kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseMaxCostFlag(['-p', 'hi'])).toEqual({ kind: 'none' })
  })

  it('值不会被当成未知命令', () => {
    expect(detectUnknownArgument(['--max-cost', '5', '-p', 'hi'])).toBeNull()
    expect(firstPositional(['--max-cost', '5', '-p', 'hi'])).toBeNull()
    expect(
      detectUnknownArgument(['--max-cost', '70', '--max-cost-currency', 'CNY', '-p', 'hi']),
    ).toBeNull()
    expect(
      firstPositional(['--max-cost', '70', '--max-cost-currency', 'CNY', '-p', 'hi']),
    ).toBeNull()
  })
})

describe('parseInputFormat', () => {
  it('接受 text 与 stream-json', () => {
    expect(parseInputFormat(['--input-format', 'text'])).toEqual({ kind: 'ok', format: 'text' })
    expect(parseInputFormat(['--input-format', 'stream-json'])).toEqual({
      kind: 'ok',
      format: 'stream-json',
    })
  })

  it('未知格式 / 缺值 是错误', () => {
    expect(parseInputFormat(['--input-format', 'yaml']).kind).toBe('error')
    expect(parseInputFormat(['--input-format']).kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseInputFormat(['-p', 'hi'])).toEqual({ kind: 'none' })
  })

  it('值不会被当成未知命令', () => {
    expect(detectUnknownArgument(['-p', '--input-format', 'stream-json'])).toBeNull()
  })
})

describe('parseCwdFlag', () => {
  it('接受一个路径值', () => {
    expect(parseCwdFlag(['--cwd', '/tmp/repo'])).toEqual({
      kind: 'ok',
      path: '/tmp/repo',
    })
  })

  it('缺值 / = 形式是错误', () => {
    expect(parseCwdFlag(['--cwd']).kind).toBe('error')
    expect(parseCwdFlag(['--cwd=/tmp/repo']).kind).toBe('error')
  })

  it('与 --resume / --continue 同时出现是错误（会话自带 cwd）', () => {
    expect(parseCwdFlag(['--cwd', '/tmp/repo', '--resume', 'old']).kind).toBe('error')
    expect(parseCwdFlag(['--cwd', '/tmp/repo', '--continue']).kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseCwdFlag(['-p', 'hi'])).toEqual({ kind: 'none' })
  })

  it('值不会被当成未知命令', () => {
    expect(detectUnknownArgument(['--cwd', '/tmp/repo', '-p', 'hi'])).toBeNull()
  })
})

describe('parseSandboxFlag', () => {
  it('接受三个模式', () => {
    for (const mode of ['off', 'workspace', 'strict'] as const) {
      expect(parseSandboxFlag(['--sandbox', mode])).toEqual({ kind: 'ok', mode })
    }
  })

  it('未知模式 / 缺值 / = 形式是错误', () => {
    expect(parseSandboxFlag(['--sandbox', 'strcit']).kind).toBe('error')
    expect(parseSandboxFlag(['--sandbox']).kind).toBe('error')
    expect(parseSandboxFlag(['--sandbox=strict']).kind).toBe('error')
  })

  it('未出现时返回 none', () => {
    expect(parseSandboxFlag(['-p', 'hi'])).toEqual({ kind: 'none' })
  })

  it('值不会被当成未知命令', () => {
    expect(detectUnknownArgument(['--sandbox', 'workspace', '-p', 'hi'])).toBeNull()
  })
})
