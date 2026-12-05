import { describe, it, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ContextManager } from '../../src/core/context'

function context(): ContextManager {
  return new ContextManager({ maxTokens: 100_000, compactionThreshold: 0.9 })
}

describe('ContextManager — 文件级 checkpoint', () => {
  it('restoreCheckpoint 同时恢复消息与文件，并报告文件结果', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-ctx-snap-'))
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'after')
    const ctx = context()

    ctx.saveCheckpoint('pre-turn')
    ctx.addMessage({ role: 'user', content: 'do it' })
    ctx.recordFileWrite(file, 'before', 'after')

    const result = ctx.restoreCheckpoint()

    expect(result.restored).toBe(true)
    expect(result.messageCount).toBe(0)
    expect(result.files.restored).toEqual([file])
    expect(result.files.skipped).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('before')
  })

  it('没有 checkpoint 时 recordFileWrite 是 no-op（不抛）', () => {
    const ctx = context()
    expect(() => ctx.recordFileWrite('/w/a.ts', 'a', 'b')).not.toThrow()
  })

  it('同一回合同一文件多次写入：回退到回合开始的那一版', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mipham-ctx-snap-'))
    const file = join(dir, 'a.ts')
    writeFileSync(file, 'second')
    const ctx = context()

    ctx.saveCheckpoint('pre-turn')
    ctx.recordFileWrite(file, 'turn-start', 'first')
    ctx.recordFileWrite(file, 'first', 'second')

    const result = ctx.restoreCheckpoint()

    expect(result.files.restored).toEqual([file])
    expect(readFileSync(file, 'utf8')).toBe('turn-start')
  })
})
