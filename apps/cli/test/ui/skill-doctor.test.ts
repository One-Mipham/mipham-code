import { describe, it, expect, vi, afterEach } from 'vitest'

// Isolate the provenance read from the real ~/.mipham/skills.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-skill-doctor` }
})

// commands.ts imports execSync at top level — mock it to avoid real side effects.
const mockExecSync = vi.fn()
vi.mock('node:child_process', () => ({ execSync: mockExecSync }))

vi.mock('../../src/core/session-store', () => ({
  SessionStore: {
    getLatest: vi.fn(() => null),
    load: vi.fn(() => null),
    list: vi.fn(() => []),
    delete: vi.fn(() => false),
  },
}))

// Control skill-usage data without touching the real ~/.mipham/skill-usage.json.
vi.mock('../../src/skills/usage', () => ({
  loadSkillUsage: vi.fn(() => new Map()),
  recordSkillUsage: vi.fn(),
}))

const commandsModule = await import('../../src/ui/commands')
const { getCommand } = commandsModule as {
  getCommand: (name: string) => ((ctx: unknown, args: string[]) => { content: string }) | undefined
}
import { loadSkillUsage } from '../../src/skills/usage'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { blobShaOf, recordProvenance } from '../../src/skills/provenance'
import { quarantineSkill, quarantinedNames } from '../../src/skills/quarantine'

function mkSkill(name: string, type: 'standard' | 'mipham' = 'standard', body?: string) {
  return {
    name,
    type,
    description: `Description for ${name}`,
    version: '1.0.0',
    ...(body === undefined ? {} : { body }),
  }
}

function mkCtx(
  skills: ReturnType<typeof mkSkill>[],
  scopes?: Record<string, string>,
  sources?: Record<string, string>,
) {
  return {
    skillsLoader: {
      list: () => skills,
      ...(scopes
        ? {
            scopeOf: (name: string) => scopes[name],
            sourceOf: (name: string) => sources?.[name],
          }
        : {}),
    },
    version: '0.0.0',
  } as never
}

describe('/skill-doctor', () => {
  it('is registered', () => {
    expect(getCommand('/skill-doctor')).toBeDefined()
  })

  it('lists never-used skills with a reclaimable-token summary', async () => {
    const skills = [mkSkill('alpha'), mkSkill('beta'), mkSkill('gamma', 'mipham')]
    const result = await getCommand('/skill-doctor')!(mkCtx(skills), [])
    expect(result.content).toContain('Loaded 3 skills')
    expect(result.content).toContain('3 never used')
    expect(result.content).toContain('Never used:')
    expect(result.content).toContain('alpha')
    expect(result.content).toContain('beta')
    expect(result.content).toContain('gamma')
  })

  it('separates recently-used from never-used skills', async () => {
    vi.mocked(loadSkillUsage).mockReturnValue(new Map([['alpha', Date.now()]]))
    const skills = [mkSkill('alpha'), mkSkill('beta')]
    const result = await getCommand('/skill-doctor')!(mkCtx(skills), [])
    expect(result.content).toContain('Recently used:')
    expect(result.content).toContain('alpha')
    expect(result.content).toContain('Never used:')
    expect(result.content).toContain('beta')
    expect(result.content).toContain('1 never used')
  })

  it('reports unavailable when there is no skills loader', async () => {
    const result = await getCommand('/skill-doctor')!({ version: '0.0.0' } as never, [])
    expect(result.content).toContain('unavailable')
  })
})

describe('/skill-doctor 安装完整性', () => {
  const SKILLS = join(homedir(), '.mipham', 'skills')

  const setup = (): void => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(SKILLS, { recursive: true })
  }

  it('记录过的安装：一致 → 汇总；被改 → 点名 modified；文件没了 → missing', async () => {
    setup()
    const original = '---\nname: alpha\ndescription: x\n---\nbody\n'
    writeFileSync(join(SKILLS, 'alpha.SKILL.md'), original + 'edited\n')
    recordProvenance('alpha', {
      source: 'owner/repo',
      path: 'skills/alpha/SKILL.md',
      blobSha: blobShaOf(original),
      installedAt: 't',
    })
    recordProvenance('beta', {
      source: 'owner/other',
      blobSha: blobShaOf('never written'),
      installedAt: 't',
    })

    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [])

    expect(result.content).toContain('Install integrity')
    expect(result.content).toContain('alpha')
    expect(result.content).toContain('modified since install')
    expect(result.content).toContain('owner/repo')
    expect(result.content).toContain('beta')
    expect(result.content).toContain('not installed')
  })

  it('全部一致时给一行正读（不是沉默）', async () => {
    setup()
    const content = '---\nname: alpha\n---\n'
    writeFileSync(join(SKILLS, 'alpha.SKILL.md'), content)
    recordProvenance('alpha', {
      source: 'owner/repo',
      blobSha: blobShaOf(content),
      installedAt: 't',
    })

    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [])
    expect(result.content).toContain('match their recorded digest')
    expect(result.content).not.toContain('modified since install')
  })

  it('没有记录时不出现完整性格（不制造“0 项”噪音）', async () => {
    setup()
    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [])
    expect(result.content).not.toContain('Install integrity')
  })
})

describe('/skill-doctor --check-upstream', () => {
  const SKILLS = join(homedir(), '.mipham', 'skills')

  const setup = (): void => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(SKILLS, { recursive: true })
  }

  const treeResponse = (sha: string) => ({
    ok: true,
    status: 200,
    json: async () => ({ tree: [{ path: 'skills/alpha/SKILL.md', type: 'blob', sha }] }),
    text: async () => '',
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('摘要不同 → 点名 upstream changed，带出两个摘要与来源', async () => {
    setup()
    const installed = '---\nname: alpha\n---\n'
    writeFileSync(join(SKILLS, 'alpha.SKILL.md'), installed)
    recordProvenance('alpha', {
      source: 'owner/repo',
      path: 'skills/alpha/SKILL.md',
      blobSha: blobShaOf(installed),
      installedAt: 't',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => treeResponse(blobShaOf('---\nname: alpha\n---\nnew\n'))),
    )

    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [
      '--check-upstream',
    ])

    expect(result.content).toContain('Upstream check')
    expect(result.content).toContain('changed since install')
    expect(result.content).toContain('owner/repo')
  })

  it('摘要相同 → up to date', async () => {
    setup()
    const installed = '---\nname: alpha\n---\n'
    writeFileSync(join(SKILLS, 'alpha.SKILL.md'), installed)
    recordProvenance('alpha', {
      source: 'owner/repo',
      path: 'skills/alpha/SKILL.md',
      blobSha: blobShaOf(installed),
      installedAt: 't',
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => treeResponse(blobShaOf(installed))),
    )

    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [
      '--check-upstream',
    ])
    expect(result.content).toContain('up to date')
    expect(result.content).not.toContain('changed since install')
  })

  it('不给 flag 时不联网（doctor 的默认路径保持离线）', async () => {
    setup()
    const fetchMock = vi.fn(async () => {
      throw new Error('must not be called')
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('alpha')]), [])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.content).not.toContain('Upstream check')
  })
})

describe('/skill-doctor 信任分级', () => {
  const SKILLS = join(homedir(), '.mipham', 'skills')

  const setup = (): void => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(SKILLS, { recursive: true })
  }

  it('按来源分级，逐条点名非内置技能（内置只计数）', async () => {
    setup()
    const alpha = '---\nname: alpha\n---\n'
    writeFileSync(join(SKILLS, 'alpha.SKILL.md'), alpha)
    recordProvenance('alpha', {
      source: 'owner/repo',
      path: 'skills/alpha/SKILL.md',
      blobSha: blobShaOf(alpha),
      installedAt: 't',
    })
    const beta = '---\nname: beta\n---\n'
    writeFileSync(join(SKILLS, 'beta.SKILL.md'), beta)
    recordProvenance('beta', {
      source: 'https://example.com/b.SKILL.md',
      blobSha: blobShaOf(beta),
      installedAt: 't',
    })

    const skills = [mkSkill('alpha'), mkSkill('beta'), mkSkill('gamma'), mkSkill('delta')]
    const scopes = { alpha: 'user', beta: 'user', gamma: 'project', delta: 'builtin' }
    const result = await getCommand('/skill-doctor')!(
      mkCtx(skills, scopes, { gamma: '/repo/.mipham/skills/gamma.SKILL.md' }),
      [],
    )

    expect(result.content).toContain('Trust:')
    expect(result.content).toContain('1 built-in')
    expect(result.content).toContain('1 project')
    expect(result.content).toContain('1 marketplace')
    expect(result.content).toContain('1 URL-installed')
    expect(result.content).toContain('• alpha — marketplace (owner/repo)')
    expect(result.content).toContain('• beta — URL-installed (https://example.com/b.SKILL.md)')
    expect(result.content).toContain('• gamma — project')
    // Built-in skills are counted, not listed (the trust rows use "• <name> — ").
    expect(result.content).not.toContain('• delta — ')
  })

  it('用户目录里没有安装记录的文件标为 local，不冒充 marketplace', async () => {
    setup()
    const result = await getCommand('/skill-doctor')!(
      mkCtx([mkSkill('mine')], { mine: 'user' }),
      [],
    )
    expect(result.content).toContain('1 local')
    expect(result.content).toContain('• mine — local')
  })

  it('没有作用域信息时记为 unknown —— 不猜成内置', async () => {
    const result = await getCommand('/skill-doctor')!(mkCtx([mkSkill('a'), mkSkill('b')]), [])
    expect(result.content).toContain('2 unknown')
    expect(result.content).not.toContain('built-in')
  })
})

describe('/skill-doctor 内容扫描', () => {
  it('点名非内置技能里的危险形状，内置技能不扫（随源码审）', async () => {
    const risky = mkSkill(
      'risky',
      'standard',
      ['# cleanup', '', '```bash', 'rm -rf /', '```'].join('\n'),
    )
    const builtin = mkSkill('shipped', 'standard', ['```bash', 'rm -rf /', '```'].join('\n'))
    const clean = mkSkill('clean', 'standard', 'Read files only.')
    const scopes = { risky: 'project', shipped: 'builtin', clean: 'user' }

    const result = await getCommand('/skill-doctor')!(mkCtx([risky, builtin, clean], scopes), [])

    expect(result.content).toContain('Content scan')
    expect(result.content).toContain('dangerous-command (line 4)')
    expect(result.content).toContain('! risky')
    expect(result.content).not.toContain('! shipped')
  })

  it('没有发现时给一条正读，不是沉默', async () => {
    const result = await getCommand('/skill-doctor')!(
      mkCtx([mkSkill('ok', 'standard', 'Read files only.')], { ok: 'user' }),
      [],
    )
    expect(result.content).toContain('Scanned 1 skill — no findings')
  })
})

describe('/skill-doctor 隔离', () => {
  const SKILLS = join(homedir(), '.mipham', 'skills')

  const setup = (): void => {
    rmSync(homedir(), { recursive: true, force: true })
    mkdirSync(SKILLS, { recursive: true })
  }

  it('列出隔离中的技能（含原因），即使加载列表里已经没有它', async () => {
    setup()
    quarantineSkill('risky', { reason: 'scan finding' })

    const result = await getCommand('/skill-doctor')!(mkCtx([]), [])

    expect(result.content).toContain('Quarantined')
    expect(result.content).toContain('risky')
    expect(result.content).toContain('scan finding')
  })

  it('--quarantine <name> 写入登记并当场交给 loader 卸载', async () => {
    setup()
    const setQuarantined = vi.fn()
    const ctx = { skillsLoader: { list: () => [], setQuarantined }, version: '0.0.0' }

    const result = await getCommand('/skill-doctor')!(ctx as never, ['--quarantine', 'risky'])

    expect([...quarantinedNames()]).toEqual(['risky'])
    expect(setQuarantined).toHaveBeenCalledTimes(1)
    expect((setQuarantined.mock.calls[0]![0] as Set<string>).has('risky')).toBe(true)
    expect(result.content).toContain('Quarantined risky')
  })

  it('--unquarantine <name> 解除登记并让 loader 重新计算集合', async () => {
    setup()
    quarantineSkill('risky', { reason: 'scan finding' })
    const setQuarantined = vi.fn()
    const ctx = { skillsLoader: { list: () => [], setQuarantined }, version: '0.0.0' }

    const result = await getCommand('/skill-doctor')!(ctx as never, ['--unquarantine', 'risky'])

    expect([...quarantinedNames()]).toEqual([])
    expect(setQuarantined).toHaveBeenCalledTimes(1)
    expect((setQuarantined.mock.calls[0]![0] as Set<string>).size).toBe(0)
    expect(result.content).toContain('Released risky')
  })
})
