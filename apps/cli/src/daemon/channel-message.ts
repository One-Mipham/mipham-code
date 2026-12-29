import type { SessionManager } from './session-manager'
import type { SessionWorker } from './session-worker'
import type { RateLimiter } from './rate-limiter'

export type ChannelCrsiRunner = (
  sessionId: string,
  args: string[],
) => Promise<{ ok: true; content: string } | { ok: false; error: string }>

export interface ChannelMessageOptions {
  channel: string // 'feishu' | 'telegram' | 'wecom' | 'dingtalk'
  externalId: string // openId / chatId / userId
  text: string
  allowed: Set<string>
  rateLimiter: RateLimiter
  sm: SessionManager
  getOrCreateWorker: (sessionId: string) => SessionWorker | null
  cwd: string
  provider: string
  model: string
  sendText: (externalId: string, text: string) => Promise<void>
  maxLen: number // 飞书 4000 / Telegram 4096 / 企微 2048 / 钉钉 2000
  logPrefix: string // '[feishu]' / '[telegram]' / '[wecom]'
  /** Optional daemon-side `/crsi` runner (channels can reach CRSI remotely). */
  runCrsiCommand?: ChannelCrsiRunner
  /**
   * Optional approval-command handler (`/approve <id> [always]`, `/deny <id>`).
   * Returns a reply string when the text was an approval command (consumed here,
   * never handed to the model), or null to let the message flow on.
   */
  handleApprovalCommand?: (text: string) => string | null | Promise<string | null>
}

/** 四频道共享的消息处理骨架：白名单→限流→会话→processPrompt→回发。 */
export async function handleChannelMessage(opts: ChannelMessageOptions): Promise<void> {
  const {
    channel,
    externalId,
    text,
    allowed,
    rateLimiter,
    sm,
    getOrCreateWorker,
    cwd,
    provider,
    model,
    sendText,
    maxLen,
    logPrefix,
    runCrsiCommand,
    handleApprovalCommand,
  } = opts
  try {
    if (!allowed.has(externalId)) return
    if (!rateLimiter.check(`${channel}:${externalId}`).allowed) return

    if (handleApprovalCommand && /^\/(?:approve|deny)(?:\s|$)/i.test(text.trim())) {
      const reply = await handleApprovalCommand(text)
      if (reply) await sendText(externalId, reply.slice(0, maxLen))
      return
    }

    const session = sm.getOrCreateByExternalUser(channel, externalId, cwd, provider, model)
    if (runCrsiCommand && /^\/crsi(?:\s|$)/i.test(text.trim())) {
      const args = text.trim().split(/\s+/).slice(1)
      const result = await runCrsiCommand(session.id, args)
      const reply = result.ok ? result.content : `❌ ${result.error}`
      await sendText(externalId, reply.slice(0, maxLen))
      return
    }
    const worker = getOrCreateWorker(session.id)
    if (!worker) {
      await sendText(externalId, '（会话初始化失败，请稍后重试）')
      return
    }
    const outcome = await worker.processPrompt(text)
    // A `busy` outcome means this turn never ran — the concurrency guard refused
    // it. Reading `getLastAssistantContent()` here would replay the *previous*
    // turn's reply as if it answered the message just sent, so say what happened.
    if (!outcome.ok) {
      await sendText(externalId, '（上一条消息仍在处理中，请稍候再发）')
      return
    }
    const result = worker.getLastAssistantContent()
    await sendText(externalId, result ? result.slice(0, maxLen) : '（无回复）')
  } catch (err) {
    console.error(`${logPrefix} message handling failed:`, err)
    try {
      await sendText(externalId, '（处理失败，请稍后重试）')
    } catch {
      /* 忽略回送失败，不 rethrow */
    }
  }
}
