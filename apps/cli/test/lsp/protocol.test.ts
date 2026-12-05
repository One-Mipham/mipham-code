import { describe, it, expect } from 'vitest'
import {
  LspMessageDecoder,
  encodeMessage,
  pathToUri,
  severityLabel,
  uriToPath,
} from '../../src/lsp/protocol'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('LSP framing', () => {
  it('encode → decode 往返', () => {
    const decoder = new LspMessageDecoder()
    const messages = decoder.push(encodeMessage({ jsonrpc: '2.0', id: 1, result: { ok: true } }))
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 1, result: { ok: true } }])
  })

  it('一次喂入两个消息、或把一条消息劈成两半都能解析', () => {
    const a = encodeMessage({ id: 1 })
    const b = encodeMessage({ id: 2 })
    const both = Buffer.concat([a, b])
    const decoder = new LspMessageDecoder()

    expect(decoder.push(both.subarray(0, a.length - 3))).toEqual([])
    expect(decoder.push(both.subarray(a.length - 3))).toEqual([{ id: 1 }, { id: 2 }])
  })

  it('Content-Length 头大小写不敏感', () => {
    const body = Buffer.from('{"id":7}', 'utf8')
    const raw = Buffer.concat([
      Buffer.from(`content-length: ${body.length}\r\n\r\n`, 'ascii'),
      body,
    ])
    const decoder = new LspMessageDecoder()
    expect(decoder.push(raw)).toEqual([{ id: 7 }])
  })

  it('坏了头的消息跳过，不吞掉后面的消息', () => {
    const body = Buffer.from('{"id":3}', 'utf8')
    const raw = Buffer.concat([
      Buffer.from('X-Nope: 1\r\n\r\n', 'ascii'),
      Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'),
      body,
    ])
    const decoder = new LspMessageDecoder()
    expect(decoder.push(raw)).toEqual([{ id: 3 }])
  })
})

describe('URI 与严重度', () => {
  it('path → uri → path 往返', () => {
    const file = join(tmpdir(), 'mipham lsp', 'a.ts')
    expect(uriToPath(pathToUri(file))).toBe(file)
  })

  it('severity 映射到可读标签', () => {
    expect(severityLabel(1)).toBe('error')
    expect(severityLabel(2)).toBe('warning')
    expect(severityLabel(3)).toBe('info')
    expect(severityLabel(4)).toBe('hint')
    expect(severityLabel(undefined)).toBe('diagnostic')
  })
})
