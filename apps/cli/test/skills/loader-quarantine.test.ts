import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SkillsLoader } from '../../src/skills/loader'

let dirs: string[] = []
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mipham-loader-quarantine-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  vi.restoreAllMocks()
})

function writeSkill(path: string, name: string): void {
  writeFileSync(path, `---\nname: ${name}\ndescription: d\n---\nbody of ${name}\n`, 'utf-8')
}

function projectLoader(root: string, skills: Array<[string, string]>): SkillsLoader {
  const skillsDir = join(root, '.mipham', 'skills')
  mkdirSync(skillsDir, { recursive: true })
  for (const [name, file] of skills) writeSkill(join(skillsDir, file), name)
  const loader = new SkillsLoader()
  loader.loadProjectSkills(root)
  return loader
}

describe('SkillsLoader quarantine', () => {
  it('setQuarantined unloads an already-loaded skill immediately', () => {
    const root = tmp()
    const loader = projectLoader(root, [['alpha', 'alpha.SKILL.md']])
    expect(loader.get('alpha')).toBeDefined()

    loader.setQuarantined(new Set(['alpha']))
    expect(loader.get('alpha')).toBeUndefined()
    expect(loader.list().map((s) => s.name)).toEqual([])
    expect(loader.scopeOf('alpha')).toBeUndefined()
  })

  it('a name quarantined before load is skipped, with a one-line notice', () => {
    const warn = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const root = tmp()
    const skillsDir = join(root, '.mipham', 'skills')
    mkdirSync(skillsDir, { recursive: true })
    writeSkill(join(skillsDir, 'alpha.SKILL.md'), 'alpha')
    writeSkill(join(skillsDir, 'beta.SKILL.md'), 'beta')

    const loader = new SkillsLoader()
    loader.setQuarantined(new Set(['alpha']))
    loader.loadProjectSkills(root)

    expect(loader.get('alpha')).toBeUndefined()
    expect(loader.get('beta')).toBeDefined()
    const notices = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((s) => s.includes('quarantined'))
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('alpha')
  })

  it('lifting quarantine does not resurrect anything until a reload', () => {
    const root = tmp()
    const loader = projectLoader(root, [['alpha', 'alpha.SKILL.md']])
    loader.setQuarantined(new Set(['alpha']))
    loader.setQuarantined(new Set())
    expect(loader.get('alpha')).toBeUndefined()

    loader.reload()
    expect(loader.get('alpha')).toBeDefined()
  })
})
