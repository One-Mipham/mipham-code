import type { WecomApi } from './api.js'
import type { WecomConfig, WecomMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { startWecomWs } from './ws-client.js'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import { ChannelSendError, resolveOutboundTargets } from '../channel-outbound.js'

export interface WecomAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
}

export interface WecomAdapter {
  readonly channel: 'wecom'
  start(): () => void
  handleMessage(msg: WecomMessage): Promise<void>
  isAllowed(userId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
}

export function createWecomAdapter(
  config: WecomConfig,
  api: WecomApi,
  deps: WecomAdapterDeps,
): WecomAdapter {
  const allowed = new Set(config.allowedUserIds)
  let stopWs: (() => void) | null = null

  async function handleMessage(msg: WecomMessage): Promise<void> {
    await handleChannelMessage({
      channel: 'wecom',
      externalId: msg.userId,
      text: msg.text,
      allowed,
      rateLimiter: deps.rateLimiter,
      sm: deps.sm,
      getOrCreateWorker: deps.getOrCreateWorker,
      cwd: deps.cwd,
      provider: deps.provider,
      model: deps.model,
      runCrsiCommand: deps.runCrsiCommand,
      sendText: async (userId, text) => {
        api.respond(userId, text)
      },
      maxLen: 2048,
      logPrefix: '[wecom]',
    })
  }

  return {
    channel: 'wecom',
    handleMessage,
    isAllowed: (userId) => allowed.has(userId),
    async sendMessage(text, target) {
      const targets = resolveOutboundTargets(allowed, target)
      if (!api.isConnected()) {
        throw new ChannelSendError('not-connected', 'wecom websocket is not connected')
      }
      for (const id of targets) api.respond(id, text)
      return targets
    },
    start() {
      if (stopWs) return stopWs
      stopWs = startWecomWs(api, handleMessage)
      return stopWs
    },
  }
}
