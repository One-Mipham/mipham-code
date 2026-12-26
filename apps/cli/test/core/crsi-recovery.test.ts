import { describe, it, expect, vi, beforeEach } from 'vitest'
import { homedir } from 'node:os'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => `${actual.tmpdir()}/mipham-test-crsi-recovery` }
})

import {
  appendRecoveryEvents,
  buildManualRecoveryEvent,
  buildRecoveryReport,
  findDuplicateRecoveryEvent,
  gitRevertRecordsToEvents,
  hashRefsMatch,
  parseGitRevertLog,
  readRecoveryEvents,
  recoveryPath,
  renderRecoveryReport,
  renderRecoveryStats,
  syncRecoveryFromGit,
  type RecoveryEvent,
} from '../../src/core/crsi-recovery'
import type { ProbationRecord } from '../../src/core/probation'

const probation = (over: Partial<ProbationRecord> = {}): ProbationRecord => ({
  id: 'prob-1',
  filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
  skillName: 'safe-coding',
  commitHash: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
  baselineScores: [100, 100],
  checks: [50, 50, 50],
  poolSize: 4,
  verdict: 'regressed',
  timestamp: '2026-12-26T10:00:00.000Z',
  settledAt: '2026-12-26T11:00:00.000Z',
  proposalId: 'prop-1',
  ...over,
})

beforeEach(() => {
  rmSync(join(homedir(), '.mipham'), { recursive: true, force: true })
})

describe('台账读写', () => {
  it('追加后读回，坏行跳过', () => {
    const path = recoveryPath()
    mkdirSync(join(homedir(), '.mipham', 'crsi'), { recursive: true })
    writeFileSync(
      path,
      'not-json\n{"at":"2026-01-01T00:00:00.000Z","kind":"wat","method":"other"}\n',
    )
    const events: RecoveryEvent[] = [
      {
        at: '2026-12-26T12:00:00.000Z',
        kind: 'rollback',
        method: 'git-revert',
        commitHash: 'abc1234',
        source: 'manual',
      },
    ]
    expect(appendRecoveryEvents(events)).toBe(true)
    expect(readRecoveryEvents()).toEqual(events)
  })

  it('空列表不检查路径，返回 true', () => {
    expect(appendRecoveryEvents([], '/does/not/matter')).toBe(true)
  })

  it('路径不是普通文件时追加返回 false', () => {
    const dir = join(homedir(), 'not-a-file')
    mkdirSync(dir, { recursive: true })
    const event: RecoveryEvent = {
      at: '2026-12-26T12:00:00.000Z',
      kind: 'rollback',
      method: 'other',
      commitHash: 'abc1234',
    }
    expect(appendRecoveryEvents([event], dir)).toBe(false)
  })

  it('缺少目标（commitHash/proposalId/restoredTo）的行被跳过', () => {
    const path = recoveryPath()
    mkdirSync(join(homedir(), '.mipham', 'crsi'), { recursive: true })
    writeFileSync(
      path,
      JSON.stringify({ at: '2026-12-26T12:00:00.000Z', kind: 'rollback', method: 'other' }) + '\n',
    )
    expect(readRecoveryEvents()).toEqual([])
  })
})

describe('提交哈希匹配', () => {
  it('精确 / ≥7 位前缀互认；太短不认', () => {
    expect(hashRefsMatch('aaaa1111', 'AAAA1111')).toBe(true)
    expect(hashRefsMatch('aaaa111', 'aaaa1111bbbb')).toBe(true)
    expect(hashRefsMatch('aaaa1111bbbb', 'aaaa1111')).toBe(true)
    expect(hashRefsMatch('aaa', 'aaa1111')).toBe(false)
    expect(hashRefsMatch('aaaa1111', 'bbbb1111')).toBe(false)
    expect(hashRefsMatch(undefined, 'aaaa1111')).toBe(false)
  })
})

describe('人工登记事件', () => {
  it('--commit 命中试用期（前缀匹配）⇒ 补齐 proposalId / skill / filePath', () => {
    const res = buildManualRecoveryEvent(
      { method: 'git-revert', commit: 'aaaa1111bbbb', at: '2026-12-26T12:00:00.000Z' },
      [probation()],
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.matched?.id).toBe('prob-1')
    expect(res.event).toMatchObject({
      at: '2026-12-26T12:00:00.000Z',
      kind: 'rollback',
      method: 'git-revert',
      commitHash: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
      proposalId: 'prop-1',
      skillName: 'safe-coding',
      filePath: 'apps/cli/skills/standard/safe-coding.SKILL.md',
      source: 'manual',
    })
  })

  it('--proposal 命中试用期；未命中 fail-closed', () => {
    const ok = buildManualRecoveryEvent({ method: 'manual-edit', proposal: 'prop-1' }, [
      probation(),
    ])
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.event.commitHash).toBe(probation().commitHash)
    const bad = buildManualRecoveryEvent({ method: 'manual-edit', proposal: 'nope' }, [probation()])
    expect(bad).toEqual({ ok: false, error: '未找到试用期记录（proposalId）：nope' })
  })

  it('--commit 未命中试用期仍可记录通用事件', () => {
    const res = buildManualRecoveryEvent(
      {
        method: 'other',
        commit: 'ffff9999',
        revertCommitHash: 'ABCDEF1234',
        reason: '手动回退',
        at: '2026-12-26T12:00:00.000Z',
      },
      [],
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.event).toEqual({
      at: '2026-12-26T12:00:00.000Z',
      kind: 'rollback',
      method: 'other',
      commitHash: 'ffff9999',
      revertCommitHash: 'abcdef1234',
      reason: '手动回退',
      source: 'manual',
    })
  })

  it('rule-restore / archived-branch 默认 kind=recovery，显式 --kind 可覆盖', () => {
    const a = buildManualRecoveryEvent({ method: 'rule-restore', commit: 'abc1234' }, [])
    expect(a.ok && a.event.kind).toBe('recovery')
    const b = buildManualRecoveryEvent({ method: 'archived-branch', commit: 'abc1234' }, [])
    expect(b.ok && b.event.kind).toBe('recovery')
    const c = buildManualRecoveryEvent(
      { method: 'archived-branch', commit: 'abc1234', kind: 'rollback' },
      [],
    )
    expect(c.ok && c.event.kind).toBe('rollback')
  })

  it('仅 --restored-to 可记录恢复事件（无需 commit/proposal，如 rule-restore）', () => {
    const res = buildManualRecoveryEvent(
      { method: 'rule-restore', restoredTo: 'managed-rule-id', at: '2026-12-26T12:00:00.000Z' },
      [],
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.event).toMatchObject({
      kind: 'recovery',
      method: 'rule-restore',
      restoredTo: 'managed-rule-id',
      source: 'manual',
    })
    expect(res.event.commitHash).toBeUndefined()
  })

  it('缺少 commit/proposal 或未知方法 / kind ⇒ 报错', () => {
    expect(buildManualRecoveryEvent({ method: 'git-revert' }, []).ok).toBe(false)
    expect(buildManualRecoveryEvent({ method: 'bogus' as never, commit: 'abc1234' }, []).ok).toBe(
      false,
    )
    expect(
      buildManualRecoveryEvent({ method: 'other', commit: 'abc1234', kind: 'bogus' as never }, [])
        .ok,
    ).toBe(false)
  })

  it('去重：同 revertCommitHash 重复；两个不同 git revert 不算重复；一侧缺 revert hash 退回 commit+method', () => {
    const base: RecoveryEvent = {
      at: '2026-12-26T12:00:00.000Z',
      kind: 'rollback',
      method: 'git-revert',
      commitHash: 'aaaa1111',
      revertCommitHash: 'bbbb1111',
    }
    expect(findDuplicateRecoveryEvent([base], { ...base, at: '2026-12-27T00:00:00.000Z' })).toBe(
      base,
    )
    expect(
      findDuplicateRecoveryEvent([base], { ...base, revertCommitHash: 'cccc1111' }),
    ).toBeUndefined()
    const manual: RecoveryEvent = {
      at: '2026-12-26T12:00:00.000Z',
      kind: 'rollback',
      method: 'git-revert',
      commitHash: 'aaaa1111',
    }
    expect(findDuplicateRecoveryEvent([manual], base)).toBe(manual)
  })
})

describe('git 历史扫描（只读）', () => {
  const logOf = (...commits: { hash: string; at: string; body: string }[]) =>
    commits.map((c) => `\x1e${c.hash}\x1f${c.at}\x1f${c.body}`).join('\n')

  it('解析标准 revert 提交与 revert-of-revert；忽略普通提交', () => {
    const log = logOf(
      {
        hash: 'b1111111',
        at: '2026-12-26T12:00:00Z',
        body: 'Revert "fix"\n\nThis reverts commit aaaa1111.',
      },
      { hash: 'e1111111', at: '2026-12-26T13:00:00Z', body: 'feat: unrelated' },
      {
        hash: 'c2222222',
        at: '2026-12-26T14:00:00Z',
        body: 'Revert "Revert \\"fix\\""\n\nThis reverts commit b1111111.',
      },
      { hash: 'b1111111', at: '2026-12-26T12:00:00Z', body: 'duplicate hash ignored' },
    )
    expect(parseGitRevertLog(log)).toEqual([
      { revertCommitHash: 'b1111111', revertedCommitHash: 'aaaa1111', at: '2026-12-26T12:00:00Z' },
      { revertCommitHash: 'c2222222', revertedCommitHash: 'b1111111', at: '2026-12-26T14:00:00Z' },
    ])
  })

  it('revert 命中试用期 ⇒ 补齐字段；revert-of-revert ⇒ recovery + restoredTo 原提交', () => {
    const reverts = parseGitRevertLog(
      logOf(
        {
          hash: 'b1111111',
          at: '2026-12-26T12:00:00Z',
          body: 'Revert "x"\n\nThis reverts commit aaaa1111bbbb.',
        },
        {
          hash: 'c2222222',
          at: '2026-12-26T14:00:00Z',
          body: 'Revert "Revert \\"x\\""\n\nThis reverts commit b1111111.',
        },
        {
          hash: 'd3333333',
          at: '2026-12-26T15:00:00Z',
          body: 'Revert "other"\n\nThis reverts commit ffff9999.',
        },
      ),
    )
    const events = gitRevertRecordsToEvents(reverts, [probation()])
    expect(events).toHaveLength(3)
    expect(events[0]).toMatchObject({
      kind: 'rollback',
      method: 'git-revert',
      commitHash: probation().commitHash,
      proposalId: 'prop-1',
      skillName: 'safe-coding',
      revertCommitHash: 'b1111111',
      source: 'git-log',
    })
    expect(events[1]).toMatchObject({
      kind: 'recovery',
      method: 'git-revert',
      commitHash: probation().commitHash,
      restoredTo: probation().commitHash,
      revertCommitHash: 'c2222222',
      source: 'git-log',
    })
    expect(events[2]).toMatchObject({
      kind: 'rollback',
      commitHash: 'ffff9999',
      revertCommitHash: 'd3333333',
    })
    expect(events[2]!.proposalId).toBeUndefined()
  })

  it('sync：首次追加、二次跳过重复；git log 失败返回 error', () => {
    const logText = logOf({
      hash: 'b1111111',
      at: '2026-12-26T12:00:00Z',
      body: 'Revert "x"\n\nThis reverts commit aaaa1111.',
    })
    const first = syncRecoveryFromGit({ logText, probations: [probation()] })
    expect(first).toEqual({ scanned: 1, appended: 1, skipped: 0, written: true })
    const second = syncRecoveryFromGit({ logText, probations: [probation()] })
    expect(second).toEqual({ scanned: 1, appended: 0, skipped: 1, written: true })
    expect(readRecoveryEvents()).toHaveLength(1)

    const failed = syncRecoveryFromGit({ repoRoot: '/definitely/not/a/repo' })
    expect(failed.error).toContain('git log 读取失败')
    expect(failed.appended).toBe(0)
  })
})

describe('报告：regressed 建议 × 实际事件', () => {
  const ev = (over: Partial<RecoveryEvent>): RecoveryEvent => ({
    at: '2026-12-26T12:30:00.000Z',
    kind: 'rollback',
    method: 'git-revert',
    commitHash: probation().commitHash,
    ...over,
  })

  it('已回滚 / 仅恢复 / 未记录 三态 + recovery time', () => {
    const report = buildRecoveryReport({
      probations: [
        probation(),
        probation({
          id: 'prob-2',
          commitHash: 'bbbb1111bbbb2222cccc3333dddd4444eeee5555',
          proposalId: 'prop-2',
          timestamp: '2026-12-26T09:00:00.000Z',
          settledAt: '2026-12-26T09:30:00.000Z',
        }),
        probation({
          id: 'prob-3',
          commitHash: 'cccc1111cccc2222cccc3333dddd4444eeee5555',
          proposalId: 'prop-3',
          timestamp: '2026-12-26T08:00:00.000Z',
          settledAt: undefined,
        }),
        probation({ id: 'prob-4', verdict: 'improved' }),
        probation({ id: 'prob-5', invalidated: 'model-changed', verdict: undefined }),
        probation({ id: 'prob-6', noInstrument: true, verdict: undefined }),
      ],
      events: [
        ev({}),
        ev({
          at: '2026-12-26T10:00:00.000Z',
          kind: 'recovery',
          method: 'archived-branch',
          commitHash: 'bbbb1111bbbb2222cccc3333dddd4444eeee5555',
          restoredTo: 'old-branch',
        }),
        ev({
          at: '2026-12-26T07:00:00.000Z',
          method: 'manual-edit',
          commitHash: 'ffff9999',
        }),
      ],
    })
    expect(report.suggestions).toHaveLength(3)
    const [s3, s2, s1] = report.suggestions
    expect(s1!.status).toBe('rolled-back')
    expect(s1!.suggestedCommand).toBe(`git revert ${probation().commitHash}`)
    expect(s1!.timeToRollbackSinceMergeMs).toBe(150 * 60_000)
    expect(s1!.timeToRollbackSinceDetectionMs).toBe(90 * 60_000)
    expect(s2!.status).toBe('recovered')
    expect(s2!.timeToRollbackSinceMergeMs).toBeUndefined()
    expect(s3!.status).toBe('unrecorded')
    expect(s3!.detectedAt).toBeUndefined()

    expect(report.summary).toMatchObject({
      suggestions: 3,
      rolledBack: 1,
      recoveredOnly: 1,
      unrecorded: 1,
      events: 3,
      rollbackEvents: 2,
      recoveryEvents: 1,
      unlinkedEvents: 1,
    })
    expect(report.summary.byMethod).toMatchObject({
      'git-revert': 1,
      'archived-branch': 1,
      'manual-edit': 1,
    })
    expect(report.summary.timeToRollbackSinceMerge).toEqual({
      count: 1,
      meanMs: 150 * 60_000,
      medianMs: 150 * 60_000,
    })
    expect(report.summary.timeToRollbackSinceDetection).toEqual({
      count: 1,
      meanMs: 90 * 60_000,
      medianMs: 90 * 60_000,
    })
  })

  it('旧记录缺 settledAt ⇒ 检出→回滚 未测得（不补 0），合并→回滚仍可算', () => {
    const report = buildRecoveryReport({
      probations: [probation({ settledAt: undefined })],
      events: [ev({})],
    })
    expect(report.summary.timeToRollbackSinceMerge?.count).toBe(1)
    expect(report.summary.timeToRollbackSinceDetection).toBeUndefined()
    const rendered = renderRecoveryStats(report)
    expect(rendered).toContain('检出→首次回滚: 未测得')
    expect(rendered).toContain('检出时刻 未测得')
  })

  it('事件早于合并时间 ⇒ 该时长未测得（不产出负数）', () => {
    const report = buildRecoveryReport({
      probations: [probation()],
      events: [ev({ at: '2026-12-26T09:00:00.000Z' })],
    })
    expect(report.suggestions[0]!.timeToRollbackSinceMergeMs).toBeUndefined()
    expect(report.summary.timeToRollbackSinceMerge).toBeUndefined()
  })

  it('按 proposalId 也能 join（commitHash 不同）', () => {
    const report = buildRecoveryReport({
      probations: [probation()],
      events: [ev({ commitHash: 'other999', proposalId: 'prop-1' })],
    })
    expect(report.suggestions[0]!.status).toBe('rolled-back')
  })
})

describe('渲染', () => {
  it('空报告明说未测得 ≠ 无回滚', () => {
    const report = buildRecoveryReport({ probations: [], events: [] })
    const stats = renderRecoveryStats(report)
    expect(stats).toContain('### 回滚 / 恢复事件记账（只读 · 实际动作）')
    expect(stats).toContain('未测得 ≠ 无回滚')
    const full = renderRecoveryReport(report)
    expect(full).toContain('## ↩️ 回滚 / 恢复事件记账（只读 · 实际动作）')
    expect(full).toContain('试用期 regressed 建议（0）')
    expect(full).toContain('已记录事件（0）')
  })

  it('列出建议与事件，超限显式标省略计数', () => {
    const report = buildRecoveryReport({
      probations: [probation()],
      events: [
        {
          at: '2026-12-26T12:30:00.000Z',
          kind: 'rollback',
          method: 'git-revert',
          commitHash: probation().commitHash,
          revertCommitHash: 'b1111111',
          reason: '回归',
          source: 'git-log',
        },
      ],
    })
    const out = renderRecoveryReport(report, 1)
    expect(out).toContain('[rolled-back] safe-coding @ aaaa1111bbbb')
    expect(out).toContain(`建议 \`git revert ${probation().commitHash}\``)
    expect(out).toContain('合并→回滚 2.5h')
    expect(out).toContain('检出→回滚 1.5h')
    expect(out).toContain('revert b1111111')
    expect(out).toContain('reason: 回归')
    const stats = renderRecoveryStats(report, 1)
    expect(stats).toContain('regressed 建议回退: 1 条 · 已记录回滚 1')
    expect(stats).toContain('git-revert 1')
  })
})
