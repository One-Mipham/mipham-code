export interface SlackConfig {
  botToken: string
  appToken: string
  allowedChannelIds: string[]
}

export interface SlackMessage {
  channelId: string
  userId: string
  text: string
  ts: string
  threadTs?: string
}
