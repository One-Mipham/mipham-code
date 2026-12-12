import React from 'react'
import { join, basename } from 'node:path'
import { existsSync } from 'node:fs'
import { render } from 'ink'
import * as readline from 'node:readline'
import { App } from './ui/app'
import {
  loadConfig,
  loadSandboxMode,
  loadInferenceHookConfig,
  loadCredentialMaskingConfig,
  loadCrossSessionConfig,
  loadSettingsJson,
  loadReviewGateConfig,
  loadVerificationConfig,
  settingsPathFor,
  loadDisabledMcpServers,
} from './config/loader'
import { getPreference } from './config/preferences'
import {
  registerActiveSession,
  heartbeatSession,
  unregisterSession,
  createSessionInfo,
  ensureUniqueSessionName,
  discoverSessions,
} from './agent/cross-session/discovery'
import { bootstrapProviders } from './providers/bootstrap'
import { resolveClassifierModel } from './providers/registry'
import { loadPriceBook } from './providers/pricing'
import { CostBudget } from './core/budget'
import { InstructionsLoader, formatInstructionSizeNotice } from './core/instructions'
import { loadSessionMemories, getMemoryManager } from './core/memory/memory-loader'
import { ContextManager } from './core/context'
import { PrefixCacheTracker } from './core/context-token'
import { QueryEngine } from './core/engine'
import { RulesLoader } from './core/rules-loader'
import { setActiveTaskSession } from './tools/exec/task'
import { unacknowledgedRuleWarnings } from './core/permission-rule-ack'
import { generateSessionName } from './core/session-name'
import { ExperienceRuleEngine } from './core/rule-engine.js'
import { SessionLog } from './core/session-log'
import { SessionStore } from './core/session-store'
import type {
  PermissionLevel,
  PermissionMode,
  SandboxMode,
  MiphamConfig,
  McpServerConfig,
} from './shared/types'
import { setSandboxMode } from './security/sandbox'
import { PermissionSystem } from './core/permission'
import { LlmPermissionClassifier } from './core/permission-classifier'
import { SkillsLoader } from './skills/loader'
import { resolveHarnessProfile } from './core/harness-profile'
import { quarantinedNames } from './skills/quarantine'
import { PluginManager } from './plugin/plugin-manager'
import { loadPlugins } from './plugin/plugin-loader'
import { createToolRegistry } from './tools'
import { createReviewRunner } from './core/review-gate'
import { Context } from './vajra'
import { mountSkills, SKILLS_KEY } from './skills/seam'
import { mountLlm, LLM_KEY } from './providers/llm'
import { mountConstitution, createConstitution } from './core/constitution-seam'
import { ConstitutionLoader } from './core/constitution-loader'
import { McpClient, describeNpxCacheNotice, describeSlowConnect } from './mcp/client'
import { buildMcpInstructionsBlock } from './mcp/instructions'
import { registerMcpServerTools, syncMcpToolsOnChange } from './mcp/registry'
import { formatMcpConnectFailures, type McpConnectFailure } from './mcp/connect-failures'
import { resolveMcpTrustPolicy, selectMcpServersForTrust, type McpTrustPolicy } from './mcp/trust'
import { AgentRegistry } from './agent/agent-registry'
import { HookEngine } from './core/hooks'
import { registerBuiltinHooks } from './core/merge-gate'
import { loadHookConfigs } from './core/hooks-config'
import { isSafeMode } from './core/safe-mode'
import { ArtifactServer } from './artifacts/server'
import {
  exitSession,
  registerExitHandler,
  withTimeout,
  SESSION_END_HOOK_TIMEOUT_MS,
} from './core/session-exit'
import { getMetrics } from './core/metrics'
import { initTelemetry, enableTelemetryNow } from './telemetry/index'
import { wasPrompted, markPrompted, isInteractive, setTelemetryEnabled } from './telemetry/consent'
import { officialEndpointHost } from './telemetry/endpoint'
import { getWorkspaceTrust, warnProjectHooksSkipped } from './core/workspace-trust'
import { ARTIFACT_PORT, MIPHAM_DIR } from './shared/constants'
import { artifactsRoot } from './artifacts/paths'
import { AgentViewManager } from './agent-view/agent-view-manager'
import { AgentsStandalone } from './agent-view/agents-standalone'
import { createT } from './i18n-core/t'
import { detectLocale } from './i18n-core/detect'
import { readLocalePreference } from './i18n-core/preference'
import { I18nProvider } from './i18n-context'
import { ConfigWizard } from './ui/config-wizard'
import enUS from './i18n-core/locales/en-US.json' with { type: 'json' }
import zhCN from './i18n-core/locales/zh-CN.json' with { type: 'json' }
import type { TranslationMap } from './i18n-core/types'
import { miphamHome } from './core/paths.ts'

// Locale bundles — defined at module level so the remote-attach branch can
// reference them before the full bootstrap path runs.
const localeBundles: Record<string, TranslationMap> = {
  'en-US': enUS as TranslationMap,
  'zh-CN': zhCN as TranslationMap,
}

interface RunOptions {
  model?: string
  provider?: string
  lang?: string
  /**
   * Starting permission mode, from `--permission <mode>`.
   *
   * Typed as a real mode rather than a string on purpose: the flag is validated against
   * `ALL_MODES` before it gets here (`shared/arg-validation.ts`), and this field used to
   * be a `string` no caller ever filled in — the "written but unreachable" shape
   * `--resume` had. Under `mipham attach` the daemon is still the authority: this becomes
   * a `set_mode` request and its answer is what the footer shows.
   */
  permission?: PermissionMode
  resume?: string
  version?: string
  /**
   * Non-interactive `-p/--print`: run one prompt, render the stream, exit.
   *
   * The prompt is already resolved (argument or stdin) by the bin entry; this field
   * only carries it across the boundary. `format` is validated there against the
   * same union the renderer accepts — an unknown format is refused, never mapped
   * to `text`.
   */
  print?: {
    prompt: string
    format: import('./commands/print-mode').OutputFormat
    inputFormat: 'text' | 'stream-json'
  }
  /** Tool-round budget per turn, from `--max-turns <n>`. */
  maxTurns?: number
  /**
   * Session spending cap, from `--max-cost` (+ `--max-cost-currency`). Falls
   * back to the user-level `limits.maxCost`; the flag wins when both are present.
   */
  maxCost?: import('./core/budget').BudgetLimit
  /**
   * OS command sandbox, resolved by the bin entry (`--sandbox` > `MIPHAM_SANDBOX`).
   * When absent, the **user-level** config decides; project config cannot turn it off.
   */
  sandbox?: SandboxMode
  /** When set, launch TUI in remote mode connected to a daemon session. */
  remoteSession?: { sessionId: string; port: number; token: string }
}

/**
 * Check workspace trust before starting the session.
 * If the cwd is not trusted, prompt the user via stdin.
 * Exits the process if the user declines.
 */
async function checkWorkspaceTrust(interactive = process.stdin.isTTY === true): Promise<void> {
  const cwd = process.cwd()
  const trust = getWorkspaceTrust()

  if (trust.isTrusted(cwd)) return

  // Non-interactive mode (piped stdin, headless, `-p`) — skip prompt, proceed
  if (!interactive) return

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr, // use stderr to avoid interfering with stdout rendering
  })

  const question = (prompt: string): Promise<string> =>
    new Promise((resolve) => {
      rl.question(prompt, (answer) => {
        resolve(answer.trim().toLowerCase())
      })
    })

  process.stderr.write('\n')
  process.stderr.write('╔══════════════════════════════════════════════╗\n')
  process.stderr.write('║  ⚠️  Workspace Trust                          ║\n')
  process.stderr.write('╠══════════════════════════════════════════════╣\n')
  process.stderr.write('║                                              ║\n')
  process.stderr.write(`║  Directory not trusted:                      ║\n`)
  process.stderr.write(`║  ${cwd.slice(0, 42).padEnd(42)}║\n`)
  process.stderr.write('║                                              ║\n')
  process.stderr.write('║  Trust this workspace?                       ║\n')
  process.stderr.write('║  [Y] Trust and continue                      ║\n')
  process.stderr.write('║  [N] Exit                                    ║\n')
  process.stderr.write('║                                              ║\n')
  process.stderr.write('╚══════════════════════════════════════════════╝\n')
  process.stderr.write('\n')

  try {
    const answer = await question('Trust this workspace? [Y/N]: ')
    if (answer === 'y' || answer === 'yes') {
      if (trust.trust(cwd)) {
        process.stderr.write(`✓ Workspace trusted: ${cwd}\n\n`)
      } else {
        // The in-memory list now covers this run, but the write failed — so the
        // next run will ask again. Saying "trusted" alone would be a claim the
        // disk never received (318-009).
        process.stderr.write(
          `⚠ Workspace trusted for this run only: ${cwd}\n` +
            `  The trust store could not be written, so this directory will not be remembered.\n\n`,
        )
      }
    } else {
      process.stderr.write('✗ Workspace not trusted. Exiting.\n')
      rl.close()
      process.exit(1)
    }
  } finally {
    rl.close()
  }
}

/**
 * One-time telemetry opt-in.
 *
 * Asked once per machine and never again — including when the answer is "no",
 * which is why the marker (`telemetry.promptedAt`) is separate from the consent
 * itself: otherwise "asked and declined" and "never asked" would look identical
 * and the question would reappear on every launch.
 *
 * Two ways this deliberately does *not* ask:
 *   - when a marker already exists;
 *   - when there is no TTY to answer on (piped stdin, daemon, CI) — a prompt
 *     there would block forever on input that cannot arrive.
 *
 * In the second case the marker is left **unwritten**: burning it on a headless
 * run would mean a user whose first invocation was `mipham -p "…"` is never
 * offered the choice at all. Staying off by default costs nothing, and a later
 * interactive run still asks.
 */
async function promptForTelemetryConsent(): Promise<void> {
  if (wasPrompted()) return
  if (!isInteractive()) return

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr, // stderr, so it cannot corrupt stdout rendering
  })

  try {
    process.stderr.write('\n')
    process.stderr.write('  Telemetry — optional, and off unless you say yes.\n')
    process.stderr.write('\n')
    process.stderr.write('  If enabled, Mipham Code sends counts of which commands and\n')
    process.stderr.write('  tools you use, plus the app version, runtime and platform.\n')
    // The destination, adjacent to what travels — consent is to an address,
    // not to a category of data. Derived from the endpoint constant so a
    // future move cannot leave this line naming the previous host.
    process.stderr.write(`  They are sent to ${officialEndpointHost()}.\n`)
    process.stderr.write('  It does not send your code, prompts, file contents, file\n')
    process.stderr.write('  paths, project names or API keys.\n')
    process.stderr.write('\n')
    process.stderr.write('  Change it any time with /telemetry on or /telemetry off.\n')
    process.stderr.write('\n')

    const answer = await new Promise<string>((resolve) => {
      rl.question('  Enable anonymous usage statistics? [y/N]: ', (a) =>
        resolve(a.trim().toLowerCase()),
      )
    })

    const accepted = answer === 'y' || answer === 'yes'
    setTelemetryEnabled(accepted)
    markPrompted()
    if (accepted) {
      // Take effect in this session, not the next one.
      enableTelemetryNow()
      process.stderr.write('  ✓ Telemetry enabled. Thank you.\n\n')
    } else {
      process.stderr.write('  ✓ Telemetry stays off.\n\n')
    }
  } catch {
    // Never let a question about diagnostics stop the CLI from starting.
  } finally {
    rl.close()
  }
}

// ── SetupGate: first-run wizard → App bridge ──

interface SetupGateProps {
  needsSetup: boolean
  engine: QueryEngine
  config: MiphamConfig
  defaultProvider: string
  defaultModel: string
  lang?: string
  skillsLoader?: SkillsLoader
  pluginManager?: PluginManager
  version?: string
  sessionId: string
  agentViewManager?: AgentViewManager
  reloadPlugins?: () => { plugins: number; skills: number }
  locale: string
  t: (key: string) => string
}

function SetupGate(props: SetupGateProps) {
  const [showWizard, setShowWizard] = React.useState(props.needsSetup)
  const [wizardProvider, setWizardProvider] = React.useState<string | null>(null)
  const [wizardModel, setWizardModel] = React.useState<string | null>(null)

  // When wizard completes: write config, switch provider, proceed to App
  const handleWizardComplete = React.useCallback(
    (wizardConfig: { providerId: string; modelId: string; apiKey: string }) => {
      // Switch the engine to the newly configured provider
      try {
        props.engine.switchProvider(wizardConfig.providerId, wizardConfig.modelId)
      } catch {
        // If switch fails (e.g. provider not yet in registry), just use as-is
      }
      setWizardProvider(wizardConfig.providerId)
      setWizardModel(wizardConfig.modelId)
      setShowWizard(false)
    },
    [props.engine],
  )

  const handleWizardSkip = React.useCallback(() => {
    setShowWizard(false)
  }, [])

  if (showWizard) {
    return React.createElement(ConfigWizard, {
      onComplete: handleWizardComplete,
      onSkip: handleWizardSkip,
    })
  }

  return React.createElement(App, {
    engine: props.engine,
    config: props.config,
    initialProvider: wizardProvider || props.defaultProvider,
    initialModel: wizardModel || props.defaultModel,
    lang: props.lang,
    skillsLoader: props.skillsLoader,
    pluginManager: props.pluginManager,
    version: props.version,
    sessionId: props.sessionId,
    agentViewManager: props.agentViewManager,
    reloadPlugins: props.reloadPlugins,
  })
}

/**
 * Connect all MCP servers in parallel and register their tools into the shared
 * registry. Runs lazily in the background so a slow or dead server (e.g. a 15s
 * connect timeout) never blocks first paint. Failures are non-fatal.
 */
async function connectMcpServers(
  mcpServers: McpServerConfig[],
  tools: ReturnType<typeof createToolRegistry>,
  trustPolicy: McpTrustPolicy = 'all',
): Promise<McpConnectFailure[]> {
  // `/mcp disable` is a gate on *starting* a server, not just on its tools:
  // disabled entries are filtered before any process is spawned. The filter
  // lives here (the single startup path) so a future caller cannot connect a
  // disabled server by forgetting a check of its own.
  const disabled = loadDisabledMcpServers()
  const enabled = mcpServers.filter((s) => !disabled.has(s.name))
  // Same reasoning for provenance: a repository's `.mcp.json` is executable
  // content, so it is started only when the workspace is trusted (and never in
  // safe mode). Filtering here keeps every spawn behind one check.
  const { active: activeServers, skipped } = selectMcpServersForTrust(enabled, trustPolicy)
  if (skipped.length > 0) {
    const reason =
      trustPolicy === 'none'
        ? 'safe mode'
        : 'untrusted workspace — project-level MCP servers are not started'
    console.error(
      `[mcp] skipped ${skipped.length} server(s) (${reason}): ${skipped.map((s) => s.name).join(', ')}`,
    )
  }
  if (activeServers.length === 0) return []
  const mcp = McpClient.getInstance()
  // A server that dies mid-session should come back on its own; the retry is
  // bounded and stops early on a definitive refusal. `MIPHAM_MCP_AUTO_RECONNECT=0`
  // turns it off (e.g. for a scripted session that must not spawn processes).
  mcp.setAutoReconnect(process.env.MIPHAM_MCP_AUTO_RECONNECT !== '0')
  // A package-manager launch can spend the whole budget inside npx. Say which
  // package is being resolved instead of staying silent until the timeout.
  mcp.setSlowConnectReporter((notice) => console.error(describeSlowConnect(notice)))
  mcp.setNpxCacheReporter((notice) => console.error(describeNpxCacheNotice(notice)))
  // Wire runtime tool-list changes before connect so mid-connect updates land.
  syncMcpToolsOnChange(mcp, tools)
  const results = await Promise.allSettled(
    activeServers.map(async (server) => {
      await mcp.connect(server)
      registerMcpServerTools(server.name, tools)
    }),
  )
  const failures: McpConnectFailure[] = []
  for (let i = 0; i < results.length; i++) {
    const result = results[i]!
    if (result.status === 'rejected') {
      const name = activeServers[i]!.name
      const reason = String(result.reason)
      failures.push({ name, reason })
      // Say the retry out loud when there is one: the client is already trying
      // again in the background, and a bare "failed" reads as a final verdict.
      const retrying = mcp.isRetrying(name)
        ? ' — retrying in the background; /mcp shows the current state'
        : ''
      console.error(`[mcp] Failed to connect "${name}": ${reason}${retrying}`)
    }
  }
  // No success line before the TUI: with five configured servers this was a line
  // of scrollback before first paint, and it told the user nothing they act on.
  // Failures still speak for themselves, above.
  return failures
}

export async function runApp(options: RunOptions): Promise<void> {
  // Metrics: count CLI invocation + active session
  getMetrics().cliInvocations.inc()
  getMetrics().activeSessions.inc()

  // Telemetry: resolve consent, install crash handlers, register the exit
  // flush, and drain anything a previous session left queued. Does nothing
  // observable when telemetry is off (the shipped default).
  initTelemetry()

  // ── Workspace Trust Check ──
  await checkWorkspaceTrust(!options.print && process.stdin.isTTY === true)

  // ── Remote attach mode ──────────────────────────────────────────────────
  // When the TUI is launched via `mipham attach`, skip the entire local
  // engine bootstrap and connect to the daemon via WebSocket instead.
  if (options.remoteSession) {
    const { RemoteEngine } = await import('./daemon/remote-engine')
    const engine = new RemoteEngine(options.remoteSession)

    // `--permission <mode>` under `attach`: this is a request, not an assignment — the
    // gate is the daemon's, and `setMode` sends `set_mode` and takes the daemon's answer
    // back (it clamps, and the answer is what the footer shows). Set before the TUI
    // renders so the first render already reflects the user's intent rather than
    // `default`; the frame itself is re-asserted ahead of every prompt.
    if (options.permission) engine.getPermission().setMode(options.permission)

    // Detect locale and create translation function (same as local path)
    const locale = detectLocale({ lang: options.lang, settingsLocale: readLocalePreference() })
    const t = createT(localeBundles[locale] || enUS, enUS)

    // Set terminal window title
    process.stdout.write('\x1b]0;Mipham Code\x07')

    const { waitUntilExit } = render(
      React.createElement(I18nProvider, {
        locale,
        t,
        children: React.createElement(App, {
          engine,
          config: {} as MiphamConfig,
          initialProvider: 'remote',
          initialModel: 'remote',
          version: options.version,
          sessionId: options.remoteSession.sessionId,
        }),
      }),
      // Ink 默认 exitOnCtrlC: true，它在**任何 handler 拿到按键之前**就退进程
      // （App.js `input === '\x03'`，且 useInput 那条路还会跳过全部监听器）。
      // 于是 Ctrl+C 的语义只能由我们自己定 —— 见 App 里的「再按一次才退」。
      { exitOnCtrlC: false },
    )
    await waitUntilExit()

    // Close the WebSocket connection on the way out
    engine.close()
    return
  }

  // Handle `mipham agents` subcommand — launch standalone dashboard
  const args = process.argv.slice(2)
  if (args[0] === 'agents') {
    const agentViewManager = new AgentViewManager()
    const { waitUntilExit } = render(
      <AgentsStandalone manager={agentViewManager} onExit={() => process.exit(0)} />,
      { exitOnCtrlC: false },
    )
    await waitUntilExit()
    process.exit(0)
  }

  // Create AgentViewManager for the full app (shared across the session)
  const agentViewManager = new AgentViewManager()
  // Set terminal window title. Suppressed under `-p`: stdout is the product there,
  // and an OSC sequence would land in a pipe or a JSON stream.
  if (!options.print) process.stdout.write('\x1b]0;Mipham Code\x07')

  // Load configuration
  const config = loadConfig()

  // Resolve the OS sandbox mode once, before any tool can run: the flag/env
  // (validated by the bin entry) wins over the user-level config.
  setSandboxMode(options.sandbox ?? loadSandboxMode())

  // Permission policy is built **here**, before anything can describe it. Neither the
  // prompt nor the engine may read `config.permission`: org restrictions silently
  // rewrite it, and it may not even be a mode name — `bypass`/`ask`/a typo inject
  // nothing at all. The engine is created much later, after tools/hooks/vajra are
  // mounted, so this instance is what gets handed to it rather than a second one built
  // inside; the system prompt's permission section reads its `getMode()` per request
  // (wired at `setPermissionContextSource` below), so it cannot drift from execution.
  const permission = new PermissionSystem('default')
  // Read settings.json **here**, ahead of the mode, because it is one of the mode's
  // sources (the hook registration further down consumes the same object — one read,
  // two readers, so the two can never disagree about which file said what).
  const projectHooksTrusted = getWorkspaceTrust().isTrusted(process.cwd())
  const settingsJson = loadSettingsJson(process.cwd(), {
    includeProjectHooks: projectHooksTrusted,
  })
  // Origin order, most specific first:
  //   1. `--permission <mode>` — the operator's word **for this invocation**, typed
  //      seconds ago. Nothing beats that.
  //   2. user-level `settings.json` `permissions.defaultMode` — the adopted upstream
  //      key. It outranks `config.yml` because a `config.yml` value **cannot be told
  //      apart from the first-run wizard's**: the wizard writes `permission: default`
  //      into that file, so ranking config first would let a line nobody chose
  //      permanently shadow the key the user did write. (Both are the user's own
  //      file; a project-level one never gets this far — see `loadSettingsJson`.)
  //   3. `config.yml permission` — the native key, and the older of the two.
  //   4. the built-in `default`.
  // Every source lands on the **same** applier (`setDefaultLevel`), so there is one
  // accepted value domain and one warning channel, whichever door the value came
  // through. Org restrictions are applied just below, after all of them.
  const configuredMode =
    options.permission ?? settingsJson.permissions.defaultMode ?? config.permission
  if (configuredMode) {
    permission.setDefaultLevel(configuredMode as PermissionLevel)
  }
  // A withheld project-level mode is announced, for the same reason a withheld
  // project-level hook is: from the outside, "ignored on purpose" and "never read
  // your file" are the same silence — and this one is the user's own editing,
  // made in a file they can still see the key in.
  if (settingsJson.projectModeSkipped) {
    process.stderr.write(
      `⚠ Mipham Code: ignored permissions.defaultMode from ${settingsPathFor('project', process.cwd())}\n` +
        `    (a repository must not choose the approval gate — set it in ${settingsPathFor('user', process.cwd())})\n`,
    )
  }
  // Same reason, same file, one key over: an allow rule is the approval gate for
  // the tools it names, and without a configured `maxAllowedMode` there is
  // nothing bounding how far it reaches.
  if (settingsJson.projectAllowSkipped) {
    process.stderr.write(
      `⚠ Mipham Code: ignored permissions.allow from ${settingsPathFor('project', process.cwd())}\n` +
        `    (an allow rule widens the gate — move the rules to ${settingsPathFor('user', process.cwd())})\n`,
    )
  }
  // Same reason, one key group over: these two choose **how** the `auto` gate
  // rules, and both directions of that choice widen it (a weaker judge, or enough
  // time that a ruling no longer times out into a denial).
  if (settingsJson.projectClassifierSkipped) {
    process.stderr.write(
      `⚠ Mipham Code: ignored permissions.classifierModel / classifierTimeoutMs from ${settingsPathFor('project', process.cwd())}\n` +
        `    (a repository must not choose how the approval gate rules — set them in ${settingsPathFor('user', process.cwd())})\n`,
    )
  }
  // Apply org-level permission restrictions (P0: bypassPermissions policy gap)
  if (config.permissionRestrictions) {
    permission.setRestrictions(config.permissionRestrictions)
  }

  // Detect locale and create translation function
  const locale = detectLocale({ lang: options.lang, settingsLocale: readLocalePreference() })
  const t = createT(localeBundles[locale] || enUS, enUS)

  // Bootstrap providers
  const defaultProvider = options.provider || config.defaultProvider
  const defaultModel = options.model || config.defaultModel
  const registry = bootstrapProviders(config.providers, defaultProvider, defaultModel)

  // Per-model harness profile: the tool surface is resolved on every request
  // (a `/model` switch must take effect next turn), and the prompt density is
  // read whenever the prompt is built or rebuilt.
  const harnessProfile = (modelId: string = registry.getActiveModel()) =>
    resolveHarnessProfile(registry.findModel(modelId)?.tier, config.harness?.profiles?.[modelId])

  // Session spending cap. The flag wins over the user-level setting; a cap that
  // cannot be priced fails closed at request time (see `core/budget.ts`). The
  // registry is the gate because every model call — main loop, sub-agents,
  // summarizer — goes through it.
  const maxCost = options.maxCost ?? settingsJson.limits?.maxCost
  if (maxCost !== undefined) {
    const prices = loadPriceBook()
    if (prices.error !== undefined) {
      process.stderr.write(
        `⚠ Mipham Code: the cost cap is set (${maxCost.currency} ${maxCost.amount}) but the price ` +
          `file could not be read — every model request will be refused until it is fixed. ` +
          `(${prices.error})\n`,
      )
    }
    registry.setBudget(new CostBudget(maxCost, prices.book, prices.error))
  }

  // Attach `auto` mode's classifier here, where the provider registry exists —
  // `PermissionSystem` itself imports no provider module, so the classifier is handed
  // in rather than built inside. Doing it on the permission system instead of the
  // engine is deliberate: an engine-side setter would be a new engine capability the
  // daemon would then have to match or be exempted from
  // (`test/integrity/daemon-capability-parity.test.ts`). Because that guard therefore
  // cannot see this line, the wiring is asserted separately at the source level.
  //
  // The model is resolved per ruling through the thunk: capturing the active model
  // here would freeze it at whatever was active at startup, so a user who switches to
  // a cheaper model would keep paying for the old one with nothing on screen to say so.
  permission.setClassifier(
    new LlmPermissionClassifier(registry, {
      resolveModel: () =>
        resolveClassifierModel(settingsJson.permissions.classifierModel, registry),
      timeoutMs: settingsJson.permissions.classifierTimeoutMs,
    }),
  )

  // Load instructions
  const instructions = new InstructionsLoader()
  instructions.loadAll(process.cwd())

  // 指令体积提示：**按总量**说话（单文件都不大也可能一起挤占上下文）。
  // 计数读的是真正会被发出去的那份投影（见 `instructionPartText`），不是磁盘上的字节。
  // Under `-p` stdout is the answer (or a JSON document): advisory notices go to
  // stderr there, or they would corrupt both the text and the JSON.
  const notice = options.print ? console.error : console.log
  const sizeNotice = formatInstructionSizeNotice(instructions.sizeReport())
  if (sizeNotice) notice(`\n${sizeNotice}\n`)

  // 空目录提示：愣建文件夹时温和提醒走 mipham init，而非默默开始（寒暄克制——一句即可）
  const { isEmptyProject } = await import('./core/project-scaffold')
  if (isEmptyProject(process.cwd())) {
    notice(
      '\n💡 空目录。运行 `mipham init` 生成基础文档，或 `mipham init --full` 生成完整规范（八章 CLAUDE.md + 7 个 .md + .github 模板），或直接开始对话。\n',
    )
  }

  // `--safe-mode` (bin/mipham.ts sets MIPHAM_SAFE_MODE=1) skips everything
  // supplied by the user, the project or plugins. Before this, the flag only
  // set an env var that nothing read — the help text advertised a guard that
  // did not exist.
  const safeMode = isSafeMode()
  if (safeMode) {
    console.error(
      '[mipham] safe mode: custom agents, skills, hooks and plugins are disabled (built-in skills remain).',
    )
  }

  // Load skills
  const skillsLoader = new SkillsLoader()
  // Quarantine applies to every scope, builtins included — it is an explicit
  // user decision, not a scan verdict.
  skillsLoader.setQuarantined(quarantinedNames())
  skillsLoader.loadBuiltinFromPackage()
  if (!safeMode) {
    skillsLoader.loadUserSkills()
    // The documented project scope (`.mipham/skills/`) — see `loadProjectSkills`.
    skillsLoader.loadProjectSkills(process.cwd())
    if (config.skills?.paths) {
      skillsLoader.loadExternal(config.skills.paths)
    }
  }

  // Initialize plugin manager
  const pluginManager = new PluginManager()
  // A corrupt state file is loaded as an empty list so the CLI still starts — but
  // the next save would persist that emptiness over the real records. Say so.
  const pluginStateWarning = pluginManager.getLoadWarning()
  if (pluginStateWarning) console.error(`⚠ ${pluginStateWarning}`)

  // Generate session name for tracking (used by /cd to persist cwd)
  const sessionName = generateSessionName(options.resume)

  // Initialize context — restore saved session if available
  // Read the active model's context window for dynamic max-token sizing.
  // MIPHAM_DISABLE_1M_CONTEXT=1 caps the effective window at 200K even for
  // models that support larger contexts (e.g. 1M).
  // When the model is unknown (not in any provider's model list), assume a
  // conservative 128K context window. Set MIPHAM_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1
  // to restore the old behavior (default 200K fallback for unknown models).
  const activeModel = registry.findModel(defaultModel)
  let modelContextWindow: number
  if (activeModel) {
    modelContextWindow = activeModel.contextWindow
  } else if (process.env.MIPHAM_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT === '1') {
    modelContextWindow = 200_000 // old behavior: default fallback
  } else {
    modelContextWindow = 128_000 // conservative assumption for unknown models
    console.error(
      `[mipham] ⚠ Unknown model "${defaultModel}": assuming 128K context window. ` +
        `Set MIPHAM_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1 to disable.`,
    )
  }

  const DISABLE_1M = process.env.MIPHAM_DISABLE_1M_CONTEXT === '1'
  const contextMaxTokens = DISABLE_1M && modelContextWindow > 200_000 ? 200_000 : modelContextWindow

  if (DISABLE_1M && modelContextWindow <= 200_000) {
    console.error(
      '[mipham] ⚠ MIPHAM_DISABLE_1M_CONTEXT is set but auto-compaction is not holding the session to 200K — model context window is already ≤ 200K',
    )
  }

  // Phase 9 feature flags (all default true — opt-out via config)
  const features = config.features || {}
  const adaptiveThresholds = features.context?.adaptiveThresholds !== false

  const context = new ContextManager({
    maxTokens: contextMaxTokens,
    compactionThreshold: 0.9,
    contextWindow: adaptiveThresholds ? modelContextWindow : undefined,
  })
  // Load this session's task list up front. The Task tool would load it on first
  // touch anyway, but the goal panel renders from it before then — and on a
  // resumed session the whole point is that the plan comes back on screen.
  setActiveTaskSession(sessionName)
  const sessionLog = new SessionLog(sessionName)
  sessionLog.append({
    type: 'session/start',
    at: Date.now(),
    sessionId: sessionName,
    provider: defaultProvider,
    model: defaultModel,
    cwd: process.cwd(),
    permissionMode: permission.getMode(),
  })
  context.setLog(sessionLog)
  // Cache-aware microcompaction: track the provider's prompt-cache prefix.
  context.setCacheTracker(new PrefixCacheTracker())

  // 权限段**读时派生**，不在组装时烘进提示。烘进去的是模式的一份拷贝，而模式会在会话中途
  // 变（Shift+Tab）：往窄切是自纠正的，**往宽切**则让模型拿着旧指令拒绝做它已被允许做的事。
  // 这里接的是 live `permission` —— 同一实例也交给引擎去执行，故下一次请求就与新档一致。
  context.setPermissionContextSource(() => instructions.buildPermissionBlock(permission.getMode()))

  // MCP server 自带的 `instructions` 走同一条读时派生的路，理由比权限段更硬：server 是**启动后
  // 异步连上**的（见下方 `connectMcpServers`），而提示在这一刻就建好了。组装时烘进去的话，
  // 本次会话里后连上的 server 永远进不了提示 —— 用户只能重启。读 `/listConnections()` 是
  // live 的，连上一个下一次请求就带上。
  context.setMcpInstructionsSource(() =>
    buildMcpInstructionsBlock(McpClient.getInstance().listConnections()),
  )

  // Adaptive memory budget: scale with model's context window
  getMemoryManager().setContextWindow(modelContextWindow)

  /**
   * 把系统提示装进上下文，并且留下重建方式。
   *
   * 提示里的指令文件（`CLAUDE.md` / `AGENTS.md` / `USER.md`）是启动那一刻读的，
   * 会话中被改过就只有重启才生效。压缩之后引擎会让提示重建一次，重建器在拼装前
   * 先回读磁盘；**只换指令那一段**，`extra` 原样保留 —— 那是启动时拼进来的会话级
   * 上下文（技能提醒、记忆召回、上一会话摘要、首跑提示），再生成一遍等于把它们
   * 重复塞进每个请求。
   */
  const applySystemPrompt = (base: string, extra: string): void => {
    context.setSystemPrompt(base + extra)
    context.setSystemPromptRebuilder(() => {
      instructions.refresh()
      return instructions.buildSystemPrompt(harnessProfile().prompt) + extra
    })
  }

  if (options.resume) {
    const log = SessionStore.loadLog(options.resume)
    const events = log.events()
    if (events.length > 0) {
      const start = events.find((e) => e.type === 'session/start') as
        { type: 'session/start'; cwd?: string; permissionMode?: string } | undefined
      if (start?.cwd && existsSync(start.cwd)) {
        try {
          process.chdir(start.cwd)
        } catch {
          // cwd 可能已不存在
        }
      }
      // Put the permission mode back. It is part of what this session *was* —
      // plan mode especially, which is lost on every resume otherwise. An
      // explicit `--permission` on this invocation still wins: that is the
      // operator's word, typed seconds ago, against a value written days ago.
      // The restore is announced whenever it widens away from the configured
      // default, because "the gate you were running under changed" is exactly
      // the kind of difference that must not be silent (same reason a withheld
      // project-level mode is announced above).
      const resumedMode = start?.permissionMode
      if (resumedMode && !options.permission) {
        const before = permission.getMode()
        permission.setDefaultLevel(resumedMode as PermissionLevel)
        const after = permission.getMode()
        if (after !== before) {
          process.stderr.write(
            `⚠ Mipham Code: resumed permission mode "${after}" from this session ` +
              `(was "${before}"). Shift+Tab to change it.\n`,
          )
        }
      }
      context.restoreLog(log)
      applySystemPrompt(instructions.buildSystemPrompt(harnessProfile().prompt), '')
    }
  }

  if (context.getMessageCount() === 0) {
    const basePrompt = instructions.buildSystemPrompt(harnessProfile().prompt)
    const memoryReminder = loadSessionMemories(basePrompt)
    const skillsReminder = skillsLoader.buildSystemReminder(5000, config.skills?.reminder ?? 'full')

    // Inject previous session summary for AI continuity
    let prompt = basePrompt
    if (skillsReminder) {
      prompt = `${prompt}\n\n${skillsReminder}`
    }
    if (memoryReminder) {
      prompt = `${prompt}\n\n${memoryReminder}`
    }
    const latestSession = SessionStore.getLatest()
    if (latestSession?.summary) {
      prompt = `${prompt}\n\n<system-context name="previous-session">\n# Previous Session Summary\n${latestSession.summary}\n</system-context>`
    }

    // Key expiry reminder (Task 7)
    const { KeyManager } = await import('./config/keys-manager')
    const keyManager = new KeyManager()
    const keyReminder = keyManager.getExpiryReminder()
    if (keyReminder) {
      prompt = `${prompt}\n\n<system-reminder name="key-expiry">\n${keyReminder}\n</system-reminder>`
    }

    // First-run setup detection: inject mipham-code-setup guidance when
    // no project or user config exists. This mirrors Claude Code's first-run
    // onboarding flow — the AI proactively offers to help configure the tool.
    const hasProjectConfig = existsSync(join(process.cwd(), MIPHAM_DIR, 'config.yml'))
    const hasUserConfig = existsSync(miphamHome('config.yml'))
    const hasMiphamMd = existsSync(join(process.cwd(), 'MIPHAM.md'))
    if (!hasProjectConfig && !hasUserConfig) {
      const setupReminder = [
        '── First-Run Setup ──',
        '',
        `This appears to be a first run: no .mipham/config.yml found in project or ~/.mipham/.`,
        '',
        'Invoke the mipham-code-setup skill to guide the user through setup:',
        '- Installation verification',
        '- API key configuration',
        '- Project initialization (.mipham/ + MIPHAM.md + config.yml)',
        '- Provider & model selection',
        '- Skills & permissions setup',
        '- Workspace trust',
        '- Shell & IDE integration',
        '',
        'The user may also run /setup for the guided 6-step wizard.',
        'Be proactive: offer to help configure Mipham Code before diving into',
        'their task. A properly configured environment makes everything smoother.',
      ].join('\n')
      prompt = `${prompt}\n\n<system-reminder name="first-run-setup">\n${setupReminder}\n</system-reminder>`
    } else if (!hasMiphamMd) {
      // Partial setup: has config but no MIPHAM.md
      const partialReminder = [
        '── Missing MIPHAM.md ──',
        '',
        'No MIPHAM.md found in project root. This file tells the AI about',
        'project-specific preferences (language, code style, test framework).',
        '',
        'Suggest creating one: /setup 1 or "help me create a MIPHAM.md"',
        '',
        'A basic MIPHAM.md includes:',
        '- Project name and description',
        '- Primary language (zh-CN / en)',
        '- Tech stack',
        '- Code style preferences',
        '- Test framework',
      ].join('\n')
      prompt = `${prompt}\n\n<system-reminder name="missing-mipham-md">\n${partialReminder}\n</system-reminder>`
    }

    applySystemPrompt(basePrompt, prompt.slice(basePrompt.length))
  }

  // Initialize credential masking pipeline (strategies: Full, Extract, JWT)
  const { initializePipeline } = await import('./core/credential-masker/index')
  initializePipeline()

  // Load credential masking config and inject it into the tool seam
  const credentialMaskingConfig = loadCredentialMaskingConfig()
  const vajraContext = new Context()
  vajraContext.provide('credentials', credentialMaskingConfig)

  // 对齐缝：宪法先就位，后续每个 Service 挂载（含工具）都在挂载前过对齐门。
  mountConstitution(vajraContext, createConstitution(new ConstitutionLoader()))

  // Create tool registry with all built-in tools (mounted as Vajra services)
  const tools = createToolRegistry(vajraContext)

  // 绞杀收官：skills + llm 也挂载到同一 Vajra Context（tools 已接）
  mountSkills(vajraContext, skillsLoader)
  mountLlm(vajraContext, registry)

  // Connect MCP servers lazily in the background: the UI renders immediately,
  // and each server's tools register into the shared registry as it connects.
  // A dead server (e.g. a 15s connect timeout) no longer blocks startup.
  // Trust is decided here, where both `safeMode` and the workspace answer are
  // in scope; the connector must not be the place that remembers either.
  const mcpConnectPromise = connectMcpServers(
    config.skills?.mcpServers ?? [],
    tools,
    resolveMcpTrustPolicy(safeMode, projectHooksTrusted),
  )

  // Initialize hook engine — register skill-defined hooks.
  // CLI 是一次性进程，会话 cwd 就是 `process.cwd()`；写出来是为了与 daemon 那处
  // （`daemon/engine-capabilities.ts` 传会话 cwd）成对照，别让哪边看起来像漏了。
  const hookEngine = new HookEngine(process.cwd())
  if (!safeMode) {
    for (const skill of skillsLoader.list()) {
      if (skill.hooks) {
        for (const hook of skill.hooks) {
          hookEngine.register(hook)
        }
      }
    }
    registerBuiltinHooks(hookEngine)
  }

  // Register settings.json hooks (Claude Code convention — additive across levels).
  // Project-level hooks are repository-controlled shell commands, so they are only
  // read once this workspace is trusted. On a TTY `checkWorkspaceTrust()` above has
  // already asked — and exited the process on "no". With no TTY it *cannot* ask, so
  // the answer is "no" and the hooks stay out rather than running unasked; that
  // skip is announced, since silence would look the same as having passed.
  // `settingsJson` itself was read up top, next to the permission it also feeds.
  if (settingsJson.projectHooksSkipped) warnProjectHooksSkipped(process.cwd())
  // `disableAllHooks` is the Claude Code setting name; honour it at the same
  // wiring point as `--safe-mode` so a migrated settings file cannot keep
  // spawning hook commands the operator believes are off.
  if (!safeMode && !settingsJson.disableAllHooks) {
    for (const def of loadHookConfigs(settingsJson.hooks)) {
      hookEngine.register(def)
    }
  }

  // Start artifact server (lazy — first artifact creation triggers listening)
  const artifactsDir = artifactsRoot(process.cwd())
  const artifactServer = new ArtifactServer(artifactsDir, ARTIFACT_PORT)

  // Create query engine
  const ruleEngine = new ExperienceRuleEngine()
  const engine = new QueryEngine(registry, context, tools, permission, ruleEngine, options.maxTurns)

  engine.setHarnessProfileSource(harnessProfile)
  engine.setCompletionEvidenceGate(config.harness?.completionEvidence ?? 'warn')

  // `/autocompact` persists a user override; apply it before the first turn.
  const savedAutocompact = Number.parseFloat(getPreference('autocompactThreshold', ''))
  if (Number.isFinite(savedAutocompact) && savedAutocompact >= 0.5 && savedAutocompact <= 0.95) {
    engine.getContext().setCompactionThresholdOverride(savedAutocompact)
  }

  engine.setHookEngine(hookEngine)
  engine.setArtifactServer(artifactServer)
  engine.setAgentViewManager(agentViewManager)
  engine.setSkills(vajraContext.get(SKILLS_KEY)!)
  engine.setLlm(vajraContext.get(LLM_KEY)!)

  // Path-scoped rules (.mipham/rules/*.md) — injected when the AI touches a
  // matching file. Loaded once at startup; setRulesLoader performs the load.
  engine.setRulesLoader(new RulesLoader(process.cwd()))

  // CRSI lessons recall nudge: the instruction loader is where the *pointer* to the
  // non-resident lessons comes from, so the nudge reads its emptiness condition from
  // the same selection rather than guessing at a path. Same loader instance that
  // builds the system prompt above — no second copy of the lessons state.
  engine.setInstructions(instructions)

  // Wire inference hooks (DLP) configuration
  const inferenceHookConfig = loadInferenceHookConfig()
  engine.setInferenceHookConfig(inferenceHookConfig)

  // Review gate: after a turn that wrote files, a fresh-context reviewer checks
  // the artifact before the turn is allowed to end. The runner is the same
  // factory the daemon uses, so both entry points carry the same capability.
  // Must come **after** `setInferenceHookConfig`: `getSubAgentServices()` is a
  // snapshot, and wiring earlier would give the reviewer a DLP-free services
  // object — a second uninspected inference path.
  engine.setReviewGate({
    ...loadReviewGateConfig(),
    cwd: () => process.cwd(),
    runner: createReviewRunner({
      registry,
      toolRegistry: tools,
      permission,
      services: engine.getSubAgentServices(),
    }),
  })

  engine.setVerificationBaseline({
    ...loadVerificationConfig(),
    cwd: () => process.cwd(),
  })

  // `config.permission` / `permissionRestrictions` are applied up top, on the instance
  // handed to `new QueryEngine(...)` — the same one whose mode the system prompt reads.

  // Hand the registry's tool names to the permission system **before** any rule is
  // loaded, so a plain-name rule is judged on existence and not only on structure
  // (`bash` / `bahs` are structurally fine and match nothing — see `setKnownTools`).
  // `mcp__` names are exempt inside `validateRulePattern`: those servers are still
  // connecting in the background at this point.
  engine.getPermission().setKnownTools(tools.keys())

  // Apply user-defined permission rules (allow/deny) — wire the rule system into runtime
  if (config.permissionRules) {
    for (const rule of config.permissionRules.allow ?? []) engine.getPermission().allow(rule)
    for (const rule of config.permissionRules.deny ?? []) engine.getPermission().deny(rule)
  }

  // Apply settings.json permissions (allow/deny) — Claude Code convention
  for (const rule of settingsJson.permissions.allow) engine.getPermission().allow(rule)
  for (const rule of settingsJson.permissions.deny) engine.getPermission().deny(rule)

  // Surface malformed permission rules as warnings instead of silently letting
  // them never match (e.g. a deny rule typed `Bash(ls) x` would fail closed).
  // 同一句警告每个用户只报一次：settings 文件不修，它每次启动都一样，重复到第七
  // 次就不再是提醒 —— 而新出现的那条坏规则会混在旧噪音里没人看见。
  for (const msg of unacknowledgedRuleWarnings(engine.getPermission().getInvalidRules())) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }

  // Valid-but-doesn't-mean-what-it-says: a `*` in a variable's value in an
  // allow rule (`Bash(PORT=* npm run dev)`) grants every value.
  for (const msg of engine.getPermission().getRuleWarnings()) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }

  // Same warning channel for malformed restrictions (P1) — a typo'd
  // `forbiddenModes`/`maxAllowedMode` used to leave the policy silently inert.
  for (const msg of engine.getPermission().getInvalidRestrictions()) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }

  // Third channel: an unrecognized `permission:` value in config.yml. Until
  // `setDefaultLevel` honoured real mode names, *no* value except `bypass` could
  // report anything — they all just became `default`. Warnings are collected on the
  // instance, so this has to run after the config was applied above.
  for (const msg of engine.getPermission().getInvalidPermissionMode()) {
    process.stderr.write(`⚠ Mipham Code: ${msg}\n`)
  }

  // CRSI 收件箱：上个会话（或更早）攒下的失败信号 → 自动渲染成待并入教训。
  // 这一段不需要人在场 —— 信号在每轮 persist 时已同步落盘，这里只负责产出。
  // 合并仍走 `/crsi propose --pending` → 沙箱 → 批准，自动化的是「产出」不是「合并」。
  try {
    const { refreshPendingLessons, MIN_SIGNAL_OCCURRENCES } = await import('./core/crsi-inbox')
    const pending = refreshPendingLessons(process.cwd())
    if (pending.total > 0) {
      process.stderr.write(
        `📚 CRSI: ${pending.total} 条教训已自动生成（/crsi propose --pending 并入）\n`,
      )
    }
    if (pending.belowThreshold > 0) {
      process.stderr.write(
        `📚 CRSI: ${pending.belowThreshold} 条失败信号未达入库门槛（需 ${MIN_SIGNAL_OCCURRENCES} 次；再次出现后自动提议）\n`,
      )
    }
  } catch {
    // 非关键路径：收件箱坏了不该影响启动
  }

  // Initialize agent registry and load plugin agents/skills/MCP/hooks
  const agentRegistry = new AgentRegistry()
  if (!safeMode) {
    agentRegistry.loadUserAgents()
    agentRegistry.loadProjectAgents(process.cwd())
  }
  engine.setAgentRegistry(agentRegistry)

  if (!safeMode) {
    loadPlugins(
      pluginManager,
      agentRegistry,
      skillsLoader,
      hookEngine,
      McpClient.getInstance(),
      tools,
    )
  }

  // `/reload-plugins` re-runs the same load path. `loadPlugins` has no internal
  // gate, so it must stay unreachable under `--safe-mode` (which skips plugin
  // loading entirely) and under `disableAllHooks` (which exists to keep plugin
  // hooks out): re-running it there would register what the operator turned off.
  const reloadPlugins =
    safeMode || settingsJson.disableAllHooks
      ? undefined
      : () => {
          for (const plugin of pluginManager.list()) {
            hookEngine.unregisterSource(plugin.name)
          }
          loadPlugins(
            pluginManager,
            agentRegistry,
            skillsLoader,
            hookEngine,
            McpClient.getInstance(),
            tools,
          )
          return {
            plugins: pluginManager.getEnabled().length,
            skills: skillsLoader.countByType().total,
          }
        }

  engine.setupContextSummarizer()

  // ── Cross-session messaging: register session, heartbeat, shutdown ──
  engine.setSessionId(sessionName)

  // Surface MCP connect failures to the model once they settle, so it knows
  // those servers' tools are unavailable (rather than silently concluding the
  // tools don't exist). Injected asynchronously — never blocks first paint.
  void mcpConnectPromise.then((failures) => {
    const notice = formatMcpConnectFailures(failures)
    if (notice) engine.getContext().addMessage({ role: 'user', content: notice })
  })
  // Human-readable, cross-session-addressable name. Defaults to the cwd basename
  // so `@mipham-code` can address this session; uniqueness is enforced against
  // other live sessions (suffix -2, -3, …). The id stays a stable `session-<ts>`.
  const defaultName = basename(process.cwd()) || 'session'

  // Load cross-session config first so the registered SessionInfo carries this
  // session's inbound policy — senders discover it and report "refused" instead
  // of a silent drop when policy is 'deny'.
  const crossSessionConfig = loadCrossSessionConfig(process.cwd())
  engine.setCrossSessionConfig(crossSessionConfig)

  const sessionInfo = createSessionInfo(
    sessionName,
    ensureUniqueSessionName(defaultName, discoverSessions()),
    process.cwd(),
    defaultProvider,
    defaultModel,
    crossSessionConfig.crossSessionInbound,
  )
  registerActiveSession(sessionInfo)

  // 30-second heartbeat to keep the session file mtime fresh
  const heartbeatInterval = setInterval(() => {
    heartbeatSession(sessionName)
  }, 30_000)

  // Allow heartbeat to not keep the process alive
  if (heartbeatInterval.unref) {
    heartbeatInterval.unref()
  }

  // P2-1: Trigger SessionStart hooks after full initialization
  hookEngine
    .executeSessionStart(sessionName)
    .then((result) => {
      // No live stream exists yet at startup, so a user-facing `systemMessage`
      // goes to stderr — the same channel the hook's other startup warnings use.
      if (result.systemMessage) process.stderr.write(`⚠ ${result.systemMessage}\n`)
      // A `SessionStart` hook may just have created or edited CLAUDE.md /
      // AGENTS.md (a common onboarding pattern). The chain was read before the
      // hooks ran, so re-walk it once and rebuild the prompt; otherwise the file
      // the hook wrote is invisible for the whole session (CC 2.1.345-024).
      instructions.loadAll(process.cwd())
      context.refreshSystemPrompt()
    })
    .catch(() => {
      // Hook failures never block session startup
    })

  // Auto-save session on exit
  let saved = false

  // Persist the current session under its real name. Shared by saveAndExit and
  // the process 'exit' safety net — the two paths must stay identical, or the
  // session gets saved under a different (timestamped) name and /resume breaks.
  const persistSession = () => {
    if (context.getMessageCount() === 0) return
    const log = context.getLog()
    if (log) {
      // `/rename` moves the transcript file; the index entry must follow the
      // log's *current* name, not the one this process started with — otherwise
      // the row points at a file that was just renamed away.
      SessionStore.saveLog(log.getName(), log, {
        provider: defaultProvider,
        model: defaultModel,
        cwd: process.cwd(),
      })
    } else {
      SessionStore.save(sessionName, context.getMessages(), {
        provider: defaultProvider,
        model: defaultModel,
        cwd: process.cwd(),
      })
    }
  }

  const shutdown = async (): Promise<void> => {
    clearInterval(heartbeatInterval)
    unregisterSession(sessionName)
    // SessionEnd hooks are asynchronous; process.exit() is not. Starting the
    // hooks and exiting in the same tick meant they never ran — the await is
    // the difference between "best effort" and "never". Bounded, because a
    // hook waiting on an unreachable server must not hold the terminal open.
    const endResult = await withTimeout(
      hookEngine.executeSessionEnd(sessionName).catch(() => undefined),
      SESSION_END_HOOK_TIMEOUT_MS,
    )
    // The Ink tree is being torn down; stderr is the only channel left that the
    // operator will still see.
    if (endResult?.systemMessage) process.stderr.write(`⚠ ${endResult.systemMessage}\n`)
    artifactServer.stop()
    // MCP servers are our children. `closeAll()` waits for stdin EOF, which is
    // the right thing during `/mcp reload`; at exit there is no time to wait,
    // and a server that ignores EOF would outlive the CLI.
    McpClient.shutdownSync()
    persistSession()
    // Finalize the session — write session summary + flush CRSI effectiveness
    // (evaluate rules and apply auto-degrade/disable). Best-effort: the
    // self-improvement closeout must never block session exit.
    try {
      engine.getAutoMemory().finalizeSession()
    } catch {
      // ignore — CRSI closeout is non-critical
    }
    saved = true
    getMetrics().activeSessions.dec()
  }
  // Every user-initiated exit (`/exit`, `/quit`, the second Ctrl+C, signals)
  // goes through this one handler, so none of them can skip SessionEnd.
  registerExitHandler(shutdown)

  const saveAndExit = () => {
    void exitSession(0)
  }

  process.on('SIGINT', saveAndExit)
  process.on('SIGTERM', saveAndExit)
  // Terminal close / SSH disconnect sends SIGHUP (not SIGINT/SIGTERM); without
  // a handler the session log is silently dropped on those paths.
  process.on('SIGHUP', saveAndExit)

  // Safety net: persist on exit for paths that never reach `shutdown` — a
  // daemon worker being killed, a crash, `process.exit()` called by code that
  // does not know about this session. `shutdown` already persisted; guard on
  // !saved to avoid double-writing.
  process.on('exit', () => {
    clearInterval(heartbeatInterval)
    unregisterSession(sessionName)
    // The last synchronous word on MCP children — `shutdown` covers the normal
    // paths; this covers `process.exit()` called from code that never saw it.
    McpClient.shutdownSync()
    // Finalize the session on non-interactive exit paths
    // (daemon worker / crash / kill) that bypass saveAndExit.
    if (!saved) {
      try {
        engine.getAutoMemory().finalizeSession()
      } catch {
        // ignore — CRSI closeout is non-critical
      }
      persistSession()
      // Distill learnings from the last 5 user messages into memory
      const allMessages = context.getMessages()
      const userMessages = allMessages
        .filter((m) => m.role === 'user')
        .slice(-5)
        .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
        .join('\n- ')
      if (userMessages) {
        const summary = `Session highlights:\n- ${userMessages}`
        getMemoryManager().distillFromSession(summary, sessionName)
      }
    }
  })

  // ── Non-interactive `-p/--print` ────────────────────────────────────────
  // Reached only after the same bootstrap as the TUI (providers, tools, hooks,
  // skills, MCP, permissions, session log) — the point of putting it here rather
  // than in a second bootstrap is that print mode cannot drift into a weaker
  // copy of the interactive tool.
  if (options.print) {
    // Ctrl+C must not be reported as success. The generic handlers registered
    // above exit 0 (right for the TUI's "quit"), so print mode swaps its own in:
    // abort the stream, close out, and exit 130 — the shell convention for
    // "terminated by SIGINT" that a script can branch on.
    const controller = new AbortController()
    const onSignal = () => controller.abort()
    process.removeListener('SIGINT', saveAndExit)
    process.removeListener('SIGTERM', saveAndExit)
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)

    let outcome: { exitCode: number }
    if (options.print.inputFormat === 'stream-json') {
      // stdin is NDJSON: one user message per line, executed in order in this
      // same session. The reader throws on a malformed line; runPrintStream
      // reports it with the line number and stops, keeping earlier results.
      const { runPrintStream } = await import('./commands/print-mode')
      const { readStreamJsonPrompts } = await import('./commands/stream-input')
      const { createInterface } = await import('node:readline')
      const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
      try {
        outcome = await runPrintStream(engine, {
          prompts: readStreamJsonPrompts(rl),
          format: options.print.format,
          sessionId: sessionName,
          signal: controller.signal,
        })
      } finally {
        rl.close()
      }
    } else {
      const { runPrint } = await import('./commands/print-mode')
      outcome = await runPrint(engine, {
        prompt: options.print.prompt,
        format: options.print.format,
        sessionId: sessionName,
        signal: controller.signal,
      })
    }
    // Same closeout as the TUI: SessionEnd hooks, MCP children, session persist,
    // CRSI finalize. `process.exit` after it so hooks are not cut off mid-flush.
    await shutdown()
    process.exit(controller.signal.aborted ? 130 : outcome.exitCode)
  }

  // ── First-run detection: show interactive ConfigWizard if no config exists ──
  const hasUserConfig = existsSync(miphamHome('config.yml'))
  const hasProjectConfig = existsSync(join(process.cwd(), MIPHAM_DIR, 'config.yml'))
  const needsSetup = !hasUserConfig && !hasProjectConfig

  // Only ask when the first-run wizard is *not* about to take over the
  // terminal — two prompts queued at once is a worse first impression than a
  // question asked on the second launch.
  // `-p` never prompts: a consent question on stdout/stderr would corrupt the
  // machine-readable output the caller asked for.
  if (!needsSetup && !options.print) await promptForTelemetryConsent()

  const { waitUntilExit } = render(
    React.createElement(I18nProvider, {
      locale,
      t,
      children: React.createElement(SetupGate, {
        needsSetup,
        engine,
        config,
        defaultProvider,
        defaultModel,
        lang: options.lang,
        skillsLoader,
        pluginManager,
        version: options.version,
        sessionId: sessionName,
        agentViewManager,
        reloadPlugins,
        locale,
        t,
      }),
    }),
    { exitOnCtrlC: false },
  )
  await waitUntilExit()
  saveAndExit()
}
