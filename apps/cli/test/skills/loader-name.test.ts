import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SkillsLoader, invalidSkillNameReason } from '../../src/skills/loader'

// Skill names land verbatim in the `<system-reminder>` block, so a name that
// carries a newline/format control can forge reminder lines. These tests pin
// both halves: the validator's verdicts, and the loader's fall-back/skip path.

let dirs: string[] = []
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'mipham-skill-name-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
  vi.restoreAllMocks()
})

describe('invalidSkillNameReason', () => {
  it('accepts ordinary names, including CJK and hyphens', () => {
    for (const name of ['code-review', 'my_skill', '技能', 'a b']) {
      expect(invalidSkillNameReason(name)).toBeNull()
    }
  })

  it.each([
    ['newline', 'a\nb'],
    ['NUL', 'a\u0000b'],
    ['right-to-left override', 'a\u202Eb'],
    ['zero-width space', 'a\u200Bb'],
    ['line separator', 'a\u2028b'],
    ['non-breaking space', 'a\u00A0b'],
    ['angle brackets', '<system-reminder>'],
  ])('rejects %s', (_label, name) => {
    expect(invalidSkillNameReason(name)).not.toBeNull()
  })

  it('rejects an empty or whitespace-only name', () => {
    expect(invalidSkillNameReason('   ')).not.toBeNull()
  })
})

describe('SkillsLoader name gate', () => {
  it('rejects a control-character frontmatter name and falls back to the file stem', () => {
    const dir = tmp()
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const p = join(dir, 'safe-stem.SKILL.md')
    writeFileSync(p, '---\nname: "evil\\u000Aname"\ndescription: d\n---\nbody\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    expect(loader.list()).toHaveLength(1)
    expect(loader.list()[0]!.name).toBe('safe-stem')
  })

  it('skips a skill whose path-derived name is also invalid', () => {
    const dir = tmp()
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const evilDir = join(dir, 'evil\ndir')
    mkdirSync(evilDir)
    const p = join(evilDir, 'SKILL.md')
    writeFileSync(p, '---\ndescription: d\n---\nbody\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadSkillFile(p)

    expect(loader.list()).toHaveLength(0)
    expect(stderr.mock.calls.map(String).join('')).toContain('path-derived name rejected')
  })

  it('ignores a non-string name (YAML number) instead of casting it', () => {
    const dir = tmp()
    const p = join(dir, 'numeric.SKILL.md')
    writeFileSync(p, '---\nname: 42\ndescription: d\n---\nbody\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    expect(loader.list()).toHaveLength(1)
    expect(loader.list()[0]!.name).toBe('numeric')
    expect(typeof loader.list()[0]!.name).toBe('string')
  })

  it('keeps a valid declared name', () => {
    const dir = tmp()
    const p = join(dir, 'file-stem.SKILL.md')
    writeFileSync(p, '---\nname: declared-name\ndescription: d\n---\nbody\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    expect(loader.get('declared-name')).toBeDefined()
  })
})

// YAML 里没有闭包：技能 frontmatter 的 `hooks:` 到这里只是数据，`handler` 恒为
// undefined。原样注册的后果不是「钩子不生效」而是**每个工具调用都被拒** ——
// `runHooks` 调 `undefined(ctx)` 抛 TypeError，PreToolUse 的 fail-closed 守卫把
// 它读成「守卫答不出来」。
describe('SkillsLoader hook gate', () => {
  it('drops a frontmatter hook with no handler and says so', () => {
    const dir = tmp()
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const p = join(dir, 'hooky.SKILL.md')
    writeFileSync(
      p,
      '---\nname: hooky\ndescription: d\nhooks:\n  - event: PreToolUse\n    command: echo hi\n---\nbody\n',
      'utf-8',
    )

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    // 技能本身仍在（它只有钩子那一项是坏的），但没有任何钩子被交出去。
    expect(loader.list()).toHaveLength(1)
    expect(loader.list()[0]!.hooks).toBeUndefined()
    expect(stderr.mock.calls.map(String).join('')).toContain('has no handler')
  })

  it('leaves hooks undefined for a skill that declares none (positive control)', () => {
    const dir = tmp()
    const p = join(dir, 'named.SKILL.md')
    writeFileSync(p, '---\nname: named\ndescription: d\n---\nbody\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadExternal([dir])
    const skill = loader.get('named')!
    // 没有 hooks 的技能不该凭空多出一个空数组 —— 「无钩子」与「有数组但是空的」
    // 在注册点读起来是同一件事，但前者不会让 `if (skill.hooks)` 进循环。
    expect(skill.hooks).toBeUndefined()
  })
})

// 两个文件声明同一个名字时，后加载的**静默**覆盖前一个：用户改的是被遮住的那份，
// reload 后看不到任何变化。守卫要同时给出「谁赢了」和「它顶掉了谁」；
// 而同一条路径重新加载（`/reload-skills` 对同一个 loader 再跑一遍）不是冲突。
describe('SkillsLoader name collision', () => {
  it('warns with both paths when a later file replaces an earlier one', () => {
    const a = tmp()
    const b = tmp()
    const first = join(a, 'dup.SKILL.md')
    const second = join(b, 'dup.SKILL.md')
    writeFileSync(first, '---\nname: dup\ndescription: from a\n---\nbody a\n', 'utf-8')
    writeFileSync(second, '---\nname: dup\ndescription: from b\n---\nbody b\n', 'utf-8')

    const loader = new SkillsLoader()
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    loader.loadExternal([a, b])

    const logged = stderr.mock.calls.map(String).join('')
    expect(logged).toContain(first)
    expect(logged).toContain(second)
    expect(loader.get('dup')?.description).toBe('from b')
  })

  it('does not warn when the same file is loaded twice (reload path)', () => {
    const dir = tmp()
    writeFileSync(
      join(dir, 'once.SKILL.md'),
      '---\nname: once\ndescription: d\n---\nbody\n',
      'utf-8',
    )

    const loader = new SkillsLoader()
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    loader.loadExternal([dir])
    loader.loadExternal([dir])

    expect(stderr.mock.calls.map(String).join('')).not.toContain('replaces the one loaded from')
    expect(loader.list()).toHaveLength(1)
  })
})

describe('SkillsLoader.reload —— 会话中新写的技能不必重启', () => {
  it('扫描目录后新落盘的文件，在 reload 时被读到', () => {
    const dir = tmp()
    const loader = new SkillsLoader()
    loader.loadExternal([dir])
    expect(loader.get('late')).toBeUndefined()

    writeFileSync(
      join(dir, 'late.SKILL.md'),
      '---\nname: late\ndescription: written mid-session\n---\nbody\n',
      'utf-8',
    )

    expect(loader.reload()).toBe(1)
    expect(loader.get('late')?.description).toBe('written mid-session')
  })

  it('CRLF 头也能解析（Windows 上写的技能不会整份退化成正文）', () => {
    const dir = tmp()
    const p = join(dir, 'crlf.SKILL.md')
    writeFileSync(
      p,
      '---\r\nname: crlf-skill\r\ndescription: Written on Windows.\r\n---\r\nbody\r\n',
      'utf-8',
    )

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    expect(loader.get('crlf-skill')).toBeDefined()
    expect(loader.get('crlf-skill')!.description).toBe('Written on Windows.')
  })

  it('同名技能按排序后的目录顺序解析，跨会话稳定', () => {
    const dir = tmp()
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    writeFileSync(join(dir, 'a.SKILL.md'), '---\nname: dup\ndescription: from-a\n---\nA\n', 'utf-8')
    writeFileSync(join(dir, 'b.SKILL.md'), '---\nname: dup\ndescription: from-b\n---\nB\n', 'utf-8')

    const loader = new SkillsLoader()
    loader.loadExternal([dir])

    // 排序后 a 先、b 后 ⇒ 后加载的 b 胜出；这与 readdir 的返回顺序无关。
    expect(loader.get('dup')!.description).toBe('from-b')
  })

  it('正对照：reload 不改变已加载条目，也不虚构条目', () => {
    const dir = tmp()
    writeFileSync(
      join(dir, 'early.SKILL.md'),
      '---\nname: early\ndescription: first\n---\nbody\n',
      'utf-8',
    )
    const loader = new SkillsLoader()
    loader.loadExternal([dir])
    const before = loader.list().map((s) => s.name)

    expect(loader.reload()).toBe(1)
    expect(loader.list().map((s) => s.name)).toEqual(before)
    expect(loader.get('never-written')).toBeUndefined()
  })
})
