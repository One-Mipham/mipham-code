import { describe, it, expect, vi } from 'vitest'
import { createDingtalkAdapter } from '../../../src/daemon/dingtalk/adapter.js'

vi.spyOn(console, 'error').mockImplementation(() => {})

const config = { clientId: 'id', clientSecret: 'secret', allowedStaffIds: ['alice'] }

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({ id: 'sess-1', name: 'dingtalk-alice' })),
    } as any,
    getOrCreateWorker: vi.fn(() => ({
      processPrompt,
      getLastAssistantContent: () => '完成！',
    })) as any,
    rateLimiter: { check: vi.fn(() => ({ allowed: true })) } as any,
    cwd: '/tmp',
    provider: 'anthropic',
    model: 'claude',
  }
}

function makeApi() {
  return {
    register: vi.fn(async () => ({ endpoint: 'wss://x', ticket: 't' })),
    open: vi.fn(() => ({
      set onopen(_: any) {},
      set onmessage(_: any) {},
      set onclose(_: any) {},
      send() {},
      close() {},
    })),
    reply: vi.fn(async () => {}),
    replyCard: vi.fn(async () => {}),
    parseMessage: vi.fn(() => null),
    isPing: vi.fn(() => false),
    ack: vi.fn(),
    pong: vi.fn(),
  } as any
}

function makeMsg(): Parameters<ReturnType<typeof createDingtalkAdapter>['handleMessage']>[0] {
  return {
    staffId: 'alice',
    conversationId: 'c1',
    msgId: 'm1',
    text: 'hi',
    sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession/abc',
  }
}

describe('createDingtalkAdapter', () => {
  it('白名单 miss → 不跑 prompt 不回发', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createDingtalkAdapter({ ...config, allowedStaffIds: [] }, api, deps)
    await a.handleMessage(makeMsg())
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.reply).not.toHaveBeenCalled()
  })

  it('白名单 hit → processPrompt 一次 + reply 走 sessionWebhook', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createDingtalkAdapter(config, api, deps)
    await a.handleMessage(makeMsg())
    expect(deps.processPrompt).toHaveBeenCalledWith('hi')
    expect(api.reply).toHaveBeenCalledWith(
      'https://oapi.dingtalk.com/robot/sendBySession/abc',
      '完成！',
    )
  })

  it('会话映射用 dingtalk channel + staffId', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createDingtalkAdapter(config, api, deps)
    await a.handleMessage(makeMsg())
    expect(deps.sm.getOrCreateByExternalUser).toHaveBeenCalledWith(
      'dingtalk',
      'alice',
      '/tmp',
      'anthropic',
      'claude',
    )
  })

  it('isAllowed 判 staffId', () => {
    const deps = makeDeps()
    const a = createDingtalkAdapter(config, makeApi(), deps)
    expect(a.isAllowed('alice')).toBe(true)
    expect(a.isAllowed('bob')).toBe(false)
  })

  it('start 幂等：重复调用返回同一 stop', () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createDingtalkAdapter(config, api, deps)
    const s1 = a.start()
    const s2 = a.start()
    expect(s1).toBe(s2)
    s1()
  })

  it('sendApprovalCard uses replyCard on the remembered sessionWebhook', async () => {
    const api = makeApi()
    const deps = makeDeps()
    const a = createDingtalkAdapter(config, api, deps)
    const card = { id: 'ap-1', title: '🔐 审批', text: '工具：Bash', allowAlways: true }
    await expect(a.sendApprovalCard(card)).rejects.toMatchObject({ code: 'no-session-webhook' })

    await a.handleMessage(makeMsg())
    api.replyCard.mockClear()
    await expect(a.sendApprovalCard(card)).resolves.toEqual(['alice'])
    expect(api.replyCard).toHaveBeenCalledWith(
      'https://oapi.dingtalk.com/robot/sendBySession/abc',
      { title: '🔐 审批', text: expect.stringContaining('/approve ap-1 always') },
    )

    api.replyCard.mockRejectedValueOnce(new Error('dingtalk boom'))
    await expect(a.sendApprovalCard(card, 'alice')).rejects.toMatchObject({ code: 'send-failed' })
    await expect(a.sendApprovalCard(card, 'bob')).rejects.toMatchObject({
      code: 'target-not-allowed',
    })
  })

  it('/approve text is intercepted and replied via webhook', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const api = makeApi()
    const a = createDingtalkAdapter(config, api, { ...deps, handleApprovalCommand })
    await a.handleMessage({ ...makeMsg(), text: '/approve ap-1' })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.reply).toHaveBeenCalledWith(
      'https://oapi.dingtalk.com/robot/sendBySession/abc',
      '✅ 已批准',
    )
  })
})
