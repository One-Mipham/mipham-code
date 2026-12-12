import { describe, it, expect } from 'vitest'
import type { SkillDefinition } from '../../src/shared'
import type { Skills } from '../../src/skills/seam'
import { PinnedSkills } from '../../src/skills/pinned'
import { QueryEngine } from '../../src/core/engine'
import { ContextManager } from '../../src/core/context'
import { PermissionSystem } from '../../src/core/permission'
import { ProviderRegistry } from '../../src/providers/registry'

/**
 * 会话钉住：升级一个已存在的技能，不该改变进行中会话看到的那一版。
 * 新名字仍然采纳（模型在会话中写的技能要找得到），隔离永远优先于钉子。
 */

function skill(name: string, version: string, description = `${name} ${version}`): SkillDefinition {
  return { name, description, version, type: 'standard' }
}

class FakeSkills implements Skills {
  readonly map = new Map<string, SkillDefinition>()
  readonly quarantine = new Set<string>()
  reloads = 0

  constructor(initial: SkillDefinition[] = []) {
    for (const s of initial) this.map.set(s.name, s)
  }

  get(name: string): SkillDefinition | undefined {
    return this.map.get(name)
  }

  list(): SkillDefinition[] {
    return [...this.map.values()]
  }

  has(name: string): boolean {
    return this.map.has(name)
  }

  buildSystemReminder(): string {
    return ''
  }

  reload(): number {
    this.reloads++
    return this.map.size
  }

  isQuarantined(name: string): boolean {
    return this.quarantine.has(name)
  }
}

describe('PinnedSkills', () => {
  it('keeps the version the session started with when the live skill is upgraded', () => {
    const live = new FakeSkills([skill('review', '1.0.0')])
    const pinned = new PinnedSkills(live)

    live.map.set('review', skill('review', '2.0.0'))

    expect(pinned.get('review')?.version).toBe('1.0.0')
    expect(pinned.list().map((s) => s.version)).toEqual(['1.0.0'])
  })

  it('adopts a skill that did not exist when the session started', () => {
    const live = new FakeSkills([skill('review', '1.0.0')])
    const pinned = new PinnedSkills(live)

    live.map.set('fresh', skill('fresh', '1.0.0'))
    expect(pinned.reload()).toBe(2)

    expect(pinned.get('fresh')?.version).toBe('1.0.0')
  })

  it('does not let reload overwrite a pinned skill', () => {
    const live = new FakeSkills([skill('review', '1.0.0')])
    const pinned = new PinnedSkills(live)

    live.map.set('review', skill('review', '2.0.0'))
    live.map.set('fresh', skill('fresh', '1.0.0'))
    pinned.reload()

    expect(pinned.get('review')?.version).toBe('1.0.0')
    expect(pinned.get('fresh')?.version).toBe('1.0.0')
  })

  it('lets quarantine win over the pin', () => {
    const live = new FakeSkills([skill('review', '1.0.0')])
    const pinned = new PinnedSkills(live)

    live.quarantine.add('review')

    expect(pinned.get('review')).toBeUndefined()
    expect(pinned.has('review')).toBe(false)
    expect(pinned.list()).toEqual([])
  })

  it('renders the pinned catalog, not the live one, in the system reminder', () => {
    const live = new FakeSkills([skill('review', '1.0.0', 'old description')])
    const pinned = new PinnedSkills(live)

    live.map.set('review', skill('review', '2.0.0', 'new description'))

    const reminder = pinned.buildSystemReminder()
    expect(reminder).toContain('old description')
    expect(reminder).not.toContain('new description')
  })

  it('reports what the session is pinned to', () => {
    const live = new FakeSkills([skill('review', '1.0.0')])
    const pinned = new PinnedSkills(live)
    expect(pinned.pinned()).toEqual([{ name: 'review', version: '1.0.0' }])
  })
})

describe('engine wiring', () => {
  it('pins the catalog when the skills provider is injected', () => {
    const registry = new ProviderRegistry(
      [{ id: 'test', name: 'Test', protocol: 'openai-compatible', apiKey: 'key', models: [] }],
      'test',
      'test-model',
    )
    const engine = new QueryEngine(
      registry,
      new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 }),
      new Map(),
      new PermissionSystem('default'),
    )
    const live = new FakeSkills([skill('review', '1.0.0')])

    engine.setSkills(live)
    live.map.set('review', skill('review', '2.0.0'))

    expect(engine.getPinnedSkills()?.get('review')?.version).toBe('1.0.0')
  })
})
