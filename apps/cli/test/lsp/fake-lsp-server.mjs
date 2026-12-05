#!/usr/bin/env node
/**
 * 最小 LSP server 测试替身：只实现 Diagnostics 需要的那几个方法。
 *
 * - initialize → 回 capabilities
 * - textDocument/didOpen → publishDiagnostics（`--silent` 时不发）
 * - shutdown / exit → 正常收尾
 * 其余请求一律回 null，避免客户端在握手后卡住。
 */

let buffer = Buffer.alloc(0)
const silent = process.argv.includes('--silent')

function send(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`)
  process.stdout.write(body)
}

function handle(message) {
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: {} } })
    return
  }
  if (message.method === 'initialized') return
  if (message.method === 'textDocument/didOpen') {
    if (silent) return
    const { uri, text } = message.params.textDocument
    const diagnostics = process.argv.includes('--empty')
      ? []
      : [
          {
            range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
            severity: 1,
            message: `fake error: ${text.length} chars`,
            source: 'fake-lsp',
          },
        ]
    send({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics,
      },
    })
    return
  }
  if (message.method === 'textDocument/didClose') {
    return
  }
  if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: null })
    return
  }
  if (message.method === 'exit') {
    process.exit(0)
  }
  if (message.id !== undefined) {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk])
  for (;;) {
    const sep = buffer.indexOf('\r\n\r\n')
    if (sep === -1) return
    const header = buffer.subarray(0, sep).toString('ascii')
    const match = /content-length:\s*(\d+)/i.exec(header)
    if (!match) {
      buffer = buffer.subarray(sep + 4)
      continue
    }
    const length = Number(match[1])
    const start = sep + 4
    if (buffer.length < start + length) return
    const body = buffer.subarray(start, start + length).toString('utf8')
    buffer = buffer.subarray(start + length)
    try {
      handle(JSON.parse(body))
    } catch {
      // 畸形消息忽略 —— 替身只回答自己认识的形状
    }
  }
})

process.stdin.on('end', () => process.exit(0))
