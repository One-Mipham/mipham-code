import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectProjectBaseline,
  commandCovers,
  hasSourceWrite,
  evaluateBaseline,
} from '../../src/core/verification-baseline'

const dirs: string[] = []
function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'vb-'))
  dirs.push(dir)
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  return dir
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('detectProjectBaseline', () => {
  it('detects a Cargo project and its checks', () => {
    const b = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!
    expect(b.kind).toBe('rust')
    expect(b.checks.map((c) => c.label)).toEqual([
      'cargo fmt --check',
      'cargo clippy',
      'cargo test',
    ])
  })

  it('derives node checks from scripts and the lockfile', () => {
    const b = detectProjectBaseline(
      fixture({
        'package.json': JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .' } }),
        'pnpm-lock.yaml': '',
      }),
    )!
    expect(b.checks.map((c) => c.label)).toEqual(['pnpm test', 'pnpm lint'])
  })

  it('malformed package.json yields null', () => {
    expect(() => detectProjectBaseline(fixture({ 'package.json': '{nope' }))).not.toThrow()
    expect(detectProjectBaseline(fixture({ 'package.json': '{nope' }))).toBeNull()
  })

  it('no manifest yields null', () => {
    expect(detectProjectBaseline(fixture({ 'README.md': '' }))).toBeNull()
  })

  it('garbage manifests do not enable a baseline', () => {
    expect(detectProjectBaseline(fixture({ 'Cargo.toml': 'not a manifest' }))).toBeNull()
    expect(detectProjectBaseline(fixture({ 'go.mod': 'not a module' }))).toBeNull()
    expect(detectProjectBaseline(fixture({ 'pyproject.toml': 'not toml' }))).toBeNull()
  })

  it('finds the package runner from a lockfile in a parent directory', () => {
    const root = fixture({ 'pnpm-lock.yaml': '' })
    const nested = join(root, 'apps', 'cli')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }))

    const b = detectProjectBaseline(nested)!

    expect(b.checks.map((c) => c.label)).toEqual(['pnpm test'])
  })

  it('accepts any package runner when no lockfile is found', () => {
    const b = detectProjectBaseline(
      fixture({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }) }),
    )!

    const matcher = b.checks[0]!.matcher
    expect(commandCovers(matcher, 'pnpm test')).toBe(true)
    expect(commandCovers(matcher, 'npm test')).toBe(true)
    expect(commandCovers(matcher, 'yarn test')).toBe(true)
    expect(commandCovers(matcher, 'bun test')).toBe(true)
  })
})

describe('commandCovers', () => {
  const rustFmt = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!
    .checks[0]!.matcher
  const rustTest = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!
    .checks[2]!.matcher

  it('matches after cd and with extra flags', () => {
    expect(commandCovers(rustFmt, 'cargo fmt --all -- --check')).toBe(true)
    expect(commandCovers(rustTest, 'cd apps/cli && cargo test --quiet')).toBe(true)
  })

  it('does not match echo, grep, help, or wider-scope forms', () => {
    expect(commandCovers(rustTest, 'echo cargo test')).toBe(false)
    expect(commandCovers(rustTest, "grep 'cargo test' README.md")).toBe(false)
    expect(commandCovers(rustTest, 'cargo test --help')).toBe(false)
    expect(commandCovers(rustTest, 'pnpm -r test')).toBe(false)
  })
})

describe('hasSourceWrite', () => {
  const rust = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!

  it('accepts source files only', () => {
    expect(hasSourceWrite(rust, ['/r/src/main.rs'])).toBe(true)
    expect(hasSourceWrite(rust, ['/r/README.md', '/r/Cargo.toml'])).toBe(false)
  })
})

describe('evaluateBaseline', () => {
  const rust = detectProjectBaseline(fixture({ 'Cargo.toml': '[package]\nname="x"\n' }))!

  it('failed run is ran, not missing', () => {
    const r = evaluateBaseline(rust, [{ command: 'cargo test', ok: false, seq: 3 }], 1)
    expect(r.missing).not.toContain('cargo test')
    expect(r.ran).toEqual([{ command: 'cargo test', ok: false, stale: false }])
  })

  it('stale match does not cover', () => {
    const r = evaluateBaseline(rust, [{ command: 'cargo test', ok: true, seq: 1 }], 5)
    expect(r.missing).toContain('cargo test')
    expect(r.ran[0]).toEqual({ command: 'cargo test', ok: true, stale: true })
  })

  it('fresh matches clear the checklist', () => {
    const r = evaluateBaseline(
      rust,
      [
        { command: 'cargo fmt --check', ok: true, seq: 2 },
        { command: 'cargo clippy', ok: true, seq: 3 },
        { command: 'cargo test', ok: true, seq: 4 },
      ],
      1,
    )
    expect(r.missing).toEqual([])
  })
})
