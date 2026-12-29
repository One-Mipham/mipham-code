import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSlackAdapter } from '../../../src/daemon/slack/adapter.js'

vi.spyOn(console, 'error').mockImplementation(() => {})

const config = { botToken: 'xoxb-1', appToken: 'xapp-1', allowedChannelIds: ['C1'] }

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({ id: 'sess-1', name: 'slack-C1' })),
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
    openConnection: vi.fn(async () => ({ url: 'wss://example' })),
    open: vi.fn(() => new MockWS('wss://example')),
    sendText: vi.fn(async () => {}),
    sendCard: vi.fn(async () => {}),
    parseMessage: vi.fn(),
    parseAction: vi.fn(() => null),
    parseEnvelopeId: vi.fn((f: any) => f?.envelope_id ?? null),
    isDisconnect: vi.fn((f: any) => f?.type === 'disconnect'),
    ack: vi.fn(),
  } as any
}

class MockWS {
  static instances: MockWS[] = []
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  sent: string[] = []
  constructor(_url: string) {
    MockWS.instances.push(this)
  }
  send(d: string) {
    this.sent.push(d)
  }
  close() {
    this.onclose?.()
  }
  emitMessage(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}

afterEach(() => {
  MockWS.instances = []
})

describe('createSlackAdapter', () => {
  it('白名单 miss → 不跑 prompt 不回发', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createSlackAdapter({ ...config, allowedChannelIds: [] }, api, deps)
    await a.handleMessage({ channelId: 'C1', userId: 'U1', text: 'hi', ts: '1' })
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.sendText).not.toHaveBeenCalled()
  })

  it('白名单 hit → 会话映射用 slack channel + 回发最终内容（线程消息回在线程内）', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createSlackAdapter(config, api, deps)
    await a.handleMessage({ channelId: 'C1', userId: 'U1', text: 'hi', ts: '1' })
    expect(deps.sm.getOrCreateByExternalUser).toHaveBeenCalledWith(
      'slack',
      'C1',
      '/tmp',
      'anthropic',
      'claude',
    )
    expect(deps.processPrompt).toHaveBeenCalledWith('hi')
    expect(api.sendText).toHaveBeenCalledWith('C1', '完成！', undefined)

    api.sendText.mockClear()
    await a.handleMessage({
      channelId: 'C1',
      userId: 'U1',
      text: 'again',
      ts: '2',
      threadTs: '1.0',
    })
    expect(api.sendText).toHaveBeenCalledWith('C1', '完成！', '1.0')
  })

  it('统一 sendMessage：广播 / 指定目标 / 非白名单拒绝 / API 错误包成 send-failed', async () => {
    const api = makeApi()
    const a = createSlackAdapter({ ...config, allowedChannelIds: ['C1', 'C2'] }, api, makeDeps())
    await expect(a.sendMessage('hi')).resolves.toEqual(['C1', 'C2'])
    await expect(a.sendMessage('hi', 'C2')).resolves.toEqual(['C2'])
    await expect(a.sendMessage('hi', 'C9')).rejects.toMatchObject({ code: 'target-not-allowed' })
    api.sendText.mockRejectedValueOnce(new Error('slack boom'))
    await expect(a.sendMessage('hi', 'C1')).rejects.toMatchObject({ code: 'send-failed' })
  })

  it('sendApprovalCard sends Block Kit blocks with approve/always/deny actions', async () => {
    const api = makeApi()
    const a = createSlackAdapter(config, api, makeDeps())
    const card = { id: 'ap-1', title: '🔐 审批', text: '工具：Bash', allowAlways: true }
    await expect(a.sendApprovalCard(card)).resolves.toEqual(['C1'])
    const [channelId, payload] = api.sendCard.mock.calls[0]!
    expect(channelId).toBe('C1')
    expect(payload.text).toContain('工具：Bash')
    const actions = payload.blocks.find((b: any) => b.type === 'actions')
    expect(actions.elements.map((b: any) => [b.action_id, b.value])).toEqual([
      ['approval:approve', 'ap-1'],
      ['approval:always', 'ap-1'],
      ['approval:deny', 'ap-1'],
    ])
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, 'C9'),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    api.sendCard.mockRejectedValueOnce(new Error('slack boom'))
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, 'C1'),
    ).rejects.toMatchObject({ code: 'send-failed' })
  })

  it('handleAction maps Block Kit actions to approval commands and replies', async () => {
    const api = makeApi()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const a = createSlackAdapter(config, api, { ...makeDeps(), handleApprovalCommand })

    await a.handleAction({
      channelId: 'C9',
      userId: 'U1',
      actionId: 'approval:approve',
      value: 'ap-1',
    })
    expect(handleApprovalCommand).not.toHaveBeenCalled()

    await a.handleAction({
      channelId: 'C1',
      userId: 'U1',
      actionId: 'approval:always',
      value: 'ap-1',
    })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1 always')
    expect(api.sendText).toHaveBeenCalledWith('C1', '✅ 已批准')

    await a.handleAction({
      channelId: 'C1',
      userId: 'U1',
      actionId: 'approval:deny',
      value: 'ap-1',
    })
    expect(handleApprovalCommand).toHaveBeenLastCalledWith('/deny ap-1')
  })

  it('/approve text goes to handleApprovalCommand instead of the model', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const api = makeApi()
    const a = createSlackAdapter(config, api, { ...deps, handleApprovalCommand })
    await a.handleMessage({ channelId: 'C1', userId: 'U1', text: '/approve ap-1', ts: '1' })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.sendText).toHaveBeenCalledWith('C1', '✅ 已批准', undefined)
  })

  it('start 幂等 + Socket Mode 帧先 ack 再触发 prompt', async () => {
    vi.stubGlobal('WebSocket', MockWS as any)
    const deps = makeDeps()
    const api = makeApi()
    api.parseMessage.mockImplementation((f: any) =>
      f?.type === 'events_api' ? { channelId: 'C1', userId: 'U1', text: f.text, ts: '1' } : null,
    )
    const a = createSlackAdapter(config, api, deps)
    const stop = a.start()
    expect(a.start()).toBe(stop)
    await vi.waitFor(() => expect(MockWS.instances.length).toBe(1))
    const ws = MockWS.instances[0]!
    ws.emitMessage({ type: 'events_api', envelope_id: 'env-1', text: 'hi' })
    await vi.waitFor(() => expect(deps.processPrompt).toHaveBeenCalledWith('hi'))
    expect(api.ack).toHaveBeenCalledWith(ws, 'env-1')
    stop()
    expect(a.channel).toBe('slack')
  })

  it('start 把 interactive 按钮点击交给 handleAction', async () => {
    vi.stubGlobal('WebSocket', MockWS as any)
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const api = makeApi()
    api.parseAction.mockImplementation((f: any) =>
      f?.type === 'interactive'
        ? { channelId: 'C1', userId: 'U1', actionId: f.actionId, value: f.value }
        : null,
    )
    const a = createSlackAdapter(config, api, { ...deps, handleApprovalCommand })
    const stop = a.start()
    await vi.waitFor(() => expect(MockWS.instances.length).toBe(1))
    const ws = MockWS.instances[0]!
    ws.emitMessage({
      type: 'interactive',
      envelope_id: 'env-2',
      actionId: 'approval:approve',
      value: 'ap-1',
    })
    await vi.waitFor(() => expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1'))
    expect(api.ack).toHaveBeenCalledWith(ws, 'env-2')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    stop()
  })
})
