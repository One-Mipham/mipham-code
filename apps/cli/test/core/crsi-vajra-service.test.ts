import { describe, it, expect, vi } from 'vitest'
import { Context, CONSTITUTION_KEY } from '../../src/vajra'
import {
  createCrsiService,
  CRSI_SERVICE_KEY,
  emitCrsiToolAfter,
  emitCrsiTurnComplete,
  type CrsiServiceDeps,
  type CrsiServiceHandle,
  type CrsiTurnCompleteEvent,
} from '../../src/core/crsi-vajra-service'

const allowConstitution = { check: () => ({ violations: [] }) }

function setup(overrides: Partial<CrsiServiceDeps> = {}) {
  const analyzeTurn = vi.fn(() => ({ id: 'reflection-1' }))
  const persist = vi.fn()
  const finalizeSession = vi.fn()
  const recordApplication = vi.fn()
  const trackerPersist = vi.fn()
  const recordErrorSignature = vi.fn()
  const deps: CrsiServiceDeps = {
    autoMemory: () => ({ analyzeTurn, persist, finalizeSession }),
    effectivenessTracker: () => ({ recordApplication, persist: trackerPersist }),
    gate: () => ({
      constitution: () =>
        ({
          getPrinciplesForHook: () => [{ id: 'persist-crsi-learning', text: '', enforce: 'auto' }],
        }) as never,
      recordErrorSignature,
    }),
    ...overrides,
  }
  const ctx = new Context()
  ctx.provide(CONSTITUTION_KEY, allowConstitution)
  const mounted = ctx.mount(createCrsiService(deps))
  return {
    ctx,
    mounted,
    deps,
    analyzeTurn,
    persist,
    finalizeSession,
    recordApplication,
    trackerPersist,
    recordErrorSignature,
  }
}

describe('createCrsiService — Vajra event subscription', () => {
  it('subscribes to turn/complete and runs analyzeTurn + persist', async () => {
    const h = setup()
    const event: CrsiTurnCompleteEvent = {
      sessionId: 's1',
      userMessage: 'hi',
      assistantContent: 'hello',
      toolCalls: [{ name: 'Read', input: {}, success: true, durationMs: 5 }],
      modelProvider: 'test',
      modelId: 'm',
      turnDurationMs: 12,
    }

    await emitCrsiTurnComplete(h.ctx, event)

    expect(h.analyzeTurn).toHaveBeenCalledWith(event)
    expect(h.persist).toHaveBeenCalledWith({ id: 'reflection-1' })
  })

  it('subscribes to tool/after and records failures + rule effectiveness', async () => {
    const h = setup()

    await emitCrsiToolAfter(h.ctx, {
      sessionId: 's1',
      toolName: 'Bash',
      params: { command: 'false' },
      success: false,
      error: 'exit 1',
      ruleIds: ['rule-a'],
      source: 'engine',
    })

    expect(h.recordErrorSignature).toHaveBeenCalledWith('Bash', { command: 'false' }, 'exit 1')
    expect(h.recordApplication).toHaveBeenCalledWith('rule-a', false, { error: 'exit 1' })
    expect(h.trackerPersist).toHaveBeenCalledTimes(1)
  })

  it('does not record an error signature for successful tool calls', async () => {
    const h = setup()

    await emitCrsiToolAfter(h.ctx, {
      sessionId: 's1',
      toolName: 'Read',
      params: {},
      success: true,
    })

    expect(h.recordErrorSignature).not.toHaveBeenCalled()
    expect(h.recordApplication).not.toHaveBeenCalled()
  })

  it('finalizes once on session/end and exposes the idempotent handle', async () => {
    const h = setup()

    await h.ctx.serial('session/end', { sessionId: 's1' })
    await h.ctx.serial('session/end', { sessionId: 's1' })
    h.ctx.get<CrsiServiceHandle>(CRSI_SERVICE_KEY)!.finalizeSession()

    expect(h.finalizeSession).toHaveBeenCalledTimes(1)
  })

  it('disposing the service unsubscribes every listener and removes its key', async () => {
    const h = setup()
    expect(h.mounted.status()).toBe('active')

    h.mounted.dispose()
    await emitCrsiTurnComplete(h.ctx, {
      sessionId: 's1',
      userMessage: 'hi',
      assistantContent: '',
      toolCalls: [],
      modelProvider: 'test',
      modelId: 'm',
      turnDurationMs: 0,
    })
    await emitCrsiToolAfter(h.ctx, {
      sessionId: 's1',
      toolName: 'Bash',
      params: {},
      success: false,
      error: 'boom',
    })
    await h.ctx.serial('session/end', { sessionId: 's1' })

    expect(h.analyzeTurn).not.toHaveBeenCalled()
    expect(h.recordErrorSignature).not.toHaveBeenCalled()
    expect(h.finalizeSession).not.toHaveBeenCalled()
    expect(h.ctx.get(CRSI_SERVICE_KEY)).toBeUndefined()
  })

  it('declares alignment and fails closed under a rejecting constitution', () => {
    const deps: CrsiServiceDeps = {
      autoMemory: () => ({ analyzeTurn: vi.fn(), persist: vi.fn(), finalizeSession: vi.fn() }),
      effectivenessTracker: () => ({ recordApplication: vi.fn(), persist: vi.fn() }),
      gate: () => ({}),
    }
    expect(createCrsiService(deps).align).toEqual(
      expect.arrayContaining(['never-fabricate', 'respect-permissions', 'persist-crsi-learning']),
    )

    const ctx = new Context()
    ctx.provide(CONSTITUTION_KEY, { check: () => ({ violations: ['no-fabricate'] }) })
    const mounted = ctx.mount(createCrsiService(deps))
    expect(mounted.status()).toBe('failed')
    expect(ctx.get(CRSI_SERVICE_KEY)).toBeUndefined()
  })
})
