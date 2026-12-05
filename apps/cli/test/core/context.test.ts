import { describe, it, expect, vi } from 'vitest'
import type { Message, ContentBlock } from '@mipham/shared'
import { ContextManager } from '../../src/core/context'
import { IMAGE_TOKEN_ESTIMATE, PrefixCacheTracker } from '../../src/core/context-token'
import { SessionLog, deriveMessages, setAssertModelVisibleDebug } from '../../src/core/session-log'

// 会话日志在 `append` 时即落盘（325-009），所以这些用例必须把 home 隔离到临时目录，
// 否则测试会往开发者真实的 `~/.mipham/sessions/` 里追加会话。
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return {
    ...actual,
    homedir: () => `${actual.tmpdir()}/mipham-test-session-context`,
  }
})

function makeContext(maxTokens = 200_000, compactionThreshold = 0.9) {
  return new ContextManager({ maxTokens, compactionThreshold })
}

function makeTextMessage(role: Message['role'], text: string): Message {
  return { role, content: text }
}

function makeBlockMessage(role: Message['role'], blocks: ContentBlock[]): Message {
  return { role, content: blocks }
}

// ── Tests ──

describe('ContextManager', () => {
  // ═══════════════════════════════════════════
  // System Prompt
  // ═══════════════════════════════════════════

  it('should set and get system prompt', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('You are a helpful assistant.')
    expect(ctx.getSystemPrompt()).toBe('You are a helpful assistant.')
  })

  it('should estimate tokens from system prompt on set', () => {
    const ctx = makeContext()
    // 28 chars → ceil(28/4) = 7 tokens
    ctx.setSystemPrompt('You are a helpful assistant.')
    expect(ctx.getEstimatedTokens()).toBe(7)
  })

  it('should start with empty system prompt', () => {
    const ctx = makeContext()
    expect(ctx.getSystemPrompt()).toBe('')
  })

  // ═══════════════════════════════════════════
  // Messages
  // ═══════════════════════════════════════════

  it('should add and retrieve messages', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))
    ctx.addMessage(makeTextMessage('assistant', 'hi there'))

    const msgs = ctx.getMessages()
    expect(msgs).toHaveLength(2)
    expect(msgs[0]!.role).toBe('user')
    expect(msgs[1]!.role).toBe('assistant')
  })

  it('should return a copy of messages (immutable)', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))

    const msgs = ctx.getMessages()
    msgs.push(makeTextMessage('user', 'extra'))

    expect(ctx.getMessages()).toHaveLength(1)
  })

  it('should track token count for string messages', () => {
    const ctx = makeContext()
    // 'hello' = 5 chars → ceil(5/4) = 2 tokens
    ctx.addMessage(makeTextMessage('user', 'hello'))
    expect(ctx.getEstimatedTokens()).toBe(2)
  })

  it('图片块按固定的图片估值计，URL 长度不参与', () => {
    const ctx = makeContext()
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'describe this image' },
      { type: 'image_url', image_url: { url: 'https://example.com/img.png' } },
    ]
    ctx.addMessage(makeBlockMessage('user', blocks))

    const tokens = ctx.getEstimatedTokens()
    expect(tokens).toBeGreaterThanOrEqual(IMAGE_TOKEN_ESTIMATE)
    expect(tokens).toBeLessThan(IMAGE_TOKEN_ESTIMATE + 50) // 文本只有十来个字符

    // 同一个块换成 1000 字符的 data URL：估值不变（图片不是按字节计价的正文）。
    const huge = makeContext()
    huge.addMessage(
      makeBlockMessage('user', [
        { type: 'text', text: 'describe this image' },
        {
          type: 'image_url',
          image_url: { url: `data:image/png;base64,${'A'.repeat(1000)}` },
        },
      ]),
    )
    expect(huge.getEstimatedTokens()).toBe(tokens)
  })

  // ═══════════════════════════════════════════
  // Compaction detection
  // ═══════════════════════════════════════════

  it('should not need compaction when under threshold', () => {
    const ctx = makeContext(1000, 0.9)
    ctx.setSystemPrompt('short') // 5 chars → 2 tokens
    // threshold = 900, estimated = 2
    expect(ctx.needsCompaction()).toBe(false)
  })

  it('should need compaction when over threshold', () => {
    const ctx = makeContext(100, 0.5)
    // threshold = 50
    ctx.setSystemPrompt('A'.repeat(400)) // 400 chars → 100 tokens
    expect(ctx.needsCompaction()).toBe(true)
  })

  it('should need compaction right at threshold boundary', () => {
    const ctx = makeContext(100, 0.9)
    // threshold = 90
    ctx.setSystemPrompt('A'.repeat(400)) // 100 tokens > 90
    expect(ctx.needsCompaction()).toBe(true)
  })

  it('should not need compaction exactly at threshold', () => {
    const ctx = makeContext(100, 0.9)
    // 360 chars → 90 tokens, threshold = 90, needsCompaction checks > (not >=)
    ctx.setSystemPrompt('A'.repeat(360))
    expect(ctx.needsCompaction()).toBe(false)
  })

  // ═══════════════════════════════════════════
  // Compaction behavior
  // ═══════════════════════════════════════════

  it('should truncate to last 20 messages when >30 messages', async () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('system')

    // Add 35 messages
    for (let i = 0; i < 35; i++) {
      ctx.addMessage(makeTextMessage('user', `msg ${i}`))
    }

    await ctx.compact('summary')

    const msgs = ctx.getMessages()
    expect(msgs).toHaveLength(20)
    // Should keep the LAST 20 (msg 15-34)
    expect(msgs[0]!.content as string).toBe('msg 15')
    expect(msgs[19]!.content as string).toBe('msg 34')
  })

  it('should not truncate when <=30 messages', async () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('system')

    for (let i = 0; i < 25; i++) {
      ctx.addMessage(makeTextMessage('user', `msg ${i}`))
    }

    await ctx.compact('summary')
    expect(ctx.getMessages()).toHaveLength(25)
  })

  it('should re-estimate tokens after compaction', async () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('sys')

    for (let i = 0; i < 35; i++) {
      ctx.addMessage(makeTextMessage('user', 'm')) // 1 char → 1 token each
    }

    await ctx.compact('summary')

    // system: 'sys' → ceil(3/4) = 1 token
    // 20 messages × 1 char each → 20 tokens
    // Total: 21 tokens
    expect(ctx.getEstimatedTokens()).toBe(21)
  })

  // ═══════════════════════════════════════════
  // Compaction — 二次压缩（触发尺与削减尺不是同一把）
  // ═══════════════════════════════════════════

  it('压完仍超预算时再压一趟，且压得更狠（keep 20 → 10）', async () => {
    // 阈值 = 100 × 0.9 = 90；每条 20 字符 = 5 token
    const ctx = makeContext(100, 0.9)
    ctx.setSystemPrompt('sys')
    for (let i = 0; i < 35; i++) ctx.addMessage(makeTextMessage('user', `msg ${i}`.padEnd(20, '.')))

    expect(ctx.needsCompaction()).toBe(true)
    await ctx.compact('summary')

    const msgs = ctx.getMessages()
    // 第一趟 35 → 20 后仍是 101 token > 90 ⇒ 第二趟 20 → 10
    expect(msgs).toHaveLength(10)
    expect(msgs[0]!.content as string).toMatch(/^msg 25/)
    expect(msgs[9]!.content as string).toMatch(/^msg 34/)
    expect(ctx.needsCompaction()).toBe(false)
  })

  it('一趟就够时不多跑第二趟 —— 复查不是「无条件再压一次」', async () => {
    // 阈值 = 1000 × 0.9 = 900；35 条 × 5 token = 175，第一趟后远低于阈值
    const ctx = makeContext(1000, 0.9)
    ctx.setSystemPrompt('sys')
    for (let i = 0; i < 35; i++) ctx.addMessage(makeTextMessage('user', `msg ${i}`.padEnd(20, '.')))

    await ctx.compact('summary')

    // 第二趟若无条件跑，这里会是 10
    expect(ctx.getMessages()).toHaveLength(20)
  })

  it('两趟按条数压完仍超预算 ⇒ 终端一趟按预算削到底（有界，不再恒超）', async () => {
    // 阈值 90；每条 40 字符 = 10 token
    const ctx = makeContext(100, 0.9)
    ctx.setSystemPrompt('sys')
    for (let i = 0; i < 35; i++) ctx.addMessage(makeTextMessage('user', `msg ${i}`.padEnd(40, '.')))

    await ctx.compact('summary') // 两趟 + 终端一趟 ⇒ 必然返回

    expect(ctx.getMessages().length).toBeLessThan(10)
    // 这条是本轮改动的要害：从前这里断言的是 `true`（压完仍超，下一轮再压同一个
    // 空操作，直到上游拒收）。终端一趟的存在就是为了让这句话变成 `false`。
    expect(ctx.needsCompaction()).toBe(false)
    // 丢掉的要留痕，且说清楚「没经摘要」—— 模型不该把没见过的东西当成没发生过。
    expect(String(ctx.getMessages()[0]!.content)).toMatch(/^\[\d+ earlier messages? omitted/)
  })

  it('超预算的短会话也会被压：≤30 条不再等于「什么都不做」', async () => {
    // 这条钉的是**有意的行为变化**。旧实现对 ≤30 条直接 no-op，**即便它已超 token 预算** ——
    // 而那种会话正是「判着要压、却压不动」这个缺口本身，不是它之外的例外。
    const over = makeContext(100, 0.9) // 阈值 90；25 条 × 10 token = 250
    over.setSystemPrompt('sys')
    for (let i = 0; i < 25; i++)
      over.addMessage(makeTextMessage('user', `msg ${i}`.padEnd(40, '.')))
    await over.compact('summary')
    expect(over.getMessages().length).toBeLessThan(10)
    expect(over.needsCompaction()).toBe(false)

    // 正对照：同样 25 条、预算充裕 ⇒ 一条都不动。
    // 没有这一半，上面那半在「守卫被整个删掉」时也会绿。
    const roomy = makeContext(200_000, 0.9)
    roomy.setSystemPrompt('sys')
    for (let i = 0; i < 25; i++) roomy.addMessage(makeTextMessage('user', 'msg'))
    await roomy.compact('summary')
    expect(roomy.getMessages()).toHaveLength(25)
  })

  it('消息很少但消息本身很大：按条数的闸一次都不放行，终端一趟按预算削', async () => {
    // 阈值 9000；8 条消息里 4 条各 20000 字符（≈5000 token），合计 ≈20000 token。
    // 两趟的 `minLength`（30 / 10）都够不着它 —— 这正是「判着要压、压完没动」的形状。
    const ctx = makeContext(10_000, 0.9)
    const big = 'x'.repeat(20_000)
    ctx.addMessage(makeTextMessage('user', 'start'))
    for (let i = 0; i < 4; i++) {
      ctx.addMessage(makeTextMessage('assistant', `step ${i}`))
      ctx.addMessage(makeTextMessage('user', big))
    }
    expect(ctx.getMessageCount()).toBeLessThanOrEqual(10) // 前提：条数闸确实够不着
    expect(ctx.needsCompaction()).toBe(true)

    await ctx.compact('summary')

    expect(ctx.needsCompaction()).toBe(false)
    expect(ctx.getMessageCount()).toBeLessThan(9)
  })

  it('单条消息自己就超预算：没有可丢的 ⇒ 截内容，且写明截了多少', async () => {
    const ctx = makeContext(10_000, 0.9)
    ctx.addMessage(makeTextMessage('user', 'y'.repeat(200_000)))
    expect(ctx.needsCompaction()).toBe(true)

    await ctx.compact('summary')

    expect(ctx.needsCompaction()).toBe(false)
    const only = ctx.getMessages()
    expect(only).toHaveLength(1)
    expect(String(only[0]!.content)).toContain('truncated to fit the context budget')
  })

  it('最后一条自己就超预算、前面还有可丢的 ⇒ 仍然要截那条，不能「削完还超」', async () => {
    // 丢弃循环对**最后一条无条件保留**，所以超额的那条完全可能活下来；此时
    // `dropped.length` 已经 > 0。旧判据拿它当「有没有东西可丢」，于是跳过了截断，
    // 加上通知后仍然超预算 —— 下一轮再进同一趟，做同一个空操作。
    const ctx = makeContext(10_000, 0.9)
    ctx.addMessage(makeTextMessage('user', 'start'))
    ctx.addMessage(makeTextMessage('user', 'z'.repeat(200_000)))
    expect(ctx.needsCompaction()).toBe(true)

    await ctx.compact('summary')

    expect(ctx.needsCompaction()).toBe(false)
  })

  // ═══════════════════════════════════════════
  // Clear
  // ═══════════════════════════════════════════

  it('should clear all messages', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))
    ctx.addMessage(makeTextMessage('assistant', 'world'))

    ctx.clear()
    expect(ctx.getMessages()).toHaveLength(0)
  })

  it('should reset estimated tokens to system prompt only on clear', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('abcd') // 4 chars → 1 token
    ctx.addMessage(makeTextMessage('user', 'hello world')) // +3 tokens

    ctx.clear()
    expect(ctx.getEstimatedTokens()).toBe(1)
  })

  // ═══════════════════════════════════════════
  // Token estimation edges
  // ═══════════════════════════════════════════

  it('should estimate 0 tokens for empty text', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('')
    expect(ctx.getEstimatedTokens()).toBe(0)
  })

  it('should accumulate tokens from multiple messages', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('A'.repeat(100)) // 100 chars → 25 tokens

    ctx.addMessage(makeTextMessage('user', 'B'.repeat(40))) // +10 tokens
    ctx.addMessage(makeTextMessage('assistant', 'C'.repeat(80))) // +20 tokens

    expect(ctx.getEstimatedTokens()).toBe(55)
  })

  // ═══════════════════════════════════════════
  // Checkpoint / Rewind
  // ═══════════════════════════════════════════

  it('should save and list checkpoints', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))
    ctx.addMessage(makeTextMessage('assistant', 'hi'))

    ctx.saveCheckpoint('test-checkpoint')
    const cps = ctx.getCheckpoints()

    expect(cps).toHaveLength(1)
    expect(cps[0]!.label).toBe('test-checkpoint')
    expect(cps[0]!.messageCount).toBe(2)
  })

  it('should auto-increment checkpoint IDs', () => {
    const ctx = makeContext()
    const id1 = ctx.saveCheckpoint('first')
    const id2 = ctx.saveCheckpoint('second')
    expect(id2).toBeGreaterThan(id1)
  })

  it('should restore to a checkpoint', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'msg1'))
    ctx.addMessage(makeTextMessage('assistant', 'reply1'))
    ctx.saveCheckpoint('after-msg1')

    // Add more messages
    ctx.addMessage(makeTextMessage('user', 'msg2'))
    ctx.addMessage(makeTextMessage('assistant', 'reply2'))

    const result = ctx.restoreCheckpoint()
    expect(result.restored).toBe(true)
    expect(result.messageCount).toBe(2)
    expect(result.label).toBe('after-msg1')

    const msgs = ctx.getMessages()
    expect(msgs).toHaveLength(2)
    expect(msgs[0]!.content as string).toBe('msg1')
  })

  it('回退落成日志事件 —— 从日志重投影不会让被回退的那一轮回来', () => {
    const ctx = makeContext()
    const log = new SessionLog('rewind-regression')
    ctx.setLog(log)

    ctx.addMessage(makeTextMessage('user', 'msg1'))
    ctx.addMessage(makeTextMessage('assistant', 'reply1'))
    ctx.saveCheckpoint('after-msg1')
    ctx.addMessage(makeTextMessage('user', 'msg2'))
    ctx.addMessage(makeTextMessage('assistant', 'reply2'))

    ctx.restoreCheckpoint()

    // 内存里的投影立刻是对的
    expect(ctx.getMessages()).toHaveLength(2)

    // 关键的另一半：`--resume` / `/resume` 是从日志**重投影**的。不落事件时这里会拿回
    // 4 条 —— 用户回退了，下次恢复那一轮又原样回来（而且屏幕上还看不见它回来了）。
    expect(log.events().some((e) => e.type === 'rewind')).toBe(true)
    expect(deriveMessages(log.events())).toEqual(ctx.getMessages())
  })

  it('should restore specific checkpoint by ID', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'msg1'))
    const id1 = ctx.saveCheckpoint('first')

    ctx.addMessage(makeTextMessage('user', 'msg2'))
    ctx.saveCheckpoint('second')

    ctx.addMessage(makeTextMessage('user', 'msg3'))

    // Restore to first checkpoint
    const result = ctx.restoreCheckpoint(id1)
    expect(result.restored).toBe(true)
    expect(result.label).toBe('first')

    const msgs = ctx.getMessages()
    expect(msgs).toHaveLength(1)
    expect(msgs[0]!.content as string).toBe('msg1')
  })

  it('should report failure when no checkpoints exist', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))

    const result = ctx.restoreCheckpoint()
    expect(result.restored).toBe(false)
    expect(result.messageCount).toBe(1)
  })

  it('should restore tokens alongside messages', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('sys') // 3 chars → 1 token
    ctx.addMessage(makeTextMessage('user', 'hello')) // 5 chars → 2 tokens

    ctx.saveCheckpoint('token-check')

    ctx.addMessage(makeTextMessage('user', 'additional content here')) // +tokens

    const beforeRestore = ctx.getEstimatedTokens()
    expect(beforeRestore).toBeGreaterThan(3) // > 1+2=3

    ctx.restoreCheckpoint()
    expect(ctx.getEstimatedTokens()).toBe(3) // back to system+original msg
  })

  it('should keep only last 10 checkpoints', () => {
    const ctx = makeContext()
    for (let i = 0; i < 15; i++) {
      ctx.saveCheckpoint(`cp-${i}`)
    }

    const cps = ctx.getCheckpoints()
    expect(cps).toHaveLength(10)
    expect(cps[0]!.label).toBe('cp-5') // first 5 were dropped
    expect(cps[9]!.label).toBe('cp-14')
  })

  it('should deep-clone messages on save and not mutate on restore', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'original'))
    ctx.saveCheckpoint('deep-clone')

    // Modify after checkpoint
    ctx.addMessage(makeTextMessage('user', 'modified'))
    expect(ctx.getMessages()).toHaveLength(2)

    // Restore
    ctx.restoreCheckpoint()
    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.getMessages()[0]!.content as string).toBe('original')

    // Save another checkpoint and verify original is still intact
    ctx.saveCheckpoint('after-restore')
    ctx.addMessage(makeTextMessage('user', 'new-msg'))
    ctx.restoreCheckpoint()
    expect(ctx.getMessages()).toHaveLength(1)
    expect(ctx.getMessages()[0]!.content as string).toBe('original')
  })

  it('should clear checkpoints on clear()', () => {
    const ctx = makeContext()
    ctx.addMessage(makeTextMessage('user', 'hello'))
    ctx.saveCheckpoint('pre-clear')
    expect(ctx.getCheckpoints()).toHaveLength(1)

    ctx.clear()
    expect(ctx.getCheckpoints()).toHaveLength(0)
    expect(ctx.getMessages()).toHaveLength(0)
  })

  it('should return getMessageCount', () => {
    const ctx = makeContext()
    expect(ctx.getMessageCount()).toBe(0)
    ctx.addMessage(makeTextMessage('user', 'a'))
    ctx.addMessage(makeTextMessage('assistant', 'b'))
    expect(ctx.getMessageCount()).toBe(2)
  })

  it('should getLastCheckpointId when checkpoints exist', () => {
    const ctx = makeContext()
    expect(ctx.getLastCheckpointId()).toBeUndefined()

    const id = ctx.saveCheckpoint('test')
    expect(ctx.getLastCheckpointId()).toBe(id)
  })

  // ═══════════════════════════════════════════
  // updateMaxTokens / getMaxTokens
  // ═══════════════════════════════════════════

  it('should update max tokens dynamically', () => {
    const ctx = makeContext(100_000)
    expect(ctx.getMaxTokens()).toBe(100_000)

    ctx.updateMaxTokens(500_000)
    expect(ctx.getMaxTokens()).toBe(500_000)
  })

  it('should update max tokens to 1M for large context windows', () => {
    const ctx = makeContext(200_000)
    expect(ctx.getMaxTokens()).toBe(200_000)

    ctx.updateMaxTokens(1_000_000)
    expect(ctx.getMaxTokens()).toBe(1_000_000)
  })

  it('should respect compaction threshold after max tokens update', () => {
    const ctx = makeContext(200_000, 0.9)
    // At 200K tokens max, threshold = 180K → won't compact with small content
    ctx.setSystemPrompt('small prompt')
    expect(ctx.needsCompaction()).toBe(false)

    // Update to a tiny max — should now need compaction
    ctx.updateMaxTokens(10)
    // threshold = 9 tokens, 'small prompt' = 12 chars → ceil(12/4) = 3 → still under
    // But needsCompaction checks >, not >=, so 3 > 9 is false
    ctx.setSystemPrompt('larger prompt content here') // ~28 chars → 7 tokens, > 9? no
    // Use a really large prompt to trigger
    ctx.setSystemPrompt('A'.repeat(1000)) // 250 tokens > 9 threshold → true
    expect(ctx.needsCompaction()).toBe(true)

    // Restore to large max
    ctx.updateMaxTokens(1_000_000)
    expect(ctx.needsCompaction()).toBe(false)
  })
})

describe('ContextManager log integration', () => {
  it('addMessage appends events to an attached log', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('cm-test')
    cm.setLog(log)
    cm.addMessage({ role: 'user', content: 'hi' })
    cm.addMessage({ role: 'assistant', content: 'hello' })
    expect(deriveMessages(log.events())).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])
  })

  it('behaves unchanged when no log is attached', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    cm.addMessage({ role: 'user', content: 'hi' })
    expect(cm.getMessages()).toEqual([{ role: 'user', content: 'hi' }])
    expect(cm.getLog()).toBeUndefined()
  })

  it('restoreLog sets log as source without re-appending', () => {
    const log = new SessionLog('restore-test')
    log.append({ type: 'session/start', at: 1, sessionId: 'restore-test' })
    log.append({ type: 'user/message', at: 1, message: { role: 'user', content: 'hi' } })
    log.append({ type: 'assistant/message', at: 1, message: { role: 'assistant', content: 'yo' } })

    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    cm.restoreLog(log)
    expect(cm.getMessages()).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'yo' },
    ])
    expect(deriveMessages(cm.getLog()!.events())).toHaveLength(2) // 未重复写通
  })

  // `index.tsx:584-585` 就是**这个顺序**：先 `restoreLog`（含消息的完整估值），
  // 后 `setSystemPrompt`。若后者只按系统提示重算，`--resume` 一进去估值就偏低 ⇒
  // `needsCompaction()` 长期偏 false ⇒ 压缩迟触发（context 越滚越大才动手）。
  it('restoreLog 之后 setSystemPrompt 不把含消息的估值覆盖成偏低值', () => {
    const big = 'x'.repeat(4000)
    const log = new SessionLog('resume-estimate-test')
    log.append({ type: 'session/start', at: 1, sessionId: 'resume-estimate-test' })
    log.append({ type: 'user/message', at: 1, message: { role: 'user', content: big } })

    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    cm.restoreLog(log)
    cm.setSystemPrompt('sys')

    // 对照：同一句系统提示、**没有消息**。恢复出来的估值必须**大于**它 —— 多出来的
    // 就是那条消息。改成「只算提示」的实现会让两个数相等，判据随之变红。
    const bare = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    bare.setSystemPrompt('sys')
    expect(cm.getEstimatedTokens()).toBeGreaterThan(bare.getEstimatedTokens())

    // 再设一次同样的提示：估值不许变（幂等 —— 顺手挡住「每次设都叠一遍」那种错法）。
    const first = cm.getEstimatedTokens()
    cm.setSystemPrompt('sys')
    expect(cm.getEstimatedTokens()).toBe(first)
  })

  it('addMessage does not throw when invariant holds (debug on)', () => {
    setAssertModelVisibleDebug(true)
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('assert-debug-test')
    cm.setLog(log)
    expect(() => {
      cm.addMessage({ role: 'user', content: 'hi' })
      cm.addMessage({ role: 'assistant', content: 'hello' })
    }).not.toThrow()
  })

  it('throws when messages diverge from log (debug on)', () => {
    setAssertModelVisibleDebug(true)
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('assert-debug-throw-test')
    cm.setLog(log)
    cm.addMessage({ role: 'user', content: 'logged' })
    cm.replaceMessages([{ role: 'user', content: 'NOT-LOGGED' }]) // 绕过日志写通
    expect(() => cm.addMessage({ role: 'user', content: 'trigger' })).toThrow(/not logged/)
  })

  it('compact records replacedCount and deriveMessages reproduces post-compaction projection', async () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('compact-position-test')
    cm.setLog(log)
    cm.setSummarizer(async () => 'summarized content')
    for (let i = 0; i < 31; i++) {
      cm.addMessage({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg${i}` })
    }
    await cm.compact('test')
    const derived = deriveMessages(log.events())
    // 摘要后面带着「多少条被并进来」—— 前缀本身是投影标记不能动，附加行在它之后。
    expect(derived[0]!.role).toBe('user')
    expect(
      String(derived[0]!.content).startsWith('[Earlier conversation summary]: summarized'),
    ).toBe(true)
    expect(String(derived[0]!.content)).toContain('11 earlier messages condensed')
    expect(derived).toHaveLength(21) // 1 摘要 + 20 保留
  })

  it('addToolResult records full result and derives projection', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('tool-result-test')
    cm.setLog(log)
    cm.addToolResult('t1', { success: false, content: 'partial', error: 'boom' })
    expect(cm.getMessages()).toEqual([
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'boom', is_error: true }],
      },
    ])
    const raw = log.events().find((e) => e.type === 'tool/result')
    expect(raw).toMatchObject({ id: 't1', result: { success: false, error: 'boom' } })
  })

  it('addToolResult leaves the projection of a successful tool without is_error', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    cm.addToolResult('t1', { success: true, content: 'ok' })
    const block = (cm.getMessages()[0]!.content as unknown as Array<Record<string, unknown>>)[0]!
    expect('is_error' in block).toBe(false)
  })

  it('addToolResult projection round-trips through the session log', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('tool-result-roundtrip')
    cm.setLog(log)
    cm.addToolResult('t1', { success: false, content: 'partial', error: 'boom' })
    expect(deriveMessages(log.events())).toEqual(cm.getMessages())
  })

  it('recordChunk appends chunks to log but not to projection', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('chunk-ctx-test')
    cm.setLog(log)
    cm.recordChunk('Hel')
    cm.recordChunk('lo')
    expect(cm.getMessages()).toEqual([])
    expect(log.events().filter((e) => e.type === 'assistant/chunk')).toHaveLength(2)
  })

  it('compact derives replacedCount from the log, not the drifted projection', async () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('compact-drift-test')
    cm.setLog(log)
    cm.setSummarizer(async () => 'S')
    for (let i = 0; i < 40; i++) {
      cm.addMessage({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg${i}` })
    }
    cm.replaceMessages(cm.getMessages().slice(8)) // 投影缩短至 32，日志仍 40
    await cm.compact('test')
    const ev = log.events().find((e) => e.type === 'compaction/summary') as {
      replacedCount: number
    }
    expect(ev.replacedCount).toBe(40 - 20) // 20（取自日志 40），而非 toDrop.length=12
  })

  it('runMicrocompact appends compaction/rewrite and deriveMessages reproduces the projection', async () => {
    const cm = new ContextManager({ maxTokens: 60, compactionThreshold: 0.9 })
    const log = new SessionLog('microcompact-rewrite-test')
    cm.setLog(log)
    // 4 个非空 tool_result → microcompact keepRecent=3 会把最旧的 t0 换成占位符
    for (let i = 0; i < 4; i++) {
      cm.addToolResult(`t${i}`, { success: true, content: `result content ${i} with some length` })
    }
    await new Promise((resolve) => setTimeout(resolve, 0)) // flush 异步 microcompact
    const rewrite = log.events().find((e) => e.type === 'compaction/rewrite')
    expect(rewrite).toBeDefined()
    expect(deriveMessages(log.events())).toEqual(cm.getMessages())
    expect(cm.getMessages()[0]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't0', content: '[earlier result omitted]' }],
    })
  })

  // ── `shouldMicrocompact` 的接线闸 ──
  // 这一对是**正负对照**，且用的是**构造出来的缓存分布**（见下）；负控在接线之前**必红**
  // —— 那时 `shouldMicrocompact` 全仓零调用点，microcompact 遇到「未缓存的旧 tool_result」就会压。
  const seedPairs = (cm: ContextManager, n: number) => {
    for (let i = 0; i < n; i++) {
      cm.addToolResult(`t${i}`, { success: true, content: `result content ${i} with some length` })
    }
  }

  it('缓存不划算时跳过 microcompact：本该被压的旧 tool_result 原样保留', async () => {
    const cm = new ContextManager({ maxTokens: 60, compactionThreshold: 0.9 })
    const log = new SessionLog('microcompact-gate-skip-test')
    cm.setLog(log)
    const tracker = new PrefixCacheTracker()
    cm.setCacheTracker(tracker)

    seedPairs(cm, 10)
    // ⚠️ 这是**构造**的分布，不是 engine 那种（`markCached(messages.slice(0, -1))` ⇒ 只有最新一条未缓存）。
    // 理由：在 engine 那种分布下，microcompact 的候选集（pairIndex < n-keepRecent）与未缓存集**不相交**，
    // 它内部的逐条 `isInCache` 检查已经把活干完了 ⇒ 闸门与不闸门**同形**，那样的断言是仪式（实测：接线前
    // 也绿）。要点亮这道闸，就得让「有可压的未缓存旧结果」与「缓存损失更大」同时成立：前 2 对未缓存、
    // 后 8 对已缓存 ⇒ save = 0.5×2t < loss×1.5 = 1.5×8t。
    tracker.markCached(cm.getMessages().slice(6))
    await new Promise((resolve) => setTimeout(resolve, 0)) // flush 异步 microcompact

    expect(cm.getMessages()[0]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't0', content: 'result content 0 with some length' },
      ],
    })
    expect(log.events().some((e) => e.type === 'compaction/rewrite')).toBe(false)
  })

  it('正对照：无缓存（NoopCacheTracker）时同一场景照压 —— 证明上一条断言的不是「反正都不动」', async () => {
    const cm = new ContextManager({ maxTokens: 60, compactionThreshold: 0.9 })
    const log = new SessionLog('microcompact-gate-proceed-test')
    cm.setLog(log)
    // 不调 setCacheTracker ⇒ 默认就是 NoopCacheTracker（全都不在缓存里）⇒ 闸门放行

    seedPairs(cm, 10)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(cm.getMessages()[0]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 't0', content: '[earlier result omitted]' }],
    })
  })

  it('compact truncation fallback (no summarizer) appends compaction/rewrite', async () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    const log = new SessionLog('compact-truncate-rewrite-test')
    cm.setLog(log)
    // 无 summarizer：compact 走纯截断分支
    for (let i = 0; i < 31; i++) {
      cm.addMessage({ role: i % 2 === 0 ? 'user' : 'assistant', content: `msg${i}` })
    }
    await cm.compact('test')
    expect(deriveMessages(log.events())).toEqual(cm.getMessages())
    expect(cm.getMessages()).toHaveLength(20) // 纯截断保留最后 20 条
    expect(log.events().some((e) => e.type === 'compaction/rewrite')).toBe(true)
  })

  // ═══════════════════════════════════════════
  // 读时派生的段（权限 / MCP instructions）必须进估值
  // ═══════════════════════════════════════════
  //
  // 系统提示里有两段是**读时派生**的：权限段接 `PermissionSystem.getMode()`，MCP 段接已连
  // server 的 instructions。它们的施加点是 `index.tsx` 接上去的 live 闭包，**变点不在
  // ContextManager 里** —— MCP server 是启动后异步连上（`index.tsx:686` 在任何一次
  // `setSystemPrompt` 之后），权限档是 Shift+Tab 随时切。
  //
  // 所以「想清楚在哪几个变点重算一次」这条路走不通：调用方枚举不出变点全集，漏一个，
  // 估值就长期偏低 ⇒ `needsCompaction()` 长期偏 false ⇒ 压缩迟触发（上下文滚到很大才动手）。
  // 这组用例钉的是**派生**：读数跟着闭包的返回值走，而不是跟着「谁调了哪个 setter」走。
  describe('读时派生的段计入估值', () => {
    it('MCP instructions 段接上之后立刻计入估值（不需要任何一次重算调用）', () => {
      const ctx = makeContext()
      ctx.setSystemPrompt('sys')
      const before = ctx.getEstimatedTokens()

      ctx.setMcpInstructionsSource(() => 'M'.repeat(4000)) // 拉丁 4000 字符 → 1000 tokens

      // 段本身 1000 tokens，外加拼接的 `\n\n---\n\n` 分隔符（7 字符 → 2 tokens）。
      expect(ctx.getEstimatedTokens() - before).toBeGreaterThan(1000)
      expect(ctx.getEstimatedTokens() - before).toBeLessThan(1010)
    })

    it('权限段同理（同一个缺陷的第二个成员）', () => {
      const ctx = makeContext()
      ctx.setSystemPrompt('sys')
      const before = ctx.getEstimatedTokens()

      ctx.setPermissionContextSource(() => 'P'.repeat(4000))

      expect(ctx.getEstimatedTokens() - before).toBeGreaterThan(1000)
    })

    it('闭包换了返回值，下一次读数就跟着变（是派生，不是接上时算一次）', () => {
      let block = ''
      const ctx = makeContext()
      ctx.setSystemPrompt('sys')
      ctx.setMcpInstructionsSource(() => block)
      const atEmpty = ctx.getEstimatedTokens()

      block = 'M'.repeat(4000)
      expect(ctx.getEstimatedTokens()).toBeGreaterThan(atEmpty)

      // 反向：server 断了 / instructions 被清掉，也要跟着降回去 —— 只涨不跌同样是
      // 「记了一份拷贝」，只不过拷贝的是最大值。
      block = ''
      expect(ctx.getEstimatedTokens()).toBe(atEmpty)
    })

    it('段真能把会话推过压缩线（这才是这个数存在的理由）', () => {
      const ctx = makeContext(300, 0.9) // 阈值 270 tokens
      ctx.setSystemPrompt('A'.repeat(100)) // 25 tokens
      expect(ctx.needsCompaction()).toBe(false)

      ctx.setMcpInstructionsSource(() => 'M'.repeat(4000)) // +1000 tokens

      expect(ctx.needsCompaction()).toBe(true)
    })

    it('负控：源返回空串不产生空段，估值一个 token 都不变', () => {
      const ctx = makeContext()
      ctx.setSystemPrompt('sys')
      const before = ctx.getEstimatedTokens()

      ctx.setMcpInstructionsSource(() => '')
      ctx.setPermissionContextSource(() => '')

      expect(ctx.getEstimatedTokens()).toBe(before)
    })
  })
})

// ── refreshSystemPrompt（压缩后重建提示）──

describe('ContextManager.refreshSystemPrompt', () => {
  it('用登记的重建器重建提示 —— 会话中改过的规则才进得去', () => {
    const ctx = makeContext()
    ctx.setSystemPrompt('OLD RULES')
    ctx.setSystemPromptRebuilder(() => 'NEW RULES')

    expect(ctx.refreshSystemPrompt()).toBe(true)
    expect(ctx.getSystemPrompt()).toBe('NEW RULES')
  })

  it('没有登记重建器时是空操作 —— 不凭空造一份提示出来', () => {
    // daemon 等路径从不设置系统提示。这里若要「顺手建一个」，那些请求的形状
    // 就变了；返回 false 是让调用方能区分「刷新过」与「没人接手」。
    const ctx = makeContext()
    ctx.setSystemPrompt('ORIGINAL')

    expect(ctx.refreshSystemPrompt()).toBe(false)
    expect(ctx.getSystemPrompt()).toBe('ORIGINAL')
  })
})

describe('compaction threshold override', () => {
  it('survives calculateThresholds and model changes until cleared', () => {
    const cm = new ContextManager({
      maxTokens: 100000,
      compactionThreshold: 0.9,
      contextWindow: 200000,
    })
    cm.setCompactionThresholdOverride(0.6)
    expect(cm.getCompactionThreshold()).toBe(0.6)

    cm.updateMaxTokens(120000, 500000)
    expect(cm.getCompactionThreshold()).toBe(0.6)

    cm.setCompactionThresholdOverride(null)
    expect(cm.getCompactionThreshold()).toBeCloseTo(0.9)
  })

  it('applies even when no context window is set (the early-return path)', () => {
    const cm = new ContextManager({ maxTokens: 100000, compactionThreshold: 0.9 })
    cm.setCompactionThresholdOverride(0.75)
    expect(cm.getCompactionThreshold()).toBe(0.75)
  })
})

describe('compact() reports whether it actually fits (336-010)', () => {
  it('stillOverBudget = true when the prompt half alone exceeds the budget', async () => {
    // Compaction may only shrink messages; the system prompt is re-derived each
    // turn. If that half is already over, every pass is guaranteed to fail and the
    // caller must say so instead of resending the request.
    const cm = new ContextManager({ maxTokens: 100, compactionThreshold: 0.9 })
    cm.setSystemPrompt('x'.repeat(2_000))
    cm.addMessage(makeTextMessage('user', 'hi'))

    const result = await cm.compact('summary')

    expect(result.stillOverBudget).toBe(true)
  })

  it('stillOverBudget = false for a conversation that the passes bring under budget', async () => {
    const cm = new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
    for (let i = 0; i < 60; i++) cm.addMessage(makeTextMessage('user', `m${i} ${'z'.repeat(80)}`))

    const result = await cm.compact('summary')

    expect(result.stillOverBudget).toBe(false)
  })
})
