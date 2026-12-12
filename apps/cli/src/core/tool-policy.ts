import type { SessionEvent } from './session-log'

/**
 * 哪些工具在「同一次调用」的意义上可以安全重放。
 *
 * 与并发白名单是同一个判断：只读、不产生外部效果、重跑一次不会改变世界的调用。
 * 两处各写一份名单，迟早一处认得出、另一处认不出 —— 而这正是「以为没重放、
 * 其实重放了」的形状。运行时可并发的那一组工具，恰好就是这一组。
 *
 * 名单外的一切按**不可安全重放**处理：Bash、Write、Edit、Git、Agent、Task、
 * Memory、MCP 工具……它们可能已经产生效果，崩溃后不能自动再跑一次。
 */
export const REPLAY_SAFE_TOOLS: ReadonlySet<string> = new Set([
  'Read',
  'Glob',
  'Grep',
  'Diagnostics',
  'WebFetch',
  'WebSearch',
  'ListAgents',
  'ToolSearch',
])

export function isReplaySafeTool(name: string): boolean {
  return REPLAY_SAFE_TOOLS.has(name)
}

/**
 * 「同一次调用」的键。权限缓存用的是同一个键 —— 两处对「相同」的判断必须一致，
 * 否则缓存说相同、重放闸说不同（或反过来），其中一处就会放行它不该放行的调用。
 */
export function toolCallKey(name: string, input: Record<string, unknown>): string {
  return name + '|' + JSON.stringify(input, Object.keys(input).sort())
}

/**
 * 在账本里找一条**未结算**的同名同参 intent，返回它的 id。
 *
 * 未结算的三种形状都算：
 * - 只有 intent，没有结果（进程死在执行中间）；
 * - 结果是 `unknown`（恢复时补的，或工具自己报的不确定）；
 * - 结果被带崩溃打断、读侧只剩半截（`open()` 已经丢掉那一行）。
 *
 * 已结算的不算：有确定结果（success / failure），或操作者已经做过一次
 * `tool/reconcile`（人工核对并同意重放）。
 */
export function findUnresolvedReplay(
  events: readonly SessionEvent[],
  name: string,
  input: Record<string, unknown>,
): string | undefined {
  const settled = new Set<string>()
  const reconciled = new Set<string>()

  for (const e of events) {
    if (e.type === 'tool/result') {
      // 旧 JSONL 没有 `outcome`：那是 upgrade 前写下的确定结果，按已结算处理。
      if (e.result?.outcome !== 'unknown') settled.add(e.id)
    } else if (e.type === 'tool/reconcile') {
      reconciled.add(e.id)
    } else if (e.type === 'tool/outcome') {
      // 子代理/workflow 的结算：不在投影里，但同样是「这条调用有结果了」。
      if (e.outcome !== 'unknown') settled.add(e.id)
    } else if (e.type === 'user/message' && Array.isArray(e.message.content)) {
      // 多块消息里的 tool_result 不拆事件，但它同样是「这条调用有结果了」。
      for (const b of e.message.content) {
        if (b.type === 'tool_result') settled.add(b.tool_use_id)
      }
    }
  }

  const key = toolCallKey(name, input)
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!
    if (e.type !== 'tool/intent') continue
    if (e.id === undefined) continue
    if (toolCallKey(e.name, e.input) !== key) continue
    if (settled.has(e.id) || reconciled.has(e.id)) continue
    return e.id
  }
  return undefined
}
