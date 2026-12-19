import { describe, it, expect } from 'vitest'
import {
  ALL_MODES,
  MODE_CYCLE,
  PERMISSION_MODE_HIERARCHY,
  clampMode,
  loadPermissionConfig,
  nextMode,
  normalizeRestrictions,
  narrowsWithin,
  wideningForbiddenEntries,
} from '../../src/core/permission-config'

describe('loadPermissionConfig 默认值与非数组字段', () => {
  it('缺省字段回落默认值，allow/deny 非数组也回落为新数组', () => {
    const empty = loadPermissionConfig()
    expect(empty).toEqual({ mode: 'default', allow: [], deny: [], restrictions: undefined })
    expect(empty.allow).not.toBe(loadPermissionConfig().allow)

    const bad = loadPermissionConfig({
      mode: '' as never,
      allow: 'x' as never,
      deny: { a: 1 } as never,
      restrictions: { maxAllowedMode: 'plan' },
    })
    expect(bad.mode).toBe('default')
    expect(bad.allow).toEqual([])
    expect(bad.deny).toEqual([])
    expect(bad.restrictions).toEqual({ maxAllowedMode: 'plan' })

    const raw = { mode: 'auto' as const, allow: ['Read'], deny: ['Bash'] }
    const kept = loadPermissionConfig(raw)
    expect(kept.mode).toBe('auto')
    expect(kept.allow).toBe(raw.allow)
    expect(kept.deny).toBe(raw.deny)
  })
})

describe('normalizeRestrictions 边界', () => {
  it('null/undefined 返回空；非对象与数组按最严一档封顶并说明类型', () => {
    expect(normalizeRestrictions(undefined)).toEqual({ restrictions: undefined, invalid: [] })
    expect(normalizeRestrictions(null)).toEqual({ restrictions: undefined, invalid: [] })
    expect(normalizeRestrictions('plan')).toEqual({
      restrictions: { maxAllowedMode: 'plan' },
      invalid: ['permissionRestrictions is not an object (got string)'],
    })
    expect(normalizeRestrictions([])).toEqual({
      restrictions: { maxAllowedMode: 'plan' },
      invalid: ['permissionRestrictions is not an object (got array)'],
    })
    expect(normalizeRestrictions({ maxAllowedMode: null as never }).invalid[0]).toContain('(null)')
  })

  it('未知键、非数组 forbiddenModes、非法 mode 都逐条告警并封顶', () => {
    const out = normalizeRestrictions({
      extra: 1,
      other: true,
      forbiddenModes: 'plan',
      maxAllowedMode: 123,
    })
    expect(out.restrictions).toEqual({ maxAllowedMode: 'plan' })
    expect(out.invalid).toHaveLength(5)
    expect(out.invalid[0]).toContain('"extra"')
    expect(out.invalid[1]).toContain('"other"')
    expect(out.invalid[2]).toContain('forbiddenModes must be an array (got string)')
    expect(out.invalid[3]).toContain('maxAllowedMode is not a permission mode (123)')
    expect(out.invalid[3]).toContain('valid: default, plan, acceptEdits, auto, bypassPermissions')
    expect(out.invalid[4]).toContain('pinned to the strictest ("plan")')

    const entries = normalizeRestrictions({
      forbiddenModes: ['plan', 'bogus', 9],
    })
    expect(entries.restrictions).toEqual({
      maxAllowedMode: 'plan',
      forbiddenModes: ['plan'],
    })
    expect(
      entries.invalid.some((l) => l.includes('forbiddenModes[1]') && l.includes('"bogus"')),
    ).toBe(true)
    expect(entries.invalid.some((l) => l.includes('forbiddenModes[2]'))).toBe(true)
  })

  it('全合法时保留已给键；别名与大小写归一；空对象返回 undefined', () => {
    expect(normalizeRestrictions({})).toEqual({ restrictions: undefined, invalid: [] })
    expect(normalizeRestrictions({ forbiddenModes: [] })).toEqual({
      restrictions: { forbiddenModes: [] },
      invalid: [],
    })
    expect(
      normalizeRestrictions({
        forbiddenModes: [' BYPASS ', 'Acceptedits'],
        maxAllowedMode: 'Auto',
      }),
    ).toEqual({
      restrictions: {
        forbiddenModes: ['bypassPermissions', 'acceptEdits'],
        maxAllowedMode: 'auto',
      },
      invalid: [],
    })
    // 幂等
    const once = normalizeRestrictions({ forbiddenModes: ['bypass'], maxAllowedMode: 'PLAN' })
    expect(normalizeRestrictions(once.restrictions).restrictions).toEqual(once.restrictions)
    expect(normalizeRestrictions(once.restrictions).invalid).toEqual([])
  })
})

describe('clampMode / narrowsWithin / widening / nextMode', () => {
  it('clampMode 无限制恒等；被禁或超顶时向下回落至最近允许档', () => {
    expect(clampMode('bypassPermissions')).toBe('bypassPermissions')
    expect(clampMode('auto', { maxAllowedMode: 'plan' })).toBe('plan')
    expect(clampMode('bypassPermissions', { forbiddenModes: ['bypassPermissions'] })).toBe('auto')
    expect(clampMode('acceptEdits', { forbiddenModes: ['acceptEdits', 'default'] })).toBe('plan')
    expect(clampMode('plan', { forbiddenModes: ['plan'] })).toBe('default')
    // 允许集为空 => 回落 'default'
    expect(clampMode('acceptEdits', { forbiddenModes: [...ALL_MODES] })).toBe('default')
  })

  it('clampMode 未知 desired 不向下搜，直接回落 allowed[0]', () => {
    expect(clampMode('weird' as never)).toBe('default')
    expect(clampMode('weird' as never, { forbiddenModes: ['default'] })).toBe('acceptEdits')
  })

  it('narrowsWithin 只放行同档 / plan / bypass 父档', () => {
    for (const m of ALL_MODES) {
      expect(narrowsWithin(m, m)).toBe(true)
      expect(narrowsWithin('plan', m)).toBe(true)
      expect(narrowsWithin(m, 'bypassPermissions')).toBe(true)
    }
    expect(narrowsWithin('acceptEdits', 'default')).toBe(false)
    expect(narrowsWithin('default', 'acceptEdits')).toBe(false)
    expect(narrowsWithin('auto', 'acceptEdits')).toBe(false)
    expect(narrowsWithin('bypassPermissions', 'plan')).toBe(false)
    expect(narrowsWithin('default', 'plan')).toBe(false)
  })

  it('wideningForbiddenEntries 识别别名与大小写中的最窄档', () => {
    expect(
      wideningForbiddenEntries(['Plan', 'PLAN', ' plan ', 'default', 'auto', 1, null]),
    ).toEqual(['Plan', 'PLAN', ' plan '])
    expect(wideningForbiddenEntries([])).toEqual([])
  })

  it('nextMode 按 MODE_CYCLE 滚动，循环回到首位', () => {
    expect(nextMode('default')).toBe('acceptEdits')
    expect(nextMode('acceptEdits')).toBe('plan')
    expect(nextMode('plan')).toBe('auto')
    expect(nextMode('auto')).toBe('default')
  })

  it('nextMode 限制剔除中间档后跳过；禁止当前档时 clamp 后前进一步', () => {
    expect(nextMode('default', { forbiddenModes: ['acceptEdits'] })).toBe('plan')
    expect(nextMode('plan', { maxAllowedMode: 'auto' })).toBe('auto')
    // plan 被禁，current=plan 不在 cycle => clamp(plan)=default => 下一项 acceptEdits
    expect(nextMode('plan', { forbiddenModes: ['plan'] })).toBe('acceptEdits')
    // maxAllowedMode default 仍放行 plan（层级最窄），cycle=[default, plan]
    expect(nextMode('default', { maxAllowedMode: 'default' })).toBe('plan')
    // 只剩一个可循环档 => 恒返回它（且 off-cycle 的 current 经 clamp 后落到该档）
    expect(nextMode('plan', { maxAllowedMode: 'plan' })).toBe('plan')
    expect(nextMode('default', { maxAllowedMode: 'plan' })).toBe('plan')
  })

  it('nextMode 遇到轮外合法档 bypassPermissions 时落到 cycle 的下一项', () => {
    expect(nextMode('bypassPermissions')).toBe('default')
    expect(nextMode('bypassPermissions', { forbiddenModes: ['default'] })).toBe('acceptEdits')
    expect(nextMode('bypassPermissions', { maxAllowedMode: 'acceptEdits' })).toBe('plan')
    // cycle 为空时返回 current
    expect(nextMode('bypassPermissions', { forbiddenModes: [...MODE_CYCLE] })).toBe(
      'bypassPermissions',
    )
    expect(PERMISSION_MODE_HIERARCHY[0]).toBe('plan')
  })
})
