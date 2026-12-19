import { describe, it, expect } from 'vitest'
import { resolveBranchBase } from '../../src/core/crsi-branch'
import type { CrsiDecision } from '../../src/core/improvement-track'

const FILE = 'apps/cli/skills/standard/research.SKILL.md'
const COMMIT = 'abcdef1234567890abcdef1234567890abcdef12'

function decision(overrides: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'dec-1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    commitHash: COMMIT,
    filePath: FILE,
    timestamp: '2026-01-01T00:00:00Z',
    ...overrides,
  } as CrsiDecision
}

describe('resolveBranchBase —— /crsi modify --from <decisionId|commit>', () => {
  it('decisionId → 已合并决定的 commitHash，parentId = 该决定 id', () => {
    const calls: Array<[string, string]> = []
    const r = resolveBranchBase('dec-1', FILE, [decision()], (commit, path) => {
      calls.push([commit, path])
      return 'OLD CONTENT'
    })
    expect(r).toEqual({
      ok: true,
      commit: COMMIT,
      parentId: 'dec-1',
      decisionId: 'dec-1',
      content: 'OLD CONTENT',
    })
    expect(calls).toEqual([[COMMIT, FILE]])
  })

  it('commit 前缀：命中已合并决定时 parentId 记决定 id；未命中时 parentId 记 commit 引用', () => {
    const hit = resolveBranchBase('abcdef1', FILE, [decision()], () => 'X')
    expect(hit).toMatchObject({
      ok: true,
      commit: 'abcdef1',
      parentId: 'dec-1',
      decisionId: 'dec-1',
    })

    const miss = resolveBranchBase('1234567', FILE, [decision()], () => 'X')
    expect(miss).toMatchObject({ ok: true, commit: '1234567', parentId: '1234567' })
    expect('decisionId' in miss).toBe(false)
  })

  it('决定存在但未合并 / 没有 commitHash ⇒ 拒绝', () => {
    const rejected = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ decision: 'rejected', outcome: undefined, commitHash: undefined })],
      () => 'X',
    )
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) expect(rejected.error).toContain('没有已合并的 commit')

    const unmerged = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ outcome: 'merge-failed', commitHash: undefined })],
      () => 'X',
    )
    expect(unmerged.ok).toBe(false)
  })

  it('无效 ref / 非安全路径 / 归档内容缺失 ⇒ fail-closed', () => {
    expect(resolveBranchBase('', FILE, [], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('not-a-ref', FILE, [], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('dec-1', '../secret', [decision()], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('dec-1', '/abs/path', [decision()], () => 'X').ok).toBe(false)

    const missing = resolveBranchBase('dec-1', FILE, [decision()], () => null)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('归档内容不可读')
  })

  it('决定记录里 commitHash 非十六进制（旧/脏记录）⇒ 拒绝', () => {
    const bad = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ commitHash: 'not-a-hash' })],
      () => 'X',
    )
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('commitHash 无效')
  })
})
