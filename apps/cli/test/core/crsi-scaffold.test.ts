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

const SKILL = `---
name: foo
description: does foo
version: 1.0.0
---

# Foo

## Steps

- do foo
`

const SKILL_PATH = 'apps/cli/skills/standard/foo.SKILL.md'
const RULE_PATH = MANAGED_RULES_FILE

const LESSON = `## timeout: A

- 建议: fix A
- 组件: experiential
- 严重度: warning

### 证据
- evidence one
`

describe('classifyScaffoldKind', () => {
  it('识别 skill / lessons / managed-rule，其余返回 null', () => {
    expect(classifyScaffoldKind(SKILL_PATH)).toBe('skill')
    expect(classifyScaffoldKind('apps/cli/skills/mipham/foo.mipham-skill.md')).toBe('skill')
    expect(classifyScaffoldKind(LESSONS_FILE)).toBe('lessons')
    expect(classifyScaffoldKind(MANAGED_RULES_FILE)).toBe('managed-rule')
    expect(classifyScaffoldKind('apps/cli/src/core/engine.ts')).toBeNull()
    expect(classifyScaffoldKind('apps/cli/skills/standard/foo.md')).toBeNull()
  })
})

describe('renderedInjectedContent —— 按渲染注入内容比较', () => {
  it('skill：只改 frontmatter 非注入字段 / 换行 / 尾随空白 ⇒ 渲染后相同', () => {
    const versionOnly = SKILL.replace('version: 1.0.0', 'version: 2.0.0')
    expect(renderedInjectedContent('skill', versionOnly)).toBe(
      renderedInjectedContent('skill', SKILL),
    )
    expect(renderedInjectedContent('skill', SKILL.replace(/\n/g, '\r\n'))).toBe(
      renderedInjectedContent('skill', SKILL),
    )
    expect(renderedInjectedContent('skill', SKILL.replace('- do foo', '- do foo   '))).toBe(
      renderedInjectedContent('skill', SKILL),
    )
  })

  it('skill：正文/description 改动改变渲染注入内容；sanitizer 归一化后相同的输入不作变更', () => {
    expect(renderedInjectedContent('skill', SKILL.replace('do foo', 'do bar'))).not.toBe(
      renderedInjectedContent('skill', SKILL),
    )
    expect(renderedInjectedContent('skill', SKILL.replace('does foo', 'does bar'))).not.toBe(
      renderedInjectedContent('skill', SKILL),
    )
    // `@file.md` 被 sanitizeSkillBody 归一化为 `@ file.md`
    const atRef = renderedInjectedContent(
      'skill',
      '---\nname: a\ndescription: b\n---\nsee @foo.md\n',
    )
    const atSpaced = renderedInjectedContent(
      'skill',
      '---\nname: a\ndescription: b\n---\nsee @ foo.md\n',
    )
    expect(atRef).toBe(atSpaced)
  })

  it('lessons：只改证据/来源行（不进注入面）⇒ 渲染后相同；改建议 ⇒ 不同', () => {
    const evidenceOnly = LESSON.replace('evidence one', 'evidence changed')
    expect(renderedInjectedContent('lessons', evidenceOnly)).toBe(
      renderedInjectedContent('lessons', LESSON),
    )
    expect(renderedInjectedContent('lessons', LESSON.replace('fix A', 'fix B'))).not.toBe(
      renderedInjectedContent('lessons', LESSON),
    )
  })

  it('managed-rule：只改注释/空行 ⇒ 渲染后相同；改代码 ⇒ 不同', () => {
    const raw = "// header\nexport const RULES = [{ id: 'a' }]\n"
    expect(
      renderedInjectedContent('managed-rule', "// changed\nexport const RULES = [{ id: 'a' }]"),
    ).toBe(renderedInjectedContent('managed-rule', raw))
    expect(renderedInjectedContent('managed-rule', "export const RULES = [{ id: 'b' }]")).not.toBe(
      renderedInjectedContent('managed-rule', raw),
    )
  })

  it('normalizeRendered 去 CRLF、行尾空白与首尾空白', () => {
    expect(normalizeRendered('  a  \r\nb\t \r\n')).toBe('a\nb')
  })
})

describe('scaffoldSignature / diffScaffold', () => {
  it('skill 签名包含 frontmatter 键与标题；增删标题被识别', () => {
    const sig = scaffoldSignature('skill', SKILL)
    expect(sig).toContain('frontmatter:name')
    expect(sig).toContain('frontmatter:description')
    expect(sig).toContain('heading:1:foo')
    expect(sig).toContain('heading:2:steps')
    const added = `${SKILL}\n## Extra\n\nmore\n`
    const diff = diffScaffold(sig, scaffoldSignature('skill', added))
    expect(diff.added).toEqual(['heading:2:extra'])
    expect(diff.removed).toEqual([])
  })

  it('lessons 签名是教训标题；managed-rule 签名是规则 id', () => {
    expect(scaffoldSignature('lessons', LESSON)).toEqual(['lesson:timeout: A'])
    const rules = "export const RULES = [{ id: 'a' }, { id: 'b' }]\n"
    expect(scaffoldSignature('managed-rule', rules)).toEqual(['rule:a', 'rule:b'])
  })

  it('diffScaffold 按多重集计数（重复标题新增一次也会被看见）', () => {
    const diff = diffScaffold(['heading:1:a'], ['heading:1:a', 'heading:1:a', 'frontmatter:x'])
    expect(diff.added).toEqual(['frontmatter:x', 'heading:1:a'])
    expect(diff.removed).toEqual([])
  })
})

describe('validateEffectiveChange —— E3 预检', () => {
  it('渲染注入内容相同 ⇒ no-op (rendered)', () => {
    const err = validateEffectiveChange({
      filePath: SKILL_PATH,
      originalContent: SKILL,
      newContent: SKILL.replace('version: 1.0.0', 'version: 9.9.9'),
    })
    expect(err).toContain('no-op (rendered)')
  })

  it('未声明的结构调整 ⇒ 拒绝并点名增删项；有 scaffoldDeclaration ⇒ 放行', () => {
    const restructured = SKILL.replace('## Steps', '## Procedure')
    const err = validateEffectiveChange({
      filePath: SKILL_PATH,
      originalContent: SKILL,
      newContent: restructured,
    })
    expect(err).toContain('undeclared scaffold change')
    expect(err).toContain('heading:2:procedure')
    expect(err).toContain('heading:2:steps')
    expect(
      validateEffectiveChange({
        filePath: SKILL_PATH,
        originalContent: SKILL,
        newContent: restructured,
        scaffoldDeclaration: '把 Steps 改名为 Procedure',
      }),
    ).toBeNull()
  })

  it('同一结构下的正文改动直接放行', () => {
    expect(
      validateEffectiveChange({
        filePath: SKILL_PATH,
        originalContent: SKILL,
        newContent: SKILL.replace('- do foo', '- do foo\n- verify bar'),
      }),
    ).toBeNull()
  })

  it('originalContent 缺席或未知路径 ⇒ null（缺席 ≠ 相同 / 不适用）', () => {
    expect(
      validateEffectiveChange({
        filePath: SKILL_PATH,
        newContent: SKILL.replace('version: 1.0.0', 'version: 2.0.0'),
      }),
    ).toBeNull()
    expect(
      validateEffectiveChange({
        filePath: 'apps/cli/src/core/engine.ts',
        originalContent: 'a',
        newContent: 'a',
      }),
    ).toBeNull()
  })

  it('lessons：新增教训属于 scaffold 变化，需要声明', () => {
    const next = `${LESSON}\n## search: B\n\n- 建议: fix B\n- 严重度: warning\n`
    const err = validateEffectiveChange({
      filePath: LESSONS_FILE,
      originalContent: LESSON,
      newContent: next,
    })
    expect(err).toContain('undeclared scaffold change')
    expect(err).toContain('lesson:search: B')
  })

  it('managed-rule：只改注释被判 rendered no-op；新增规则 id 需声明', () => {
    const raw = "// header\nexport const RULES = [{ id: 'a' }]\n"
    expect(
      validateEffectiveChange({
        filePath: RULE_PATH,
        originalContent: raw,
        newContent: "// footer\nexport const RULES = [{ id: 'a' }]\n",
      }),
    ).toContain('no-op (rendered)')
    expect(
      validateEffectiveChange({
        filePath: RULE_PATH,
        originalContent: raw,
        newContent: "export const RULES = [{ id: 'a' }, { id: 'b' }]\n",
      }),
    ).toContain('undeclared scaffold change')
  })
})
