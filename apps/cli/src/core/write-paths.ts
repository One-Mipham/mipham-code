/**
 * 哪些工具调用写了哪些文件 —— 收尾评审闸门的共享词汇。
 *
 * 单独成文件是为了避免 import 环:`sub-agent.ts` 需要它,而 `review-gate.ts`
 * 需要 `SubAgent`。两条写入路径(主引擎与子代理)共用同一个提取器。
 */

import { extractBashFileAccess } from './permission-rules'

/** 成功写入的文件路径;只读工具返回空数组。 */
export function writtenPathsFor(toolName: string, params: Record<string, unknown>): string[] {
  if (toolName === 'Bash') {
    const command = params.command
    return typeof command === 'string' ? extractBashFileAccess(command).write : []
  }
  if (toolName === 'ApplyPatch') {
    const operations = params.operations
    if (!Array.isArray(operations)) return []
    const paths: string[] = []
    for (const raw of operations) {
      if (!raw || typeof raw !== 'object') continue
      const op = raw as { path?: unknown; to?: unknown; type?: unknown }
      if (typeof op.path === 'string' && op.path.length > 0) paths.push(op.path)
      if (op.type === 'move' && typeof op.to === 'string' && op.to.length > 0) paths.push(op.to)
    }
    return paths
  }
  if (toolName !== 'Write' && toolName !== 'Edit') return []
  const p = params.file_path
  return typeof p === 'string' && p.length > 0 ? [p] : []
}
