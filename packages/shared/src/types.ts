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
/** An image a tool returned; base64 payload without the `data:` prefix. */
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
   * The call was **held back, not judged** — `auto` mode asked the classifier and
   * got no usable answer, so nothing ran and asking again is appropriate (296-056).
   *
   * It is not a third failure state: `success` stays `false` and `error` still
   * carries the text the model reads. This bit exists only so the *display* can
   * tell "held back" from "ran and returned this", which are otherwise the same
   * shape (both are `success: false` + an error string).
   */
  notRun?: boolean
  /**
   * The call ran (or may have run) but its effect could not be established —
   * the process died between the pre-execution intent and the result, or the
   * tool reported an inconclusive outcome.
   *
   * `success` stays `false` and the text still goes in `content`/`error`.
   * This bit separates "ran and failed" from "we do not know whether it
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
   * `type: 'tool_result'` only. The call never ran because `auto` mode's
   * classifier had no usable answer — held back, not judged (296-056). Distinct
   * from the `retryable` field below, which describes a *provider* error.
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
/** OS-level command sandbox for Bash/Git children: off | workspace | strict. */
export type SandboxMode = 'off' | 'workspace' | 'strict'

/** `config.harness.completionEvidence` — Task-tool completion gate. */
export type CompletionEvidenceGate = 'off' | 'warn' | 'block'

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
   * `systemMessage`), as opposed to `additionalContext`, which is model input.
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
 * The CLI **vendors a copy** of this union at `apps/cli/src/shared/types.ts`
 * (so the npm package stays self-contained) and carries the long-form rationale
 * there — why `bypassPermissions` is legal but off the Shift+Tab cycle, and why
 * `auto`'s ruling is delegated to the classifier rather than decided statically.
 * Read that copy before changing what a mode does.
 *
 * The two copies are kept in step mechanically: `test/integrity/shared-types-parity.test.ts`
 * asserts that every declaration this file shares with its copy has the same
 * member set (and, for union aliases, the same literal set). Nothing enforced
 * this before 2026-09-22 — `'auto'` landed in the copy, was missed here, and
 * **nothing reddened**. That guard covers member lists only: prose defaults
 * (`showThinking`'s "default" was documented here as `minimal` while the code
 * used `off`) still need a human to notice.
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
