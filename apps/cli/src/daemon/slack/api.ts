import type { SlackAction, SlackConfig, SlackMessage } from './types.js'

export interface SlackApi {
  openConnection(): Promise<{ url: string }>
  open(url: string): WebSocket
  sendText(channelId: string, text: string, threadTs?: string): Promise<void>
  /** 发送 Block Kit 卡片（`text` 为通知栏/降级文本）。 */
  sendCard(channelId: string, card: { text: string; blocks: unknown[] }): Promise<void>
  parseMessage(frame: unknown): SlackMessage | null
  /** 解析 Socket Mode 里的 Block Kit 按钮点击（`interactive` envelope）。 */
  parseAction(frame: unknown): SlackAction | null
  parseEnvelopeId(frame: unknown): string | null
  isDisconnect(frame: unknown): boolean
  ack(ws: WebSocket, envelopeId: string): void
}

interface SlackFrame {
  type?: string
  envelope_id?: string
  payload?: {
    type?: string
    event?: {
      type?: string
      channel?: string
      user?: string
      text?: string
      ts?: string
      thread_ts?: string
      bot_id?: string
      subtype?: string
    }
    channel?: { id?: string }
    user?: { id?: string }
    actions?: Array<{ action_id?: string; value?: string }>
  }
}

/**
 * Slack Web API + Socket Mode 协议 codec。零依赖：HTTP 用裸 fetch，
 * WebSocket 用 globalThis.WebSocket（Node 22+ / Bun 原生）。
 */
export function createSlackApi(config: SlackConfig, fetchImpl: typeof fetch = fetch): SlackApi {
  return {
    async openConnection() {
      const res = await fetchImpl('https://slack.com/api/apps.connections.open', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.appToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`slack apps.connections.open ${res.status}`)
      const data = (await res.json()) as { ok?: boolean; url?: string; error?: string }
      if (!data.ok || !data.url) {
        throw new Error(`slack apps.connections.open failed: ${data.error ?? 'missing url'}`)
      }
      return { url: data.url }
    },

    open(url) {
      return new WebSocket(url)
    },

    async sendText(channelId, text, threadTs) {
      const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.botToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel: channelId,
          text,
          ...(threadTs ? { thread_ts: threadTs } : {}),
        }),
      })
      if (!res.ok) throw new Error(`slack chat.postMessage ${res.status}`)
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!data.ok) {
        throw new Error(`slack chat.postMessage failed: ${data.error ?? res.status}`)
      }
    },

    async sendCard(channelId, card) {
      const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.botToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          channel: channelId,
          text: card.text,
          blocks: card.blocks,
        }),
      })
      if (!res.ok) throw new Error(`slack chat.postMessage ${res.status}`)
      const data = (await res.json()) as { ok?: boolean; error?: string }
      if (!data.ok) {
        throw new Error(`slack chat.postMessage failed: ${data.error ?? res.status}`)
      }
    },

    parseMessage(frame) {
      const f = frame as SlackFrame | null
      if (!f || typeof f !== 'object') return null
      if (f.type !== 'events_api') return null
      const event = f.payload?.event
      if (!event || event.type !== 'message') return null
      // Bot 自己的消息（含 bot_id）与编辑/撤回等 subtype 一律忽略，避免自回复循环。
      if (event.bot_id || event.subtype) return null
      const channel = event.channel
      const text = event.text?.trim()
      if (!channel || !text) return null
      return {
        channelId: channel,
        userId: event.user ?? '',
        text,
        ts: event.ts ?? '',
        ...(event.thread_ts ? { threadTs: event.thread_ts } : {}),
      }
    },

    parseAction(frame) {
      const f = frame as SlackFrame | null
      if (!f || typeof f !== 'object') return null
      if (f.type !== 'interactive' || f.payload?.type !== 'block_actions') return null
      const action = f.payload.actions?.[0]
      const channelId = f.payload.channel?.id
      const actionId = action?.action_id
      const value = action?.value
      if (!channelId || !actionId || !value) return null
      return {
        channelId,
        userId: f.payload.user?.id ?? '',
        actionId,
        value,
      }
    },

    parseEnvelopeId(frame) {
      const f = frame as SlackFrame | null
      return typeof f?.envelope_id === 'string' && f.envelope_id ? f.envelope_id : null
    },

    isDisconnect(frame) {
      const f = frame as SlackFrame | null
      return f?.type === 'disconnect'
    },

    ack(ws, envelopeId) {
      ws.send(JSON.stringify({ envelope_id: envelopeId }))
    },
  }
}
