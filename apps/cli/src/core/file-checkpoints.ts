import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { atomicWriteFileSync } from '../shared/atomic-write'

/**
 * 文件级 checkpoint 的快照单元。
 *
 * 一次回合（`process()` 一轮）开始时由 `ContextManager.saveCheckpoint` 开一张
 * 空表；`Write` / `Edit` 每成功写一次就把「写之前的内容」记进来。`/rewind`
 * 恢复对话与这张表 —— 两条都回到回合开始。
 *
 * 边界（**必须如实告诉用户**）：
 * - 只覆盖 `Write` / `Edit` 两个写路径。`Bash` 里重定向、`sed -i`、构建产物
 *   都不在快照内 —— 那需要文件系统级快照，本模块不做，也不假装做。
 * - 单文件超过 {@link MAX_FILE_SNAPSHOT_BYTES} 或单张 checkpoint 超过
 *   {@link MAX_CHECKPOINT_SNAPSHOT_BYTES} 时不存正文，条目带 `note`，
 *   回退时**跳过并报告**，绝不静默删除。
 * - 写入之后文件又被（人或别的进程）改过时，回退跳过该文件 —— 覆盖别人
 *   更晚的改动比「回退不完整」更坏。
 */

/** 单个文件的快照上限（字符数近似字节，UTF-8 下只多不少）。 */
export const MAX_FILE_SNAPSHOT_BYTES = 1_000_000
/** 单张 checkpoint 的快照总量上限。 */
export const MAX_CHECKPOINT_SNAPSHOT_BYTES = 10_000_000

export interface FileSnapshot {
  path: string
  /** 本轮第一次写入前的内容；`null` 表示文件当时不存在（回退时删除）。 */
  before: string | null
  /** 本轮最后一次写入内容的 sha256。`null` = 未存正文。 */
  afterHash: string | null
  /** 为什么这条不可恢复（超过上限 / 读不到）。 */
  note?: string
}

export function hashContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 由一次写操作生成快照条目。超过单文件上限时只记原因。 */
export function snapshotFromWrite(
  path: string,
  before: string | null,
  after: string,
  note?: string,
): FileSnapshot {
  if (note) return { path, before: null, afterHash: null, note }
  if (before !== null && Buffer.byteLength(before, 'utf8') > MAX_FILE_SNAPSHOT_BYTES) {
    return {
      path,
      before: null,
      afterHash: null,
      note: `previous content exceeds the ${MAX_FILE_SNAPSHOT_BYTES / 1_000_000} MB snapshot limit`,
    }
  }
  return { path, before, afterHash: hashContent(after) }
}

/** 该条快照占用的字节数（只算正文；note 条目为 0）。 */
export function snapshotBytes(entries: FileSnapshot[]): number {
  let total = 0
  for (const entry of entries) {
    if (entry.before !== null) total += Buffer.byteLength(entry.before, 'utf8')
  }
  return total
}

/**
 * 合并一次写入。同一路径保留**最早**的 `before`（回退的目标是回合开始），
 * 并把 `afterHash` 更新成最新写入 —— 否则「写两次、只改一次」会让脏检查看错版本。
 */
export function mergeSnapshot(entries: FileSnapshot[], snapshot: FileSnapshot): void {
  const existing = entries.find((e) => e.path === snapshot.path)
  if (existing) {
    // 已有一条不可恢复的记录：后续写入不能把它「修好」。
    if (existing.note) return
    existing.afterHash = snapshot.afterHash
    return
  }

  if (
    snapshot.note === undefined &&
    snapshotBytes(entries) + snapshotBytes([snapshot]) > MAX_CHECKPOINT_SNAPSHOT_BYTES
  ) {
    entries.push({
      path: snapshot.path,
      before: null,
      afterHash: null,
      note: `checkpoint snapshot budget (${MAX_CHECKPOINT_SNAPSHOT_BYTES / 1_000_000} MB) exceeded`,
    })
    return
  }

  entries.push(snapshot)
}

export interface RestoreReport {
  restored: string[]
  skipped: Array<{ path: string; reason: string }>
}

/**
 * 按快照恢复磁盘。
 *
 * 顺序与判定：
 * 1. 带 `note` 的条目 → 跳过并报告；
 * 2. 读当前内容（读不到且不是 ENOENT → 跳过）；
 * 3. 当前内容与 `afterHash` 不符 → 说明本轮之后有人改过，跳过；
 * 4. `before === null` → 删除；否则写回 `before`。
 */
export function restoreSnapshots(entries: FileSnapshot[]): RestoreReport {
  const restored: string[] = []
  const skipped: Array<{ path: string; reason: string }> = []

  for (const entry of entries) {
    if (entry.note) {
      skipped.push({ path: entry.path, reason: entry.note })
      continue
    }

    let current: string | null = null
    try {
      current = readFileSync(entry.path, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') {
        skipped.push({
          path: entry.path,
          reason: `cannot read the current file: ${err instanceof Error ? err.message : String(err)}`,
        })
        continue
      }
    }

    if (entry.afterHash && current !== null && hashContent(current) !== entry.afterHash) {
      skipped.push({ path: entry.path, reason: 'changed since this turn' })
      continue
    }

    try {
      if (entry.before === null) {
        if (current !== null) unlinkSync(entry.path)
      } else if (current !== entry.before) {
        const mode = existsSync(entry.path) ? statSync(entry.path).mode & 0o777 : undefined
        atomicWriteFileSync(entry.path, entry.before, mode === undefined ? {} : { mode })
      }
      restored.push(entry.path)
    } catch (err) {
      skipped.push({
        path: entry.path,
        reason: `restore failed: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }

  return { restored, skipped }
}
