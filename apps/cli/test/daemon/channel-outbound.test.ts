import { describe, it, expect, vi } from 'vitest'
import {
  ChannelSendError,
  createChannelRegistry,
  formatApprovalCardText,
  resolveOutboundTargets,
  routeChannelRequest,
  type ChannelAdapter,
  type ApprovalCard,
} from '../../src/daemon/channel-outbound.js'
import { createTelegramAdapter } from '../../src/daemon/telegram/adapter.js'
import { createWecomAdapter } from '../../src/daemon/wecom/adapter.js'
import { createDingtalkAdapter } from '../../src/daemon/dingtalk/adapter.js'

vi.spyOn(console, 'error').mockImplementation(() => {})

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: { getOrCreateByExternalUser: vi.fn(() => ({ id: 'sess-1' })) } as any,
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

function fakeAdapter(
  channel: ChannelAdapter['channel'],
  sendMessage: ChannelAdapter['sendMessage'],
  sendApprovalCard: ChannelAdapter['sendApprovalCard'] = vi.fn(async () => ['target-1']),
) {
  return { channel, sendMessage, sendApprovalCard } as ChannelAdapter
}

const sampleCard: ApprovalCard = { id: 'ap-1', title: '审批', text: '工具：Bash' }

describe('resolveOutboundTargets', () => {
  it('显式目标在允许名单内 → 只发该目标', () => {
    expect(resolveOutboundTargets(new Set(['a', 'b']), 'b')).toEqual(['b'])
  })

  it('显式目标不在允许名单内 → target-not-allowed', () => {
    expect(() => resolveOutboundTargets(new Set(['a']), 'x')).toThrow(ChannelSendError)
    try {
      resolveOutboundTargets(new Set(['a']), 'x')
    } catch (err) {
      expect((err as ChannelSendError).code).toBe('target-not-allowed')
    }
  })

  it('省略目标 → 广播全部允许目标；空名单 → no-targets（不是空成功）', () => {
    expect(resolveOutboundTargets(new Set(['a', 'b']))).toEqual(['a', 'b'])
    try {
      resolveOutboundTargets(new Set())
    } catch (err) {
      expect((err as ChannelSendError).code).toBe('no-targets')
    }
  })
})

describe('createChannelRegistry', () => {
  it('注册 / 列表排序 / 发送返回实际投递目标', async () => {
    const sendMessage = vi.fn(async () => ['ou_1'])
    const reg = createChannelRegistry()
    reg.register(fakeAdapter('telegram', async () => []))
    reg.register(fakeAdapter('feishu', sendMessage))
    expect(reg.has('feishu')).toBe(true)
    expect(reg.has('slack')).toBe(false)
    expect(reg.list()).toEqual(['feishu', 'telegram'])
    const result = await reg.send('feishu', 'hi', 'ou_1')
    expect(sendMessage).toHaveBeenCalledWith('hi', 'ou_1')
    expect(result).toEqual({ channel: 'feishu', delivered: ['ou_1'] })
  })

  it('sendApprovalCard 转发卡片并校验；无效卡片 → invalid-card', async () => {
    const sendApprovalCard = vi.fn(async () => ['ou_1'])
    const reg = createChannelRegistry()
    reg.register(
      fakeAdapter(
        'feishu',
        vi.fn(async () => []),
        sendApprovalCard,
      ),
    )
    const result = await reg.sendApprovalCard('feishu', sampleCard, 'ou_1')
    expect(sendApprovalCard).toHaveBeenCalledWith(sampleCard, 'ou_1')
    expect(result).toEqual({ channel: 'feishu', delivered: ['ou_1'] })
    expect(sendApprovalCard).toHaveBeenCalledTimes(1)
    await expect(
      reg.sendApprovalCard('feishu', { id: '', title: 'x', text: 'y' }),
    ).rejects.toMatchObject({ code: 'invalid-card' })
    await expect(reg.sendApprovalCard('ghost', sampleCard)).rejects.toMatchObject({
      code: 'unknown-channel',
    })
    expect(sendApprovalCard).toHaveBeenCalledTimes(1)
  })

  it('formatApprovalCardText 包含正文与命令；allowAlways 才输出始终允许', () => {
    const plain = formatApprovalCardText(sampleCard)
    expect(plain).toContain('工具：Bash')
    expect(plain).toContain('审批编号：ap-1')
    expect(plain).toContain('/approve ap-1')
    expect(plain).toContain('/deny ap-1')
    expect(plain).not.toContain('/approve ap-1 always')
    expect(formatApprovalCardText({ ...sampleCard, allowAlways: true })).toContain(
      '/approve ap-1 always',
    )
  })

  it('未知渠道 → unknown-channel；空白文本 → empty-text（adapter 不被调用）', async () => {
    const sendMessage = vi.fn(async () => [])
    const reg = createChannelRegistry()
    reg.register(fakeAdapter('slack', sendMessage))
    await expect(reg.send('nope', 'hi')).rejects.toMatchObject({ code: 'unknown-channel' })
    await expect(reg.send('slack', '   ')).rejects.toMatchObject({ code: 'empty-text' })
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe('routeChannelRequest', () => {
  it('GET /api/v1/channels 列出已配置渠道', async () => {
    const reg = createChannelRegistry()
    reg.register(fakeAdapter('slack', async () => []))
    expect(await routeChannelRequest(reg, 'GET', '/api/v1/channels', {})).toEqual({
      status: 200,
      body: { ok: true, data: { channels: ['slack'] } },
    })
  })

  it('POST /api/v1/channels/:channel/send 成功返回投递结果', async () => {
    const reg = createChannelRegistry()
    reg.register(fakeAdapter('telegram', async () => ['111']))
    const routed = await routeChannelRequest(reg, 'POST', '/api/v1/channels/telegram/send', {
      text: 'hello',
    })
    expect(routed).toEqual({
      status: 200,
      body: { ok: true, data: { channel: 'telegram', delivered: ['111'] } },
    })
  })

  it('缺 text / 非字符串 target → 400', async () => {
    const reg = createChannelRegistry()
    reg.register(fakeAdapter('telegram', async () => []))
    expect(
      await routeChannelRequest(reg, 'POST', '/api/v1/channels/telegram/send', {}),
    ).toMatchObject({ status: 400, body: { code: 'empty-text' } })
    expect(
      await routeChannelRequest(reg, 'POST', '/api/v1/channels/telegram/send', {
        text: 'hi',
        target: 1,
      }),
    ).toMatchObject({ status: 400, body: { code: 'target-not-allowed' } })
  })

  it('错误码映射：unknown-channel 404 / not-connected 503 / send-failed 502', async () => {
    const reg = createChannelRegistry()
    reg.register(
      fakeAdapter('wecom', async () => {
        throw new ChannelSendError('not-connected', 'disconnected')
      }),
    )
    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/ghost/send', { text: 'x' }))!
        .status,
    ).toBe(404)
    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/wecom/send', { text: 'x' }))!
        .status,
    ).toBe(503)
    const reg2 = createChannelRegistry()
    reg2.register(
      fakeAdapter('feishu', async () => {
        throw new ChannelSendError('send-failed', 'boom')
      }),
    )
    expect(
      (await routeChannelRequest(reg2, 'POST', '/api/v1/channels/feishu/send', { text: 'x' }))!
        .status,
    ).toBe(502)
  })

  it('POST /api/v1/channels/:channel/approval-card 成功 / 400 / 404', async () => {
    const reg = createChannelRegistry()
    const sendApprovalCard = vi.fn(async () => ['C1'])
    reg.register(
      fakeAdapter(
        'slack',
        vi.fn(async () => []),
        sendApprovalCard,
      ),
    )
    const ok = await routeChannelRequest(reg, 'POST', '/api/v1/channels/slack/approval-card', {
      id: 'ap-1',
      title: '审批',
      text: '内容',
      allowAlways: true,
      target: 'C1',
    })
    expect(ok).toEqual({
      status: 200,
      body: { ok: true, data: { channel: 'slack', delivered: ['C1'] } },
    })
    expect(sendApprovalCard).toHaveBeenCalledWith(
      { id: 'ap-1', title: '审批', text: '内容', allowAlways: true },
      'C1',
    )

    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/slack/approval-card', {}))!.status,
    ).toBe(400)
    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/slack/approval-card', {
        id: 'ap-1',
        title: 't',
        text: 'x',
        allowAlways: 'yes',
      }))!.status,
    ).toBe(400)
    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/slack/approval-card', {
        id: 'ap-1',
        title: 't',
        text: 'x',
        target: 5,
      }))!.status,
    ).toBe(400)
    expect(
      (await routeChannelRequest(reg, 'POST', '/api/v1/channels/ghost/approval-card', {
        id: 'ap-1',
        title: 't',
        text: 'x',
      }))!.status,
    ).toBe(404)
  })

  it('非匹配路径 / 方法 → null（交给后续路由）', async () => {
    const reg = createChannelRegistry()
    expect(await routeChannelRequest(reg, 'GET', '/api/v1/health', {})).toBeNull()
    expect(await routeChannelRequest(reg, 'GET', '/api/v1/channels/slack/send', {})).toBeNull()
  })
})

describe('现有渠道适配器的统一 sendMessage', () => {
  it('telegram：广播允许 chat + 拒绝非白名单目标 + API 错误包成 send-failed', async () => {
    const api = { getUpdates: vi.fn(), sendText: vi.fn(async () => {}) } as any
    const a = createTelegramAdapter(
      { botToken: 't', allowedChatIds: ['111', '222'] },
      api,
      makeDeps(),
    )
    await expect(a.sendMessage('hi')).resolves.toEqual(['111', '222'])
    expect(api.sendText).toHaveBeenCalledWith('111', 'hi')
    await expect(a.sendMessage('hi', '222')).resolves.toEqual(['222'])
    await expect(a.sendMessage('hi', '999')).rejects.toMatchObject({ code: 'target-not-allowed' })
    api.sendText.mockRejectedValueOnce(new Error('sendMessage 500'))
    await expect(a.sendMessage('hi', '111')).rejects.toMatchObject({ code: 'send-failed' })
  })

  it('wecom：未连接 → not-connected；已连接 → respond 每个目标', async () => {
    const respond = vi.fn()
    let connected = false
    const api = { isConnected: () => connected, respond } as any
    const a = createWecomAdapter({ botId: 'b', botSecret: 's', allowedUserIds: ['u1'] }, api, {
      ...makeDeps(),
      runCrsiCommand: undefined,
    } as any)
    await expect(a.sendMessage('hi')).rejects.toMatchObject({ code: 'not-connected' })
    connected = true
    await expect(a.sendMessage('hi')).resolves.toEqual(['u1'])
    expect(respond).toHaveBeenCalledWith('u1', 'hi')
  })

  it('dingtalk：无 sessionWebhook → no-session-webhook；入站后可用最近 webhook 主动发送', async () => {
    const reply = vi.fn(async () => {})
    const api = { reply } as any
    const deps = makeDeps()
    const a = createDingtalkAdapter(
      { clientId: 'id', clientSecret: 's', allowedStaffIds: ['s1', 's2'] },
      api,
      deps,
    )
    await expect(a.sendMessage('hi')).rejects.toMatchObject({ code: 'no-session-webhook' })
    await a.handleMessage({
      staffId: 's1',
      conversationId: 'c1',
      msgId: 'm1',
      text: 'ping',
      sessionWebhook: 'https://oapi.example/wh/s1',
    })
    reply.mockClear()
    await expect(a.sendMessage('hi', 's1')).resolves.toEqual(['s1'])
    expect(reply).toHaveBeenCalledWith('https://oapi.example/wh/s1', 'hi')
    await expect(a.sendMessage('hi')).resolves.toEqual(['s1'])
    await expect(a.sendMessage('hi', 's2')).rejects.toMatchObject({ code: 'no-session-webhook' })
    reply.mockRejectedValueOnce(new Error('dingtalk reply 500'))
    await expect(a.sendMessage('hi', 's1')).rejects.toMatchObject({ code: 'send-failed' })
  })
})
