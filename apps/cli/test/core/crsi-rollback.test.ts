import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRollbackTarget, rollbackMergedCommit } from '../../src/core/crsi-rollback'
import { readRecoveryEvents } from '../../src/core/crsi-recovery'
import type { ProbationRecord } from '../../src/core/probation'
import type { CrsiDecision } from '../../src/core/improvement-track'

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf-8' }).trim()
}

function makeRepo(): { root: string; first: string; second: string } {
  const root = mkdtempSync(join(tmpdir(), 'crsi-rollback-'))
  tempDirs.push(root)
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  // root 路径含随机后缀：把它写进提交信息，同秒内多次造仓也不会撞出相同 commit sha
  // （recovery 台账按 commitHash 去重，撞 sha 会让第二个用例被误判为「已回滚过」）。
  writeFileSync(join(root, 'a.txt'), 'one\n')
  git(root, ['add', 'a.txt'])
  git(root, ['commit', '-q', '-m', `base ${root}`])
  const first = git(root, ['rev-parse', 'HEAD'])
  writeFileSync(join(root, 'a.txt'), 'two\n')
  git(root, ['commit', '-q', '-am', `change ${root}`])
  const second = git(root, ['rev-parse', 'HEAD'])
  return { root, first, second }
}

const probation = (over: Partial<ProbationRecord> = {}): ProbationRecord => ({
  id: 'p1',
  filePath: 'apps/cli/skills/standard/tdd.SKILL.md',
  skillName: 'tdd',
  commitHash: 'abcdef1234567890abcdef1234567890abcdef12',
  proposalId: 'proposal-1',
  baselineScores: [50],
  checks: [],
  poolSize: 2,
  timestamp: '2026-01-01T00:00:00Z',
  ...over,
})

const decision = (over: Partial<CrsiDecision> = {}): CrsiDecision => ({
  id: 'd1',
  source: 'human',
  decision: 'approved',
  outcome: 'merged',
  commitHash: '1234567890abcdef1234567890abcdef12345678',
  timestamp: '2026-01-01T00:00:00Z',
  ...over,
})

describe('resolveRollbackTarget', () => {
  it('resolves probation proposalId and commit prefix first', () => {
    expect(resolveRollbackTarget('proposal-1', [probation()], [])).toEqual({
      commitHash: probation().commitHash,
      proposalId: 'proposal-1',
      source: 'probation',
    })
    expect(resolveRollbackTarget('abcdef1', [probation()], [])).toMatchObject({
      source: 'probation',
      proposalId: 'proposal-1',
    })
  })

  it('resolves merged approved decisions, ignores merge-failed / rejected', () => {
    expect(resolveRollbackTarget('d1', [], [decision()])).toEqual({
      commitHash: decision().commitHash,
      proposalId: 'd1',
      source: 'decision',
    })
    expect(
      resolveRollbackTarget('d2', [], [decision({ id: 'd2', outcome: 'merge-failed' })]),
    ).toBeNull()
    expect(
      resolveRollbackTarget('d3', [], [decision({ id: 'd3', decision: 'rejected' })]),
    ).toBeNull()
  })

  it('accepts bare >=7-char commit and rejects short/empty refs', () => {
    expect(resolveRollbackTarget('abcdef1', [], [])).toEqual({
      commitHash: 'abcdef1',
      source: 'ref',
    })
    expect(resolveRollbackTarget('abc', [], [])).toBeNull()
    expect(resolveRollbackTarget('  ', [], [])).toBeNull()
  })
})

describe('rollbackMergedCommit', () => {
  it('runs git revert, restores content and records a rollback event', () => {
    const { root, first, second } = makeRepo()
    const res = rollbackMergedCommit({ ref: second, repoRoot: root, reason: 'test' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.commitHash).toBe(second)
    expect(res.revertCommitHash).toMatch(/^[0-9a-f]{40}$/)
    expect(res.revertCommitHash).not.toBe(second)
    expect(readFileSync(join(root, 'a.txt'), 'utf-8')).toBe('one\n')
    expect(res.event).toMatchObject({
      kind: 'rollback',
      method: 'git-revert',
      commitHash: second,
      revertCommitHash: res.revertCommitHash.toLowerCase(),
    })
    expect(
      readRecoveryEvents().some((e) => e.revertCommitHash === res.event.revertCommitHash),
    ).toBe(true)
    expect(first).not.toBe(second)
  })

  it('refuses dirty worktree and duplicate rollback, and aborts non-ancestor', () => {
    const { root, second } = makeRepo()
    writeFileSync(join(root, 'dirty.txt'), 'x')
    expect(rollbackMergedCommit({ ref: second, repoRoot: root })).toMatchObject({
      ok: false,
      error: expect.stringContaining('工作区不干净'),
    })
    rmSync(join(root, 'dirty.txt'))

    const ok = rollbackMergedCommit({ ref: second, repoRoot: root })
    expect(ok.ok).toBe(true)
    const dup = rollbackMergedCommit({ ref: second, repoRoot: root })
    expect(dup).toMatchObject({ ok: false, error: expect.stringContaining('已记录过回滚') })

    const bad = rollbackMergedCommit({
      ref: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      repoRoot: root,
    })
    expect(bad.ok).toBe(false)
    expect(existsSync(join(root, '.git'))).toBe(true)
  })

  it('rejects non-git directory and unknown proposal ref', () => {
    const dir = mkdtempSync(join(tmpdir(), 'crsi-nongit-'))
    tempDirs.push(dir)
    expect(rollbackMergedCommit({ ref: 'abcdef1', repoRoot: dir })).toMatchObject({
      ok: false,
    })
    const { root } = makeRepo()
    expect(rollbackMergedCommit({ ref: 'no-such-ref', repoRoot: root })).toMatchObject({
      ok: false,
      error: expect.stringContaining('未找到回滚目标'),
    })
  })
})
