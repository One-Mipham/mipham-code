import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSlackApi } from '../../../src/daemon/slack/api.js'

const fetchMock = vi.fn()
afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

function stubFetch(json: unknown, status = 200) {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(json), { status }))
}

function makeApi() {
  return createSlackApi(
    { botToken: 'xoxb-1', appToken: 'xapp-1', allowedChannelIds: ['C1'] },
    fetchMock as any,
  )
}

class MockWS {
  static instances: MockWS[] = []
  url: string
  sent: string[] = []
  constructor(url: string) {
    this.url = url
    MockWS.instances.push(this)
  }
  send(d: string) {
    this.sent.push(d)
  }
}

describe('createSlackApi.openConnection', () => {
  it('POST apps.connections.open + app token，返回 wss url', async () => {
    stubFetch({ ok: true, url: 'wss://wss.slack.com/link/?ticket=1' })
    await expect(makeApi().openConnection()).resolves.toEqual({
      url: 'wss://wss.slack.com/link/?ticket=1',
    })
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://slack.com/api/apps.connections.open')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer xapp-1')
  })

  it('非 ok 响应 / ok:false 均抛错', async () => {
    stubFetch({}, 500)
    await expect(makeApi().openConnection()).rejects.toThrow('apps.connections.open 500')
    fetchMock.mockReset()
    stubFetch({ ok: false, error: 'invalid_auth' })
    await expect(makeApi().openConnection()).rejects.toThrow('invalid_auth')
  })
})

describe('createSlackApi.sendText', () => {
  it('POST chat.postMessage + bot token + JSON body（thread_ts 按需附带）', async () => {
    stubFetch({ ok: true })
    const api = makeApi()
    await api.sendText('C1', 'hello')
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://slack.com/api/chat.postMessage')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer xoxb-1')
    expect(JSON.parse(init.body as string)).toEqual({ channel: 'C1', text: 'hello' })

    await api.sendText('C1', 'threaded', '123.456')
    const [, init2] = fetchMock.mock.calls[1]! as [string, RequestInit]
    expect(JSON.parse(init2.body as string)).toEqual({
      channel: 'C1',
      text: 'threaded',
      thread_ts: '123.456',
    })
  })

  it('ok:false / 非 2xx 均抛错', async () => {
    stubFetch({ ok: false, error: 'channel_not_found' })
    await expect(makeApi().sendText('C1', 'hi')).rejects.toThrow('channel_not_found')
    fetchMock.mockReset()
    stubFetch({}, 503)
    await expect(makeApi().sendText('C1', 'hi')).rejects.toThrow('chat.postMessage 503')
  })
})

describe('createSlackApi.sendCard / parseAction', () => {
  it('sendCard POST chat.postMessage with fallback text + blocks', async () => {
    stubFetch({ ok: true })
    const api = makeApi()
    const blocks = [{ type: 'section', text: { type: 'mrkdwn', text: 'hi' } }]
    await api.sendCard('C1', { text: 'fallback', blocks })
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://slack.com/api/chat.postMessage')
    expect(JSON.parse(init.body as string)).toEqual({
      channel: 'C1',
      text: 'fallback',
      blocks,
    })
    stubFetch({ ok: false, error: 'not_in_channel' })
    await expect(api.sendCard('C1', { text: 'x', blocks: [] })).rejects.toThrow('not_in_channel')
  })

  it('parseAction parses interactive block_actions and ignores everything else', () => {
    const api = makeApi()
    const frame = {
      type: 'interactive',
      payload: {
        type: 'block_actions',
        channel: { id: 'C1' },
        user: { id: 'U1' },
        actions: [{ action_id: 'approval:approve', value: 'ap-1' }],
      },
    }
    expect(api.parseAction(frame)).toEqual({
      channelId: 'C1',
      userId: 'U1',
      actionId: 'approval:approve',
      value: 'ap-1',
    })
    expect(api.parseAction({ type: 'events_api' })).toBeNull()
    expect(
      api.parseAction({ type: 'interactive', payload: { type: 'view_submission' } }),
    ).toBeNull()
    expect(
      api.parseAction({
        type: 'interactive',
        payload: { type: 'block_actions', channel: { id: 'C1' }, actions: [] },
      }),
    ).toBeNull()
    expect(api.parseAction(null)).toBeNull()
  })
})

describe('createSlackApi.open / parseMessage / ack', () => {
  it('open 用传到的 url 新建 WebSocket', () => {
    vi.stubGlobal('WebSocket', MockWS as any)
    MockWS.instances = []
    makeApi().open('wss://example')
    expect(MockWS.instances[0]!.url).toBe('wss://example')
  })

  it('events_api message → SlackMessage；bot_id / subtype / 非 message / 空文本忽略', () => {
    const api = makeApi()
    const frame = {
      type: 'events_api',
      envelope_id: 'env-1',
      payload: {
        event: {
          type: 'message',
          channel: 'C1',
          user: 'U1',
          text: '  hello  ',
          ts: '1.2',
          thread_ts: '1.0',
        },
      },
    }
    expect(api.parseMessage(frame)).toEqual({
      channelId: 'C1',
      userId: 'U1',
      text: 'hello',
      ts: '1.2',
      threadTs: '1.0',
    })
    expect(api.parseEnvelopeId(frame)).toBe('env-1')
    const base = (event: Record<string, unknown>) => ({
      type: 'events_api',
      payload: { event: { type: 'message', channel: 'C1', text: 'hi', ts: '1', ...event } },
    })
    expect(api.parseMessage(base({ bot_id: 'B1' }))).toBeNull()
    expect(api.parseMessage(base({ subtype: 'message_changed' }))).toBeNull()
    expect(api.parseMessage(base({ text: '   ' }))).toBeNull()
    expect(api.parseMessage(base({ type: 'reaction_added' }))).toBeNull()
    expect(api.parseMessage({ type: 'hello' })).toBeNull()
    expect(api.parseMessage(null)).toBeNull()
  })

  it('ack 发送 envelope_id；isDisconnect 识别 disconnect', () => {
    vi.stubGlobal('WebSocket', MockWS as any)
    const api = makeApi()
    const ws = api.open('wss://x') as unknown as MockWS
    api.ack(ws as unknown as WebSocket, 'env-9')
    expect(JSON.parse(ws.sent[0]!)).toEqual({ envelope_id: 'env-9' })
    expect(api.isDisconnect({ type: 'disconnect' })).toBe(true)
    expect(api.isDisconnect({ type: 'events_api' })).toBe(false)
  })
})
