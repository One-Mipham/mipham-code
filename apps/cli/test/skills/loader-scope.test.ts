import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

// Isolate the user-skills path from the real ~/.mipham/skills.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-loader-scope` }
})

const { SkillsLoader } = await import('../../src/skills/loader')
const { homedir } = await import('node:os')

let dirs: string[] = []
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'mipham-skill-scope-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
  rmSync(homedir(), { recursive: true, force: true })
})

function writeSkill(path: string, name: string): void {
  writeFileSync(path, `---\nname: ${name}\ndescription: d\n---\nbody of ${name}\n`, 'utf-8')
}

describe('SkillsLoader 作用域记账', () => {
  it('内置目录 → builtin', () => {
    const base = tmp()
    mkdirSync(join(base, 'skills', 'standard'), { recursive: true })
    writeSkill(join(base, 'skills', 'standard', 'alpha.SKILL.md'), 'alpha')

    const loader = new SkillsLoader()
    loader.loadBuiltin(base)
    expect(loader.scopeOf('alpha')).toBe('builtin')
  })

  it('编译进二进制的快照 → builtin', () => {
    const loader = new SkillsLoader()
    loader.loadEmbedded([{ type: 'standard', raw: '---\nname: snap\ndescription: d\n---\nbody\n' }])
    expect(loader.scopeOf('snap')).toBe('builtin')
  })

  it('项目目录 → project，且 reload() 保持作用域', () => {
    const root = tmp()
    const skillsDir = join(root, '.mipham', 'skills')
    mkdirSync(skillsDir, { recursive: true })
    writeSkill(join(skillsDir, 'beta.SKILL.md'), 'beta')

    const loader = new SkillsLoader()
    loader.loadProjectSkills(root)
    expect(loader.scopeOf('beta')).toBe('project')
    loader.reload()
    expect(loader.scopeOf('beta')).toBe('project')
  })

  it('~/.mipham/skills → user', () => {
    const userDir = join(homedir(), '.mipham', 'skills')
    mkdirSync(userDir, { recursive: true })
    writeSkill(join(userDir, 'gamma.SKILL.md'), 'gamma')

    const loader = new SkillsLoader()
    loader.loadUserSkills()
    expect(loader.scopeOf('gamma')).toBe('user')
  })

  it('单文件加载（插件形状）→ external', () => {
    const dir = tmp()
    const path = join(dir, 'delta.SKILL.md')
    writeSkill(path, 'delta')

    const loader = new SkillsLoader()
    loader.loadSkillFile(path)
    expect(loader.scopeOf('delta')).toBe('external')
  })

  it('sourceOf 给出技能实际来自哪个文件', () => {
    const root = tmp()
    const skillsDir = join(root, '.mipham', 'skills')
    mkdirSync(skillsDir, { recursive: true })
    const path = join(skillsDir, 'eps.SKILL.md')
    writeSkill(path, 'eps')

    const loader = new SkillsLoader()
    loader.loadProjectSkills(root)
    expect(loader.sourceOf('eps')).toBe(path)
  })
})
