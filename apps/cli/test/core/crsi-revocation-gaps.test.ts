import { describe, it, expect, beforeEach } from 'vitest'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { revocationKey } from '../../src/core/crsi-lesson-key'
import {
  loadRevoked,
  readResidentSnapshot,
  recordRevocations,
  residentSnapshotPath,
  revocationLedgerPath,
  syncRevocations,
} from '../../src/core/crsi-revocation'

const LESSON_A = `## tool-params: rm -rf

- 建议: 先确认目标
- 组件: experiential
- 严重度: critical
`

const LESSON_B = `## timeout: npm install 超时

- 建议: 加 timeout
- 组件: experiential
- 严重度: warning
`

let dir: string
let ledger: string
let snapshot: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crsi-revocation-gaps-'))
  ledger = join(dir, 'revoked.jsonl')
  snapshot = join(dir, 'resident-snapshot.json')
})

describe('路径与 loadRevoked 边界', () => {
  it('默认路径落在 ~/.mipham/crsi 下', () => {
    expect(revocationLedgerPath().endsWith(join('crsi', 'revoked.jsonl'))).toBe(true)
    expect(residentSnapshotPath().endsWith(join('crsi', 'resident-snapshot.json'))).toBe(true)
  })

  it('文件缺失为空；空白行/坏行/缺 key/非字符串/空 key 跳过；重复 key 去重', () => {
    expect([...loadRevoked(join(dir, 'missing.jsonl'))]).toEqual([])
    writeFileSync(
      ledger,
      [
        '',
        '  ',
        '{broken',
        'null',
        '{"title":"no key"}',
        '{"key":123,"title":"num"}',
        '{"key":"","title":"empty"}',
        '{"key":"k1","title":"a"}',
        '{"key":"k1","title":"dup"}',
        '{"key":"k2","title":"b"}',
      ].join('\n'),
    )
    expect([...loadRevoked(ledger)]).toEqual(['k1', 'k2'])
  })
})

describe('recordRevocations 边界', () => {
  it('空 entries 不创建文件；空 key 条目被跳过', () => {
    expect(recordRevocations([], { path: ledger })).toBe(0)
    expect(existsSync(ledger)).toBe(false)
    expect(recordRevocations([{ key: '', title: 'x' }], { path: ledger })).toBe(0)
    expect(existsSync(ledger)).toBe(false)
  })

  it('批量内重复 key 仍各写一行（只与已有台账去重），返回值等于写入行数', () => {
    const n = recordRevocations(
      [
        { key: 'k', title: 'one' },
        { key: 'k', title: 'two' },
      ],
      { path: ledger, at: '2026-12-19T00:00:00Z' },
    )
    expect(n).toBe(2)
    const lines = readFileSync(ledger, 'utf-8').trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[0]!)).toEqual({ at: '2026-12-19T00:00:00Z', key: 'k', title: 'one' })
    expect(JSON.parse(lines[1]!)).toEqual({ at: '2026-12-19T00:00:00Z', key: 'k', title: 'two' })
    expect(recordRevocations([{ key: 'k', title: 'again' }], { path: ledger })).toBe(0)
  })

  it('旧文件缺少结尾换行时先补换行；有换行/空文件时不重复补', () => {
    writeFileSync(ledger, '{"at":"a","key":"old","title":"t"}')
    recordRevocations([{ key: 'new', title: 'n' }], { path: ledger, at: 'b' })
    expect(readFileSync(ledger, 'utf-8')).toBe(
      '{"at":"a","key":"old","title":"t"}\n' + '{"at":"b","key":"new","title":"n"}\n',
    )
    recordRevocations([{ key: 'third', title: 't' }], { path: ledger, at: 'c' })
    expect(readFileSync(ledger, 'utf-8').trimEnd().split('\n')).toHaveLength(3)
  })

  it('父目录不存在会创建，并写 0600 权限', () => {
    const nested = join(dir, 'a', 'b', 'revoked.jsonl')
    expect(recordRevocations([{ key: 'k', title: 't' }], { path: nested })).toBe(1)
    expect(statSync(nested).mode & 0o777).toBe(0o600)
  })

  it('默认 at 是 ISO 字符串', () => {
    recordRevocations([{ key: 'k', title: 't' }], { path: ledger })
    const row = JSON.parse(readFileSync(ledger, 'utf-8').trim())
    expect(Number.isFinite(Date.parse(row.at))).toBe(true)
  })
})

describe('readResidentSnapshot 边界', () => {
  it('缺失/坏 JSON/lessons 非数组返回空；过滤掉无效条目', () => {
    expect(readResidentSnapshot(join(dir, 'none.json'))).toEqual([])
    writeFileSync(snapshot, '{bad')
    expect(readResidentSnapshot(snapshot)).toEqual([])
    writeFileSync(snapshot, JSON.stringify({ updatedAt: 'x', lessons: 'nope' }))
    expect(readResidentSnapshot(snapshot)).toEqual([])
    writeFileSync(snapshot, JSON.stringify({}))
    expect(readResidentSnapshot(snapshot)).toEqual([])
    writeFileSync(
      snapshot,
      JSON.stringify({
        updatedAt: 123,
        lessons: [
          null,
          { key: 'k1', title: 't1', firstSeenAt: '2026-01-01T00:00:00Z' },
          { key: 1, title: 't2' },
          { key: 'k2', title: 2 },
          { key: 'k3', title: 't3' },
        ],
      }),
    )
    expect(readResidentSnapshot(snapshot)).toEqual([
      { key: 'k1', title: 't1', firstSeenAt: '2026-01-01T00:00:00Z' },
      { key: 'k3', title: 't3' },
    ])
  })
})

describe('syncRevocations 快照与回填细节', () => {
  it('首跑种快照：写 updatedAt/lessons/key/title/firstSeenAt，0600 权限', () => {
    const res = syncRevocations(LESSON_A + LESSON_B, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-12-19T01:00:00Z',
    })
    expect(res).toEqual({ recorded: 0, total: 2, backfilled: 0 })
    expect(existsSync(ledger)).toBe(false)
    expect(statSync(snapshot).mode & 0o777).toBe(0o600)
    const raw = JSON.parse(readFileSync(snapshot, 'utf-8'))
    expect(raw.updatedAt).toBe('2026-12-19T01:00:00Z')
    expect(raw.lessons).toEqual([
      {
        key: revocationKey('tool-params: rm -rf', '先确认目标'),
        title: 'tool-params: rm -rf',
        firstSeenAt: '2026-12-19T01:00:00Z',
      },
      {
        key: revocationKey('timeout: npm install 超时', '加 timeout'),
        title: 'timeout: npm install 超时',
        firstSeenAt: '2026-12-19T01:00:00Z',
      },
    ])
  })

  it('后续同步保留 firstSeenAt；新增条目从本次时刻起算；删除全部条目全部撤回', () => {
    syncRevocations(LESSON_A, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-01-01T00:00:00Z',
    })
    const res = syncRevocations(LESSON_A + LESSON_B, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-02-01T00:00:00Z',
    })
    expect(res).toEqual({ recorded: 0, total: 2, backfilled: 0 })
    let snap = JSON.parse(readFileSync(snapshot, 'utf-8'))
    expect(
      snap.lessons.find((l: { title: string }) => l.title.includes('rm -rf')).firstSeenAt,
    ).toBe('2026-01-01T00:00:00Z')
    expect(
      snap.lessons.find((l: { title: string }) => l.title.includes('timeout')).firstSeenAt,
    ).toBe('2026-02-01T00:00:00Z')

    const cleared = syncRevocations('', {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-03-01T00:00:00Z',
    })
    expect(cleared).toEqual({ recorded: 2, total: 0, backfilled: 0 })
    expect(loadRevoked(ledger).size).toBe(2)
    snap = JSON.parse(readFileSync(snapshot, 'utf-8'))
    expect(snap).toEqual({ updatedAt: '2026-03-01T00:00:00Z', lessons: [] })
  })

  it('旧快照条目缺 firstSeenAt 时本次回填并计入 backfilled（只算仍存在的条目）', () => {
    const keyA = revocationKey('tool-params: rm -rf', '先确认目标')
    const keyB = revocationKey('timeout: npm install 超时', '加 timeout')
    writeFileSync(
      snapshot,
      JSON.stringify({
        updatedAt: 'old',
        lessons: [
          { key: keyB, title: 'timeout: npm install 超时' },
          { key: keyA, title: 'tool-params: rm -rf' },
        ],
      }),
    )
    const res = syncRevocations(LESSON_A, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-04-01T00:00:00Z',
    })
    expect(res).toEqual({ recorded: 1, total: 1, backfilled: 1 })
    const snap = JSON.parse(readFileSync(snapshot, 'utf-8'))
    expect(snap.lessons).toEqual([
      { key: keyA, title: 'tool-params: rm -rf', firstSeenAt: '2026-04-01T00:00:00Z' },
    ])
    expect(loadRevoked(ledger).has(keyB)).toBe(true)
  })

  it('坏快照当作没有快照：不撤回、重新种下', () => {
    writeFileSync(snapshot, '{not json')
    const res = syncRevocations(LESSON_A, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-05-01T00:00:00Z',
    })
    expect(res).toEqual({ recorded: 0, total: 1, backfilled: 0 })
    expect(existsSync(ledger)).toBe(false)
    expect(readResidentSnapshot(snapshot)).toHaveLength(1)
  })

  it('快照 lessons 为空数组（存在但无条目）时，新出现的教训不撤回任何内容', () => {
    writeFileSync(snapshot, JSON.stringify({ updatedAt: 'old', lessons: [] }))
    const res = syncRevocations(LESSON_A, {
      ledgerPath: ledger,
      snapshotPath: snapshot,
      at: '2026-06-01T00:00:00Z',
    })
    expect(res).toEqual({ recorded: 0, total: 1, backfilled: 0 })
    expect(existsSync(ledger)).toBe(false)
  })

  it('默认路径写到 miphamHome（通过 opts 覆盖验证不干扰）', () => {
    const res = syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot })
    expect(res.total).toBe(1)
    // 清理默认目录可能不存在，无断言；仅确认显式 opts 生效
    rmSync(join(dir, 'unused'), { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
  })
})
