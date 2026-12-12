/**
 * Cheap stuck detection: three identical calls in a row earn one hint.
 *
 * This is the dozen-line floor the harness literature recommends, not a
 * platform-tier StuckDetector. It warns; it never blocks. Polling tools are
 * exempt because "same call again" is their normal use.
 */

import { createHash } from 'node:crypto'

export interface StuckState {
  signature: string | null
  count: number
}

export const INITIAL_STUCK_STATE: StuckState = Object.freeze({ signature: null, count: 0 })

/** Reading a background shell or the agent list is expected to repeat. */
const EXEMPT_TOOLS = new Set(['BashOutput', 'ListAgents'])

function stableValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const json = JSON.stringify(value)
    return json === undefined ? 'undefined' : json
  }
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(',')}}`
}

/** A stable fingerprint of one tool call, independent of object key order. */
export function toolSignature(name: string, params: Record<string, unknown>): string {
  const digest = createHash('sha256').update(stableValue(params)).digest('hex').slice(0, 16)
  return `${name}:${digest}`
}

export function nextStuckState(
  state: StuckState,
  name: string,
  params: Record<string, unknown>,
): StuckState {
  if (EXEMPT_TOOLS.has(name)) return INITIAL_STUCK_STATE
  const signature = toolSignature(name, params)
  return signature === state.signature
    ? { signature, count: state.count + 1 }
    : { signature, count: 1 }
}

/** One hint, on the third consecutive identical call. */
export function stuckHint(state: StuckState): string | null {
  if (state.count !== 3) return null
  return (
    '⚠️ Stuck-loop check: this exact tool call has repeated 3 times in a row. ' +
    'Try a different approach, inspect the result, or ask the user for guidance.'
  )
}
