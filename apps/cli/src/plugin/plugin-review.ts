/**
 * Plugin install review card.
 *
 * What an operator needs *before* plugin code runs as them: which version and
 * manifest format this is, where the bytes came from (a digest over the files
 * that will be loaded), what license those bytes carry, and exactly which
 * capabilities the loader will pick up. The card is rendered by the install
 * command; installs are gated on the digest the operator approved, so "review
 * these bytes" is a claim the installer can actually check.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join } from 'node:path'
import { toMcpServerConfig } from './claude-plugin'
import {
  isLoadableMcpConfig,
  validatePlugin,
  type PluginFormat,
  type PluginManifest,
} from './plugin-validator'

export interface PluginCapabilities {
  /** MCP server names the loader will connect. */
  mcpServers: string[]
  /** Hook event names the loader will register. */
  hooks: string[]
  skills: number
  agents: number
  /**
   * Declarations that exist in the plugin but that this build never loads
   * (Claude `commands/` and hooks, a `bin/` folder). Listed so "it has a
   * command" doesn't quietly mean "nothing happened".
   */
  unmapped: string[]
}

export interface PluginReview {
  name: string
  version: string
  format: PluginFormat
  /** Human-readable origin: a path, or `npm:<package>`. */
  source: string
  license: string
  /** SHA-256 over the plugin's own files; empty when they could not be read. */
  digest: string
  capabilities: PluginCapabilities
  errors: string[]
  warnings: string[]
  notes: string[]
  manifestPath: string
  manifest?: PluginManifest
}

/**
 * Directories the plugin loader never reads. Including them would make the
 * digest slow and, worse, would stop describing the files that actually run.
 * `npm` plugins have their dependencies hoisted outside the package and removed
 * before the final layout, so the digest must not cover them either.
 */
const DIGEST_EXCLUDES = new Set(['node_modules', '.git'])

export function digestPluginDir(dir: string): string {
  const hash = createHash('sha256')
  const walk = (abs: string, rel: string): void => {
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )
    for (const entry of entries) {
      if (DIGEST_EXCLUDES.has(entry.name)) continue
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      const full = join(abs, entry.name)
      if (entry.isSymbolicLink()) {
        // `copyDir` follows a file symlink and installs its content, so the
        // digest follows it too — the digest must describe the installed bytes.
        try {
          const bytes = readFileSync(full)
          hash.update(`file\0${relPath}\0${bytes.length}\0`)
          hash.update(bytes)
        } catch {
          // A dangling link is uninstallable (copyDir throws on it); give the
          // review a stable value anyway so the card can still be shown.
          hash.update(`unreadable-link\0${relPath}\0`)
        }
      } else if (entry.isDirectory()) {
        hash.update(`dir\0${relPath}\0`)
        walk(full, relPath)
      } else if (entry.isFile()) {
        const bytes = readFileSync(full)
        hash.update(`file\0${relPath}\0${bytes.length}\0`)
        hash.update(bytes)
      }
    }
  }
  walk(dir, '')
  return hash.digest('hex')
}

function normalizeLicense(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (value && typeof value === 'object') {
    const type = (value as { type?: unknown }).type
    if (typeof type === 'string') return type.trim() || undefined
  }
  return undefined
}

function readLicense(dir: string, manifest: PluginManifest): string {
  const declared = normalizeLicense(manifest.license)
  if (declared) return declared
  try {
    const pkg = JSON.parse(
      readFileSync(join(dir, 'package.json'), 'utf-8').replace(/^\uFEFF/, ''),
    ) as { license?: unknown }
    const fromPkg = normalizeLicense(pkg.license)
    if (fromPkg) return fromPkg
  } catch {
    // No usable package.json — fall through to the license files.
  }
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'COPYING']) {
    if (existsSync(join(dir, name))) return 'see LICENSE file (not parsed)'
  }
  return 'not declared'
}

/** Copyleft SPDX families the organisation forbids as dependencies. */
const COPYLEFT_LICENSE = /\b(?:A?GPL|LGPL)(?:[-\s]?v?[0-9.]+)?(?:-only|-or-later)?\b/i

function listMiphamMcpServers(dir: string): string[] {
  const mcpDir = join(dir, 'mcp-servers')
  if (!existsSync(mcpDir)) return []
  const names: string[] = []
  try {
    for (const entry of readdirSync(mcpDir).sort()) {
      if (!entry.endsWith('.json')) continue
      try {
        const cfg = JSON.parse(
          readFileSync(join(mcpDir, entry), 'utf-8').replace(/^\uFEFF/, ''),
        ) as Record<string, unknown>
        if (isLoadableMcpConfig(cfg ?? {})) names.push(String(cfg.name))
      } catch {
        // Unparseable declarations are reported by the validator's warnings.
      }
    }
  } catch {
    // Unreadable directory loads nothing.
  }
  return names
}

function listMiphamHooks(manifest: PluginManifest): string[] {
  if (!Array.isArray(manifest.hooks)) return []
  const events = new Set<string>()
  for (const item of manifest.hooks) {
    const cfg = item as Record<string, unknown>
    if (cfg && cfg.type && typeof cfg.event === 'string' && cfg.event) events.add(cfg.event)
  }
  return [...events].sort()
}

function countMiphamSkills(dir: string): number {
  const skillsDir = join(dir, 'skills')
  if (!existsSync(skillsDir)) return 0
  try {
    return readdirSync(skillsDir).filter(
      (entry) => entry.endsWith('.SKILL.md') || entry.endsWith('.mipham-skill.md'),
    ).length
  } catch {
    return 0
  }
}

function countAgents(dir: string): number {
  const agentsDir = join(dir, 'agents')
  if (!existsSync(agentsDir)) return 0
  try {
    return readdirSync(agentsDir).filter((entry) => extname(entry) === '.md').length
  } catch {
    return 0
  }
}

/** Claude plugins ship `skills/<name>/SKILL.md` (or a root `skills/SKILL.md`). */
function countClaudeSkills(dir: string): number {
  const skillsDir = join(dir, 'skills')
  if (!existsSync(skillsDir)) return 0
  let count = 0
  try {
    for (const entry of readdirSync(skillsDir)) {
      if (entry === 'SKILL.md') {
        count++
        continue
      }
      if (existsSync(join(skillsDir, entry, 'SKILL.md'))) count++
    }
  } catch {
    return 0
  }
  return count
}

function listClaudeMcpServers(dir: string, manifest: PluginManifest): string[] {
  const names: string[] = []
  const inspect = (servers: unknown): void => {
    if (!servers || typeof servers !== 'object') return
    for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
      if (toMcpServerConfig(name, (entry ?? {}) as Record<string, unknown>)) names.push(name)
    }
  }
  inspect(manifest.mcpServers)
  try {
    const raw = JSON.parse(
      readFileSync(join(dir, '.mcp.json'), 'utf-8').replace(/^\uFEFF/, ''),
    ) as { mcpServers?: unknown }
    inspect(raw.mcpServers)
  } catch {
    // No .mcp.json, or one the validator already reported.
  }
  return [...new Set(names)].sort()
}

function miphamCapabilities(dir: string, manifest: PluginManifest): PluginCapabilities {
  return {
    mcpServers: listMiphamMcpServers(dir),
    hooks: listMiphamHooks(manifest),
    skills: countMiphamSkills(dir),
    agents: countAgents(dir),
    unmapped: [],
  }
}

function claudeCapabilities(dir: string, manifest: PluginManifest): PluginCapabilities {
  const unmapped: string[] = []
  const commandsDir = join(dir, 'commands')
  if (existsSync(commandsDir)) {
    try {
      const count = readdirSync(commandsDir).filter((entry) => extname(entry) === '.md').length
      if (count > 0) unmapped.push(`commands/ (${count} file(s)) — not loaded by this build`)
    } catch {
      // Unreadable commands load nothing either.
    }
  }
  if (manifest.hooks || existsSync(join(dir, 'hooks', 'hooks.json'))) {
    unmapped.push('hooks — not loaded by this build (matcher semantics differ)')
  }
  return {
    mcpServers: listClaudeMcpServers(dir, manifest),
    hooks: [],
    skills: countClaudeSkills(dir),
    agents: countAgents(dir),
    unmapped,
  }
}

const EMPTY_CAPABILITIES: PluginCapabilities = {
  mcpServers: [],
  hooks: [],
  skills: 0,
  agents: 0,
  unmapped: [],
}

/** Read a plugin directory and describe what installing it would mean. */
export function reviewPlugin(dir: string, source: string): PluginReview {
  const validation = validatePlugin(dir)
  const manifest = validation.manifest
  const errors = [...validation.errors]
  const warnings = [...validation.warnings]
  const notes = [...(validation.notes ?? [])]

  let digest = ''
  try {
    digest = digestPluginDir(dir)
  } catch (err) {
    errors.push(`Could not read plugin files: ${err instanceof Error ? err.message : String(err)}`)
  }

  const license = manifest ? readLicense(dir, manifest) : 'not declared'
  if (manifest) {
    if (license === 'not declared') {
      warnings.push(
        'No license declared (no manifest "license", package.json license, or LICENSE file) — ' +
          'you cannot tell what you are allowed to do with this code',
      )
    }
    if (COPYLEFT_LICENSE.test(license)) {
      errors.push(
        `License "${license}" is copyleft — copyleft/GPL dependencies are not allowed, so this ` +
          'plugin cannot be installed',
      )
    }
  }

  const capabilities = manifest
    ? validation.format === 'claude'
      ? claudeCapabilities(dir, manifest)
      : miphamCapabilities(dir, manifest)
    : EMPTY_CAPABILITIES

  return {
    name: manifest?.name ?? '(unnamed)',
    version: manifest?.version ?? '0.0.0',
    format: validation.format,
    source,
    license,
    digest,
    capabilities,
    errors,
    warnings,
    notes,
    manifestPath: validation.manifestPath,
    manifest,
  }
}

function capabilityLines(capabilities: PluginCapabilities): string[] {
  const lines: string[] = []
  if (capabilities.mcpServers.length > 0) {
    lines.push(
      `MCP servers (${capabilities.mcpServers.length}): ${capabilities.mcpServers.join(', ')}`,
    )
  }
  if (capabilities.hooks.length > 0) {
    lines.push(`hooks (${capabilities.hooks.length}): ${capabilities.hooks.join(', ')}`)
  }
  if (capabilities.skills > 0) lines.push(`skills: ${capabilities.skills}`)
  if (capabilities.agents > 0) lines.push(`agents: ${capabilities.agents}`)
  for (const unmapped of capabilities.unmapped) lines.push(`not loaded: ${unmapped}`)
  if (lines.length === 0) lines.push('none — this plugin only adds files')
  return lines
}

/** Render the review as the install command's output. */
export function renderReviewCard(review: PluginReview): string {
  const lines: string[] = [
    `Plugin review — ${review.name} v${review.version} (${review.format} manifest)`,
    '',
    `  source:  ${review.source}`,
    `  license: ${review.license}`,
    `  digest:  ${review.digest ? `sha256:${review.digest}` : '(unavailable)'}`,
    '',
    '  capabilities:',
    ...capabilityLines(review.capabilities).map((line) => `    ${line}`),
  ]

  if (review.warnings.length > 0) {
    lines.push('', '  warnings:')
    for (const warning of review.warnings) lines.push(`    ⚠ ${warning}`)
  }
  if (review.notes.length > 0) {
    lines.push('', '  notes:')
    for (const note of review.notes) lines.push(`    · ${note}`)
  }
  if (review.errors.length > 0) {
    lines.push('', '  errors:')
    for (const error of review.errors) lines.push(`    ✖ ${error}`)
  }

  lines.push('')
  if (review.errors.length > 0) {
    lines.push('Install is blocked until the errors above are resolved.')
  } else {
    lines.push(
      'Nothing was installed. Plugin code runs with your file and shell access — install only ' +
        'from sources you trust.',
    )
    lines.push(
      review.digest
        ? `To install exactly the files this digest covers: re-run with --approve sha256:${review.digest}`
        : 'Re-run the review once the plugin files are readable, then approve the digest it shows.',
    )
  }
  return lines.join('\n')
}
