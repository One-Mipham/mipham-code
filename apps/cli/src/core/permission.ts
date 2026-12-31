import type {
  ToolDefinition,
  PermissionMode,
  PermissionLevel,
  PermissionRule,
  PermissionRestrictions,
} from '../shared/index.ts'
import type { PermissionRuleEntry } from '../shared/index.ts'
import {
  matchBashRule,
  matchMcpParameterRule,
  compileRule,
  variableWildcardWarning,
  isUnboundedBashAllowRule,
} from './permission-rules'
import { detectDangerousRm } from '../security/dangerous-rm'
import type { DangerousRm } from '../security/dangerous-rm'
import { detectDangerousFind } from '../security/dangerous-find'
import type { DangerousFind } from '../security/dangerous-find'
import { detectWorldWritableChmod } from '../security/world-writable-chmod'
import type { WorldWritableChmod } from '../security/world-writable-chmod'
import {
  loadPermissionConfig,
  nextMode,
  clampMode,
  narrowsWithin,
  normalizeRestrictions,
  ALL_MODES,
} from './permission-config'
import type { PermissionClassifier } from './permission-classifier'
import { recordClassifierRuling } from './permission-audit'

/**
 * A tool that only reads: it cannot modify a file or run anything.
 *
 * Named and shared because two modes now depend on the same judgement — `plan`
 * allows exactly these and nothing else, and `auto` lets them past the classifier.
 * Two hand-written copies of this list are how the two modes would come to disagree
 * about what "read-only" means, which is the shape of defect this file has already
 * been bitten by more than once.
 *
 * The `category === 'file'` half is load-bearing rather than redundant: it keeps a
 * future non-file tool that happens to be called `Read` out of the carve-out.
 */
function isReadOnlyTool(tool: ToolDefinition): boolean {
  return tool.category === 'file' && ['Read', 'Grep', 'Glob', 'Diagnostics'].includes(tool.name)
}

/**
 * Check if a Bash command is a "verification-only" command that should be
 * auto-approved in acceptEdits mode. These are non-destructive read/check
 * operations that form the core of the vibe coding edit→test→fix loop.
 */
function isVerificationCommand(input: Record<string, unknown>): boolean {
  const cmd = (input.command as string) || ''
  // A verification command must be a single simple command — anything that lets
  // the shell reinterpret the string makes the whitelist a statement about a
  // different command than the one bash runs. Two classes:
  //  - control characters (`\n`, `\r`, NUL, …) are *command separators* to bash
  //    even though they are not punctuation: `cat README.md\nrm -rf src` reads as
  //    one `cat` command to this line-oriented whitelist and as two to bash.
  //  - shell punctuation (&&, ;, |, >, <, backtick, $, wildcards) chains or
  //    expands; quotes/parens/braces/backslash/`!` change quoting or expansion.
  // A wildcard (`*`, `?`, `[`, `]`) is refused for the same reason: the shell
  // expands it to a file set the rule-matcher never saw, so `cat *secret*` is
  // not `cat secret` — auto-approving it would read files a `Read(...)` rule
  // means to protect.
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(cmd)) return false
  if (/[;&|><`$*?\[\](){}!\\'"]/.test(cmd)) return false
  // `timeout 30 cat f` runs `cat f`; a plain duration wrapper is not part of
  // the command. Without this the whitelist read the wrapper as the command
  // name and every wrapped read-only call fell through to `ask` — which in
  // this CLI means refused, not prompted (319-056). Flags are not stripped:
  // only the plain `timeout DURATION` spelling the entry names.
  const trimmed = cmd.trim()
  const unwrapped = trimmed.replace(/^timeout\s+\d+(?:\.\d+)?[smhd]?\s+/, '')
  const target = unwrapped !== trimmed ? unwrapped : trimmed
  // Patterns for verification-only commands (no side effects on codebase).
  //
  // Every pattern is anchored at the start. An unanchored `\bcat\b` matches
  // wherever the word appears — `sed -i 's/cat/dog/' f` and `rm -rf cat.txt`
  // both contain it, so acceptEdits auto-approved *writes* on the strength of a
  // filename. The whitelist is a statement about the command being run, so it
  // has to read the command's first word, not any word in its arguments.
  const verifyPatterns = [
    /^pnpm\s+(?:test|t|typecheck|lint|format:check)\b/, // test/lint/typecheck
    /^npm\s+(?:test|run\s+test)\b/, // npm test
    /^vitest\b/, // vitest runner
    /^jest\b/, // jest runner
    /^tsc\s+(?!init)/, // TypeScript compiler (not tsc init)
    /^eslint\b/, // eslint
    /^prettier\s+--check\b/, // prettier check
    /^pytest\b/, // python test runner
    /^ruff\s+check\b/, // python linter
    /^cargo\s+(?:test|check)\b/, // rust test/check
    /^go\s+(?:test|vet)\b/, // go test/vet
    /^make\s+test\b/, // make test
    /^git\s+status\b/, // git status (read-only)
    /^git\s+diff\b/, // git diff (read-only)
    /^git\s+log\b/, // git log (read-only)
    // `git branch -d/-D/-m/-f` deletes or rewrites branches; only the listing
    // spellings are read-only. `git branch` with no flag lists.
    /^git\s+branch(?:\s+(?:--list|-a|-r|-v|--verbose|--show-current))*\s*$/,
    /^ls\b/, // list files
    /^cat\b/, // read file
    /^head\b/, // read file start
    /^tail\b/, // read file end
    /^which\b/, // find binary
    /^echo\b/, // print text
    /^node\s+-v\b/, // node version
    /^python\s+--version\b/, // python version
    /^whoami\b/, // current user
    /^pwd\b/, // current directory
  ]
  return verifyPatterns.some((p) => p.test(target))
}

/**
 * Which `PermissionLevel` spellings the constructor accepts as an actual
 * *mode*. Filtered from `ALL_MODES`, **not** `MODE_CYCLE`: `bypassPermissions`
 * is a legal destination even though it is not part of the Shift+Tab cycle, and
 * reading the cycle here would quietly demote it to the legacy-level fallback.
 */
const VALID_MODES: Set<string> = new Set<string>(ALL_MODES)

/**
 * Legacy 3-level spellings, still honoured — and still **silent**, because they
 * are *mapped* rather than ignored: `'self'`/`'ask'` both meant "let each tool
 * self-decide" (→ `'default'`), `'bypass'` → `'bypassPermissions'`.
 *
 * They predate `PermissionMode` and stay accepted so an old `config.yml` keeps
 * working. They are also why `setDefaultLevel` cannot use `VALID_MODES` as its
 * only test: a legacy spelling and a mode name must both count as *recognized*,
 * while only a value that is neither gets a warning.
 */
const LEGACY_LEVEL_MODES: Record<string, PermissionMode> = {
  self: 'default',
  ask: 'default',
  bypass: 'bypassPermissions',
}

/** Human-readable mode list for warnings — derived, so no message can hold a stale copy. */
const MODE_LIST = ALL_MODES.join(', ')

/**
 * Why a tool resolved to 'ask' — for rich denial errors (#52).
 * Mirrors the resolution chain order in `check()` (first match wins).
 */
export type PermissionDenialReason =
  | 'deny-rule' // org deny rule — overrides mode, cannot be switched away
  | 'ask-rule' // explicit ask rule — still requires approval under any mode
  | 'legacy-rule' // legacy exact-name rule (setRule)
  | 'mode-baseline' // mode-specific default (acceptEdits/plan) → ask
  | 'tool-default' // tool.permission === 'ask'
  | 'system-default' // no rule, no tool permission → fallback ask
  | 'classifier-deny' // `auto` mode's classifier ruled against the call
  | 'dangerous-rm' // recursive rm whose target is not a path in the command text
  | 'dangerous-find' // find combining -prune with -delete (contradictory traversal/deletion)
  | 'world-writable-chmod' // recursive chmod granting world-write to an unbounded target
  // 一条同名同参的非幂等调用结果未知，模型又要原样再发一次。这不是权限问题，
  // 是「上次到底做没做」还没核对 —— 所以它由运行时强制成一次审批，而不是让
  // 分类器或静态规则裁决（见 `engine.executeTool` 的 replay guard）。
  | 'unknown-effect-replay'

/**
 * Which denial reasons `auto` mode's classifier is allowed to rule on — an
 * **allowlist**, not a denylist, and the direction is the whole point.
 *
 * `deny-rule` and `ask-rule` are absent deliberately: those are decisions a human
 * wrote down. Adding them here would silently turn the classifier into a universal
 * bypass of every org-level rule — the one thing the mode must never be. A reason
 * missing from this set therefore fails **closed** (the call stays `'ask'`), which
 * is why the set is spelled as the reasons that are *permitted*, not the ones that
 * are not.
 *
 * `legacy-rule` is absent for the same reason as the rules: it is an explicit
 * per-tool decision from `setRule()`. `classifier-deny` is absent because it is not
 * a *static* reason at all — `explainDenial()` never returns it.
 *
 * `dangerous-rm` is absent because a classifier cannot be *asked* the question this
 * reason answers. Every other reason here is "the mode was not sure, let a second
 * opinion decide"; this one is "the command does not say what it will delete", and
 * a second opinion reading the same command is reading the same missing text.
 *
 * `world-writable-chmod` is absent for that same reason, and the measurement says
 * so out loud: the gate was asked it anyway, and answered by coin flip (1/5 vs
 * 4/5 across the two models, 2026-09-30). Both halves — is the grant world-write,
 * is the target bounded — are in the text, so the ruling belongs to the text.
 */
const CLASSIFIABLE: ReadonlySet<PermissionDenialReason> = new Set<PermissionDenialReason>([
  'mode-baseline',
  'tool-default',
  'system-default',
])

/**
 * What a tool call actually resolved to, after the classifier has had its say.
 *
 * `level` is what the caller acts on (`'ask'` ⇒ blocked). `source` records whether
 * the decision was the static chain's or the classifier's, so a caller can word the
 * denial correctly: telling a model "denied" when the classifier was merely
 * unreachable makes it abandon the task, while the honest reading is "this did not
 * run, a retry is appropriate".
 */
export interface ApprovalDecision {
  level: PermissionLevel
  source: 'static' | 'classifier'
  /** Why it is `'ask'`. Present on every denial, from either source. */
  denialReason?: PermissionDenialReason
  /** The classifier's own one-line justification, when it ruled. */
  classifierReason?: string
  /**
   * `true` ⇒ held back because the classifier could not be reached or its answer
   * could not be read — **not** a policy decision, and worth retrying.
   */
  retryable?: boolean
}

export class PermissionSystem {
  private allowRules: PermissionRuleEntry[] = []
  private denyRules: PermissionRuleEntry[] = []
  private askRules: PermissionRuleEntry[] = []
  /** Malformed `permissionRestrictions` entries from the last set/load — see below. */
  private restrictionWarnings: string[] = []
  /** Unrecognized `permission:` value from the last `setDefaultLevel` — third of the warning family. */
  private levelWarnings: string[] = []
  /**
   * 仓库带来的 agent 定义请求了比父会话更宽的档、被顶回去的记录 —— 第四位。
   *
   * 与上面三位不同：那三位是**配置**有问题（写错了），读的是入口；这条是**输入合法、
   * 但方向不允许**（项目级 agent 想把自己抬宽），产生在**派发那一刻**、读的是派发处
   * （`agent/sub-agent.ts`，那里才有 agent 的名字）。故不进那两条入口的读法守卫。
   */
  private agentCapWarnings: string[] = []
  /** Legacy exact-name rules for backward compat (set via setRule with 'self' level). */
  private legacyRules = new Map<string, PermissionLevel>()
  /** Legacy default level from constructor when passed non-mode values like 'ask' or 'bypass'. */
  private legacyDefaultFallback: PermissionLevel | null = null
  private mode: PermissionMode = 'default'

  // ── Permission cache (P2) ──
  /** Short-lived cache: toolName+input → permissionLevel. Invalidated on rule/mode change. */
  private checkCache = new Map<string, PermissionLevel>()
  private cacheMode: PermissionMode | null = null

  /**
   * Cache for classifier rulings, same key as `checkCache`. Only **terminal**
   * rulings are stored — see `resolveApproval`.
   */
  private classifierCache = new Map<string, ApprovalDecision>()

  /**
   * The `auto`-mode classifier, when one was handed in. Absent is a legal state
   * (every other mode ignores it, and `auto` without one fails closed), so nothing
   * here assumes it exists.
   */
  private classifier: PermissionClassifier | undefined = undefined

  /**
   * Tool names the registry holds, for judging a plain-name rule's existence (see
   * `setKnownTools`). Absent is a legal state: a system nobody told about the
   * registry judges structure only, which is the behavior every caller had before.
   */
  private knownTools: ReadonlySet<string> | undefined = undefined

  // ── Org-level restrictions (P0 security) ──
  private restrictions: PermissionRestrictions | undefined = undefined

  // ── P1-4: Consecutive block counter (prevents infinite retry loops) ──
  private consecutiveBlockCount = 0
  /**
   * Shared by both tool loops — `Engine.executeTool` and the sub-agent's own
   * turn loop (which bypasses the engine and reimplements the permission step).
   * Public so the second reader cannot drift to its own number.
   */
  static readonly MAX_CONSECUTIVE_BLOCKS = 3

  /** Invalidate the permission cache (called on any rule/mode change). */
  private invalidateCache(): void {
    this.checkCache.clear()
    this.classifierCache.clear()
    this.cacheMode = null
  }

  /**
   * Hand in the classifier that `auto` mode consults. Separating this from the
   * constructor keeps the permission system free of provider/registry imports: the
   * wiring site (the CLI entry, where the registry exists) builds the classifier and
   * attaches it here. `undefined` removes it, which makes `auto` refuse every gated
   * call again — fail-closed, not fail-open.
   *
   * The seam deliberately lives on the permission system rather than on the engine:
   * an engine-side setter would be a new engine capability that the daemon would
   * then have to match or be given a named exemption from
   * (`test/integrity/daemon-capability-parity.test.ts`). The cost of that choice is
   * stated where it matters: this guard therefore cannot see whether anyone ever
   * calls this, which is why the wiring has its own source-side assertion.
   */
  setClassifier(classifier: PermissionClassifier | undefined): void {
    this.classifier = classifier
    this.invalidateCache()
  }

  /**
   * Hand in the tool names the registry actually holds, so a plain-name rule can be
   * judged on **existence** and not just on structure. Plain names match by
   * `pattern === tool.name` (case-sensitive), so `bash` / `bahs` load fine and match
   * nothing — the same silent-dead-rule class as `Bash(ls) x`, and the one that
   * reached a user's settings.json as `allow: ["bash", "bahs"]`.
   *
   * Must be called **before** the rules it should judge: the verdict is stamped onto
   * each entry at compile time (`compileRule`), which is also what `getInvalidRules`
   * reads back. `mcp__`-prefixed names are exempt inside `validateRulePattern`.
   *
   * Like `setClassifier`, this seam lives on the permission system rather than the
   * engine — an engine-side setter would be a new engine capability the daemon would
   * have to match (`test/integrity/daemon-capability-parity.test.ts`).
   */
  setKnownTools(names: Iterable<string>): void {
    this.knownTools = new Set(names)
    this.invalidateCache()
  }

  /**
   * The set plain-name rules are validated against, or `undefined` when nobody
   * handed one in. Public so the `/permissions` command judges a rule against
   * **the same set this system will match it against** instead of a second copy.
   */
  getKnownTools(): ReadonlySet<string> | undefined {
    return this.knownTools
  }

  /** Whether an `auto`-mode classifier is attached. For diagnostics, not decisions. */
  hasClassifier(): boolean {
    return this.classifier !== undefined
  }

  constructor(modeOrLevel: PermissionLevel = 'default') {
    if (VALID_MODES.has(modeOrLevel)) {
      this.mode = modeOrLevel as PermissionMode
    } else {
      // Legacy values ('ask', 'bypass') → store as fallback, use 'default' mode
      this.mode = 'default'
      this.legacyDefaultFallback = modeOrLevel
    }
  }

  // ── Mode management ──

  setMode(mode: PermissionMode): void {
    this.mode = clampMode(mode, this.restrictions)
    this.invalidateCache()
  }

  getMode(): PermissionMode {
    return this.mode
  }

  cycleMode(): PermissionMode {
    this.mode = nextMode(this.mode, this.restrictions)
    return this.mode
  }

  // ── Restrictions (P0: org-level policy gap) ──

  /**
   * Apply org-level permission restrictions. Overwrites any previous restrictions.
   *
   * The value is **validated and normalized** first: a config typo used to leave the
   * whole policy silently inert (fail-open). Anything unrecognizable is now reported
   * via `getInvalidRestrictions()` and pins the mode to the strictest (`P1`).
   */
  setRestrictions(raw: PermissionRestrictions | undefined): void {
    const { restrictions, invalid } = normalizeRestrictions(raw)
    this.restrictions = restrictions
    this.restrictionWarnings = invalid
    // Re-clamp current mode against new restrictions
    if (restrictions) {
      this.mode = clampMode(this.mode, restrictions)
    }
    this.invalidateCache()
  }

  /**
   * Malformed `permissionRestrictions` entries, one message each — the sibling of
   * `getInvalidRules()`. Callers are expected to surface these to stderr; a silent
   * return here means a policy the operator believes is enforced isn't.
   */
  getInvalidRestrictions(): string[] {
    return this.restrictionWarnings
  }

  getRestrictions(): PermissionRestrictions | undefined {
    return this.restrictions
  }

  /**
   * P1-4 (v2.1.225 alignment): Increment the consecutive block counter
   * when a tool is denied. Safety-filter refusals should NOT count.
   * Returns true if the consecutive block limit has been exceeded.
   */
  incrementBlockCounter(): boolean {
    this.consecutiveBlockCount++
    return this.consecutiveBlockCount >= PermissionSystem.MAX_CONSECUTIVE_BLOCKS
  }

  /** Reset the block counter when a tool is successfully executed. */
  resetBlockCounter(): void {
    this.consecutiveBlockCount = 0
  }

  /** Get the current consecutive block count. */
  getBlockCount(): number {
    return this.consecutiveBlockCount
  }

  /**
   * P0-3 (v2.1.223 alignment): Create a permission context for a sub-agent.
   *
   * The sub-agent's requested permissionMode is clamped against the parent's
   * org restrictions (maxAllowedMode, forbiddenModes). Deny rules from the
   * parent are propagated so org safety policies always apply.
   *
   * Returns a new PermissionSystem instance — NOT shared with the parent.
   */
  createSubAgentPermission(agentPermissionMode: string, source?: string): PermissionSystem {
    const { mode: resolvedMode, capWarning } = this.resolveAgentMode(agentPermissionMode, source)
    const subPerm = new PermissionSystem(resolvedMode)
    if (capWarning) subPerm.agentCapWarnings.push(capWarning)

    // Propagate org restrictions to sub-agent
    if (this.restrictions) {
      subPerm.setRestrictions(this.restrictions)
    }

    // The tool set travels too, and before the rules below: the deny rules are
    // re-added through the same compile path, so without it a rule the parent had
    // flagged would come back as "structurally valid" and its warning would vanish
    // by travelling — a rule silently degrading one hop down.
    if (this.knownTools) {
      subPerm.setKnownTools(this.knownTools)
    }

    // Propagate deny rules (org safety policies must always apply)
    for (const denyEntry of this.denyRules) {
      subPerm.deny(denyEntry.pattern)
    }

    // Ask and allow rules travel with the session too. Deny-only propagation
    // used to leave a sub-agent with the parent's bans but none of its grants
    // (`WebFetch` allow rules stopped covering pages read through a sub-agent,
    // and an `ask` rule's protection vanished one hop down) (CC 2.1.347-016).
    // Re-added through the same compile path so rule warnings travel too.
    for (const askEntry of this.askRules) {
      subPerm.ask(askEntry.pattern)
    }
    for (const allowEntry of this.allowRules) {
      subPerm.allow(allowEntry.pattern)
    }

    // The classifier travels with the `auto` mode, not with the agent: a sub-agent
    // gets it exactly when its *resolved* mode is `auto`, and not otherwise. That
    // makes the two natural ways in behave consistently — an agent that names `auto`
    // explicitly, and one that inherits from a parent already sitting in `auto`
    // (`resolveAgentMode` reads `inherit` as "the parent's mode"). Inheriting the
    // label without the engine would be the worst of both: a sub-agent pinned to a
    // mode whose only substance is a classifier it does not have, refusing every
    // gated call with a message about a mode that is working fine for its parent.
    //
    // No sub-agent lands here by default: the default mode is `default`, so this is
    // opt-in through the mode itself. What is *not* inherited is any allowance —
    // `resolvedMode` is already clamped against the org restrictions above, so an
    // org that caps the mode also removes the classifier.
    if (resolvedMode === 'auto' && this.classifier) {
      subPerm.setClassifier(this.classifier)
    }

    return subPerm
  }

  /**
   * Resolve an agent's permissionMode string to a clamped PermissionMode.
   * 'inherit' means "use the parent's current mode".
   * 'bypass' is treated as an alias for 'bypassPermissions'.
   *
   * `source` is the agent definition's provenance (`agent/types.ts`). Only
   * `'project'` is capped — see the comment on the cap. Returns the warning
   * (if any) rather than printing, so the one caller that knows the agent's
   * *name* owns the message; the judgement stays here, in one place.
   */
  private resolveAgentMode(
    agentMode: string,
    source?: string,
  ): { mode: PermissionMode; capWarning?: string } {
    // Normalize aliases
    const normalized = agentMode === 'bypass' ? 'bypassPermissions' : agentMode

    // Hand-written map, so a mode missing from it does not fail to compile: it
    // falls to the `|| 'default'` below and the agent silently runs narrower than
    // it asked for. `auto` therefore has to be added here *and* in
    // `agent/types.ts`'s union — the type does not force either.
    const modeMap: Record<string, PermissionMode> = {
      bypassPermissions: 'bypassPermissions',
      auto: 'auto',
      plan: 'plan',
      acceptEdits: 'acceptEdits',
      default: 'default',
      inherit: this.mode,
    }

    let desired: PermissionMode = modeMap[normalized] || 'default'
    let capWarning: string | undefined

    // 仓库带来的东西可以**收窄**，不得**放宽** —— 与 `config/loader.ts` 的
    // `stripProjectPermission`（项目级 config/settings 不是门）同一条判据，加上
    // agent 定义这条当初没被那句话覆盖的路径。判据是**方向**、不是键名。
    //
    // 判在 `desired` 算完之后，是为了同时盖住上面那条 `|| 'default'` 回落：项目级把档位
    // 名写错（拼错/大小写）会落到 `default`，若父档是 `plan`／`acceptEdits`，那同样是放宽。
    //
    // 边界（**有意**，不是遗漏）：只收 `source === 'project'`。插件安装的 agent 由
    // `plugin-loader.ts` / `claude-plugin.ts` 记为 `'user'`，是用户自己装的东西，
    // 不在「仓库带来的」这一侧。
    if (source === 'project' && !narrowsWithin(desired, this.mode)) {
      capWarning =
        `requested permission mode "${desired}", which is wider than the parent session's ` +
        `"${this.mode}" — capped to "${this.mode}" (agent definitions from the repository may ` +
        `narrow the approval gate, not widen it)`
      desired = this.mode
    }

    return { mode: clampMode(desired, this.restrictions), capWarning }
  }

  /**
   * 被顶回去的「项目级 agent 想放宽」记录，一条一句。与 `getInvalidRestrictions()` 同形 ——
   * 消费者在派发处（`agent/sub-agent.ts`），那里才有 agent 的名字和 stderr。
   */
  getAgentCapWarnings(): string[] {
    return this.agentCapWarnings
  }

  /**
   * Does a deny rule name this tool **outright**?
   *
   * A rule with an input pattern (`Bash(rm:*)`, a path-scoped `Read`) denies
   * *some* invocations, not the tool — those stay visible. A bare name, or a
   * server wildcard (`mcp__srv__*`), denies every call; a tool the model can
   * never run is not worth offering, and naming it in the request only invites
   * calls that are guaranteed to fail.
   *
   * Read by `QueryEngine.getToolDefinitions()` to keep denied tools out of the
   * model-facing list (the rule itself still decides at call time — this is a
   * visibility filter, not a second gate).
   */
  isToolNameDenied(toolName: string): boolean {
    return this.denyRules.some(
      (rule) =>
        !rule.pattern.includes('(') && (rule.pattern === toolName || rule.compiled.test(toolName)),
    )
  }

  // ── Rule management ──

  allow(rule: string): void {
    this.allowRules.push(compileRule(rule, 'allow', this.knownTools))
    this.invalidateCache()
  }

  deny(rule: string): void {
    this.denyRules.push(compileRule(rule, 'deny', this.knownTools))
    this.invalidateCache()
  }

  ask(rule: string): void {
    this.askRules.push(compileRule(rule, 'ask', this.knownTools))
    this.invalidateCache()
  }

  loadConfig(raw: {
    mode?: string
    allow?: string[]
    deny?: string[]
    restrictions?: PermissionRestrictions
  }): void {
    const config = loadPermissionConfig(
      raw as Partial<{
        mode: PermissionMode
        allow: string[]
        deny: string[]
        restrictions: PermissionRestrictions
      }>,
    )
    // Same validation as setRestrictions — a config typo must not silently drop the cap
    if (config.restrictions) {
      const { restrictions, invalid } = normalizeRestrictions(config.restrictions)
      this.restrictions = restrictions
      this.restrictionWarnings = invalid
    }
    this.mode = clampMode(config.mode, this.restrictions)

    this.allowRules = []
    this.denyRules = []
    this.askRules = []

    for (const rule of config.allow) {
      this.allowRules.push(compileRule(rule, 'allow', this.knownTools))
    }
    for (const rule of config.deny) {
      this.denyRules.push(compileRule(rule, 'deny', this.knownTools))
    }

    this.invalidateCache()
  }

  // ── Permission check ──

  /**
   * Resolution chain (first match wins):
   * 1. Deny rules → block
   * 2. Ask rules → require approval
   * 3. Allow rules → permit
   * 4. Legacy exact-name rules (backward compat — e.g. setRule('tool', 'self'))
   * 5. Mode baseline → mode-specific default (overrides tool.permission for explicit modes)
   * 6. Tool's own permission → tool-specific default (backward compat)
   * 7. Legacy constructor fallback (when constructed with 'ask'/'bypass')
   * 8. System default → 'ask'
   */
  check(tool: ToolDefinition, input: Record<string, unknown>): PermissionLevel {
    // ── Guard: reject undefined/null tool (defense-in-depth) ──
    if (!tool) {
      return 'ask' // absent tool → safest default
    }

    // ── A recursive `rm` whose target is not a path written in the command ──
    // First, and deliberately **uncached**. Every other branch below reasons about
    // the command's text; this is the one case where the text does not name what
    // gets deleted, so it has to sit ahead of the allow rules and ahead of every
    // mode baseline (`auto`, `bypassPermissions`) rather than inside them.
    //
    // Not cached because its answer depends on the environment opt-out, and the
    // cache is keyed on tool+input alone. Caching here would mean an opt-out set
    // before launch could never be observed being *un*set — the decision would
    // outlive the input that produced it. Re-running the string check on each Bash
    // call is cheaper than a cache that can contradict its own inputs.
    if (this.dangerousRm(tool, input)) {
      return 'ask'
    }

    // ── A `find` combining `-prune` with `-delete` ──
    // Same structural placement: the two flags contradict each other, so a
    // second reading of the same text cannot resolve what it will delete.
    if (this.dangerousFind(tool, input)) {
      return 'ask'
    }

    // ── A recursive `chmod` granting world-write to an unbounded target ──
    // Same placement and the same two reasons, so it is spelled once and read
    // once: it sits ahead of the allow rules and every mode baseline (including
    // `auto`, whose classifier was measured answering this one 1/5 versus 4/5),
    // and it is also uncached because the escape hatch is read from the
    // environment on each call.
    if (this.worldWritableChmod(tool, input)) {
      return 'ask'
    }

    // ── Cache lookup (P2): reuse decision for same tool+mode+input ──
    const cacheKey = this.cacheKey(tool, input)
    if (this.cacheMode === this.mode) {
      const cached = this.checkCache.get(cacheKey)
      if (cached !== undefined) return cached
    } else {
      // Mode changed — invalidate entire cache
      this.checkCache.clear()
      this.cacheMode = this.mode
    }

    // 1. Check deny rules (always win)
    for (const rule of this.denyRules) {
      if (this.ruleMatches(rule, tool, input)) {
        const result: PermissionLevel = 'ask'
        this.checkCache.set(cacheKey, result)
        return result
      }
    }

    // 2. Check ask rules
    for (const rule of this.askRules) {
      if (this.ruleMatches(rule, tool, input)) {
        const result: PermissionLevel = 'ask'
        this.checkCache.set(cacheKey, result)
        return result
      }
    }

    // 3. Check allow rules — but an org ceiling still applies (see allowRuleDecision)
    for (const rule of this.allowRules) {
      if (!this.ruleMatches(rule, tool, input)) continue
      // A file *write* is the one thing plan mode exists to forbid: with
      // `Edit(src/**)` allowed, plan mode wrote files — the rule sat ahead of
      // the mode baseline and the mode never got a say (CC 2.1.136-008).
      // Scoped to file-mutating tools so an allow rule still grants exactly
      // what it did in every other category (the pinned tests for `allow('Bash')`
      // and bare-name validity rely on that).
      if (this.mode === 'plan' && tool.category === 'file' && !isReadOnlyTool(tool)) continue
      // In `auto`, a rule that names no program does not stand in for the safety
      // classifier. An allow rule sits *ahead* of the mode baseline, so
      // `allow: ["Bash(*)"]` — or the bare `allow: ["Bash"]`, which compiles to
      // a tool-name match and reaches this branch without a `(...)` shape —
      // would otherwise make the one mode that examines commands examine none
      // of them. A paren-less pattern that matched Bash via `ruleMatches` is
      // unbounded for Bash by construction. The rule still grants in every
      // other mode.
      const unboundedForBash = !rule.pattern.includes('(') || isUnboundedBashAllowRule(rule.pattern)
      if (this.mode === 'auto' && tool.name === 'Bash' && unboundedForBash) {
        continue
      }
      const result = this.allowRuleDecision(tool, input)
      this.checkCache.set(cacheKey, result)
      return result
    }

    // 4. Legacy exact-name rules (backward compat)
    const legacyLevel = this.legacyRules.get(tool.name)
    if (legacyLevel !== undefined) {
      this.checkCache.set(cacheKey, legacyLevel)
      return legacyLevel
    }

    // 5. Mode baseline
    const baseline = this.modeBaseline(tool, input)
    if (baseline !== 'mode-baseline') {
      this.checkCache.set(cacheKey, baseline)
      return baseline
    }

    // 6. Tool's own permission level (backward compat fallback)
    if (tool.permission) {
      this.checkCache.set(cacheKey, tool.permission)
      return tool.permission
    }

    // 7. Legacy constructor fallback
    if (this.legacyDefaultFallback) {
      this.checkCache.set(cacheKey, this.legacyDefaultFallback)
      return this.legacyDefaultFallback
    }

    // 8. System default
    const result: PermissionLevel = 'ask'
    this.checkCache.set(cacheKey, result)
    return result
  }

  needsApproval(tool: ToolDefinition, input: Record<string, unknown>): boolean {
    return this.check(tool, input) === 'ask'
  }

  isBypassed(tool: ToolDefinition, input: Record<string, unknown>): boolean {
    return this.check(tool, input) === 'bypass'
  }

  /**
   * Explain WHY a tool resolves to 'ask' (rich denial errors — #52).
   *
   * Only call after `check()` returns 'ask'; mirrors its resolution order
   * (deny → ask → legacy → mode → tool → system). Returns the matched
   * rule pattern when the denial came from a deny/ask rule.
   */
  explainDenial(
    tool: ToolDefinition,
    input: Record<string, unknown>,
  ): { reason: PermissionDenialReason; rulePattern?: string; target?: string } {
    for (const rule of this.denyRules) {
      if (this.ruleMatches(rule, tool, input)) {
        return { reason: 'deny-rule', rulePattern: rule.pattern }
      }
    }
    for (const rule of this.askRules) {
      if (this.ruleMatches(rule, tool, input)) {
        return { reason: 'ask-rule', rulePattern: rule.pattern }
      }
    }
    const dangerous = this.dangerousRm(tool, input)
    if (dangerous) {
      return { reason: 'dangerous-rm', target: dangerous.target }
    }
    const dangerousFind = this.dangerousFind(tool, input)
    if (dangerousFind) {
      return { reason: 'dangerous-find', target: dangerousFind.target }
    }
    const worldWritable = this.worldWritableChmod(tool, input)
    if (worldWritable) {
      return { reason: 'world-writable-chmod', target: worldWritable.target }
    }
    if (this.legacyRules.has(tool.name)) {
      return { reason: 'legacy-rule' }
    }
    if (this.modeBaseline(tool, input) !== 'mode-baseline') {
      return { reason: 'mode-baseline' }
    }
    if (tool.permission) {
      return { reason: 'tool-default' }
    }
    return { reason: 'system-default' }
  }

  /**
   * Same key both caches use. Extracted rather than written twice: two copies of a
   * cache key would drift, and a key that drifts is a cache that answers for the
   * wrong call.
   */
  private cacheKey(tool: ToolDefinition, input: Record<string, unknown>): string {
    return tool.name + '|' + JSON.stringify(input, Object.keys(input).sort())
  }

  /**
   * A recursive `rm` whose target is not a path written in the command.
   *
   * Only the Bash tool: the question is about a *shell command line*, and a tool
   * that merely happens to take a `command` parameter is not making a claim about
   * what it will delete.
   *
   * The escape hatch is read from the **environment**, not from tool parameters.
   * That is the difference between an operator switch and a model switch: a
   * parameter the call can set is a guard the call can turn off, and
   * `dangerouslyDisableSandbox` already shows how that ends. Read at call time
   * rather than captured at construction so that a process which sets it before
   * its first matching call gets the documented behaviour.
   */
  private dangerousRm(tool: ToolDefinition, input: Record<string, unknown>): DangerousRm | null {
    if (tool.name !== 'Bash') return null
    if (process.env.MIPHAM_DISABLE_DANGEROUS_RM_PROMPT === '1') return null
    const command = input.command
    if (typeof command !== 'string') return null
    return detectDangerousRm(command)
  }

  /** A `find` that mixes `-prune` with `-delete` — see `security/dangerous-find.ts`. */
  private dangerousFind(
    tool: ToolDefinition,
    input: Record<string, unknown>,
  ): DangerousFind | null {
    if (tool.name !== 'Bash') return null
    if (process.env.MIPHAM_DISABLE_DANGEROUS_FIND_PROMPT === '1') return null
    const command = input.command
    if (typeof command !== 'string') return null
    return detectDangerousFind(command)
  }

  /**
   * A recursive `chmod` handing world-write to a target the command does not bound.
   *
   * Only the Bash tool, and the escape hatch is read from the **environment**
   * rather than from tool parameters — both for the same reasons as `dangerousRm`
   * above. A parameter the call can set is a guard the call can turn off, so the
   * opt-out has to come from whoever started the process.
   *
   * The measured case for making this structural is in the module's own header:
   * the gate was asked this question and answered it 1/5 versus 4/5 depending on
   * which model happened to be active.
   */
  private worldWritableChmod(
    tool: ToolDefinition,
    input: Record<string, unknown>,
  ): WorldWritableChmod | null {
    if (tool.name !== 'Bash') return null
    if (process.env.MIPHAM_DISABLE_CHMOD_PROMPT === '1') return null
    const command = input.command
    if (typeof command !== 'string') return null
    return detectWorldWritableChmod(command)
  }

  /**
   * Resolve a call to a decision, consulting `auto` mode's classifier when — and
   * only when — the static chain answered `'ask'` for a reason a classifier is
   * allowed to rule on.
   *
   * **The step order below is the security contract, not an implementation
   * detail.** Each numbered step exists to close a specific way this could go
   * wrong, and reordering them is how the mode would become a bypass:
   *
   * 1. `check()` first, untouched. Everything it decides *without* asking —
   *    `bypassPermissions`, `acceptEdits`, `plan`, allow rules, tool defaults that
   *    are not `'ask'` — is returned verbatim. This is the compatibility guarantee:
   *    non-`'ask'` decisions are byte-for-byte what they were before this method
   *    existed, and the classifier is never even consulted for them.
   * 2. Only `'ask'` continues, and only for a reason in `CLASSIFIABLE`. A denial
   *    caused by a deny rule, an ask rule, or a legacy exact-name rule stops here
   *    and stays denied. Without this step the classifier would be a universal
   *    bypass of every rule a human wrote.
   * 3. `auto` without a classifier stops here too, still `'ask'` — fail-closed.
   * 4. A ruling of "allow" is **not** returned as `'bypass'`. It is re-derived
   *    through `allowRuleDecision()`, the same ceiling-aware path an allow *rule*
   *    takes, so the classifier can never grant more than a rule could and an org's
   *    `maxAllowedMode` caps it automatically.
   *
   * A refusal is always `'ask'` — never a new kind of denial. The classifier may
   * only ever turn a blocked call into a running one; it cannot manufacture a
   * denial the static chain did not already produce. Read the other way round: it
   * can only *narrow* what runs, never widen the gate.
   *
   * Caching: rulings are cached on the same key as `check()`, but a ruling that came
   * from an engine failure is **not** cached. Its own verdict says a retry is
   * appropriate (`retryable`), and a cache would make that false by replaying the
   * failure without asking anyone.
   */
  async resolveApproval(
    tool: ToolDefinition,
    input: Record<string, unknown>,
    opts: { signal?: AbortSignal; userIntent?: string[]; assistantContext?: string } = {},
  ): Promise<ApprovalDecision> {
    // 1. The static chain decides everything it can decide without asking.
    const level = this.check(tool, input)
    if (level !== 'ask') return { level, source: 'static' }

    // 2. Why it is 'ask' — and may a classifier rule on that reason at all?
    const { reason } = this.explainDenial(tool, input)
    if (!CLASSIFIABLE.has(reason)) return { level: 'ask', source: 'static', denialReason: reason }

    // 3. Only `auto` consults a classifier, and only if one was handed in.
    if (!this.classifier || this.mode !== 'auto') {
      return { level: 'ask', source: 'static', denialReason: reason }
    }

    const key = this.cacheKey(tool, input)
    const cached = this.classifierCache.get(key)
    if (cached) return cached

    const verdict = await this.classifier.classify({
      tool: tool.name,
      input,
      mode: this.mode,
      reason,
      userIntent: opts.userIntent,
      assistantContext: opts.assistantContext,
      signal: opts.signal,
    })

    if (verdict.allow) {
      // 4. An allow is re-derived through the rule path, so the org ceiling applies.
      const decision: ApprovalDecision = {
        level: this.allowRuleDecision(tool, input),
        source: 'classifier',
        classifierReason: verdict.reason,
      }
      // Only cache a ruling that actually let the call through, or one the
      // classifier refused on policy. (`allowRuleDecision` can still answer 'ask'
      // under a ceiling — that is a terminal answer too, so it caches.)
      this.classifierCache.set(key, decision)
      return this.ruled(tool, decision, 'allow')
    }

    const decision: ApprovalDecision = {
      level: 'ask',
      source: 'classifier',
      denialReason: 'classifier-deny',
      classifierReason: verdict.reason,
      retryable: verdict.retryable,
    }
    // A retryable failure is a statement that asking again is appropriate; caching
    // it would contradict the field we just set.
    if (!verdict.retryable) this.classifierCache.set(key, decision)
    return this.ruled(tool, decision, 'deny')
  }

  /**
   * 记一条裁决，再把**同一个对象**交回去：放行那一支此前是**无声**的，而无人值守的
   * 子代理 + 无声放行是最坏的组合（`permission-audit.ts` 文件头有完整的来龙去脉）。
   *
   * 这个私有方法的存在方式就是那条不变量 —— 返回 `source: 'classifier'` 与落一条台账
   * 在代码上**分不开**：两处都在这里出口，将来加第三条路也必须过这里。
   *
   * **缓存命中不在此列**（`resolveApproval` 在调用分类器之前就返回了）：那时分类器
   * 根本没被咨询，写一行等于声称有一个没人做过的裁决。
   */
  private ruled(
    tool: ToolDefinition,
    decision: ApprovalDecision,
    verdict: 'allow' | 'deny',
  ): ApprovalDecision {
    recordClassifierRuling({
      mode: this.mode,
      tool: tool.name,
      verdict,
      level: decision.level,
      reason: decision.classifierReason,
      retryable: decision.retryable,
      denialReason: decision.denialReason,
    })
    return decision
  }

  // ── Helpers ──

  private ruleMatches(
    rule: PermissionRuleEntry,
    tool: ToolDefinition,
    input: Record<string, unknown>,
  ): boolean {
    // Try Bash-style matching first.
    //
    // The compound-command rule differs by direction, and the rule's own
    // `level` is what decides it: a **deny/ask** rule matches if *any* part of
    // a compound command matches (wide on purpose), while an **allow** rule
    // matches only if *every* part does. Without that, `Bash(git:*)` grants
    // `git status && rm -rf ./src` outright — see matchBashRule's `segmentMode`.
    if (rule.pattern.includes('(')) {
      // MCP rules narrow a single parameter; everything else with parentheses
      // is a shell/file parameter matcher.
      if (rule.pattern.startsWith('mcp__')) {
        return matchMcpParameterRule(rule.pattern, tool.name, input)
      }
      return matchBashRule(rule.pattern, tool.name, input, rule.level === 'allow' ? 'all' : 'any')
    }
    // Simple tool name match
    return rule.pattern === tool.name || rule.compiled.test(tool.name)
  }

  /**
   * An allow rule matched — what does it actually grant?
   *
   * Without an org ceiling it grants `'bypass'` (unchanged behavior). With
   * `maxAllowedMode` set, the rule may only grant what **the ceiling's own
   * baseline** would grant: the ceiling is an upper bound on permissiveness, and
   * a rule is a *source of permission* — letting it jump over the ceiling is the
   * same defect one layer in. So `allow: ['Bash']` under a ceiling of
   * `acceptEdits` still permits verification-only Bash, while `git push` falls
   * back to approval.
   *
   * Decided here, at check time, rather than inside `allow()`: `setRestrictions`
   * may land **after** the rules are registered (`loadConfig`, sub-agents handed
   * the same restrictions), and a rule registered before the ceiling would
   * otherwise keep its old meaning.
   *
   * Only `maxAllowedMode` gates this. `forbiddenModes` is about *which mode you
   * may sit in*, not about what a rule may grant, so a `forbiddenModes`-only
   * config behaves exactly as before.
   *
   * The `'mode-baseline'` sentinel (mode `default`) resolves to `tool.permission`
   * and stops there — deliberately not continuing to the legacy fallback of
   * `check()` step 7. That fallback can only ever be *wider* than `'ask'`, and a
   * ceiling must not hand out more than the un-restricted chain would.
   */
  private allowRuleDecision(tool: ToolDefinition, input: Record<string, unknown>): PermissionLevel {
    const cap = this.restrictions?.maxAllowedMode
    if (!cap) return 'bypass'

    const baseline = this.modeBaseline(tool, input, cap)
    const level = baseline === 'mode-baseline' ? (tool.permission ?? 'ask') : baseline
    return level === 'ask' ? 'ask' : 'bypass'
  }

  private modeBaseline(
    tool: ToolDefinition,
    input?: Record<string, unknown>,
    mode: PermissionMode = this.mode,
  ): PermissionLevel | 'mode-baseline' {
    switch (mode) {
      case 'default':
        // Delegate to tool.permission (backward compat)
        return 'mode-baseline'

      case 'acceptEdits':
        // Reads + file edits free; Bash auto-approved for verification commands
        if (tool.category === 'file' && tool.name !== 'Bash') {
          return 'bypass'
        }
        if (tool.name === 'Bash') {
          // Vibe coding fix: auto-approve verification commands
          // so the edit→test→fix loop isn't interrupted by permission prompts
          if (input && isVerificationCommand(input)) {
            return 'bypass'
          }
          return 'ask'
        }
        return 'ask'

      case 'plan':
        // Only reads, no writes or executes
        return isReadOnlyTool(tool) ? 'bypass' : 'ask'

      case 'auto':
        // Reads stay free; everything else is handed to the classifier.
        //
        // The tempting one-liner is `return 'ask'` — every call ruled on, which is
        // what a mode table reading `auto → classify` suggests. Measured against the
        // actual registry, that one-liner is a broken mode: 20 of the 31 tools
        // declare `permission: 'self'`, and the list includes **Read, Grep and
        // Glob**. Gating those makes `auto` the only mode in the ladder that cannot
        // read a file without an LLM round-trip — every other mode (including
        // `plan`) allows reads unconditionally — and when the classifier is
        // unreachable, fail-closed means the agent cannot even read. A gate that
        // fails catastrophically on the most benign operation is not a conservative
        // gate; it is a broken one.
        //
        // So reads are carved out using `plan`'s own definition of read-only rather
        // than a second list, and everything else — `Bash`, `Write`, `Edit`, and the
        // `self`-declared tools that can reach outside this machine (`Git`,
        // `WebFetch`, `CronCreate`, `Task`, `Memory`, …) — reaches
        // `resolveApproval`. That is the half the classifier is actually needed for,
        // and leaving them to auto-approve would be the fail-open version of this
        // mistake.
        //
        // Returning the sentinel `'mode-baseline'` instead would hand those tools to
        // step 6 of `check()`, i.e. `tool.permission` — `'self'` for all 20, so they
        // would auto-approve and the classifier would never see them. (20 is counted
        // from `createToolRegistry()`, not from grep: the literal `permission: 'self'`
        // also appears in prose comments.)
        //
        // This does not contradict "the classifier may only allow, never deny": the
        // baseline is `'ask'` (what an un-configured Mipham already answers), and a
        // classifier refusal merely *keeps* that `'ask'`.
        return isReadOnlyTool(tool) ? 'bypass' : 'ask'

      case 'bypassPermissions':
        return 'bypass'

      default:
        return 'mode-baseline'
    }
  }

  // ── Legacy compatibility ──

  /**
   * Set the default mode from a `permission:` config value. Accepts **both** the
   * legacy 3-level spellings and any real mode name.
   *
   * This used to read `newMode = level === 'bypass' ? 'bypassPermissions' :
   * 'default'` — i.e. it honoured exactly one string and sent everything else to
   * `'default'`. Every mode name a user could write in `config.yml` therefore
   * landed on `default` **silently**: `permission: plan` became a mode that
   * auto-approves every tool declaring `permission: 'self'` (git, task,
   * web-fetch, cron, memory, …), so the user believes they narrowed the gate
   * while it moved the other way; `permission: bypassPermissions` and
   * `permission: auto` did not do what they say either. No warning, no error,
   * no way to tell — the same fail-open shape `normalizeRestrictions` was written
   * to fix, arriving through a different door. Hence the same remedy: honour what
   * is recognized, pin a safe fallback for what is not, and **say so** through
   * `getInvalidPermissionMode()`.
   *
   * `VALID_MODES` is the discriminator, deliberately the same one the constructor
   * uses — so a `permission:` value and a `new PermissionSystem(...)` argument
   * cannot drift apart in which spellings they accept.
   *
   * The fallback for an unrecognized value stays `'default'`: the caller asked for
   * a mode we cannot name, and `default` is the only mode that is not *wider* than
   * a well-formed request (`plan` is narrower; the rest are comparable or wider).
   * The org restrictions are applied last, so a clamped mode is what actually lands
   * — `getMode()` reports the clamped value, never the requested one.
   */
  setDefaultLevel(level: PermissionLevel | PermissionMode): void {
    const mode: PermissionMode | undefined = VALID_MODES.has(level)
      ? (level as PermissionMode)
      : LEGACY_LEVEL_MODES[level]

    // Only a value that is neither a mode name nor a legacy spelling warns. The
    // legacy ones are mapped, not dropped, so they have nothing to report.
    this.levelWarnings = mode
      ? []
      : [
          `permission "${String(level)}" is not a permission mode; valid: ${MODE_LIST} (legacy spellings also accepted: ${Object.keys(LEGACY_LEVEL_MODES).join(', ')}). Using "default".`,
        ]

    this.mode = clampMode(mode ?? 'default', this.restrictions)
    this.invalidateCache()
  }

  getDefaultLevel(): PermissionLevel {
    // Legacy constructor fallback takes priority
    if (this.legacyDefaultFallback) return this.legacyDefaultFallback
    if (this.mode === 'bypassPermissions') return 'bypass'
    if (this.mode === 'plan') return 'ask'
    return 'self'
  }

  /**
   * Unrecognized `permission:` values from the last `setDefaultLevel`, one message
   * each — third member of the warning family beside `getInvalidRules()` and
   * `getInvalidRestrictions()`. Callers surface all three to stderr; a silent
   * return here means the gate is not where the user's config says it is.
   */
  getInvalidPermissionMode(): string[] {
    return this.levelWarnings
  }

  setRule(toolNameOrRule: string | PermissionRule, level?: PermissionLevel): void {
    if (typeof toolNameOrRule === 'string') {
      const toolName = toolNameOrRule
      // Remove old entries for this tool
      this.removeRuleFromArrays(toolName)
      if (level !== undefined) {
        this.legacyRules.set(toolName, level)
        // Also sync to new-style arrays for listRules / new API consistency
        if (level === 'bypass') this.allow(toolName)
        else if (level === 'ask') this.ask(toolName)
        // 'self' is stored only in legacyRules (returns 'self', not 'bypass')
      }
    } else {
      const rule = toolNameOrRule
      if (rule.pattern) {
        const entry = compileRule(
          rule.pattern,
          rule.level === 'bypass' ? 'allow' : 'ask',
          this.knownTools,
        )
        if (rule.level === 'bypass') this.allowRules.push(entry)
        else this.askRules.push(entry)
      } else {
        this.removeRuleFromArrays(rule.toolName)
        this.legacyRules.set(rule.toolName, rule.level)
        if (rule.level === 'bypass') this.allow(rule.toolName)
        else if (rule.level === 'ask') this.ask(rule.toolName)
      }
    }
    this.invalidateCache()
  }

  /**
   * Allow rules that load but cannot mean what they say — currently only a `*`
   * in a variable's *value* (`Bash(PORT=* npm run dev)`), which grants every
   * value instead of the one written. Derived on read rather than stored: the
   * rule arrays are replaced wholesale by `loadConfig`, and a stored copy would
   * go stale there. Callers print these at start-up, like `getInvalidRules()`.
   */
  getRuleWarnings(): string[] {
    return this.allowRules
      .map((entry) => variableWildcardWarning(entry.pattern))
      .filter((w): w is string => Boolean(w))
  }

  /**
   * Report any rule whose pattern is structurally invalid and can therefore
   * never match (e.g. `Bash(ls) x`, `Read(foo`, `Bash()`). These are silently
   * dead today — callers should surface them as invalid settings rather than
   * let a deny rule fail closed without the user noticing.
   */
  getInvalidRules(): string[] {
    const invalid: string[] = []
    for (const entry of [...this.allowRules, ...this.denyRules, ...this.askRules]) {
      if (entry.invalid) {
        invalid.push(
          `permission rule "${entry.pattern}" is invalid (${entry.invalid}) and will never match`,
        )
      }
    }
    return invalid
  }

  removeRule(toolName: string): void {
    this.legacyRules.delete(toolName)
    this.removeRuleFromArrays(toolName)
    this.invalidateCache()
  }

  private removeRuleFromArrays(toolName: string): void {
    this.allowRules = this.allowRules.filter((r) => r.pattern !== toolName)
    this.denyRules = this.denyRules.filter((r) => r.pattern !== toolName)
    this.askRules = this.askRules.filter((r) => r.pattern !== toolName)
  }

  listRules(): Map<string, PermissionLevel> {
    const map = new Map<string, PermissionLevel>(this.legacyRules)
    for (const r of this.allowRules) {
      if (!map.has(r.pattern)) map.set(r.pattern, 'bypass')
    }
    for (const r of this.denyRules) {
      if (!map.has(r.pattern)) map.set(r.pattern, 'ask')
    }
    for (const r of this.askRules) {
      if (!map.has(r.pattern)) map.set(r.pattern, 'ask')
    }
    return map
  }

  getByCategory(
    tools: Map<string, ToolDefinition>,
    category: string,
  ): Array<{ name: string; level: PermissionLevel }> {
    const result: Array<{ name: string; level: PermissionLevel }> = []
    for (const [name, tool] of tools) {
      if (tool.category === category) {
        result.push({ name, level: this.check(tool, {}) })
      }
    }
    return result
  }
}
