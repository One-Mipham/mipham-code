import type { EventsOfMode } from './events'
import { TOOL_SERVICE } from './service'
import type { Service, Mounted, ServiceStatus } from './service'
import type { Constitution } from './constitution'
import { CONSTITUTION_KEY } from './constitution'

export type Disposer = () => void

type Listener = (...args: any[]) => any

export class Context {
  private services = new Map<string, unknown>()
  private effects: Disposer[] = []
  private listeners = new Map<string, Listener[]>()
  private waiters: Array<() => boolean> = []
  private scopes = new Map<unknown, Context>()
  private allowToolProvide = false
  readonly parent?: Context

  constructor(parent?: Context) {
    this.parent = parent
  }

  provide<T>(key: string, value: T): Disposer {
    if (key === CONSTITUTION_KEY && this.has(key)) {
      throw new Error('对齐缝不可覆盖：constitution 已挂载（禁止遮蔽或替换）')
    }
    if (key.startsWith('tool:') && !this.allowToolProvide) {
      throw new Error(`工具键 "${key}" 只能经 Vajra 工具服务（toolService）提供`)
    }
    this.services.set(key, value)
    this.flushWaiters()
    return () => {
      if (this.services.get(key) === value) this.services.delete(key)
    }
  }

  private flushWaiters(): void {
    this.waiters = this.waiters.filter((w) => !w())
  }

  mount(service: Service): Mounted {
    const keys = service.inject ?? []
    let status: ServiceStatus = 'inactive'
    let error: Error | undefined
    let disposer: Disposer = () => {}
    let applied = false
    let disposed = false
    let effectSnapshot = -1

    const tryApply = (): boolean => {
      if (applied) return true
      if (!keys.every((k) => this.has(k))) return false
      applied = true
      status = 'loading'
      // 对齐缝：挂载前向 constitution 求证声明的原则 id，全部已知才放行。
      // fail-closed：声明了对齐要求但 constitution 缺席时不能静默放行。
      const align = service.align
      if (align && align.length > 0) {
        const constitution = this.get<Constitution>(CONSTITUTION_KEY)
        if (!constitution) {
          error = new Error('对齐缝不可用：服务声明了 align 但未挂载 constitution')
          status = 'failed'
          return true
        }
        const { violations } = constitution.check(align)
        if (violations.length > 0) {
          error = new Error(`对齐违例：${violations.join(', ')}`)
          status = 'failed'
          return true
        }
      }
      effectSnapshot = this.effects.length
      const previousAllowToolProvide = this.allowToolProvide
      this.allowToolProvide = service[TOOL_SERVICE] === true
      try {
        disposer = service.apply(this) ?? (() => {})
        status = 'active'
      } catch (e) {
        error = e as Error
        status = 'failed'
      } finally {
        this.allowToolProvide = previousAllowToolProvide
      }
      return true
    }

    const waiter = (): boolean => {
      if (disposed) {
        this.waiters = this.waiters.filter((w) => w !== waiter)
        return true
      }
      if (!tryApply()) return false
      this.waiters = this.waiters.filter((w) => w !== waiter)
      return true
    }

    if (!tryApply()) {
      this.waiters.push(waiter)
    }

    const controller = new AbortController()
    const mounted: Mounted = {
      dispose: () => {
        disposed = true
        // Abort synchronously when unloading starts, before effects unwind, so
        // in-flight work sees the stop before its teardown runs.
        controller.abort()
        this.waiters = this.waiters.filter((w) => w !== waiter)
        if (status === 'active') {
          status = 'unloading'
          disposer()
        }
        if (effectSnapshot >= 0) {
          while (this.effects.length > effectSnapshot) {
            this.effects.pop()!()
          }
        }
      },
      status: () => status,
      get isLive() {
        return !disposed
      },
      get isReady() {
        return status === 'active' && !disposed
      },
      get isDisposed() {
        return disposed
      },
      signal: controller.signal,
    }
    Object.defineProperty(mounted, 'error', { get: () => error })
    return mounted
  }

  /**
   * Mount a service — alias for `mount()`, matching Cordis's `ctx.use()`
   * naming. Both return the same `Mounted` handle.
   */
  use(service: Service): Mounted {
    return this.mount(service)
  }

  get<T>(key: string): T | undefined {
    return (this.services.get(key) as T | undefined) ?? this.parent?.get<T>(key)
  }

  has(key: string): boolean {
    return this.services.has(key) || (this.parent?.has(key) ?? false)
  }

  keys(): string[] {
    return [...this.services.keys()]
  }

  /** 枚举本层 + 父层所有键（local 遮蔽 parent，去重）。 */
  keysRecursive(): string[] {
    const seen = new Set<string>(this.keys())
    for (const k of this.parent?.keysRecursive() ?? []) seen.add(k)
    return [...seen]
  }

  scope(key: unknown): Context {
    let child = this.scopes.get(key)
    if (!child) {
      child = new Context(this)
      this.scopes.set(key, child)
    }
    return child
  }

  /** 释放并移除一个作用域：先摘掉缓存再 dispose，使释放后的同 key scope 拿到全新子层。 */
  releaseScope(key: unknown): boolean {
    const child = this.scopes.get(key)
    if (!child) return false
    this.scopes.delete(key)
    child.dispose()
    return true
  }

  effect(fn: () => Disposer | void): Disposer {
    const d = fn() ?? (() => {})
    let disposed = false
    const dispose = () => {
      if (disposed) return
      disposed = true
      d()
    }
    this.effects.push(dispose)
    return dispose
  }

  on(event: string, fn: Listener): Disposer {
    const ls = this.listeners.get(event) ?? []
    ls.push(fn)
    this.listeners.set(event, ls)
    return () => {
      const cur = this.listeners.get(event)
      if (cur)
        this.listeners.set(
          event,
          cur.filter((l) => l !== fn),
        )
    }
  }

  emit(event: EventsOfMode<'emit'>, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) fn(...args)
  }

  async waterfall<T>(event: EventsOfMode<'waterfall'>, value: T, ...args: unknown[]): Promise<T> {
    const ls = this.listeners.get(event) ?? []
    const run = async (i: number, v: T): Promise<T> => {
      if (i >= ls.length) return v
      const next = async (nextVal?: T) => run(i + 1, nextVal === undefined ? v : nextVal)
      return (await ls[i]!(v, ...args, next)) as T
    }
    return run(0, value)
  }

  async parallel(event: EventsOfMode<'parallel'>, ...args: unknown[]): Promise<unknown[]> {
    return Promise.all((this.listeners.get(event) ?? []).map((fn) => fn(...args)))
  }

  async serial(event: EventsOfMode<'serial'>, ...args: unknown[]): Promise<unknown[]> {
    const out: unknown[] = []
    for (const fn of this.listeners.get(event) ?? []) {
      const result = await fn(...args)
      if (result !== undefined) out.push(result)
    }
    return out
  }

  dispose(): void {
    const errors: unknown[] = []
    for (const child of this.scopes.values()) {
      try {
        child.dispose()
      } catch (e) {
        errors.push(e)
      }
    }
    this.scopes.clear()
    while (this.effects.length) {
      try {
        this.effects.pop()!()
      } catch (e) {
        errors.push(e)
      }
    }
    this.services.clear()
    this.listeners.clear()
    if (errors.length) throw new AggregateError(errors)
  }
}
