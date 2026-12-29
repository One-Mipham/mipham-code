import { describe, it, expect, vi } from 'vitest'
import { createTelegramAdapter } from '../../../src/daemon/telegram/adapter.js'

vi.spyOn(console, 'error').mockImplementation(() => {})

const config = { botToken: '123:abc', allowedChatIds: ['111'] }

function makeDeps() {
  const processPrompt = vi.fn(async () => ({ ok: true as const }))
  return {
    processPrompt,
    sm: {
      getOrCreateByExternalUser: vi.fn(() => ({ id: 'sess-1', name: 'telegram-111' })),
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
    getUpdates: vi.fn(() => new Promise(() => {})), // 默认挂起，供 start() 测试
    sendText: vi.fn(async () => {}),
    answerCallbackQuery: vi.fn(async () => {}),
  } as any
}

describe('createTelegramAdapter', () => {
  it('白名单 miss → 不跑 prompt 不回发', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createTelegramAdapter({ ...config, allowedChatIds: [] }, api, deps)
    await a.handleMessage({ chatId: '111', messageId: 1, text: 'hi' })
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.sendText).not.toHaveBeenCalled()
  })

  it('白名单 hit → processPrompt 一次 + 回发最终内容', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createTelegramAdapter(config, api, deps)
    await a.handleMessage({ chatId: '111', messageId: 1, text: 'hi' })
    expect(deps.processPrompt).toHaveBeenCalledWith('hi')
    expect(api.sendText).toHaveBeenCalledWith('111', '完成！')
  })

  it('会话映射用 telegram channel', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createTelegramAdapter(config, api, deps)
    await a.handleMessage({ chatId: '111', messageId: 1, text: 'hi' })
    expect(deps.sm.getOrCreateByExternalUser).toHaveBeenCalledWith(
      'telegram',
      '111',
      '/tmp',
      'anthropic',
      'claude',
    )
  })

  it('worker null → 回发「初始化失败」', async () => {
    const deps = makeDeps()
    ;(deps.getOrCreateWorker as any).mockReturnValue(null)
    const api = makeApi()
    const a = createTelegramAdapter(config, api, deps)
    await a.handleMessage({ chatId: '111', messageId: 1, text: 'hi' })
    expect(api.sendText).toHaveBeenCalledWith('111', '（会话初始化失败，请稍后重试）')
  })

  it('回发失败 → 不 rethrow，prompt 只跑一次', async () => {
    const deps = makeDeps()
    const api = makeApi()
    api.sendText.mockRejectedValue(new Error('send failed'))
    const a = createTelegramAdapter(config, api, deps)
    await expect(
      a.handleMessage({ chatId: '111', messageId: 1, text: 'hi' }),
    ).resolves.toBeUndefined()
    expect(deps.processPrompt).toHaveBeenCalledTimes(1)
  })

  it('start 幂等：重复调用返回同一 stop', () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createTelegramAdapter(config, api, deps)
    const s1 = a.start()
    const s2 = a.start()
    expect(s1).toBe(s2)
    s1()
  })

  it('sendApprovalCard sends text + inline keyboard with approve/always/deny buttons', async () => {
    const deps = makeDeps()
    const api = makeApi()
    const a = createTelegramAdapter(config, api, deps)
    const card = { id: 'ap-1', title: '🔐 审批', text: '工具：Bash', allowAlways: true }
    await expect(a.sendApprovalCard(card)).resolves.toEqual(['111'])
    const [chatId, text, opts] = api.sendText.mock.calls[0]!
    expect(chatId).toBe('111')
    expect(text).toContain('工具：Bash')
    expect(text).toContain('/approve ap-1 always')
    const keyboard = opts.reply_markup.inline_keyboard[0]
    expect(keyboard.map((b: any) => b.callback_data)).toEqual([
      'approval:ap-1:approve',
      'approval:ap-1:deny',
      'approval:ap-1:always',
    ])
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, '999'),
    ).rejects.toMatchObject({ code: 'target-not-allowed' })
    api.sendText.mockRejectedValueOnce(new Error('tg boom'))
    await expect(
      a.sendApprovalCard({ id: 'ap-1', title: 't', text: 'x' }, '111'),
    ).rejects.toMatchObject({ code: 'send-failed' })
  })

  it('handleCallback maps button data to approval command and answers the callback', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准审批 ap-1。')
    const api = makeApi()
    const a = createTelegramAdapter(config, api, { ...deps, handleApprovalCommand })

    await a.handleCallback({
      id: 'cb-1',
      chatId: '999',
      messageId: 1,
      data: 'approval:ap-1:approve',
    })
    expect(handleApprovalCommand).not.toHaveBeenCalled()
    expect(api.answerCallbackQuery).not.toHaveBeenCalled()

    await a.handleCallback({
      id: 'cb-1',
      chatId: '111',
      messageId: 1,
      data: 'approval:ap-1:always',
    })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1 always')
    expect(api.answerCallbackQuery).toHaveBeenCalledWith('cb-1', '✅ 已批准审批 ap-1。')

    await a.handleCallback({
      id: 'cb-2',
      chatId: '111',
      messageId: 1,
      data: 'approval:ap-1:deny',
    })
    expect(handleApprovalCommand).toHaveBeenLastCalledWith('/deny ap-1')
  })

  it('/approve text is intercepted before processPrompt', async () => {
    const deps = makeDeps()
    const handleApprovalCommand = vi.fn(() => '✅ 已批准')
    const api = makeApi()
    const a = createTelegramAdapter(config, api, { ...deps, handleApprovalCommand })
    await a.handleMessage({ chatId: '111', messageId: 1, text: '/approve ap-1' })
    expect(handleApprovalCommand).toHaveBeenCalledWith('/approve ap-1')
    expect(deps.processPrompt).not.toHaveBeenCalled()
    expect(api.sendText).toHaveBeenCalledWith('111', '✅ 已批准')
  })
})
