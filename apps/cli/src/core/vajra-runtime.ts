/**
 * Vajra-Hṛdaya 的统一装配根（CLI 与 daemon 共用）。
 *
 * 此前两入口各接各的：CLI 在 `index.tsx` 手工 `new Context()` + mount，daemon 只用
 * `createToolRegistry()` 的默认上下文（只有 credentials），会话能力靠 engine setter
 * 另行注入。于是 Vajra 在内核层面齐全，在生产里却只是局部 DI。
 *
 * 本模块把「根上下文里有什么」收成一份：
 * - credentials（调用方给：CLI 取项目+用户级、daemon 取用户级防跨会话泄漏）
 * - constitution（同一只 ConstitutionLoader 同时供 Vajra 对齐门与引擎工具闸门）
 * - tools（作为 Vajra Service 挂载，声明的 align 原则在挂载前过对齐门）
 * - 根上的 skills / llm 缝（CLI 单会话）
 * - 按会话的 scope（daemon 多会话）：子作用域继承根，按需挂会话级 skills/llm，
 *   会话释放时 `releaseScope` 连同 effect 一起撤销。
 *
 * 生命周期事件也走内核的 serial 事件契约：`session/start`、`session/end` 由
 * 运行时派发，监听者负责真正的钩子执行与提示重建 —— 事件是生产主路径，不是测试专用。
 */

import { Context } from '../vajra'
import type { Disposer } from '../vajra'
import type { CredentialMaskingConfig, ToolDefinition } from '../shared'
import type { Skills } from '../skills/seam'
import { mountSkills } from '../skills/seam'
import type { Llm } from '../providers/llm'
import { mountLlm } from '../providers/llm'
import { loadUserCredentialMaskingConfig } from '../config/loader'
import { ConstitutionLoader } from './constitution-loader'
import { createConstitution, mountConstitution } from './constitution-seam'
import { createToolRegistry } from '../tools'

export interface SessionLifecycleEvent {
  sessionId: string
}

declare module '../vajra/events' {
  interface EventMap {
    'session/start': { mode: 'serial'; in: SessionLifecycleEvent }
    'session/end': { mode: 'serial'; in: SessionLifecycleEvent }
  }
}

export interface VajraRuntimeOptions {
  /** 未给时取用户级掩码策略（fail-closed 默认）。 */
  credentials?: CredentialMaskingConfig
  /** 未给时新建默认 loader；两入口共用这一只与引擎的工具闸门。 */
  constitutionLoader?: ConstitutionLoader
}

export interface VajraSessionSeams {
  skills?: Skills
  llm?: Llm
}

export interface VajraRuntime {
  readonly context: Context
  readonly tools: Map<string, ToolDefinition>
  readonly constitutionLoader: ConstitutionLoader
  mountSkills(skills: Skills): Disposer
  mountLlm(llm: Llm): Disposer
  /** 打开（或重建）按会话 id 的 Vajra 子作用域，并挂上会话级 skills/llm 缝。 */
  openSession(sessionId: string, seams?: VajraSessionSeams): Context
  getSession(sessionId: string): Context | undefined
  emitSessionStart(sessionId: string): Promise<unknown[]>
  emitSessionEnd(sessionId: string): Promise<unknown[]>
  /** 释放会话子作用域（dispose 其 effect 并移除 scope）；返回是否存在。 */
  releaseSession(sessionId: string): boolean
  dispose(): void
}

export function createVajraRuntime(options: VajraRuntimeOptions = {}): VajraRuntime {
  const context = new Context()
  const credentials = options.credentials ?? loadUserCredentialMaskingConfig()
  const constitutionLoader = options.constitutionLoader ?? new ConstitutionLoader()
  const sessions = new Map<string, Context>()

  // credentials 与 constitution 先就位：后面工具 Service 的 align 声明在挂载前
  // 就要向 constitution 缝求证，顺序反了会让对齐门拿到 undefined（静默放行）。
  context.effect(() => context.provide('credentials', credentials))
  context.effect(() => mountConstitution(context, createConstitution(constitutionLoader)))

  const tools = createToolRegistry(context)

  const runtime: VajraRuntime = {
    context,
    tools,
    constitutionLoader,
    mountSkills(skills) {
      return context.effect(() => mountSkills(context, skills))
    },
    mountLlm(llm) {
      return context.effect(() => mountLlm(context, llm))
    },
    openSession(sessionId, seams = {}) {
      if (sessions.has(sessionId)) runtime.releaseSession(sessionId)
      const child = context.scope(sessionId)
      sessions.set(sessionId, child)
      if (seams.skills) child.effect(() => mountSkills(child, seams.skills!))
      if (seams.llm) child.effect(() => mountLlm(child, seams.llm!))
      return child
    },
    getSession(sessionId) {
      return sessions.get(sessionId)
    },
    async emitSessionStart(sessionId) {
      const target = sessions.get(sessionId) ?? context
      return target.serial('session/start', { sessionId })
    },
    async emitSessionEnd(sessionId) {
      const target = sessions.get(sessionId)
      if (!target) return []
      return target.serial('session/end', { sessionId })
    },
    releaseSession(sessionId) {
      if (!sessions.delete(sessionId)) return false
      return context.releaseScope(sessionId)
    },
    dispose() {
      for (const sessionId of [...sessions.keys()]) {
        try {
          runtime.releaseSession(sessionId)
        } catch {
          // 释放一个坏作用域不能挡住其余作用域与根的析构。
        }
      }
      context.dispose()
    },
  }
  return runtime
}
