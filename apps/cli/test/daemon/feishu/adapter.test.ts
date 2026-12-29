import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.spyOn(console, 'error').mockImplementation(() => {})

const messageCreateMock = vi.fn()
const sdkInvokeMock = vi.fn()

vi.mock('@larksuiteoapi/node-sdk', () => ({
  AppType: { SelfBuild: 1 },
  Domain: { Feishu: 'feishu' },
  Client: class {
    im = { message: { create: messageCreateMock } }
  },
  EventDispatcher: class {
    register(map: Record<string, (data: any) => unknown>) {
      this._map = map
      return this
    }
    _map: Record<string, (data: any) => unknown> = {}
    async invoke(assigned: unknown) {
      return sdkInvokeMock(assigned, this._map)
    }
  },
}))

import { createFeishuAdapter } from '../../../src/daemon/feishu/adapter.js'

const config = {
  appId: 'a',
  appSecret: 's',
  encryptKey: 'k',
  verificationToken: 't',
  allowedOpenIds: ['ou_1'],
}

const textEventBody = {
  message: {
    chat_id: 'c1',
    message_id: 'm1',
    message_type: 'text',
    content: JSON.stringify({ text: 'hi' }),
  },
  sender: { sender_id: { open_id: 'ou_1' } },
}

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({
        id: 'sess-1',
        name: 'feishu-ou_1',
        cwd: '/tmp',
        provider: 'anthropic',
        model: 'claude',
      })),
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

// 默认让 SDK EventDispatcher.invoke 模拟「验签通过 + 派发 handler」
function mockSdkDispatch() {
  sdkInvokeMock.mockImplementation(
    async (_assigned: unknown, map: Record<string, (data: any) => unknown>) => {
      const handler = map['im.message.receive_v1']
      if (!handler) return 'no im.message.receive_v1 event handle'
      return await handler(_assigned)
    },
  )
}

function requestWithBody(body: unknown): Request {
  return new Request('http://x', { method: 'POST', body: JSON.stringify(body) })
}

beforeEach(() => {
  messageCreateMock.mockReset()
  sdkInvokeMock.mockReset()
  mockSdkDispatch()
})

describe('createFeishuAdapter', () => {
  it('handleEvent 回显 challenge', async () => {
    const a = createFeishuAdapter(config, makeDeps())
    const res = await a.handleEvent(requestWithBody({ challenge: 'abc' }))
    expect(await res.json()).toEqual({ challenge: 'abc' })
  })

  it('白名单 miss → 不跑 prompt，返回 200', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter({ ...config, allowedOpenIds: [] }, deps)
    const res = await a.handleEvent(requestWithBody(textEventBody))
    expect(res.status).toBe(200)
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(messageCreateMock).not.toHaveBeenCalled()
  })

  it('白名单 hit → processPrompt 调用一次 + 回送消息', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(requestWithBody(textEventBody))
    expect(res.status).toBe(200)
    expect(deps.processPrompt).toHaveBeenCalledTimes(1)
    expect(deps.processPrompt).toHaveBeenCalledWith('hi')
    expect(messageCreateMock).toHaveBeenCalledTimes(1)
  })

  it('验签失败（SDK invoke → undefined）→ 4xx', async () => {
    sdkInvokeMock.mockResolvedValue(undefined)
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(requestWithBody(textEventBody))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 1, msg: 'invalid_signature' })
    expect(deps.processPrompt).not.toHaveBeenCalled()
  })

  it('无 handler（SDK invoke → "no X event handle"）→ 4xx', async () => {
    sdkInvokeMock.mockResolvedValue('no im.message.receive_v1 event handle')
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(requestWithBody(textEventBody))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 1, msg: 'no_handler' })
    expect(deps.processPrompt).not.toHaveBeenCalled()
  })

  it('回送失败 → 200（不 rethrow），processPrompt 只跑一次', async () => {
    messageCreateMock.mockRejectedValue(new Error('send failed'))
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(requestWithBody(textEventBody))
    expect(res.status).toBe(200)
    expect(deps.processPrompt).toHaveBeenCalledTimes(1)
  })

  it('超限 body → 413 且不投递（体在解析之前就被拒）', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(requestWithBody({ pad: 'x'.repeat(300 * 1024) }))
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ code: 1, msg: 'payload_too_large' })
    expect(sdkInvokeMock).not.toHaveBeenCalled()
    expect(deps.processPrompt).not.toHaveBeenCalled()
  })

  it('无 Content-Length（chunked）也照样封顶 —— 声明可以缺席，累计读数才是判据', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const chunk = new Uint8Array(64 * 1024)
    let sent = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 8) return controller.close() // 8 × 64 KiB = 512 KiB
        sent++
        controller.enqueue(chunk)
      },
    })
    const req = new Request('http://x', {
      method: 'POST',
      body: stream,
      duplex: 'half',
    } as RequestInit)
    // 自证前件：这条用例只有在那道「廉价的第一道」确实缺席时才说明问题
    expect(req.headers.get('content-length')).toBeNull()
    const res = await a.handleEvent(req)
    expect(res.status).toBe(413)
    expect(deps.processPrompt).not.toHaveBeenCalled()
  })

  it('上限内的体照常投递（正对照：闸不是「什么都拒」）', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter(config, deps)
    const res = await a.handleEvent(
      requestWithBody({ ...textEventBody, pad: 'x'.repeat(64 * 1024) }),
    )
    expect(res.status).toBe(200)
    expect(deps.processPrompt).toHaveBeenCalledTimes(1)
  })
})

describe('createFeishuAdapter — unified outbound sendMessage', () => {
  it('省略目标广播给允许名单、显式目标只发该目标、非白名单目标拒绝', async () => {
    const deps = makeDeps()
    const a = createFeishuAdapter({ ...config, allowedOpenIds: ['ou_1', 'ou_2'] }, deps)
    await expect(a.sendMessage('hi')).resolves.toEqual(['ou_1', 'ou_2'])
    expect(messageCreateMock).toHaveBeenCalledTimes(2)
    messageCreateMock.mockClear()
    await expect(a.sendMessage('hi', 'ou_2')).resolves.toEqual(['ou_2'])
    expect(messageCreateMock).toHaveBeenCalledTimes(1)
    await expect(a.sendMessage('hi', 'ou_9')).rejects.toMatchObject({
      code: 'target-not-allowed',
    })
    expect(messageCreateMock).toHaveBeenCalledTimes(1)
    expect(a.channel).toBe('feishu')
  })

  it('API 失败 → send-failed', async () => {
    messageCreateMock.mockRejectedValue(new Error('feishu boom'))
    const a = createFeishuAdapter(config, makeDeps())
    await expect(a.sendMessage('hi', 'ou_1')).rejects.toMatchObject({ code: 'send-failed' })
  })
})

describe('createFeishuAdapter — approval cards and commands', () => {
  it('sendApprovalCard sends an interactive card to allowed targets and validates target', async () => {
    const a = createFeishuAdapter({ ...config, allowedOpenIds: ['ou_1', 'ou_2'] }, makeDeps())
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: '🔐 审批', text: '工具：Bash', allowAlways: true }),
    ).resolves.toEqual(['ou_1', 'ou_2'])
    expect(messageCreateMock).toHaveBeenCalledTimes(2)
    const call = messageCreateMock.mock.calls[0]![0] as any
    expect(call.data.msg_type).toBe('interactive')
    const card = JSON.parse(call.data.content)
    expect(card.header.title.content).toBe('🔐 审批')
    expect(card.header.template).toBe('orange')
    expect(card.elements[0].text.content).toBe('工具：Bash')
    expect(JSON.stringify(card)).toContain('/approve ap-1 always')

    messageCreateMock.mockClear()
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, 'ou_2'),
    ).resolves.toEqual(['ou_2'])
    expect(messageCreateMock).toHaveBeenCalledTimes(1)
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, 'ou_9'),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    expect(messageCreateMock).toHaveBeenCalledTimes(1)

    messageCreateMock.mockRejectedValueOnce(new Error('boom'))
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, 'ou_1'),
    ).rejects.toMatchObject({ code: 'send-failed' })
  })

  it('/approve command goes to handleApprovalCommand, not the model', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const a = createFeishuAdapter(
      { ...config, allowedOpenIds: ['ou_1'] },
      { ...deps, handleApprovalCommand },
    )
    const body = {
      ...textEventBody,
      message: { ...textEventBody.message, content: JSON.stringify({ text: '/approve ap-1' }) },
    }
    const res = await a.handleEvent(requestWithBody(body))
    expect(res.status).toBe(200)
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(messageCreateMock).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(messageCreateMock.mock.calls[0]![0])).toContain('✅ 已批准')
  })
})
