// apps/cli/test/daemon/auth.test.ts
import { describe, it, expect, afterAll } from 'vitest'
import {
  generateToken,
  verifyToken,
  loadOrCreateToken,
  authMiddleware,
} from '../../src/daemon/auth'
import { unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const TEST_TOKEN_FILE = join(process.env.HOME || '/tmp', '.mipham', 'daemon-test.token')

describe('Daemon Auth', () => {
  afterAll(() => {
    try {
      unlinkSync(TEST_TOKEN_FILE)
    } catch {}
  })

  it('generates a 64-char hex token', () => {
    const token = generateToken()
    expect(token.length).toBe(64)
    expect(/^[0-9a-f]+$/.test(token)).toBe(true)
  })

  it('generates unique tokens each time', () => {
    const t1 = generateToken()
    const t2 = generateToken()
    expect(t1).not.toBe(t2)
  })

  it('loads existing token or creates new one', () => {
    // Clean state
    try {
      unlinkSync(TEST_TOKEN_FILE)
    } catch {}

    const token1 = loadOrCreateToken(TEST_TOKEN_FILE)
    expect(token1.length).toBe(64)
    expect(existsSync(TEST_TOKEN_FILE)).toBe(true)

    // Second call should return same token
    const token2 = loadOrCreateToken(TEST_TOKEN_FILE)
    expect(token2).toBe(token1)
  })

  it('verifies token correctly', () => {
    const token = generateToken()
    expect(verifyToken(token, token)).toBe(true)
    expect(verifyToken(token, 'wrong-token')).toBe(false)
    expect(verifyToken(token, '')).toBe(false)
  })

  it('rejects wrong-length token safely', () => {
    const token = generateToken()
    // Wrong length should still fail safely, and must not throw: the comparison
    // primitive used here (node:crypto timingSafeEqual) raises RangeError when
    // the two buffers differ in length, so the length check has to come first.
    expect(verifyToken(token, 'short')).toBe(false)
    expect(verifyToken('short', token)).toBe(false)
  })

  it('does not depend on Bun.password', () => {
    // Regression guard for the bug this test file shipped with: verifyToken
    // called `Bun.password.constantTimeCompare`, which does not exist on bun
    // 1.3.14 — so every authenticated remote request threw a TypeError (500).
    // The vitest mock supplied the missing method, which is why nothing caught
    // it. Removing Bun.password entirely must not change the answer.
    const saved = (globalThis.Bun as Record<string, unknown>).password
    try {
      delete (globalThis.Bun as Record<string, unknown>).password
      const token = generateToken()
      expect(verifyToken(token, token)).toBe(true)
      expect(verifyToken(token, 'wrong-token')).toBe(false)
    } finally {
      ;(globalThis.Bun as Record<string, unknown>).password = saved
    }
  })
})

describe('authMiddleware', () => {
  const VALID_TOKEN = 'a'.repeat(64)

  it('allows /api/v1/health without auth', () => {
    const req = new Request('http://example.com/api/v1/health')
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).toBeNull()
  })

  it('rejects a loopback request with no token — 127.0.0.1', () => {
    // Loopback says *where* a request came from, not *who* sent it: another
    // local process (or user) is also loopback. The token is the identity.
    const req = new Request('http://example.com/api/v1/sessions')
    const result = authMiddleware(req, VALID_TOKEN, '127.0.0.1')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
  })

  it('rejects a loopback request with no token — ::1', () => {
    const req = new Request('http://example.com/api/v1/sessions')
    const result = authMiddleware(req, VALID_TOKEN, '::1')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
  })

  it('rejects a loopback request with no token — ::ffff:127.0.0.1', () => {
    const req = new Request('http://example.com/api/v1/sessions')
    const result = authMiddleware(req, VALID_TOKEN, '::ffff:127.0.0.1')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
  })

  it('accepts a loopback request carrying the valid Bearer token', () => {
    const req = new Request('http://example.com/api/v1/sessions', {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    })
    expect(authMiddleware(req, VALID_TOKEN, '127.0.0.1')).toBeNull()
  })

  it('accepts a query token for clients that cannot set WebSocket headers', () => {
    const req = new Request(`http://example.com/api/v1/sessions/x/stream?token=${VALID_TOKEN}`)
    expect(authMiddleware(req, VALID_TOKEN, '127.0.0.1')).toBeNull()
  })

  it('rejects a wrong query token', () => {
    const req = new Request('http://example.com/api/v1/sessions/x/stream?token=nope')
    const result = authMiddleware(req, VALID_TOKEN, '127.0.0.1')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(403)
  })

  it('rejects a spoofed Host header from a non-loopback peer', () => {
    const req = new Request('http://example.com/api/v1/sessions', {
      headers: { host: 'localhost:3000' },
    })
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
  })

  it('returns 401 when Authorization header is missing', async () => {
    const req = new Request('http://example.com/api/v1/sessions')
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
    const body = await result!.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe('Missing authorization header')
  })

  it('returns 401 when Authorization header lacks Bearer prefix', async () => {
    const req = new Request('http://example.com/api/v1/sessions', {
      headers: { authorization: 'Basic dGVzdDp0ZXN0' },
    })
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(401)
    const body = await result!.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe('Missing authorization header')
  })

  it('returns 403 when token is invalid', async () => {
    const req = new Request('http://example.com/api/v1/sessions', {
      headers: { authorization: `Bearer wrong-token` },
    })
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).not.toBeNull()
    expect(result!.status).toBe(403)
    const body = await result!.json()
    expect(body.ok).toBe(false)
    expect(body.error).toBe('Invalid token')
  })

  it('returns null when token is valid', () => {
    const req = new Request('http://example.com/api/v1/sessions', {
      headers: { authorization: `Bearer ${VALID_TOKEN}` },
    })
    const result = authMiddleware(req, VALID_TOKEN, '8.8.8.8')
    expect(result).toBeNull()
  })
})
