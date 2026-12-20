import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { toMcpServerConfig } from './claude-plugin'
import { expandPluginRoot } from './claude-commands'

export interface PluginManifest {
  name: string
  version?: string
  miphamVersion?: string
  hooks?: Record<string, unknown>
  /** Claude manifest fields (commands/agents/skills/mcpServers/…) — read by the Claude loader. */
  [key: string]: unknown
}

/** Which manifest convention a plugin uses. */
export type PluginFormat = 'mipham' | 'claude'

export interface PluginValidation {
  valid: boolean
  errors: string[]
  /**
   * Findings that do not block installation.
   *
   * The split is the point: a declaration we would silently drop is a defect in one
   * part of one plugin, and refusing to install the whole thing over it would make
   * the validator an obstacle rather than a report. What it must not do is stay
   * quiet — a dropped declaration that nothing mentions is indistinguishable from
   * one that worked.
   */
  warnings: string[]
  /**
   * Observations that are not findings and never fail `--strict`.
   *
   * `warnings` means "a declaration we would drop"; a note means "here is
   * something true about this plugin" — a `bin/` folder, say, that this loader
   * does not run but that is not a defect in the manifest either. Keeping the
   * two apart is what makes `--strict` usable (CC 2.1.346-060).
   */
  notes?: string[]
  manifest?: PluginManifest
  format: PluginFormat
  /** Resolved manifest path (empty when no manifest found). */
  manifestPath: string
}

/**
 * Whether `loadPlugins` will hand this declaration to the MCP client.
 *
 * Lives here so the check and the loader read one rule: `plugin-loader.ts` calls
 * this at its guard, and the MCP checks below call it to decide what to report. It
 * requires a `name` because that is the key the client connects under, and one
 * transport or the other — `McpServerConfig` makes `command` and `url` mutually
 * exclusive, so demanding a `command` is what used to drop every remote server.
 */
export function isLoadableMcpConfig(cfg: {
  name?: unknown
  command?: unknown
  url?: unknown
}): boolean {
  return (
    typeof cfg.name === 'string' &&
    cfg.name.length > 0 &&
    (typeof cfg.command === 'string' || typeof cfg.url === 'string')
  )
}

/**
 * Resolve a plugin's manifest. Mipham plugins use `plugin.json` at the plugin
 * root; Claude marketplace plugins use `.claude-plugin/plugin.json`.
 */
function resolveManifestPath(dir: string): { path: string; format: PluginFormat } | null {
  const mipham = join(dir, 'plugin.json')
  if (existsSync(mipham)) return { path: mipham, format: 'mipham' }
  const claude = join(dir, '.claude-plugin', 'plugin.json')
  if (existsSync(claude)) return { path: claude, format: 'claude' }
  return null
}

/** Detect a plugin's manifest convention (defaults to Mipham when absent). */
export function detectPluginFormat(dir: string): PluginFormat {
  return resolveManifestPath(dir)?.format ?? 'mipham'
}

/**
 * `${user_config.*}` is Claude Code's placeholder for a value it prompts the user
 * for at install time. This loader has no such step: `expandPluginRoot` substitutes
 * `${CLAUDE_PLUGIN_ROOT}` and nothing else, so the reference reaches the server as
 * literal text. Every reference is reported — "declared" and "undeclared" are not a
 * useful split here, because neither one resolves.
 */
const USER_CONFIG_RE = /\$\{user_config\.([A-Za-z0-9_.-]+)\}/g

function userConfigKeys(texts: string[]): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const text of texts) {
    for (const m of text.matchAll(USER_CONFIG_RE)) {
      const key = m[1]!
      if (seen.has(key)) continue
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

/** Hosts for which a cleartext URL stays on the machine, so there is nothing in transit. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function cleartextWarning(server: string, url: string): string | null {
  if (!/^http:\/\//i.test(url)) return null
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    return null // an unparseable URL is not the finding this check is for
  }
  if (LOOPBACK_HOSTS.has(host)) return null
  return `MCP server "${server}" uses a cleartext http:// URL (${url}) — it is readable in transit`
}

const DROPPED = 'declares neither command nor url and would be skipped at load'

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Check the Claude-format sources: `.mcp.json` at the root, plus inline `mcpServers`. */
function checkClaudeMcp(
  dir: string,
  manifest: PluginManifest,
  texts: string[],
  warnings: string[],
): void {
  const inspect = (label: string, servers: unknown): void => {
    if (!servers || typeof servers !== 'object') return
    for (const [name, entry] of Object.entries(servers as Record<string, unknown>)) {
      const raw = (entry ?? {}) as Record<string, unknown>
      if (toMcpServerConfig(name, raw) === null) {
        warnings.push(`${label}: MCP server "${name}" ${DROPPED}`)
        continue
      }
      if (typeof raw.url === 'string') {
        const cleartext = cleartextWarning(name, raw.url)
        if (cleartext) warnings.push(`${label}: ${cleartext}`)
      }
    }
  }

  const mcpJsonPath = join(dir, '.mcp.json')
  if (existsSync(mcpJsonPath)) {
    const text = readFileSync(mcpJsonPath, 'utf-8')
    texts.push(text)
    try {
      inspect(
        '`.mcp.json`',
        (JSON.parse(text.replace(/^\uFEFF/, '')) as { mcpServers?: unknown }).mcpServers,
      )
    } catch (err) {
      warnings.push(`\`.mcp.json\` could not be parsed and is skipped at load: ${describe(err)}`)
    }
  }

  const inline = manifest.mcpServers
  if (typeof inline === 'string') {
    // The manifest type admits a string here, and the loader's `collect` returns
    // early on anything that is not an object — so this form is declared and read
    // by nothing.
    warnings.push('`mcpServers` is a string; this loader only reads an object and ignores it')
  } else {
    inspect('manifest `mcpServers`', inline)
  }
}

/** Check the Mipham-format source: `mcp-servers/*.json` at the plugin root. */
function checkMiphamMcp(dir: string, texts: string[], warnings: string[]): void {
  const mcpDir = join(dir, 'mcp-servers')
  if (!existsSync(mcpDir)) return

  let entries: string[]
  try {
    entries = readdirSync(mcpDir)
  } catch {
    return
  }

  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue
    const label = `\`mcp-servers/${entry}\``
    let text: string
    try {
      text = readFileSync(join(mcpDir, entry), 'utf-8')
    } catch (err) {
      warnings.push(`${label} could not be read and is skipped at load: ${describe(err)}`)
      continue
    }
    texts.push(text)

    let cfg: Record<string, unknown>
    try {
      cfg = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>
    } catch (err) {
      warnings.push(`${label} could not be parsed and is skipped at load: ${describe(err)}`)
      continue
    }

    if (!isLoadableMcpConfig(cfg ?? {})) {
      warnings.push(`${label}: MCP server "${String(cfg?.name ?? entry)}" ${DROPPED}`)
      continue
    }
    if (typeof cfg.url === 'string') {
      const cleartext = cleartextWarning(String(cfg.name), cfg.url)
      if (cleartext) warnings.push(`${label}: ${cleartext}`)
    }
  }
}

export function validatePlugin(dir: string): PluginValidation {
  const resolved = resolveManifestPath(dir)
  if (!resolved) {
    return {
      valid: false,
      errors: ['No plugin manifest found (expected plugin.json or .claude-plugin/plugin.json)'],
      warnings: [],
      format: 'mipham',
      manifestPath: '',
    }
  }

  const errors: string[] = []
  try {
    const raw = readFileSync(resolved.path, 'utf-8').replace(/^\uFEFF/, '')
    const manifest = JSON.parse(raw) as PluginManifest

    if (!manifest.name || !/^[a-z0-9-]+$/.test(manifest.name)) {
      errors.push('Invalid plugin name: must be lowercase alphanumeric with hyphens')
    }
    // Mipham plugins require a version; Claude plugins only require `name`.
    if (resolved.format === 'mipham' && !manifest.version) {
      errors.push('Missing required field: version')
    }
    if (manifest.hooks) {
      const hooksStr = JSON.stringify(manifest.hooks)
      if (hooksStr.includes('rm -rf') || hooksStr.includes('curl') || hooksStr.includes('eval')) {
        errors.push('Suspicious hook commands detected — manual review required')
      }
    }

    const warnings: string[] = []
    if (resolved.format === 'mipham') {
      if (manifest.hooks !== undefined && !Array.isArray(manifest.hooks)) {
        warnings.push(
          '`hooks` is not an inline array — this loader only reads inline hook arrays, ' +
            'so a file path or object here never loads',
        )
      }
    } else if (manifest.hooks !== undefined || existsSync(join(dir, 'hooks', 'hooks.json'))) {
      warnings.push(
        'hooks declared in this Claude-format plugin are not loaded by this build ' +
          '(matcher semantics differ)',
      )
    }
    if (resolved.format === 'claude') {
      // Claude plugin manifests can point at command, output-style and workflow
      // files. Commands are mapped; output styles and workflows are not, so a
      // declaration for those is a declaration that never reaches the model and
      // `--strict` must not pass it in silence (CC 2.1.353-050).
      for (const key of ['outputStyles', 'workflows'] as const) {
        const declared = manifest[key]
        if (declared === undefined || declared === null) continue
        const paths = (Array.isArray(declared) ? declared : [declared]).filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
        )
        const listed = paths.length > 0 ? ` (${paths.join(', ')})` : ''
        warnings.push(
          `\`${key}\` in plugin.json${listed} is not loaded by this build — only skills/, ` +
            `agents/, commands/ and MCP declarations are mapped`,
        )
      }
      if (manifest.commands !== undefined && manifest.commands !== null) {
        const declared = manifest.commands
        if (typeof declared !== 'string' && !Array.isArray(declared)) {
          warnings.push('`commands` is neither a path nor a list of paths — ignored at load')
        } else {
          const paths = (Array.isArray(declared) ? declared : [declared]).filter(
            (entry): entry is string => typeof entry === 'string' && entry.trim() !== '',
          )
          for (const entry of paths) {
            const expanded = expandPluginRoot(entry.trim(), dir)
            if (!existsSync(resolve(dir, expanded))) {
              warnings.push(`\`commands\` path "${entry}" does not exist — skipped at load`)
            }
          }
        }
      }
    }
    // `args` array or a header value is caught wherever it appears.
    const texts: string[] = [raw]
    if (resolved.format === 'claude') {
      checkClaudeMcp(dir, manifest, texts, warnings)
    } else {
      checkMiphamMcp(dir, texts, warnings)
    }
    for (const key of userConfigKeys(texts)) {
      warnings.push(
        `\`\${user_config.${key}}\` is passed through literally — this loader has no user-config ` +
          `step, so the server receives the text itself`,
      )
    }

    // A plugin's `bin/` folder is a declaration this loader never honours: no
    // code path executes plugin binaries, and claude.ai refuses such a plugin
    // outright. Say so at validate time — as a note, because it is a true
    // observation about the plugin, not a defect in what the manifest declares,
    // and `--strict` must not fail on it (CC 2.1.346-060).
    const notes: string[] = []
    const binDir = join(dir, 'bin')
    if (existsSync(binDir)) {
      try {
        const bins = readdirSync(binDir).filter((entry) => !entry.startsWith('.'))
        if (bins.length > 0) {
          notes.push(
            `bin/ contains ${bins.length} file(s) — this loader never runs plugin binaries, ` +
              `and claude.ai refuses a plugin with a bin/ folder`,
          )
        }
      } catch {
        // An unreadable bin/ holds nothing we could load either; not a finding.
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      notes,
      manifest,
      format: resolved.format,
      manifestPath: resolved.path,
    }
  } catch (err) {
    const label = resolved.format === 'claude' ? '.claude-plugin/plugin.json' : 'plugin.json'
    return {
      valid: false,
      errors: [`Failed to read ${label}: ${String(err)}`],
      warnings: [],
      notes: [],
      format: resolved.format,
      manifestPath: resolved.path,
    }
  }
}

/**
 * Exit code for `mipham plugin validate`.
 *
 * Warnings are findings, not failures — unless `--strict` asked for exactly that
 * (the same split `validatePlugin` makes between an uninstallable plugin and a
 * declaration that would be dropped).
 */
export function pluginValidationExitCode(validation: PluginValidation, strict: boolean): number {
  return validation.valid && (!strict || validation.warnings.length === 0) ? 0 : 1
}
