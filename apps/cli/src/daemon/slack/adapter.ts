import type { SlackApi } from './api.js'
import type { SlackAction, SlackConfig, SlackMessage } from './types.js'
import type { SessionManager } from '../session-manager'
import type { SessionWorker } from '../session-worker'
import type { RateLimiter } from '../rate-limiter'
import { startSlackWs } from './ws-client.js'
import { handleChannelMessage, type ChannelCrsiRunner } from '../channel-message.js'
import { ChannelSendError, resolveOutboundTargets, type ApprovalCard } from '../channel-outbound.js'

export interface SlackAdapterDeps {
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  rateLimiter: RateLimiter
  cwd: string
  provider: string
  model: string
  runCrsiCommand?: ChannelCrsiRunner
  handleApprovalCommand?: (text: string) => string | null | Promise<string | null>
}

export interface SlackAdapter {
  readonly channel: 'slack'
  start(): () => void
  handleMessage(msg: SlackMessage): Promise<void>
  handleAction(action: SlackAction): Promise<void>
  isAllowed(channelId: string): boolean
  sendMessage(text: string, target?: string): Promise<string[]>
  sendApprovalCard(card: ApprovalCard, target?: string): Promise<string[]>
}

function approvalBlocks(card: ApprovalCard): unknown[] {
  const buttons: Array<Record<string, unknown>> = [
    {
      type: 'button',
      text: { type: 'plain_text', text: '✅ 批准' },
      style: 'primary',
      action_id: 'approval:approve',
      value: card.id,
    },
  ]
  if (card.allowAlways) {
    buttons.push({
      type: 'button',
      text: { type: 'plain_text', text: '♾️ 始终允许' },
      action_id: 'approval:always',
      value: card.id,
    })
  }
  buttons.push({
    type: 'button',
    text: { type: 'plain_text', text: '⛔ 拒绝' },
    style: 'danger',
    action_id: 'approval:deny',
    value: card.id,
  })
  return [
    { type: 'header', text: { type: 'plain_text', text: card.title } },
    { type: 'section', text: { type: 'mrkdwn', text: card.text } },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `审批编号 \`${card.id}\` · 回复 /approve ${card.id} 或 /deny ${card.id}`,
        },
      ],
    },
    { type: 'actions', elements: buttons },
  ]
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
      handleApprovalCommand: deps.handleApprovalCommand,
      sendText: (channelId, text) => api.sendText(channelId, text, msg.threadTs),
      maxLen: 4000,
      logPrefix: '[slack]',
    })
  }

  async function handleAction(action: SlackAction): Promise<void> {
    if (!allowed.has(action.channelId)) return
    const match = /^approval:(approve|deny|always)$/.exec(action.actionId)
    if (!match || !deps.handleApprovalCommand) return
    const verb = match[1]!
    const command =
      verb === 'deny'
        ? `/deny ${action.value}`
        : verb === 'always'
          ? `/approve ${action.value} always`
          : `/approve ${action.value}`
    const reply = await deps.handleApprovalCommand(command)
    if (reply) {
      try {
        await api.sendText(action.channelId, reply)
      } catch {
        /* 回执失败不影响已处理的审批 */
      }
    }
  }

  return {
    channel: 'slack',
    handleMessage,
    handleAction,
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
    async sendApprovalCard(card, target) {
      const targets = resolveOutboundTargets(allowed, target)
      try {
        for (const id of targets) {
          await api.sendCard(id, {
            text: `${card.title}\n${card.text}`,
            blocks: approvalBlocks(card),
          })
        }
      } catch (err) {
        throw new ChannelSendError('send-failed', err instanceof Error ? err.message : String(err))
      }
      return targets
    },
    start() {
      if (stopWs) return stopWs
      stopWs = startSlackWs(api, handleMessage, handleAction)
      return stopWs
    },
  }
}
