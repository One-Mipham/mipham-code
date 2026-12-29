// apps/cli/src/daemon/channel-approval.ts — 渠道审批卡片 broker
//
// 引擎的 `approvalPrompter` 在 daemon 里需要一张「能被人回答的卡片」：把待审批
// 调用渲染成统一 `ApprovalCard`，经 `ChannelRegistry.sendApprovalCard` 广播到所有
// 已配置渠道，等待任一白名单用户回复 `/approve <id>` / `/deny <id>`（Slack 与
// Telegram 的按钮最终也转成同一组文本命令）。
//
// 安全边界与入站消息一致：渠道适配器只在白名单通过后才会把文本/回调交给本模块；
// 本模块本身不扩大信任面。没有渠道、全部投递失败或超时一律 `deny`（fail-closed）。

import { randomUUID } from 'node:crypto'
import type { ApprovalChoice, ApprovalRequest } from '../core/approval-prompt'
import type { ApprovalCard } from './channel-outbound'

/** 默认审批等待上限：5 分钟；超时按拒绝处理，不挂死回合。 */
export const DEFAULT_CHANNEL_APPROVAL_TIMEOUT_MS = 5 * 60_000

/** 审批 broker 所需的最小出站注册表面（与 `ChannelRegistry` 结构兼容）。 */
export interface ChannelApprovalRegistry {
  list(): string[]
  sendApprovalCard(
    channel: string,
    card: ApprovalCard,
    target?: string,
  ): Promise<{ delivered: string[] }>
}

export interface ChannelApprovalBrokerDeps {
  registry: ChannelApprovalRegistry
  timeoutMs?: number
  generateId?: () => string
  /** 投递失败观测点；默认静默（心跳/审批都不应因某个渠道掉线而刷屏）。 */
  onError?: (err: unknown) => void
}

export interface ChannelApprovalBroker {
  /** 作为引擎 `ApprovalPrompter` 使用：广播卡片并等待回答。 */
  request(request: ApprovalRequest): Promise<ApprovalChoice>
  /** 直接裁决一个待审批（供平台回调复用）。不存在/已处理返回 false。 */
  resolve(id: string, choice: ApprovalChoice): boolean
  /** 处理 `/approve <id> [always]` / `/deny <id>`；非审批命令返回 null。 */
  handleCommand(text: string): string | null
  pendingCount(): number
  /** 进程关闭时拒绝所有在途审批并清理定时器。 */
  close(): void
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function describeInput(input: Record<string, unknown>): string {
  if (typeof input.command === 'string') return `$ ${input.command}`
  if (typeof input.file_path === 'string') return input.file_path
  try {
    return JSON.stringify(input)
  } catch {
    return ''
  }
}

/** 把引擎的 ApprovalRequest 渲染成跨渠道可读的审批卡片。 */
export function buildApprovalCard(id: string, request: ApprovalRequest): ApprovalCard {
  const detail = truncate(describeInput(request.input), 500)
  const lines = [
    `工具：${request.tool}`,
    `模式：${request.mode} · 原因：${request.reason}`,
    ...(detail ? [`内容：${detail}`] : []),
    ...(request.cwd ? [`目录：${request.cwd}`] : []),
    ...(request.rule ? [`始终允许规则：${request.rule}`] : []),
  ]
  return {
    id,
    title: '🔐 权限审批请求',
    text: lines.join('\n'),
    ...(request.rule ? { allowAlways: true } : {}),
  }
}

const APPROVAL_COMMAND = /^\/(approve|deny)(?:\s+(.*))?$/i
const USAGE = '用法：/approve <审批编号> [always] 或 /deny <审批编号>'

export function createChannelApprovalBroker(
  deps: ChannelApprovalBrokerDeps,
): ChannelApprovalBroker {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CHANNEL_APPROVAL_TIMEOUT_MS
  const generateId = deps.generateId ?? (() => `ap-${randomUUID().slice(0, 8)}`)
  const pending = new Map<string, (choice: ApprovalChoice) => void>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  function nextId(): string {
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = generateId()
      if (id && !pending.has(id)) return id
    }
    return `${generateId()}-${pending.size}`
  }

  function finish(id: string, choice: ApprovalChoice): boolean {
    const resolver = pending.get(id)
    if (!resolver) return false
    pending.delete(id)
    const timer = timers.get(id)
    if (timer) clearTimeout(timer)
    timers.delete(id)
    resolver(choice)
    return true
  }

  return {
    request(request) {
      return new Promise<ApprovalChoice>((resolve) => {
        const channels = deps.registry.list()
        if (channels.length === 0) {
          resolve('deny')
          return
        }
        const id = nextId()
        const card = buildApprovalCard(id, request)

        pending.set(id, resolve)
        const timer = setTimeout(() => {
          finish(id, 'deny')
        }, timeoutMs)
        ;(timer as { unref?: () => void }).unref?.()
        timers.set(id, timer)

        void Promise.allSettled(
          channels.map((channel) => deps.registry.sendApprovalCard(channel, card)),
        ).then((results) => {
          let delivered = false
          for (const result of results) {
            if (result.status === 'fulfilled' && result.value.delivered.length > 0) {
              delivered = true
            } else if (result.status === 'rejected') {
              deps.onError?.(result.reason)
            }
          }
          if (!delivered) finish(id, 'deny')
        })
      })
    },

    resolve(id, choice) {
      return finish(id, choice)
    },

    handleCommand(text) {
      const match = APPROVAL_COMMAND.exec(text.trim())
      if (!match) return null
      const verb = match[1]!.toLowerCase()
      const args = (match[2] ?? '').trim().split(/\s+/).filter(Boolean)
      if (args.length === 0) return USAGE
      if (args.length > 2) return USAGE
      if (args.length === 2 && (verb !== 'approve' || args[1]!.toLowerCase() !== 'always')) {
        return USAGE
      }
      const id = args[0]!.replace(/^`|`$/g, '')
      const choice: ApprovalChoice =
        verb === 'deny' ? 'deny' : args.length === 2 ? 'allow-always' : 'allow-once'
      if (!finish(id, choice)) return `⚠️ 审批 ${id} 不存在或已处理。`
      if (choice === 'deny') return `⛔ 已拒绝审批 ${id}。`
      if (choice === 'allow-always') return `✅ 已始终允许审批 ${id}。`
      return `✅ 已批准审批 ${id}（仅本次）。`
    },

    pendingCount() {
      return pending.size
    },

    close() {
      for (const id of [...pending.keys()]) finish(id, 'deny')
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}
