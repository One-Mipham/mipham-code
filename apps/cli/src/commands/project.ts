/**
 * Mipham Code — Project Setup & Security Slash Commands
 *
 * Extracted from ui/commands.ts (2026-08-06) to reduce file size.
 * Handlers for: /init, /setup, /recommend, /permissions, /add-dir,
 * /security, /audit, /prompt-audit
 */
import type { CommandHandler, CommandContext, CommandResult } from '../ui/commands.js'
import type { PermissionMode } from '../shared/index.ts'
import { getWorkspaceTrust } from '../core/workspace-trust'
import { atomicWriteFileSync } from '../shared/atomic-write'
import { CLOUD_PROVIDERS } from '../config/wizard-config'
import { MODE_CYCLE, PERMISSION_MODE_HIERARCHY } from '../core/permission-config'
import { homedir } from 'node:os'
import { miphamHome } from '../core/paths.ts'
import { MIPHAM_DIR } from '../shared/constants.ts'
import { auditExportCmd } from './audit'

export {
  initCmd,
  permissionsCmd,
  recommendCmd,
  setupCmd,
  addDirCmd,
  promptAuditCmd,
  securityCmd,
  trustCmd,
}

/**
 * One description per mode — exhaustive by type, so adding a member to
 * `PermissionMode` fails to compile until it is described here.
 *
 * `/permissions` and `/setup 5` both render from this single table. Each used to
 * carry its own hand-written list, and they had already drifted: `/setup 5` was
 * still listing the retired 3-level `auto`/`ask`/`bypass` spellings and telling
 * the user to run `/config permission <level>` — a command that has never existed
 * (`/config` takes no arguments). Descriptions state what the mode does **today**.
 */
const MODE_DESCRIPTIONS: Record<PermissionMode, string> = {
  plan: 'reads only (Read/Grep/Glob); nothing writes or runs',
  default: 'per-tool defaults (Bash/Write/Edit are refused, not queued)',
  acceptEdits: 'reads + edits free; Bash auto-runs read/check commands',
  auto: 'a classifier rules on each call that would otherwise be refused (reads are never gated)',
  bypassPermissions: 'skip ALL permission checks (⚠️ use with caution)',
}

/**
 * The mode table, in `PERMISSION_MODE_HIERARCHY` order — i.e. least → most
 * permissive, which is what the heading above it claims. The order comes from the
 * hierarchy array, never from this file, so it cannot disagree with the ranking
 * `clampMode` actually walks.
 */
function renderModeTable(): string {
  return PERMISSION_MODE_HIERARCHY.map((m) => `  ${m.padEnd(19)}— ${MODE_DESCRIPTIONS[m]}`).join(
    '\n',
  )
}

/**
 * What Shift+Tab reaches, in the order the wheel visits it — derived from
 * `MODE_CYCLE` rather than hand-written.
 *
 * Deliberately its **own line**, not the table above: the table is the
 * permissiveness ladder (every legal mode, in `PERMISSION_MODE_HIERARCHY` order)
 * while this is the cycle, and those two are *allowed* to differ — that is the
 * entire reason `ALL_MODES` and `MODE_CYCLE` are separate arrays. Rendering one
 * list as if it were the other is what the old copy did, and it is how a help
 * screen comes to advertise a mode the wheel cannot reach.
 *
 * `src/ui/app.tsx` used to keep its own copy of this order (`PERMISSION_MODES`).
 * The two happened to agree on the day each was written — which is the state that
 * reads as safe and is not: the copy is what would have kept the footer saying
 * `bypassPermissions` after the wheel moved to `auto`. It now imports `MODE_CYCLE`
 * like this file does, so the help line and the footer are one list by
 * construction.
 */
function renderCycleLine(): string {
  return MODE_CYCLE.join(' → ')
}

/**
 * provider id → 环境变量名，例如 `minimax-global` → `MINIMAX_GLOBAL_API_KEY`。
 *
 * 非字母数字字符必须归一为 `_`：生成的模板里写着 `export <名字>=...`，
 * 而带连字符的 `export MINIMAX-GLOBAL_API_KEY=…` 是 shell 语法错误
 * （`openai-compat.ts` 的 `${VAR}` 解析器另一条 `$VAR` 分支也只认
 * `[A-Z_][A-Z0-9_]*`）。`/init` 过去只输出无连字符的 mipham，所以这条一直不可达。
 */
function envVarFor(providerId: string): string {
  return `${providerId.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

const initCmd: CommandHandler = async (ctx) => {
  const { existsSync, mkdirSync } = await import('node:fs')

  const userConfigPath = miphamHome('config.yml')

  // Generate user-friendly config if it doesn't exist yet
  if (!existsSync(userConfigPath)) {
    mkdirSync(miphamHome(), { recursive: true })

    // 生成物必须来自随包发布的清单，不能来自 ctx.config —— 后者的 status 表达
    // 的是「用户停用了哪家」这个**运行时**状态，而 12 家里只有 mipham 声明了它
    // （其余 status 全在 model 层），拿它筛会恒得 1 家。
    const presetProviders = CLOUD_PROVIDERS
    const providerYaml = presetProviders
      .map((p) => {
        const tips: Record<string, string> = {
          anthropic: '# Get key: https://console.anthropic.com/',
          openai: '# Get key: https://platform.openai.com/api-keys',
          deepseek: '# Get key: https://platform.deepseek.com/api_keys',
          kimi: '# Get key: https://platform.moonshot.cn/',
          doubao: '# Get key: https://console.volcengine.com/ark',
          hunyuan: '# Get key: https://console.cloud.tencent.com/hunyuan',
          qwen: '# Get key: https://dashscope.console.aliyun.com/apiKey',
          google: '# Get key: https://aistudio.google.com/apikey',
          xai: '# Get key: https://console.x.ai/',
        }
        const comment = tips[p.id] || ''
        const baseUrlLine = p.baseUrl ? `\n    baseUrl: "${p.baseUrl}"` : ''
        return `  ${comment}
  - id: ${p.id}
    name: "${p.name}"${baseUrlLine}
    apiKey: "\${${envVarFor(p.id)}}"`
      })
      .join('\n\n')

    const configContent = `# Mipham Code — User Configuration
# Location: ~/.mipham/config.yml
# Docs:     https://mipham.ai/code/docs/config
#
# ═══ Quick Start ═══
# 1. Replace the API key placeholders below with your real keys
# 2. Save the file
# 3. Run 'mipham' — it auto-detects configured providers
#
# ═══ Environment Variables (Alternative) ═══
# Instead of editing this file, you can set env vars:
#   export ANTHROPIC_API_KEY="sk-ant-..."
#   export OPENAI_API_KEY="sk-..."
#   (The \${VAR} syntax below reads from environment variables)

# ── Defaults ──
defaultProvider: ${ctx.providerId}
defaultModel: ${ctx.modelId}
permission: default

# ── Providers (${presetProviders.length} pre-configured — just add your API keys) ──
providers:
${providerYaml}
`

    atomicWriteFileSync(userConfigPath, configContent)
    return {
      content: `✅ Mipham Code initialized!

Created: ~/.mipham/config.yml (${presetProviders.length} providers pre-configured)

Next steps:
  1. Edit ~/.mipham/config.yml — replace API key placeholders with your real keys
  2. Run mipham to start

Providers configured:
${presetProviders.map((p) => `  • ${p.name} — ${envVarFor(p.id)}`).join('\n')}

Tip: /setup for the full 6-step wizard.`,
    }
  }

  // Config already exists — show status
  return {
    content: `~/.mipham/config.yml already exists.

Run /setup for the full wizard, or /config to view current settings.`,
  }
}

/**
 * Split the rule argument(s) out of the whitespace-split slash-command args.
 *
 * Every surface that advertises this command prints the rule **quoted** — the denial
 * messages (`i18n-core/locales/{en-US,zh-CN}.json`), this command's usage line and its
 * examples, and the `config.yml` sample — and the narrower form the message recommends
 * (`Bash(npm test)`) carries a space. Args arrive split on whitespace with the quotes
 * still in them, so the rule is re-joined and split on quotes here instead. Without
 * this the command rejects the exact spelling it tells the user to type:
 * `/permissions allow "Git"` → `Invalid rule ""Git"": not a single tool name.`
 */
function parseRuleArgs(args: string[]): { rules: string[]; unbalanced: boolean } {
  const rules: string[] = []
  let current = ''
  let quote: string | null = null

  for (const ch of args.join(' ')) {
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) rules.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current) rules.push(current)

  return { rules, unbalanced: quote !== null }
}

const permissionsCmd: CommandHandler = async (ctx, args) => {
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()

  // ── Rule persistence: allow/deny/remove <rule>... [--user] ──
  // `--user` is matched exactly: a rule fragment may legitimately begin with `--`
  // (`Bash(--version)`), and dropping it as "a flag" would corrupt the rule.
  const rest = args.filter((a) => a !== '--user')
  const wantsUser = args.includes('--user')
  const verb = rest[0]
  // `allow` ignores the flag and always writes **user** level: an allow rule
  // widens the approval gate, so it must not land in a file that arrives with the
  // repository — the loader withholds a project-level one (`stripProjectPermission`,
  // `loadSettingsJson`), and a command still writing there would be a write path
  // with no reader. `deny` only narrows, so a repository may carry it; `--user`
  // keeps that one local instead. For `remove` this is just the first scope tried.
  const scope: 'project' | 'user' = verb === 'allow' || wantsUser ? 'user' : 'project'

  if (verb === 'allow' || verb === 'deny' || verb === 'remove') {
    const { validateRulePattern } = await import('../core/permission-rules')
    const { addSettingsRule, removeSettingsRule, settingsPathFor } =
      await import('../config/loader')

    const { rules, unbalanced } = parseRuleArgs(rest.slice(1))
    const usage =
      `Usage: /permissions <allow|deny|remove> <rule>... [--user]\n\n` +
      `  rule   Tool pattern — "Bash" or "Bash(npm test)". Quote it if it has spaces.\n` +
      `  allow  Written to ~/.mipham/settings.json. An allow rule widens the approval\n` +
      `         gate, so it must not arrive with the repository (\`--user\` is implied).\n` +
      `  deny   Written to .mipham/settings.json unless --user is given — denying only\n` +
      `         narrows, so a repository may carry it.`

    if (unbalanced) {
      return { content: `Unbalanced quote in rule.\n\n${usage}` }
    }
    if (rules.length === 0) {
      return { content: `Missing rule.\n\n${usage}` }
    }
    // A rule that can't match is worse than no rule: it reads as protection
    // that isn't there. Validate every rule before writing any of them.
    //
    // Judged against the permission system's own tool set (`getKnownTools`), not a
    // second copy — that set is what plain-name rules are matched against, so the
    // verdict here and the matching there cannot drift. It is `undefined` in a
    // context nobody told about the registry, in which case the check is structural
    // only, exactly as before.
    const perm = ctx.engine.getPermission()
    if (verb !== 'remove') {
      const knownTools = perm.getKnownTools()
      for (const rule of rules) {
        const invalid = validateRulePattern(rule, knownTools)
        if (invalid) {
          return { content: `Invalid rule "${rule}": ${invalid}.\n\n${usage}` }
        }
      }
    }

    if (verb === 'remove') {
      const parts: string[] = []
      // Both scopes, named one first. `remove` does not know which list holds the
      // rule (`allow` is always user level, `deny` defaults to project), so
      // searching only the named scope would answer "No rule" for a rule that is
      // live — the command's own remedy, silently not working.
      const order: ['project' | 'user', 'project' | 'user'] =
        scope === 'user' ? ['user', 'project'] : ['project', 'user']
      for (const rule of rules) {
        let removed: { path: string; key: 'allow' | 'deny' } | null = null
        for (const s of order) {
          removed = removeSettingsRule(rule, s)
          if (removed) break
        }
        if (!removed) {
          parts.push(
            `No rule "${rule}" in ${settingsPathFor(order[0])} or ${settingsPathFor(order[1])}.`,
          )
          continue
        }
        perm.removeRule(rule)
        parts.push(`Removed from ${removed.path}\n\npermissions.${removed.key}:\n  ${rule}`)
      }
      return { content: parts.join('\n\n') }
    }

    let path = ''
    for (const rule of rules) {
      path = addSettingsRule(verb, rule, scope)
      if (verb === 'allow') perm.allow(rule)
      else perm.deny(rule)
    }
    return {
      content:
        `Added to ${path}\n\n` +
        `permissions.${verb}:\n${rules.map((r) => `  ${r}`).join('\n')}\n\n` +
        (rules.length === 1
          ? `This rule persists across sessions and applies from now on.`
          : `These rules persist across sessions and apply from now on.`) +
        (verb === 'allow'
          ? `\n\nAllow rules are stored at user level: a rule that widens the approval gate\n` +
            `must not arrive with the repository. Use \`/permissions deny\` for rules the\n` +
            `repository itself should carry.`
          : ''),
    }
  }

  const settings = await import('../config/loader').then((m) => m.loadSettingsJson())
  const ruleLines = (label: string, rules: string[]) =>
    rules.length > 0 ? `  ${label}\n${rules.map((r) => `    ${r}`).join('\n')}` : `  no ${label}`

  return {
    content: `─ Permission Settings ─

Mode:       ${ctx.engine.getPermission().getMode()}
Messages:   ${msgs.length} in context
Tools:      ${ctx.engine.getTools().size} available

Shift+Tab cycles: ${renderCycleLine()} (this session only).
To persist a mode, name it in ~/.mipham/config.yml (\`permission:\`) or in
~/.mipham/settings.json (\`permissions.defaultMode\`) — every mode below is accepted
in either. A **project-level** file cannot set a mode: it arrives with the code, so
whoever wrote the repository would be choosing the approval gate.

Modes (least → most permissive):
${renderModeTable()}

To let Bash run without asking: press Shift+Tab until the status line shows
"acceptEdits", then send your message again.

Persisted rules (settings.json):
${ruleLines('allow', settings.permissions.allow)}
${ruleLines('deny', settings.permissions.deny)}

Persist a rule with:
  /permissions allow "Bash(npm test)"     → ~/.mipham/settings.json
  /permissions deny  "Bash(rm *)"         → .mipham/settings.json
  /permissions remove "Bash(npm test)"

An allow rule widens the approval gate, so it is always user level — a project-level
one would be a repository choosing its own gate (and is ignored if it ships one). A
deny rule only narrows, so it may be committed with the repository; add --user to
keep it local instead.

Current directory permissions:
  CWD:      ${process.cwd()}

Tool execution is sandboxed to the project directory by default.`,
  }
}

const recommendCmd: CommandHandler = async (ctx) => {
  const { existsSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { getAvailableSkills } = await import('../skills/registry')

  const cwd = process.cwd()
  const lines: string[] = ['── Mipham Code: Setup Recommendations ──', '', `Project: ${cwd}`, '']

  // ── Detect project type ──
  const hasPackageJson = existsSync(join(cwd, 'package.json'))
  const hasTsConfig = existsSync(join(cwd, 'tsconfig.json'))
  const hasPyProject = existsSync(join(cwd, 'pyproject.toml'))
  const hasRequirements = existsSync(join(cwd, 'requirements.txt'))
  const hasDockerfile = existsSync(join(cwd, 'Dockerfile'))
  const hasGitHubActions = existsSync(join(cwd, '.github', 'workflows'))
  const hasTailwind =
    existsSync(join(cwd, 'tailwind.config.ts')) || existsSync(join(cwd, 'tailwind.config.js'))

  let pkgData: Record<string, unknown> = {}
  if (hasPackageJson) {
    try {
      pkgData = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf-8'))
    } catch {
      /* ignore */
    }
  }
  const deps = {
    ...((pkgData.dependencies as Record<string, string>) || {}),
    ...((pkgData.devDependencies as Record<string, string>) || {}),
  }
  const isTypeScript = hasTsConfig || 'typescript' in deps
  const isReact = 'react' in deps || 'next' in deps
  const isVue = 'vue' in deps
  const isNode = hasPackageJson
  const isPython = hasPyProject || hasRequirements
  const isFastAPI = 'fastapi' in deps
  const isNextJS = 'next' in deps
  const isExpress = 'express' in deps || 'fastify' in deps
  const isDocker = hasDockerfile

  // ── Detection summary ──
  const tags: string[] = []
  if (isTypeScript) tags.push('TypeScript')
  if (isReact) tags.push('React')
  if (isVue) tags.push('Vue')
  if (isNextJS) tags.push('Next.js')
  if (isExpress) tags.push('Node.js API')
  if (isFastAPI) tags.push('FastAPI')
  if (isPython) tags.push('Python')
  if (isDocker) tags.push('Docker')
  if (hasTailwind) tags.push('Tailwind CSS')
  if (hasGitHubActions) tags.push('CI/CD')

  lines.push('── Detected Stack ──')
  lines.push('')
  if (tags.length > 0) {
    lines.push(`  ${tags.join(' · ')}`)
  } else {
    lines.push('  (generic project — no specific framework detected)')
  }
  lines.push('')

  // ── Skill recommendations ──
  const communitySkills = getAvailableSkills()
  const recommendedSkills: string[] = []

  // Always useful
  recommendedSkills.push('code-review')
  recommendedSkills.push('systematic-debugging')

  if (isTypeScript || isNode) {
    recommendedSkills.push('github-ops')
  }
  if (isReact || isVue || isNextJS) {
    recommendedSkills.push('frontend-design')
  }
  if (hasGitHubActions) {
    recommendedSkills.push('security-review')
  }
  if (isPython) {
    recommendedSkills.push('doc-generator')
  }

  // Filter to only those in the registry
  const available = recommendedSkills.filter((name) => communitySkills.some((s) => s.name === name))

  lines.push('── Recommended Skills ──')
  lines.push('')
  if (available.length > 0) {
    for (const name of available) {
      const entry = communitySkills.find((s) => s.name === name)!
      lines.push(`  /install-skill ${name.padEnd(26)} ${entry.description}`)
    }
  }
  lines.push('  /browse-skills           Browse all community skills')
  lines.push('')

  // ── Provider recommendations ──
  const activeProviders = ctx.config.providers.filter((p) => p.status === 'active')
  const configured = activeProviders.filter((p) => p.apiKey && p.apiKey.trim() !== '')

  lines.push('── Provider Status ──')
  lines.push('')
  if (configured.length === 0) {
    lines.push('  ⚠ No providers have API keys configured.')
    lines.push('  Run /setup 2 to configure providers.')
    lines.push('')
    lines.push('  Recommended for this project:')
    if (isTypeScript || isNode || isReact) {
      lines.push('    • anthropic — Claude (code generation, review)')
      lines.push('    • openai   — GPT-5 (general purpose)')
    }
    if (isPython) {
      lines.push('    • anthropic — Claude (data science, ML)')
    }
  } else {
    lines.push(`  ${configured.length}/${activeProviders.length} providers configured`)
    for (const p of configured) {
      lines.push(`    ✅ ${p.id.padEnd(14)} ${p.name}`)
    }
  }
  lines.push('')

  // ── Config recommendations ──
  lines.push('── Configuration Tips ──')
  lines.push('')

  const hasProjectMipham = existsSync(join(cwd, MIPHAM_DIR))
  if (!hasProjectMipham) {
    lines.push('  /setup 1     Initialize .mipham/ + MIPHAM.md + config.yml')
  }

  const { listInstalledSkills } = await import('../skills/registry')
  const installed = listInstalledSkills()
  if (installed.length === 0 && available.length > 0) {
    lines.push('  Tip:         Install recommended skills above for better AI assistance')
  }

  if (isDocker && !hasProjectMipham) {
    lines.push('  Tip:         Add .mipham/ to .dockerignore for smaller images')
  }

  if (hasGitHubActions) {
    lines.push('  /setup 5     Configure tool permissions for CI/CD safety')
  }

  lines.push('  /setup       Full setup wizard (6 steps)')
  lines.push('  /help        All commands')
  lines.push('')

  return { content: lines.join('\n') }
}

const setupCmd: CommandHandler = async (ctx, args) => {
  const step = args[0]

  // ── Step selection ──
  if (step === '1' || step === 'init') {
    return setupStep1(ctx)
  }
  if (step === '2' || step === 'providers') {
    return setupStep2(ctx)
  }
  if (step === '3' || step === 'model') {
    return setupStep3(ctx)
  }
  if (step === '4' || step === 'skills') {
    return setupStep4(ctx)
  }
  if (step === '5' || step === 'permissions') {
    return setupStep5(ctx)
  }
  if (step === '6' || step === 'shell') {
    return setupStep6(ctx)
  }

  // ── Check existing setup status ──
  const { existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const cwd = process.cwd()

  const hasProjectMipham = existsSync(join(cwd, 'MIPHAM.md'))
  const hasProjectConfig = existsSync(join(cwd, MIPHAM_DIR, 'config.yml'))
  const hasUserConfig = existsSync(miphamHome('config.yml'))
  const hasMiphamDir = existsSync(join(cwd, MIPHAM_DIR))

  const activeProviders = ctx.config.providers.filter((p) => p.status === 'active').length
  const totalProviders = ctx.config.providers.length
  const skills = ctx.skillsLoader?.list() || []
  const standardSkills = skills.filter((s: { type: string }) => s.type === 'standard').length
  const miphamSkills = skills.filter((s: { type: string }) => s.type === 'mipham').length

  const statusIcon = (ok: boolean) => (ok ? '✅' : '⬜')

  return {
    content: `── Mipham Code Setup ──


  Project Status
  ${statusIcon(hasMiphamDir)} .mipham/ directory  ${hasMiphamDir ? '(config + metadata)' : '(not created)'}
  ${statusIcon(hasProjectMipham)} MIPHAM.md           ${hasProjectMipham ? '(project personality)' : '(not created)'}
  ${statusIcon(hasProjectConfig)} Project config       ${hasProjectConfig ? '~/.mipham/config.yml' : '(not created)'}
  ${statusIcon(hasUserConfig)} User config          ${hasUserConfig ? '~/.mipham/config.yml' : '(not created)'}

  Providers
  ${activeProviders}/${totalProviders} active  ·  Current: ${ctx.providerId}/${ctx.modelId}

  Skills
  ${skills.length} loaded (${standardSkills} standard + ${miphamSkills} mipham)

  Permissions
  Mode: ${ctx.engine.getPermission().getMode()}  ·  Tools: ${ctx.engine.getTools().size}


  ── Setup Steps ──

  1. Initialize Project    /setup 1   Create .mipham/ + MIPHAM.md + config.yml
  2. Configure Providers   /setup 2   Set API keys, enable/disable providers
  3. Set Default Model     /setup 3   Choose your preferred provider & model
  4. Install Skills        /setup 4   Browse and install community skills
  5. Permissions Setup     /setup 5   Configure tool access and security
  6. Shell Integration     /setup 6   Add \`mipham\` to PATH, IDE setup

  Run: /setup <number>    or chat: "help me set up Mipham Code"`,
  }
}

async function setupStep1(ctx: CommandContext): Promise<CommandResult> {
  const { existsSync, mkdirSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const cwd = process.cwd()

  const miphamDir = join(cwd, MIPHAM_DIR)
  const miphamPath = join(cwd, 'MIPHAM.md')
  const configPath = join(miphamDir, 'config.yml')

  const created: string[] = []
  const skipped: string[] = []

  // Create .mipham/ directory
  if (!existsSync(miphamDir)) {
    mkdirSync(miphamDir, { recursive: true })
    created.push('.mipham/')
  } else {
    skipped.push('.mipham/ (already exists)')
  }

  // Create project config if missing
  if (!existsSync(configPath)) {
    // Generate a user-friendly config with all providers pre-populated.
    // Users just need to replace the API key placeholders with their real keys.
    // 同 /init：清单来自 CLOUD_PROVIDERS，与运行时 status 无关（见上方注释）。
    const presetProviders = CLOUD_PROVIDERS
    const providerYaml = presetProviders
      .map((p) => {
        const comment =
          p.id === 'anthropic'
            ? '# Get key: https://console.anthropic.com/'
            : p.id === 'openai'
              ? '# Get key: https://platform.openai.com/api-keys'
              : p.id === 'deepseek'
                ? '# Get key: https://platform.deepseek.com/api_keys'
                : p.id === 'kimi'
                  ? '# Get key: https://platform.moonshot.cn/'
                  : p.id === 'doubao'
                    ? '# Get key: https://console.volcengine.com/ark'
                    : p.id === 'hunyuan'
                      ? '# Get key: https://console.cloud.tencent.com/hunyuan'
                      : p.id === 'qwen'
                        ? '# Get key: https://dashscope.console.aliyun.com/apiKey'
                        : p.id === 'google'
                          ? '# Get key: https://aistudio.google.com/apikey'
                          : p.id === 'xai'
                            ? '# Get key: https://console.x.ai/'
                            : ''
        const baseUrlLine = p.baseUrl ? `\n    baseUrl: "${p.baseUrl}"` : ''
        return `  ${comment}
  - id: ${p.id}
    name: "${p.name}"${baseUrlLine}
    apiKey: "\${${envVarFor(p.id)}}"`
      })
      .join('\n\n')

    const defaultConfig = `# Mipham Code — User Configuration
# Location: <project>/.mipham/config.yml  (project-level; ~/.mipham/config.yml is the user-level file — both are read)
# Docs:     https://mipham.ai/code/docs/config
#
# ═══ Quick Start ═══
# 1. Set your API keys below (replace the placeholder values)
# 2. Save the file
# 3. Run 'mipham' — it auto-detects configured providers
#
# ═══ Environment Variables ═══
# Instead of editing this file, you can set env vars:
#   export ANTHROPIC_API_KEY="sk-ant-..."
#   export OPENAI_API_KEY="sk-..."
#   (The \${VAR} syntax below reads from environment variables)

# ── Defaults ──
defaultProvider: ${ctx.providerId}
defaultModel: ${ctx.modelId}
permission: default

# ── Providers (${presetProviders.length} pre-configured — just add your API keys) ──
providers:
${providerYaml}
`
    atomicWriteFileSync(configPath, defaultConfig)
    created.push('.mipham/config.yml')
  } else {
    skipped.push('.mipham/config.yml (already exists)')
  }

  // Create MIPHAM.md if missing
  if (!existsSync(miphamPath)) {
    const projectName = cwd.split('/').pop() || 'my-project'
    const defaultMipham = `---
model: mipham-code
version: 1.0.0
privacy: project
language: zh-CN
---

# MIPHAM.md — ${projectName}

> 本文件定义 ${projectName} 项目中 AI 助手的交互人格和项目规范。
> 继承自 One Mipham Corporation 集团 MIPHAM.md。

---

## 项目概述

[简要描述项目目的和定位]

## 技术栈

[列出主要技术栈]

## 项目规范

- [添加项目特有的编码规则]
- [添加团队约定]

## AI 交互偏好

- 回复语言：[中文/英文]
- 代码风格：[偏好]
- 注释语言：[中文/英文]
`
    writeFileSync(miphamPath, defaultMipham, 'utf-8')
    created.push('MIPHAM.md')
  } else {
    skipped.push('MIPHAM.md (already exists)')
  }

  const lines: string[] = ['── Step 1: Initialize Project ──', '']
  if (created.length > 0) {
    lines.push('Created:')
    for (const c of created) lines.push(`  ✅ ${c}`)
  }
  if (skipped.length > 0) {
    lines.push('')
    lines.push('Skipped (already configured):')
    for (const s of skipped) lines.push(`  ⏭  ${s}`)
  }
  lines.push('')
  lines.push('Next: /setup 2 to configure providers')

  return { content: lines.join('\n') }
}

async function setupStep2(ctx: CommandContext): Promise<CommandResult> {
  const active = ctx.config.providers.filter((p) => p.status === 'active')
  const upcoming = ctx.config.providers.filter((p) => p.status === 'upcoming')

  const lines: string[] = [
    '── Step 2: Configure Providers ──',
    '',
    `Active providers (${active.length}):`,
    ...active.map((p) => `  ✅ ${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.protocol}`),
    '',
    `Upcoming (${upcoming.length}):`,
    ...upcoming.map((p) => `  🔶 ${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.protocol}`),
    '',
    '── API Key Setup ──',
    '',
    'Set API keys via environment variables or .mipham/config.yml:',
    '',
    '  export ANTHROPIC_API_KEY="sk-ant-..."',
    '  export OPENAI_API_KEY="sk-..."',
    '  export DEEPSEEK_API_KEY="sk-..."',
    '  export QWEN_API_KEY="sk-..."',
    '  export DOUBAO_API_KEY="..."',
    '  export HUNYUAN_API_KEY="..."',
    '',
    'Or add to ~/.mipham/config.yml:',
    '  providers:',
    '    - id: anthropic',
    '      apiKey: $ANTHROPIC_API_KEY',
    '',
    'Current: ' + ctx.providerId + ' / ' + ctx.modelId,
    '',
    'Next: /setup 3 to choose default model',
  ]

  return { content: lines.join('\n') }
}

async function setupStep3(ctx: CommandContext): Promise<CommandResult> {
  const activeProviders = ctx.config.providers.filter((p) => p.status === 'active')

  const lines: string[] = [
    '── Step 3: Set Default Model ──',
    '',
    `Current: ${ctx.providerId} / ${ctx.modelId}`,
    '',
    'Available providers & models:',
    '',
  ]

  for (const p of activeProviders) {
    lines.push(`  ${p.id}${p.id === ctx.providerId ? ' ← current' : ''}`)
    for (const m of p.models.filter((m) => m.status === 'active')) {
      const marker = m.id === ctx.modelId ? ' ★' : '  '
      lines.push(`${marker}  ${m.id.padEnd(30)}  ${m.vision ? '🖼' : '📝'}`)
    }
    lines.push('')
  }

  lines.push('To switch: /switch <provider> <model>')
  lines.push('To make permanent: edit .mipham/config.yml → defaultProvider / defaultModel')
  lines.push('')
  lines.push('Next: /setup 4 to install skills')

  return { content: lines.join('\n') }
}

async function setupStep4(ctx: CommandContext): Promise<CommandResult> {
  const counts = ctx.skillsLoader?.countByType() ?? { standard: 0, mipham: 0, total: 0 }
  const standardNames = ctx.skillsLoader?.getNamesByType('standard') ?? []
  const miphamNames = ctx.skillsLoader?.getNamesByType('mipham') ?? []

  return {
    content: `── Step 4: Install Skills ──

Skills extend Mipham Code with specialized capabilities.

Built-in skills (${counts.total} total):
  Standard (${counts.standard}):  ${standardNames.join(', ')}
  Mipham (${counts.mipham}):    ${miphamNames.join(', ')}

Community skills:
  Browse and install with /browse-skills and /install-skill.

  Or add custom skills manually:
  1. Create a .SKILL.md file in .mipham/skills/
  2. Use /reload-skills to load it

Skill file template:
  ---
  name: my-skill
  description: What this skill does
  version: 1.0.0
  type: standard
  ---
  # My Skill
  [instructions for the AI]

Next: /setup 5 to configure permissions`,
  }
}

async function setupStep5(ctx: CommandContext): Promise<CommandResult> {
  return {
    content: `── Step 5: Permissions Setup ──

Current mode:  ${ctx.engine.getPermission().getMode()}
config.yml:    ${ctx.config.permission}

Shift+Tab cycles: ${renderCycleLine()} (this session only).

Modes (least → most permissive):
${renderModeTable()}

To persist one for a project, .mipham/config.yml:
  permission: acceptEdits
  permissionRules:
    allow: ["Bash(npm test)"]     # or: /permissions allow "Bash(npm test)"
    deny:  ["Bash(rm *)"]

Available tools (${ctx.engine.getTools().size}) — run /tools for the full list.

Next: /setup 6 for shell integration`,
  }
}

async function setupStep6(_ctx: CommandContext): Promise<CommandResult> {
  return {
    content: `── Step 6: Shell Integration ──

Add Mipham Code to your shell:

  # Add to ~/.zshrc or ~/.bashrc
  alias mipham='cd ~/your-project && bun run ~/path/to/mipham-code/apps/cli/bin/mipham.ts'

  # Or if installed globally:
  alias mipham='mipham'

IDE Integration:
  VS Code     — extension published (search "Mipham Code" in the marketplace)
  JetBrains   — plugin published (search "Mipham Code")
  Terminal    — run \`mipham\` in any terminal

Quick launch:
  Ctrl+P      Open model picker
  /help       Show all commands
  Esc         Exit

── Setup Complete! ──

You're all set. Start a conversation:
  "help me build a REST API"
  "review my code"
  "explain this project"

For help at any time: /help`,
  }
}

// `/add-dir` — multi-directory workspace allowlist.
//
// The session's primary cwd is always a root; /add-dir registers explicit
// additional roots (persisted per primary workspace under
// ~/.mipham/workspace-dirs.json). File tools pass them to resolveSafe and the
// Bash/Git OS sandbox makes them writable alongside cwd. Validation rejects
// missing paths, protected system directories, filesystem roots and UNC paths.
const addDirCmd: CommandHandler = async (ctx, args) => {
  const { addWorkspaceDir, removeWorkspaceDir, clearWorkspaceDirs, loadWorkspaceDirs } =
    await import('../core/workspace-dirs')
  const cwd = ctx.cwd ?? process.cwd()
  let engineState: {
    setWorkspaceDirs?: (dirs: string[]) => void
    getWorkspaceDirs?: () => string[]
  } = {}
  if (!ctx.engine.isRemote) {
    engineState = ctx.engine as unknown as typeof engineState
  }
  const syncEngine = (dirs: string[]) => {
    engineState.setWorkspaceDirs?.(dirs)
  }
  const currentDirs = () => {
    const live = engineState.getWorkspaceDirs?.()
    return live && live.length > 0 ? live : loadWorkspaceDirs(cwd)
  }
  const formatList = (dirs: string[]) => {
    const lines = [`Primary workspace: ${cwd}`]
    if (dirs.length > 0) {
      lines.push(`Additional directories (${dirs.length}):`)
      for (const d of dirs) lines.push(`  • ${d}`)
    } else {
      lines.push('Additional directories: (none)')
    }
    return lines.join('\n')
  }

  let force = false
  let argList = args
  if (args[0] === '--force' || args[0] === '-f') {
    force = true
    argList = args.slice(1)
  }
  const raw = argList.join(' ').trim()
  const sub = argList[0]?.toLowerCase()

  if (!raw || sub === 'list') {
    return {
      content: [
        formatList(currentDirs()),
        '',
        'Usage: /add-dir <path>',
        '       /add-dir --force <path>',
        '       /add-dir remove <path>',
        '       /add-dir clear',
        '',
        'Added directories are accessible to file tools (Read/Write/Edit/Glob/Grep/Diagnostics)',
        'and to sandboxed Bash/Git writes alongside the primary workspace.',
      ].join('\n'),
    }
  }

  if (sub === 'remove' || sub === 'rm') {
    const target = argList.slice(1).join(' ').trim()
    if (!target) return { content: 'Usage: /add-dir remove <path>' }
    const result = removeWorkspaceDir(cwd, target)
    if (!result.removed) {
      return {
        content: `✗ Directory not registered: ${target}\n\n${formatList(result.dirs)}`,
      }
    }
    syncEngine(result.dirs)
    return {
      content: `✓ Removed workspace directory: ${target}\n\n${formatList(result.dirs)}`,
    }
  }

  if (sub === 'clear') {
    const result = clearWorkspaceDirs(cwd)
    syncEngine(result.dirs)
    return {
      content: `✓ Removed ${result.removed} additional workspace director${result.removed === 1 ? 'y' : 'ies'}.\n\n${formatList(result.dirs)}`,
    }
  }

  if (sub === '--remove') {
    const target = argList.slice(1).join(' ').trim()
    if (!target) return { content: 'Usage: /add-dir remove <path>' }
    return addDirCmd(ctx, ['remove', target])
  }

  const result = addWorkspaceDir(cwd, raw, { acceptInstallationDirectory: force })
  if (!result.ok) {
    return { content: `✗ ${result.error}\n\n${formatList(result.dirs ?? currentDirs())}` }
  }
  syncEngine(result.dirs ?? [])
  if (result.alreadyPrimary) {
    return {
      content: `✓ ${result.dir} is already the primary workspace directory.\n\n${formatList(result.dirs ?? [])}`,
    }
  }
  if (result.alreadyAdded) {
    return {
      content: `✓ Already registered: ${result.dir}\n\n${formatList(result.dirs ?? [])}`,
    }
  }
  return {
    content: [
      `✓ Added workspace directory: ${result.dir}`,
      '',
      formatList(result.dirs ?? []),
      '',
      'Persisted for this workspace in ~/.mipham/workspace-dirs.json.',
    ].join('\n'),
  }
}

const promptAuditCmd: CommandHandler = async () => {
  const { existsSync, readFileSync, readdirSync, statSync } = await import('node:fs')
  const { join, basename } = await import('node:path')
  const cwd = process.cwd()

  // Patterns that suggest prompts written for older/less-capable models
  const AUDIT_RULES: Array<{
    id: string
    pattern: RegExp
    severity: 'low' | 'medium' | 'high'
    message: string
    suggestion: string
  }> = [
    {
      id: 'over-explaining',
      pattern:
        /you are (a|an) (helpful |friendly |knowledgeable )?(AI |language model |assistant)/i,
      severity: 'low',
      message: 'Self-identification preamble ("You are a...")',
      suggestion: "Modern models don't need role preamble. Remove or shorten to 1 line.",
    },
    {
      id: 'step-by-step',
      pattern: /(think|reason|work) (step[ -]?by[ -]?step|through this|carefully about this)/i,
      severity: 'low',
      message: 'Step-by-step reasoning prompt',
      suggestion: 'Reasoning models handle this natively. Remove for token savings.',
    },
    {
      id: 'do-not-list',
      pattern:
        /(do not|never|you must not|don't|under no circumstances).*\n.*(do not|never|you must not|don't)/i,
      severity: 'medium',
      message: 'Multiple "do not" constraints',
      suggestion: 'Modern models need fewer prohibitions. Consolidate to 1-2 key constraints.',
    },
    {
      id: 'token-waste',
      pattern:
        /(remember|keep in mind|it is important to note|please note that|i want to emphasize)/i,
      severity: 'low',
      message: 'Filler emphasis phrases ("remember", "please note")',
      suggestion: 'Remove filler. State the instruction directly.',
    },
    {
      id: 'format-over-spec',
      pattern: /(you must (always |only )?respond (in|with|using) (JSON|XML|YAML|markdown|HTML))/i,
      severity: 'low',
      message: 'Over-specified output format',
      suggestion: 'Modern models follow format instructions with fewer words. Shorten.',
    },
    {
      id: 'example-overload',
      pattern: /((?:example|for instance|e\.g\.,).*\n){3,}/i,
      severity: 'low',
      message: 'Three or more examples in sequence',
      suggestion: '1-2 examples suffice for modern models. Remove redundant ones.',
    },
    {
      id: 'old-model-ref',
      pattern: /(GPT-3|GPT-3\.5|Claude\s*[12][^3]|text-davinci|command-r|llama\s*2)/i,
      severity: 'high',
      message: 'Reference to older model',
      suggestion: 'Update model references to current generation (Sonnet 5, Opus 5, GPT-5, etc.).',
    },
    {
      id: 'long-preamble',
      pattern: /^.{200,}$/m,
      severity: 'medium',
      message: 'Very long single-line instructions (200+ chars)',
      suggestion: 'Break into bullet points. Modern models parse structured prompts better.',
    },
    {
      id: 'verbose-constraint',
      pattern:
        /you (must|should|shall) (always |only |never )?(ensure|guarantee|verify|validate|confirm|cross-check|double-check)/i,
      severity: 'medium',
      message: 'Overly verbose constraint language',
      suggestion: 'Replace "you must ensure that" with imperative: "Ensure".',
    },
    // These three are the patterns that make a capable model stop thinking:
    // ask-first for everything, delegate everything, and treat any earlier
    // answer as permanently settled. Deliberately no rule flags "stop early"
    // or "stop when the answer is clear" — that guidance is what keeps a model
    // from grinding past a decision it has already made (CC 2.1.335-069).
    {
      id: 'broad-ask-first',
      pattern:
        /\b(ask|check with|confirm with)\s+(the user|me|them)\b.{0,40}\b(first|before|whenever|any ?time)\b/i,
      severity: 'medium',
      message: 'Broad ask-first rule',
      suggestion:
        'Name the actions that genuinely need confirmation instead of asking before everything.',
    },
    {
      id: 'always-delegate',
      pattern:
        /\b(always|whenever|every time)\b.{0,60}\b(delegate|spawn|use)\b.{0,30}\b(sub-?agent|agent)\b/i,
      severity: 'medium',
      message: 'Always-delegate instruction',
      suggestion: 'Delegation is a judgment call. Say when it pays off, not "always".',
    },
    {
      id: 'writing-style',
      pattern:
        /^(?!.*\b(?:don'?t|do not|never|avoid|not)\s+(?:sacrifice|abandon|drop|omit|ignore)\b).*(?:\b(?:sacrifice|abandon|drop|omit|ignore)\s+(?:your\s+|the\s+|all\s+)?(?:grammar|punctuation|capitalization)\b|\b(?:don'?t|never)\s+(?:use|bother with)\s+(?:grammar|punctuation|capitalization|articles)\b|\bgrammar\s+(?:is\s+)?(?:optional|overrated|unnecessary|not important)\b)/i,
      severity: 'high',
      message: 'Writing-style rule that makes output worse (e.g. "sacrifice grammar")',
      suggestion:
        'Remove rules that ask for worse prose (broken grammar, no punctuation, all lowercase). Prefer clear, plain language.',
    },
    {
      id: 'earlier-answers-done',
      pattern:
        /\b(treat|consider|regard|take)\b.{0,40}\b(earlier|previous|prior)\b.{0,30}\b(answer|response|reply)s?\b.{0,20}\b(as )?(done|settled|final|answered)\b/i,
      severity: 'medium',
      message: 'Instruction to treat earlier answers as done',
      suggestion:
        'An earlier answer can stop holding when facts change. Say what counts as a change.',
    },
  ]

  // Files to scan
  const scanDirs = [
    join(cwd, MIPHAM_DIR, 'skills'),
    join(cwd, MIPHAM_DIR, 'rules'),
    join(cwd, MIPHAM_DIR, 'memory'),
    miphamHome('memory'),
    join(cwd, '.claude'),
  ]
  const skillFiles: string[] = []
  // Also check standard project files
  const projectFiles = [join(cwd, 'CLAUDE.md'), join(cwd, 'MIPHAM.md'), join(cwd, 'PRODUCT.md')]

  // Collect skill/rules files
  for (const dir of scanDirs) {
    try {
      if (!existsSync(dir)) continue
      const walk = (d: string) => {
        const entries = readdirSync(d)
        for (const e of entries) {
          const fp = join(d, e)
          const st = statSync(fp)
          if (st.isDirectory()) {
            walk(fp)
            continue
          }
          if (['.md', '.SKILL.md', '.mipham-skill.md', '.txt'].some((ext) => fp.endsWith(ext))) {
            skillFiles.push(fp)
          }
        }
      }
      walk(dir)
    } catch {
      /* skip */
    }
  }

  const allFiles = [...new Set([...projectFiles.filter((f) => existsSync(f)), ...skillFiles])]
  const cwdPrefix = cwd.endsWith('/') ? cwd : `${cwd}/`
  const homePrefix = `${homedir().replace(/\/+$/, '')}/`
  const displayPath = (fp: string): string =>
    fp.startsWith(cwdPrefix)
      ? fp.slice(cwdPrefix.length)
      : fp.startsWith(homePrefix)
        ? `~/${fp.slice(homePrefix.length)}`
        : fp

  if (allFiles.length === 0) {
    return {
      content: [
        '🔍 Prompt Audit',
        '',
        'No prompt files found to audit.',
        'Place skills in .mipham/skills/, rules in .mipham/rules/, or memories in ~/.mipham/memory/.',
      ].join('\n'),
    }
  }

  // Scan each file
  const results: Array<{
    file: string
    line: number
    ruleId: string
    severity: string
    message: string
    suggestion: string
  }> = []

  for (const fp of allFiles) {
    try {
      const content = readFileSync(fp, 'utf-8')
      const lines = content.split('\n')
      for (const rule of AUDIT_RULES) {
        // Multi-line pattern: check full content
        if (rule.id === 'do-not-list' || rule.id === 'example-overload') {
          if (rule.pattern.test(content)) {
            // Find approx line
            const match = rule.pattern.exec(content)
            const idx = match ? content.slice(0, match.index).split('\n').length : 1
            results.push({
              file: displayPath(fp),
              line: idx,
              ruleId: rule.id,
              severity: rule.severity,
              message: rule.message,
              suggestion: rule.suggestion,
            })
          }
          continue
        }

        // Line-by-line patterns
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!
          if (rule.pattern.test(line)) {
            results.push({
              file: displayPath(fp),
              line: i + 1,
              ruleId: rule.id,
              severity: rule.severity,
              message: rule.message,
              suggestion: rule.suggestion,
            })
          }
        }
      }
    } catch {
      /* skip unreadable files */
    }
  }

  // Format output
  const severityIcon: Record<string, string> = { high: '🔴', medium: '🟡', low: '🟢' }
  const grouped: Record<string, typeof results> = {}
  for (const r of results) {
    const key = r.file
    if (!grouped[key]) grouped[key] = []
    grouped[key]!.push(r)
  }

  const output: string[] = [
    `🔍 Prompt Audit — ${allFiles.length} file(s) scanned, ${results.length} finding(s)`,
    '',
  ]

  if (results.length === 0) {
    output.push('✅ All prompts look optimized for modern models. No issues found.')
  } else {
    for (const [file, items] of Object.entries(grouped)) {
      output.push(`📄 ${file} (${items!.length} finding${items!.length > 1 ? 's' : ''})`)
      for (const item of items!) {
        output.push(
          `  ${severityIcon[item.severity] || '⚪'} L${item.line}: [${item.ruleId}] ${item.message}`,
        )
        output.push(`     → ${item.suggestion}`)
      }
      output.push('')
    }
  }

  output.push('─'.repeat(60))
  output.push('Scanned: ' + allFiles.map((f) => basename(f)).join(', '))

  return { content: output.join('\n') }
}

const securityCmd: CommandHandler = async (ctx, args) => {
  // `/audit export` writes this session's trail; bare `/audit` and `/security`
  // keep the project checklist they have always run.
  if (args[0] === 'export') return auditExportCmd(ctx, args.slice(1))

  const findings: string[] = []
  const ok: string[] = []

  // Check for common security issues
  const { existsSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const cwd = process.cwd()

  // 1. Check .gitignore for sensitive patterns
  if (existsSync(join(cwd, '.gitignore'))) {
    const gi = readFileSync(join(cwd, '.gitignore'), 'utf-8')
    const hasEnv = gi.includes('.env')
    const hasKeys = gi.includes('*.key') || gi.includes('*.pem')
    if (hasEnv && hasKeys) {
      ok.push('.gitignore covers .env + key files')
    } else {
      findings.push('Add .env, *.key, *.pem to .gitignore')
    }
  } else {
    findings.push('No .gitignore found — create one with .env, node_modules, dist')
  }

  // 2. Check for hardcoded secrets (quick grep for common patterns)
  // ⚠ Security: results are redacted — only file:line locations are shown, never values
  // 「grep 没找到」与「grep 没跑起来」必须分开。原来的判据是一条 shell 管道，
  // 末尾的 `|| echo ""` 把**任何**非零退出都变成空输出，外层 catch 又把异常说成
  // 「No hardcoded secrets detected (quick scan)」—— 没装 grep、正则写错、扫到一半
  // 超时，全都渲染成 ✅ 干净。argv 化之后退出码是精确的：1 = 无匹配（干净），
  // 2+ = 出错（没查），没有退出码 = 根本没跑起来（超时/被杀）。后两者进 findings。
  {
    const { execFileSync } = await import('node:child_process')
    let raw = ''
    let scanError: string | null = null
    try {
      raw = execFileSync(
        'grep',
        [
          '-rIn',
          '--include=*.ts',
          '--include=*.js',
          '--include=*.yml',
          '--include=*.yaml',
          '--include=*.json',
          '-E',
          `(API_KEY|SECRET|PASSWORD|TOKEN)\\s*=\\s*['"][^$]`,
          cwd,
        ],
        { encoding: 'utf-8', timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
      )
    } catch (err) {
      const status = (err as { status?: number | null }).status
      // 1 是 grep 的正常「无匹配」语义，不是错误。
      if (status !== 1) {
        scanError = err instanceof Error ? err.message.split('\n')[0]! : String(err)
      }
    }
    const hits = raw
      .split('\n')
      .filter((l) => l.length > 0 && !l.includes('node_modules') && !/\/\.git\//.test(l))
      .slice(0, 5)

    if (scanError) {
      findings.push(
        `⚠ Could not scan for hardcoded secrets (${scanError}) — this is **not** a clean result`,
      )
    } else if (hits.length > 0) {
      // Redact the actual values — only show file:line locations
      const redacted = hits
        .map((l) => {
          const colonIdx = l.indexOf(':')
          const secondColon = l.indexOf(':', colonIdx + 1)
          if (secondColon > 0) {
            return '    ' + l.slice(0, secondColon) + ' [VALUE REDACTED]'
          }
          return '    ' + l + ' [REDACTED]'
        })
        .join('\n')
      findings.push(
        `⚠ Hardcoded secrets detected (values redacted for security):\n${redacted}\n\n  Replace with env vars: \${VAR_NAME} syntax`,
      )
    } else {
      ok.push('No hardcoded secrets detected')
    }
  }

  // Note: there is deliberately no "TLS in dependencies" step. The old check was
  // `existsSync(package.json)` — it reported a security pass for the presence of
  // a file, not for TLS. A scan that cannot answer the question must not claim it.

  // 3. Check for license
  if (existsSync(join(cwd, 'LICENSE'))) {
    ok.push('LICENSE file present')
  } else {
    findings.push('No LICENSE file — add Apache 2.0 or appropriate license')
  }

  // 4. CI/CD
  if (existsSync(join(cwd, '.github', 'workflows'))) {
    ok.push('CI/CD workflows configured')
  } else {
    findings.push('No CI/CD workflows found — add .github/workflows/')
  }

  const lines: string[] = ['── Security Review ──', '', `Scanning: ${cwd}`, '']

  if (ok.length > 0) {
    lines.push(`✅ Passed (${ok.length}):`)
    for (const o of ok) lines.push(`  • ${o}`)
  }
  if (findings.length > 0) {
    lines.push('')
    lines.push(`⚠  Findings (${findings.length}):`)
    for (const f of findings) lines.push(`  • ${f}`)
  }
  lines.push('')
  lines.push('For a full audit: type "audit my project for security issues" in chat.')
  lines.push('Export this session’s audit trail: /audit export [path]')

  return { content: lines.join('\n') }
}

const trustCmd: CommandHandler = (_ctx) => {
  const trust = getWorkspaceTrust()
  const cwd = process.cwd()
  const trusted = trust.listTrusted()

  const lines: string[] = [
    '── Workspace Trust ──',
    '',
    `Current directory: ${cwd}`,
    `Trusted: ${trust.isTrusted(cwd) ? '✅ Yes' : '⚠️  No (restart to trust)'}`,
    `Trust store: ${trust.getStorePath()}`,
    '',
  ]

  if (trusted.length === 0) {
    lines.push('No trusted workspaces configured.')
    lines.push('')
    lines.push('Trust a workspace: restart Mipham Code in the directory')
    lines.push('and accept the trust prompt.')
  } else {
    lines.push(`Trusted workspaces (${trusted.length}):`)
    for (const dir of trusted) {
      const marker = cwd.startsWith(dir) ? ' ← current' : ''
      lines.push(`  • ${dir}${marker}`)
    }
    lines.push('')
    lines.push('Remove a workspace: delete the directory entry from the trust store.')
  }

  return { content: lines.join('\n') }
}
