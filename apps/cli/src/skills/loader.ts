import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { SkillDefinition } from '../shared/index.ts'
import type { Skills } from './seam'
import { sanitizeSkillDescription, sanitizeSkillBody, checkSkillShadow } from './sanitizer.js'
import { BUNDLED_SKILLS, type BundledSkill } from './bundled-skills'
import { miphamHome } from '../core/paths.ts'
import type { SkillScope } from './trust'

interface FrontmatterResult {
  data: Record<string, unknown>
  content: string
}

export function parseFrontmatter(raw: string): FrontmatterResult {
  // Strip a leading UTF-8 BOM — otherwise `^---` never matches and a
  // BOM-prefixed file is silently treated as body text (effectively ignored).
  // Normalize CRLF too: a skill authored on Windows used to match none of the
  // `\n`-anchored fence below, so its `name`/`description` were dropped and the
  // whole file was read as body text (CC 2.1.333-097).
  const src = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const match = src.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!match) {
    return { data: {}, content: src }
  }
  // A plain scalar containing ": " (`description: Fix: a bug`) is invalid YAML:
  // the parser sees a second mapping colon. Strict parsing threw, the per-file
  // catch swallowed it, and the skill disappeared with no message. Frontmatter
  // is hand-written, so recover the top-level scalar keys line by line instead
  // of losing the whole file.
  let data: Record<string, unknown>
  try {
    const parsed = parseYaml(match[1] || '')
    data =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {}
  } catch {
    data = parseLooseFrontmatter(match[1] || '')
  }
  return { data, content: match[2] || '' }
}

/**
 * Last-resort reader for frontmatter that strict YAML rejects.
 *
 * Only top-level `key: scalar` pairs are recovered — nested maps and block
 * lists are lost. That is already better than dropping the skill, and it is
 * limited to files that would otherwise fail entirely.
 */
function parseLooseFrontmatter(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/)
    if (!m) continue
    let value = m[2]!.trim()
    if (!value) continue
    // Block scalars / flow collections are not recoverable this way.
    if (/^[|>[{&*!]/.test(value)) continue
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    out[m[1]!] = value
  }
  return out
}

/**
 * Skill names are interpolated verbatim into the `<system-reminder>` block and
 * used as the map key for the Skill tool. A name carrying control characters,
 * bidirectional/format controls, line separators, exotic spaces or angle
 * brackets can forge reminder lines or make the listing unreadable.
 *
 * Returns a short reason when the name is unusable, null when it is fine.
 * Callers reject rather than strip: a name the author did not choose is worse
 * than falling back to the path-derived name.
 */
export function invalidSkillNameReason(name: string): string | null {
  if (!name.trim()) return 'empty name'
  if (/[\p{Cc}\p{Cf}<>]/u.test(name)) return 'control, format or angle-bracket characters'
  if (/[\p{Zl}\p{Zp}]/u.test(name)) return 'line/paragraph separators'
  if (/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/u.test(name)) return 'non-ASCII spacing'
  return null
}

/**
 * The `<system-reminder>` catalog, rendered from a list rather than from the
 * loader's own map.
 *
 * Extracted for the session pin (`skills/pinned.ts`): a pinned view must render
 * the catalog it is actually serving, not the live loader's newer one. Two
 * copies of this formatter would drift, and the visible catalog is exactly where
 * such a drift changes what the model thinks it can call.
 */
export function buildSkillsReminder(
  skills: readonly SkillDefinition[],
  maxTokens: number = 5000,
  mode: 'full' | 'compact' | 'off' = 'full',
): string {
  if (mode === 'off') return ''

  const selected = skills.filter((s) => !s.disableModelInvocation)
  if (selected.length === 0) return ''

  const lines: string[] = [
    '<system-reminder>',
    'The following skills are available. Invoke via the Skill tool when relevant:',
  ]

  let tokenBudget = 0
  for (const skill of selected) {
    const safeDesc = sanitizeSkillDescription(skill.description, skill.type)
    const desc = mode === 'compact' ? truncateSkillDescription(safeDesc) : safeDesc
    const entry = `- ${skill.name}: ${desc}`
    const entryTokens = Math.ceil(entry.length / 4) + 1 // rough estimate
    if (tokenBudget + entryTokens > maxTokens) break

    lines.push(entry)
    tokenBudget += entryTokens
  }

  lines.push('</system-reminder>')
  return lines.join('\n')
}

export class SkillsLoader implements Skills {
  private skills = new Map<string, SkillDefinition>()
  /** File each loaded skill came from — so a name collision can name both sides. */
  private sources = new Map<string, string>()
  /** Which scope each skill was loaded under — what the trust tiers report. */
  private scopes = new Map<string, SkillScope>()
  /** Names held out of the catalog; every load path funnels through `tryLoadRaw`. */
  private quarantined: ReadonlySet<string> = new Set()
  private warnedQuarantined = new Set<string>()
  /** Paths this loader has scanned, with the type/scope they were loaded as — what `reload()` re-reads. */
  private scannedDirs = new Map<string, { type: 'standard' | 'mipham'; scope: SkillScope }>()

  loadBuiltin(basePath: string): void {
    // Load standard skills (*.SKILL.md)
    const standardDir = join(basePath, 'skills', 'standard')
    if (existsSync(standardDir)) {
      this.loadDirectory(standardDir, 'standard', 'builtin')
    }

    // Load mipham skills (*.mipham-skill.md)
    const miphamDir = join(basePath, 'skills', 'mipham')
    if (existsSync(miphamDir)) {
      this.loadDirectory(miphamDir, 'mipham', 'builtin')
    }
  }

  /**
   * Load the built-in skills shipped alongside the app.
   *
   * Resolves the app root from this module's own location (`import.meta.dirname`),
   * NOT the process working directory. `process.cwd()` points to wherever the user
   * launched `mipham` from, so a cwd-relative lookup would silently miss the bundled
   * skills in npm-global and compiled-binary installs.
   */
  loadBuiltinFromPackage(): void {
    // loader.ts lives at <app-root>/src/skills/loader.ts → app root is two levels up
    const appRoot = join(import.meta.dirname!, '..', '..')
    this.loadBuiltin(appRoot)
    // Fallback for the standalone binary: it has no skills/ on disk, so read
    // the embedded snapshot bundled at compile time instead.
    if (this.skills.size === 0) {
      this.loadEmbedded(BUNDLED_SKILLS)
    }
  }

  /** Load skills from an in-memory snapshot (the compiled-binary fallback). */
  loadEmbedded(entries: ReadonlyArray<BundledSkill>): void {
    for (const { type, raw } of entries) {
      this.tryLoadRaw(raw, type, `embedded:${type}`, 'builtin')
    }
  }

  loadExternal(paths: string[], scope: SkillScope = 'external'): void {
    for (const p of paths) {
      if (existsSync(p)) {
        const stat = statSync(p)
        if (stat.isDirectory()) {
          this.loadDirectory(p, 'standard', scope)
        } else if (stat.isFile()) {
          this.tryLoad(p, 'standard', scope)
          this.scannedDirs.set(p, { type: 'standard', scope })
        }
      }
    }
  }

  /**
   * Re-scan every directory/file this loader already read, and return the total
   * skill count.
   *
   * The Skill tool calls this once on a miss: a skill written **during** the
   * session (by the model itself, or by a command it ran) was invisible until a
   * restart or `/reload-skills`, and "not found" was the same answer whether the
   * name was wrong or the file was new. Rescanning only on a miss keeps the
   * happy path unchanged.
   */
  reload(): number {
    for (const [p, meta] of this.scannedDirs) {
      try {
        if (!existsSync(p)) continue
        if (statSync(p).isDirectory()) {
          this.loadDirectory(p, meta.type, meta.scope)
        } else {
          this.tryLoad(p, meta.type, meta.scope)
        }
      } catch {
        // A path that became unreadable is not a reload failure for the rest.
      }
    }
    return this.skills.size
  }

  /** Load a single skill file by path (used by Claude plugins: `skills/<name>/SKILL.md`). */
  loadSkillFile(path: string, type: 'standard' | 'mipham' = 'standard'): void {
    this.tryLoad(path, type, 'external')
  }

  get(name: string): SkillDefinition | undefined {
    return this.skills.get(name)
  }

  /** Scope a skill was loaded under (`undefined` for a name this loader never loaded). */
  scopeOf(name: string): SkillScope | undefined {
    return this.scopes.get(name)
  }

  /** File (or `embedded:<type>`) a skill was loaded from. */
  sourceOf(name: string): string | undefined {
    return this.sources.get(name)
  }

  /**
   * Hold (or release) names. Replaces the whole set: already-loaded skills
   * with a held name are dropped immediately, and future scans skip them. The
   * set comes from `~/.mipham/skills/.quarantine.json` — this class does not
   * read that file itself, so tests and the daemon can hand it their own.
   */
  setQuarantined(names: ReadonlySet<string>): number {
    this.quarantined = new Set(names)
    let removed = 0
    for (const name of names) {
      if (this.skills.delete(name)) removed++
      this.sources.delete(name)
      this.scopes.delete(name)
    }
    return removed
  }

  list(): SkillDefinition[] {
    return Array.from(this.skills.values())
  }

  listByType(type: 'standard' | 'mipham'): SkillDefinition[] {
    return Array.from(this.skills.values()).filter((s) => s.type === type)
  }

  has(name: string): boolean {
    return this.skills.has(name)
  }

  countByType(): { standard: number; mipham: number; total: number } {
    const all = this.list()
    return {
      standard: all.filter((s) => s.type === 'standard').length,
      mipham: all.filter((s) => s.type === 'mipham').length,
      total: all.length,
    }
  }

  getNamesByType(type: 'standard' | 'mipham'): string[] {
    return this.listByType(type).map((s) => s.name)
  }

  private loadDirectory(dir: string, type: 'standard' | 'mipham', scope: SkillScope): void {
    this.scannedDirs.set(dir, { type, scope })
    try {
      // Two skill folders with the same declared name resolve last-one-wins.
      // Directory order is filesystem-dependent, so which one wins changed from
      // session to session; sort first so the documented precedence is stable
      // (CC 2.1.333-130).
      const entries = [...readdirSync(dir)].sort()
      for (const entry of entries) {
        const fullPath = join(dir, entry)
        const isSkillFile = entry.endsWith('.SKILL.md') || entry.endsWith('.mipham-skill.md')

        if (isSkillFile) {
          this.tryLoad(fullPath, type, scope)
        }
      }
    } catch {
      // skip unreadable
    }
  }

  private tryLoad(path: string, type: 'standard' | 'mipham', scope: SkillScope): void {
    try {
      const raw = readFileSync(path, 'utf-8')
      this.tryLoadRaw(raw, type, path, scope)
    } catch {
      // skip unparseable
    }
  }

  private tryLoadRaw(
    raw: string,
    type: 'standard' | 'mipham',
    sourceName: string,
    scope: SkillScope,
  ): void {
    try {
      const { data, content } = parseFrontmatter(raw)

      // `description: [a, b]` (a YAML list) is a legal frontmatter value but not
      // a string. Casting it and letting `sanitizeSkillDescription` call
      // `.replace` on it threw inside the per-file try/catch, which swallowed the
      // error — the skill vanished with no message. Only a string counts; say so
      // instead of dropping it silently.
      // `description: 3000` is a bare number; coerce it rather than dropping what
      // the author wrote (CC 2.1.47-028). A list/object cannot be a description.
      const descriptionValue = data.description
      const rawDescription =
        typeof descriptionValue === 'string'
          ? descriptionValue
          : typeof descriptionValue === 'number' || typeof descriptionValue === 'boolean'
            ? String(descriptionValue)
            : ''
      if (
        descriptionValue !== undefined &&
        typeof descriptionValue !== 'string' &&
        typeof descriptionValue !== 'number' &&
        typeof descriptionValue !== 'boolean'
      ) {
        process.stderr.write(
          `⚠️  Skill at ${sourceName}: frontmatter description is not a string — ignored.\n`,
        )
      }
      const rawBody = content.trim() || undefined

      // Name gate (see `invalidSkillNameReason`). A declared name that fails is
      // ignored in favour of the path-derived one; if that fails too the skill
      // is skipped. Only a string counts — `name: 42` is a malformed declaration,
      // not a name.
      const declaredName = typeof data.name === 'string' ? data.name.trim() : ''
      let skillName = ''
      if (declaredName) {
        const reason = invalidSkillNameReason(declaredName)
        if (reason) {
          process.stderr.write(
            `⚠️  Skill at ${sourceName}: frontmatter name rejected (${reason}) — using the path-derived name.\n`,
          )
        } else {
          skillName = declaredName
        }
      }
      if (!skillName) {
        skillName = this.nameFromPath(sourceName)
        const reason = invalidSkillNameReason(skillName)
        if (reason) {
          process.stderr.write(
            `⚠️  Skill at ${sourceName}: path-derived name rejected (${reason}) — skipped.\n`,
          )
          return
        }
      }

      // ── Quarantine: held names never enter the catalog ──
      if (this.quarantined.has(skillName)) {
        if (!this.warnedQuarantined.has(skillName)) {
          this.warnedQuarantined.add(skillName)
          process.stderr.write(
            `⚠️  Skill "${skillName}" is quarantined — skipped. Release it with /skill-doctor --unquarantine ${skillName}.\n`,
          )
        }
        return
      }

      // ── Safety: check for command/MCP shadowing ──
      const shadowCheck = checkSkillShadow(skillName, rawDescription)
      if (shadowCheck.shadowed) {
        process.stderr.write(
          `⚠️  Skill "${skillName}" shadows ${shadowCheck.conflictType} "${shadowCheck.conflictsWith}" — skipped for safety. Rename the skill and reload.\n`,
        )
        return
      }

      // ── Safety: sanitize description ──
      const description = sanitizeSkillDescription(
        rawDescription,
        type === 'mipham' ? undefined : type,
      )

      // ── Safety: sanitize body ──
      let body: string | undefined
      if (rawBody) {
        const bodyResult = sanitizeSkillBody(rawBody)
        body = bodyResult.text
        if (bodyResult.warnings.length > 0) {
          process.stderr.write(
            `⚠️  Skill "${skillName}" body sanitized: ${bodyResult.warnings.join('; ')}\n`,
          )
        }
      }

      const skill: SkillDefinition = {
        name: skillName,
        description,
        version: (data.version as string) || '0.1.0',
        type,
        body,
        tools: data.tools as SkillDefinition['tools'],
        hooks: parseSkillHooks(data.hooks, skillName),
        prompts: data.prompts as SkillDefinition['prompts'],
        // NEW: frontmatter fields for fork/auto-trigger support
        context: data.context as string | undefined,
        model: data.model as string | undefined,
        allowedTools: data['allowed-tools'] as string[] | undefined,
        disableModelInvocation: data['disable-model-invocation'] as boolean | undefined,
        requiresBins: data['requires-bins'] as string[] | undefined,
      }

      // Two files declaring the same name is a silent last-one-wins race: the
      // user edits the shadowed file, reloads, and sees no effect. Say which file
      // won and which one it displaced. Re-loading the **same** path (what
      // `/reload-skills` does, into this same loader) is not a collision.
      const previousSource = this.sources.get(skill.name)
      if (previousSource !== undefined && previousSource !== sourceName) {
        process.stderr.write(
          `⚠️  Skill "${skill.name}" from ${sourceName} replaces the one loaded from ` +
            `${previousSource} — the later file wins; rename one of them.\n`,
        )
      }
      this.skills.set(skill.name, skill)
      this.sources.set(skill.name, sourceName)
      this.scopes.set(skill.name, scope)
    } catch (err) {
      // Never drop a skill silently: to the user a skill that vanished and a
      // skill that was never installed look identical, and the frontmatter is
      // hand-written (CC 2.1.69-068 / 2.1.47-028).
      const detail = err instanceof Error ? err.message : String(err)
      process.stderr.write(
        `⚠️  Skill at ${sourceName}: could not be loaded — skipped (${detail.split('\n')[0]})\n`,
      )
    }
  }

  /**
   * Build the system-reminder block listing every skill the AI may invoke via
   * the Skill tool. A single full listing keeps the whole catalog discoverable:
   * at session start there is no query to match against, so a keyword "recall"
   * would silently hide most skills. Capped at `maxTokens` to stay bounded.
   *
   * `mode` controls the startup token budget:
   * - `full` (default): name + full description
   * - `compact`: name + description collapsed to one short line
   * - `off`: no reminder at all
   */
  buildSystemReminder(maxTokens: number = 5000, mode: 'full' | 'compact' | 'off' = 'full'): string {
    return buildSkillsReminder(this.list(), maxTokens, mode)
  }

  /** Whether a name is currently held out of the catalog (quarantine). */
  isQuarantined(name: string): boolean {
    return this.quarantined.has(name)
  }

  /** Load skills from ~/.mipham/skills/ (user home directory). */
  loadUserSkills(): void {
    const userSkillsPath = miphamHome('skills')
    this.loadExternal([userSkillsPath], 'user')
  }

  /**
   * Load skills from `<base>/.mipham/skills/` — the project scope.
   *
   * This path is what the product tells users to use: `/project` ("Create a
   * .SKILL.md file in .mipham/skills/"), the Skill tool's not-found message, and
   * `loop-scaffold` (which creates `.mipham/skills/<domain>/`). Until now nothing
   * scanned it, so a skill written exactly where the instructions said was never
   * loaded and `/reload-skills` reported an unchanged count.
   *
   * One level of subdirectories is scanned on purpose: the scaffold's layout is
   * `<domain>/<name>.SKILL.md`, and the Claude-plugin shape is
   * `<name>/SKILL.md`. Symlinked directories are skipped — following them can
   * loop, and the flat `loadDirectory` deliberately does not recurse for the
   * same reason.
   */
  loadProjectSkills(basePath: string = process.cwd()): void {
    const projectDir = join(basePath, '.mipham', 'skills')
    if (!existsSync(projectDir)) return
    this.loadDirectory(projectDir, 'standard', 'project')
    try {
      for (const entry of readdirSync(projectDir, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.isSymbolicLink()) {
          this.loadDirectory(join(projectDir, entry.name), 'standard', 'project')
        }
      }
    } catch {
      // Unreadable directory: the flat scan above already ran.
    }
  }

  private nameFromPath(path: string): string {
    const parts = path.split('/').filter(Boolean)
    const base = parts.pop() ?? ''
    // `foo.SKILL.md` / `foo.mipham-skill.md` — the file name carries the skill.
    const stem = base.replace(/\.md$/i, '').replace(/\.(SKILL|mipham-skill)$/i, '')
    if (stem && stem !== 'SKILL' && stem !== 'mipham-skill') return stem
    // Directory layout (`skills/<name>/SKILL.md`, the Claude-plugin shape). Every
    // one of these files is literally named `SKILL.md`, so the file name names
    // nothing — they all collide on one key and the last loaded silently wins.
    // The folder is the name. Skip the `skills` bucket itself so a flat
    // `skills/SKILL.md` falls through to the plugin directory above it.
    let dir = parts.pop()
    while (dir === 'skills') dir = parts.pop()
    return dir || base
  }
}

/**
 * 只接受**真带 handler** 的技能钩子。
 *
 * YAML 里没有闭包，所以技能 frontmatter 写的 `hooks:` 到这一步只是数据，`handler`
 * 恒为 `undefined`（`as` 断言把类型骗过去了）。原样注册的后果不是「钩子不生效」，
 * 是**每一个工具调用都被拒**：`runHooks` 调 `undefined(ctx)` 抛 TypeError，而
 * PreToolUse 的守卫是 fail-closed —— 引擎把它读成「守卫答不出来」，于是整场会话
 * 的每一次工具调用都返回拒绝。插件路径交进来的钩子带真 handler，照常放行。
 */
function parseSkillHooks(raw: unknown, skillName: string): SkillDefinition['hooks'] {
  if (!Array.isArray(raw)) return undefined

  const accepted: SkillDefinition['hooks'] = []
  for (const entry of raw) {
    const handler = (entry as { handler?: unknown } | null)?.handler
    if (typeof handler === 'function') {
      accepted.push({
        ...(entry as object),
        source: skillName,
      } as NonNullable<SkillDefinition['hooks']>[number])
      continue
    }
    process.stderr.write(
      `⚠️  Skill "${skillName}": a hook entry has no handler (frontmatter cannot carry ` +
        `functions) — ignored. Declare the hook in settings.json instead.\n`,
    )
  }
  return accepted.length > 0 ? accepted : undefined
}

const COMPACT_DESC_MAX_CHARS = 80

/**
 * Collapse a description to a single short line.
 *
 * Used both by the compact system reminder and by the human-facing `/skills`
 * listing: skill descriptions are written for the *model* and are often
 * several paragraphs of instructions. Pasting that into a terminal listing
 * turns three skills into a screenful; the first line + an ellipsis is the
 * honest short form (there is no separate short-description field to read).
 */
export function truncateSkillDescription(desc: string): string {
  const firstLine = desc.split('\n')[0]?.trim() ?? ''
  return firstLine.length > COMPACT_DESC_MAX_CHARS
    ? firstLine.slice(0, COMPACT_DESC_MAX_CHARS) + '…'
    : firstLine
}
