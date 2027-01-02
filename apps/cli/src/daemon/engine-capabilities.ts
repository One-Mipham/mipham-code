/**
 * daemon 侧的引擎能力接线 —— 「两条渲染路径只接一条」的收口（ROADMAP T5）。
 *
 * 交互式 CLI 的装配内联在 `index.tsx`（约 300 行，含 TUI 专属件），而 daemon 这条
 * 路径此前**一个 setter 都没接**。后果分三档，且都不报错：
 *
 * - `setSkills` 缺 ⇒ `createToolRegistry()` 无参调用照样把 `Skill` 工具挂进了注册表，
 *   但工具上下文里没有 loader ⇒ 那个工具**每次调用都返回错误**（模型被广告了一个
 *   永远失败的工具）。
 * - `setRulesLoader` / `setHookEngine` / `setAgentRegistry` 缺 ⇒ 静默退化：
 *   `injectRules()` 永远早退、hooks 全不跑、自定义 agent 解析不到（`agent.ts` 里是
 *   `?.` 可选链，连警告都没有）。
 * - `setLlm` 是**反例**：daemon 原本没有缝，`llmChat` 回退 registry、provider 回退
 *   照常工作。所以顺序不可颠倒 —— 先修 `chatWithFallback` 的判据（见该处注释），
 *   再接，否则「对等」会削掉 daemon 唯一还活着的回退。
 *
 * 这类缺口 lint / typecheck / 覆盖率 / 安全审计**全部看不见**（上一次同类事故是
 * `rules-loader`，定义后潜伏数月，靠覆盖率实测才挖出来）。所以这里不只接线，还把
 * daemon 该有的能力集中到**一个**装配点，让「再加一个能力忘了接 daemon」变成
 * `test/integrity/daemon-capability-parity.test.ts` 能咬住的源码差异，而不是靠人记得。
 *
 * 不搬 `index.tsx` 的整套装配：ArtifactServer 是 TUI 画廊的 localhost 监听器、
 * AgentViewManager 的唯一消费者是 TUI slash 命令。这里接**有后果的六条**
 * （skills / rulesLoader / hookEngine / agentRegistry / instructions + 系统提示 / llm）；
 * 其余按后果分级进守卫的具名豁免表，逐条写理由。
 */

import type { QueryEngine } from '../core/engine'
import type { ProviderRegistry } from '../providers/registry'
import { SkillsLoader } from '../skills/loader'
import { resolveHarnessProfile } from '../core/harness-profile'
import { quarantinedNames } from '../skills/quarantine'
import { RulesLoader } from '../core/rules-loader'
import { HookEngine } from '../core/hooks'
import { registerBuiltinHooks } from '../core/merge-gate'
import { loadHookConfigs } from '../core/hooks-config'
import { isSafeMode } from '../core/safe-mode'
import { loadReviewGateConfig, loadVerificationConfig, loadSettingsJson } from '../config/loader'
import { createReviewRunner } from '../core/review-gate'
import { getWorkspaceTrust, warnProjectHooksSkipped } from '../core/workspace-trust'
import { AgentRegistry } from '../agent/agent-registry'
import { InstructionsLoader } from '../core/instructions'
import { loadSessionMemories } from '../core/memory/memory-loader'
import { SessionLog } from '../core/session-log'
import { miphamHome } from '../core/paths'
import { spentBeforeThisProcess } from './session-budget'
import { CostBudget } from '../core/budget'
import { loadPriceBook } from '../providers/pricing'
import { refreshPendingLessons } from '../core/crsi-inbox'
import { ingestSessionFailureSignals } from '../core/crsi-session-failures'
import { PrefixCacheTracker } from '../core/context-token'
import { buildMcpInstructionsBlock } from '../mcp/instructions'
import { McpClient } from '../mcp/client'
import { connectMcpServers } from '../mcp/connect-servers'
import { resolveMcpTrustPolicy } from '../mcp/trust'
import { formatMcpConnectFailures } from '../mcp/connect-failures'
import { PluginManager } from '../plugin/plugin-manager'
import { loadPlugins } from '../plugin/plugin-loader'
import { ConstitutionLoader } from '../core/constitution-loader'
import { SKILLS_KEY } from '../skills/seam'
import type { Skills } from '../skills/seam'
import type { ApprovalPrompter } from '../core/approval-prompt'
import { LLM_KEY } from '../providers/llm'
import type { Llm } from '../providers/llm'
import type { SessionLifecycleEvent, VajraRuntime } from '../core/vajra-runtime'
import { loadWorkspaceDirs } from '../core/workspace-dirs'
import type {
  AuxiliaryModelsConfig,
  CrsiConfig,
  McpServerConfig,
  ToolDefinition,
} from '../shared/types'

export interface DaemonEngineCapabilities {
  /** 会话工作目录 —— 三者的派生源（外部 skill 路径 / hooks / agents 都从它算）。 */
  cwd: string
  /**
   * 会话 id —— 按会话费用账的键。**必填**：可选的话，`server.ts` 忘了传就会
   * 静默变成「daemon 没有帽子」，而这条路径正是本文件要消灭的那种缺口。
   */
  sessionId: string
  /** daemon 共享的 provider registry，注入为 LLM 缝。 */
  registry: ProviderRegistry
  /** `config.skills.paths`（外部 skill 目录）。省略即只加载内置与用户 skill。 */
  skillsPaths?: string[]
  /** `config.skills.reminder`。省略即 `full`，与 CLI 侧的默认同。 */
  skillsReminder?: 'full' | 'compact' | 'off'
  /** `config.harness.profiles` —— 按模型 id 的提示/工具面覆盖。 */
  harnessProfiles?: Record<string, { prompt?: 'full' | 'compact'; tools?: string[] }>
  /** `config.harness.completionEvidence` —— Task 完成证据闸；省略即 `warn`。 */
  completionEvidence?: 'off' | 'warn' | 'block'
  /** `config.harness.staleTaskReminder` —— 待办清单久未更新提醒；默认 false（关闭）。 */
  staleTaskReminder?: boolean
  /** `config.harness.staleTaskReminderTurns` —— 触发提醒的轮数阈值。 */
  staleTaskReminderTurns?: number
  /** `config.crsi` —— CRSI feature flags (CLI parity). */
  crsiConfig?: Partial<CrsiConfig>
  /** `config.auxiliaryModels` —— per-task model routing (compaction, critique). */
  auxiliaryModels?: AuxiliaryModelsConfig
  /** `config.skills.mcpServers` —— configured MCP servers. */
  mcpServers?: McpServerConfig[]
  /** 共享 Vajra 装配根：按会话开子 scope、挂 skills/llm 缝并走生命周期事件。 */
  vajra?: VajraRuntime
  /**
   * 渠道审批卡片 prompter：只有配置了出站渠道时才由 server 传入；缺省保持
   * headless 的既有语义（`ask` 即拒绝，不挂起等一个没人能回答的提示）。
   */
  approvalPrompter?: ApprovalPrompter
}

/**
 * 按 cwd 记忆化。
 *
 * daemon 是一个长命进程服务多个会话、cwd 各不相同，而 skills / hooks / agents 三者
 * 都从 cwd 派生（`config.skills.paths` / `<cwd>/.mipham/settings.json` /
 * `<cwd>/.mipham/agents`）。每次 `getOrCreateEngine` 都重建会重复读盘与解析。
 *
 * 缓存是**有界**的：cwd 必须先过 `isCwdAllowed`（在 daemon 根之内，或在用户信任
 * 列表里 —— 见 `workspace-guard.ts`），不是调用方随便给的路径。
 *
 * 代价已认下：表活到进程结束，所以改 `~/.mipham/settings.json` 或项目 agents 要
 * **重启 daemon** 才生效。CLI 是一次性进程，没这个问题 —— 不做 per-session rebuild，
 * 真要失效化另立条目。
 */
const skillsCache = new Map<string, SkillsLoader>()
const hookCache = new Map<string, HookEngine>()
const agentCache = new Map<string, AgentRegistry>()
const pluginLoadedCwds = new Set<string>()
const mcpConnectCwds = new Set<string>()

/**
 * 会话费用账（按 session id）。
 *
 * daemon 一个进程服务多个会话、共用一只 registry —— 帽子记在 registry 上就是
 * 整机总额，记在引擎上则会在 `WorkerPool` 驱逐后重建时**清零**。两条都不叫
 * 「按会话的帽子」。所以账本按会话 id 记忆化：重建引擎拿到的是**同一只**账本。
 *
 * 与上面的 skills/hooks 缓存同样认下的代价：改了 `~/.mipham/settings.json` 里
 * 的 `limits.maxCost` 需要重启 daemon 才生效。账本在内存里，**daemon 重启后每个
 * 会话从 0 开始** —— 与 `UsageTracker` 同一条边界（持久账是另一个决定，没做）。
 */
const sessionBudgets = new Map<string, CostBudget>()

/** 测试钩子：清空账本缓存（生产不调用 —— 会话 id 全进程唯一）。 */
export function resetDaemonSessionBudgets(): void {
  sessionBudgets.clear()
}

/**
 * 会话的预算账本；用户级 `limits.maxCost` 未设置时为 undefined（不装帽子）。
 * 价格表读的是同一份用户 `pricing.json`（`--max-cost` 与 `/cost` 共用它）。
 */
export function sessionBudgetFor(
  sessionId: string,
  settings: ReturnType<typeof loadSettingsJson>,
): CostBudget | undefined {
  const limit = settings.limits?.maxCost
  if (!limit) return undefined
  const existing = sessionBudgets.get(sessionId)
  if (existing) return existing
  const prices = loadPriceBook()
  const budget = new CostBudget(limit, prices.book, prices.error)
  // The ledger starts empty in every process; the session's on-disk snapshots
  // remember earlier processes' spend. Carrying it keeps the cap a bound on the
  // session, not on the process (see session-budget.ts for what is refused).
  const carried = spentBeforeThisProcess(sessionId, prices.book, limit.currency)
  if (carried !== undefined) budget.seed(carried)
  sessionBudgets.set(sessionId, budget)
  return budget
}

/** Daemon side skills loader (same cache as engine wiring) for headless commands. */
export function daemonSkillsFor(cwd: string, paths?: string[]): SkillsLoader {
  return skillsFor(cwd, paths)
}

function skillsFor(cwd: string, paths?: string[]): SkillsLoader {
  const cached = skillsCache.get(cwd)
  if (cached) return cached
  const loader = new SkillsLoader()
  // 隔离是用户的显式决定，对所有作用域生效（含内置）；与 CLI 入口同一份登记。
  loader.setQuarantined(quarantinedNames())
  // 内置 skill 从包内解析（`import.meta.dirname`），与 cwd 无关；用户 skill 在
  // `~/.mipham/skills`。三者里只有外部路径随 cwd 变。
  loader.loadBuiltinFromPackage()
  if (!isSafeMode()) {
    loader.loadUserSkills()
    // Project scope follows the workspace (`<cwd>/.mipham/skills`), same as the
    // CLI — the two entry points must load the same set or a skill works in one
    // and silently not in the other.
    loader.loadProjectSkills(cwd)
    if (paths && paths.length > 0) loader.loadExternal(paths)
  }
  skillsCache.set(cwd, loader)
  return loader
}

/**
 * skill 自带的 hooks 先注册，`settings.json` 的随后 —— 与 `index.tsx:585-598` 同序。
 *
 * 内置 skill 当前**一个都不声明 hooks**（实测 grep 为 0），所以这条只在用户自装
 * skill 上生效。留着是为了两入口的行为集合真的相等：少了它，装了带 hooks 的 skill
 * 的用户在 daemon 里会静默少跑一半 hooks —— 正是本项要消灭的那类缺口。
 *
 * 注意 `settings.json` 是**仓库可控**的文件（`<cwd>/.mipham/settings.json`），
 * 其 hooks 会 spawn shell。这与 CLI 同构，但 daemon 的会话可被远程渠道调用者驱动，
 * 属本次已认下的后果，见 ROADMAP T5 落地结果。
 */
function hooksFor(cwd: string, skills: SkillsLoader): HookEngine {
  const cached = hookCache.get(cwd)
  if (cached) return cached
  // 会话 cwd 必须显式传：daemon 一个进程服务多个会话，`process.cwd()` 是它自己被
  // 启动时所在的目录，不属于任何会话 —— hooks 会在那里跑，并且**被告知**它在那里。
  const engine = new HookEngine(cwd)
  if (isSafeMode()) {
    hookCache.set(cwd, engine)
    return engine
  }
  for (const skill of skills.list()) {
    for (const hook of skill.hooks ?? []) engine.register(hook)
  }
  registerBuiltinHooks(engine)
  // 项目级 hooks 是仓库可控的代码执行面，且 daemon 这条路径**从不**经过交互式信任
  // 询问 —— 而 `isCwdAllowed` 只要求会话 cwd 在 daemon 根目录之内（`workspace-guard.ts:27`
  // `isWithin(cwd, daemonRoot) || isTrusted(cwd)`）⇒ 在未信任的克隆里启动的 daemon，
  // 以前会照着那个仓库的 settings.json 起子进程。未信任即不加载，并说出口。
  const projectHooksTrusted = getWorkspaceTrust().isTrusted(cwd)
  const settings = loadSettingsJson(cwd, { includeProjectHooks: projectHooksTrusted })
  if (settings.projectHooksSkipped) warnProjectHooksSkipped(cwd)
  // Same setting, same meaning on the daemon path — a session started by the
  // daemon must not run hooks the CLI would have skipped.
  if (!settings.disableAllHooks) {
    for (const def of loadHookConfigs(settings.hooks)) engine.register(def)
  }
  hookCache.set(cwd, engine)
  return engine
}

function agentsFor(cwd: string): AgentRegistry {
  const cached = agentCache.get(cwd)
  if (cached) return cached
  const registry = new AgentRegistry()
  if (!isSafeMode()) {
    registry.loadUserAgents()
    registry.loadProjectAgents(cwd)
  }
  agentCache.set(cwd, registry)
  return registry
}

/**
 * 指令装载器，**每会话新建、不记忆化** —— 与 `RulesLoader` 同一个理由（见 D7）：
 * 一个长命 daemon 服务多个会话，按 cwd 共享一只的话，会话期间改过的 `CLAUDE.md` /
 * `MIPHAM.md` 对所有后来新建的会话都**永远看不见**，直到那个 loader 自己 `refresh()`。
 * 代价只是每次建引擎多读几个小文件 —— 与「配额规则」那点成本同量级。
 *
 * 它是**系统提示里「项目规则」那一段**的唯一来源（`MIPHAM.md` / `CLAUDE.md` / `AGENTS.md`
 * / `USER.md` 链 + CRSI 教训），也是 CRSI 召回扳机的指针来源 —— 两者必须是同一份选择，
 * 否则「扳机说去读那份文件」与「提示里写的是另一份」会分叉。
 */
function loadInstructionsFor(cwd: string): InstructionsLoader {
  const loader = new InstructionsLoader()
  loader.loadAll(cwd)
  return loader
}

function loadPluginsFor(
  cwd: string,
  skills: SkillsLoader,
  hooks: HookEngine,
  agents: AgentRegistry,
  tools: Map<string, ToolDefinition>,
): void {
  if (isSafeMode() || pluginLoadedCwds.has(cwd)) return
  pluginLoadedCwds.add(cwd)
  try {
    const pluginManager = new PluginManager()
    const warning = pluginManager.getLoadWarning()
    if (warning) console.error(`⚠ ${warning}`)
    loadPlugins(pluginManager, agents, skills, hooks, McpClient.getInstance(), tools)
  } catch (err) {
    console.error(`[plugin] Failed to load plugins for "${cwd}": ${String(err)}`)
  }
}

function connectMcpFor(
  cwd: string,
  servers: McpServerConfig[] | undefined,
  engine: QueryEngine,
): void {
  if (!servers || servers.length === 0 || mcpConnectCwds.has(cwd)) return
  mcpConnectCwds.add(cwd)
  const policy = resolveMcpTrustPolicy(isSafeMode(), getWorkspaceTrust().isTrusted(cwd))
  void connectMcpServers(servers, engine.getTools(), policy)
    .then((failures) => {
      const notice = formatMcpConnectFailures(failures)
      if (notice) engine.getContext().addMessage({ role: 'user', content: notice })
    })
    .catch((err: unknown) => {
      console.error(`[mcp] Failed to connect session MCP servers: ${String(err)}`)
    })
}

/**
 * 把一个 daemon 引擎接成「和交互式 CLI 同等能干活」的样子。
 *
 * 调用点在 `server.ts` 的 `getOrCreateEngine`，紧跟 `setSessionId` —— 引擎建成之后、
 * 进 `engineCache` 之前，保证任何取到引擎的路径都已经接过线。
 */
export function wireDaemonEngine(engine: QueryEngine, opts: DaemonEngineCapabilities): void {
  const skills = skillsFor(opts.cwd, opts.skillsPaths)
  // daemon 以 Vajra 为装配根：每个会话一个子 scope，继承根的 credentials/constitution/tools，
  // 再把本会话的 skills / llm 缝挂在子层。释放会话时由 runtime.releaseSession 一并撤销。
  const sessionContext = opts.vajra?.openSession(opts.sessionId, { skills, llm: opts.registry })
  const seamSkills = sessionContext?.get<Skills>(SKILLS_KEY) ?? skills
  const seamLlm = sessionContext?.get<Llm>(LLM_KEY) ?? opts.registry
  engine.setSkills(seamSkills)
  engine.setApprovalPrompter(opts.approvalPrompter)
  engine.setConstitutionLoader(opts.vajra?.constitutionLoader ?? new ConstitutionLoader())
  engine.setCrsiConfig(opts.crsiConfig)
  // CRSI service mounts on the session scope: turn/tool/session-end events ride
  // Vajra; releasing the scope disposes the service and its subscriptions.
  engine.setVajraContext(sessionContext)

  // 按模型的提示/工具面：工具面每次请求解析（会话中途 `/model` 下一次就生效），
  // 提示密度在构建与重建时读取。与 CLI 同一个 resolver。
  const harnessProfile = (modelId: string = opts.registry.getActiveModel()) =>
    resolveHarnessProfile(opts.registry.findModel(modelId)?.tier, opts.harnessProfiles?.[modelId])
  engine.setHarnessProfileSource(harnessProfile)
  engine.setCompletionEvidenceGate(opts.completionEvidence ?? 'warn')
  engine.setStaleTaskReminder(opts.staleTaskReminder === true, opts.staleTaskReminderTurns)
  engine.setAuxiliaryModels(opts.auxiliaryModels)
  engine.setWorkspaceDirs(loadWorkspaceDirs(opts.cwd))

  // **每会话新建、不记忆化**：`setRulesLoader` 会顺手 `loader.load()`
  // （`engine.ts:352-355`），而 `load()` 是同步、幂等、先清空再读几个小文件
  // （`rules-loader.ts:42-61`）。共享一只的话，一个长命 daemon 会永远看不见会话
  // 期间新增的规则；不共享的代价只是每次建引擎多读一次目录。
  engine.setRulesLoader(new RulesLoader(opts.cwd))

  const hooks = hooksFor(opts.cwd, skills)
  const agents = agentsFor(opts.cwd)
  engine.setHookEngine(hooks)
  engine.setAgentRegistry(agents)
  loadPluginsFor(opts.cwd, skills, hooks, agents, engine.getTools())

  // ── 系统提示：daemon 此前**一条都没有** ──────────────────────────────
  // 后果不是「提示朴素一点」，而是整条 headless 路径上模型不知道自己是谁：
  // MIPHAM.md 的身份段（集团 MIPHAM.md §〇，强制性）、CLAUDE.md 的项目规则、
  // 记忆、skills 提醒**一条都到不了**经渠道（飞书 / Telegram / 企微 / 钉钉）、
  // `attach` 远端、以及基准 harness 驱动的会话。
  //
  // 与 CLI 同源、同顺序（`index.tsx:524` + `:605-771`），只少三样**会话脚手架**：
  // 首跑引导 / 密钥到期提醒 / 上一会话摘要 —— 它们属于「一次性的终端会话」，
  // 而 daemon 一个进程服务多个会话，把它们烘进每个会话的提示只是噪音。
  const instructions = loadInstructionsFor(opts.cwd)
  engine.setInstructions(instructions)

  const context = engine.getContext()
  context.setCacheTracker(new PrefixCacheTracker())
  context.setMcpInstructionsSource(() =>
    buildMcpInstructionsBlock(McpClient.getInstance().listConnections()),
  )
  // 权限段**读时派生**。烘进去的会是模式的一份拷贝，而 daemon 的档位会经 `set_mode`
  // 在会话中途变（`server.ts` 的 `sessionModes`）：往窄切是自纠正的，**往宽切**则让
  // 模型拿着旧指令拒绝做它已被允许做的事。接的是 live 的 `permission`，同一实例也交给
  // 引擎去执行，故下一次请求就与新档一致。
  context.setPermissionContextSource(() =>
    instructions.buildPermissionBlock(engine.getPermission().getMode()),
  )

  const basePrompt = instructions.buildSystemPrompt(harnessProfile().prompt)
  const extras = [
    skills.buildSystemReminder(5000, opts.skillsReminder ?? 'full'),
    // 预算显式给 5000：`getMemoryManager()` 是进程级单例，跟着某个会话的窗口走会让
    // 后建的会话改掉前一个的预算 —— daemon 的会话窗口各不相同，这是唯一不互相干扰的取值。
    loadSessionMemories(basePrompt, 5000),
  ]
    .filter((part) => part.length > 0)
    .join('\n\n')

  // `buildSystemPrompt()` 结尾**没有换行**，`extras` 以 `<system-reminder>` 开头：
  // 直接相加会把标签粘在上一句末尾（CLI 侧 `index.tsx` 是 `\n\n` 连接）。建提示与
  // 压缩后的重建必须走同一个连接方式，否则两条路径的提示形状会分叉。
  const withExtras = (base: string): string => (extras ? `${base}\n\n${extras}` : base)
  context.setSystemPrompt(withExtras(basePrompt))
  // 压缩之后引擎会让提示重建一次；重建前先回读磁盘，**只换指令那一段**，`extras`
  // 原样保留 —— 那是建会话时拼进来的会话级上下文，再生成一遍等于把它们重复塞进每个请求。
  context.setSystemPromptRebuilder(() => {
    instructions.refresh()
    return withExtras(instructions.buildSystemPrompt(harnessProfile().prompt))
  })

  // 语义等价于不接（`llmChat` 本就是 `this.llm ?? this.registry`），接上是为了让
  // 两个入口的能力集合真的相等；D2 靠它证明「先修语义再对等」这条顺序约束。
  engine.setLlm(seamLlm)
  engine.setupContextSummarizer()
  connectMcpFor(opts.cwd, opts.mcpServers, engine)

  // CRSI 收件箱产出（与 CLI 启动路径同一件事）：把攒下的失败信号渲染成待并入教训。
  try {
    ingestSessionFailureSignals()
    refreshPendingLessons(opts.cwd)
  } catch {
    // Non-critical: an unreadable inbox must not block engine wiring.
  }

  // 会话费用账：与 CLI 不同，daemon 的 registry 是共享的 —— 帽子必须按会话记，
  // 否则要么是整机总额、要么在引擎重建（WorkerPool 驱逐）时清零。未配置
  // `limits.maxCost` 时不装（capped === uncapped，不造一个永远是 0 的状态）。
  const budget = sessionBudgetFor(opts.sessionId, loadSettingsJson(opts.cwd))
  if (budget) engine.setSessionBudget(budget)

  // Review gate: same factory as the interactive CLI. `cwd` is the **session's**,
  // not the daemon process's — reviewing the wrong tree is worse than not
  // reviewing, and passing it as `worktreePath` would also write a trust entry.
  engine.setReviewGate({
    ...loadReviewGateConfig(),
    cwd: opts.cwd,
    runner: createReviewRunner({
      registry: opts.registry,
      toolRegistry: engine.getTools(),
      permission: engine.getPermission(),
      services: engine.getSubAgentServices(),
      // 评审者是模型请求：走引擎的 chat 缝，才记进本会话的账。
      llm: engine.getChatSeam(),
    }),
  })

  // Verification baseline: observation only, session cwd (same as the reviewer).
  engine.setVerificationBaseline({
    ...loadVerificationConfig(),
    cwd: opts.cwd,
  })

  // SessionStart hooks are asynchronous — never block engine construction. A hook
  // may create or edit CLAUDE.md/AGENTS.md, so refresh the instruction chain and
  // rebuild the prompt after it settles (same contract as the CLI entry point).
  // With the Vajra runtime the dispatch goes through its serial event contract,
  // exactly like the CLI; the direct path remains for callers without a runtime.
  if (sessionContext) {
    sessionContext.on('session/start', async (raw) => {
      const { sessionId } = raw as SessionLifecycleEvent
      const result = await hooks.executeSessionStart(sessionId)
      if (result.systemMessage) process.stderr.write(`⚠ ${result.systemMessage}\n`)
      instructions.refresh()
      context.refreshSystemPrompt()
      return result
    })
    sessionContext.on('session/end', async (raw) => {
      const { sessionId } = raw as SessionLifecycleEvent
      return hooks.executeSessionEnd(sessionId)
    })
    void sessionContext.serial('session/start', { sessionId: opts.sessionId }).catch(() => {
      // Hook failures never block session startup.
    })
  } else {
    void hooks
      .executeSessionStart(opts.sessionId)
      .then((result) => {
        if (result.systemMessage) process.stderr.write(`⚠ ${result.systemMessage}\n`)
        instructions.refresh()
        context.refreshSystemPrompt()
      })
      .catch(() => {
        // Hook failures never block session startup.
      })
  }
}

/**
 * daemon 会话日志目录 —— **与 CLI 的 `~/.mipham/sessions` 分开**是设计的一部分。
 *
 * daemon 的历史真源是它自己的 SQLite（`daemon.db`，REST API 也读它），日志只记**本进程
 * 窗口内**发生的事。若落进 `sessions/`，`SessionStore.list()` 会把它当成一个可恢复会话
 * 列出来，而它的历史是不全的 —— 那就造出一个「看起来能恢复、恢复出来缺半截」的假广告，
 * 正是本仓反复在修的那一类。分目录之后，`--resume` **结构上**够不到它。
 */
export function daemonSessionLogDir(): string {
  return miphamHome('daemon-sessions')
}

export interface DaemonSessionLogFacts {
  sessionId: string
  cwd: string
  provider: string
  model: string
  permissionMode: string
}

/**
 * 给 daemon 会话挂一份**审计用**日志 —— 收口「daemon 会话一条 JSONL 都不写」（ROADMAP T5）。
 *
 * 三条约束，每条都有后果：
 *
 * 1. **必须在 DB 回灌之后调用**（`server.ts` 里紧跟 `wireDaemonEngine`）。日志记的是
 *    「本进程期间发生了什么」。把回灌的历史镜像进来会**重复追加**同一批消息 ——
 *    `WorkerPool` 会驱逐空闲 worker，重建引擎时那段历史会被再写一遍 ——
 *    而且把一个审计增量伪装成完整历史。
 * 2. **`authoritative: false`**：`ContextManager` 的「model-visible means logged」断言
 *    只对**完整**日志有意义。残缺日志会让它对每一行旧历史报警，开着的调试断言会因此
 *    炸掉整个 daemon 会话。关掉的是**断言**，写通照常。
 * 3. 名字取 `daemon-<uuid>`：让人一眼看出它不是 CLI 的会话名。
 * 4. **带轮转阈值**：daemon 会话可以活很多天，日志不能只增不减。达到阈值时把当前
 *    文件挪成 `<name>.1.jsonl`（只留一代），读取端按 `.1` → 当前 的顺序合并。
 *    CLI 的会话文件是恢复来源，**不**开轮转 —— 只有这一条路径显式传入。
 *
 * **已知边界（如实记）**：日志里 `compaction/summary` 的 `replacedCount` 是按**日志窗口**
 * 算的（`context.ts` 用 `deriveMessages(log)` 的长度），不是按整段对话 —— 旧历史从没进过
 * 这份日志。读审计文件时要知道这个数只对「被记录的那一段」成立。
 */
/**
 * 单个 daemon 会话日志文件的轮转阈值（8 MiB）。两代合计上限仍由读取端
 * 的 20 MiB 审计帽把关；这里管的是「写侧不会长到那个帽都读不动」。
 */
export const DAEMON_SESSION_LOG_ROTATE_BYTES = 8 * 1024 * 1024

export function attachDaemonSessionLog(
  engine: QueryEngine,
  facts: DaemonSessionLogFacts,
  options: { rotateAtBytes?: number } = {},
): SessionLog {
  const log = new SessionLog(`daemon-${facts.sessionId}`, daemonSessionLogDir(), {
    rotateAtBytes: options.rotateAtBytes ?? DAEMON_SESSION_LOG_ROTATE_BYTES,
  })
  log.append({
    type: 'session/start',
    at: Date.now(),
    sessionId: facts.sessionId,
    provider: facts.provider,
    model: facts.model,
    cwd: facts.cwd,
    permissionMode: facts.permissionMode,
  })
  engine.getContext().setLog(log, { authoritative: false })
  return log
}
