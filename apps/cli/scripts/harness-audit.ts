#!/usr/bin/env bun
/**
 * Deterministic, read-only harness audit.
 *
 * The checklist comes from Anthropic's "Unhobbling agent harnesses" (2026-12-08):
 * effort boosters, verification rituals, reasoning scaffolds, mandatory
 * sub-agent delegation, and fixed process guidance. The audit **reports**; it
 * does not rewrite. A strong word is not automatically an anti-pattern — most
 * of ours are identity, safety, or API-semantics constraints, and deleting them
 * costs a real guarantee. Contexts are printed so a human can classify.
 *
 * Code fences are skipped **without shifting line numbers**: the first version
 * stripped fences and re-counted, so every hit after a fence pointed at the
 * wrong line. Fence state is tracked per line instead.
 *
 * Usage:
 *   bun run scripts/harness-audit.ts                 # MIPHAM.md + CLAUDE.md + every skill
 *   bun run scripts/harness-audit.ts --json          # machine-readable
 *   bun run scripts/harness-audit.ts --root <dir>    # audit another checkout
 *   bun run scripts/harness-audit.ts <path> …        # explicit files/directories
 *
 * Report-only: always exits 0 when it found assets.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface AuditHit {
  line: number
  text: string
}

export interface AuditReport {
  path: string
  chars: number
  boosters: AuditHit[]
  verify: AuditHit[]
  reasoning: AuditHit[]
  delegation: AuditHit[]
  /** Headings like `## Phase 1`, `### Step 2`, `## 阶段 3`. */
  phases: number
  /** Lines like `1. …` (a fixed numbered procedure candidate). */
  numbered: number
}

export interface AuditTotals {
  boosters: number
  verify: number
  reasoning: number
  delegation: number
  phaseHeavy: number
}

const BOOSTER = /\b(?:IMPORTANT|MUST|CRITICAL)\b|必须|务必|绝不|切记/
const VERIFY =
  /\bdouble[- ]check\b|\bre-?check\b|\bverify (?:it )?again\b|\blook (?:it |the \w+ )?up again\b|重新检查|再检查|再次确认|复核一遍/i
const REASONING =
  /\bthink step[- ]by[- ]step\b|\bstep[- ]by[- ]step\b|<brainstorm>|\bthink tool\b|一步一步|逐步推理/i
const DELEGATION =
  /\b(?:must|always|required? to)\b[^\n]{0,40}\b(?:delegate|sub-?agent)\b|必须[^\n]{0,20}(?:委派|子代理)|强制委派/i
const PHASE = /^#{2,4}\s*(?:phase|step|阶段|步骤)\s*\d/i
const NUMBERED = /^\s*\d+\.\s+\S/
const FENCE = /^\s*```/

const CONTEXT_LIMIT = 4

/** Count the checklist signals in one document, without reading its code examples. */
export function auditText(label: string, raw: string): AuditReport {
  const report: AuditReport = {
    path: label,
    chars: raw.length,
    boosters: [],
    verify: [],
    reasoning: [],
    delegation: [],
    phases: 0,
    numbered: 0,
  }

  let inFence = false
  for (const [index, line] of raw.split('\n').entries()) {
    // Toggle on the fence line itself; neither the fence nor its body is prose.
    if (FENCE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const text = line.trim()
    if (!text) continue
    const hit = { line: index + 1, text: text.slice(0, 200) }
    if (BOOSTER.test(line)) report.boosters.push(hit)
    if (VERIFY.test(line)) report.verify.push(hit)
    if (REASONING.test(line)) report.reasoning.push(hit)
    if (DELEGATION.test(line)) report.delegation.push(hit)
    if (PHASE.test(line)) report.phases++
    if (NUMBERED.test(line)) report.numbered++
  }

  return report
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function isSkillFile(path: string): boolean {
  return path.endsWith('.SKILL.md') || path.endsWith('.mipham-skill.md')
}

/**
 * The default audit surface: the always-loaded identity and project instruction,
 * then every skill definition. Prose under a skill's `references/` is excluded —
 * it is on-demand material, not part of the skill's own prompt.
 */
export function collectAuditAssets(root: string): string[] {
  const instructions = ['MIPHAM.md', 'CLAUDE.md']
    .filter((name) => existsSync(join(root, name)))
    .map((name) => name)
  const skills = walk(join(root, 'apps/cli/skills'))
    .filter(isSkillFile)
    .map((path) => relative(root, path))
    .sort()
  return [...instructions, ...skills]
}

function expandPaths(root: string, paths: string[]): string[] {
  const out: string[] = []
  for (const path of paths) {
    const full = join(root, path)
    if (!existsSync(full)) continue
    if (full.endsWith('.md')) out.push(relative(root, full))
    else
      out.push(
        ...walk(full)
          .filter((f) => f.endsWith('.md'))
          .map((f) => relative(root, f)),
      )
  }
  return [...new Set(out)].sort()
}

/** Audit the default surface, or an explicit list of files/directories. */
export function runAudit(root: string, paths?: string[]): AuditReport[] {
  const assets = paths && paths.length > 0 ? expandPaths(root, paths) : collectAuditAssets(root)
  return assets.map((path) => auditText(path, readFileSync(join(root, path), 'utf8')))
}

export function summarize(reports: AuditReport[]): AuditTotals {
  return {
    boosters: reports.reduce((n, r) => n + r.boosters.length, 0),
    verify: reports.reduce((n, r) => n + r.verify.length, 0),
    reasoning: reports.reduce((n, r) => n + r.reasoning.length, 0),
    delegation: reports.reduce((n, r) => n + r.delegation.length, 0),
    phaseHeavy: reports.filter((r) => r.phases >= 3).length,
  }
}

const CATEGORIES: Array<
  [string, keyof Pick<AuditReport, 'boosters' | 'verify' | 'reasoning' | 'delegation'>]
> = [
  ['boosters', 'boosters'],
  ['verification rituals', 'verify'],
  ['reasoning scaffolds', 'reasoning'],
  ['mandatory delegation', 'delegation'],
]

/** Markdown with a per-file table, totals, and the contexts behind each count. */
export function formatMarkdown(reports: AuditReport[]): string {
  const lines: string[] = []
  lines.push(`# harness audit — ${reports.length} files`, '')
  lines.push(
    '| file | chars | boosters | verify | reasoning | delegation | phases | numbered |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
  )
  for (const r of reports) {
    lines.push(
      `| ${r.path} | ${r.chars} | ${r.boosters.length} | ${r.verify.length} | ` +
        `${r.reasoning.length} | ${r.delegation.length} | ${r.phases} | ${r.numbered} |`,
    )
  }

  const totals = summarize(reports)
  lines.push('', '## totals', '')
  lines.push(`- boosters: ${totals.boosters}`)
  lines.push(`- verify: ${totals.verify}`)
  lines.push(`- reasoning: ${totals.reasoning}`)
  lines.push(`- delegation: ${totals.delegation}`)
  lines.push(`- files with >=3 phase headings: ${totals.phaseHeavy}`)
  lines.push(
    '',
    'Report-only. A strong word can be a functional constraint (identity, safety, API semantics) rather than an effort booster; read the contexts before removing anything.',
  )

  for (const [label, key] of CATEGORIES) {
    lines.push('', `## ${label} — contexts`, '')
    const withHits = reports.filter((r) => r[key].length > 0)
    if (withHits.length === 0) {
      lines.push('(none)')
      continue
    }
    for (const r of withHits) {
      lines.push(`### ${r.path}`)
      for (const hit of r[key].slice(0, CONTEXT_LIMIT)) {
        lines.push(`- L${hit.line}: ${hit.text}`)
      }
      if (r[key].length > CONTEXT_LIMIT) {
        lines.push(`- … ${r[key].length - CONTEXT_LIMIT} more`)
      }
    }
  }

  return lines.join('\n')
}

/** Machine-readable form: totals + every hit with its line. */
export function toJson(reports: AuditReport[]): string {
  return JSON.stringify({ totals: summarize(reports), reports }, null, 2)
}

interface Args {
  root: string
  json: boolean
  help: boolean
  paths: string[]
}

const USAGE = `Usage: bun run scripts/harness-audit.ts [options] [path …]

Options:
  --root <dir>   Audit this checkout instead of the one containing this script.
  --json         Print JSON (totals + every hit with its line) instead of Markdown.
  --help, -h     Show this message.

With no path, the audit reads MIPHAM.md, CLAUDE.md, and every *.SKILL.md /
*.mipham-skill.md under apps/cli/skills. Paths may be files or directories.
`

function parseArgs(argv: string[]): Args {
  let root = fileURLToPath(new URL('../../../', import.meta.url))
  let json = false
  let help = false
  const paths: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--root') {
      const value = argv[++i]
      if (value === undefined) throw new Error('--root requires a directory')
      root = resolve(value)
    } else if (arg === '--json') {
      json = true
    } else if (arg === '--help' || arg === '-h') {
      help = true
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`)
    } else {
      paths.push(arg)
    }
  }

  return { root, json, help, paths }
}

function main(argv: string[]): number {
  let args: Args
  try {
    args = parseArgs(argv)
  } catch (error) {
    console.error(`harness-audit: ${(error as Error).message}\n`)
    console.error(USAGE)
    return 2
  }

  if (args.help) {
    console.log(USAGE)
    return 0
  }

  const reports = runAudit(args.root, args.paths)
  if (reports.length === 0) {
    console.error(
      `harness-audit: no assets found under ${args.root}. ` +
        'Expected MIPHAM.md / CLAUDE.md or skill files; pass paths explicitly.',
    )
    return 1
  }

  console.log(args.json ? toJson(reports) : formatMarkdown(reports))
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2))
}
