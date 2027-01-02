# Mipham Code — VS Code Extension Changelog

> Entries for 0.75.0–0.81.2 were backfilled on 2026-09-14 from the root `CHANGELOG.md`
> (tag dates). The extension is a thin launcher, so CLI-facing changes are listed here too.

## 0.85.112 (2027-01-02)

- Version sync with Mipham Code CLI 0.85.112 (signing/notarization CI verification release; no functional changes)

## 0.85.111 (2027-01-02)

- Version sync with Mipham Code CLI 0.85.111
- Fixed: macOS app is now signed and notarized before DMG packaging (previously the DMG shipped the unsigned copy), and the DMG includes an `Applications` symlink for drag-to-install.

## 0.85.110 (2027-01-02)

- Version sync with Mipham Code CLI 0.85.110
- Fixed: CRSI startup now only announces newly added pending lessons instead of repeating existing pending candidates on every launch.
- Security: Vajra alignment hardening — built-in block guardrail principles cannot be silently removed or downgraded; the constitution seam cannot be overwritten or shadowed; tool keys require `toolService`; registry key / `tool.name` mismatches are rejected; child scopes are disposed recursively.

## 0.85.109 (2027-01-02)

- Version sync with Mipham Code CLI 0.85.109
- Added: dynamic MCP/plugin tools mount as aligned Vajra services; CRSI learning runs as a Vajra event service; `agent-system-audit` acceptance script; CRSI loop P0/P1 (bench/session failure signals, structural candidates, explicit `/crsi rollback`, bounded `/crsi cycle`, approval warnings, explore ranking, `/crsi retire`, parent selection, downgraded auto-rule candidates); Anthropic 1M context beta header for >200K models; gate tasks for all built-in skills; Vajra/CRSI safety-anchor coverage; key-file Stryker ratchet (break 83) and runTests/approvePending branch tests.
- Changed: desktop layout, color tokens and responsive sidebar refined.

## 0.85.108 (2027-01-01)

- Version sync with Mipham Code CLI 0.85.108
- Added: CRSI read-only diagnostics in `/crsi stats` — evolution-space levels (instruction / tool / workflow, multi-level revisions, instruction-only warning) and multi-dimension selection-guard replay (pass Δpp, duration/token % change, broken-task count, epsilon thresholds, masked records, per-dimension champions).
- Fixed: deleting a saved session (`/resume delete`) now also removes its side conversations and scheduled cron jobs, and reports the cleaned counts.

## 0.85.107 (2026-12-31)

- Version sync with Mipham Code CLI 0.85.107
- Fixed: review gate false writes from redirects (`2>/dev/null`, quoted/heredoc `>`), device-sink and non-file changed paths; clearer no-VERDICT diagnostics with bounded reply excerpt; bare `Bash` allow rules skipped in auto mode and classifier prompt v4 (naming target file by name/path); `--dump-config` silent on missing implicit default profile; deduplicated warning when a provider reads the credential-masking placeholder.
- Changed: default view folds runs of ≥3 tool rows into `tools (N)` (Ctrl+O toggles); focus-mode preference persists across launches; empty-stderr exit errors render `Exit code N` without trailing colon.

## 0.85.106 (2026-12-31)

- Version sync with Mipham Code CLI 0.85.106
- Added: CRSI read-only diagnostics from nine RSI references (third and fourth batches) — prediction calibration, self-report audit, approval concordance, rejected re-entry, signal freshness, scheduler regret, auxiliary quality checks, meta-edit yield, chain transfer depth, and style-confound proxies in `/crsi stats` (read-only, no gates).

## 0.85.105 (2026-12-31)

- Version sync with Mipham Code CLI 0.85.105
- Added: CRSI read-only diagnostics from nine RSI references — gain decomposition (amplification vs import), transfer envelope (Base→Near), 8-word shingle task leak scan, RSI-Compass Tier 2 four-arm projection and stability sigma, handoff budget parity, managed-rule offline replay (reopen / protect), state briefing with conditioned negative results and `/crsi briefing [skill]`, feedback provenance What x Who matrix, router ceiling (actual / random / oracle / router), prior reliability rho, and pair retest markers in `/crsi stats` (read-only, no gates).

## 0.85.104 (2026-12-30)

- Version sync with Mipham Code CLI 0.85.104
- Added: Mipham Code Desktop (`apps/desktop`, Electron + React + Vite) over the daemon — sessions sidebar, Agent Mode / Chat switch, streaming timeline with tool cards, inline permission approval cards, Inspector (Context / Agents / Activity), new-session modal; daemon WS `permission_request` / `permission_response` frames, `GET /api/v1/config` and `GET/POST /api/v1/workspaces`.
- Added: terminal parity batch — 0644 new-file mode and permission preservation on atomic replace / `ApplyPatch` move-rollback, `/add-dir` installation-directory guard with `--force`, localized failure cause/next-step copy with raw AUTH / QUOTA text dropped, auto-classifier v3 strict judging and correction follow-up, Linux sandbox private PID namespace, first Bash stop cause, Vajra `use()` / lifecycle getters / abort signal, subagent provider/model selection, session-import permission mode.
- Added: CRSI baseline-drift detector and scope sign-reversal register in `/crsi stats` (read-only).

## 0.85.103 (2026-12-29)

- Version sync with Mipham Code CLI 0.85.103
- Added: DeepSeek Harness parity features — session full-text search, auxiliary models and compaction shrink-retry, multi-directory workspaces, session read/unread/archive and `/side` branches, structured tool error codes, `ApplyPatch` atomic multi-file patch tool, `/session import`, extended `/status`, `/export --full`, fuzzy command matching and `@` workspace mentions, pre-switch compaction for smaller-context models, trajectory snapshots (`/trajectory [--json]`), `ListAgents` capacity and optional local Codex/Claude CLI delegation via `Agent` `external_cli`, default secret masking in `/export` and `/copy` with `--reveal`, and `/mcp status|probe|restart|remove`.

## 0.85.102 (2026-12-29)

- Version sync with Mipham Code CLI 0.85.102
- Added: heartbeat notifications routed through the unified outbound channel registry across all configured channels; channel approval cards (Slack Block Kit / Telegram inline keyboard buttons, Feishu interactive cards, DingTalk markdown cards, WeCom text cards) with `/approve <id> [always]` / `/deny <id>` commands for daemon permission prompts.

## 0.85.101 (2026-12-29)

- Version sync with Mipham Code CLI 0.85.101
- Added: unified outbound channel API (`GET /api/v1/channels`, `POST /api/v1/channels/:channel/send`) across Feishu, Telegram, WeCom, DingTalk and new Slack Socket Mode adapter.

## 0.85.100 (2026-12-29)

- Version sync with Mipham Code CLI 0.85.100
- Added: two new footer tips (plan mode / `/loop`); CoEvo-RSI experience-routing readout and causal-transfer readout in `/crsi stats`; `/window` command opening a new OS terminal window (Terminal.app, iTerm2, Linux terminals, Windows Terminal) with a top session bar in both windows.

## 0.85.99 (2026-12-27)

- Version sync with Mipham Code CLI 0.85.99
- Added: updated model catalog (Claude Mythos 5.2 / Opus 5.6 / Sonnet 5.6 / Haiku 5.5, GPT-6.2/6.3 Astra, DeepSeek V4.1 Flash, SpaceXAI Grok provider), new wired footer tips and spinner verbs.
- Added: positional `/code-review <effort>` support; read-only domain RSI criteria and asset-reuse KPIs in `/crsi stats`.

## 0.85.98 (2026-12-27)

- Version sync with Mipham Code CLI 0.85.98
- Added: always-on Analysis Integrity Rules in the system prompt (both full and compact densities) — per-failure error signatures before a single-root-cause claim, mechanism/synonym search before absence claims, and every finding mapped to a fix with the cheapest root-cause fix first; three matching warning CRSI lessons.

## 0.85.97 (2026-12-27)

- Version sync with Mipham Code CLI 0.85.97
- Added: `/crsi inbox` ignore/clear with a 0600 ignored-signals ledger and default-muted below-threshold startup notice (`MIPHAM_DEBUG_CRSI=1` opt-in); read-only Gap Board + zero-effect stats in `/crsi stats`, with the gap board as the 8th prose prior block (prompt v1.18.0).
- Fixed: repeated MCP npx cache-hit notices no longer spam connections unless `MIPHAM_DEBUG_MCP=1` (first warm-up notice still prints).

## 0.85.96 (2026-12-27)

- Version sync with Mipham Code CLI 0.85.96
- Added: CRSI runtime loops — category-rule persistence, CRSI reachability over daemon/attach/bot channels and REST, installed-user online self-learning via user-level lessons, `/crsi bench --engine` real tool-loop evaluation, truthful approval effect notices, and ErrorBook-RSI two-ledger read-only prior (prose prompt v1.17.0).
- Security: Vajra kernel, runtime root, and tool/skill/LLM seams are now in the self-improvement protected domain.

## 0.85.95 (2026-12-27)

- Version sync with Mipham Code CLI 0.85.95
- Added: CRSI diagnostic/reporting suite — cross-component attribution, proposer prior A/B ablation (`/crsi prior-ablation`), whole-library leave-one-out (`/crsi retention-loo`), retained entity validity metadata (`/crsi validity`), rollback/recovery event accounting (`/crsi recovery`), dependency-graph stale reminders (`/crsi dependencies`), and reproducible report export (`/crsi report --repro`).
- Security: community / marketplace / direct-URL skill installs pass the deterministic content screen before any bytes are written.

## 0.85.94 (2026-12-26)

- Version sync with Mipham Code CLI 0.85.94
- Added: six harder tdd gate tasks in the task battery (SemVer, expression evaluator, glob, range set, RFC 3986 URI resolve, strict JSON decode) — battery v13 / 87 tasks.
- Fixed: `/crsi propose --prose` signal selection skips already-proposed signals without open directions instead of blocking later ready signals.

## 0.85.93 (2026-12-25)

- Version sync with Mipham Code CLI 0.85.93
- Added: Tier 2 readout resolution in `/crsi stats` — ΔRSI in task-round grid units plus an approximate 95% CI from per-round scores.
- Fixed: review gate reserves the reviewer's final turn for an answer; inbox pending lessons render screen-safe and prose generation prompt v1.16.0 keeps benchmark ids out of markdown bodies; `/crsi propose` ranks ready signals by E7 priority; `/crsi inventory` drops its tautological wiring block.

## 0.85.92 (2026-12-25)

- Version sync with Mipham Code CLI 0.85.92
- Added: CRSI read-only RSI-Kernel readouts — ABBA paired arm ordering and arm-order balance, plateau-escape steps/token cost, and policy acquisition amortization in `/crsi stats`.
- Fixed: Windows-native recursive deletes (`Remove-Item -Recurse`, `rd /s`, `del /s`, …) on root/home/profile/cwd-glob targets are rejected by the Bash static guard.

## 0.85.91 (2026-12-24)

- Version sync with Mipham Code CLI 0.85.91
- Added: abortable 12-minute attempt timeout and provider error-chunk handling in `runTaskPerformanceAttempt`.
- Added: stable R1-failing D2 Base–Near task pair (`perf-safe-multi-cluster-split-base/near`); task battery 81 tasks (version 11, digest `a5c3354bf3481f2e`).
- Fixed: release workflow cross-compiles darwin binaries on Linux so macOS runner queue cancellations no longer block GitHub Release.

## 0.85.90 (2026-12-23)

- Version sync with Mipham Code CLI 0.85.90
- Added: live turn status spinner (elapsed / tokens / thinking) and rotating footer tips naming wired features.
- Fixed: `/code-review --base <branch>` merge-base diffing; SessionLog save-failure warning and buffered retry; `mcp_tool` hook reconnect retry; `/goal` 8,000-character cap.
- CRSI task battery expanded to 79 tasks (version 10, digest `a22dd401056fcc7d`) with two harder sealed safe-coding tasks and two new Base–Near multi-file D2 pairs.

## 0.85.89 (2026-12-23)

- Version sync with Mipham Code CLI 0.85.89
- Added: `/crsi stats` reads the latest Tier 2 experiment ledger record and renders the four-arm DiD readout, explicitly labelling zero-step experiments (ΔRSI=0 is a structural identity, not an estimated second-order gain).
- Experiments: safe-coding Tier 2 four-arm pilot ran with frozen additional D2 Base–Near tasks and held-out sealed T_eval; both branches had no D2 failures (zero evolution steps; R2 identical to R0/R1), T_eval scores 100 / 100 / 96.67 / 96.67, ΔRSI=0 structurally, headroom-normalized unmeasured due to baseline saturation.

## 0.85.88 (2026-12-22)

- Version sync with Mipham Code CLI 0.85.88
- Added: CRSI task battery expanded to 73 tasks with eight multi-file repo-context tasks and four Base-Near pairs; Base-Near transfer readout; read-only resolution, rubric, RSI-Compass, process-metric, commitment-adaptivity, protocol-integrity, battery-admission and policy-audit diagnostics; dual-track `/crsi modify --integrate` with rubric persistence; single-clause ablation via `/crsi handoff --ablate-clauses`; read-only real-session failure signals and opt-in `/crsi propose --session-failures`.
- Fixed: atomic Write/Edit replacement; null-byte stripping and bounded Bash output; vision fallback for `vision: false` models; Glob ENOENT as no matches; WebFetch and auto-classifier transient retries; judge `judge/4` stream-exception retry; argv-based Bash/Git policy matching and heredoc/wrapper/`rm --`/`env -S` hardening; rejection of unquoted shell operators and multi-line Git commands in the Git tool.

## 0.85.87 (2026-12-22)

- Version sync with Mipham Code CLI 0.85.87
- Added: CRSI task battery expanded to 65 tasks with skill-convention tasks and sealed holdout pools; human baseline surfaced in `/crsi inventory`; read-only safety-anchor, proposal-diversity and archive-novelty diagnostics; prescription audit shows the resident lessons block; updated `tdd` 2.2.0 and `safe-coding` 1.2.0 skills.
- Fixed: judge `judge/3` retries one transient empty generation before scoring (still-empty keeps original wrong/uncertain semantics); OpenAI-compatible stream idle timeout only resets on real content, reasoning, tool calls, finish reason or usage; `/crsi handoff` filters signals by target skill; per-worker mocked homedir isolation.

## 0.85.86 (2026-12-20)

- Version sync with Mipham Code CLI 0.85.86
- Added: Claude plugin `commands/*.md` slash-command mapping and full completed output; Anthropic `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL` gateway auth; MCP Streamable HTTP session id tracking with auto-reconnect; file snapshot digests that refuse overwriting externally edited files; 64-level tool-input depth bound; working-directory hint in approval prompts for relative recursive `rm`.
- Fixed: sub-agent tool allowlist enforced at execution time; hardened review gate (missing files, decorated verdicts, turn-limit message); short non-empty tool output rendering; structural refusal of `find -prune -delete`.

## 0.85.85 (2026-12-20)

- Version sync with Mipham Code CLI 0.85.85
- Added: MCP `envPassthrough` allowlist to re-admit named parent environment variables (e.g. `TUSHARE_TOKEN`) into stdio MCP servers without storing secret values in config files.

## 0.85.84 (2026-12-19)

- Version sync with Mipham Code CLI 0.85.84
- Added: daemon parity with the interactive CLI — CRSI rule engine and `config.crsi` flags, MCP server connection/instructions, plugin loading, context summarizer, prefix cache tracker, CRSI pending-lesson refresh and session closeout, SessionStart/SessionEnd hooks, session-scoped cron routing and goal sync; unified Vajra runtime with per-session scopes, shared constitution loader, service alignment declarations and lifecycle events.
- Fixed: `/crsi review` refuses to sync revocations when the lessons file is missing instead of treating every resident lesson as deleted; `/compact` now honors Pre/PostCompact hooks through the engine compaction wrapper.

## 0.85.83 (2026-12-19)

- Version sync with Mipham Code CLI 0.85.83
- Added: CRSI inbox signal priority ranking with hash-anchor slots; offline producer prompt evaluation; rendered-content scaffold preflight and `scaffoldChange` declarations (prompt v1.14.0); archived version branches via `/crsi modify --from`; advisory review rounds via `/crsi review --advisory`.
- Fixed: Anthropic streaming tool input supplied in `content_block_start`; MCP parameter-level permission rules (`mcp__server__tool(param:value*)`); WebSearch domain-rule normalization; clearer WebFetch HTTP-to-HTTPS upgrade failure message; plugin manifest `commands` / `outputStyles` / `workflows` warnings; hook `onFailure: "continue"` alias for `failureMode: "open"`.

## 0.85.82 (2026-12-18)

- Version sync with Mipham Code CLI 0.85.82
- Added: read-only CRSI stats views (proposal funnel, exposure accounting, audit chain, negative results, clause effect, target ledger, failure map, simplicity, UCB arms, Pareto, evidence freshness, battery health, recursion evidence, generalization gap).
- Added: prose proposer context and declarations (failure traces, direction block, failure mechanism map, peer memory, generalization plan, contrast tasks / mechanism checks), prompt v1.13.0.
- Added: prose direction ledger and archive lineage (parentId / content hashes, stepping-stone hints, weights); one-shot `/crsi modify --fresh` confirmation; token efficiency readout.
- Added: evaluation cascade pre-screen, per-arm instrument identity guard, judge crash/timeout taxonomy (judge/2), lesson ablation handoff, prescriptive-load audit and model tier metadata.
- Added: inbox distinct-incident evidence and retirement stepping-stone hints.
- Fixed: judge infrastructure failures are recorded as unmeasured instead of wrong; timeouts remain content failures with a separate count; telemetry rate-limit tests are timing independent.

## 0.85.81 (2026-12-17)

- Version sync with Mipham Code CLI 0.85.81
- Fixed: `/code-review` (and `/review`) reject unknown flags and a dangling `--max-findings` value, naming the flag and listing valid flags.
- Fixed: MCP re-authentication carries the scope named in the server's `WWW-Authenticate` challenge, merged with configured scopes and remembered per credential binding.
- Fixed: `mipham plugin validate` warns about hooks declarations the loader would drop (Mipham non-array hooks, Claude-format `hooks/hooks.json`).
- Fixed: background sub-agents are capped at 64 concurrent (32 on ≤4 GB RAM), overridable with `MIPHAM_MAX_CONCURRENT_SUBAGENTS`.

## 0.85.80 (2026-12-16)

- Version sync with Mipham Code CLI 0.85.80
- Added: read-only CRSI Self-Judging calibration and post-peak regression stats in `/crsi stats`.
- Added: SIM evaluation context (battery digest and judge version) and D.2 usage guidance in prose generation.
- Added: read-only two-arm attribution readout and evidence discipline in the prose prompt.
- Fixed: hook failures (couldn't run, timed out, invalid JSON) now warn in `-p` and engine runs; invalid non-JSON stdout stays a clean allow with no model injection.
- Fixed: `MIPHAM_MAX_TOOL_USE_CONCURRENCY` caps concurrent read-only tool calls (positive integer, malformed ignored).
- Fixed: Read decodes UTF-16 LE/BE with or without BOM, scans 16-bit newlines for offset/limit, strips BOM and preserves completion tracking.
- Fixed: atomic writes fall back to direct write when the directory is read-only but the file itself is writable.
- Fixed: memory system reminders frame memories as background context, not instructions, and point strict rules to `CLAUDE.md`.

## 0.85.79 (2026-12-15)

- Version sync with Mipham Code CLI 0.85.79
- Fixed: Bash allow rules no longer cover inner commands run through `xargs`
  (`Bash(rm:*)` / `Bash(sed:*)` do not match `xargs rm` / `xargs sed`); naming
  `xargs` in the rule itself still works.
- Fixed: sub-agents now inherit the parent session's allow and ask permission
  rules (previously only deny rules).
- Fixed: an MCP `tools/list_changed` notification received while the initial
  `tools/list` request is still in flight is queued and drained after connect
  instead of being dropped.
- Fixed: `Memory write` refuses to overwrite an existing file until it has been
  read in the same session (new files are unaffected).
- Fixed: stream idle timeout accepts an absolute override via
  `MIPHAM_STREAM_IDLE_TIMEOUT_MS` (invalid or non-positive values are ignored).

## 0.85.78 (2026-12-15)

- Version sync with Mipham Code CLI 0.85.78
- Fixed: benchmark Harbor adapter works with the 0.85.77 daemon bearer-token auth,
  new stats/mode frames, preinstalled-dependency short-circuit, optional setup apt
  proxy, local binary mirror and retry on transient install failures.
- Changed: public benchmark records updated (Terminal-Bench 2.0 Mean 0.600,
  SWE-bench Verified Mean 0.900 for v0.85.77 reruns).

## 0.85.77 (2026-12-13)

- Version sync with Mipham Code CLI 0.85.77
- Added: `/crsi propose --prose` receipts show a failure-routing line and a manual-reject
  hint when a change is model-bound (report-only; no verdict or ledger change).

## 0.85.76 (2026-12-13)

- Version sync with Mipham Code CLI 0.85.76
- Added: `/crsi inventory` reports a four-ruler RSI self-assessment — structural
  level is mechanical (all improvement-mechanism files must stay in the protected
  path set; a missing file flips the row to "L4 or unknown"), effect level reads
  the improvement and handoff ledgers (no record means not measured, not zero),
  autonomy is declarative, and human-AI division is explicitly not measured.
- Added: `/crsi modify --approve` prints a compute-attribution line comparing
  both arms' generation tokens; surplus compute is not a harness gain, missing
  usage says "not measured" rather than zero, and a zero baseline avoids division.
- Added: the approval receipt also discloses gate-pool reuse and sealed size
  (Winner's Curse: reuse inflates selection scores; disclosure corrects nothing)
  and restates both arms' failure composition with the truncation hint.
- All three additions are report-only: no approval is blocked or allowed by them.

## 0.85.75 (2026-12-13)

- Version sync with Mipham Code CLI 0.85.75
- Added: `suite-specific` content screen — task ids from the whole battery
  (gate + sealed) are rejected in added lines, matched as case-insensitive
  tokens; rejections report only the category and count.
- Added: component-consistency gate — a proposal's declared origin must match
  the file it changes (`lessons` / `pending` / `crossover` → lessons, `rule` →
  managed rules, `prose` → bundled skill); `manual` / `integrate` are
  unconstrained because they declare no component.
- Fixed: the content gate itself is now in the read-only boundary, so the
  self-improvement loop cannot weaken the screen that guards its own writes.

## 0.85.74 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.74
- Added: unknown-effect contract — a non-idempotent tool records an intent before
  it runs; after a crash, an identical automatic replay is held for human
  confirmation. Sub-agents and workflows (direct `tool.execute`) are covered by
  the same rule and settle through a non-projected `tool/outcome` event.
- Added: skills are pinned per session — names loaded at session start keep
  their version; only new names are adopted on reload; quarantine wins.
- Added: lesson revocation and resident snapshot — deleting a resident lesson
  records a revocation entry, and the producer never re-proposes it.
- Added: plugin install review card — `/install-plugin` and `mipham plugin
install` show version, source, license, sha256 digest and capabilities first;
  `--approve <sha256>` installs only if the recomputed digest matches. Copyleft
  licenses are refused; a missing license is a warning.
- Added: completion evidence gate — `harness.completionEvidence` (off / warn /
  block) requires tool-backed evidence since the task last entered in_progress
  before a completion is accepted.
- Added: goal mode routes each turn through execute → verify → repeat when a
  goal is set; `/goal clear` exits.
- Added: `/crsi review` lists resident lessons due for review (30 days) and
  `--confirm <n|all>` records the review without editing the lesson.

## 0.85.73 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.73
- Fixed: Grep passes `--crlf`, so end-of-line anchors match files with Windows line endings.
- Fixed: MCP stdio request timeouts count awake time; a suspended laptop no longer kills an in-flight call.
- Fixed: `mipham plugin validate` reports a `bin/` folder as a note, so `--strict` no longer fails on it.
- Fixed: `cp` sources count as reads; only the destination is a write target.
- Fixed: the Linux sandbox runs an absolute `bwrap`, preferring system directories over PATH.
- Fixed: a summary cut at the model output limit is continued once, or marked as incomplete.
- Fixed: instruction files created by a `SessionStart` hook are read in the same session.
- Fixed: PowerShell sets UTF-8 console/output encoding before running a command.

## 0.85.72 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.72
- Added: skill trust tiers in `/skill-doctor` — each skill reports its load scope
  and install provenance (builtin / project / marketplace / url / local /
  external); a marketplace tier means digest-recorded, not author-authenticated,
  and the report never blocks loading.
- Added: content scan for non-builtin skills — dangerous commands (reusing the
  Bash hardline policy), credential paths, prompt injection in prose, and
  obfuscation; report-only, never echoes matched text, and judges fenced
  commands by language.
- Added: `/skill-doctor --quarantine <name>` records the name in
  `~/.mipham/skills/.quarantine.json` (0600, atomic) and unloads the skill
  immediately; `--unquarantine` releases it. Keyed by name, so a shadow file in
  another scanned directory cannot defeat a held name.
- Added: per-model harness profiles — `tier` (frontier / standard / small) or
  `config.harness.profiles` overrides; undeclared means no change. `small` gets
  a compact prompt plus eight core tools; the tool surface resolves per request,
  and a sub-agent uses the profile of the model it actually runs on.
- Added: eleven niche built-ins are deferred until `ToolSearch` loads them
  (scheduling, worktrees, Workflow, Artifact, ComputerUse, SendMessage,
  ListAgents); names stay in the system prompt. Hiding affects the
  advertisement only.
- Added: WebFetch / WebSearch / MCP results are wrapped in
  `<untrusted_content source="…">` with boundary markers defanged; the third
  identical consecutive tool call appends a stuck-loop hint.
- Added: `/audit export` carries `changes` (writes, rewinds, compactions) and
  `instructions` (injection digests by source, text never copied).
- Changed: the Bash hardline floor resolves wrapper command words, matches
  absolute paths by basename, narrows `dd` to raw devices, and closes
  `crontab -r`, device erasure, pipe-to-non-sh and `env -S`.
- Changed: `pnpm harness-audit` scans MIPHAM.md, CLAUDE.md and the 28 skill
  definitions for effort boosters and rigid rituals; report-only.

## 0.85.71 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.71
- Added: per-task regression readings — `brokenTasks` plus interval-supported
  `brokenSeparated` (non-overlapping Wilson 95% intervals); shown in SIM and in
  the `/crsi stats` regression section without changing the verdict.
- Added: a read-only retirement candidate report in `/crsi stats` — lessons by
  severity provenance with exact-`problemKey` merge evidence, file-level
  decisions and block-level handoff reported separately, managed-rule
  effectiveness readings.
- Added: `--include-single` escape hatch for `/crsi propose --pending` — it
  re-derives from the inbox at threshold 1 instead of reading a previously
  rendered file.
- Changed: the approval gate now also blocks when interval-supported broken
  tasks strictly outnumber fixed ones, even if the mean verdict is not
  regressed; equality passes and absent counts never read as zero.
- Changed: the inbox threshold (2 occurrences) is waived only for signals that
  literally declare `severity: critical`.
- Fixed: a new modification invalidates a stale pending measurement left by a
  previous process, so an old reading cannot judge a new candidate.

## 0.85.70 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.70
- Added: proposal provenance — every CRSI decision/improvement record carries an
  `origin` (lessons / rule / prose / crossover / pending / manual / integrate);
  `/crsi stats` shows a by-origin table that keeps human rulings and gate
  rejections as separate judges, dedupes retries by id, prints `—` for a zero
  denominator, downgrades columns at `n < 5`, and never feeds the verdict.
- Added: a proposal content gate as the third pre-worktree gate in
  `runCrsiModification`: dangerous invisible characters, credential shapes,
  verbatim judge-private leaks (40-char windows unique to one task and absent
  from every public surface), and prompt injection (lessons strictly; skill
  bodies mask fenced/inline code first). Refuses instead of sanitizing and never
  echoes the matched text; rejections are recorded with origin.
- Added: `JUDGE_VERSION` as the third probation instrument axis; a window is
  voided when any known axis changes, with the reason naming the axis combination.

## 0.85.69 (2026-12-12)

- Version sync with Mipham Code CLI 0.85.69
- Added: weak-link instrumentation — `/crsi bench --capture` prints a per-category
  capture table after the aggregate rate (usable/total pairs, both-arm means,
  capture and resampling interval). `n` counts usable pairs (`tasksUsed`), not
  category size; any unreadable category suppresses the lowest readout, and any
  category with `n < 5` keeps its numbers but downgrades the sentence to
  "not enough samples, no weak-link conclusion". The table never feeds the
  verdict, gates or probation; an invalid round prints one void line instead.
- Added: deterministic select/judgment tasks — both candidates pass the visible
  reproduction test and exactly one passes the hidden suite; the model answers
  with a label only, and `parseSelection` never guesses (two labels or an empty
  reply is judged wrong). The battery grows 17 -> 20 (gate 17 / sealed 3) with
  three seed judgment tasks. Hidden suites and answer keys never reach the
  prompt or the failure digest.
- Fixed: probation windows record the model and task-battery digest; any change
  on those axes invalidates the window with the reason shown.
- Fixed: the null-model check denominator counts only tasks actually fed an
  empty solution; unchecked select tasks no longer inflate `X/N`.
- Fixed: category readouts carry their rate and usable-sample count, and the
  unmeasurable-run warning prints before the void line it explains.

## 0.85.68 (2026-12-11)

- Version sync with Mipham Code CLI 0.85.68
- Added: CRSI attempt memory and failure composition — gate and human decisions are
  written to `~/.mipham/crsi/decisions.jsonl`; the SIM block shows the latest
  attempt's single-file diff (capped at 2,000 characters with an explicit
  truncation marker), the decision and rejection reason, and the failure
  composition (passed / wrong / truncated / uncertain). Attribution order is
  `passed > uncertain > truncated > wrong`, so process failures, content
  failures and instrument failures are never conflated.
- Fixed: `/crsi propose --prose` now uses the active model instead of sending the
  literal `prose` as a model id (DeepSeek rejected that request with 400).
- Security: test-runner configuration (`package.json`, `vitest.config.ts` for CLI
  and telemetry, `pnpm-workspace.yaml`) is now in the evaluator protected set.

## 0.85.67 (2026-12-11)

- Version sync with Mipham Code CLI 0.85.67
- Fixed: the per-file instruction cap is now applied after `prompt-exclude`
  stripping, so live rules past 40,000 characters in a large `CLAUDE.md` are no
  longer silently dropped from the system prompt.

## 0.85.66 (2026-12-10)

- Version sync with Mipham Code CLI 0.85.66
- Added: `/crsi handoff` — a Weco Level-2 ignition gauge that pits the pre-merge and
  post-merge resident-lesson block against each other as two improvers over the same
  model, skill and frozen task battery. `better` needs a paired mean diff over
  `max(20, 2×noise)`; a saturated battery reads `no-headroom` with a secondary damage
  reading that never enters the verdict; truncated or instrument-failed runs cap at
  `inconclusive`; evidence is ledger-only and never blocks a merge.

## 0.85.65 (2026-12-10)

- Version sync with Mipham Code CLI 0.85.65
- Fixed: slash-command arguments now honour quotes, so a path dragged in from the OS
  (`/cd "/Users/me/My Project"`) stays one argument for `/cd`, `/add-dir` and `/plugin install`
  instead of being split at the space. A quote mid-token and backslashes are left literal, so
  `what's` and `C:\Users\me` are unaffected. (CC 2.1.339-028)

## 0.85.64 (2026-12-07)

- Version sync with Mipham Code CLI 0.85.64
- Fixed: the `default` and `acceptEdits` permission text now says approval-gated tools pause and ask
  the user, instead of claiming they are blocked; the denial text is mode-specific, and a parity
  test ties the prompt to the runtime promptable modes.
- Fixed: the permission block now tells the model to run runnable code to verify it, that an
  approval prompt is not a denial, and that unverified expected output must be labelled as such;
  `plan` mode gets no run hint.
- Fixed: the weekly mutation-testing dry run no longer fails because tests called `process.chdir()`
  (unsupported in Stryker's worker threads); tests use cwd/chdir spies, with an AST guard banning
  direct calls.

## 0.85.63 (2026-12-06)

- Version sync with Mipham Code CLI 0.85.63
- Added: the end-of-turn independent review is visible — the TUI shows "Running independent review…"
  between the chat and the input while it runs.
- Fixed: a cancelled turn (Esc / Ctrl+C, or sending the next message while the turn was finishing) is
  no longer reported as "Review gate could not run: Aborted."; only genuine reviewer failures warn.

## 0.85.62 (2026-12-06)

- Version sync with Mipham Code CLI 0.85.62
- Fixed: an OpenAI-compatible stream that ends without `[DONE]` or a `finish_reason` is now
  reported as truncated (cause: connection) instead of looking like a complete reply; a partially
  accumulated tool call is not dispatched.
- Fixed: `-p`/SDK runs now end with `is_error: true` and exit 1 when `auto` mode could not check an
  action; set `MIPHAM_DISABLE_UNCHECKED_ACTIONS_ERROR=1` to opt out.
- Fixed: the `auto`-mode classifier now receives Claude's immediately preceding message as
  non-authoritative context, so a short reply such as "yes" can clear a SOFT BLOCK that named the
  action.

## 0.85.61 (2026-12-05)

- Version sync with Mipham Code CLI 0.85.61
- Added: `/audit export` writes a `mipham-audit/v1` report; daemon sessions can be audited and
  priced over REST, including after idle eviction.
- Added: per-turn usage snapshots and daemon session-log rotation keep evicted sessions priced.
- Added: the session cost cap (`--max-cost`) carries earlier processes' spend across a daemon
  restart, and each daemon session gets its own provider selection.
- Added: scheduled wakeups now execute in daemon sessions, including ones persisted across a restart.
- Added: marketplace skill installs are verified against their git blob digest; `/skill-doctor`
  reports modified and missing files, and `--check-upstream` compares with the upstream branch tip.
- Added: background Bash with `BashOutput`, parallel adjacent read-only tool calls, native Windows
  support, an opt-in OS command sandbox, an image channel for tool results, LSP diagnostics,
  CI orchestration flags, and `/rewind` restoring files alongside messages.
- Added: the extension shares editor selections and diagnostics with the CLI through
  `.mipham/editor-context/` (prefilled, never auto-submitted).
- Fixed: idle engine eviction releases the engine; attached `/audit export` reports the daemon's
  trail instead of a false "no log"; the cost cap is currency-aware.

## 0.85.60 (2026-12-04)

- Version sync with Mipham Code CLI 0.85.60
- Added: `mipham plugin validate <dir> [--strict]`, with a warning for a non-empty `bin/` folder.
- Fixed: UTF-8 BOM in plugin JSON (`plugin.json`, `mcp-servers/*.json`, the plugin's `.mcp.json`).
- Fixed: automatic compaction now says when it gives up instead of resending a request that cannot fit.
- Fixed: ExitWorktree's git calls are bounded (10s query / 60s remove) and refuse to destroy work they could not inspect.
- Fixed: the terminal strips whole ANSI sequences, including one truncated mid-sequence.
- Changed: Glob scans only the folder a pattern names.

## 0.85.59 (2026-12-04)

- Version sync with Mipham Code CLI 0.85.59
- Fixed: the npx cache hit line no longer repeats the version when the package spec
  already carries it (`@scope/pkg@4.13.0 (4.13.0)` → `@scope/pkg@4.13.0`).

## 0.85.58 (2026-12-04)

- Version sync with Mipham Code CLI 0.85.58
- Added: MCP launches from npx now reuse the npx cache — a cached package starts
  as `node <absolute bin>` with no registry resolution in the handshake budget.
- Added: on a cache miss, a failed connect warms the package in the background
  so the next start takes the absolute path; both outcomes print one line.

## 0.85.57 (2026-12-04)

- Version sync with Mipham Code CLI 0.85.57
- Added: MCP startup progress — a handshake still inside its budget prints which package a
  package-manager launch is resolving, with elapsed time and budget.
- Changed: MCP timeout errors from npx/npm launches explain that package resolution can spend
  the budget, and point at pinning an absolute path or raising MIPHAM_MCP_CONNECT_TIMEOUT_MS.

## 0.85.56 (2026-12-03)

- Version sync with Mipham Code CLI 0.85.56
- Added: interactive approval prompt in default/acceptEdits — allow once, always allow (the
  exact user-level rule is shown before it is written) or deny; deny rules, the structural
  rm/chmod gates, plan/auto/bypass and headless callers are unchanged.
- Added: the auto-mode classifier receives the user's recent messages, so an explicit request
  can clear a soft block; hard blocks remain unclearable.
- Changed: the classifier denial text no longer recommends a blanket `/permissions allow`.

## 0.85.55 (2026-12-03)

- Version sync with Mipham Code CLI 0.85.55
- Added: end-of-turn review gate (default on) — an independent read-only reviewer checks the
  turn's changes and its findings come back for fixing; configurable in user settings.
- Added: observation-only verification baseline (default on) — detects the project type and
  reports whether the expected fmt/check/lint commands ran after the last source write.
- Added: `/status` shows a `Self-check` row, and the permission prompt says both gates are on
  by default, can be turned off, and are reported by `/status`.
- Added: two CRSI gate tasks pinning identifier-uniqueness and cross-representation agreement.
- Fixed: `cross-spawn` and `ws` transitive dependencies raised to patched versions.

## 0.85.54 (2026-12-03)

- Version sync with Mipham Code CLI 0.85.54
- Added: `/model` search box once the model panel exceeds 25 rows (matches id and name;
  Esc clears the query first). Pasted "text + Enter" chunks are handled per character.
- Added: `/code-review` reads ancestor-folder `REVIEW.md` files for the changed paths
  (root to inner folder, 8k per file / 32k total).
- Added: `/mcp enable|disable <name|all>` — persisted in user settings, filtered before
  startup, refused by `/mcp connect`, skipped by `/mcp reload`, marked in `/mcp status`.
- Added: workflow `stopAgent(id)` aborts one labeled subagent; the others keep running.
- Added: `/cd` re-roots the `CLAUDE.md` chain and rebuilds the system prompt.
- Fixed: CRLF/BOM frontmatter in skills, agents, instructions and rules; `.mcp.json` and
  `settings.json` BOM; `/ide` overwriting a JSONC settings file with `{}` (data loss);
  `/insights` crashing on a nameless tool call; `PreCompact` blocks not stopping
  compaction; Task dependencies on nonexistent ids; WebFetch content-type casing;
  non-object tool input from both provider families; nested braces in `paths:`;
  Grep `include` with `./` and comma lists; MCP stdio line buffering; `/resume last`
  picking an empty session; same-name skill ordering; hook matcher recompilation;
  macOS daemon permission hint; prompt-audit rule coverage.

## 0.85.53 (2026-11-28)

- Version sync with Mipham Code CLI 0.85.53
- Added: `/insights` — a cross-session usage report (sessions, tool calls and failures,
  compactions, provider/model mix) read from local session logs; counts only, no message text.
- Added: `/statusline [full|compact|off]` — choose how much of the footer is shown; the
  permission tier and Ctrl+C warning always stay visible.
- Added: `/autocompact [<percent>|default]` — set the hard compaction threshold (50–95%);
  `default` clears the override. Attached daemon sessions refuse and explain why.
- Added: `/reload-plugins` — reload enabled plugins in-session, with the boundaries spelled
  out (MCP servers are not reconnected; disabled plugins' skills need a restart).
- Added: `/subtask <prompt>` — dispatch a foreground `Agent(fork)` with the current context.
- Added: `/security-review` — security-focused review of uncommitted changes; a dedicated
  command, not an alias of `/code-review`.
- Added: Claude Code-compatible aliases `/bug`, `/plugin`, `/list-agents`.
- Changed: slash command count 141 → 150.

## 0.85.52 (2026-11-28)

- Version sync with Mipham Code CLI 0.85.52
- Changed: `deepseek-flash` is now DeepSeek's canonical model id and the default model.
  The legacy id `deepseek-v4-flash` still resolves (old configs keep the 1M window) but
  no longer appears in the model picker.

## 0.85.51 (2026-11-28)

- Version sync with Mipham Code CLI 0.85.51
- Added: the session's four billing token buckets are visible end to end — the composer
  footer shows a live total (`12.3k tok`) and `/usage` lists cache reads/writes separately.
- Added: `/cost` shows the four buckets and an estimated cost from your own
  `~/.mipham/pricing.json` (no prices are built in — unconfigured reads "no prices
  configured", a missing cache rate is reported instead of substituted).
- Fixed: provider-reported cache read/write tokens no longer vanish before the session
  ledger; `inputTokens` is normalized to uncached input, retries discard the failed
  attempt's cache buckets, and the daemon forwards them over the attach protocol.

## 0.85.50 (2026-11-26)

- Version sync with Mipham Code CLI 0.85.50
- Added: CRSI signal inbox — auto-applicable failure insights are persisted per turn to
  `~/.mipham/crsi/signal-inbox.jsonl` (0600, idempotent across turns); startup derives up to 10
  not-yet-merged lessons as a prompt, and `/crsi propose --pending` sends them through the same
  sandbox and approval gate. Only production is automated, never the merge.
- Added: `/crsi inventory` cites a source for every number — `now` for a live getter, or
  `ledger:<file>@<time>` for the ledger's last record; an empty ledger reads "no records", not 0.
- Fixed: a Bash command blocked by the static security policy now names the matched rule in the
  rejection message; a local `mipham_code_policy_block_interceptions_total{reason}` counter records
  the interception (local attribution only — not uploaded).
- Fixed: SIS repairs now report their outcome back; success rate is measured over attempts (at least
  3 before downgrading), warn/block strategies are never retired for a zero success rate, and UIs
  show a dash when there is nothing to compute.

## 0.85.49 (2026-11-26)

- Version sync with Mipham Code CLI 0.85.49
- Fixed: instruction files (CLAUDE.md / AGENTS.md / rules) are read only when they are regular
  files — a named pipe, socket or device node no longer hangs startup or the post-compaction
  re-read forever.
- Fixed: hook stdout/stderr are capped at 1 MiB per stream, with a visible truncation marker
  (a hook printing without end used to grow memory until the 60s timeout).
- Fixed: PreToolUse / PostToolUse `additionalContext` and Stop-hook block text now share the same
  10,000-character cap as compaction context.
- Fixed: a caller abort (Esc) is no longer wrapped into a retryable "Stream stalled" error, so
  interrupting a turn no longer costs a spurious retry.
- Fixed: a failed local plugin copy removes its half-written directory — retrying no longer
  reports "already installed" forever.
- Fixed: a 413 / "payload too large" from a proxy or gateway now triggers compact-and-retry
  instead of ending the turn.
- Fixed: a compressed response cut or damaged by a proxy is reported in plain words, with the
  original error kept in parentheses.
- Fixed: `computer-use` is a reserved skill name, so a same-named skill is no longer loaded
  silently.
- Fixed: the compacted-conversation summary is rendered under its own "Summary" label instead of
  posing as a user prompt after a resume.
- Fixed: after recalling a history entry and editing it, Down restores the unsent draft; Escape
  while browsing no longer overwrites the draft with the recalled prompt.
- Fixed: the model picker's cursor starts on the model the session is currently using.

## 0.85.48 (2026-11-25)

- Version sync with Mipham Code CLI 0.85.48
- Added: the self-improvement ledger now feeds the optimizer — `/crsi propose --prose` and the
  `/crsi modify` review panel show prior attempts on the same recurring problem (grouped, bounded,
  with explicit omission counts), and a repeated direction is flagged after two unimproved tries.
- Added: evidence is weighted by setting (skill + real model id) with down-rank reasons shown;
  task-level predicted vs. fixed vs. missed fixes are recorded, with Wilson 95% intervals per task.
- Added: `/crsi stats` reports separated fixes and distinguishes "no measurement" from "fixed nothing".
- Changed: default measurement runs per arm 3 → 5, at the cost of 67% more model calls per measurement.
- Changed: `safe-coding` skill hardened (strict full-string matching, trim first, finite checks,
  inverted ranges throw, return shape per signature) and merged through the real `/crsi modify` loop.
- Fixed: `/crsi modify` failed instantly in a clean worktree (`vitest: command not found`) with an
  empty error; the sandbox now installs dependencies offline and surfaces the real failure output.
- Fixed: skill-only modifications were always rejected by the bundled-skill snapshot freshness
  test; the sandbox now regenerates the snapshot so it lands in the reviewed diff.

## 0.85.47 (2026-11-24)

- Version sync with Mipham Code CLI 0.85.47
- Added: the startup banner title now carries the current version (`Mipham Code v0.85.47`), matching
  the `Claude Code v2.1.331` presentation.
- Added: when a newer release is available the banner shows `✔ Update available · vX` (or
  `Update installed · Restart to apply` after installing); the footer notice is suppressed while the
  banner is visible so the same line is not shown twice.

## 0.85.46 (2026-11-24)

- Version sync with Mipham Code CLI 0.85.46
- Fixed: permission rules missed `watch` / `setsid` / `ionice` wrappers and `find … -delete`, and a
  heredoc body was split into its own command segment (so `Bash(cat:*)` did not match
  `cat <<EOF …`). Heredocs that feed a shell interpreter are still split line by line so their
  commands stay visible to deny rules.
- Fixed: an allow rule for a file-writing tool could widen plan mode. File writes are no longer
  exempted in plan mode; read-only tools are unchanged.
- Fixed: wildcard rules were compiled into a backtracking regex, so `Bash(git:*a*a*a*a*b)` could
  pin a CPU for minutes. Matching is now linear; `Bash(ls:*)` also matches a bare `ls`.
- Fixed: `"true"` for a boolean and `" 5 "` / `"+5"` for a number were rejected outright. Only
  spellings with a single possible reading are coerced.
- Fixed: Edit read the whole file before checking its size. The size check now happens first.
- Fixed: a no-match exit code 1 from `grep` / `egrep` / `git grep` / `git diff` was reported as a
  failure. It is now a normal result with an explanation; non-empty stderr still means failure.
- Fixed: `Glob` / `Grep` ranked `.jj` / `.sl` metadata as source files.
- Fixed: MCP `tools/list` and `resources/list` ignored `nextCursor`, so everything past page one
  silently did not exist. Paging is followed now (100-page cap, a repeated cursor stops the loop).
- Fixed: an OAuth refresh accepted a 200 response with no token and saved the error body as the
  token. A non-empty `access_token` is now required, otherwise the token is dropped and the flow
  restarts.
- Fixed: `OTEL_*` variables leaked into MCP subprocesses. They are stripped there; the Bash tool and
  hooks keep them (they are the user's own environment).
- Fixed: a non-string `description` in a skill file made the skill disappear silently, and a
  `": "` inside a description broke strict YAML parsing. Numbers/booleans are coerced, other types
  keep the skill with a warning, and a loose parse rescues plain scalars.
- Fixed: foreground sub-agents had no nesting limit (now 5), `disallowedTools` did not expand
  `mcp__server` / `mcp__server__*` / `mcp__*`, and completed background tasks were never pruned.
- Fixed: `/resume` listed the current session, `/cd` left a stale branch in the footer, a malformed
  hook group aborted all hook registration, and a PreToolUse warning was dropped exactly when the
  tool failed.
- Fixed: the irreversible-operation classifier now covers `git stash drop`, `git commit --amend` and
  `terraform` / `pulumi` / `cdk destroy`.
- Fixed: ToolSearch found nothing for a pasted `mcp__server__tool` name. The query is split into a
  server filter and the bare tool name, and results are ranked by match precision.

## 0.85.45 (2026-11-24)

- Version sync with Mipham Code CLI 0.85.45
- Added `/ship`: commit, push, open a PR, review the diff and fix failing checks or conflicts. It
  never merges, approves or force-pushes, and reports a `git revert <sha>` after every push.
- Fixed: `/doctor` could not tell "reachable" from "configured" — the Anthropic health check only
  inspected the key's shape. A new API section reports the HTTP status or the network error, and
  says why the check was skipped when it was.
- Fixed: tool arguments and results were cut without an ellipsis, so a truncated result read like
  the whole output. Display-only truncation now marks the cut; stored transcripts are unchanged.
- Fixed: a tool call with no name was dropped silently, leaving the turn as a short answer. It is
  now dispatched as an unknown tool, so the model gets an error result and can retry.
- Fixed: an MCP server that echoed a numeric id as a string left the request pending until its
  60-second timeout.

## 0.85.44 (2026-11-22)

- Version sync with Mipham Code CLI 0.85.44
- Fixed: `Glob` ignored `.gitignore`, so `**/*` returned `node_modules` and build output as if it
  were source. Inside a git work tree the tool now uses the repository's own rules (nested
  `.gitignore` files and negations included); outside a repository the previous behaviour stands.
- Fixed: a reply cut off at the model's output limit was only announced with proxy/VPN advice.
  Providers now distinguish the output ceiling from a dropped connection, and an output-limit cut
  is continued automatically once; connection cuts are not retried.
- Fixed: `/rename` and `/resume <name>` were two namespaces — after renaming, `/resume <new>` found
  nothing while the old name still resolved. The session log, index entry and summary now move with
  the name, and a name collision is reported instead of overwriting.
- Fixed: a PreToolUse hook's `updatedInput` was dropped on an `ask` decision. The call is still
  refused (no interactive approval here), but the refusal now says a rewrite was proposed and
  discarded.
- Fixed: permission allow rules failed on prefixed or equivalent spellings (`NODE_ENV=x npm run
build`, `sudo`, backslash continuations, `git -C /path log`). Matching is now per command segment
  (variants of one segment OR together, segments still AND), with the foreign-command guard reading
  the raw segment.
- Fixed: a bare deny rule naming a tool did not remove that tool from the model's tool table;
  input-scoped rules (e.g. `Bash(rm:*)`) still do not hide the tool itself.
- Fixed: MCP results carrying only `structuredContent` were read as `(empty result)`.
- Fixed: project-level `.mipham/skills/` was never scanned (startup, `/reload-skills`, daemon), and
  agent frontmatter `skills:` were parsed but never applied; the built-in `explore` agent now gets
  the read-only tool list its description promises.
- Fixed: slash commands were ordered by declaration (Enter on `/memory` could run `/dream`);
  `/settings` was missing; `/plan` only forwarded a prompt; the model picker ignored the right
  arrow; input drafts were lost when the input bar unmounted; background-task completion notices
  had no render path.
- Fixed: `--model haiku`-style tier aliases were not resolved to real model ids; `Grep` inherited
  the user's `RIPGREP_CONFIG_PATH`; the VS Code status bar did not show provider/model.

## 0.85.43 (2026-11-22)

- Version sync with Mipham Code CLI 0.85.43
- Fixed: `Bash` rejected `eval` / `source` on a substring match — benign commands such as
  `git commit -m "source config cleanup"` or `rg 'eval|source'` were refused. The check now looks at
  the command position only (quoted text and arguments no longer trip it) and recurses into
  `$(…)`, backtick and `<(…)` command substitutions.
- Fixed: `Bash` dropped stderr on success, although the tool has always advertised returning both
  streams. Output like `printf err >&2` now comes back with the successful result (masked for
  credentials and truncated when long).
- Fixed: `ToolSearch` displayed names that could not be called — capitalized server or tool names
  were concatenated verbatim. It now uses the same normalized join as registration.
- Fixed: a hook's root-level `systemMessage` was never parsed and had no display path. It is now
  shown as a warning for UserPromptSubmit / Stop and written to stderr for SessionStart / SessionEnd.
- Fixed: hook child processes did not receive `$CLAUDE_PROJECT_DIR`, so hooks migrated from other
  tools expanded it to an empty string. It is now injected with the session directory (a copy of
  the environment; the parent process is untouched).
- Fixed: `disableAllHooks` was silently ignored, so hooks still ran after the user turned them off.
  Both the CLI and the daemon honor it now, and `/hooks` marks the hooks as not running and excludes
  them from the enabled count.
- Fixed: the `Stop` hook did not fire on two terminal paths — when the tool-round budget was spent,
  and after the forced summary on the last round. It fires in both now; a blocking hook is told the
  budget is spent.
- Fixed: MCP child processes outlived the CLI — a stdio server that does not read stdin EOF stayed
  alive. The exit path now tears down the whole process tree synchronously.
- Fixed: `/model <name>` silently ignored its argument. It now resolves the model by id across
  providers and switches to it; an unknown model points to `/models`, an ambiguous one to `/switch`,
  and a missing API key is named.
- Fixed: history navigation became a dead end after a slash command — ↑/↓ stopped working after
  recalling `/help`. The history keys now yield only to a picker that is actually open.
- Fixed: `/add-dir` described the opposite of its behavior. It claimed "Reads — not limited by
  directory" while the file tools still stop at the session directory; the text now says so.
- Security: a permissions array with the wrong type was silently dropped — `"deny": "Read(**/.env)"`
  written as a string instead of an array was discarded, which is fail-open. The file and field are
  now named with the expected type, and non-string entries inside an array are named too.

## 0.85.42 (2026-11-22)

- Version sync with Mipham Code CLI 0.85.42
- Added: a `fork` sub-agent type — `subagent_type: "fork"` hands the child a snapshot of the parent
  conversation so it continues with the full context instead of only a task description. A session
  with no messages yet is refused rather than silently downgraded to a plain sub-agent.
- Fixed: `Read` counted one line too many when a file ends with a newline (most text files do), and
  reported 1 line for an empty file. Both the direct and the masked read paths are fixed; blank
  lines inside the file are still preserved.
- Fixed: `Grep` misdiagnosed a rejected search pattern as a permission problem. When `rg` exits 2
  with no output, a pattern containing a raw newline and a genuinely unreadable path looked the
  same, so the former always said "likely permission denied". The reason `rg` gives is now quoted
  first; the old hint is used only when it says nothing.
- Fixed: retries and model fallback were spent after compaction still came back as too large.
  That request cannot succeed, so it now says so directly — start a new session or remove large
  attachments — instead of burning the retry budget.
- Fixed: MCP OAuth callback used `localhost`, which strict servers reject. The listener and
  `redirect_uri` now both use `127.0.0.1`: `localhost` may resolve to `::1` first, while strict
  implementations compare the registered value literally.
- Fixed: preview truncation could cut an emoji in half. Tool arguments and agent footer details
  now slice on code points instead of splitting a surrogate pair.
- Security: GitLab token masking covers seven more families (`glptt` / `glagent` / `glimt` /
  `glsoat` / `glcbt` / `glft` / `glffct`) and masks routable tokens whole, so a secret after
  `glpat-` no longer leaks its tail.
- Security: the cross-session inbox directory is `0700` and message files are `0600`.
- Security: bundling built-in skills no longer embeds a runtime credential — after using the
  browser proxy, `.cdp-token` appears in the skill directory; packaging and the freshness check
  now both skip it.

## 0.85.41 (2026-11-20)

- Version sync with Mipham Code CLI 0.85.41
- Added: `/crsi bench --capture --skill <name>` reports the capture rate — how much of the
  perfect-score ceiling a skill text actually reaches: off (not injected) and on (injected) arms
  run the same tasks, rate = sum(on − off) / sum(100 − off). Tasks already perfect when off have
  no headroom and are excluded; a task missing a usable sample on either arm is dropped as a
  pair; the interval comes from resampling over tasks. With no countable task it says "no rate"
  rather than reporting 0 or 100.
- Added: sealed holdout — the task battery grows to 15 tasks in two pools (gate 12 / sealed 3).
  `--capture` prints sealed next to gate; `/crsi bench --sealed` reads it alone. Sealed never
  enters any verdict; its only job is to show whether the gate capture rate is overfitting.
- Added: post-merge probation — a skill merge that had a task-performance measurement opens a
  three-retest observation window (same skill, same gate pool, k≥3). When the window fills, a
  noise-adaptive floor yields improved / regressed / inconclusive, and `/crsi stats` shows the
  verdict plus a suggested `git revert` command. The command is only printed, never executed.
  A merge with no stochastic instrument (e.g. editing `core/*.ts`) is reported as such instead
  of disappearing.
- Fixed: instrument failures were read as a perfect score — a run with neither text nor usage
  (upstream fault / truncation) used to count as zero in the denominator, so an all-failed batch
  displayed 100/100. Such runs are no longer scored; when nothing is measurable the bench says
  so, and the task-performance reward source refuses to judge on it.
- Fixed: a voided capture round no longer advances the probation window. When the reference
  solutions do not pass their own frozen tests, the control rate is not zero, or an arm is
  unmeasurable, that round describes something other than the skill under test.
- Fixed: editing `crsi-lessons.md` takes effect on the next request instead of after a restart —
  the lesson projection is re-read from disk each time.

## 0.85.40 (2026-11-20)

- Version sync with Mipham Code CLI 0.85.40
- Added: `MIPHAM_DEBUG_INPUT=1` records, once per second, how many keys reached the app and how
  many render commits happened (`~/.mipham/input-debug.log`), so a "frozen" window can be split
  into "input never arrived" and "input arrived but did not render". Counts and key categories
  only — never the text; the log is truncated at 2 MB; no I/O when the variable is unset.
- Fixed: the web-access CDP proxy reports "Chrome has not authorized remote debugging" (port
  reachable, `/json/version` returns 404) instead of a generic connection failure, and `/health`
  plus `check-deps` carry that verdict with the last real error.
- Fixed: the web search tool no longer advertises Tavily / SerpAPI channels that do not exist;
  without an API key it points at web-access and warns against scraping search result pages.

## 0.85.39 (2026-11-19)

- Version sync with Mipham Code CLI 0.85.39
- Added: `/crsi modify --integrate` merges several proposals against a common parent (3-way):
  clean merges become one descendant, identical ones are kept once, edits to the same lines are
  reported as conflicts (refused unless `--drop-conflicts`).
- Added: improvement records carry `problemKey` / `rationale` and `/crsi stats` groups by recurring
  problem (SIM); measurement token cost is recorded and shown (RSI Tax).
- Changed: the second gate of `/crsi modify` is directional regret — newly broken vs still failing
  vs newly fixed; gains must outweigh regressions, anchor contracts still hard-fail.
- Changed: `/code-review` reports defects and CLAUDE.md violations only, each finding marked
  `important` / `pre_existing` / `nit`; clean reviews say "Code review found no issues."
- Fixed: a retried reply no longer counts its token usage twice.
- Fixed: MCP tools with a root-level `allOf` no longer lose their whole argument surface.

## 0.85.38 (2026-11-19)

- Version sync with Mipham Code CLI 0.85.38
- Changed: the built-in research agent scans the local repo and sibling projects for prior
  work before external search (a glob hit is not a read), and pairs any numeric /
  "unconditional" / "record" / "first" claim with the theorem's stated assumptions in the
  full text, not the abstract.

## 0.85.37 (2026-11-19)

- Version sync with Mipham Code CLI 0.85.37
- Added: review findings can carry `severity` (`important` / `pre_existing` / `nit`) and the
  report shows it.
- Security: allow rules that name no program (`Bash(*)`, variable/path spellings, package
  runners such as `npx` / `pnpm dlx` / `uvx`) no longer skip the `auto` mode classifier.
- Security: subagents isolated in a worktree can no longer rewrite refs shared with the
  main checkout (`update-ref`, `branch -f/-m/-d`, `checkout -B`, `switch -C`, `tag -f/-d`).
- Fixed: a command handler that throws (for example a settings file that cannot be written)
  is reported as that command's error; the session keeps running.
- Fixed: deeply nested `settings.json` values are dropped past 64 levels with a warning, and
  parse failures name the line and column on Node.
- Fixed: WebFetch refuses URLs longer than 2,000 characters before parsing or prompting.
- Fixed: MCP tools with a root `anyOf`/`oneOf` expose every branch's arguments.
- Fixed: a skill written during the session is found without a restart.
- Fixed: a hook exiting 127 is treated as "did not run" (fail-closed for PreToolUse).

## 0.85.36 (2026-11-17)

- Version sync with Mipham Code CLI 0.85.36
- Fixed: `/review`, `/code-review`, `/simplify`, `/verify` and `/diff` no longer report
  "no changes" after `git add`; they compare against `HEAD` and list untracked files.
- Fixed: `/focus` can be turned off again (the registry handler always set it to true).
- Fixed: `/crsi health` scores what it measured, not whether an engine object exists,
  and prints the basis for the score.
- Fixed: `/pr-comments` reads real PR reviews/comments through `gh` (read-only) and says
  why when it cannot.
- Fixed: `/ide` merges the editor settings instead of overwriting them; `/security` no
  longer counts a package.json as a security pass; `/version` names the real runtime.
- Fixed: `/summary` and `/recap` list the newest messages, not the oldest.
- Changed: `/commit`, `/pr` and `/issue` now draft their content with the model;
  `/push` only reports and says so.
- Added: `/ollama-refresh` uses each model's real context length; `/ultracode` persists
  across turns; `/workflow watch` reads the live run id.

## 0.85.35 (2026-11-16)

- Version sync with Mipham Code CLI 0.85.35
- Added: daemon / headless sessions now get a system prompt (instruction files, CRSI
  lessons, memories, skills reminder; the permission block follows the live mode), so
  sessions driven by chat channels, `mipham attach`, or benchmark harnesses no longer run
  without the project's rules.
- Added: daemon sessions now write an audit log under `~/.mipham/daemon-sessions/`,
  separate from the CLI's resumable sessions (the database remains the source of truth).
- Fixed: `/hooks` no longer presents hook events that have no dispatch point
  (`ConfigChange` / `PreInference`) as installed; they are listed with a "will not run"
  marker and excluded from the count.
- Fixed: the daemon system prompt no longer glues the `<system-reminder>` block onto the
  last sentence.

## 0.85.34 (2026-11-16)

- Version sync with Mipham Code CLI 0.85.34
- Fixed: relative path permission rules now cover access through Bash too. `Read(./.env)`
  matched an absolute `Read` but not the same file read via `cat .env`, where the extracted
  path is relative. Deny/ask rules resolve relative paths against the session directory now;
  the allow direction is unchanged.
- Fixed: allow rules no longer run a different program through an embedded command.
  `Bash(find:*)` no longer covers `find -exec rm`, `Bash(git:*)` no longer covers
  `--upload-pack=` / `-c core.pager=`, and `Bash(awk:*)` no longer covers `system()`.
- Fixed: sessions no longer lose their most recent turns when the process exits without a
  clean shutdown. Session log events are appended as they happen instead of at exit only.
- Fixed: a removed MCP server is no longer brought back by an in-flight reconnect that was
  sleeping in its backoff window. Only an explicit connect makes it eligible again.
- Fixed: a sub-agent answer cut off by the output limit is asked for once more, more
  concisely; the partial marker remains only if the retry is cut off too.
- Fixed: the plugin install receipt now says that plugins can run code with access to your
  files and shell.
- Fixed: control characters and line breaks in the working folder name no longer reach the
  terminal frame in the user message header.

## 0.85.33 (2026-11-13)

- Version sync with Mipham Code CLI 0.85.33
- Fixed: path permission rules now reach every tool, not just Bash. `Read(/etc/passwd)` was
  translated into a command-shaped check only when the tool was Bash; `Write` / `Edit` took
  another path, so the same rule could not see the file they were about to write. All three
  now share one bridge.
- Fixed: a `*` inside a variable _value_ (`Bash(PORT=* npm run dev)`) was treated as a wildcard
  and silently granted any value. It now warns at startup through the same channel as invalid
  rules, naming the rule.
- Fixed: Bash prefix wildcards are tightened across the variable-assignment and attached-argument
  halves, and `-n` in `nice -n 5 <command>` is no longer swallowed as an option of `nice` — the
  wrapped command stays visible to the rule.
- Fixed: workspace trust is decided on the real path. Under `~/work -> /Volumes/proj` the trust
  check used the literal spelling while the settings and hooks it guards are read through the
  resolved one, so the two faces never met. Symlinks are now resolved, `isTrusted` / `untrust`
  match both spellings, and existing literal entries keep working.
- Fixed: a retried turn no longer leaves the abandoned attempt on screen. The engine clears its
  accumulators on restart, but the session view had no matching branch, so the failed reply
  stayed on screen and the real answer was appended after it. The superseded bubble is now
  removed by object identity, along with the stream and thinking buffers.
- Fixed: a tool call that ended without output no longer looks like one still running — the
  collapsed view shows `No result recorded`.
- Fixed: a successful install that wrote to stderr now surfaces those warnings instead of
  discarding them.
- Fixed: one bad `tools/list` entry no longer takes down a whole server's tool table; entries
  that are not an array or have no usable name are filtered and the rest register normally.
- Fixed: TLS / certificate errors fail immediately with an actionable message instead of being
  retried as transient failures.
- Fixed: ToolSearch now says "this is a built-in tool and already available — call it directly"
  when the query names one, instead of reporting no match and sending the model looking for an
  MCP server to supply a tool it already had.
- Fixed: Edit / Write on FIFOs and device files no longer wait forever — opened non-blocking and
  rejected unless the target is a regular file.
- Fixed: our own git / rg children no longer inherit provider credentials; only the model's
  shell was being masked before.
- Fixed: `browser_click` validates the uid against a character set instead of interpolating it
  into a CSS selector as-is.
- Fixed: lone UTF-16 surrogates are replaced with U+FFFD before serialization instead of being
  re-sent as raw bytes.
- Fixed: `MIPHAM_DISABLE_WEB_FETCH` is re-read on every fetch, not only when the tool is
  registered at startup.

## 0.85.32 (2026-11-10)

- Version sync with Mipham Code CLI 0.85.32
- Fixed: shutting down an MCP server now also ends the process that actually answers. With
  `npx -y <pkg>` we spawn a wrapper and the real server is its child; only the wrapper was
  killed, so the child was re-parented to init and kept running after the session was gone.
  Descendants are now enumerated and signalled deepest-first before the wrapper dies; if `ps`
  is unavailable it falls back to the old behaviour rather than killing nothing.
- Fixed: servers started through a package manager get 45s to finish the handshake. The
  dependency download happens inside the child, so a cold cache (~30s here) blew the 15s budget
  and a working server was judged hung — the reconnect then raced the half-finished install.
  `npx` / `bunx` / `npm` / `pnpm` / `yarn` now get 45s, everything else keeps 15s, and
  `MIPHAM_MCP_CONNECT_TIMEOUT_MS` still wins.

## 0.85.31 (2026-11-10)

- Version sync with Mipham Code CLI 0.85.31
- Fixed: permission whitelist entries are anchored at the command's head. `sed -i 's/cat/dog/' f`,
  `rm -rf cat.txt` and `git branch -D main` were auto-approved in acceptEdits because a keyword
  appeared among the arguments; only the command being run decides now.
- Fixed: quoted arguments are dequoted before rule matching (`--file="a b"`, `VAR="a b" cmd`).
- Fixed: `cp x /etc/` records `/etc/x`, not just `/etc/`, so a rule protecting that file sees it.
- Fixed: relative paths after a `cd` resolve against the new directory (`cd /etc && cat passwd`).
- Fixed: a read-only command wrapped in a plain `timeout DURATION` is no longer refused; other
  flag spellings are left alone.
- Fixed: an empty `old_string` is rejected outright.
- Changed: an empty MCP environment-variable override now unsets it instead of setting an empty
  string; OAuth token exchange refuses redirects and times out after 60s; an MCP connection is
  only marked connected after `tools/list` succeeds; a hook's `ask` decision outranks `defer` and
  its reason is carried through.
- Changed: model catalog adds Fable 5.2 (12 providers, 51 models).
- Fixed: `/rename` says the name may not last when the registry write fails; `/resume delete`
  refuses the running session; workspace trust says "this run only" when the store cannot be
  written; an empty `config.yml` is treated as missing; Bedrock's `Input is too long.` counts as
  context overflow.

## 0.85.30 (2026-11-02)

- Version sync with Mipham Code CLI 0.85.30
- Fixed: the Bash tool no longer inherits the parent shell's startup switches. `SHELLOPTS`,
  `BASHOPTS` and `BASH_ENV` are consumed by bash before it reads the command, so a parent shell
  that exported `errexit` made user scripts stop at the first failing command. All three are now
  removed from the child environment.
- Fixed: a tool call that never ran is no longer drawn as one that did. Only the classifier path
  set the "not run" bit; policy denials, hook denials, re-check denials and unknown tools were
  still rendered as ordinary output rows and read as executed inside a collapsed group.
- Fixed: Agent View selection follows the session, not the row number. The list regroups by
  status, so a finishing agent shifted the rows and Enter / Ctrl+X acted on a different agent
  than the one on screen. Selection is now keyed by session id.
- Fixed: pressing Esc in the agent dashboard no longer aborts the running turn. Every mounted
  input listener sees the same keypress, so the main view also ran its "dismiss topmost" path,
  whose last step aborts the active turn. Esc is now handed to the panel that owns it.
- Fixed: session titles come from the text you actually typed. Forwarding slash commands (e.g.
  `/tdd`) replace the input with an instruction body for the model, and auto-naming used that —
  so `/resume` listed internal instructions instead of your own words.

## 0.85.29 (2026-11-02)

- Version sync with Mipham Code CLI 0.85.29
- Fixed: reading part of a file no longer licenses overwriting all of it. Write now requires
  a read that covered the whole file (no offset/limit, not a credential-masked view); a partial
  read is refused with a pointer to Edit or a full Read.
- Fixed: grep can no longer hang after its timeout. The child is sent SIGTERM, then SIGKILL two
  seconds later, and the pipe gets two more seconds to drain; past that the read is abandoned
  and reported as timed out rather than waited on forever.
- Fixed: process groups still running when the CLI exits are killed. Detached process groups
  made group-kill work but also detached the commands from this process's job, so `sleep 999`
  outlived a closed terminal.
- Fixed: web-fetch names TLS/certificate failures instead of reporting them as generic network
  failures, and says plainly that retrying a mirror will not help and certificate verification
  must not be disabled.
- Fixed: the error-response body read now has a 5-second cap.
- Fixed: a hook configured with `timeout: 0` is no longer killed before it can run (1s floor).
- Changed: hook-injected `additionalContext` is capped at 10,000 characters, with a visible note
  saying how much was dropped.
- Changed: `/switch` to an unknown model now warns that the context window could not be resized
  instead of silently keeping the previous model's limit.

## 0.85.28 (2026-10-29)

- Version sync with Mipham Code CLI 0.85.28
- Fixed: a model request that hangs no longer waits forever. The stream idle guard now measures
  progress rather than bytes, so SSE keep-alive comments and the API's own `ping` events no longer
  keep a silent answer alive; and the 15-minute turn limit now interrupts a request that is still
  in flight, not just one that had already returned.

## 0.85.27 (2026-10-29)

- Version sync with Mipham Code CLI 0.85.27
- Added: `/memory doctor` — a read-only health check for the memory store that names files
  the loader silently skips (no frontmatter, no name), duplicate names, broken `[[links]]`
  and drift between `MEMORY.md` and the real entries.
- Added: a Stop-time check on reported counts. If a reply states a count (three or more
  digits, or thousands-separated) that no tool output in the session supports, the agent is
  asked once to run the command that produces it or to say plainly that it is an estimate.
- Added: `gh pr merge` now requires a code review that actually ran in this session; the
  guard is a built-in hook, so it holds whether or not the user configured hooks.

## 0.85.26 (2026-10-27)

- Version sync with Mipham Code CLI 0.85.26
- Added: task lists persist per session (`~/.mipham/tasks/`) and come back on `--resume`;
  `/clear` empties them. MCP tool calls are cancellable.
- Fixed: an MCP server that is slow to start at launch now keeps retrying in the background
  (its tools appear once it connects) instead of being pinned as failed for the session;
  context overflow compacts and retries instead of burning the provider retry budget;
  sub-agents re-read the tool table each turn; the system prompt is rebuilt after compaction
  (with instruction files re-read from disk); `web-fetch` / `web-search` timeouts now cover
  the response body; cron schedules start a worker instead of silently never firing; a turn
  cut off by a daemon disconnect is reported as unfinished rather than as a normal stop;
  the twelve "daemon unreachable" messages say what to do next; malformed permission rules
  are reported once per distinct rule; `x-should-retry` overrides status-code retry rules in
  both directions; `/code-review` puts the effort level first; truncation notes name the
  network layer.

## 0.85.25 (2026-10-26)

- Version sync with Mipham Code CLI 0.85.25
- Security: shell-command normalization now keeps commands whose leading assignments contain spaces
  or quotes (parameterized deny rules, dangerous `rm` and world-writable `chmod` were all blind to
  them); redirects without a space (`echo hi>f`) are extracted; isolated worktrees no longer check
  out replaced history (`GIT_NO_REPLACE_OBJECTS` on all four creation paths); the artifact server
  binds loopback only; worktree-escape detection handles quoted commands, `pushd` and `env -C`.
- Added: `/approve` (plan mode → acceptEdits, with the mode read back from the permission layer).
- Fixed: per-file ceiling for instruction files; surrogate-safe truncation in previews and context
  summaries; duplicate skill names are reported; `haiku`/`sonnet`/`opus` resolve as tiers; no macOS
  dialog when command-line tools are missing; git pinned to `LC_ALL=C`; 60s cap on worktree
  creation; dense-ASCII token estimation; corrupt plugin state is quarantined instead of overwritten.
- Dependency: `next` 15.5.28, `zod` 4.6.6 (advisory drift).

## 0.85.24 (2026-10-22)

- Version sync with Mipham Code CLI 0.85.24
- Fixed: the Workflow tool threw before running any script (its engine adapter was missing four
  accessors); skill frontmatter hooks could block every tool call in a session (fail-closed
  PreToolUse); truncated sub-agent output is now marked as partial; OpenAI-compatible providers now
  report real token usage; MCP handshake budgets count awake time; compaction enforces a token
  budget at the tail; `rm -r` variants are caught by behavior; WebFetch returns 4xx/5xx as results.

## 0.85.23 — 2026-10-19

- Version sync with Mipham Code CLI 0.85.23
- Security: MCP tool schemas are sanitized before reaching the provider; skill names are validated
  before entering the system-reminder block; `--safe-mode` now actually disables user/project
  agents, skills, hooks and plugins; `PreToolUse` hook failures now fail closed (configurable per
  hook with `failureMode: "open"`).
- Fixed: models without a `contextWindow` no longer silently disable auto-compaction (falls back to
  128K and warns); a due cron job is claimed by only one poller; `SessionEnd` hooks complete before
  exit; daemon wakeups are routed per session; Read refuses FIFOs, sockets and device nodes.

## 0.85.22 — 2026-10-11

- Version sync with Mipham Code CLI 0.85.22
- Fixed: **bare-name permission rules now validate that the tool name exists.** `allow "bash"`
  (the correct spelling is `Bash`) previously passed only `^\w+$` in `validateRulePattern`'s
  bare-name branch — the parenthesised branch already checked tool names — so it was
  structurally valid, landed on disk, loaded, and **matched nothing** (matching is
  `pattern === tool.name`, case-sensitive): no error, no effect — exactly the "silent dead rule"
  the existing warning channel exists to catch, which this path slipped past. It is now checked
  at write time: a wrong-case name gets the one correct spelling when `toLowerCase()` matches
  (`bash` → `Bash`); an unknown name is rejected; `mcp__` is exempt (MCP tools register
  dynamically, so a static set is always incomplete). Wired at the four write-side points:
  startup (after tool registration, before rules load), the `/permissions` command, sub-agents,
  and the daemon.

## 0.85.21 — 2026-10-11

- Version sync with Mipham Code CLI 0.85.21
- Hardened (**not** a fix): **the focus view's collapsed summary line now goes through the
  single-line gate.** `summarizeToolGroup` composes a `↳ name` line out of the model's tool
  names — the same untrusted source as the tool row, the footer and the input echo — and
  interpolated them raw; it now uses `sanitizeInlineField` (the **single-line** port),
  deliberately not the multi-line `display()`: that one keeps `\n` for text that is
  legitimately multi-line, and a name occupies a row of its own, where a kept `\n` forges a
  whole extra row. Honest boundary: that line has **no render path today** (`MessageRow` takes
  the `toolMeta` branch, where `output` wins and `collapsed: true` blocks the `content`
  fallback — three frame-level probes saw `↳` zero times), so this hardens the composed value
  against a future renderer rather than fixing an observed leak.

## 0.85.20 — 2026-10-11

- Version sync with Mipham Code CLI 0.85.20
- Fixed: **a tool name can no longer inject control characters into the terminal.** The tool
  line interpolated `msg.toolMeta.name` straight into the frame, and the name comes from the
  model's `tool_use` (unknown tool names are passed through verbatim; names an MCP server
  supplies likewise) — so an ESC (U+001B), BEL (U+0007) or C1 control (U+0080–U+009F) written
  into it reached the terminal as an instruction rather than as text: `\x1b[2J` clears the
  screen, `\r` overwrites the row. It now goes through `sanitizeInlineField` (the **single-
  line** port), deliberately not the multi-line `display()` used elsewhere in the same file:
  that one keeps `\n` for text that is legitimately multi-line, and a name occupies a row of
  its own, where a kept `\n` forges a whole extra row.

## 0.85.19 — 2026-10-08

- Version sync with Mipham Code CLI 0.85.19
- Added: **the `Agent` tool actually receives `effort`.** Session-level effort existed all along
  (the `/effort` command, the provider registry, the stream idle timeout all scale by it), but the
  `effort?` declared in the workflow layer was **read by nobody** — passing it when dispatching a
  sub-agent did nothing. It is now wired through four layers: tool → parameter definition →
  sub-agent → workflow.
- Added: **MCP `protocolVersion` is negotiated.** It was a single hard-coded value: whatever
  version a server announced was never read, and nothing was read back. A supported-version table
  plus `offerVersion()` now lets a server settle on a version both sides accept.
- Added: **the 529 backoff base is configurable** via `MIPHAM_OVERLOADED_RETRY_BASE_DELAY_MS`;
  previously it could only be hard-passed by the caller.
- Fixed: **the `Skill` tool re-checks `disable-model-invocation`.** The switch only filtered skill
  **broadcasting** (whether a skill shows up in the available list), while the tool fetches **by
  name** — so sub-agents and compacted summaries fed back to the model could still obtain a
  disabled skill. Retrieval now refuses.
- Fixed: **reading files with Bash also loads path-scoped rules and nested `CLAUDE.md`.** The
  source of "which files have I touched" was hard-coded to **five file tools**; `cat` / `sed` and
  friends never contributed to path extraction, and the instruction chain only loaded once at
  startup by cwd. It now reuses the existing Bash path parsing (no second spelling) and hooks both
  halves up together.
- Fixed: **an IM channel no longer sends the previous turn's reply to this message.** A second
  message arriving during an active turn was early-returned, and the channel layer read "no
  exception thrown" as "this turn ran for you" — so it sent back the answer to the **previous**
  message, with nothing on screen indicating that had happened. The return value now drives a
  "the previous one is still running" reply.
- Fixed: **background sub-agents appear in the panel.** They were neither shown nor announced to
  the viewer while running, and finished silently. They are now projected with the task
  notifications.
- Fixed: **`Grep` honours the `file_path` alias.** Passing it **fell back to `.` silently**: it
  searched the wrong directory and reported no error.
- Fixed: **other spellings of `rm -rf` on the home directory join the block list** — `$HOME`,
  `${HOME}`, a volume root, `/Users/<name>` and `%USERPROFILE%` all slipped past before.
- Fixed: **a draft cleared with Esc has a way back.** There was no way to recover it; `↑` now
  restores the draft (once).
- Fixed: **the MCP server section sorts non-ASCII last** — `localeCompare` used to place accented
  names **between** ASCII ones.
- Fixed: **the mid-turn focus tip states the way out** — the wording now names `Ctrl+F`; without
  it, "try it" simply traps you there.
- Fixed: **the `auto`-mode refusal message drops a reverted "override the result" clause**
  (wording only).
- Security: **`shell-quote` 1.10.0 → 1.12.0** — a newly disclosed **critical** command injection
  (`quote()`), patched in ≥1.11.0. It sits in the **production tree**
  (`@miphamai/cli > ink > react-devtools-core > shell-quote`), so a release is what actually
  protects users.
- Security: **`sharp` 0.35.4 → 0.35.5** — a librsvg-related **high**; a single patch bump.

## 0.85.18 — 2026-10-06

- Version sync with Mipham Code CLI 0.85.18
- Added: **long pages fetched with `web-fetch` can be paged through.** Content past the per-call
  limit used to be dropped silently, and there was no way to read it. The result now ends with
  `characters X–Y of N`, and a new `offset` argument continues from where the last call stopped.
- Fixed: **a laptop waking from sleep no longer kills a stream that is still alive.** The stream
  idle watchdog ran on the wall clock, so a machine suspended past the window fired every pending
  timer the moment it woke and declared a healthy connection stalled. It now measures _awake_ time
  via `performance.now()` and re-arms for the remainder, keeping its epoch across re-arms.
- Fixed: **a `/loop` wakeup no longer vanishes when the process exits.** Wakeups lived only in
  memory and were lost silently on restart. They are now written to `~/.mipham/wakeups/` (file name
  derived from the session id via sha256); `resumeWakeups` reports the ones missed while the process
  was down and hands them back to the model.
- Fixed: **`/rewind` now covers the prompt that is in flight.** Checkpoints were only saved after a
  turn ended, so the turn being worked on was not in the table. The save point moved to `pre-turn`,
  shared by the TUI, `/loop`, goal and daemon paths.
- Fixed: **a hook or rule that rewrites arguments re-runs the approval check.** A rewrite could turn
  an approved call into an unapproved shape; a second `resolveApproval` pass now runs after the
  rewrite and refuses on `ask`.
- Fixed: **sub-agent artifacts no longer share one bucket with the main session.** The identity was
  the literal `'sub-agent'`, so every sub-agent in a project wrote to the same key and a same-named
  artifact was mistaken for the previous version. It is now `<session>:sub:<agent>`.
- Fixed: **`anthropic.baseUrl` is actually honoured.** The config loader treats it as a _routing_
  field, but the provider hard-coded the official host — a gateway user's key was sent silently to
  `api.anthropic.com`. Non-default hosts also no longer receive `anthropic-beta`.
- Security: the _value_ of a `--opt=value` argument is now part of the path check.
- Security: a shell glob that cannot be resolved now fails closed.
- Security: a project- or directory-level instruction file that is a symbolic link is refused.
- Security: HTTP MCP responses are capped at 8 MiB.
- Security: the credential-default-pattern and URL-userinfo regexes are now bounded (ReDoS).
- Security: `Read` sniffs the window it is about to return for NUL bytes.
- Known boundaries (deliberately unchanged): a content filter cutting a thinking stream off
  mid-way (that error type is already in the non-retryable set); file names containing **newlines**;
  progressive loading for very large session resumes.

## 0.85.17 — 2026-10-04

- Version sync with Mipham Code CLI 0.85.17
- Fixed: **a tab no longer draws over the row below.** `stripControlCharsForDisplay` used to keep
  `\t` as a safe character — but it is the one gate through which tool arguments, tool output and
  model prose reach the terminal. The old test ("a tab cannot move the cursor backwards or open an
  escape sequence") was the wrong one: Ink lays text out with `string-width`, which scores a tab as
  **0 columns**, then writes the tab through to the frame, so the terminal advances it to the next
  tab stop (up to +8 columns) and the row ends up wider than the width Ink budgeted — drawing over
  the row below. Its danger is advancing _unknowingly_, not moving backwards. A tab now normalises
  to a **single space** (normalise first, then strip C0/C1, the same move
  `stripControlCharsForCheck` makes), so words do not merge.

## 0.85.16 — 2026-10-03

- Version sync with Mipham Code CLI 0.85.16
- Fixed: **dangerous-command detection is no longer `rm`-shaped only.** Quotes join the separator
  class, so `rm -rf '/'` takes the same path as `rm -rf /` (the quoted form matched nothing before);
  `rm -rf .`, `./` and `../` join the refusal set — they delete the working directory itself — while
  `./build` and `../vendor` stay ordinary paths and still pass. The nested-interpreter rule was
  rewritten to "any option string after the interpreter, with `-c` allowed inside a cluster"
  (`bash -lc 'rm -rf /'` slipped through), and `ash` / `fish` / `csh` / `tcsh` were added.
- Fixed: **control characters in tool arguments, tool output and model prose no longer reach the
  terminal.** New `stripControlCharsForDisplay` keeps `\t` / `\n` and drops CR, ESC and the C1 range,
  wired at the one place that turns any of the three into terminal output. `sanitizeInlineField` is
  single-line by design and discards `\n` along with the rest, so it was never a substitute. Measured
  against the render layer: it passes CR / BS / BEL / VT / FF / DEL / NUL through, and rewrites
  `\x1b[8m` into `\x1b[28m` and emits it — "the renderer handles it" does not hold. The shape is
  `printf 'safe.txt\rrm -rf /'`: one line on screen, another one executed.
- Fixed: **an ordinary reply commits its assistant turn once.** The turn was hung on "received
  `stop`", and an OpenAI-compatible reply sends `stop` twice (`finish_reason`, then the trailing
  `[DONE]`) — so the same assistant message was appended twice and the model saw its own answer
  doubled on the next turn. It is now committed once, after the stream ends.
- Fixed: **a turn that spends its whole budget thinking is no longer accepted as an answer** (thinking
  present, no text and no tool_use). It now takes the same same-provider retry as an error; the
  cross-provider fallback warning carries `restart: true`, without which the attempts' `tool_use`
  blocks stack up in context and side-effecting tools run twice.
- Fixed: **a sub-agent keeps the turn it already produced when the stream fails mid-flight.** It used
  to throw and fail the whole sub-agent, with `chunks` handed back only on a clean exit; partial
  output is now kept and the stream stops (a shorter answer beats none). Empty output still counts as
  a real failure.
- Fixed: **a bad hook matcher no longer takes the whole group down.** A throwing `new RegExp` aborted
  startup, or aborted wiring for every hook in that session; it now warns, and that hook runs on every
  call (the documented fail-closed direction).
- Fixed: **an MCP 401/403 no longer looks like an ordinary transport error.** The
  `WWW-Authenticate` challenge is read and sets `needsAuth`, saying the credentials were rejected and
  pointing at re-authentication; OAuth servers now actually inject `MCP_ACCESS_TOKEN` into the MCP
  child process (that variable previously had zero readers).
- Fixed: **`/mcp connect` and `/mcp reload` actually connect and disconnect.** Both used to hand the
  AI "call this internal method that no tool exposes", so nothing was connected or closed and a status
  line was printed instead.
- Fixed: **a cross-session "delivered" no longer lies.** With the recipient's policy at `ask` (the
  default) the message only lands in the inbox — unseen and refusable; the sender now reads
  "Message Queued — not delivered" and the holder is named. `deny` already reported a refusal; `ask`
  was the one dishonest cell.
- Fixed: **a half-written trailing line in the session log is no longer discarded as corruption.**
  Every line ends in `\n`, so a trailing segment without one can only be a line still being written;
  it is now re-read a bounded number of times (5×20ms, with no spin on an empty file). A session saved
  while being resumed used to lose a turn.
- Fixed: **the `Agent` tool can be dispatched in manual mode.** Its `permission` changed from `'ask'`
  to `'self'`. The dispatch gate duplicated the sub-agent's own gate — the child is built with the
  caller's **same** permission system and re-runs the gate on every tool call — and this CLI has no
  interactive approval prompt, which makes `ask` a hard refusal. The observable result was that
  `default` (manual) mode could not dispatch a single agent: the advertised fan-out had no landing
  point on the branch production runs. `Write` / `Edit` / `Bash` are still `ask`, with a regression
  test pinning that cell so that "opening dispatch" and "opening the whole mode" cannot be confused.
- Removed: the MCP registration line in the startup banner (`[mcp] N server(s), M tools registered`) —
  with five configured servers it was a line of scrollback before first paint, and nothing in it was
  something the user acts on. Failure lines are still printed.

## 0.85.15 — 2026-10-02

- Version sync with Mipham Code CLI 0.85.15
- Fixed: **the `rm` deny rule no longer requires the target to be the last thing on the line.** Three
  rules were anchored at end-of-line, so `rm -rf /*` was refused while `rm -rf /* foo`,
  `rm -rf /*; echo hi`, `rm -rf /* > log` and `rm -rf * foo` all passed — and those five spellings are
  the same deletion. The anchor is now "followed by a separator, or end of line", and the refusal
  message no longer echoes the internal regex. Boundary, stated honestly: the hazard was reachable
  only in the `auto` / `bypassPermissions` modes, or when an allow rule matched — `default` already
  refuses Bash.
- Fixed: **a hook that cannot run is now actually auto-disabled.** The executor reported "missing
  command / spawn failure / option rejected" as `{ allowed: true, hookError }` without throwing, while
  the engine counted failures only in `catch` — so a genuinely broken hook was recorded as a success,
  re-injected its error every turn, and `MAX_CONSECUTIVE_FAILURES` never fired: auto-disable was
  unreachable code. `HookResult` gained `hookError`; a `command` hook exiting non-zero is deliberately
  still not one (some hooks use the exit code to express a policy decision).
- Fixed: DingTalk Stream registration now times out after 10 seconds — a gateway that accepted the
  connection and then went quiet left the promise pending forever, so the reconnect was never
  scheduled: a silent channel with no error to look at.
- Fixed: the startup "instruction files over budget" notice lists every file instead of folding the
  tail into `+N more` — the folded ones are exactly the files the reader has to open in order to act,
  and a file that appears only as a count cannot be reconciled against its contribution to the size.
- Removed: **`/fast`** — the only command in the repo with a keypress and no landing point, since its
  handler set a `useState` that nothing ever read. Its advertisements went with it (help text,
  registry, category and description tables, both i18n copies, the CLI README, the bundled setup
  skill). Command count 138 → 137.

## 0.85.14 — 2026-10-02

- Version sync with Mipham Code CLI 0.85.14
- Fixed: **a retry could replay a whole turn, running side-effecting tools twice.** When
  `chatWithFallback` hit a retryable failure it re-sent the entire turn in place, but `tool_use`
  blocks already yielded could not be taken back, so the two turns' calls stacked up (tool-call ids
  are generated per call server-side, so nothing downstream could dedupe them) — `rm`, file writes
  and POSTs ran twice. The fix is not to stop retrying but to make "the previous turn is void"
  consumable: a new `StreamChunk.restart`, set only on the retry path, which both accumulation
  points (`process` and `continueWithTools`) honour by dropping the previous turn — wiring only one
  of them is exactly how the other rendering path stays broken.
- Fixed: tool continuation rounds no longer bypass retry/fallback — `continueWithTools`' two model
  calls now go through `chatWithFallback`. Previously only the first call in a user turn enjoyed
  "retry once within a provider + fall back across providers"; continuation rounds had only the
  transport's three retries.
- Fixed: a model refusal is now visible. `stop_reason: 'refusal'` is a 200 response that may carry
  empty content, which used to look like the model saying nothing. It is now reported via
  `StreamChunk.refusal`, named by the engine, and paired with a bilingual notice.
- Fixed: the cross-provider fallback notice now mentions the context-window downgrade, not just the
  provider/model.
- Fixed: outbound tool results are coerced with `String()`.
- Fixed: messages handed back by a sub-agent now use the agent's own name (the sender used to be a
  synthesized `sub-agent-<timestamp>`, recomputed per message, so one agent's two messages appeared
  as two different senders).
- Fixed: a synchronous (foreground) sub-agent is no longer promised a reply channel it cannot receive.
- Fixed: `/login` recognises providers configured in `config.yml`, not just environment variables.
- Fixed: plugin installation pins the registry.
- Fixed: `/` completion and the command picker use one filter rule (one matched name+description,
  the other only name).
- Fixed: `/fork` creates its worktree via argv instead of a shell string.
- Fixed: MCP OAuth now listens for the `'error'` event.
- Security: `Authorization: Bearer <token>` and bare `Bearer` / `Basic` shapes are now masked — the
  previous rules only recognised key names and known value shapes, so an arbitrary opaque token
  passed through verbatim.
- Security: zero-width characters can no longer bypass key-name masking (`"apiKey"` with a
  zero-width space reads as `apiKey` to a human and as nothing to a regex); format characters are
  stripped before matching, with ZWJ/ZWNJ deliberately preserved.
- Security: `maskOutput` no longer corrupts JSON — the old replacement covered only the first match,
  and in compact JSON (no spaces) that first match swallowed every pair after it; `/config` prints
  `JSON.stringify(config)`, which is exactly compact JSON. It now scans explicitly and resumes after
  the masked value.

## 0.85.13 — 2026-10-01

- Version sync with Mipham Code CLI 0.85.13
- Changed: the `auto`-mode gate's ruling budget is now **measured** rather than guessed —
  `DEFAULT_CLASSIFIER_TIMEOUT_MS` 2,000 → **30,000**. Over 24 real `ask`-level calls × two model
  tiers, same machine, same moment, with the model for each request **read back** from the wire
  instead of trusted from a label: the active tier has a median of 7.6s / p90 35.6s / max 120.0s, so
  **the old 2s would have discarded 23/24**; the fast tier is 1.3s / 3.7s and still discards 9/24.
  **The old value wasn't too tight, it was measured wrong** — this gate is fail-closed, so a timeout
  and a refusal look identical to the user, which means "too tight" isn't "slow": it is `auto`
  intermittently refusing work it should have allowed.
- Added: `permissions.classifierModel` / `permissions.classifierTimeoutMs` — which model rules and
  how much budget it gets is configurable for the first time. Three-tier semantics: absent or
  `'active'` ⇒ the current model (re-read on every ruling), `'fast'` ⇒ a Flash-class model falling
  back to the current one when none is found (it never invents an id), anything else used as-is by
  id. Both keys are treated as **widening** directions, so they are accepted at the **user level
  only**; a project-level value is withheld and reported as `projectClassifierSkipped` — otherwise
  cloning a repository would let it widen permissions on the operator's behalf.
- Security: **recursive `chmod` granting world-write to an unbounded target** moved out of the
  classifier into a deterministic rule. The criterion is structural and text-decidable, so it should
  not sit with a model that swings from run to run (the active tier allowed 1/5, the fast tier 4/5 —
  the widest spread in the whole sample). **Authorization** is read from the mode token (the operator
  matters, not whether a `w` appears — `o-w` / `go-w` are not grants); **boundedness** is read from
  the target (`/tmp/shared`, `$DIR`, `~/x`, `"$(pwd)"`, `../x` escape the bound the command itself
  declared; `./dist` bounds it). The new refusal reason `world-writable-chmod` is **not** in
  `CLASSIFIABLE`, so it is judged statically and fail-closed and the classifier is never consulted —
  the same shape as `dangerous-rm`. `chmod -R 777 ./dist` is deliberately left with the classifier,
  since a bounded relative target is routine work. An operator escape hatch
  `MIPHAM_DISABLE_CHMOD_PROMPT=1` is provided. **Recorded honestly**: this gate did not previously
  exist at the static layer — bash's own `BLOCKED_PATTERNS` catches only **absolute** targets
  (`$DIR`, `~`, `$(pwd)`, `./dist` all passed in testing), and `MANAGED_DANGEROUS_RE` only **warns**
  and sits **after** the permission gate.
- Security: `axios` hardened to 1.20.0 — a newly disclosed high-severity advisory that lands in the
  **production** tree (`@miphamai/cli > @larksuiteoapi/node-sdk > axios`), so shipping is what
  actually protects users.

## 0.85.12 — 2026-09-30

- Version sync with Mipham Code CLI 0.85.12
- Fixed: eighteen places where **a capability had a name but its point of application was missing,
  or was missing the one link that makes it work**. Three of them are the same problem already
  solved next door and not here. **Six real gaps**: the credential masker's password group excluded
  `@` (`([^/\s@]+)`), so `https://user:p@ss@host` masked only as far as `p` and leaked the tail
  `ss` — masking is on by default, at bash stdout/stderr, grep file contents and config text, so the
  password suffix reached the model context and the session log; a **sub-agent** calling Agent was
  sent to the background too (`?? true` in `resolveRunInBackground`), so it only got back the
  placeholder `[background-task:bg-…]` and its child's result **never returned** to the sub-agent
  that started it; a rejection **not awaited** inside a workflow took down the whole CLI
  (`await workflowAgent(…)` had no try/catch, so it landed in the unconditionally installed
  `unhandledRejection` ⇒ `exit(1)`) — now caught and journalled (an `error?` field) with a
  no-error-listener guard added to `event-bus`; hooks used `spawnSync`, which freezes the event loop
  for as long as a process they spawned holds an inherited pipe (20,020 ms measured with a local
  probe) and then reports "timed out after 60s" — a **misdiagnosis**, since the hook had long since
  exited — now async `spawn` + `detached` process group + `HOOK_PIPE_GRACE_MS`, killed by group;
  `ToolContext` had sixteen fields and no `signal`, so a cancel had no path to tool execution at any
  moment (bash now runs in its own process group, and "exit code 0 also counts as failure");
  cross-provider fallback called the registry directly, bypassing `engine.switchProvider`, so the
  one `context.updateMaxTokens` never fired and the compaction trigger ran off a **stale** window
  (falling back from 1M to 128K compacted only around 950K). **Ten half-gaps**: an error object in
  the stream is no longer silently swallowed; an unreadable or unparseable settings.json is no
  longer silent (both branches write to stderr, `existsSync` telling "absent" from "present but
  unreadable" — one malformed JSON no longer quietly zeroes configured permissions); plugin
  uninstall now uses `unregisterMcpServerTools` (it used to delete keys built from the **raw**
  server name while registration had gone through `sanitizeName`, so tools whose names needed
  sanitising stayed behind — "no error" on uninstall, every such tool orphaned); `/mcp` output
  passes server names, URLs and commands through `sanitizeInlineField` (C0/DEL and invisible
  characters); in-place retry gained `isRetryableFailure` (decisive failures — `content_filter`,
  401, 400 — are no longer resent; only **known** decisive error types count, and anything
  unrecognised retries as before, because guessing "already decided" throws away a recoverable
  turn); `truncated` counts against the score (a fully truncated batch used to score full marks
  with `passed: 0`); `exit-plan`'s `planFile` fallback is implemented rather than dead code (most
  recent `plan-*.md` by mtime); `MIPHAM_DISABLE_WEB_FETCH=1` removes WebFetch **at registration
  time** (a `permissionRules.deny` is a different mechanism: the tool is still advertised to the
  model and only refused on call, which burns a turn); artifact releases no longer duplicate the
  `List all:` line; `&nbsp;` is no longer shown literally in the terminal, which has no
  markdown/entities layer — **that one entity only**, deliberately not the code entities
  (`&lt;`/`&amp;`/`&gt;`), which would corrupt the code the assistant is displaying. **Two
  self-found**: web-fetch's User-Agent is no longer hard-coded to `Mipham-Code/0.24.0` (it uses
  `PACKAGE_VERSION`), and while a picker is open Escape goes to the picker (Ink 7's `useInput` has
  no stopPropagation, so the input bar and the command picker both responded to one Escape).
- Fixed: the CRSI sandbox had two `cwd` escapes, both of which only fire when `cwd` is not the
  repository root — and that is not the edge case: during a full `pnpm mutate` run `cwd` is a copy
  directory Stryker deliberately gives **no `.git`** (`apps/cli/.stryker-tmp/sandbox-*`), so
  `git worktree add` / `cherry-pick` / `branch -D` all silently climbed up to the **real repository
  outside** (reproduced under control: one run hit the same sandbox three times and made zero
  commits on `main`; leftover `crsi-sandbox-*` branches were the traces). Two fixes: the sandbox
  now accepts only the root of **its own** worktree, fail-closed and naming the outer repository —
  deliberately **not** "silently re-target to the outer root", which would be choosing a repository
  on the user's behalf, with the cost accepted and stated (starting in a subdirectory of a
  repository is refused, and the error says to run from the repository root); and every git command
  now carries its location **in the command string itself** (`git -C <root>` / `cd <root> &&`)
  behind a single `runIn()` exit — it used to rely on `cwd:` in an options object, and an
  object-literal mutant replaces the whole options object with `{}`, taking `cwd` with it.
- Changed: the compactor's second step is now wired to its own cache-economy gate —
  `shouldMicrocompact` had **no production call site** since it landed, while `runMicrocompact()`
  called `microcompact()` directly, so the "saved by dropping old tool_results vs lost to prefix
  cache invalidation" judgement was decoration. Boundary recorded as measured: under the production
  `PrefixCacheTracker` distribution the candidate set and the uncached set **do not intersect**
  (`keepRecent: 3` shields exactly the one uncached message) ⇒ `tokensSaved` is always 0 and the
  gate always closes ⇒ **no observable behaviour change in production**; this makes the rule live
  and skips a run that was certain to do nothing. The unread third parameter of
  `shouldMicrocompact` was removed — passing a real value for an ignored parameter is the **same
  shape** as advertising a capability with no landing point; the design document only ever had two
  parameters. Zero behaviour change. The mutation runner's test-name connector is pinned with
  `pnpm patch` (`@stryker-mutator/vitest-runner`) — development tooling, not runtime; a new guard
  pins the three links (declaration → patch file → the copy actually installed), because the
  weakest link is **deleting the declaration**, at which point pnpm silently reverts to the
  unpatched version.
- Security: the build-time dependency `brace-expansion` override is raised to 1.1.21 / 5.0.12 (two
  new high-severity advisories). Boundary recorded: it comes in only through
  `@stryker-mutator/core`, and none of the CLI's seven runtime dependencies touches it ⇒ this
  protects developer machines and CI and **gives users no protection at all**. It is listed so that
  the supply-chain surface of each batch stays auditable, not as a claim of any user-facing change.

## 0.85.11 — 2026-09-29

- Version sync with Mipham Code CLI 0.85.11
- Added: `/crsi lessons` now reports each resident lesson's **severity provenance**. `severity` is a
  normalised reading — a missing `- 严重度:` line, an empty value, and a value outside the closed set
  (e.g. `info`, or a typo) all fail open to `critical`, so "someone judged this should always be on"
  and "nobody ever wrote a severity" are **the same value**. And `critical` is the always-resident
  tier: every such lesson is sent with **every request**, forever. A new required field
  `severitySource: 'declared' | 'defaulted'` is computed from the **same raw capture** as `severity`
  (two readers sharing one capture — split them and you eventually get "the tier is the folded value
  but the provenance still quotes the original"). It is required, not optional: as an optional field
  the next construction site that forgets it gets a default that says **the opposite** (that someone
  judged it), and a value you must produce but cannot must be a compile error. Provenance is for
  human review only and takes part in no decision — pick, injection block and pointer are all pinned
  by a flip test that rewrites every `severitySource` to `defaulted` and demands the three outputs
  stay **byte-identical**. Known boundary, recorded rather than fixed: provenance **does not survive
  a merge** — the merger writes `- 严重度: <merged>` verbatim, so a lesson merged from two `defaulted`
  sources reads back as `declared`.
- Fixed: eleven items, all one shape — **a capability was declared but its point of application was
  missing or incomplete**. No model to fall back to now names the model and provider and offers the
  next step (`Ctrl+P`) instead of echoing a raw error that reads like "the model answered wrongly"
  when in fact **no model produced any output**. A failing active provider is **retried once in
  place** before cross-provider fallback (bounded at exactly once); 529 (upstream overload) joins the
  retry set alongside 503, while 4xx still is not retried. MCP tool calls now wait for a server that
  is mid-handshake, the same wait the `mcp_tool` hook uses. A hook's `additionalContext` reaches
  `hookWarnings` (its only channel to the model), and the line right after it no longer overwrites
  the whole thing. `permissionDecision` refuses only on **ask/deny** — `allow` is deliberately
  ignored, because a hook can come from repository-supplied settings and must not let itself through;
  the criterion is **direction, not key name**. Project-level agent definitions can no longer widen
  permissions **above** the parent tier, judged by a direction table rather than `indexOf`
  (`acceptEdits` and `default` are not comparable, and `indexOf` would miss two cells). The compactor
  **checks again after compacting** and runs a second, harsher pass if still over budget (bounded at
  two passes; the first is byte-for-byte equivalent to the old code). Memory text injected into the
  system prompt is neutralised first — invisible characters and `<…>`-shaped runs removed — so it
  cannot close the `system-reminder` block it is wrapped in; **neutralise before truncating**, or a
  tag spanning the cut becomes an unterminated shape that the outer `>` completes. `.mipham/rules/*.md`
  is now rejected and reported **by shape**: its body is injected verbatim into the session and sent
  to the model, so it is an **outbound** path and not merely a config directory, and the empty
  `catch {}` in `readDir` was letting symlinks, directories and FIFOs through. Rejection is reported
  to stderr, because **not loaded and not accepted are two different things** — otherwise "a rule in
  this repo was never loaded" looks identical to "there are no rules here". The autoloop prompts no
  longer ask the model to keep the CLI's own books: the old wording told it to call
  `logAutoloopIteration(...)` (a module export, **not a tool** — the model cannot call it) and to
  read and write `~/.mipham/autoloop/<id>.json` itself (which **overwrites** the iteration count,
  token total and status the CLI maintains).
- Fixed: three test fixtures now build by shape instead of depending on the repository layout — they
  had treated "what the real repo looks like" as a premise, and the mutation-testing sandbox flattens
  the repo into a copy of `apps/cli`, so that pipeline's dry run failed outright (the red was
  measuring the fixture, not the code under test).

## 0.85.10 — 2026-09-28

- Version sync with Mipham Code CLI 0.85.10
- Added: a **recall trigger for lessons**, attached to the "a tool call just failed" event rather
  than restated in the system prompt. Resident lessons go into the system prompt; the rest are
  demoted to a one-line pointer ("N not resident, at `<path>`"). A pointer says _the thing is
  there_; what was missing is _now is the moment to look_, and a moment can only attach to an
  **event** — putting it in the system prompt merely restates the pointer, at a cost paid every
  session. The two landing points first considered (after a context fold, on session resume) were
  dropped for that reason: resume **re-runs** `setSystemPrompt()`, so both pointers there are
  freshly generated. A failed tool call is the one moment the system prompt never spoke about and
  that is bound to the current event — this failure may be covered by a lesson. The **shape is
  forced by message pairing**: `injectContext` pushes a _user_ message, and inserting it between an
  assistant `tool_use` and its paired user `tool_result` breaks the pairing, so it cannot be
  injected inside tool execution; it is deferred until this round's tool results are all appended,
  the same timing the rules injection uses, which is why both call sites (first round and the
  multi-turn loop) are wired. The trigger reads the execution result's success bit rather than "did
  it throw" — failure returns come in eight shapes and per-return instrumentation would miss some.
  At most once per session. The wording is **non-directive**: it names, ranks and summarises no
  lesson, and does not decide for the agent whether to read. It shares the pointer's emptiness
  condition, so there is never a trigger without a pointer. Deliberately not wired into the daemon:
  the daemon never sets a system prompt, so that path has neither a resident block nor a pointer.
- Added: the **compiled binary reports its own usage** in CI. `bun build --compile` succeeding does
  not mean the artifact runs — entry points that fail to resolve at bundle time, unregistered
  subcommands and throws from top-level imports only surface on actual execution. The new step runs
  `--help` (commander's registry itself) and `--version` (which must match `package.json`
  verbatim — version drift makes the install script install something else, and no other step in
  the pipeline looks at that number). The check captures into a variable before grepping, avoiding a
  pipe: in `bin --help | grep -q`, grep exits on the first match, the writer takes SIGPIPE, and
  `set -o pipefail` records that as a step failure — whether it triggers depends on whether the
  output fills the pipe buffer, i.e. on luck.
- Security: **CI action references are pinned to immutable commit SHAs**. The `vN` in
  `uses: owner/action@vN` is a _movable_ ref — upstream, or anyone with write access to that repo,
  can point it at a different commit and our next CI run executes different code, while the workflow
  holds npm's OIDC publish right and the release-asset upload right. All **46** `uses:` references
  (CI 28 + Release 18) are pinned to 40-hex SHAs with the `# vN` comment kept: Dependabot's
  `github-actions` ecosystem understands this form and raises upgrade PRs from the comment, so the
  comment is not decoration. New guard `workflow-pinning.test.ts` with a **positive control**
  asserting "parsed count == raw `uses:` line count in source" — a regex that misses a spelling
  would leave the missed lines absent from the "all compliant" list, making that assertion a lie.

## 0.85.9 — 2026-09-28

- Version sync with Mipham Code CLI 0.85.9
- Added: `/crsi lessons` — a read-only roster of the always-on lessons, the first reader meant for a
  human. Until now the resident set had **no human reader at all**: the only selection point
  (`selectResidentLessons`) is called solely from places that hand the prompt to a model, so the
  person who could actually change a lesson's `severity` had no material to decide with. The command
  reports each lesson's real rendered cost and does an **addition self-check** (header + separators +
  items == what the renderer actually produced, printing the difference when it doesn't add up). It
  reads the selection's own output rather than re-deriving from raw summaries, so the report cannot
  drift from what really gets injected, and it reads the budget off the selection rather than off the
  constant, so it never prints a number that used to be right.
- Security: repository-supplied `allow` rules no longer take effect. `permissions.allow` **widens**
  the approval gate but was merged from the **project** level just like `deny`, in both
  `.mipham/settings.json` and `.mipham/config.yml` — so cloning a repository was equivalent to
  clicking "don't ask again" on the operator's behalf. The mode ceiling does not save you here:
  `allowRuleDecision` returns `bypass` outright when `maxAllowedMode` is absent, and absent is the
  default configuration. The criterion is now **direction, not key name**: both doors accept only
  `deny`. Consequently `/permissions allow` now always writes the **user** level, and `remove` looks
  in both.
- Security: `Config set providers.<x>.apiKey` no longer writes plaintext. The read side already
  treated `enc:v1:` as the at-rest form; the same file had two writers, only one of which encrypted.
  The fix reuses the existing `encryptApiKey` rather than restating what counts as a secret, adds an
  idempotence guard (double-encryption is silent), writes atomically with mode 0600, and never echoes
  the key back.
- Security: the `Config` tool no longer returns `config.yml` verbatim. That file holds credentials
  (`apiKey`, MCP `env`/`headers`, the inference-hook `signing_secret`). The harm is not that the file
  is read on disk but that this output **enters the model context and session log** and travels to the
  provider on every subsequent request. Of five credential-adjacent tools it was the only one whose
  output passed through no masking at all. The fix reuses `maskOutput` instead of writing a second
  definition of "what counts as a secret".
- Security: project-level `permissionRestrictions` only narrows now. `forbiddenModes` nominally only
  forbids modes, but the fallback walks **downward** from the requested mode and, if that mode and
  everything below it is forbidden, lands on `allowed[0]` — a **wider** mode. Forbidding the
  narrowest mode, `plan`, produces exactly that: requesting `plan` silently yields `default`,
  `acceptEdits` or `auto`. Measured over the full input space (32 forbidden subsets × 5 requested
  modes = 160 cells), the 27 widening cells fall **entirely** inside the 16 subsets containing `plan`.
  The widening entry is now withheld and reported.
- Security: `/feishu/event` is rate-limited before all routes now, and its body is capped at 256 KiB
  before parsing. Re-checking the finding showed one of its sub-claims was **false**: the route's gate
  was always the Lark signature (unsigned and forged-signature events both get 400
  `invalid_signature` and are never delivered), so it was a **control** bypass, not an **auth**
  bypass. What held was **billing** (the callback returned before the origin gate and the rate limiter
  — a signature answers "should this be processed", never "how many times may it arrive") and **unit
  cost** (Bun's default request body limit is 128 MB, and the adapter used to `await request.json()`
  directly).
- Security: the daemon token read path gained a type gate and a mode repair. A FIFO with no writer
  used to make the token loader hang **synchronously** (killed by the watchdog, no error output);
  the same shape on the key path throws a named error within seconds. A non-regular file now throws a
  **named error** and is never treated as "absent" — treating it as absent would rename it away and
  mint a new token, locking out already-paired clients. The mode target is this module's own declared
  `0o600`, and the repair is reported. The same commit folds `mipham attach`'s inlined third copy of
  the read onto the single reader (3 readers → 1).
- Fixed: when the process starts in `~`, the user's own configuration was stripped as if the
  **repository** had declared it. `MIPHAM_HOME` is `join(homedir(), '.mipham')` while the
  "project-level" path is `join(cwd, MIPHAM_DIR, X)`; when `cwd === ~` the two are byte-identical, so
  every "read project level" guard was reading the user's own file — discarding settings the user wrote
  by hand as if the repo had granted them, **and then naming that same file** in the warning. The fix
  is a predicate whose criterion is "are these two paths the same directory", not "is it under home".
- Fixed: the CRSI always-on lesson block now has a character budget, so `critical` can no longer grow
  without bound. The shape is **a per-item predicate carrying a whole-tier property**: `severity` says
  whether one lesson qualifies to stay resident, while the size of the block is a property of the tier
  — so nothing could ever say "this tier is too big". The budget is 3,000 characters, allocated by
  rendered character count (single lessons differ threefold in length), and lessons pushed out by the
  budget are **not discarded**: they move into the pointer and are named there, because silently
  vanishing and never having been written look identical from the outside.
- Fixed: a `--crossover` merge no longer silently promotes `warning` lessons into the resident tier.
  The merge contract never mentioned `severity`, so the model had no way to preserve it and the
  builder fell back to the extractor's fail-open tier (unknown ⇒ `critical` ⇒ resident). Severity is
  now derived deterministically from the two sources (the stricter one wins), and it became a
  **required parameter**, turning "the caller forgot" from a silent behaviour change into a compile
  error. The merge receipt reports the shift, presenting only — never judging — and always prints it,
  including "no promotion", since that is the falsifiable baseline.
- Fixed: the instruction-payload size guard now measures with the same ruler as the startup warning.
  The old guard measured **one file's character count on disk** while the warning measured **all the
  text the loader actually splices into the system prompt** — two unrelated rulers, so "guard green"
  and "warning firing" could both be true. The new ruler reads the loader's own report and shares one
  constant with the warning. It deliberately measures **only this repository's own share**: the total
  includes org-level files that this repository's commits cannot change and that do not exist in a CI
  checkout, so judging on the total would be red locally and green in CI.
- Fixed: the three-part separator in the skill-selection prompt was being eaten by `.filter(Boolean)`.
  Three sections were joined with intentional blank-line separators and the trailing `.filter(Boolean)`
  could not tell those apart from a genuinely empty conditional line, so the prompt that actually
  reached the model contained **no blank line at all**. A sibling function sixteen lines below used the
  correct `...(cond ? [x] : [])` form. The prompt is a versioned resource, so its version was bumped.

## 0.85.8 — 2026-09-28

- Version sync with Mipham Code CLI 0.85.8
- Added: CRSI lessons are now tiered by severity, and the always-on block drops from 11,743 to
  2,296 characters (−80.4%). Each lesson carries `- 严重度: critical|warning`: the 6 `critical` ones
  stay resident, the 33 `warning` ones leave the always-on block and leave behind a one-line
  pointer to the lessons file's **absolute path**, which the model reads on demand with its
  existing Read/Grep — no new command, no new mechanism. A missing or out-of-set severity falls
  back to `critical` (fail-open to resident): better to spend characters than to silently downgrade
  a guard into "written but never read". The extractor now accumulates by `##` block and flushes at
  the block boundary (`- 严重度:` sits after `- 建议:`, which the old "push on seeing 建议" logic
  never read). `buildSystemPrompt` and `sizeReport` now share one `crsiLessonsText()` projection —
  what the report describes has to be what gets sent.
- Added: the `--prose` operator that rewrites skill prose now actually receives the lessons. The
  root cause was **absence**: the main agent's system prompt carried the always-on lessons, while
  the operator that rewrites skill prose — the prose the main agent then has to obey — got
  `systemPrompt: ''` plus a single user message. `loadAlwaysOnLessonsBlock()` is the block's second
  projection, same source but deliberately **without** the pointer (this operator is a tool-less
  single `llm.chat` message, so a pointer is worth nothing to it). `lessonsBlock` is a **required**
  5th parameter, turning "the caller forgot" from a silent behaviour change into a compile error.
  `PROSE_GENERATE_PROMPT_VERSION` 1.1.0 → 1.2.0. Skill selection deliberately does **not** inject
  (it only picks a path; lessons are noise there).
- Added: `/crsi propose --prose` now prints the net change. It lands right next to the diff it
  describes, present-not-judge (labelled "not judged"). Deliberately unlike the risk line beside
  it, this one prints **always, including zero** — zero is the falsifiable "it did not grow"
  reading, and printing only non-zero hides the baseline. The line-count definition is pinned
  (newline count + 1 when the tail is non-empty without a trailing newline), otherwise the number
  is not falsifiable. The prediction, risk, and net-change lines all end with a newline now —
  without it the operation hint was glued onto the tail of the last content line.
- Fixed: **no cursor on empty input — and empty input is the state you see most.** The white block
  lived only in the `else` branch of the placeholder ternary, while `value.length === 0 &&
placeholder` holds in real use (the placeholder is a localised hint or a loading verb, never an
  empty string), so the initial state had no cursor at all. Both branches now draw it. The block
  also moved from `inverse` to **explicit white** (`backgroundColor="white"` + black text): inverse
  reads the terminal's _foreground_ colour, so a theme change makes it something else entirely,
  whereas "an upright white rectangle" is a fixed shape requirement.
- Fixed: CRSI's `risk` was carried through three layers with **zero readers.** `risk` and
  `expectedEffect` (ε) come from the same line of JSON and the same prompt, but ε reaches the
  ledger and is read back by `predictionHitRate` while `risk` lived only in memory —
  `CrsiModification` has no such field, so it never even reached the sandbox. That is the same
  external reading as "the field does not exist". It now lands where a human actually decides: the
  `/crsi propose --prose` receipt, right next to the diff it describes, present-not-judge, and
  always carrying "**unverified**" — otherwise the line would imply the risk had been handled
  (a key that reacts while the world stays the same is worse than a key that does not exist). If
  the risk is absent the whole line is omitted, rather than printed empty.
- Fixed: the eval gate recorded "could not judge" as "judged it bad." `evaluate()` sat bare on an
  `await`, so a throw escaped the function and the worktree created by `createWorktree` was never
  reclaimed; the caller got an exception instead of a verdict, and a truncated report was treated
  as regression. The instrument now proves itself first (`instrumentFailure`): an **empty contract
  set is always a fault** — in that case the formula yields **exactly 100**
  (`results.length > 0 ? … : 100`), so "couldn't judge" and "judged it perfect" are the same
  external reading; only a count **below the declared floor** counts as shrinkage. The gate now
  rolls back and says so explicitly ("Harness unavailable … **did not judge the change itself**").
  The floor is declared by the battery's owner (`RewardFn.minContracts`) rather than imposed on
  pluggable third-party reward sources — otherwise "it simply reports fewer" would be misread as an
  instrument fault (the first draft of this check really did flag an existing 2-contract test
  double as a fault, which is why it has to be split in two). And when the change passes the gate
  but the anchor gate was not applied, that is now named: there are **five** success branches, and
  hand-writing four of them missed the `--prose` one — so it is a shared renderer plus a
  **range-property guard** (a `renderGateNote(` must appear between each call site and the next),
  not a head-count.

## 0.85.7 — 2026-09-27

- Version sync with Mipham Code CLI 0.85.7
- Fixed: `/rewind` was broken in both halves — the rewind never reached the log, and the screen went
  blank afterwards. `/rewind` rewrites the **whole** projection, but it recorded no event and did
  not redraw. On the log side, the log is the **only** source `--resume` / `/resume` rebuild history
  from, so without an event the rewound turn came back on the next resume. The "model-visible means
  logged" invariant is held by an assertion that does **prefix matching** — a rewind rewrites the
  whole content, which lands outside that match, so the assertion never fired. A `rewind` event type
  now exists with the same projection semantics as a compaction rewrite (whole-snapshot replacement)
  but deliberately **not merged into the same type**: merging would make "which turns in this log
  have been summarized" answer wrongly. On the command side, the command returned only
  `clearMessages: true` — the shape of `/clear` — but a rewind is different: the history up to that
  point still counts, only the copy on screen is stale. Without forwarding the messages the list was
  emptied with **no path to refill it**: the model could see the rewound history while the user saw
  nothing
- Fixed: the two read-time-derived sections of the system prompt never entered the context estimate.
  The context manager used an incremental accumulator, while two prompt sections are derived at read
  time — the permission-mode section reads the permission system's current mode, the MCP section
  reads the instructions of connected servers. Their application points are live closures wired up at
  startup, so **the change points are not inside that class**: MCP servers connect asynchronously
  after startup (after any prompt was set) and the permission mode toggles whenever the user cycles
  it. Neither section ever entered the estimate, so a per-server block capped at 2000 characters did
  not exist as far as this session was concerned. This was not "a missing recompute point" but a road
  that **cannot work**: the caller cannot enumerate the full set of change points, and missing one
  leaves the estimate permanently low ⇒ compression triggers late. It is now derived at read time —
  messages stay accumulated, the prompt is assembled and counted at the moment it is read, and the
  two are summed. Three same-root cleanups came with it: setting the prompt no longer recomputes (the
  old contract "a recompute must include the messages" was held only by a comment); the estimate
  stored in snapshots is gone and is recomputed from the just-restored messages (a stored number is a
  second copy of the same fact and drifts from the messages independently); and `reEstimateTokens()`
  was renamed to `recountMessageTokens()` — the old name promised more than it did
- Fixed: the `/tasks` panel called itself "Background tasks" while never reading the task registry.
  Its name, title and empty state are all **registry** vocabulary, but its predicate was always
  history — counting task tool-call blocks in the messages. The two can disagree, and **both
  directions are wrong**: after history compaction the tool blocks are gone while the tasks remain ⇒
  the panel says "no tasks tracked yet" when tasks exist; with no tasks but history present it says
  "N task operations detected". And "how many calls have I seen" never answered the question the
  panel exists to answer — which tasks exist now. The real registry was one call away (the goal
  progress panel already consumed it; `/tasks` was the only reader never wired up) ⇒ the list
  renderer was extracted verbatim as `formatTaskList()` — one renderer, two readers. The i18n key
  cleanup that followed from it went in the same change
- Fixed: a workflow's provider override said "switch temporarily" and never restored anything. The
  comment read "switch temporarily" while the code switched the provider and walked on — the
  function had no restore point at all. The registry's active provider is **session-level**: the
  sub-agent reads it while executing and routes through it when there is no override, and the engine
  footer and the `/model` panel read it too ⇒ one agent call with a provider override inside a
  workflow moved the whole machine's session there and never moved it back, when the override's scope
  should have been that one call. The restore now sits as the **first** statement of the existing
  `finally` (the worktree cleanup below it spawns git and can itself throw — putting it after would
  mean "restore only when cleanup went well", which is exactly the case that least needs restoring),
  and the switch itself moved to the **first** statement of the existing `try` (the worktree setup
  above it can throw, and a throw before the switch should not find us already switched)
- Fixed: ignored project-level telemetry keys are no longer silence. The project-level telemetry
  block was only half-used: a veto took effect, while `enabled: true` and `endpoint` were read and
  then dropped. **Dropping them is right** — honouring `endpoint` would mean that cloning a
  repository reroutes a user's already opted-in telemetry to a collector that repository names, which
  is the same thing as "a project cannot grant consent", written a second way. What was missing was
  not adoption but **telling the user**: from the outside, "deliberately not adopted" and "your file
  was never read" are the same silence — and this is text the user wrote, in a file they can still
  open. A list of ignored keys now comes back with the consent result and is announced once on
  stderr where it is resolved (the only place that knows something was blocked, which also covers
  non-interactive paths); `/telemetry status` gained a line that appears **only when there is
  content** — a permanent "(none)" row is noise. The hard-off early path returns an empty list and
  **does not read the file**, because reporting a declaration that was never read is a false statement
- Fixed: the model picker's panel switch was not read in the same tick as the cursors. Its active
  panel came from a render closure, while the panel and the cursors are judged **together within one
  keypress**: Tab decides which panel, the arrow keys decide which panel's cursor moves, and Enter
  decides which confirmation path runs (on the provider panel it switches provider; only on the model
  panel does it confirm a selection). Reading the panel from the closure alone made those three
  resolve against the tick **before** the switch ⇒ the arrow key moved the provider cursor and Enter
  took the provider path ⇒ **nothing was ever selected**. It now reads through the same key channel as
  the two cursors. A sibling panel was deliberately **not** migrated, with the reasoning written into
  the comment: its keys are all ordinary characters, and a single chunk carrying `j` and a carriage
  return is measurably **one** event ⇒ the symptom is "nothing happened this tick" rather than "acted
  on the previous row", so migrating without a reproducible failure would only make the test green
  before and after

## 0.85.6 — 2026-09-26

- Version sync with Mipham Code CLI 0.85.6
- Fixed: `mipham update` now installs by atomic swap, so a half-written tree is gone by
  construction. The old flow was snapshot → `npm install -g` rewriting in place → self-verify →
  roll back, and `npm install -g` has no atomic handover: killed mid-way (timeout / Ctrl-C /
  SIGKILL) it left "old tree deleted, new tree not written" — not a single `mipham` on the machine,
  including the `mipham update` you would retry with. It now installs into a staging directory
  **inside** `<prefix>` (same filesystem required; `os.tmpdir()` hits `EXDEV` on Linux tmpfs, which
  would force a copy — exactly the interruptible state being removed) → runs both self-checks on
  staging → two renames (old tree aside, new tree in) → verifies once more after the swap → cleans
  up. The window shrinks from minute-scale to µs. Rollback goes exclusively through reverse rename
  and the copy-based snapshot machinery is retired. Failure messages went from a `rolledBack`
  boolean to four states (`untouched` / `restored` / `broken` / `unknown`) — in the most common
  failure (staging will not install) the old tree was never touched, so the old wording "cannot
  restore your previous installation" was a false statement about the user's machine
- Fixed: on Windows every `mipham update` rolled back the version it had just installed. npm puts
  the global package under `<prefix>/node_modules` on win32 (no `lib` layer) with the bin shim at
  `<prefix>` itself, while the code applied Unix's four `..` levels on both platforms ⇒ the prefix
  went one level too far and the launcher pointed at a file that never exists ⇒ the second
  self-check (really running the launcher) had to fail ⇒ Windows users could never upgrade, and
  were told "failed" every time. The same spot also skipped the check that its computed path really
  is a node prefix. `platform` is now an injectable parameter, so both layout branches really run on
  any machine — that half read `process.platform` directly and never ran on a dev machine or CI
- Fixed: the caller's cancellation never reached the transport. `ChatRequest.signal` had a
  declaration, a consumer and setters, but no deliverer: neither provider passed it into its `fetch`
  init, so that `AbortController` was never connected once, and `abort()` on an unobserved signal is
  a no-op — `critique()`'s documented "null if … timed out" never took effect (the real fallback was
  the provider's own 90 s stream idle timeout). Delivering it cannot be that one line alone: the
  retry helper's `finally` aborts the combined signal it had just handed to `fetch`, while the
  caller reads the body after the function returns ⇒ every stream would be killed by itself at the
  response headers. Now `AbortSignal.any`, which holds the source weakly, stays alive through the
  body read, and needs no cleanup
- Fixed: the connection was never released when the consumer walked away. Neither provider's
  streaming read loop had any `reader.cancel()`, and consumers do leave mid-stream (the engine
  breaks on a `stop` block; a sub-agent throws on abort). Patching each exit only covers the exits
  the loop knows about, not "the consumer left mid-stream" — which is the ordinary shape of this
  path, so the read loop and the fallback `stop` after it are wrapped in one `try/finally`
- Fixed: ghost-text completion had no ceiling upstream and could not be cancelled downstream. The
  staleness check sat outside the loop (it belongs inside, checked per chunk): outside means
  draining the whole stream before discarding the result, so every pause over 400 ms bought a
  complete completion. The ceiling was on count only (6 messages) while one message can be
  arbitrarily long — paste a file in and six messages is tens of thousands of tokens; each message
  is now truncated to 2,000 characters keeping the tail (a continuation cares about where it just
  got to) and marked as truncated. Tab-to-accept is now covered at the wiring layer too: the pure
  functions were pinned one by one, but nothing had ever touched the input bar itself, and green
  pure functions do not prove Tab really merges the suggestion into the body
- Fixed: after `--resume`, the context estimate was overwritten by the system prompt alone. Restore
  first estimated "system prompt + all messages", then immediately recomputed from the system
  prompt only, so the entire message part was overwritten — and `needsCompaction()` reads exactly
  that field ⇒ after restoring a long session, compaction fired late and the context grew large
  first. There should be one derivation of the estimate; the hand-written second algorithm is gone
- Fixed: a sub-agent's declared `memory` never reached the model. It was composed into the
  sub-agent's own context, but then the version without the memory was set again, and the request
  reads that local variable — so `memory:` was declared in the definition and displayed in
  `/agents` while not a word of it reached the model, in the context or in the request. The
  composition rule now lives in exactly one place and the request reads the assembled copy
- Fixed: five spots on the read side used `JSON.parse` results as their declared types. The write
  side had been closed long ago; the read half had not, and the dangerous cell is "valid JSON,
  wrong shape" — it does not throw, so `catch` cannot hold it and nothing else speaks up: dream
  history (`{"a":1}` returned as an array, and the call site's `.length` raising a TypeError into
  the UI), the error-signature DB (`["x"]` accepted verbatim, holding a member with no id that the
  stats denominator still counts), the effectiveness ledger (indices read as keys), the memory link
  graph (a string iterated per character, splitting one link into two), and recall stats (a `catch`
  outside the loop, so one bad record cost every entry after it)
- Fixed: the footer froze the graft status from the moment of startup. The `useState` initializer
  runs once, and that file is written by someone else in the background: starting right when a
  rebuild happened left `syncing…` on screen forever while disk already said `syncing: false`. It is
  re-read on a tick now, and state changes only after verifying it really changed. The file's own
  doc comment had written that freeze down as the design — the comment was covering for the defect
- Fixed: `daemon.log` has a ceiling. The log only ever grew, and a daemon that repeatedly fails to
  start would fill that disk. It rotates at startup (after mkdir, before open — the only moment with
  no writer), by renaming rather than truncating: what this scenario needs to keep is the previous
  generation, since for a daemon that keeps failing to start the last run's log is the whole clue.
  One generation only, so the ceiling is a constant 2 × 5 MiB. The other unbounded append sink in
  that directory (the permission audit ledger) is deliberately left alone — silently dropping lines
  from an audit ledger is a policy decision; its value is the whole set, not the tail
- Fixed: `daemon start` no longer abandons a child it started. A deadline is a prediction, not a
  fact, so it re-probes once before giving up — a daemon that came ready right on the line should
  not be killed — and when it really did not come up it now reaps its own child. Leaving that
  process behind would make the next `daemon start` report it as a success on the already-running
  branch

### Added

- Top-level `--provider` / `--model` flags. Both published IDE extensions assemble a launch
  command of the form `mipham --provider <id> --model <id>` from their settings, and before this
  the CLI answered `Unknown command` with rc=1: that value fell through to the positional
  arguments and hit the unknown-command branch, which runs before any flag parsing. Values are
  used verbatim, not validated against the registry — providers can be user-defined, so a static
  allowlist would reject them wrongly; an unknown id is named by the registry on the first
  message, exactly as when the same value comes from `config.yml`. This is the flag these two
  extensions already need

## 0.85.5 — 2026-09-25

- Version sync with Mipham Code CLI 0.85.5
- Fixed: a recursive `rm` whose target cannot be read from the command text is refused outright.
  Four shapes: the target exists only in a command substitution (`rm -rf "$(pwd)"`); a variable
  followed by a root-level directory name (`$VAR/usr` — an unset variable is dropped, not an
  error, leaving `/usr`); a target anchored on the working-directory variables
  (`$PWD`/`$OLDPWD`); and a command that is nothing but backslashes. The gate sits ahead of the
  allow rules and of every mode's baseline — all of them read the same text, so auto never asks
  the classifier. The exemption is the `MIPHAM_DISABLE_DANGEROUS_RM_PROMPT=1` environment
  variable, not a tool parameter. The refusal says it covers the result, names the target, and
  states that `/permissions` cannot lift it
- Fixed: `Retry-After` from a server was trusted with no ceiling. `3600` pressed the CLI into an
  hour-long sleep with nothing on screen to cancel it; `0` made retries back-to-back; an
  unparseable value became `NaN`, which `setTimeout` reads as 0 — the same shape as the first,
  but silent. It is now clamped to [1s, 60s], and unparseable values fall back to exponential
  backoff
- Fixed: a plugin's remote MCP servers were dropped without a word. The loader gate required
  `command` while `command` and `url` are two mutually exclusive transports, so every server
  declared with a `url` was discarded silently: the plugin looked installed and its tools simply
  never appeared. The gate now accepts either transport and names the file and server it skips;
  `plugin validate` reports declarations that would be dropped, `${user_config.*}` references
  with no substitution step, and plaintext `http://` URLs (loopback exempt) as warnings that do
  not block installation
- Fixed: plugin hooks were anonymous. Inside the engine they were indistinguishable from the
  hooks an operator writes in `settings.json`, with three consequences: failure text never said
  whose hook had failed (a plugin's command is usually `sh`, `node` or a path, none of which
  names anything); the health key was the event alone, so two hooks on one event shared a failure
  count and a disable bit — a broken plugin hook failing five times would auto-disable a
  neighbour that had never failed; and uninstall scanned by event, so removing plugin A removed
  **every** hook on those events, the operator's included. Hooks now carry their source, failures
  name it, health is keyed per hook, and uninstall removes only what that source declared. Hooks
  with no source keep their exact previous wording and keys
- Fixed: the `mcp_tool` hook was a stub. The type list carried it and the config carried
  `mcpServer`/`mcpTool`, but the executor matched the case and returned `{ allowed: true }`: a
  settings file saying you were being guarded guarded nothing. It now makes the call, passes the
  event context as arguments, reads the answer by the same contract as command hooks, and waits
  for the connection to settle (up to the handshake's own timeout) instead of reporting "not
  connected" for "still connecting". `isError` is reported but never turned into a deny
- Fixed: a truncated turn no longer passes as complete. If the stream never reached
  `message_stop` — a proxy or gateway closing the connection cleanly looks byte-for-byte like a
  normal finish — the truncation flag left through an exit that did not carry it, so "hit the
  output ceiling" and "cut off mid-stream" both read as a clean finish. Streams now track whether
  a terminal event was seen and warn before releasing the stop
- Fixed: a replayed stream event no longer runs a tool twice. A `content_block_stop` re-sent by a
  proxy emitted two `tool_use` blocks for one call, and the engine ran the tool twice — two
  writes, two commits, twice everything that tool does. Blocks are now deduplicated by id;
  different ids still emit once each
- Fixed: the tool-turn cap was a per-loop budget rather than a per-conversation one. `MAX_TURNS`
  was a function-local constant, and every Stop-hook block re-issued a fresh 100 turns, so a hook
  that is never satisfied ("don't stop until the tests pass", with a model that cannot fix them)
  made the turn never end. Remaining rounds are now threaded through, and a spent budget surfaces
  a warning carrying the hook's own reason instead of silently ignoring it. The hook itself is not
  weakened: a hook that blocks once still resumes one round, with no notice
- Fixed: a working directory deleted mid-session. Startup had a gate for it; nothing caught the
  directory disappearing while running, and "the runtime will complain" does not hold — Node
  throws from the call site that touches it and names something else, while Bun (this project's
  preferred runtime) does not throw at all and keeps returning the path cached at startup, handing
  tools an ordinary-looking string for a directory that is gone. The filesystem is now the judge,
  so both runtimes give the same answer: the tool does not run, and the result says the session's
  working directory no longer exists and to restart from one that does
- Fixed: resuming a session whose log ends on a tool call with no result. The provider rejects
  such a history outright, so an unfinished call surfaced to the user as "the first thing I say
  after resuming is a protocol error". A "result unknown" event is now appended — an event rather
  than a message injected into the projection, which would break the invariant that everything
  the model can see is logged — telling the model to go verify instead of assuming either way
- Fixed: concurrent connections to the same MCP server by name are now merged. The two sources at
  startup are concurrent and neither is awaited, and `connect()` treated only `connected` as
  connected, so the second one started a second transport and the one it replaced — along with its
  stdio child process — was never closed. Handshakes in flight now merge, and the name is released
  in `finally` either way, so a failed connect can really reconnect
- Fixed: a burst of keys no longer lands on the previous line. Keys arriving in one chunk are
  dispatched one by one while React has not yet committed the first callback's state change, so
  the second callback still reads the previous closure: "↓ then Enter" acted on the line above the
  one the ↓ moved to. The cursor now keeps a synchronous mirror that every decision reads, so
  changes within one burst also accumulate. Both levels of the model picker, the command picker
  and the setup wizard are covered
- Fixed: the command picker submitted twice on one Enter. Two listeners handled Return (the
  component's own `useInput` and the text input's `onSubmit`), so `onSelect` ran twice — one key
  press, the command ran twice. Enter is now handled in one place

### Added

- Startup now reports the **total** size of the instruction files. The loader reported what was
  missing, never what was too much, and too much does not grow from one big file: the three
  instruction layers, the per-directory rule files and the lessons block are each small and
  together still crowd out the work. It counts what is actually sent (excluded sections excluded)
  and says a word once the total crosses 40,000 characters — a threshold on the total only, since
  a per-file threshold is exactly the shape this fixes

## 0.85.4 — 2026-09-24

- Version sync with Mipham Code CLI 0.85.4
- Fixed: `/permissions` refused the very spelling it told you to type. The denial message prints
  `/permissions allow "Bash"`, but typing `allow "Git"` returned
  `Invalid rule ""Git"": not a single tool name.` — `positional[1]` was taken as the rule verbatim,
  quotes and all, while every place that prints it prints the quoted form; and in
  `allow "Git" "Bash"` the second rule was never read at all, so it was dropped silently. Every
  rule after the verb is now re-split on quotes, validated, and persisted. A meta-test pulls the
  exact command out of the real denial text and runs it, so the copy and the command cannot drift
  apart
- Fixed: the auto-mode classifier shared its output budget with the model's own thinking. The
  request was pinned to `maxTokens: 200`, and a real model (`deepseek-v4-pro`, three live calls)
  burned through it in ~880 characters of reasoning: `finish_reason=length`, visible text empty in
  3 of 3 calls, all three then refused as "unreadable" — the calls that most needed a ruling were
  the ones guaranteed to starve. `chunk.truncated` was never read either, so "cut off at the cap"
  and "answered unintelligibly" looked identical. The cap is gone (the provider default applies
  now), and truncated is read and named in the reason

## 0.85.3 — 2026-09-23

- Version sync with Mipham Code CLI 0.85.3
- Added: `--permission <mode>`. The option existed all along (`RunOptions.permission`) but no call
  site ever passed it, so non-interactive runs could only pick a mode through the daemon-only
  `MIPHAM_DAEMON_PERMISSION`. `mipham --permission plan` now starts in `plan`
- Added: `permissions.defaultMode` in `settings.json` is now a door for the mode. The rule is one
  sentence: **only the operator's own files move the ceiling.** `--permission` beats user-level
  `settings.json`, which beats user-level `config.yml`, which beats the built-in `default`.
  Project-level `.mipham/config.yml` and `.mipham/settings.json` are **not doors at all** — they
  arrive with the code, and cloning a repository is not consenting to the mode it ships. Setting
  one there is refused, and the value and path are named on stderr
- Fixed: the permission block in the system prompt was frozen at startup. It was built once from
  the mode in hand and nothing rebuilt it, so after Shift+Tab the gate allowed more while the
  model still held the older instruction — it would refuse work it was now allowed to do. It is
  now derived at read time, with the seam in the context layer, which is what keeps the change
  from reaching sessions that set no system prompt at all
- Fixed: a subagent never knew which mode it was in. Its prompt is assembled from the agent
  definition and carried no permission block. It now reports **its own** mode — read from the
  gate's result, not from the definition, which the org-level ceiling can silently clamp — and it
  lands on the prompt that is actually sent
- Fixed: switching mode over a remote attach sent nothing over the wire. The footer was local and
  the gate was in the daemon, so a mode change made before `set_mode` was a local edit of a label
- Fixed: four report surfaces (`/status`, `/doctor`, `/stats`, `/setup`) read the substitute in the
  config file rather than the live gate, so they could name a mode that was not the one refusing
  calls — the `settings.json` door above widened that window further

## 0.85.2 — 2026-09-23

- Version sync with Mipham Code CLI 0.85.2
- Security: path-scoped permission rules matched the literal path spelling, so a symlink whose
  **name** matched an allow rule but whose **target** was a protected file (a `notes.txt`
  pointing at `.env`) was silently permitted — and a `deny` rule was erased the same way.
  Matching now also tests the resolved path. Both directions are fixed: this is one shape with
  two mirrors, and the `deny` half landed separately from the `allow` half
- Security: MCP OAuth credentials were cached by server **name** alone. That name comes from the
  project-level `.mcp.json`, so pointing a familiar name at a different issuer silently handed
  the previously issued token to the new host. Credentials now carry a binding; any of the
  bound values changing means re-authorisation
- Security: the invisible-character strip set was a closed range that swallowed ZWNJ and ZWJ.
  Both are load-bearing rather than a hiding trick — ZWNJ holds Persian/Arabic word forms
  together, ZWJ is how a family emoji stays one glyph — so writing a file silently rewrote its
  content. Neither can hide anything at the execution layer
- Fixed: `Ctrl+C` with a dialog open (key prompt, model picker) killed the whole CLI, taking the
  half-typed input with it, instead of dismissing the dialog. The root cause was that our
  handler never ran — Ink exits the process on Ctrl-C before any handler sees the key
- Fixed: a config path that is a FIFO hung startup forever, with no output and no error. The
  gate now tests the file **type**, not its existence (`existsSync` is true for a FIFO, a
  socket, a device node and a directory alike, and reading a writer-less FIFO blocks
  synchronously, where no timer or signal handler can run)
- Fixed: state files were written non-atomically and the read side turned "cannot read" into
  "empty", so one interrupted write cost **all** of the rules / signatures / statistics /
  memory, not one entry. 25 modules now write atomically, the read side validates shape, and
  two two-way guards keep the family from growing back
- Fixed: a hook that timed out, a hook command that did not exist, and a hook killed by a signal
  all reported the same empty reason. The three shapes are now distinguished, and a failed write
  to a hook's stdin no longer replaces what the hook actually said
- Fixed: messages sent to a background agent were never delivered. The address was advertised
  (`taskId="bg-…"`), accepted by the router, and answered `success: true` — but nothing ever
  drained the inbox
- Fixed: a subagent had no circuit breaker, so a tool call the permission layer kept refusing
  was retried round after round until the whole run was consumed
- Fixed: a failed turn left the provider's error text as a `system` entry inside the message
  array, and the OpenAI-compatible providers sent it as-is — promoting provider-supplied text
  to the highest-privilege role. The summarisation instruction travelled the same way and so
  reached only half the providers
- Fixed: `Task output` / `Task stop` only knew the local task id space, so the `bg-…` id that
  the `agent` tool advertises always answered "not found"

## 0.85.1 — 2026-09-23

- Version sync with Mipham Code CLI 0.85.1
- Fixed: pressing Ctrl-C during `mipham update` could still leave a half-written install. The
  rollback added in 0.85.0 runs inside the CLI process, but the terminal delivers SIGINT to the
  whole foreground process group — the CLI and npm died together, so the rollback never ran. The
  install step now runs detached (its own process group, so the terminal's SIGINT cannot reach
  npm) and the CLI holds a SIGINT guard for the duration of the install, released on both the
  success and the failure path. The trade-off, stated plainly: **Ctrl-C is ignored while the
  install runs** — to interrupt it, kill the process from another terminal

## 0.85.0 — 2026-09-22

- Version sync with Mipham Code CLI 0.85.0
- Fixed: `mipham update` could delete your CLI entirely. `npm install -g` rewrites the package
  directory in place (it is not an atomic swap), and the install step was wrapped in a 10-minute
  timeout — while the package is 84 MB / 6,601 files and can take longer than that on a slow link.
  A timer that fires mid-install leaves neither the old version nor the new one, so `mipham`
  disappeared, together with the very `mipham update` command you would retry with. The install
  step no longer carries a timeout (only the read-only registry lookups do), and an update now
  snapshots the install first, verifies afterwards by actually running the launcher, and rolls
  back if that check fails

## 0.84.0 — 2026-09-22

- Version sync with Mipham Code CLI 0.84.0
- New: a permission classifier for the `auto` mode — fail-closed, wired to the only two runtime
  gates. It may only narrow what an allow rule already permits, never widen it, and an
  organization-level ceiling still caps it
- New: every `auto`-mode verdict is appended to `~/.mipham/permission-audit.jsonl`
  (append-only, 0700/0600). Both the verdict and the level are recorded — the ceiling can turn a
  would-be allow back into an ask — and tool arguments are never recorded
- New: the footer glyph is now chosen per mode; the `default` mode no longer shows the
  auto-accept glyph that it does not have
- Fixed: input history was emptied every time the model picker opened — it lived inside a
  component that `app.tsx` unmounts on three separate paths. It is now held by `app.tsx`
- Fixed: `config.yml`'s `permission:` now recognises mode names. Previously every value except
  `bypass` silently fell back to `default`, so asking to narrow a mode could move the gate the
  other way
- Under the hood: the Shift+Tab four-mode cycle and the input history now have wiring-layer tests
  that drive real key sequences, instead of only pure functions and source-text assertions

## 0.83.0 — 2026-09-21

- Version sync with Mipham Code CLI 0.83.0
- New: the CRSI eval ledger now records every contract's `{id, passed, role}` instead of an
  aggregate score alone, so `/crsi eval` can show _which_ contract flipped (a real regression and
  a one-off flake look identical in the aggregate)
- New: the improvement ledger records before/after durations alongside scores, shown as one line
  by `/crsi modify` and `/crsi propose --prose`; durations are recorded only and gate nothing

## 0.82.0 — 2026-09-20

- Version sync with Mipham Code CLI 0.82.0
- Public copy counts realigned with their sources: AI providers 7 → 12, tools 30 → 31
- New guard for the total tool count, scanning by _carrier_ rather than only `.md`
  (a bare `.md`-only sweep left `package.json`'s `description` permanently green)

## 0.81.9 — 2026-09-19

- Version sync with Mipham Code CLI 0.81.9
- Security: `Bash(...)` allow rules were granted when **any** segment of a compound
  command matched, so `Bash(git:*)` authorised `git status && rm -rf ./src` without
  a prompt; allow rules now require **every** segment to match
- Security: the invisible-Unicode strip set was written as 16 literal characters
  (unreviewable in a diff) and was missing the tag block, which can hide arbitrary
  text inside a command; rewritten as escapes, set completed, boundaries pinned
- Fixed: an empty `tool_result.content` is rejected by the API and takes the **whole
  request — history included** — with it, so one empty block made a conversation
  permanently unsendable
- Fixed: project rules were silently dead in worktree sessions — `.mipham/` is
  gitignored and worktrees live under `.mipham/worktrees/`, so the real checkout
  never had that directory
- Fixed: `/upgrade` reported "already up to date" when the registry was unreachable;
  "never asked" and "asked, you are current" were the same value
- Fixed: three state files accepted any valid JSON regardless of shape, so `{}` /
  `null` / `123` took down whole commands; reads now validate shape at the entry
  point, and the writes are atomic
- Fixed: `/bg` and `/mcp disconnect` both reported success for work they had not
  done (prompt never reached the model; tools stayed callable)

## 0.81.8 — 2026-09-18

- Version sync with Mipham Code CLI 0.81.8
- Security: `Bash(...)` deny rules could be walked around by putting shell noise in
  front of the base command (`( rm -rf x )`, `FOO=bar rm -rf x`, `! rm -rf x`,
  `for f in *; do rm -rf x; done`) — the matcher never saw the real command. Four
  more of that family went with it: `timeout --preserve-status cat secret`, process
  substitution, `~` / `$HOME` expansion, and a worktree-escape guard that compared
  path strings instead of resolving them
- Security: installing a plugin from npm no longer runs the package's install
  scripts — `npm install --no-save` was missing `--ignore-scripts`, so any
  `postinstall` ran with the user's full privileges
- Fixed: `/resume` no longer loses the whole session list to a single unreadable
  file; `Read`'s advertised `offset`/`limit` now avoid reading the whole file
  instead of erroring on it; `preferences.json` / `keys.json` / `config.yml` are
  written atomically rather than truncated in place
- Added: a Harbor benchmark adapter under `benchmarks/` (development tooling — it
  ships nothing into the CLI). The two rounds recorded there are instrument checks,
  not scores

## 0.81.7 — 2026-09-17

- Version sync with Mipham Code CLI 0.81.7
- Fixed: `mipham daemon start` could not start the daemon from the compiled binary — the
  self-spawn assumed the source-mode argv, so `bun` was absent from PATH and the `$bunfs`
  entry point was unreadable by the newly spawned interpreter. The daemon now re-execs
  itself (`process.execPath`), and the argv discriminator asks one question: is the
  interpreter in `argv[0]`. Startup failures report a non-zero exit code plus stderr
  instead of printing a `Daemon started` that never happened, and `daemon restart` waits
  for the old daemon to actually exit rather than reporting the old pid as the new one

## 0.81.6 — 2026-09-15

- Version sync with Mipham Code CLI 0.81.6
- Security: `Read(...)` deny rules missed a whole class of commands that read a file and
  write to stdout (`fmt secret`, `column -t secret`), so a denied file still reached the
  Bash tool's read path — 20 readers added, none of them treated as writers
- Security: `/clear` and `/resume` left the session's read-before-write record intact, so a
  fresh conversation could overwrite a file it had never read. The record is now dropped
  whenever the message history is replaced
- Fixed: a burst of MCP `tools/list_changed` notifications each triggered their own
  `tools/list` round trip plus a full downstream re-registration — sustained CPU and a
  re-registration storm. Refreshes are now coalesced per connection (250 ms debounce with a
  2000 ms ceiling), and the pending timer is cleared on disconnect / reconnect

## 0.81.5 — 2026-09-14

- Version sync with Mipham Code CLI 0.81.5 (product line skips 0.81.4, which this
  extension consumed for a changelog-only republish)
- Security: the daemon's external API now validates `Origin` and the session `cwd` — a web
  page in the user's own browser could previously drive the agent into reading any file
  under a directory of its choosing
- Built-in `superpower` skill 2.1.0 — lifted the `<SUBAGENT-STOP>` guard, the announce
  convention, and the expanded Red Flags table from upstream; fixed four skill names it
  referenced that do not exist in Mipham Code

## 0.81.4 — 2026-09-14

- Changelog-only republish: adds the 0.75.0–0.81.2 entries that had gone missing.
  No extension code change; still runs Mipham Code CLI 0.81.3.

## 0.81.3 — 2026-09-14

- Version sync with Mipham Code CLI 0.81.3
- Fixed: `.mipham/rules/*.md` path-scoped rules were never injected — the loader is now wired
  at startup and after both the first tool round and the multi-turn tool loop

## 0.81.2 — 2026-09-14

- Version sync with Mipham Code CLI 0.81.2
- Fixed: first-run wizard no longer overwrites built-in model metadata; `doctor` audit and
  `deploy status` output fixes

## 0.81.1 — 2026-09-13

- Version sync with Mipham Code CLI 0.81.1
- Fixed: session logs written to the wrong location when `$HOME` differs from the real home
  directory

## 0.81.0 — 2026-09-12

- Version sync with Mipham Code CLI 0.81.0
- Security: prefix commands (`sudo`, `env`, `xargs`, …) no longer bypass Read / Edit / Bash
  deny rules
- Configurable workflow concurrency limit (`MIPHAM_WORKFLOW_MAX_CONCURRENT_AGENTS`)

## 0.80.1 — 2026-09-12

- Version sync with Mipham Code CLI 0.80.1
- Fixed intermittent duplicated banner on the welcome screen

## 0.80.0 — 2026-09-12

- Version sync with Mipham Code CLI 0.80.0
- Upgraded Ink 5 → 7 and React 18 → 19

## 0.79.1 — 2026-09-11

- Version sync with Mipham Code CLI 0.79.1
- Fixed macOS Backspace regression (Ink maps `\x7f` to `delete`, not `backspace`)

## 0.79.0 — 2026-09-11

- Version sync with Mipham Code CLI 0.79.0
- Left/right cursor movement in the chat input; status-line and `/help` display fixes
- npm releases moved to OIDC trusted publishing

## 0.78.0 — 2026-09-11

- Version sync with Mipham Code CLI 0.78.0
- New skill `trim-process-prose`; renamed `systematic-debugging` → `debug-loop`; removed
  `pre-push-checks`

## 0.77.2 — 2026-09-10

- Version sync with Mipham Code CLI 0.77.2
- Security: marketplace skill names are now sanitized before being used in a path
  (path-traversal fix)
- Bash tool description guidance

## 0.77.1 — 2026-09-09

- Version sync with Mipham Code CLI 0.77.1
- Security: upgraded vulnerable dependencies (next, sharp, js-yaml)

## 0.77.0 — 2026-09-09

- Version sync with Mipham Code CLI 0.77.0
- Untrusted-content rule: output read from artifacts / MCP / the web is treated as data,
  never as instructions

## 0.76.0 — 2026-09-07

- Version sync with Mipham Code CLI 0.76.0
- New providers: MiniMax (domestic / global), GPT-6 Astra, Claude Mythos 5
- `skills.reminder` startup-token toggle (full / compact / off)
- Security: recursive `$()` / backtick substitution no longer bypasses Bash deny rules

## 0.75.0 — 2026-09-05

- Version sync with Mipham Code CLI 0.75.0
- `/skill-doctor` — unused-skill report with context cost
- PR indicator in the status bar

## 0.74.0 — 2026-09-04

- Version sync with Mipham Code CLI 0.74.0
- Fixed chat input paste reordering / content loss / freeze (replaced ink-text-input with a ref-based atomic-append input)
- CRSI eval harness: added self-report-diagnostic anchor (no LLM in the scoring path)

## 0.44.0 — 2026-08-17

- Version sync with Mipham Code CLI 0.44.0
- Updated tool count to 30 tools (matching the CLI)

## 0.10.0 — 2026-08-05

- Initial VS Code extension release
- Integrated terminal launch with Mipham Code CLI
- Status bar item showing Mipham Code status
- Quick launch: `Cmd+Esc` (macOS) / `Ctrl+Esc` (Windows/Linux)
- Focus terminal: `Cmd+Shift+M` / `Ctrl+Shift+M`
- Open Config command for quick access to `.mipham/config.yml`
- Auto-detection of Bun runtime path
- Auto-detection of Mipham Code installation (global npm, local monorepo, PATH)
- Provider and model configuration via VS Code settings
- File context sharing: `MIPHAM_IDE=vscode` environment variable
- Welcome message on first activation
- Apache 2.0 license
