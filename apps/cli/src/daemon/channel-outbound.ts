/**
 * 统一出站消息抽象（ChannelAdapter + ChannelRegistry + HTTP 路由）。
 *
 * 入站处理在 `channel-message.ts`（白名单 → 限流 → 会话 → processPrompt → 回发）；
 * 这里补齐**主动发送**：所有渠道实现同一个 `sendMessage(text, target?)`，并注册进
 * 同一张注册表，由 `POST /api/v1/channels/:channel/send` 统一调用。
 *
 * 安全边界：目标必须落在该渠道的允许名单内（`resolveOutboundTargets`）——
 * Bearer 鉴权只证明「调用者是 daemon 主人」，并不授权往任意外部 id 发消息。
 */

export type OutboundChannel = 'feishu' | 'telegram' | 'wecom' | 'dingtalk' | 'slack'

export type ChannelSendErrorCode =
  | 'unknown-channel'
  | 'empty-text'
  | 'target-not-allowed'
  | 'no-targets'
  | 'not-connected'
  | 'no-session-webhook'
  | 'send-failed'

export class ChannelSendError extends Error {
  readonly code: ChannelSendErrorCode

  constructor(code: ChannelSendErrorCode, message: string) {
    super(message)
    this.name = 'ChannelSendError'
    this.code = code
  }
}

export interface ChannelAdapter {
  readonly channel: OutboundChannel
  /**
   * 发送文本：给 `target` 时只发该目标；省略时广播给该渠道全部允许目标。
   * 返回实际投递的目标列表（钉钉只对持有活跃 sessionWebhook 的人投递）。
   */
  sendMessage(text: string, target?: string): Promise<string[]>
}

export interface ChannelSendResult {
  channel: OutboundChannel
  delivered: string[]
}

export interface ChannelRegistry {
  register(adapter: ChannelAdapter): void
  has(channel: string): boolean
  list(): OutboundChannel[]
  send(channel: string, text: string, target?: string): Promise<ChannelSendResult>
}

/**
 * 解析出站目标：显式 target 必须在允许名单内；省略时返回全部允许目标。
 * 空名单直接报错，而不是返回空成功 —— 没有投递给任何人不是「发送成功」。
 */
export function resolveOutboundTargets(allowed: ReadonlySet<string>, target?: string): string[] {
  if (target !== undefined) {
    if (!allowed.has(target)) {
      throw new ChannelSendError('target-not-allowed', 'target is not in the channel allowlist')
    }
    return [target]
  }
  if (allowed.size === 0) {
    throw new ChannelSendError('no-targets', 'no allowed targets configured for this channel')
  }
  return [...allowed]
}

export function createChannelRegistry(): ChannelRegistry {
  const adapters = new Map<OutboundChannel, ChannelAdapter>()
  return {
    register(adapter) {
      adapters.set(adapter.channel, adapter)
    },
    has(channel) {
      return adapters.has(channel as OutboundChannel)
    },
    list() {
      return [...adapters.keys()].sort()
    },
    async send(channel, text, target) {
      const adapter = adapters.get(channel as OutboundChannel)
      if (!adapter) {
        throw new ChannelSendError('unknown-channel', `unknown or unconfigured channel: ${channel}`)
      }
      if (typeof text !== 'string' || text.trim().length === 0) {
        throw new ChannelSendError('empty-text', 'text is required')
      }
      const delivered = await adapter.sendMessage(text, target)
      return { channel: adapter.channel, delivered }
    },
  }
}

export interface ChannelRouteResult {
  status: number
  body: unknown
}

function errorStatus(err: ChannelSendError): number {
  switch (err.code) {
    case 'unknown-channel':
      return 404
    case 'empty-text':
    case 'target-not-allowed':
      return 400
    case 'no-targets':
    case 'not-connected':
    case 'no-session-webhook':
      return 503
    case 'send-failed':
      return 502
  }
}

/**
 * HTTP 路由（纯函数，不碰 req/res，便于单测）：
 * - `GET /api/v1/channels` → 已配置渠道列表
 * - `POST /api/v1/channels/:channel/send` body `{ text, target? }` → `{ channel, delivered }`
 * 未匹配返回 null，由调用方继续走后续路由。
 */
export async function routeChannelRequest(
  registry: ChannelRegistry,
  method: string,
  path: string,
  body: Record<string, unknown>,
): Promise<ChannelRouteResult | null> {
  if (method === 'GET' && path === '/api/v1/channels') {
    return { status: 200, body: { ok: true, data: { channels: registry.list() } } }
  }

  const sendMatch = path.match(/^\/api\/v1\/channels\/([^/]+)\/send$/)
  if (method !== 'POST' || !sendMatch) return null

  const text = body.text
  if (typeof text !== 'string' || text.trim().length === 0) {
    return {
      status: 400,
      body: { ok: false, error: '"text" field is required', code: 'empty-text' },
    }
  }
  const target = body.target
  if (target !== undefined && typeof target !== 'string') {
    return {
      status: 400,
      body: { ok: false, error: '"target" must be a string', code: 'target-not-allowed' },
    }
  }

  try {
    const result = await registry.send(sendMatch[1]!, text, target)
    return { status: 200, body: { ok: true, data: result } }
  } catch (err) {
    if (err instanceof ChannelSendError) {
      return {
        status: errorStatus(err),
        body: { ok: false, error: err.message, code: err.code },
      }
    }
    return {
      status: 502,
      body: { ok: false, error: err instanceof Error ? err.message : String(err) },
    }
  }
}
