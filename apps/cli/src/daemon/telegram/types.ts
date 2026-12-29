export interface TelegramConfig {
  botToken: string
  allowedChatIds: string[]
}

export interface TelegramMessage {
  chatId: string
  messageId: number
  text: string
}

export interface TelegramCallbackQuery {
  id: string
  chatId: string
  messageId: number
  data: string
  userId?: string
}
