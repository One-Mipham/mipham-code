import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_CHECKPOINT_SNAPSHOT_BYTES,
  MAX_FILE_SNAPSHOT_BYTES,
  hashContent,
  mergeSnapshot,
  restoreSnapshots,
  snapshotBytes,
  snapshotFromWrite,
  type FileSnapshot,
} from '../../src/core/file-checkpoints'

function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'mipham-snap-'))
}

describe('snapshotFromWrite', () => {
  it('记录写入前后的内容与 after 的摘要', () => {
    const snap = snapshotFromWrite('/w/a.ts', 'old', 'new')
    expect(snap.before).toBe('old')
    expect(snap.afterHash).toBe(hashContent('new'))
    expect(snap.note).toBeUndefined()
  })

  it('新文件 before 为 null —— 回退时删除', () => {
    expect(snapshotFromWrite('/w/new.ts', null, 'x').before).toBeNull()
  })

  it('超过单文件上限时不存正文，并留下原因', () => {
    const big = 'x'.repeat(MAX_FILE_SNAPSHOT_BYTES + 1)
    const snap = snapshotFromWrite('/w/big.ts', big, 'new')
    expect(snap.before).toBeNull()
    expect(snap.afterHash).toBeNull()
    expect(snap.note).toContain('snapshot limit')
  })
})

describe('mergeSnapshot', () => {
  it('同一文件多次写入保留最早的 before、最新的 afterHash', () => {
    const entries: FileSnapshot[] = []
    mergeSnapshot(entries, snapshotFromWrite('/w/a.ts', 'turn-start', 'first'))
    mergeSnapshot(entries, snapshotFromWrite('/w/a.ts', 'first', 'second'))

    expect(entries).toHaveLength(1)
    expect(entries[0]!.before).toBe('turn-start')
    expect(entries[0]!.afterHash).toBe(hashContent('second'))
  })

  it('预算超限时记录为不可恢复，而不是静默丢弃', () => {
    const entries: FileSnapshot[] = []
    const chunk = 'x'.repeat(MAX_FILE_SNAPSHOT_BYTES)
    const n = Math.ceil(MAX_CHECKPOINT_SNAPSHOT_BYTES / MAX_FILE_SNAPSHOT_BYTES) + 1
    for (let i = 0; i < n; i++) {
      mergeSnapshot(entries, snapshotFromWrite(`/w/${i}.ts`, chunk, 'after'))
    }
    expect(snapshotBytes(entries)).toBeLessThanOrEqual(MAX_CHECKPOINT_SNAPSHOT_BYTES)
    expect(entries.at(-1)!.note).toContain('budget')
  })
})

describe('restoreSnapshots', () => {
  it('把已存在的文件写回 before 内容', () => {
    const dir = workspace()
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'after')
    const snaps = [snapshotFromWrite(file, 'before', 'after')]

    const result = restoreSnapshots(snaps)

    expect(result.restored).toEqual([file])
    expect(result.skipped).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('before')
  })

  it('本轮新建的文件在回退时删除', () => {
    const dir = workspace()
    const file = join(dir, 'new.ts')
    writeFileSync(file, 'created')
    const snaps = [snapshotFromWrite(file, null, 'created')]

    const result = restoreSnapshots(snaps)

    expect(result.restored).toEqual([file])
    expect(existsSync(file)).toBe(false)
  })

  it('写入后又被改过的文件跳过，并说明原因', () => {
    const dir = workspace()
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'hand-edited')
    const snaps = [snapshotFromWrite(file, 'before', 'agent-wrote')]

    const result = restoreSnapshots(snaps)

    expect(result.restored).toEqual([])
    expect(result.skipped).toHaveLength(1)
    expect(result.skipped[0]!.reason).toContain('changed since this turn')
    expect(readFileSync(file, 'utf8')).toBe('hand-edited')
  })

  it('写入后被删除的文件照常恢复（回退是回到回合开始）', () => {
    const dir = workspace()
    const file = join(dir, 'a.ts')
    const snaps = [snapshotFromWrite(file, 'before', 'agent-wrote')]

    const result = restoreSnapshots(snaps)

    expect(result.restored).toEqual([file])
    expect(readFileSync(file, 'utf8')).toBe('before')
  })

  it('带 note 的条目（超限/读不到）不触碰文件', () => {
    const dir = workspace()
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'big.ts')
    writeFileSync(file, 'current')
    const snaps: FileSnapshot[] = [
      {
        path: file,
        before: null,
        afterHash: null,
        note: 'previous content exceeds snapshot limit',
      },
    ]

    const result = restoreSnapshots(snaps)

    expect(result.restored).toEqual([])
    expect(result.skipped[0]!.reason).toContain('snapshot limit')
    expect(readFileSync(file, 'utf8')).toBe('current')
  })
})
