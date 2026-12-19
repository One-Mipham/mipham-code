import { describe, it, expect } from 'vitest'
import type { PermissionLevel, ToolDefinition } from '../../src/shared'
import { PermissionSystem } from '../../src/core/permission'

function makeTool(
  name: string,
  permission: ToolDefinition['permission'] = 'self',
  category: ToolDefinition['category'] = 'file',
): ToolDefinition {
  return {
    name,
    description: `${name} tool`,
    category,
    permission,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ success: true, content: '' }),
  }
}

function noPermTool(name: string): ToolDefinition {
  const t = makeTool(name)
  return { ...t, permission: undefined } as unknown as ToolDefinition
}

function cacheOf(ps: PermissionSystem): Map<string, PermissionLevel> {
  return (ps as unknown as { checkCache: Map<string, PermissionLevel> }).checkCache
}

describe('PermissionSystem —— 计数与缓存失效', () => {
  it('连续 block 计数到上限返回 true，reset 清零', () => {
    const ps = new PermissionSystem()
    expect(ps.getBlockCount()).toBe(0)
    let hit = false
    for (let i = 1; i <= PermissionSystem.MAX_CONSECUTIVE_BLOCKS; i++) {
      hit = ps.incrementBlockCounter()
      expect(hit).toBe(i >= PermissionSystem.MAX_CONSECUTIVE_BLOCKS)
      expect(ps.getBlockCount()).toBe(i)
    }
    expect(hit).toBe(true)
    ps.resetBlockCounter()
    expect(ps.getBlockCount()).toBe(0)
  })

  it('所有修改状态的入口都清空 check 缓存', () => {
    const ops: Array<(ps: PermissionSystem) => void> = [
      (ps) => ps.setMode('plan'),
      (ps) => ps.setKnownTools(new Set(['read'])),
      (ps) => ps.setRestrictions(undefined),
      (ps) => ps.allow('Other'),
      (ps) => ps.deny('Other'),
      (ps) => ps.ask('Other'),
      (ps) => ps.loadConfig({}),
      (ps) => ps.setDefaultLevel('plan'),
      (ps) => ps.setRule('other', 'ask'),
      (ps) => ps.removeRule('other'),
    ]
    for (const op of ops) {
      const ps = new PermissionSystem()
      ps.check(makeTool('read'), {})
      expect(cacheOf(ps).size).toBe(1)
      op(ps)
      expect(cacheOf(ps).size).toBe(0)
    }
  })

  it('legacy / fallback / system-default 分支也会写缓存', () => {
    const legacy = new PermissionSystem()
    legacy.setRule('read', 'self')
    legacy.check(makeTool('read', 'ask'), {})
    expect(cacheOf(legacy).size).toBe(1)

    const fallback = new PermissionSystem('bypass')
    expect(fallback.check(noPermTool('x'), {})).toBe('bypass')
    expect(cacheOf(fallback).size).toBe(1)

    const sys = new PermissionSystem()
    expect(sys.check(noPermTool('x'), {})).toBe('ask')
    expect(cacheOf(sys).size).toBe(1)
  })

  it('check 的每条分支都写入缓存（同一输入第二次命中缓存）', () => {
    const cases: Array<[PermissionSystem, ToolDefinition, Record<string, unknown>]> = [
      [new PermissionSystem(), makeTool('read'), {}],
      [
        (() => {
          const p = new PermissionSystem()
          p.deny('Bash')
          return p
        })(),
        makeTool('Bash'),
        {},
      ],
      [
        (() => {
          const p = new PermissionSystem()
          p.ask('Bash')
          return p
        })(),
        makeTool('Bash'),
        {},
      ],
      [
        (() => {
          const p = new PermissionSystem()
          p.allow('read')
          return p
        })(),
        makeTool('read'),
        {},
      ],
      [new PermissionSystem('plan'), makeTool('read'), {}],
      [new PermissionSystem('bypassPermissions'), makeTool('read'), {}],
      [
        (() => {
          const p = new PermissionSystem()
          p.setRule('read', 'ask')
          p.removeRule('read')
          return p
        })(),
        makeTool('read'),
        {},
      ],
    ]
    for (const [ps, tool, input] of cases) {
      ps.check(tool, input)
      expect(cacheOf(ps).size).toBe(1)
      expect(ps.check(tool, input)).toBe(ps.check(tool, input))
    }
  })
})

describe('PermissionSystem —— 构造与默认级别', () => {
  it('默认构造是 default 模式', () => {
    expect(new PermissionSystem().getMode()).toBe('default')
  })

  it('setRestrictions 会把当前模式向下钳制', () => {
    const ps = new PermissionSystem('bypassPermissions')
    ps.setRestrictions({ maxAllowedMode: 'plan' })
    expect(ps.getMode()).toBe('plan')
  })

  it('setDefaultLevel 未知档位时使用 default 并给出精确告警', () => {
    const ps = new PermissionSystem()
    ps.setDefaultLevel('nonsense' as PermissionLevel)
    expect(ps.getMode()).toBe('default')
    expect(ps.getInvalidPermissionMode()).toEqual([
      'permission "nonsense" is not a permission mode; valid: default, acceptEdits, plan, auto, bypassPermissions (legacy spellings also accepted: self, ask, bypass). Using "default".',
    ])
  })

  it('setDefaultLevel 接受真实模式与 legacy 拼写且不告警', () => {
    const ps = new PermissionSystem()
    ps.setDefaultLevel('plan')
    expect(ps.getMode()).toBe('plan')
    expect(ps.getInvalidPermissionMode()).toEqual([])
    ps.setDefaultLevel('ask')
    expect(ps.getMode()).toBe('default')
    expect(ps.getInvalidPermissionMode()).toEqual([])
    ps.setDefaultLevel('bypass')
    expect(ps.getMode()).toBe('bypassPermissions')
    expect(ps.getInvalidPermissionMode()).toEqual([])
  })

  it('getDefaultLevel 覆盖 legacy fallback / bypass / plan / 其余', () => {
    expect(new PermissionSystem('ask').getDefaultLevel()).toBe('ask')
    expect(new PermissionSystem('bypass').getDefaultLevel()).toBe('bypass')
    expect(new PermissionSystem('bypassPermissions').getDefaultLevel()).toBe('bypass')
    expect(new PermissionSystem('plan').getDefaultLevel()).toBe('ask')
    expect(new PermissionSystem('default').getDefaultLevel()).toBe('self')
    expect(new PermissionSystem('auto').getDefaultLevel()).toBe('self')
  })

  it('check 的 legacy 构造回退与系统默认', () => {
    expect(new PermissionSystem('bypass').check(noPermTool('x'), {})).toBe('bypass')
    expect(new PermissionSystem('ask').check(noPermTool('x'), {})).toBe('ask')
    expect(new PermissionSystem().check(noPermTool('x'), {})).toBe('ask')
  })

  it('check 拒绝缺失的 tool 并返回 ask', () => {
    const ps = new PermissionSystem('bypassPermissions')
    expect(ps.check(undefined as unknown as ToolDefinition, {})).toBe('ask')
  })
})

describe('PermissionSystem —— 子代理权限传播', () => {
  it('bypass 是 bypassPermissions 的别名，inherit 继承父模式，未知回落 default', () => {
    const parent = new PermissionSystem('acceptEdits')
    expect(parent.createSubAgentPermission('bypass').getMode()).toBe('bypassPermissions')
    expect(parent.createSubAgentPermission('inherit').getMode()).toBe('acceptEdits')
    expect(parent.createSubAgentPermission('nonsense').getMode()).toBe('default')
  })

  it('项目级 agent 放宽被顶回并带精确告警', () => {
    const parent = new PermissionSystem('default')
    const sub = parent.createSubAgentPermission('acceptEdits', 'project')
    expect(sub.getMode()).toBe('default')
    expect(sub.getAgentCapWarnings()).toEqual([
      'requested permission mode "acceptEdits", which is wider than the parent session\'s "default" — capped to "default" (agent definitions from the repository may narrow the approval gate, not widen it)',
    ])
  })

  it('项目级 agent 收窄时放行且无告警', () => {
    const parent = new PermissionSystem('bypassPermissions')
    const sub = parent.createSubAgentPermission('plan', 'project')
    expect(sub.getMode()).toBe('plan')
    expect(sub.getAgentCapWarnings()).toEqual([])
  })

  it('restrictions 传播到子代理且保留在子实例上', () => {
    const parent = new PermissionSystem()
    parent.setRestrictions({ maxAllowedMode: 'plan' })
    const sub = parent.createSubAgentPermission('bypassPermissions')
    expect(sub.getRestrictions()).toEqual(parent.getRestrictions())
    expect(sub.getRestrictions()).toBeDefined()
    expect(sub.getMode()).toBe('plan')
  })

  it('knownTools 传播并在 deny 规则编译前生效（告警随行）', () => {
    const parent = new PermissionSystem()
    parent.setKnownTools(new Set(['Bash']))
    parent.deny('Bash(ls) x')
    const sub = parent.createSubAgentPermission('default')
    expect(sub.getKnownTools()).toEqual(new Set(['Bash']))
    expect(sub.getInvalidRules()).toEqual(parent.getInvalidRules())
    expect(sub.getInvalidRules().length).toBeGreaterThan(0)
  })

  it('父没有 knownTools 时子代理也保持 undefined（不是空集合）', () => {
    const parent = new PermissionSystem()
    const sub = parent.createSubAgentPermission('default')
    expect(sub.getKnownTools()).toBeUndefined()
  })

  it('ask 与 allow 规则都传播到子代理', () => {
    const parent = new PermissionSystem()
    parent.ask('Bash(rm:*)')
    parent.allow('Bash(ls:*)')
    const sub = parent.createSubAgentPermission('default')
    expect(sub.check(makeTool('Bash', 'self', 'exec'), { command: 'rm -rf x' })).toBe('ask')
    expect(sub.check(makeTool('Bash', 'self', 'exec'), { command: 'ls -la' })).toBe('bypass')
  })
})

describe('PermissionSystem —— 规则载入与匹配', () => {
  it('loadConfig 载入 allow/deny/restrictions 并钳制模式', () => {
    const ps = new PermissionSystem()
    ps.loadConfig({
      mode: 'bypassPermissions',
      allow: ['Read'],
      deny: ['Write'],
      restrictions: { maxAllowedMode: 'acceptEdits' },
    })
    expect(ps.getMode()).toBe('acceptEdits')
    expect(ps.getRestrictions()).toEqual({ maxAllowedMode: 'acceptEdits' })
    expect(ps.check(makeTool('Write', 'self', 'file'), { file_path: 'x' })).toBe('ask')
    expect(ps.check(makeTool('Read', 'self', 'file'), { file_path: 'x' })).toBe('bypass')
  })

  it('loadConfig 载入的 allow 规则对复合命令要求所有段都匹配', () => {
    const ps = new PermissionSystem()
    ps.loadConfig({ allow: ['Bash(git:*)'] })
    const bash = makeTool('Bash', 'self', 'exec')
    expect(ps.check(bash, { command: 'git status && rm -rf x' })).toBe('self')
    expect(ps.check(bash, { command: 'git status && git diff' })).toBe('bypass')
  })

  it('loadConfig 的坏 restrictions 进入 getInvalidRestrictions 并保持 fail-closed', () => {
    const ps = new PermissionSystem()
    ps.loadConfig({ restrictions: { maxAllowedMode: 'bogus' as never } })
    expect(ps.getInvalidRestrictions().length).toBeGreaterThan(0)
    expect(ps.getRestrictions()).toBeDefined()
  })

  it('loadConfig 未带 restrictions 时不清掉已有 restrictions', () => {
    const ps = new PermissionSystem()
    ps.setRestrictions({ maxAllowedMode: 'plan' })
    ps.loadConfig({ mode: 'bypassPermissions' })
    expect(ps.getRestrictions()).toEqual({ maxAllowedMode: 'plan' })
    expect(ps.getMode()).toBe('plan')
  })

  it('isToolNameDenied：裸名与服务器通配匹配，参数化规则不隐藏工具', () => {
    const ps = new PermissionSystem()
    ps.deny('Bash(rm:*)')
    expect(ps.isToolNameDenied('Bash')).toBe(false)
    ps.deny('WebFetch')
    expect(ps.isToolNameDenied('WebFetch')).toBe(true)
    ps.deny('mcp__srv__*')
    expect(ps.isToolNameDenied('mcp__srv__anything')).toBe(true)
    expect(ps.isToolNameDenied('mcp__other__x')).toBe(false)
  })

  it('整服务器通配规则匹配真实 MCP 工具名', () => {
    const ps = new PermissionSystem()
    ps.deny('mcp__srv__*')
    expect(ps.check(makeTool('mcp__srv__tool', 'self', 'system'), {})).toBe('ask')
    expect(ps.check(makeTool('mcp__other__tool', 'self', 'system'), {})).toBe('self')
  })

  it('MCP 参数级规则走参数匹配而不是当作普通工具名', () => {
    const ps = new PermissionSystem()
    ps.allow('mcp__srv__tool(mode:safe)')
    const t = makeTool('mcp__srv__tool', 'ask', 'system')
    expect(ps.check(t, { mode: 'safe' })).toBe('bypass')
    expect(ps.check(t, { mode: 'danger' })).toBe('ask')
  })

  it('allow 规则对复合命令要求每一段都匹配，ask 规则任一段匹配即命中', () => {
    const allow = new PermissionSystem()
    allow.allow('Bash(git:*)')
    const bash = makeTool('Bash', 'self', 'exec')
    expect(allow.check(bash, { command: 'git status && rm -rf x' })).toBe('self')
    expect(allow.check(bash, { command: 'git status && git diff' })).toBe('bypass')

    const ask = new PermissionSystem()
    ask.ask('Bash(git:*)')
    expect(ask.check(bash, { command: 'git status && rm -rf x' })).toBe('ask')
  })

  it('auto 模式下无界 Bash(*) allow 规则不越过分类器，其他模式照常生效', () => {
    const bash = makeTool('Bash', 'ask', 'exec')
    const auto = new PermissionSystem('auto')
    auto.allow('Bash(*)')
    // auto baseline 对 Bash 是 ask（分类器挂上时才可能放行）。
    expect(auto.check(bash, { command: 'ls' })).toBe('ask')

    const def = new PermissionSystem('default')
    def.allow('Bash(*)')
    expect(def.check(bash, { command: 'ls' })).toBe('bypass')

    const specific = new PermissionSystem('auto')
    specific.allow('Bash(ls:*)')
    expect(specific.check(bash, { command: 'ls' })).toBe('bypass')
  })

  it('org 上限下 allow 规则回落到上限自身基线；缺 tool.permission 时按 ask 处理', () => {
    const restricted = new PermissionSystem()
    restricted.setRestrictions({ maxAllowedMode: 'default' })
    restricted.allow('Bash')
    expect(restricted.check(noPermTool('Bash'), { command: 'ls' })).toBe('ask')
    expect(restricted.check(makeTool('Bash', 'self', 'exec'), { command: 'ls -la' })).toBe('bypass')
  })
})

describe('PermissionSystem —— setRule / removeRule / listRules', () => {
  it('setRule 字符串形式：bypass 加 allow，ask 加 ask，self 只记 legacy', () => {
    const ps = new PermissionSystem()
    ps.setRule('read', 'bypass')
    expect(ps.check(makeTool('read', 'ask'), {})).toBe('bypass')
    expect(ps.listRules().get('read')).toBe('bypass')

    ps.setRule('read', 'ask')
    expect(ps.check(makeTool('read', 'self'), {})).toBe('ask')
    expect(ps.listRules().get('read')).toBe('ask')

    ps.setRule('read', 'self')
    expect(ps.check(makeTool('read', 'ask'), {})).toBe('self')
    expect(ps.listRules().get('read')).toBe('self')
  })

  it('setRule 字符串形式不给 level 只清掉旧规则数组', () => {
    const ps = new PermissionSystem()
    ps.allow('read')
    expect(ps.check(makeTool('read', 'ask'), {})).toBe('bypass')
    ps.setRule('read')
    expect(ps.check(makeTool('read', 'ask'), {})).toBe('ask')
    expect(ps.listRules().has('read')).toBe(false)
  })

  it('setRule 对象带 pattern：bypass 进 allow、ask 进 ask，且按输入匹配', () => {
    const bash = makeTool('Bash', 'self', 'exec')
    const p1 = new PermissionSystem()
    p1.setRule({ toolName: 'Bash', pattern: 'Bash(rm:*)', level: 'bypass' })
    expect(p1.check(bash, { command: 'rm -rf x' })).toBe('bypass')
    expect(p1.check(bash, { command: 'ls' })).toBe('self')

    const p2 = new PermissionSystem()
    p2.setRule({ toolName: 'Bash', pattern: 'Bash(rm:*)', level: 'ask' })
    expect(p2.check(bash, { command: 'rm -rf x' })).toBe('ask')
    expect(p2.check(bash, { command: 'ls' })).toBe('self')

    const p3 = new PermissionSystem()
    p3.setRule({ toolName: 'Bash', pattern: 'Bash(git:*)', level: 'bypass' })
    expect(p3.check(bash, { command: 'git status && rm -rf x' })).toBe('self')
    p3.removeRule('Bash(git:*)')
    p3.setRule({ toolName: 'Bash', pattern: 'Bash(git:*)', level: 'ask' })
    expect(p3.check(bash, { command: 'git status && rm -rf x' })).toBe('ask')
  })

  it('setRule 对象无 pattern：写 legacy、清旧数组并同步 allow/ask', () => {
    const ps = new PermissionSystem()
    ps.allow('foo')
    ps.setRule({ toolName: 'foo', level: 'self' })
    expect(ps.check(makeTool('foo', 'ask'), {})).toBe('self')
    expect(ps.listRules().get('foo')).toBe('self')

    ps.setRule({ toolName: 'bar', level: 'bypass' })
    expect(ps.check(makeTool('bar', 'ask'), {})).toBe('bypass')
    ps.setRule({ toolName: 'baz', level: 'ask' })
    expect(ps.check(makeTool('baz', 'self'), {})).toBe('ask')

    // 同步进规则数组这件事由 warning/invalid 读回证明（check 会被 legacy 遮住）。
    const sync = new PermissionSystem()
    sync.setRule('Bash(PORT=* npm run dev)', 'bypass')
    expect(sync.getRuleWarnings()).toHaveLength(1)
    expect(sync.getInvalidRules()).toHaveLength(0)
    const askSync = new PermissionSystem()
    askSync.setRule('Bash(ls) x', 'ask')
    expect(askSync.getInvalidRules()).toHaveLength(1)
    const denySync = new PermissionSystem()
    denySync.setRule('Bash(ls) x', 'bypass')
    expect(denySync.getInvalidRules()).toHaveLength(1)
    const objSync = new PermissionSystem()
    objSync.setRule({ toolName: 'x', level: 'bypass' })
    objSync.ask('Bash(ls) x')
    expect(objSync.getInvalidRules()).toHaveLength(1)
  })

  it('removeRule 同时删掉 legacy 与 allow/deny/ask 中的同名条目', () => {
    const ps = new PermissionSystem()
    ps.setRule('foo', 'bypass')
    ps.deny('foo')
    ps.ask('foo')
    ps.removeRule('foo')
    expect(ps.check(makeTool('foo', 'ask'), {})).toBe('ask')
    expect(ps.listRules().has('foo')).toBe(false)
  })

  it('listRules 汇总 legacy/allow/deny/ask，且已有条目不被覆盖', () => {
    const ps = new PermissionSystem()
    ps.allow('A')
    ps.deny('D')
    ps.ask('Q')
    ps.setRule('L', 'self')
    ps.allow('L')
    ps.deny('D2')
    ps.deny('D2')
    ps.setRule('D2', 'self')
    expect(ps.listRules().get('A')).toBe('bypass')
    expect(ps.listRules().get('D')).toBe('ask')
    expect(ps.listRules().get('Q')).toBe('ask')
    expect(ps.listRules().get('L')).toBe('self')
    expect(ps.listRules().get('D2')).toBe('self')

    const denyPrec = new PermissionSystem()
    denyPrec.setRule('D3', 'self')
    denyPrec.deny('D3')
    expect(denyPrec.listRules().get('D3')).toBe('self')
    const askPrec = new PermissionSystem()
    askPrec.setRule('Q3', 'self')
    askPrec.ask('Q3')
    expect(askPrec.listRules().get('Q3')).toBe('self')
  })
})

describe('PermissionSystem —— explainDenial 分支', () => {
  it('不匹配的 deny 规则不会抢走命中的 ask 规则', () => {
    const ps = new PermissionSystem()
    ps.deny('Other')
    ps.ask('Bash')
    expect(ps.explainDenial(makeTool('Bash'), {})).toEqual({
      reason: 'ask-rule',
      rulePattern: 'Bash',
    })
  })

  it('不匹配的 ask 规则不会抢走 tool-default', () => {
    const ps = new PermissionSystem()
    ps.ask('Other')
    expect(ps.explainDenial(makeTool('Bash', 'ask'), {})).toEqual({ reason: 'tool-default' })
  })

  it('legacy 自规则解释为 legacy-rule', () => {
    const ps = new PermissionSystem()
    ps.setRule('foo', 'self')
    expect(ps.explainDenial(makeTool('foo', 'ask'), {})).toEqual({ reason: 'legacy-rule' })
  })

  it('mode baseline 解释为 mode-baseline', () => {
    const ps = new PermissionSystem('plan')
    expect(ps.explainDenial(makeTool('read', 'self', 'file'), {})).toEqual({
      reason: 'mode-baseline',
    })
  })

  it('无规则且工具无默认权限时解释为 system-default', () => {
    const ps = new PermissionSystem()
    expect(ps.explainDenial(noPermTool('x'), {})).toEqual({ reason: 'system-default' })
  })
})
