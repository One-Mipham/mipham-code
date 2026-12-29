import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { collectMentionHints, listWorkspaceReferences } from '../../src/ui/mention-suggestions'

describe('@ mention suggestions', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mipham-mention-'))
    mkdirSync(join(dir, 'src', 'ui'), { recursive: true })
    writeFileSync(join(dir, 'src', 'ui', 'app.tsx'), '// app')
    writeFileSync(join(dir, 'README.md'), '# readme')
    mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true })
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('lists bounded workspace files and directories, skipping node_modules', () => {
    const refs = listWorkspaceReferences(dir)
    expect(refs.map((r) => r.path)).toContain('src/ui/app.tsx')
    expect(refs.map((r) => r.path)).toContain('src/')
    expect(refs.some((r) => r.path.includes('node_modules'))).toBe(false)
  })

  it('returns session names first, then workspace matches', () => {
    const hints = collectMentionHints('@app', {
      sessionNames: ['app-session'],
      cwd: dir,
    })
    expect(hints[0]).toBe('app-session')
    expect(hints).toContain('src/ui/app.tsx')
  })

  it('matches a nested path fragment and stops once a space is typed', () => {
    expect(collectMentionHints('@ui/app', { sessionNames: [], cwd: dir })).toEqual([
      'src/ui/app.tsx',
    ])
    expect(collectMentionHints('@ui hi', { sessionNames: [], cwd: dir })).toEqual([])
  })

  it('dedupes a workspace entry that shares a session name', () => {
    const hints = collectMentionHints('@readme.md', {
      sessionNames: ['README.md'],
      cwd: dir,
    })
    expect(hints).toEqual(['README.md'])
  })
})
