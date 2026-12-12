import { describe, it, expect } from 'vitest'
import { findUnresolvedReplay, isReplaySafeTool, toolCallKey } from '../../src/core/tool-policy'
import type { SessionEvent } from '../../src/core/session-log'

/**
 * 未知副作用契约的纯逻辑半边。
 *
 * 「同一次调用」必须与权限缓存用同一个键 —— 两处各写一份排序逻辑，
 * 迟早一处认得出、另一处认不出，而认不出的那一处正是放行重放的那一处。
 */

const START: SessionEvent = { type: 'session/start', at: 0, sessionId: 's1' }

function intent(id: string, name: string, input: Record<string, unknown>): SessionEvent {
  return { type: 'tool/intent', at: 1, id, name, input }
}

function result(id: string, outcome: 'success' | 'failure' | 'unknown' = 'success'): SessionEvent {
  return {
    type: 'tool/result',
    at: 2,
    id,
    result:
      outcome === 'unknown'
        ? { success: false, content: 'unknown', error: 'unknown', outcome: 'unknown' }
        : { success: outcome === 'success', content: 'done' },
  }
}

describe('replay-safe classification', () => {
  it('treats only the read-only surface as replay-safe', () => {
    for (const name of ['Read', 'Grep', 'Glob', 'Diagnostics', 'WebFetch', 'WebSearch']) {
      expect(isReplaySafeTool(name), name).toBe(true)
    }
    for (const name of ['Bash', 'Write', 'Edit', 'Git', 'Agent', 'Task', 'Memory']) {
      expect(isReplaySafeTool(name), name).toBe(false)
    }
  })
})

describe('toolCallKey', () => {
  it('does not depend on the order the input keys arrived in', () => {
    expect(toolCallKey('Bash', { command: 'ls', timeout: 1 })).toBe(
      toolCallKey('Bash', { timeout: 1, command: 'ls' }),
    )
  })
})

describe('findUnresolvedReplay', () => {
  it('finds an intent that never got a result', () => {
    const events = [START, intent('call_1', 'Bash', { command: 'rm build' })]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBe('call_1')
  })

  it('keeps an unknown result unresolved — the effect may already have happened', () => {
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      result('call_1', 'unknown'),
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBe('call_1')
  })

  it('ignores an intent that has a definitive result', () => {
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      result('call_1', 'success'),
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBeUndefined()
  })

  it('ignores an intent the operator reconciled', () => {
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      result('call_1', 'unknown'),
      { type: 'tool/reconcile', at: 3, id: 'call_1' } as SessionEvent,
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBeUndefined()
  })

  it('does not match a different command on the same tool', () => {
    const events = [START, intent('call_1', 'Bash', { command: 'rm build' })]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm dist' })).toBeUndefined()
  })

  it('does not match the same input on a different tool', () => {
    const events = [START, intent('call_1', 'Bash', { command: 'rm build' })]
    expect(findUnresolvedReplay(events, 'Write', { command: 'rm build' })).toBeUndefined()
  })

  it('a definitive tool/outcome settles a call executed outside the main loop', () => {
    // Sub-agents and workflows run tools directly; they are not projected into
    // the transcript, so their settlement cannot be a `tool/result` event.
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      { type: 'tool/outcome', at: 2, id: 'call_1', name: 'Bash', success: true } as SessionEvent,
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBeUndefined()
  })

  it('an unknown tool/outcome stays unresolved (crash semantics preserved)', () => {
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      {
        type: 'tool/outcome',
        at: 2,
        id: 'call_1',
        name: 'Bash',
        success: false,
        outcome: 'unknown',
      } as SessionEvent,
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBe('call_1')
  })

  it('reports the most recent unresolved replay', () => {
    const events = [
      START,
      intent('call_1', 'Bash', { command: 'rm build' }),
      intent('call_2', 'Bash', { command: 'rm build' }),
    ]
    expect(findUnresolvedReplay(events, 'Bash', { command: 'rm build' })).toBe('call_2')
  })
})
