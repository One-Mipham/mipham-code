import { describe, it, expect, vi } from 'vitest'
import {
  extractCallbackQuery,
  extractTextMessage,
  nextOffset,
  startTelegramPoller,
} from '../../../src/daemon/telegram/poller.js'

describe('extractTextMessage', () => {
  it('text 消息 → TelegramMessage', () => {
    const m = extractTextMessage({ message: { chat: { id: 111 }, message_id: 5, text: 'hi' } })
    expect(m).toEqual({ chatId: '111', messageId: 5, text: 'hi' })
  })

  it('非 text / 无 message → null', () => {
    expect(extractTextMessage({ message: { chat: { id: 111 }, message_id: 5 } })).toBeNull()
    expect(extractTextMessage({ update_id: 1 })).toBeNull()
    expect(extractTextMessage({})).toBeNull()
  })

  it('chat.id 字符串化（64 位安全）', () => {
    const m = extractTextMessage({ message: { chat: { id: 999 }, text: 'x' } })
    expect(m!.chatId).toBe('999')
  })
})

describe('extractCallbackQuery', () => {
  it('callback_query → id/chatId/messageId/data/userId', () => {
    const cb = extractCallbackQuery({
      callback_query: {
        id: 'cb-1',
        data: 'approval:ap-1:approve',
        from: { id: 42 },
        message: { message_id: 7, chat: { id: -100 } },
      },
    })
    expect(cb).toEqual({
      id: 'cb-1',
      chatId: '-100',
      messageId: 7,
      data: 'approval:ap-1:approve',
      userId: '42',
    })
  })

  it('非回调 / 缺字段 → null', () => {
    expect(extractCallbackQuery({ update_id: 1 })).toBeNull()
    expect(extractCallbackQuery({ callback_query: { id: 'x' } })).toBeNull()
    expect(extractCallbackQuery({ callback_query: { id: 'x', data: 'd' } })).toBeNull()
    expect(extractCallbackQuery(null)).toBeNull()
  })
})

describe('startTelegramPoller — callback_query dispatch', () => {
  it('routes callback_query updates to onCallback instead of onMessage', async () => {
    const update = {
      update_id: 1,
      callback_query: {
        id: 'cb-1',
        data: 'approval:ap-1:approve',
        message: { message_id: 7, chat: { id: 111 } },
      },
    }
    const getUpdates = vi
      .fn()
      .mockResolvedValueOnce([update])
      .mockImplementation(() => new Promise(() => {}))
    const api = { getUpdates, sendText: vi.fn(), answerCallbackQuery: vi.fn() } as any
    const onMessage = vi.fn(async () => {})
    const onCallback = vi.fn(async () => {})
    const stop = startTelegramPoller(api, onMessage, { onCallback })
    await vi.waitFor(() => expect(onCallback).toHaveBeenCalledTimes(1))
    expect(onCallback).toHaveBeenCalledWith({
      id: 'cb-1',
      chatId: '111',
      messageId: 7,
      data: 'approval:ap-1:approve',
    })
    expect(onMessage).not.toHaveBeenCalled()
    stop()
  })
})

describe('nextOffset', () => {
  it('空列表沿用 prev', () => expect(nextOffset([], 5)).toBe(5))
  it('返回最大 update_id + 1', () =>
    expect(nextOffset([{ update_id: 3 }, { update_id: 7 }], 2)).toBe(8))
})
