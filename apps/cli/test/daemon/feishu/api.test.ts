import { describe, it, expect, vi, beforeEach } from 'vitest'

const createMock = vi.fn()
const messageCreateMock = vi.fn()
vi.mock('@larksuiteoapi/node-sdk', () => ({
  AppType: { SelfBuild: 1 },
  Domain: { Feishu: 'feishu' },
  Client: class {
    im: any
    constructor(opts: unknown) {
      createMock(opts)
      this.im = { message: { create: messageCreateMock } }
    }
  },
}))

import { createFeishuApi } from '../../../src/daemon/feishu/api.js'

const config = {
  appId: 'app-1',
  appSecret: 'sec-1',
  encryptKey: 'key',
  verificationToken: 'tok',
  allowedOpenIds: [],
}

beforeEach(() => {
  createMock.mockClear()
  messageCreateMock.mockClear()
})

describe('createFeishuApi.sendCard', () => {
  it('sends msg_type:interactive with JSON string content', async () => {
    const api = createFeishuApi(config)
    const card = { header: { title: { tag: 'plain_text', content: '审批' } } }
    await api.sendCard('ou_1', card)
    expect(messageCreateMock).toHaveBeenCalledWith({
      params: { receive_id_type: 'open_id' },
      data: { receive_id: 'ou_1', msg_type: 'interactive', content: JSON.stringify(card) },
    })
  })
})

describe('createFeishuApi.sendText', () => {
  it('构造 Client 并调用 im.message.create', async () => {
    const api = createFeishuApi(config)
    await api.sendText('ou_1', 'hello')
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({ appId: 'app-1', appSecret: 'sec-1' }),
    )
    expect(messageCreateMock).toHaveBeenCalledWith({
      params: { receive_id_type: 'open_id' },
      data: { receive_id: 'ou_1', msg_type: 'text', content: JSON.stringify({ text: 'hello' }) },
    })
  })
})
