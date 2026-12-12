import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  auditText,
  collectAuditAssets,
  formatMarkdown,
  runAudit,
  toJson,
} from '../../scripts/harness-audit'

const dirs: string[] = []

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-audit-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('auditText — counts, and ignores code examples', () => {
  it('keeps original line numbers after a fenced block', () => {
    const raw = ['# t', 'IMPORTANT: keep', '```', 'MUST be ignored', '```', '必须做'].join('\n')
    const report = auditText('x.md', raw)

    // The old scanner stripped fences and re-counted lines, so every hit after
    // the first fence pointed at the wrong line. Both the hit and its line are
    // asserted here on purpose.
    expect(report.boosters).toEqual([
      { line: 2, text: 'IMPORTANT: keep' },
      { line: 6, text: '必须做' },
    ])
  })

  it('finds verification rituals, reasoning scaffolds and mandatory delegation', () => {
    const raw = [
      'Please double-check every result.',
      'Think step by step before acting.',
      'You must delegate this to a sub-agent.',
    ].join('\n')
    const report = auditText('x.md', raw)

    expect(report.verify).toHaveLength(1)
    expect(report.reasoning).toHaveLength(1)
    expect(report.delegation).toHaveLength(1)
  })

  it('counts phase headings and numbered lists', () => {
    const raw = ['## Phase 1: a', '### Step 2: b', '## 阶段 3: c', '1. one', '2. two'].join('\n')
    const report = auditText('x.md', raw)

    expect(report.phases).toBe(3)
    expect(report.numbered).toBe(2)
  })
})

describe('collectAuditAssets — the default surface', () => {
  it('includes MIPHAM.md, CLAUDE.md and skill files, but not prose next to them', () => {
    const root = tempRoot()
    mkdirSync(join(root, 'apps/cli/skills/standard'), { recursive: true })
    mkdirSync(join(root, 'apps/cli/skills/mipham'), { recursive: true })
    writeFileSync(join(root, 'MIPHAM.md'), '# m')
    writeFileSync(join(root, 'CLAUDE.md'), '# c')
    writeFileSync(join(root, 'apps/cli/skills/standard/a.SKILL.md'), '# a')
    writeFileSync(join(root, 'apps/cli/skills/mipham/b.mipham-skill.md'), '# b')
    writeFileSync(join(root, 'apps/cli/skills/standard/notes.md'), '# not a skill')

    const assets = collectAuditAssets(root)

    expect(assets).toEqual([
      'MIPHAM.md',
      'CLAUDE.md',
      'apps/cli/skills/mipham/b.mipham-skill.md',
      'apps/cli/skills/standard/a.SKILL.md',
    ])
  })

  it('returns no assets for a root without the expected files', () => {
    const root = tempRoot()
    expect(collectAuditAssets(root)).toEqual([])
  })
})

describe('runAudit and renderers', () => {
  it('reads the assets and reports them in a stable order', () => {
    const root = tempRoot()
    writeFileSync(join(root, 'MIPHAM.md'), 'IMPORTANT: x')
    writeFileSync(join(root, 'CLAUDE.md'), 'MUST: y')

    const reports = runAudit(root)

    expect(reports.map((r) => r.path)).toEqual(['MIPHAM.md', 'CLAUDE.md'])
    expect(reports[0]!.boosters).toHaveLength(1)
    expect(reports[1]!.boosters).toHaveLength(1)
  })

  it('renders a table and totals, and round-trips through JSON', () => {
    const report = auditText('MIPHAM.md', 'IMPORTANT: x\n必须 y')
    const markdown = formatMarkdown([report])
    expect(markdown).toContain('| MIPHAM.md |')
    expect(markdown).toContain('- boosters: 2')

    const parsed = JSON.parse(toJson([report])) as {
      reports: Array<{ path: string; boosters: unknown[] }>
      totals: { boosters: number }
    }
    expect(parsed.reports[0]!.path).toBe('MIPHAM.md')
    expect(parsed.reports[0]!.boosters).toHaveLength(2)
    expect(parsed.totals.boosters).toBe(2)
  })
})
