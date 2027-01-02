/**
 * CRSI ↔ Vajra-Hṛdaya 事件桥（可释放 Service）。
 *
 * 此前 CRSI 的 session/tool 学习是引擎直接回调：`executeTool` 直接调
 * `runPostToolUseGate` 与 `EffectivenessTracker.recordApplication`，
 * 回合结束直接调 `AutoMemoryEngine.analyzeTurn/persist`。这让 CRSI 成为引擎内部
 * 的硬编码分支，而非 Vajra 之上可挂载、可释放的一等服务。
 *
 * 现在引擎只派发 Vajra serial 事件（`turn/complete` / `tool/after`），CRSI 作为
 * 一个声明 align 的 Service 挂到 Context 上订阅这些事件；服务释放时所有订阅一并
 * 撤销。session/end 也由同一服务收口 finalize。
 */

import type { Context, Service } from '../vajra'
import type { ToolCallRecord } from './auto-memory'
import type { ToolGateDeps } from './tool-gate'
import { runPostToolUseGate } from './tool-gate'

export const CRSI_SERVICE_KEY = 'crsi-service'

export interface CrsiTurnCompleteEvent {
  sessionId: string
  userMessage: string
  assistantContent: string
  toolCalls: ToolCallRecord[]
  modelProvider: string
  modelId: string
  turnDurationMs: number
}

export interface CrsiToolAfterEvent {
  sessionId: string
  toolName: string
  params: Record<string, unknown>
  success: boolean
  error?: string
  /** 本次调用命中的 CRSI 规则 id（来自 PreToolUse 规则注入的 warning）。 */
  ruleIds?: string[]
  source?: 'engine' | 'sub-agent'
}

declare module '../vajra/events' {
  interface EventMap {
    'turn/complete': { mode: 'serial'; in: CrsiTurnCompleteEvent }
    'tool/after': { mode: 'serial'; in: CrsiToolAfterEvent }
  }
}

export interface CrsiAutoMemorySink {
  analyzeTurn(params: CrsiTurnCompleteEvent): unknown
  persist(reflection: unknown): void
  finalizeSession(): void
}

export interface CrsiEffectivenessSink {
  recordApplication(ruleId: string, success: boolean, meta?: { error?: string }): void
  persist(): void
}

export interface CrsiServiceDeps {
  autoMemory: () => CrsiAutoMemorySink
  effectivenessTracker: () => CrsiEffectivenessSink
  gate: () => Pick<ToolGateDeps, 'constitution' | 'recordErrorSignature'>
}

export interface CrsiServiceHandle {
  /** 幂等收口：写会话总结并刷新规则有效性（session/end 与退出兜底共用一次）。 */
  finalizeSession(): void
  /** 主动释放监听与 Service 键。 */
  dispose(): void
}

/** 把 CRSI 订阅封装成 Vajra Service（声明 align，挂载前过对齐门）。 */
export function createCrsiService(deps: CrsiServiceDeps): Service {
  let finalized = false
  const finalizeSession = (): void => {
    if (finalized) return
    finalized = true
    try {
      deps.autoMemory().finalizeSession()
    } catch {
      // CRSI closeout is non-critical — must never block session exit.
    }
  }

  return {
    align: ['never-fabricate', 'respect-permissions', 'persist-crsi-learning'],
    apply(ctx) {
      let disposed = false
      let disposeKey: () => void = () => {}

      const disposeTurn = ctx.on('turn/complete', (raw) => {
        const event = raw as CrsiTurnCompleteEvent
        try {
          const autoMemory = deps.autoMemory()
          const reflection = autoMemory.analyzeTurn({
            sessionId: event.sessionId,
            userMessage: event.userMessage,
            assistantContent: event.assistantContent,
            toolCalls: event.toolCalls,
            modelProvider: event.modelProvider,
            modelId: event.modelId,
            turnDurationMs: event.turnDurationMs,
          })
          autoMemory.persist(reflection)
        } catch {
          // Reflection is non-critical — failures must not break the main loop.
        }
      })

      const disposeTool = ctx.on('tool/after', (raw) => {
        const event = raw as CrsiToolAfterEvent
        if (!event.success) {
          try {
            runPostToolUseGate(
              event.toolName,
              event.params,
              event.error || 'tool failed',
              deps.gate(),
            )
          } catch {
            // Post-tool hook failures never block the tool result.
          }
        }
        if (event.ruleIds && event.ruleIds.length > 0) {
          try {
            const tracker = deps.effectivenessTracker()
            for (const ruleId of event.ruleIds) {
              tracker.recordApplication(ruleId, event.success, { error: event.error })
            }
            tracker.persist()
          } catch {
            // Effectiveness tracking is non-critical.
          }
        }
      })

      const disposeEnd = ctx.on('session/end', () => {
        finalizeSession()
      })

      const cleanup = (): void => {
        if (disposed) return
        disposed = true
        disposeTurn()
        disposeTool()
        disposeEnd()
        disposeKey()
      }

      const handle: CrsiServiceHandle = {
        finalizeSession,
        dispose: cleanup,
      }
      disposeKey = ctx.provide(CRSI_SERVICE_KEY, handle)
      return cleanup
    },
  }
}

/** 通过 Vajra serial 事件派发回合完成；服务缺席/失败都不影响主循环。 */
export async function emitCrsiTurnComplete(
  ctx: Context,
  event: CrsiTurnCompleteEvent,
): Promise<void> {
  try {
    await ctx.serial('turn/complete', event)
  } catch {
    // Non-critical learning path.
  }
}

/** 通过 Vajra serial 事件派发工具后置事件（失败学 + 规则有效性）。 */
export async function emitCrsiToolAfter(ctx: Context, event: CrsiToolAfterEvent): Promise<void> {
  try {
    await ctx.serial('tool/after', event)
  } catch {
    // Non-critical learning path.
  }
}
