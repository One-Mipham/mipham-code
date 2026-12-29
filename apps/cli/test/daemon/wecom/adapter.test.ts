import { describe, it, expect, vi } from 'vitest'
import { createWecomAdapter } from '../../../src/daemon/wecom/adapter.js'

vi.spyOn(console, 'error').mockImplementation(() => {})

const config = { botId: 'b', botSecret: 's', allowedUserIds: ['alice'] }

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({ id: 'sess-1', name: 'wecom-alice' })),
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
    open: vi.fn(() => ({
      set onopen(_: any) {},
      set onmessage(_: any) {},
      set onclose(_: any) {},
      send() {},
      close() {},
    })),
    subscribe: vi.fn(),
    ping: vi.fn(),
    attach: vi.fn(),
    respond: vi.fn(async () => {}),
    isConnected: vi.fn(() => true),
    parseMessage: vi.fn(() => null),
    isDisconnected: vi.fn(() => false),
  } as any
}

describe('createWecomAdapter', () => {
  it('白名单 miss → 不跑 prompt 不回发', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createWecomAdapter({ ...config, allowedUserIds: [] }, api, deps)
    await a.handleMessage({ userId: 'alice', chatId: 'c1', msgId: 'm1', text: 'hi' })
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.respond).not.toHaveBeenCalled()
  })

  it('白名单 hit → processPrompt 一次 + respond 回发', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createWecomAdapter(config, api, deps)
    await a.handleMessage({ userId: 'alice', chatId: 'c1', msgId: 'm1', text: 'hi' })
    expect(deps.processPrompt).toHaveBeenCalledWith('hi')
    expect(api.respond).toHaveBeenCalledWith('alice', '完成！')
  })

  it('会话映射用 wecom channel + userId', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createWecomAdapter(config, api, deps)
    await a.handleMessage({ userId: 'alice', chatId: 'c1', msgId: 'm1', text: 'hi' })
    expect(deps.sm.getOrCreateByExternalUser).toHaveBeenCalledWith(
      'wecom',
      'alice',
      '/tmp',
      'anthropic',
      'claude',
    )
  })

  it('start 幂等：重复调用返回同一 stop', () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createWecomAdapter(config, api, deps)
    const s1 = a.start()
    const s2 = a.start()
    expect(s1).toBe(s2)
    s1()
  })

  it('sendApprovalCard renders the card text via respond and requires connection', async () => {
    const api = makeApi()
    const a = createWecomAdapter(config, api, makeDeps())
    const card = { id: 'ap-1', title: '🔐 审批', text: '工具：Bash', allowAlways: true }
    await expect(a.sendApprovalCard(card)).resolves.toEqual(['alice'])
    expect(api.respond).toHaveBeenCalledWith('alice', expect.stringContaining('工具：Bash'))
    expect(api.respond).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('/approve ap-1 always'),
    )

    api.isConnected.mockReturnValue(false)
    await expect(a.sendApprovalCard(card)).rejects.toMatchObject({ code: 'not-connected' })
    api.isConnected.mockReturnValue(true)
    await expect(a.sendApprovalCard(card, 'bob')).rejects.toMatchObject({
      code: 'target-not-allowed',
    })
  })

  it('/approve text is intercepted and replied via respond', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const api = makeApi()
    const a = createWecomAdapter(config, api, { ...deps, handleApprovalCommand })
    await a.handleMessage({ userId: 'alice', chatId: 'c1', msgId: 'm1', text: '/approve ap-1' })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.respond).toHaveBeenCalledWith('alice', '✅ 已批准')
  })
})
