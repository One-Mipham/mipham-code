import { describe, it, expect } from 'vitest'
import {
  classifyScaffoldKind,
  diffScaffold,
  normalizeRendered,
  renderedInjectedContent,
  scaffoldSignature,
  validateEffectiveChange,
} from '../../src/core/crsi-scaffold'
import { LESSONS_FILE, MANAGED_RULES_FILE } from '../../src/core/crsi-producer'

const SKILL_PATH = 'apps/cli/skills/standard/foo.SKILL.md'
const SKILL = `---
name: foo
description: does foo
version: 1.0.0
---

# Foo

## Steps

- do foo
`

describe('classifyScaffoldKind 细项', () => {
  it('反斜杠路径归一后可识别；目录前缀/skill 后缀严格匹配', () => {
    expect(classifyScaffoldKind('apps\\cli\\skills\\standard\\foo.SKILL.md')).toBe('skill')
    expect(classifyScaffoldKind('apps/cli/skills/nested/dir/foo.mipham-skill.md')).toBe('skill')
    expect(classifyScaffoldKind('apps/cli/skills/foo.SKILL.md.bak')).toBeNull()
    expect(classifyScaffoldKind('apps/cli/skills-other/foo.SKILL.md')).toBeNull()
    expect(classifyScaffoldKind('skills/foo.SKILL.md')).toBeNull()
    expect(classifyScaffoldKind('apps/cli/skills/foo.skill.md')).toBeNull()
    expect(classifyScaffoldKind('')).toBeNull()
    expect(classifyScaffoldKind(LESSONS_FILE.replace(/\//g, '\\'))).toBe('lessons')
    expect(classifyScaffoldKind(MANAGED_RULES_FILE.replace(/\//g, '\\'))).toBe('managed-rule')
  })
})

describe('normalizeRendered 细项', () => {
  it('仅合并 CRLF；孤立 CR 保留；去行尾空格/制表符，保留行首缩进，整体 trim', () => {
    expect(normalizeRendered('  a  \r\n\tb\t\n  c\r')).toBe('a\n\tb\n  c')
    expect(normalizeRendered('')).toBe('')
    expect(normalizeRendered('a\rb')).toBe('a\rb')
    expect(normalizeRendered('a\r\n\r\nb')).toBe('a\n\nb')
    expect(normalizeRendered(' \n\t\n ')).toBe('')
  })
})

describe('renderedInjectedContent 细项', () => {
  it('skill：name/description 去空白；非字符串或缺省按空串；无 frontmatter 走空数据', () => {
    const missing = renderedInjectedContent('skill', '---\ndescription: desc\n---\nbody\n')
    expect(missing).toBe('desc\n---\nbody')
    const spaced = renderedInjectedContent(
      'skill',
      '---\nname: "  n  "\ndescription: "  d  "\n---\n\n  body  \n',
    )
    expect(spaced).toBe('n\nd\n---\n\n  body')
    const noFm = renderedInjectedContent('skill', 'plain body\n')
    expect(noFm).toBe('---\nplain body')
  })

  it('skill：frontmatter 非注入字段任意变化都等价', () => {
    const base = renderedInjectedContent('skill', SKILL)
    const changed = renderedInjectedContent(
      'skill',
      SKILL.replace('version: 1.0.0', 'version: 2\nlicense: MIT\nextra: true'),
    )
    expect(changed).toBe(base)
  })

  it('lessons：空文本与无教训块内容渲染为空', () => {
    expect(renderedInjectedContent('lessons', '')).toBe('')
    expect(renderedInjectedContent('lessons', '# nothing here\n')).toBe('')
  })

  it('managed-rule：缩进注释与空白行去除；行内 // 保留；块注释保留；尾随空白归一', () => {
    const raw = '  // indented\n\nconst a = 1 // keep\n/* block */\nconst b = 2   \n'
    expect(renderedInjectedContent('managed-rule', raw)).toBe(
      'const a = 1 // keep\n/* block */\nconst b = 2',
    )
    expect(renderedInjectedContent('managed-rule', '')).toBe('')
  })
})

describe('scaffoldSignature 细项', () => {
  it('skill：frontmatter 键排序；标题 1–6 级，7 级与无空格不认；小写去尾空白；重复标题保留', () => {
    const text = `---
zeta: 1
alpha: 2
---

# One
## Two   
### Three
#### Four
##### Five
###### Six
####### Seven
#NoSpace
## Dup
## dup
`
    expect(scaffoldSignature('skill', text)).toEqual([
      'frontmatter:alpha',
      'frontmatter:zeta',
      'heading:1:one',
      'heading:2:two',
      'heading:3:three',
      'heading:4:four',
      'heading:5:five',
      'heading:6:six',
      'heading:2:dup',
      'heading:2:dup',
    ])
  })

  it('lessons：按抽取的教训标题，重复按次数；无建议块跳过', () => {
    const text = [
      '## a: one',
      '- 建议: x',
      '## a: one',
      '- 建议: y',
      '## skip: no suggestion',
    ].join('\n')
    expect(scaffoldSignature('lessons', text)).toEqual(['lesson:a: one', 'lesson:a: one'])
    expect(scaffoldSignature('lessons', '')).toEqual([])
  })

  it('managed-rule：单双引号与空白均可；只认独立 id 键（ruleId/my_id/userid/空格冒号不认）', () => {
    const raw = [
      "id: 'single-x'",
      'id:   "double-y"',
      "ruleId: 'no-1'",
      "my_id: 'no-2'",
      "userid: 'no-3'",
      "id : 'no-4'",
      'id: unquoted',
      "id: 'a' id: 'b'",
    ].join('\n')
    expect(scaffoldSignature('managed-rule', raw)).toEqual([
      'rule:single-x',
      'rule:double-y',
      'rule:a',
      'rule:b',
    ])
    expect(scaffoldSignature('managed-rule', '')).toEqual([])
  })
})

describe('diffScaffold 细项', () => {
  it('多重集计数：增加/减少重复项按差值列出；同时增删；排序输出；不改入参', () => {
    expect(diffScaffold(['a', 'a', 'a'], ['a']).removed).toEqual(['a', 'a'])
    expect(diffScaffold(['a', 'a', 'b'], ['a', 'c', 'c'])).toEqual({
      added: ['c', 'c'],
      removed: ['a', 'b'],
    })
    expect(diffScaffold([], [])).toEqual({ added: [], removed: [] })
    expect(diffScaffold(['b', 'a'], ['a', 'b'])).toEqual({ added: [], removed: [] })
    const before = ['z', 'a']
    const after = ['m']
    diffScaffold(before, after)
    expect(before).toEqual(['z', 'a'])
    expect(after).toEqual(['m'])
  })
})

describe('validateEffectiveChange 细项', () => {
  it('原内容为空串 / 未知路径 ⇒ null（空基线不判）', () => {
    expect(
      validateEffectiveChange({
        filePath: SKILL_PATH,
        originalContent: '',
        newContent: 'anything',
      }),
    ).toBeNull()
    expect(
      validateEffectiveChange({
        filePath: 'README.md',
        originalContent: '',
        newContent: '',
      }),
    ).toBeNull()
  })

  it('skill：新增 frontmatter 键 / 标题级别变化需声明；仅标题大小写变化不需声明', () => {
    const addKey = validateEffectiveChange({
      filePath: SKILL_PATH,
      originalContent: SKILL,
      newContent: SKILL.replace('version: 1.0.0', 'version: 1.0.0\nlicense: MIT').replace(
        '- do foo',
        '- do bar',
      ),
    })
    expect(addKey).toBe(
      'undeclared scaffold change: +[frontmatter:license] -[]。结构调整须显式声明 scaffoldChange / scaffoldDeclaration。',
    )

    const level = validateEffectiveChange({
      filePath: SKILL_PATH,
      originalContent: SKILL,
      newContent: SKILL.replace('## Steps', '### Steps'),
    })
    expect(level).toBe(
      'undeclared scaffold change: +[heading:3:steps] -[heading:2:steps]。结构调整须显式声明 scaffoldChange / scaffoldDeclaration。',
    )

    const caseOnly = validateEffectiveChange({
      filePath: SKILL_PATH,
      originalContent: SKILL,
      newContent: SKILL.replace('## Steps', '## STEPS'),
    })
    expect(caseOnly).toBeNull()
  })

  it('声明只有空白视作未声明；合法声明在无结构变化时也返回 null', () => {
    const restructured = SKILL.replace('## Steps', '## Procedure')
    for (const decl of ['', '   ', '\n\t']) {
      expect(
        validateEffectiveChange({
          filePath: SKILL_PATH,
          originalContent: SKILL,
          newContent: restructured,
          scaffoldDeclaration: decl,
        }),
      ).toContain('undeclared scaffold change')
    }
    expect(
      validateEffectiveChange({
        filePath: SKILL_PATH,
        originalContent: SKILL,
        newContent: SKILL.replace('- do foo', '- do foo\n- bar'),
        scaffoldDeclaration: 'unused declaration',
      }),
    ).toBeNull()
  })

  it('lessons：证据行改动仍 no-op；删除教训需声明；声明后放行', () => {
    const lesson = '## a: one\n\n- 建议: x\n- 严重度: warning\n'
    expect(
      validateEffectiveChange({
        filePath: LESSONS_FILE,
        originalContent: lesson,
        newContent: lesson.replace('建议: x', '建议: x  '),
      }),
    ).toContain('no-op (rendered)')
    const removed = validateEffectiveChange({
      filePath: LESSONS_FILE,
      originalContent: lesson,
      newContent: '',
    })
    expect(removed).toBe(
      'undeclared scaffold change: +[] -[lesson:a: one]。结构调整须显式声明 scaffoldChange / scaffoldDeclaration。',
    )
    expect(
      validateEffectiveChange({
        filePath: LESSONS_FILE,
        originalContent: lesson,
        newContent: '',
        scaffoldDeclaration: '退休该教训',
      }),
    ).toBeNull()
  })

  it('managed-rule：双引号 id 纳入签名；声明后新增规则放行', () => {
    const raw = 'export const RULES = [{ id: "a" }]\n'
    const next = 'export const RULES = [{ id: "a" }, { id: "b" }]\n'
    expect(
      validateEffectiveChange({
        filePath: MANAGED_RULES_FILE,
        originalContent: raw,
        newContent: next,
      }),
    ).toBe(
      'undeclared scaffold change: +[rule:b] -[]。结构调整须显式声明 scaffoldChange / scaffoldDeclaration。',
    )
    expect(
      validateEffectiveChange({
        filePath: MANAGED_RULES_FILE,
        originalContent: raw,
        newContent: next,
        scaffoldDeclaration: '新增规则 b',
      }),
    ).toBeNull()
  })
})
