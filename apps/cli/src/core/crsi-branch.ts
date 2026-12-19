/**
 * CRSI 归档分支（DGM 非贪心分支）：`/crsi modify --from <decisionId|commit>` 的解析侧。
 *
 * 允许从**历史已合并版本**（或任意 commit）而不是当前最新版本分叉：
 *   - `decisionId` → 只接受已批准且 outcome='merged' 且带 commitHash 的决定；
 *   - `commit` → 7–40 位十六进制 commit 前缀/全哈希（若台账里有对应已合并决定，
 *     parentId 仍记那条决定 id；否则 parentId 记该 commit 引用）。
 *   - 归档内容用注入的 `showFile(commit, filePath)` 读（生产是 `git show <commit>:<path>`），
 *     没有归档内容则失败（fail-closed）。
 */
import type { CrsiDecision } from './improvement-track'

export interface BranchBase {
  commit: string
  parentId: string
  decisionId?: string
  content: string
}

export type BranchBaseResult = ({ ok: true } & BranchBase) | { ok: false; error: string }

const COMMIT_RE = /^[0-9a-fA-F]{7,40}$/

function isSafeRelativePath(filePath: string): boolean {
  if (!filePath || filePath.startsWith('/') || filePath.includes('\0')) return false
  return !filePath.split('/').some((seg) => seg === '..')
}

export function resolveBranchBase(
  ref: string,
  filePath: string,
  decisions: CrsiDecision[],
  showFile: (commit: string, filePath: string) => string | null,
): BranchBaseResult {
  const trimmed = (ref ?? '').trim()
  if (!trimmed) return { ok: false, error: '--from 需要 decisionId 或 commit。' }
  if (!isSafeRelativePath(filePath)) {
    return { ok: false, error: `非法的分支目标路径：${filePath}` }
  }

  const decision = decisions.find((d) => d.id === trimmed)
  let commit: string
  let parentId: string
  let decisionId: string | undefined

  if (decision) {
    if (decision.decision !== 'approved' || decision.outcome !== 'merged' || !decision.commitHash) {
      return {
        ok: false,
        error: `决定 ${trimmed} 没有已合并的 commit（decision=${decision.decision}, outcome=${decision.outcome ?? '未标'}），无法作为分支基点。`,
      }
    }
    commit = decision.commitHash.trim()
    if (!COMMIT_RE.test(commit)) {
      return { ok: false, error: `决定 ${trimmed} 的 commitHash 无效：${commit}` }
    }
    parentId = decision.id
    decisionId = decision.id
  } else if (COMMIT_RE.test(trimmed)) {
    commit = trimmed
    const matched = decisions.find(
      (d) =>
        d.decision === 'approved' &&
        d.outcome === 'merged' &&
        typeof d.commitHash === 'string' &&
        d.commitHash.trim().startsWith(trimmed.toLowerCase()),
    )
    parentId = matched?.id ?? trimmed
    if (matched) decisionId = matched.id
  } else {
    return {
      ok: false,
      error: `找不到决定 ${trimmed}，且它不是 7–40 位十六进制 commit 哈希。`,
    }
  }

  const content = showFile(commit, filePath)
  if (content === null || content === undefined) {
    return { ok: false, error: `归档内容不可读：git 里找不到 ${commit}:${filePath}。` }
  }
  return {
    ok: true,
    commit,
    parentId,
    ...(decisionId ? { decisionId } : {}),
    content,
  }
}
