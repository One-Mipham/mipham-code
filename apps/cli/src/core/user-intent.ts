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
