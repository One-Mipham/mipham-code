import type { SlackConfig } from './types.js'

/** fail-closed：缺 botToken 或 appToken → null（daemon 不启用 Slack）。 */
export function parseSlackEnv(): SlackConfig | null {
  const botToken = process.env.SLACK_BOT_TOKEN
  const appToken = process.env.SLACK_APP_TOKEN
  if (!botToken || !appToken) return null
  return {
    botToken,
    appToken,
    allowedChannelIds: (process.env.SLACK_ALLOWED_CHANNEL_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  }
}
