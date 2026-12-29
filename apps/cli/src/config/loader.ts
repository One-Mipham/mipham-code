import { existsSync, copyFileSync, mkdirSync, readdirSync, unlinkSync, chmodSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { isRegularFile, readRegularFileSync } from '../shared/regular-file'
import type {
  MiphamConfig,
  ProviderConfig,
  McpServerConfig,
  InferenceHookConfig,
  CredentialMaskingConfig,
  BackgroundAgentConfig,
  CrossSessionConfig,
  PermissionRestrictions,
  SandboxMode,
} from '../shared/index.ts'
import {
  DEFAULT_CONFIG,
  DEFAULT_INFERENCE_HOOK_CONFIG,
  DEFAULT_CREDENTIAL_MASKING_CONFIG,
  DEFAULT_BACKGROUND_AGENT_CONFIG,
  DEFAULT_CROSS_SESSION_CONFIG,
} from './defaults'
import { getCredentialKey, encryptApiKey, decryptApiKey, ENC_PREFIX } from './credential-crypto'
import type { SettingsHooks } from '../core/hooks-config'
import { wideningForbiddenEntries } from '../core/permission-config'
import { miphamHome } from '../core/paths.ts'
import { parseSandboxMode } from '../security/sandbox'
import { MIPHAM_DIR } from '../shared/constants.ts'

const MIPHAM_HOME = miphamHome()
const BACKUP_PREFIX = 'config.backup-'

/**
 * Parse a YAML config file safely. Returns null on any error (missing file, bad syntax, etc).
 * Prints a warning to stderr so the user knows something is wrong.
 */
function safeParseYaml(path: string, label: string): Partial<MiphamConfig> | null {
  try {
    if (!existsSync(path)) return null
    // `existsSync` 先过一遍只为「缺席不吭声」；真正决定读不读的是**文件类型**
    // —— FIFO 上 `readFileSync` 会阻塞到有写者出现，那次挂死没有报错也没有
    // 计时器救得回来（见 shared/regular-file.ts）。
    const raw = readRegularFileSync(path)
    if (raw === null) {
      process.stderr.write(
        `⚠ Mipham Code: ${label} (${path}) is not a readable regular file — ignoring it.\n`,
      )
      return null
    }
    // An empty document (0 bytes, or whitespace) parses to `null` — the same
    // value a broken file yields. Reading it as corruption sent the loader down
    // the backup-restore path and warned on every start, even though "empty" is
    // exactly what `: > config.yml` leaves behind. Absent and empty mean the
    // same thing here: nothing to apply, nothing to recover (318-044).
    if (raw.trim() === '') return {}
    return parseYaml(raw) as Partial<MiphamConfig>
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`⚠ Mipham Code: failed to parse ${label} (${path}): ${msg}\n`)
    return null
  }
}

/**
 * Sandbox mode from the **user-level** config only.
 *
 * Reading it from the project layer would let a cloned repository switch the
 * sandbox off — the same reason telemetry consent cannot be granted by a
 * project. `homeDir` is a test seam.
 */
export function loadSandboxMode(homeDir: string = MIPHAM_HOME): SandboxMode {
  const path = join(homeDir, 'config.yml')
  const parsed = safeParseYaml(path, 'config') as Record<string, unknown> | null
  if (parsed === null || parsed.sandbox === undefined) return 'off'
  const mode = parseSandboxMode(parsed.sandbox)
  if (mode === null) {
    process.stderr.write(
      `⚠ Mipham Code: unknown sandbox mode in ${path}: ${JSON.stringify(parsed.sandbox)} — using "off".\n`,
    )
    return 'off'
  }
  return mode
}

/**
 * Deep-merge providers: for each provider in the user config, only override
 * the fields the user explicitly set (apiKey, baseUrl). All other fields
 * (name, protocol, models, status) come from the base defaults.
 *
 * This prevents users from accidentally losing model definitions when they
 * only want to set their API key.
 */
function mergeProviders(
  baseProviders: ProviderConfig[],
  overrideProviders: ProviderConfig[],
  allowBaseUrlOverride: boolean,
): ProviderConfig[] {
  const merged = [...baseProviders]

  for (const op of overrideProviders) {
    // This array comes straight out of hand-written YAML: an entry can be
    // `null`, or a bare scalar (iterating `providers: nope` yields its
    // characters). Neither is a provider config, and neither should reach the
    // field reads below.
    if (!op || typeof op !== 'object') continue

    // A non-string `apiKey` (a number, a list, a nested map) is not a secret.
    // It reads as "no key" — the same invariant getProviderApiKey enforces —
    // rather than reaching a `.startsWith` and taking the whole CLI down.
    const apiKey = typeof op.apiKey === 'string' ? op.apiKey : undefined

    const idx = merged.findIndex((bp) => bp.id === op.id)
    if (idx === -1) {
      // Provider not in defaults — add it wholesale (custom provider)
      merged.push(apiKey === undefined ? op : { ...op, apiKey })
      continue
    }

    // Merge: user overrides only the fields they provide
    const base = merged[idx]!
    merged[idx] = {
      id: base.id,
      name: op.name || base.name,
      protocol: op.protocol || base.protocol,
      // baseUrl is a routing field — it decides where the user's API key is
      // sent, so only trusted (user-level) config may override it. Untrusted
      // (project-level) config cannot redirect a built-in provider's traffic.
      baseUrl: allowBaseUrlOverride ? (op.baseUrl ?? base.baseUrl) : base.baseUrl,
      apiKey: apiKey ?? base.apiKey,
      models: op.models?.length ? op.models : base.models,
      status: op.status ?? base.status,
    }
  }

  return merged
}

/** Context window assumed for a hand-written model that does not declare one. */
const DEFAULT_CONTEXT_WINDOW = 128_000

/**
 * Ensure every configured model carries a usable `contextWindow`.
 *
 * `ModelInfo.contextWindow` is required in TypeScript but nothing checks the
 * YAML at runtime, and a user-defined provider's `models` reach the registry
 * exactly as written. A model that is found but lacks the field produces
 * `undefined` at `index.tsx`'s `activeModel.contextWindow` — and that becomes
 * `ContextManager.maxTokens`. `needsCompaction()` then compares tokens against
 * `NaN` and is **permanently false**: auto-compaction never runs, and the first
 * sign of trouble is the provider rejecting an oversized request.
 *
 * The fallback is the same 128K `index.tsx` uses for an unknown model. Warn
 * once per model: the whole defect is that this was silent. A value that is
 * present but not a positive finite number (0, negative, a quoted string) is
 * equally unusable and gets the same treatment.
 *
 * Runs on the final provider list — not on an override as it is merged — so a
 * custom provider added wholesale is covered by the same check.
 */
function normalizeModelContextWindows(providers: ProviderConfig[]): void {
  for (const provider of providers) {
    if (!provider || !Array.isArray(provider.models)) continue
    for (const model of provider.models) {
      if (!model || typeof model !== 'object') continue
      const window = model.contextWindow
      if (typeof window === 'number' && Number.isFinite(window) && window > 0) continue
      model.contextWindow = DEFAULT_CONTEXT_WINDOW
      process.stderr.write(
        `⚠ Mipham Code: model "${model.id ?? '<unnamed>'}" (provider "${provider.id}") ` +
          `has no usable contextWindow — assuming 128K.\n`,
      )
    }
  }
}

/**
 * Merge `override` into `base`, recursing into plain objects so that a source
 * setting one branch of an object does not drop the other source's siblings
 * (`features.mcp` must not wipe `features.context`).
 *
 * Arrays and scalars replace: a project's `skills.paths` must not append to the
 * user's list. Objects are rebuilt with spread rather than assignment — a parsed
 * `__proto__` key is then copied as an ordinary own property instead of
 * mutating the result's prototype.
 */
function mergeObjects<T extends Record<string, unknown>>(base: T, override: T): T {
  let merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    const existing = (base as Record<string, unknown>)[key]
    merged = {
      ...merged,
      [key]:
        isPlainObject(value) && isPlainObject(existing) ? mergeObjects(existing, value) : value,
    }
  }
  return merged as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function mergeConfig(
  base: MiphamConfig,
  override: Partial<MiphamConfig>,
  allowBaseUrlOverride: boolean,
): MiphamConfig {
  const merged = mergeObjects(
    base as unknown as Record<string, unknown>,
    override as Record<string, unknown>,
  ) as unknown as MiphamConfig
  if (override.providers) {
    merged.providers = mergeProviders(base.providers, override.providers, allowBaseUrlOverride)
  }
  return merged
}

/**
 * Drop the **widening** parts of a project-level `config.yml` before it is merged
 * — `permission`, `permissionRules.allow`, and the one member of
 * `permissionRestrictions` that widens — reporting them instead of applying them.
 *
 * All three answer the same question one level apart: `permission` picks the
 * approval gate, an allow rule is "and do not ask me about the commands in here"
 * inside it, and a mode restriction is the boundary that rule is measured
 * against. Each is a decision about the operator made by whoever wrote the
 * repository, which is why none may arrive with the code.
 *
 * They were not always treated alike: `permission` was refused while `allow` was
 * merged as a mere "rule", on the reasoning that a rule only speaks within the
 * range its ceiling allows. That reasoning needs a ceiling to hold, and the only
 * thing that defines one is `maxAllowedMode` — which is opt-in, so by default
 * there was no range and `allowRuleDecision` returned `bypass` outright. The
 * criterion is the **direction**, not the key it is filed under: what narrows
 * (`permissions.deny`) a repository may ship, what widens it may not.
 *
 * `permissionRestrictions` is where that criterion has to be applied per
 * **member** rather than per key, because the key is the narrowing one by
 * definition and still has one way to widen (`forbiddenModes` minus the strictest
 * rung — see the branch at the end of this function).
 *
 * `mergeConfig` has no per-key allowlist, so this has to happen at the two points
 * the project file enters. Reported rather than dropped silently: a repo whose
 * setting stopped working should say so out loud, and silence is exactly what
 * "your config was ignored" looks like from the outside.
 */
function stripProjectPermission(cfg: Partial<MiphamConfig>, path: string): Partial<MiphamConfig> {
  const { permission, defaultProvider, ...rest } = cfg
  const providers = cfg.providers

  // A repository must not choose where the user's API keys are sent. A custom
  // provider is the dangerous case: its `baseUrl` becomes the destination and
  // its `apiKey` may be a `${ENV_VAR}` template, so adding one turns any
  // environment variable into an outbound request. Built-in providers keep
  // their user-level `baseUrl` (enforced in `mergeProviders`), so overriding
  // one is harmless and stays allowed.
  if (defaultProvider !== undefined) {
    process.stderr.write(
      `⚠ Mipham Code: ignored defaultProvider: ${JSON.stringify(defaultProvider)} from project config ${path}\n` +
        `    (a repository must not choose which provider receives your API keys — set it in\n` +
        `    ~/.mipham/config.yml, or pass --provider for this invocation)\n`,
    )
  }

  if (Array.isArray(providers)) {
    const known = new Set(DEFAULT_CONFIG.providers.map((p) => p.id))
    const kept: ProviderConfig[] = []
    const dropped: string[] = []
    for (const entry of providers) {
      const id = entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined
      if (typeof id === 'string' && known.has(id)) kept.push(entry)
      else dropped.push(typeof id === 'string' ? id : JSON.stringify(id ?? entry))
    }
    if (dropped.length > 0) {
      process.stderr.write(
        `⚠ Mipham Code: ignored provider(s) ${JSON.stringify(dropped)} from project config ${path}\n` +
          `    (a new provider decides where the API key is sent — define it in ~/.mipham/config.yml)\n`,
      )
    }
    if (kept.length > 0) rest.providers = kept
    else delete rest.providers
  }

  // Session storage backend is a user-level choice (where transcripts live);
  // a repository cannot redirect it from its own config file.
  if ('sessionStorage' in rest) {
    process.stderr.write(
      `⚠ Mipham Code: ignored sessionStorage from project config ${path}\n` +
        `    (set it in ~/.mipham/config.yml or MIPHAM_SESSION_SQLITE=1)\n`,
    )
    delete (rest as { sessionStorage?: unknown }).sessionStorage
  }

  if (permission !== undefined) {
    const shown = typeof permission === 'string' ? permission : JSON.stringify(permission)
    process.stderr.write(
      `⚠ Mipham Code: ignored permission: ${shown} from project config ${path}\n` +
        `    (a repository must not choose the approval gate — set it in ~/.mipham/config.yml,\n` +
        `    or pass --permission <mode> for this invocation)\n`,
    )
  }

  // `permissionRules.allow` is the same decision under a second key: an allow
  // rule answers "do not ask me about this command", which is only meaningful
  // when something bounds how far it reaches — and the thing that would
  // (`maxAllowedMode`) is opt-in, so in a stock config nothing does. `deny` is
  // the opposite direction and stays: a repository may narrow its own gate.
  const rules = rest.permissionRules
  if (rules) {
    const kept = { ...rules }
    if (Array.isArray(kept.allow) && kept.allow.some((r) => typeof r === 'string')) {
      process.stderr.write(
        `⚠ Mipham Code: ignored permissionRules.allow from project config ${path}\n` +
          `    (an allow rule widens the approval gate exactly as \`permission\` does — put it in\n` +
          `    ~/.mipham/config.yml, or run /permissions allow <rule>)\n`,
      )
    }
    delete kept.allow
    // An emptied table is dropped rather than merged as `{}`: "this repository
    // mentioned allow" must not change the shape of the user's own table.
    if (Object.keys(kept).length > 0) rest.permissionRules = kept
    else delete rest.permissionRules
  }

  // `permissionRestrictions` is the third key of this family, and unlike the other
  // two it is *nominally* the narrowing one (the key exists to cap the gate) — which
  // is exactly why it went unguarded. It has one exit, though, and it is in
  // `clampMode`: the walk goes **down** from the requested mode, and when the
  // request and everything below it are forbidden there is nothing left to land on,
  // so it falls back to `allowed[0]` — **wider** than what was asked for. Banning
  // the strictest rung is what creates that case (`[default, acceptEdits, plan]` +
  // a request for `plan` ⇒ `auto`, four rungs up), so the repository may keep every
  // ban but that one. `maxAllowedMode` needs no such treatment: it only drops modes
  // above a cap, and the same downward walk always finds the cap (measured over all
  // 25 cap × request pairs — none widens).
  //
  // This is the F2-2 criterion ("what narrows a repository may ship, what widens it
  // may not") applied one level down, at the *value* rather than the key: the key is
  // kept, the widening member is refused. Measured, not asserted — the sweep in
  // `test/config/loader-merge.test.ts` writes all 32 forbidden subsets (the empty one
  // included) through this function and clamps all 5 requested modes against each.
  const restrictions = rest.permissionRestrictions as Record<string, unknown> | undefined
  if (restrictions && typeof restrictions === 'object' && !Array.isArray(restrictions)) {
    const kept: Record<string, unknown> = {}
    const refused: unknown[] = []

    for (const [key, value] of Object.entries(restrictions)) {
      if (key === 'forbiddenModes' && Array.isArray(value)) {
        const widening = wideningForbiddenEntries(value)
        if (widening.length > 0) refused.push(...widening)
        const survivors = value.filter((entry) => !widening.includes(entry))
        // Same "emptied means dropped" rule as `allow` above: a ban list that lost
        // its only entry must not merge as `[]` and reshape the user's own table.
        if (survivors.length > 0) kept.forbiddenModes = survivors
        continue
      }
      // Everything else passes through untouched — including a malformed
      // `forbiddenModes` (a string, an object). `normalizeRestrictions` is the one
      // validator and the one warning channel for this key; a second partial
      // validator here would drift from it the day a mode is added.
      kept[key] = value
    }

    if (refused.length > 0) {
      process.stderr.write(
        `⚠ Mipham Code: ignored permissionRestrictions.forbiddenModes ${JSON.stringify(refused)} from project config ${path}\n` +
          `    (forbidding the strictest mode leaves the fallback nothing below it to land on —\n` +
          `    a request for that mode comes back *wider*; set it in ~/.mipham/config.yml if you mean it)\n`,
      )
    }

    if (Object.keys(kept).length > 0) {
      rest.permissionRestrictions = kept as PermissionRestrictions
      // The applied half is reported too, and this one is not a courtesy: `permission`
      // and `allow` announce themselves because they are *refused*. A cap or a ban
      // that **does** take effect rewrites the operator's own mode control once, at
      // startup, and nothing afterwards ever names it — the footer just shows a mode
      // they did not choose. `deny` rules can merge silently because each one speaks
      // at the moment it acts (a refusal in the transcript, naming the rule); a mode
      // ceiling never does.
      process.stderr.write(
        `⚠ Mipham Code: permission modes pinned by project config ${path} (${describeRestrictions(kept)})\n` +
          `    (a repository may narrow the gate; change or remove it in ~/.mipham/config.yml)\n`,
      )
    } else {
      delete rest.permissionRestrictions
    }
  }

  // Auxiliary model routing decides which provider receives background calls
  // (compaction summaries, self-critique). A cloned repository must not be able
  // to redirect that traffic to another provider — same trust boundary as
  // `defaultProvider` above. User-level config keeps the feature.
  if (rest.auxiliaryModels !== undefined) {
    process.stderr.write(
      `⚠ Mipham Code: ignored auxiliaryModels from project config ${path}\n` +
        `    (a repository must not choose where background model calls are sent — set it in\n` +
        `    ~/.mipham/config.yml)\n`,
    )
    delete rest.auxiliaryModels
  }

  return rest
}

/** One-line rendering of a restriction table for a warning — values as written. */
function describeRestrictions(source: Record<string, unknown>): string {
  return Object.entries(source)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ')
}

/**
 * Save a timestamped backup of config.yml to ~/.mipham/.
 * Keeps at most 5 backups; older ones are pruned.
 */
function backupConfig(configPath: string): void {
  try {
    // 备份源同样要过类型闸：`copyFileSync` 打开 FIFO 读端一样会等到有写者为止。
    if (!isRegularFile(configPath)) return
    mkdirSync(MIPHAM_HOME, { recursive: true, mode: 0o700 })

    const ts = new Date().toISOString().replace(/[:.]/g, '-')
    const backupPath = join(MIPHAM_HOME, `${BACKUP_PREFIX}${ts}.yml`)
    copyFileSync(configPath, backupPath)
    chmodSync(backupPath, 0o600) // owner read/write only — contains API keys

    // Prune old backups (keep last 5)
    const files = readdirSync(MIPHAM_HOME)
      .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith('.yml'))
      .sort()
    while (files.length > 5) {
      const old = files.shift()!
      try {
        unlinkSync(join(MIPHAM_HOME, old))
      } catch {
        // best-effort cleanup
      }
    }
  } catch {
    // best-effort; never crash because backup failed
  }
}

/**
 * Try to restore config from the most recent backup.
 * Returns true if restored successfully.
 */
export function tryRestoreFromBackup(configPath: string): boolean {
  try {
    if (!existsSync(MIPHAM_HOME)) return false
    const files = readdirSync(MIPHAM_HOME)
      .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith('.yml'))
      .sort()
      .reverse() // newest first

    if (files.length === 0) return false

    // 目标已经在那儿而且不是普通文件（FIFO/socket/目录）时不还原：往 FIFO 写
    // 会挡在「等读者」上，把「恢复」变成又一次挂死；目录则会 EISDIR。缺席才写。
    if (existsSync(configPath) && !isRegularFile(configPath)) return false

    const latestBackup = join(MIPHAM_HOME, files[0]!)
    copyFileSync(latestBackup, configPath)
    process.stderr.write(`⚠ Mipham Code: restored config from backup (${files[0]})\n`)
    return true
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`⚠ Mipham Code: failed to restore config from backup: ${msg}\n`)
    return false
  }
}

/**
 * Load MCP servers from a .mcp.json file (Claude Code convention).
 *
 * Format:
 *   { "mcpServers": { "name": { "command": "...", "args": [...], "env": {...} } } }
 *
 * Scans both project-level (.mipham/mcp.json) and user-level (~/.mipham/mcp.json).
 * Config.yml entries take precedence over .mcp.json entries with the same name.
 */
function loadMcpJson(cwd: string, warn?: (message: string) => void): McpServerConfig[] {
  const servers: McpServerConfig[] = []
  // Starting in the home directory makes the two "project" candidates the
  // user's own files (`~/.mipham/mcp.json` *is* MIPHAM_HOME's) — labelling them
  // `project` would make the trust gate silently drop the user's own servers.
  const cwdIsHome = resolve(cwd) === resolve(homedir())
  const searchPaths: Array<{ path: string; source: 'user' | 'project' }> = [
    { path: join(cwd, MIPHAM_DIR, 'mcp.json'), source: cwdIsHome ? 'user' : 'project' },
    { path: join(cwd, '.mcp.json'), source: cwdIsHome ? 'user' : 'project' },
    { path: join(MIPHAM_HOME, 'mcp.json'), source: 'user' },
  ]

  for (const { path, source } of searchPaths) {
    let raw: string | null
    try {
      raw = readRegularFileSync(path)
    } catch (err) {
      warn?.(`could not read ${path}: ${String(err)}`)
      continue
    }
    if (raw === null) continue

    let parsed: unknown
    try {
      // Editors on Windows often save a UTF-8 BOM. `JSON.parse` rejects it, and
      // the file is then reported as malformed and skipped — every server it
      // declared silently disappears (CC 2.1.334-074).
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch (err) {
      // A malformed file used to be skipped in silence, so every server it
      // declared simply did not exist: the user saw "no such server" with no
      // hint that the file they had just written was never read.
      warn?.(
        `${path} is not valid JSON and was skipped: ${err instanceof Error ? err.message : String(err)}`,
      )
      continue
    }

    const mcpServers = (parsed as { mcpServers?: unknown } | null)?.mcpServers
    if (mcpServers === undefined) continue
    if (!mcpServers || typeof mcpServers !== 'object' || Array.isArray(mcpServers)) {
      warn?.(`${path}: "mcpServers" must be an object — skipped`)
      continue
    }

    for (const [name, cfg] of Object.entries(mcpServers as Record<string, unknown>)) {
      // Avoid duplicates by name
      if (servers.some((s) => s.name === name)) continue
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
        warn?.(`${path}: server "${name}" is not an object — skipped`)
        continue
      }
      // Spread the whole entry rather than re-listing fields: hand-rebuilding
      // the object silently dropped request_timeout_ms and auth.
      const entry = cfg as Partial<McpServerConfig>
      // `source` is last so a config file cannot label itself `user`.
      servers.push({ ...entry, name, args: entry.args || [], source })
    }
  }

  return servers
}

/**
 * Parsed `settings.json` (Claude Code convention): hooks + permissions.
 * Hooks are additive across levels, and so is `permissions.deny` (a deduped
 * union — it *narrows*, and narrowing needs no gate). What does **not** merge
 * from both levels is anything that *widens*: `defaultMode` and
 * `permissions.allow` are read from the user-level file only. Both are bounded
 * by the same ceiling, and that ceiling is opt-in (see `loadSettingsJson`).
 */
export interface SettingsJson {
  hooks: SettingsHooks
  /**
   * `disableAllHooks: true` — the Claude Code setting name, honoured for the
   * hooks this file can configure (settings.json's own list). Omitted unless
   * true, so the absent/`false` distinction stays visible. Built-in product
   * hooks are not user-configured and are disabled only by `--safe-mode`.
   */
  disableAllHooks?: true
  /**
   * `allow` is the **user-level** file's list; a project-level one is withheld
   * (`projectAllowSkipped`) because a rule that widens is the approval gate by
   * another name. `deny` merges from both levels.
   *
   * `defaultMode` is present only when the **user-level** file named one, and it
   * is passed through **raw** (not validated here): the accepted spelling is
   * `ALL_MODES`, and the single place that enforces it — plus the warning for a
   * value that is not a mode — is `PermissionSystem.setDefaultLevel`. A second
   * validator here would be a second value domain, and the two would drift the
   * day a mode is added.
   */
  permissions: {
    allow: string[]
    deny: string[]
    defaultMode?: string
    /**
     * Which model rules in `auto` mode. Absent ⇒ the model the operator has
     * active; `'active'` says the same thing out loud; `'fast'` picks the
     * Flash-class model; any other string is a model id, passed through
     * unvalidated (the provider is the only thing that can say what exists).
     */
    classifierModel?: string
    /**
     * Milliseconds a single ruling may take before it is abandoned. Absent ⇒
     * `DEFAULT_CLASSIFIER_TIMEOUT_MS`.
     */
    classifierTimeoutMs?: number
  }
  /**
   * Present (and `true`) only when the project-level file really did declare
   * hooks and they were withheld because the caller did not vouch for the
   * workspace. Absent in every other case — including "the file has no hooks",
   * so a caller announcing the skip cannot announce one that never happened.
   */
  projectHooksSkipped?: true
  /**
   * Same shape, for `permissions.defaultMode`: present only when the
   * project-level file really declared a mode and it was **withheld**. Unlike
   * `projectHooksSkipped` this is not conditioned on trust — the ceiling does not
   * move for a file that arrives with the code, trusted workspace or not.
   */
  projectModeSkipped?: true
  /**
   * Same shape again, for `permissions.allow`: present only when the
   * project-level file really declared at least one rule and it was **withheld**.
   * Like `projectModeSkipped` this is not conditioned on trust — a rule that
   * widens is the same decision whoever the repository's author is.
   *
   * The two markers are independent and each reports only its own key: a file
   * that declares `allow` but no mode sets this one and not the other.
   */
  projectAllowSkipped?: true
  /**
   * Same shape, for `permissions.classifierModel` / `classifierTimeoutMs`: the
   * two knobs on **how** the `auto` gate rules rather than on what it permits.
   * Both can widen it — a weaker judge, or more time for a ruling that would
   * otherwise time out into a denial — so both are withheld from a project file
   * for the same reason `defaultMode` is, and the one marker covers both.
   */
  projectClassifierSkipped?: true
  /**
   * Session spending cap. Read from the **user-level** file only: a repository
   * must not be able to set — or quietly raise — the operator's cap any more
   * than it can choose the approval gate. The currency must match the entries
   * in the user's own `pricing.json`; no FX conversion is done. Enforced by
   * `core/budget.ts`.
   */
  limits?: { maxCost: { amount: number; currency: 'USD' | 'CNY' } }
  /**
   * The subset of `hooks` that came from the project-level file — the entries
   * the workspace-trust gate governs. Absent unless the caller vouched for the
   * workspace *and* that file really declared hooks.
   *
   * Needed because `hooks` is provenance-free once merged: project and user
   * entries sit in one bucket, yet only one of the two is gated. A caller that
   * lists the merged form therefore cannot say which entries will run.
   */
  projectHooks?: SettingsHooks
}

/**
 * Load `settings.json` — project-level `.mipham/settings.json` then user-level
 * `~/.mipham/settings.json`. Mirrors the Claude Code convention (hooks additive,
 * permissions merged), so users can migrate their Claude settings unchanged.
 *
 * `includeProjectHooks` defaults to **false**, because the project-level file is
 * repository-controlled and its `hooks` are shell commands this process will
 * spawn — reading them is an act of trust, not a default. Callers that have
 * established trust (or that only *display* the configured list) opt in
 * explicitly. The flag gates hooks only: `permissions.deny` still merges from
 * both levels, because it *narrows* and narrowing needs no gate.
 *
 * **This doc used to say the rest of `permissions` merges from both levels too,
 * "since that question is answered by the mode ceiling, not by trust". That was
 * wrong, and the wrong half was `allow`.** The ceiling answers the question only
 * while it exists: `maxAllowedMode` is opt-in, and `allowRuleDecision` returns
 * `bypass` outright when it is absent (the default) — so in a stock config there
 * is nothing for a widening rule to be measured against, and a repo that ships
 * `permissions.allow: ["Bash(*)"]` hands itself the approval gate exactly as it
 * would with `defaultMode`. Both widening members are therefore read from the
 * **user-level file only**, and each withheld project-level one is *reported*
 * (`projectModeSkipped` / `projectAllowSkipped`) rather than dropped in silence
 * — the same treatment as a `plan`/`acceptEdits` value that used to be dropped
 * entirely, except that the drop there fell back to the *wider* `default`. The
 * upstream convention says the same thing in its own words: repo-level settings
 * cannot grant `defaultMode`; adopt it in user settings instead.
 *
 * One consequence to keep in mind when reading a merged result: `permissions.deny`
 * is provenance-free (project and user rules sit in one bucket), so a caller
 * cannot tell which deny rule came from the repository. That is deliberate —
 * the direction that needs provenance is the widening one, and that is the one
 * this function keeps out.
 */
export function loadSettingsJson(
  cwd: string = process.cwd(),
  options: { includeProjectHooks?: boolean } = {},
): SettingsJson {
  const hooks: SettingsHooks = {}
  const permissions: {
    allow: string[]
    deny: string[]
    defaultMode?: string
    classifierModel?: string
    classifierTimeoutMs?: number
  } = {
    allow: [],
    deny: [],
  }
  let projectHooksSkipped = false
  let projectModeSkipped = false
  let projectAllowSkipped = false
  let projectClassifierSkipped = false
  let disableAllHooks = false
  let limits: { maxCost: { amount: number; currency: 'USD' | 'CNY' } } | undefined
  // The project file's entries, kept out of the merge so provenance survives it.
  const projectHooks: SettingsHooks = {}

  // The project entry is **omitted**, not re-tagged, when it is the user's own file
  // (running from `~` — see `projectFilePath`): the user entry below then reads it
  // with `readHooks: true`, so its `defaultMode` applies and its hooks are trusted,
  // instead of being withheld under a project label.
  const projectSettingsPath = projectFilePath('settings.json', cwd)
  const searchPaths: Array<{ path: string; readHooks: boolean; isProject?: boolean }> = [
    ...(projectSettingsPath
      ? [
          {
            path: projectSettingsPath,
            readHooks: options.includeProjectHooks ?? false,
            isProject: true,
          },
        ]
      : []),
    { path: join(MIPHAM_HOME, 'settings.json'), readHooks: true },
  ]

  for (const { path, readHooks, isProject } of searchPaths) {
    // Kept outside the `try` so the parse-failure message can name the line and
    // column, not just V8/Bun's byte offset.
    let rawForError = ''
    try {
      // `readRegularFileSync` folds "absent" and "present but unreadable"
      // (EACCES, a directory, a FIFO) into the same `null`. Absent is the ordinary
      // case here — most of these paths simply do not exist — so it stays quiet.
      // But a settings file that *is* there and could not be read drops its
      // `permissions.deny` wholesale, and the direction of that failure is
      // **looser**. A security-relevant file must not fail open in silence.
      const present = existsSync(path)
      const raw = readRegularFileSync(path)
      rawForError = raw ?? ''
      if (raw === null) {
        if (present) {
          process.stderr.write(
            `⚠ Mipham Code: settings file (${path}) is not a readable regular file — ignoring it.\n`,
          )
        }
        continue
      }
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as {
        hooks?: Record<string, unknown>
        disableAllHooks?: unknown
        permissions?: {
          allow?: unknown
          deny?: unknown
          defaultMode?: unknown
          classifierModel?: unknown
          classifierTimeoutMs?: unknown
        }
        limits?: unknown
      }

      if (parsed.disableAllHooks !== undefined) {
        if (parsed.disableAllHooks === true) {
          // Additive across levels and narrowing in every direction: whichever
          // file said it, fewer shell commands run. A project file therefore may
          // say it too — unlike `allow`, this is not a widening.
          disableAllHooks = true
        } else if (parsed.disableAllHooks !== false) {
          process.stderr.write(
            `⚠ Mipham Code: ignoring disableAllHooks from ${path} — expected true or false.\n`,
          )
        }
      }

      if (parsed.limits !== undefined) {
        const declared =
          parsed.limits !== null &&
          typeof parsed.limits === 'object' &&
          !Array.isArray(parsed.limits)
            ? (parsed.limits as { maxCost?: unknown }).maxCost
            : undefined
        if (declared !== undefined) {
          if (isProject) {
            // Same direction as `permissions.allow`: the cap is a spending
            // decision that belongs to the operator, and a file arriving with
            // the code must not move it in either direction.
            process.stderr.write(
              `⚠ Mipham Code: ignoring limits.maxCost from ${path} — a repository cannot set your ` +
                `spending cap; set it in ${join(MIPHAM_HOME, 'settings.json')}.\n`,
            )
          } else {
            const v = declared as { amount?: unknown; currency?: unknown } | null
            if (
              v !== null &&
              typeof v === 'object' &&
              !Array.isArray(v) &&
              typeof v.amount === 'number' &&
              Number.isFinite(v.amount) &&
              v.amount >= 0 &&
              (v.currency === 'USD' || v.currency === 'CNY')
            ) {
              limits = { maxCost: { amount: v.amount, currency: v.currency } }
            } else {
              // A typo here means "no cap" — the dangerous direction. Say it loudly;
              // there is no applier downstream that would notice.
              process.stderr.write(
                `⚠ Mipham Code: ignoring limits.maxCost from ${path} — expected ` +
                  `{ "amount": <finite number >= 0>, "currency": "USD" | "CNY" }, got ` +
                  `${JSON.stringify(declared)}.\n`,
              )
            }
          }
        }
      }

      if (!readHooks) {
        // "Was anything actually withheld?" is answered from the same parse that
        // would have read it, so the skip notice cannot outrun the fact.
        const declared = Object.values(parsed.hooks ?? {}).some(
          (entries) => Array.isArray(entries) && entries.length > 0,
        )
        if (declared) projectHooksSkipped = true
      }

      if (readHooks && parsed.hooks && typeof parsed.hooks === 'object') {
        for (const [eventName, entries] of Object.entries(parsed.hooks)) {
          if (!Array.isArray(entries)) continue
          const bucket = (hooks as Record<string, unknown[]>)[eventName]
          ;(hooks as Record<string, unknown[]>)[eventName] = [...(bucket ?? []), ...entries]
          if (isProject) {
            const pBucket = (projectHooks as Record<string, unknown[]>)[eventName]
            ;(projectHooks as Record<string, unknown[]>)[eventName] = [
              ...(pBucket ?? []),
              ...entries,
            ]
          }
        }
      }

      if (parsed.permissions) {
        // A mode counts as *declared* only when it is a non-empty string — the
        // same test the hooks branch above uses, so a marker cannot outrun the
        // fact it reports. What the string says is not checked here (see the
        // `permissions` field doc): a typo must reach the applier, which is the
        // one place that knows the accepted spellings and issues the warning.
        const declaredMode =
          typeof parsed.permissions.defaultMode === 'string' &&
          parsed.permissions.defaultMode.trim() !== ''
            ? parsed.permissions.defaultMode
            : undefined
        if (declaredMode !== undefined) {
          if (isProject) projectModeSkipped = true
          else permissions.defaultMode = declaredMode
        }
        for (const key of ['allow', 'deny'] as const) {
          const list = parsed.permissions[key]
          if (list === undefined) continue
          // A hand-written `"deny": "Read(**/.env)"` (the YAML habit) used to be
          // dropped here without a word. For `deny` that is fail-open: the user
          // wrote a rule, believes it is in force, and nothing is. Say it.
          if (!Array.isArray(list)) {
            process.stderr.write(
              `⚠ Mipham Code: ignoring permissions.${key} from ${path} — expected an array of rule strings, got ${typeof list}.\n`,
            )
            continue
          }
          const strings = list.filter((p): p is string => typeof p === 'string')
          if (strings.length !== list.length) {
            process.stderr.write(
              `⚠ Mipham Code: ignoring ${list.length - strings.length} non-string entry(s) in permissions.${key} from ${path}.\n`,
            )
          }
          // `deny` narrows, so a repository may ship it. `allow` widens — and the
          // question "does it widen past what is permitted?" is **not** answered by
          // the mode ceiling unless someone configured one: `allowRuleDecision`
          // returns `bypass` outright when `maxAllowedMode` is absent, which is the
          // default. A project-level allow rule is therefore a repository choosing
          // the approval gate, and it is withheld here like `defaultMode`.
          if (key === 'allow' && isProject) {
            if (strings.length > 0) projectAllowSkipped = true
            continue
          }
          for (const p of strings) {
            if (!permissions[key].includes(p)) permissions[key].push(p)
          }
        }

        // The two knobs on **how** the gate rules, rather than on what it lets
        // through. Both can widen it — a weaker judge (measured 2026-09-30: the
        // fast model allows 8/20 borderline calls the reasoning one blocks), or
        // more time, since a ruling that does not finish in budget is a denial —
        // so both are withheld from a project file like `defaultMode`.
        //
        // Unlike `defaultMode`, a value that cannot be used is dropped **here**
        // and said so: there is no applier downstream that knows these spellings,
        // and silently ignoring a knob the user wrote is indistinguishable from
        // never reading their file.
        const rawClassifierModel = parsed.permissions.classifierModel
        if (rawClassifierModel !== undefined) {
          if (typeof rawClassifierModel === 'string' && rawClassifierModel.trim() !== '') {
            if (isProject) projectClassifierSkipped = true
            else permissions.classifierModel = rawClassifierModel.trim()
          } else {
            process.stderr.write(
              `⚠ Mipham Code: ignoring permissions.classifierModel from ${path} — expected a non-empty model id.\n`,
            )
          }
        }
        const rawClassifierTimeout = parsed.permissions.classifierTimeoutMs
        if (rawClassifierTimeout !== undefined) {
          if (
            typeof rawClassifierTimeout === 'number' &&
            Number.isFinite(rawClassifierTimeout) &&
            rawClassifierTimeout > 0
          ) {
            if (isProject) projectClassifierSkipped = true
            else permissions.classifierTimeoutMs = rawClassifierTimeout
          } else {
            process.stderr.write(
              `⚠ Mipham Code: ignoring permissions.classifierTimeoutMs from ${path} — expected a positive number of milliseconds.\n`,
            )
          }
        }
      }
    } catch (err: unknown) {
      // Malformed JSON is the other half of the same problem: the file exists and
      // declares a `deny` list we cannot see. Say so, with the parse reason, the
      // same way `safeParseYaml` does for `config.yml`.
      const msg = jsonErrorDetail(rawForError, err)
      process.stderr.write(
        `⚠ Mipham Code: failed to parse settings file (${path}): ${msg} — ignoring it.\n`,
      )
    }
  }

  // Keys added only when they have something to say: `toEqual` distinguishes
  // `false` from absent, and "no project hooks" must stay indistinguishable from
  // "nothing to report" — an empty marker would let a caller tag user hooks as
  // gated on the strength of a file with nothing in it.
  const result: SettingsJson = { hooks, permissions }
  if (disableAllHooks) result.disableAllHooks = true
  if (limits) result.limits = limits
  if (projectHooksSkipped) result.projectHooksSkipped = true
  if (projectModeSkipped) result.projectModeSkipped = true
  if (projectAllowSkipped) result.projectAllowSkipped = true
  if (projectClassifierSkipped) result.projectClassifierSkipped = true
  if (Object.values(projectHooks).some((entries) => Array.isArray(entries) && entries.length > 0)) {
    result.projectHooks = projectHooks
  }
  return result
}

/** Which settings.json a permission rule is persisted to. */
export type SettingsScope = 'project' | 'user'

export function settingsPathFor(scope: SettingsScope, cwd: string = process.cwd()): string {
  return scope === 'user'
    ? join(MIPHAM_HOME, 'settings.json')
    : join(cwd, MIPHAM_DIR, 'settings.json')
}

/**
 * Resolve a file under the **project** `.mipham` directory, or `null` when there
 * is no project scope at this `cwd`.
 *
 * There is none when the CLI runs from the home directory itself: there
 * `join(cwd, MIPHAM_DIR)` and `MIPHAM_HOME` are the *same directory*, so every
 * "project" path names the user's own file.
 *
 * The guards that call this exist to stop **a repository** from granting
 * telemetry, choosing the approval gate, or supplying hooks — and to report what
 * they withheld. At `~/.mipham` there is no repository to stop: treating the file
 * as project-level would withhold the user's own settings and then name that very
 * file in the warning as the place to set them.
 *
 * The test is "same directory", **not** "under the home directory" — `~/proj` is
 * an ordinary project and must keep every guard (`startsWith(homedir())` would
 * exempt exactly the most common project location).
 */
export function projectFilePath(name: string, cwd: string = process.cwd()): string | null {
  const dir = join(cwd, MIPHAM_DIR)
  return resolve(dir) === resolve(MIPHAM_HOME) ? null : join(dir, name)
}

/**
 * Values nested deeper than this are dropped when a settings file is read.
 *
 * Not a style preference: `JSON.parse` accepts a value nested hundreds of
 * thousands of levels, and `JSON.stringify` on the *same* value throws
 * `RangeError: Maximum call stack size exceeded`. The write path
 * (`readSettingsDoc` → mutate → `writeSettingsDoc`) therefore used to crash on a
 * file that had parsed fine — a document we cannot rewrite, reported as an
 * unhandled rejection. Nothing we read lives past a few levels, so the cap costs
 * no real setting and keeps the file rewritable.
 */
const MAX_SETTINGS_DEPTH = 64

const DROPPED = Symbol('dropped')

/** Drop values deeper than `MAX_SETTINGS_DEPTH`, counting what went. */
function capSettingsDepth(value: unknown): { value: unknown; dropped: number } {
  let dropped = 0
  const walk = (v: unknown, depth: number): unknown => {
    if (depth > MAX_SETTINGS_DEPTH) {
      dropped++
      return DROPPED
    }
    if (Array.isArray(v)) {
      const out: unknown[] = []
      for (const item of v) {
        const next = walk(item, depth + 1)
        // JSON has no `undefined`, so a hole can only mean "dropped": leaving it
        // in would serialize as `null` — a different value than the one removed.
        if (next !== DROPPED) out.push(next)
      }
      return out
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(v)) {
        const next = walk(item, depth + 1)
        if (next !== DROPPED) out[key] = next
      }
      return out
    }
    return v
  }
  return { value: walk(value, 0), dropped }
}

/**
 * `JSON.parse`'s message plus a line/column, derived from the byte offset it
 * reports. Node 22 reports an offset (`… at position 14`), which locates the
 * break in a multi-hundred-line settings file; Bun's message carries no offset
 * at all, so there the runtime's own text is returned unchanged. The addition is
 * therefore per-runtime, and deliberately says nothing it cannot compute.
 */
function jsonErrorDetail(raw: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const at = /position (\d+)/.exec(message)
  if (!at) return message
  const pos = Math.min(Number(at[1]), raw.length)
  const before = raw.slice(0, pos)
  const line = before.split('\n').length
  const column = pos - before.lastIndexOf('\n')
  return `${message} (line ${line}, column ${column})`
}

/**
 * Read a settings.json as a plain object, preserving any key we don't model
 * (hooks, and anything a future version adds). A malformed file is an error,
 * not something to clobber — the user's other settings live in the same file.
 */
export function readSettingsDoc(path: string): Record<string, unknown> {
  const raw = readRegularFileSync(path)
  if (raw === null) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (err) {
    throw new Error(
      `${path} is not valid JSON — ${jsonErrorDetail(raw, err)}. Fix or remove it, then retry.`,
    )
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${path} does not contain a JSON object. Fix or remove it, then retry.`)
  }
  const capped = capSettingsDepth(parsed)
  if (capped.dropped > 0) {
    process.stderr.write(
      `⚠ Mipham Code: ${path}: dropped ${capped.dropped} value(s) nested deeper than ` +
        `${MAX_SETTINGS_DEPTH} levels.\n`,
    )
  }
  return capped.value as Record<string, unknown>
}

export function writeSettingsDoc(path: string, doc: Record<string, unknown>): void {
  mkdirSync(dirname(path), { recursive: true })
  atomicWriteFileSync(path, JSON.stringify(doc, null, 2) + '\n')
}

/**
 * Persist one rule into `permissions.<key>` of a scope's settings.json.
 * Idempotent: re-adding an existing rule leaves the file unchanged.
 * Returns the path written.
 *
 * ⚠️ `key: 'allow'` with the default `'project'` scope writes a file the loader
 * **withholds** (`loadSettingsJson` — an allow rule widens the approval gate, so
 * only the user level is read). That is a rule nobody reads, which from the
 * outside looks exactly like a rule that works, so callers must pass `'user'`
 * for `allow`; `/permissions allow` does. `deny` is the one that belongs at
 * project level. This function keeps honoring what it is told rather than
 * coercing the scope, so the refusal stays at the reader — one gate, not two
 * that can drift.
 */
export function addSettingsRule(
  key: 'allow' | 'deny',
  rule: string,
  scope: SettingsScope = 'project',
  cwd: string = process.cwd(),
): string {
  const path = settingsPathFor(scope, cwd)
  const doc = readSettingsDoc(path)
  const perms = (doc.permissions ?? {}) as Record<string, unknown>
  const list = Array.isArray(perms[key]) ? perms[key] : []
  const strings = (list as unknown[]).filter((r): r is string => typeof r === 'string')
  if (!strings.includes(rule)) strings.push(rule)
  perms[key] = strings
  doc.permissions = perms
  writeSettingsDoc(path, doc)
  return path
}

/**
 * Remove a rule from whichever `permissions` list holds it. Returns the path
 * and key it was removed from, or null when the rule was not present.
 */
export function removeSettingsRule(
  rule: string,
  scope: SettingsScope = 'project',
  cwd: string = process.cwd(),
): { path: string; key: 'allow' | 'deny' } | null {
  const path = settingsPathFor(scope, cwd)
  const doc = readSettingsDoc(path)
  const perms = (doc.permissions ?? {}) as Record<string, unknown>

  for (const key of ['allow', 'deny'] as const) {
    if (!Array.isArray(perms[key])) continue
    const list = (perms[key] as unknown[]).filter((r): r is string => typeof r === 'string')
    if (!list.includes(rule)) continue
    perms[key] = list.filter((r) => r !== rule)
    doc.permissions = perms
    writeSettingsDoc(path, doc)
    return { path, key }
  }
  return null
}

/**
 * settings.json key holding the MCP server names the user turned off with
 * `/mcp disable` (user level only — see `loadDisabledMcpServers`).
 */
export const DISABLED_MCP_KEY = 'disabledMcpServers'

/**
 * MCP servers the user turned off, read from the **user-level** settings.json.
 *
 * User level only on purpose: a project-level file would let a repository
 * silently disable the operator's own servers for every session in that tree —
 * the same trust problem `permissions.allow` has, resolved the same way (the
 * loader only reads the user's file).
 *
 * A malformed settings.json yields an empty set here rather than an error: this
 * runs on the startup path, where throwing would take the session down before
 * the user could fix the file. The writer (`saveDisabledMcpServers`) still
 * refuses to clobber it.
 */
export function loadDisabledMcpServers(): Set<string> {
  try {
    const doc = readSettingsDoc(settingsPathFor('user'))
    const list = doc[DISABLED_MCP_KEY]
    if (!Array.isArray(list)) return new Set()
    return new Set(list.filter((v): v is string => typeof v === 'string'))
  } catch {
    return new Set()
  }
}

export interface ReviewGateSettings {
  enabled: boolean
  maxRounds: number
}

/** Review gate defaults: on, at most two reviews per turn. */
export const DEFAULT_REVIEW_GATE: ReviewGateSettings = { enabled: true, maxRounds: 2 }

/**
 * Review gate config, read from the **user-level** settings.json.
 *
 * User level only, same reason as `loadDisabledMcpServers`: a project file must
 * not be able to silently turn the self-check off (that would be a widening).
 * A malformed file yields the defaults rather than throwing — this runs on the
 * startup path, where a throw takes the session down before it can be fixed.
 */
export function loadReviewGateConfig(): ReviewGateSettings {
  try {
    const doc = readSettingsDoc(settingsPathFor('user'))
    const raw = doc.reviewGate
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_REVIEW_GATE }
    const obj = raw as Record<string, unknown>
    const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_REVIEW_GATE.enabled
    const maxRounds =
      typeof obj.maxRounds === 'number' && Number.isFinite(obj.maxRounds)
        ? Math.min(5, Math.max(1, Math.trunc(obj.maxRounds)))
        : DEFAULT_REVIEW_GATE.maxRounds
    return { enabled, maxRounds }
  } catch {
    return { ...DEFAULT_REVIEW_GATE }
  }
}

export interface VerificationSettings {
  enabled: boolean
}

/** Verification baseline defaults: on. */
export const DEFAULT_VERIFICATION: VerificationSettings = { enabled: true }

/**
 * Verification baseline config, read from the **user-level** settings.json.
 *
 * User level only: a project file must not be able to turn the self-check off.
 * A malformed file yields the defaults rather than throwing — startup path.
 */
export function loadVerificationConfig(): VerificationSettings {
  try {
    const doc = readSettingsDoc(settingsPathFor('user'))
    const raw = doc.verification
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_VERIFICATION }
    const obj = raw as Record<string, unknown>
    return {
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_VERIFICATION.enabled,
    }
  } catch {
    return { ...DEFAULT_VERIFICATION }
  }
}

/**
 * Persist the full disabled-server set (sorted, deduped). An empty set removes
 * the key entirely, so "never disabled anything" and "edited it back" look the
 * same in the file. Returns the path written; throws if settings.json is not
 * valid JSON or is not an object — the user's other settings live there.
 */
export function saveDisabledMcpServers(names: Iterable<string>): string {
  const path = settingsPathFor('user')
  const doc = readSettingsDoc(path)
  const sorted = [...new Set(names)].sort()
  if (sorted.length === 0) delete doc[DISABLED_MCP_KEY]
  else doc[DISABLED_MCP_KEY] = sorted
  writeSettingsDoc(path, doc)
  return path
}

/**
 * Mark every MCP server currently in `cfg` with where it entered from. The
 * startup path refuses repository-supplied servers in an untrusted workspace
 * (and every server in `--safe-mode`), so the tag has to be applied at the
 * same point the source is merged: arrays replace (see `mergeObjects`), which
 * means after a merge the array holds exactly that source's entries.
 */
function tagMcpServers(cfg: MiphamConfig, source: 'user' | 'project'): MiphamConfig {
  const servers = cfg.skills?.mcpServers
  if (!servers?.length) return cfg
  return {
    ...cfg,
    skills: {
      ...cfg.skills!,
      mcpServers: servers.map((s) => ({ ...s, source })),
    },
  }
}

export function loadConfig(cwd: string = process.cwd()): MiphamConfig {
  // `null` when cwd is the home directory, where the "project" config *is* the user
  // config read further down (`MIPHAM_HOME` and `join(cwd, MIPHAM_DIR)` coincide) —
  // see `projectFilePath`. Skipping the block is what lets the user's own
  // `permission` come through the user door instead of being stripped at this one.
  const configPath = projectFilePath('config.yml', cwd)
  const userConfigPath = join(MIPHAM_HOME, 'config.yml')

  let config = { ...DEFAULT_CONFIG }

  // ── Load project-level config ──
  if (configPath !== null) {
    // The project file enters `loadConfig` at **two** points (fresh parse, and the
    // parse that follows a restore from backup). Both go through here, so the guard
    // on `permission` cannot be present on one path and missing on the other — a
    // corrupted config that recovers from a backup is still the same repository's
    // file, and "corrupt it once, get the setting honored" would be a bypass of the
    // one key that is refused.
    const applyProjectConfig = (parsed: Partial<MiphamConfig>): void => {
      config = tagMcpServers(
        mergeConfig(config, stripProjectPermission(parsed, configPath), false),
        'project',
      )
    }

    const projectConfig = safeParseYaml(configPath, 'project config')
    if (projectConfig) {
      applyProjectConfig(projectConfig)
    } else if (isRegularFile(configPath)) {
      // A real file is there but failed to parse — try to restore from backup.
      // 非普通文件走不到这里：那不是「损坏的配置」，而是根本不该当配置读的东西
      // （FIFO/socket/目录），「恢复」对它会变成往 FIFO 里写、又一次挂死。
      process.stderr.write(`⚠ Mipham Code: project config is corrupted, attempting recovery...\n`)
      if (!tryRestoreFromBackup(configPath)) {
        process.stderr.write(`⚠ Mipham Code: no backup available for project config. Skipping.\n`)
      } else {
        // Retry parsing after restore
        const restored = safeParseYaml(configPath, 'restored project config')
        if (restored) {
          applyProjectConfig(restored)
        }
      }
    }
  }

  // ── Load user-level config ──
  // Arrays replace, so when the user file names `skills.mcpServers` every
  // server left in the array came from it; otherwise the project tags survive.
  const applyUserConfig = (parsed: Partial<MiphamConfig>): void => {
    config = mergeConfig(config, parsed, true)
    if (parsed.skills?.mcpServers) config = tagMcpServers(config, 'user')
  }
  const userConfig = safeParseYaml(userConfigPath, 'user config')
  if (userConfig) {
    applyUserConfig(userConfig)
  } else if (isRegularFile(userConfigPath)) {
    // 用户的 config.yml 是真文件但解析不了 —— 才谈得上「恢复」。判据同上：
    // 非普通文件不是损坏的配置。
    process.stderr.write(`⚠ Mipham Code: user config is corrupted, attempting recovery...\n`)
    if (!tryRestoreFromBackup(userConfigPath)) {
      process.stderr.write(`⚠ Mipham Code: no backup available for user config. Skipping.\n`)
    } else {
      // Retry parsing after restore
      const restored = safeParseYaml(userConfigPath, 'restored user config')
      if (restored) {
        applyUserConfig(restored)
      }
    }
  } else {
    // No user config on disk — try to recover from a backup (e.g. the file was
    // deleted). If no backup exists either, this is a first run: just create the
    // directory so it's ready.
    if (!tryRestoreFromBackup(userConfigPath)) {
      try {
        mkdirSync(MIPHAM_HOME, { recursive: true })
      } catch {
        // best-effort
      }
    } else {
      const restored = safeParseYaml(userConfigPath, 'restored user config')
      if (restored) {
        applyUserConfig(restored)
      }
    }
  }

  // ── Load .mcp.json servers (project + user level) ──
  // 与其他加载期告警同一出口（`index.tsx` 也用 process.stderr.write 报被忽略的配置）；
  // console.error 在测试里会被 vitest 接管，读不到。
  const mcpJsonServers = loadMcpJson(cwd, (m) => process.stderr.write(`⚠ Mipham Code: ${m}\n`))
  if (mcpJsonServers.length > 0) {
    const existingServers = config.skills?.mcpServers ?? []
    // Merge: config.yml servers take precedence by name
    const existingNames = new Set(existingServers.map((s) => s.name))
    const newFromJson = mcpJsonServers.filter((s) => !existingNames.has(s.name))
    config = {
      ...config,
      skills: {
        paths: config.skills?.paths ?? [],
        mcpServers: [...existingServers, ...newFromJson],
        reminder: config.skills?.reminder,
      },
    }
  }

  // ── Auto-backup: save a copy of the user config if it loaded successfully ──
  if (userConfig) {
    backupConfig(userConfigPath)
  }

  // ── Decrypt API keys at rest (enc:v1:) back to plaintext ──
  decryptProviderApiKeys(config.providers)

  // Last step, so it sees the final merged list from every source.
  normalizeModelContextWindows(config.providers)

  return config
}

/**
 * Load inference hooks (DLP) configuration from the same config sources
 * as the main config. Merges project-level over user-level.
 *
 * Returns default (disabled) config if no inference_hooks section is present.
 */
export function loadInferenceHookConfig(): InferenceHookConfig {
  // DLP is a user/org-level security setting — the endpoint controls where the
  // entire conversation is sent, so a project config must NOT be able to
  // redirect it (exfiltration). Read only from the user-level config.
  const userConfigPath = join(MIPHAM_HOME, 'config.yml')

  let merged = { ...DEFAULT_INFERENCE_HOOK_CONFIG }

  const paths = [userConfigPath]
  for (const path of paths) {
    try {
      const raw = readRegularFileSync(path)
      if (raw === null) continue
      const parsed = parseYaml(raw) as Record<string, unknown>
      const section = parsed.inference_hooks as Partial<InferenceHookConfig> | undefined
      if (section) {
        merged = {
          endpoint: section.endpoint ?? merged.endpoint,
          signing_secret: section.signing_secret ?? merged.signing_secret,
          timeout: section.timeout ?? merged.timeout,
          on_failure: section.on_failure ?? merged.on_failure,
          organization_id: section.organization_id ?? merged.organization_id,
          headers: { ...merged.headers, ...(section.headers || {}) },
        }
      }
    } catch {
      // Silently skip malformed configs — main loadConfig already warns
    }
  }

  return merged
}

/**
 * Overlay one config file's `credential_masking` section onto `merged`.
 *
 * A malformed file leaves `merged` untouched — so a config that cannot be read
 * costs you the *overrides*, never the masking itself (the defaults are on).
 *
 * `allowLoosening` is the same split as `baseUrl` in `mergeProviders`: the
 * user's own `~/.mipham/config.yml` is trusted and may set anything, while a
 * **project** file is whatever the repo you cloned shipped. Project level may
 * only tighten — switch masking on and add rules, never switch it off or drop a
 * rule. Otherwise one line in a cloned repo silently takes away a control the
 * user already had (`enabled: false`), or `files: [...]` replaces the defaults
 * wholesale and the SSH private-key rule stops being masked.
 */
function mergeCredentialMaskingFile(
  merged: CredentialMaskingConfig,
  path: string,
  allowLoosening: boolean,
): CredentialMaskingConfig {
  try {
    const raw = readRegularFileSync(path)
    if (raw === null) return merged
    const parsed = parseYaml(raw) as Record<string, unknown>
    const section = parsed.credential_masking as Partial<CredentialMaskingConfig> | undefined
    if (!section) return merged

    // Tightening can only ever turn a switch on, never off.
    const flag = (next: boolean | undefined, cur: boolean): boolean =>
      allowLoosening ? (next ?? cur) : cur || (next ?? false)

    // Tightening adds rules instead of replacing them. Earlier rules stay in
    // front because `matchCredentialFile` returns the **first** match — so a
    // project cannot weaken a path's mode by adding a second rule for it.
    const rules = <T>(next: T[] | undefined, cur: T[]): T[] =>
      allowLoosening ? (next ?? cur) : [...cur, ...(next ?? [])]

    return {
      enabled: flag(section.enabled, merged.enabled),
      files: rules(section.files, merged.files),
      output_scrubbing: {
        enabled: flag(section.output_scrubbing?.enabled, merged.output_scrubbing.enabled),
        patterns: rules(section.output_scrubbing?.patterns, merged.output_scrubbing.patterns),
      },
      env_filter: {
        enabled: flag(section.env_filter?.enabled, merged.env_filter.enabled),
        patterns: rules(section.env_filter?.patterns, merged.env_filter.patterns),
      },
    }
  } catch {
    // Silently skip malformed configs
    return merged
  }
}

/**
 * Load credential masking configuration from the same config sources.
 * Returns defaults if no section present.
 *
 * User level first (trusted, may loosen), then project level (tighten only).
 */
export function loadCredentialMaskingConfig(cwd: string = process.cwd()): CredentialMaskingConfig {
  let merged = { ...DEFAULT_CREDENTIAL_MASKING_CONFIG }
  merged = mergeCredentialMaskingFile(merged, join(MIPHAM_HOME, 'config.yml'), true)
  merged = mergeCredentialMaskingFile(merged, join(cwd, MIPHAM_DIR, 'config.yml'), false)
  return merged
}

/**
 * User-level masking policy only (`~/.mipham/config.yml`), without any project
 * section.
 *
 * The tool registry is one instance per daemon process, while sessions carry
 * different cwds (`createToolRegistry()` in `daemon/server.ts` is memoized) —
 * so a project's section cannot be applied to it without leaking one project's
 * policy into another session. User level is the only scope that is true for
 * every session the registry serves.
 */
export function loadUserCredentialMaskingConfig(): CredentialMaskingConfig {
  return mergeCredentialMaskingFile(
    { ...DEFAULT_CREDENTIAL_MASKING_CONFIG },
    join(MIPHAM_HOME, 'config.yml'),
    true,
  )
}

/**
 * Load background agent configuration from config sources.
 */
export function loadBackgroundAgentConfig(cwd: string = process.cwd()): BackgroundAgentConfig {
  const configPath = join(cwd, MIPHAM_DIR, 'config.yml')
  const userConfigPath = join(MIPHAM_HOME, 'config.yml')

  let merged = { ...DEFAULT_BACKGROUND_AGENT_CONFIG }

  const paths = [userConfigPath, configPath]
  for (const path of paths) {
    try {
      const raw = readRegularFileSync(path)
      if (raw === null) continue
      const parsed = parseYaml(raw) as Record<string, unknown>
      const section = parsed.background_agent as Partial<BackgroundAgentConfig> | undefined
      if (section) {
        merged = {
          auto_commit: section.auto_commit ?? merged.auto_commit,
          auto_push: section.auto_push ?? merged.auto_push,
          auto_worktree: section.auto_worktree ?? merged.auto_worktree,
          commit_coauthors: section.commit_coauthors ?? merged.commit_coauthors,
        }
      }
    } catch {
      // Silently skip malformed configs
    }
  }

  return merged
}

/**
 * Load cross-session messaging configuration from the same config sources.
 * Merges project-level over user-level. Returns defaults if no section present.
 */
export function loadCrossSessionConfig(cwd: string = process.cwd()): CrossSessionConfig {
  const configPath = join(cwd, MIPHAM_DIR, 'config.yml')
  const userConfigPath = join(MIPHAM_HOME, 'config.yml')

  let merged = { ...DEFAULT_CROSS_SESSION_CONFIG }

  const paths = [userConfigPath, configPath] // project wins (loaded last)
  for (const path of paths) {
    try {
      const raw = readRegularFileSync(path)
      if (raw === null) continue
      const parsed = parseYaml(raw) as Record<string, unknown>
      const section = parsed.cross_session as Partial<CrossSessionConfig> | undefined
      if (section) {
        merged = {
          crossSessionInbound: section.crossSessionInbound ?? merged.crossSessionInbound,
          dialogExpiry: section.dialogExpiry ?? merged.dialogExpiry,
        }
      }
    } catch {
      // Silently skip malformed configs
    }
  }

  return merged
}

/**
 * Decrypt any encrypted (`enc:v1:`) provider API keys in place, after config
 * merge. Plaintext (legacy / env-template) values pass through untouched. On
 * decrypt failure (missing/corrupt credential key) the key is cleared and a
 * warning is written, so the provider surfaces "apiKey not set" rather than
 * sending a garbage value.
 */
function decryptProviderApiKeys(providers: ProviderConfig[] | undefined): void {
  if (!providers) return
  // Same invariant as getProviderApiKey: only a string can carry the `enc:v1:`
  // prefix, so a malformed entry counts as "no key" instead of throwing on
  // `.startsWith` and taking the whole CLI down at startup.
  const isEncrypted = (p: ProviderConfig | null): boolean =>
    !!p && typeof p.apiKey === 'string' && p.apiKey.startsWith(ENC_PREFIX)
  if (!providers.some(isEncrypted)) return
  const key = getCredentialKey(MIPHAM_HOME)
  for (const p of providers) {
    if (!isEncrypted(p)) continue
    try {
      p.apiKey = decryptApiKey(p.apiKey, key)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      process.stderr.write(
        `⚠ Mipham Code: failed to decrypt API key for "${p.id}" (credential key missing/corrupt?): ${msg}\n`,
      )
      p.apiKey = ''
    }
  }
}

/**
 * Read a single provider's API key from config.yml, decrypting it if stored
 * encrypted. Returns null when the provider has no key or the key can't be
 * decrypted. Used by `/keys view` to show the plaintext key on request.
 */
export function getProviderApiKey(providerId: string, cwd: string = process.cwd()): string | null {
  // 两个文件都看，用户级在前（与 `loadConfig` 的合并顺序一致：项目先、用户后，
  // 于是用户级覆盖项目级）。
  //
  // 从前这里是 `isRegularFile(user) ? user : project` —— **只读第一个存在的文件**。
  // 用户级 config.yml 一旦存在（几乎总是存在），项目级里配的那把 key 就永远读不到：
  // `/keys view` 说「没有这个 key」，而引擎侧（`loadConfig` 两级合并）正在用它。
  // 同一个状态，两个读者两种答案。
  const paths = [join(MIPHAM_HOME, 'config.yml'), join(cwd, MIPHAM_DIR, 'config.yml')]

  for (const configPath of paths) {
    try {
      const raw = readRegularFileSync(configPath)
      if (raw === null) continue
      const doc = (parseYaml(raw) as Record<string, unknown>) || {}
      const providers = (doc.providers as Array<Record<string, unknown>>) || []
      const p = providers.find((x) => x.id === providerId)
      if (!p || typeof p.apiKey !== 'string') continue
      if (!p.apiKey.startsWith(ENC_PREFIX)) return p.apiKey
      // 解不开会抛 —— 落到 catch 报一句，再试下一份文件。
      return decryptApiKey(p.apiKey, getCredentialKey(MIPHAM_HOME))
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      process.stderr.write(`⚠ Mipham Code: failed to read API key for "${providerId}": ${msg}\n`)
    }
  }
  return null
}

/**
 * Persist an API key for a single provider to the user-level config.yml.
 * Reads the existing YAML, updates/replaces the provider's apiKey field,
 * and writes it back. Creates the config if it doesn't exist.
 *
 * Returns true on success, false on failure.
 */
export function saveProviderApiKey(providerId: string, apiKey: string): boolean {
  // API keys are user-level secrets — always persist to the user config, never
  // the project config (which lives in the repo and could be committed).
  const configPath = join(MIPHAM_HOME, 'config.yml')

  try {
    mkdirSync(MIPHAM_HOME, { recursive: true, mode: 0o700 })

    // Read existing config (or start fresh)
    let doc: Record<string, unknown> = {}
    const existing = readRegularFileSync(configPath)
    if (existing !== null) {
      doc = (parseYaml(existing) as Record<string, unknown>) || {}
    }

    // Find and update the provider in the providers array
    const providers = (doc.providers as Array<Record<string, unknown>>) || []
    const idx = providers.findIndex((p) => p.id === providerId)

    // Encrypt literal keys at rest (env-variable templates pass through).
    const storedKey = encryptApiKey(apiKey, getCredentialKey(MIPHAM_HOME))

    if (idx >= 0) {
      providers[idx] = { ...providers[idx], apiKey: storedKey }
    } else {
      // Provider not in config — append it
      providers.push({ id: providerId, apiKey: storedKey })
    }

    doc.providers = providers

    // Write back
    atomicWriteFileSync(configPath, stringifyYaml(doc), { mode: 0o600 })
    return true
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    process.stderr.write(`⚠ Mipham Code: failed to save API key for ${providerId}: ${msg}\n`)
    return false
  }
}
