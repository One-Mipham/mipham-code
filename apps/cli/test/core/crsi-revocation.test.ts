import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { revocationKey, revocationKeyForSignal } from '../../src/core/crsi-lesson-key'
import { loadRevoked, recordRevocations, syncRevocations } from '../../src/core/crsi-revocation'

/**
 * 用户撤回是**永久**的：删掉一条教训后，同一个信号再来（哪怕换了标题）也不能
 * 自动加回去。这里钉住两半：键的归一化，以及「文件里消失的条目 → 撤回台账」。
 */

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
  dir = mkdtempSync(join(tmpdir(), 'crsi-revocation-'))
  ledger = join(dir, 'revoked.jsonl')
  snapshot = join(dir, 'resident-snapshot.json')
})

describe('revocationKey', () => {
  it('ignores whitespace and case — the same text renamed is still the same content', () => {
    expect(revocationKey('tool-params: rm -rf', '先确认目标')).toBe(
      revocationKey('  TOOL-PARAMS:   rm -rf ', '先确认目标\n'),
    )
  })

  it('changes when the advice changes', () => {
    expect(revocationKey('tool-params: rm -rf', '先确认目标')).not.toBe(
      revocationKey('tool-params: rm -rf', '先确认目标再删'),
    )
  })

  it('matches the key built from a signal', () => {
    expect(
      revocationKeyForSignal({
        category: 'tool-params',
        title: 'rm -rf',
        suggestion: '先确认目标',
      }),
    ).toBe(revocationKey('tool-params: rm -rf', '先确认目标'))
  })
})

describe('recordRevocations / loadRevoked', () => {
  it('records once and stays idempotent', () => {
    const key = revocationKey('tool-params: rm -rf', '先确认目标')

    expect(recordRevocations([{ key, title: 'tool-params: rm -rf' }], { path: ledger })).toBe(1)
    expect(recordRevocations([{ key, title: 'tool-params: rm -rf' }], { path: ledger })).toBe(0)
    expect([...loadRevoked(ledger)]).toEqual([key])
  })

  it('writes the ledger 0600', () => {
    recordRevocations([{ key: 'k', title: 't' }], { path: ledger })
    expect(statSync(ledger).mode & 0o777).toBe(0o600)
  })
})

describe('syncRevocations', () => {
  it('seeds the snapshot on first run and revokes nothing', () => {
    expect(syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot }).recorded).toBe(
      0,
    )
    expect(existsSync(snapshot)).toBe(true)
    expect(loadRevoked(ledger).size).toBe(0)
  })

  it('records a lesson that disappeared from the file', () => {
    syncRevocations(LESSON_A + LESSON_B, { ledgerPath: ledger, snapshotPath: snapshot })

    const result = syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot })

    expect(result.recorded).toBe(1)
    expect(loadRevoked(ledger).has(revocationKey('timeout: npm install 超时', '加 timeout'))).toBe(
      true,
    )
  })

  it('is idempotent — the same deletion is not recorded twice', () => {
    syncRevocations(LESSON_A + LESSON_B, { ledgerPath: ledger, snapshotPath: snapshot })
    expect(syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot }).recorded).toBe(
      1,
    )
    expect(syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot }).recorded).toBe(
      0,
    )
  })

  it('records the old key when a lesson is edited, and leaves the new one usable', () => {
    const edited = LESSON_A.replace('先确认目标', '先确认目标并备份')
    syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot })

    expect(syncRevocations(edited, { ledgerPath: ledger, snapshotPath: snapshot }).recorded).toBe(1)
    expect(loadRevoked(ledger).has(revocationKey('tool-params: rm -rf', '先确认目标'))).toBe(true)
    expect(loadRevoked(ledger).has(revocationKey('tool-params: rm -rf', '先确认目标并备份'))).toBe(
      false,
    )
  })

  it('does not revoke when a lesson is added', () => {
    syncRevocations(LESSON_A, { ledgerPath: ledger, snapshotPath: snapshot })
    expect(
      syncRevocations(LESSON_A + LESSON_B, { ledgerPath: ledger, snapshotPath: snapshot }).recorded,
    ).toBe(0)
  })
})
