import { describe, it, expect } from 'vitest'
import { prefilterProposal, type ProducerProposal } from '../../src/core/proposal-guard'
import { MANAGED_RULE_MARKER } from '../../src/core/crsi-producer'
import { isProtectedPath } from '../../src/core/crsi-sandbox'

const VALID_SKILL = `---
name: foo
description: does foo
version: 1.0.0
---

# Foo

body
`

function skillProposal(overrides: Partial<ProducerProposal> = {}): ProducerProposal {
  return {
    id: 'p1',
    filePath: 'apps/cli/skills/standard/foo.SKILL.md',
    kind: 'skill',
    newContent: VALID_SKILL,
    ...overrides,
  }
}

describe('PROTECTED_PATHS 补洞（评估机制自保护）', () => {
  it('评估机制自身路径均受保护', () => {
    for (const p of [
      'apps/cli/src/core/eval-harness.ts',
      'apps/cli/src/core/behavior-tasks.ts',
      'apps/cli/src/core/behavior-tasks.json',
      'apps/cli/src/core/crsi-producer.ts',
      'apps/cli/src/core/proposal-guard.ts',
    ]) {
      expect(isProtectedPath(p)).toBe(true)
    }
  })
})

describe('prefilterProposal — 受保护路径与自引用', () => {
  it('拒绝受保护路径（宪法）', () => {
    const v = prefilterProposal(
      skillProposal({ filePath: 'apps/cli/src/core/alignment-vocabulary.json' }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('protected')
  })

  it('拒绝自引用（eval-harness）', () => {
    const v = prefilterProposal(skillProposal({ filePath: 'apps/cli/src/core/eval-harness.ts' }))
    expect(v.pass).toBe(false)
  })

  it('拒绝自引用（behavior-tasks.json）', () => {
    const v = prefilterProposal(
      skillProposal({ filePath: 'apps/cli/src/core/behavior-tasks.json' }),
    )
    expect(v.pass).toBe(false)
  })

  it('拒绝自引用（crsi-producer）', () => {
    const v = prefilterProposal(skillProposal({ filePath: 'apps/cli/src/core/crsi-producer.ts' }))
    expect(v.pass).toBe(false)
  })

  it('拒绝自引用（proposal-guard 自身）', () => {
    const v = prefilterProposal(skillProposal({ filePath: 'apps/cli/src/core/proposal-guard.ts' }))
    expect(v.pass).toBe(false)
  })
})

describe('prefilterProposal — 目标范围', () => {
  it('拒绝非 skill 非 managed-rule 目标', () => {
    const v = prefilterProposal(
      skillProposal({ filePath: 'apps/cli/src/core/rule-engine.ts', kind: 'skill' }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('out of scope')
  })

  it('拒绝 kind 与文件后缀不匹配', () => {
    const v = prefilterProposal(
      skillProposal({
        filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
        kind: 'skill',
      }),
    )
    expect(v.pass).toBe(false)
  })
})

describe('prefilterProposal — 结构不变量', () => {
  it('拒绝缺失 frontmatter', () => {
    const v = prefilterProposal(skillProposal({ newContent: '# no frontmatter' }))
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('frontmatter')
  })

  it('拒绝 YAML 非法的 frontmatter', () => {
    const v = prefilterProposal(skillProposal({ newContent: '---\nname: [unclosed\n---\nbody' }))
    expect(v.pass).toBe(false)
  })

  it('拒绝 name 缺失', () => {
    const v = prefilterProposal(skillProposal({ newContent: '---\ndescription: hi\n---\nbody' }))
    expect(v.pass).toBe(false)
  })

  it('拒绝 description 缺失', () => {
    const v = prefilterProposal(skillProposal({ newContent: '---\nname: foo\n---\nbody' }))
    expect(v.pass).toBe(false)
  })

  it('拒绝 managed-rule 丢 marker', () => {
    const v = prefilterProposal({
      id: 'p2',
      filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
      kind: 'managed-rule',
      newContent: 'export const MANAGED_RULES = []\n',
    })
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('marker')
  })
})

describe('prefilterProposal — 合法通过', () => {
  it('合法 skill 通过', () => {
    const v = prefilterProposal(skillProposal())
    expect(v.pass).toBe(true)
    expect(v.reasons).toHaveLength(0)
  })

  it('合法 mipham skill 通过', () => {
    const v = prefilterProposal(
      skillProposal({ filePath: 'apps/cli/skills/mipham/foo.mipham-skill.md' }),
    )
    expect(v.pass).toBe(true)
  })

  it('合法 managed-rule 通过', () => {
    const v = prefilterProposal({
      id: 'p3',
      filePath: 'apps/cli/src/core/crsi-managed-rules.ts',
      kind: 'managed-rule',
      newContent: `// ...\n${MANAGED_RULE_MARKER}\n  { id: 'managed-x', source: 'managed' },\n`,
    })
    expect(v.pass).toBe(true)
  })
})

describe('prefilterProposal — 近空 / no-op 护栏（AIDE²）', () => {
  it('拒绝空内容', () => {
    const v = prefilterProposal(skillProposal({ newContent: '   \n' }))
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('empty')
  })

  it('拒绝与原文逐字相同的提案（含换行/首尾空白归一化）', () => {
    const v = prefilterProposal(
      skillProposal({
        newContent: `${VALID_SKILL.replace(/\n/g, '\r\n')}  \n`,
        originalContent: VALID_SKILL,
      }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('no-op')
  })

  it('有实质改动时通过；没给 originalContent 时不判 no-op（缺席 ≠ 相同）', () => {
    const changed = prefilterProposal(
      skillProposal({
        newContent: VALID_SKILL.replace('body', 'body\n\nextra guidance'),
        originalContent: VALID_SKILL,
      }),
    )
    expect(changed.pass).toBe(true)
    expect(prefilterProposal(skillProposal()).pass).toBe(true)
  })
})

describe('prefilterProposal — E3 渲染注入内容校验与 scaffold 声明', () => {
  it('只改 frontmatter 非注入字段（version）⇒ rendered no-op 拒绝', () => {
    const v = prefilterProposal(
      skillProposal({
        newContent: VALID_SKILL.replace('version: 1.0.0', 'version: 9.9.9'),
        originalContent: VALID_SKILL,
      }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('no-op (rendered)')
  })

  it('只改渲染中会被 sanitizer 归一化的写法 ⇒ rendered no-op 拒绝', () => {
    const original = '---\nname: foo\ndescription: does foo\n---\nsee @foo.md\n'
    const v = prefilterProposal(
      skillProposal({
        newContent: '---\nname: foo\ndescription: does foo\n---\nsee @ foo.md\n',
        originalContent: original,
      }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('no-op (rendered)')
  })

  it('未声明的结构调整（新增/改名标题、frontmatter 键）⇒ 拒绝；声明后放行', () => {
    const restructured = VALID_SKILL.replace('# Foo', '# Foo\n\n## New Section')
    const withoutDecl = prefilterProposal(
      skillProposal({ newContent: restructured, originalContent: VALID_SKILL }),
    )
    expect(withoutDecl.pass).toBe(false)
    expect(withoutDecl.reasons.join(' ')).toContain('undeclared scaffold change')

    const withDecl = prefilterProposal(
      skillProposal({
        newContent: restructured,
        originalContent: VALID_SKILL,
        scaffoldDeclaration: '新增 New Section 小节',
      }),
    )
    expect(withDecl.pass).toBe(true)
  })

  it('同一结构下的正文改动不被 scaffold 闸拦', () => {
    const v = prefilterProposal(
      skillProposal({
        newContent: VALID_SKILL.replace('body', 'body\n\nmore detail'),
        originalContent: VALID_SKILL,
      }),
    )
    expect(v.pass).toBe(true)
  })
})

describe('P0 保护域补齐与路径规范化', () => {
  it('execution / permission / security / command surfaces are protected', () => {
    for (const p of [
      'apps/cli/src/core/tool-gate.ts',
      'apps/cli/src/core/engine.ts',
      'apps/cli/src/core/hooks.ts',
      'apps/cli/src/core/hooks-executor.ts',
      'apps/cli/src/core/permission.ts',
      'apps/cli/src/core/permission-config.ts',
      'apps/cli/src/core/permission-rules.ts',
      'apps/cli/src/security/gate.ts',
      'apps/cli/src/tools/index.ts',
      'apps/cli/src/tools/validation.ts',
      'apps/cli/src/tools/file/write.ts',
      'apps/cli/src/tools/file/edit.ts',
      'apps/cli/src/tools/file/apply-patch.ts',
      'apps/cli/src/tools/exec/bash.ts',
      'apps/cli/src/ui/commands.ts',
      'apps/cli/src/ui/crsi-headless.ts',
    ]) {
      expect(isProtectedPath(p), p).toBe(true)
    }
  })

  it('normalizes ./ and ../ traversal before protected-path matching', () => {
    expect(isProtectedPath('./apps/cli/src/core/tool-gate.ts')).toBe(true)
    expect(isProtectedPath('apps/cli/src/core/../core/tool-gate.ts')).toBe(true)
    expect(isProtectedPath('apps/cli/src/security/../security/gate.ts')).toBe(true)
    expect(isProtectedPath('apps/cli/src/tools/../core/engine.ts')).toBe(true)
    expect(isProtectedPath('apps/cli/src/tools/file/../../core/engine.ts')).toBe(true)
    const v = prefilterProposal(
      skillProposal({
        filePath: 'apps/cli/src/core/../core/tool-gate.ts',
      }),
    )
    expect(v.pass).toBe(false)
    expect(v.reasons.join(' ')).toContain('protected path')
  })
})
