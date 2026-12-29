import type { TelegramApi } from './api.js'
import type { TelegramCallbackQuery, TelegramMessage } from './types.js'
import { nextBackoff } from '../backoff.js'

/** 从 update 提取文本消息；非文本/缺 message → null。chat.id 统一字符串化比对（id < 2^53；超范围 bigint 后续再引入）。 */
export function extractTextMessage(update: unknown): TelegramMessage | null {
  const msg = (
    update as { message?: { chat?: { id?: number | string }; message_id?: number; text?: string } }
  )?.message
  if (!msg?.text || msg.chat?.id == null) return null
  return { chatId: String(msg.chat.id), messageId: msg.message_id ?? 0, text: msg.text }
}

/** 从 update 提取 callback_query（inline 按钮回调）；非回调/缺字段 → null。 */
export function extractCallbackQuery(update: unknown): TelegramCallbackQuery | null {
  const cb = (
    update as {
      callback_query?: {
        id?: string
        data?: string
        from?: { id?: number | string }
        message?: { message_id?: number; chat?: { id?: number | string } }
      }
    }
  )?.callback_query
  if (!cb?.id || !cb.data || cb.message?.chat?.id == null) return null
  return {
    id: cb.id,
    chatId: String(cb.message.chat.id),
    messageId: cb.message.message_id ?? 0,
    data: cb.data,
    ...(cb.from?.id != null ? { userId: String(cb.from.id) } : {}),
  }
}

/** 推进 offset：最大 update_id + 1；空列表沿用 prev。 */
export function nextOffset(updates: Array<{ update_id?: number }>, prevOffset: number): number {
  if (updates.length === 0) return prevOffset
  return Math.max(...updates.map((u) => u.update_id ?? prevOffset)) + 1
}

/** 长轮询循环（unref 不阻退出）。返回 stop 函数。循环行为由 Task 7 集成测试覆盖。 */
export function startTelegramPoller(
  api: TelegramApi,
  onMessage: (msg: TelegramMessage) => Promise<void>,
  opts?: {
    pollTimeoutSeconds?: number
    onCallback?: (cb: TelegramCallbackQuery) => Promise<void>
  },
): () => void {
  let offset = 0
  let backoffMs = 1000
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null

  async function loop() {
    if (stopped) return
    try {
      const updates = await api.getUpdates(offset, opts?.pollTimeoutSeconds ?? 30)
      for (const u of updates) {
        const msg = extractTextMessage(u)
        if (msg) {
          try {
            await onMessage(msg)
          } catch {
            /* 单条失败不中断轮询 */
          }
          continue
        }
        const cb = extractCallbackQuery(u)
        if (cb && opts?.onCallback) {
          try {
            await opts.onCallback(cb)
          } catch {
            /* 单条失败不中断轮询 */
          }
        }
      }
      offset = nextOffset(updates, offset)
      backoffMs = 1000
    } catch {
      backoffMs = nextBackoff(backoffMs)
    }
    if (stopped) return
    timer = setTimeout(loop, backoffMs)
    ;(timer as { unref?: () => void }).unref?.()
  }

  void loop()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}
