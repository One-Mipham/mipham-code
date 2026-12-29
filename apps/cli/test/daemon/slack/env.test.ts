import { describe, it, expect, afterEach } from 'vitest'
import { parseSlackEnv } from '../../../src/daemon/slack/env.js'

afterEach(() => {
  delete process.env.SLACK_BOT_TOKEN
  delete process.env.SLACK_APP_TOKEN
  delete process.env.SLACK_ALLOWED_CHANNEL_IDS
})

describe('parseSlackEnv', () => {
  it('缺 botToken 或 appToken → null（fail-closed）', () => {
    process.env.SLACK_APP_TOKEN = 'xapp-1'
    expect(parseSlackEnv()).toBeNull()
    delete process.env.SLACK_APP_TOKEN
    process.env.SLACK_BOT_TOKEN = 'xoxb-1'
    expect(parseSlackEnv()).toBeNull()
  })

  it('两个 token 齐全 → 无白名单时空数组', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1'
    process.env.SLACK_APP_TOKEN = 'xapp-1'
    expect(parseSlackEnv()).toEqual({
      botToken: 'xoxb-1',
      appToken: 'xapp-1',
      allowedChannelIds: [],
    })
  })

  it('白名单逗号分隔 trim + 过滤空项', () => {
    process.env.SLACK_BOT_TOKEN = 'xoxb-1'
    process.env.SLACK_APP_TOKEN = 'xapp-1'
    process.env.SLACK_ALLOWED_CHANNEL_IDS = ' C1 , C2 ,,  '
    expect(parseSlackEnv()!.allowedChannelIds).toEqual(['C1', 'C2'])
  })
})
