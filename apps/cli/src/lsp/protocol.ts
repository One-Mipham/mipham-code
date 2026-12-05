import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * Minimal Language Server Protocol transport pieces.
 *
 * Only what the `Diagnostics` tool needs: `Content-Length` framing, the
 * diagnostic shape, and path↔URI conversion. No capability negotiation beyond
 * `publishDiagnostics` — a smaller surface is easier to keep honest than a
 * half-implemented client.
 */

export interface Position {
  line: number
  character: number
}

export interface Range {
  start: Position
  end: Position
}

export interface LspDiagnostic {
  range: Range
  severity?: number
  code?: string | number
  source?: string
  message: string
}

/** `Content-Length` 以**字节**计，不是字符数。 */
export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'ascii'), body])
}

/**
 * 增量解析器：一次 `data` 可能含半条消息，也可能含多条。
 * 头部缺 `Content-Length` 时跳过这一段（继续找下一个分隔符），不抛 ——
 * 一个坏帧不该让整条流停摆。
 */
export class LspMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  push(chunk: Uint8Array): unknown[] {
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)])
    const out: unknown[] = []

    for (;;) {
      const sep = this.buffer.indexOf('\r\n\r\n')
      if (sep === -1) return out

      const header = this.buffer.subarray(0, sep).toString('ascii')
      const match = /content-length:\s*(\d+)/i.exec(header)
      if (!match) {
        this.buffer = this.buffer.subarray(sep + 4)
        continue
      }

      const length = Number(match[1])
      const start = sep + 4
      if (this.buffer.length < start + length) return out

      const body = this.buffer.subarray(start, start + length).toString('utf8')
      this.buffer = this.buffer.subarray(start + length)
      try {
        out.push(JSON.parse(body))
      } catch {
        // 坏 JSON：丢这一条，不拖累后面的消息
      }
    }
  }
}

export function pathToUri(path: string): string {
  return pathToFileURL(path).href
}

export function uriToPath(uri: string): string {
  return fileURLToPath(uri)
}

/** LSP severity: 1 error, 2 warning, 3 info, 4 hint. */
export function severityLabel(severity: number | undefined): string {
  switch (severity) {
    case 1:
      return 'error'
    case 2:
      return 'warning'
    case 3:
      return 'info'
    case 4:
      return 'hint'
    default:
      return 'diagnostic'
  }
}
