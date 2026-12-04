import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  parsePackageManagerLaunch,
  splitPackageSpec,
  resolveFromNpxCache,
  planServerLaunch,
  warmNpxCache,
} from '../../src/mcp/npx-resolve'

/**
 * npx resolution is the expensive half of a package-manager MCP start: every
 * launch asks the registry again. Once a package has been materialised in the
 * npx cache, launching its bin directly removes that cost from the handshake.
 * These tests pin the resolution rules and the launch rewrite.
 */

let cacheRoot: string

function writePackage(
  hash: string,
  name: string,
  version: string,
  bin: string | Record<string, string>,
  files: string[] = [],
): string {
  const dir = join(cacheRoot, hash, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, bin }))
  for (const f of files) {
    const p = join(dir, f)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, '#!/usr/bin/env node\n')
  }
  return dir
}

beforeEach(() => {
  cacheRoot = mkdtempSync(join(tmpdir(), 'mipham-npx-'))
})

afterEach(() => {
  rmSync(cacheRoot, { recursive: true, force: true })
})

describe('splitPackageSpec', () => {
  it('splits scoped names from their version tag', () => {
    expect(splitPackageSpec('@scope/pkg@1.2.3')).toEqual({ name: '@scope/pkg', version: '1.2.3' })
    expect(splitPackageSpec('@scope/pkg')).toEqual({ name: '@scope/pkg' })
    expect(splitPackageSpec('pkg@latest')).toEqual({ name: 'pkg', version: 'latest' })
    expect(splitPackageSpec('pkg')).toEqual({ name: 'pkg' })
  })
})

describe('parsePackageManagerLaunch', () => {
  it('extracts the package and the arguments destined for it', () => {
    expect(parsePackageManagerLaunch('npx', ['-y', '@scope/pkg@1', 'mcp'])).toEqual({
      pm: 'npx',
      spec: '@scope/pkg@1',
      extraArgs: ['mcp'],
    })
    expect(parsePackageManagerLaunch('npm', ['exec', '-y', 'pkg', '--', 'serve'])).toEqual({
      pm: 'npm',
      spec: 'pkg',
      extraArgs: ['serve'],
    })
  })

  it('returns undefined for a direct executable', () => {
    expect(parsePackageManagerLaunch('python3', ['-m', 'server'])).toBeUndefined()
  })
})

describe('resolveFromNpxCache', () => {
  it('finds the bin of a cached scoped package', () => {
    writePackage('aaa', '@scope/pkg', '1.2.3', { pkg: 'dist/index.js' }, ['dist/index.js'])
    const r = resolveFromNpxCache('@scope/pkg@1.2.3', { cacheRoot })
    expect(r?.version).toBe('1.2.3')
    expect(r?.binPath).toBe(join(cacheRoot, 'aaa', 'node_modules', '@scope/pkg', 'dist/index.js'))
  })

  it('honours an exact version and ignores a different one', () => {
    writePackage('aaa', 'pkg', '1.0.0', 'dist/index.js', ['dist/index.js'])
    expect(resolveFromNpxCache('pkg@2.0.0', { cacheRoot })).toBeUndefined()
    expect(resolveFromNpxCache('pkg@1.0.0', { cacheRoot })?.version).toBe('1.0.0')
  })

  it('refuses to guess when the package exposes several bins', () => {
    writePackage('aaa', 'pkg', '1.0.0', { a: 'a.js', b: 'b.js' }, ['a.js', 'b.js'])
    expect(resolveFromNpxCache('pkg@1.0.0', { cacheRoot })).toBeUndefined()
  })

  it('returns undefined when the cached bin file is missing', () => {
    writePackage('aaa', 'pkg', '1.0.0', 'dist/index.js')
    expect(resolveFromNpxCache('pkg@1.0.0', { cacheRoot })).toBeUndefined()
  })

  it('refuses a bin that node cannot run', () => {
    writePackage('aaa', 'pkg', '1.0.0', 'run.sh', ['run.sh'])
    writeFileSync(join(cacheRoot, 'aaa', 'node_modules', 'pkg', 'run.sh'), '#!/bin/sh\necho hi\n')
    expect(resolveFromNpxCache('pkg@1.0.0', { cacheRoot })).toBeUndefined()
  })
})

describe('planServerLaunch', () => {
  const base = { name: 'srv', env: {} }

  it('rewrites an npx launch to the cached bin', () => {
    writePackage('aaa', '@scope/pkg', '1.2.3', 'dist/index.js', ['dist/index.js'])
    const plan = planServerLaunch(
      { ...base, command: 'npx', args: ['-y', '@scope/pkg@1.2.3', 'mcp'] },
      { cacheRoot },
    )
    expect(plan.command).toBe(process.execPath)
    expect(plan.args).toEqual([
      join(cacheRoot, 'aaa', 'node_modules', '@scope/pkg', 'dist/index.js'),
      'mcp',
    ])
    expect(plan.resolved?.version).toBe('1.2.3')
  })

  it('keeps npx and asks for a warm-up when the cache misses', () => {
    const plan = planServerLaunch(
      { ...base, command: 'npx', args: ['-y', '@scope/pkg@1.2.3'] },
      { cacheRoot },
    )
    expect(plan.command).toBe('npx')
    expect(plan.args).toEqual(['-y', '@scope/pkg@1.2.3'])
    expect(plan.warmSpec).toBe('@scope/pkg@1.2.3')
  })

  it('never rewrites a direct executable', () => {
    const plan = planServerLaunch(
      { ...base, command: 'python3', args: ['-m', 'srv'] },
      { cacheRoot },
    )
    expect(plan.command).toBe('python3')
    expect(plan.warmSpec).toBeUndefined()
  })
})

describe('warmNpxCache', () => {
  it('runs npm exec with the package and reports whether the cache materialised', async () => {
    const calls: string[][] = []
    const ok = await warmNpxCache('pkg@1.0.0', {
      cacheRoot,
      exec: async (cmd, args) => {
        calls.push([cmd, ...args])
        writePackage('bbb', 'pkg', '1.0.0', 'dist/index.js', ['dist/index.js'])
      },
    })
    expect(ok).toBe(true)
    expect(calls[0]!.slice(0, 4)).toEqual(['npm', 'exec', '--yes', '--package=pkg@1.0.0'])
  })

  it('reports false and does not throw when the warm-up fails', async () => {
    const ok = await warmNpxCache('missing@1.0.0', {
      cacheRoot,
      exec: async () => {
        throw new Error('offline')
      },
    })
    expect(ok).toBe(false)
  })
})
