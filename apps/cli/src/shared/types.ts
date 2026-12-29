// ── 类型唯一真源（vendored from packages/shared/src/types.ts）──
// 为让 npm 包自包含（运行时无需 @mipham/shared workspace 依赖），
// 此处从 packages/shared/src/types.ts 同步。改动共享类型时两边同步。
// ── Provider Types ──
export type ProtocolType = 'openai-compatible' | 'anthropic' | 'custom'

/**
 * Declared capability class for a model. Only `small` changes harness defaults
 * (compact prompt + core tool set); `frontier`/`standard` keep the full surface.
 * Declared by whoever writes the provider config — never guessed from the id.
 */
export type ModelTier = 'frontier' | 'standard' | 'small'

export interface ModelInfo {
  id: string
  name: string
  providerId: string
  contextWindow: number
  maxOutput: number
  vision: boolean
  status: 'active' | 'upcoming' | 'deprecated'
  /** Optional capability class; absent means `standard` (no behavior change). */
  tier?: ModelTier
}

/** Per-model harness override, keyed by model id in `MiphamConfig.harness.profiles`. */
export interface HarnessProfileOverride {
  prompt?: 'full' | 'compact'
  tools?: string[]
}

/** Model target for an auxiliary (non-main-loop) model task. */
export interface AuxiliaryModelRef {
  /** Provider id; omitted = the active provider. */
  provider?: string
  /** Model id served by that provider. */
  model: string
}

/**
 * Per-task model overrides for auxiliary calls (context compaction summary,
 * self-critique). A task without an entry keeps its existing default
 * (active model for compaction, fastest available for critique).
 */
export interface AuxiliaryModelsConfig {
  compaction?: AuxiliaryModelRef
  critique?: AuxiliaryModelRef
}

export interface ProviderConfig {
  id: string
  name: string
  protocol: ProtocolType
  baseUrl?: string
  apiKey: string
  models: ModelInfo[]
  status?: 'active' | 'upcoming'
}

// ── Message Types ──
export interface TextContent {
  type: 'text'
  text: string
}
export interface ImageContent {
  type: 'image_url'
  image_url: { url: string }
}
/**
 * An image a tool returned to the model. Base64 payload **without** the
 * `data:` prefix; `mediaType` is the MIME type (`image/png`).
 *
 * Kept beside the text (`ToolResult.content`) rather than encoded into it: a
 * data URL in the text field reaches the model as base64 tokens, which is the
 * shape this field exists to remove.
 */
export interface ToolImage {
  mediaType: string
  data: string
}
export interface ToolUseContent {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}
/**
 * Machine-readable failure category for a tool result.
 *
 * `error` is the human/model prose; `errorCode` is the stable token a caller or
 * log query can switch on without parsing that prose. Carried on ToolResult and
 * projected onto the tool_result content block (and rendered to providers as a
 * trailing `[errorCode: …]` line) so an interrupted and resumed session keeps it.
 */
export type ToolErrorCode =
  | 'invalid_input'
  | 'not_found'
  | 'permission_denied'
  | 'path_outside_workspace'
  | 'path_blocked'
  | 'timeout'
  | 'cancelled'
  | 'not_run'
  | 'tool_not_found'
  | 'replay_blocked'
  | 'cwd_unavailable'
  | 'policy_blocked'
  | 'unknown_outcome'
  | 'execution_failed'

export interface ToolResultContent {
  type: 'tool_result'
  tool_use_id: string
  content: string
  /** Images the tool returned; absent for text-only results (no key at all). */
  images?: ToolImage[]
  /**
   * Failed tool call. Set **only on failure** — absent means success, matching
   * Anthropic's own `tool_result` block. Unlike `StreamChunk.isError`, this value
   * crosses persistence (session JSONL, daemon `messages` table), where rows
   * written before this field existed stay readable, so `undefined` cannot be
   * eliminated — always compare with `=== true`.
   */
  is_error?: boolean
  /** Stable failure category; set only on failure, alongside `is_error`. */
  errorCode?: ToolErrorCode
}
export interface ThinkingContent {
  type: 'thinking'
  thinking: string
}
export type ContentBlock =
  TextContent | ImageContent | ToolUseContent | ToolResultContent | ThinkingContent

export interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string | ContentBlock[]
  /** DeepSeek reasoning tokens — must be passed back to the API in multi-turn conversations. */
  reasoning_content?: string
}

// ── Tool Types ──
/**
 * Legacy 3-level tool permission (predates `PermissionMode`).
 * `'self'` means "let the tool self-decide" — i.e. allowed, but not flagged as `'bypass'`.
 * Renamed from `'auto'` (2026-09-22) so that `auto` can name the *classifier mode*
 * without a second meaning living in `PermissionLevel` — see
 * `docs/superpowers/specs/2026-09-22-permission-classifier-design.md` §3.1.
 */
export type ToolPermission = 'self' | 'ask' | 'bypass'
export type ToolCategory =
  'file' | 'exec' | 'agent' | 'network' | 'system' | 'artifact' | 'scheduling'

// ── Artifact Types ──
export interface ArtifactEntry {
  name: string
  path: string
  url: string
  size: number
  type: 'html' | 'svg'
  createdAt: string
  sessionId: string
  versions?: string[] // version tags e.g. ['v1', 'v2']
  versionCount?: number
}

export interface ArtifactManifest {
  version: 1
  artifacts: ArtifactEntry[]
  port?: number
}

export interface ToolResult {
  success: boolean
  content: string
  /** Images to show the model alongside `content` (screenshot, read image file). */
  images?: ToolImage[]
  error?: string
  /** Stable failure category (see ToolErrorCode); absent on success and on legacy records. */
  errorCode?: ToolErrorCode
  /**
   * The call **never ran** — refused before execution by the permission gate, a
   * PreToolUse hook, or `auto` mode's classifier, or the tool was not found.
   *
   * It is not a third failure state: `success` stays `false` and `error` still
   * carries the text the model reads. This bit exists only so the *display* can
   * tell "did not run" from "ran and returned this", which are otherwise the same
   * shape (both are `success: false` + an error string). A collapsed tool group
   * that renders every failure as a result line reads as if the command ran.
   */
  notRun?: boolean
  /**
   * The call ran (or may have run) but its effect could not be established —
   * the process died between the pre-execution intent and the result, or the
   * tool reported an inconclusive outcome.
   *
   * `success` stays `false` and the text still goes in `content`/`error`.
   * This bit is what separates "ran and failed" from "we do not know whether it
   * happened": only the latter blocks an automatic retry of a non-idempotent
   * call (see `core/tool-policy.ts`).
   */
  outcome?: 'unknown'
}

// ── Task Notification Types ──
export interface TaskNotification {
  taskId: string
  status: 'started' | 'completed' | 'failed'
  description: string
  content?: string
  error?: string
}

// ── Stream Types ──
export interface StreamChunk {
  type:
    | 'text'
    | 'tool_use'
    | 'tool_result'
    | 'thinking'
    | 'stop'
    | 'error'
    | 'warning'
    | 'task_notification'
    | 'usage'
  content?: string
  toolUse?: ToolUseContent
  tool_use_id?: string
  /**
   * Failed tool result (type: 'tool_result'). The engine always sets it — `false`
   * for success, so consumers never have to treat `undefined` as a third state.
   * Without it the success bit is unrecoverable downstream: `content` carries
   * either the output or the error text, and the two are indistinguishable.
   */
  isError?: boolean
  /**
   * `type: 'tool_result'` only. The call never ran — refused by the permission
   * gate, a PreToolUse hook, or `auto` mode's classifier. Distinct from the
   * `retryable` field below, which describes a *provider* error.
   */
  notRun?: boolean
  /** `type: 'tool_result'` only: stable failure category from the ToolResult. */
  errorCode?: ToolErrorCode
  error?: string
  /**
   * `type: 'error'` only. `false` means the provider knows the failure is
   * deterministic (a content filter, a malformed request, a bad key) and re-sending
   * it will produce the same answer. The engine then skips both its in-place retry
   * and the fallback provider, so a final error is shown once instead of three
   * times. Absent means "unknown" and preserves the retry.
   */
  retryable?: boolean
  /** DeepSeek reasoning tokens accumulated during this stream. */
  reasoning_content?: string
  /** Anthropic thinking block content (DeepSeek Anthropic endpoint). */
  thinking?: string
  /** Background task notification payload (type: 'task_notification'). */
  taskNotification?: TaskNotification
  /**
   * API-reported **uncached** input token count (type: 'usage').
   *
   * Cached prompt tokens are normalized out of this field into the two buckets
   * below, so the four buckets never overlap: OpenAI-compatible providers report
   * `prompt_tokens` inclusive of cache hits, and the adapter subtracts them.
   */
  inputTokens?: number
  /** API-reported output token count (type: 'usage'). */
  outputTokens?: number
  /**
   * API-reported input tokens served from the prompt cache (type: 'usage').
   * Absent — not 0 — when the provider reports no cache figures.
   */
  cacheReadTokens?: number
  /**
   * API-reported input tokens written into the prompt cache (type: 'usage').
   * Absent — not 0 — when the provider reports no cache figures.
   */
  cacheWriteTokens?: number
  /**
   * The provider stopped because it hit the output token ceiling
   * (OpenAI `finish_reason: 'length'` / Anthropic `stop_reason: 'max_tokens'`).
   * Set **only when true** — absent on every normal stop, so the success path
   * stays byte-identical. Without it a truncated turn is indistinguishable
   * from a turn the model chose to end: the provider emits its terminal stop
   * either way, and tool calls cut off mid-arguments are dropped silently.
   */
  truncated?: boolean
  /**
   * Why the turn was cut, when the provider can tell.
   *
   * `'max_tokens'` means the model hit its output ceiling — there is more to say
   * and asking it to continue is meaningful. `'connection'` (or absent) means the
   * stream died; continuing would re-ask the model to write the same fragment
   * again, so the engine must not auto-continue on it.
   */
  truncationCause?: 'max_tokens' | 'connection'
  /**
   * Set on the `warning` chunk a retried turn emits just before it re-streams
   * (`chatWithFallback`). Everything the failed attempt already yielded is on
   * screen and cannot be recalled, so a consumer that accumulates a turn's
   * output — assistant text, tool calls — must **discard the previous attempt**
   * when it sees this. Without it a retry re-executes the tool calls that
   * attempt already emitted: their ids are regenerated per attempt, so nothing
   * downstream de-duplicates them and a side-effecting tool runs twice.
   */
  restart?: boolean
  /**
   * The provider declined to answer — a terminal outcome, not a failure.
   *
   * Anthropic reports this as `stop_reason: 'refusal'` on a **successful**
   * response (HTTP 200, not an error), sending `stop_details` alongside it on
   * the same `message_delta`. A refusal may carry an **empty content array**,
   * so without this the turn is a blank screen with nothing to explain it;
   * `explanation` is the provider's own stated reason for the decline.
   *
   * Set **only on refusal** — absent on every normal stop, so the success path
   * stays byte-identical (same shape as `truncated` above).
   */
  refusal?: { category?: string; explanation?: string }
}

// ── Config Types ──
/**
 * OS-level command sandbox for Bash/Git children.
 * - `off`       — run as before (default; package installs need network).
 * - `workspace` — writes confined to the workspace + temp dirs; network allowed.
 * - `strict`    — same write confinement, and network denied.
 *
 * Only an operator may choose it: CLI `--sandbox`, `MIPHAM_SANDBOX`, or the
 * user-level `~/.mipham/config.yml`. A repository's own config cannot.
 */
export type SandboxMode = 'off' | 'workspace' | 'strict'

export interface MiphamConfig {
  version: string
  defaultProvider: string
  defaultModel: string
  permission: PermissionLevel
  /** Org-level permission restrictions (forbiddenModes, maxAllowedMode). */
  permissionRestrictions?: PermissionRestrictions
  /** User-defined permission rules (allow/deny patterns), wired into the runtime PermissionSystem. */
  permissionRules?: { allow?: string[]; deny?: string[] }
  /**
   * How to render the model's reasoning/thinking before the answer:
   * - `off`     → hide entirely (default — clean output)
   * - `minimal` → content-free "thinking…" indicator
   * - `full`    → last 200 chars of the actual thinking text
   */
  showThinking?: 'off' | 'minimal' | 'full'
  /** When false, hide the `⏰ Wakeup scheduled` scheduling confirmation notices. Default false. */
  showSchedulingNotices?: boolean
  /** When false, disable the slash-command picker auto-popup on `/`. Default false. */
  showCommandPicker?: boolean
  providers: ProviderConfig[]
  skills?: {
    paths: string[]
    mcpServers: McpServerConfig[]
    /** Startup skill-list budget: full (default) | compact (one-line desc) | off. */
    reminder?: 'full' | 'compact' | 'off'
  }
  marketplace?: {
    /** If set, only allow installs from matching repos (e.g. ["One-Mipham/*"]) */
    strictKnownMarketplaces?: string[]
    /** Block installs from matching repos (e.g. ["malicious-org/*"]) */
    blockedMarketplaces?: string[]
  }
  /** Phase 9 feature flags. All default to true. */
  features?: Partial<FeatureFlags>
  /**
   * Per-model harness profile overrides, keyed by model id. `small`-tier models
   * default to a compact prompt and a core tool set; these fields override the
   * defaults field by field.
   */
  harness?: {
    profiles?: Record<string, HarnessProfileOverride>
    /**
     * Task-tool completion-evidence gate.
     *
     * `warn` (default) records `unverified` and prints a warning; `block`
     * refuses to mark a task completed without supported post-flight evidence
     * (a Bash that exited 0, a Write whose file exists, an Edit that applied);
     * `off` skips the check entirely.
     */
    completionEvidence?: 'off' | 'warn' | 'block'
    /**
     * Remind the model when a session with open Task-tool tasks has gone N
     * assistant/tool rounds without touching the task list. Default `false`
     * (off) — this is strictly opt-in harness behaviour.
     */
    staleTaskReminder?: boolean
    /** Rounds without a Task tool call before the reminder fires. Default 5. */
    staleTaskReminderTurns?: number
  }
  /**
   * Optional session persistence backend. `'jsonl'` is the default on-disk log;
   * `'sqlite'` mirrors transcripts and metadata into SQLite (still readable by
   * the JSONL path) and can serve `list`/`load` when a `.jsonl` file is missing.
   */
  sessionStorage?: 'jsonl' | 'sqlite'
  /** Phase 10 CRSI feature flags. All default to true. */
  crsi?: Partial<CrsiConfig>
  /**
   * Per-task auxiliary model routing (compaction summaries, self-critique).
   * User-level config only: a project file cannot redirect background calls.
   */
  auxiliaryModels?: AuxiliaryModelsConfig
  /** Ghost-text 自动补全（输入续写）。默认 enabled: true、debounceMs: 400。 */
  autocomplete?: Partial<AutocompleteConfig>
}

export interface FeatureFlags {
  mcp: { oauthEnabled: boolean }
  context: { adaptiveThresholds: boolean }
}

export interface CrsiConfig {
  /** Extract and inject experience rules into agent system prompts. */
  ruleInjection: boolean
  /** Intercept tool calls and auto-fix known failure patterns before execution. */
  preToolHook: boolean
  /** Analyze agent outcomes for recurring failure patterns. */
  autoPatternAnalysis: boolean
  /** Auto-degrade/disable low-effectiveness rules based on success-rate tracking. */
  autoRuleManagement: boolean
}

export interface AutocompleteConfig {
  enabled: boolean
  debounceMs: number
}

export interface McpServerConfig {
  name: string
  /**
   * Where this entry came from. `.mcp.json` / project `config.yml` entries are
   * `project`; `~/.mipham` entries are `user`. The startup path refuses to spawn
   * `project` servers unless the workspace is trusted, and refuses all of them
   * in `--safe-mode` — a repository must not get code execution just by being
   * cloned. Untagged entries are treated as `project` (fail-closed).
   */
  source?: 'user' | 'project'
  /** stdio: executable to spawn (mutually exclusive with `url`). */
  command?: string
  /** stdio: args passed to `command`. */
  args?: string[]
  /** HTTP: Streamable HTTP endpoint (mutually exclusive with `command`). */
  url?: string
  /** HTTP: extra request headers (e.g. Authorization). */
  headers?: Record<string, string>
  env?: Record<string, string>
  /**
   * Parent environment variable names to pass through to a stdio server even
   * when they match the sensitive-var filter (e.g. `TUSHARE_TOKEN`). Only the
   * names are declared here; values are read from the parent process at spawn.
   */
  envPassthrough?: string[]
  /** Per-server tool-call request timeout (ms). Overrides the 60s default. */
  request_timeout_ms?: number
  auth?: {
    type: 'oauth'
    authorizationUrl: string
    tokenUrl: string
    clientId: string
    scopes?: string[]
    redirectPort?: number
  }
}

// ── Hook Types ──
export type HookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'SessionStart'
  | 'SessionEnd'
  | 'Notification'
  | 'Stop'
  | 'UserPromptSubmit'
  | 'PreCompact'
  | 'PostCompact'
  | 'ConfigChange'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'PreInference'

export type HookType = 'command' | 'http' | 'code' | 'mcp_tool'

export interface HookConfig {
  type: HookType
  command?: string
  args?: string[]
  url?: string
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  mcpServer?: string
  mcpTool?: string
  /** Command timeout in seconds (Claude Code default is 60). */
  timeout?: number
  continueOnBlock?: boolean
  /**
   * What a failure to *run* this hook means.
   *
   * Defaults to `'closed'` for `PreToolUse` and `'open'` for every other event.
   * A guard exists to decide before the tool runs; if it cannot start, time out,
   * or hand back an answer, there is no decision, and allowing the call turns a
   * broken guard into a silent bypass. Other events observe something that
   * already happened — there is nothing left to refuse — so their failures stay
   * context. Set `'open'` on a `PreToolUse` hook to opt it back into the old
   * behaviour.
   */
  failureMode?: 'open' | 'closed'
  /**
   * Claude Code's spelling for the same policy: `"continue"` lets the guarded
   * action go ahead when the hook's server or session is lost, equivalent to
   * `failureMode: "open"` for a PreToolUse guard (CC 2.1.353-109).
   */
  onFailure?: 'continue'
}

export interface HookDefinition {
  event: HookEvent
  toolName?: string
  /**
   * Who declared this hook, when it was not the operator — a plugin name, today.
   *
   * The operator is no longer the only author of the hooks that fire, and without
   * this the engine cannot tell them apart: a failure message names only a command,
   * health is tracked per key, and removal has nothing to scope to.
   */
  source?: string
  /**
   * Failure policy for this hook — see `HookConfig.failureMode`. Defaults to
   * `'closed'` on `PreToolUse`, where a handler that throws is a guard that
   * could not answer.
   */
  failureMode?: 'open' | 'closed'
  handler: (context: HookContext) => Promise<HookResult>
}

export interface HookContext {
  event: HookEvent
  /**
   * The workspace this invocation is for.
   *
   * Stamped by `HookEngine` from its own cwd; hooks read it out of stdin and run
   * in it. It is the *session's* cwd, which is not `process.cwd()` in the daemon
   * (many sessions, one process).
   */
  cwd?: string
  toolName?: string
  toolInput?: Record<string, unknown>
  toolResult?: ToolResult
  sessionId: string
  userPrompt?: string
  configKey?: string
  configValue?: unknown
  /** PreInference: full conversation messages for DLP inspection. */
  messages?: Array<{ role: string; content: string }>
  /** PreInference: recent tool calls and their results. */
  toolCalls?: Array<{
    name: string
    input: Record<string, unknown>
    resultPreview: string
  }>
  /** PreInference: current provider ID. */
  provider?: string
  /** PreInference: current model ID. */
  model?: string
}

export interface HookResult {
  allowed: boolean
  reason?: string
  /**
   * Set when the hook could not *run* (missing command, spawn failure, option
   * rejected) — as opposed to running and choosing to allow, warn or block.
   * The engine counts these toward auto-disable, which is why they have to be
   * distinguishable from a plain `allowed: true`; a `command` hook that exits
   * non-zero is left out on purpose, since some hooks use that to signal a
   * policy decision rather than a broken installation.
   */
  hookError?: string
  modifiedInput?: Record<string, unknown>
  decision?: 'allow' | 'block'
  permissionDecision?: 'allow' | 'deny' | 'ask' | 'defer'
  additionalContext?: string
  updatedOutput?: string
  /**
   * Warning text the hook wants the **user** to see (Claude Code's root-level
   * `systemMessage`). Distinct from `additionalContext`, which goes into the
   * model's prompt. Only events with a live user channel surface it:
   * UserPromptSubmit and Stop yield a warning chunk; SessionStart/SessionEnd
   * write it to stderr before/at exit. A hook that emits it on an event with
   * no such channel is not silently reinterpreted as model context.
   */
  systemMessage?: string
}

// ── Instruction Types ──
export interface InstructionFile {
  path: string
  level: 'group' | 'company' | 'project' | 'directory' | 'user'
  privacy: 'public' | 'project' | 'private'
  language: string
  content: string
  frontmatter: Record<string, unknown>
}

// ── Permission Types ──
/**
 * Permission modes, matching Claude Code's permission architecture.
 *
 * `bypassPermissions` is legal but **off the Shift+Tab cycle** — the cycle is the
 * four slots Claude Code's own cycle array lists (`default`, `acceptEdits`,
 * `plan`, `auto`), while this union is the full set the config may request. See
 * `ALL_MODES` / `MODE_CYCLE` in `core/permission-config.ts` for why those two
 * arrays are separate, and why merging them silently demotes
 * `bypassPermissions`.
 *
 * `auto` behaves unlike the other four: it does not decide anything statically.
 * Its baseline answers `'ask'` for **every** call, and the ruling is delegated to
 * the LLM permission classifier (`core/permission-classifier.ts`). Two
 * consequences worth knowing before reading code that switches on this union:
 *
 * - `auto` has **no static width**, so a "which mode is narrower" measurement
 *   taken from the static chain reads it as narrower than `plan` — a
 *   measurement of the wrong object, not a fact about `auto`.
 * - A mode whose static baseline is `'ask'` must not be *reached* by a caller
 *   that never consults the classifier, or it degrades into "refuse everything".
 *
 * This copy is kept in step with `packages/shared/src/types.ts` mechanically:
 * `test/integrity/shared-types-parity.test.ts` asserts that every declaration
 * the two files share has the same member set (and, for union aliases, the same
 * literal set). Member *lists* are all it covers — a stale prose default is
 * still a human's to catch.
 */
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions'

/**
 * Backward-compatible alias: `PermissionMode` plus the legacy 3-level
 * `'self'`/`'ask'`/`'bypass'`. The legacy level was named `'auto'` until 2026-09-22;
 * that name now belongs to the classifier mode, so the two can no longer be
 * confused for one another (the `fc5afd3a` incident was exactly that confusion:
 * a config `permission: auto` meaning "tool self-decides" silently becoming
 * "run everything").
 */
export type PermissionLevel = PermissionMode | 'self' | 'ask' | 'bypass'

/** Org-level restrictions that cap or forbid specific permission modes. */
export interface PermissionRestrictions {
  /** Modes that may not be entered (cycle skips them). */
  forbiddenModes?: PermissionMode[]
  /** Ceiling — modes ranked higher (more permissive) than this are treated as forbidden. */
  maxAllowedMode?: PermissionMode
}

export interface PermissionConfig {
  mode: PermissionMode
  allow: string[]
  deny: string[]
  /** Optional org-level restrictions enforced on every mode transition. */
  restrictions?: PermissionRestrictions
}

export interface PermissionRuleEntry {
  pattern: string // e.g., "Bash(git:*)"
  level: 'allow' | 'deny' | 'ask'
  compiled: RegExp
  /** Set when the pattern is structurally invalid and can never match. */
  invalid?: string
}

export interface PermissionRule {
  toolName: string
  level: PermissionLevel
  pattern?: string
}

// ── Inference Hook (DLP) Types ──

/** Configuration for the PreInference DLP hook, loaded from config.yml. */
export interface InferenceHookConfig {
  /** DLP server endpoint (HTTPS). Empty = feature disabled. */
  endpoint: string
  /** HMAC signing secret (format: mis_<random>). */
  signing_secret: string
  /** Request timeout in milliseconds. Default 5000. */
  timeout: number
  /** Failure posture: 'fail-closed' blocks on error, 'fail-open' allows. */
  on_failure: 'fail-closed' | 'fail-open'
  /** Organization identifier (optional, sent in payload). */
  organization_id: string
  /** Additional custom headers to send with each request. */
  headers: Record<string, string>
}

/** Outgoing request to the DLP server. */
export interface InferenceCheckRequest {
  type: 'inference_check'
  id: string
  created_at: string
  data: {
    type: 'pre_inference'
    session_id: string
    organization_id?: string
    provider: string
    model: string
    messages: Array<{ role: string; content: string }>
    tool_calls: Array<{
      name: string
      input: Record<string, unknown>
      result_preview: string
    }>
  }
}

/** Response from the DLP server. */
export interface InferenceCheckResponse {
  verdict: 'allow' | 'deny'
  reason?: string
}

// ── Credential Masking Types ──

/** Full-file masking rule: entire file content replaced with sentinel. */
export interface CredentialFullMaskRule {
  path: string
  mode: 'full'
}

/** Per-extract-pattern configuration with optional field-based extraction. */
export interface CredentialExtractPattern {
  /** Regex pattern to match. When `field` is set, applied to field value only. */
  pattern: string
  /** Optional replacement string. Defaults to CREDENTIAL_SENTINEL. */
  replacement?: string
  /** 🆕 JSON key to extract before applying pattern. If unset, pattern runs against full content. */
  field?: string
}

/** Extract-based masking rule: only regex-matched tokens are replaced. */
export interface CredentialExtractRule {
  path: string
  mode: 'extract'
  extract: CredentialExtractPattern[]
  /** 🆕 Behavior when no extract pattern matches: 'mask' (replace all) or 'passthrough' (keep). Default: 'mask'. */
  onExtractNoMatch?: 'mask' | 'passthrough'
}

/** 🆕 JWT-aware masking rule: decode payload and mask specified claims. */
export interface JwtMaskingRule {
  path: string
  type: 'jwt'
  decode: 'jwt'
  /** Claim names to mask in the JWT payload (e.g. ["sub", "email"]). */
  maskClaims: string[]
}

/** 🆕 AWS credential pair masking rule: detect key pairs and optionally re-sign. */
export interface AwsMaskingRule {
  path: string
  type: 'aws'
  awsPairs: boolean
  sigv4: boolean
}

export type CredentialFileRule =
  CredentialFullMaskRule | CredentialExtractRule | JwtMaskingRule | AwsMaskingRule

/** Configuration for credential masking, loaded from config.yml. */
export interface CredentialMaskingConfig {
  enabled: boolean
  files: CredentialFileRule[]
  output_scrubbing: {
    enabled: boolean
    patterns: string[]
  }
  env_filter: {
    enabled: boolean
    patterns: string[]
  }
}

// ── Cross-Session Messaging Types ──

/** Controls how inbound cross-session messages are handled. */
export type CrossSessionInbound = 'allow' | 'ask' | 'deny'

/** 🆕 Configuration for cross-session messaging. */
export interface CrossSessionConfig {
  crossSessionInbound: CrossSessionInbound
  dialogExpiry: number // seconds
}

/** Session information exposed via ListAgents. */
export interface SessionInfo {
  id: string
  name: string
  machine: string
  pid: number
  startedAt: string
  cwd?: string
  provider?: string
  model?: string
  crossSessionInbound?: CrossSessionInbound
}

// ── Background Agent Types ──

export interface BackgroundAgentConfig {
  auto_commit: boolean
  auto_push: boolean
  auto_worktree: boolean
  commit_coauthors: boolean
}

// ── CLI 内部类型（引用活服务，不可共享）──
/** `config.harness.completionEvidence` — Task-tool completion gate. */
export type CompletionEvidenceGate = 'off' | 'warn' | 'block'

export interface ToolContext {
  cwd: string
  /** Extra workspace roots registered with `/add-dir` (file tools + sandbox). */
  workspaceDirs?: string[]
  sessionId: string
  /**
   * Completion-evidence gate for the Task tool (`config.harness.completionEvidence`).
   * Absent on hand-built contexts (tests, embedders) is treated as `warn`; only
   * `block` changes whether a completion is accepted.
   */
  completionEvidenceGate?: CompletionEvidenceGate
  provider: string
  model: string
  skillsLoader?: import('../skills/seam').Skills
  registry?: import('../providers/registry').ProviderRegistry
  toolRegistry?: Map<string, ToolDefinition>
  artifactServer?: import('../artifacts/server').ArtifactServer
  agentRegistry?: import('../agent/agent-registry').AgentRegistry
  backgroundAgentRegistry?: import('../agent/background-registry').BackgroundAgentRegistry
  permissionSystem?: import('../core/permission').PermissionSystem
  ruleEngine?: import('../core/rule-engine').ExperienceRuleEngine
  /**
   * Everything a sub-agent must run the same gates as the main loop.
   *
   * Populated by `Engine.executeTool`; absent when a tool context is built by
   * hand (tests, daemon stubs). Absent must never mean "run without gates" —
   * `SubAgent` falls back to its own hook engine for the legacy paths.
   */
  subAgentServices?: import('../agent/services').SubAgentServices
  llm?: import('../providers/llm').Llm
  /**
   * Reveal a deferred built-in tool so the next request advertises it. Set by
   * `Engine.executeTool`; absent when a context is built by hand (tests, daemon
   * stubs) — ToolSearch then reports the match without claiming it is loaded.
   */
  loadDeferredTool?: (name: string) => boolean
  /** Files read this session — used by Write tool to check read-before-write */
  readFiles?: Set<string>
  /**
   * The subset of `readFiles` whose reads covered the **whole file** (no
   * offset/limit, and not a credential-masked view). Write requires membership
   * to overwrite an existing file: a partial read is context for Edit, not a
   * licence to replace the file with the slice the model happened to see.
   * Absent means "no completeness tracking" and is treated as not complete.
   */
  readFilesComplete?: Set<string>
  /**
   * SHA-256 of the bytes last read (or written) for fully-read files. Write
   * compares the current file against this before overwriting, refusing when
   * an external edit landed after the read (e.g. the user saved in their
   * editor). Absent in hand-built contexts means no snapshot tracking.
   */
  readFileDigests?: Map<string, string>
  /**
   * The live conversation this tool call belongs to.
   *
   * Set by `Engine.executeTool` on the context it hands every tool. The Agent
   * tool's `fork` subagent type seeds its own context with this prefix so it can
   * act on the conversation without being told about it again. Absent when a
   * context is built by hand (tests, daemon stubs) — `fork` then refuses rather
   * than silently behaving like `general`.
   */
  parentMessages?: Message[]
  /**
   * Called after a tool successfully wrote a file.
   *
   * The review gate has two write paths: `Engine.executeTool` (which tracks its
   * own calls) and sub-agent loops (which call `tool.execute` directly and never
   * pass through the engine). Without this callback a delegated implementation
   * leaves the gate's counter at zero and the gate silently never fires.
   */
  onFileWrite?: (path: string) => void
  /**
   * Called after a **successful** file write, with what was there before it.
   *
   * `before` is `null` when the file did not exist (a rewind deletes it). `note`
   * marks a write whose previous content could not be captured — the checkpoint
   * records it as unrestorable instead of silently treating it as a new file.
   * Used by the file-level checkpoint behind `/rewind`; only `Write` / `Edit`
   * call it, so files touched through Bash are not part of the snapshot.
   */
  onFileSnapshot?: (path: string, before: string | null, after: string, note?: string) => void
  /** Report an executed Bash command (success or failure). The verification baseline observes these. */
  onCommand?: (command: string, ok: boolean) => void
  /**
   * Cancellation for the turn this tool call belongs to.
   *
   * Carried on the context, not on `execute`'s signature, so every tool can reach it
   * without changing the `ToolDefinition.execute` contract. Before this field existed
   * the signal stopped at `permission.resolveApproval` and the LLM stream: a long
   * Bash command could not be cancelled at all, because nothing it received ever
   * changed. Absent means "no cancellation in effect" — tools must treat that as
   * "run to completion", not as "abort".
   */
  signal?: AbortSignal
  /**
   * True when this tool call is being executed *by a sub-agent*, not by the main
   * loop.
   *
   * Set by `SubAgent.runExecution` on the context it hands its own tools, so a
   * tool whose behaviour must differ one level down can see where it is instead of
   * inferring it (`sessionId` is `'sub-agent'` there, but that is a display string,
   * not a contract). The only reader today is the Agent tool: a nested call cannot
   * consume a background handle, so its default flips to synchronous.
   */
  isSubAgent?: boolean
  /**
   * How many `Agent` calls deep this tool context is (main loop = 0 / absent).
   *
   * A sub-agent's tool set includes `Agent`, so nesting is reachable from the
   * model. The Agent tool refuses past `MAX_AGENT_DEPTH`; this field is what it
   * counts. Incremented by `SubAgent.runExecution` when it builds its children's
   * context, so a foreground chain is bounded exactly like a background one.
   */
  agentDepth?: number
  /**
   * The session a sub-agent is running on behalf of.
   *
   * `sessionId` is the literal `'sub-agent'` one level down, so anything keyed by
   * it would put every nested call — from every session — into one bucket. Set by
   * `SubAgent.runExecution` from the caller's context; absent for the main
   * session, where `sessionId` is already the answer.
   */
  parentSessionId?: string
  /**
   * The agent's own name, when this call is being executed by a sub-agent.
   *
   * `isSubAgent` says *that* we are one level down; this says *which* agent, so a
   * peer reading `Message from @…` can tell two agents apart, and can recognise the
   * same agent across two messages. Without it `SendMessage` has only the anonymous
   * `'sub-agent'` session string to go on and mints a fresh `sub-agent-<ms>` sender
   * per message — the parent neither sees who sent it nor can address a reply. Set
   * by `SubAgent.runExecution` from the same `agentDef.name || type` the footer and
   * the experience logs use. Absent for the main session.
   */
  agentName?: string
  /**
   * The bucket an artifact belongs in, when that is not `sessionId`.
   *
   * A sub-agent's `sessionId` is the literal `'sub-agent'` — `SendMessage` keys
   * off that literal to address the parent, so it cannot be changed. Artifacts
   * keyed off the same field therefore put **every** sub-agent in every session
   * into one bucket, and `archiveVersion` then treats an unrelated agent's
   * same-named artifact as "the previous version" of this one. Set by
   * `SubAgent.runExecution` to the parent session plus the agent's name; absent
   * everywhere else, where `sessionId` is already the right answer.
   */
  artifactSessionId?: string
}

export interface ToolDefinition {
  name: string
  description: string
  category: ToolCategory
  permission: ToolPermission
  parameters: Record<string, unknown>
  execute: (params: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>
}

export interface SkillDefinition {
  name: string
  description: string
  version: string
  type: 'standard' | 'mipham'
  tools?: ToolDefinition[]
  hooks?: HookDefinition[]
  prompts?: Record<string, string>
  /** Frontmatter: 'fork' means execute in isolated subagent, undefined means inline */
  context?: string
  /** Model override for fork execution */
  model?: string
  /** Tool whitelist for fork mode */
  allowedTools?: string[]
  /** When true, the skill is NOT shown in system-reminder for AI auto-triggering */
  disableModelInvocation?: boolean
  /** External command-line binaries the skill requires (frontmatter: requires-bins). */
  requiresBins?: string[]
  /** The markdown body content of the skill file (instructions for the AI to follow). */
  body?: string
}
