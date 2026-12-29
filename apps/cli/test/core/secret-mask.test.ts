import { describe, it, expect } from 'vitest'
import { maskSecrets } from '../../src/core/secret-mask'

describe('maskSecrets', () => {
  it('masks common token shapes and reports a count', () => {
    const input = [
      'key sk-abcdefghijklmnopqrstuvwxyz123456',
      'gh ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'aws AKIAABCDEFGHIJKLMNOP',
      'bearer Bearer abcdefghijklmnopqrstuvwxyz.123456',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop',
    ].join('\n')
    const result = maskSecrets(input)
    expect(result.count).toBe(5)
    expect(result.text).not.toContain('sk-abcdef')
    expect(result.text).not.toContain('ghp_abcdef')
    expect(result.text).not.toContain('AKIAABCDEF')
    expect(result.text).toContain('[REDACTED]')
  })

  it('masks generic assignments and PEM private keys without touching placeholders', () => {
    const result = maskSecrets(
      'api_key=supersecret123 password: "hunter2pass"\n-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\ntoken=${TOKEN}',
    )
    expect(result.text).not.toContain('supersecret123')
    expect(result.text).not.toContain('hunter2pass')
    expect(result.text).not.toContain('BEGIN RSA')
    expect(result.text).toContain('[REDACTED PRIVATE KEY]')
    expect(result.text).toContain('token=${TOKEN}')
    expect(result.count).toBe(3)
  })

  it('leaves ordinary prose untouched', () => {
    const plain = 'The token budget is low; use the API key from your password manager.'
    expect(maskSecrets(plain)).toEqual({ text: plain, count: 0 })
  })
})
