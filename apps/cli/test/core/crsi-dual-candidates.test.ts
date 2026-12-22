import { describe, it, expect } from 'vitest'
import {
  classifyRealizationKind,
  planDualCandidates,
  integrateDualCandidates,
  selectDualCandidate,
  type DualCandidateManifest,
} from '../../src/core/crsi-dual-candidates'

function manifest(over: Partial<DualCandidateManifest> = {}): DualCandidateManifest {
  return {
    id: 'g1',
    kind: 'guidance',
    targetFile: 'skill.md',
    content: 'changed',
    rubricIds: ['rubric-1'],
    ...over,
  }
}

describe('crsi-dual-candidates', () => {
  it('按目标文件判定实现族：markdown = guidance，代码 = structural', () => {
    expect(classifyRealizationKind('apps/cli/skills/tdd.SKILL.md')).toBe('guidance')
    expect(classifyRealizationKind('apps/cli/src/core/foo.ts')).toBe('structural')
    expect(classifyRealizationKind(undefined)).toBe('guidance')
  })

  it('双轨计划：guidance / structural / combined 可用性如实标注', () => {
    const both = planDualCandidates({
      skillFilePath: 'skills/tdd.md',
      structuralFilePath: 'src/foo.ts',
      rubricIds: ['r1', 'r2'],
    })
    expect(both.tracks.map((t) => t.kind)).toEqual(['guidance', 'structural', 'combined'])
    expect(both.tracks.every((t) => t.available)).toBe(true)
    expect(both.combinedAvailable).toBe(true)
    expect(both.rubricIds).toEqual(['r1', 'r2'])
    expect(both.tracks[0]!.targetFile).toBe('skills/tdd.md')
    expect(both.tracks[1]!.targetFile).toBe('src/foo.ts')

    const guidanceOnly = planDualCandidates({ skillFilePath: 'skills/tdd.md' })
    expect(guidanceOnly.tracks[0]!.available).toBe(true)
    expect(guidanceOnly.tracks[1]!.available).toBe(false)
    expect(guidanceOnly.tracks[1]!.reason).toMatch(/未提供/)
    expect(guidanceOnly.tracks[2]!.available).toBe(false)
    expect(guidanceOnly.combinedAvailable).toBe(false)
  })

  it('同文件互补候选整合成 combined，两边修改都保留', () => {
    const base = '# Skill\nline1\nline2\nline3\nline4\nline5\n'
    const guidance = manifest({
      content: '# Skill\nGUIDANCE\nline2\nline3\nline4\nline5\n',
    })
    const structural = manifest({
      id: 's1',
      kind: 'structural',
      content: '# Skill\nline1\nline2\nline3\nline4\nSTRUCTURAL\n',
    })
    const r = integrateDualCandidates({ originalContent: base, guidance, structural })
    expect(r.ok).toBe(true)
    expect(r.outcome).toBe('combined')
    expect(r.content).toContain('GUIDANCE')
    expect(r.content).toContain('STRUCTURAL')
    expect(r.conflicts).toEqual([])
    expect(r.retained).toEqual(['guidance', 'structural'])
  })

  it('不同目标文件不可合并成单文件 combined：保留两个独立候选并明说原因', () => {
    const r = integrateDualCandidates({
      originalContent: 'base',
      guidance: manifest({ targetFile: 'skills/tdd.md' }),
      structural: manifest({ id: 's1', kind: 'structural', targetFile: 'src/foo.ts' }),
    })
    expect(r.ok).toBe(false)
    expect(r.outcome).toBe('incompatible-targets')
    expect(r.content).toBeNull()
    expect(r.retained).toEqual(['guidance', 'structural'])
    expect(r.reason).toMatch(/不同|单文件/)
  })

  it('同文件冲突默认不强行合并；冗余只保留独立候选', () => {
    const base = 'a\nb\nc\n'
    const conflict = integrateDualCandidates({
      originalContent: base,
      guidance: manifest({ content: 'a\nGUIDANCE\nc\n' }),
      structural: manifest({ id: 's1', kind: 'structural', content: 'a\nSTRUCTURAL\nc\n' }),
    })
    expect(conflict.ok).toBe(false)
    expect(conflict.outcome).toBe('conflict')
    expect(conflict.content).toBeNull()
    expect(conflict.conflicts).toHaveLength(1)

    const redundant = integrateDualCandidates({
      originalContent: base,
      guidance: manifest({ content: 'a\nGUIDANCE\nc\n' }),
      structural: manifest({ id: 's1', kind: 'structural', content: base }),
    })
    expect(redundant.ok).toBe(false)
    expect(redundant.outcome).toBe('redundant')
    expect(redundant.content).toBeNull()
    expect(redundant.retained).toEqual(['guidance'])
  })

  it('缺 structural 时只保留 guidance 独立候选', () => {
    const r = integrateDualCandidates({
      originalContent: 'base',
      guidance: manifest({ content: 'changed' }),
      structural: null,
    })
    expect(r.ok).toBe(false)
    expect(r.outcome).toBe('guidance-only')
    expect(r.retained).toEqual(['guidance'])
  })

  it('候选选择：仅严格改善才替换父本，并列优先 combined', () => {
    const improved = selectDualCandidate(50, [
      { kind: 'guidance', score: 55 },
      { kind: 'structural', score: 52 },
      { kind: 'combined', score: 58 },
    ])
    expect(improved.selected).toBe('combined')
    expect(improved.selectedScore).toBe(58)
    expect(improved.improved).toBe(true)

    const none = selectDualCandidate(50, [
      { kind: 'guidance', score: 50 },
      { kind: 'structural', score: 49 },
    ])
    expect(none.selected).toBe('parent')
    expect(none.selectedScore).toBe(50)
    expect(none.improved).toBe(false)
    expect(none.reason).toMatch(/没有候选|保留父本/)

    const tie = selectDualCandidate(50, [
      { kind: 'guidance', score: 60 },
      { kind: 'combined', score: 60 },
    ])
    expect(tie.selected).toBe('combined')

    const noCandidates = selectDualCandidate(50, [])
    expect(noCandidates.selected).toBe('parent')
    expect(noCandidates.reason).toMatch(/无有效候选/)
  })
})
