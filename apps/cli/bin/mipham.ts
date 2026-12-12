#!/usr/bin/env bun
/**
 * Mipham Code — Bun-native entry point for compiled binary.
 * Used by `bun build --compile` to produce standalone executables.
 */

export {} // ensure module scope (prevents global name collisions)

import { DAEMON_ENTRY, userArgs } from '../src/daemon/launch'

/**
 * Daemon HTTP calls authenticate even on loopback — the peer address is not an
 * identity. The token file is created 0600 by the daemon; when it is absent
 * (no daemon started yet) the call goes out unauthenticated and the daemon
 * answers 401, which the caller reports.
 */
async function daemonFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { readTokenFile } = await import('../src/daemon/auth')
  const { join } = await import('node:path')
  const { existsSync } = await import('node:fs')
  const { homedir } = await import('node:os')
  const tokenPath = join(homedir(), '.mipham', 'daemon.token')
  const token = existsSync(tokenPath) ? readTokenFile(tokenPath) : ''
  return fetch(input, {
    ...init,
    headers: {
      ...((init.headers as Record<string, string> | undefined) ?? {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
}

async function runWorkflowCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'workflow') return false

  const { Command } = await import('commander')
  const program = new Command()

  program.name('mipham workflow').description('Workflow orchestration commands')

  program
    .command('run <script>')
    .description('Run a workflow script')
    .option('--args <json>', 'JSON arguments for the workflow')
    .action(async (scriptPath: string, opts: { args?: string }) => {
      const { readFileSync } = await import('node:fs')
      const { runWorkflow } = await import('../src/workflow/runtime')
      const { loadConfig } = await import('../src/config/loader')
      const { bootstrapProviders } = await import('../src/providers/bootstrap')
      const { ContextManager } = await import('../src/core/context')
      const { QueryEngine } = await import('../src/core/engine')
      const { createToolRegistry } = await import('../src/tools')

      const script = readFileSync(scriptPath, 'utf-8')
      const workflowArgs = opts.args ? JSON.parse(opts.args) : {}

      // Bootstrap minimal engine
      const config = loadConfig()
      const registry = bootstrapProviders(
        config.providers,
        config.defaultProvider,
        config.defaultModel,
      )
      const context = new ContextManager({ maxTokens: 200_000, compactionThreshold: 0.9 })
      const tools = createToolRegistry()
      const engine = new QueryEngine(registry, context, tools)
      engine.setupContextSummarizer()

      const result = await runWorkflow(script, engine, workflowArgs)
      console.log(JSON.stringify(result, null, 2))
      process.exit(0)
    })

  program
    .command('list')
    .description('List all workflow runs')
    .action(async () => {
      const { listRuns } = await import('../src/workflow/journal')
      const runs = listRuns()
      if (runs.length === 0) {
        console.log('No workflow runs found.')
      } else {
        runs.forEach((r) => console.log(r))
      }
      process.exit(0)
    })

  program
    .command('resume <runId>')
    .description('Resume a paused workflow')
    .action(async (runId: string) => {
      const { loadJournal } = await import('../src/workflow/journal')
      const entries = loadJournal(runId)
      if (entries.length === 0) {
        console.log(`No journal found for run: ${runId}`)
      } else {
        console.log(`Resuming workflow ${runId} with ${entries.length} journal entries...`)
        // Replay completed agents, continue from last state
      }
      process.exit(0)
    })

  program
    .command('stop <runId>')
    .description('Stop a running workflow')
    .action(async (runId: string) => {
      console.log(`Stopping workflow ${runId}...`)
      // Mark workflow as stopped in state
      process.exit(0)
    })

  // Commander will handle --help, unknown commands, etc.
  // Skip node + script + the leading `workflow` keyword (already matched by the
  // caller); `from: 'user'` stops commander from stripping two more elements.
  await program.parseAsync(process.argv.slice(3), { from: 'user' })
  return true
}

async function runPluginCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'plugin') return false

  const { Command } = await import('commander')
  const program = new Command()

  program.name('mipham plugin').description('Plugin management commands')

  program
    .command('install <path>')
    .description('Review a plugin; install it with --approve <digest>')
    .option('--approve <digest>', 'install exactly the files with this reviewed digest')
    .action(async (sourcePath: string, opts: { approve?: string }) => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const { renderReviewCard } = await import('../src/plugin/plugin-review')
      const manager = new PluginManager()
      if (!opts.approve) {
        const review = manager.review(sourcePath)
        console.log(renderReviewCard(review))
        process.exit(review.errors.length > 0 ? 1 : 0)
      }
      const result = manager.install(sourcePath, {
        expectedDigest: opts.approve.replace(/^sha256:/, ''),
      })
      console.log(result.message)
      process.exit(result.success ? 0 : 1)
    })

  program
    .command('list')
    .description('List installed plugins')
    .action(async () => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const manager = new PluginManager()
      const plugins = manager.list()
      if (plugins.length === 0) {
        console.log('No plugins installed.')
      } else {
        for (const p of plugins) {
          const status = p.enabled ? 'enabled' : 'disabled'
          console.log(`${p.name} v${p.version} [${status}] — ${p.installedAt}`)
        }
      }
      process.exit(0)
    })

  program
    .command('remove <name>')
    .description('Remove an installed plugin')
    .action(async (name: string) => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const manager = new PluginManager()
      const removed = manager.remove(name)
      if (removed) {
        console.log(`Plugin "${name}" removed.`)
      } else {
        console.log(`Plugin "${name}" not found.`)
      }
      process.exit(removed ? 0 : 1)
    })

  program
    .command('enable <name>')
    .description('Enable a disabled plugin')
    .action(async (name: string) => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const manager = new PluginManager()
      const enabled = manager.enable(name)
      if (enabled) {
        console.log(`Plugin "${name}" enabled.`)
      } else {
        console.log(`Plugin "${name}" not found.`)
      }
      process.exit(enabled ? 0 : 1)
    })

  program
    .command('disable <name>')
    .description('Disable an enabled plugin')
    .action(async (name: string) => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const manager = new PluginManager()
      const disabled = manager.disable(name)
      if (disabled) {
        console.log(`Plugin "${name}" disabled.`)
      } else {
        console.log(`Plugin "${name}" not found.`)
      }
      process.exit(disabled ? 0 : 1)
    })

  program
    .command('install-npm <package>')
    .description('Install a plugin from the npm registry')
    .action(async (packageName: string) => {
      const { PluginManager } = await import('../src/plugin/plugin-manager')
      const manager = new PluginManager()
      const result = manager.installFromNpm(packageName)
      console.log(result.message)
      process.exit(result.success ? 0 : 1)
    })

  program
    .command('validate <path>')
    .description('Validate a plugin directory (use --strict to fail on warnings)')
    .option('--strict', 'exit non-zero when there are warnings')
    .action(async (dirPath: string, opts: { strict?: boolean }) => {
      const { validatePlugin, pluginValidationExitCode } =
        await import('../src/plugin/plugin-validator')
      const validation = validatePlugin(dirPath)
      const strict = opts.strict === true

      console.log(`Format: ${validation.format}`)
      if (validation.manifestPath) console.log(`Manifest: ${validation.manifestPath}`)
      for (const error of validation.errors) console.log(`  ✗ ${error}`)
      for (const warning of validation.warnings) console.log(`  ! ${warning}`)
      for (const note of validation.notes ?? []) console.log(`  · ${note}`)

      if (!validation.valid) {
        console.log('\nPlugin is not valid.')
      } else if (strict && validation.warnings.length > 0) {
        console.log('\nPlugin has warnings, and --strict treats them as failures.')
      } else if (validation.warnings.length > 0) {
        console.log('\nPlugin is valid, with warnings.')
      } else {
        console.log('\nPlugin is valid.')
      }
      process.exit(pluginValidationExitCode(validation, strict))
    })

  // Skip node + script + the leading `plugin` keyword (already matched by the
  // caller); `from: 'user'` stops commander from stripping two more elements.
  await program.parseAsync(process.argv.slice(3), { from: 'user' })
  return true
}

// ── Update self ────────────────────────────────────────────────────────────────

async function runUpdate(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'update' && args[0] !== 'upgrade') return false

  const { getCurrentVersion, backupConfig, performUpdate, restoreConfig, getConfigPath } =
    await import('../src/shared/update')

  const { existsSync } = await import('node:fs')

  const PACKAGE = '@miphamai/cli'

  const currentVersion = getCurrentVersion()
  console.log(`Mipham Code update`)
  console.log(`  Current: v${currentVersion}`)
  console.log(`  Checking npm registry for latest version...`)
  console.log()

  // Check latest version from npm with retry + mirror fallback.
  // Track which registry responded so we can use it for the install step too.
  let latestVersion = ''
  let workingRegistry = 'https://registry.npmjs.org/' // default
  try {
    const { execSync } = await import('node:child_process')

    // Registry fallback chain: npm default → npmmirror (China mirror)
    const attempts: Array<{ label: string; registry: string; timeout: number }> = [
      { label: 'npm registry', registry: 'https://registry.npmjs.org/', timeout: 10_000 },
      { label: 'npm registry (retry)', registry: 'https://registry.npmjs.org/', timeout: 20_000 },
      {
        label: 'npmmirror (China mirror)',
        registry: 'https://registry.npmmirror.com/',
        timeout: 15_000,
      },
    ]

    let lastError: Error | null = null

    for (const attempt of attempts) {
      try {
        const result = execSync(
          `npm view ${PACKAGE} version --json --registry=${attempt.registry}`,
          { encoding: 'utf-8', timeout: attempt.timeout, stdio: ['pipe', 'pipe', 'pipe'] },
        ).trim()
        latestVersion = result.replace(/"/g, '')
        if (latestVersion) {
          workingRegistry = attempt.registry
          break
        }
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        // Continue to next attempt
      }
    }

    if (!latestVersion && lastError) throw lastError
  } catch {
    console.log(`✗ Could not reach npm registry (network timeout)`)
    console.log()
    console.log(`  Manual update:`)
    console.log(`    npm install -g ${PACKAGE}@latest`)
    console.log()
    console.log(`  Or check: https://www.npmjs.com/package/${PACKAGE}`)
    process.exit(1)
  }

  if (!latestVersion) {
    console.log('✗ Could not determine latest version.')
    console.log(`  Check manually: https://www.npmjs.com/package/${PACKAGE}`)
    process.exit(1)
  }

  console.log(`  Latest:  v${latestVersion}`)
  console.log()

  // Compare versions
  if (currentVersion === latestVersion) {
    console.log(`✓ Already up to date (v${currentVersion})`)
    process.exit(0)
  }

  console.log(`→ New version available: v${currentVersion} → v${latestVersion}`)
  console.log()

  // Backup config before updating
  const backupPath = backupConfig(`update-v${currentVersion}`)
  if (backupPath) {
    console.log(`✓ Config backed up to: ${backupPath}`)
  }

  console.log()
  console.log(`Updating ${PACKAGE} to v${latestVersion}...`)

  const result = performUpdate(latestVersion, workingRegistry)
  if (!result.ok) {
    console.log()
    console.log(`✗ Update failed: ${result.reason ?? 'unknown error'}`)
    // 这句必须只说**我们知道的**：staging 之后最常见的失败（装在旁边那步挂了）压根没碰过
    // 旧树，此时沿用「未能恢复」就是在讲一件没发生的事。
    switch (result.installState) {
      case 'untouched':
        console.log(
          `  Your previous install (v${currentVersion}) was not touched — mipham still works.`,
        )
        break
      case 'restored':
        console.log(
          `  Your previous install (v${currentVersion}) has been restored — mipham still works.`,
        )
        break
      case 'unknown':
        console.log('  ⚠ Could not locate the global install path — unable to tell.')
        console.log(`    Check with: mipham --version`)
        break
      default:
        console.log('  ⚠ The previous install could not be restored.')
        console.log(`    Reinstall with: npm install -g ${PACKAGE}@${currentVersion}`)
    }
    if (backupPath && existsSync(backupPath)) {
      console.log(`  Your config backup is at: ${backupPath}`)
    }
    process.exit(1)
  }

  // Verify config survived
  const configPath = getConfigPath()
  if (existsSync(configPath)) {
    console.log()
    console.log(`✓ Config preserved: ${configPath}`)
  } else if (backupPath && existsSync(backupPath)) {
    console.log()
    console.log('⚠ Config was removed during update. Restoring from backup...')
    if (restoreConfig(backupPath)) {
      console.log(`✓ Config restored.`)
    }
  }

  console.log()
  if (result.verified) {
    // 自证已经跑过（包版本 + launcher 实跑），不再把验证推给用户。
    console.log(`✓ Updated to ${PACKAGE} v${latestVersion} — verified.`)
  } else {
    console.log(`⚠ Installed ${PACKAGE} v${latestVersion}, but could not verify it.`)
    console.log(`  ${result.reason ?? ''}`)
    console.log(`  Please check: mipham --version`)
    process.exit(1)
  }
  process.exit(0)
}

/**
 * One shape for "the daemon is not answering".
 *
 * Twelve call sites used to print the raw fetch error and exit. The error says
 * what failed and nothing about what to do, and it is the same situation every
 * time — so it gets one message: whether it is still running, and how to bring
 * it back. (The config lives at a fixed `~/.mipham/daemon.pid`, i.e. there is
 * exactly one daemon per user, so there is nothing to disambiguate between.)
 */
function reportDaemonUnreachable(port: number, err: unknown): never {
  console.error(`Failed to connect to daemon at port ${port}: ${String(err)}`)
  console.error('Check whether it is still running: mipham daemon status')
  console.error('Start it again: mipham daemon start')
  process.exit(1)
}

// ── Daemon lifecycle commands ──────────────────────────────────────────────────

async function runDaemonCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'daemon') return false

  const subcmd = args[1]

  if (subcmd === 'start') {
    const { getDaemonStatus } = await import('../src/daemon/index')
    const status = getDaemonStatus()
    if (status) {
      console.log(`Daemon already running (PID: ${status.pid}, Port: ${status.port})`)
      process.exit(0)
    }

    console.log('Starting daemon...')
    const { startDetachedDaemon } = await import('../src/daemon/launch')
    const launch = await startDetachedDaemon()
    if (!launch.ok) {
      console.error(`Failed to start daemon: ${launch.reason}`)
      process.exit(1)
    }
    console.log(`Daemon started (PID: ${launch.pid}, Port: ${launch.port})`)
    process.exit(0)
  }

  if (subcmd === 'stop') {
    const { getDaemonStatus } = await import('../src/daemon/index')
    const { terminateDaemonProcess } = await import('../src/daemon/launch')
    const status = getDaemonStatus()
    if (!status) {
      console.log('Daemon is not running.')
      process.exit(0)
    }
    const started = Date.now()
    // SIGTERM → wait → SIGKILL → wait. "Stopped" is printed only when the
    // process is confirmed gone; the old code printed it right after send().
    if (await terminateDaemonProcess(status.pid)) {
      console.log(`Daemon stopped (PID: ${status.pid})`)
      // 说清楚这一刀的后果：在这个 daemon 里跑着的后台会话（含 attach 中的那些）
      // 一起结束了。历史仍在库里 —— 重启 daemon 后重新 attach 即可接着用。
      // 不写「会重启」：没有任何东西会替你重启它。
      console.log(
        'Background sessions running in it have ended. Start it again with "mipham daemon start".',
      )
      process.exit(0)
    }
    console.error(
      `Failed to stop daemon (PID: ${status.pid}) after ${Date.now() - started}ms — it is still running.`,
    )
    process.exit(1)
  }

  if (subcmd === 'status') {
    const { getDaemonStatus } = await import('../src/daemon/index')
    const status = getDaemonStatus()
    if (status) {
      console.log(`Daemon: running`)
      console.log(`  PID:    ${status.pid}`)
      console.log(`  Port:   ${status.port}`)
      console.log(`  URL:    http://127.0.0.1:${status.port}`)
    } else {
      console.log(`Daemon: not running`)
    }
    process.exit(0)
  }

  if (subcmd === 'restart') {
    const { getDaemonStatus } = await import('../src/daemon/index')
    const { startDetachedDaemon, waitForDaemonExit } = await import('../src/daemon/launch')
    const status = getDaemonStatus()
    if (status) {
      try {
        process.kill(status.pid, 'SIGTERM')
      } catch {
        // Process may have already exited
      }
      // A fixed sleep here is a guess, and the guess is load-bearing:
      // startDetachedDaemon() opens by probing getStatus(), so a pid file the old
      // daemon has not unlinked yet reads as "already running" — restart would
      // then report success for a start it never performed. Wait for the old
      // daemon to be *gone*; if it never goes, refuse instead of starting blind.
      const waitStarted = Date.now()
      const gone = await waitForDaemonExit()
      if (!gone) {
        const waitedMs = Date.now() - waitStarted
        console.error(
          `Refusing to restart: old daemon (PID: ${status.pid}) is still running after ${waitedMs}ms`,
        )
        process.exit(1)
      }
    }

    const launch = await startDetachedDaemon()
    if (!launch.ok) {
      console.error(`Failed to restart daemon: ${launch.reason}`)
      process.exit(1)
    }
    console.log(`Daemon restarted (PID: ${launch.pid}, Port: ${launch.port})`)
    process.exit(0)
  }

  // Unknown subcommand
  console.error(`Unknown daemon command: mipham daemon ${subcmd}`)
  console.error('Usage: mipham daemon start|stop|status|restart')
  process.exit(1)
}

// ── Attach: connect TUI to a daemon session ────────────────────────────────

async function runAttachCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'attach') return false

  // `--permission <mode>` is the same flag here as on the interactive path, because it
  // is the same gate — it just lives on the other side of the socket. The request goes
  // out as `set_mode` when the TUI starts, and the daemon's answer is what the footer
  // shows: it clamps, so `--permission bypassPermissions` under an org cap comes back
  // narrower. Checked before the daemon is contacted: a misspelled mode is wrong whether
  // or not a daemon happens to be running.
  const { parsePermissionFlag, firstPositional } = await import('../src/shared/arg-validation')
  const permissionFlag = parsePermissionFlag(args)
  if (permissionFlag.kind === 'error') {
    console.error(permissionFlag.message)
    process.exit(1)
  }

  const { getPort, getDaemonStatus } = await import('../src/daemon/index')
  const { readTokenFile } = await import('../src/daemon/auth')
  const { join } = await import('node:path')
  // `readFileSync` 后面读 package.json 取版本还要用 —— 去掉的只是 token 那一处内联读法。
  const { readFileSync, existsSync } = await import('node:fs')
  const { homedir } = await import('node:os')

  // Check if daemon is running
  const status = getDaemonStatus()
  if (!status) {
    console.error('No daemon running. Start one with: mipham daemon start')
    process.exit(1)
  }

  const port = getPort()
  const tokenPath = join(homedir(), '.mipham', 'daemon.token')
  // 这个文件的读取只有 `auth.ts` 那一个读者 —— 曾经在这里内联过一份同样的
  // `existsSync + readFileSync`，而内联版没有类型闸：token 路径上放个 FIFO，
  // attach 会一声不响地挂住（同 `loadOrCreateToken` 修掉的那个形状）。
  const token = existsSync(tokenPath) ? readTokenFile(tokenPath) : ''

  // Fetch active sessions from daemon
  interface SessionInfo {
    id: string
    name: string
    cwd: string
    status: string
    model: string
    updatedAt: string
  }

  let sessions: SessionInfo[] = []
  try {
    const resp = await daemonFetch(`http://127.0.0.1:${port}/api/v1/sessions`)
    const data = (await resp.json()) as { ok: boolean; data?: { sessions: SessionInfo[] } }
    if (data.ok && data.data) {
      sessions = data.data.sessions.filter((s) => s.status === 'active' || s.status === 'idle')
    }
  } catch (err) {
    reportDaemonUnreachable(port, err)
  }

  const latestFlag = args.includes('--latest')
  // Skip flags **and the values of value-taking flags**: with `--permission plan <id>`
  // the old `args[1]` read `--permission` (starts with `-`, so no id) and silently fell
  // through to the session list — the flag would have looked accepted and done nothing.
  const sessionIdArg = firstPositional(args.slice(1)) ?? undefined

  let targetSession: SessionInfo | null = null

  if (latestFlag) {
    if (sessions.length === 0) {
      console.error('No active sessions found.')
      process.exit(1)
    }
    targetSession = sessions[0]! // Most recently updated active/idle session
  } else if (sessionIdArg) {
    targetSession =
      sessions.find((s) => s.id === sessionIdArg || s.id.startsWith(sessionIdArg)) ?? null
    if (!targetSession) {
      console.error(`Session "${sessionIdArg}" not found.`)
      if (sessions.length > 0) {
        console.error(`Available sessions:`)
        for (const s of sessions) {
          console.error(`  ${s.id.slice(0, 8)}  ${s.name}  [${s.status}]  ${s.cwd}`)
        }
      }
      process.exit(1)
    }
  } else {
    // List sessions and show usage
    if (sessions.length === 0) {
      console.log('No active sessions.')
    } else {
      console.log('Active sessions:')
      for (const s of sessions) {
        const shortId = s.id.slice(0, 8)
        console.log(`  ${shortId}  ${s.name}  [${s.status}]  ${s.model}  ${s.cwd}`)
      }
    }
    console.log()
    console.log('Usage:')
    console.log('  mipham attach <id>       Attach to a specific session')
    console.log('  mipham attach --latest   Attach to the most recent session')
    process.exit(0)
  }

  // Read version for the TUI header
  let version = '0.0.0'
  try {
    const pkgPath = join(import.meta.dirname!, '..', 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    version = pkg.version
  } catch {
    // fallback
  }

  // Launch TUI in remote mode — the engine will connect via WebSocket
  const { runApp } = await import('../src/index')
  await runApp({
    version,
    permission: permissionFlag.kind === 'ok' ? permissionFlag.mode : undefined,
    remoteSession: {
      sessionId: targetSession.id,
      port,
      token,
    },
  })
  return true
}

// ── Agent CLI: inspect and manage daemon agents ─────────────────────────────

async function runAgentCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'agents' && args[0] !== 'agent') return false

  const { getPort, getDaemonStatus } = await import('../src/daemon/index')

  // Check if daemon is running
  const status = getDaemonStatus()
  if (!status) {
    console.error('No daemon running. Start one with: mipham daemon start')
    process.exit(1)
  }

  const port = getPort()

  const baseUrl = `http://127.0.0.1:${port}`

  // ── mipham agents ──────────────────────────────────────────
  if (args[0] === 'agents') {
    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/agents`)
      const data = (await resp.json()) as {
        ok: boolean
        data?: {
          agents: Array<{
            id: string
            status: string
            agentType: string
            description: string
            createdAt: string
            sessionId: string
          }>
        }
      }
      if (!data.ok || !data.data) {
        console.error('Failed to fetch agents.')
        process.exit(1)
      }
      const agents = data.data.agents
      if (agents.length === 0) {
        console.log('No agents found.')
      } else {
        for (const a of agents) {
          const shortId = a.id.slice(0, 12)
          console.log(`${shortId}  [${a.status}]  ${a.agentType}  ${a.description}`)
        }
      }
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham agent <id|subcommand> ───────────────────────────
  const target = args[1]
  if (!target) {
    console.error('Usage: mipham agent <id|message|stop> [...]')
    process.exit(1)
  }

  // mipham agent message <id> [--content <text>]
  if (target === 'message') {
    const agentId = args[2]
    if (!agentId) {
      console.error('Usage: mipham agent message <id> [--content <text>]')
      process.exit(1)
    }

    let content = ''
    const contentFlagIdx = args.indexOf('--content')
    if (contentFlagIdx !== -1 && args[contentFlagIdx + 1]) {
      content = args[contentFlagIdx + 1]!
    } else {
      // Prompt for content interactively
      const { createInterface } = await import('node:readline')
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      content = await new Promise<string>((resolve) => {
        rl.question('Message: ', (answer) => {
          rl.close()
          resolve(answer)
        })
      })
    }

    if (!content.trim()) {
      console.error('Message content is required.')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/agents/${agentId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      })
      const data = (await resp.json()) as { ok: boolean; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Message sent to agent ${agentId}`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // mipham agent stop <id>
  if (target === 'stop') {
    const agentId = args[2]
    if (!agentId) {
      console.error('Usage: mipham agent stop <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/agents/${agentId}`, { method: 'DELETE' })
      const data = (await resp.json()) as { ok: boolean; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Agent ${agentId} stopped.`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // mipham agent <id> — show detail
  const agentId = target
  try {
    const resp = await daemonFetch(`${baseUrl}/api/v1/agents/${agentId}`)
    const data = (await resp.json()) as {
      ok: boolean
      data?: {
        agent: {
          id: string
          agentType: string
          description: string
          status: string
          kind: string
          sessionId: string
          createdAt: string
          completedAt?: string | null
          result?: string | null
          error?: string | null
          worktree?: string | null
          branch?: string | null
          prUrl?: string | null
          parentId?: string | null
        }
      }
      error?: string
    }
    if (!data.ok || !data.data) {
      console.error(`Error: ${data.error || 'Agent not found'}`)
      process.exit(1)
    }
    const a = data.data.agent
    console.log(`Agent: ${a.id}`)
    console.log(`  Type:        ${a.agentType}`)
    console.log(`  Description: ${a.description}`)
    console.log(`  Status:      ${a.status}`)
    console.log(`  Kind:        ${a.kind}`)
    console.log(`  Session:     ${a.sessionId}`)
    if (a.parentId) console.log(`  Parent:      ${a.parentId}`)
    console.log(`  Created:     ${a.createdAt}`)
    if (a.completedAt) console.log(`  Completed:   ${a.completedAt}`)
    if (a.result) console.log(`  Result:      ${a.result}`)
    if (a.error) console.log(`  Error:       ${a.error}`)
    if (a.worktree) console.log(`  Worktree:    ${a.worktree}`)
    if (a.branch) console.log(`  Branch:      ${a.branch}`)
    if (a.prUrl) console.log(`  PR:          ${a.prUrl}`)
  } catch (err) {
    reportDaemonUnreachable(port, err)
  }
  process.exit(0)
}

// ── Goal CLI: manage daemon goals ─────────────────────────────────────────────

async function runGoalCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'goal') return false

  const { getPort, getDaemonStatus } = await import('../src/daemon/index')

  // Check if daemon is running
  const status = getDaemonStatus()
  if (!status) {
    console.error('No daemon running. Start one with: mipham daemon start')
    process.exit(1)
  }

  const port = getPort()
  const baseUrl = `http://127.0.0.1:${port}`

  const subcmd = args[1]
  if (!subcmd) {
    console.error('Usage: mipham goal list|add|done|pause [options]')
    process.exit(1)
  }

  // ── mipham goal list [--session <id>] ─────────────────────────
  if (subcmd === 'list') {
    const sessionIdx = args.indexOf('--session')
    const sessionId = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined
    if (!sessionId) {
      console.error('Usage: mipham goal list --session <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/goals?session=${sessionId}`)
      const data = (await resp.json()) as {
        ok: boolean
        data?: {
          goals: Array<{
            id: number
            description: string
            status: string
            progress: { current: number; total: number } | null
            createdAt: string
          }>
        }
      }
      if (!data.ok || !data.data) {
        console.error('Failed to fetch goals.')
        process.exit(1)
      }
      const goals = data.data.goals
      if (goals.length === 0) {
        console.log('No goals found.')
      } else {
        for (const g of goals) {
          const progressStr = g.progress ? ` [${g.progress.current}/${g.progress.total}]` : ''
          console.log(`#${g.id}  [${g.status}]${progressStr}  ${g.description}`)
        }
      }
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham goal add --session <id> --desc <text> [--current <n> --total <n>] ─
  if (subcmd === 'add') {
    const sessionIdx = args.indexOf('--session')
    const sessionId = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined
    const descIdx = args.indexOf('--desc')
    const description = descIdx !== -1 ? args[descIdx + 1] : undefined

    if (!sessionId || !description) {
      console.error(
        'Usage: mipham goal add --session <id> --desc <text> [--current <n> --total <n>]',
      )
      process.exit(1)
    }

    const currentIdx = args.indexOf('--current')
    const totalIdx = args.indexOf('--total')
    const current = currentIdx !== -1 ? parseInt(args[currentIdx + 1]!, 10) : undefined
    const total = totalIdx !== -1 ? parseInt(args[totalIdx + 1]!, 10) : undefined
    const progress = current !== undefined && total !== undefined ? { current, total } : undefined

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/goals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, description, progress }),
      })
      const data = (await resp.json()) as { ok: boolean; data?: { id: number }; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Goal #${data.data!.id} created.`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham goal done <id> ──────────────────────────────────────
  if (subcmd === 'done') {
    const goalId = args[2]
    if (!goalId) {
      console.error('Usage: mipham goal done <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/goals/${goalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'completed' }),
      })
      const data = (await resp.json()) as { ok: boolean; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Goal #${goalId} marked as done.`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham goal pause <id> ─────────────────────────────────────
  if (subcmd === 'pause') {
    const goalId = args[2]
    if (!goalId) {
      console.error('Usage: mipham goal pause <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/goals/${goalId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'paused' }),
      })
      const data = (await resp.json()) as { ok: boolean; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Goal #${goalId} paused.`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  console.error(`Unknown goal command: mipham goal ${subcmd}`)
  console.error('Usage: mipham goal list|add|done|pause [options]')
  process.exit(1)
}

// ── Schedule CLI: manage daemon schedules ─────────────────────────────────────

async function runScheduleCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'schedule') return false

  const { getPort, getDaemonStatus } = await import('../src/daemon/index')

  // Check if daemon is running
  const status = getDaemonStatus()
  if (!status) {
    console.error('No daemon running. Start one with: mipham daemon start')
    process.exit(1)
  }

  const port = getPort()
  const baseUrl = `http://127.0.0.1:${port}`

  const subcmd = args[1]
  if (!subcmd) {
    console.error('Usage: mipham schedule list|add|remove [options]')
    process.exit(1)
  }

  // ── mipham schedule list [--session <id>] ──────────────────────
  if (subcmd === 'list') {
    const sessionIdx = args.indexOf('--session')
    const sessionId = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined
    if (!sessionId) {
      console.error('Usage: mipham schedule list --session <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/schedules?session=${sessionId}`)
      const data = (await resp.json()) as {
        ok: boolean
        data?: {
          schedules: Array<{
            id: number
            cronExpr: string
            prompt: string
            enabled: boolean
            lastFired: string | null
            nextFire: string
          }>
        }
      }
      if (!data.ok || !data.data) {
        console.error('Failed to fetch schedules.')
        process.exit(1)
      }
      const schedules = data.data.schedules
      if (schedules.length === 0) {
        console.log('No schedules found.')
      } else {
        for (const s of schedules) {
          const enabledStr = s.enabled ? 'enabled' : 'disabled'
          const lastStr = s.lastFired ? ` last: ${s.lastFired}` : ''
          console.log(`#${s.id}  [${enabledStr}]  ${s.cronExpr}  next: ${s.nextFire}${lastStr}`)
          console.log(`       prompt: ${s.prompt}`)
        }
      }
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham schedule add --session <id> --cron <expr> --prompt <text> ──
  if (subcmd === 'add') {
    const sessionIdx = args.indexOf('--session')
    const sessionId = sessionIdx !== -1 ? args[sessionIdx + 1] : undefined
    const cronIdx = args.indexOf('--cron')
    const cronExpr = cronIdx !== -1 ? args[cronIdx + 1] : undefined
    const promptIdx = args.indexOf('--prompt')
    const prompt = promptIdx !== -1 ? args[promptIdx + 1] : undefined

    if (!sessionId || !cronExpr || !prompt) {
      console.error('Usage: mipham schedule add --session <id> --cron <expr> --prompt <text>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/schedules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, cronExpr, prompt }),
      })
      const data = (await resp.json()) as { ok: boolean; data?: { id: number }; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Schedule #${data.data!.id} created (cron: ${cronExpr}).`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  // ── mipham schedule remove <id> ─────────────────────────────────
  if (subcmd === 'remove') {
    const scheduleId = args[2]
    if (!scheduleId) {
      console.error('Usage: mipham schedule remove <id>')
      process.exit(1)
    }

    try {
      const resp = await daemonFetch(`${baseUrl}/api/v1/schedules/${scheduleId}`, {
        method: 'DELETE',
      })
      const data = (await resp.json()) as { ok: boolean; error?: string }
      if (!data.ok) {
        console.error(`Error: ${data.error || 'Unknown error'}`)
        process.exit(1)
      }
      console.log(`Schedule #${scheduleId} removed.`)
    } catch (err) {
      reportDaemonUnreachable(port, err)
    }
    process.exit(0)
  }

  console.error(`Unknown schedule command: mipham schedule ${subcmd}`)
  console.error('Usage: mipham schedule list|add|remove [options]')
  process.exit(1)
}

// ── Token CLI: manage daemon API tokens ────────────────────────────────────────

async function runTokenCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'token') return false

  const { join } = await import('node:path')
  const { existsSync } = await import('node:fs')
  const { homedir } = await import('node:os')
  const { rotateToken, listTokens } = await import('../src/daemon/auth')

  const tokenPath = join(homedir(), '.mipham', 'daemon.token')

  const subcmd = args[1]

  // ── mipham token rotate ──────────────────────────────
  if (subcmd === 'rotate') {
    if (!existsSync(tokenPath)) {
      console.error('No token file found. Start the daemon first with: mipham daemon start')
      process.exit(1)
    }
    const oldTokens = listTokens(tokenPath)
    const newToken = rotateToken(tokenPath)
    console.log(`Token rotated successfully.`)
    console.log(`  Old token: ${oldTokens[0]?.slice(0, 16) ?? 'none'}...`)
    console.log(`  New token: ${newToken.slice(0, 16)}...`)
    console.log(`  Full token: ${newToken}`)
    // This rewrites the token file only — it does NOT reach a running daemon,
    // which holds its token in memory and therefore keeps AUTHENTICATING the
    // old one. Different from POST /api/v1/auth/rotate, which swaps the live
    // token immediately; saying which one this is, and how to finish it, is the
    // difference between a rotation the user believes happened and one that did.
    console.log(`  ⚠️  A running daemon still ACCEPTS the old token until it restarts.`)
    console.log(`      Restart it to complete rotation: mipham daemon restart`)
    process.exit(0)
  }

  // ── mipham token show ────────────────────────────────
  if (subcmd === 'show') {
    const tokens = listTokens(tokenPath)
    if (tokens.length === 0) {
      console.log('No token found. Start the daemon first with: mipham daemon start')
    } else {
      for (const t of tokens) {
        console.log(t)
      }
    }
    process.exit(0)
  }

  console.error(`Unknown token command: mipham token ${subcmd}`)
  console.error('Usage: mipham token rotate|show')
  process.exit(1)
}

// ── mipham init [dir] — 生成规范项目文档 (CLAUDE.md/MIPHAM.md/README.md) ──
async function runInitCLI(): Promise<boolean> {
  const args = process.argv.slice(2)
  if (args[0] !== 'init') return false

  const { resolve } = await import('node:path')
  const { homedir } = await import('node:os')
  const { scaffoldProject } = await import('../src/core/project-scaffold')

  const rawTarget = args.slice(1).find((a) => !a.startsWith('--'))
  const targetDir = rawTarget ? resolve(rawTarget.replace(/^~/, homedir())) : process.cwd()

  const gitInit = !args.includes('--no-git')
  const full = args.includes('--full')
  const licenseArg = args.find((a) => a.startsWith('--license='))
  const licenseVal = licenseArg?.split('=')[1]
  const license =
    licenseVal === 'mit' || licenseVal === 'apache' || licenseVal === 'proprietary'
      ? licenseVal
      : undefined
  const result = scaffoldProject(targetDir, { gitInit, full, license })

  const lines: string[] = ['', `✅ Mipham Code 项目已初始化：${targetDir}`, '']
  if (result.created.length > 0) {
    lines.push('已创建：')
    for (const c of result.created) lines.push(`  ✅ ${c}`)
  }
  if (result.skipped.length > 0) {
    lines.push('已存在（跳过）：')
    for (const s of result.skipped) lines.push(`  ⏭  ${s}`)
  }
  if (result.gitInitialized) lines.push('  ✅ git init')
  lines.push('', '下一步：', '  1. 填写各文档中的 [占位符]', '  2. 运行 mipham 开始协作')
  console.log(lines.join('\n'))
  process.exit(0)
}

/** Read the whole of stdin as the `-p` prompt (pipes, heredocs, `< file`). */
async function readStdinPrompt(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  // ── Hidden daemon entry ────────────────────────────────────────────────
  // `daemon start` re-execs this same program with `__daemon` (see
  // src/daemon/launch.ts). This must come first: everything below assumes an
  // interactive TTY — the stty block would run against a detached child whose
  // stdio is the daemon log. The sentinel is stripped here because the two
  // entry points have different argv shapes (see runDaemonProcess).
  const argv = userArgs(process.argv)
  if (argv[0] === DAEMON_ENTRY) {
    const { runDaemonProcess } = await import('../src/daemon/launch')
    await runDaemonProcess(argv.slice(1))
    return
  }

  // ── Deleted-cwd guard ──────────────────────────────────────────────────
  // `process.cwd()` throws ENOENT when the directory the process was launched
  // from no longer exists (e.g. a removed git worktree). Print a clear message
  // instead of a raw crash dump (matches Claude Code 2.1.239).
  const { isDeletedCwdError, deletedCwdMessage } = await import('../src/shared/deleted-cwd')
  try {
    process.cwd()
  } catch (err) {
    if (isDeletedCwdError(err)) {
      console.error(deletedCwdMessage())
      process.exit(1)
    }
    throw err
  }

  // ── Version: build-time constant (bundled into the compiled binary) ──
  const { PACKAGE_NAME, PACKAGE_VERSION } = await import('../src/shared/package-info')
  const APP_VERSION = PACKAGE_VERSION

  // ── Safe mode ─────────────────────────────────────────────────────────────
  // Set the env var before subcommand dispatch: `daemon start` re-execs this
  // binary with an inherited environment, so parsing the flag after
  // `runDaemonCLI()` would leave the daemon running with every customization
  // loaded while the foreground CLI believed it had skipped them.
  if (process.argv.includes('--safe-mode')) {
    process.env.MIPHAM_SAFE_MODE = '1'
  }

  // ── Version flag ──────────────────────────────────────────────────────────
  if (
    process.argv.includes('--version') ||
    process.argv.includes('-v') ||
    process.argv.includes('-V')
  ) {
    console.log(`${PACKAGE_NAME} v${PACKAGE_VERSION}`)
    process.exit(0)
  }

  // ── Help flag ─────────────────────────────────────────────────────────────
  if (
    process.argv.includes('--help') ||
    process.argv.includes('-h') ||
    process.argv.slice(2).some((a) => a === 'help')
  ) {
    // The mode list is **derived**, never typed out here — a help screen with its own copy
    // is how it comes to advertise a mode the flag then refuses (see `arg-validation`:
    // the list in the error message and the list in the help are the same array).
    const { ALL_MODES } = await import('../src/core/permission-config')
    console.log(`Mipham Code — AI-powered coding terminal

Usage:
  mipham                     Launch interactive CLI
  mipham init [dir]          Scaffold a project (CLAUDE.md/MIPHAM.md/README.md)
    --full                     Full scaffold: 8-section CLAUDE.md + 7 .md + .github templates
    --license=<type>           mit | apache | proprietary (default: proprietary)
    --no-git                   Skip git init
  mipham update              Update to the latest version
  mipham upgrade             Same as 'mipham update'
  mipham daemon <cmd>        Daemon lifecycle (start, stop, status, restart)
  mipham attach [id]         Attach to a daemon session (--latest for recent)
  mipham agents              List all agents
  mipham agent <id>          Show agent detail
  mipham agent message <id>  Send message to an agent
  mipham agent stop <id>     Stop a running agent
  mipham goal <cmd>          Goal management (list, add, done, pause)
  mipham schedule <cmd>      Schedule management (list, add, remove)
  mipham token <cmd>         Token management (show, rotate)
  mipham plugin <cmd>        Plugin management (install, list, remove, etc.)
  mipham workflow <cmd>      Workflow orchestration (run, list, resume, etc.)
  mipham -p "<prompt>"       Non-interactive: run one prompt, print the result, exit
  mipham --version           Print version and exit
  mipham --help              Show this help

Flags:
  -p, --print [prompt]       Non-interactive prompt (stdin when omitted)
  --output-format <fmt>      With -p: text | json | stream-json (default: text)
  --input-format <fmt>       With -p: text | stream-json (NDJSON messages on stdin)
  --max-turns <n>            Tool-round budget per turn (1..1000, default: 100)
  --max-cost <amount>        Stop before the next request once this much is spent
  --max-cost-currency <c>    Currency of --max-cost: USD | CNY (default: USD)
                             (needs matching prices in ~/.mipham/pricing.json)
  --dump-config              Print the assembled profile tree
  --profile <name>           Profile for --dump-config (default: default)
  --safe-mode                Skip custom agents, skills, hooks, plugins
  --resume <name>            Open a saved session (see /resume for names)
  --continue                 Resume the most recently updated saved session
  --cwd <dir>                Run the session in this directory (not with --resume/--continue)
  --permission <mode>        Start in this mode: ${ALL_MODES.join('|')}
                             (also accepted by 'mipham attach'; the daemon may clamp it)
  --sandbox <mode>           OS sandbox for Bash/Git: off | workspace | strict (default: off)
                             (MIPHAM_SANDBOX env and user config.yml 'sandbox:' also set it)
  --provider <id>            Start on this provider (overrides config.yml)
  --model <id>               Start on this model (overrides config.yml)
  --version, -v, -V          Print version

Docs: https://mipham.ai/code
npm:  https://www.npmjs.com/package/@miphamai/cli`)
    process.exit(0)
  }

  // ── Dump config flag ───────────────────────────────────────────────────────
  if (process.argv.includes('--dump-config')) {
    const { homedir } = await import('node:os')
    const { join } = await import('node:path')
    const { existsSync } = await import('node:fs')
    const { loadProfile, loadBundle, assemble, dumpConfig } = await import('../src/vajra/compose')

    const profileIdx = process.argv.indexOf('--profile')
    if (profileIdx !== -1) {
      const value = process.argv[profileIdx + 1]
      // A bare `--profile` (or `--profile --safe-mode`) used to fall through to
      // the `default` profile — the same silent substitution as a misspelled
      // session name, on the one path where nothing else would catch it.
      if (!value || value.startsWith('-')) {
        console.error('Usage: mipham --dump-config --profile <name>')
        process.exit(1)
      }
    }
    const profileName = profileIdx !== -1 ? process.argv[profileIdx + 1]! : 'default'
    const dir = join(homedir(), '.mipham', 'profiles')
    const profilePath = join(dir, `${profileName}.yml`)

    if (!existsSync(profilePath)) {
      console.error(`Profile "${profileName}" not found at ${profilePath}`)
      process.exit(1)
    }

    const profile = loadProfile(profilePath)
    const resolveBundle = (name: string) => loadBundle(join(dir, `${name}.yml`))
    console.log(dumpConfig(assemble(profile, resolveBundle)))
    process.exit(0)
  }

  // `--profile` only means something with `--dump-config`. Saying so beats
  // launching the interactive CLI with a flag that silently does nothing.
  if (process.argv.includes('--profile')) {
    console.error(
      '--profile <name> only applies to --dump-config:\n  mipham --dump-config --profile <name>',
    )
    process.exit(1)
  }

  // ── Update / upgrade ──────────────────────────────────────────────────────
  const handledUpdate = await runUpdate()
  if (handledUpdate) return

  // ── Init command ─────────────────────────────────────────────────────────
  const handledInit = await runInitCLI()
  if (handledInit) return

  // ── Daemon commands ───────────────────────────────────────────────────────
  const handledDaemon = await runDaemonCLI()
  if (handledDaemon) return

  // ── Attach commands ───────────────────────────────────────────────────────
  const handledAttach = await runAttachCLI()
  if (handledAttach) return

  // ── Agent commands ────────────────────────────────────────────────────────
  const handledAgent = await runAgentCLI()
  if (handledAgent) return

  // ── Goal commands ──────────────────────────────────────────────────────────
  const handledGoal = await runGoalCLI()
  if (handledGoal) return

  // ── Schedule commands ──────────────────────────────────────────────────────
  const handledSchedule = await runScheduleCLI()
  if (handledSchedule) return

  // ── Token commands ──────────────────────────────────────────────────────────
  const handledToken = await runTokenCLI()
  if (handledToken) return

  // Check for plugin subcommands first
  const handledPlugin = await runPluginCLI()
  if (handledPlugin) return

  // Check for workflow subcommands next
  const handled = await runWorkflowCLI()
  if (handled) return

  // ── Unknown command / option detection ─────────────────────────────────────
  // After all known subcommands are checked, any remaining argument is probably
  // a typo. Show error + suggestions instead of silently launching the CLI.
  const { detectUnknownArgument } = await import('../src/shared/arg-validation')
  const unknown = detectUnknownArgument(process.argv.slice(2))
  if (unknown) {
    const isOption = unknown.kind === 'option'
    const prefix = isOption ? '' : 'mipham '
    console.error(`Unknown ${unknown.kind}: ${prefix}${unknown.arg}`)
    if (unknown.suggestions.length > 0) {
      const rendered = unknown.suggestions
        .map((s) => (isOption ? `'${s}'` : `'mipham ${s}'`))
        .join(', ')
      console.error(`Did you mean: ${rendered}?`)
    }
    console.error(`Run 'mipham --help' for usage.`)
    process.exit(1)
  }

  // Parse --resume <name>: open a saved session instead of starting a new one.
  // `runApp` has accepted `options.resume` all along — it restores the session log
  // and chdirs to the cwd recorded in the session's `session/start` event — but
  // **nothing ever passed it**, so the documented `mipham --resume "<name>"` was
  // unreachable in practice.
  const resumeIdx = process.argv.indexOf('--resume')
  let resumeName: string | undefined
  if (resumeIdx !== -1) {
    resumeName = process.argv[resumeIdx + 1]
    if (!resumeName || resumeName.startsWith('-')) {
      console.error('Usage: mipham --resume "<session-name>"')
      console.error('Run `mipham` and use /resume to list saved sessions.')
      process.exit(1)
    }
    // Fail loudly on an unknown name. `SessionStore.loadLog` returns an *empty* log
    // for a missing name, which the startup path reads as "nothing to restore" and
    // opens a fresh session — so a typo would silently start a new conversation
    // under a name the user thought they were resuming.
    const { SessionStore } = await import('../src/core/session-store')
    if (SessionStore.loadLog(resumeName).events().length === 0) {
      console.error(`Session "${resumeName}" not found.`)
      console.error('Run `mipham` and use /resume to list saved sessions.')
      process.exit(1)
    }
  }

  // Parse --continue: resume the most recently updated saved session. The name is
  // resolved here because the session store is the only thing that knows it —
  // a CI script that has not run /resume cannot name the session it wants.
  const { parseContinueFlag } = await import('../src/shared/arg-validation')
  const continueFlag = parseContinueFlag(process.argv.slice(2))
  if (continueFlag.kind === 'error') {
    console.error(continueFlag.message)
    process.exit(1)
  }
  if (continueFlag.kind === 'ok') {
    const { SessionStore } = await import('../src/core/session-store')
    const latest = SessionStore.getLatest()
    if (!latest || SessionStore.loadLog(latest.name).events().length === 0) {
      console.error('No saved sessions to continue.')
      console.error('Run `mipham` and use /resume to list saved sessions.')
      process.exit(1)
    }
    resumeName = latest.name
  }

  // Parse --permission <mode>: the session's starting mode. `runApp` has accepted
  // `options.permission` all along — the system prompt and the engine both read the live
  // permission system it is applied to — but **nothing ever passed it**, so the only ways
  // to pick a mode were `config.yml`, Shift+Tab after startup, or the daemon's env var.
  // Same shape as `--resume` above; same remedy, and the value is refused rather than
  // silently replaced (see `parsePermissionFlag`).
  const { parsePermissionFlag } = await import('../src/shared/arg-validation')
  const permissionFlag = parsePermissionFlag(process.argv.slice(2))
  if (permissionFlag.kind === 'error') {
    console.error(permissionFlag.message)
    process.exit(1)
  }

  // Parse --provider <id> / --model <id>: the provider and model the session starts
  // on. Same shape as `--resume`/`--permission` — `RunOptions` declared both fields all
  // along, `index.tsx` already reads them *ahead of* the merged config, and **nothing
  // ever passed them**. That third instance cost more than the first two: both shipped
  // IDE integrations build this exact command from their settings
  // (`infrastructure/vscode/extension.js` `buildFlags()`, `MiphamAction.kt`
  // `buildCommand()`), so a user who set a provider there got
  // `Unknown command: mipham deepseek` and no CLI at all. Their values are open — a
  // provider may be user-defined — so the value is forwarded as typed and an unknown id
  // is refused by the registry (`ProviderRegistry.getActive()` throws with the id named),
  // exactly as the same value already was when it came from `config.yml`.
  const flagValue = (name: string): string | undefined => {
    const at = process.argv.indexOf(name)
    if (at === -1) return undefined
    const value = process.argv[at + 1]
    if (!value || value.startsWith('-')) {
      console.error(`Usage: mipham ${name} <id>`)
      process.exit(1)
    }
    return value
  }
  const providerFlag = flagValue('--provider')
  const modelFlag = flagValue('--model')

  // ── Non-interactive `-p/--print` ──────────────────────────────────────────
  // The prompt may be an argument or stdin. `--output-format` without `-p` is
  // refused rather than ignored: a flag that silently does nothing is the shape
  // this file keeps removing (`--profile` without `--dump-config`).
  const {
    parsePrintFlag,
    parseOutputFormat,
    parseInputFormat,
    parseMaxTurnsFlag,
    parseMaxCostFlag,
  } = await import('../src/shared/arg-validation')
  const printFlag = parsePrintFlag(process.argv.slice(2))
  const formatFlag = parseOutputFormat(process.argv.slice(2))
  if (formatFlag.kind === 'error') {
    console.error(formatFlag.message)
    process.exit(1)
  }
  if (formatFlag.kind === 'ok' && printFlag.kind === 'none') {
    console.error(
      '--output-format only applies to -p/--print.\nUsage: mipham -p "<prompt>" --output-format <text|json|stream-json>',
    )
    process.exit(1)
  }
  const inputFlag = parseInputFormat(process.argv.slice(2))
  if (inputFlag.kind === 'error') {
    console.error(inputFlag.message)
    process.exit(1)
  }
  if (inputFlag.kind === 'ok' && printFlag.kind === 'none') {
    console.error(
      '--input-format only applies to -p/--print.\nUsage: mipham -p --input-format <text|stream-json>',
    )
    process.exit(1)
  }

  // `--max-turns`: a per-turn tool-round cap. Parsed even when not in print
  // mode — the same budget bounds an interactive turn.
  const maxTurnsFlag = parseMaxTurnsFlag(process.argv.slice(2))
  if (maxTurnsFlag.kind === 'error') {
    console.error(maxTurnsFlag.message)
    process.exit(1)
  }

  // `--max-cost`: a session spending cap, in USD. Enforced by the provider
  // registry before every request; the flag wins over `limits.maxCost`.
  const maxCostFlag = parseMaxCostFlag(process.argv.slice(2))
  if (maxCostFlag.kind === 'error') {
    console.error(maxCostFlag.message)
    process.exit(1)
  }

  let print:
    | {
        prompt: string
        format: 'text' | 'json' | 'stream-json'
        inputFormat: 'text' | 'stream-json'
      }
    | undefined
  if (printFlag.kind !== 'none') {
    const inputFormat = inputFlag.kind === 'ok' ? inputFlag.format : 'text'
    let prompt: string
    if (inputFormat === 'stream-json') {
      // stdin is a stream of messages, not one prompt. An inline prompt would
      // be silently ignored — refuse instead.
      if (printFlag.kind === 'prompt') {
        console.error(
          '--input-format stream-json reads messages from stdin; do not pass a prompt argument.',
        )
        process.exit(1)
      }
      prompt = '' // filled per line by the reader in runApp
    } else if (printFlag.kind === 'prompt') {
      prompt = printFlag.prompt
    } else {
      if (process.stdin.isTTY) {
        console.error('No prompt provided. Usage: mipham -p "<prompt>" (or pipe stdin to -p)')
        process.exit(1)
      }
      prompt = await readStdinPrompt()
    }
    print = {
      prompt,
      format: formatFlag.kind === 'ok' ? formatFlag.format : 'text',
      inputFormat,
    }
  }

  // Parse --cwd: run the session in another directory. Done last, after every
  // flag has been validated, and before runApp loads config or records the
  // session cwd — so the config, the trust check, and the tools all see the
  // directory the operator named.
  const { parseCwdFlag } = await import('../src/shared/arg-validation')
  const cwdFlag = parseCwdFlag(process.argv.slice(2))
  if (cwdFlag.kind === 'error') {
    console.error(cwdFlag.message)
    process.exit(1)
  }
  if (cwdFlag.kind === 'ok') {
    const { resolve } = await import('node:path')
    const { statSync } = await import('node:fs')
    const { homedir } = await import('node:os')
    const resolvedCwd = resolve(cwdFlag.path.replace(/^~/, homedir()))
    try {
      if (!statSync(resolvedCwd).isDirectory()) throw new Error('not a directory')
    } catch {
      console.error(`--cwd is not a directory: ${resolvedCwd}`)
      process.exit(1)
    }
    process.chdir(resolvedCwd)
  }

  // Parse --sandbox <mode> / MIPHAM_SANDBOX: OS confinement for Bash and Git.
  // Flag > env > user config (resolved in runApp). Refused rather than replaced:
  // a mistyped sandbox switch must never degrade to "off" silently.
  const { parseSandboxFlag } = await import('../src/shared/arg-validation')
  const sandboxFlag = parseSandboxFlag(process.argv.slice(2))
  if (sandboxFlag.kind === 'error') {
    console.error(sandboxFlag.message)
    process.exit(1)
  }
  let sandboxMode: 'off' | 'workspace' | 'strict' | undefined =
    sandboxFlag.kind === 'ok' ? sandboxFlag.mode : undefined
  if (sandboxMode === undefined && process.env.MIPHAM_SANDBOX) {
    const { parseSandboxMode } = await import('../src/security/sandbox')
    const fromEnv = parseSandboxMode(process.env.MIPHAM_SANDBOX)
    if (fromEnv === null) {
      console.error(
        `Unknown MIPHAM_SANDBOX value: ${process.env.MIPHAM_SANDBOX}\nValid modes: off, workspace, strict`,
      )
      process.exit(1)
    }
    sandboxMode = fromEnv
  }

  try {
    const { runApp } = await import('../src/index')
    await runApp({
      version: APP_VERSION,
      resume: resumeName,
      permission: permissionFlag.kind === 'ok' ? permissionFlag.mode : undefined,
      provider: providerFlag,
      model: modelFlag,
      print,
      maxTurns: maxTurnsFlag.kind === 'ok' ? maxTurnsFlag.turns : undefined,
      maxCost:
        maxCostFlag.kind === 'ok'
          ? { amount: maxCostFlag.amount, currency: maxCostFlag.currency }
          : undefined,
      sandbox: sandboxMode,
    })
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('react-devtools-core')) {
      process.stderr.write(`
\`mipham\` compiled binary is missing a required dependency.

Reinstall Mipham Code:
  npm install -g @miphamai/cli
  mipham

Or use the shell script installer:
  curl -fsSL https://onemipham.com/install.sh | bash

Docs: https://onemipham.com/mipham-code
`)
      process.exit(1)
    }
    throw err
  }
}

void main()
