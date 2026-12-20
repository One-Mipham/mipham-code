import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseFrontmatter } from '../skills/loader'

/**
 * Claude plugin slash commands (`commands/*.md`).
 *
 * Claude commands are markdown prompts with optional YAML frontmatter
 * (`description`, `argument-hint`). A plugin can add commands under its
 * `commands/` directory and/or point at them via the manifest `commands` field.
 * Mipham Code has no file-backed slash commands of its own, so these map onto
 * the dynamic command registry in `ui/commands.ts` rather than a new parser
 * layer: `/china-comps 688059 002008` expands the prompt and forwards it to AI.
 */

export interface ClaudeCommand {
  /** Bare command name without the leading slash (`china-comps`, `dir:sub`). */
  name: string
  plugin: string
  description: string
  argumentHint?: string
  /** Markdown body with frontmatter stripped and `${CLAUDE_PLUGIN_ROOT}` expanded. */
  content: string
  sourcePath: string
}

/** Expand `${CLAUDE_PLUGIN_ROOT}` (Claude's plugin-root placeholder). */
export function expandPluginRoot(value: string, pluginRoot: string): string {
  return value.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot)
}

function collectMarkdownFiles(root: string): string[] {
  const files: string[] = []
  let stats: ReturnType<typeof statSync>
  try {
    if (!existsSync(root)) return files
    stats = statSync(root)
  } catch {
    return files
  }
  if (stats.isFile()) return root.toLowerCase().endsWith('.md') ? [root] : []

  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) files.push(full)
    }
  }
  walk(root)
  return files
}

function commandNameFor(file: string, baseDir: string): string {
  const rel = relative(baseDir, file)
  return rel.replace(/\.md$/i, '').split(sep).filter(Boolean).join(':').toLowerCase()
}

/**
 * Resolve every command markdown file a Claude plugin declares.
 *
 * Sources: the conventional `commands/` directory, plus any path in the
 * manifest `commands` field (a file or directory, string or array). Paths are
 * resolved from the plugin root and deduplicated, so listing `./commands` in
 * the manifest does not load the directory twice.
 */
export function resolveClaudeCommandFiles(
  dir: string,
  manifest?: Record<string, unknown>,
): Array<{ file: string; name: string }> {
  const out: Array<{ file: string; name: string }> = []
  const seen = new Set<string>()

  const addPath = (target: string): void => {
    let stats: ReturnType<typeof statSync>
    try {
      if (!existsSync(target)) return
      stats = statSync(target)
    } catch {
      return
    }
    const baseDir = stats.isDirectory() ? target : resolve(target, '..')
    for (const file of collectMarkdownFiles(target)) {
      const canonical = resolve(file)
      if (seen.has(canonical)) continue
      seen.add(canonical)
      out.push({ file, name: commandNameFor(file, baseDir) })
    }
  }

  addPath(join(dir, 'commands'))

  const declared = manifest?.commands
  const paths =
    typeof declared === 'string'
      ? [declared]
      : Array.isArray(declared)
        ? declared.filter((entry): entry is string => typeof entry === 'string')
        : []
  for (const entry of paths) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const expanded = expandPluginRoot(trimmed, dir)
    addPath(isAbsolute(expanded) ? expanded : resolve(dir, expanded))
  }

  return out.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file))
}

const COMMAND_NAME_RE = /^[a-z0-9][a-z0-9:_-]*$/

/** Read and parse a Claude plugin's command markdown files. */
export function loadClaudeCommands(
  dir: string,
  pluginName: string,
  manifest?: Record<string, unknown>,
): ClaudeCommand[] {
  const commands: ClaudeCommand[] = []
  for (const { file, name } of resolveClaudeCommandFiles(dir, manifest)) {
    if (!COMMAND_NAME_RE.test(name)) {
      process.stderr.write(
        `[plugin] "${pluginName}": skipping command ${file} — invalid command name "${name}"\n`,
      )
      continue
    }
    let raw: string
    try {
      raw = readFileSync(file, 'utf-8')
    } catch (err) {
      process.stderr.write(
        `[plugin] "${pluginName}": could not read command ${file} — skipped: ${String(err)}\n`,
      )
      continue
    }
    const { data, content } = parseFrontmatter(raw)
    const expanded = expandPluginRoot(content, dir).trim()
    if (!expanded) {
      process.stderr.write(
        `[plugin] "${pluginName}": command ${file} has an empty body — skipped\n`,
      )
      continue
    }
    const description = typeof data.description === 'string' ? data.description.trim() : ''
    const hintValue = data['argument-hint']
    const argumentHint = typeof hintValue === 'string' ? hintValue.trim() : undefined
    commands.push({
      name,
      plugin: pluginName,
      description,
      ...(argumentHint ? { argumentHint } : {}),
      content: expanded,
      sourcePath: file,
    })
  }
  return commands
}

const PLACEHOLDER_RE = /\$ARGUMENTS\b|\$([1-9][0-9]*)/g

/**
 * Expand a command prompt for one invocation.
 *
 * `$ARGUMENTS` receives the whole argument string, `$1`..`$n` the positional
 * arguments. A command that names no placeholder gets its arguments appended
 * (Claude command semantics) instead of silently dropping them.
 */
export function expandClaudeCommand(command: ClaudeCommand, args: string[]): string {
  const joined = args.join(' ')
  let sawPlaceholder = false
  const rendered = command.content.replace(
    PLACEHOLDER_RE,
    (_match: string, index: string | undefined) => {
      sawPlaceholder = true
      if (index === undefined) return joined
      const position = Number(index) - 1
      return position >= 0 && position < args.length ? args[position]! : ''
    },
  )
  if (sawPlaceholder || args.length === 0) return rendered
  return `${rendered.trimEnd()}\n\nARGUMENTS: ${joined}`
}

// ── Dynamic command registry ─────────────────────────────────────────────

const commands = new Map<string, ClaudeCommand>()
const byPlugin = new Map<string, Set<string>>()
let reserved = new Set<string>()

/**
 * Names the built-in registry owns. The built-in commands register themselves
 * at module load and call this so a plugin cannot shadow `/help` (or any other
 * core command) with its markdown prompt.
 */
export function setReservedCommandNames(names: Iterable<string>): void {
  reserved = new Set(names)
}

function keyOf(name: string): string {
  return name.startsWith('/') ? name : `/${name}`
}

export function getClaudeCommand(name: string): ClaudeCommand | undefined {
  return commands.get(keyOf(name))
}

export function listClaudeCommands(): ClaudeCommand[] {
  return [...commands.values()].sort((a, b) => `/${a.name}`.localeCompare(`/${b.name}`))
}

export function registerClaudeCommands(
  plugin: string,
  list: ClaudeCommand[],
): { registered: string[]; skipped: string[] } {
  unregisterClaudeCommands(plugin)
  const owned = new Set<string>()
  const registered: string[] = []
  const skipped: string[] = []
  for (const command of list) {
    const key = keyOf(command.name)
    if (reserved.has(key)) {
      skipped.push(key)
      process.stderr.write(
        `[plugin] "${plugin}": command ${key} skipped — a built-in command already uses that name\n`,
      )
      continue
    }
    const existing = commands.get(key)
    if (existing && existing.plugin !== plugin) {
      skipped.push(key)
      process.stderr.write(
        `[plugin] "${plugin}": command ${key} skipped — already provided by plugin "${existing.plugin}"\n`,
      )
      continue
    }
    commands.set(key, command)
    owned.add(key)
    registered.push(key)
  }
  byPlugin.set(plugin, owned)
  return { registered, skipped }
}

export function unregisterClaudeCommands(plugin: string): void {
  const owned = byPlugin.get(plugin)
  if (!owned) return
  for (const key of owned) {
    if (commands.get(key)?.plugin === plugin) commands.delete(key)
  }
  byPlugin.delete(plugin)
}

/** Drop every plugin command (used by `/reload-plugins` before reloading). */
export function clearClaudeCommands(): void {
  commands.clear()
  byPlugin.clear()
}
