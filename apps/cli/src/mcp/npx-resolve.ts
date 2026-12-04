import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

/**
 * Resolve a package-manager MCP launch to an absolute bin when the package is
 * already materialised in the npx cache.
 *
 * The launch itself is cheap (`spawn('npx')` returns at once); the cost is npm
 * asking the registry again on every start, and it lands entirely inside the
 * handshake budget. Once the package is in `~/.npm/_npx`, the same server can
 * be started with `node <bin>` and the budget stops paying for resolution.
 *
 * This module never decides the trust level of a package — the user already
 * asked the package manager to run it. It only reuses what that manager has
 * already materialised, and refuses to guess when the package exposes more
 * than one bin.
 */

const PACKAGE_MANAGER_COMMANDS = new Set(['npx', 'npm', 'pnpm', 'yarn', 'bunx'])
const SUBCOMMANDS = new Set(['exec', 'x', 'dlx', 'run', 'run-script'])
/** Package managers this module can warm through `npm exec`. */
const NPM_FAMILY = new Set(['npx', 'npm'])

export interface PackageManagerLaunch {
  pm: string
  spec: string
  /** Arguments that belong to the server, not to the package manager. */
  extraArgs: string[]
}

export function parsePackageManagerLaunch(
  command: string | undefined,
  args: string[] = [],
): PackageManagerLaunch | undefined {
  if (!command) return undefined
  const pm = basename(command)
    .replace(/\.(cmd|exe|ps1)$/i, '')
    .toLowerCase()
  if (!PACKAGE_MANAGER_COMMANDS.has(pm)) return undefined
  let spec: string | undefined
  let specIndex = -1
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') break
    if (a.startsWith('-')) continue
    if (SUBCOMMANDS.has(a)) continue
    spec = a
    specIndex = i
    break
  }
  if (!spec) return undefined
  let extra = args.slice(specIndex + 1)
  if (extra[0] === '--') extra = extra.slice(1)
  return { pm, spec, extraArgs: extra }
}

export interface SplitSpec {
  name: string
  version?: string
}

/** `@scope/pkg@1.2.3` → name `@scope/pkg`, version `1.2.3`. */
export function splitPackageSpec(spec: string): SplitSpec {
  const at = spec.lastIndexOf('@')
  if (at > 0) return { name: spec.slice(0, at), version: spec.slice(at + 1) }
  return { name: spec }
}

export interface NpxResolution {
  packageName: string
  version: string
  binPath: string
}

export interface ResolveOptions {
  cacheRoot?: string
}

function cacheRootOf(opts: ResolveOptions = {}): string {
  return opts.cacheRoot ?? process.env.MIPHAM_NPX_CACHE_DIR ?? join(homedir(), '.npm', '_npx')
}

function pickBin(binField: unknown, packageDir: string, packageName: string): string | undefined {
  let rel: string | undefined
  if (typeof binField === 'string') rel = binField
  else if (binField && typeof binField === 'object') {
    const entries = Object.entries(binField as Record<string, string>)
    if (entries.length === 1) rel = entries[0]![1]
    else {
      // Several bins: only accept the one named after the package (the shape
      // `npx <pkg>` would run). Anything else is a guess we refuse to make.
      const wanted = basename(packageName).toLowerCase()
      const match = entries.filter(([k]) => k.toLowerCase() === wanted)
      if (match.length === 1) rel = match[0]![1]
    }
  }
  if (!rel) return undefined
  const abs = join(packageDir, rel)
  return existsSync(abs) && isNodeRunnable(abs) ? abs : undefined
}

/**
 * `node <bin>` is only a valid replacement for the package manager when the
 * bin is a JS script. A shell or native binary would fail under node, so the
 * launch stays on npx instead of trading a timeout for a crash.
 */
function isNodeRunnable(abs: string): boolean {
  if (/\.[cm]?js$/i.test(abs)) return true
  try {
    const firstLine = readFileSync(abs).subarray(0, 128).toString('utf-8').split('\n')[0] ?? ''
    return firstLine.startsWith('#!') && /\bnode\b/.test(firstLine)
  } catch {
    return false
  }
}

/**
 * Find a cached copy of `spec` under the npx cache root. Exact versions must
 * match; `@latest` and a bare name accept whatever is cached. Newest cache
 * directory wins when several match.
 */
export function resolveFromNpxCache(
  spec: string,
  opts: ResolveOptions = {},
): NpxResolution | undefined {
  const { name, version } = splitPackageSpec(spec)
  const root = cacheRootOf(opts)
  if (!existsSync(root)) return undefined
  let best: { res: NpxResolution; mtime: number } | undefined
  for (const entry of readdirSync(root)) {
    const packageDir = join(root, entry, 'node_modules', name)
    const manifest = join(packageDir, 'package.json')
    if (!existsSync(manifest)) continue
    try {
      const parsed = JSON.parse(readFileSync(manifest, 'utf-8')) as {
        name?: string
        version?: string
        bin?: unknown
      }
      if (parsed.name !== name) continue
      if (version && version !== 'latest' && parsed.version !== version) continue
      const binPath = pickBin(parsed.bin, packageDir, name)
      if (!binPath) continue
      const mtime = statSync(manifest).mtimeMs
      if (!best || mtime > best.mtime) {
        best = {
          res: { packageName: name, version: parsed.version ?? 'unknown', binPath },
          mtime,
        }
      }
    } catch {
      // A half-written cache entry is not a candidate; the next one may be.
    }
  }
  return best?.res
}

export interface LaunchPlan {
  command?: string
  args?: string[]
  /** Set when the launch was rewritten to a cached bin. */
  resolved?: NpxResolution
  /** Set when the launch stayed on the package manager and a warm-up is useful. */
  warmSpec?: string
}

/**
 * Decide how to start a stdio server. A cache hit becomes
 * `node <resolved bin> <server args>`; everything else is left untouched.
 */
export function planServerLaunch(
  config: { command?: string; args?: string[] },
  opts: ResolveOptions = {},
): LaunchPlan {
  const parsed = parsePackageManagerLaunch(config.command, config.args ?? [])
  if (!parsed) return { command: config.command, args: config.args }
  if (NPM_FAMILY.has(parsed.pm)) {
    const resolved = resolveFromNpxCache(parsed.spec, opts)
    if (resolved) {
      return {
        command: process.execPath,
        args: [resolved.binPath, ...parsed.extraArgs],
        resolved,
      }
    }
    return { command: config.command, args: config.args, warmSpec: parsed.spec }
  }
  return { command: config.command, args: config.args }
}

export interface WarmOptions extends ResolveOptions {
  /** Injected for tests; resolves when the package manager exits. */
  exec?: (command: string, args: string[]) => Promise<unknown>
}

function defaultExec(command: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      // The warm-up is deliberately patient: it runs in the background and is
      // not on any handshake budget. It must not hold the CLI open either.
      { timeout: 10 * 60_000, env: process.env, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(err)
        else resolve({ stdout, stderr })
      },
    ).unref?.()
  })
}

/**
 * Materialise `spec` into the npx cache without starting the server: npm
 * resolves the package, then runs a no-op. The answer comes from the cache
 * itself, not the exit code, so a partial install is not reported as success.
 */
export async function warmNpxCache(spec: string, opts: WarmOptions = {}): Promise<boolean> {
  const exec = opts.exec ?? defaultExec
  try {
    await exec('npm', ['exec', '--yes', `--package=${spec}`, '--', 'node', '-e', 'process.exit(0)'])
  } catch {
    return false
  }
  return resolveFromNpxCache(spec, opts) !== undefined
}
