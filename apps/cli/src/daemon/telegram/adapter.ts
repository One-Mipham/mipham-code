import type { TelegramApi } from './api.js'
import type { TelegramCallbackQuery, TelegramConfig, TelegramMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import {
  ChannelSendError,
  formatApprovalCardText,
  resolveOutboundTargets,
  type ApprovalCard,
} from '../channel-outbound.js'
import { startTelegramPoller } from './poller.js'

export interface TelegramAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
  handleApprovalCommand?: (text: string) => string | null | Promise<string | null>
}

export interface TelegramAdapter {
  readonly channel: 'telegram'
  start(): () => void
  handleMessage(msg: TelegramMessage): Promise<void>
  handleCallback(cb: TelegramCallbackQuery): Promise<void>
  isAllowed(chatId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
  sendApprovalCard(card: ApprovalCard, target?: string): Promise<string[]>
}

function approvalKeyboard(card: ApprovalCard): {
  inline_keyboard: Array<Array<Record<string, string>>>
} {
  const row = [
    { text: '✅ 批准', callback_data: `approval:${card.id}:approve` },
    { text: '⛔ 拒绝', callback_data: `approval:${card.id}:deny` },
  ]
  if (card.allowAlways) {
    row.push({ text: '♾️ 始终允许', callback_data: `approval:${card.id}:always` })
  }
  return { inline_keyboard: [row] }
}

export function createTelegramAdapter(
  config: TelegramConfig,
  api: TelegramApi,
  deps: TelegramAdapterDeps,
): TelegramAdapter {
  const allowed = new Set(config.allowedChatIds)
  let stopPoller: (() => void) | null = null

  async function handleMessage(msg: TelegramMessage): Promise<void> {
    await handleChannelMessage({
      channel: 'telegram',
      externalId: msg.chatId,
      text: msg.text,
      allowed,
      rateLimiter: deps.rateLimiter,
      sm: deps.sm,
      getOrCreateWorker: deps.getOrCreateWorker,
      cwd: deps.cwd,
      provider: deps.provider,
      model: deps.model,
      runCrsiCommand: deps.runCrsiCommand,
      handleApprovalCommand: deps.handleApprovalCommand,
      sendText: (id, t) => api.sendText(id, t),
      maxLen: 4096,
      logPrefix: '[telegram]',
    })
  }

  async function handleCallback(cb: TelegramCallbackQuery): Promise<void> {
    if (!allowed.has(cb.chatId)) return
    const match = /^approval:([^:]+):(approve|deny|always)$/.exec(cb.data)
    let reply: string | null = null
    if (match && deps.handleApprovalCommand) {
      const id = match[1]!
      const action = match[2]!
      const command =
        action === 'deny'
          ? `/deny ${id}`
          : action === 'always'
            ? `/approve ${id} always`
            : `/approve ${id}`
      reply = await deps.handleApprovalCommand(command)
    }
    try {
      await api.answerCallbackQuery?.(cb.id, reply ?? undefined)
    } catch {
      /* toast 失败不影响已处理的审批 */
    }
  }

  return {
    channel: 'telegram',
    handleMessage,
    handleCallback,
    isAllowed: (chatId) => allowed.has(chatId),
    async sendMessage(text, target) {
      const targets = resolveOutboundTargets(allowed, target)
      try {
        for (const id of targets) await api.sendText(id, text)
      } catch (err) {
        throw new ChannelSendError('send-failed', err instanceof Error ? err.message : String(err))
      }
      return targets
    },
    async sendApprovalCard(card, target) {
      const targets = resolveOutboundTargets(allowed, target)
      try {
        for (const id of targets) {
          await api.sendText(id, formatApprovalCardText(card), {
            reply_markup: approvalKeyboard(card),
          })
        }
      } catch (err) {
        throw new ChannelSendError('send-failed', err instanceof Error ? err.message : String(err))
      }
      return targets
    },
    start() {
      if (stopPoller) return stopPoller
      stopPoller = startTelegramPoller(api, handleMessage, { onCallback: handleCallback })
      return stopPoller
    },
  }
}
