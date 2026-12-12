import { describe, expect, it } from 'vitest'
import {
  INITIAL_STUCK_STATE,
  nextStuckState,
  stuckHint,
  toolSignature,
} from '../../src/core/stuck-detection'

describe('toolSignature', () => {
  it('is stable across object key order', () => {
    expect(toolSignature('Read', { path: 'a', offset: 1 })).toBe(
      toolSignature('Read', { offset: 1, path: 'a' }),
    )
  })

  it('differs when the tool or a parameter differs', () => {
    expect(toolSignature('Read', { path: 'a' })).not.toBe(toolSignature('Read', { path: 'b' }))
    expect(toolSignature('Read', { path: 'a' })).not.toBe(toolSignature('Grep', { path: 'a' }))
  })
})

describe('nextStuckState', () => {
  it('counts consecutive identical calls and resets on a different one', () => {
    let state = nextStuckState(INITIAL_STUCK_STATE, 'Read', { path: 'a' })
    expect(state.count).toBe(1)
    state = nextStuckState(state, 'Read', { path: 'a' })
    expect(state.count).toBe(2)
    state = nextStuckState(state, 'Read', { path: 'b' })
    expect(state.count).toBe(1)
  })

  it('does not count polling tools', () => {
    let state = nextStuckState(INITIAL_STUCK_STATE, 'BashOutput', { id: 'bg-1' })
    state = nextStuckState(state, 'BashOutput', { id: 'bg-1' })
    state = nextStuckState(state, 'BashOutput', { id: 'bg-1' })
    expect(state).toEqual(INITIAL_STUCK_STATE)
  })
})

describe('stuckHint', () => {
  it('fires once, at the third identical call', () => {
    let state = INITIAL_STUCK_STATE
    state = nextStuckState(state, 'Read', { path: 'a' })
    expect(stuckHint(state)).toBeNull()
    state = nextStuckState(state, 'Read', { path: 'a' })
    expect(stuckHint(state)).toBeNull()
    state = nextStuckState(state, 'Read', { path: 'a' })
    expect(stuckHint(state)).toContain('3 times')
    // The model already got the hint; repeating it every call is noise.
    state = nextStuckState(state, 'Read', { path: 'a' })
    expect(stuckHint(state)).toBeNull()
  })
})
