import type { SlackApi } from './api.js'
import type { SlackAction, SlackMessage } from './types.js'
import { nextBackoff } from '../backoff.js'

/**
 * Slack Socket Mode 长连接生命周期：apps.connections.open 拿 wss URL → 建连 →
 * envelope 先 ack 再交 onMessage → 断开或 disconnect 帧后指数退避重连。返回 stop。
 */
export function startSlackWs(
  api: SlackApi,
  onMessage: (msg: SlackMessage) => Promise<void>,
  onAction?: (action: SlackAction) => Promise<void>,
): () => void {
  let stopped = false
  let ws: WebSocket | null = null
  let backoffMs = 1000
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  function clearReconnect() {
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  function scheduleReconnect() {
    if (stopped) return
    reconnectTimer = setTimeout(() => void connect(), backoffMs)
    backoffMs = nextBackoff(backoffMs)
    ;(reconnectTimer as unknown as { unref?: () => void }).unref?.()
  }

  async function connect() {
    if (stopped) return
    let url: string
    try {
      ;({ url } = await api.openConnection())
    } catch {
      scheduleReconnect()
      return
    }
    if (stopped) return
    ws = api.open(url)
    ws.onopen = () => {
      backoffMs = 1000
    }
    ws.onmessage = (ev) => {
      let frame: unknown
      try {
        frame = JSON.parse(ev.data as string)
      } catch {
        return
      }
      const envelopeId = api.parseEnvelopeId(frame)
      if (envelopeId && ws) api.ack(ws, envelopeId)
      if (api.isDisconnect(frame)) {
        ws?.close()
        return
      }
      const msg = api.parseMessage(frame)
      if (msg) void onMessage(msg).catch(() => {})
      const action = api.parseAction?.(frame)
      if (action && onAction) void onAction(action).catch(() => {})
    }
    ws.onclose = () => {
      ws = null
      scheduleReconnect()
    }
  }

  void connect()
  return () => {
    stopped = true
    clearReconnect()
    if (ws) {
      try {
        ws.close()
      } catch {
        /* 连接尚未建立时 close 可能抛错，忽略 */
      }
    }
  }
}
