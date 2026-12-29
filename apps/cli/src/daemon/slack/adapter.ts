import type { SlackApi } from './api.js'
import type { SlackConfig, SlackMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { startSlackWs } from './ws-client.js'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import { ChannelSendError, resolveOutboundTargets } from '../channel-outbound.js'

export interface SlackAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
}

export interface SlackAdapter {
  readonly channel: 'slack'
  start(): () => void
  handleMessage(msg: SlackMessage): Promise<void>
  isAllowed(channelId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
}

export function createSlackAdapter(
  config: SlackConfig,
  api: SlackApi,
  deps: SlackAdapterDeps,
): SlackAdapter {
  const allowed = new Set(config.allowedChannelIds)
  let stopWs: (() => void) | null = null

  async function handleMessage(msg: SlackMessage): Promise<void> {
    await handleChannelMessage({
      channel: 'slack',
      externalId: msg.channelId,
      text: msg.text,
      allowed,
      rateLimiter: deps.rateLimiter,
      sm: deps.sm,
      getOrCreateWorker: deps.getOrCreateWorker,
      cwd: deps.cwd,
      provider: deps.provider,
      model: deps.model,
      runCrsiCommand: deps.runCrsiCommand,
      sendText: (channelId, text) => api.sendText(channelId, text, msg.threadTs),
      maxLen: 4000,
      logPrefix: '[slack]',
    })
  }

  return {
    channel: 'slack',
    handleMessage,
    isAllowed: (channelId) => allowed.has(channelId),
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
      if (stopWs) return stopWs
      stopWs = startSlackWs(api, handleMessage)
      return stopWs
    },
  }
}
