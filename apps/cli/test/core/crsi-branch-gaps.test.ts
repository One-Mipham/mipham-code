import { describe, it, expect } from 'vitest'
import { resolveBranchBase } from '../../src/core/crsi-branch'
import type { CrsiDecision } from '../../src/core/improvement-track'

const FILE = 'apps/cli/skills/standard/research.SKILL.md'
const HASH = 'abcdef1234567890abcdef1234567890abcdef12'

function decision(overrides: Partial<CrsiDecision> = {}): CrsiDecision {
  return {
    id: 'dec-1',
    source: 'human',
    decision: 'approved',
    outcome: 'merged',
    commitHash: HASH,
    filePath: FILE,
    timestamp: '2026-01-01T00:00:00Z',
    ...overrides,
  } as CrsiDecision
}

describe('resolveBranchBase 边界', () => {
  it('ref 去空白 / nullish 空串；决定 id 按 trim 后精确匹配', () => {
    expect(resolveBranchBase('   ', FILE, [decision()], () => 'X')).toEqual({
      ok: false,
      error: '--from 需要 decisionId 或 commit。',
    })
    expect(resolveBranchBase(undefined as never, FILE, [], () => 'X').ok).toBe(false)
    const r = resolveBranchBase(`  dec-1  `, FILE, [decision()], () => 'X')
    expect(r).toMatchObject({ ok: true, commit: HASH, parentId: 'dec-1', decisionId: 'dec-1' })
  })

  it('路径安全：空、NUL、任一 .. 段拒绝；含 .. 的文件名与非 .. 段放行', () => {
    expect(resolveBranchBase('dec-1', '', [decision()], () => 'X')).toEqual({
      ok: false,
      error: '非法的分支目标路径：',
    })
    expect(resolveBranchBase('dec-1', 'a\0b', [decision()], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('dec-1', 'a/../b', [decision()], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('dec-1', '../b', [decision()], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('dec-1', 'a/..b/c', [decision()], () => 'X').ok).toBe(true)
    expect(resolveBranchBase('dec-1', 'a/b..c', [decision()], () => 'X').ok).toBe(true)
  })

  it('决定 commitHash 前后空白被 trim；大写哈希被接受并原样返回', () => {
    const upper = 'ABCDEF1234567890ABCDEF1234567890ABCDEF12'
    const r = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ commitHash: `  ${upper}  ` })],
      () => 'X',
    )
    expect(r).toEqual({
      ok: true,
      commit: upper,
      parentId: 'dec-1',
      decisionId: 'dec-1',
      content: 'X',
    })
  })

  it('commit 字面形式的长度/字符边界：7 与 40 位可，6/41/非十六进制拒绝', () => {
    expect(resolveBranchBase('a'.repeat(7), FILE, [], () => 'X').ok).toBe(true)
    expect(resolveBranchBase('a'.repeat(40), FILE, [], () => 'X').ok).toBe(true)
    expect(resolveBranchBase('a'.repeat(6), FILE, [], () => 'X')).toEqual({
      ok: false,
      error: `找不到决定 ${'a'.repeat(6)}，且它不是 7–40 位十六进制 commit 哈希。`,
    })
    expect(resolveBranchBase('a'.repeat(41), FILE, [], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('ggggggg', FILE, [], () => 'X').ok).toBe(false)
    expect(resolveBranchBase('ABCDEF1', FILE, [], () => 'X').ok).toBe(true)
  })

  it('commit 前缀匹配只认 approved+merged+字符串 commitHash，取第一条命中；前缀大小写不敏感', () => {
    const decisions = [
      decision({ id: 'rejected', decision: 'rejected' }),
      decision({ id: 'no-hash', commitHash: undefined }),
      decision({ id: 'other', commitHash: '9999999' + HASH.slice(7) }),
      decision({ id: 'hit', commitHash: HASH }),
      decision({ id: 'second', commitHash: HASH }),
    ]
    const r = resolveBranchBase('ABCDEF1', FILE, decisions, () => 'X')
    expect(r).toMatchObject({ ok: true, commit: 'ABCDEF1', parentId: 'hit', decisionId: 'hit' })
    // 全部不匹配时 parentId = 原输入（保留大小写）
    const miss = resolveBranchBase('ABCDEF9', FILE, decisions, () => 'X')
    expect(miss).toMatchObject({ ok: true, commit: 'ABCDEF9', parentId: 'ABCDEF9' })
    expect('decisionId' in miss).toBe(false)
  })

  it('showFile 返回 undefined 也视作不可读；入参为 trim 后的 commit 与目标路径', () => {
    expect(resolveBranchBase('dec-1', FILE, [decision()], () => undefined as never)).toEqual({
      ok: false,
      error: `归档内容不可读：git 里找不到 ${HASH}:${FILE}。`,
    })
    const calls: Array<[string, string]> = []
    resolveBranchBase(' 1234567 ', FILE, [], (c, p) => {
      calls.push([c, p])
      return ''
    })
    expect(calls).toEqual([['1234567', FILE]])
  })

  it('decision 命中但 outcome 非 merged 或无 commitHash 的错误串带 decision/outcome 标注', () => {
    const noOutcome = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ outcome: undefined, commitHash: undefined })],
      () => 'X',
    )
    expect(noOutcome).toEqual({
      ok: false,
      error:
        '决定 dec-1 没有已合并的 commit（decision=approved, outcome=未标），无法作为分支基点。',
    })
    const failed = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ outcome: 'merge-failed' })],
      () => 'X',
    )
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toContain('decision=approved, outcome=merge-failed')
    const noHash = resolveBranchBase(
      'dec-1',
      FILE,
      [decision({ commitHash: undefined })],
      () => 'X',
    )
    expect(noHash.ok).toBe(false)
  })
})
