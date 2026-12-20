import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  HttpTransport,
  McpHttpError,
  challengeNeedsAuth,
  challengeScopes,
} from '../../src/mcp/http-transport'

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sseResponse(events: string[]): Response {
  return new Response(events.join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

describe('HttpTransport', () => {
  let transport: HttpTransport
  let calls: Array<{ url: string; init: RequestInit }>
  let fetchImpl: FetchLike

  beforeEach(() => {
    calls = []
    fetchImpl = async (url, init) => {
      calls.push({ url, init: init ?? {} })
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: { ok: true } })
    }
  })

  afterEach(async () => {
    try {
      await transport?.close()
    } catch {
      /* ok */
    }
  })

  function headersOf(call: { url: string; init: RequestInit }): Record<string, string> {
    return (call.init.headers ?? {}) as Record<string, string>
  }

  describe('start and close', () => {
    it('marks connected on start, disconnected on close', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      expect(transport.isConnected()).toBe(true)
      await transport.close()
      expect(transport.isConnected()).toBe(false)
    })
  })

  describe('sendRequest', () => {
    it('POSTs JSON-RPC and returns the JSON result', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const result = await transport.sendRequest('tools/list')
      expect(result).toEqual({ ok: true })
      expect(calls).toHaveLength(1)
      expect(calls[0]!.url).toBe('http://localhost:8004/mcp')
      expect(calls[0]!.init.method).toBe('POST')
      expect(headersOf(calls[0]!)['Content-Type']).toContain('application/json')
    })

    it('aborts an in-flight request on the caller signal without closing the transport', async () => {
      // The endpoint is healthy but has not answered yet. Cancelling the turn
      // must reject this request and leave the transport usable: treating the
      // abort as "endpoint never answered" would mark a live server dead.
      fetchImpl = (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal as AbortSignal | undefined
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      const controller = new AbortController()
      const promise = transport.sendRequest('tools/call', {}, controller.signal)
      const assertion = expect(promise).rejects.toThrow(/aborted/i)
      controller.abort()
      await assertion

      expect(transport.isConnected()).toBe(true)
    })

    it('returns the result of a single SSE event', async () => {
      fetchImpl = async () =>
        sseResponse(['data: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"echo"}]}}\n\n'])
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const result = (await transport.sendRequest('tools/list')) as {
        tools: Array<{ name: string }>
      }
      expect(result.tools).toHaveLength(1)
      expect(result.tools[0]!.name).toBe('echo')
    })

    it('reassembles chunked SSE tool content into a single result', async () => {
      fetchImpl = async () =>
        sseResponse([
          'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"part1"}]},"isError":false}\n\n',
          'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"part2"}]},"isError":false}\n\n',
        ])
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const result = (await transport.sendRequest('tools/call')) as {
        content: Array<{ type: string; text?: string }>
        isError: boolean
      }
      expect(result.content[0]!.text).toBe('part1part2')
      expect(result.isError).toBe(false)
    })

    it('injects Authorization Bearer from env.FORGE_API_KEY', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp', {}, { FORGE_API_KEY: 'secret' })
      await transport.sendRequest('tools/list')
      expect(headersOf(calls[0]!)['Authorization']).toBe('Bearer secret')
    })

    it('injects Authorization Bearer from env.MCP_ACCESS_TOKEN', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp', {}, { MCP_ACCESS_TOKEN: 'oauth-token' })
      await transport.sendRequest('tools/list')
      expect(headersOf(calls[0]!)['Authorization']).toBe('Bearer oauth-token')
    })

    it('prefers MCP_ACCESS_TOKEN over FORGE_API_KEY when both are present', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start(
        'http://localhost:8004/mcp',
        {},
        { MCP_ACCESS_TOKEN: 'oauth-token', FORGE_API_KEY: 'forge-key' },
      )
      await transport.sendRequest('tools/list')
      expect(headersOf(calls[0]!)['Authorization']).toBe('Bearer oauth-token')
    })

    it('prefers explicit headers over env-derived auth', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start(
        'http://localhost:8004/mcp',
        { Authorization: 'Bearer explicit' },
        { FORGE_API_KEY: 'secret' },
      )
      await transport.sendRequest('tools/list')
      expect(headersOf(calls[0]!)['Authorization']).toBe('Bearer explicit')
    })
    it('rejects on JSON-RPC error', async () => {
      fetchImpl = async () =>
        jsonResponse({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Unknown method' } })
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await expect(transport.sendRequest('nope')).rejects.toThrow('Unknown method')
    })

    it('rejects on non-2xx HTTP response', async () => {
      fetchImpl = async () => jsonResponse({ detail: 'Invalid API key' }, 401)
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await expect(transport.sendRequest('tools/list')).rejects.toThrow()
    })

    it('throws when not connected', async () => {
      transport = new HttpTransport(fetchImpl)
      await expect(transport.sendRequest('tools/list')).rejects.toThrow('not connected')
    })

    it('marks the transport disconnected when the server cannot be reached', async () => {
      // fetch itself rejected: no HTTP response ever arrived, so the endpoint is
      // not usable. Reporting "connected" here is what leaves /mcp showing a
      // green server that answers nothing.
      fetchImpl = async () => {
        throw new TypeError('fetch failed')
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      await expect(transport.sendRequest('tools/list')).rejects.toThrow('fetch failed')
      expect(transport.isConnected()).toBe(false)
    })

    it('stays connected when the server answers with an HTTP error', async () => {
      // Guard: a rejected status (401, 500) proves the endpoint IS reachable —
      // only a request that never got an answer counts as a lost connection.
      fetchImpl = async () => jsonResponse({ detail: 'nope' }, 401)
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      await expect(transport.sendRequest('tools/list')).rejects.toThrow()
      expect(transport.isConnected()).toBe(true)
    })
  })

  describe('WWW-Authenticate challenge', () => {
    function challengeResponse(status: number, challenge: string): Response {
      return new Response(JSON.stringify({ detail: 'denied' }), {
        status,
        headers: { 'content-type': 'application/json', 'www-authenticate': challenge },
      })
    }

    it('carries the challenge into the error message', async () => {
      fetchImpl = async () =>
        challengeResponse(401, 'Bearer realm="mcp", resource_metadata="https://a/.well-known/x"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await expect(transport.sendRequest('tools/list')).rejects.toThrow(
        /WWW-Authenticate: Bearer realm="mcp"/,
      )
    })

    it('flags a 401 with a Bearer challenge as needing auth', async () => {
      fetchImpl = async () => challengeResponse(401, 'Bearer realm="mcp"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect(err).toBeInstanceOf(McpHttpError)
      expect((err as McpHttpError).needsAuth).toBe(true)
      expect((err as McpHttpError).status).toBe(401)
    })

    it('flags a 403 insufficient_scope challenge as needing auth', async () => {
      fetchImpl = async () =>
        challengeResponse(403, 'Bearer error="insufficient_scope", scope="files:write"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect((err as McpHttpError).needsAuth).toBe(true)
    })

    it('carries the scopes the challenge names on the auth error', async () => {
      fetchImpl = async () =>
        challengeResponse(403, 'Bearer error="insufficient_scope", scope="files:write files:read"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect((err as McpHttpError).requiredScopes).toEqual(['files:write', 'files:read'])
    })

    it('leaves requiredScopes empty for a non-auth 403 challenge', async () => {
      fetchImpl = async () => challengeResponse(403, 'Bearer realm="mcp", scope="files:write"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect((err as McpHttpError).needsAuth).toBe(false)
      expect((err as McpHttpError).requiredScopes).toEqual([])
    })

    it('challengeScopes: quoted, unquoted, and absent', () => {
      expect(challengeScopes('Bearer error="insufficient_scope", scope="files:read"')).toEqual([
        'files:read',
      ])
      expect(challengeScopes('Bearer error="insufficient_scope", scope="a b"')).toEqual(['a', 'b'])
      expect(challengeScopes('Bearer scope=files:write')).toEqual(['files:write'])
      expect(challengeScopes('Bearer realm="mcp"')).toEqual([])
      expect(challengeScopes('')).toEqual([])
    })

    it('does NOT flag a 403 that merely forbids the tool', async () => {
      // 403 with no scope code is "you may not", not "you did not identify
      // yourself" — sending the user to re-authenticate would loop forever.
      fetchImpl = async () => challengeResponse(403, 'Bearer realm="mcp"')
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect((err as McpHttpError).needsAuth).toBe(false)
    })

    it('does NOT flag a status with no challenge at all', async () => {
      fetchImpl = async () => jsonResponse({ detail: 'gone' }, 404)
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      const err = await transport.sendRequest('tools/list').catch((e: unknown) => e)
      expect(err).toBeInstanceOf(McpHttpError)
      expect((err as McpHttpError).needsAuth).toBe(false)
    })

    it('challengeNeedsAuth: the 401/403 matrix', () => {
      expect(challengeNeedsAuth(401, 'Bearer realm="a"')).toBe(true)
      expect(challengeNeedsAuth(401, 'Basic realm="a"')).toBe(false)
      expect(challengeNeedsAuth(401, '')).toBe(false)
      expect(challengeNeedsAuth(403, 'Bearer error="insufficient_scope"')).toBe(true)
      expect(challengeNeedsAuth(403, 'Bearer error="invalid_token"')).toBe(false)
      expect(challengeNeedsAuth(500, 'Bearer realm="a"')).toBe(false)
    })
  })

  describe('Mcp-Session-Id', () => {
    function sessionResponse(body: unknown, sessionId: string, status = 200): Response {
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json', 'mcp-session-id': sessionId },
      })
    }

    it('captures the session id and echoes it on follow-up requests', async () => {
      let call = 0
      fetchImpl = async (url, init) => {
        calls.push({ url, init: init ?? {} })
        call++
        if (call === 1) {
          return sessionResponse({ jsonrpc: '2.0', id: 1, result: {} }, 'sess-abc')
        }
        return jsonResponse({ jsonrpc: '2.0', id: 2, result: { ok: true } })
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      await transport.sendRequest('initialize', {})
      await transport.sendRequest('tools/list')

      expect(calls[0]!.init.headers).not.toHaveProperty('Mcp-Session-Id')
      expect((calls[1]!.init.headers as Record<string, string>)['Mcp-Session-Id']).toBe('sess-abc')
    })

    it('includes the session id on notifications', async () => {
      fetchImpl = async (url, init) => {
        calls.push({ url, init: init ?? {} })
        return sessionResponse({ jsonrpc: '2.0', id: 1, result: {} }, 'sess-abc')
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await transport.sendRequest('initialize', {})
      transport.sendNotification('notifications/initialized')
      await new Promise((r) => setTimeout(r, 10))
      expect((calls[1]!.init.headers as Record<string, string>)['Mcp-Session-Id']).toBe('sess-abc')
    })

    it('marks the transport closed when the server rejects a stale session (404)', async () => {
      let call = 0
      fetchImpl = async () => {
        call++
        if (call === 1) {
          return sessionResponse({ jsonrpc: '2.0', id: 1, result: {} }, 'sess-old')
        }
        return jsonResponse({ error: 'Session not found' }, 404)
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await transport.sendRequest('initialize', {})

      await expect(transport.sendRequest('tools/list')).rejects.toThrow(/404/)
      expect(transport.isConnected()).toBe(false)

      // Once closed, no request goes out with the stale session header.
      const before = calls.length
      await expect(transport.sendRequest('tools/list')).rejects.toThrow(/not connected/)
      expect(calls.length).toBe(before)
    })

    it('marks the transport closed on a 400 "Invalid session ID"', async () => {
      let call = 0
      fetchImpl = async () => {
        call++
        if (call === 1) {
          return sessionResponse({ jsonrpc: '2.0', id: 1, result: {} }, 'sess-old')
        }
        return jsonResponse({ error: 'Invalid session ID' }, 400)
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await transport.sendRequest('initialize', {})

      await expect(transport.sendRequest('tools/list')).rejects.toThrow(/Invalid session ID/)
      expect(transport.isConnected()).toBe(false)
    })

    it('stays connected on an unrelated 400 when a session is active', async () => {
      let call = 0
      fetchImpl = async () => {
        call++
        if (call === 1) {
          return sessionResponse({ jsonrpc: '2.0', id: 1, result: {} }, 'sess-1')
        }
        return jsonResponse({ error: 'Bad arguments' }, 400)
      }
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await transport.sendRequest('initialize', {})

      await expect(transport.sendRequest('tools/call')).rejects.toThrow(/Bad arguments/)
      expect(transport.isConnected()).toBe(true)
    })

    it('does not treat a 404 before any session was issued as session loss', async () => {
      fetchImpl = async () => jsonResponse({ detail: 'gone' }, 404)
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      await expect(transport.sendRequest('initialize', {})).rejects.toThrow()
      expect(transport.isConnected()).toBe(true)
    })
  })

  describe('onNotification', () => {
    it('dispatches a notification interleaved with the response', async () => {
      // Streamable HTTP carries server-initiated notifications on the same SSE
      // stream as the response to the request in flight.
      fetchImpl = async () =>
        sseResponse([
          'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
          'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"echo"}]}}\n\n',
        ])
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      const seen: string[] = []
      transport.onNotification((n) => seen.push(n.method))

      const result = (await transport.sendRequest('tools/list')) as {
        tools: Array<{ name: string }>
      }

      expect(seen).toEqual(['notifications/tools/list_changed'])
      // The notification must not be mistaken for part of the response.
      expect(result.tools).toHaveLength(1)
    })

    it('dispatches a notification alongside a chunked tool result', async () => {
      // The other branch of the reassembler: several result frames plus a
      // notification, where the notification previously counted as a chunk.
      fetchImpl = async () =>
        sseResponse([
          'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"part1"}]},"isError":false}\n\n',
          'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
          'data: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"part2"}]},"isError":false}\n\n',
        ])
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      const seen: string[] = []
      transport.onNotification((n) => seen.push(n.method))

      const result = (await transport.sendRequest('tools/call')) as {
        content: Array<{ type: string; text?: string }>
      }

      expect(seen).toEqual(['notifications/tools/list_changed'])
      expect(result.content[0]!.text).toBe('part1part2')
    })
  })

  describe('sendNotification', () => {
    it('fires a POST without awaiting a response', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      transport.sendNotification('notifications/initialized')
      await new Promise((r) => setTimeout(r, 10))
      expect(calls).toHaveLength(1)
    })

    it('bounds the request with an abort signal', async () => {
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')
      transport.sendNotification('notifications/initialized')
      await new Promise((r) => setTimeout(r, 10))
      expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal)
    })

    it('aborts a server that never answers, instead of pinning a socket', async () => {
      let signal: AbortSignal | undefined
      const hanging: FetchLike = (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined
          signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError')),
          )
        })
      transport = new HttpTransport(hanging, 20)
      await transport.start('http://localhost:8004/mcp')

      transport.sendNotification('notifications/initialized')
      await new Promise((r) => setTimeout(r, 60))

      expect(signal?.aborted).toBe(true)
    })

    it('cancels the response body it never reads', async () => {
      const body = new ReadableStream<Uint8Array>({ start() {} })
      const cancel = vi.spyOn(body, 'cancel')
      fetchImpl = async () => new Response(body, { status: 202 })
      transport = new HttpTransport(fetchImpl)
      await transport.start('http://localhost:8004/mcp')

      transport.sendNotification('notifications/initialized')
      await new Promise((r) => setTimeout(r, 20))

      expect(cancel).toHaveBeenCalled()
    })
  })
})
