// apps/cli/test/daemon/channel-e2e.test.ts
//
// 审批卡片 / 心跳通知的端到端验证：真实 broker + 统一注册表 + 五个渠道适配器
// （真实 adapter 实现，仅外部平台 API 用假实现隔离网络与凭据）。
//
// 覆盖两条跨渠道协议：
//   1. 审批：broker.request → 卡片广播到五渠道 → 任一白名单用户回文本
//      `/approve` / `/deny` 或 Telegrams/Slack 按钮回调 → 首个回答生效。
//   2. 心跳：heartbeat → broadcastHeartbeat → registry.send 五渠道；单渠道失败隔离。

import { describe, it, expect, vi, beforeEach } from 'vitest'

const feishuCreateMock = vi.hoisted(() => vi.fn(async () => ({})))
const sdkDispatchMock = vi.hoisted(() => vi.fn())

vi.mock('@larksuiteoapi/node-sdk', () => ({
  AppType: { SelfBuild: 1 },
  Domain: { Feishu: 'feishu' },
  Client: class {
    im = { message: { create: feishuCreateMock } }
  },
  EventDispatcher: class {
    _map: Record<string, (data: any) => unknown> = {}
    register(map: Record<string, (data: any) => unknown>) {
      this._map = map
      return this
    }
    async invoke(assigned: unknown) {
      return sdkDispatchMock(assigned, this._map)
    }
  },
}))

import { createChannelApprovalBroker } from '../../src/daemon/channel-approval'
import { createChannelRegistry } from '../../src/daemon/channel-outbound'
import { broadcastHeartbeat } from '../../src/daemon/heartbeat'
import { createFeishuAdapter } from '../../src/daemon/feishu/adapter'
import { createTelegramAdapter } from '../../src/daemon/telegram/adapter'
import { createSlackAdapter } from '../../src/daemon/slack/adapter'
import { createWecomAdapter } from '../../src/daemon/wecom/adapter'
import { createDingtalkAdapter } from '../../src/daemon/dingtalk/adapter'
import type { ApprovalRequest } from '../../src/core/approval-prompt'

const request: ApprovalRequest = {
  tool: 'Bash',
  input: { command: 'rm -rf build' },
  mode: 'default',
  reason: 'tool-default',
  rule: 'Bash(rm -rf build)',
  cwd: '/repo',
}

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({
        id: 'sess-1',
        name: 'channel-session',
        cwd: '/tmp',
        provider: 'anthropic',
        model: 'claude',
      })),
    } as any,
    getOrCreateWorker: vi.fn(() => ({
      processPrompt,
      getLastAssistantContent: () => 'done',
    })) as any,
    rateLimiter: { check: vi.fn(() => ({ allowed: true })) } as any,
    cwd: '/tmp',
    provider: 'anthropic',
    model: 'claude',
  }
}

function feishuTextEvent(text: string, openId = 'ou_1') {
  return {
    message: {
      chat_id: 'c1',
      message_id: 'm1',
      message_type: 'text',
      content: JSON.stringify({ text }),
    },
    sender: { sender_id: { open_id: openId } },
  }
}

function makeWorld() {
  const deps = makeDeps()
  const registry = createChannelRegistry()
  let seq = 0
  const broker = createChannelApprovalBroker({
    registry,
    timeoutMs: 60_000,
    generateId: () => `ap-${++seq}`,
  })

  const feishu = createFeishuAdapter(
    {
      appId: 'a',
      appSecret: 's',
      encryptKey: 'k',
      verificationToken: 't',
      allowedOpenIds: ['ou_1'],
    },
    { ...deps, handleApprovalCommand: broker.handleCommand },
  )

  const telegramApi = {
    getUpdates: vi.fn(async () => []),
    sendText: vi.fn(async () => {}),
    answerCallbackQuery: vi.fn(async () => {}),
  }
  const telegram = createTelegramAdapter(
    { botToken: '123:abc', allowedChatIds: ['111'] },
    telegramApi as any,
    {
      ...deps,
      handleApprovalCommand: broker.handleCommand,
    },
  )

  const slackApi = {
    openConnection: vi.fn(async () => ({ url: 'wss://example' })),
    open: vi.fn(() => {
      throw new Error('not used')
    }),
    sendText: vi.fn(async () => {}),
    sendCard: vi.fn(async () => {}),
    parseMessage: vi.fn(),
    parseAction: vi.fn(() => null),
    parseEnvelopeId: vi.fn(),
    isDisconnect: vi.fn(() => false),
    ack: vi.fn(),
  }
  const slack = createSlackAdapter(
    { botToken: 'xoxb', appToken: 'xapp', allowedChannelIds: ['C1'] },
    slackApi as any,
    {
      ...deps,
      handleApprovalCommand: broker.handleCommand,
    },
  )

  const wecomApi = {
    isConnected: vi.fn(() => true),
    respond: vi.fn(),
    open: vi.fn(),
    subscribe: vi.fn(),
    ping: vi.fn(),
    attach: vi.fn(),
    parseMessage: vi.fn(),
    isDisconnected: vi.fn(() => false),
  }
  const wecom = createWecomAdapter(
    { botId: 'b', botSecret: 's', allowedUserIds: ['alice'] },
    wecomApi as any,
    {
      ...deps,
      handleApprovalCommand: broker.handleCommand,
    },
  )

  const dingtalkApi = {
    register: vi.fn(),
    open: vi.fn(),
    reply: vi.fn(async () => {}),
    replyCard: vi.fn(async () => {}),
    parseMessage: vi.fn(),
    isPing: vi.fn(() => false),
    ack: vi.fn(),
    pong: vi.fn(),
  }
  const dingtalk = createDingtalkAdapter(
    { clientId: 'c', clientSecret: 's', allowedStaffIds: ['alice'] },
    dingtalkApi as any,
    {
      ...deps,
      handleApprovalCommand: broker.handleCommand,
    },
  )

  for (const adapter of [feishu, telegram, slack, wecom, dingtalk]) registry.register(adapter)

  return {
    deps,
    registry,
    broker,
    feishu,
    telegram,
    telegramApi,
    slack,
    slackApi,
    wecom,
    wecomApi,
    dingtalk,
    dingtalkApi,
  }
}

async function seedDingtalkWebhook(world: ReturnType<typeof makeWorld>) {
  await world.dingtalk.handleMessage({
    staffId: 'alice',
    conversationId: 'c1',
    msgId: 'seed',
    text: '/approve seed',
    sessionWebhook: 'https://dingtalk.example/session-hook',
  })
  // 播种只为了记住 sessionWebhook；清掉这次无关的回复记录。
  world.dingtalkApi.reply.mockClear()
  world.dingtalkApi.replyCard.mockClear()
}

async function waitForAllCards(w: ReturnType<typeof makeWorld>, n: number) {
  await vi.waitFor(() => {
    // 卡片与普通回复共用同一个平台发送函数，按各自载荷形状筛出「审批卡片」。
    const feishuCards = feishuCreateMock.mock.calls.filter(
      (c) => ((c as any[])[0] as any)?.data?.msg_type === 'interactive',
    ).length
    const telegramCards = w.telegramApi.sendText.mock.calls.filter(
      (c) => ((c as any[])[2] as any)?.reply_markup != null,
    ).length
    const wecomCards = w.wecomApi.respond.mock.calls.filter((c) =>
      String((c as any[])[1]).includes('审批编号：'),
    ).length
    expect(feishuCards).toBe(n)
    expect(telegramCards).toBe(n)
    expect(w.slackApi.sendCard).toHaveBeenCalledTimes(n)
    expect(wecomCards).toBe(n)
    expect(w.dingtalkApi.replyCard).toHaveBeenCalledTimes(n)
  })
}

describe('channel approval cards & heartbeat — end-to-end', () => {
  beforeEach(() => {
    feishuCreateMock.mockClear()
    sdkDispatchMock.mockReset()
    sdkDispatchMock.mockImplementation(
      async (_assigned: unknown, map: Record<string, (data: any) => unknown>) => {
        const handler = map['im.message.receive_v1']
        if (!handler) return 'no im.message.receive_v1 event handle'
        return await handler(_assigned)
      },
    )
  })

  it('broadcasts one approval card to all five channels; Feishu /approve resolves it', async () => {
    const w = makeWorld()
    await seedDingtalkWebhook(w)
    const pending = w.broker.request(request)
    await waitForAllCards(w, 1)

    // 五渠道各自的卡片形态
    const feishuCall = (feishuCreateMock.mock.calls[0] as any[])[0] as any
    expect(feishuCall.data.msg_type).toBe('interactive')
    expect(feishuCall.data.content).toContain('ap-1')
    expect(JSON.stringify(feishuCall.data.content)).toContain('/approve ap-1 always')

    const tgCall = w.telegramApi.sendText.mock.calls[0] as any[]
    expect(tgCall[0]).toBe('111')
    expect(tgCall[1]).toContain('审批编号：ap-1')
    expect(tgCall[2].reply_markup.inline_keyboard[0].map((b: any) => b.callback_data)).toEqual([
      'approval:ap-1:approve',
      'approval:ap-1:deny',
      'approval:ap-1:always',
    ])

    const slackCard = w.slackApi.sendCard.mock.calls[0] as any[]
    expect(slackCard[0]).toBe('C1')
    expect(JSON.stringify(slackCard[1].blocks)).toContain('ap-1')

    const wecomCall = w.wecomApi.respond.mock.calls[0] as any[]
    expect(wecomCall[0]).toBe('alice')
    expect(wecomCall[1]).toContain('/approve ap-1')

    const dingCall = w.dingtalkApi.replyCard.mock.calls[0] as any[]
    expect(dingCall[0]).toBe('https://dingtalk.example/session-hook')
    expect(dingCall[1].title).toContain('权限审批')
    expect(dingCall[1].text).toContain('/approve ap-1')

    // 飞书入站事件里的 /approve 文本 → 同一 broker → 首个回答生效
    const res = await w.feishu.handleEvent(
      new Request('http://x/feishu/event', {
        method: 'POST',
        body: JSON.stringify(feishuTextEvent('/approve ap-1')),
      }),
    )
    expect(res.status).toBe(200)
    await expect(pending).resolves.toBe('allow-once')
    expect(w.deps.processPrompt).not.toHaveBeenCalled()
    // 回复回执经飞书发送
    const lastFeishu = (feishuCreateMock.mock.calls.at(-1) as any[])[0] as any
    expect(lastFeishu.data.content).toContain('已批准审批 ap-1')
  })

  it('text commands and button callbacks on Telegram / WeCom / DingTalk / Slack all resolve the broker', async () => {
    const w = makeWorld()
    await seedDingtalkWebhook(w)

    // Telegram 文本 /deny
    const p1 = w.broker.request(request)
    await waitForAllCards(w, 1)
    await w.telegram.handleMessage({ chatId: '111', messageId: 1, text: '/deny ap-1' })
    await expect(p1).resolves.toBe('deny')
    expect((w.telegramApi.sendText.mock.calls.at(-1) as any[])[1]).toContain('已拒绝审批 ap-1')

    // WeCom 文本 /approve always（respond 是同步 API，调用即记录）
    const p2 = w.broker.request(request)
    await waitForAllCards(w, 2)
    await w.wecom.handleMessage({
      userId: 'alice',
      chatId: 'c',
      msgId: 'm2',
      text: '/approve ap-2 always',
    })
    await expect(p2).resolves.toBe('allow-always')
    expect((w.wecomApi.respond.mock.calls.at(-1) as any[])[1]).toContain('已始终允许审批 ap-2')

    // DingTalk 文本 /approve
    const p3 = w.broker.request(request)
    await waitForAllCards(w, 3)
    await w.dingtalk.handleMessage({
      staffId: 'alice',
      conversationId: 'c1',
      msgId: 'm3',
      text: '/approve ap-3',
      sessionWebhook: 'https://dingtalk.example/session-hook',
    })
    await expect(p3).resolves.toBe('allow-once')
    expect((w.dingtalkApi.reply.mock.calls.at(-1) as any[])[1]).toContain('已批准审批 ap-3')

    // Slack 文本 /approve
    const p4 = w.broker.request(request)
    await waitForAllCards(w, 4)
    await w.slack.handleMessage({ channelId: 'C1', userId: 'U1', text: '/approve ap-4', ts: '1' })
    await expect(p4).resolves.toBe('allow-once')
    expect((w.slackApi.sendText.mock.calls.at(-1) as any[])[1]).toContain('已批准审批 ap-4')

    // Slack Block Kit 按钮 deny
    const p5 = w.broker.request(request)
    await waitForAllCards(w, 5)
    await w.slack.handleAction({
      channelId: 'C1',
      userId: 'U1',
      actionId: 'approval:deny',
      value: 'ap-5',
    })
    await expect(p5).resolves.toBe('deny')
    expect((w.slackApi.sendText.mock.calls.at(-1) as any[])[1]).toContain('已拒绝审批 ap-5')

    // Telegram inline keyboard 按钮 always + callback toast
    const p6 = w.broker.request(request)
    await waitForAllCards(w, 6)
    await w.telegram.handleCallback({
      id: 'cb-1',
      chatId: '111',
      messageId: 5,
      data: 'approval:ap-6:always',
    })
    await expect(p6).resolves.toBe('allow-always')
    expect((w.telegramApi.answerCallbackQuery.mock.calls.at(-1) as any[])[1]).toContain(
      '已始终允许审批 ap-6',
    )
  })

  it('partial channel delivery failure still waits for and accepts a surviving channel answer', async () => {
    const w = makeWorld()
    await seedDingtalkWebhook(w)
    feishuCreateMock.mockRejectedValueOnce(new Error('feishu down'))

    const pending = w.broker.request(request)
    // 其余四渠道仍收到卡片（slack 是第二次 sendCard？不，本用例卡只广播一次）
    await vi.waitFor(() => {
      expect(w.telegramApi.sendText).toHaveBeenCalledTimes(1)
      expect(w.slackApi.sendCard).toHaveBeenCalledTimes(1)
      expect(w.wecomApi.respond).toHaveBeenCalledTimes(1)
      expect(w.dingtalkApi.replyCard).toHaveBeenCalledTimes(1)
    })
    expect(w.broker.pendingCount()).toBe(1)

    await w.slack.handleMessage({ channelId: 'C1', userId: 'U1', text: '/approve ap-1', ts: '1' })
    await expect(pending).resolves.toBe('allow-once')
  })

  it('heartbeat broadcasts to all configured channels via the same registry and isolates a failing one', async () => {
    const w = makeWorld()
    await seedDingtalkWebhook(w)

    const delivered = await broadcastHeartbeat(w.registry, '💓 Mipham 心跳提醒：1 个待办 goal')
    expect(delivered).toEqual(['dingtalk', 'feishu', 'slack', 'telegram', 'wecom'])
    expect(w.deps.processPrompt).not.toHaveBeenCalled()

    expect(((feishuCreateMock.mock.calls[0] as any[])[0] as any).data.content).toContain(
      'Mipham 心跳提醒',
    )
    expect((w.telegramApi.sendText.mock.calls[0] as any[])[1]).toContain('Mipham 心跳提醒')
    expect((w.slackApi.sendText.mock.calls[0] as any[])[1]).toContain('Mipham 心跳提醒')
    expect((w.wecomApi.respond.mock.calls[0] as any[])[1]).toContain('Mipham 心跳提醒')
    expect((w.dingtalkApi.reply.mock.calls[0] as any[])[1]).toContain('Mipham 心跳提醒')

    // 下一轮让 Telegram 发送失败：其余四渠道仍送达，返回列表排除失败渠道
    vi.clearAllMocks()
    feishuCreateMock.mockClear()
    w.telegramApi.sendText.mockRejectedValueOnce(new Error('telegram down'))
    const second = await broadcastHeartbeat(w.registry, '💓 第二轮心跳')
    expect(second).toEqual(['dingtalk', 'feishu', 'slack', 'wecom'])
    expect(feishuCreateMock).toHaveBeenCalledTimes(1)
    expect(w.telegramApi.sendText).toHaveBeenCalledTimes(1)
    expect(w.slackApi.sendText).toHaveBeenCalledTimes(1)
    expect(w.wecomApi.respond).toHaveBeenCalledTimes(1)
    expect(w.dingtalkApi.reply).toHaveBeenCalledTimes(1)
  })
})
