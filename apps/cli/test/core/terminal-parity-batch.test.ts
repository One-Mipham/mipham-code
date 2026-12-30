import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atomicReplaceFileSync } from '../../src/shared/atomic-write'
import { validateWorkspaceDir } from '../../src/core/workspace-dirs'
import {
  classifyFailure,
  describeFailure,
  formatFailure,
  isContextOverflowMessage,
} from '../../src/core/failure-copy'
import { Context } from '../../src/vajra/context'
import type { Service } from '../../src/vajra/service'
import { normalizeImportedPermissionMode } from '../../src/core/session-import'

describe('file modes on atomic replace', () => {
  let dir: string
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-atomic-mode-')))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('creates new files 0644 and preserves an existing file mode', () => {
    const fresh = join(dir, 'new.txt')
    atomicReplaceFileSync(fresh, 'a')
    expect(statSync(fresh).mode & 0o777).toBe(0o644)

    const existing = join(dir, 'secret.txt')
    writeFileSync(existing, 'x')
    chmodSync(existing, 0o600)
    atomicReplaceFileSync(existing, 'y')
    expect(readFileSync(existing, 'utf8')).toBe('y')
    expect(statSync(existing).mode & 0o777).toBe(0o600)
  })

  it('exactMode sets permission bits verbatim', () => {
    const target = join(dir, 'moved.txt')
    atomicReplaceFileSync(target, 'z', { exactMode: 0o640 })
    expect(statSync(target).mode & 0o777).toBe(0o640)
  })
})

describe('workspace installation directory guard', () => {
  let root: string
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'mipham-install-guard-')))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('refuses folders inside installation dir unless explicitly accepted', () => {
    const install = join(root, 'app')
    const installRoot = join(install, 'resources', 'app')
    const inside = join(installRoot, 'docs')
    const primary = join(root, 'project')
    mkdirSync(inside, { recursive: true })
    mkdirSync(primary, { recursive: true })

    const refused = validateWorkspaceDir(primary, inside, { installationDirectory: installRoot })
    expect(refused.ok).toBe(false)
    if (!refused.ok) expect(refused.error).toContain('installation directory')

    expect(
      validateWorkspaceDir(primary, inside, {
        installationDirectory: installRoot,
        acceptInstallationDirectory: true,
      }).ok,
    ).toBe(true)
  })
})

describe('failure copy', () => {
  it('classifies common provider failures', () => {
    expect(classifyFailure('invalid api key')).toBe('AUTH')
    expect(classifyFailure('insufficient quota')).toBe('QUOTA')
    expect(classifyFailure('maximum context length exceeded')).toBe('CONTEXT_WINDOW')
    expect(classifyFailure('socket hang up ECONNRESET')).toBe('NETWORK')
  })

  it('drops raw provider text for auth and quota failures', () => {
    const auth = describeFailure('invalid api key sk-secret-123')
    expect(formatFailure('invalid api key sk-secret-123')).toContain('Authentication failed')
    expect(formatFailure('invalid api key sk-secret-123')).not.toContain('sk-secret-123')
    expect(auth.diagnostic).toBe(false)
    expect(formatFailure('insufficient quota, balance sk-xyz')).not.toContain('sk-xyz')
  })

  it('keeps a masked diagnostic for other classes and detects overflow', () => {
    expect(formatFailure('ETIMEDOUT reading upstream')).toContain('[TIMEOUT]')
    expect(isContextOverflowMessage('maximum context length is 128000 tokens')).toBe(true)
    expect(isContextOverflowMessage('invalid api key')).toBe(false)
  })
})

describe('vajra mount lifecycle', () => {
  it('exposes use alias, liveness getters and abort signal', () => {
    const ctx = new Context()
    const service: Service = {
      apply(c) {
        c.provide('demo', { ok: true })
      },
    }
    const mounted = ctx.use(service)
    expect(mounted.isLive).toBe(true)
    expect(mounted.isReady).toBe(true)
    expect(mounted.isDisposed).toBe(false)
    expect(mounted.signal.aborted).toBe(false)
    expect(ctx.get('demo')).toEqual({ ok: true })

    mounted.dispose()
    expect(mounted.isDisposed).toBe(true)
    expect(mounted.isLive).toBe(false)
    expect(mounted.isReady).toBe(false)
    expect(mounted.signal.aborted).toBe(true)
  })
})

describe('session import permission mode', () => {
  it('normalizes legacy aliases and rejects unknown values', () => {
    expect(normalizeImportedPermissionMode('bypass')).toBe('bypassPermissions')
    expect(normalizeImportedPermissionMode('acceptEdits')).toBe('acceptEdits')
    expect(normalizeImportedPermissionMode('nonsense')).toBeUndefined()
  })
})
