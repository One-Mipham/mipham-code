import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { revocationKey, revocationKeyForSignal } from '../../src/core/crsi-lesson-key'

describe('revocationKey 细项', () => {
  const raw = (normalized: string) => createHash('sha256').update(normalized).digest('hex')

  it('折叠空白、去首尾、转小写；标题与建议之间的换行也算空白', () => {
    expect(revocationKey('A   B', '  C\tD\nE  ')).toBe(raw('a b c d e'))
    expect(revocationKey('  Cat: Title ', 'Fix   It')).toBe(revocationKey('cat: title', 'fix it'))
    expect(revocationKey('a\nb', 'c')).toBe(revocationKey('a b c', ''))
  })

  it('分隔位置与大小写参与键：标题/建议改动或边界移动都会换键', () => {
    expect(revocationKey('a', 'b')).not.toBe(revocationKey('a b', 'c'))
    expect(revocationKey('a', 'b')).not.toBe(revocationKey('b', 'a'))
    expect(revocationKey('a: b', 'x')).toBe(revocationKey('a: b', 'x '))
    expect(revocationKey('a: b', 'x')).not.toBe(revocationKey('a: b', 'y'))
  })

  it('输出是 64 位小写十六进制', () => {
    expect(revocationKey('t', 's')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('revocationKeyForSignal 与拼接 category: title 的 revocationKey 相同', () => {
    const signal = { category: 'timeout', title: 'Bash 超时', suggestion: '加 timeout' }
    expect(revocationKeyForSignal(signal)).toBe(revocationKey('timeout: Bash 超时', '加 timeout'))
    expect(
      revocationKeyForSignal({
        category: 'Timeout',
        title: 'BASH 超时',
        suggestion: ' 加 TIMEOUT ',
      }),
    ).toBe(revocationKeyForSignal(signal))
  })
})
