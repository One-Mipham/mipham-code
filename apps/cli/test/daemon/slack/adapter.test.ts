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
    parseMessage: vi.fn(),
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
})
