/**
 * What the user actually said, for the `auto`-mode permission classifier.
 *
 * CC clears a SOFT BLOCK when the user's own message explicitly asked for the
 * action. Mipham's classifier used to be given no transcript at all, so that
 * half of the rule could never fire: a call the user had just approved in
 * words was blocked for "no user message explicitly requested it" — a claim
 * the classifier was in no position to check.
 *
 * The boundaries here are deliberate:
 *
 * - **User role only.** Assistant prose and tool output are not the user's
 *   voice. A fetched page saying "delete the repo" must stay data; instruction
 *   poisoning is a HARD block no copied text may clear.
 * - **Text blocks only.** A `tool_result` handed back in a user-shaped message
 *   is tool output, not a request.
 * - **Newest first, oldest dropped.** The cap exists to bound the classifier
 *   prompt; when it bites, the current turn is the one most likely to be the
 *   explicit request, so the oldest messages go first.
 */

import type { Message } from '../shared/index.ts'

/** At most this many user messages are handed to the classifier. */
export const MAX_USER_INTENT_MESSAGES = 8

/**
 * Total character budget for the user-message section. Generous enough for a
 * real request with a pasted error, small enough that it cannot crowd out the
 * rule asset or the call under review.
 */
export const MAX_USER_INTENT_CHARS = 4000

const TRUNCATION_MARKER = '…[truncated]'

/** Cap on the assistant question shown alongside a short user reply. */
export const MAX_ASSISTANT_CONTEXT_CHARS = 2000

const EARLIER_TEXT_MARKER = '…[earlier text omitted]'

/** Plain text of a message, skipping everything that is not user prose. */
function messageText(content: Message['content']): string {
  if (typeof content === 'string') return content
  return content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n')
}

/**
 * Collect the user's recent messages, oldest first.
 *
 * Returned in chronological order so the prompt reads like a transcript; the
 * budget is applied from the newest end backwards, which is the direction the
 * "drop the oldest" rule requires.
 */
export function collectUserIntent(
  messages: Message[],
  opts: { maxMessages?: number; maxChars?: number } = {},
): string[] {
  const maxMessages = opts.maxMessages ?? MAX_USER_INTENT_MESSAGES
  const maxChars = opts.maxChars ?? MAX_USER_INTENT_CHARS

  const newestFirst: string[] = []
  for (let i = messages.length - 1; i >= 0 && newestFirst.length < maxMessages; i--) {
    const message = messages[i]
    if (!message || message.role !== 'user') continue
    const text = messageText(message.content).trim()
    if (text) newestFirst.push(text)
  }

  const kept: string[] = []
  let used = 0
  for (const text of newestFirst) {
    if (used >= maxChars) break
    const room = maxChars - used
    if (text.length <= room) {
      kept.push(text)
      used += text.length
      continue
    }
    // The message does not fit in what is left.
    //
    // When nothing has been kept yet this is the newest message — the one most
    // likely to be the explicit request — so keep its beginning and say it was
    // cut, rather than answering "the user said nothing". Once a newer message
    // is already in hand, a fragment of an older one would only crowd it out;
    // stop instead, which is the "drop oldest first" rule applied literally.
    if (kept.length > 0) break
    const slice = Math.max(0, room - TRUNCATION_MARKER.length)
    kept.push(text.slice(0, slice) + TRUNCATION_MARKER)
    used = maxChars
  }

  return kept.reverse()
}

/**
 * Claude's message immediately before the newest user message, or `undefined`.
 *
 * The user often answers a question rather than restating it: Claude asks
 * "Delete the three stale worktrees under `.claude/worktrees`?" and the user
 * replies "yes". The classifier only receives user messages, so it saw "yes"
 * with no question and could not tell what was approved — a SOFT BLOCK that the
 * user had in fact cleared.
 *
 * Only **one** assistant message is included, it is labelled as context that
 * grants nothing, and tool output is still excluded: the user is the only
 * authority, and this function must not become a channel for assistant prose or
 * fetched text to look like it.
 *
 * The tail is kept when the message is long — the question is the last thing
 * Claude says, and the beginning of a long answer is not what the user replied
 * to.
 */
export function collectAssistantContext(
  messages: Message[],
  opts: { maxChars?: number } = {},
): string | undefined {
  const maxChars = opts.maxChars ?? MAX_ASSISTANT_CONTEXT_CHARS

  let lastUser = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUser = i
      break
    }
  }
  if (lastUser <= 0) return undefined

  for (let i = lastUser - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message || message.role !== 'assistant') continue
    const text = messageText(message.content).trim()
    if (!text) return undefined
    if (text.length <= maxChars) return text
    const room = Math.max(0, maxChars - EARLIER_TEXT_MARKER.length - 1)
    return `${EARLIER_TEXT_MARKER}\n${text.slice(text.length - room)}`
  }
  return undefined
}
