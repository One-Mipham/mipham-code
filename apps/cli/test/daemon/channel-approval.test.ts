import { describe, it, expect, vi } from 'vitest'
import { buildApprovalCard, createChannelApprovalBroker } from '../../src/daemon/channel-approval'
import type { ApprovalChoice, ApprovalRequest } from '../../src/core/approval-prompt'
import type { ApprovalCard, ChannelRegistry } from '../../src/daemon/channel-outbound'

function request(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    tool: 'Bash',
    input: { command: 'rm -rf build' },
    mode: 'default',
    reason: 'tool-default',
    rule: 'Bash(rm -rf build)',
    cwd: '/repo',
    ...overrides,
  }
}

function makeRegistry(overrides: Partial<Pick<ChannelRegistry, 'list' | 'sendApprovalCard'>> = {}) {
  const sent: Array<{ channel: string; card: ApprovalCard }> = []
  const sendApprovalCard = vi.fn(async (channel: string, card: ApprovalCard) => {
    sent.push({ channel, card })
    return { channel: channel as any, delivered: [`target-${channel}`] }
  })
  return {
    registry: {
      list: () => ['feishu', 'slack'],
      sendApprovalCard,
      ...overrides,
    },
    sendApprovalCard,
    sent,
  }
}

describe('buildApprovalCard', () => {
  it('renders tool, mode/reason, command, cwd and rule; marks allowAlways', () => {
    const card = buildApprovalCard('ap-1', request())
    expect(card.id).toBe('ap-1')
    expect(card.title).toContain('权限审批')
    expect(card.text).toContain('工具：Bash')
    expect(card.text).toContain('模式：default · 原因：tool-default')
    expect(card.text).toContain('内容：$ rm -rf build')
    expect(card.text).toContain('目录：/repo')
    expect(card.text).toContain('始终允许规则：Bash(rm -rf build)')
    expect(card.allowAlways).toBe(true)
  })

  it('uses file_path for file tools and omits allowAlways without a rule', () => {
    const card = buildApprovalCard('ap-2', {
      tool: 'Read',
      input: { file_path: '/repo/a.ts' },
      mode: 'default',
      reason: 'ask-rule',
      cwd: '/repo',
    })
    expect(card.text).toContain('内容：/repo/a.ts')
    expect(card.allowAlways).toBeUndefined()
  })

  it('falls back to JSON for other shapes and truncates very long details', () => {
    const long = { x: 'y'.repeat(600) }
    const card = buildApprovalCard('ap-3', {
      tool: 'Custom',
      input: long,
      mode: 'default',
      reason: 'tool-default',
    })
    expect(card.text).toContain('内容：{"x":"yyyy')
    expect(card.text.length).toBeLessThan(700)
    expect(card.text).toContain('…')
  })
})

describe('createChannelApprovalBroker', () => {
  it('broadcasts the card to every registered channel and resolves allow-once via /approve', async () => {
    const { registry, sent } = makeRegistry()
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => 'ap-test1',
    })
    const pending = broker.request(request())
    expect(broker.pendingCount()).toBe(1)

    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent.map((x) => x.channel)).toEqual(['feishu', 'slack'])
    expect(sent[0]!.card.id).toBe('ap-test1')

    const reply = broker.handleCommand('/approve ap-test1')
    expect(reply).toContain('已批准')
    await expect(pending).resolves.toBe('allow-once')
    expect(broker.pendingCount()).toBe(0)
    expect(broker.handleCommand('/approve ap-test1')).toContain('不存在或已处理')
  })

  it('supports /deny and /approve <id> always (case-insensitive)', async () => {
    const { registry } = makeRegistry()
    let seq = 0
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => `ap-${++seq}`,
    })

    const denied = broker.request(request())
    expect(broker.handleCommand('/DENY ap-1')).toContain('已拒绝')
    await expect(denied).resolves.toBe('deny')

    const always = broker.request(request())
    expect(broker.handleCommand('/approve ap-2 ALWAYS')).toContain('已始终允许')
    await expect(always).resolves.toBe('allow-always')
  })

  it('first answer wins; later answers do not override it', async () => {
    const { registry } = makeRegistry()
    let seq = 0
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => `ap-${++seq}`,
    })
    const pending = broker.request(request())
    expect(broker.resolve('ap-1', 'allow-once')).toBe(true)
    expect(broker.resolve('ap-1', 'deny')).toBe(false)
    expect(broker.handleCommand('/deny ap-1')).toContain('不存在或已处理')
    await expect(pending).resolves.toBe('allow-once')
  })

  it('no channels configured ⇒ deny immediately and never calls sendApprovalCard', async () => {
    const sendApprovalCard = vi.fn()
    const broker = createChannelApprovalBroker({
      registry: { list: () => [], sendApprovalCard },
    })
    await expect(broker.request(request())).resolves.toBe('deny')
    expect(sendApprovalCard).not.toHaveBeenCalled()
  })

  it('all channels fail to deliver ⇒ deny; partial failure still waits for an answer', async () => {
    const allFail = createChannelApprovalBroker({
      registry: {
        list: () => ['feishu', 'slack'],
        sendApprovalCard: vi.fn(async () => {
          throw new Error('down')
        }),
      },
    })
    await expect(allFail.request(request())).resolves.toBe('deny')

    const errors: unknown[] = []
    let seq = 0
    const broker = createChannelApprovalBroker({
      registry: {
        list: () => ['feishu', 'slack'],
        sendApprovalCard: vi.fn(async (channel: string) => {
          if (channel === 'feishu') throw new Error('offline')
          return { channel: 'slack' as any, delivered: ['C1'] }
        }),
      },
      onError: (err) => errors.push(err),
      generateId: () => `ap-${++seq}`,
    })
    const pending = broker.request(request())
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect(broker.pendingCount()).toBe(1)
    expect(broker.handleCommand('/approve ap-1')).toContain('已批准')
    await expect(pending).resolves.toBe('allow-once')
  })

  it('times out to deny', async () => {
    vi.useFakeTimers()
    try {
      const { registry } = makeRegistry()
      const broker = createChannelApprovalBroker({
        registry,
        timeoutMs: 50,
        generateId: () => 'ap-timeout',
      })
      const pending = broker.request(request())
      await vi.advanceTimersByTimeAsync(60)
      await expect(pending).resolves.toBe('deny')
      expect(broker.pendingCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('close denies all pending requests and clears timers', async () => {
    const { registry } = makeRegistry()
    let seq = 0
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => `ap-${++seq}`,
    })
    const a = broker.request(request())
    const b = broker.request(request())
    broker.close()
    await expect(a).resolves.toBe('deny')
    await expect(b).resolves.toBe('deny')
    expect(broker.pendingCount()).toBe(0)
  })

  it('handleCommand returns null for non-approval text and usage for malformed commands', () => {
    const { registry } = makeRegistry()
    const broker = createChannelApprovalBroker({ registry })
    expect(broker.handleCommand('hello')).toBeNull()
    expect(broker.handleCommand('/crsi stats')).toBeNull()
    expect(broker.handleCommand('/approve')).toContain('用法')
    expect(broker.handleCommand('/approve ap-1 extra')).toContain('用法')
    expect(broker.handleCommand('/deny ap-1 something')).toContain('用法')
    expect(broker.handleCommand('/approve ap-missing')).toContain('不存在或已处理')
  })

  it('accepts backticked ids (Slack context formatting)', async () => {
    const { registry } = makeRegistry()
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => 'ap-backtick',
    })
    const pending = broker.request(request())
    expect(broker.handleCommand('/approve `ap-backtick`')).toContain('已批准')
    await expect(pending).resolves.toBe('allow-once')
  })

  it('resolves choice types directly through resolve()', async () => {
    const { registry } = makeRegistry()
    const broker = createChannelApprovalBroker({
      registry,
      generateId: () => 'ap-direct',
    })
    const pending = broker.request(request())
    const choice: ApprovalChoice = 'allow-always'
    expect(broker.resolve('ap-direct', choice)).toBe(true)
    await expect(pending).resolves.toBe(choice)
  })
})
