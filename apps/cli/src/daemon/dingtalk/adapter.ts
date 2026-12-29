import type { DingtalkApi } from './api.js'
import type { DingtalkConfig, DingtalkMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { startDingtalkWs } from './ws-client.js'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import {
  ChannelSendError,
  formatApprovalCardText,
  resolveOutboundTargets,
  type ApprovalCard,
} from '../channel-outbound.js'

export interface DingtalkAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
  handleApprovalCommand?: (text: string) => string | null | Promise<string | null>
}

export interface DingtalkAdapter {
  readonly channel: 'dingtalk'
  start(): () => void
  handleMessage(msg: DingtalkMessage): Promise<void>
  isAllowed(staffId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
  sendApprovalCard(card: ApprovalCard, target?: string): Promise<string[]>
}

export function createDingtalkAdapter(
  config: DingtalkConfig,
  api: DingtalkApi,
  deps: DingtalkAdapterDeps,
): DingtalkAdapter {
  const allowed = new Set(config.allowedStaffIds)
  // 钉钉的持久 id 是 staffId，但主动发送要用每条入站消息附带的 sessionWebhook。
  // 记住每个发送者最近的 webhook；没有入站记录的发送者无法主动发。
  const webhooks = new Map<string, string>()
  let stopWs: (() => void) | null = null

  async function handleMessage(msg: DingtalkMessage): Promise<void> {
    if (msg.sessionWebhook) webhooks.set(msg.staffId, msg.sessionWebhook)
    await handleChannelMessage({
      channel: 'dingtalk',
      externalId: msg.staffId,
      text: msg.text,
      allowed,
      rateLimiter: deps.rateLimiter,
      sm: deps.sm,
      getOrCreateWorker: deps.getOrCreateWorker,
      cwd: deps.cwd,
      provider: deps.provider,
      model: deps.model,
      // 钉钉回发走每条消息自带的 sessionWebhook（非持久 userId 路由）
      runCrsiCommand: deps.runCrsiCommand,
      handleApprovalCommand: deps.handleApprovalCommand,
      sendText: async (_staffId, text) => {
        await api.reply(msg.sessionWebhook, text)
      },
      maxLen: 2000,
      logPrefix: '[dingtalk]',
    })
  }

  return {
    channel: 'dingtalk',
    handleMessage,
    isAllowed: (staffId) => allowed.has(staffId),
    async sendMessage(text, target) {
      const targets = resolveOutboundTargets(allowed, target)
      if (target !== undefined) {
        const webhook = webhooks.get(target)
        if (!webhook) {
          throw new ChannelSendError(
            'no-session-webhook',
            'no active session webhook for target (wait for an inbound message)',
          )
        }
        try {
          await api.reply(webhook, text)
        } catch (err) {
          throw new ChannelSendError(
            'send-failed',
            err instanceof Error ? err.message : String(err),
          )
        }
        return [target]
      }
      const sendable = targets.filter((id) => webhooks.has(id))
      if (sendable.length === 0) {
        throw new ChannelSendError(
          'no-session-webhook',
          'no active session webhooks (wait for an inbound message)',
        )
      }
      const delivered: string[] = []
      for (const id of sendable) {
        try {
          await api.reply(webhooks.get(id)!, text)
        } catch (err) {
          throw new ChannelSendError(
            'send-failed',
            err instanceof Error ? err.message : String(err),
          )
        }
        delivered.push(id)
      }
      return delivered
    },
    async sendApprovalCard(card, target) {
      const targets = resolveOutboundTargets(allowed, target)
      const cardPayload = { title: card.title, text: formatApprovalCardText(card) }
      if (target !== undefined) {
        const webhook = webhooks.get(target)
        if (!webhook) {
          throw new ChannelSendError(
            'no-session-webhook',
            'no active session webhook for target (wait for an inbound message)',
          )
        }
        try {
          await api.replyCard(webhook, cardPayload)
        } catch (err) {
          throw new ChannelSendError(
            'send-failed',
            err instanceof Error ? err.message : String(err),
          )
        }
        return [target]
      }
      const sendable = targets.filter((id) => webhooks.has(id))
      if (sendable.length === 0) {
        throw new ChannelSendError(
          'no-session-webhook',
          'no active session webhooks (wait for an inbound message)',
        )
      }
      const delivered: string[] = []
      for (const id of sendable) {
        try {
          await api.replyCard(webhooks.get(id)!, cardPayload)
        } catch (err) {
          throw new ChannelSendError(
            'send-failed',
            err instanceof Error ? err.message : String(err),
          )
        }
        delivered.push(id)
      }
      return delivered
    },
    start() {
      if (stopWs) return stopWs
      stopWs = startDingtalkWs(api, handleMessage)
      return stopWs
    },
  }
}
