import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isStructuralTargetPath,
  structuralTargetLevel,
  collectStructuralTargets,
  produceStructuralProposal,
  structuralProposalId,
} from '../../src/core/crsi-structural'
import { prefilterProposal } from '../../src/core/proposal-guard'
import type { Llm } from '../../src/providers/llm'
import type { CrsiSignal } from '../../src/core/crsi-producer'

const signal: CrsiSignal = {
  category: 'bench-failure',
  title: 'workflow review 漏掉一个维度',
  severity: 'warning',
  suggestion: '在 review workflow 中补上校验',
  evidence: ['gate 池失败'],
}

function fakeLlm(responses: string[], usage = [10, 20]): Llm {
  let i = 0
  return {
    async *chat() {
      const text = responses[i] ?? ''
      const tokens = usage[i] ?? 0
      i++
      yield { type: 'text', content: text }
      yield { type: 'usage', inputTokens: tokens, outputTokens: 0 }
    },
  } as Llm
}

describe('structural target scope', () => {
  it('allows non-protected workflow scripts and tool sources, rejects protected / other files', () => {
    expect(isStructuralTargetPath('apps/cli/skills/workflows/review.js')).toBe(true)
    expect(isStructuralTargetPath('apps/cli/skills/workflows/./audit.js')).toBe(true)
    expect(isStructuralTargetPath('apps/cli/src/tools/file/read.ts')).toBe(true)

    expect(isStructuralTargetPath('apps/cli/skills/workflows/review.md')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/src/tools/file/playwright.d.ts')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/src/tools/index.ts')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/src/tools/file/write.ts')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/src/tools/exec/bash.ts')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/src/core/tool-gate.ts')).toBe(false)
    // traversal back into protected domain must not pass after normalization
    expect(isStructuralTargetPath('apps/cli/src/tools/../../core/tool-gate.ts')).toBe(false)
    expect(isStructuralTargetPath('apps/cli/skills/workflows/../../../src/core/tool-gate.ts')).toBe(
      false,
    )
  })

  it('classifies workflow vs tool level', () => {
    expect(structuralTargetLevel('apps/cli/skills/workflows/review.js')).toBe('workflow')
    expect(structuralTargetLevel('apps/cli/src/tools/file/read.ts')).toBe('tool')
  })

  it('collects only allowed targets under a repo root', () => {
    const root = mkdtempSync(join(tmpdir(), 'crsi-structural-'))
    try {
      mkdirSync(join(root, 'apps/cli/skills/workflows'), { recursive: true })
      mkdirSync(join(root, 'apps/cli/src/tools/file'), { recursive: true })
      mkdirSync(join(root, 'apps/cli/src/tools/exec'), { recursive: true })
      writeFileSync(join(root, 'apps/cli/skills/workflows/review.js'), 'export const meta = {}\n')
      writeFileSync(join(root, 'apps/cli/skills/workflows/notes.txt'), 'x')
      writeFileSync(join(root, 'apps/cli/src/tools/file/read.ts'), 'export const x = 1\n')
      writeFileSync(join(root, 'apps/cli/src/tools/file/types.d.ts'), 'export type X = 1\n')
      writeFileSync(join(root, 'apps/cli/src/tools/index.ts'), 'export {}\n')
      writeFileSync(join(root, 'apps/cli/src/tools/exec/bash.ts'), 'export {}\n')
      expect(collectStructuralTargets(root)).toEqual([
        'apps/cli/skills/workflows/review.js',
        'apps/cli/src/tools/file/read.ts',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('proposal id is stable by category + title and prefixed structural-', () => {
    expect(structuralProposalId(signal)).toMatch(/^structural-bench-failure-/)
    expect(structuralProposalId(signal)).toBe(
      structuralProposalId({ ...signal, suggestion: '别的', evidence: [] }),
    )
    expect(structuralProposalId(signal)).not.toBe(
      structuralProposalId({ ...signal, title: '另一个标题' }),
    )
  })
})

describe('produceStructuralProposal', () => {
  const target = 'apps/cli/skills/workflows/review.js'
  const original = 'export const meta = { name: "review" }\n// body\n'
  const updated = 'export const meta = { name: "review" }\n// body\n// verify edge\n'

  it('selects target, generates full content (strips fences), sums tokens', async () => {
    const llm = fakeLlm([target, '```js\n' + updated + '```\n'], [7, 13])
    const p = await produceStructuralProposal({
      signal,
      llm,
      targets: [target],
      readFile: () => original,
      lessonsBlock: '',
    })
    expect(p).not.toBeNull()
    expect(p!.filePath).toBe(target)
    expect(p!.newContent).toBe(updated)
    expect(p!.blastRadius).toEqual([target])
    expect(p!.proposalTokens).toBe(20)
  })

  it('returns null when no change / no target selected / screened out', async () => {
    const noop = await produceStructuralProposal({
      signal,
      llm: fakeLlm([target, original]),
      targets: [target],
      readFile: () => original,
      lessonsBlock: '',
    })
    expect(noop).toBeNull()

    const noSelect = await produceStructuralProposal({
      signal,
      llm: fakeLlm(['no file here', updated]),
      targets: [target],
      readFile: () => original,
      lessonsBlock: '',
    })
    expect(noSelect).toBeNull()

    const hidden = await produceStructuralProposal({
      signal,
      llm: fakeLlm([target, updated + '// \u200b\n']),
      targets: [target],
      readFile: () => original,
      lessonsBlock: '',
    })
    expect(hidden).toBeNull()
  })
})

describe('proposal-guard structural kind', () => {
  it('allows structural workflow target and rejects protected path', () => {
    const ok = prefilterProposal({
      id: 's1',
      filePath: 'apps/cli/skills/workflows/review.js',
      kind: 'structural',
      newContent: 'export const meta = {}\n// changed\n',
      originalContent: 'export const meta = {}\n',
    })
    expect(ok.pass).toBe(true)

    const bad = prefilterProposal({
      id: 's2',
      filePath: 'apps/cli/src/core/tool-gate.ts',
      kind: 'structural',
      newContent: 'export const meta = {}\n// changed\n',
      originalContent: 'export const meta = {}\n',
    })
    expect(bad.pass).toBe(false)
    expect(bad.reasons.join(' ')).toContain('protected path')
  })
})
