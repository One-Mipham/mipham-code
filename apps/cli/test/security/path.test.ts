import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { resolveSafe, isUncOrDevicePath } from '../../src/security/path'

describe('resolveSafe', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mipham-sec-path-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  describe('normal paths', () => {
    it('resolves a relative path within cwd', () => {
      mkdirSync(join(tmpDir, 'src'), { recursive: true })
      writeFileSync(join(tmpDir, 'src', 'app.ts'), '// hello')
      const result = resolveSafe(tmpDir, 'src/app.ts')
      expect(result).toContain('src/app.ts')
    })

    it('resolves "." to cwd', () => {
      const result = resolveSafe(tmpDir, '.')
      // On macOS, /var is a symlink to /private/var, so use endsWith
      expect(result.endsWith(tmpDir.replace(/^\/private/, '')) || result === tmpDir).toBe(true)
    })

    it('expands a leading ~/ before the workspace boundary check', () => {
      const home = homedir()
      mkdirSync(home, { recursive: true })
      expect(resolveSafe(home, '~/')).toBe(realpathSync(home))
      // `~` outside the workspace is still rejected by the boundary check.
      expect(() => resolveSafe(tmpDir, '~/')).toThrow(/outside the project workspace/)
    })

    it('resolves nested subdirectories', () => {
      mkdirSync(join(tmpDir, 'a', 'b', 'c'), { recursive: true })
      writeFileSync(join(tmpDir, 'a', 'b', 'c', 'deep.ts'), '// deep')
      const result = resolveSafe(tmpDir, 'a/b/c/deep.ts')
      expect(result).toContain('a/b/c/deep.ts')
    })
  })

  describe('path traversal attacks', () => {
    it('rejects "../" escape attempts', () => {
      expect(() => resolveSafe(tmpDir, '../../../etc/passwd')).toThrow(
        'outside the project workspace',
      )
    })

    it('rejects absolute system paths', () => {
      expect(() => resolveSafe(tmpDir, '/etc/hosts')).toThrow('outside the project workspace')
    })

    it('rejects /etc/passwd', () => {
      expect(() => resolveSafe(tmpDir, '/etc/passwd')).toThrow('outside the project workspace')
    })

    it('rejects /proc/self/environ', () => {
      expect(() => resolveSafe(tmpDir, '/proc/self/environ')).toThrow(/outside|protected/)
    })
  })

  describe('symlink attacks', () => {
    it('rejects symlinks pointing outside workspace', () => {
      // Create a symlink inside workspace pointing to /etc
      symlinkSync('/etc', join(tmpDir, 'link-to-etc'))
      expect(() => resolveSafe(tmpDir, 'link-to-etc')).toThrow(/outside|protected/)
    })

    it('allows symlinks within workspace', () => {
      mkdirSync(join(tmpDir, 'real-dir'), { recursive: true })
      writeFileSync(join(tmpDir, 'real-dir', 'file.ts'), '// ok')
      symlinkSync(join(tmpDir, 'real-dir'), join(tmpDir, 'link-dir'))

      const result = resolveSafe(tmpDir, 'link-dir/file.ts')
      expect(result).toContain('file.ts')
    })
  })

  describe('non-existent paths (write/create scenario)', () => {
    it('allows new file path within workspace', () => {
      const result = resolveSafe(tmpDir, 'new-folder/new-file.ts')
      expect(result).toContain('new-folder/new-file.ts')
    })

    it('rejects new file path outside workspace', () => {
      expect(() => resolveSafe(tmpDir, '../../../tmp/hack.ts')).toThrow(
        'outside the project workspace',
      )
    })
  })

  describe('blocked system directories', () => {
    // The blocked list is matched against a canonical path, so the list itself
    // must be canonical: on macOS /etc is a symlink to /private/etc, and a
    // literal entry can never equal the resolved form it is compared against.
    const realEtc = realpathSync('/etc')

    it('rejects a file inside a blocked dir when cwd IS that dir', () => {
      expect(() => resolveSafe(realEtc, 'hosts')).toThrow(/protected system directory/)
    })

    it('rejects a file inside a blocked dir when cwd is an unresolved alias', () => {
      expect(() => resolveSafe('/etc', 'hosts')).toThrow(/protected system directory/)
    })

    it('rejects a nested file inside a blocked dir with no symlink in the path', () => {
      // Within cwd, so check 1 cannot fire — this is the blocked-list check alone.
      expect(() => resolveSafe(realEtc, 'ssl/certs')).toThrow(/protected system directory/)
    })
  })

  describe('UNC / device-namespace paths (NTLM leak prevention)', () => {
    it('rejects backslash UNC paths', () => {
      expect(() => resolveSafe(tmpDir, '\\\\server\\share\\file')).toThrow(/UNC|device-namespace/)
    })

    it('rejects NT namespace device prefix', () => {
      expect(() => resolveSafe(tmpDir, '\\??\\UNC\\server\\share')).toThrow(/UNC|device-namespace/)
    })
  })
})

describe('isUncOrDevicePath', () => {
  it('detects backslash UNC paths', () => {
    expect(isUncOrDevicePath('\\\\server\\share\\file')).toBe(true)
  })

  it('detects forward-slash UNC paths', () => {
    expect(isUncOrDevicePath('//server/share/file')).toBe(true)
  })

  it('detects NT namespace device prefix (\\??\\)', () => {
    expect(isUncOrDevicePath('\\??\\UNC\\server\\share')).toBe(true)
  })

  it('detects Win32 verbatim namespace (\\\\?\\)', () => {
    expect(isUncOrDevicePath('\\\\?\\UNC\\server\\share')).toBe(true)
  })

  it('detects DOS device namespace (\\\\.\\)', () => {
    expect(isUncOrDevicePath('\\\\.\\pipe\\x')).toBe(true)
  })

  it('does not flag URLs', () => {
    expect(isUncOrDevicePath('http://example.com/a')).toBe(false)
    expect(isUncOrDevicePath('https://example.com/a')).toBe(false)
  })

  it('does not flag escaped backslashes or local paths', () => {
    expect(isUncOrDevicePath('echo \\\\n')).toBe(false)
    expect(isUncOrDevicePath('C:\\Users\\me')).toBe(false)
    expect(isUncOrDevicePath('/home/user')).toBe(false)
  })
})
