/**
 * P0-4：可执行的 `/crsi rollback <proposalId|commit>` —— 真跑 `git revert` 并写
 * recovery 事件台账。
 *
 * 与 `crsi-recovery.ts` 的分工：那边只记录（`--record` / `--sync`），不执行 git 写；
 * 本模块是**显式人工命令**的写侧：校验工作区干净、目标是 HEAD 祖先、未记录过回滚，
 * 然后执行 `git revert --no-edit <sha>`，失败自动 `git revert --abort`，成功后把
 * `revertCommitHash` / `commitHash` / `proposalId` 写入 `recovery.jsonl`。
 */
import { execFileSync } from 'node:child_process'
import { readProbations } from './probation'
import { readDecisions } from './improvement-track'
import {
  appendRecoveryEvents,
  buildManualRecoveryEvent,
  findDuplicateRecoveryEvent,
  hashRefsMatch,
  readRecoveryEvents,
  type RecoveryEvent,
} from './crsi-recovery'

export interface RollbackTarget {
  commitHash: string
  proposalId?: string
  source: 'probation' | 'decision' | 'ref'
}

export interface RollbackInput {
  /** proposalId / decisionId / commit（≥7 位前缀） */
  ref: string
  repoRoot: string
  reason?: string
  at?: string
}

export type RollbackResult =
  | {
      ok: true
      commitHash: string
      revertCommitHash: string
      event: RecoveryEvent
      ledgerWritten: boolean
    }
  | { ok: false; error: string }

function git(root: string, args: string[]): string {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf-8',
    timeout: 20_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function gitErrorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const e = err as { stderr?: unknown; message?: unknown }
    const stderr = typeof e.stderr === 'string' ? e.stderr.trim() : ''
    if (stderr) return stderr.slice(0, 500)
    if (typeof e.message === 'string') return e.message.slice(0, 500)
  }
  return String(err).slice(0, 500)
}

/** 解析回滚目标：优先试用期（proposalId/commit 前缀），其次决定台账，最后裸 commit。 */
export function resolveRollbackTarget(
  ref: string,
  probations = readProbations(),
  decisions = readDecisions(),
): RollbackTarget | null {
  const clean = ref.trim()
  if (!clean) return null
  const prob = [...probations]
    .reverse()
    .find((p) => p.proposalId === clean || (p.commitHash && hashRefsMatch(p.commitHash, clean)))
  if (prob?.commitHash) {
    return {
      commitHash: prob.commitHash,
      ...(prob.proposalId ? { proposalId: prob.proposalId } : {}),
      source: 'probation',
    }
  }
  const decision = [...decisions]
    .reverse()
    .find(
      (d) =>
        d.decision === 'approved' &&
        d.outcome !== 'merge-failed' &&
        d.commitHash !== undefined &&
        (d.id === clean || hashRefsMatch(d.commitHash, clean)),
    )
  if (decision?.commitHash) {
    return {
      commitHash: decision.commitHash,
      ...(decision.id ? { proposalId: decision.id } : {}),
      source: 'decision',
    }
  }
  if (/^[0-9a-f]{7,40}$/i.test(clean)) {
    return { commitHash: clean, source: 'ref' }
  }
  return null
}

/**
 * 执行回滚。所有失败都在动 git 之前返回；`git revert` 自身失败会 abort 并回传原因。
 * 不 force、不 reset、不 push。
 */
export function rollbackMergedCommit(input: RollbackInput): RollbackResult {
  const root = input.repoRoot
  const target = resolveRollbackTarget(input.ref)
  if (!target) {
    return {
      ok: false,
      error: `未找到回滚目标：${input.ref}（需要已记录的 proposalId / 已合并 commit / ≥7 位 commit sha）`,
    }
  }

  // 1) git 仓库与干净工作区
  try {
    git(root, ['rev-parse', '--is-inside-work-tree'])
  } catch (err) {
    return { ok: false, error: `不是 git 仓库：${gitErrorMessage(err)}` }
  }
  let status = ''
  try {
    status = git(root, ['status', '--porcelain'])
  } catch (err) {
    return { ok: false, error: `无法读取工作区状态：${gitErrorMessage(err)}` }
  }
  if (status) {
    return {
      ok: false,
      error: `工作区不干净，拒绝执行 git revert（请先提交或 stash）：${status.split('\n').slice(0, 3).join('; ')}`,
    }
  }

  // 2) 提交存在且是 HEAD 的祖先
  let full = ''
  try {
    full = git(root, ['rev-parse', '--verify', `${target.commitHash}^{commit}`])
  } catch (err) {
    return { ok: false, error: `提交不可解析：${target.commitHash}（${gitErrorMessage(err)}）` }
  }
  try {
    git(root, ['merge-base', '--is-ancestor', full, 'HEAD'])
  } catch {
    return {
      ok: false,
      error: `提交 ${full.slice(0, 12)} 不是当前 HEAD 的祖先，拒绝回滚（可能未合并或不在当前分支）`,
    }
  }

  // 3) 已记录过同一回滚 / 已存在 revert 提交 ⇒ 不重复执行
  const events = readRecoveryEvents()
  const prior = findDuplicateRecoveryEvent(events, {
    at: input.at ?? new Date().toISOString(),
    kind: 'rollback',
    method: 'git-revert',
    commitHash: full,
    ...(target.proposalId ? { proposalId: target.proposalId } : {}),
  })
  if (prior) {
    return {
      ok: false,
      error: `已记录过回滚事件（${prior.kind} · ${prior.method} · ${prior.commitHash ?? '?'}），拒绝重复执行`,
    }
  }

  // 4) 显式执行；失败 abort，避免把冲突态留给用户
  try {
    git(root, ['revert', '--no-edit', full])
  } catch (err) {
    try {
      git(root, ['revert', '--abort'])
    } catch {
      // best effort
    }
    return {
      ok: false,
      error: `git revert 失败（已尝试 abort）：${gitErrorMessage(err)}`,
    }
  }

  let revertCommitHash = ''
  try {
    revertCommitHash = git(root, ['rev-parse', 'HEAD'])
  } catch {
    revertCommitHash = ''
  }

  const built = buildManualRecoveryEvent(
    {
      method: 'git-revert',
      kind: 'rollback',
      commit: full,
      ...(revertCommitHash ? { revertCommitHash } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.at ? { at: input.at } : {}),
    },
    readProbations(),
  )
  if (!built.ok) return { ok: false, error: built.error }

  const event: RecoveryEvent = {
    ...built.event,
    ...(built.event.proposalId || !target.proposalId ? {} : { proposalId: target.proposalId }),
  }
  const ledgerWritten = appendRecoveryEvents([event])
  return {
    ok: true,
    commitHash: full,
    revertCommitHash,
    event,
    ledgerWritten,
  }
}
