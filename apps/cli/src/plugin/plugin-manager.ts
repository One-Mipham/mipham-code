import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { reviewPlugin, type PluginCapabilities, type PluginReview } from './plugin-review'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { miphamHome } from '../core/paths.ts'

const PLUGIN_DIR = miphamHome('plugins')

/**
 * Shown with every successful install.
 *
 * A plugin is not a passive configuration file: its hooks, MCP servers and
 * skills run as this user, with the same file and shell access. The install
 * receipt is the last moment before that becomes true, and it is the only
 * place the operator is guaranteed to look — a warning in documentation is
 * read by people who already know.
 */
const PLUGIN_TRUST_NOTE =
  'Plugins can run code on this computer, with access to your files and shell — install only from sources you trust.'

/**
 * Render validation warnings for the install result.
 *
 * A warning the install message drops is a warning nobody reads, and the whole
 * point of reporting a declaration we would skip is that the operator finds out
 * here — before wondering why the plugin's tools never appeared.
 */
function warningsBlock(warnings: string[]): string {
  if (warnings.length === 0) return ''
  return warnings.map((w) => `\n⚠ ${w}`).join('')
}

export interface InstalledPlugin {
  name: string
  version: string
  path: string
  enabled: boolean
  installedAt: string
  /** Where the plugin came from (a path, or `npm:<package>`). */
  source?: string
  /** License as reviewed at install time. */
  license?: string
  /** SHA-256 over the plugin files that the loader reads. */
  digest?: string
  /** Capabilities recorded on the review card at install time. */
  capabilities?: PluginCapabilities
}

export interface InstallOptions {
  /**
   * The digest the operator approved on the review card.
   *
   * When supplied, the files are re-hashed and must match exactly — the point
   * of the card is that "reviewed" and "installed" are the same bytes. Absent,
   * `install` keeps its one-step behaviour for programmatic callers; the
   * `/install-plugin` command always supplies it.
   */
  expectedDigest?: string
}

function digestMismatch(actual: string, expected: string): string {
  return (
    `Plugin contents changed since review (reviewed sha256:${expected}, now sha256:${actual}); ` +
    'review the plugin again before installing'
  )
}

export class PluginManager {
  private plugins: InstalledPlugin[] = []
  private pluginDir: string
  private statePath: string
  private cleanupCallbacks = new Map<string, () => void>()
  private loadWarning: string | null = null

  constructor(pluginDir?: string) {
    this.pluginDir = pluginDir ?? PLUGIN_DIR
    mkdirSync(this.pluginDir, { recursive: true })
    this.statePath = join(this.pluginDir, 'state.json')
    this.loadState()
  }

  /**
   * Set when `state.json` was **present but unusable** (unreadable, or valid
   * JSON of the wrong shape). Null when the file was simply absent — that is the
   * ordinary first run, not something to warn about.
   *
   * The distinction is the whole point: `loadState` starts empty either way, and
   * the *next* `saveState` persists that empty list — so a corrupt file used to
   * become a silently wiped one. The caller (the CLI entry point) surfaces this
   * so the operator learns before the records are gone for good.
   */
  getLoadWarning(): string | null {
    return this.loadWarning
  }

  /** Read-only: describe what installing this directory would mean. */
  review(sourcePath: string): PluginReview {
    return reviewPlugin(sourcePath, sourcePath)
  }

  install(sourcePath: string, opts: InstallOptions = {}): { success: boolean; message: string } {
    const review = this.review(sourcePath)
    const manifest = review.manifest
    if (review.errors.length > 0 || !manifest) {
      return { success: false, message: review.errors.join('; ') }
    }
    if (opts.expectedDigest && opts.expectedDigest !== review.digest) {
      return { success: false, message: digestMismatch(review.digest, opts.expectedDigest) }
    }

    const destDir = join(this.pluginDir, manifest.name)
    if (existsSync(destDir)) {
      return {
        success: false,
        message: `Plugin "${manifest.name}" is already installed`,
      }
    }

    // Copy plugin directory. A copy that dies halfway used to leave a partial
    // directory behind, and the `already installed` check above then made every
    // retry fail — a plugin that could never be installed until the user found
    // and deleted the wreckage by hand.
    try {
      mkdirSync(destDir, { recursive: true })
      this.copyDir(sourcePath, destDir)
    } catch (err) {
      rmSync(destDir, { recursive: true, force: true })
      const detail = err instanceof Error ? err.message : String(err)
      return { success: false, message: `Failed to copy plugin: ${detail}` }
    }

    const similarWarning = this.findSimilarWarning(manifest.name)
    this.plugins.push({
      name: manifest.name,
      version: manifest.version || '0.0.0',
      path: destDir,
      enabled: true,
      installedAt: new Date().toISOString(),
      source: sourcePath,
      license: review.license,
      digest: review.digest,
      capabilities: review.capabilities,
    })

    this.saveState()
    return {
      success: true,
      message:
        `Plugin "${manifest.name}" v${manifest.version} installed` +
        `\n${PLUGIN_TRUST_NOTE}` +
        (similarWarning ? `\n⚠ ${similarWarning}` : '') +
        warningsBlock(review.warnings),
    }
  }

  /** Validate npm package name against the npm spec. */
  private isValidPackageName(name: string): boolean {
    // npm package name regex: optional @scope/ + package name
    return /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name)
  }

  /**
   * Install a plugin from npm (e.g. `npm install <package>` into the plugins dir).
   * The npm package must export a valid plugin manifest at its root.
   */
  installFromNpm(
    packageName: string,
    opts: InstallOptions = {},
  ): { success: boolean; message: string } {
    if (!this.isValidPackageName(packageName)) {
      return { success: false, message: `Invalid package name: "${packageName}"` }
    }

    // Staging dir name derived from the npm package name (scope stripped). The
    // final directory is renamed to the manifest `name` once validated — the two
    // can differ (e.g. a scoped package whose manifest declares a shorter name).
    const stagingName = packageName.replace(/^@.+\//, '').replace(/^mipham-plugin-/, '')

    const stagingDir = join(this.pluginDir, stagingName)
    if (existsSync(stagingDir)) {
      return {
        success: false,
        message: `Plugin "${stagingName}" is already installed`,
      }
    }

    try {
      const { pkgDir, npmNote } = this.fetchNpmPackage(packageName, stagingDir)

      // npm installs the package into <stagingDir>/node_modules/<packageName>/ —
      // review there, then flatten it to the plugin dir root so its layout
      // matches `install(sourcePath)`. The digest is computed over the package's
      // own files (node_modules excluded), which is exactly what survives the
      // flattening below.
      const review = reviewPlugin(pkgDir, `npm:${packageName}`)
      if (review.errors.length > 0) {
        // Clean up on invalid plugin
        rmSync(stagingDir, { recursive: true, force: true })
        return { success: false, message: review.errors.join('; ') }
      }
      if (opts.expectedDigest && opts.expectedDigest !== review.digest) {
        rmSync(stagingDir, { recursive: true, force: true })
        return { success: false, message: digestMismatch(review.digest, opts.expectedDigest) }
      }

      this.copyDir(pkgDir, stagingDir)
      rmSync(join(stagingDir, 'node_modules'), { recursive: true, force: true })

      // Use the manifest `name` for the final directory + record + message so
      // they all agree (npm package name is only the staging key).
      const manifestName = review.manifest?.name || stagingName
      let destDir = stagingDir
      if (manifestName !== stagingName) {
        destDir = join(this.pluginDir, manifestName)
        if (existsSync(destDir)) {
          rmSync(stagingDir, { recursive: true, force: true })
          return { success: false, message: `Plugin "${manifestName}" is already installed` }
        }
        renameSync(stagingDir, destDir)
      }

      this.plugins.push({
        name: manifestName,
        version: review.manifest?.version || '0.0.0',
        path: destDir,
        enabled: true,
        installedAt: new Date().toISOString(),
        source: `npm:${packageName}`,
        license: review.license,
        digest: review.digest,
        capabilities: review.capabilities,
      })

      this.saveState()
      const similarWarning = this.findSimilarWarning(manifestName)
      return {
        success: true,
        message:
          `Plugin "${manifestName}" installed from npm` +
          `\n${PLUGIN_TRUST_NOTE}` +
          (npmNote ? `\n${npmNote}` : '') +
          (similarWarning ? `\n⚠ ${similarWarning}` : '') +
          warningsBlock(review.warnings),
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      // Clean up on failure
      try {
        rmSync(stagingDir, { recursive: true, force: true })
      } catch {
        /* ok */
      }
      return { success: false, message: `npm install failed: ${msg}` }
    }
  }

  /**
   * Download an npm package into a temporary directory and describe it — the
   * first phase of the npm review. Nothing is registered and the temporary
   * directory is removed; re-running with the returned digest downloads the
   * package again and refuses to finalise if the bytes differ.
   */
  reviewFromNpm(
    packageName: string,
  ): { success: true; review: PluginReview } | { success: false; message: string } {
    if (!this.isValidPackageName(packageName)) {
      return { success: false, message: `Invalid package name: "${packageName}"` }
    }
    const tempDir = mkdtempSync(join(tmpdir(), 'mipham-plugin-review-'))
    try {
      const { pkgDir } = this.fetchNpmPackage(packageName, tempDir)
      return { success: true, review: reviewPlugin(pkgDir, `npm:${packageName}`) }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return { success: false, message: `npm install failed: ${msg}` }
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  /**
   * Fetch a package into `stagingDir` and return its unpacked directory.
   *
   * `--ignore-scripts`: without it, installing a plugin runs that package's
   * preinstall/install/postinstall hooks as the current user — arbitrary
   * code execution from any npm package, reachable via `/install-plugin`.
   * A plugin only needs to *be* files on disk; it never needs a build step
   * of its own to be loaded from here. `spawnSync` (argv array, no
   * shell) keeps the command line independent of packageName, so package
   * name validation is not the only thing standing between us and a shell.
   *
   * `--registry`: name validation constrains the *top-level* name only —
   * every transitive dependency is resolved by npm from whatever registry
   * the user's config/env points at, so a hijacked `npm_config_registry` (or
   * an `.npmrc` in scope) gets to serve code that lands on this machine.
   * Pinning to an explicit HTTPS registry takes the environment out of the
   * resolver. The value is the npm default already declared in this repo's
   * registry chain (`src/shared/update.ts`), not a new literal. The flag is
   * honoured over npm config because command-line flags outrank it.
   * `spawnSync`, not `execFileSync`: the latter returns stdout only, so
   * whatever npm wrote to stderr on a *successful* install (deprecation
   * notices, funding warnings — the messages that explain what the user got)
   * was discarded. Non-zero exit keeps the old failure shape: the stderr is
   * the error message.
   */
  private fetchNpmPackage(
    packageName: string,
    stagingDir: string,
  ): { pkgDir: string; npmNote: string } {
    // Install the npm package into the staging directory
    mkdirSync(stagingDir, { recursive: true })

    // Create a minimal package.json so npm install works in a subdirectory.
    // Removed once npm is done: it is scaffolding, not part of the plugin, and
    // leaving it would make the installed tree differ from the reviewed digest.
    const scaffoldPath = join(stagingDir, 'package.json')
    writeFileSync(scaffoldPath, JSON.stringify({ private: true }, null, 2), 'utf-8')

    const npm = spawnSync(
      'npm',
      [
        'install',
        packageName,
        '--prefix',
        stagingDir,
        '--no-save',
        '--ignore-scripts',
        '--registry',
        'https://registry.npmjs.org',
      ],
      {
        encoding: 'utf-8',
        stdio: 'pipe',
        timeout: 60_000,
      },
    )
    if (npm.error) throw npm.error
    if (npm.status !== 0) {
      const detail = (npm.stderr || npm.stdout || '').trim()
      throw new Error(detail || `npm exited with status ${npm.status}`)
    }
    rmSync(scaffoldPath, { force: true })
    return {
      pkgDir: join(stagingDir, 'node_modules', packageName),
      npmNote: (npm.stderr || '').trim(),
    }
  }

  list(): InstalledPlugin[] {
    return [...this.plugins]
  }

  /**
   * Check if the new plugin name is similar to any existing installed plugin.
   * Warns about potential name squatting / confusion.
   * Returns a warning string or empty string.
   */
  private findSimilarWarning(newName: string): string {
    const existing = this.plugins.map((p) => p.name)
    const similar = existing.filter((name) => this.areNamesSimilar(newName, name))
    if (similar.length === 0) return ''
    return `Similar plugin${similar.length > 1 ? 's' : ''} already installed: ${similar.join(', ')}. Verify you trust this source.`
  }

  /**
   * Two names are "similar" if:
   * - One is a prefix of the other (e.g. "auth" vs "auth-pro")
   * - They differ by ≤ 2 characters (Levenshtein distance)
   */
  private areNamesSimilar(a: string, b: string): boolean {
    if (a === b) return false // exact match is handled by "already installed" check
    if (a.startsWith(b) || b.startsWith(a)) return true

    // Simple edit-distance approximation: count differing chars
    const maxLen = Math.max(a.length, b.length)
    let diffs = 0
    for (let i = 0; i < maxLen; i++) {
      if (a[i] !== b[i]) diffs++
      if (diffs > 2) return false
    }
    return diffs <= 2
  }

  /**
   * Register a cleanup callback that will be invoked when the named plugin is removed.
   * This allows the plugin loader to tear down hooks, agents, MCP connections, and tools.
   */
  onRemove(name: string, cleanup: () => void): void {
    this.cleanupCallbacks.set(name, cleanup)
  }

  remove(name: string): boolean {
    const plugin = this.plugins.find((p) => p.name === name)
    if (!plugin) return false

    // Run registered cleanup: disconnect MCP, unregister hooks/agents/tools
    const cleanup = this.cleanupCallbacks.get(name)
    if (cleanup) {
      try {
        cleanup()
      } catch {
        /* cleanup is best-effort */
      }
      this.cleanupCallbacks.delete(name)
    }

    try {
      rmSync(plugin.path, { recursive: true, force: true })
    } catch {
      // Directory may already be gone — that's fine
    }
    this.plugins = this.plugins.filter((p) => p.name !== name)
    this.saveState()
    return true
  }

  enable(name: string): boolean {
    const p = this.plugins.find((p) => p.name === name)
    if (!p) return false
    p.enabled = true
    this.saveState()
    return true
  }

  disable(name: string): boolean {
    const p = this.plugins.find((p) => p.name === name)
    if (!p) return false
    p.enabled = false
    this.saveState()
    return true
  }

  getEnabled(): InstalledPlugin[] {
    return this.plugins.filter((p) => p.enabled)
  }

  private copyDir(src: string, dest: string): void {
    mkdirSync(dest, { recursive: true })
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const srcPath = join(src, entry.name)
      const destPath = join(dest, entry.name)
      if (entry.isDirectory()) {
        this.copyDir(srcPath, destPath)
      } else {
        const content = readFileSync(srcPath)
        writeFileSync(destPath, content)
      }
    }
  }

  private loadState(): void {
    if (!existsSync(this.statePath)) {
      this.plugins = []
      return
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.statePath, 'utf-8'))
      // Parsing is not validating: `{}` / `null` / `"x"` are all valid JSON and
      // all make the readers below throw (`.find`/`.filter`/`.map` on a
      // non-array), so a file that is merely *shaped* wrong took down every
      // plugin command instead of starting empty.
      this.plugins = Array.isArray(parsed) ? (parsed as InstalledPlugin[]) : []
      if (!Array.isArray(parsed)) {
        this.quarantineState('Plugin state file is not a list;')
      }
    } catch (err) {
      this.plugins = []
      this.quarantineState(`Could not read plugin state (${this.statePath}): ${String(err)}.`)
    }
  }

  /**
   * Move an unusable `state.json` aside before continuing with an empty list.
   *
   * Warning alone is not enough: the next `saveState` persists `[]` over the
   * same path, so a file we could not read becomes a file whose records are
   * gone. Renaming keeps the bytes for hand recovery — and if the rename fails
   * the warning says so, because that is exactly the case where the next save
   * destroys the only copy.
   */
  private quarantineState(reason: string): void {
    const backup = `${this.statePath}.corrupt-${Date.now()}`
    try {
      renameSync(this.statePath, backup)
      this.loadWarning = `${reason} Moved to ${backup}; starting with an empty plugin list.`
    } catch (err) {
      this.loadWarning =
        `${reason} Could not move it aside (${String(err)}); starting with an empty ` +
        `plugin list — the next change overwrites ${this.statePath}.`
    }
  }

  private saveState(): void {
    // Was a bare writeFileSync: an interrupted write left unparseable JSON, and
    // `loadState` swallows that into `[]` ⇒ the installed-plugin list silently
    // vanished. Atomic write means a reader sees the old list or the new one.
    atomicWriteFileSync(this.statePath, JSON.stringify(this.plugins, null, 2) + '\n', {
      mode: 0o600,
    })
  }
}
