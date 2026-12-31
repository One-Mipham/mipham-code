import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { assemble } from './assemble'
import { loadBundle, loadProfile, type BundleLine } from './bundle'

export function dumpConfig(lines: BundleLine[]): string {
  return lines.map((l) => `${l.id}\t${l.kind}\t${JSON.stringify(l.config)}`).join('\n')
}

export type ProfileDumpResult = { ok: true; output: string } | { ok: false; error: string }

/**
 * Load and dump `~/.mipham/profiles/<profileName>.yml` from `dir`.
 *
 * A missing *implicit* default profile is an empty dump, not an error: profiles
 * are optional and a fresh install has no `~/.mipham/profiles/` directory, so
 * `mipham --dump-config` used to fail with exit 1 on every fresh machine. A
 * profile the user explicitly named must exist — a misspelled name says so
 * instead of silently dumping nothing.
 */
export function dumpProfileFromDir(
  profileName: string,
  dir: string,
  opts: { explicit?: boolean } = {},
): ProfileDumpResult {
  const profilePath = join(dir, `${profileName}.yml`)
  if (!existsSync(profilePath)) {
    if (opts.explicit) {
      return { ok: false, error: `Profile "${profileName}" not found at ${profilePath}` }
    }
    return { ok: true, output: '' }
  }
  const profile = loadProfile(profilePath)
  const resolveBundle = (name: string) => loadBundle(join(dir, `${name}.yml`))
  return { ok: true, output: dumpConfig(assemble(profile, resolveBundle)) }
}
