import type { TelegramApi } from './api.js'
import type { TelegramConfig, TelegramMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import { ChannelSendError, resolveOutboundTargets } from '../channel-outbound.js'
import { startTelegramPoller } from './poller.js'

export interface TelegramAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
}

export interface TelegramAdapter {
  readonly channel: 'telegram'
  start(): () => void
  handleMessage(msg: TelegramMessage): Promise<void>
  isAllowed(chatId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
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
      sendText: (id, t) => api.sendText(id, t),
      maxLen: 4096,
      logPrefix: '[telegram]',
    })
  }

  return {
    channel: 'telegram',
    handleMessage,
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
    start() {
      if (stopPoller) return stopPoller
      stopPoller = startTelegramPoller(api, handleMessage)
      return stopPoller
    },
  }
}
