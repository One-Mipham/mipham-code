/**
 * Session deletion cascade — DSH v0.4.1-alpha.2 对标（"Added session deletion
 * with cleanup of related subagents, side conversations, and scheduled tasks"）。
 *
 * Mipham Code 中与会话关联的持久物：
 *   - 侧边对话（`/side` 分支）：存在会话索引 / `session/start` 的 `branchedFrom` 上，
 *     含传递分支（side-of-side）；
 *   - 定时任务：`~/.mipham/cron/*.json` 的 `sessionId` 记录了创建它的会话；
 *   - 子代理：进程内运行，不单独落盘为会话（没有独立文件可清）。
 *
 * 删除一个已保存会话时，把归属它的侧边对话与定时任务一并清掉（否则定时任务会在
 * 会话不存在后继续触发）。只在目标会话确实被删除时级联；目标不存在 ⇒ 什么都不动。
 * 返回值列出实际清理的条目，调用方如实告知用户 —— 不静默扩大删除范围。
 */
import { SessionStore } from './session-store'
import { readAllJobs, deleteJobFile } from '../tools/scheduling/cron'

export interface SessionDeleteCascadeResult {
  deleted: boolean
  /** 被一并删除的侧边对话（含传递分支），按 BFS 顺序。 */
  sideConversations: string[]
  /** 被一并删除的定时任务 id（归属被删会话及其侧边对话）。 */
  cronJobs: string[]
}

export function deleteSessionCascade(name: string): SessionDeleteCascadeResult {
  // list() 会把索引里的 branchedFrom 合并进 metadata（index 是 branch 关系的真源）。
  const sessions = SessionStore.list()
  const childrenByParent = new Map<string, string[]>()
  for (const s of sessions) {
    if (!s.branchedFrom) continue
    const list = childrenByParent.get(s.branchedFrom) ?? []
    list.push(s.name)
    childrenByParent.set(s.branchedFrom, list)
  }

  // 先收集后代（BFS + visited 防环）。
  const descendants: string[] = []
  const seen = new Set<string>([name])
  const queue = [name]
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const child of childrenByParent.get(current) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      descendants.push(child)
      queue.push(child)
    }
  }

  if (!SessionStore.delete(name)) {
    return { deleted: false, sideConversations: [], cronJobs: [] }
  }

  const deletedIds = new Set<string>([name])
  const sideConversations: string[] = []
  for (const side of descendants) {
    if (SessionStore.delete(side)) {
      sideConversations.push(side)
      deletedIds.add(side)
    }
  }

  const cronJobs: string[] = []
  for (const job of readAllJobs()) {
    if (!job.sessionId || !deletedIds.has(job.sessionId)) continue
    if (deleteJobFile(job.id)) cronJobs.push(job.id)
  }

  return { deleted: true, sideConversations, cronJobs }
}
