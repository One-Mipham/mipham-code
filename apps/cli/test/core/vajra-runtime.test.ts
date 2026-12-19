import { describe, it, expect, vi } from 'vitest'
import { createVajraRuntime, type SessionLifecycleEvent } from '../../src/core/vajra-runtime'
import type { ConstitutionLoader } from '../../src/core/constitution-loader'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../../src/config/defaults'
import { SKILLS_KEY, type Skills } from '../../src/skills/seam'
import { LLM_KEY, type Llm } from '../../src/providers/llm'
import { CONSTITUTION_KEY } from '../../src/vajra'

/** A loader that knows only its own custom principle — the built-in baseline is still valid. */
const customLoader: ConstitutionLoader = {
  load: () => ({
    version: 'test',
    last_modified: '2026-12-19',
    principles: [{ id: 'honor-scope', text: 'honor scope', enforce: 'warn' as const }],
  }),
} as unknown as ConstitutionLoader

const skills: Skills = {
  get: () => undefined,
  list: () => [],
  has: () => false,
  buildSystemReminder: () => '',
}

const fakeLlm: Llm = {
  async *chat() {
    yield { type: 'stop' }
  },
}

function runtime() {
  return createVajraRuntime({
    credentials: DEFAULT_CREDENTIAL_MASKING_CONFIG,
    constitutionLoader: customLoader,
  })
}

describe('createVajraRuntime — shared composition root', () => {
  it('mounts credentials, constitution and all built-in tool services', () => {
    const r = runtime()
    expect(r.tools.size).toBe(33)
    expect(r.tools.has('Read')).toBe(true)
    expect(r.context.get(CONSTITUTION_KEY)).toBeDefined()
    // The constitution seam shares the same loader instance the engine audit uses.
    expect(r.constitutionLoader).toBe(customLoader)
    expect(r.context.has('credentials')).toBe(true)
    r.dispose()
  })

  it('mounts root skills/llm seams as reversible effects', () => {
    const r = runtime()
    const offSkills = r.mountSkills(skills)
    const offLlm = r.mountLlm(fakeLlm)
    expect(r.context.get(SKILLS_KEY)).toBe(skills)
    expect(r.context.get(LLM_KEY)).toBe(fakeLlm)

    r.dispose()
    expect(r.context.get(SKILLS_KEY)).toBeUndefined()
    expect(r.context.get(LLM_KEY)).toBeUndefined()
    // Disposing twice is safe.
    offSkills()
    offLlm()
  })

  it('opens per-session scopes that inherit root seams and dispose cleanly', () => {
    const r = runtime()
    const ctx = r.openSession('s1', { skills, llm: fakeLlm })
    expect(r.getSession('s1')).toBe(ctx)
    expect(ctx.get('credentials')).toBeDefined()
    expect(ctx.get(CONSTITUTION_KEY)).toBeDefined()
    expect(ctx.get(SKILLS_KEY)).toBe(skills)
    expect(ctx.get(LLM_KEY)).toBe(fakeLlm)

    // Session seam lives only in the child; root is untouched.
    expect(r.context.get(SKILLS_KEY)).toBeUndefined()

    expect(r.releaseSession('s1')).toBe(true)
    expect(r.getSession('s1')).toBeUndefined()
    expect(r.releaseSession('s1')).toBe(false)
    expect(ctx.get(SKILLS_KEY)).toBeUndefined()
    expect(ctx.get(LLM_KEY)).toBeUndefined()

    // The same id opens a fresh child, not the disposed one.
    const again = r.openSession('s1')
    expect(again).not.toBe(ctx)
    r.dispose()
  })

  it('dispatches session/start and session/end through the serial event contract', async () => {
    const r = runtime()
    const ctx = r.openSession('s1')
    const order: string[] = []
    ctx.on('session/start', async (raw) => {
      order.push(`start:${(raw as SessionLifecycleEvent).sessionId}`)
      return 'started'
    })
    ctx.on('session/end', async (raw) => {
      order.push(`end:${(raw as SessionLifecycleEvent).sessionId}`)
      return { systemMessage: 'bye' }
    })

    await expect(r.emitSessionStart('s1')).resolves.toEqual(['started'])
    await expect(r.emitSessionEnd('s1')).resolves.toEqual([{ systemMessage: 'bye' }])
    expect(order).toEqual(['start:s1', 'end:s1'])

    // Unknown session: nothing to end (never falls back to the root).
    await expect(r.emitSessionEnd('missing')).resolves.toEqual([])
    r.dispose()
  })

  it('dispose releases sessions before the root', () => {
    const r = runtime()
    const ctx = r.openSession('s1', { skills })
    const off = vi.fn()
    ctx.effect(() => off)
    r.dispose()
    expect(off).toHaveBeenCalledTimes(1)
    expect(r.getSession('s1')).toBeUndefined()
    expect(r.tools.size).toBe(33) // map still holds the collected values; context is gone
  })
})
