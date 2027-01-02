import type { Context } from './context'
import type { Disposer } from './context'

/** 仅由内核工具服务（toolService）携带：允许 apply 期间提供 `tool:` 键。 */
export const TOOL_SERVICE: unique symbol = Symbol('vajra.tool-service')

export interface Service {
  inject?: string[]
  /** 声明遵守的宪法原则 id（对齐缝）。挂载前内核校验这些 id 均为已知原则，否则拒绝挂载。 */
  align?: string[]
  readonly [TOOL_SERVICE]?: boolean
  apply(ctx: Context): void | Disposer
}

export type ServiceStatus = 'inactive' | 'loading' | 'active' | 'unloading' | 'failed'

export interface Mounted {
  dispose(): void
  status(): ServiceStatus
  readonly error?: Error
  /** True from mount until `dispose()` is called. */
  readonly isLive: boolean
  /** True while the service is active and has not begun unloading. */
  readonly isReady: boolean
  /** True once `dispose()` has been called. */
  readonly isDisposed: boolean
  /**
   * Aborted synchronously when `dispose()` starts (unloading). Services and
   * callers can pass it to in-flight work so it stops before effects unwind.
   */
  readonly signal: AbortSignal
}
