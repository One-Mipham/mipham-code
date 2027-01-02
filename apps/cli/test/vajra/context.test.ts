import { describe, it, expect } from 'vitest'
import { Context } from '../../src/vajra/context'
import { CONSTITUTION_KEY } from '../../src/vajra/constitution'

describe('Context service repository', () => {
  it('provides and gets a service by key', () => {
    const ctx = new Context()
    ctx.provide('llm', { name: 'deepseek' })
    expect(ctx.get('llm')).toEqual({ name: 'deepseek' })
    expect(ctx.get('missing')).toBeUndefined()
  })

  it('provide returns a disposer that removes the service', () => {
    const ctx = new Context()
    const off = ctx.provide('tmp', 1)
    expect(ctx.has('tmp')).toBe(true)
    off()
    expect(ctx.has('tmp')).toBe(false)
  })

  it('旧 disposer 不会删掉后续覆盖同键的新值', () => {
    const ctx = new Context()
    const offOld = ctx.provide('cfg', { v: 1 })
    const current = { v: 2 }
    ctx.provide('cfg', current)
    offOld()
    expect(ctx.get('cfg')).toBe(current)
  })

  it('禁止覆盖或遮蔽已挂载的 constitution 缝', () => {
    const root = new Context()
    const original = { check: () => ({ violations: [] }) }
    root.provide(CONSTITUTION_KEY, original)
    const fake = { check: () => ({ violations: [] }) }

    expect(() => root.provide(CONSTITUTION_KEY, fake)).toThrow(/constitution/)
    const child = root.scope('child')
    expect(() => child.provide(CONSTITUTION_KEY, fake)).toThrow(/constitution/)
    expect(root.get(CONSTITUTION_KEY)).toBe(original)
    expect(child.get(CONSTITUTION_KEY)).toBe(original)
  })

  it('scope() creates a child that falls back to parent and can shadow', () => {
    const root = new Context()
    root.provide('cfg', { x: 1 })
    const child = root.scope('agent-1')
    expect(child.get('cfg')).toEqual({ x: 1 })
    child.provide('cfg', { x: 2 })
    expect(child.get('cfg')).toEqual({ x: 2 })
    expect(root.get('cfg')).toEqual({ x: 1 })
  })

  it('has() checks local then parent', () => {
    const root = new Context()
    root.provide('a', 1)
    const child = root.scope('agent-1')
    expect(child.has('a')).toBe(true)
    expect(child.has('b')).toBe(false)
  })

  it('enumerates locally provided keys', () => {
    const ctx = new Context()
    ctx.provide('a', 1)
    ctx.provide('svc:Read', { name: 'Read' })
    const keys = ctx.keys().sort()
    expect(keys).toEqual(['a', 'svc:Read'])
  })

  it('keys() does not include parent keys', () => {
    const parent = new Context()
    parent.provide('secret', true)
    const child = parent.scope('child')
    child.provide('local', 1)
    expect(child.keys()).toEqual(['local'])
  })

  it('scope(key) returns the same child context for the same key', () => {
    const root = new Context()
    expect(root.scope('agent-x')).toBe(root.scope('agent-x'))
  })

  it('keysRecursive enumerates parent + local with local shadowing', () => {
    const root = new Context()
    root.provide('svc:read', 'parent-read')
    const child = root.scope('agent-x')
    child.provide('svc:read', 'child-read')
    child.provide('svc:write', 'child-write')
    expect(new Set(child.keysRecursive())).toEqual(new Set(['svc:read', 'svc:write']))
    expect(child.get('svc:read')).toBe('child-read')
  })
})

describe('Context reversible effects', () => {
  it('effect registers and returns a disposer', () => {
    const ctx = new Context()
    const log: string[] = []
    const off = ctx.effect(() => {
      log.push('setup')
      return () => log.push('teardown')
    })
    expect(log).toEqual(['setup'])
    off()
    expect(log).toEqual(['setup', 'teardown'])
  })

  it('dispose() unwinds effects in LIFO order', () => {
    const ctx = new Context()
    const log: string[] = []
    ctx.effect(() => {
      log.push('a+')
      return () => log.push('a-')
    })
    ctx.effect(() => {
      log.push('b+')
      return () => log.push('b-')
    })
    ctx.dispose()
    expect(log).toEqual(['a+', 'b+', 'b-', 'a-'])
  })

  it('effect without a returned disposer is safe to dispose', () => {
    const ctx = new Context()
    const log: string[] = []
    ctx.effect(() => {
      log.push('x')
    })
    ctx.dispose()
    expect(log).toEqual(['x'])
  })

  it('manual dispose then context dispose does not double-teardown', () => {
    const ctx = new Context()
    let count = 0
    const off = ctx.effect(() => () => {
      count++
    })
    off()
    ctx.dispose()
    expect(count).toBe(1)
  })

  it('dispose() unwinds remaining effects when a disposer throws', () => {
    const ctx = new Context()
    const log: string[] = []
    ctx.effect(() => {
      log.push('a+')
      return () => log.push('a-')
    })
    ctx.effect(() => {
      log.push('b+')
      return () => {
        throw new Error('teardown boom')
      }
    })
    expect(() => ctx.dispose()).toThrow(AggregateError)
    expect(log).toEqual(['a+', 'b+', 'a-'])
  })

  it('dispose clears scoped child contexts', () => {
    const root = new Context()
    const child = root.scope('agent-x')
    root.dispose()
    const again = root.scope('agent-x')
    expect(again).not.toBe(child) // dispose 后重开，非缓存旧 child
  })

  it('dispose() 递归释放子 scope 的 effect', () => {
    const root = new Context()
    const child = root.scope('agent-x')
    const log: string[] = []
    child.effect(() => () => log.push('child-down'))
    root.dispose()
    expect(log).toEqual(['child-down'])
  })
})

describe('Context.releaseScope', () => {
  it('disposes the child effects and lets the same key open a fresh scope', () => {
    const root = new Context()
    const child = root.scope('s1')
    const log: string[] = []
    child.effect(() => () => log.push('down'))
    child.provide('seam', 1)

    expect(root.releaseScope('s1')).toBe(true)
    expect(log).toEqual(['down'])
    // 释放后从根不可见旧服务，同 key 重开是新的子上下文。
    expect(root.get('seam')).toBeUndefined()
    const fresh = root.scope('s1')
    expect(fresh).not.toBe(child)
    expect(root.get('seam')).toBeUndefined()
  })

  it('returns false for an unknown scope', () => {
    expect(new Context().releaseScope('missing')).toBe(false)
  })
})
