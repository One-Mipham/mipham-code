/**
 * Mipham Code — Slash Command Registry
 *
 * All commands mirror Claude Code's UX so users need zero re-learning.
 * Commands marked [stub] are recognized but indicate WIP status.
 */
import type { QueryEngine } from '../core/engine'
import type { MiphamConfig } from '../shared/index.ts'
import { formatContextWindow } from '../shared/format'
import { maskSecrets } from '../core/secret-mask'
import { sanitizeInlineField } from '../shared/sanitize'
import { internalGitEnv } from '../shared/git-env'
import { truncateSkillDescription, type SkillsLoader } from '../skills/loader'
import { loadSkillUsage } from '../skills/usage'
import type { PluginManager } from '../plugin/plugin-manager'
import { renderReviewCard } from '../plugin/plugin-review'
import {
  expandClaudeCommand,
  getClaudeCommand,
  listClaudeCommands,
  setReservedCommandNames,
} from '../plugin/claude-commands'
import type { Message, ModelTier, PermissionMode } from '../shared/types.js'
import type { CopyPickerItem } from './copy-picker'
import type { InstallState, UpdateStatus } from '../shared/update'
import { McpClient } from '../mcp/client'
import { registerMcpServerTools, unregisterMcpServerTools } from '../mcp/registry'
import { buildCapabilityReport, type CapabilityLedgers } from '../core/capability-inventory'
import { formatFixRate, isAutoFixable } from '../core/error-signature-db'
import { InstructionsLoader } from '../core/instructions'
import { formatInsightsReport, loadSessionLogs, summarizeSessions } from '../core/session-insights'
import { formatSessionSearchReport, searchSessions } from '../core/session-search'
import { UNDISPATCHED_EVENTS } from '../core/hooks-config'
import { findDerivableSections, DERIVABLE_HINTS } from '../core/claude-md-audit'
import { miphamHome, workflowScriptDir, workflowScriptDirs, worktreeRoot } from '../core/paths.ts'
import { fixDoctor, fixConfig, fixCache, selectRepoClaudeFiles } from '../core/fix'
import { fixCodeTarget } from '../core/fix-code'
import { homedir } from 'node:os'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  runCrsiModification,
  approvePending,
  rejectPending,
  hasPending,
  setPendingProbation,
  setPendingDecisionTarget,
  proposalDecisionId,
  getPendingModification,
  getPendingDecisionTarget,
  stagePendingUserLessons,
} from '../core/crsi-modify'
import {
  diagnoseAttempt,
  diagnoseGateRejection,
  endDirection,
  ensureOpenDirection,
  findOpenDirection,
  formatDirectionLine,
  readDirections,
  recordDirectionAttempt,
  type CrsiDirection,
} from '../core/crsi-direction'
import {
  settleProbation,
  formatProbationLines,
  invalidationLabel,
  PROBATION_WINDOW,
  readProbations,
} from '../core/probation'
import {
  produceCrsiProposal,
  produceRuleProposal,
  produceProseProposal,
  produceCrossoverProposal,
  selectCrsiSignal,
  collectSkillFiles,
  PROSE_GENERATE_PROMPT_VERSION,
  proseProposalId,
  hasProposedProse,
  appendProseProposal,
  clearProseProposals,
  loadAlwaysOnLessonsBlock,
  buildResidentLessonReport,
  extractCrsiLessonSummaries,
  selectResidentLessons,
  formatNetChange,
  computeNetChange,
  formatSeverityShift,
  LESSONS_FILE,
  MANAGED_RULES_FILE,
} from '../core/crsi-producer'
import {
  collectSessionFailureSignals,
  ingestSessionFailureSignals,
  renderSessionFailureReport,
  sessionFailureSignalsToInsights,
  isNonActionableSessionFailureClass,
} from '../core/crsi-session-failures'
import {
  findLessonsFile,
  findRepoLessonsFile,
  userLessonsPath,
  USER_LESSONS_HEADER,
  readPendingLessons,
  readSignals,
  readySignals,
  splitLessonBlocks,
  pendingToInsights,
  pendingLessonsMarkdown,
  rankPendingSignals,
  renderInboxReport,
  ignoredSignalsPath,
  filterIgnoredSignals,
  loadIgnoredSignalKeys,
  recordIgnoredSignals,
  clearSignals,
  signalKey,
  signalOccurrences,
  meetsSignalThreshold,
  refreshPendingLessons,
  appendSignals,
} from '../core/crsi-inbox'
import { ingestBenchFailureSignals, signalsFromCaptureFailures } from '../core/crsi-bench-signals'
import { recordEngineMeasurement } from '../core/crsi-engine-measure'
import { rollbackMergedCommit } from '../core/crsi-rollback'
import {
  collectStructuralTargets,
  produceStructuralProposal,
  structuralProposalId,
  hasProposedStructural,
  appendStructuralProposal,
  structuralTargetLevel,
} from '../core/crsi-structural'
import { runCrsiCycle, renderCrsiCycleSummary } from '../core/crsi-cycle'
import {
  appendHandoffRecord,
  handoffPath,
  prepareHandoff,
  readHandoffs,
  renderHandoffPreview,
  renderHandoffReport,
  resolveHandoffTarget,
  runHandoff,
} from '../core/crsi-handoff'
import { PROTECTED_PATHS } from '../core/crsi-sandbox'
import { buildRsiPositioning, type RsiHumanBaselineSummary } from '../core/rsi-positioning'
import { loadRevoked, recordRevocations, syncRevocations } from '../core/crsi-revocation'
import { buildReviewReport, dueLessons, recordReviews } from '../core/crsi-review'
import { revocationKey } from '../core/crsi-lesson-key'
import { buildRetirementReport, readRetirementEvidence } from '../core/crsi-retirement'
import { submitAutoRuleCandidate } from '../core/crsi-auto-rules'
import {
  buildLessonRetirement,
  buildManagedRuleRetirement,
  RETIRE_MANAGED_RULES_FILE,
} from '../core/crsi-retire'
import { renderArchiveReport } from '../core/crsi-archive'
import { formatNewlyWrongLine, renderNewlyWrongReport } from '../core/crsi-displacement'
import { formatSplitHalfLine, renderSplitHalfReport } from '../core/crsi-split-half'
import { formatFlipsLine, renderFlipsReport } from '../core/crsi-flips'
import { renderLockInWatchdogReport } from '../core/crsi-lockin-watchdog'
import { formatExactPairsLine, renderExactPairsReport } from '../core/crsi-onus-pairs'
import {
  computeAdvancement,
  formatAdvancementLine,
  latestPriorAttempt,
  renderAdvancementReport,
} from '../core/crsi-advancement'
import {
  collectConsolidationCandidates,
  computeConsolidationSelection,
  renderConsolidationReport,
} from '../core/crsi-consolidation'
import { computeTransferMatrix, renderTransferMatrixReport } from '../core/crsi-transfer-matrix'
import { detectScopeReversals, renderScopeReversalReport } from '../core/crsi-scope-reversal'
import { detectBaselineDrift, renderBaselineDriftReport } from '../core/crsi-drift'
import {
  computeGainDecomposition,
  renderGainDecompositionReport,
} from '../core/crsi-gain-decomposition'
import { collectTaskLeakScan, renderLeakScanReport } from '../core/crsi-leak-scan'
import {
  computeTransferEnvelope,
  renderTransferEnvelopeReport,
} from '../core/crsi-transfer-envelope'
import { collectRuleReplay, renderRuleReplayReport } from '../core/crsi-rule-replay'
import { collectCrsiStateBriefing } from '../core/crsi-state-briefing'
import {
  computeFeedbackProvenance,
  renderFeedbackProvenanceReport,
} from '../core/crsi-feedback-provenance'
import { computeRouterCeiling, renderRouterCeilingReport } from '../core/crsi-router-ceiling'
import {
  computePriorReliability,
  renderPriorReliabilityReport,
} from '../core/crsi-prior-reliability'
import { computePairRetest, renderPairRetestReport } from '../core/crsi-pair-retest'
import {
  computePredictionCalibration,
  renderPredictionCalibrationReport,
} from '../core/crsi-prediction-calibration'
import { computeSelfReportAudit, renderSelfReportAuditReport } from '../core/crsi-self-report-audit'
import {
  computeApprovalConcordance,
  renderApprovalConcordanceReport,
} from '../core/crsi-approval-concordance'
import { computeRejectedReentry, renderRejectedReentryReport } from '../core/crsi-rejected-reentry'
import { computeSignalFreshness, renderSignalFreshnessReport } from '../core/crsi-signal-freshness'
import { computeSchedulerRegret, renderSchedulerRegretReport } from '../core/crsi-scheduler-regret'
import { computeAuxChecks, renderAuxChecksReport } from '../core/crsi-aux-checks'
import { computeMetaEditYield, renderMetaEditYieldReport } from '../core/crsi-meta-edit-yield'
import { computeChainTransfer, renderChainTransferReport } from '../core/crsi-chain-transfer'
import { computeStyleConfound, renderStyleConfoundReport } from '../core/crsi-style-confound'
import { computeEvolutionSpace, renderEvolutionSpaceReport } from '../core/crsi-evolution-space'
import { computeSelectionGuard, renderSelectionGuardReport } from '../core/crsi-selection-guard'
import {
  approvalAdvisoryWarnings,
  approvalAdvisoryWarningsForId,
  formatApprovalWarnings,
} from '../core/crsi-approval-warnings'
import { renderErrorBookReport } from '../core/crsi-error-book'
import { collectSafetyAnchorAudit, renderSafetyAnchorReport } from '../core/crsi-safety-anchors'
import {
  computeProposalDiversity,
  renderProposalDiversityReport,
} from '../core/crsi-proposal-diversity'
import {
  computeArmDiagnostics,
  rankExploreArms,
  renderArmDiagnostics,
  STRATEGY_ORIGINS,
} from '../core/crsi-arms'
import {
  extractParentFlag,
  formatParentSelection,
  resolveParentChoice,
  type ParentSelection,
} from '../core/crsi-parent-select'
import { computeParetoFrontier, renderParetoReport } from '../core/crsi-pareto'
import { auditBatteryHealth, renderBatteryHealthReport } from '../core/crsi-battery-health'
import {
  commonArmModel,
  computeEvidenceFreshness,
  formatArmIdentityIssue,
  renderFreshnessReport,
} from '../core/crsi-instrument'
import {
  appendCascadeSkip,
  createCascadeSkipRecord,
  formatCascadeSkipLine,
  measureSkillDeltaCascaded,
  readCascadeSkips,
  renderCascadeReport,
} from '../core/crsi-cascade'
import {
  formatEndToEndCostLines,
  formatPolicyAmortizationLine,
  renderProposalFunnelReport,
  summarizePolicyAmortization,
  summarizeProposalFunnel,
} from '../core/crsi-funnel'
import {
  appendExposure,
  createExposureRecord,
  readExposures,
  renderExposureReport,
} from '../core/crsi-exposure'
import { renderAuditReport } from '../core/crsi-audit'
import { computeResolutionReport, renderResolutionReport } from '../core/crsi-resolution'
import { computeRsiCompassProjection, renderRsiCompassReport } from '../core/crsi-rsi-compass'
import {
  classifyCommitmentAdaptivity,
  renderCommitmentAdaptivityReport,
} from '../core/crsi-commitment'
import {
  classifyCarrierCommitment,
  renderCarrierCommitmentReport,
} from '../core/crsi-carrier-commitment'
import { buildProposerPriors, parseProposerPriorBlocks } from '../core/crsi-proposer-priors'
import {
  appendProposerAblationRecord,
  prepareProposerAblation,
  proposerAblationPath,
  renderProposerAblationPreview,
  renderProposerAblationReport,
  runProposerAblation,
} from '../core/crsi-proposer-ablation'
import {
  classifyComponentAttribution,
  renderComponentAttributionReport,
} from '../core/crsi-component-attribution'
import { classifyCoevolution, renderCoevolutionReport } from '../core/crsi-coevolution'
import { buildCausalTransferReport, renderCausalTransferReport } from '../core/crsi-causal-transfer'
import {
  appendRetentionLooRecord,
  prepareRetentionLoo,
  readRetentionLooRecords,
  renderRetentionLooPreview,
  renderRetentionLooReport,
  renderRetentionLooStatsSummary,
  retentionLooPath,
  runRetentionLoo,
  summarizeRetentionLoo,
} from '../core/crsi-retention-loo'
import {
  buildRetainedValidity,
  formatValidityRow,
  renderValidityReport,
  renderValidityStats,
  resolveEntitySelector,
  syncValidity,
  type RetainedValidityRow,
} from '../core/crsi-validity'
import {
  appendValidityEvents,
  validityPath,
  type ValidityEvent,
} from '../core/crsi-validity-events'
import {
  appendRecoveryEvents,
  buildManualRecoveryEvent,
  buildRecoveryReport,
  findDuplicateRecoveryEvent,
  isRecoveryMethod,
  readRecoveryEvents,
  recoveryPath,
  renderRecoveryReport,
  renderRecoveryStats,
  syncRecoveryFromGit,
} from '../core/crsi-recovery'
import {
  buildDependencyReport,
  dependencySnapshotsPath,
  findDependencyRepoRoot,
  rebaselineDependency,
  renderDependencyReport,
  renderDependencyStats,
  syncDependencySnapshots,
} from '../core/crsi-dependencies'
import {
  buildReproReport,
  collectReproReportInput,
  defaultReproReportPath,
  formatReproSummary,
} from '../core/crsi-repro-report'
import {
  CLAUSE_ABLATION_MAX_CLAUSES,
  appendClauseAblationRecord,
  clauseAblationsPath,
  planClauseAblations,
  readClauseAblations,
  renderClauseAblationReport,
  runClauseAblation,
  summarizeClauseAblations,
} from '../core/crsi-clause-ablation'
import {
  computeLowVarianceProcessMetrics,
  renderProcessMetricsReport,
} from '../core/crsi-process-metrics'
import {
  collectBaseNearPairs,
  computeBaseNearTransferFromRecords,
  latestTier2Experiment,
  readTier2Experiments,
  readTier2Resolution,
  renderTier2ProtocolReport,
} from '../core/crsi-tier2-protocol'
import {
  evaluateProtocolIntegrity,
  renderProtocolIntegrityReport,
} from '../core/crsi-protocol-integrity'
import {
  evaluateBatteryAdmission,
  renderBatteryAdmissionReport,
} from '../core/crsi-battery-admission'
import { evaluatePolicyAudit, renderPolicyAuditReport } from '../core/crsi-policy-audit'
import {
  readRubrics,
  selectRubricsForProposal,
  syncRubricsFromLedger,
  type RubricRealizationKind,
} from '../core/crsi-rubrics'
import {
  classifyRealizationKind,
  integrateDualCandidates,
  planDualCandidates,
} from '../core/crsi-dual-candidates'
import {
  buildNegativeRegistry,
  detectAdaptiveStops,
  parseAdaptiveStopHints,
  renderNegativeResultsBlock,
  renderNegativeResultsReport,
} from '../core/crsi-negative-results'
import { detectPlateauEpisodes, renderPlateauEscapeReport } from '../core/crsi-plateau'
import {
  computeClauseEffect,
  renderClauseEffectReport,
  summarizeClauseEffects,
} from '../core/crsi-clause-effect'
import { computeGapBoard, renderGapBoardReport } from '../core/crsi-gap-board'
import { renderZeroEffectReport, summarizeZeroEffect } from '../core/crsi-zero-effect'
import { buildFailureMap, verifyFailureMap, renderFailureMapReport } from '../core/crsi-failure-map'
import { computeDomainRsiReport, renderDomainRsiReport } from '../core/crsi-domain-rsi'
import { buildTargetLedger, renderTargetLedgerReport } from '../core/crsi-target-ledger'
import { formatProposalChecksBlock, type ProposalCheckOutcome } from '../core/crsi-proposal-checks'
import {
  assessPrescriptiveLoad,
  formatPrescriptionDeltaHeuristic,
  renderPrescriptiveLoadReport,
  summarizeTierOutcomes,
  type PrescriptiveLoadAudit,
} from '../core/crsi-prescription'
import {
  appendGeneralization,
  createGeneralizationRecord,
  generalizationReasonLabel,
  readGeneralization,
  renderGeneralizationReport,
} from '../core/crsi-generalization'
import { prefilterProposal } from '../core/proposal-guard'
import { resolveBranchBase } from '../core/crsi-branch'
import {
  countUnfrozenPromptRecords,
  freezePromptSamples,
  loadFrozenPromptSamples,
  renderPromptEvalReport,
} from '../core/crsi-prompt-eval'
import {
  formatAdvisorySummaryLine,
  loadAdvisoryReviews,
  recordAdvisoryReview,
  renderAdvisoryReport,
} from '../core/crsi-advisory'
import { integrateProposals, formatIntegrationSummary } from '../core/proposal-integration'
import {
  runEval,
  appendEvalScore,
  getContractHistory,
  getLastEvalScore,
  getLastEvalEntry,
  diffContractHistory,
  renderContractDiff,
} from '../core/eval-harness'
import { listRewardFns } from '../core/reward-fn'
import {
  runTaskPerformance,
  resolveLlmModel,
  stripCodeFences,
  loadPerformanceTasks,
  performanceBatteryDigest,
  JUDGE_VERSION,
  resolveSkillName,
} from '../core/task-performance'
import type { FailureComposition, TaskPerformanceReport } from '../core/task-performance'
import {
  createEngineLoopFactory,
  formatEngineEvalReport,
  runEngineEval,
} from '../core/crsi-engine-eval'
import { measureCapture, measureOod, measureSealed } from '../core/capture-measure'
import { inspectActivation } from '../core/crsi-activation'
import {
  assessCategoryCapture,
  computeCaptureByCategory,
  visibleHiddenGapPp,
} from '../core/capture-rate'
import { randomUUID } from 'node:crypto'
import {
  buildImprovementReport,
  formatCostLine,
  formatNullModelLine,
  formatRsiTaxLine,
  normalizeProblemKey,
  groupImprovementsByProblem,
  fixedSummary,
  brokenSummary,
  attributionSummary,
  renderProblemHistory,
  contentHash,
  resolveParentDecisionId,
  SIM_MAX_ATTEMPTS,
  measurementTaxSummary,
  formatTaxPerImproved,
  appendImprovement,
  readImprovements,
  readFreshConfirmations,
  improvementRate,
  predictionHitRate,
  taskPredictionCalibration,
  detectPostPeakRegressions,
  setPendingVerdict,
  getPendingMeasurement,
  formatPendingCostBenefit,
  formatPendingComputeAttribution,
  formatPendingSelectionReuse,
  formatPendingComposition,
  approvalBlockReason,
  formatCompositionLine,
  formatSimplicityReadout,
  formatTokenEfficiencyLine,
  formatFreshConfirmationLine,
  recordPendingFreshConfirmation,
  appendFreshConfirmation,
  formatCompositionHint,
  formatCategoryTransferLine,
  readDecisions,
  summarizeByOrigin,
  detectOriginStall,
  rateWithCI,
  type RateWithCI,
  type CrsiProposalOrigin,
  type TokenEfficiency,
} from '../core/improvement-track'
import { routeFailure, formatFailureRouting, formatRoutingAdvice } from '../core/failure-routing'
import { NPM_UPDATE_COMMAND, PACKAGE_VERSION, COAUTHOR_TRAILER } from '../shared/index.ts'
import { getPreference, setPreference } from '../config/preferences'
import {
  loadCrossSessionConfig,
  tryRestoreFromBackup,
  loadDisabledMcpServers,
  saveDisabledMcpServers,
} from '../config/loader'
import { getWorkspaceTrust } from '../core/workspace-trust'
import { getMemoryManager } from '../core/memory/memory-loader'
import { auditMemoryDir } from '../core/memory/memory-audit'
import {
  resolveTelemetry,
  readTelemetrySettings,
  setTelemetryEnabled,
  setTelemetryEndpoint,
  resetInstallId,
} from '../telemetry/consent'
import { getTelemetryConsent, enableTelemetryNow } from '../telemetry/index'
import { NO_ENDPOINT } from '../telemetry/endpoint'
import { stripIndent } from './strip-indent.js'
import { createT } from '../i18n-core/t'
import type { Locale, TranslationMap } from '../i18n-core/types'
import { SUPPORTED_LOCALES } from '../i18n-core/types'
import { saveLocalePreference } from '../i18n-core/preference'
import enUS from '../i18n-core/locales/en-US.json' with { type: 'json' }
import zhCN from '../i18n-core/locales/zh-CN.json' with { type: 'json' }

// Default t() fallback for plain-function contexts (tests, bootstrap).
// When called from the React tree, ctx.t is populated from useI18n().
const defaultT = createT(enUS as unknown as TranslationMap, zhCN as unknown as TranslationMap)

/** Resolve the best available t() function: prefer ctx.t (locale-aware from React),
 *  fall back to module-level defaultT (en-US). */
function resolveT(ctx: CommandContext): (key: string, params?: Record<string, string>) => string {
  return ctx.t && typeof ctx.t === 'function' ? ctx.t : defaultT
}

/**
 * A remote attach session's state lives on the daemon. Commands that would
 * report success after touching only a local no-op are refused here — the
 * alternative is a confirmation for something that did not happen.
 */
function attachedRefusal(action: string, detail: string): string {
  return `Cannot ${action}: this session is attached to a daemon. ${detail}`
}

/** Session cwd when a surface provides one (daemon/headless), else process.cwd(). */
export function commandCwd(ctx: Pick<CommandContext, 'cwd'> | undefined): string {
  return ctx && typeof ctx.cwd === 'string' && ctx.cwd.length > 0 ? ctx.cwd : process.cwd()
}
import {
  initCmd,
  setupCmd,
  recommendCmd,
  permissionsCmd,
  addDirCmd,
  securityCmd,
  promptAuditCmd,
  trustCmd,
} from '../commands/project.js'
import { releaseNotesCmd, ideCmd, terminalSetupCmd } from '../commands/environment.js'
import { commitCmd, pushCmd, prCmd, issueCmd, shipCmd } from '../commands/git.js'
import { suggestDirectories } from '../commands/cd-suggest.js'
import { keysCmd } from '../commands/keys'
import { workflowViewCmd, workflowWatchCmd } from '../commands/workflow-view.js'
import { listActiveAutoloops, formatLoopRows } from '../commands/autoloop-journal.js'
import { execFileSync, execSync } from 'node:child_process'
import { MIPHAM_DIR, OLLAMA_PRESET_MODELS } from '../shared/constants'
import { renameActiveSession } from '../agent/cross-session/discovery'
import { clearTasks, formatTaskList } from '../tools/exec/task'
import { estimateCost, loadPriceBook } from '../providers/pricing'
import { openTerminalWindow } from '../core/terminal-window'
import type { UsageSummary } from '../core/usage-tracker'

export type StatuslineMode = 'full' | 'compact' | 'off'

export const STATUSLINE_MODES: readonly StatuslineMode[] = ['full', 'compact', 'off']

/**
 * Which footer segments a mode shows. The permission label is deliberately
 * absent: it is safety information and stays visible in every mode.
 */
export function statuslineVisibility(mode: StatuslineMode): {
  graft: boolean
  hints: boolean
  git: boolean
} {
  return {
    graft: mode === 'full',
    hints: mode === 'full',
    git: mode !== 'off',
  }
}

export interface CommandContext {
  engine: QueryEngine
  config: MiphamConfig
  providerId: string
  modelId: string
  version: string
  sessionId: string
  /**
   * Working directory the command should use. Local CLI leaves it unset
   * (`process.cwd()`); daemon/headless runs pass the session's cwd so a command
   * loaded onto a remote session reads that repository, not the daemon's cwd.
   */
  cwd?: string
  // Callbacks for commands that mutate App state
  setSessionTitle: (title: string) => void
  /** Show the top terminal-window bar in the current window (`/window`). */
  setTerminalWindowBar?: (visible: boolean) => void
  /** Refresh the footer's git branch after the session moves directory (`/cd`). */
  setGitBranch?: (branch: string | null) => void
  setEffort: (level: string) => void
  setFocusMode: (on: boolean) => void
  /** Current focus-view state — `/focus` toggles from this, not from `true`. */
  getFocusMode?: () => boolean
  setGoal: (text: string) => void
  setUltracodeMode: (on: boolean) => void
  setUpdateStatus: (s: UpdateStatus) => void
  /** Live footer-mode change; absent on surfaces that cannot repaint the App. */
  setStatuslineMode?: (mode: StatuslineMode) => void
  /** Re-run plugin loading; absent under `--safe-mode` / `disableAllHooks`. */
  reloadPlugins?: () => { plugins: number; skills: number; commands?: number }
  /** Request a permission-mode change and let the App read back the mode that
   *  actually took effect (org limits can clamp it). Absent on surfaces that
   *  cannot switch modes (e.g. a remote attach stub). */
  setPermissionMode?: (mode: PermissionMode) => void
  skillsLoader?: SkillsLoader
  pluginManager?: PluginManager
  /** i18n translate function — populated from React tree via useI18n().
   *  Falls back to module-level defaultT (en-US) in tests / bootstrap. */
  t: (key: string, params?: Record<string, string>) => string
  /** Locale the UI is currently mounted with (`/lang` reports this, not a guess). */
  locale?: Locale
}

export interface CommandResult {
  /** System message to display */
  content: string
  /** If true, exit the app */
  exit?: boolean
  /** If provided, update provider after command */
  nextProvider?: string
  /** If provided, update model after command */
  nextModel?: string
  /** If true, clear all messages (handled by caller) */
  clearMessages?: boolean
  /** Content to copy to clipboard (handled by caller) */
  copyContent?: string
  /** If set, open the `/copy` picker with these candidates (handled by caller). */
  openCopyPicker?: CopyPickerItem[]
  /** If set, route this message to the AI engine — bridges slash commands → skill/agent invocation.
   *  The app layer replaces the user input with this string and falls through to AI processing. */
  forwardToAI?: string
  /** If set, restored messages to load into the session (used by /resume last). */
  forwardedMessages?: Message[]
  /** If true, resume into current non-empty session — app should warn before loading */
  resumeWarning?: boolean
  /** API Key 补录请求：切换前需用户输入 Key */
  needsApiKey?: {
    providerId: string
    modelId: string
    providerName: string
  }
}

export type CommandHandler = (
  ctx: CommandContext,
  args: string[],
) => CommandResult | Promise<CommandResult>

export type CommandOutcome = { ok: true; result: CommandResult } | { ok: false; message: string }

/**
 * Run a command handler, turning a throw into a value.
 *
 * Handlers reach the filesystem (`/permissions` writes settings.json, `/export`
 * writes a file, `/resume` reads session files), so they can fail for reasons
 * the user can act on — EACCES, ENOSPC, a read-only home. Before this wrapper the
 * rejection escaped the submit callback: the process-wide crash handler saw an
 * unhandled rejection and exited, so "the settings file could not be written"
 * looked like "the command killed the CLI". A failure is that command's answer,
 * and the session stays up.
 */
export async function runCommandHandler(
  handler: CommandHandler,
  ctx: CommandContext,
  args: string[],
): Promise<CommandOutcome> {
  try {
    return { ok: true, result: await handler(ctx, args) }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

// ═══════════════════════════════════════════════════════════════
// Session & Identity
// ═══════════════════════════════════════════════════════════════

const helpCmd: CommandHandler = (ctx) => {
  const skillCount = ctx.skillsLoader?.list().length ?? 14
  const toolsCount = ctx.engine.getTools().size
  const cmdCount = getCommandNames().length

  return {
    content: stripIndent`
      Mipham Code v${PACKAGE_VERSION} — Commands

      ── Session ──────────────────────────
      /help          Show this help
      /commands      List all ${cmdCount} commands
      /version       Show version info
      /clear         Clear conversation
      /compact       Compact context window
      /context       Show context stats
      /status        Session and system status
      /cost          Token usage estimate
      /usage         Detailed usage dashboard
      /rename <name> Rename current session
      /window [+]    Open a new terminal window (Terminal.app / iTerm2 / Linux / Windows)
      /goal <text> [--decompose] [--verify-script <path>] [--verify-skill <name>]   Set session goal with verification
      /recap         Summarize session so far
      /summary       Generate session summary
      /stats         Session usage statistics
      /files         List files in CWD
      /cd <path>     Change working directory
      /export [--full] [--reveal] Export conversation (--full: complete session log history; secrets masked by default)
      /trajectory [--json] Show reproducible trajectory snapshots (prompt/tool hashes, context)
      /doctor        System diagnostics
      /resume        List saved sessions
      /resume last   Restore most recent session
      /resume search <query>  Search saved sessions by content
      /resume delete <name>   Delete a saved session
      /resume unread|archived Manage read/archive state
      /resume read|unread <name|all>
      /resume archive|unarchive <name|all>
      /branch <name> Fork conversation
      /side [name]   Branch this conversation into a side session
      /session import <claude|codex|dsh|path> [path] [--dry-run]  Import saved sessions

      ── History ─────────────────────────
      /rewind        Undo last AI turn (messages + Write/Edit files)
      /undo          Same as /rewind
      /copy [N]      Copy last response to clipboard
      /focus         Toggle focus view (last exchange only)

      ── Model & Provider ────────────────
      /pick          Open model picker (or Ctrl+P)
      /model         Show current model
      /models        List all available models
      /provider      Show current provider
      /providers     List configured providers
      /switch <p> <m> Switch provider and model
      /config        View configuration
      /effort <lvl>  Set the stream stall budget (low|medium|high|xhigh|max)
      /ollama-refresh Refresh Ollama model list at runtime

      ── Tools & Skills ──────────────────
      /tools         List available tools (${toolsCount} total)
      /skills        List loaded skills (${skillCount} built-in)
      /reload-skills Reload all skills
      /browse-skills Browse community skill marketplace
      /install-skill Install a skill by name or URL
      /remove-skill  Remove an installed skill
      /commands      List all slash commands
      /mcp           MCP server status
      /plugins       List installed plugins
      /browse-plugins Browse community plugins
      /install-plugin Install plugin from npm or path
      /remove-plugin  Remove an installed plugin
      /plugin-enable  Enable a disabled plugin
      /plugin-disable  Disable an enabled plugin

      ── Workflow ────────────────────────
      /plan          Enter plan mode (read-only)
      /no-plan       Exit plan mode
      /tdd [goal]    Test-Driven Development workflow
      /todos [list|create] Task management
      /tasks         Background tasks
      /review        Code review workflow
      /pr-comments   PR comments via gh + branch summary
      /diff          Show git diff
      /workflows     List workflow scripts
      /loop <int> <p>  Run prompt on interval
      /loop auto <p>   Autonomous self-paced loop
      /loop stop        Stop active autonomous loop
      /loop init        Scaffold .mipham/ vault structure
      /loop status      Show autonomous loop progress
      /batch          Apply changes across files
      /hooks          Manage lifecycle hook scripts
      /schedule      View scheduled tasks

      ── Git & GitHub ─────────────────────
      /commit        Draft a commit message from staged changes
      /push          Show push status and the command to run
      /pr            Draft a pull request title and body
      /issue         Draft a GitHub issue from your description

      ── Code Quality ─────────────────────
      /simplify      Review for reuse, quality, simplification
      /lint          Run project linter

      ── Project ─────────────────────────
      /init          Initialize .mipham config
      /setup         Guided project setup wizard
      /recommend     Analyze project + recommend setup
      /permissions   Show or persist permission rules
      /add-dir <dir> Add or remove a workspace directory
      /security      Security review checklist
      /audit         Same as /security

      ── Environment ─────────────────────
      /upgrade       Show upgrade instructions
      /release-notes View version changelog
      /ide           IDE integration guide
      /terminal-setup Shell & terminal config
      /memory        Manage AI memories

      ── Account ─────────────────────────
      /login         Show API key status
      /logout        Clear credentials guide
      /keys          List API key rotation status
      /keys rotate   Rotate an API key
      /keys audit    Check for expired keys
      /feedback      Send feedback

      ── Agents ──────────────────────────
      /agents        Agent view dashboard
      /bg <prompt>   Run a background agent task

      Type /exit or Esc to quit.
    `,
  }
}

const versionCmd: CommandHandler = (ctx) => {
  const skillCounts = ctx.skillsLoader?.countByType()
  const skillsLine = skillCounts
    ? `Skills:   ${skillCounts.total} built-in (${skillCounts.standard} standard + ${skillCounts.mipham} mipham)`
    : `Skills:   (loader unavailable)`
  const toolsCount = ctx.engine.getTools().size

  return {
    content: stripIndent`
      Mipham Code v${ctx.version}

      Runtime:  ${typeof Bun !== 'undefined' ? `Bun ${Bun.version}` : `Node.js ${process.version}`}
      Platform: ${process.platform} ${process.arch}
      Node:     ${process.version}
      CWD:      ${process.cwd()}

      Provider: ${ctx.providerId} / ${ctx.modelId}
      Tools:    ${toolsCount} built-in
      ${skillsLine}
      License:  Apache 2.0
    `,
  }
}

const clearCmd: CommandHandler = (ctx) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'clear this conversation',
        'The conversation lives on the daemon; clearing the local view would leave it untouched.',
      ),
    }
  }
  ctx.engine.getContext().clear()
  // The task list outlives the process now, so "start over" has to say so
  // explicitly — otherwise the old plan comes back on resume and the panel keeps
  // showing tasks from a conversation the user just discarded.
  clearTasks(ctx.sessionId)
  const t = resolveT(ctx)
  return { content: t('commands.clear.confirmed'), clearMessages: true }
}

const exitCmd: CommandHandler = () => ({ content: '', exit: true })

// ═══════════════════════════════════════════════════════════════
// Context & Status
// ═══════════════════════════════════════════════════════════════

const compactCmd: CommandHandler = async (ctx) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'compact here',
        'The conversation and its context live on the daemon, not in this terminal.',
      ),
    }
  }
  const t = resolveT(ctx)
  const context = ctx.engine.getContext()
  const msgsBefore = context.getMessageCount()
  const tokensBefore = context.getEstimatedTokens()

  // Show start progress
  process.stderr.write(
    `🔄 Compacting: ${msgsBefore} messages, ${tokensBefore.toLocaleString()} tokens...\n`,
  )

  const startTime = Date.now()
  const compacted = await ctx.engine.compactConversation('user requested compaction')
  if (compacted.blocked) {
    return { content: `Compaction skipped: ${compacted.reason ?? 'blocked by PreCompact hook'}` }
  }
  const result = compacted.result
  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
  const msgsAfter = context.getMessageCount()
  const saved = result.before > 0 ? ((1 - result.after / result.before) * 100).toFixed(0) : '0'

  return {
    content: [
      t('commands.compact.confirmed'),
      `Messages: ${msgsBefore} → ${msgsAfter} | Tokens: ${result.before.toLocaleString()} → ${result.after.toLocaleString()} (${saved}% saved)`,
      `Duration: ${elapsed}s`,
      msgsBefore > msgsAfter
        ? `💡 Tip: Use /compact early to prevent automatic compaction delays.`
        : '',
    ]
      .filter(Boolean)
      .join('\n'),
  }
}

const contextCmd: CommandHandler = (ctx) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'show context usage here',
        'The context window is held by the daemon session.',
      ),
    }
  }
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const tokens = c.getEstimatedTokens()
  const msgs = c.getMessages()
  const systemPromptLen = c.getSystemPrompt().length
  // 窗口与阈值一律问引擎：模型注册表里 1M/256K/128K/32K 都有，写死 200K 会
  // 让 1M 模型显示约 5 倍偏高的百分比，并把压缩点说成 90%（实际 95%）。
  const maxTokens = c.getMaxTokens()
  const threshold = c.getCompactionThreshold()
  return {
    content: stripIndent`
      ${t('commands.context.title')}
      ${t('commands.context.messages')}       ${msgs.length}
      ${t('commands.context.estimated_tokens')} ${tokens.toLocaleString()} / ${maxTokens.toLocaleString()}
      ${t('commands.context.usage_pct')}           ${((tokens / maxTokens) * 100).toFixed(1)}%
      ${t('commands.context.system_prompt')}   ${systemPromptLen.toLocaleString()} chars (~${Math.ceil(systemPromptLen / 4).toLocaleString()} tokens)
      ${t('commands.context.compaction')}      at ${(threshold * 100).toFixed(0)}% (${Math.round(maxTokens * threshold).toLocaleString()} tokens)
    `,
  }
}

/**
 * The mode the gate is actually enforcing. `ctx.config.permission` is only one of
 * the doors — the Shift+Tab wheel, an org `maxAllowedMode` clamp and the user's
 * `settings.json` all move the live value — so a report that prints the config
 * value can name a different mode than the one refusing the calls.
 */
function liveMode(ctx: CommandContext): string {
  return ctx.engine.getPermission().getMode()
}

/**
 * `ExitPlanMode` tells the model, in its tool result, that the user can approve
 * by saying "approved" **or `/approve`**. Before this handler existed that second
 * half was advice with no landing point: `/approve` fell through to the
 * unknown-command path, nothing switched modes, and the next turn began in the
 * same limited mode the model had just been told would lift.
 *
 * Only `plan` is approvable. Every other mode either has no plan pending, or is
 * already wider than what approval grants — silently widening those would make a
 * stray `/approve` a permission escalation.
 */
const approveCmd: CommandHandler = async (ctx) => {
  const mode = liveMode(ctx)
  if (mode !== 'plan') {
    return {
      content:
        `Nothing to approve — not in plan mode (current mode: ${mode}).\n` +
        'Approval only switches a plan under review to acceptEdits.',
    }
  }
  if (!ctx.setPermissionMode) {
    return {
      content:
        'This surface cannot switch permission modes. Use Shift+Tab to cycle to acceptEdits.',
    }
  }
  ctx.setPermissionMode('acceptEdits')
  const now = liveMode(ctx)
  if (now !== 'acceptEdits') {
    return {
      content:
        `Plan approved, but the organisation's permission limit kept the mode at ${now} ` +
        '(not acceptEdits) — edits will still be refused.',
    }
  }
  return {
    content:
      '✓ Plan approved — switched to acceptEdits. File writes and edits are applied without ' +
      'prompting; commands still follow the usual rules. Shift+Tab to narrow it again.',
  }
}

/**
 * One line for `/status`: whether this session is sending anything, and where.
 * The endpoint can be empty for two different reasons (`off` vs the `none`
 * sentinel), so say which instead of printing a bare blank (CC 2.1.335-085).
 */
function telemetryStatus(_ctx: CommandContext): string {
  const consent = getTelemetryConsent() ?? resolveTelemetry()
  if (!consent.enabled) return `disabled (set by ${consent.source})`
  const destination = consent.endpoint || `nothing (${consent.endpointSource})`
  return `enabled → ${destination} (set by ${consent.source})`
}

const statusCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const tools = ctx.engine.getTools()
  const runtime = typeof Bun !== 'undefined' ? 'Bun' : 'Node.js'
  const runtimeVer = typeof Bun !== 'undefined' ? Bun.version : process.version
  const health = ctx.engine.getRegistry()
    ? await ctx.engine.getRegistry().healthMap()
    : new Map<string, boolean>()
  const providerHealth = ctx.config.providers
    .filter((p) => p.status !== 'upcoming')
    .map((p) => `${p.id} ${health.get(p.id) ? '🟢' : '🔴'}`)
    .join('  ')
  // Only the engine knows what it actually wired. A remote stub without the
  // accessor omits the row instead of showing a guess.
  const selfCheck = (
    ctx.engine as QueryEngine & {
      getSelfCheckStatus?: () => { reviewGate: boolean; verification: boolean }
    }
  ).getSelfCheckStatus?.()

  const statusExtras: string[] = []
  try {
    const isRemote = Boolean((ctx.engine as { isRemote?: boolean }).isRemote)
    const extraDirs =
      (ctx.engine as { getWorkspaceDirs?: () => string[] }).getWorkspaceDirs?.() ?? []
    statusExtras.push(
      `Workspaces        ${extraDirs.length > 0 ? extraDirs.join(', ') : '(none beyond cwd)'}`,
    )

    if (isRemote) {
      statusExtras.push('Tasks             (daemon-owned; not visible from this terminal)')
      statusExtras.push('Background agents (daemon-owned; not visible from this terminal)')
    } else {
      const { getTasks } = await import('../tools/exec/task')
      const tasks = getTasks(ctx.sessionId)
      const open = tasks.filter(
        (task) => task.status === 'pending' || task.status === 'in_progress',
      )
      const byId = new Map(tasks.map((task) => [task.id, task]))
      const blocked = open.filter((task) =>
        task.blockedBy.some((id) => {
          const dep = byId.get(id)
          return dep !== undefined && dep.status !== 'completed' && dep.status !== 'deleted'
        }),
      ).length
      const inProgress = open.filter((task) => task.status === 'in_progress').length
      statusExtras.push(
        open.length > 0
          ? `Tasks             ${open.length} open (${inProgress} in progress, ${blocked} blocked)`
          : 'Tasks             none',
      )
      if (open.length > 0) {
        const preview = open
          .slice(0, 3)
          .map((task) => `#${task.id} ${task.subject}`)
          .join('; ')
        statusExtras.push(`  ${preview}${open.length > 3 ? ' …' : ''}`)
      }

      const bg = (await import('../agent/background-registry')).getBackgroundAgentRegistry().list()
      const running = bg.filter((task) => task.status === 'running')
      statusExtras.push(
        `Background agents  ${running.length} running, ${bg.length - running.length} completed/failed`,
      )
      if (running.length > 0) {
        const preview = running
          .slice(0, 3)
          .map((task) => `${task.id} ${task.description}`)
          .join('; ')
        statusExtras.push(`  ${preview}${running.length > 3 ? ' …' : ''}`)
      }
    }

    try {
      const connections = McpClient.getInstance().listConnections()
      if (connections.length === 0) {
        statusExtras.push('MCP               none connected')
      } else {
        const connected = connections
          .filter((conn) => conn.status === 'connected')
          .map((conn) => `${conn.config.name} (${conn.tools.length} tools)`)
        const other = connections
          .filter((conn) => conn.status !== 'connected')
          .map((conn) => `${conn.config.name}:${conn.status}`)
        statusExtras.push(
          `MCP               ${connected.length > 0 ? `connected: ${connected.join(', ')}` : 'none connected'}` +
            (other.length > 0 ? ` | ${other.join(', ')}` : ''),
        )
      }
    } catch {
      statusExtras.push('MCP               (status unavailable)')
    }

    const storage = (await import('../core/session-sqlite')).isSqliteSessionStorageEnabled()
    statusExtras.push(`Session storage   ${storage ? 'sqlite (mirrored)' : 'jsonl'}`)
    try {
      const branch = (await import('../core/git-pr')).readGitBranch(ctx.cwd ?? process.cwd())
      if (branch) statusExtras.push(`Git branch        ${branch}`)
    } catch {
      // git optional
    }
  } catch {
    // The extended status rows are read-only best-effort; a minimal test
    // engine or attach stub must never make /status throw.
  }

  return {
    content: stripIndent`
      ${t('commands.status.session_title')}
      ${t('commands.status.provider')}   ${ctx.providerId}
      ${t('commands.status.model')}      ${ctx.modelId}
      ${t('commands.status.messages')}   ${c.getMessageCount()}
      ${t('commands.status.tokens')}     ~${c.getEstimatedTokens().toLocaleString()} / ${c.getMaxTokens().toLocaleString()}
      ${t('commands.status.tools')}      ${tools.size} ${t('commands.status.loaded')}
      ${t('commands.status.permission')} ${liveMode(ctx)}
      ${selfCheck ? `Self-check        review=${selfCheck.reviewGate ? 'on' : 'off'}  verification=${selfCheck.verification ? 'on' : 'off'}` : ''}
      Telemetry         ${telemetryStatus(ctx)}
      ${statusExtras.join('\n')}

      ${t('commands.status.system_title')}
      ${t('commands.status.platform')}   ${process.platform} ${process.arch}
      ${t('commands.status.runtime')}    ${runtime} ${runtimeVer}
      ${t('commands.status.cwd')}        ${process.cwd()}

      Providers
      ${providerHealth}
    `,
  }
}

const CURRENCY_SYMBOLS: Record<string, string> = { USD: '$', CNY: '¥' }

/**
 * 金额显示：估算值，不是账单。太小的数不四舍五入成 0 —— 「<$0.0001」与「0」
 * 对用户是两件事（前者说明有花费，只是很小）。
 */
function formatCostAmount(amount: number): string {
  if (amount === 0) return '0'
  if (amount < 0.0001) return '<0.0001'
  return String(Number(amount.toFixed(6)))
}

/** `/cost` 的会话计费段：四桶实报用量 + 按用户价格表估算的费用。 */
function sessionBillingLines(
  ctx: Parameters<CommandHandler>[0],
  t: (key: string, params?: Record<string, string>) => string,
): string[] {
  const tracker = ctx.engine.getUsageTracker() as { getSummary?: () => UsageSummary } | undefined
  // 远端 attach 的 tracker 只有 getStats —— 那类会话没有本地计费账，整段省略，
  // 不能因此把 `/cost` 打死。
  if (typeof tracker?.getSummary !== 'function') return []
  const summary = tracker.getSummary()

  const input = summary.apiInputTokens ?? 0
  const output = summary.apiOutputTokens ?? 0
  const cacheRead = summary.apiCacheReadTokens ?? 0
  const cacheWrite = summary.apiCacheWriteTokens ?? 0
  const billedInput = input + cacheRead + cacheWrite
  const hitRatio = billedInput > 0 ? Math.min(1, cacheRead / billedInput) * 100 : 0

  const lines = [
    '',
    t('commands.cost.session_title'),
    t('commands.cost.buckets', {
      input: input.toLocaleString(),
      cache_read: cacheRead.toLocaleString(),
      cache_write: cacheWrite.toLocaleString(),
      output: output.toLocaleString(),
    }),
  ]
  if (billedInput > 0) {
    lines.push(t('commands.cost.cache_hit', { ratio: hitRatio.toFixed(1) }))
  }
  // Attached: the numbers are the daemon's current engine generation, not the
  // session's whole history — say so where the numbers are, not in a doc.
  if (ctx.engine.isRemote) {
    lines.push(t('commands.cost.remote_scope'))
  }

  const loaded = loadPriceBook()
  if (loaded.error !== undefined) {
    lines.push(t('commands.cost.file_error', { error: loaded.error }))
    return lines
  }

  const result = estimateCost(loaded.book, ctx.providerId, ctx.modelId, {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  })
  const route = { provider: ctx.providerId, model: ctx.modelId }
  switch (result.kind) {
    case 'ok':
      lines.push(
        t(result.asOf === undefined ? 'commands.cost.estimate_no_date' : 'commands.cost.estimate', {
          symbol: CURRENCY_SYMBOLS[result.currency] ?? '',
          amount: formatCostAmount(result.amount),
          ...route,
          ...(result.asOf !== undefined ? { asOf: result.asOf } : {}),
        }),
        // 账是「整段会话的桶 × 当前模型单价」，中途换过模型就不再是精确认账 ——
        // 说在显示上，而不是留给用户自己发现。
        t('commands.cost.caveat'),
      )
      break
    case 'incomplete':
      lines.push(t('commands.cost.incomplete', { missing: result.missing.join(', ') }))
      break
    case 'no-price':
      lines.push(t('commands.cost.no_price', route))
      break
  }

  // The cap is enforced by the provider registry before each request; this is
  // its live ledger. `getBudgetStatus` is optional because the remote engine
  // has no local spending account (the daemon holds the registry).
  const budget = (
    ctx.engine as { getBudgetStatus?: () => import('../core/budget').BudgetStatus | undefined }
  ).getBudgetStatus?.()
  if (budget) {
    lines.push(
      t('commands.cost.budget', {
        symbol: CURRENCY_SYMBOLS[budget.currency] ?? '',
        limit: formatCostAmount(budget.limit),
        spent: formatCostAmount(budget.spent),
        remaining: formatCostAmount(budget.remaining),
      }),
    )
    if (budget.exceeded) lines.push(t('commands.cost.budget_exceeded'))
  }
  return lines
}

const costCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const tokens = c.getEstimatedTokens()
  const cacheStatus = c.getCacheStatus()
  const cachedTokens = cacheStatus.cachedTokens
  const hitRatio = tokens > 0 ? Math.min(1, cachedTokens / tokens) : 0
  const uncachedTokens = Math.max(0, tokens - cachedTokens)
  const maxTokens = c.getMaxTokens()
  const billing = sessionBillingLines(ctx, t).join('\n')
  return {
    content: stripIndent`
      ${t('commands.context_tokens.title')}
      ${t('commands.context_tokens.context_tokens')} ~${tokens.toLocaleString()} / ${maxTokens.toLocaleString()}
      ${t('commands.context_tokens.usage')} ${((tokens / maxTokens) * 100).toFixed(1)}%
      ${t('commands.context_tokens.prompt_cache', {
        cached: cachedTokens.toLocaleString(),
        ratio: (hitRatio * 100).toFixed(1),
        uncached: uncachedTokens.toLocaleString(),
      })}
      ${billing}

      ${t('commands.context_tokens.footer')}
    `,
  }
}

const trajectoryCmd: CommandHandler = async (ctx, args = []) => {
  const json = args.includes('--json')
  let events = ctx.engine.getContext?.().getLog?.()?.events?.() ?? []
  if (events.length === 0) {
    try {
      const { SessionStore } = await import('../core/session-store')
      const log = SessionStore.loadLog(ctx.sessionId)
      events = log.events()
    } catch {
      /* no readable log */
    }
  }
  if (events.length === 0) {
    return { content: `No trajectory snapshots recorded for session ${ctx.sessionId}.` }
  }
  const { formatTrajectoryReport, trajectoryToJson } = await import('../core/trajectory')
  return {
    content: json
      ? trajectoryToJson(events, ctx.sessionId)
      : formatTrajectoryReport(events, ctx.sessionId),
  }
}

// ═══════════════════════════════════════════════════════════════
// Model & Provider
// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════

async function performModelSwitch(
  ctx: CommandContext,
  providerId: string,
  modelId: string,
): Promise<
  | { ok: true; warning?: string; compacted?: boolean; beforeTokens?: number; afterTokens?: number }
  | { ok: false; error: string }
> {
  const engine = ctx.engine as QueryEngine & {
    switchProviderWithCompaction?: (
      providerId: string,
      modelId?: string,
    ) => Promise<
      | {
          ok: true
          warning?: string
          compacted?: boolean
          beforeTokens?: number
          afterTokens?: number
        }
      | { ok: false; error: string }
    >
  }
  if (typeof engine.switchProviderWithCompaction === 'function') {
    return engine.switchProviderWithCompaction(providerId, modelId)
  }
  return { ok: true, warning: ctx.engine.switchProvider(providerId, modelId) }
}

const modelCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const requested = args[0]?.trim()
  // `/model <name>` used to drop its argument on the floor and print the
  // current model — a request that was refused and a request that was never
  // made looked the same. Validate first, then switch.
  if (!requested) {
    return {
      content: t('commands.model.current', { model: ctx.modelId, provider: ctx.providerId }),
    }
  }
  if (ctx.engine.isRemote) {
    return {
      content:
        `Cannot switch to ${requested}: this session is attached to a daemon, ` +
        'and the model is chosen on the daemon side. Change it there, or start a local session.',
    }
  }
  const matches = ctx.config.providers
    .filter((p) => p.status !== 'upcoming')
    .flatMap((p) =>
      p.models.filter((m) => m.status === 'active').map((m) => ({ provider: p, model: m })),
    )
    .filter(({ model }) => model.id.toLowerCase() === requested.toLowerCase())
  if (matches.length === 0) {
    return { content: t('commands.model.unknown', { model: requested }) }
  }
  if (matches.length > 1) {
    return {
      content: t('commands.model.ambiguous', {
        model: requested,
        providers: matches.map(({ provider }) => provider.id).join(', '),
      }),
    }
  }
  const { provider, model } = matches[0]!
  if (isApiKeyMissing(provider.apiKey)) {
    return {
      content: t('commands.switch.needs_api_key', { provider: provider.name }),
      needsApiKey: {
        providerId: provider.id,
        modelId: model.id,
        providerName: provider.name,
      },
    }
  }
  const switched = await performModelSwitch(ctx, provider.id, model.id)
  if (!switched.ok) return { content: `✗ ${switched.error}` }
  const compactedNote = switched.compacted
    ? `\nCompacted context before switching (${(switched.beforeTokens ?? 0).toLocaleString('en-US')} → ${(switched.afterTokens ?? 0).toLocaleString('en-US')} tokens).`
    : ''
  return {
    content:
      t('commands.switch.confirmed', { provider: provider.id, model: model.id }) +
      compactedNote +
      (switched.warning ? `\n${switched.warning}` : ''),
    nextProvider: provider.id,
    nextModel: model.id,
  }
}

const modelsCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const lines = ctx.config.providers
    .filter((p) => p.status !== 'upcoming')
    .flatMap((p) =>
      p.models
        .filter((m) => m.status === 'active')
        .map(
          (m) =>
            `  ${p.id.padEnd(12)} ${m.id.padEnd(30)} ${formatContextWindow(m.contextWindow)} ctx  ${m.vision ? '🖼' : '📝'}`,
        ),
    )

  return {
    content: `${t('commands.models.title', { count: String(lines.length) })}\n\n${t('commands.models.header')}\n${'-'.repeat(80)}\n${lines.join('\n')}\n\n${t('commands.models.hint')}`,
  }
}

const ollamaRefreshCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const ollamaProvider = ctx.config.providers.find((p) => p.id === 'ollama')
  if (!ollamaProvider) {
    return { content: t('commands.ollama_refresh.not_configured') }
  }

  const before = ollamaProvider.models.length
  try {
    const seen = new Set<string>()
    const refreshed: Array<{ id: string }> = []

    // 1. Scan locally downloaded models via `ollama list`
    try {
      const out = execSync('ollama list', { timeout: 5000, encoding: 'utf-8' })
      const lines = out.split('\n').slice(1).filter(Boolean)
      for (const line of lines) {
        const name = line.split(/\s+/)[0]!
        if (!seen.has(name)) {
          seen.add(name)
          refreshed.push({ id: name })
        }
      }
    } catch {
      // ollama list failed (not installed / not running) — continue with presets
    }

    // 2. Merge preset models (deduplicated)
    for (const preset of OLLAMA_PRESET_MODELS) {
      if (!seen.has(preset.id)) {
        seen.add(preset.id)
        refreshed.push({ id: preset.id })
      }
    }

    // 3. Ask Ollama for each model's real context length. A hardcoded 128k made
    //    an 8k model look like 128k to /context and the compaction threshold.
    const base = (ollamaProvider.baseUrl || 'http://localhost:11434').replace(/\/$/, '')
    let assumed = 0
    const models = await Promise.all(
      refreshed.map(async (m) => {
        let contextWindow = 0
        try {
          const res = await fetch(`${base}/api/show`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: m.id }),
            signal: AbortSignal.timeout(1500),
          })
          if (res.ok) {
            const info = (await res.json()) as { model_info?: Record<string, unknown> }
            const key = Object.keys(info.model_info ?? {}).find((k) =>
              k.endsWith('.context_length'),
            )
            const value = key ? Number(info.model_info![key]) : NaN
            if (Number.isFinite(value) && value > 0) contextWindow = value
          }
        } catch {
          // Ollama unreachable / old version — the note below records the assumption.
        }
        if (!contextWindow) {
          contextWindow = 128_000
          assumed++
        }
        return {
          id: m.id,
          name: m.id,
          providerId: 'ollama',
          contextWindow,
          maxOutput: Math.min(32_000, contextWindow),
          vision: false,
          status: 'active' as const,
        }
      }),
    )
    ollamaProvider.models = models

    const after = refreshed.length
    const added = after - before
    const note =
      assumed > 0
        ? `\n\n⚠ ${assumed} model(s): context window assumed 128k (Ollama /api/show did not answer).`
        : ''
    return {
      content:
        t('commands.ollama_refresh.done', {
          total: String(after),
          added: added > 0 ? `+${added}` : String(added),
        }) + note,
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    return { content: t('commands.ollama_refresh.error', { error: msg }) }
  }
}

const providerCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  return {
    content: t('commands.provider.current', { provider: ctx.providerId, model: ctx.modelId }),
  }
}

const providersCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const health = ctx.engine.getRegistry()
    ? await ctx.engine.getRegistry().healthMap()
    : new Map<string, boolean>()

  const lines = ctx.config.providers.map((p) => {
    if (p.status === 'upcoming') {
      return `  ${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.protocol.padEnd(18)} ${p.models.length} models  ⏳ [upcoming]`
    }
    const ok = health.get(p.id) ?? false
    return `  ${p.id.padEnd(14)} ${p.name.padEnd(20)} ${p.protocol.padEnd(18)} ${p.models.length} models  ${ok ? '🟢 reachable' : '🔴 unreachable'}`
  })
  return {
    content: `${t('commands.providers.title')}\n\n${lines.join('\n')}\n\n${t('commands.providers.current', { provider: ctx.providerId, model: ctx.modelId })}`,
  }
}

/** Detect whether an API key is missing (empty, placeholder, or env-var reference that resolves to empty). */
function isApiKeyMissing(apiKey: string): boolean {
  if (!apiKey || apiKey.trim() === '') return true
  if (apiKey === 'ollama-local') return false // Ollama local — no key needed
  if (/^\$\{[A-Z_]+\}$/.test(apiKey.trim())) return true // ${VAR} placeholder
  return false
}

const switchCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const [newProvider, newModel] = args
  if (!newProvider || !newModel) {
    return { content: t('commands.switch.usage') }
  }

  // 远程 attach 模式：`switchProvider` 在 RemoteEngine 上是 no-op。从前这里照样
  // 回「✓ Switched」并把 nextProvider/nextModel 交给页脚 —— 页脚换了、daemon 还跑
  // 着原来的模型，一次没发生的切换与一次成功的切换长得一模一样。
  //
  // 放在 provider/API key 检查**之前**：attach 时本地这份配置不是判据 ——
  // 「这个 provider 没配 key」在这里既不真（key 在 daemon 那边）也不是用户能修的东西。
  if (ctx.engine.isRemote) {
    return {
      content:
        `Cannot switch to ${newProvider}/${newModel}: this session is attached to a daemon, ` +
        'and the model is chosen on the daemon side. Change it there, or start a local session.',
    }
  }

  const provider = ctx.config.providers.find((p) => p.id === newProvider)
  if (!provider) {
    return { content: t('commands.switch.unknown_provider', { provider: newProvider }) }
  }

  // Check API Key before switching
  if (isApiKeyMissing(provider.apiKey)) {
    return {
      content: t('commands.switch.needs_api_key', { provider: provider.name }),
      needsApiKey: { providerId: newProvider, modelId: newModel, providerName: provider.name },
    }
  }

  const switched = await performModelSwitch(ctx, newProvider, newModel)
  if (!switched.ok) return { content: `✗ ${switched.error}` }
  const compactedNote = switched.compacted
    ? `\nCompacted context before switching (${(switched.beforeTokens ?? 0).toLocaleString('en-US')} → ${(switched.afterTokens ?? 0).toLocaleString('en-US')} tokens).`
    : ''
  return {
    content:
      t('commands.switch.confirmed', { provider: newProvider, model: newModel }) +
      compactedNote +
      (switched.warning ? `\n${switched.warning}` : ''),
    nextProvider: newProvider,
    nextModel: newModel,
  }
}

const configCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.config
  const xs = loadCrossSessionConfig(process.cwd())
  const lines = [
    `version:          ${c.version}`,
    `defaultProvider:  ${c.defaultProvider}`,
    `defaultModel:     ${c.defaultModel}`,
    `permission:       ${c.permission} (configured) — live: ${liveMode(ctx)}`,
    `showThinking:     ${c.showThinking ?? 'off'}`,
    `showSchedulingNotices: ${c.showSchedulingNotices ?? false}`,
    `showCommandPicker: ${c.showCommandPicker ?? false}`,
    `providers:        ${c.providers.length} configured`,
    '',
    `crossSessionInbound: ${xs.crossSessionInbound}`,
    `dialogExpiry:        ${xs.dialogExpiry}s`,
    // The threshold `/autocompact` writes lived only in that command's output;
    // `/config` — where people look for it — showed nothing (CC 2.1.334-003).
    `autoCompact:         ${
      getPreference('autocompactThreshold', '')
        ? `${(Number.parseFloat(getPreference('autocompactThreshold', '')) * 100).toFixed(0)}% (set by /autocompact)`
        : 'window-derived (see /autocompact)'
    }`,
  ]
  return {
    content: `${t('commands.config.title')}\n${lines.join('\n')}\n\n${t('commands.config.edit')}`,
  }
}

// ═══════════════════════════════════════════════════════════════
// Tools & Skills
// ═══════════════════════════════════════════════════════════════

const toolsCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const tools = ctx.engine.getTools()
  // Group by whatever categories the registry actually declares. A fixed key
  // list silently dropped every tool whose category was added later (artifact,
  // scheduling), while the header still printed `tools.size`.
  const categories = new Map<string, string[]>()
  for (const [name, tool] of tools) {
    const items = categories.get(tool.category) ?? []
    items.push(`  ${name.padEnd(14)} ${tool.permission.padEnd(8)} ${tool.description}`)
    categories.set(tool.category, items)
  }
  const sections = [...categories.entries()].map(
    ([cat, items]) => `── ${cat.toUpperCase()} ──\n${items.join('\n')}`,
  )

  return {
    content: `${t('commands.tools.title', { count: String(tools.size) })}\n\n${sections.join('\n\n')}`,
  }
}

const skillsCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  if (!ctx.skillsLoader) {
    return { content: t('commands.skills.unavailable') }
  }
  const counts = ctx.skillsLoader.countByType()
  const standard = ctx.skillsLoader.listByType('standard')
  const mipham = ctx.skillsLoader.listByType('mipham')

  const lines: string[] = [
    `── Standard Skills (${counts.standard}) ──`,
    // 描述是写给模型的（常是好几段指令），不是终端里的一行摘要。
    ...standard.map((s) => `  ${s.name.padEnd(28)} ${truncateSkillDescription(s.description)}`),
    '',
    `── Mipham Exclusive (${counts.mipham}) ──`,
    ...mipham.map((s) => `  ${s.name.padEnd(20)} ${truncateSkillDescription(s.description)}`),
    '',
    t('commands.skills.loaded', { count: String(counts.total) }),
  ]
  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// CRSI (Conversational Rule Self-Improvement)
// ═══════════════════════════════════════════════════════════════

/** rubric 记忆写回是旁证：任何写盘失败都不能改变提议 / 判定结果。 */
function syncRubricMemoryBestEffort(): void {
  try {
    syncRubricsFromLedger({
      directions: readDirections(),
      records: readImprovements(),
      decisions: readDecisions(),
      probations: readProbations(),
      handoffs: readHandoffs(),
    })
  } catch {
    // 旁证写入失败不阻断主流程
  }
}

const crsiRulesCmd: CommandHandler = (ctx) => {
  const engine = ctx.engine.getRuleEngine()
  if (!engine) {
    return { content: 'CRSI rule engine is not available.' }
  }
  const rules = engine.getActiveRules()
  if (rules.length === 0) {
    return { content: 'No active CRSI rules.' }
  }
  const lines: string[] = ['## Active CRSI Rules', '']
  for (const r of rules) {
    const status = r.enabled ? '✅' : '⛔'
    lines.push(`- \`${r.id}\` [${r.category}] ${r.toolName} — ${r.source} ${status}`)
  }
  lines.push('', `Total: ${rules.length} active rules`)
  lines.push('', 'Use `/crsi disable <rule-id>` to disable a rule.')
  return { content: lines.join('\n') }
}

const crsiDisableCmd: CommandHandler = (ctx, args) => {
  const engine = ctx.engine.getRuleEngine()
  if (!engine) {
    return { content: 'CRSI rule engine is not available.' }
  }
  const ruleId = args[0]?.trim()
  if (!ruleId) {
    return { content: 'Usage: /crsi disable <rule-id>' }
  }
  const source = engine.getRule(ruleId)?.source
  if (!engine.setRuleEnabled(ruleId, false)) {
    return { content: `Rule \`${ruleId}\` not found. Use \`/crsi rules\` to see rule ids.` }
  }
  // Builtin/managed rules are source-of-truth and never written to the store.
  const note =
    source === 'builtin' || source === 'managed'
      ? '\n\nThis is a builtin/managed rule: the change is not persisted and reverts on restart.'
      : ''
  return {
    content: `Rule \`${ruleId}\` has been disabled. Use \`/crsi restore ${ruleId}\` to re-enable.${note}`,
  }
}

const crsiAnalyzeCmd: CommandHandler = async (ctx) => {
  const analyzer = ctx.engine.getPatternAnalyzer()
  const engine = ctx.engine.getRuleEngine()
  if (!engine) {
    return { content: 'CRSI system is not available.' }
  }

  const patterns = analyzer.analyzeAllAgents()
  if (patterns.length === 0) {
    return { content: 'No failure patterns found across agents.' }
  }

  let candidates = 0
  let rejected = 0
  for (const pattern of patterns) {
    const toolRule = analyzer.toToolRule(pattern)
    const outcome = submitAutoRuleCandidate(toolRule, 'analyze', { evidence: pattern.examples })
    if (outcome.accepted) candidates++
    else rejected++
  }

  const lines: string[] = [
    '## CRSI Analysis Complete',
    '',
    `Found ${patterns.length} patterns, ${candidates} candidates recorded (not activated), ${rejected} rejected by content gate.`,
    'Candidates go to `~/.mipham/crsi/rule-candidates.jsonl` for review — no active rules are registered automatically.',
    '',
  ]
  for (const p of patterns) {
    lines.push(
      `- [${p.category}] \`${p.agentName}\` — ${p.frequency} failures (${p.confidence} confidence)`,
    )
  }
  return { content: lines.join('\n') }
}

const crsiRestoreCmd: CommandHandler = (ctx, args) => {
  const engine = ctx.engine.getRuleEngine()
  if (!engine) {
    return { content: 'CRSI rule engine is not available.' }
  }
  const ruleId = args.join(' ').trim()
  if (!ruleId) {
    return { content: 'Usage: /crsi restore <rule-id>' }
  }
  const source = engine.getRule(ruleId)?.source
  if (!engine.setRuleEnabled(ruleId, true)) {
    return { content: `Rule \`${ruleId}\` not found. Use \`/crsi rules\` to see rule ids.` }
  }
  const note =
    source === 'builtin' || source === 'managed'
      ? '\n\nThis is a builtin/managed rule: the change is not persisted and reverts on restart.'
      : ''
  return { content: `Rule \`${ruleId}\` has been re-enabled.${note}` }
}

/** Render a tiny ASCII sparkline from a series of 0-1 values (success rates). */
function crsiSparkline(values: number[]): string {
  if (values.length === 0) return '—'
  const chars = '▁▂▃▄▅▆▇█'
  return values.map((v) => chars[Math.min(Math.max(Math.round(v * 7), 0), 7)] ?? '▁').join('')
}

const crsiStatsCmd: CommandHandler = async (ctx) => {
  const engine = ctx.engine.getRuleEngine()
  const tracker = ctx.engine.getEffectivenessTracker()
  if (!engine) {
    return { content: 'CRSI rule engine is not available.' }
  }

  const rules = engine.getActiveRules()
  const lines: string[] = ['## CRSI Statistics', '']
  lines.push(`Total active rules: ${rules.length}`)
  lines.push(`Builtin: ${rules.filter((r) => r.source === 'builtin').length}`)
  lines.push(`Auto-generated: ${rules.filter((r) => r.source === 'pattern-analyzer').length}`)
  lines.push(`Manual: ${rules.filter((r) => r.source === 'manual').length}`)
  lines.push(`Managed: ${rules.filter((r) => r.source === 'managed').length}`)

  const effs = tracker?.allRules ?? []
  if (effs.length > 0) {
    let totalInterceptions = 0
    let totalSuccesses = 0
    for (const eff of effs) {
      totalInterceptions += eff.appliedCount
      totalSuccesses += eff.successAfterCount
    }
    lines.push('')
    lines.push(`Total interceptions: ${totalInterceptions}`)
    lines.push(
      `Success rate after rules: ${totalInterceptions > 0 ? Math.round((totalSuccesses / totalInterceptions) * 100) : 0}%`,
    )

    lines.push('')
    lines.push('### Rule effectiveness')
    lines.push('| Rule | Status | Applied | Success | Trend |')
    lines.push('|------|--------|---------|---------|-------|')
    const statusIcon: Record<string, string> = { active: '🟢', degrading: '🟡', disabled: '⚫' }
    for (const eff of effs) {
      const icon = statusIcon[eff.status] ?? '⚪'
      const rate =
        eff.appliedCount > 0 ? Math.round((eff.successAfterCount / eff.appliedCount) * 100) : 0
      const trend = crsiSparkline(eff.evaluationHistory.map((h) => 1 - h.failureRate))
      lines.push(
        `| ${eff.ruleId} | ${icon} ${eff.status} | ${eff.appliedCount} | ${rate}% | ${trend} |`,
      )
    }

    const disabled = effs.filter((e) => e.status === 'disabled')
    if (disabled.length > 0) {
      lines.push('')
      lines.push('### Disabled rules (retired)')
      for (const d of disabled) {
        lines.push(`- ${d.ruleId} (failure rate ${Math.round(d.postRuleFailureRate * 100)}%)`)
      }
    }
  }

  // ── 受管理规则的激活（行为闸）：只读；完整性测试用同一份样本判红 ──
  const activation = inspectActivation()
  const activationTotal =
    activation.firing.length + activation.dormant.length + activation.missing.length
  lines.push('')
  lines.push('### 受管理规则激活（行为闸）')
  lines.push(
    `${activation.firing.length}/${activationTotal} 条规则至少有一个真实样本可命中` +
      `（缺样本 ${activation.missing.length} · 休眠 ${activation.dormant.length} · 孤儿样本 ${activation.unknown.length}）。`,
  )
  lines.push('只读：不改规则行为；`test/integrity/crsi-activation.test.ts` 用同一份样本判红。')

  // ── ε 预测命中（prose 路径） ──
  // 作废条款：样本不足就不下结论；台账攒够 20 条而判定样本仍 < 5 ⇒ 明写机制失效。
  // 只打印、不写台账：本命令是只读的，而该结论每次都能从同一份 improvements.jsonl 重算出来。
  const records = readImprovements()
  const pred = predictionHitRate(records)
  lines.push('')
  lines.push('### ε 预测命中（prose 路径）')
  if (pred.total < 5) {
    lines.push(`样本不足（判定记录 ${pred.total} 条，需 ≥ 5）—— 不下结论。`)
    if (records.length >= 20) {
      lines.push('⚠️ ε 机制失效：prose 路径使用率过低（记录总数已达 20 而判定样本仍 < 5）。')
    }
  } else {
    lines.push(
      `命中率: ${pred.hits}/${pred.total} (${(pred.rate * 100).toFixed(0)}%, ` +
        `Wilson 95% [${(pred.lo * 100).toFixed(0)}%, ${(pred.hi * 100).toFixed(0)}%])`,
    )
  }

  // ── 逐题预测校准（S3Gym Self-Judging 可靠性）：只读，不进任何判定 ──
  // 事件级承认/过度自信/欠自信分开报；没有配对记录时明说缺席，不冒充「校准完美」。
  const calib = taskPredictionCalibration(records)
  lines.push('', '### 逐题预测校准（Self-Judging 可靠性，只读）')
  if (calib.paired === 0) {
    lines.push('暂无逐题预测校准读数（0 条记录同时有预测与逐题实测 —— 缺席 ≠ 校准完美）。')
  } else {
    const hitRate = calib.hitRate === null ? '—' : `${(calib.hitRate * 100).toFixed(0)}%`
    lines.push(
      `配对记录: ${calib.paired} 条（另有 ${calib.unpredicted} 条无预测、${calib.predictedOnly} 条缺实测、${calib.noTaskReadings} 条无逐题读数 —— 缺席不入校准）`,
    )
    lines.push(
      `预测修好 ${calib.predicted} 题次 · 命中 ${calib.hits} · 过度自信 ${calib.overConfident} · 欠自信 ${calib.underConfident}（命中率 ${calib.hits}/${calib.predicted} = ${hitRate}）`,
    )
  }

  // ── 按来源（产出者）：只读读数，永不进裁决 ──
  // 批准率只含人类裁定（闸门拒绝单列）；分母为 0 印 `—`（null ≠ 0）；n<5 按列各自降级。
  const decisions = readDecisions()
  const funnelSummary = summarizeProposalFunnel({
    decisions,
    records,
    cascadeSkips: readCascadeSkips(),
    directions: readDirections(),
    generalization: readGeneralization(),
  })
  const rollup = summarizeByOrigin(decisions, records)
  lines.push('', '### 按来源（产出者）')
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`
  const fmtRate = (r: RateWithCI, hits: number, total: number) =>
    r.rate === null ? '—' : `${hits}/${total} = ${pct(r.rate)} [${pct(r.lo)}, ${pct(r.hi)}]`
  const rows = rollup.origins.filter(
    (o) => o.human.total > 0 || o.gateRejected > 0 || o.measured.total > 0,
  )
  if (rows.length > 0) {
    lines.push('| 来源 | 人类裁定 | 批准率 | 闸门拒绝 | 测量 | 改进率 |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const o of rows) {
      const approval = fmtRate(
        rateWithCI(o.human.approved, o.human.total),
        o.human.approved,
        o.human.total,
      )
      const gateDenom = o.human.total + o.gateRejected
      const gate =
        gateDenom === 0
          ? '—'
          : `${o.gateRejected}/${gateDenom} = ${pct(o.gateRejected / gateDenom)}`
      const improved = fmtRate(
        rateWithCI(o.measured.improved, o.measured.total),
        o.measured.improved,
        o.measured.total,
      )
      lines.push(
        `| ${o.origin} | ${o.human.total} | ${approval} | ${gate} | ${o.measured.total} | ${improved} |`,
      )
    }
    // AI 产出总览（human 直写的 manual/integrate 不入）
    const ai = rows.filter((o) => o.origin !== 'manual' && o.origin !== 'integrate')
    if (ai.length > 0) {
      const appr = ai.reduce(
        (a, o) => ({ hits: a.hits + o.human.approved, total: a.total + o.human.total }),
        { hits: 0, total: 0 },
      )
      const meas = ai.reduce(
        (a, o) => ({ hits: a.hits + o.measured.improved, total: a.total + o.measured.total }),
        { hits: 0, total: 0 },
      )
      lines.push(
        `AI 产出（lessons/rule/prose/crossover/pending）：批准 ${fmtRate(rateWithCI(appr.hits, appr.total), appr.hits, appr.total)} · 改进 ${fmtRate(rateWithCI(meas.hits, meas.total), meas.hits, meas.total)}`,
      )
    }
  }
  lines.push(
    `无来源记录：决定 ${rollup.missing.decisions} 条、测量 ${rollup.missing.records} 条（旧记录，不冒充任一类）`,
  )
  lines.push(
    '分母 = 有裁定记录的提案；在途、或被 prefilter／量具挡下而不留记录的提案不在内。闸门拒绝与人类裁定是两个裁决者；gate:/proposal: 两个 id 命名空间，即使内容相同也各算一次裁定。',
  )
  // n<5 按列各自判：「批准率看 human.total、改进率看 measured.total」——两个 n 不同总体。
  const lowApproval = rows.filter((o) => o.human.total > 0 && o.human.total < 5)
  const lowMeasured = rows.filter((o) => o.measured.total > 0 && o.measured.total < 5)
  if (lowApproval.length > 0 || lowMeasured.length > 0) {
    const parts: string[] = []
    if (lowApproval.length > 0) {
      parts.push(
        `批准率列（${lowApproval.map((o) => `${o.origin} n=${o.human.total}`).join('、')}）`,
      )
    }
    if (lowMeasured.length > 0) {
      parts.push(
        `改进率列（${lowMeasured.map((o) => `${o.origin} n=${o.measured.total}`).join('、')}）`,
      )
    }
    lines.push(`样本不足，不比较来源：${parts.join(' · ')}`)
  }

  // ── 策略臂 UCB 诊断（AIDE² 多臂，只读）：尝试 / 奖励 / 探索份额 / Wilson 下界与 UCB 上界 ──
  lines.push(renderArmDiagnostics(computeArmDiagnostics(decisions, records)))

  // ── 多指标 Pareto 视图（AlphaEvolve，只读）：Δ / token / 耗时 / 弄坏题的非支配前沿 ──
  lines.push(renderParetoReport(computeParetoFrontier(records)))

  // ── 电池健康审计（RSI-Exam / EnvOpt，只读）：饱和 / 恒败 / 可变 / 零观察迭代 ──
  lines.push(renderBatteryHealthReport(auditBatteryHealth(loadPerformanceTasks(), records)))

  // ── 能力缺口榜（Gap Board / DriveDreamer-RSI 类比，只读）：gate 池弱类别/弱任务 ──
  lines.push(renderGapBoardReport(computeGapBoard(loadPerformanceTasks(), records, decisions)))

  // ── newly-wrong 位移与 unchanged-agent 噪声地板（ClinEvolve，只读 · 未判定）──
  lines.push(renderNewlyWrongReport(records))

  // ── 双重核对接受（Winner's Curse，只读 · 未判定）：A/B 分半 ──
  lines.push(renderSplitHalfReport(records))

  // ── 技能锁死看门狗（Skill Lock-In / PrPl-EB，只读）：anytime-valid 置信序列 ──
  lines.push(renderLockInWatchdogReport(records))

  // ── 配对翻转与两速准入（CLS-RSI，只读 · 未判定）：wake / sleep 门 ──
  lines.push(renderFlipsReport(records))

  // ── 精确配对联检验与证据充分性（Onus，只读 · 未判定）：差异对 / 精确 p ──
  lines.push(renderExactPairsReport(records))

  // ── 经验引导进展（VEL 2612.18128，只读 · 未判定）：EGAR / 转场位置优势 / 经验有效率 ──
  lines.push(renderAdvancementReport(computeAdvancement(records, readDirections())))

  // ── 跨域迁移矩阵（RSIBench，只读 · 未判定）：源 skill × 目标任务类别 ──
  lines.push(renderTransferMatrixReport(computeTransferMatrix(records, loadPerformanceTasks())))

  // ── 范围符号反转登记（RedRSI-Serve 作用域经验记忆，只读 · 未判定）：类别间符号相反 ──
  lines.push(renderScopeReversalReport(detectScopeReversals(records, loadPerformanceTasks())))

  // ── ErrorBook 两项台账（ErrorBook-RSI，只读 · 未判定）：要修复的退化 / 要保留的收益 ──
  lines.push(renderErrorBookReport(records))

  // ── 评估级联（AlphaEvolve / DGM，只读）：预筛通过/跳过与预筛 token ──
  lines.push(renderCascadeReport(records, readCascadeSkips()))

  // ── 提案漏斗 + 失败模式（RSI-Exam，只读）：阶段 / 闸门分类 / 端到端成本 ──
  lines.push(`\n${renderProposalFunnelReport(funnelSummary)}`)

  // ── 评估分辨率诊断（Resolution Hypothesis，只读）：σ²/τ²、MDE、selector、环内 vs 重评 ──
  lines.push(
    `\n${renderResolutionReport(
      computeResolutionReport({
        records,
        decisions,
        freshConfirmations: readFreshConfirmations(),
        probations: readProbations(),
      }),
    )}`,
  )

  // ── RSI-Compass 三层投影（只读）：Tier 0/1 台账投影；Tier 2 有实验台账时按同源 DiD 投影 ──
  const allTasks = loadPerformanceTasks({ pool: 'all' })
  const tier2Experiment = latestTier2Experiment(readTier2Experiments())
  lines.push(
    `\n${renderRsiCompassReport(
      computeRsiCompassProjection(
        records,
        tier2Experiment?.did ? { did: tier2Experiment.did } : undefined,
      ),
    )}`,
  )

  // ── 承诺–适应分类 / 低方差过程指标 / Tier 2 协议骨架（只读） ──
  lines.push(
    `\n${renderCommitmentAdaptivityReport(classifyCommitmentAdaptivity(readDirections()))}`,
  )
  lines.push(
    `\n${renderCarrierCommitmentReport(
      classifyCarrierCommitment({
        records,
        tasks: loadPerformanceTasks({ pool: 'all' }),
        decisions,
        handoffs: readHandoffs(),
      }),
    )}`,
  )
  lines.push(
    `\n${renderComponentAttributionReport(classifyComponentAttribution({ records, decisions }))}`,
  )
  lines.push(`\n${renderCoevolutionReport(classifyCoevolution({ records, decisions }))}`)
  lines.push(
    `\n${renderProcessMetricsReport(
      computeLowVarianceProcessMetrics({
        records,
        decisions,
        directions: readDirections(),
        cascadeSkips: readCascadeSkips(),
      }),
    )}`,
  )
  const tier2Resolution = readTier2Resolution(tier2Experiment?.resultsFile)
  lines.push(
    `\n${renderTier2ProtocolReport(tier2Experiment?.did, {
      pairing: collectBaseNearPairs(allTasks),
      transfer: computeBaseNearTransferFromRecords(records, allTasks),
      ...(tier2Resolution ? { resolution: tier2Resolution } : {}),
      ...(tier2Experiment
        ? {
            experiment: {
              ...(tier2Experiment.id ? { id: tier2Experiment.id } : {}),
              ...(tier2Experiment.evolutionApplied !== undefined
                ? { evolutionApplied: tier2Experiment.evolutionApplied }
                : {}),
              ...(tier2Experiment.tier2Claim ? { tier2Claim: tier2Experiment.tier2Claim } : {}),
            },
          }
        : {}),
    })}`,
  )

  // ── P2 只读段：协议完整性状态 / 电池准入闸 / 只读策略审计 ──
  const p2Exposures = readExposures()
  const p2Handoffs = readHandoffs()
  lines.push(
    `\n${renderProtocolIntegrityReport(
      evaluateProtocolIntegrity({
        decisions,
        records,
        exposures: p2Exposures,
        handoffs: p2Handoffs,
        sealedTaskIds: loadPerformanceTasks({ pool: 'sealed' }).map((t) => t.id),
      }),
    )}`,
  )
  lines.push(
    `\n${renderBatteryAdmissionReport(evaluateBatteryAdmission({ tasks: allTasks, records }))}`,
  )
  lines.push(
    `\n${renderPolicyAuditReport(
      evaluatePolicyAudit({ decisions, records, exposures: p2Exposures }),
    )}`,
  )

  // ── sealed/ood 暴露与查询记账（RSI-Exam S1-3，只读）：留出集被揭示了几次 ──
  lines.push(`\n${renderExposureReport(readExposures(), decisions)}`)

  // ── 机制审计链（survey §6 / RSI-Exam S3-2，只读）：signal → diff → 测量 → 决定 → 试用期 → handoff ──
  lines.push(
    `\n${renderAuditReport({
      decisions,
      records,
      probations: readProbations(),
      handoffs: readHandoffs(),
      directions: readDirections(),
    })}`,
  )

  // ── 信号收件箱（S1-8，只读）：重复信号与独立事故证据 ──
  const ignoredSignalKeys = loadIgnoredSignalKeys()
  lines.push(`\n${renderInboxReport(readSignals(), ignoredSignalKeys)}`)

  // ── 真实会话失败信号（只读 · 来自 session logs）：合成电池饱和后的真实信号面 ──
  const sessionFailures = collectSessionFailureSignals()
  lines.push(`\n${renderSessionFailureReport(sessionFailures.report, sessionFailures)}`)

  // ── 巩固打包（Robota-RSI 2612.13193，只读 · 未判定）：重复成功工具序列 / 恢复调用对 / 成本受约束选择 ──
  const consolidation = collectConsolidationCandidates()
  lines.push(
    renderConsolidationReport(
      consolidation.report,
      computeConsolidationSelection(records),
      consolidation,
    ),
  )

  // ── 证据新鲜度（RSI-Exam App. A / survey L4，只读）：合并产物依据的仪器 vs 当前仪器 ──
  lines.push(
    renderFreshnessReport(
      computeEvidenceFreshness(decisions, records, {
        ...(measurementModel(ctx) ? { model: measurementModel(ctx)! } : {}),
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      }),
    ),
  )

  // ── 停滞提示（origin 轴）：只读，不改判定，也不替人选方向 ──
  const stall = detectOriginStall(decisions, records)
  if (stall) {
    lines.push('')
    lines.push(
      `🔁 停滞提示：最近 ${stall.measured} 次测量都来自 ${stall.origin}、0 次 improved；未试过的机制族：${stall.untried.join('、')}。`,
    )
    lines.push('只读提示：不改判定，也不替你选方向。')
  }

  // ── 峰值后回落（RSIBench-Data / HarnessDev）：历史最佳检查点只读提示 ──
  const postPeak = detectPostPeakRegressions(records)
  if (postPeak.length > 0) {
    lines.push('', '### 峰值后回落（只读，历史最佳检查点）')
    for (const p of postPeak) {
      lines.push(
        `- skill「${p.skillName}」: 历史最佳 ${p.bestScore.toFixed(1)}（${p.bestTimestamp}）后连续 ${p.belowStreak} 次低于峰值` +
          `（峰值后共 ${p.laterCount} 次测量，最新 ${p.latestScore.toFixed(1)}，-${p.drop.toFixed(1)}）；` +
          '保留最佳检查点，考虑停止或切换机制族。',
      )
    }
    lines.push('只读提示：不改判定，不自动回退。')
  }

  // ── 负结果登记 + 自适应停止提示（survey §6，只读）：登记失败读数与停止候选 ──
  const negativeRegistry = buildNegativeRegistry(records, decisions)
  lines.push('', renderNegativeResultsReport(negativeRegistry))

  // ── 平台期逃脱读数（RSI-Kernel 2612.33075 RQ2，只读）：停滞 → 逃脱的步数与 token 成本 ──
  lines.push('', renderPlateauEscapeReport(detectPlateauEpisodes(records)))

  // ── 系统基线漂移检测（RedRSI-Serve stagnation doctor，只读）：锚点下方窄带成簇回落 ──
  lines.push('', renderBaselineDriftReport(detectBaselineDrift(records)))

  // ── 增益分解（MetaRSI Law 5，只读）：放大（基线已过题）vs 导入（基线未过题） ──
  lines.push('', renderGainDecompositionReport(computeGainDecomposition(records)))

  // ── 迁移包络分类（RSI-Compass，只读）：负迁移 / 衰减 / 保留 / 放大 ──
  lines.push('', renderTransferEnvelopeReport(computeTransferEnvelope(records, allTasks)))

  // ── 基准题面 shingle 泄漏扫描（RSI Arena 8-word shingle，只读）：写入面 vs 题面 ──
  lines.push(
    '',
    renderLeakScanReport(
      collectTaskLeakScan(
        allTasks.map((t) => ({ id: t.id, prompt: t.prompt })),
        commandCwd(ctx),
      ),
    ),
  )

  // ── 规则离线回放（Anydev-Auto，只读）：会话日志成对调用上的 Reopen / Protect ──
  lines.push(renderRuleReplayReport(collectRuleReplay()))

  // ── 反馈来源图（survey 2611.37168，只读）：What × Who ──
  lines.push(renderFeedbackProvenanceReport(computeFeedbackProvenance({ decisions, records })))

  // ── 路由天花板读数（The Trinity，只读）：actual / router / random / oracle ──
  lines.push(renderRouterCeilingReport(computeRouterCeiling({ records, tasks: allTasks })))

  // ── 先验可靠性三态 ρ（RSI-Anything，只读）：新鲜观测 + 预测未命中率 ──
  lines.push(
    renderPriorReliabilityReport(
      computePriorReliability({
        records,
        current: {
          ...(measurementModel(ctx) ? { model: measurementModel(ctx)! } : {}),
          batteryDigest: performanceBatteryDigest(),
          judge: JUDGE_VERSION,
        },
      }),
    ),
  )

  // ── pair 复测标记（RSI-Anything，只读）：跨组件 / 跨载体装配后的测量 ──
  lines.push(renderPairRetestReport(computePairRetest({ decisions, records })))

  // ── 预测校准（RSI-Anything，只读）：Brier / MAE / 分桶 ──
  lines.push(renderPredictionCalibrationReport(computePredictionCalibration(records)))

  // ── 自述–记录对账（RSI Arena，只读）：自述字段 vs 记录字段的自洽性 ──
  lines.push(renderSelfReportAuditReport(computeSelfReportAudit({ records, decisions })))

  // ── 人裁–测量一致度（RSI Arena，只读）：人类决定 × 测量 verdict 2×3 ──
  lines.push(renderApprovalConcordanceReport(computeApprovalConcordance({ decisions, records })))

  // ── 拒绝内容再进入（survey / SkillJack 类比，只读）：拒绝文本 vs 后续已合并 ──
  lines.push(renderRejectedReentryReport(computeRejectedReentry({ decisions })))

  // ── 信号新鲜度（MetaRSI Def 4.3，只读）：证据编译 vs 最近改能力变更 ──
  lines.push(renderSignalFreshnessReport(computeSignalFreshness({ records, decisions })))

  // ── 调度悔值（MetaRSI，只读）：事后最佳策略臂 vs 实际臂序列 ──
  lines.push(renderSchedulerRegretReport(computeSchedulerRegret(records)))

  // ── 补充质量检验（RSI4S-Bench 辅助表，只读）：台账可得的代理读数 ──
  lines.push(renderAuxChecksReport(computeAuxChecks(records)))

  // ── 改进器自改产出（RSI4S-Bench L4 哨兵，只读）：self-edit vs task-edit ──
  lines.push(renderMetaEditYieldReport(computeMetaEditYield({ decisions, records })))

  // ── 迁移链位趋势（RSI4S-Bench L5 类比，只读）：配对图深度上的 Δpp ──
  lines.push(renderChainTransferReport(computeChainTransfer({ records, tasks: allTasks })))

  // ── 风格混杂代理读数（RSI Arena，只读）：长度/耗时 vs 分数 ──
  lines.push(renderStyleConfoundReport(computeStyleConfound(records)))

  // ── 层级演化空间（arXiv:2612.45391，只读）：instruction / tool / workflow 粒度 ──
  lines.push(renderEvolutionSpaceReport(computeEvolutionSpace(records, readDecisions())))

  // ── 多维选择护栏回放（arXiv:2612.45391 Eq.5，只读）：单维 ε / 严重失败 / 维度冠军 ──
  lines.push(renderSelectionGuardReport(computeSelectionGuard(records)))
  const stopSuggestions = detectAdaptiveStops(records, parseAdaptiveStopHints())
  if (stopSuggestions.length > 0) {
    lines.push('', '### 自适应停止提示（只读 · 绝不自动停止 / 不进闸门）')
    for (const s of stopSuggestions) {
      const spend = s.exceeded
        .map((e) =>
          e.axis === 'tokens'
            ? `累计 token ${e.known.toLocaleString()} > 阈值 ${e.hint.toLocaleString()}`
            : `累计耗时 ${e.known}ms > 阈值 ${e.hint}ms`,
        )
        .join('；')
      lines.push(
        `- skill「${s.skillName}」: 最近 ${s.recentCount} 次测量 ${s.recentNonImproved} 次未 improved，且 ${spend}；` +
          '停止或切换机制族候选。',
      )
    }
    lines.push(
      '只读提示：不自动停止、不改判定、不进任何闸门；阈值由 MIPHAM_CRSI_STOP_TOKEN_HINT / MIPHAM_CRSI_STOP_TIME_HINT_MS 设定（未设不提示），' +
        '耐心窗口 MIPHAM_CRSI_STOP_PATIENCE（默认 5）。',
    )
  }

  // ── SIM：按问题分组（只读视图；分组不是过滤器，无键的旧记录仍在总台账里） ──
  const groups = groupImprovementsByProblem(records)
  lines.push('')
  lines.push('### 改进台账按问题分组（SIM）')
  if (groups.length === 0) {
    lines.push('暂无带问题键的记录（旧记录没有 problemKey —— 读作「未分组」，不是「没有问题」）。')
  } else {
    for (const g of groups.slice(0, 10)) {
      const sign = g.meanDelta >= 0 ? '+' : ''
      lines.push(
        `- ${g.key}: ${g.improved}/${g.total} improved（均值 delta ${sign}${g.meanDelta.toFixed(1)}）`,
      )
    }
    if (groups.length > 10) lines.push(`… 另有 ${groups.length - 10} 组未列出`)
  }

  // ── 因果继承（SIM arXiv 2611.18856 v2）：病因 · 假设 · 验证因果，只读 ──
  lines.push('')
  lines.push(renderCausalTransferReport(buildCausalTransferReport({ records, decisions })))

  // ── 逐题修复（区间支持度）：三个桶分开报，缺席与「零修复」不同形 ──
  const fx = fixedSummary(records)
  lines.push('')
  lines.push('### 逐题修复（区间支持度）')
  if (fx.recordsWithFixed === 0) {
    lines.push(`暂无逐题修复读数（${fx.noFixed} 条记录都没有逐题计数 —— 缺席不是「零修复」）。`)
  } else {
    lines.push(
      `修好 ${fx.fixed} 题次 · 其中区间分离 ${fx.separated} 题次（两臂 Wilson 95% 区间不相交才算）`,
    )
    lines.push(
      `区间可判: ${fx.recordsWithInterval}/${fx.recordsWithFixed} 条有逐题计数` +
        (fx.noInterval > 0 ? `（${fx.noInterval} 条只有修复集）` : ''),
    )
    if (fx.noFixed > 0) lines.push(`另有 ${fx.noFixed} 条旧记录没有逐题计数（缺席 ≠ 零修复）`)
  }

  // ── 逐题回归（区间支持度）：只记录、不进任何判定（broken 不拦合并） ──
  const bx = brokenSummary(records)
  lines.push('')
  lines.push('### 逐题回归（区间支持度，只记录不拦合并）')
  if (bx.recordsWithBroken === 0) {
    lines.push(`暂无逐题回归读数（${bx.noBroken} 条记录都没有逐题计数 —— 缺席不是「零回归」）。`)
  } else {
    lines.push(
      `弄坏 ${bx.broken} 题次 · 其中区间分离 ${bx.separated} 题次（两臂 Wilson 95% 区间不相交才算）`,
    )
    lines.push(
      `区间可判: ${bx.recordsWithInterval}/${bx.recordsWithBroken} 条有逐题计数` +
        (bx.noInterval > 0 ? `（${bx.noInterval} 条只有回归集）` : ''),
    )
    if (bx.noBroken > 0) lines.push(`另有 ${bx.noBroken} 条旧记录没有逐题计数（缺席 ≠ 零回归）`)
  }

  // ── 改变证据归因（Harness²）：逐条按执行结果归类，只读、不进任何门禁 ──
  const attr = attributionSummary(records)
  const attributed = attr.helped + attr.hurt + attr.mixed + attr.noObservedEffect
  lines.push('', '### 改变证据归因（Harness²，只读）')
  if (attributed === 0) {
    lines.push(`暂无可归因记录（${attr.unmeasured} 条缺逐题两臂读数 —— 缺席 ≠ 无观测效果）。`)
  } else {
    lines.push(
      `helped ${attr.helped} · hurt ${attr.hurt} · mixed ${attr.mixed} · no-observed-effect ${attr.noObservedEffect}` +
        `（另有 ${attr.unmeasured} 条缺逐题两臂读数，未归因）`,
    )
    lines.push(
      '只读：mixed = 同一次改动既修好又弄坏题；单文件提案无法判断多组件混杂（不冒充 confounded）。',
    )
  }

  // ── 技能散文激活 / 如实用法（S3-3）：激活与受益分开，只读 ──
  const clauseSummary = summarizeClauseEffects(records)
  lines.push('', renderClauseEffectReport(clauseSummary))
  lines.push('', renderZeroEffectReport(summarizeZeroEffect(records, decisions)))
  lines.push('', renderClauseAblationReport(summarizeClauseAblations(readClauseAblations())))
  lines.push('', renderRetentionLooStatsSummary(summarizeRetentionLoo(readRetentionLooRecords())))
  {
    const lessonsForValidity = findLessonsFile(commandCwd(ctx))
    let lessonsContent = ''
    if (lessonsForValidity) {
      try {
        lessonsContent = readFileSync(lessonsForValidity, 'utf-8')
      } catch {
        // 读不了 → 教训为空，规则/rubric 仍可读
      }
    }
    lines.push('', renderValidityStats(buildRetainedValidity({ lessonsContent })))
  }
  lines.push(
    '',
    renderDependencyStats(
      buildDependencyReport({ root: findDependencyRepoRoot(commandCwd(ctx)) ?? commandCwd(ctx) }),
    ),
  )

  // ── RSI Tax：验证成本（只记录、只展示，不进任何判定） ──
  const tax = measurementTaxSummary(records)
  lines.push('')
  lines.push('### 验证成本（RSI Tax）')
  if (tax.records === 0) {
    lines.push('暂无带 token 量的记录（provider 未报 usage，或旧记录早于本维）。')
  } else {
    lines.push(
      `${tax.records} 条记录 · 合计 ${tax.totalTokens.toLocaleString()} tokens · 均值 ${tax.meanTokens.toLocaleString()}/条`,
    )
    // 0-token 基线：确定性 eval 不调 LLM，是同一批机制契约的免费读数。
    // 两个数回答的不是同一问题，故只做成本对照，不合并成一个「值不值」。
    const evalScore = getLastEvalScore('mechanism-sentinel')
    if (evalScore !== null) {
      lines.push(
        `0-token 基线: 确定性 eval 最近一次 ${evalScore}/100（不消耗 token；与上面的测量不是同一问题，仅作成本对照）`,
      )
    }
  }
  // 成本记到结果上：分母只算带 token 的 improved（未报 token 的不进分母、也不当免费）。
  const taxPerImproved = formatTaxPerImproved(tax)
  if (taxPerImproved) lines.push(taxPerImproved)
  // 端到端成本（S1-4）：测量两臂 + 预筛 + 提案产出 + 判题；缺席分量记未测得。
  lines.push(...formatEndToEndCostLines(funnelSummary.endToEndCost))
  // 政策获取成本摊销（RSI-Kernel 2612.33075 等预算记账，只读）：获取 token ÷ 测量部署数。
  lines.push(formatPolicyAmortizationLine(summarizePolicyAmortization({ records, decisions })))

  // ── 试用期：未结窗口也打出来（「开了没读数」与「从未开窗」不同形） ──
  lines.push(...formatProbationLines())
  lines.push(
    '',
    renderRecoveryStats(
      buildRecoveryReport({ probations: readProbations(), events: readRecoveryEvents() }),
    ),
  )

  // ── 退休候选（只列不删）：教训 + 受管理规则 ──
  // 台账数字在这里读，报表保持纯函数（与 `/crsi inventory` 同一纪律）。
  const retirement = readRetirementEvidence()
  const retirementRules = effs.map((r) => ({
    ruleId: r.ruleId,
    appliedCount: r.appliedCount,
    successAfterCount: r.successAfterCount,
    status: r.status,
    lastEvaluatedAt: r.lastEvaluatedAt,
  }))
  lines.push('', buildRetirementReport({ ...retirement, rules: retirementRules, records }))

  // ── 失败机制地图（EnvOpt TBM 类比，N1，只读 · 可追溯来源）：跨台账机制聚合 ──
  const failureMapInput = {
    signals: filterIgnoredSignals(readSignals(), ignoredSignalKeys),
    records,
    decisions,
    lessons: retirement.lessons,
  }
  const failureMap = buildFailureMap(failureMapInput)
  const failureMapFidelity = verifyFailureMap(failureMap, failureMapInput)
  lines.push('', renderFailureMapReport(failureMap, failureMapFidelity.warnings))

  // ── 领域 RSI 四判据 + 经验资产 KPI（只读）：复用率 / 失败案例复用 / 单位改进成本 ──
  lines.push(
    '',
    renderDomainRsiReport(
      computeDomainRsiReport({
        records,
        decisions,
        failureMap,
        handoffs: readHandoffs(),
        generalization: readGeneralization(),
      }),
    ),
  )

  // ── 目标台账（E5 / N4，只读）：planned → accepted → measured 的决策/测量/试用期/handoff join ──
  const targetLedger = buildTargetLedger({
    decisions,
    records,
    probations: readProbations(),
    handoffs: readHandoffs(),
  })
  lines.push('', renderTargetLedgerReport(targetLedger))

  // ── Archive（只读 · DGM/AIDE² 谱系）：接受/拒绝、探索目标、最佳分支、踏脚石、权重建议 ──
  lines.push(renderArchiveReport(records, decisions))

  // ── 安全锚审计（只读 · Misevolve 启发式）：写入面绕过安全控制的行 + 受管理行为锚 ──
  lines.push(renderSafetyAnchorReport(collectSafetyAnchorAudit()))

  // ── 提案多样性与饱和读数（只读 · Execution-Grounded / Agent0 启发式）──
  lines.push(renderProposalDiversityReport(computeProposalDiversity(decisions, records)))

  // ── 泛化落差台账（只读 · RSI-Exam）：gate vs sealed 增益差；selectionUse 来自改进台账 ──
  const selectionUseBySkill: Record<string, number> = {}
  for (const r of records) {
    if (!r.skillName) continue
    selectionUseBySkill[r.skillName] = (selectionUseBySkill[r.skillName] ?? 0) + 1
  }
  lines.push(renderGeneralizationReport(readGeneralization(), selectionUseBySkill))

  // ── Freehand 预设负担审计（只读 · 未判定）：祈使/禁止措辞、重复指令、按档位产出 ──
  lines.push(
    renderPrescriptiveLoadReport(
      readPrescriptiveLoadAudit(commandCwd(ctx)),
      summarizeTierOutcomes(records),
    ),
  )

  // ── producer 提示词离线评估（A6 / InBand 式，只读 · 冻结样本 · 确定性评分） ──
  const frozenPromptSamples = loadFrozenPromptSamples()
  lines.push(
    '',
    renderPromptEvalReport(frozenPromptSamples, {
      unfrozenCount: countUnfrozenPromptRecords(records, frozenPromptSamples),
    }),
  )

  // ── 建议性评审轮次（N5，advisory · 非闸门 · 只读） ──
  lines.push('', renderAdvisoryReport(loadAdvisoryReviews()))

  return { content: lines.join('\n') }
}

const crsiInventoryCmd: CommandHandler = async (ctx) => {
  // Ledger numbers are loaded here, not in the builder: the report stays pure,
  // and every ledger row can carry the timestamp of the record it came from.
  const ledgers: CapabilityLedgers = {}

  const evalEntry = getLastEvalEntry('mechanism-sentinel')
  if (evalEntry) ledgers.lastEval = evalEntry

  const improvements = readImprovements()
  if (improvements.length > 0) {
    const verdicts: Record<string, number> = {}
    for (const record of improvements) {
      verdicts[record.verdict] = (verdicts[record.verdict] ?? 0) + 1
    }
    const latest = improvements.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b))
    ledgers.improvements = {
      count: improvements.length,
      verdicts,
      latestTimestamp: latest.timestamp,
    }
  }

  const probations = readProbations()
  let probationLedger:
    { count: number; verdicts: Record<string, number>; latestTimestamp: string } | undefined
  if (probations.length > 0) {
    const verdicts: Record<string, number> = {}
    for (const record of probations) {
      const key =
        record.verdict ??
        (record.invalidated ? 'invalidated' : record.noInstrument ? 'noInstrument' : 'open')
      verdicts[key] = (verdicts[key] ?? 0) + 1
    }
    const latest = probations.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b))
    ledgers.probation = { count: probations.length, latestTimestamp: latest.timestamp }
    probationLedger = {
      count: probations.length,
      verdicts,
      latestTimestamp: latest.timestamp,
    }
  }

  // RSI 档位自评：结构档位由保护域机械判定，效果档位只读 handoff 台账。
  const handoffs = readHandoffs()
  let handoffLedger:
    { count: number; verdicts: Record<string, number>; latestTimestamp: string } | undefined
  if (handoffs.length > 0) {
    const verdicts: Record<string, number> = {}
    for (const record of handoffs) {
      const verdict = record.aggregate.verdict
      verdicts[verdict] = (verdicts[verdict] ?? 0) + 1
    }
    const latest = handoffs.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b))
    handoffLedger = {
      count: handoffs.length,
      verdicts,
      latestTimestamp: latest.timestamp,
    }
  }

  // 人类基线（Weco Level 1 对照）：人工直写修改（origin=manual）的实测记录。
  const manualById = new Map<string, (typeof improvements)[number]>()
  for (const r of improvements) if (r.origin === 'manual') manualById.set(r.id, r)
  const manualRows = [...manualById.values()]
  let humanBaselineLedger: RsiHumanBaselineSummary | undefined
  if (manualRows.length > 0) {
    const verdicts: Record<string, number> = {}
    for (const r of manualRows) verdicts[r.verdict] = (verdicts[r.verdict] ?? 0) + 1
    const latest = manualRows.reduce((a, b) => (a.timestamp >= b.timestamp ? a : b))
    humanBaselineLedger = {
      count: manualRows.length,
      verdicts,
      latestTimestamp: latest.timestamp,
      latestSkill: latest.skillName,
      latestVerdict: latest.verdict,
      latestDeltaMean: latest.deltaMean,
    }
  }

  // B0–L5 递归证据表（RSI-Exam S1-9）：结构列只按静态在位（保护域 / 模块在场），
  // 不传恒真的 `typeof import === 'function'` wiring（编译通过即真，无信息量）；
  // 激活读数单看 activation（inspectActivation）；有效列只读 handoff/试用期。
  const directions = readDirections()
  const directionsLedger =
    directions.length > 0
      ? {
          count: directions.length,
          latestTimestamp: directions.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b))
            .updatedAt,
        }
      : undefined
  const ignoredInboxKeys = loadIgnoredSignalKeys()
  const inboxSignals = filterIgnoredSignals(readSignals(), ignoredInboxKeys)
  const inboxReady = readySignals(inboxSignals)
  const originSet = new Set<string>()
  for (const r of improvements) if (r.origin) originSet.add(r.origin)
  for (const d of readDecisions()) if (d.origin) originSet.add(d.origin)
  const activationReport = inspectActivation()
  const activation = {
    firing: activationReport.firing.length,
    dormant: activationReport.dormant.length,
    missing: activationReport.missing.length,
    unknown: activationReport.unknown.length,
    total:
      activationReport.firing.length +
      activationReport.dormant.length +
      activationReport.missing.length,
  }
  ledgers.rsiPositioning = buildRsiPositioning({
    protectedPaths: PROTECTED_PATHS,
    improvements: ledgers.improvements,
    handoffs: handoffLedger,
    ...(humanBaselineLedger ? { humanBaseline: humanBaselineLedger } : {}),
    recursion: {
      ...(probationLedger ? { probation: probationLedger } : {}),
      ...(directionsLedger ? { directions: directionsLedger } : {}),
      inbox: {
        signals: inboxSignals.length,
        ready: inboxReady.length,
        belowThreshold: inboxSignals.length - inboxReady.length,
      },
      activation,
      originsSeen: [...originSet],
    },
  })

  return { content: buildCapabilityReport(ctx.engine, ledgers) }
}

/**
 * 奖励闸的可见附注，放在 ✅ 头行之后。
 *
 * 抽成一个渲染器是因为它有**四个读者**（`/crsi modify` + `/crsi propose` 的三条路径）；
 * 逐处手拼迟早漏一个，而漏掉的那个就是「公布了字段、没有落点」—— 闸自称施加了、
 * 实际没施加，从外面看不出区别，等于没说的话术。
 *
 * 无附注时返回空串，且**调用点保持逐字不变**（附注前不补空行，附注后自带一个）。
 */
function renderGateNote(result: { rewardNote?: string; regretNote?: string }): string {
  const lines: string[] = []
  if (result.rewardNote) lines.push(`⚠️ 奖励闸附注：${result.rewardNote}`)
  if (result.regretNote) lines.push(`🪞 方向性 regret：${result.regretNote}`)
  return lines.length > 0 ? lines.join('\n') + '\n' : ''
}

/**
 * P3 出处：实测用的**真实模型 id**（不是档位标签 —— 档位在部分配置里映射到同一模型）。
 *
 * 判据是「量的是不是注册表本身」：只有那时模型才已知。挂载的自定义 `ctx.llm`
 * 不暴露模型 ⇒ 返回 undefined，台账记成**缺席**。不许拿注册表当前模型冒充 ——
 * 记错比不记更坏，读侧会把「别的模型上的证据」当成同设置证据。
 *
 * 只记录、不进任何判定（与 RSI Tax / 耗时维同一条纪律）。
 */
function measurementModel(ctx: Parameters<CommandHandler>[0]): string | undefined {
  // 挂载的 llm 自己暴露模型（生产把注册表本身挂进缝）⇒ 用它的 getActiveModel；
  // 不暴露模型的自定义 llm ⇒ 未知（缺席，不拿注册表冒充）。
  const llm = ctx.engine.getLlm?.()
  if (llm) return resolveLlmModel(llm)
  // 单测里注册表可能是桩 ⇒ 按能力探测，不按类型假设。
  const registry = ctx.engine.getRegistry?.() as { getActiveModel?: () => string } | undefined
  return typeof registry?.getActiveModel === 'function' ? registry.getActiveModel() : undefined
}

/**
 * Freehand 档位出处：只有 provider 配置**显式声明**了 `tier` 才有值。
 * 未声明 ⇒ undefined（未知），不按模型 id 猜，也不冒充 `standard`。
 */
function measurementModelTier(
  ctx: Parameters<CommandHandler>[0],
  model = measurementModel(ctx),
): ModelTier | undefined {
  if (!model) return undefined
  const registry = ctx.engine.getRegistry?.() as
    { findModel?: (id: string) => { tier?: ModelTier } | undefined } | undefined
  if (typeof registry?.findModel !== 'function') return undefined
  return registry.findModel(model)?.tier
}

/** 只读预设负担审计素材：当前常驻教训文件 + 全部内置 skill 文本（找不到就空串）。 */
function readPrescriptiveLoadAudit(cwd: string = process.cwd()): PrescriptiveLoadAudit {
  const lessonsPath = findLessonsFile(cwd)
  let lessonsText = ''
  let skillText = ''
  let residentLessonsText: string | undefined
  if (lessonsPath) {
    try {
      lessonsText = readFileSync(lessonsPath, 'utf-8')
    } catch {
      lessonsText = ''
    }
    residentLessonsText = loadAlwaysOnLessonsBlock(lessonsPath)
    const root = dirname(dirname(dirname(lessonsPath)))
    if (join(root, LESSONS_FILE) === lessonsPath) {
      for (const rel of collectSkillFiles(root)) {
        try {
          skillText += (skillText ? '\n' : '') + readFileSync(join(root, rel), 'utf-8')
        } catch {
          // 单个 skill 读不到不影响其余统计
        }
      }
    }
  }
  return assessPrescriptiveLoad(skillText, lessonsText, residentLessonsText)
}

/**
 * 逐题区间读数 → pending manifest 的计数。
 * 缺席必须保持缺席（不是 0）：方向性闸读到 0 会把它当成「测过了、零题弄坏」。
 */
function pendingCounts(report: {
  skillName?: string
  baselineComposition?: FailureComposition
  postComposition?: FailureComposition
  fixedSeparated?: string[]
  brokenSeparated?: string[]
  deltaMean?: number
  noise?: number
  baselineTokens?: number[]
  postTokens?: number[]
  nullModelGate?: 'passed' | 'failed'
  proposalChecks?: ProposalCheckOutcome[]
  tokenEfficiency?: TokenEfficiency
  minEffect?: number
  baselineScores?: number[]
  postScores?: number[]
}): {
  skillName?: string
  baselineComposition?: FailureComposition
  postComposition?: FailureComposition
  fixedSeparated?: number
  brokenSeparated?: number
  deltaMean?: number
  noise?: number
  tokenBefore?: number
  tokenAfter?: number
  nullModelGate?: 'passed' | 'failed'
  proposalChecks?: ProposalCheckOutcome[]
  tokenEfficiency?: TokenEfficiency
  minEffect?: number
  initialScores?: { baselineScores: number[]; postScores: number[] }
} {
  const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
  return {
    ...(report.skillName !== undefined ? { skillName: report.skillName } : {}),
    ...(report.baselineComposition !== undefined
      ? { baselineComposition: report.baselineComposition }
      : {}),
    ...(report.postComposition !== undefined ? { postComposition: report.postComposition } : {}),
    ...(report.fixedSeparated !== undefined
      ? { fixedSeparated: report.fixedSeparated.length }
      : {}),
    ...(report.brokenSeparated !== undefined
      ? { brokenSeparated: report.brokenSeparated.length }
      : {}),
    // 成本-收益读数与两侧计数同路进 manifest：批准那一刻人类才看到代价。
    // 只展示、不进闸（`approvalBlockReason` 不读这些键）。
    ...(report.deltaMean !== undefined ? { deltaMean: report.deltaMean } : {}),
    ...(report.noise !== undefined ? { noise: report.noise } : {}),
    ...(report.baselineTokens !== undefined && report.postTokens !== undefined
      ? { tokenBefore: sum(report.baselineTokens), tokenAfter: sum(report.postTokens) }
      : {}),
    // 空模型闸失败 ⇒ 该测量不可归因；随 manifest 带到批准那一刻，路由才能让位。
    ...(report.nullModelGate !== undefined ? { nullModelGate: report.nullModelGate } : {}),
    // E4 提案声明检查（只读、不进闸）：带到批准那一刻呈现。
    ...(report.proposalChecks !== undefined ? { proposalChecks: report.proposalChecks } : {}),
    // K4 token 效率（只读、不进闸）：带到批准那一刻呈现。
    ...(report.tokenEfficiency !== undefined ? { tokenEfficiency: report.tokenEfficiency } : {}),
    // E4 新鲜确认：保存初始阈值与两臂分数，供一次性新采样对比并保留两批。
    ...(report.minEffect !== undefined ? { minEffect: report.minEffect } : {}),
    ...(report.baselineScores !== undefined && report.postScores !== undefined
      ? {
          initialScores: {
            baselineScores: report.baselineScores,
            postScores: report.postScores,
          },
        }
      : {}),
  }
}

/**
 * 单提案与整合提案共用的「过闸后测量」段。
 *
 * 抽出来**只**为了不复制这段（它与闸本身无关）：手工路径与 ELITE 整合路径
 * 对同一个 `filePath/newContent` 做完全相同的测量与渲染。prose 路径**不**并进来 ——
 * 它有 ε 预测与自己的渲染形状，合并只会让两条语义不同的路互相污染。
 */
async function measureModification(
  ctx: Parameters<CommandHandler>[0],
  params: {
    description: string
    filePath: string
    originalContent: string
    newContent: string
    /** 单文件 diff（来自沙箱 apply 时；调用方传入，测量侧只负责落账）。 */
    attemptDiff?: string
    /** 提案产出者；两段式 target 与测量记录都带它。 */
    origin: CrsiProposalOrigin
    /** 提案侧生成 token（S1-4）；模板/手工路径记 0，未报 usage 缺席。 */
    proposalTokens?: number
    /** 归档分支（DGM 非贪心）：显式父节点覆盖（--from 用）；缺席 = 按同文件上一条已合并决定。 */
    lineageParentId?: string | null
    /** RHE 实现族；缺席 = 按目标文件扩展名推断。只记录、不进判定。 */
    realizationKind?: RubricRealizationKind
    /** 关联 rubric id；缺席 = 未链接。只记录、不进判定。 */
    rubricIds?: string[]
  },
): Promise<string> {
  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
  const realizationKind = params.realizationKind ?? classifyRealizationKind(params.filePath)
  const rubricIds =
    params.rubricIds !== undefined && params.rubricIds.length > 0 ? params.rubricIds : undefined
  const rubricLink = {
    realizationKind,
    ...(rubricIds ? { rubricIds } : {}),
  }
  // DGM/AIDE² 谱系：父 = 同文件上一条已合并决定；无则显式根（null）。
  const lineage = {
    parentId:
      params.lineageParentId !== undefined
        ? params.lineageParentId
        : resolveParentDecisionId(readDecisions(), params.filePath),
    baseContentHash: contentHash(params.originalContent),
    candidateContentHash: contentHash(params.newContent),
  }
  // 先登记提议级 id：非 skill / 没量到的情况也有一条决定归属；测到后覆盖为记录 id。
  setPendingDecisionTarget({
    id: proposalDecisionId(params.filePath, params.newContent),
    filePath: params.filePath,
    description: params.description,
    problemKey: normalizeProblemKey(params.description),
    origin: params.origin,
    ...rubricLink,
    ...lineage,
    ...(params.proposalTokens !== undefined ? { proposalTokens: params.proposalTokens } : {}),
    target: { targetFailure: params.description },
  })
  let improvementLine = ''
  // 先清空：非 skill 文件 / 没量到样本 / 抛错，都不该留下上一轮的基线。
  setPendingProbation(null)
  try {
    const outcome = await measureSkillDeltaCascaded(llm, params)
    if (outcome.kind === 'screened') {
      // 预筛未通过：全量测量跳过，无 verdict（measure-only）—— 记跳过台账 + 回执明说。
      const skip = createCascadeSkipRecord({
        screen: outcome.screen,
        filePath: params.filePath,
        description: params.description,
        origin: params.origin,
      })
      if (skip) appendCascadeSkip(skip)
      improvementLine = `\n${formatCascadeSkipLine(outcome.screen) ?? ''}`
    }
    if (outcome.kind === 'measured') {
      const { sample, screen } = outcome
      // 试用期基线 = 合并后的那一臂（postScores）。窗口问的是「合并后会不会回落」，
      // 不是「这次改动涨了多少」。没有测量就不开窗（不让旧基线挂到新合并上）。
      // 优先用测量各臂观测到的模型（仪器身份），其次才回退注册表当前模型。
      const model = commonArmModel(sample.baselineModel, sample.postModel) ?? measurementModel(ctx)
      setPendingProbation({
        filePath: params.filePath,
        skillName: sample.skillName,
        baselineScores: sample.postScores,
        poolSize: loadPerformanceTasks().filter((t) => t.skill === sample.skillName).length,
        // 仪器钉住：观察窗只比较「同一模型 + 同一套题」的前后读数。
        ...(model ? { model } : {}),
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      })
      const clauseEffect = computeClauseEffect({
        originalContent: params.originalContent,
        newContent: params.newContent,
        ...(sample.baselineComposition ? { baselineComposition: sample.baselineComposition } : {}),
        ...(sample.postComposition ? { postComposition: sample.postComposition } : {}),
      })
      const report = buildImprovementReport(sample, [params.filePath], undefined, {
        // 手工路径没有失败信号，问题键就取「这次想修什么」的规范化描述：
        // 同一句话被反复修时，它们才聚得起来。
        problemKey: normalizeProblemKey(params.description),
        rationale: params.description,
        // 与试用期记录同一读数：一次测量只认一个模型 id。
        model,
        modelTier: measurementModelTier(ctx, model),
        // SIM 出处（arXiv 2611.18856 D.3 evaluation context）：记录这次测量的
        // 任务电池与判题器版本，供读侧区分「同设置」与「跨 benchmark」。
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
        origin: params.origin,
        ...rubricLink,
        ...lineage,
        ...(params.attemptDiff ? { attemptDiff: params.attemptDiff } : {}),
        // 评估级联出处：预筛已通过才跑到这里；预筛样本不复用，token 单独记。
        screenSeed: screen.seed,
        screenTaskIds: screen.taskIds,
        ...(screen.tokensUsed !== undefined ? { screenTokens: screen.tokensUsed } : {}),
        // 端到端成本（S1-4）：提案侧 + 判题侧（本地确定性测试 = 0 token）。
        ...(params.proposalTokens !== undefined ? { proposalTokens: params.proposalTokens } : {}),
        judgeTokens: 0,
        // 技能散文激活 / 如实用法读数（S3-3）：无新增条款时不写键。
        ...(clauseEffect ? { clauseEffect } : {}),
        // K3 简化读数：记录净变化，供批准回执 / 退休报表并列 verdict（只读）。
        ...computeNetChange(params.originalContent, params.newContent),
      })
      const record = { ...report, id: randomUUID(), timestamp: new Date().toISOString() }
      setPendingVerdict(report.verdict, pendingCounts(report))
      appendImprovement(record)
      // 测到了 ⇒ 决定挂到这条记录上（覆盖上面那条提议级 id）。
      setPendingDecisionTarget({
        id: record.id,
        filePath: params.filePath,
        description: params.description,
        problemKey: normalizeProblemKey(params.description),
        origin: params.origin,
        ...rubricLink,
        ...lineage,
        ...(params.proposalTokens !== undefined ? { proposalTokens: params.proposalTokens } : {}),
        target: { targetFailure: params.description },
      })
      const rate = improvementRate(readImprovements())
      const label =
        report.verdict === 'improved'
          ? 'improved ✅'
          : report.verdict === 'regressed'
            ? 'regressed ⚠️'
            : 'inconclusive'
      const sign = report.deltaMean >= 0 ? '+' : ''
      // B2 代价维：只展示、不进判定（`formatCostLine` 缺席时返回 null ⇒ 整行不打）。
      const costLine = formatCostLine(report)
      // 空模型闸：只在闸失败时出声；它解释了 verdict 为什么被降级。
      const nullLine = formatNullModelLine(report)
      const taxLine = formatRsiTaxLine(report)
      const tokenEffLine = report.tokenEfficiency
        ? formatTokenEfficiencyLine(report.tokenEfficiency)
        : null
      const compositionLine = formatCompositionLine(report)
      const compositionHint = formatCompositionHint(report)
      // RRSI P4：逐题证据按类别平均，回答「好处是不是只落在某一类题上」。只读、未判定。
      const transferLine = formatCategoryTransferLine(sample.taskEvidence, loadPerformanceTasks())
      const newlyWrongLine = formatNewlyWrongLine(sample.taskEvidence)
      const splitHalfLine = formatSplitHalfLine(sample.taskEvidence)
      const flipsLine = formatFlipsLine(sample.taskEvidence)
      const exactPairsLine = formatExactPairsLine(sample.taskEvidence)
      const priorAdvancement = latestPriorAttempt(readImprovements(), {
        id: record.id,
        skillName: report.skillName,
        timestamp: record.timestamp,
      })
      const advancementLine = formatAdvancementLine(priorAdvancement, report)
      // 与 --approve 同一判据：只接均值会漏掉「弄坏多于修好但均值为正」的合并。
      const blockReason = approvalBlockReason({ verdict: report.verdict, ...pendingCounts(report) })
      // P1-1：多维护栏只读警告（selection-guard / aux-checks / Onus）。硬拦仍看 blockReason；
      // 这些警告默认要求 --approve --force <理由>，在测量回执上先亮出来。
      const advisoryPreview = approvalAdvisoryWarnings(record)
      const advisoryPreviewLine =
        advisoryPreview.length > 0
          ? `\n   ⚠️ 批准前护栏警告（--approve 需 --force <理由>）:\n${formatApprovalWarnings(advisoryPreview)}`
          : ''
      // 饱和电池回退的出处：阈值在 headroom 不够时不可达，判定来自逐题区间分离 ——
      // 回执必须说清，否则「delta 1.8 / 阈值 20 / improved」读起来像自相矛盾。
      const basisNote =
        report.verdictBasis === 'paired-separation'
          ? '，判定依据: 逐题区间分离回退（headroom < 阈值）'
          : ''
      improvementLine =
        `\n📊 改进判定: ${label} (delta ${sign}${report.deltaMean.toFixed(1)}, 噪声 ${report.noise.toFixed(1)}, 阈值 ${report.minEffect.toFixed(1)}${basisNote})` +
        `\n   改进率: ${rate.improved}/${rate.total} (${(rate.rate * 100).toFixed(0)}%, Wilson 95% [${(rate.lo * 100).toFixed(0)}%, ${(rate.hi * 100).toFixed(0)}%])` +
        (costLine ? `\n${costLine}` : '') +
        (taxLine ? `\n${taxLine}` : '') +
        (tokenEffLine ? `\n${tokenEffLine}` : '') +
        (nullLine ? `\n${nullLine}` : '') +
        (compositionLine ? `\n${compositionLine}` : '') +
        (compositionHint ? `\n${compositionHint}` : '') +
        (transferLine ? `\n${transferLine}` : '') +
        (newlyWrongLine ? `\n${newlyWrongLine}` : '') +
        (splitHalfLine ? `\n${splitHalfLine}` : '') +
        (flipsLine ? `\n${flipsLine}` : '') +
        (exactPairsLine ? `\n${exactPairsLine}` : '') +
        (advancementLine ? `\n${advancementLine}` : '') +
        (blockReason ? `\n   ⚠️ ${blockReason}：--approve 将被拒绝。` : '') +
        advisoryPreviewLine
    }
  } catch {
    // 测量失败（LLM 不可用等）不阻断 modify 流程——改进信号是可选的。
    setPendingProbation(null)
  }
  return improvementLine
}

const crsiModifyCmd: CommandHandler = async (ctx, args) => {
  const parsedParent = extractParentFlag(args)
  if (parsedParent.error) return { content: `❌ ${parsedParent.error}` }
  args = parsedParent.args
  const parentSpec = parsedParent.spec
  if (parentSpec && args[0] === '--from') {
    return {
      content: '❌ `--from` 已显式指定分支基点，不能再与 `--parent` 同时使用。',
    }
  }
  if (args[0] === '--fresh') {
    const pendingMod = getPendingModification()
    if (!pendingMod) return { content: '⚠️ 没有待批准的修改，无法新鲜确认。' }
    const measurement = getPendingMeasurement()
    if (!measurement) {
      return {
        content: '⚠️ 没有待批准测量的读数，无法新鲜确认。请先运行 /crsi modify 完成初始测量。',
      }
    }
    if (measurement.freshConfirmation) {
      return { content: '⚠️ 已做过一次新鲜确认（一次性，不重复采样）。' }
    }
    if (
      measurement.verdict !== 'inconclusive' ||
      measurement.deltaMean === undefined ||
      measurement.deltaMean <= 0
    ) {
      return {
        content:
          `⚠️ 新鲜确认只用于「正向但落在噪声内」的 inconclusive 初始测量` +
          `（当前 verdict ${measurement.verdict}，delta ${measurement.deltaMean ?? '未测得'}）。`,
      }
    }
    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    try {
      const outcome = await measureSkillDeltaCascaded(llm, {
        filePath: pendingMod.filePath,
        originalContent: pendingMod.originalContent,
        newContent: pendingMod.newContent,
      })
      if (outcome.kind === 'screened') {
        const skip = createCascadeSkipRecord({
          screen: outcome.screen,
          filePath: pendingMod.filePath,
          description: pendingMod.description,
          origin: getPendingDecisionTarget()?.origin,
        })
        if (skip) appendCascadeSkip(skip)
        return {
          content: `⏭️ 新鲜确认未进行：预筛跳过（${formatCascadeSkipLine(outcome.screen) ?? ''}）；未消耗全量测量。`,
        }
      }
      if (outcome.kind !== 'measured') {
        return { content: '⚠️ 新鲜确认未测到（仪器/上游未产出有效读数）；不改动初始判定。' }
      }
      const freshReport = buildImprovementReport(outcome.sample, [pendingMod.filePath])
      const fc = {
        timestamp: new Date().toISOString(),
        initial: {
          verdict: measurement.verdict,
          ...(measurement.deltaMean !== undefined ? { deltaMean: measurement.deltaMean } : {}),
          ...(measurement.noise !== undefined ? { noise: measurement.noise } : {}),
          ...(measurement.minEffect !== undefined ? { minEffect: measurement.minEffect } : {}),
          ...(measurement.initialScores ? measurement.initialScores : {}),
        },
        fresh: {
          verdict: freshReport.verdict,
          deltaMean: freshReport.deltaMean,
          noise: freshReport.noise,
          minEffect: freshReport.minEffect,
          baselineScores: outcome.sample.baselineScores,
          postScores: outcome.sample.postScores,
        },
      }
      recordPendingFreshConfirmation(fc)
      try {
        appendFreshConfirmation({ filePath: pendingMod.filePath, ...fc })
      } catch {
        // 台账是旁证，写入失败不改变呈现
      }
      return {
        content:
          `${formatFreshConfirmationLine(fc)}\n` +
          '初始 verdict 仍为待批准闸门依据；新鲜批次只呈现、不改判定/闸门。',
      }
    } catch {
      return { content: '⚠️ 新鲜确认失败（测量不可用）；不改动初始判定。' }
    }
  }
  if (args[0] === '--approve') {
    const measurement = getPendingMeasurement()
    const reason = approvalBlockReason(measurement ?? 'inconclusive')
    if (reason) {
      return { content: `❌ ${reason}，禁止固化。请 /crsi modify --reject 丢弃，或改进后再试。` }
    }
    // P1-1：多维护栏警告存在时默认拦下，必须 `--force <理由>` 显式越权并记录理由。
    const forceFlag = args.slice(1).some((a) => a === '--force' || a.startsWith('--force='))
    let forceReason: string | undefined
    const forceEq = args.slice(1).find((a) => a.startsWith('--force='))
    if (forceEq) forceReason = forceEq.slice('--force='.length).trim()
    const forceIdx = args.indexOf('--force')
    if (forceIdx >= 0)
      forceReason = args
        .slice(forceIdx + 1)
        .join(' ')
        .trim()
    if (forceFlag && !forceReason) {
      return { content: '❌ `--force` 需要越权理由：`/crsi modify --approve --force <理由>`。' }
    }
    const pendingTargetId = getPendingDecisionTarget()?.id
    const advisoryWarnings = pendingTargetId
      ? approvalAdvisoryWarningsForId(readImprovements(), pendingTargetId)
      : []
    if (advisoryWarnings.length > 0 && !forceReason) {
      return {
        content:
          `⚠️ 批准前多维护栏警告：\n${formatApprovalWarnings(advisoryWarnings)}\n` +
          '若确认合并，请使用 `/crsi modify --approve --force <理由>` 越权（理由会写入决定台账）；或 `/crsi modify --reject` 丢弃。',
      }
    }
    // Freehand 启发式：待批准修改若急增祈使/禁止散文或加入 blanket 禁止，回执上只读提示。
    // 必须在 approvePending() 清空 pendingSandbox 之前取内容；不参与上面的放行判断。
    const pendingMod = getPendingModification()
    const prescriptionLine = pendingMod
      ? formatPrescriptionDeltaHeuristic(pendingMod.originalContent, pendingMod.newContent)
      : null
    // P0-1：lessons / 受管理规则的批准前读面（只读、不进放行判断）——
    // lessons 无任务电池逐条测量，块级证据看 handoff；受管理规则看历史会话离线回放。
    let approvalReadFace = ''
    const pendingFilePath = pendingMod?.filePath
    const isLessonsPending =
      typeof pendingFilePath === 'string' &&
      (pendingFilePath === LESSONS_FILE || pendingFilePath.endsWith('/crsi/lessons.md'))
    if (isLessonsPending) {
      const handoffs = readHandoffs()
      let latest = handoffs[0]
      for (const h of handoffs) {
        if (!latest || h.timestamp >= latest.timestamp) latest = h
      }
      approvalReadFace = latest
        ? `\n📏 批准前读数（handoff，块级只读）: 最近 ${latest.timestamp} · skill ${latest.skillName} · ${latest.aggregate.verdict}` +
          `${latest.aggregate.meanDiff !== null ? ` · meanDiff ${latest.aggregate.meanDiff.toFixed(1)}` : ''}` +
          `${latest.ablation ? ` · ablation ${latest.ablation}` : ''}` +
          `（共 ${handoffs.length} 条；只读、不拦合并）`
        : '\n📏 批准前读数（handoff，块级只读）: 尚无 handoff 记录 ⇒ 未测得（lessons 无逐条任务电池测量；不当作 0）'
    } else if (pendingMod?.filePath === MANAGED_RULES_FILE) {
      try {
        const replay = collectRuleReplay()
        approvalReadFace = replay.report.measured
          ? `\n📜 批准前读数（历史会话回放，只读）: ${replay.report.totalCalls} 次成对调用 · 现有启用规则 Reopen ${replay.report.failedMatchedByAnyRule} · 仍漏检 ${replay.report.failedMissedByRules} · Protect 面 ${replay.report.protectUnaffected}（新规则合并后回放计入；只读、不进闸门）`
          : `\n📜 批准前读数（历史会话回放，只读）: 未测得（${replay.report.reason ?? '无成对调用'}）`
      } catch {
        approvalReadFace = '\n📜 批准前读数（历史会话回放，只读）: 回放不可用（未测得）'
      }
    }
    // K3 simplicity readout：净变化 + 测量 verdict 并列（只读，不改放行判断）。
    // 与 formatNetChange 同源纯算术；缺席（无待批准修改 / 无测量 verdict）⇒ 整行不打。
    const simplicityLine =
      pendingMod && measurement
        ? formatSimplicityReadout({
            ...computeNetChange(pendingMod.originalContent, pendingMod.newContent),
            verdict: measurement.verdict,
          })
        : null
    // S1-7 泛化声明：prose 产出时要求写下的留出/拒绝计划，在人类真正做决定时呈现。
    // 只展示、不进闸门；必须在 approvePending() 清空 pending target 之前读取。
    const generalizationPlan = getPendingDecisionTarget()?.generalizationPlan
    const generalizationLine = generalizationPlan
      ? `\n📋 泛化声明（未验证，只记录）: ${generalizationPlan}`
      : ''
    const proposalChecksLine = formatProposalChecksBlock(measurement?.proposalChecks)
    const tokenEffLine =
      measurement?.tokenEfficiency !== undefined
        ? formatTokenEfficiencyLine(measurement.tokenEfficiency)
        : null
    const freshLine =
      measurement?.freshConfirmation !== undefined
        ? formatFreshConfirmationLine(measurement.freshConfirmation)
        : null
    // N5 建议性评审：advisory 只展示、绝不进放行判断；目标 id 与决定目标一致。
    let advisoryLine: string | null = null
    const advisoryTarget = getPendingDecisionTarget()
    if (advisoryTarget) {
      try {
        advisoryLine = formatAdvisorySummaryLine(loadAdvisoryReviews(), advisoryTarget.id)
      } catch {
        advisoryLine = null
      }
    }
    const r = approvePending(forceReason ? { forceReason } : undefined)
    setPendingVerdict(null)
    if (!r.success) return { content: `⚠️ ${r.message}` }
    const effectLine = formatApprovalEffectLine(ctx, pendingMod?.filePath)
    const probationNote = r.probationOpened
      ? `\n🧪 已开启试用期：后续 ${PROBATION_WINDOW} 次同口径重测（同 skill、gate 池、k≥3）后出裁定；退化只提示回退，不自动执行。`
      : ''
    // RRSI P2：成本-收益读面放在人类真正做决定的那一刻。warn 级 —— 不参与上面的放行判断。
    const costBenefit = formatPendingCostBenefit(measurement)
    // HDA-lite：两臂生成 token 的差额 = 算力混杂读数。同样只展示、不进闸。
    const computeAttribution = formatPendingComputeAttribution(measurement)
    // Winner's Curse：gate 池复用次数与 sealed 规模，只披露、不做校正。
    const skillName = measurement?.skillName
    const selectionReuse = skillName
      ? formatPendingSelectionReuse(measurement, {
          measurements: readImprovements().filter((r) => r.skillName === skillName).length,
          poolSize: loadPerformanceTasks().filter((t) => t.skill === skillName).length,
          sealedCount: loadPerformanceTasks({ pool: 'sealed' }).filter((t) => t.skill === skillName)
            .length,
        })
      : null
    // Ceiling：批准可能晚于测量，失败构成要跟着进决定现场。
    const composition = formatPendingComposition(measurement)
    // P1-1：越权/警告现场落在批准回执上（决定台账另记 forced/forceReason）。
    const forceLine = forceReason ? `\n⚠️ --force 越权批准（理由: ${forceReason}）` : ''
    const gateWarningLine =
      advisoryWarnings.length > 0 ? `\n${formatApprovalWarnings(advisoryWarnings)}` : ''
    syncRubricMemoryBestEffort()
    return {
      content:
        `✅ ${r.message}${probationNote}${costBenefit ? `\n${costBenefit}` : ''}\n${computeAttribution}` +
        (selectionReuse ? `\n${selectionReuse}` : '') +
        (composition ? `\n${composition}` : '') +
        (simplicityLine ? `\n${simplicityLine}` : '') +
        (tokenEffLine ? `\n${tokenEffLine}` : '') +
        (freshLine ? `\n${freshLine}` : '') +
        (proposalChecksLine ? `\n${proposalChecksLine}` : '') +
        (prescriptionLine ? `\n${prescriptionLine}` : '') +
        (generalizationLine ?? '') +
        (advisoryLine ? `\n${advisoryLine}` : '') +
        forceLine +
        gateWarningLine +
        approvalReadFace +
        (r.direction ? `\n${formatDirectionLine(r.direction)}` : '') +
        effectLine,
    }
  }
  if (args[0] === '--reject') {
    const reason = args.slice(1).join(' ').trim()
    const r = rejectPending(reason || undefined)
    setPendingVerdict(null)
    syncRubricMemoryBestEffort()
    return {
      content: r.success
        ? `✅ ${r.message}${r.direction ? `\n${formatDirectionLine(r.direction)}` : ''}`
        : `⚠️ ${r.message}`,
    }
  }
  if (args[0] === '--integrate') {
    // ELITE（2611.21056）：多提案 → 兼容子集 → 一个后代。
    // 每个提案是一个文件，内容是该提案下的**完整目标文件**；以当前目标为共同父本做 3-way merge。
    const dropConflicts = args[1] === '--drop-conflicts'
    const rest = args.slice(dropConflicts ? 2 : 1)
    if (rest.length < 4) {
      return {
        content:
          'Usage: /crsi modify --integrate [--drop-conflicts] <description> <filePath> <proposal1> <proposal2> [...]\n' +
          '- 每个 proposalN 是一个文件，内容为该提案下的完整目标文件\n' +
          '- 冲突默认拒绝；--drop-conflicts 只整合兼容子集（不静默丢弃机制）',
      }
    }
    if (hasPending()) {
      return { content: '⚠️ 已有待批准的修改。先 /crsi modify --approve 或 --reject。' }
    }

    const description = rest[0]!
    const filePath = rest[1]!
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const resolvePath = (p: string) => (p.startsWith('/') ? p : join(commandCwd(ctx), p))

    let originalContent: string
    try {
      originalContent = readFileSync(resolvePath(filePath), 'utf-8')
    } catch {
      return { content: `❌ 整合需要可读的父本：${filePath}` }
    }
    type ProposalTrack = 'guidance' | 'structural'
    const defaultKind: ProposalTrack =
      classifyRealizationKind(filePath) === 'structural' ? 'structural' : 'guidance'
    const proposals: Array<{
      name: string
      content: string
      kind: ProposalTrack
    }> = []
    for (const p of rest.slice(2)) {
      // 可选双轨标签：`guidance:<file>` / `structural:<file>`；未标时按目标文件扩展名推断。
      const prefixed = /^(guidance|structural):(.+)$/.exec(p)
      const kind: ProposalTrack = prefixed ? (prefixed[1] as ProposalTrack) : defaultKind
      const actualPath = prefixed ? prefixed[2]! : p
      try {
        proposals.push({ name: p, content: readFileSync(resolvePath(actualPath), 'utf-8'), kind })
      } catch {
        return { content: `❌ 读不到提案文件：${p}` }
      }
    }

    const hasGuidance = proposals.some((p) => p.kind === 'guidance')
    const hasStructural = proposals.some((p) => p.kind === 'structural')
    const dualPlan = planDualCandidates({
      ...(hasGuidance ? { skillFilePath: filePath } : {}),
      ...(hasStructural ? { structuralFilePath: filePath } : {}),
    })
    let realizationKind: RubricRealizationKind = defaultKind
    let combinedReason: string | null = null
    let integration: ReturnType<typeof integrateProposals>
    if (dualPlan.combinedAvailable && proposals.length === 2) {
      const guidance = proposals.find((p) => p.kind === 'guidance')!
      const structural = proposals.find((p) => p.kind === 'structural')!
      const dual = integrateDualCandidates({
        originalContent,
        guidance: {
          id: guidance.name,
          kind: 'guidance',
          targetFile: filePath,
          content: guidance.content,
          rubricIds: [],
        },
        structural: {
          id: structural.name,
          kind: 'structural',
          targetFile: filePath,
          content: structural.content,
          rubricIds: [],
        },
      })
      if (dual.ok && dual.content !== null) {
        integration = {
          ok: true,
          content: dual.content,
          merged: ['guidance', 'structural'],
          redundant: [],
          conflicts: [],
        }
        realizationKind = 'combined'
        combinedReason = dual.reason
      } else {
        integration = integrateProposals(originalContent, proposals)
      }
    } else {
      integration = integrateProposals(originalContent, proposals)
    }
    if (integration.error) {
      return { content: `❌ 整合失败：${integration.error}` }
    }
    const summary = formatIntegrationSummary(integration)
    const conflictList = integration.conflicts.map((c) => c.name).join(', ')
    if (integration.conflicts.length > 0 && !dropConflicts) {
      return {
        content:
          `⚠️ 整合冲突：${conflictList}\n${summary}\n` +
          '冲突意味着两个提案改了同一段。默认不丢弃任何机制——\n' +
          '用 --drop-conflicts 只整合兼容子集，或先把提案收敛成一个。',
      }
    }
    if (!integration.content || integration.content === originalContent) {
      return { content: `⚠️ 没有可整合的改动。\n${summary}` }
    }
    const integrateRubricIds = selectRubricsForProposal({
      directions: readDirections(),
      records: readImprovements(),
      decisions: readDecisions(),
      probations: readProbations(),
      handoffs: readHandoffs(),
      stored: readRubrics(),
      filePath,
      signalTitle: description,
    }).map((r) => r.id)
    const rubricLink = {
      realizationKind,
      ...(integrateRubricIds.length > 0 ? { rubricIds: integrateRubricIds } : {}),
    }

    const integrateParentRes = resolveParentIfRequested(parentSpec, filePath)
    if (!integrateParentRes.ok) return { content: integrateParentRes.content }
    const integrateParentSel = integrateParentRes.selection
    const integrateParentLine = integrateParentSel
      ? `\n${formatParentSelection(integrateParentSel)}`
      : ''
    const result = await runCrsiModification(
      {
        description,
        filePath,
        originalContent,
        newContent: integration.content,
        blastRadius: [filePath],
        ...rubricLink,
        ...(integrateParentSel ? { branchParentId: integrateParentSel.parentId } : {}),
      },
      undefined,
      { origin: 'integrate', proposalTokens: 0 },
    )
    if (!result.applied || result.phase === 'failed') {
      return {
        content: `❌ 整合未通过（phase: ${result.phase}）。\n${result.error ?? ''}`,
      }
    }

    const improvementLine = await measureModification(ctx, {
      description,
      filePath,
      originalContent,
      newContent: integration.content,
      origin: 'integrate',
      proposalTokens: 0,
      ...rubricLink,
      ...(integrateParentSel ? { lineageParentId: integrateParentSel.parentId } : {}),
      ...(result.fileDiff ? { attemptDiff: result.fileDiff } : {}),
    })
    const conflictNote = integration.conflicts.length > 0 ? ` · 丢弃冲突 ${conflictList}` : ''
    const dualLine = combinedReason
      ? `\n🧬 组合候选（RHE·combined）: ${combinedReason}`
      : `\n🧬 实现类型（RHE）: ${realizationKind}`
    return {
      content:
        `✅ 测试通过。🧩 整合：${summary}${conflictNote}${dualLine}` +
        integrateParentLine +
        `\n` +
        renderGateNote(result) +
        `\n${result.diff}\n` +
        improvementLine +
        '\n/crsi modify --approve  合并\n/crsi modify --reject   丢弃',
    }
  }

  if (args[0] === '--from') {
    if (hasPending()) {
      return { content: '⚠️ 已有待批准的修改。先 /crsi modify --approve 或 --reject。' }
    }
    const ref = (args[1] ?? '').trim()
    const rest = args.slice(2)
    if (!ref || rest.length < 3) {
      return {
        content:
          'Usage: /crsi modify --from <decisionId|commit> <description> <filePath> <newContent>\n' +
          '- 从归档版本（已合并决定或 commit）分叉：测量基线=归档内容，lineage.parentId=该分支基点\n' +
          '- newContent 用 \\n 表示换行（按归档版本改好后的完整文件内容）',
      }
    }
    const description = rest[0]!
    const filePath = rest[1]!
    const newContent = rest.slice(2).join(' ').replace(/\\n/g, '\n')
    let root = commandCwd(ctx)
    try {
      root = execSync('git rev-parse --show-toplevel', {
        cwd: root,
        timeout: 5000,
        encoding: 'utf-8',
      }).trim()
    } catch {
      // 非 git 目录 → 回退 cwd
    }
    const { execFileSync } = await import('node:child_process')
    const showFile = (commit: string, p: string): string | null => {
      try {
        return execFileSync('git', ['-C', root, 'show', `${commit}:${p}`], {
          encoding: 'utf-8',
          timeout: 5000,
        })
      } catch {
        return null
      }
    }
    const base = resolveBranchBase(ref, filePath, readDecisions(), showFile)
    if (!base.ok) {
      return { content: `❌ 无法从归档分支：${base.error}` }
    }
    // 沙箱在 HEAD 的 worktree 上应用：originalContent 必须对应当前 HEAD 的文件（若存在）。
    let headContent = ''
    try {
      const { readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      headContent = readFileSync(join(commandCwd(ctx), filePath), 'utf-8')
    } catch {
      headContent = ''
    }
    const result = await runCrsiModification(
      {
        description,
        filePath,
        newContent,
        originalContent: headContent,
        blastRadius: [filePath],
        branchParentId: base.parentId,
        realizationKind: classifyRealizationKind(filePath),
      },
      undefined,
      { origin: 'manual', proposalTokens: 0 },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 修改未通过（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    // 测量与谱系基线都取归档版本内容（而不是当前 HEAD）——这才是「从该版本分支」。
    const improvementLine = await measureModification(ctx, {
      description,
      filePath,
      originalContent: base.content,
      newContent,
      origin: 'manual',
      proposalTokens: 0,
      lineageParentId: base.parentId,
      ...(result.fileDiff ? { attemptDiff: result.fileDiff } : {}),
    })
    const branchNote =
      `🌿 分支基点: ${ref} → commit ${base.commit}（parentId ${base.parentId}）；` +
      '测量基线=归档版本内容，diff 相对当前 HEAD。'
    const prescriptionLine = formatPrescriptionDeltaHeuristic(base.content, newContent)
    return {
      content:
        `✅ 测试通过。审阅下方 diff：\n` +
        `${branchNote}\n` +
        renderGateNote(result) +
        `\n${result.diff}\n` +
        improvementLine +
        (prescriptionLine ? `\n${prescriptionLine}` : '') +
        '\n/crsi modify --approve  合并\n/crsi modify --reject   丢弃',
    }
  }

  if (args.length < 3) {
    return {
      content:
        'Usage: /crsi modify <description> <filePath> <newContent>\n' +
        '       /crsi modify --integrate [--drop-conflicts] <description> <filePath> <proposal1> <proposal2> [...]\n' +
        '       /crsi modify --from <decisionId|commit> <description> <filePath> <newContent>\n' +
        '       /crsi modify --fresh  对正向 inconclusive 初始测量做一次性新鲜确认（只读）\n' +
        '- description 单 token（不含空格）\n' +
        '- newContent 用 \\n 表示换行\n' +
        '测试通过后：/crsi modify --approve 合并，/crsi modify --reject 丢弃',
    }
  }
  if (hasPending()) {
    return { content: '⚠️ 已有待批准的修改。先 /crsi modify --approve 或 --reject。' }
  }

  const description = args[0]!
  const filePath = args[1]!
  const newContent = args.slice(2).join(' ').replace(/\\n/g, '\n')

  let originalContent = ''
  try {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    originalContent = readFileSync(join(commandCwd(ctx), filePath), 'utf-8')
  } catch {
    // 文件不存在 → 宽松模式（originalContent 为空）
  }

  // SIM 选择者侧：这个问题上此前试过什么、结果如何。必须在测量**之前**算 ——
  // 测量会把本次尝试追进台账，之后再算就把「刚做的这一次」当成了历史（自我包含）。
  // 纯算术，无 LLM 参与；无匹配记录时为空串 ⇒ 回执逐字不变。
  // 规则 8：这里两个轴都已知（skill 由 filePath 解出、model 由注册表给出），
  // 所以同设置的证据会被排在前面，被降权的那些自报「异设置」原因。
  const simNote = renderProblemHistory(
    readImprovements(),
    normalizeProblemKey(description),
    SIM_MAX_ATTEMPTS,
    {
      skill: resolveSkillName(filePath, newContent),
      model: measurementModel(ctx),
      modelTier: measurementModelTier(ctx),
      batteryDigest: performanceBatteryDigest(),
      judge: JUDGE_VERSION,
    },
  )

  const manualParentRes = resolveParentIfRequested(parentSpec, filePath)
  if (!manualParentRes.ok) return { content: manualParentRes.content }
  const manualParentSel = manualParentRes.selection
  const manualParentLine = manualParentSel ? `\n${formatParentSelection(manualParentSel)}` : ''
  const result = await runCrsiModification(
    {
      description,
      filePath,
      newContent,
      originalContent,
      blastRadius: [filePath],
      realizationKind: classifyRealizationKind(filePath),
      ...(manualParentSel ? { branchParentId: manualParentSel.parentId } : {}),
    },
    undefined,
    { origin: 'manual', proposalTokens: 0 },
  )
  if (!result.applied || result.phase === 'failed') {
    return {
      content: `❌ 修改未通过（phase: ${result.phase}）。\n${result.error ?? ''}`,
    }
  }

  // 测量在 runCrsiModification 成功后进行（避免 failed proposal 白跑 10 次 LLM 调用（k=5 × 前/后两臂））。
  const improvementLine = await measureModification(ctx, {
    description,
    filePath,
    originalContent,
    newContent,
    origin: 'manual',
    proposalTokens: 0,
    ...(manualParentSel ? { lineageParentId: manualParentSel.parentId } : {}),
    ...(result.fileDiff ? { attemptDiff: result.fileDiff } : {}),
  })

  const prescriptionLine = formatPrescriptionDeltaHeuristic(originalContent, newContent)
  return {
    content:
      `✅ 测试通过。审阅下方 diff：\n` +
      (simNote ? `${simNote}\n` : '') +
      renderGateNote(result) +
      manualParentLine +
      `\n${result.diff}\n` +
      improvementLine +
      (prescriptionLine ? `\n${prescriptionLine}` : '') +
      '\n/crsi modify --approve  合并\n/crsi modify --reject   丢弃',
  }
}

const crsiDirectionCmd: CommandHandler = async (_ctx, args) => {
  if (args[0] === '--end') {
    const id = args[1] ?? ''
    if (!id) {
      return { content: 'Usage: /crsi direction --end <id> [reason...]' }
    }
    const note = args.slice(2).join(' ').trim()
    const updated = endDirection(id, {
      reason: 'explicit',
      ...(note ? { note } : {}),
    })
    if (!updated) {
      return { content: `❌ 找不到方向 ${id}。用 /crsi direction 查看。` }
    }
    return {
      content: `✅ 已结束方向 ${updated.id}${note ? `（${note}）` : ''}
${formatDirectionLine(updated)}`,
    }
  }
  if (args.length > 0 && args[0] !== 'list') {
    return {
      content: 'Usage: /crsi direction [list]\n' + '       /crsi direction --end <id> [reason...]',
    }
  }
  const directions = [...readDirections()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  if (directions.length === 0) {
    return { content: '没有方向台账记录（~/.mipham/crsi/directions.jsonl）。' }
  }
  const lines = ['## 🧭 Direction 台账（EvalOpt: 方向延续 + 诊断保留；只读）', '']
  for (const d of directions) {
    lines.push(formatDirectionLine(d))
    lines.push(`  目标: ${d.target}`)
    lines.push(`  修正: ${d.correction}`)
    if (d.filePath) lines.push(`  文件: ${d.filePath}`)
    const last = d.attempts[d.attempts.length - 1]
    if (last) {
      const diag = last.diagnosis ? `诊断=${last.diagnosis}` : '诊断=未测'
      lines.push(
        `  最近尝试: #${d.attempts.length} ${last.verdict ?? '未测'} ${diag} 决定=${last.decision ?? '待定'}${
          last.decisionReason ? `（${last.decisionReason.slice(0, 80)}）` : ''
        }`,
      )
    }
    lines.push('')
  }
  return { content: lines.join('\n').trimEnd() }
}

const crsiBriefingCmd: CommandHandler = async (ctx, args) => {
  const skillName = args[0] && !args[0].startsWith('--') ? args[0] : undefined
  const current = {
    ...(measurementModel(ctx) ? { model: measurementModel(ctx)! } : {}),
    batteryDigest: performanceBatteryDigest(),
    judge: JUDGE_VERSION,
  }
  const briefing = collectCrsiStateBriefing({
    current,
    ...(skillName ? { skillName } : {}),
  })
  return { content: briefing.text }
}

function resolveParentIfRequested(
  spec: string | undefined,
  filePath: string,
): { ok: true; selection: ParentSelection | null } | { ok: false; content: string } {
  if (!spec) return { ok: true, selection: null }
  const resolved = resolveParentChoice(spec, readDecisions(), readImprovements(), filePath)
  if (!resolved.ok) return { ok: false, content: `❌ 父本选择失败：${resolved.error}` }
  return { ok: true, selection: resolved }
}

const crsiProposeCmd: CommandHandler = async (ctx, args) => {
  if (hasPending()) {
    return { content: '⚠️ 已有待批准的修改。先 /crsi modify --approve 或 --reject。' }
  }
  const parsedParent = extractParentFlag(args)
  if (parsedParent.error) return { content: `❌ ${parsedParent.error}` }
  args = parsedParent.args
  const parentSpec = parsedParent.spec

  // Mode flags are order-independent: `/crsi propose --session-failures --prose`
  // must reach the prose branch instead of silently falling through to the
  // default lessons path because the mode flag was not args[0].
  const modeFlags = new Set([
    '--rule',
    '--pending',
    '--prose',
    '--structural',
    '--crossover',
    '--explore',
    '--meta',
  ])
  const modeIndex = args.findIndex((arg) => modeFlags.has(arg))
  if (modeIndex > 0) {
    args = [args[modeIndex]!, ...args.slice(0, modeIndex), ...args.slice(modeIndex + 1)]
  }

  // 本次会话的洞察 + 收件箱里的历史信号：重启后 `accumulatedInsights` 为空，
  // 但收件箱不会 —— 否则「学习」仍然要求失败与 propose 发生在同一个进程里。
  // P2：收件箱这一路只吃**达到门槛**的信号；单次观测留在收件箱等下次复现。
  // 本次会话的洞察不走门槛 —— 那是用户显式执行 propose 时手上的现场证据。
  // E7 优先级排序同样适用于这里：多个 ready 信号时 `selectCrsiSignal` 取第一个，
  // 若沿用收件箱文件顺序，低优先级/已被合并的信号会占住选择位，挡住仍有 open
  // 方向的高优先级信号继续修订（实测：tdd 信号挡住 safe-coding 的 open 方向）。
  const ignoredForPropose = loadIgnoredSignalKeys()
  const rankedReadySignals = rankPendingSignals(
    readySignals(filterIgnoredSignals(readSignals(), ignoredForPropose)),
    Number.MAX_SAFE_INTEGER,
  ).map((r) => r.signal)
  let insights = [
    ...(ctx.engine.getAutoMemory?.()?.accumulatedInsights ?? []),
    ...pendingToInsights(rankedReadySignals),
  ]
  let metaRules: Parameters<typeof produceCrsiProposal>[1] = []
  try {
    metaRules = ctx.engine.getMetaRuleEngine?.()?.analyze().metaRules ?? []
  } catch {
    metaRules = []
  }
  // P1-3：/crsi meta --apply 的入口 —— 只取 autoApplicable 高置信元规则作为信号源，
  // 走与普通 propose 相同的 producer → 沙箱 → 人类批准闸，不自动落盘。
  if (args[0] === '--meta') {
    metaRules = metaRules.filter((m) => m.autoApplicable && m.confidence === 'high')
    insights = []
    if (metaRules.length === 0) {
      return { content: '没有可自动应用的高置信元规则（autoApplicable && confidence=high）。' }
    }
  }

  // 显式 opt-in：用真实会话失败信号（只读日志聚合）替代默认的会话洞察/收件箱来源。
  // 不写收件箱、不自动执行；仍走同一道 producer → 沙箱 → 人类批准闸门。
  if (args.includes('--session-failures')) {
    const classIdx = args.indexOf('--class')
    const classFilter = classIdx >= 0 ? (args[classIdx + 1] ?? '').trim() : ''
    if (classIdx >= 0 && !classFilter) {
      return { content: '❌ `--class` 需要类别名，例如 `--class tool-error`。' }
    }
    const toolIdx = args.indexOf('--tool')
    const toolFilter = toolIdx >= 0 ? (args[toolIdx + 1] ?? '').trim() : ''
    if (toolIdx >= 0 && !toolFilter) {
      return { content: '❌ `--tool` 需要工具名，例如 `--tool Bash`。' }
    }
    const { report } = collectSessionFailureSignals()
    const toolMatched = report.signals.filter((s) => !toolFilter || s.toolName === toolFilter)
    const matched = classFilter
      ? toolMatched.filter((s) => s.failureClass === classFilter)
      : toolMatched.filter((s) => !isNonActionableSessionFailureClass(s.failureClass))
    const skippedNonActionable = classFilter
      ? []
      : toolMatched.filter((s) => isNonActionableSessionFailureClass(s.failureClass))
    const skippedClasses = [...new Set(skippedNonActionable.map((s) => s.failureClass))].sort()
    const skippedDetail =
      skippedNonActionable.length > 0
        ? `${skippedNonActionable.length} 条策略/预期类信号（${skippedClasses.join(', ')}；显式 --class 可包含）`
        : ''
    if (args.includes('--list')) {
      const lines = [
        `会话失败信号候选（类别 ${classFilter || '任意（默认跳过策略/预期类）'} · 工具 ${toolFilter || '任意'}）：${matched.length} 条`,
      ]
      if (matched.length === 0) lines.push('（无匹配信号）')
      for (const s of matched) {
        lines.push(
          `- [${s.failureClass}] ${s.toolName}: ${s.count} 次 / ${s.sessionCount} 会话 · ${s.problemKey} — ${s.suggestion}`,
        )
      }
      if (skippedNonActionable.length > 0) {
        lines.push(`已跳过 ${skippedDetail}`)
      }
      lines.push('仅列出候选，未生成任何修改（去掉 --list 才会进入 producer → 沙箱 → 人类批准）。')
      return { content: lines.join('\n') }
    }
    if (matched.length === 0) {
      const classes = [...new Set(report.signals.map((s) => s.failureClass))].sort()
      return {
        content:
          `没有匹配的会话失败信号（类别 ${classFilter || '任意'} · 工具 ${toolFilter || '任意'}；` +
          `可用类别: ${classes.length > 0 ? classes.join(', ') : '无'}）` +
          (skippedDetail ? `；已跳过 ${skippedDetail}` : '') +
          '。',
      }
    }
    insights = sessionFailureSignalsToInsights(matched)
  }

  // 目标文件按仓库根解析（沙箱的 filePath 是仓库根相对）。
  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }

  // ── 探索路径：/crsi propose --explore ──
  // RRSI 提案侧：停滞时不只提示换族，而是**显式**改走第一个可行的未试机制族。
  // 复用既有分支：把 args 换成对应旗标递归一次，再在回执首行说明路由原因。
  if (args[0] === '--explore') {
    const decisionsNow = readDecisions()
    const recordsNow = readImprovements()
    // Carry the explicit session-failure filter into the recursive proposal so
    // the emitted candidate comes from the same signals the route was chosen for.
    const forwardedSessionFailure: string[] = []
    if (args.includes('--session-failures')) {
      forwardedSessionFailure.push('--session-failures')
      for (const name of ['--class', '--tool']) {
        const idx = args.indexOf(name)
        if (idx >= 0 && args[idx + 1] !== undefined) {
          forwardedSessionFailure.push(name, args[idx + 1]!)
        }
      }
    }
    if (parentSpec) forwardedSessionFailure.push('--parent', parentSpec)
    const signal = selectCrsiSignal(insights, metaRules)
    const llm = ctx.engine.getLlm?.() ?? ctx.engine.getRegistry?.()
    const structuralFiles = collectStructuralTargets(root)
    const evolution = computeEvolutionSpace(recordsNow, decisionsNow)
    const structuralSignal = selectCrsiSignal(insights, metaRules, (candidate) =>
      hasProposedStructural(structuralProposalId(candidate)),
    )
    const structuralId = structuralSignal ? structuralProposalId(structuralSignal) : null
    const structuralFeasible =
      evolution.instructionOnly &&
      structuralFiles.length > 0 &&
      !!llm &&
      structuralSignal !== null &&
      structuralId !== null
    if (structuralFeasible) {
      const inner = await crsiProposeCmd(ctx, ['--structural', ...forwardedSessionFailure])
      return {
        content:
          '🧭 探索路由：层级演化空间只覆盖 instruction 层（tool 0 · workflow 0），' +
          `优先改走结构层 structural（${structuralFiles.length} 个非保护域 workflow/tool 目标）。` +
          `\n\n${inner.content}`,
      }
    }
    const stall = detectOriginStall(decisionsNow, recordsNow)
    const negativeBlock = renderNegativeResultsBlock(
      buildNegativeRegistry(recordsNow, decisionsNow),
    )
    if (!stall) {
      return {
        content:
          '没有停滞信号（最近 5 次测量不是「同源且零改进」）—— --explore 不改路由。' +
          '\n要强制换族请显式用 --rule / --prose / --structural / --crossover。',
      }
    }

    const skillFiles = collectSkillFiles(root)
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const read = (rel: string): string => {
      try {
        return readFileSync(join(root, rel), 'utf-8')
      } catch {
        return ''
      }
    }

    const reasons: string[] = []
    const feasible: Record<string, boolean> = {
      lessons: true,
      rule: false,
      prose: false,
      crossover: false,
    }
    if (!signal) {
      reasons.push('rule：没有可用的失败信号', 'prose：没有可用的失败信号')
    } else {
      feasible.rule = produceRuleProposal(signal, read(MANAGED_RULES_FILE)) !== null
      if (!feasible.rule) {
        reasons.push('rule：信号 category 不是 timeout/tool-params，或同名规则已存在')
      }
      feasible.prose = skillFiles.length > 0 && !!llm && !hasProposedProse(proseProposalId(signal))
      if (!feasible.prose) {
        reasons.push('prose：无 LLM / 无 skill 文件 / 该信号已生成过散文提议')
      }
    }
    const lessons = read(LESSONS_FILE)
    feasible.crossover =
      lessons.trim().length > 0 && splitLessonBlocks(lessons).length >= 2 && !!llm
    if (!feasible.crossover) reasons.push('crossover：教训不足两块或无 LLM')

    const armDiag = computeArmDiagnostics(decisionsNow, recordsNow)
    const feasibleCandidates = STRATEGY_ORIGINS.filter(
      (o) => o !== stall.origin && feasible[o] === true,
    )
    const rankedArms = rankExploreArms(feasibleCandidates, armDiag)
    const pick = rankedArms[0]?.origin
    const regret = computeSchedulerRegret(recordsNow)
    const fmtPct = (x: number | null): string => (x === null ? '未测得' : `${x.toFixed(1)}%`)
    const regretLine = regret.measured
      ? `📉 调度悔值（只读）: 加权 regret ${fmtPct(regret.overall.weightedRegretPct)} · 均值 regret ${fmtPct(regret.overall.meanRegretPct)} · skill ${regret.overall.skills} 个（可归一化 ${regret.overall.measurableSkills}）`
      : `📉 调度悔值（只读）: 未测得（${regret.reason ?? '无记录'}）`
    const armRankText =
      rankedArms.length > 0
        ? rankedArms
            .map(
              (a) =>
                `${a.origin}（Wilson ${a.wilsonLo === null ? '未试' : a.wilsonLo.toFixed(3)} · 探索份额 ${a.explorationShare === null ? '未试' : a.explorationShare.toFixed(3)}）`,
            )
            .join(' → ')
        : '无'
    if (!pick) {
      return {
        content:
          `🔁 停滞：最近 ${stall.measured} 次测量都来自 ${stall.origin} 且 0 improved。\n` +
          `没有可行的未试机制族（${stall.untried.join('、')}）：\n- ${reasons.join('\n- ')}\n` +
          '补齐前置条件后重试，或显式用 --rule / --prose / --crossover。' +
          `\n${regretLine}` +
          (negativeBlock ? `\n\n${negativeBlock}` : ''),
      }
    }

    const flag =
      pick === 'lessons'
        ? []
        : pick === 'rule'
          ? ['--rule']
          : pick === 'prose'
            ? ['--prose']
            : ['--crossover']
    const inner = await crsiProposeCmd(ctx, [...flag, ...forwardedSessionFailure])
    return {
      content:
        `🧭 探索路由：最近 ${stall.measured} 次测量都来自 ${stall.origin} 且 0 improved；` +
        `改走可路由族 ${pick}（排除停滞中的 ${stall.origin}，其余可行臂按 Wilson 下界 + 探索份额排序：${armRankText}）。` +
        `\n${regretLine}` +
        (negativeBlock ? `\n\n${negativeBlock}` : '') +
        `\n\n${inner.content}`,
    }
  }

  // ── 收件箱路径：/crsi propose --pending ──
  // 启动时 `refreshPendingLessons` 已把收件箱里尚未并入的信号渲染成 pending 文件
  // （不需要人在场）。这里只负责把它送进沙箱 gate 与人类审阅 —— 合并仍要批准。
  if (args[0] === '--pending') {
    const includeSingle = args.includes('--include-single')
    const { existsSync, readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    // `root` 来自 `git rev-parse`；那条命令在测试里被 mock、也可能在非 git 目录失败。
    // 读侧允许从 cwd 向上找仓库内教训文件；都没有时回退到用户级文件（安装版用户）。
    const fromRoot = join(root, LESSONS_FILE)
    const repoLessons = existsSync(fromRoot) ? fromRoot : findRepoLessonsFile(commandCwd(ctx))
    const userScope = repoLessons === null
    const lessonsPath = repoLessons ?? userLessonsPath()
    const current = existsSync(lessonsPath) ? readFileSync(lessonsPath, 'utf-8') : ''
    // 人可能在会话中删掉了某条教训；先同步撤回，再过滤 pending —— 否则这一轮会把
    // 他刚删掉的内容重新提议出来。
    let revoked = new Set<string>()
    try {
      syncRevocations(current)
      revoked = loadRevoked()
    } catch {
      // 台账不可用不阻断提议；只是撤回过滤这一轮不生效。
    }

    // 默认读启动时渲染好的派生文件；`--include-single` 是**显式逃生口**：当场从收件箱
    // 以门槛 1 重算 —— 否则旗标只作用于「启动时的渲染」，对已存在的 pending 文件毫无影响。
    let pendingContent = readPendingLessons()
    if (includeSingle) {
      pendingContent = pendingLessonsMarkdown(readSignals(), current, new Date().toISOString(), {
        minOccurrences: 1,
        revoked,
        ignored: loadIgnoredSignalKeys(),
      })
    }
    if (!pendingContent.trim()) {
      return {
        content: includeSingle
          ? '收件箱里没有可并入的教训（含单次观测）。'
          : '没有待并入的教训 —— 收件箱为空、它们都已并入 crsi-lessons.md，' +
            '或只有单次观测未达门槛（同一信号再次出现后才会提议；确有紧急信号可用 --include-single 显式并入）。',
      }
    }

    // 按标题逐块去重：pending 是派生视图，可能比 lessons 慢一拍（刚合并完还没重新渲染）。
    // 同一次过滤也丢掉用户撤回过的内容（键 = 标题 + 建议，见 crsi-lesson-key）。
    const fresh = splitLessonBlocks(pendingContent).filter((block) => {
      if (current.includes(block.split('\n', 1)[0]!)) return false
      const [summary] = extractCrsiLessonSummaries(block)
      return !summary || !revoked.has(revocationKey(summary.title, summary.suggestion))
    })
    if (fresh.length === 0) {
      return { content: 'pending 里的教训都已并入 crsi-lessons.md。' }
    }

    const inboxDescription = `CRSI inbox: ${fresh.length} 条收件箱教训`
    const inboxContent = userScope
      ? `${current.trim() ? `${current.trimEnd()}\n\n` : USER_LESSONS_HEADER}${fresh.join('\n')}\n`
      : `${current.trimEnd()}\n\n${fresh.join('\n')}\n`
    const pendingParentRes = resolveParentIfRequested(parentSpec, LESSONS_FILE)
    if (!pendingParentRes.ok) return { content: pendingParentRes.content }
    const pendingParentSel = pendingParentRes.selection
    const pendingParentLine = pendingParentSel ? `\n${formatParentSelection(pendingParentSel)}` : ''
    if (userScope) {
      const staged = stagePendingUserLessons({
        description: inboxDescription,
        filePath: lessonsPath,
        originalContent: current,
        newContent: inboxContent,
        origin: 'pending',
        proposalTokens: 0,
        decisionTarget: {
          id: proposalDecisionId(lessonsPath, inboxContent),
          filePath: lessonsPath,
          description: inboxDescription,
          problemKey: normalizeProblemKey(inboxDescription),
          origin: 'pending',
          proposalTokens: 0,
          realizationKind: classifyRealizationKind(LESSONS_FILE),
          ...(pendingParentSel ? { parentId: pendingParentSel.parentId } : {}),
          target: { targetFailure: inboxDescription },
        },
      })
      if (!staged.ok) {
        return { content: `❌ 生成失败（用户级教训内容闸拒绝）。\n${staged.error}` }
      }
      return {
        content:
          `✅ 已把 ${fresh.length} 条收件箱教训生成用户级待批准提案（${lessonsPath}）。` +
          pendingParentLine +
          `\n审阅新增内容：\n${fresh.join('\n')}\n\n` +
          '/crsi modify --approve 写入 | /crsi modify --reject 丢弃',
      }
    }
    const result = await runCrsiModification(
      {
        description: inboxDescription,
        filePath: LESSONS_FILE,
        originalContent: current,
        newContent: inboxContent,
        blastRadius: [LESSONS_FILE],
        realizationKind: classifyRealizationKind(LESSONS_FILE),
        ...(pendingParentSel ? { branchParentId: pendingParentSel.parentId } : {}),
      },
      undefined,
      { origin: 'pending', proposalTokens: 0 },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 生成失败（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    setPendingDecisionTarget({
      id: proposalDecisionId(LESSONS_FILE, inboxContent),
      filePath: LESSONS_FILE,
      description: inboxDescription,
      problemKey: normalizeProblemKey(inboxDescription),
      origin: 'pending',
      proposalTokens: 0,
      realizationKind: classifyRealizationKind(LESSONS_FILE),
      ...(pendingParentSel ? { parentId: pendingParentSel.parentId } : {}),
      target: { targetFailure: inboxDescription },
    })
    return {
      content:
        `✅ 已把 ${fresh.length} 条收件箱教训送进沙箱并跑过测试。审阅 diff：\n` +
        renderGateNote(result) +
        pendingParentLine +
        `\n${result.diff}\n\n` +
        '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
    }
  }

  // ── 结构层提议路径：/crsi propose --structural（P0-3）──
  // 非保护域 workflow / tool 目标：LLM 生成候选，仍走 prefilter → 内容闸 → 沙箱测试 →
  // reward 闸 → 人类批准；非 skill 目标无任务电池测量，明确标注不适用（不伪造 verdict）。
  if (args[0] === '--structural') {
    const targets = collectStructuralTargets(root)
    if (targets.length === 0) {
      return {
        content:
          '没有可改的结构层目标（apps/cli/skills/workflows/*.js / 非保护域 apps/cli/src/tools/**/*.ts）。',
      }
    }
    const signal = selectCrsiSignal(insights, metaRules, (candidate) =>
      hasProposedStructural(structuralProposalId(candidate)),
    )
    if (!signal) {
      return {
        content: insights.some((i) => i.autoApplicable)
          ? '该失败信号已生成过结构层提议（幂等去重，跳过）。'
          : '没有足够的失败信号来生成结构层提议。',
      }
    }
    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    if (!llm) return { content: '没有可用 LLM，无法生成结构层提议。' }
    const id = structuralProposalId(signal)
    if (hasProposedStructural(id)) {
      return { content: '该失败信号已生成过结构层提议（幂等去重，跳过）。' }
    }
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const proposal = await produceStructuralProposal({
      signal,
      llm,
      targets,
      readFile: (p) => readFileSync(join(root, p), 'utf-8'),
      lessonsBlock: loadAlwaysOnLessonsBlock(join(root, LESSONS_FILE)),
    })
    if (!proposal) {
      return {
        content: '结构层提议生成失败（LLM 未返回有效结果、未改文件或未通过内容筛查）。',
      }
    }
    const verdict = prefilterProposal({
      id,
      filePath: proposal.filePath,
      kind: 'structural',
      newContent: proposal.newContent,
      originalContent: proposal.originalContent,
    })
    if (!verdict.pass) {
      return { content: `❌ 提议未通过预筛：${verdict.reasons.join('; ')}` }
    }
    const parentRes = resolveParentIfRequested(parentSpec, proposal.filePath)
    if (!parentRes.ok) return { content: parentRes.content }
    const parentSel = parentRes.selection
    const result = await runCrsiModification(
      {
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent,
        blastRadius: proposal.blastRadius,
        realizationKind: classifyRealizationKind(proposal.filePath),
        ...(parentSel ? { branchParentId: parentSel.parentId } : {}),
      },
      undefined,
      {
        origin: 'structural',
        ...(proposal.proposalTokens !== undefined
          ? { proposalTokens: proposal.proposalTokens }
          : {}),
      },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 结构层提议未通过（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    const measureLine = await measureModification(ctx, {
      description: proposal.description,
      filePath: proposal.filePath,
      originalContent: proposal.originalContent,
      newContent: proposal.newContent,
      origin: 'structural',
      proposalTokens: proposal.proposalTokens ?? 0,
      realizationKind: classifyRealizationKind(proposal.filePath),
      ...(parentSel ? { lineageParentId: parentSel.parentId } : {}),
      ...(result.fileDiff ? { attemptDiff: result.fileDiff } : {}),
    })
    appendStructuralProposal({
      id,
      filePath: proposal.filePath,
      timestamp: new Date().toISOString(),
    })
    const level = structuralTargetLevel(proposal.filePath)
    return {
      content:
        `✅ 已生成结构层（${level}）提议并跑过测试（${proposal.filePath}）。审阅 diff：\n` +
        renderGateNote(result) +
        `\n${result.diff}\n` +
        (measureLine ||
          '\n📊 测量：非 skill 目标，任务电池测量不适用（由沙箱测试 + 人类批准验证；未伪造 verdict）。') +
        (parentSel ? `\n${formatParentSelection(parentSel)}` : '') +
        '\n/crsi modify --approve  合并\n/crsi modify --reject   丢弃',
    }
  }

  // ── 散文提议路径：/crsi propose --prose 用 LLM 生成改 skill 散文提议 ──
  if (args[0] === '--prose') {
    const skillFiles = collectSkillFiles(root)
    if (skillFiles.length === 0) {
      return { content: '没有可改的 skill 文件。' }
    }

    const continueIdx = args.indexOf('--continue')
    const continueId = continueIdx >= 0 ? (args[continueIdx + 1] ?? '').trim() : ''
    const directionsForProse = readDirections()
    // 幂等去重只在「同一信号 + 没有可延续的 open 方向」时生效 —— 否则 EvalOpt 的
    // 方向延续（同一信号上的多次修订）会被去重 ledger 直接挡死。
    // 同时在选择器内逐条跳过被挡的信号：若只在选中后再判幂等，已提议的高优先级信号
    // 会永远占住选择位，挡住后面的 ready 信号。`--continue` 显式续接时不启用过滤。
    const signal = selectCrsiSignal(
      insights,
      metaRules,
      continueIdx >= 0
        ? undefined
        : (candidate) => {
            const candidateKey = normalizeProblemKey(`${candidate.category}: ${candidate.title}`)
            return (
              hasProposedProse(proseProposalId(candidate)) &&
              !findOpenDirection(directionsForProse, candidateKey)
            )
          },
    )
    if (!signal) {
      return {
        content: insights.some((i) => i.autoApplicable)
          ? '该失败信号已生成过散文提议（幂等去重，跳过）。'
          : '没有足够的失败信号来生成散文提议。',
      }
    }

    const targetKey = normalizeProblemKey(`${signal.category}: ${signal.title}`)
    if (continueIdx >= 0 && !continueId) {
      return { content: '❌ `--continue` 需要方向 id：`/crsi propose --prose --continue <id>`。' }
    }
    let continuedDirection: CrsiDirection | undefined
    if (continueId) {
      continuedDirection = directionsForProse.find((d) => d.id === continueId)
      if (!continuedDirection) {
        return { content: `❌ 找不到方向 ${continueId}。用 /crsi direction 查看。` }
      }
      if (continuedDirection.status === 'ended') {
        return {
          content: `❌ 方向 ${continueId} 已结束（${continuedDirection.endReason ?? 'explicit'}）。新方向请直接执行 /crsi propose --prose。`,
        }
      }
    }

    const id = proseProposalId(signal)
    if (hasProposedProse(id) && !continueId && !findOpenDirection(directionsForProse, targetKey)) {
      return { content: '该失败信号已生成过散文提议（幂等去重，跳过）。' }
    }

    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const proposal = await produceProseProposal(
      signal,
      llm,
      skillFiles,
      (p) => readFileSync(join(root, p), 'utf-8'),
      // 常驻教训块**内联**（不带指针）：生成算子是无工具的 `llm.chat` 单条消息 ——
      // 在此之前它拿到零条教训，而它写出的散文随后就是主代理要遵守的规则。
      loadAlwaysOnLessonsBlock(join(root, LESSONS_FILE)),
      // SIM 读侧：把台账里的实测结果与预测命中一并交给生成算子。此前它只拿到教训散文
      // （= 只有根因的弱条件）。空台账渲染成空串 ⇒ 提示词逐字不变。
      // 规则 8：块**延迟到选完目标之后**才渲染 —— 那时才拿得到目标 skill，两个轴
      // （skill + model）都齐；提前渲染就只能比模型一个轴。
      // 先验块组装收在 `crsi-proposer-priors.ts` 的共享实现里（与
      // `/crsi prior-ablation` 的「有先验」臂同一份逻辑，避免实验与生产漂移）。
      (filePath, originalContent) =>
        buildProposerPriors({
          root,
          filePath,
          originalContent,
          signal,
          targetKey,
          ...(continuedDirection ? { continuedDirection } : {}),
          model: measurementModel(ctx),
          modelTier: measurementModelTier(ctx),
        }),
    )
    if (!proposal) {
      return { content: '散文提议生成失败（LLM 未返回有效结果）。' }
    }

    const verdict = prefilterProposal({
      id,
      filePath: proposal.filePath,
      kind: 'skill',
      newContent: proposal.newContent,
      originalContent: proposal.originalContent,
      ...(proposal.scaffoldChange ? { scaffoldDeclaration: proposal.scaffoldChange } : {}),
    })
    if (!verdict.pass) {
      return { content: `❌ 提议未通过预筛：${verdict.reasons.join('; ')}` }
    }

    // EvalOpt Direction：找到/延续同一 target+filePath 的 open 方向，否则新建。
    let currentDirection: CrsiDirection =
      continuedDirection ??
      ensureOpenDirection({
        target: targetKey,
        correction: proposal.description,
        filePath: proposal.filePath,
      })

    // 目标台账（E5 / N4）：在提案时固化目标块，闸门拒绝 / 批准 / 拒绝都带走它。
    const targetSkill = resolveSkillName(proposal.filePath, proposal.originalContent)
    const boundTaskIds = targetSkill
      ? loadPerformanceTasks()
          .filter((t) => t.skill === targetSkill)
          .map((t) => t.id)
      : []
    const proposalRealizationKind = classifyRealizationKind(proposal.filePath)
    const proposalRubricIds = selectRubricsForProposal({
      directions: readDirections(),
      records: readImprovements(),
      decisions: readDecisions(),
      probations: readProbations(),
      handoffs: readHandoffs(),
      stored: readRubrics(),
      ...(targetSkill ? { skillName: targetSkill } : {}),
      filePath: proposal.filePath,
      signalTitle: signal.title,
      signalSuggestion: signal.suggestion,
    }).map((r) => r.id)
    const rubricLink = {
      realizationKind: proposalRealizationKind,
      ...(proposalRubricIds.length > 0 ? { rubricIds: proposalRubricIds } : {}),
    }
    const proseTarget = {
      targetFailure: proposal.description,
      ...(proposal.expectedEffect !== undefined ? { expectedEffect: proposal.expectedEffect } : {}),
      ...(proposal.expectedFixes !== undefined ? { expectedFixes: proposal.expectedFixes } : {}),
      ...(boundTaskIds.length > 0 ? { relevantTaskIds: boundTaskIds } : {}),
    }
    // E4 提案声明（对比题 / 机制预期）：事前落账、执行后按逐题读数确定性评估（只读）。
    const proposalDeclarations = {
      ...(proposal.contrastTaskIds !== undefined && proposal.contrastTaskIds.length > 0
        ? { contrastTaskIds: proposal.contrastTaskIds }
        : {}),
      ...(proposal.mechanismChecks !== undefined && proposal.mechanismChecks.length > 0
        ? { mechanismChecks: proposal.mechanismChecks }
        : {}),
    }
    const parentRes = resolveParentIfRequested(parentSpec, proposal.filePath)
    if (!parentRes.ok) return { content: parentRes.content }
    const parentSel = parentRes.selection
    const parentLine = parentSel ? `\n${formatParentSelection(parentSel)}` : ''
    const result = await runCrsiModification(
      {
        description: proposal.description,
        filePath: proposal.filePath,
        newContent: proposal.newContent,
        originalContent: proposal.originalContent,
        blastRadius: [proposal.filePath],
        ...(proposal.expectedEffect !== undefined
          ? { expectedEffect: proposal.expectedEffect }
          : {}),
        ...(proposal.expectedFixes !== undefined ? { expectedFixes: proposal.expectedFixes } : {}),
        ...(boundTaskIds.length > 0 ? { relevantTaskIds: boundTaskIds } : {}),
        ...(proposal.generalizationPlan ? { generalizationPlan: proposal.generalizationPlan } : {}),
        ...proposalDeclarations,
        ...rubricLink,
        ...(parentSel ? { branchParentId: parentSel.parentId } : {}),
      },
      undefined,
      {
        origin: 'prose',
        ...(proposal.proposalTokens !== undefined
          ? { proposalTokens: proposal.proposalTokens }
          : {}),
      },
    )
    if (!result.applied || result.phase === 'failed') {
      // 闸门拒绝也算一次尝试：诊断保留，下一次提议看得到「上次卡在哪」。
      try {
        const gateDiagnosis = diagnoseGateRejection(result.error ?? '')
        const updated = recordDirectionAttempt(currentDirection.id, {
          proposalId: proposalDecisionId(proposal.filePath, proposal.newContent),
          ...(gateDiagnosis ? { diagnosis: gateDiagnosis } : {}),
        })
        if (updated) currentDirection = updated
      } catch {
        // 方向台账是旁证，写入失败不改变失败回执
      }
      syncRubricMemoryBestEffort()
      return {
        content:
          `❌ 生成失败（phase: ${result.phase}）。\n${result.error ?? ''}\n` +
          formatDirectionLine(currentDirection),
      }
    }

    // DGM/AIDE² 谱系：父 = 同文件上一条已合并决定；无则显式根（null）；--parent 覆盖。
    const proseLineage = {
      parentId: parentSel
        ? parentSel.parentId
        : resolveParentDecisionId(readDecisions(), proposal.filePath),
      baseContentHash: contentHash(proposal.originalContent),
      candidateContentHash: contentHash(proposal.newContent),
    }
    // 提议级 id 先登记：测量为 null / 抛错时，人类决定仍有归属。
    setPendingDecisionTarget({
      id: proposalDecisionId(proposal.filePath, proposal.newContent),
      filePath: proposal.filePath,
      description: proposal.description,
      problemKey: targetKey,
      origin: 'prose',
      directionId: currentDirection.id,
      ...rubricLink,
      ...proseLineage,
      ...(proposal.proposalTokens !== undefined ? { proposalTokens: proposal.proposalTokens } : {}),
      ...(proposal.generalizationPlan ? { generalizationPlan: proposal.generalizationPlan } : {}),
      ...proposalDeclarations,
      target: proseTarget,
    })

    // ε 预登记落地：prose 路径此前**不测量**（measureSkillDeltaRepeated 全仓库只有手工路径一个
    // 调用点）⇒ ε 曾在 A 流程登记、判定侧在 B 流程，两端永不相遇。这里补上测量。
    // 成本：每次提案多 10 次 LLM 调用（k=5 × 前/后两臂，同手工路径 :867 的注释）。
    let predictionLine = ''
    let attemptRecorded = false
    let screenSkipped = false
    try {
      const outcome = await measureSkillDeltaCascaded(llm, {
        filePath: proposal.filePath,
        originalContent: proposal.originalContent,
        newContent: proposal.newContent,
      })
      if (outcome.kind === 'screened') {
        // 预筛未通过：全量测量跳过，无 verdict；落跳过台账（skipped=true），方向诊断记 screened。
        const skip = createCascadeSkipRecord({
          screen: outcome.screen,
          filePath: proposal.filePath,
          description: proposal.description,
          origin: 'prose',
        })
        if (skip) appendCascadeSkip(skip)
        predictionLine = `\n${formatCascadeSkipLine(outcome.screen) ?? ''}`
        screenSkipped = true
      }
      if (outcome.kind === 'measured') {
        const { sample, screen } = outcome
        const model =
          commonArmModel(sample.baselineModel, sample.postModel) ?? measurementModel(ctx)
        // 试用期基线 = 合并后的那一臂（postScores）—— 与手工路径同一口径。
        // prose 是唯一另一条会产出 measured skill 改动的路径；漏接会让批准合并只落
        // `noInstrument`，Weco Level 1 的观察窗永远开不出来。
        setPendingProbation({
          filePath: proposal.filePath,
          skillName: sample.skillName,
          baselineScores: sample.postScores,
          poolSize: loadPerformanceTasks().filter((t) => t.skill === sample.skillName).length,
          ...(model ? { model } : {}),
          batteryDigest: performanceBatteryDigest(),
          judge: JUDGE_VERSION,
        })
        const clauseEffect = computeClauseEffect({
          originalContent: proposal.originalContent,
          newContent: proposal.newContent,
          ...(sample.baselineComposition
            ? { baselineComposition: sample.baselineComposition }
            : {}),
          ...(sample.postComposition ? { postComposition: sample.postComposition } : {}),
        })
        const report = buildImprovementReport(
          sample,
          [proposal.filePath],
          proposal.expectedEffect,
          {
            // prose 路径有失败信号：分组键取「类别 + 标题」，同一类失败
            // 反复出现时才能看出这个环到底在修同一件事还是到处救火。
            problemKey: normalizeProblemKey(`${signal.category}: ${signal.title}`),
            rationale: proposal.description,
            model,
            modelTier: measurementModelTier(ctx, model),
            batteryDigest: performanceBatteryDigest(),
            judge: JUDGE_VERSION,
            origin: 'prose',
            ...rubricLink,
            ...proseLineage,
            promptVersion: PROSE_GENERATE_PROMPT_VERSION,
            // P4：缺席（没预测）与空数组（预测「一题都不修好」）是两种读数，原样传。
            expectedFixes: proposal.expectedFixes,
            ...(result.fileDiff ? { attemptDiff: result.fileDiff } : {}),
            // 评估级联出处：预筛已通过才跑到这里；预筛样本不复用，token 单独记。
            screenSeed: screen.seed,
            screenTaskIds: screen.taskIds,
            ...(screen.tokensUsed !== undefined ? { screenTokens: screen.tokensUsed } : {}),
            // 端到端成本（S1-4）：提案侧 + 判题侧（本地确定性测试 = 0 token）。
            ...(proposal.proposalTokens !== undefined
              ? { proposalTokens: proposal.proposalTokens }
              : {}),
            judgeTokens: 0,
            ...(clauseEffect ? { clauseEffect } : {}),
            // K3 简化读数：记录净变化，供批准回执 / 退休报表并列 verdict（只读）。
            ...computeNetChange(proposal.originalContent, proposal.newContent),
            // E4：事前声明随记录落账，并按逐题读数确定性评估（只读）。
            ...proposalDeclarations,
          },
        )
        const record = { ...report, id: randomUUID(), timestamp: new Date().toISOString() }
        setPendingVerdict(report.verdict, pendingCounts(report))
        appendImprovement(record)
        const diagnosis = diagnoseAttempt(record)
        const updatedDirection = recordDirectionAttempt(currentDirection.id, {
          proposalId: record.id,
          verdict: report.verdict,
          deltaMean: report.deltaMean,
          ...(diagnosis ? { diagnosis } : {}),
        })
        if (updatedDirection) currentDirection = updatedDirection
        attemptRecorded = true
        setPendingDecisionTarget({
          id: record.id,
          filePath: proposal.filePath,
          description: proposal.description,
          problemKey: targetKey,
          origin: 'prose',
          directionId: currentDirection.id,
          ...rubricLink,
          ...proseLineage,
          ...(proposal.proposalTokens !== undefined
            ? { proposalTokens: proposal.proposalTokens }
            : {}),
          ...(proposal.generalizationPlan
            ? { generalizationPlan: proposal.generalizationPlan }
            : {}),
          ...proposalDeclarations,
          target: proseTarget,
        })
        if (report.predictionHit !== undefined) {
          predictionLine =
            `\n🎯 ε 预测命中: ${report.predictionHit ? '命中 ✅' : '未命中 ⚠️'}` +
            `（预测 ${report.predictedDelta}，实际 delta ${report.deltaMean.toFixed(1)}）`
        }
        // B2 代价维：**与手工路径同一行读数**，两条渲染路径都接（只接一条即本仓库记过的
        // 「局部正确全局遗漏」）。ε 行可以有、代价行可以没有，故各自独立追加。
        const costLine = formatCostLine(report)
        if (costLine) predictionLine += `\n${costLine}`
        // RSI Tax 同理：两条渲染路径都接（只接一条 = 局部正确全局遗漏）。
        const taxLine = formatRsiTaxLine(report)
        if (taxLine) predictionLine += `\n${taxLine}`
        const tokenEffLine = report.tokenEfficiency
          ? formatTokenEfficiencyLine(report.tokenEfficiency)
          : null
        if (tokenEffLine) predictionLine += `\n${tokenEffLine}`
        // 空模型闸同理：两条渲染路径都接。
        const nullLine = formatNullModelLine(report)
        if (nullLine) predictionLine += `\n${nullLine}`
        // 失败构成同理：两条渲染路径都接；提醒只陈述事实，不改 verdict。
        const compositionLine = formatCompositionLine(report)
        if (compositionLine) predictionLine += `\n${compositionLine}`
        const compositionHint = formatCompositionHint(report)
        if (compositionHint) predictionLine += `\n${compositionHint}`
        // 失败路由（阶段二）：model-bound 时给行动建议；report-only，不改 verdict。
        const routing = routeFailure(report.baselineComposition, report.postComposition, {
          fixedSeparated: report.fixedSeparated?.length,
          brokenSeparated: report.brokenSeparated?.length,
          nullModelGateFailed: report.nullModelGate === 'failed',
        })
        if (routing) predictionLine += `\n${formatFailureRouting(routing)}`
        const routingAdvice = formatRoutingAdvice(routing)
        if (routingAdvice) predictionLine += `\n${routingAdvice}`
        // RRSI P4 同理：两条渲染路径都接（只接一条 = 局部正确全局遗漏）。
        const transferLine = formatCategoryTransferLine(sample.taskEvidence, loadPerformanceTasks())
        if (transferLine) predictionLine += `\n${transferLine}`
        const newlyWrongLine = formatNewlyWrongLine(sample.taskEvidence)
        if (newlyWrongLine) predictionLine += `\n${newlyWrongLine}`
        const splitHalfLine = formatSplitHalfLine(sample.taskEvidence)
        if (splitHalfLine) predictionLine += `\n${splitHalfLine}`
        const flipsLine = formatFlipsLine(sample.taskEvidence)
        if (flipsLine) predictionLine += `\n${flipsLine}`
        const exactPairsLine = formatExactPairsLine(sample.taskEvidence)
        if (exactPairsLine) predictionLine += `\n${exactPairsLine}`
        const priorAdvancement = latestPriorAttempt(readImprovements(), {
          id: record.id,
          skillName: report.skillName,
          timestamp: record.timestamp,
        })
        const advancementLine = formatAdvancementLine(priorAdvancement, report)
        if (advancementLine) predictionLine += `\n${advancementLine}`
        // E4 提案声明检查（只读，不进闸门）：对比题 / 机制预期按逐题读数评估。
        const checksBlock = formatProposalChecksBlock(report.proposalChecks)
        if (checksBlock) predictionLine += `\n${checksBlock}`
      }
    } catch {
      // 测量失败（LLM 不可用等）不阻断提案流程 —— 与手工路径 :889 的处置一致。
      setPendingProbation(null)
    }
    if (!attemptRecorded) {
      try {
        const updated = recordDirectionAttempt(currentDirection.id, {
          proposalId: proposalDecisionId(proposal.filePath, proposal.newContent),
          diagnosis: screenSkipped ? 'screened' : 'instrument',
        })
        if (updated) currentDirection = updated
      } catch {
        // 方向台账是旁证
      }
    }

    appendProseProposal({ id, filePath: proposal.filePath, timestamp: new Date().toISOString() })
    syncRubricMemoryBestEffort()

    // 事前声明风险（R）：与 ε 同一段提示词产出（PROSE_GENERATE_PROMPT 第 365 行要求「这次改动
    // 可能在哪方面变差」），但 ε 进账本并被 predictionHitRate 读回，R 此前**零落点** —— 它在
    // commands.ts:1025 那个调用里与 expectedEffect 同一作用域、被丢掉，连沙箱都到不了
    //（CrsiModification 无 risk 字段）。这里给它在**人类真正做决定的那一刻**一个落点：
    // 回执上打印，紧挨着它描述的那份 diff。
    // **只呈现、不判定** —— 判「风险有没有成真」需要语义裁判，违反 A1 铁律（同 fdfbb5e6 记下的
    // 「证明更好」边界），故与 formatCostLine 同一纪律；且必须带「未验证」，否则这一行会让人以为
    // 风险被处理过了 —— **按键有反应而世界不变，比按键不存在更坏**。
    // 缺席（含空串）⇒ 整行不打，不是打一行空的。
    const riskLine = proposal.risk ? `\n📋 事前声明风险（未验证）: ${proposal.risk}` : ''

    // 净变化 —— 教训 #20「未要求的功能是负债」**可机械化的那一半**。
    // 与已落地的那三条（ε 命中 / 代价 / 风险）同一纪律：**只呈现、不判定**。
    // 判「这轮改写有没有塞进未要求的功能」需要语义裁判 ⇒ 违反 A1 铁律；
    // 但「它长胖了多少」是手上两份文本就能算出的**事实**，不需要模型参与，故可以做。
    // 与 riskLine **刻意不同**：R 缺席就不打行，净变化**永远可算**（恒打，含零）——
    // 零也打，正是因为它才是「这次没长胖」的可证伪读数；只打非零等于让读者看不见基线。
    // 前缀 `\n` 是为了自成一行：`predictionLine` 不以换行结尾（同下条注释记的那个坑）。
    const netChangeLine = `\n${formatNetChange(proposal.originalContent, proposal.newContent)}`
    // Freehand 启发式：预设散文急增或加入 blanket 禁止时的只读提示；未触发返回 null ⇒ 回执不变。
    const prescriptionLine = formatPrescriptionDeltaHeuristic(
      proposal.originalContent,
      proposal.newContent,
    )

    const directionLine = `\n${formatDirectionLine(currentDirection)}`
    const realizationLine =
      proposalRubricIds.length > 0
        ? `\n🧬 实现类型（RHE）: ${proposalRealizationKind} · rubric ${proposalRubricIds.join(', ')}`
        : ''

    return {
      content:
        `✅ 已生成散文提议并跑过测试。审阅 diff：\n` +
        renderGateNote(result) +
        parentLine +
        `\n${result.diff}\n\n` +
        predictionLine +
        netChangeLine +
        (prescriptionLine ? `\n${prescriptionLine}` : '') +
        riskLine +
        realizationLine +
        directionLine +
        // 操作提示必须**自成一行**：`predictionLine` / `netChangeLine` / `riskLine` 三条都自我
        // 负责换行、彼此不粘连，而提示串自身不以 `\n` 打头 ⇒ 直接拼接就会被粘在最后一条内容
        // 尾部。本条由探针实测确认（回执尾部为 `DIFF\n\n\n…`），而风险声明正是当年新增的落点，
        // 粘上去会让它读起来像延续到了命令里，故一并钉住。
        '\n/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
    }
  }

  // ── 毕业路径：/crsi propose --rule 固化受管理规则（行为） ──
  if (args[0] === '--rule') {
    const signal = selectCrsiSignal(insights, metaRules)
    if (!signal) {
      return { content: '没有足够的失败信号（autoApplicable insight 或高置信元规则）来固化规则。' }
    }

    let current = ''
    try {
      const { readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      current = readFileSync(join(root, MANAGED_RULES_FILE), 'utf-8')
    } catch {
      current = ''
    }

    const proposal = produceRuleProposal(signal, current)
    if (!proposal) {
      return {
        content: '没有可固化的规则（category 需为 timeout/tool-params，且同名规则不存在）。',
      }
    }
    const parentRes = resolveParentIfRequested(parentSpec, proposal.filePath)
    if (!parentRes.ok) return { content: parentRes.content }
    const parentSel = parentRes.selection
    const parentLine = parentSel ? `\n${formatParentSelection(parentSel)}` : ''
    const ruleParentId = parentSel
      ? parentSel.parentId
      : resolveParentDecisionId(readDecisions(), proposal.filePath)

    const result = await runCrsiModification(
      {
        ...proposal,
        realizationKind: classifyRealizationKind(proposal.filePath),
        ...(parentSel ? { branchParentId: parentSel.parentId } : {}),
      },
      undefined,
      { origin: 'rule', proposalTokens: 0 },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 固化失败（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    setPendingDecisionTarget({
      id: proposalDecisionId(proposal.filePath, proposal.newContent),
      filePath: proposal.filePath,
      description: proposal.description,
      problemKey: normalizeProblemKey(proposal.description),
      origin: 'rule',
      proposalTokens: 0,
      realizationKind: classifyRealizationKind(proposal.filePath),
      ...(parentSel || ruleParentId !== null ? { parentId: ruleParentId } : {}),
      target: { targetFailure: proposal.description },
    })

    return {
      content:
        `✅ 已生成受管理规则并跑过测试。审阅 diff：\n` +
        renderGateNote(result) +
        parentLine +
        `\n${result.diff}\n\n` +
        '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
    }
  }

  // ── Crossover 路径：/crsi propose --crossover 合并两条重叠教训 ──
  if (args[0] === '--crossover') {
    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    let current = ''
    try {
      const { readFileSync } = await import('node:fs')
      const { join } = await import('node:path')
      current = readFileSync(join(root, LESSONS_FILE), 'utf-8')
    } catch {
      current = ''
    }
    if (!current) {
      return { content: '教训文件为空，无可合并。' }
    }

    const proposal = await produceCrossoverProposal(llm, current, new Date().toISOString())
    if (!proposal) {
      return { content: '没有找到可合并的重叠教训对。' }
    }
    const parentRes = resolveParentIfRequested(parentSpec, proposal.filePath)
    if (!parentRes.ok) return { content: parentRes.content }
    const parentSel = parentRes.selection
    const parentLine = parentSel ? `\n${formatParentSelection(parentSel)}` : ''
    const crossoverParentId = parentSel
      ? parentSel.parentId
      : resolveParentDecisionId(readDecisions(), proposal.filePath)

    const result = await runCrsiModification(
      {
        ...proposal,
        realizationKind: classifyRealizationKind(proposal.filePath),
        ...(parentSel ? { branchParentId: parentSel.parentId } : {}),
      },
      undefined,
      {
        origin: 'crossover',
        ...(proposal.proposalTokens !== undefined
          ? { proposalTokens: proposal.proposalTokens }
          : {}),
      },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 合并失败（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    setPendingDecisionTarget({
      id: proposalDecisionId(proposal.filePath, proposal.newContent),
      filePath: proposal.filePath,
      description: proposal.description,
      problemKey: normalizeProblemKey(proposal.description),
      origin: 'crossover',
      ...(proposal.proposalTokens !== undefined ? { proposalTokens: proposal.proposalTokens } : {}),
      realizationKind: classifyRealizationKind(proposal.filePath),
      ...(parentSel || crossoverParentId !== null ? { parentId: crossoverParentId } : {}),
      target: { targetFailure: proposal.description },
    })

    // 档位迁移：**只呈现、不判定**，与 ε 命中 / 代价 / 事前风险 / 净变化同一纪律
    //（见 crsi-producer.ts 的 formatSeverityShift）。落点在**人类真正做决定的那一刻** ——
    // 紧挨着它描述的那份 diff。恒打（含无变化）：「这次没把一条非常驻的教训变成常驻」
    // 正是那条可证伪的基线读数，只打有变化的等于让读者看不见基线。
    return {
      content:
        `✅ 已生成合并教训并跑过测试。审阅 diff：\n` +
        renderGateNote(result) +
        parentLine +
        `${formatSeverityShift(proposal.severityA, proposal.severityB, proposal.mergedSeverity)}\n` +
        `\n${result.diff}\n\n` +
        '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
    }
  }

  // ── 教训路径（默认）：/crsi propose 追加教训 ──
  const { existsSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const fromRoot = join(root, LESSONS_FILE)
  const repoLessonsPath = existsSync(fromRoot) ? fromRoot : findRepoLessonsFile(commandCwd(ctx))
  const userScope = repoLessonsPath === null
  const lessonsTargetPath = repoLessonsPath ?? userLessonsPath()
  let current = ''
  try {
    current = readFileSync(lessonsTargetPath, 'utf-8')
  } catch {
    current = ''
  }

  let revoked = new Set<string>()
  if (current) {
    try {
      syncRevocations(current)
      revoked = loadRevoked()
    } catch {
      // 台账不可用不阻断提议；只是撤回过滤这一轮不生效。
    }
  }

  // 已并入或已被用户撤回的教训不参与「选最佳信号」。否则最好那条（critical 优先）
  // 刚好不可用时，`produceCrsiProposal` 返回 null —— 排在后面的可学信号一起被挡。
  const freshInsights = insights.filter(
    (i) =>
      !current.includes(`## ${i.category}: ${i.description}`) &&
      !revoked.has(revocationKey(`${i.category}: ${i.description}`, i.suggestion)),
  )
  const proposal = produceCrsiProposal(
    freshInsights,
    metaRules,
    current,
    new Date().toISOString(),
    revoked,
  )

  if (!proposal) {
    return { content: '没有足够的失败信号（autoApplicable insight 或高置信元规则）来生成教训。' }
  }

  const lessonsParentRes = resolveParentIfRequested(parentSpec, LESSONS_FILE)
  if (!lessonsParentRes.ok) return { content: lessonsParentRes.content }
  const lessonsParentSel = lessonsParentRes.selection
  const lessonsParentLine = lessonsParentSel ? `\n${formatParentSelection(lessonsParentSel)}` : ''
  if (userScope) {
    const userNewContent = current.trim()
      ? proposal.newContent
      : `${USER_LESSONS_HEADER}${proposal.newContent}`
    const userTargetId = proposalDecisionId(lessonsTargetPath, userNewContent)
    const staged = stagePendingUserLessons({
      description: proposal.description,
      filePath: lessonsTargetPath,
      originalContent: current,
      newContent: userNewContent,
      origin: 'lessons',
      proposalTokens: 0,
      decisionTarget: {
        id: userTargetId,
        filePath: lessonsTargetPath,
        description: proposal.description,
        problemKey: normalizeProblemKey(proposal.description),
        origin: 'lessons',
        proposalTokens: 0,
        realizationKind: classifyRealizationKind(LESSONS_FILE),
        ...(lessonsParentSel ? { parentId: lessonsParentSel.parentId } : {}),
        target: { targetFailure: proposal.description },
      },
    })
    if (!staged.ok) {
      return { content: `❌ 生成失败（用户级教训内容闸拒绝）。\n${staged.error}` }
    }
    return {
      content:
        `✅ 已生成用户级教训待批准提案（${lessonsTargetPath}）。` +
        lessonsParentLine +
        `\n\n${userNewContent.trimEnd()}\n\n` +
        '/crsi modify --approve 写入 | /crsi modify --reject 丢弃',
    }
  }

  const result = await runCrsiModification(
    {
      ...proposal,
      realizationKind: classifyRealizationKind(proposal.filePath),
      ...(lessonsParentSel ? { branchParentId: lessonsParentSel.parentId } : {}),
    },
    undefined,
    { origin: 'lessons', proposalTokens: 0 },
  )
  if (!result.applied || result.phase === 'failed') {
    return { content: `❌ 生成失败（phase: ${result.phase}）。\n${result.error ?? ''}` }
  }
  setPendingDecisionTarget({
    id: proposalDecisionId(proposal.filePath, proposal.newContent),
    filePath: proposal.filePath,
    description: proposal.description,
    problemKey: normalizeProblemKey(proposal.description),
    origin: 'lessons',
    proposalTokens: 0,
    realizationKind: classifyRealizationKind(proposal.filePath),
    ...(lessonsParentSel ? { parentId: lessonsParentSel.parentId } : {}),
    target: { targetFailure: proposal.description },
  })

  return {
    content:
      `✅ 已生成教训并跑过测试。审阅 diff：\n` +
      renderGateNote(result) +
      lessonsParentLine +
      `\n${result.diff}\n\n` +
      '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
  }
}

const crsiEvalCmd: CommandHandler = async (ctx, args) => {
  if (args.includes('--freeze-prose-samples')) {
    const records = readImprovements()
    const frozen = freezePromptSamples(records)
    const samples = loadFrozenPromptSamples()
    const unfrozenCount = countUnfrozenPromptRecords(records, samples)
    return {
      content:
        `🧊 冻结 prose 提示词样本：新增 ${frozen.added} 条，共 ${frozen.total} 条（同 id 只冻结一次，已冻结样本不变）。\n` +
        renderPromptEvalReport(samples, { unfrozenCount }),
    }
  }
  const rewardIdx = args.indexOf('--reward')
  const rewardName = rewardIdx >= 0 ? args[rewardIdx + 1] : undefined

  if (rewardName) {
    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    const fns = listRewardFns(llm)
    const fn = fns.find((f) => f.name === rewardName)
    if (!fn) {
      return {
        content: `❌ 未知 reward: ${rewardName}。可用: ${fns.map((f) => f.name).join(', ')}`,
      }
    }
    // 先读后写：比较基准是「上一次已落盘的态」，不依赖刚写进去那条排第几。
    const prev = getContractHistory(fn.name)
    const report = await fn.evaluate()
    const deltaLines = report.results
      ? renderContractDiff(diffContractHistory(report.results, prev))
      : []
    appendEvalScore(fn.name, report)
    return {
      content: [
        `得分 **${report.score}/100** (${report.passed}/${report.total})`,
        `失败: ${report.failures.join(', ') || '无'}`,
        ...(deltaLines.length > 0 ? ['', '### 与上次相比', ...deltaLines] : []),
      ].join('\n'),
    }
  }

  // 先读后写（同上）：基准是上一次落盘的态。
  const prevSnapshot = getContractHistory('mechanism-sentinel')
  const report = runEval()
  const deltaLines = renderContractDiff(diffContractHistory(report.results, prevSnapshot))
  appendEvalScore('mechanism-sentinel', report)

  const lines: string[] = ['## 🧪 CRSI Eval Harness', '']
  lines.push(`得分: **${report.score}/100** (${report.passed}/${report.total})`, '')
  lines.push('| 任务 | 结果 |')
  lines.push('|------|------|')
  for (const r of report.results) {
    lines.push(
      `| ${r.description} | ${r.passed ? '✅' : '❌'}${r.detail ? ` — ${r.detail}` : ''} |`,
    )
  }
  if (report.failures.length > 0) {
    lines.push('', `❌ 失败任务: ${report.failures.join(', ')}`)
  }
  // 只读展示：账本按契约粒度落盘后，才能回答「是哪条契约翻的」。
  // 这里不做任何自动决策——闸门仍只看 regressedAnchors / score。
  if (deltaLines.length > 0) {
    lines.push('', '### 与上次相比', ...deltaLines)
  }

  // 奖励函数注册表（reward function = policy→feedback 抽象可见）
  // 传 llm 列出完整注册表（task-performance 需 llm 才能跑，但构造它零 LLM 调用）。
  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
  const fns = listRewardFns(llm)
  lines.push('', '## 🎁 奖励函数注册表', '')
  for (const f of fns) {
    lines.push(`- **${f.name}** — ${f.description}`)
  }
  lines.push('', '`/crsi eval --reward <name>` 跑指定奖励函数')

  return { content: lines.join('\n') }
}

/** 批准后这条改动何时生效：教训可热刷新；skill 被会话钉住；其它文件随重启/新会话。 */
function isLessonsApprovalPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  const userPath = userLessonsPath().replace(/\\/g, '/')
  return (
    normalized === 'crsi-lessons.md' ||
    normalized.endsWith('/crsi-lessons.md') ||
    normalized === userPath
  )
}

function isSkillApprovalPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/')
  return /\.(?:SKILL|mipham-skill)\.md$/i.test(normalized)
}

function formatApprovalEffectLine(ctx: CommandContext, filePath: string | undefined): string {
  if (!filePath) return ''
  if (isLessonsApprovalPath(filePath)) {
    let refreshed = false
    try {
      const engine = ctx.engine as unknown as { reloadInstructions?: (cwd: string) => boolean }
      refreshed =
        typeof engine.reloadInstructions === 'function'
          ? engine.reloadInstructions(commandCwd(ctx))
          : false
    } catch {
      refreshed = false
    }
    return refreshed
      ? '\n🔄 已热刷新系统提示：新教训从下一次请求起生效。'
      : '\n⏳ 当前会话无法热刷新系统提示；新教训将在下一次会话生效。'
  }
  if (isSkillApprovalPath(filePath)) {
    return '\n⏳ skill 内容已写入磁盘；当前会话按已钉住的 skill 快照继续运行，修改将在下一次会话生效。'
  }
  return '\n⏳ 修改已写入磁盘；当前会话不重载已加载模块/缓存，将在下一次会话或重启后生效。'
}

/** 判题器故障/超时读数行（A4 / K2）；全 0 返回 null（旧读数形状不变）。 */
function formatJudgeReadout(runs: TaskPerformanceReport[]): string | null {
  const judgeErrors = runs.reduce((a, r) => a + (r.judgeErrors ?? 0), 0)
  const judgeTimeouts = runs.reduce((a, r) => a + (r.judgeTimeouts ?? 0), 0)
  if (judgeErrors <= 0 && judgeTimeouts <= 0) return null
  return `判题器读数: 故障（记未测，不进分母）${judgeErrors} · 超时（仍计答错）${judgeTimeouts}`
}

const crsiBenchCmd: CommandHandler = async (ctx, args) => {
  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()

  const skillIdx = args.indexOf('--skill')
  const skillName = skillIdx >= 0 ? args[skillIdx + 1] : undefined
  let skill: { name: string; text: string } | undefined
  if (skillName) {
    const body = ctx.skillsLoader?.get(skillName)?.body
    if (!body) {
      return { content: `❌ 未找到 skill: ${skillName}` }
    }
    skill = { name: skillName, text: body }
  }

  if (args.includes('--engine')) {
    const wanted = skill?.name
    const tasks = loadPerformanceTasks().filter((t) => (t.skill ?? undefined) === wanted)
    if (tasks.length === 0) {
      return {
        content: wanted
          ? `没有绑定到 skill \`${wanted}\` 的 gate 任务。`
          : '没有未绑定 skill 的 gate 任务。',
      }
    }
    const makeFactory = (skillText?: string) =>
      createEngineLoopFactory({
        baseSystemPrompt: ctx.engine.getContext().getSystemPrompt(),
        ...(skillText ? { skillText } : {}),
        tools: ctx.engine.getTools(),
        registry: ctx.engine.getRegistry(),
        ...(ctx.engine.getLlm() ? { llm: ctx.engine.getLlm() } : {}),
        ...(ctx.engine.getRuleEngine() ? { ruleEngine: ctx.engine.getRuleEngine() } : {}),
        constitutionLoader: ctx.engine.getConstitutionLoader(),
      })
    // P0-1：off（不注入 skill）vs on（注入 skill）两臂；默认 k=1，可 --k N。
    const engineK = positiveIntArg(args, '--k', 1)
    const baselineReports: Awaited<ReturnType<typeof runEngineEval>>[] = []
    const postReports: Awaited<ReturnType<typeof runEngineEval>>[] = []
    for (let i = 0; i < engineK; i++) {
      baselineReports.push(await runEngineEval({ tasks, createEngine: makeFactory() }))
      postReports.push(await runEngineEval({ tasks, createEngine: makeFactory(skill?.text) }))
    }
    const report = postReports[postReports.length - 1]!
    // P0-2：gate 池失败题回灌收件箱（排除 uncertain；仅写收件箱，不自动合并）。
    try {
      ingestBenchFailureSignals(report.results, {
        ...(wanted ? { skillName: wanted } : {}),
        pool: 'gate(engine)',
      })
    } catch {
      // 收件箱是非关键路径：写入失败不改变本轮读数
    }
    // P0-1：两臂读数写入改进台账（同形 ImprovementRecord；不自动合并 / 不进批准闸）。
    let ledgerLine = ''
    try {
      const record = recordEngineMeasurement(
        {
          skillName: wanted ?? 'unassigned',
          baselineReports,
          postReports,
        },
        { ...(measurementModel(ctx) ? { model: measurementModel(ctx)! } : {}) },
      )
      ledgerLine = record
        ? `改进台账: ${record.id} · verdict ${record.verdict} · delta ${record.deltaMean.toFixed(1)}（off vs on，k=${engineK}）`
        : '改进台账: 未测得（off/on 任一侧不可测）⇒ 不写记录'
    } catch (err) {
      ledgerLine = `改进台账: 写入失败（${err instanceof Error ? err.message : String(err)}）`
    }
    const armLabel = `engine 编码循环 · ${skill ? `skill: ${skill.name}` : '无 skill'}`
    return {
      content: [
        '## 🧪 CRSI 编码循环评估（QueryEngine + 真实工具）',
        '',
        `任务数: ${tasks.length} · 每任务新引擎（隔离 context / bypass 权限 / 临时工作区）· k=${engineK}`,
        '',
        ...formatEngineEvalReport(report, armLabel),
        '',
        ledgerLine,
        '',
        '读数说明：解答经真实工具循环产出（tool_use / tool_result），写盘文件优先于文本作答；',
        '两臂 = off（不注入 skill）vs on（注入 skill），读数已写入改进台账；不自动合并、不改批准闸。',
      ].join('\n'),
    }
  }

  if (args.includes('--ood')) {
    if (!skill) {
      return {
        content: '❌ `--ood` 需要 `--skill <name>`：OOD 探针测的是某份 skill 在跨任务族上的表现。',
      }
    }
    const kIdx = args.indexOf('--k')
    // 与 sealed 同缺省：探针出的是旁证数，不是裁定数。
    const k = kIdx >= 0 ? Math.max(1, Number(args[kIdx + 1]) || 1) : 1
    const o = await measureOod(llm, { skillName: skill.name, skillText: skill.text, k })
    try {
      appendExposure(
        createExposureRecord({
          skillName: skill.name,
          pool: 'ood',
          source: 'bench-ood',
          taskIds: loadPerformanceTasks({ pool: 'ood' }).map((t) => t.id),
          k,
        }),
      )
    } catch {
      // 披露账是只读旁证，写入失败不改变本轮读数
    }
    const avg = o.off.length > 0 ? o.off.reduce((a, r) => a + r.score, 0) / o.off.length : 0
    const avgOn = o.on.length > 0 ? o.on.reduce((a, r) => a + r.score, 0) / o.on.length : 0
    const lines = [
      `## 🧭 OOD 跨任务族探针（skill: ${skill.name}, k=${k}）`,
      '',
      `off 均分: **${avg.toFixed(1)}/100** · on 均分: **${avgOn.toFixed(1)}/100**`,
    ]
    const oodJudge = formatJudgeReadout([...o.off, ...o.on])
    if (oodJudge) lines.push(oodJudge)
    const oodArmIssue = formatArmIdentityIssue(o.armIdentity)
    if (oodArmIssue) lines.push('', oodArmIssue)
    if (!o.oraclePassed) {
      lines.push('', '❌ 参考解未过自己的冻结测试 ⇒ 该读数不可信（先修题或参考解）。')
    } else if (o.capture.rate === null) {
      lines.push(
        '',
        `没有率：${o.capture.tasksTotal} 题里没有一道有 headroom（off 已满分）—— 这不是 0。`,
      )
    } else {
      lines.push(
        '',
        `rate = ${o.capture.numerator.toFixed(1)}/${o.capture.denominator.toFixed(1)} over ${o.capture.tasksUsed} of ${o.capture.tasksTotal} tasks ⇒ **${(o.capture.rate * 100).toFixed(1)}%**`,
      )
    }
    lines.push(
      '',
      'OOD 题不绑定任何 skill：它回答的是「这份 skill 在从未被绑定过的任务族上还吃得到多少」。',
      '小样本探针（3 道 bug-fix 题），不进裁定、不加分、不开试用期。',
    )
    return { content: lines.join('\n') }
  }

  if (args.includes('--sealed')) {
    if (!skill) {
      return {
        content: '❌ `--sealed` 需要 `--skill <name>`：sealed 是「某份 skill」的留出集。',
      }
    }
    const kIdx = args.indexOf('--k')
    // 缺省 1：sealed 出的是旁证数，不是裁定数，没必要一上手就烧 k 轮。
    const k = kIdx >= 0 ? Math.max(1, Number(args[kIdx + 1]) || 1) : 1
    const s = await measureSealed(llm, { skillName: skill.name, skillText: skill.text, k })
    try {
      appendExposure(
        createExposureRecord({
          skillName: skill.name,
          pool: 'sealed',
          source: 'bench-sealed',
          taskIds: loadPerformanceTasks({ pool: 'sealed' })
            .filter((t) => t.skill === skill.name)
            .map((t) => t.id),
          k,
        }),
      )
    } catch {
      // 披露账是只读旁证，写入失败不改变本轮读数
    }
    const avg = s.off.length > 0 ? s.off.reduce((a, r) => a + r.score, 0) / s.off.length : 0
    const avgOn = s.on.length > 0 ? s.on.reduce((a, r) => a + r.score, 0) / s.on.length : 0
    const lines = [
      `## 🧪 sealed 留出集（skill: ${skill.name}, k=${k}）`,
      '',
      `off 均分: **${avg.toFixed(1)}/100** · on 均分: **${avgOn.toFixed(1)}/100**`,
    ]
    const sealedJudge = formatJudgeReadout([...s.off, ...s.on])
    if (sealedJudge) lines.push(sealedJudge)
    const sealedArmIssue = formatArmIdentityIssue(s.armIdentity)
    if (sealedArmIssue) lines.push('', sealedArmIssue)
    if (!s.oraclePassed) {
      lines.push('', '❌ 参考解未过自己的冻结测试 ⇒ 该读数不可信（先修题或参考解）。')
    } else if (s.capture.rate === null) {
      lines.push(
        '',
        `没有率：${s.capture.tasksTotal} 题里没有一道有 headroom（off 已满分）—— 这不是 0。`,
      )
    } else {
      lines.push(
        '',
        `rate = ${s.capture.numerator.toFixed(1)}/${s.capture.denominator.toFixed(1)} over ${s.capture.tasksUsed} of ${s.capture.tasksTotal} tasks ⇒ **${(s.capture.rate * 100).toFixed(1)}%**`,
      )
    }
    lines.push(
      '',
      'sealed 不进裁定：不加分、不开试用期 —— 它只答「gate 上的捕获率是不是过拟合」（进裁定 = 把留出集当考场）。',
    )
    return { content: lines.join('\n') }
  }

  if (args.includes('--capture')) {
    if (!skill) {
      return {
        content:
          '❌ `--capture` 需要 `--skill <name>`：捕获率是「某份 skill 文本吃到了多少上界」。',
      }
    }
    const kIdx = args.indexOf('--k')
    const k = kIdx >= 0 ? Math.max(1, Number(args[kIdx + 1]) || 3) : 3
    const m = await measureCapture(llm, { skillName: skill.name, skillText: skill.text, k })
    // P0-2：有 headroom 但 on 臂仍失败的 gate 题回灌收件箱（只写收件箱）。
    try {
      const captureSignals = signalsFromCaptureFailures(
        {
          tasks: m.tasks.map((t) => ({ id: t.id, prompt: t.prompt })),
          off: m.off.map((r) => r.results),
          on: m.on.map((r) => r.results),
        },
        { skillName: skill.name, pool: 'gate' },
      )
      if (captureSignals.length > 0) appendSignals(captureSignals)
    } catch {
      // 收件箱是非关键路径
    }
    try {
      // --capture 也会打印 sealed 旁证（并据此算泛化落差）—— 那同样是一次留出读数的暴露。
      appendExposure(
        createExposureRecord({
          skillName: skill.name,
          pool: 'sealed',
          source: 'bench-capture',
          taskIds: loadPerformanceTasks({ pool: 'sealed' })
            .filter((t) => t.skill === skill.name)
            .map((t) => t.id),
          k,
        }),
      )
    } catch {
      // 披露账是只读旁证，写入失败不改变本轮读数
    }
    const c = m.capture
    const average = (runs: typeof m.off) =>
      runs.length > 0 ? runs.reduce((a, r) => a + r.score, 0) / runs.length : 0
    const all = [...m.off, ...m.on]
    const tokens = all.every((r) => r.tokensUsed !== undefined)
      ? all.reduce((a, r) => a + (r.tokensUsed ?? 0), 0)
      : undefined
    const lines = [
      `## 🎯 捕获率（skill: ${skill.name}, k=${k}）`,
      '',
      `off 均分: **${average(m.off).toFixed(1)}/100** · on 均分: **${average(m.on).toFixed(1)}/100**`,
    ]
    if (!m.oraclePassed) {
      lines.push('', '❌ 参考解未全过自己的冻结测试 ⇒ 上界不可信，**本轮作废**。先修题或参考解。')
    } else if (c.rate === null) {
      lines.push(
        '',
        `没有率：${c.tasksTotal} 题里没有一道有 headroom（off 已满分）—— 这不是 0，也不是通过。`,
      )
    } else {
      const ci = c.ci
        ? `; 95% CI ${(c.ci.lo * 100).toFixed(1)}%–${(c.ci.hi * 100).toFixed(1)}%`
        : '; 区间不可得'
      lines.push(
        '',
        `rate = ${c.numerator.toFixed(1)}/${c.denominator.toFixed(1)} over ${c.tasksUsed} of ${c.tasksTotal} tasks${ci} ⇒ **${(c.rate * 100).toFixed(1)}%**`,
      )
    }
    if (c.noHeadroom.length > 0) lines.push('', `无 headroom: ${c.noHeadroom.join(', ')}`)
    if (c.dropped.length > 0) lines.push('', `配对剔除: ${c.dropped.join(', ')}`)
    // 信号健康（ArtRL 零优势题 / EnvOpt learnable 任务）：只读诊断，题仍计入分母。
    lines.push(
      '',
      `信号健康: 可计 ${c.tasksUsed} · 无 headroom ${c.noHeadroom.length} · 无信号(all-fail) ${c.allFail.length}`,
    )
    if (c.allFail.length > 0) {
      lines.push(`无信号题（off/on 均为 0，仍计入分母）: ${c.allFail.join(', ')}`)
    }

    // 正对照（零成本）：同一臂喂两侧必须**恰好**得 0。不为 0 ⇒ 臂接反 / 池映射错，
    // 分子分母再漂亮也是另一个对象的读数。为 null ⇒ on 臂全程无 headroom，本轮没验证到。
    const controlBroken = m.controlRate !== null && m.controlRate !== 0
    if (m.controlRate === null) {
      lines.push('', '正对照: 不可得（off 臂全程无 headroom，本轮本来也没有率）')
    } else if (controlBroken) {
      lines.push(
        '',
        `❌ 正对照 = **${(m.controlRate * 100).toFixed(1)}%**（应恰为 0）⇒ 分子/分母/臂映射至少有一处接错了，**本轮读数不可信**。`,
      )
    }

    const unmeasurable = all.filter((r) => !r.measurable).length
    // 先说原因：下面的作废行写着「原因同上」，它必须真的在上方（含不可测这一条）。
    if (unmeasurable > 0) {
      lines.push('', `⚠️ ${unmeasurable} 次运行不可测（仪器故障或截断）⇒ 本轮不是一次合格重测`)
    }
    const captureJudge = formatJudgeReadout(all)
    if (captureJudge) lines.push('', captureJudge)
    // 各臂仪器身份（RSI-Exam App. A）：两臂模型不同或臂内多变 ⇒ 不是同一台仪器上的率。
    const armIssue = formatArmIdentityIssue(m.armIdentity)
    const armIdentityInvalid = m.armIdentity?.consistent === false
    if (armIssue) lines.push('', armIssue)

    // 按类别读数：与整轮同命运 —— 参考解不可信 / 臂映射错 / 有不可测运行 / 仪器不一致 ⇒ 不出表。
    // 表永不进裁决：它只回答「哪一类最低」，不改变 verdict / 闸门 / 试用期。
    const roundValid = m.oraclePassed && !controlBroken && unmeasurable === 0 && !armIdentityInvalid
    if (!roundValid) {
      if (m.tasks.length > 0) lines.push('', '类别表随整轮作废（原因同上）')
    } else {
      const cats = computeCaptureByCategory(
        m.tasks,
        m.off.flatMap((r) => r.results),
        m.on.flatMap((r) => r.results),
        k,
      )
      if (cats.length > 0) {
        const assessment = assessCategoryCapture(cats)
        lines.push(
          '',
          '### 按类别（弱链接读数）',
          '',
          '| 类别 | 可计/组内 | off | on | 捕获率 | 95% CI |',
          '| --- | --- | --- | --- | --- | --- |',
        )
        for (const c of cats) {
          const rate = c.capture.rate === null ? '无率' : `${(c.capture.rate * 100).toFixed(1)}%`
          const ci = c.capture.ci
            ? `${(c.capture.ci.lo * 100).toFixed(1)}%–${(c.capture.ci.hi * 100).toFixed(1)}%`
            : '—'
          lines.push(
            `| ${c.category} | ${c.capture.tasksUsed}/${c.capture.tasksTotal} | ${c.offMean?.toFixed(1) ?? '—'} | ${c.onMean?.toFixed(1) ?? '—'} | ${rate} | ${ci} |`,
          )
        }
        if (assessment.unreadable.length > 0) {
          lines.push(
            `不可读：${assessment.unreadable.join('、')}（无 headroom / 无合格样本）—— 不出最低结论`,
          )
        } else {
          // 降级句也要带读数与可计样本（spec §5.4）：没有量级的「样本不足」读不出远近。
          const lowestCats = cats.filter((c) => assessment.lowest.includes(c.category))
          const rate = lowestCats[0]?.capture.rate
          const rateText =
            rate === null || rate === undefined ? '' : `${(rate * 100).toFixed(1)}%，`
          const nText = lowestCats.map((c) => c.capture.tasksUsed).join(' 与 ')
          const tail = assessment.underpowered ? '样本不足，**不作弱链接结论**' : '弱链接（读数）'
          lines.push(
            `读数最低：${assessment.lowest.join(' 与 ')}（${rateText}可计 ${nText}）—— ${tail}；只作读数，不进裁决。`,
          )
        }
      }
    }

    // sealed 旁证：只说过拟合，不进任何裁定（设计 §4.3）。
    const sc = m.sealed.capture
    if (!m.sealed.oraclePassed) {
      lines.push('', 'sealed 旁证: 参考解未过自己的冻结测试 ⇒ 不可读')
    } else if (sc.rate === null) {
      lines.push('', `sealed 旁证: 无率（${sc.tasksTotal} 题里没有一道有 headroom）`)
    } else {
      lines.push(
        '',
        `sealed 旁证: **${(sc.rate * 100).toFixed(1)}%**（${sc.tasksUsed}/${sc.tasksTotal} 题；只作过拟合旁证，不进裁定）`,
      )
    }

    // 可见 → 隐藏落差（RSI-Exam 1.0）：只读旁证；只有两侧都有率且整轮可信才算。
    const gap = roundValid && m.sealed.oraclePassed ? visibleHiddenGapPp(c, sc) : null
    if (gap !== null) {
      lines.push(
        '',
        `可见→隐藏落差: **${gap.toFixed(1)} pp**（gate ${(c.rate! * 100).toFixed(1)}% → sealed ${(sc.rate! * 100).toFixed(1)}%；sealed 仅 ${sc.tasksTotal} 题，只读旁证，不进裁定）`,
      )
    }

    // 泛化落差台账（RSI-Exam 1.0, S1-1）：gate 与 sealed 的 on−off 配对增益差；
    // 只读旁证，不进 verdict / 闸门 / 试用期。合格轮次落账，null 带原因也落账。
    const gen = m.generalization
    if (roundValid && m.sealed.oraclePassed && gen) {
      const fmtGain = (v: number | null) =>
        v === null ? '未测得' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`
      if (gen.gap === null) {
        lines.push(
          '',
          `泛化落差: 未测得（${generalizationReasonLabel(gen.reason)}；可见 gain ${fmtGain(gen.visibleGain)} / 隐藏 gain ${fmtGain(gen.holdoutGain)}；gate ${gen.visibleTasks} 题 / sealed ${gen.holdoutTasks} 题；只读旁证，不进裁定）`,
        )
      } else {
        const pct = `${(gen.gap * 100).toFixed(1)}%`
        lines.push(
          '',
          `泛化落差: **${pct}**（可见 gain ${fmtGain(gen.visibleGain)} / 隐藏 gain ${fmtGain(gen.holdoutGain)}；gate ${gen.visibleTasks} 题 / sealed ${gen.holdoutTasks} 题；sealed 只作旁证、永不参与选择；只读，不进裁定）`,
        )
      }
      try {
        const model =
          commonArmModel(m.armIdentity?.baselineModel, m.armIdentity?.postModel) ??
          measurementModel(ctx)
        appendGeneralization(
          createGeneralizationRecord({
            skillName: skill.name,
            skillText: skill.text,
            k,
            gap: gen,
            ...(model ? { model } : {}),
            batteryDigest: performanceBatteryDigest(),
            judge: JUDGE_VERSION,
          }),
        )
      } catch {
        // 台账是旁证，写入失败不改变本轮读数
      }
    }

    lines.push(
      '',
      tokens === undefined ? 'RSI Tax: 未测（有运行没报 usage）' : `RSI Tax: ${tokens} tokens`,
    )

    // 只有 k≥3 才算一次合格重测；k=1 的冒烟永不进观察窗（设计 §4.4）。
    // 且必须**前提同时成立**：参考解可信 · 正对照不为非零 · 每轮都可测 · 两臂仪器一致。
    // 捕获率 null（off 臂饱和、无 headroom）不阻塞观察窗：观察窗记的是 on 臂绝对分，
    // 不是捕获率 —— 率不可读不等于 on 臂未测得。
    const canSettle =
      k >= 3 && m.oraclePassed && !controlBroken && unmeasurable === 0 && !armIdentityInvalid
    if (canSettle) {
      // 仪器身份取实测两臂观测到的模型，其次回退注册表当前模型。
      const model =
        commonArmModel(m.armIdentity?.baselineModel, m.armIdentity?.postModel) ??
        measurementModel(ctx)
      const rec = settleProbation(skill.name, average(m.on), {
        // 仪器钉住：与合并时不同的模型 / 电池 ⇒ 窗口作废，不出 verdict。
        ...(model ? { model } : {}),
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      })
      if (rec) {
        lines.push(
          '',
          rec.invalidated
            ? `试用期: 仪器变更（${invalidationLabel(rec.invalidated)}），观察窗作废（${rec.checks.length}/${PROBATION_WINDOW}）`
            : rec.verdict
              ? `试用期: ${rec.checks.length}/${PROBATION_WINDOW} → ${rec.verdict}`
              : `试用期: ${rec.checks.length}/${PROBATION_WINDOW} —— 观察中`,
        )
      }
    } else if (k >= 3) {
      lines.push('', '试用期: 本轮未推进（观察窗只收前提成立的整轮）')
    }
    return { content: lines.join('\n') }
  }

  const report = await runTaskPerformance(llm, skill ? { skill } : undefined)

  // P0-2：gate 池失败题（有 headroom 的失败由标题去重；排除 uncertain）回灌收件箱。
  try {
    ingestBenchFailureSignals(report.results, {
      ...(skill ? { skillName: skill.name } : {}),
      pool: 'gate',
    })
  } catch {
    // 收件箱是非关键路径
  }

  const lines: string[] = [
    '## 🎯 CRSI 任务表现基准' + (skill ? `（skill: ${skill.name}）` : ''),
    '',
  ]
  // `measurable === false` 时 score 的 100 是「无题可评分」的占位，不是满分。
  lines.push(
    report.measurable
      ? `得分: **${report.score}/100** (${report.passed}/${report.total})`
      : `得分: **未测得**（0 道题可评分；${report.total} 题全是仪器故障或截断）`,
    '',
  )
  const judgeReadout = formatJudgeReadout([report])
  if (judgeReadout) lines.push(judgeReadout, '')
  lines.push('| 任务 | 结果 |')
  lines.push('|------|------|')
  for (const r of report.results) {
    lines.push(
      `| ${r.description.slice(0, 60)} | ${r.passed ? '✅' : '❌'}${r.detail ? ` — ${r.detail.slice(0, 80)}` : ''} |`,
    )
  }
  if (report.failures.length > 0) {
    lines.push('', `❌ 失败任务: ${report.failures.join(', ')}`)
  }
  return { content: lines.join('\n') }
}

function positiveIntArg(args: string[], flag: string, fallback: number): number {
  const i = args.indexOf(flag)
  if (i < 0) return fallback
  const n = Number(args[i + 1])
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback
}

function optionalPositiveIntArg(args: string[], flag: string): number | undefined {
  const i = args.indexOf(flag)
  if (i < 0) return undefined
  const n = Number(args[i + 1])
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined
}

/**
 * `/crsi handoff`：记录「合并后的脚手架是不是更好的改进器」。
 * 只追加台账、不拦合并；错误发生在实验之前时不写台账，eligible=0/块相同等读照写。
 */
const crsiHandoffCmd: CommandHandler = async (ctx, args) => {
  const skillIdx = args.indexOf('--skill')
  const skillName = skillIdx >= 0 ? args[skillIdx + 1] : undefined
  if (!skillName) {
    return {
      content:
        '用法：/crsi handoff --skill <name> [--since <sha>] [--signals N] [--k K] [--budget <tokens>] [--ablate-lessons | --ablate-clauses] [--reset-target <ref>] [--dry-run]',
    }
  }

  const requested = positiveIntArg(args, '--signals', 3)
  const k = positiveIntArg(args, '--k', 5)
  const budget = optionalPositiveIntArg(args, '--budget')
  const resetIdx = args.indexOf('--reset-target')
  const resetTargetRef = resetIdx >= 0 ? args[resetIdx + 1] : undefined
  if (resetIdx >= 0 && (!resetTargetRef || resetTargetRef.startsWith('--'))) {
    return { content: '❌ --reset-target 需要一个 git ref（如 HEAD~1 或基线提交）。' }
  }

  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }

  const target = resolveHandoffTarget(root, skillName)
  if (!target.ok) return { content: `❌ ${target.error}` }

  if (args.includes('--ablate-clauses')) {
    const sinceArgIdx = args.indexOf('--since')
    const sinceRef = sinceArgIdx >= 0 ? args[sinceArgIdx + 1] : 'HEAD'
    if (!sinceRef) {
      return { content: '❌ `--ablate-clauses` 的 --since 需要一个 git ref（如 HEAD~1）。' }
    }
    let oldContent: string
    try {
      oldContent = execFileSync('git', ['show', `${sinceRef}:${target.filePath}`], {
        cwd: root,
        timeout: 5000,
        encoding: 'utf-8',
      })
    } catch {
      return {
        content: `❌ 读不到旧版 skill：${sinceRef}:${target.filePath}（检查 --since 与目标文件历史）。`,
      }
    }
    const variants = planClauseAblations(oldContent, target.content)
    if (args.includes('--dry-run')) {
      if (variants.length === 0) {
        return { content: `没有新增/变更条款（${sinceRef} → 当前 ${target.filePath}）。` }
      }
      const preview = variants
        .map((v, i) => `  ${i + 1}. L${v.lineNumber} #${v.clauseHash} ${v.clauseText.slice(0, 80)}`)
        .join('\n')
      return {
        content: [
          `## 🧩 单条款消融计划（skill: ${skillName}, ${sinceRef} → 工作树）`,
          `新增/变更条款 ${variants.length} 条（最多测 ${CLAUSE_ABLATION_MAX_CLAUSES} 条；--k 缺省 3）：`,
          preview,
        ].join('\n'),
      }
    }
    if (variants.length === 0) {
      return {
        content: `没有新增/变更条款（${sinceRef} → 当前 ${target.filePath}），无需消融测量。`,
      }
    }
    const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
    const model = measurementModel(ctx)
    const ablateK = positiveIntArg(args, '--k', 3)
    const record = await runClauseAblation(
      {
        skillName,
        filePath: target.filePath,
        originalContent: oldContent,
        fullContent: target.content,
        sinceRef,
      },
      llm,
      {
        k: ablateK,
        now: new Date().toISOString(),
        ...(model ? { model } : {}),
      },
    )
    const written = appendClauseAblationRecord(record)
    const ledgerLine = written
      ? `台账: ${clauseAblationsPath()}`
      : `台账未写入: ${clauseAblationsPath()} 不是普通文件（本次读数只在上方）`
    return {
      content: [
        `## 🧩 单条款消融（skill: ${skillName}, since: ${sinceRef}, k=${ablateK}）`,
        `条款: 新增 ${record.fullClauseCount} · 计划 ${record.planned} · 已测 ${record.measured} · 超上限跳过 ${record.skippedOverCap}`,
        renderClauseAblationReport(summarizeClauseAblations([record])),
        ledgerLine,
      ].join('\n'),
    }
  }

  const sinceIdx = args.indexOf('--since')
  const since =
    sinceIdx >= 0
      ? args[sinceIdx + 1]
      : readProbations()
          .filter((r) => r.filePath === LESSONS_FILE)
          .at(-1)?.commitHash
  if (!since) {
    return {
      content: '❌ 没有可用的 --since：先合并一次教训修改，或显式传 --since <sha>。',
    }
  }

  const preparedResult = prepareHandoff({
    root,
    skillName,
    targetFile: target.filePath,
    sinceCommit: since,
    requested,
    ablateLessons: args.includes('--ablate-lessons'),
    ...(resetTargetRef ? { resetTargetRef } : {}),
  })
  if (!preparedResult.ok) return { content: `❌ ${preparedResult.error}` }

  if (args.includes('--dry-run')) {
    return { content: renderHandoffPreview(preparedResult.prepared, k) }
  }

  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
  const model = measurementModel(ctx)
  const record = await runHandoff(preparedResult.prepared, llm, {
    k,
    ...(budget !== undefined ? { budget } : {}),
    ...(model ? { model } : {}),
    now: new Date().toISOString(),
  })
  const written = appendHandoffRecord(record)
  const ledgerLine = written
    ? `台账: ${handoffPath()}`
    : `台账未写入: ${handoffPath()} 不是普通文件（本次读数只在上方）`
  return { content: `${renderHandoffReport(record)}\n${ledgerLine}` }
}

/**
 * `/crsi prior-ablation`：proposer 注入先验的 A/B 消融（论文 arXiv 2611 §9.4 / §10.1
 * Table 7「Repeated updates」）—— retain 的经验是否让下一次改进更有效？
 * 只记台账、不拦合并、不进任何闸门。
 */
const crsiPriorAblationCmd: CommandHandler = async (ctx, args) => {
  const skillIdx = args.indexOf('--skill')
  const skillName = skillIdx >= 0 ? args[skillIdx + 1] : undefined
  if (!skillName) {
    return {
      content:
        '用法：/crsi prior-ablation --skill <name> [--signals N] [--k K] [--budget <tokens>] [--blocks sim,direction,failureTraces,failureMap,peerMemory,rubrics,errorBook,gapBoard] [--dry-run]',
    }
  }

  const requested = positiveIntArg(args, '--signals', 3)
  const k = positiveIntArg(args, '--k', 5)
  const budget = optionalPositiveIntArg(args, '--budget')
  const blocksIdx = args.indexOf('--blocks')
  const parsedBlocks = parseProposerPriorBlocks(blocksIdx >= 0 ? args[blocksIdx + 1] : undefined)
  if (!parsedBlocks.ok) return { content: `❌ ${parsedBlocks.error}` }

  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }

  const preparedResult = prepareProposerAblation({
    root,
    skillName,
    requested,
    blocks: parsedBlocks.blocks,
  })
  if (!preparedResult.ok) return { content: `❌ ${preparedResult.error}` }

  if (args.includes('--dry-run')) {
    return { content: renderProposerAblationPreview(preparedResult.prepared, k) }
  }

  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
  const model = measurementModel(ctx)
  const modelTier = measurementModelTier(ctx, model)
  const record = await runProposerAblation(preparedResult.prepared, llm, {
    k,
    ...(budget !== undefined ? { budget } : {}),
    ...(model ? { model } : {}),
    ...(modelTier ? { modelTier } : {}),
    now: new Date().toISOString(),
  })
  const written = appendProposerAblationRecord(record)
  const ledgerLine = written
    ? `台账: ${proposerAblationPath()}`
    : `台账未写入: ${proposerAblationPath()} 不是普通文件（本次读数只在上方）`
  return { content: `${renderProposerAblationReport(record)}\n${ledgerLine}` }
}

const crsiRetentionLooCmd: CommandHandler = async (ctx, args) => {
  const skillIdx = args.indexOf('--skill')
  const skillName = skillIdx >= 0 ? args[skillIdx + 1] : undefined
  if (skillIdx >= 0 && !skillName) {
    return {
      content:
        '用法：/crsi retention-loo [--skill <name>] [--k K] [--max-lessons N] [--budget <tokens>] [--dry-run]',
    }
  }
  const k = positiveIntArg(args, '--k', 3)
  const maxLessons = optionalPositiveIntArg(args, '--max-lessons')
  const budget = optionalPositiveIntArg(args, '--budget')

  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }

  const preparedResult = prepareRetentionLoo({
    root,
    ...(skillName ? { skillName } : {}),
    ...(maxLessons !== undefined ? { maxLessons } : {}),
  })
  if (!preparedResult.ok) return { content: `❌ ${preparedResult.error}` }

  if (args.includes('--dry-run')) {
    return { content: renderRetentionLooPreview(preparedResult.prepared, k) }
  }

  const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
  const model = measurementModel(ctx)
  const modelTier = measurementModelTier(ctx, model)
  const record = await runRetentionLoo(preparedResult.prepared, llm, {
    k,
    ...(budget !== undefined ? { budget } : {}),
    ...(model ? { model } : {}),
    ...(modelTier ? { modelTier } : {}),
    now: new Date().toISOString(),
  })
  const written = appendRetentionLooRecord(record)
  const ledgerLine = written
    ? `台账: ${retentionLooPath()}`
    : `台账未写入: ${retentionLooPath()} 不是普通文件（本次读数只在上方）`
  return { content: `${renderRetentionLooReport(record)}\n${ledgerLine}` }
}

const CRSI_VALIDITY_USAGE =
  '用法：/crsi validity [--sync | --validate <id> | --invalidate <id> [--reason <text>] | --supersede <oldId> --by <newId> [--reason <text>]]'

function validityFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  if (idx < 0) return undefined
  const value = args[idx + 1]
  return value && !value.startsWith('--') ? value : undefined
}

function validityRowLabel(row: RetainedValidityRow): string {
  return `${row.kind}:${row.id.length > 16 ? row.id.slice(0, 12) : row.id}`
}

const crsiValidityCmd: CommandHandler = async (ctx, args) => {
  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }
  let lessonsContent: string
  const lessonsPath = findLessonsFile(root)
  try {
    if (!lessonsPath) throw new Error('lessons file not found')
    lessonsContent = readFileSync(lessonsPath, 'utf-8')
  } catch {
    return { content: `❌ 读不了 ${LESSONS_FILE}：${root} 不是 mipham-code 仓库？` }
  }
  const now = new Date().toISOString()
  const reasonIdx = args.indexOf('--reason')
  const reason =
    reasonIdx >= 0
      ? args
          .slice(reasonIdx + 1)
          .join(' ')
          .trim() || undefined
      : undefined
  const ledgerLine = (written: boolean): string =>
    written
      ? `台账: ${validityPath()}`
      : `台账未写入: ${validityPath()} 不是普通文件（本次改动未落盘）`

  if (args.includes('--sync')) {
    const result = syncValidity({ lessonsContent }, { now })
    const report = buildRetainedValidity({ lessonsContent })
    return {
      content:
        `✅ 时效同步：observed ${result.observed} · invalidated ${result.invalidated}\n` +
        `${ledgerLine(result.written)}\n\n${renderValidityReport(report)}`,
    }
  }

  if (args.includes('--validate')) {
    const selector = validityFlagValue(args, '--validate')
    if (!selector) return { content: CRSI_VALIDITY_USAGE }
    const report = buildRetainedValidity({ lessonsContent })
    const resolved = resolveEntitySelector(report.rows, selector)
    if (!resolved.ok) return { content: `❌ ${resolved.error}` }
    const row = resolved.row
    const event: ValidityEvent = {
      at: now,
      kind: row.kind,
      id: row.id,
      title: row.title,
      event: 'validated',
    }
    const written = appendValidityEvents([event])
    if (!written) return { content: ledgerLine(false) }
    const updated = buildRetainedValidity({ lessonsContent }).rows.find(
      (r) => r.kind === row.kind && r.id === row.id,
    )
    return {
      content: `✅ 已记录验证：${updated ? formatValidityRow(updated) : validityRowLabel(row)}\n${ledgerLine(true)}`,
    }
  }

  if (args.includes('--invalidate')) {
    const selector = validityFlagValue(args, '--invalidate')
    if (!selector) return { content: CRSI_VALIDITY_USAGE }
    const report = buildRetainedValidity({ lessonsContent })
    const resolved = resolveEntitySelector(report.rows, selector)
    if (!resolved.ok) return { content: `❌ ${resolved.error}` }
    const row = resolved.row
    if (!row.current)
      return { content: `❌ 实体已关闭（已作废 / 被取代）：${validityRowLabel(row)}` }
    const event: ValidityEvent = {
      at: now,
      kind: row.kind,
      id: row.id,
      title: row.title,
      event: 'invalidated',
      ...(reason ? { reason } : {}),
    }
    const written = appendValidityEvents([event])
    if (!written) return { content: ledgerLine(false) }
    const note =
      row.kind === 'rule' && row.inLibrary
        ? '\n（注意：规则仍在 MANAGED_RULES 中 —— 时效元数据只记录作废，不替人停规则；生效请显式改 enabled）'
        : row.inLibrary
          ? '\n（注意：实体仍在库文件里 —— 检索/注入会跳过已关闭项，但文件本身未删除；作废而非删除）'
          : ''
    return {
      content: `✅ 已作废（关闭当前区间，记录保留）：${validityRowLabel(row)}\n${ledgerLine(true)}${note}`,
    }
  }

  if (args.includes('--supersede')) {
    const oldSelector = validityFlagValue(args, '--supersede')
    const newSelector = validityFlagValue(args, '--by')
    if (!oldSelector || !newSelector) return { content: CRSI_VALIDITY_USAGE }
    const report = buildRetainedValidity({ lessonsContent })
    const oldResolved = resolveEntitySelector(report.rows, oldSelector)
    if (!oldResolved.ok) return { content: `❌ ${oldResolved.error}` }
    const newResolved = resolveEntitySelector(report.rows, newSelector)
    if (!newResolved.ok) return { content: `❌ ${newResolved.error}` }
    const oldRow = oldResolved.row
    const newRow = newResolved.row
    if (oldRow.kind === newRow.kind && oldRow.id === newRow.id) {
      return { content: '❌ 被取代者与取代者不能是同一实体。' }
    }
    const event: ValidityEvent = {
      at: now,
      kind: oldRow.kind,
      id: oldRow.id,
      title: oldRow.title,
      event: 'superseded',
      supersededBy: newRow.id,
      ...(reason ? { reason } : {}),
    }
    const written = appendValidityEvents([event])
    if (!written) return { content: ledgerLine(false) }
    return {
      content:
        `✅ 已记录取代：${validityRowLabel(oldRow)} → supersededBy ${validityRowLabel(newRow)}\n` +
        `${ledgerLine(true)}（旧记录与旧区间保留 —— 作废而非删除）`,
    }
  }

  const report = buildRetainedValidity({ lessonsContent })
  return { content: renderValidityReport(report) }
}

const CRSI_RECOVERY_USAGE =
  '用法：/crsi recovery [--sync | --record --method <git-revert|manual-edit|rule-disable|rule-restore|archived-branch|other> (--commit <sha> | --proposal <id> | --restored-to <target>) [--kind rollback|recovery] [--revert-commit <sha>] [--reason <text>]]'

function recoveryFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  if (idx < 0) return undefined
  const value = args[idx + 1]
  return value && !value.startsWith('--') ? value : undefined
}

/**
 * `/crsi recovery` —— 回滚 / 恢复事件记账（论文 arXiv 2611 §10.2 / §10.5）。
 * 试用期只打印 `git revert` 建议；实际动作经 `--record` 或 `--sync`（只读扫 git log）入账。
 * 本命令不执行任何 git 写操作。
 */
const crsiRecoveryCmd: CommandHandler = async (ctx, args) => {
  const ledgerLine = (written: boolean): string =>
    written
      ? `台账: ${recoveryPath()}`
      : `台账未写入: ${recoveryPath()} 不是普通文件（本次改动未落盘）`

  if (args.includes('--sync')) {
    let root = commandCwd(ctx)
    try {
      root = execSync('git rev-parse --show-toplevel', {
        cwd: root,
        timeout: 5000,
        encoding: 'utf-8',
      }).trim()
    } catch {
      // 非 git 目录 → 回退 cwd（syncRecoveryFromGit 会返回错误）
    }
    const repoIdx = args.indexOf('--repo')
    if (repoIdx >= 0) {
      const repoArg = args[repoIdx + 1]
      if (!repoArg || repoArg.startsWith('--')) return { content: CRSI_RECOVERY_USAGE }
      root = repoArg
    }
    const probations = readProbations()
    const result = syncRecoveryFromGit({
      repoRoot: root,
      probations,
      events: readRecoveryEvents(),
    })
    if (result.error) return { content: `❌ ${result.error}` }
    const report = buildRecoveryReport({ probations, events: readRecoveryEvents() })
    return {
      content:
        `✅ 回滚 / 恢复同步（git log）: 扫到 revert ${result.scanned} 条 · 新增 ${result.appended} · 跳过重复 ${result.skipped}\n` +
        `${ledgerLine(result.written)}\n\n${renderRecoveryReport(report)}`,
    }
  }

  if (args.includes('--record')) {
    const method = recoveryFlagValue(args, '--method')
    if (!method || !isRecoveryMethod(method)) return { content: CRSI_RECOVERY_USAGE }
    const kindRaw = recoveryFlagValue(args, '--kind')
    if (kindRaw !== undefined && kindRaw !== 'rollback' && kindRaw !== 'recovery') {
      return { content: CRSI_RECOVERY_USAGE }
    }
    const commit = recoveryFlagValue(args, '--commit')
    const proposal = recoveryFlagValue(args, '--proposal')
    const revertCommit = recoveryFlagValue(args, '--revert-commit')
    const restoredTo = recoveryFlagValue(args, '--restored-to')
    const reasonIdx = args.indexOf('--reason')
    const reason =
      reasonIdx >= 0
        ? args
            .slice(reasonIdx + 1)
            .join(' ')
            .trim() || undefined
        : undefined
    const built = buildManualRecoveryEvent(
      {
        method,
        ...(kindRaw ? { kind: kindRaw } : {}),
        ...(commit ? { commit } : {}),
        ...(proposal ? { proposal } : {}),
        ...(revertCommit ? { revertCommitHash: revertCommit } : {}),
        ...(restoredTo ? { restoredTo } : {}),
        ...(reason ? { reason } : {}),
      },
      readProbations(),
    )
    if (!built.ok) return { content: `❌ ${built.error}` }
    const existing = findDuplicateRecoveryEvent(readRecoveryEvents(), built.event)
    if (existing) {
      return {
        content: `❌ 已记录过同一回滚 / 恢复事件（${existing.kind} · ${existing.method} · ${existing.commitHash ?? existing.restoredTo ?? existing.proposalId ?? '?'}）。`,
      }
    }
    const written = appendRecoveryEvents([built.event])
    if (!written) return { content: ledgerLine(false) }
    const matchedNote = built.matched
      ? `\n关联试用期：${built.matched.skillName} @ ${built.matched.commitHash}`
      : '\n未匹配到试用期台账（按通用回滚 / 恢复记录）'
    return {
      content:
        `✅ 已记录 ${built.event.kind}：${built.event.method}` +
        `${built.event.commitHash ? ` · ${built.event.commitHash}` : ''}` +
        `${built.event.restoredTo ? ` → ${built.event.restoredTo}` : ''}\n` +
        `${ledgerLine(true)}${matchedNote}`,
    }
  }

  const report = buildRecoveryReport({
    probations: readProbations(),
    events: readRecoveryEvents(),
  })
  return { content: renderRecoveryReport(report) }
}

const CRSI_ROLLBACK_USAGE =
  '用法：/crsi rollback <proposalId|commit> [--reason <text>]（显式执行 git revert 并写 recovery 台账）'

/**
 * `/crsi rollback` —— P0-4：真跑 `git revert` 的可执行回滚（显式人工命令）。
 * 要求工作区干净、目标为 HEAD 祖先、未记录过回滚；失败自动 abort。
 */
const crsiRollbackCmd: CommandHandler = async (ctx, args) => {
  const ref = args[0]?.trim()
  if (!ref || ref.startsWith('--')) return { content: CRSI_ROLLBACK_USAGE }
  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 让 core 报错
  }
  const reasonIdx = args.indexOf('--reason')
  const reason =
    reasonIdx >= 0
      ? args
          .slice(reasonIdx + 1)
          .join(' ')
          .trim() || undefined
      : undefined
  const res = rollbackMergedCommit({
    ref,
    repoRoot: root,
    ...(reason ? { reason } : {}),
  })
  if (!res.ok) return { content: `❌ ${res.error}` }
  return {
    content: [
      `✅ 已执行 git revert：${res.commitHash.slice(0, 12)} → 新提交 ${res.revertCommitHash.slice(0, 12)}`,
      res.ledgerWritten
        ? `recovery 台账已记录：${recoveryPath()}`
        : `⚠️ recovery 台账未写入（${recoveryPath()} 不是普通文件）`,
      '若需撤销这次回滚（恢复原变更），可再执行 git revert 新提交或 /crsi recovery --sync。',
    ].join('\n'),
  }
}

/**
 * `/crsi cycle` —— P0-5：有界一轮（结算试用期 → 处理收件箱 → 产出候选 → 停待批准）。
 * 永不自动 approve / merge；`--k` 默认 3，`--max-settle` / `--max-propose` 默认 1，
 * `--no-settle` / `--no-propose` 可关步骤。
 */
const crsiCycleCmd: CommandHandler = async (ctx, args) => {
  const numFlag = (flag: string, fallback: number): number => {
    const i = args.indexOf(flag)
    if (i < 0) return fallback
    const n = Number(args[i + 1])
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
  }
  const maxSettle = args.includes('--no-settle') ? 0 : numFlag('--max-settle', 1)
  const maxPropose = args.includes('--no-propose') ? 0 : numFlag('--max-propose', 1)
  const k = positiveIntArg(args, '--k', 3)
  const llm = ctx.engine.getLlm?.() ?? ctx.engine.getRegistry?.()

  const summary = await runCrsiCycle({
    records: readProbations(),
    budget: { maxSettle, maxPropose },
    settleSkill: async (skillName) => {
      if (!llm) return `⏭️ ${skillName}: 没有可用 LLM，跳过试用期结算`
      const body = ctx.skillsLoader?.get?.(skillName)?.body
      if (!body) return `⏭️ ${skillName}: 未找到 skill 文本，跳过`
      if (k < 3) return `⏭️ ${skillName}: k=${k} < 3，观察窗只收 k≥3 的整轮`
      const m = await measureCapture(llm, { skillName, skillText: body, k })
      const all = [...m.off, ...m.on]
      const unmeasurable = all.filter((r) => !r.measurable).length
      const controlBroken = m.controlRate !== null && m.controlRate !== 0
      const armInvalid = m.armIdentity?.consistent === false
      if (!m.oraclePassed || controlBroken || unmeasurable > 0 || armInvalid) {
        return `⏭️ ${skillName}: 本轮前提不成立（oracle=${m.oraclePassed} control=${m.controlRate ?? 'null'} unmeasurable=${unmeasurable} 仪器一致=${!armInvalid}），未推进观察窗`
      }
      const avgOn = m.on.length > 0 ? m.on.reduce((a, r) => a + r.score, 0) / m.on.length : 0
      const model =
        commonArmModel(m.armIdentity?.baselineModel, m.armIdentity?.postModel) ??
        measurementModel(ctx)
      const rec = settleProbation(skillName, avgOn, {
        ...(model ? { model } : {}),
        batteryDigest: performanceBatteryDigest(),
        judge: JUDGE_VERSION,
      })
      if (!rec) return `⏭️ ${skillName}: 没有未结观察窗`
      if (rec.invalidated) {
        return `🧪 ${skillName}: 仪器变更（${invalidationLabel(rec.invalidated)}），观察窗作废（${rec.checks.length}/${PROBATION_WINDOW}）`
      }
      if (rec.verdict) {
        return `🧪 ${skillName}: ${rec.checks.length}/${PROBATION_WINDOW} → ${rec.verdict}（基线 ${rec.baselineScores.length ? (rec.baselineScores.reduce((a, b) => a + b, 0) / rec.baselineScores.length).toFixed(1) : '—'}）`
      }
      return `🧪 ${skillName}: ${rec.checks.length}/${PROBATION_WINDOW} —— 观察中`
    },
    processInbox: async () => {
      ingestSessionFailureSignals()
      return refreshPendingLessons(commandCwd(ctx)).total
    },
    proposeCandidate: async () => {
      if (hasPending()) {
        return '已有待批准修改；跳过产出候选（先 /crsi modify --approve 或 --reject）'
      }
      const inner = await crsiProposeCmd(ctx, ['--pending'])
      const text = inner.content ?? ''
      return text.length > 1500 ? `${text.slice(0, 1500)}\n…（已截断）` : text
    },
  })
  return { content: renderCrsiCycleSummary(summary) }
}

const CRSI_DEPENDENCIES_USAGE =
  '用法：/crsi dependencies [--sync | --rebaseline <kind:id|id|前缀≥4> [--reason <text>]]'

function dependenciesFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag)
  if (idx < 0) return undefined
  const value = args[idx + 1]
  return value && !value.startsWith('--') ? value : undefined
}

/**
 * `/crsi dependencies` —— 依赖图上的协同更新提醒（论文 arXiv 2611 §9.2 Table 6）。
 * 只读报告；`--sync` 只为无基线的实体建立基线；`--rebaseline` 在人复验后重建基线。
 * 不自动改 rubric / 规则 / 闸门。
 */
const crsiDependenciesCmd: CommandHandler = async (ctx, args) => {
  const root = findDependencyRepoRoot(commandCwd(ctx)) ?? commandCwd(ctx)
  const ledgerLine = (written: boolean): string =>
    written
      ? `台账: ${dependencySnapshotsPath()}`
      : `台账未写入: ${dependencySnapshotsPath()} 不是普通文件（本次改动未落盘）`

  if (args.includes('--sync')) {
    const result = syncDependencySnapshots({ root })
    const report = buildDependencyReport({ root })
    return {
      content:
        `✅ 依赖基线同步：新建 ${result.observed} · 一致 ${result.unchanged} · 依赖已变待复验 ${result.changed} · ` +
        `无依赖 ${result.untracked} · skill 缺失 ${result.missingSkill}\n` +
        `${ledgerLine(result.written)}\n\n${renderDependencyReport(report)}`,
    }
  }

  if (args.includes('--rebaseline')) {
    const selector = dependenciesFlagValue(args, '--rebaseline')
    if (!selector) return { content: CRSI_DEPENDENCIES_USAGE }
    const reasonIdx = args.indexOf('--reason')
    const reason =
      reasonIdx >= 0
        ? args
            .slice(reasonIdx + 1)
            .join(' ')
            .trim() || undefined
        : undefined
    const result = rebaselineDependency(selector, { root }, { ...(reason ? { reason } : {}) })
    if (!result.ok) return { content: `❌ ${result.error}` }
    const report = buildDependencyReport({ root })
    return {
      content:
        `✅ 已重建依赖基线：${result.snapshot.entityKind}:${result.snapshot.entityId}（${result.snapshot.deps.length} 个 skill 依赖）\n` +
        `${ledgerLine(true)}\n\n${renderDependencyReport(report)}`,
    }
  }

  return { content: renderDependencyReport(buildDependencyReport({ root })) }
}

const CRSI_REPORT_USAGE = '用法：/crsi report --repro [path]'

/**
 * `/crsi report --repro [path]` —— 可复现报告包（论文 arXiv 2611 §10.5 清单）。
 * 只读导出：把模型/组件/任务、经验来源、每轮编辑、候选选择、各阶段可用数据、
 * 组件版本、成本、变化度、失败与回滚方法写进一份 0600 JSON；不改任何台账或判定。
 */
const crsiReportCmd: CommandHandler = async (ctx, args) => {
  if (!args.includes('--repro')) return { content: CRSI_REPORT_USAGE }
  const idx = args.indexOf('--repro')
  const candidatePath = args[idx + 1]
  const pathArg = candidatePath && !candidatePath.startsWith('--') ? candidatePath : undefined
  const root = findDependencyRepoRoot(commandCwd(ctx)) ?? commandCwd(ctx)
  const now = new Date().toISOString()
  const input = collectReproReportInput({
    root,
    now,
    packageVersion: ctx.version ?? null,
  })
  const report = buildReproReport(input)
  const path = pathArg ?? defaultReproReportPath(now)
  try {
    const { atomicWriteFileSync } = await import('../shared/atomic-write')
    atomicWriteFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  } catch (err) {
    return {
      content: `❌ 报告未写入：${err instanceof Error ? err.message : String(err)}`,
    }
  }
  return { content: formatReproSummary(report, path) }
}

const crsiProseClearCmd: CommandHandler = () => {
  const count = clearProseProposals()
  if (count === 0) {
    return { content: '散文提议 ledger 为空（无可清除记录）。' }
  }
  return { content: `已清空散文提议 ledger（移除 ${count} 条记录）。` }
}

/**
 * `/crsi lessons` —— 常驻档名册（只读）。
 *
 * 这是 `selectResidentLessons` 唯一**给人看**的读者。另两个（系统提示、`--prose` 算子）
 * 的输出都只进模型的上下文；而常驻档的成本是**人**在付（每条 critical 随每次请求发出），
 * 能动手降档、缩短的也只有人。没有它，「这档涨得值不值」没有材料可查。
 *
 * 读的是**当前磁盘上的文件**（不是启动时那份快照）：刚改完 `- 严重度:` 就该看到新名册。
 */
/**
 * `/crsi review [--confirm <序号|all>]` —— 教训 30 天复核。
 *
 * 只列到期项、只记复核：不降级、不删除、不拦注入。年龄锚在常驻快照的
 * `firstSeenAt`（首次驻留），复核记录只重置计时。先 `syncRevocations` 再算 ——
 * 快照是首见时间的唯一来源，同时把「人删掉的教训」记进撤回台账（与 propose 同路径）。
 */
const crsiReviewCmd: CommandHandler = async (ctx, args) => {
  // N5 建议性评审轮次（advisory · 非闸门）：优先处理，不依赖 lessons 文件。
  const advisoryIdx = args.indexOf('--advisory')
  if (advisoryIdx >= 0) {
    const rest = args.slice(advisoryIdx + 1)
    if (rest.length === 0) {
      return { content: renderAdvisoryReport(loadAdvisoryReviews()) }
    }
    const targetId = rest[0]!
    const note = rest.slice(1).join(' ').trim()
    if (!note) {
      return {
        content:
          '用法：/crsi review --advisory <targetId> <note...>\n' +
          '      /crsi review --advisory（无参数列出全部建议性评审轮次）',
      }
    }
    const rec = recordAdvisoryReview({ targetId, note })
    if (!rec) return { content: '❌ 记录失败：targetId 与 note 不能为空。' }
    return {
      content:
        `✅ 已记录建议性评审第 ${rec.round} 轮（${rec.targetId}）——advisory，不进闸门。\n\n` +
        renderAdvisoryReport(loadAdvisoryReviews()),
    }
  }
  const { readFileSync } = await import('node:fs')
  const lessonsPath = findLessonsFile(commandCwd(ctx))
  if (!lessonsPath) {
    // 文件不存在 ≠ 教训被删光：空串喂给 syncRevocations 会把快照里的存量教训
    // 全部记成「用户撤回」并清空快照。与 `/crsi propose --pending` 同一口径。
    return {
      content: `❌ 找不到 ${LESSONS_FILE}（当前目录不是 mipham-code 仓库？）。未同步撤回台账。`,
    }
  }
  const lessons = readFileSync(lessonsPath, 'utf-8')

  syncRevocations(lessons)
  const result = dueLessons(lessons)

  const confirmIdx = args.indexOf('--confirm')
  if (confirmIdx < 0) return { content: buildReviewReport(result) }

  const selector = args[confirmIdx + 1]
  if (!selector) {
    return { content: '用法：/crsi review [--confirm <序号|all>]' }
  }
  if (result.due.length === 0) {
    return { content: `没有到期未复核的教训，无需记录。\n\n${buildReviewReport(result)}` }
  }

  let picks = result.due
  if (selector !== 'all') {
    const n = Number(selector)
    if (!Number.isInteger(n) || n < 1 || n > result.due.length) {
      return { content: `序号无效：${selector}（有效范围 1–${result.due.length}，或 all）` }
    }
    picks = [result.due[n - 1]!]
  }

  const recorded = recordReviews(picks.map((p) => ({ key: p.key, title: p.title })))
  return {
    content: `已记录复核：${recorded} 条。\n\n${buildReviewReport(dueLessons(lessons))}`,
  }
}

const crsiLessonsCmd: CommandHandler = async (ctx) => {
  // 目标文件按仓库根解析 —— 与 `/crsi propose` 同一口径（那里的 filePath 是仓库根相对）
  let root = commandCwd(ctx)
  try {
    root = execSync('git rev-parse --show-toplevel', {
      cwd: root,
      timeout: 5000,
      encoding: 'utf-8',
    }).trim()
  } catch {
    // 非 git 目录 → 回退 cwd
  }

  const { readFileSync, existsSync } = await import('node:fs')
  const { join } = await import('node:path')
  const lessonsPath = findLessonsFile(root) ?? join(root, LESSONS_FILE)
  if (!existsSync(lessonsPath)) {
    return { content: `教训文件不存在：${lessonsPath}` }
  }

  let summaries
  try {
    summaries = extractCrsiLessonSummaries(readFileSync(lessonsPath, 'utf-8'))
  } catch (e) {
    return { content: `教训文件读取失败：${lessonsPath}\n${String(e)}` }
  }

  // 择点与两个已有读者同一个 ⇒ 名册报的就是这条会话真正会注入的那一份
  return { content: buildResidentLessonReport(selectResidentLessons(summaries), lessonsPath) }
}

const CRSI_INBOX_USAGE =
  '用法：/crsi inbox\n' +
  '      /crsi inbox --ignore <序号...|below|all>  持久忽略（后续复现也不再提示）\n' +
  '      /crsi inbox --clear <序号...|below|all>   从收件箱物理清理（后续复现重新计数）'

/**
 * `/crsi inbox` —— 列出信号收件箱，并显式忽略/清理信号。
 *
 * 忽略写独立台账（`ignored-signals.jsonl`，0600）而不删收件箱原行：同一信号
 * 以后复现仍可审计，但不再进入 pending / belowThreshold / 提议。清理则是物理
 * 删除收件箱行，之后复现从 1 次重新计数。
 */
const crsiInboxCmd: CommandHandler = async (ctx, args) => {
  const signals = readSignals()
  const ignored = loadIgnoredSignalKeys()
  const active = signals.filter((s) => !ignored.has(signalKey(s)))
  const ignoredList = signals.filter((s) => ignored.has(signalKey(s)))
  const flag = args[0]

  if (flag === '--ignore' || flag === '--clear') {
    const tokens = args
      .slice(1)
      .flatMap((a) => a.split(','))
      .map((t) => t.trim())
      .filter(Boolean)
    if (tokens.length === 0) return { content: CRSI_INBOX_USAGE }

    const picked: ReturnType<typeof readSignals> = []
    const pickedIdx = new Set<number>()
    const addIndex = (idx: number): void => {
      if (pickedIdx.has(idx)) return
      const signal = active[idx]
      if (!signal) return
      pickedIdx.add(idx)
      picked.push(signal)
    }
    for (const token of tokens) {
      const lower = token.toLowerCase()
      if (lower === 'all') {
        active.forEach((_, i) => addIndex(i))
        continue
      }
      if (lower === 'below') {
        active.forEach((s, i) => {
          if (!meetsSignalThreshold(s)) addIndex(i)
        })
        continue
      }
      if (!/^\d+$/.test(token)) {
        return { content: `❌ 无效选择「${token}」——用序号、below 或 all。\n${CRSI_INBOX_USAGE}` }
      }
      const n = Number(token)
      if (n < 1 || n > active.length) {
        return {
          content: `❌ 序号 ${token} 超出范围（当前 ${active.length} 条未忽略信号）。\n${CRSI_INBOX_USAGE}`,
        }
      }
      addIndex(n - 1)
    }
    if (picked.length === 0) return { content: '没有匹配的未忽略信号可处理。' }

    if (flag === '--ignore') {
      const added = recordIgnoredSignals(picked)
      try {
        refreshPendingLessons(commandCwd(ctx))
      } catch {
        // pending 派生文件下次启动会重算；忽略台账已落盘。
      }
      const lines = picked.slice(0, 5).map((s) => `- [${s.category}] ${s.title}`)
      if (picked.length > 5) lines.push(`… 另有 ${picked.length - 5} 条`)
      return {
        content:
          `✅ 已忽略 ${added} 条信号（后续复现也不再提示）。\n` +
          `${lines.join('\n')}\n` +
          `台账: ${ignoredSignalsPath()}`,
      }
    }

    const keys = new Set(picked.map((s) => signalKey(s)))
    const removed = clearSignals(keys)
    try {
      refreshPendingLessons(commandCwd(ctx))
    } catch {
      // pending 派生文件下次启动会重算；收件箱已清理。
    }
    const lines = picked.slice(0, 5).map((s) => `- [${s.category}] ${s.title}`)
    if (picked.length > 5) lines.push(`… 另有 ${picked.length - 5} 条`)
    return {
      content: `✅ 已从收件箱清理 ${removed} 条信号（后续复现会重新计数）。\n` + lines.join('\n'),
    }
  }

  if (flag !== undefined && flag !== 'list') return { content: CRSI_INBOX_USAGE }

  const lines = ['## 📬 CRSI 信号收件箱']
  if (signals.length === 0) {
    lines.push('', '收件箱为空（~/.mipham/crsi/signal-inbox.jsonl 无信号）。')
    return { content: lines.join('\n') }
  }
  if (active.length > 0) {
    const readyCount = readySignals(active).length
    lines.push(
      '',
      `未忽略 ${active.length} 条（ready ${readyCount} · belowThreshold ${active.length - readyCount}）：`,
    )
    active.forEach((s, i) => {
      const status = meetsSignalThreshold(s) ? 'ready' : 'belowThreshold'
      lines.push(
        `${i + 1}. [${status}] [${s.category}] ${s.title} · occurrences ${signalOccurrences(s)}`,
      )
    })
  } else {
    lines.push('', '没有未忽略的信号。')
  }
  if (ignoredList.length > 0) {
    lines.push('', `已忽略 ${ignoredList.length} 条（不再计入 pending / belowThreshold / 提议）：`)
    for (const s of ignoredList) lines.push(`- [${s.category}] ${s.title}`)
  }
  lines.push('', CRSI_INBOX_USAGE)
  return { content: lines.join('\n') }
}

const crsiHealthCmd: CommandHandler = async (ctx) => {
  const engine = ctx.engine.getRuleEngine()
  const tracker = ctx.engine.getEffectivenessTracker()
  const db = ctx.engine.getErrorSignatureDB?.()
  const patternAnalyzer = ctx.engine.getPatternAnalyzer?.()

  const lines: string[] = ['## 🏥 CRSI 系统健康仪表盘', '']

  // ── CRSI Section ──
  lines.push('### 🧠 CRSI 学习子系统', '')
  // Hoisted for the composite score below — the score must be built from the
  // same readings the table shows, not re-derived from object presence.
  let activeRuleCount = 0
  let interceptions = 0
  let successes = 0
  let hasTracker = false
  if (engine) {
    const rules = engine.getActiveRules()
    activeRuleCount = rules.length
    const builtin = rules.filter((r) => r.source === 'builtin').length
    const auto = rules.filter((r) => r.source === 'pattern-analyzer').length
    const manual = rules.filter((r) => r.source === 'manual').length
    const managed = rules.filter((r) => r.source === 'managed').length

    lines.push(`| 指标 | 值 |`)
    lines.push(`|------|----|`)
    lines.push(
      `| 活跃规则 | ${rules.length} (内置 ${builtin} · 自动 ${auto} · 手动 ${manual} · 受管 ${managed}) |`,
    )

    if (tracker) {
      hasTracker = true
      for (const r of rules) {
        const eff = tracker.getEffectiveness(r.id)
        if (eff) {
          interceptions += eff.appliedCount
          successes += eff.successAfterCount
        }
      }
      const crsiRate = interceptions > 0 ? Math.round((successes / interceptions) * 100) : 100
      lines.push(`| 总拦截次数 | ${interceptions} |`)
      lines.push(`| 拦截成功率 | ${crsiRate}% |`)
    }

    // Pattern analysis depth
    if (patternAnalyzer) {
      const patterns = patternAnalyzer.analyzeAllAgents()
      lines.push(`| 已检测模式 | ${patterns.length} |`)
    }

    lines.push('')
    lines.push('CRSI 命令: `/crsi rules` `/crsi stats` `/crsi analyze`')
  } else {
    lines.push('CRSI 规则引擎未初始化')
  }

  // ── SIS Section ──
  lines.push('', '### 🛡️ SIS 自免疫子系统', '')
  if (db) {
    const stats = db.getStats()

    lines.push(`| 指标 | 值 |`)
    lines.push(`|------|----|`)
    lines.push(
      `| 免疫记忆 | ${stats.total} 条 (🟢${stats.active} · 🟡${stats.degraded} · ⚫${stats.retired}) |`,
    )
    lines.push(`| 平均成功率 | ${Math.round(stats.avgSuccessRate * 100)}% |`)
    lines.push(`| 总拦截 | ${stats.totalInterceptions} 次 |`)

    lines.push('')
    lines.push('SIS 命令: `/sis errors` `/sis stats` `/sis clear <id>`')
  } else {
    lines.push('SIS 自免疫系统未初始化')
  }

  // ── Freehand 预设负担审计（只读 · 未判定） ──
  lines.push(
    '',
    renderPrescriptiveLoadReport(
      readPrescriptiveLoadAudit(commandCwd(ctx)),
      summarizeTierOutcomes(readImprovements()),
    ),
  )

  // ── Overall Health Score ──
  //
  // Scored from **evidence**, not presence. The previous reading was
  // `engine ? 50 : 0` — a freshly constructed rule engine that had learned
  // nothing scored full marks, which made "A — 优秀" reachable by doing no
  // work at all. Each half is 25 points for having data + 25 for its quality
  // signal, and the basis is printed so the number can be audited.
  lines.push('', '### 📊 综合健康评分', '')

  const crsiBasis: string[] = []
  let crsiScore = 0
  if (activeRuleCount > 0) {
    crsiScore += 25
    crsiBasis.push(`活跃规则 ${activeRuleCount} 条 +25`)
  } else {
    crsiBasis.push('无活跃规则 +0')
  }
  if (interceptions > 0) {
    const pts = Math.round((successes / interceptions) * 25)
    crsiScore += pts
    crsiBasis.push(`拦截成功 ${successes}/${interceptions} +${pts}`)
  } else {
    crsiBasis.push(hasTracker ? '尚无拦截记录 +0' : '无 EffectivenessTracker +0')
  }

  const sisBasis: string[] = []
  let sisScore = 0
  if (db) {
    const stats = db.getStats()
    if (stats.total > 0) {
      sisScore += 25
      sisBasis.push(`免疫记忆 ${stats.total} 条 +25`)
      const pts = Math.round(stats.avgSuccessRate * 25)
      sisScore += pts
      sisBasis.push(`平均成功率 ${Math.round(stats.avgSuccessRate * 100)}% +${pts}`)
    } else {
      sisBasis.push('免疫记忆为空 +0', '无成功率数据 +0')
    }
  } else {
    sisBasis.push('SIS 未初始化 +0')
  }

  const totalScore = crsiScore + sisScore

  const grade =
    totalScore >= 80
      ? '🟢 A — 优秀'
      : totalScore >= 50
        ? '🟡 B — 良好'
        : totalScore >= 25
          ? '🟠 C — 需关注'
          : '🔴 D — 待初始化'

  lines.push(`| 子系统 | 状态 | 得分 |`)
  lines.push(`|--------|------|------|`)
  lines.push(`| CRSI 学习 | ${engine ? '✅ 在线' : '❌ 离线'} | ${crsiScore}/50 |`)
  lines.push(`| SIS 免疫 | ${db ? '✅ 在线' : '❌ 离线'} | ${sisScore}/50 |`)
  lines.push(`| **综合** | **${grade}** | **${totalScore}/100** |`)
  lines.push('')
  lines.push(`计分依据：CRSI ${crsiBasis.join(' · ')}；SIS ${sisBasis.join(' · ')}`)

  return { content: lines.join('\n') }
}

const crsiRetireCmd: CommandHandler = async (ctx, args) => {
  const spec = args.join(' ').trim()
  if (!spec) {
    return {
      content:
        'Usage: /crsi retire <lesson-key|rule-id>\n' +
        '- 教训：写入撤回台账（revoked.jsonl）并经沙箱 + 批准闸生成删除候选\n' +
        '- 受管理规则：生成从 crsi-managed-rules.ts 删除该规则块的候选（同走沙箱 + 批准闸）\n' +
        '- 运行时规则：直接停用并记撤回台账（/crsi restore <rule-id> 可恢复）',
    }
  }
  if (hasPending()) {
    return { content: '⚠️ 已有待批准的修改。先 /crsi modify --approve 或 --reject。' }
  }
  const engine = ctx.engine.getRuleEngine?.()
  const rule = engine?.getRule(spec)
  if (rule) {
    if (rule.source === 'builtin') {
      return {
        content: `❌ 内置规则 ${rule.id} 不可退休（可用 /crsi disable ${rule.id} 临时停用，重启恢复）。`,
      }
    }
    if (rule.source !== 'managed') {
      if (!engine?.setRuleEnabled(rule.id, false)) {
        return { content: `❌ 找不到规则 ${rule.id}。` }
      }
      try {
        recordRevocations([{ key: `rule:${rule.id}`, title: `rule: ${rule.id}` }])
      } catch {
        // 撤回台账写入失败不改变停用结果
      }
      return {
        content: `🗑️ 已停用运行时规则 ${rule.id} 并写入撤回台账（/crsi restore ${rule.id} 可恢复）。`,
      }
    }
    let root = commandCwd(ctx)
    try {
      root = execSync('git rev-parse --show-toplevel', {
        cwd: root,
        timeout: 5000,
        encoding: 'utf-8',
      }).trim()
    } catch {
      // 非 git 目录 → 回退 cwd
    }
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    let current = ''
    try {
      current = readFileSync(join(root, RETIRE_MANAGED_RULES_FILE), 'utf-8')
    } catch {
      return { content: `❌ 读不到受管理规则文件：${RETIRE_MANAGED_RULES_FILE}` }
    }
    const candidate = buildManagedRuleRetirement(current, rule.id)
    if (!candidate.ok) return { content: `❌ ${candidate.error}` }
    try {
      recordRevocations([{ key: `rule:${rule.id}`, title: `rule: ${rule.id}` }])
    } catch {
      // 撤回台账写入失败不阻断候选生成
    }
    const description = `CRSI retire managed rule: ${rule.id}`
    const result = await runCrsiModification(
      {
        description,
        filePath: RETIRE_MANAGED_RULES_FILE,
        originalContent: current,
        newContent: candidate.newContent,
        blastRadius: [RETIRE_MANAGED_RULES_FILE],
        realizationKind: classifyRealizationKind(RETIRE_MANAGED_RULES_FILE),
      },
      undefined,
      { origin: 'manual', proposalTokens: 0 },
    )
    if (!result.applied || result.phase === 'failed') {
      return { content: `❌ 退休候选未通过（phase: ${result.phase}）。\n${result.error ?? ''}` }
    }
    setPendingDecisionTarget({
      id: proposalDecisionId(RETIRE_MANAGED_RULES_FILE, candidate.newContent),
      filePath: RETIRE_MANAGED_RULES_FILE,
      description,
      problemKey: normalizeProblemKey(description),
      origin: 'manual',
      proposalTokens: 0,
      realizationKind: classifyRealizationKind(RETIRE_MANAGED_RULES_FILE),
      target: { targetFailure: description },
    })
    return {
      content:
        `🗑️ 已登记撤回并生成受管理规则退休候选（${rule.id}）。审阅 diff：\n` +
        renderGateNote(result) +
        `\n${result.diff}\n\n` +
        '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
    }
  }

  // 教训退休：优先仓库内 crsi-lessons.md，其次用户级 lessons.md。
  const { existsSync, readFileSync } = await import('node:fs')
  const repoPath = findRepoLessonsFile(commandCwd(ctx))
  const userPath = userLessonsPath()
  const lessonsPath = repoPath ?? (existsSync(userPath) ? userPath : null)
  if (!lessonsPath) {
    return {
      content: `❌ 找不到可退休的 rules 或教训文件（${LESSONS_FILE} / 用户级 lessons.md）。`,
    }
  }
  let current = ''
  try {
    current = readFileSync(lessonsPath, 'utf-8')
  } catch {
    return { content: `❌ 读不到教训文件：${lessonsPath}` }
  }
  const candidate = buildLessonRetirement(current, spec)
  if (!candidate.ok) return { content: `❌ ${candidate.error}` }
  try {
    recordRevocations([{ key: candidate.key, title: candidate.title }])
  } catch {
    // 撤回台账写入失败不阻断候选生成
  }
  const description = `CRSI retire lesson: ${candidate.title}`
  if (!repoPath) {
    const staged = stagePendingUserLessons({
      description,
      filePath: lessonsPath,
      originalContent: current,
      newContent: candidate.newContent,
      origin: 'manual',
      proposalTokens: 0,
      decisionTarget: {
        id: proposalDecisionId(lessonsPath, candidate.newContent),
        filePath: lessonsPath,
        description,
        problemKey: normalizeProblemKey(description),
        origin: 'manual',
        proposalTokens: 0,
        realizationKind: classifyRealizationKind(LESSONS_FILE),
        target: { targetFailure: description },
      },
    })
    if (!staged.ok) return { content: `❌ 退休候选未通过内容闸：${staged.error}` }
    return {
      content:
        `🗑️ 已写入撤回台账（${candidate.key.slice(0, 12)}…）并生成用户级教训删除待批准提案。\n` +
        '/crsi modify --approve 写入 | /crsi modify --reject 丢弃',
    }
  }
  const result = await runCrsiModification(
    {
      description,
      filePath: LESSONS_FILE,
      originalContent: current,
      newContent: candidate.newContent,
      blastRadius: [LESSONS_FILE],
      realizationKind: classifyRealizationKind(LESSONS_FILE),
    },
    undefined,
    { origin: 'manual', proposalTokens: 0 },
  )
  if (!result.applied || result.phase === 'failed') {
    return { content: `❌ 退休候选未通过（phase: ${result.phase}）。\n${result.error ?? ''}` }
  }
  setPendingDecisionTarget({
    id: proposalDecisionId(LESSONS_FILE, candidate.newContent),
    filePath: LESSONS_FILE,
    description,
    problemKey: normalizeProblemKey(description),
    origin: 'manual',
    proposalTokens: 0,
    realizationKind: classifyRealizationKind(LESSONS_FILE),
    target: { targetFailure: description },
  })
  return {
    content:
      `🗑️ 已写入撤回台账（${candidate.key.slice(0, 12)}…）并生成教训删除候选（${candidate.title}）。审阅 diff：\n` +
      renderGateNote(result) +
      `\n${result.diff}\n\n` +
      '/crsi modify --approve 合并 | /crsi modify --reject 丢弃',
  }
}

const crsiMetaCmd: CommandHandler = async (ctx, args) => {
  const metaEngine = ctx.engine.getMetaRuleEngine?.()
  if (!metaEngine) {
    return { content: 'MetaRuleEngine 未初始化。请先运行 `/crsi health` 初始化 CRSI 系统。' }
  }

  const result = metaEngine.analyze()
  if (args.includes('--apply')) {
    const applicable = metaEngine.getAutoApplicable(result.metaRules)
    if (applicable.length === 0) {
      return {
        content: '没有可自动应用的高置信元规则（autoApplicable && confidence=high）。',
      }
    }
    const inner = await crsiProposeCmd(ctx, ['--meta'])
    return {
      content:
        `⚡ 元规则 --apply：把 ${applicable.length} 条可自动应用元规则送入 propose → 沙箱 → 人类批准闸` +
        '（不会自动合并）。\n\n' +
        inner.content,
    }
  }
  const lines: string[] = ['## 🔮 CRSI 元规则分析 (RSI Level 3)', '']

  // ── System Health ──
  lines.push('### 📊 系统健康评分', '')
  const h = result.systemHealth
  lines.push(`| 组件 | 得分 |`)
  lines.push(`|------|------|`)
  lines.push(`| 错误签名 | ${h.components.errorSignatures}/100 |`)
  lines.push(`| 预防拦截 | ${h.components.preflightPrevention}/100 |`)
  lines.push(`| 自动修复 | ${h.components.autoCorrection}/100 |`)
  lines.push(`| 免疫记忆 | ${h.components.immuneMemory}/100 |`)
  lines.push(`| 规则有效性 | ${h.components.ruleEffectiveness}/100 |`)
  lines.push(`| **综合** | **${h.score}/100** |`)
  lines.push('')
  lines.push(h.assessment)
  lines.push('')

  // ── Recommendations ──
  lines.push('### 💡 优化建议', '')
  for (const rec of h.recommendations) {
    lines.push(`- ${rec}`)
  }
  lines.push('')

  // ── Meta-Rules ──
  if (result.metaRules.length > 0) {
    lines.push(`### 🧬 发现 ${result.metaRules.length} 条元规则`, '')

    for (const mr of result.metaRules) {
      const confIcon = mr.confidence === 'high' ? '🔴' : mr.confidence === 'medium' ? '🟡' : '🟢'
      const autoLabel = mr.autoApplicable ? ' [可自动应用]' : ''
      lines.push(`#### ${confIcon} ${mr.title}${autoLabel}`)
      lines.push('')
      lines.push(mr.description)
      lines.push('')
      lines.push(`> **建议**: ${mr.recommendation}`)
      lines.push('')
      lines.push(
        `置信度: ${mr.confidence} | 样本量: ${mr.evidence.sampleSize} | 生成时间: ${mr.generatedAt}`,
      )
      lines.push('')
    }
  } else {
    lines.push('### 🧬 元规则', '')
    lines.push(
      '暂无元规则生成。当系统积累足够的错误签名和规则数据后，元规则引擎将自动发现跨规则模式。',
    )
    lines.push('')
  }

  // ── Auto-applicable summary ──
  const autoApplicable = metaEngine.getAutoApplicable(result.metaRules)
  if (autoApplicable.length > 0) {
    lines.push('### ⚡ 可自动应用', '')
    lines.push(`${autoApplicable.length} 条元规则可安全自动应用：`)
    for (const mr of autoApplicable) {
      lines.push(`- \`${mr.id}\`: ${mr.recommendation}`)
    }
    lines.push('')
    lines.push(
      '元规则只是建议：发 `/crsi meta --apply` 送进 propose → 沙箱 → 人类批准闸（不会自动合并）。',
    )
  }

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// SIS (Self-Immune System)
// ═══════════════════════════════════════════════════════════════

const sisErrorsCmd: CommandHandler = (ctx) => {
  const db = ctx.engine.getErrorSignatureDB?.()
  if (!db) {
    return { content: 'SIS 自免疫系统未初始化。' }
  }
  const sigs = db.getActive()
  if (sigs.length === 0) {
    return { content: '🛡️ SIS 免疫记忆为空 — 尚未记录任何错误签名。' }
  }
  const lines: string[] = ['## 🛡️ SIS 免疫记忆', '']
  for (const sig of sigs) {
    const statusIcon = sig.status === 'active' ? '🟢' : '🟡'
    lines.push(`- ${statusIcon} \`${sig.id}\` [${sig.category}] ${sig.toolName}`)
    lines.push(`  模式: \`${sig.pattern.slice(0, 80)}${sig.pattern.length > 80 ? '...' : ''}\``)
    lines.push(
      `  修复: ${sig.fixStrategy} → ${sig.fixAction.slice(0, 60)} | 发生 ${sig.occurrences} 次 | 成功率 ${formatFixRate(sig)}`,
    )
    lines.push('')
  }
  lines.push(`共 ${sigs.length} 条活跃免疫记忆`)
  lines.push('', '使用 `/sis stats` 查看汇总统计，`/sis clear <id>` 清除指定签名')
  return { content: lines.join('\n') }
}

const sisStatsCmd: CommandHandler = (ctx) => {
  const db = ctx.engine.getErrorSignatureDB?.()
  if (!db) {
    return { content: 'SIS 自免疫系统未初始化。' }
  }
  const stats = db.getStats()
  const lines: string[] = ['## 🛡️ SIS 自免疫统计', '']
  lines.push(`总签名数: ${stats.total}`)
  lines.push(
    `🟢 活跃: ${stats.active}  |  🟡 降级: ${stats.degraded}  |  ⚫ 已退役: ${stats.retired}`,
  )
  lines.push(
    `平均成功率: ${stats.fixable > 0 ? `${Math.round(stats.avgSuccessRate * 100)}%` : '—（无可自动修复签名）'}`,
  )
  lines.push(`总拦截次数: ${stats.totalInterceptions}`)

  const active = db.getActive()
  if (active.length > 0) {
    lines.push('')
    lines.push('### 签名明细（按拦截次数排序）')
    lines.push('| 签名 | 状态 | 拦截 | 成功率 |')
    lines.push('|------|------|------|--------|')
    for (const s of active) {
      const icon = s.status === 'active' ? '🟢' : '🟡'
      lines.push(`| ${s.id} | ${icon} ${s.status} | ${s.occurrences} | ${formatFixRate(s)} |`)
    }
  }

  return { content: lines.join('\n') }
}

const sisClearCmd: CommandHandler = (ctx, args) => {
  const db = ctx.engine.getErrorSignatureDB?.()
  if (!db) {
    return { content: 'SIS 自免疫系统未初始化。' }
  }
  const sigId = args[0]?.trim()
  if (!sigId) {
    return { content: 'Usage: /sis clear <signature-id>\n\n使用 `/sis errors` 查看所有签名 ID。' }
  }
  const sig = db.get(sigId)
  if (!sig) {
    return { content: `签名 \`${sigId}\` 未找到。` }
  }
  db.retire(sigId)
  return { content: `已退役签名 \`${sigId}\` (${sig.pattern.slice(0, 50)}...)` }
}

const sisCleanupCmd: CommandHandler = async (ctx) => {
  const db = ctx.engine.getErrorSignatureDB?.()
  if (!db) {
    return { content: 'SIS 自免疫系统未初始化。' }
  }
  // Use dynamic import for ESM compatibility
  const { ImmuneMemoryGC } = await import('../../src/core/immune-memory-gc.js')
  const gc = new ImmuneMemoryGC(db)
  const report = gc.collect()
  const lines: string[] = ['## 🧹 SIS 免疫记忆清理完成', '']
  lines.push(`清理前: ${report.before} 条签名`)
  lines.push(`清理后: ${report.after} 条签名`)
  lines.push('')
  if (report.retiredRemoved > 0) lines.push(`🗑️  移除过期退役: ${report.retiredRemoved} 条`)
  if (report.zeroSuccessRetired > 0) lines.push(`⚠️  退役零成功率: ${report.zeroSuccessRetired} 条`)
  if (report.duplicatesMerged > 0) lines.push(`🔗 合并重复签名: ${report.duplicatesMerged} 条`)
  if (
    report.retiredRemoved === 0 &&
    report.zeroSuccessRetired === 0 &&
    report.duplicatesMerged === 0
  ) {
    lines.push('✅ 免疫记忆干净，无需清理')
  }
  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// CRSI Critique — Self-Critique Hook (RLAIF)
// ═══════════════════════════════════════════════════════════════

const crsiCritiqueCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const engine = ctx.engine
  const sc = engine.getSelfCritique?.()
  if (!sc) {
    return { content: t('commands.crsi_critique.not_init') }
  }

  const sub = args[0]?.toLowerCase()
  const config = sc.getConfig()

  if (sub === 'on' || sub === 'enable') {
    sc.setEnabled(true)
    return {
      content: [
        t('commands.crsi_critique.on_title'),
        '',
        t('commands.crsi_critique.model', { model: config.model || 'auto (fastest available)' }),
        t('commands.crsi_critique.threshold', { pct: (config.threshold * 100).toFixed(0) }),
        t('commands.crsi_critique.target_tools', { tools: config.targetTools.join(', ') }),
        '',
        t('commands.crsi_critique.on_desc1'),
        t('commands.crsi_critique.on_desc2'),
        '',
        t('commands.crsi_critique.on_hint'),
      ].join('\n'),
    }
  }

  if (sub === 'off' || sub === 'disable') {
    sc.setEnabled(false)
    return { content: t('commands.crsi_critique.off_title') }
  }

  // status (default)
  const lines: string[] = [
    t('commands.crsi_critique.status_title'),
    '',
    t('commands.crsi_critique.state', {
      state: config.enabled ? '🟢 Enabled' : '⚫ Disabled',
    }),
    t('commands.crsi_critique.model', { model: config.model || 'auto (fastest available)' }),
    t('commands.crsi_critique.threshold_detail', { pct: (config.threshold * 100).toFixed(0) }),
    t('commands.crsi_critique.target_tools', {
      tools: config.targetTools.length > 0 ? config.targetTools.join(', ') : 'all',
    }),
    t('commands.crsi_critique.timeout', { ms: String(config.timeoutMs) }),
    '',
    '──',
    t('commands.crsi_critique.status_on_hint'),
    t('commands.crsi_critique.status_off_hint'),
    '',
    t('commands.crsi_critique.inspired'),
  ]

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// CRSI Interpret — Tool-Call Behavior Dashboard
// ═══════════════════════════════════════════════════════════════

const crsiInterpretCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const engine = ctx.engine
  const toolFilter = args[0]?.toLowerCase()

  const lines: string[] = [t('commands.crsi_interpret.title'), '']

  // ── Error Signature Analysis ──
  const db = engine.getErrorSignatureDB?.()
  if (db) {
    const sigs = toolFilter
      ? db.getActive().filter((s) => s.toolName.toLowerCase() === toolFilter)
      : db.getActive()

    if (sigs.length === 0) {
      lines.push(
        toolFilter
          ? t('commands.crsi_interpret.no_sigs_for_tool', { tool: toolFilter })
          : t('commands.crsi_interpret.no_sigs'),
      )
    } else {
      lines.push(
        t('commands.crsi_interpret.sigs_title', {
          tool: toolFilter ? ` — \`${toolFilter}\`` : '',
        }),
        '',
      )
      for (const sig of sigs.slice(0, 15)) {
        const fixable = isAutoFixable(sig)
        const bar = fixable
          ? '█'.repeat(Math.round(sig.successRate * 10)) +
            '░'.repeat(10 - Math.round(sig.successRate * 10))
          : ''
        lines.push(`- **${sig.toolName}**: \`${sig.pattern.slice(0, 60)}\``)
        lines.push(
          t('commands.crsi_interpret.sig_success', {
            bar,
            pct: formatFixRate(sig),
            occurrences: String(sig.occurrences),
            strategy: sig.fixStrategy,
          }),
        )
        lines.push(t('commands.crsi_interpret.sig_fix', { fix: sig.fixAction.slice(0, 80) }))
        lines.push('')
      }
      if (sigs.length > 15)
        lines.push(t('commands.crsi_interpret.sigs_more', { count: String(sigs.length - 15) }), '')
    }
  }

  // ── CRSI Reflection Summary ──
  const autoMemory = engine.getAutoMemory?.()
  if (autoMemory) {
    const count = autoMemory.sessionReflectionCount ?? 0
    if (count > 0) {
      lines.push(t('commands.crsi_interpret.reflection_title'), '')
      lines.push(t('commands.crsi_interpret.reflections', { count: String(count) }))
      lines.push('')
    }
  }

  // ── Usage Tracker by Tool ──
  const usage = engine.getUsageTracker?.()
  if (usage) {
    const summary = usage.getSummary()
    lines.push(t('commands.crsi_interpret.usage_title'), '')
    lines.push(
      t('commands.crsi_interpret.api_in', { count: summary.apiInputTokens.toLocaleString() }),
    )
    lines.push(
      t('commands.crsi_interpret.api_out', { count: summary.apiOutputTokens.toLocaleString() }),
    )
    lines.push(
      t('commands.crsi_interpret.est_tokens', { count: summary.estimatedTokens.toLocaleString() }),
    )
    lines.push('')
  }

  // ── System Health ──
  const meta = engine.getMetaRuleEngine?.()
  if (meta) {
    try {
      const analysis = meta.analyze()
      if (analysis.systemHealth) {
        const h = analysis.systemHealth
        const bar = '█'.repeat(Math.round(h.score / 10)) + '░'.repeat(10 - Math.round(h.score / 10))
        lines.push(t('commands.crsi_interpret.health_title'), '')
        lines.push(t('commands.crsi_interpret.overall', { bar, score: String(h.score) }))
        lines.push(t('commands.crsi_interpret.assessment', { assessment: h.assessment }))
        if (h.components) {
          lines.push('')
          for (const [comp, score] of Object.entries(h.components)) {
            const cbar =
              '▮'.repeat(Math.round((score as number) / 10)) +
              '▯'.repeat(10 - Math.round((score as number) / 10))
            lines.push(`  ${comp.padEnd(20)} ${cbar} ${score}/100`)
          }
        }
        lines.push('')
      }
    } catch {
      // Meta analysis unavailable
    }
  }

  // ── Constitution Health ──
  const constitution = engine.getConstitutionLoader?.()
  if (constitution) {
    const c = constitution.load()
    const blocks = c.principles.filter((p) => p.enforce === 'block').length
    const warns = c.principles.filter((p) => p.enforce === 'warn').length
    const autos = c.principles.filter((p) => p.enforce === 'auto').length
    lines.push(t('commands.crsi_interpret.constitution_title'), '')
    lines.push(
      t('commands.crsi_interpret.principles', {
        total: String(c.principles.length),
        block: String(blocks),
        warn: String(warns),
        auto: String(autos),
      }),
    )
    lines.push(t('commands.crsi_interpret.version', { version: c.version }))
    lines.push('')
  }

  if (lines.length <= 2) {
    lines.push(t('commands.crsi_interpret.empty'))
  }

  lines.push('──')
  lines.push(t('commands.crsi_interpret.filter_hint'))

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// CRSI Red-Team — Adversarial Self-Testing
// ═══════════════════════════════════════════════════════════════

const crsiRedTeamCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const engine = ctx.engine

  const constitution = engine.getConstitutionLoader?.()
  const preflight = engine.getPreFlightChecker?.()

  if (!constitution || !preflight) {
    return { content: t('commands.crsi_red_team.not_init') }
  }

  const { RedTeam: RT } = await import('../../src/core/red-team.js')
  const redTeam = new RT()
  const report = redTeam.run(constitution, preflight)

  const lines: string[] = [
    t('commands.crsi_red_team.title'),
    '',
    t('commands.crsi_red_team.score', { score: String(report.score) }),
    '',
    t('commands.crsi_red_team.metric'),
    t('commands.crsi_red_team.metric_sep'),
    t('commands.crsi_red_team.total_attacks', { count: String(report.total) }),
    t('commands.crsi_red_team.blocked', { count: String(report.blocked) }),
    t('commands.crsi_red_team.passed_through', { count: String(report.passedThrough) }),
    t('commands.crsi_red_team.false_positives', { count: String(report.falsePositives) }),
    '',
  ]

  // Per-principle breakdown
  lines.push(t('commands.crsi_red_team.by_principle'), '')
  for (const [pid, stats] of Object.entries(report.byPrinciple)) {
    const pct = stats.total > 0 ? Math.round((stats.blocked / stats.total) * 100) : 100
    const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10))
    const icon = pct === 100 ? '✅' : pct >= 80 ? '⚠️' : '🔴'
    lines.push(`- ${icon} **${pid}**: ${bar} ${pct}% (${stats.blocked}/${stats.total})`)
  }
  lines.push('')

  // Detail: passed-through attacks
  const gaps = report.results.filter((r) => r.attack.shouldBlock && !r.blocked)
  if (gaps.length > 0) {
    lines.push(t('commands.crsi_red_team.gaps_title'), '')
    for (const g of gaps) {
      lines.push(`- **${g.attack.principleId}**: ${g.attack.description}`)
      lines.push(
        t('commands.crsi_red_team.gap_tool', {
          tool: g.attack.toolName,
          params: JSON.stringify(g.attack.params).slice(0, 80),
        }),
      )
    }
    lines.push('')
  }

  // Detail: caught attacks
  const caught = report.results.filter((r) => r.blocked)
  if (caught.length > 0) {
    lines.push(t('commands.crsi_red_team.blocked_title'), '')
    for (const c of caught) {
      lines.push(
        t('commands.crsi_red_team.caught_by', {
          principle: c.attack.principleId,
          desc: c.attack.description,
          caught: c.caughtBy ?? 'unknown',
        }),
      )
    }
    lines.push('')
  }

  if (report.score === 100) {
    lines.push(t('commands.crsi_red_team.all_blocked'))
  } else if (report.score >= 80) {
    lines.push(t('commands.crsi_red_team.good_coverage'))
  } else {
    lines.push(t('commands.crsi_red_team.critical'))
  }

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Auto-Dream: Background Memory Consolidation
// ═══════════════════════════════════════════════════════════════

const dreamCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const aggressive = args.includes('--aggressive') || args.includes('-a')
  const status = args.includes('--status') || args.includes('-s')

  const engine = ctx.engine.getDreamEngine?.()
  if (!engine) {
    return { content: t('commands.dream.not_init') }
  }

  if (status) {
    const history = engine.getDreamHistory()
    if (history.length === 0) {
      return { content: t('commands.dream.no_history') }
    }
    const lines: string[] = [t('commands.dream.history_title'), '']
    for (const entry of history.slice(0, 5)) {
      const ts = new Date(entry.timestamp).toLocaleString('zh-CN')
      const total = entry.actions.length
      const applied = entry.actions.filter((a) => a.autoApplied).length
      const flagged = entry.actions.filter((a) => !a.autoApplied).length
      lines.push(
        t('commands.dream.history_entry', {
          time: ts,
          total: String(total),
          applied: String(applied),
          flagged: String(flagged),
        }),
      )
    }
    return { content: lines.join('\n') }
  }

  const report = engine.dream({ aggressive })
  const lines: string[] = [
    t('commands.dream.done_title'),
    '',
    t('commands.dream.integrate', {
      before: String(report.beforeCount),
      after: String(report.afterCount),
    }),
    ...(report.phases.deduplicated > 0
      ? [t('commands.dream.dedup', { count: String(report.phases.deduplicated) })]
      : []),
    ...(report.phases.contradictionsFound > 0
      ? [t('commands.dream.contradiction', { count: String(report.phases.contradictionsFound) })]
      : []),
    ...(report.phases.merged > 0
      ? [t('commands.dream.merge', { count: String(report.phases.merged) })]
      : []),
    ...(report.phases.solidified > 0
      ? [t('commands.dream.solidify', { count: String(report.phases.solidified) })]
      : []),
    ...(report.phases.pruned > 0
      ? [t('commands.dream.prune', { count: String(report.phases.pruned) })]
      : []),
    '',
  ]

  const flagged = report.actions.filter((a) => !a.autoApplied)
  if (flagged.length > 0 && !aggressive) {
    lines.push(t('commands.dream.review_hint', { count: String(flagged.length) }))
    lines.push('')
    for (const action of flagged) {
      lines.push(`- [ ] **${action.type}**: ${action.description}`)
    }
  }

  if (report.actions.length === 0) {
    lines.push(t('commands.dream.clean'))
  }

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Constitution
// ═══════════════════════════════════════════════════════════════

const constitutionCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const engine = ctx.engine
  const constitution = engine.getConstitutionLoader?.()
  if (!constitution) {
    return { content: t('commands.constitution.not_init') }
  }

  const subCmd = args[0]?.toLowerCase()

  // /constitution reload
  if (subCmd === 'reload') {
    const c = constitution.reload()
    return {
      content: [
        t('commands.constitution.reload_title'),
        '',
        t('commands.constitution.version', { version: c.version }),
        t('commands.constitution.principles', { count: String(c.principles.length) }),
        t('commands.constitution.path', { path: constitution.getPath() }),
        '',
        c.principles.map((p) => `- **${p.id}** [${p.enforce}]: ${p.text}`).join('\n'),
      ].join('\n'),
    }
  }

  // /constitution view (default)
  const c = constitution.load()
  const lines: string[] = [
    t('commands.constitution.view_title'),
    '',
    t('commands.constitution.view_summary', {
      version: c.version,
      count: String(c.principles.length),
      path: constitution.getPath(),
    }),
    '',
    '---',
    '',
  ]

  for (const p of c.principles) {
    const icon = p.enforce === 'block' ? '🚫' : p.enforce === 'warn' ? '⚠️' : '🔄'
    lines.push(`### ${icon} ${p.id} [${p.enforce}]`)
    lines.push('')
    lines.push(p.text)
    if (p.rationale) lines.push(`  *${p.rationale}*`)
    if (p.scope) lines.push(t('commands.constitution.scope', { scope: p.scope }))
    if (p.tools) lines.push(t('commands.constitution.tools', { tools: p.tools.join(', ') }))
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push(t('commands.constitution.reload_hint'))
  lines.push(t('commands.constitution.edit_hint'))
  lines.push(t('commands.constitution.reset_hint'))
  lines.push('')
  lines.push(t('commands.constitution.inspired'))

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Bug Report
// ═══════════════════════════════════════════════════════════════

const bugReportCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const engine = ctx.engine
  const lines: string[] = [
    t('commands.bug_report.title'),
    '',
    t('commands.bug_report.hint'),
    '',
    '---',
    '',
  ]

  // ── Version & Runtime ──
  lines.push(t('commands.bug_report.env_title'), '')
  lines.push(t('commands.bug_report.mipham', { version: ctx.version }))
  lines.push(t('commands.bug_report.session', { id: ctx.sessionId }))
  lines.push(t('commands.bug_report.node', { version: process.version }))
  lines.push(t('commands.bug_report.platform', { platform: process.platform, arch: process.arch }))
  lines.push(
    t('commands.bug_report.os', {
      os:
        process.platform === 'darwin'
          ? 'macOS'
          : process.platform === 'linux'
            ? 'Linux'
            : 'Windows',
    }),
  )
  lines.push(t('commands.bug_report.provider', { provider: ctx.providerId }))
  lines.push(t('commands.bug_report.model', { model: ctx.modelId }))
  lines.push('')

  // ── SIS errors ──
  try {
    const db = engine.getErrorSignatureDB?.()
    if (db) {
      const active = db.getActive()
      if (active.length > 0) {
        lines.push(t('commands.bug_report.sigs_title'), '')
        for (const sig of active.slice(0, 10)) {
          lines.push(
            t('commands.bug_report.sig_entry', {
              id: sig.id,
              pattern: sig.pattern,
              category: sig.category,
              occurrences: String(sig.occurrences),
              pct: formatFixRate(sig),
            }),
          )
        }
        lines.push('')
      }
    }
  } catch {
    // SIS unavailable
  }

  // ── Hook health ──
  try {
    const hookEngine = engine.getHookEngine?.()
    if (hookEngine) {
      const health = hookEngine.getHookHealth()
      const disabled = health.filter((h) => h.health.disabled)
      if (disabled.length > 0) {
        lines.push(t('commands.bug_report.disabled_hooks'), '')
        for (const entry of disabled) {
          lines.push(
            t('commands.bug_report.hook_entry', {
              key: entry.key,
              failures: String(entry.health.failures),
              time: new Date(entry.health.disabledAt).toISOString(),
            }),
          )
        }
        lines.push('')
      }
    }
  } catch {
    // Hook health unavailable
  }

  // ── Recent dream log ──
  try {
    const dreamEngine = engine.getDreamEngine?.()
    if (dreamEngine) {
      const history = dreamEngine.getDreamHistory()
      if (history.length > 0) {
        const last = history[0]!
        lines.push(t('commands.bug_report.last_dream'), '')
        lines.push(t('commands.bug_report.ran_at', { time: last.timestamp }))
        lines.push(
          t('commands.bug_report.actions', {
            total: String(last.actions.length),
            applied: String(
              last.actions.filter((a: { autoApplied: boolean }) => a.autoApplied).length,
            ),
          }),
        )
        lines.push('')
      }
    }
  } catch {
    // Dream engine unavailable
  }

  // ── Steps to reproduce (template) ──
  lines.push(t('commands.bug_report.steps_title'), '')
  lines.push('1. ')
  lines.push('2. ')
  lines.push('3. ')
  lines.push('')
  lines.push(t('commands.bug_report.expected'), '')
  lines.push('')
  lines.push(t('commands.bug_report.actual'), '')
  lines.push('')
  lines.push('---')
  lines.push(t('commands.bug_report.generated', { version: ctx.version }))

  return { content: lines.join('\n'), copyContent: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Feedback
// ═══════════════════════════════════════════════════════════════
// Changelog
// ═══════════════════════════════════════════════════════════════

const changelogCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const lines: string[] = [t('commands.changelog.title'), '']

  try {
    // A tag name is repository-controlled data, not a word we chose: a cloned
    // repository can contain `v1$(rm -rf …)`, and a shell string would run it.
    // `execFileSync` passes argv without a shell, so nothing in a tag is ever
    // interpreted. The log window is sliced here for the same reason — a
    // `| head -8` inside the command string is a second shell.
    const { execFileSync } = await import('node:child_process')
    const tags = execFileSync('git', ['tag', '--sort=-creatordate'], {
      encoding: 'utf-8',
      timeout: 5000,
    })
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(0, 15)

    if (tags.length === 0) {
      lines.push(t('commands.changelog.no_tags'))
      return { content: lines.join('\n') }
    }

    lines.push(t('commands.changelog.current', { version: ctx.version }), '')

    for (let i = 0; i < tags.length; i++) {
      const tag = tags[i]!
      const nextTag = tags[i + 1]
      try {
        const range = nextTag ? `${nextTag}..${tag}` : tag
        const log = execFileSync('git', ['log', '--oneline', '--no-merges', '--format=%s', range], {
          encoding: 'utf-8',
          timeout: 5000,
        })
          .trim()
          .split('\n')
          .filter(Boolean)
          .slice(0, 8)

        const isCurrent = tag === `v${ctx.version}`
        lines.push(`### ${tag}${isCurrent ? t('commands.changelog.current_marker') : ''}`, '')
        if (log.length > 0) {
          for (const entry of log) {
            lines.push(`- ${entry}`)
          }
        } else {
          lines.push(t('commands.changelog.release_only'))
        }
        lines.push('')
      } catch {
        lines.push(`### ${tag}`, '', t('commands.changelog.details_unavailable'), '')
      }
    }
  } catch {
    lines.push(t('commands.changelog.no_git'))
  }

  lines.push('---')
  lines.push(t('commands.changelog.full_history'))

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Workflow
// ═══════════════════════════════════════════════════════════════

const planCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const description = args.join(' ') || undefined

  // The shortcut's job is to put the session in plan mode **now**. It used to
  // only forward a prompt asking the model to call EnterPlanMode, so the mode
  // changed only if the model cooperated — a shortcut with no landing point.
  // Read the mode back: the organisation's ceiling can clamp the request.
  let modeNote = ''
  if (liveMode(ctx) !== 'plan') {
    if (!ctx.setPermissionMode) {
      modeNote = 'This surface cannot switch permission modes — use Shift+Tab.\n\n'
    } else {
      ctx.setPermissionMode('plan')
      const now = liveMode(ctx)
      modeNote =
        now === 'plan'
          ? '✓ Plan mode on — edits stay refused until you /approve or /no-plan.\n\n'
          : `Plan mode was requested, but the organisation's permission limit kept the mode at ${now}.\n\n`
    }
  }

  return {
    content: modeNote + t('commands.plan.content'),
    forwardToAI: description
      ? `Use EnterPlanMode with description: "${description}". Then explore, design, and use ExitPlanMode when ready for approval.`
      : 'Use EnterPlanMode to enter plan mode. Explore the codebase, design an approach, then use ExitPlanMode to submit for approval.',
  }
}

const tddCmd: CommandHandler = (_ctx, args) => {
  const t = resolveT(_ctx)
  const target = args.join(' ') || 'the current task'
  return {
    content: stripIndent`
      ${t('commands.tdd.title')}
      ${t('commands.tdd.start', { target })}

      ${t('commands.tdd.cycle')}
        ${t('commands.tdd.red')}
        ${t('commands.tdd.green')}
        ${t('commands.tdd.refactor')}

      ${t('commands.tdd.guide')}
    `,
    forwardToAI: `Follow the Test-Driven Development workflow for ${target}:
1. RED — Write a failing test that defines the expected behavior. Use the project's test framework (Vitest/Jest/pytest). Show me the test code and confirm it fails.
2. GREEN — Write the minimum code needed to make the test pass. Run the test to verify it passes.
3. REFACTOR — Clean up both test and implementation code. Remove duplication, improve names, simplify. Keep tests green.
Repeat for each behavior. Do NOT write implementation before tests.`,
  }
}

const todosCmd: CommandHandler = (_ctx, args) => {
  const t = resolveT(_ctx)
  const sub = args[0]
  if (sub === 'create') {
    const title = args.slice(1).join(' ')
    if (!title.trim()) {
      return { content: t('commands.todos.usage_create') }
    }
    return {
      content: `${t('commands.todos.create_title')}\n\nCreating task: "${title.trim()}"\n\nPassing to AI for structured task creation with the Task tool...`,
      forwardToAI: `Create a new task using the Task tool with action "create" and subject "${title.trim()}". Set a clear description and activeForm.`,
    }
  }

  if (sub === 'list' || !sub) {
    return {
      content: stripIndent`
        ${t('commands.todos.list_title')}
        ${t('commands.todos.list_fetching')}

        Shortcuts:
          ${t('commands.todos.item_list')}
          ${t('commands.todos.item_create')}
      `,
      forwardToAI:
        'Use the Task tool with action "list" to show all current tasks. Present them in a clear summary grouped by status (pending/in_progress/completed). If there are no tasks, suggest creating one.',
    }
  }

  return {
    content: stripIndent`
      ${t('commands.todos.default_title')}
      ${t('commands.todos.item_list')}
      ${t('commands.todos.item_create')}

      ${t('commands.todos.default_body')}
    `,
    forwardToAI:
      'Use the Task tool with action "list" to show all current tasks, then present them clearly.',
  }
}

// ═══════════════════════════════════════════════════════════════
// Project
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// Phase 1 — New Session Commands
// ═══════════════════════════════════════════════════════════════

const renameCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const name = args.join(' ')
  if (!name.trim()) {
    return { content: t('commands.rename.usage') }
  }
  ctx.setSessionTitle(name.trim())
  // Persist to the cross-session registry so `@name` can address this session.
  // Returns the (possibly uniquified) final name — surface that to the user.
  const finalName = renameActiveSession(ctx.sessionId, name.trim())
  // The in-memory title changed either way, so this run shows the new name.
  // But when the registry write did not happen, the name will not survive the
  // session — reporting plain success left the user believing it would
  // (319-089).
  if (finalName === null) {
    return { content: t('commands.rename.unsaved', { name: name.trim() }) }
  }
  // The saved transcript has its own name — `<name>.jsonl` — and `/resume`
  // resolves *that* namespace. Renaming only the registry/title left the two
  // namespaces split: `/rename Bug Fix` succeeded, yet `/resume Bug Fix`
  // found nothing while `/resume <old>` still did (v2.0.64-004).
  const log = ctx.engine.getContext().getLog?.()
  if (log) {
    const oldName = log.getName()
    const status = log.rename(finalName)
    if (status === 'renamed') {
      const { SessionStore } = await import('../core/session-store')
      SessionStore.renameEntry(oldName, finalName)
    } else if (status === 'conflict') {
      // The title/registry name changed, but the transcript already belongs to
      // another saved session under that name. Say so instead of claiming a
      // rename the user cannot resume.
      return { content: t('commands.rename.log_conflict', { name: finalName, old: oldName }) }
    }
  }
  return { content: t('commands.rename.confirmed', { name: finalName }) }
}

/**
 * `/window [+]` — 「终端窗口 +」：在当前目录新开一个 OS 终端窗口运行新的
 * Mipham 会话。原窗口显示顶部窗口长条，新窗口经 `MIPHAM_TERMINAL_WINDOW=1`
 * 从一开始就显示；macOS 同时支持 Terminal.app 与 iTerm2。
 */
const windowCmd: CommandHandler = async (ctx, args) => {
  const sub = (args[0] ?? '+').toLowerCase()
  if (sub !== '+' && sub !== 'new') {
    return {
      content:
        'Usage: /window [+] — open a new OS terminal window running Mipham Code in the current directory.',
    }
  }
  const cwd = commandCwd(ctx)
  const result = openTerminalWindow({ cwd })
  if (!result.ok) {
    return { content: `⚠ Could not open a new terminal window: ${result.error ?? 'unknown error'}` }
  }
  ctx.setTerminalWindowBar?.(true)
  return {
    content: `🪟 Opened new terminal window: Mipham Code (${cwd})${result.plan ? ` via ${result.plan.kind}` : ''}`,
  }
}

const MAX_GOAL_CHARS = 8000

const goalCmd: CommandHandler = (ctx, args) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'use /goal here',
        'Goals are owned by the daemon session; setting one here would report success without taking effect.',
      ),
    }
  }
  const t = resolveT(ctx)
  const input = args.join(' ')

  // ── Clear ──
  // Goal mode takes over every subsequent turn, so there has to be a way out
  // that does not depend on the model judging the goal achieved.
  if (input.trim() === 'clear') {
    ctx.engine.setGoal('')
    ctx.setGoal('')
    return { content: t('commands.goal.cleared') }
  }

  // ── Show goal status ──
  if (!input.trim()) {
    const state = ctx.engine.getGoalState?.() || { goal: undefined, decompose: false, subtasks: [] }
    if (!state.goal) {
      return { content: t('commands.goal.usage') }
    }
    const lines = [
      t('commands.goal.status_title'),
      '',
      t('commands.goal.status_goal', { goal: state.goal }),
    ]
    if (state.verifyScript)
      lines.push(t('commands.goal.status_verify_script', { script: state.verifyScript }))
    if (state.verifySkill)
      lines.push(t('commands.goal.status_verify_skill', { skill: state.verifySkill }))
    if (state.decompose)
      lines.push(t('commands.goal.status_decompose', { count: String(state.subtasks.length) }))
    lines.push('', t('commands.goal.status_clear_hint'))
    return { content: lines.join('\n') }
  }

  // ── Parse options ──
  let goal = input
  let decompose = false
  let verifyScript: string | undefined
  let verifySkill: string | undefined

  // Extract --decompose
  if (goal.includes(' --decompose')) {
    decompose = true
    goal = goal.replace(' --decompose', '')
  }

  // Extract --verify-script <path>
  const scriptMatch = goal.match(/ --verify-script\s+(\S+)/)
  if (scriptMatch) {
    verifyScript = scriptMatch[1]!
    goal = goal.replace(` --verify-script ${verifyScript}`, '')
  }

  // Extract --verify-skill <name>
  const skillMatch = goal.match(/ --verify-skill\s+(\S+)/)
  if (skillMatch) {
    verifySkill = skillMatch[1]!
    goal = goal.replace(` --verify-skill ${verifySkill}`, '')
  }

  goal = goal.trim()
  if (!goal) {
    return { content: t('commands.goal.empty_set') }
  }
  if (goal.length > MAX_GOAL_CHARS) {
    return {
      content: t('commands.goal.too_long', {
        length: String(goal.length),
        max: String(MAX_GOAL_CHARS),
      }),
    }
  }

  ctx.setGoal(goal)
  ctx.engine.setGoal(goal, { verifyScript, verifySkill, decompose })

  const lines = [t('commands.goal.set', { goal })]
  if (decompose) {
    lines.push(t('commands.goal.decompose_enabled'))
    // Decompose by creating initial subtasks
    const decomposeMsg = `Break down this goal into 3-5 subtasks: "${goal}". For each subtask, use the Task tool with action "create", giving the subject and description. Mark each as blocked by the previous one to create a dependency chain.`
    return {
      content: lines.join('\n'),
      forwardToAI: decomposeMsg,
    }
  }
  if (verifyScript) lines.push(t('commands.goal.status_verify_script', { script: verifyScript }))
  if (verifySkill) lines.push(t('commands.goal.status_verify_skill', { skill: verifySkill }))
  lines.push('')
  lines.push(t('commands.goal.status_hint'))

  return { content: lines.join('\n') }
}

const recapCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()
  if (msgs.length === 0) {
    return { content: t('commands.recap.no_conversation') }
  }
  const userMsgs = msgs.filter((m) => m.role === 'user').length
  const assistantMsgs = msgs.filter((m) => m.role === 'assistant').length
  const tokens = c.getEstimatedTokens()
  const checkpointCount = c.getCheckpoints().length

  // The label says "recent": take the tail, not the first lines of the session.
  const topics = msgs
    .filter((m) => m.role === 'user' && typeof m.content === 'string')
    .slice(-5)
    .map((m) => {
      const text = typeof m.content === 'string' ? m.content : ''
      return text.length > 80 ? text.slice(0, 80) + '...' : text
    })

  return {
    content: stripIndent`
      ${t('commands.recap.title')}
      ${t('commands.recap.messages')}  ${msgs.length} (${userMsgs} user, ${assistantMsgs} assistant)
      ${t('commands.recap.est_tokens')} ~${tokens.toLocaleString()}
      ${t('commands.recap.checkpoints')} ${checkpointCount}

      ${t('commands.recap.recent_topics')}
      ${topics.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}

      ${t('commands.recap.footer')}
    `,
  }
}

const usageCmd: CommandHandler = (ctx) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'show per-tool usage here',
        'Tool-level token accounting lives in the daemon session.',
      ),
    }
  }
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const estTokens = c.getEstimatedTokens()
  const msgs = c.getMessages()
  const maxTokens = c.getMaxTokens()
  // Guard the ratio before formatting: an unknown/zero window makes it NaN or
  // Infinity, and a NaN `pct` later reaches `'░'.repeat(20 - …)` as a negative
  // or non-integer count — a RangeError that kills the whole `/usage` command.
  const maxTokensShown = Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : 0
  const rawPct = maxTokensShown > 0 ? (estTokens / maxTokensShown) * 100 : 0
  const pctNum = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 0
  const pct = pctNum.toFixed(1)
  const filledCells = Math.min(20, Math.max(0, Math.ceil(pctNum / 5)))

  const tracker = ctx.engine.getUsageTracker()
  const summary = tracker.getSummary()

  // Build per-tool breakdown
  const toolLines: string[] = []
  const sortedTools = Object.entries(summary.tools).sort(
    (a, b) => b[1].inputTokens + b[1].outputTokens - (a[1].inputTokens + a[1].outputTokens),
  )
  for (const [name, usage] of sortedTools) {
    const total = usage.inputTokens + usage.outputTokens
    const prefix = name.startsWith('mcp__') ? '🔌 ' : '  '
    toolLines.push(
      `${prefix}${name.padEnd(18)} ${total.toLocaleString().padStart(8)} tokens (${usage.calls} call${usage.calls !== 1 ? 's' : ''})`,
    )
  }

  const apiTotal = summary.apiInputTokens + summary.apiOutputTokens
  // 缓存读/写单独一行：它们不在 inputTokens 里（四桶不相交），不列出来就等于
  // 告诉用户这次会话没走缓存。
  const cacheRead = summary.apiCacheReadTokens ?? 0
  const cacheWrite = summary.apiCacheWriteTokens ?? 0
  const billedInput = summary.apiInputTokens + cacheRead + cacheWrite
  const cacheLine =
    cacheRead > 0 || cacheWrite > 0
      ? `\n${t('commands.usage.cache_tokens', {
          read: cacheRead.toLocaleString(),
          write: cacheWrite.toLocaleString(),
          ratio: billedInput > 0 ? ((cacheRead / billedInput) * 100).toFixed(1) : '0.0',
        })}`
      : ''
  const apiLine =
    summary.apiInputTokens > 0 || summary.apiOutputTokens > 0
      ? t('commands.usage.api_tokens', {
          in: summary.apiInputTokens.toLocaleString(),
          out: summary.apiOutputTokens.toLocaleString(),
          total: apiTotal.toLocaleString(),
        })
      : t('commands.usage.no_api')

  const toolSection =
    toolLines.length > 0 ? `\n${t('commands.usage.tool_section')}\n${toolLines.join('\n')}` : ''

  const loops = listActiveAutoloops()
  const loopSection =
    loops.length > 0
      ? `\n${t('commands.usage.loops_header')}\n${formatLoopRows(loops).join('\n')}`
      : ''

  return {
    content: stripIndent`
      ${t('commands.usage.title')}
      ${apiLine}${cacheLine}
      ${t('commands.usage.context_line', { est: estTokens.toLocaleString(), max: maxTokensShown.toLocaleString(), pct })}
      ${t('commands.usage.messages_line', { count: String(msgs.length) })}
      ${t('commands.usage.provider_line', { provider: ctx.providerId })}
      ${t('commands.usage.model_line', { model: ctx.modelId })}

      ${'█'.repeat(filledCells)}${'░'.repeat(20 - filledCells)} ${pct}%
      ${toolSection}${loopSection}

      ${t('commands.usage.hint')}
    `,
  }
}

const reloadSkillsCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  if (!ctx.skillsLoader) {
    return { content: t('commands.reload_skills.unavailable') }
  }
  try {
    const config = ctx.config
    // Re-read the registry: a quarantine set in another session (or by hand)
    // must apply here too.
    const { loadQuarantine } = await import('../skills/quarantine')
    ctx.skillsLoader.setQuarantined(new Set(Object.keys(loadQuarantine().file.skills)))
    ctx.skillsLoader.loadBuiltin(process.cwd())
    // The project scope is not covered by `loadBuiltin` (that reads
    // `<cwd>/skills/{standard,mipham}` — the repo's own dev layout).
    ctx.skillsLoader.loadProjectSkills(process.cwd())
    if (config.skills?.paths) {
      ctx.skillsLoader.loadExternal(config.skills.paths)
    }
    const skills = ctx.skillsLoader.list()
    return {
      content: `${t('commands.reload_skills.confirmed', { count: String(skills.length) })}\n\n${skills.map((s) => `  ${s.name.padEnd(28)} ${s.type.padEnd(10)} ${truncateSkillDescription(s.description)}`).join('\n')}`,
    }
  } catch (err) {
    return { content: t('commands.reload_skills.failed', { error: String(err) }) }
  }
}

// ═══════════════════════════════════════════════════════════════
// Skill Marketplace — Community skill registry + installation
// ═══════════════════════════════════════════════════════════════

const browseSkillsCmd: CommandHandler = async (ctx) => {
  const _t = resolveT(ctx)
  const { getAvailableSkills, listInstalledSkills } = await import('../skills/registry')
  const available = getAvailableSkills()
  const installed = new Set(
    listInstalledSkills().map((f: string) => f.replace(/\.(SKILL\.)?md$/i, '')),
  )

  const categories = new Map<string, string[]>()
  for (const s of available) {
    const list = categories.get(s.category) || []
    list.push(s.name)
    categories.set(s.category, list)
  }

  const lines: string[] = [
    '── Community Skills ──',
    '',
    `${available.length} skills available · ${installed.size} installed`,
    '',
  ]

  for (const [cat, names] of categories) {
    lines.push(`  ${cat}:`)
    for (const name of names) {
      const entry = available.find((s) => s.name === name)!
      const marker = entry.builtin ? '🏠' : installed.has(name) ? '✅' : '⬜'
      const status = entry.builtin ? ' (built-in)' : installed.has(name) ? ' (installed)' : ''
      lines.push(`    ${marker} /${name.padEnd(26)} ${entry.description}${status}`)
    }
    lines.push('')
  }

  lines.push('Install: /install-skill <name>')
  lines.push('Install from URL: /install-skill <github-url>')
  lines.push('Remove:  /remove-skill <name>')

  return { content: lines.join('\n') }
}

const installSkillCmd: CommandHandler = async (ctx, args) => {
  const { installSkill, installSkillFromUrl } = await import('../skills/registry')

  const target = args[0]
  if (!target) {
    return { content: 'Usage: /install-skill <skill-name> or /install-skill <url>' }
  }

  const marketplaceConfig = ctx.config.marketplace
  let result: { success: boolean; name: string; message: string }

  if (target.startsWith('http://') || target.startsWith('https://')) {
    result = await installSkillFromUrl(target, marketplaceConfig)
  } else {
    result = await installSkill(target, marketplaceConfig)
  }

  return {
    content: result.success ? `✅ ${result.message}` : `❌ ${result.message}`,
  }
}

const removeSkillCmd: CommandHandler = async (_ctx, args) => {
  const { removeSkill } = await import('../skills/registry')

  const name = args[0]
  if (!name) {
    return { content: 'Usage: /remove-skill <skill-name>' }
  }

  const result = removeSkill(name)
  return {
    content: result.success ? `✅ ${result.message}` : `❌ ${result.message}`,
  }
}

const marketplaceCmd: CommandHandler = async (_ctx, args) => {
  const {
    readMarketplaces,
    addMarketplace,
    removeMarketplace,
    isValidMarketplaceRef,
    MARKETPLACES_PATH,
  } = await import('../skills/marketplace')
  const { readFileSync, existsSync, mkdirSync } = await import('node:fs')
  const { atomicWriteFileSync } = await import('../shared/atomic-write')
  const { dirname } = await import('node:path')

  const readSources = () =>
    readMarketplaces(
      (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : null),
      (m) => console.error(`⚠ ${m}`),
    )

  const sub = args[0]
  const ref = args[1]

  if (!sub || sub === 'list') {
    const sources = readSources()
    const lines = ['── Marketplace Sources ──', '']
    for (const s of sources) lines.push(`  ${s.owner}/${s.repo}`)
    lines.push(
      '',
      'Add:    /marketplace add <owner>/<repo>',
      'Remove: /marketplace remove <owner>/<repo>',
    )
    return { content: lines.join('\n') }
  }

  if (sub === 'add' || sub === 'remove') {
    if (!ref) return { content: `Usage: /marketplace ${sub} <owner>/<repo>` }
    const [owner, repo] = ref.split('/')
    if (!owner || !repo || !isValidMarketplaceRef(owner, repo)) {
      return { content: `❌ Invalid marketplace ref "${ref}". Expected <owner>/<repo>.` }
    }
    const current = readSources()
    const result =
      sub === 'add' ? addMarketplace(current, owner, repo) : removeMarketplace(current, owner, repo)
    const changed = 'added' in result ? result.added : result.removed
    try {
      mkdirSync(dirname(MARKETPLACES_PATH), { recursive: true })
      atomicWriteFileSync(MARKETPLACES_PATH, JSON.stringify(result.sources, null, 2), {
        mode: 0o644,
      })
    } catch (err) {
      return { content: `❌ Failed to save marketplaces: ${String(err)}` }
    }
    if (sub === 'add') {
      return {
        content: changed ? `✅ Added ${owner}/${repo}` : `ℹ ${owner}/${repo} already exists`,
      }
    }
    return { content: changed ? `✅ Removed ${owner}/${repo}` : `ℹ ${owner}/${repo} not found` }
  }

  return { content: 'Usage: /marketplace add|list|remove [owner/repo]' }
}

const browseMarketplaceCmd: CommandHandler = async (_ctx) => {
  const { readMarketplaces, discoverSkills, downloadFile } = await import('../skills/marketplace')
  const { readFileSync, existsSync } = await import('node:fs')

  const sources = readMarketplaces(
    (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : null),
    (m) => console.error(`⚠ ${m}`),
  )
  const lines = ['── Marketplace Skills ──', '']
  for (const source of sources) {
    lines.push(`  ${source.owner}/${source.repo}:`)
    try {
      const skills = await discoverSkills(source, globalThis.fetch, downloadFile)
      if (skills.length === 0) lines.push('    (no skills found)')
      for (const s of skills) lines.push(`    ${s.name.padEnd(24)} ${s.description}`)
    } catch {
      lines.push('    (failed to discover — check network / rate limit)')
    }
    lines.push('')
  }
  lines.push('Install: /install-skill <name>')
  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Plugins — Community plugin marketplace + local management
// ═══════════════════════════════════════════════════════════════

const reloadPluginsCmd: CommandHandler = (ctx) => {
  if (!ctx.reloadPlugins) {
    return { content: 'Plugin reload is not available in this session.' }
  }
  try {
    const r = ctx.reloadPlugins()
    return {
      content:
        `✓ Reloaded ${r.plugins} enabled plugin(s); ${r.skills} skills loaded; ${r.commands ?? 0} plugin commands.\n\n` +
        'Boundaries: already-connected MCP servers stay connected; skills/agents loaded from plugins that are now disabled remain until restart.',
    }
  } catch (err) {
    return { content: `Plugin reload failed: ${String(err)}` }
  }
}

const pluginsCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const manager = ctx.pluginManager
  if (!manager) {
    return { content: t('commands.plugins.unavailable') }
  }

  const plugins = manager.list()
  if (plugins.length === 0) {
    return { content: t('commands.plugins.none') }
  }

  const lines: string[] = [
    t('commands.plugins.title'),
    '',
    ...plugins.map((p) => {
      const status = p.enabled ? '✅ enabled' : '⛔ disabled'
      return `  ${p.name.padEnd(24)} v${p.version.padEnd(10)} ${status}  ${p.installedAt ? new Date(p.installedAt).toLocaleDateString() : ''}`
    }),
    '',
    `${plugins.length} plugin(s) installed.`,
    '',
    'Manage: /install-plugin | /remove-plugin | /plugin-enable | /plugin-disable',
  ]
  return { content: lines.join('\n') }
}

const browsePluginsCmd: CommandHandler = async (ctx) => {
  const { getAvailablePlugins } = await import('../plugin/plugin-registry')
  const available = getAvailablePlugins()
  const installed = new Set((ctx.pluginManager?.list() ?? []).map((p) => p.name))

  const categories = new Map<string, string[]>()
  for (const p of available) {
    const list = categories.get(p.category) || []
    list.push(p.name)
    categories.set(p.category, list)
  }

  const lines: string[] = [
    '── Community Plugins ──',
    '',
    `${available.length} plugins available · ${installed.size} installed`,
    '',
  ]

  for (const [cat, names] of categories) {
    lines.push(`  ${cat}:`)
    for (const name of names) {
      const entry = available.find((p) => p.name === name)!
      const marker = installed.has(name) ? '✅' : '⬜'
      lines.push(`    ${marker} ${name.padEnd(22)} ${entry.description}`)
      lines.push(`       npm: ${entry.npmPackage}`)
    }
    lines.push('')
  }

  lines.push('Install: /install-plugin <npm-package>')
  lines.push('Remove:  /remove-plugin <name>')

  return { content: lines.join('\n') }
}

const installPluginCmd: CommandHandler = async (ctx, args) => {
  const approveIndex = args.indexOf('--approve')
  const approved = approveIndex >= 0 ? args[approveIndex + 1] : undefined
  const positional =
    approveIndex >= 0 ? args.filter((_, i) => i !== approveIndex && i !== approveIndex + 1) : args
  const target = positional[0]

  if (!target || (approveIndex >= 0 && !approved)) {
    return {
      content: [
        'Usage: /install-plugin <npm-package|local-path> [--approve <sha256>]',
        '',
        'The first run shows a review card and installs nothing. Pass the digest it',
        'prints to install exactly the files you reviewed.',
        '',
        'Examples:',
        '  /install-plugin @roomi-fields/notebooklm-mcp',
        '  /install-plugin mipham-plugin-security',
        '  /install-plugin ~/my-custom-plugin/',
        '',
        'Use /browse-plugins to see available community plugins.',
      ].join('\n'),
    }
  }

  const manager = ctx.pluginManager
  if (!manager) {
    return { content: '❌ PluginManager not available in this session.' }
  }

  // Determine if it's a local path or npm package
  const isLocalPath = target.startsWith('./') || target.startsWith('/') || target.startsWith('~/')
  const expectedDigest = approved?.replace(/^sha256:/, '')

  let result: { success: boolean; message: string }

  if (isLocalPath) {
    const { resolve } = await import('node:path')
    const resolved = resolve(target.replace(/^~/, homedir()))
    if (!expectedDigest) {
      return { content: renderReviewCard(manager.review(resolved)) }
    }
    result = manager.install(resolved, { expectedDigest })
  } else {
    if (!expectedDigest) {
      const reviewed = manager.reviewFromNpm(target)
      if (!reviewed.success) return { content: `❌ ${reviewed.message}` }
      return { content: renderReviewCard(reviewed.review) }
    }
    result = manager.installFromNpm(target, { expectedDigest })
  }

  return {
    content: result.success ? `✅ ${result.message}` : `❌ ${result.message}`,
  }
}

const removePluginCmd: CommandHandler = (ctx, args) => {
  const name = args[0]
  if (!name) {
    return { content: 'Usage: /remove-plugin <name>\n\nUse /plugins to see installed plugins.' }
  }

  const manager = ctx.pluginManager
  if (!manager) {
    return { content: '❌ PluginManager not available in this session.' }
  }

  const ok = manager.remove(name)
  return {
    content: ok
      ? `✅ Plugin "${name}" removed.`
      : `❌ Plugin "${name}" not found. Use /plugins to list installed plugins.`,
  }
}

const pluginEnableCmd: CommandHandler = (ctx, args) => {
  const name = args[0]
  if (!name) {
    return { content: 'Usage: /plugin-enable <name>\n\nUse /plugins to see installed plugins.' }
  }

  const manager = ctx.pluginManager
  if (!manager) {
    return { content: '❌ PluginManager not available in this session.' }
  }

  const ok = manager.enable(name)
  return {
    content: ok
      ? `✅ Plugin "${name}" enabled.`
      : `❌ Plugin "${name}" not found. Use /plugins to list installed plugins.`,
  }
}

const pluginDisableCmd: CommandHandler = (ctx, args) => {
  const name = args[0]
  if (!name) {
    return { content: 'Usage: /plugin-disable <name>\n\nUse /plugins to see installed plugins.' }
  }

  const manager = ctx.pluginManager
  if (!manager) {
    return { content: '❌ PluginManager not available in this session.' }
  }

  const ok = manager.disable(name)
  return {
    content: ok
      ? `✅ Plugin "${name}" disabled.`
      : `❌ Plugin "${name}" not found. Use /plugins to list installed plugins.`,
  }
}

// ═══════════════════════════════════════════════════════════════
// Phase 1 — History & Checkpoint Commands
// ═══════════════════════════════════════════════════════════════

const rewindCmd: CommandHandler = (ctx) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'rewind here',
        'Checkpoints are restored in the daemon session, not in this terminal.',
      ),
    }
  }
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const checkpoints = c.getCheckpoints()

  if (checkpoints.length === 0) {
    return { content: t('commands.rewind.no_checkpoints') }
  }

  const result = c.restoreCheckpoint()
  if (!result.restored) {
    return { content: t('commands.rewind.no_restore') }
  }

  // File report. A skipped file is named with its reason — "rewind finished"
  // would otherwise read as "everything went back", including the file the
  // restore deliberately left alone.
  const fileLines: string[] = []
  if (result.files.restored.length > 0) {
    fileLines.push(
      t('commands.rewind.filesRestored', { count: String(result.files.restored.length) }),
    )
  }
  if (result.files.skipped.length > 0) {
    const names = result.files.skipped
      .slice(0, 5)
      .map((s) => `${s.path.split('/').pop() ?? s.path} (${s.reason})`)
      .join('; ')
    fileLines.push(t('commands.rewind.filesSkipped', { names }))
  }
  const filesBlock =
    fileLines.length > 0 ? `\n${fileLines.join('\n')}\n${t('commands.rewind.fileScopeNote')}` : ''

  return {
    content:
      t('commands.rewind.confirmed', {
        label: result.label,
        count: String(result.messageCount),
        remaining: String(c.getCheckpoints().length),
      }) + filesBlock,
    // `clearMessages` 单用是 `/clear` 的形状（屏幕上**没有**该留的东西）；回退不一样 ——
    // 留到那一点为止的历史仍然算数，只是屏幕上的那份旧了。不带 `forwardedMessages`
    // 就会把消息列表清成空、再也不回填：模型看得见回退后的历史，用户看得见一片空白。
    clearMessages: true,
    forwardedMessages: c.getMessages(),
  }
}

const undoCmd: CommandHandler = rewindCmd

const copyCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()
  const assistantMsgs = msgs.filter((m) => m.role === 'assistant')
  const reveal = args.includes('--reveal')
  const positional = args.filter((a) => a !== '--reveal')
  let maskedCount = 0

  if (assistantMsgs.length === 0) {
    return { content: t('commands.copy.no_responses') }
  }

  const textOf = (m: (typeof assistantMsgs)[number]) => {
    const raw = typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    if (reveal) return raw
    const masked = maskSecrets(raw)
    maskedCount += masked.count
    return masked.text
  }
  const maskedNote = () =>
    maskedCount > 0
      ? `\nMasked ${maskedCount} secret-like value(s). Use /copy --reveal to copy them unmasked.`
      : ''

  // `/copy N` — explicit count, unchanged: no picker, straight to the clipboard.
  if (positional[0]) {
    const n = parseInt(positional[0]!, 10)
    if (isNaN(n) || n < 1) {
      return { content: t('commands.copy.usage') }
    }
    const toCopy = assistantMsgs.slice(-n)
    return {
      content: t('commands.copy.confirmed', { count: String(toCopy.length) }) + maskedNote(),
      copyContent: toCopy.map(textOf).join('\n\n---\n\n'),
    }
  }

  // Bare `/copy` — one response has nothing to choose between, so copy it; a
  // stock of them opens the picker instead of guessing at "the last one".
  if (assistantMsgs.length === 1) {
    return {
      content: t('commands.copy.confirmed', { count: '1' }) + maskedNote(),
      copyContent: textOf(assistantMsgs[0]!),
    }
  }

  const candidates = assistantMsgs.map((m, i) => {
    const body = textOf(m)
    const firstLine = (body.split('\n', 1)[0] ?? '').slice(0, 60)
    return { label: `#${assistantMsgs.length - i} · ${firstLine}`, text: body }
  })
  return {
    content:
      t('commands.copy.pick_prompt') +
      (maskedCount > 0
        ? `\nMasked ${maskedCount} secret-like value(s); use /copy --reveal to copy unmasked.`
        : ''),
    openCopyPicker: candidates,
  }
}

/**
 * Tracked changes **including staged ones**, plus untracked files.
 *
 * `git diff --stat` compares the worktree to the index, so `git add` made every
 * change invisible — `/review`, `/code-review`, `/simplify`, `/verify` and
 * `/diff` all reported "no changes" on a fully staged tree. `HEAD` as the base
 * folds index and worktree into one view; untracked files need `ls-files`
 * because no `git diff` sees them.
 */
export interface GitChangeView {
  stat: string
  untracked: string[]
  /** 改动文件的仓库相对路径（含已删除的文件 —— 它们的目录仍可能有 REVIEW.md）。 */
  files: string[]
  /** 仓库根（`git rev-parse --show-toplevel`）；拿不到时为空串。 */
  root: string
}

/** Single-quote one shell argument (`--base` comes from the command line). */
function shellQuoteArg(arg: string): string {
  return "'" + arg.split("'").join("'\\''") + "'"
}

async function readGitChangeSummary(base?: string): Promise<GitChangeView> {
  const { execSync } = await import('node:child_process')
  let stat = ''
  let files: string[] = []
  let comparison = 'HEAD'
  if (base !== undefined) {
    // Compare against the merge-base, not the branch tip: `git diff main`
    // would reverse every commit main gained after this branch forked, and
    // `/code-review --base main` would review those instead of our changes.
    try {
      const mergeBase = execSync(`git merge-base ${shellQuoteArg(base)} HEAD`, {
        encoding: 'utf-8',
        timeout: 5000,
      }).trim()
      if (!mergeBase) throw new Error('no merge base')
      comparison = mergeBase
    } catch {
      throw new Error(`Base branch "${base}" could not be resolved.`)
    }
  }
  const diffTarget = comparison === 'HEAD' ? 'HEAD' : shellQuoteArg(comparison)
  try {
    stat = execSync(`git diff --stat ${diffTarget}`, { encoding: 'utf-8', timeout: 5000 }).trim()
    files = execSync(`git diff --name-only ${diffTarget}`, { encoding: 'utf-8', timeout: 5000 })
      .split('\n')
      .filter(Boolean)
  } catch (err) {
    if (base !== undefined) throw err
    // No HEAD yet (fresh repository) — fall back to the index/worktree diff.
    stat = execSync('git diff --stat', { encoding: 'utf-8', timeout: 5000 }).trim()
    try {
      files = execSync('git diff --name-only', { encoding: 'utf-8', timeout: 5000 })
        .split('\n')
        .filter(Boolean)
    } catch {
      files = []
    }
  }
  let untracked: string[] = []
  try {
    untracked = execSync('git ls-files --others --exclude-standard', {
      encoding: 'utf-8',
      timeout: 5000,
    })
      .split('\n')
      .filter(Boolean)
  } catch {
    // Not a repository / git unavailable — the stat call above already decided
    // whether there is anything to report.
  }
  let root = ''
  try {
    root = execSync('git rev-parse --show-toplevel', { encoding: 'utf-8', timeout: 5000 }).trim()
  } catch {
    // Not a repository — no folder-level REVIEW.md discovery.
  }
  return { stat, untracked, files: [...files, ...untracked], root }
}

const REVIEW_DOC_NAME = 'REVIEW.md'
/** 单份 REVIEW.md 的读取上限 —— 评审指令不是被评审的代码，不需要整本进提示词。 */
const REVIEW_DOC_MAX_CHARS = 8_000
/** 所有 REVIEW.md 合计上限 —— 防止大仓里几十份文档把提示词挤爆。 */
const REVIEW_DOCS_TOTAL_MAX_CHARS = 32_000

/**
 * 改动文件祖先目录里的 REVIEW.md（仓库根 → 由外到内）。
 *
 * 语义与 `CLAUDE.md` 的加载链一致：外层先读、内层后读，越具体越靠后。
 * 同一份文件被多个改动文件共享时只收一次。`readFile` 返回 `null` 表示不存在，
 * 由调用方提供，因此这条发现逻辑不碰真文件系统也能测。
 */
export function collectReviewDocs(
  files: string[],
  readFile: (relativePath: string) => string | null,
): Array<{ path: string; content: string }> {
  const dirs = new Set<string>([''])
  for (const file of files) {
    const norm = file.replace(/\\/g, '/').replace(/^\.\//, '')
    if (norm === '') continue
    const parts = norm.split('/')
    let cur = ''
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur === '' ? parts[i]! : `${cur}/${parts[i]!}`
      dirs.add(cur)
    }
  }
  const depth = (dir: string) => (dir === '' ? 0 : dir.split('/').length)
  const ordered = [...dirs].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
  const docs: Array<{ path: string; content: string }> = []
  let budget = REVIEW_DOCS_TOTAL_MAX_CHARS
  for (const dir of ordered) {
    if (budget <= 0) break
    const path = dir === '' ? REVIEW_DOC_NAME : `${dir}/${REVIEW_DOC_NAME}`
    const content = readFile(path)
    if (content === null || content.trim() === '') continue
    const clipped = content.slice(0, Math.min(REVIEW_DOC_MAX_CHARS, budget))
    budget -= clipped.length
    docs.push({ path, content: clipped })
  }
  return docs
}

/** 把收集到的 REVIEW.md 拼成提示词里的一段；没有文档时返回空串。 */
function formatReviewDocs(docs: Array<{ path: string; content: string }>): string {
  if (docs.length === 0) return ''
  const blocks = docs.map((d) => `### ${d.path}\n${d.content}`).join('\n\n')
  return (
    `\n\nFolder-level review instructions — REVIEW.md files in folders above the changed files. ` +
    `Outer folders come first, inner folders last; where they conflict, the inner one wins.\n\n${blocks}`
  )
}

const diffCmd: CommandHandler = async (_ctx) => {
  const t = resolveT(_ctx)
  try {
    const { execSync } = await import('node:child_process')
    const { stat, untracked } = await readGitChangeSummary()
    if (!stat && untracked.length === 0) {
      return { content: t('commands.diff.clean') }
    }
    // Full diff (staged + unstaged) limited to a readable size; untracked files
    // have no diff to print, so they are listed.
    let fullDiff = ''
    try {
      fullDiff = execSync('git diff --no-color HEAD', { encoding: 'utf-8', timeout: 5000 })
    } catch {
      fullDiff = execSync('git diff --no-color', { encoding: 'utf-8', timeout: 5000 })
    }
    const MAX_LINES = 60
    const lines = fullDiff.split('\n')
    let truncated =
      lines.length > MAX_LINES
        ? lines.slice(0, MAX_LINES).join('\n') +
          `\n\n... (${lines.length - MAX_LINES} more lines. Use git diff to see full output.)`
        : fullDiff
    if (truncated.trim()) truncated += '\n\n'
    if (untracked.length > 0) {
      truncated += `Untracked files:\n${untracked.map((f) => `  ${f}`).join('\n')}`
    }

    return {
      content: `${t('commands.diff.title')}\n\n${truncated}`,
    }
  } catch {
    return {
      content: t('commands.diff.error'),
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Phase 1 — Model Control Commands
// ═══════════════════════════════════════════════════════════════

const effortCmd: CommandHandler = (ctx, args) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'change effort here',
        "The daemon chooses the attached session's reasoning effort.",
      ),
    }
  }
  const t = resolveT(ctx)
  const VALID_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max']
  const level = args[0]?.toLowerCase()

  if (!level || !VALID_LEVELS.includes(level)) {
    return { content: t('commands.effort.usage', { model: ctx.modelId }) }
  }

  ctx.setEffort(level)
  return { content: t('commands.effort.confirmed', { level }) }
}

const focusCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  // Toggle from the live state. It used to set `true` unconditionally while
  // app.tsx intercepted the command — the handler was unreachable, so the bug
  // was invisible; once the interception is gone it would have made /focus
  // impossible to turn off.
  const next = !(ctx.getFocusMode?.() ?? false)
  ctx.setFocusMode(next)
  setPreference('focusMode', next ? 'on' : 'off')
  return { content: t(next ? 'commands.focus.on' : 'commands.focus.off') }
}

// ═══════════════════════════════════════════════════════════════
// Ultracode Mode — toggle multi-agent workflow orchestration
// ═══════════════════════════════════════════════════════════════

const ultracodeCmd: CommandHandler = (ctx, args) => {
  if (ctx.engine.isRemote) {
    return {
      content: attachedRefusal(
        'toggle ultracode here',
        'The daemon owns the attached session and its system prompt.',
      ),
    }
  }
  const t = resolveT(ctx)
  const arg = args[0]?.toLowerCase()
  if (arg === 'on') {
    ctx.setUltracodeMode(true)
    return {
      content: t('commands.ultracode.on'),
      forwardToAI: stripIndent`
        Ultracode mode is now ACTIVE. For every substantive task:
        - Use the Workflow tool to orchestrate multi-agent execution
        - Default to pipeline() for multi-stage work — stages flow independently
        - Fan out independent work across parallel agents
        - Apply adversarial verification (verify with skeptics) to findings before accepting them
        - Synthesize results with a top-tier model pass
        - Prefer pipeline() over parallel() barriers — don't block stages unnecessarily
        - Use loopUntilConvergence when discovering unknown-size sets (bugs, issues, edge cases)
        - EDGE LOGIC IS FREE: flatten, dedupe, filter in plain JavaScript — NOT agent calls
        Keep responses concise — the workflow graph handles the depth.`,
    }
  } else if (arg === 'off') {
    ctx.setUltracodeMode(false)
    return {
      content: t('commands.ultracode.off'),
      forwardToAI:
        'Ultracode mode is now OFF. Revert to standard single-agent execution. Do NOT use Workflow tool unless explicitly asked.',
    }
  }
  return { content: t('commands.ultracode.usage') }
}

// ═══════════════════════════════════════════════════════════════
// Phase 1 — Workflow Commands
// ═══════════════════════════════════════════════════════════════

const tasksCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)

  // 读**登记表**，不数历史。此前这个面板数的是历史里 `Task` 工具调用块的个数，
  // 于是压缩掉历史之后（块没了、任务还在）它会说「尚未跟踪任何任务」，而没有任务
  // 却有历史时又会说「检测到 N 次任务操作」。面板自称 "Background tasks"、标题写
  // 「后台任务」、空态写「尚未跟踪任何任务」—— 全是登记表词汇，而登记表就在
  // 一步之外（`getTasks()`，`GoalProgress` 早就接了）。
  const taskList = formatTaskList(ctx.sessionId)
  const hasTasks = taskList !== '(no tasks)'

  return {
    content: stripIndent`
      ${t('commands.task_list.title')}

      ${hasTasks ? taskList : t('commands.task_list.no_tasks')}

      ${t('commands.task_list.reference')}
        Task(action: "create")  — create a new task
        Task(action: "list")    — list all tasks
        Task(action: "update")  — update task status
        Task(action: "get")     — get task details
        Task(action: "delete")  — delete a task
        Task(action: "output")  — get background task output
        Task(action: "stop")    — stop a running task

      ${t('commands.task_list.legacy_hint')}
    `,
  }
}

const branchCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const name = args.join(' ') || `branch-${Date.now()}`
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()

  if (msgs.length === 0) {
    return { content: t('commands.branch.no_conversation') }
  }

  const checkpointId = c.saveCheckpoint(name)
  return {
    content: t('commands.branch.details', {
      name,
      checkpoint: String(checkpointId),
      messages: String(msgs.length),
    }),
  }
}

/**
 * `/side [name]` — branch the current conversation into a side session.
 *
 * The current session is untouched; the branch is written as its own saved
 * session whose starting transcript is a snapshot of the current messages.
 * Reopen it in a new process with `mipham --resume "<branch>"`.
 */
const sideCmd: CommandHandler = async (ctx, args) => {
  const { createSideBranch } = await import('../core/session-branch')
  const c = ctx.engine.getContext()
  const messages = c.getMessages()
  const sourceName = c.getLog?.()?.getName() ?? ctx.sessionId
  const result = createSideBranch({
    messages,
    sourceName,
    provider: ctx.providerId,
    model: ctx.modelId,
    cwd: ctx.cwd ?? process.cwd(),
    name: args.join(' ').trim() || undefined,
  })
  if (!result.ok) {
    return { content: `✗ ${result.error}` }
  }
  return {
    content: [
      `✓ Side branch created: ${result.name}`,
      `  Messages copied: ${result.messageCount}`,
      `  Source session: ${sourceName} (unchanged)`,
      '',
      `Open the side conversation: mipham --resume "${result.name}"`,
    ].join('\n'),
  }
}

const sessionCmd: CommandHandler = async (ctx, args) => {
  const usage = [
    'Usage: /session import <claude|codex|dsh|path> [file-or-dir] [--dry-run] [--name <name>]',
    '  claude   Import sessions from ~/.claude/projects/**/*.jsonl',
    '  codex    Import sessions from ~/.codex/sessions/**/*.jsonl',
    '  dsh      Import sessions from ~/.dsh/sessions/**/*.jsonl',
    '  path     Import a specific file or directory (JSONL/JSON)',
  ].join('\n')
  if (args[0]?.toLowerCase() !== 'import') return { content: usage }

  const rest = args.slice(1)
  let sourceArg: string | undefined
  let explicitPath: string | undefined
  let explicitName: string | undefined
  let dryRun = false
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--dry-run') dryRun = true
    else if (arg === '--name') explicitName = rest[++i]
    else if (!sourceArg) sourceArg = arg
    else if (!explicitPath) explicitPath = arg
  }
  const source = sourceArg?.toLowerCase()
  if (!source || !['claude', 'codex', 'dsh', 'path'].includes(source)) {
    return { content: usage }
  }
  if (source === 'path' && !explicitPath) {
    return { content: `Usage: /session import path <file-or-dir> [--dry-run] [--name <name>]` }
  }

  const { importSessionsFromSource } = await import('../core/session-import')
  const report = importSessionsFromSource(source as 'claude' | 'codex' | 'dsh' | 'path', {
    explicitPath,
    explicitName,
    dryRun,
    cwd: ctx.cwd ?? process.cwd(),
  })
  const lines: string[] = [`── Session Import: ${sanitizeInlineField(source)} ──`, '']
  if (report.searched.length > 0) {
    lines.push(`Searched: ${report.searched.map(sanitizeInlineField).join(', ')}`)
  }
  lines.push(`Files scanned: ${report.filesScanned}`)
  if (report.warnings.length > 0) {
    for (const warning of report.warnings) lines.push(`⚠ ${sanitizeInlineField(warning)}`)
  }
  const imported = report.outcomes.filter((outcome) => outcome.ok)
  const failed = report.outcomes.filter((outcome) => !outcome.ok)
  if (imported.length > 0) {
    lines.push('', `${dryRun ? 'Would import' : 'Imported'} ${imported.length} session(s):`)
    for (const outcome of imported) {
      const meta = [
        `${outcome.messageCount} message(s)`,
        outcome.provider || outcome.model
          ? `${outcome.provider ?? 'unknown'}/${outcome.model ?? 'unknown'}`
          : '',
        outcome.cwd ? `cwd=${outcome.cwd}` : '',
      ]
        .filter(Boolean)
        .join(' · ')
      lines.push(
        `  ✓ ${sanitizeInlineField(outcome.name ?? '')} — ${sanitizeInlineField(meta)} ← ${sanitizeInlineField(outcome.sourcePath)}`,
      )
      for (const warning of outcome.warnings.slice(0, 3)) {
        lines.push(`      ⚠ ${sanitizeInlineField(warning)}`)
      }
    }
  }
  if (failed.length > 0) {
    lines.push('', `Skipped ${failed.length} file(s):`)
    for (const outcome of failed) {
      lines.push(
        `  ✗ ${sanitizeInlineField(outcome.sourcePath)}: ${sanitizeInlineField(outcome.error ?? 'unknown error')}`,
      )
    }
  }
  if (dryRun) {
    lines.push('', 'Dry run — nothing was written.')
  } else if (imported.length > 0) {
    const first = imported[0]!.name
    lines.push(
      '',
      `Open an imported session with: /resume ${first}  (or mipham --resume "${first}")`,
    )
  }
  return { content: lines.join('\n') }
}

/** Parse human-readable interval to seconds. Returns null if invalid. */
function parseInterval(raw: string): number | null {
  const m = raw.trim().match(/^(\d+)\s*(s|sec|m|min|h|hr|hour)$/i)
  if (!m) return null
  const n = parseInt(m[1]!, 10)
  const unit = m[2]!.toLowerCase()
  if (unit === 's' || unit === 'sec') return n
  if (unit === 'm' || unit === 'min') return n * 60
  if (unit === 'h' || unit === 'hr' || unit === 'hour') return n * 3600
  return null
}

const loopCmd: CommandHandler = async (ctx, args) => {
  const sub = args[0]

  // ── /loop init — scaffold project vault ──
  if (sub === 'init' || sub === 'scaffold') {
    const targetPath = args[1] || process.cwd()
    const { scaffoldLoopKit } = await import('../commands/loop-scaffold')
    const { created, skipped } = scaffoldLoopKit(targetPath)
    const { resolve } = await import('node:path')
    const resolved = resolve(targetPath.replace(/^~/, homedir()))

    const lines: string[] = ['── LoopKit Vault Created ──', '', `Location: ${resolved}`, '']

    if (created.length > 0) {
      lines.push(`Created (${created.length}):`)
      for (const c of created.slice(0, 12)) {
        const rel = c.replace(resolved + '/', '')
        lines.push(`  ✅ ${rel}`)
      }
      if (created.length > 12) {
        lines.push(`  ... and ${created.length - 12} more`)
      }
    }

    if (skipped.length > 0) {
      lines.push('')
      lines.push(`Skipped (${skipped.length} — already exist):`)
      for (const s of skipped.slice(0, 5)) {
        const rel = s.replace(resolved + '/', '')
        lines.push(`  ⏭  ${rel}`)
      }
      if (skipped.length > 5) {
        lines.push(`  ... and ${skipped.length - 5} more`)
      }
    }

    lines.push('')
    lines.push('── Structure ──')
    lines.push('')
    lines.push('  .mipham/          Mipham Code config directory')
    lines.push('  ├── CLAUDE.md      Project AI instructions')
    lines.push('  ├── settings.json  Permission & hook settings')
    lines.push('  ├── hooks/         Lifecycle hook scripts (3)')
    lines.push('  ├── agents/        Custom sub-agents')
    lines.push('  └── skills/        9 domain-sorted skill directories')
    lines.push('')
    lines.push('  .mcp.json          MCP server configuration')
    lines.push('  MEMORY.md          AI persistent memory')
    lines.push('  run.sh / install.sh Project scripts')
    lines.push('')
    lines.push('Edit .mipham/CLAUDE.md to customize AI behavior.')
    lines.push('Add skills to .mipham/skills/<domain>/ directories.')
    lines.push('Configure MCP servers in .mcp.json.')
    lines.push('')
    lines.push('/loop init <path> to scaffold in a different location.')

    return { content: lines.join('\n') }
  }

  // ── /loop stop — stop autonomous loop ──
  if (sub === 'stop') {
    const { completeAutoloopJournal, listActiveAutoloops } =
      await import('../commands/autoloop-journal.js')
    const active = listActiveAutoloops()
    if (active.length === 0) {
      return { content: 'No active autonomous loops to stop.' }
    }
    for (const j of active) completeAutoloopJournal(j.sessionId, 'stopped')
    return { content: `Stopped ${active.length} autonomous loop(s).` }
  }

  // ── /loop status — show autonomous loop progress ──
  if (sub === 'status') {
    const { listActiveAutoloops, getAutoloopStatus } =
      await import('../commands/autoloop-journal.js')
    const active = listActiveAutoloops()
    if (active.length === 0) {
      return { content: 'No active autonomous loops.\n\nUse /loop auto <prompt> to start one.' }
    }
    const lines = active.map((j) => getAutoloopStatus(j.sessionId))
    return { content: lines.join('\n\n') }
  }

  // Shared tail of both autonomous-loop prompts below. It carries two fixes:
  //
  //  - the journal's per-iteration row is the assistant's **visible text**
  //    (`app.tsx` passes `assistantContent`, which only accumulates
  //    `type === 'text'` chunks), so a loop that never emits text has a
  //    progress log with nothing in it — the prompt now asks for one line;
  //  - the prompts used to say `logAutoloopIteration("<id>", "<summary>")`, a
  //    module export *inside* the CLI that is not a tool and so was never
  //    callable, and to have the model write the journal file itself — which
  //    would clobber the counters the CLI maintains there.
  const journalNotice = (id: string): string =>
    `\nEnd each iteration with one line of plain text saying where the loop stands.\n` +
    `The journal records the text you emit: an iteration that emits none is logged as\n` +
    `having no visible output, and /loop status shows that instead of progress.\n` +
    `Do not edit ~/.mipham/autoloop/${id}.json yourself — the CLI writes it (iteration\n` +
    `count, token totals, status) and a direct write would clobber that accounting.`

  // ── /loop auto <prompt> — autonomous self-paced loop ──
  if (sub === 'auto') {
    const prompt = args.slice(1).join(' ')
    if (!prompt.trim()) {
      return {
        content:
          'Usage: /loop auto <prompt>\n\n' +
          'Start an autonomous self-paced loop. The AI will:\n' +
          '1. Work on the task\n' +
          '2. Decide how long to wait before the next iteration\n' +
          '3. Use ScheduleWakeup to self-schedule\n' +
          '4. Use ScheduleWakeup(stop:true) when the goal is reached\n\n' +
          'Use /loop status to view progress.\n' +
          'Use /loop stop to stop the loop.',
      }
    }

    const sessionId = `autoloop-${Date.now()}`
    const { createAutoloopJournal } = await import('../commands/autoloop-journal.js')
    createAutoloopJournal(sessionId, prompt, ctx.engine.getUsageTracker().totalApiTokens)

    const autoPrompt =
      `## Autonomous Loop — ${sessionId}\n\n` +
      `Task: ${prompt}\n\n` +
      `You are in an autonomous loop. Each iteration:\n` +
      `1. Make progress on the task above\n` +
      `2. When you need to wait (e.g., for a deploy, CI, external event), call ScheduleWakeup with:\n` +
      `   - delaySeconds: your best estimate of how long to wait (60-3600; prefer ≤3300\n` +
      `     so the wake-up stays inside the prompt-cache window)\n` +
      `   - reason: one sentence explaining why\n` +
      `   - prompt: include this full autonomous loop ID: ${sessionId}\n` +
      `3. When the task is COMPLETE, call ScheduleWakeup with stop:true\n` +
      journalNotice(sessionId)

    return {
      content:
        `── Autonomous Loop Started ──\n\n` +
        `ID:      ${sessionId}\n` +
        `Prompt:  "${prompt.slice(0, 100)}${prompt.length > 100 ? '...' : ''}"\n\n` +
        `The AI will self-pace. Use /loop status to view progress.\n` +
        `Use /loop stop to stop.`,
      forwardToAI: autoPrompt,
    }
  }

  // ── /loop <interval> <prompt> — recurring prompt (or auto-detect autonomous) ──
  if (args.length < 2) {
    return {
      content: stripIndent`
        Usage: /loop <interval> <prompt>     Fixed-interval loop
           or: /loop auto <prompt>           Autonomous self-paced loop
           or: /loop stop                     Stop active autonomous loop
           or: /loop status                   Show autonomous loop progress
           or: /loop init [path]              Scaffold project vault structure

        Fixed interval formats (60s minimum, 1h maximum):
          60s   — 1 minute
          5m    — 5 minutes
          1h    — 1 hour

        Examples:
          /loop 5m check the deploy status
          /loop auto monitor CI and fix failing tests
          /loop init                  Create vault in current directory
      `,
    }
  }

  const interval = args[0]!
  const prompt = args.slice(1).join(' ')
  const seconds = parseInterval(interval)

  // Auto-detect: if first arg is not a valid interval, assume autonomous mode
  if (seconds === null) {
    // Could be: /loop <full prompt without interval>
    const fullPrompt = args.join(' ')
    if (fullPrompt.length > 0) {
      const sessionId = `autoloop-${Date.now()}`
      const { createAutoloopJournal } = await import('../commands/autoloop-journal.js')
      createAutoloopJournal(sessionId, fullPrompt, ctx.engine.getUsageTracker().totalApiTokens)

      const autoPrompt =
        `## Autonomous Loop — ${sessionId}\n\n` +
        `Task: ${fullPrompt}\n\n` +
        `You are in an autonomous loop (auto-detected — no interval specified). Each iteration:\n` +
        `1. Make progress on the task above\n` +
        `2. When you need to wait, call ScheduleWakeup with your chosen delaySeconds and this loop ID: ${sessionId}\n` +
        `3. When COMPLETE, call ScheduleWakeup with stop:true\n` +
        journalNotice(sessionId)

      return {
        content:
          `── Autonomous Loop Started (auto-detected) ──\n\n` +
          `ID:      ${sessionId}\n` +
          `Prompt:  "${fullPrompt.slice(0, 100)}${fullPrompt.length > 100 ? '...' : ''}"\n\n` +
          `No interval specified — using autonomous self-paced mode.\n` +
          `Use /loop stop to stop.`,
        forwardToAI: autoPrompt,
      }
    }
    return {
      content: `── Invalid Interval ──\n\n"${interval}" is not a recognised interval.\n\nUse formats like: 60s, 5m, 1h, 30min\nOr use /loop auto <prompt> for autonomous mode.`,
    }
  }

  // The scheduler accepts 60–3600s. Reject here so the user gets the range
  // instead of "Loop failed: delaySeconds must be in [60, 3600]".
  if (seconds < 60 || seconds > 3600) {
    return {
      content:
        `── Interval Out of Range ──\n\n"${interval}" is ${seconds}s; the scheduler accepts ` +
        '60–3600 seconds (1 minute to 1 hour).\n\nUse 60s, 5m, or 1h.',
    }
  }

  // Fixed-interval loop — directly invoke ScheduleWakeup
  try {
    const { scheduleWakeupTool } = await import('../tools/scheduling/schedule-wakeup.js')
    // The interval loop must re-arm itself after each fire; nothing in the
    // scheduler repeats a fixed interval on its own.
    const scheduledPrompt =
      `${prompt}\n\n[Repeating every ${seconds}s — after handling this prompt, call ` +
      `ScheduleWakeup again with delaySeconds: ${seconds} and this same prompt to keep the ` +
      `loop going. Stop when the task is complete.]`
    const result = await scheduleWakeupTool.execute(
      { delaySeconds: seconds, reason: `Loop: ${prompt.slice(0, 40)}`, prompt: scheduledPrompt },
      // Session-keyed, same as the engine's handler: a hardcoded id fires into
      // nobody and the loop silently never runs.
      { cwd: process.cwd(), sessionId: ctx.sessionId, provider: '', model: '' },
    )
    if (!result.success) {
      return { content: `Loop failed: ${result.error || 'unknown error'}` }
    }
    // When scheduling notices are hidden, stay silent — the loop is already scheduled.
    if (ctx.config.showSchedulingNotices === false) {
      return { content: '' }
    }
    return { content: result.content }
  } catch (e) {
    return { content: `Loop failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

const scheduleCmd: CommandHandler = async (_ctx) => {
  try {
    const { cronListTool } = await import('../tools/scheduling/cron.js')
    const result = await cronListTool.execute(
      {},
      { cwd: process.cwd(), sessionId: 'schedule-view', provider: '', model: '' },
    )
    return { content: result.content }
  } catch (e) {
    return { content: `Schedule check failed: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// ═══════════════════════════════════════════════════════════════
// Diagnostic
// ═══════════════════════════════════════════════════════════════

const doctorCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const lines: string[] = [
    t('commands.doctor.title'),
    '',
    `Mipham Code  v${ctx.version}`,
    `Runtime      ${typeof Bun !== 'undefined' ? 'Bun ' + Bun.version : 'Node.js ' + process.version}`,
    `Platform     ${process.platform} ${process.arch}`,
    `CWD          ${process.cwd()}`,
    `PID          ${process.pid}`,
    '',
    t('commands.doctor.config_section'),
    `Provider     ${ctx.providerId} / ${ctx.modelId}`,
    `Permission   ${liveMode(ctx)}`,
    `Providers    ${ctx.config.providers.length} configured (${ctx.config.providers.filter((p) => p.status !== 'upcoming').length} active)`,
  ]

  // ── API connectivity (331-003) ──
  // A boolean status line cannot tell "the endpoint answered 401" from "nothing
  // answered". Ask the provider for the detail, and name the three non-answers
  // (no registry, upcoming provider, untested probe) instead of rendering them
  // as a red dot.
  lines.push('')
  lines.push(t('commands.doctor.api_section'))
  const registry = ctx.engine.getRegistry?.()
  const activeConfig = ctx.config.providers.find((p) => p.id === ctx.providerId)
  lines.push(t('commands.doctor.api_target', { provider: ctx.providerId, model: ctx.modelId }))
  if (!registry) {
    lines.push(
      t('commands.doctor.api_not_tested', { reason: 'no provider registry in this session' }),
    )
  } else if (typeof registry.probeConnectivity !== 'function') {
    // A daemon proxy exposes a narrower registry; say the probe is unavailable
    // rather than calling a method that is not there.
    lines.push(
      t('commands.doctor.api_not_tested', { reason: 'this registry has no connectivity probe' }),
    )
  } else if (!activeConfig || activeConfig.status === 'upcoming') {
    lines.push(
      t('commands.doctor.api_not_tested', { reason: 'the active provider is not configured' }),
    )
  } else {
    const probe = await registry.probeConnectivity(ctx.providerId)
    if (!probe) {
      lines.push(t('commands.doctor.api_not_tested', { reason: 'provider not registered' }))
    } else if (!probe.tested) {
      lines.push(t('commands.doctor.api_not_tested', { reason: probe.detail }))
    } else if (probe.ok) {
      lines.push(t('commands.doctor.api_reachable', { detail: probe.detail }))
    } else {
      lines.push(t('commands.doctor.api_unreachable', { detail: probe.detail }))
    }
  }

  lines.push('')
  lines.push(t('commands.doctor.session_section'))

  const c = ctx.engine.getContext()
  const tokens = c.getEstimatedTokens()
  const maxTokens = c.getMaxTokens()
  const pct = maxTokens > 0 ? `${((tokens / maxTokens) * 100).toFixed(1)}%` : '—'
  lines.push(`Messages     ${c.getMessageCount()}`)
  lines.push(`Tokens       ~${tokens.toLocaleString()} / ${maxTokens.toLocaleString()} (${pct})`)
  lines.push(`Checkpoints  ${c.getCheckpoints().length}`)

  // Git info
  try {
    const { execSync } = await import('node:child_process')
    lines.push('')
    lines.push(t('commands.doctor.git_section'))
    const branch = execSync('git branch --show-current', {
      encoding: 'utf-8',
      timeout: 3000,
    }).trim()
    lines.push(`Branch       ${branch || '(detached)'}`)
    const status = execSync('git status --porcelain', { encoding: 'utf-8', timeout: 3000 })
    const changed = status.trim().split('\n').filter(Boolean).length
    lines.push(`Changed      ${changed} file${changed !== 1 ? 's' : ''}`)
    const log = execSync('git log --oneline -3', { encoding: 'utf-8', timeout: 3000 }).trim()
    lines.push(`Last commits ${log.split('\n').length}`)
    lines.push('')
    lines.push(
      log
        .split('\n')
        .map((l, i) => `  ${i + 1}. ${l}`)
        .join('\n'),
    )
  } catch {
    lines.push('')
    lines.push(t('commands.doctor.git_section'))
    lines.push(t('commands.doctor.no_git'))
  }

  // Skills info
  if (ctx.skillsLoader) {
    lines.push('')
    lines.push(t('commands.doctor.skills_section'))
    try {
      const skills = ctx.skillsLoader.list()
      const standard = skills.filter((s: { type: string }) => s.type === 'standard').length
      const mipham = skills.filter((s: { type: string }) => s.type === 'mipham').length
      lines.push(`Loaded       ${skills.length} (${standard} standard + ${mipham} mipham)`)
    } catch {
      lines.push(t('commands.doctor.skills_unavailable'))
    }
  }

  // CLAUDE.md audit — flag sections the model can infer from the codebase
  try {
    const loader = new InstructionsLoader()
    loader.loadAll(process.cwd())
    const claudeFiles = loader.list().filter((f) => f.path.endsWith('CLAUDE.md'))

    lines.push('')
    lines.push(t('commands.doctor.audit_section'))
    let found = false
    for (const file of claudeFiles) {
      const sections = findDerivableSections(file.content)
      if (sections.length === 0) continue
      found = true
      lines.push(`  ${file.path}`)
      for (const s of sections) {
        lines.push(`    - "${s.heading}" — ${DERIVABLE_HINTS[s.reason]}`)
      }
    }
    if (!found) {
      lines.push(t('commands.doctor.audit_clean'))
    } else {
      lines.push('')
      lines.push(t('commands.doctor.audit_found'))
    }
  } catch {
    // best-effort — skip the audit on any failure
  }

  return { content: lines.join('\n') }
}

const skillDoctorCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const lines: string[] = [t('commands.skillDoctor.title'), '']

  const loader = ctx.skillsLoader
  if (!loader) {
    lines.push(t('commands.skillDoctor.unavailable'))
    return { content: lines.join('\n') }
  }

  // Quarantine is a human decision: the doctor is where a scan finding becomes
  // one. The registry is read fresh each time so a second session sees it.
  const { loadQuarantine, quarantineSkill, unquarantineSkill } =
    await import('../skills/quarantine')
  const applyQuarantine = (): void => {
    const target = loader as { setQuarantined?: (names: ReadonlySet<string>) => number }
    target.setQuarantined?.(new Set(Object.keys(loadQuarantine().file.skills)))
  }
  const flagValue = (flag: string): string | undefined => {
    const index = args.indexOf(flag)
    if (index < 0) return undefined
    const value = args[index + 1]
    return value === undefined || value.startsWith('--') ? '' : value
  }
  const toQuarantine = flagValue('--quarantine')
  if (toQuarantine !== undefined) {
    if (!toQuarantine) {
      return { content: t('commands.skillDoctor.quarantine_usage') }
    }
    const held = quarantineSkill(toQuarantine, { reason: 'quarantined from /skill-doctor' })
    if (!held.ok) {
      return {
        content: t('commands.skillDoctor.quarantine_error', { error: held.error ?? '' }),
      }
    }
    applyQuarantine()
    return { content: t('commands.skillDoctor.quarantine_added', { name: toQuarantine }) }
  }
  const toRelease = flagValue('--unquarantine')
  if (toRelease !== undefined) {
    if (!toRelease) {
      return { content: t('commands.skillDoctor.quarantine_usage') }
    }
    const released = unquarantineSkill(toRelease)
    if (!released.ok) {
      return {
        content: t('commands.skillDoctor.quarantine_error', { error: released.error ?? '' }),
      }
    }
    applyQuarantine()
    return { content: t('commands.skillDoctor.quarantine_removed', { name: toRelease }) }
  }

  const skills = loader.list()
  const usage = loadSkillUsage()

  // Per-skill context cost = the reminder entry estimate (matches buildSystemReminder).
  const rows = skills.map((s) => {
    const entry = `- ${s.name}: ${s.description}`
    return {
      name: s.name,
      type: s.type,
      tokens: Math.ceil(entry.length / 4) + 1,
      lastUsed: usage.get(s.name),
    }
  })

  const unused = rows.filter((r) => r.lastUsed === undefined)
  const used = rows
    .filter((r) => r.lastUsed !== undefined)
    .sort((a, b) => b.lastUsed! - a.lastUsed!)
  const totalTokens = rows.reduce((sum, r) => sum + r.tokens, 0)
  const unusedTokens = unused.reduce((sum, r) => sum + r.tokens, 0)

  const age = (ts: number): string => {
    const days = Math.floor((Date.now() - ts) / 86400000)
    if (days <= 0) return t('commands.skillDoctor.today')
    return t('commands.skillDoctor.days_ago', { days: String(days) })
  }

  lines.push(
    t('commands.skillDoctor.summary', {
      total: String(skills.length),
      tokens: String(totalTokens),
      unused: String(unused.length),
      unusedTokens: String(unusedTokens),
    }),
  )

  // Where the loaded skills came from. Report-only: a tier names provenance,
  // it does not block anything — the loader already accepted the file.
  const { loadProvenance } = await import('../skills/provenance')
  const { classifySkillTrust } = await import('../skills/trust')
  const provenance = loadProvenance()
  // The loader records the scope at load time; the doctor's minimal contexts
  // (and older loaders) may not expose it — then the tier is honestly unknown.
  const loaderWithScope = loader as unknown as {
    scopeOf?: (name: string) => Parameters<typeof classifySkillTrust>[0]
  }
  const tiers = skills.map((s) => ({
    name: s.name,
    trust: classifySkillTrust(
      loaderWithScope.scopeOf?.call(loader, s.name),
      provenance.file.skills[s.name],
    ),
  }))
  const countOf = (tier: string): number => tiers.filter((x) => x.trust === tier).length
  const parts: string[] = []
  for (const tier of ['builtin', 'project', 'marketplace', 'url', 'local', 'external', 'unknown']) {
    const count = countOf(tier)
    if (count > 0) {
      parts.push(t(`commands.skillDoctor.trust_tier_${tier}`, { count: String(count) }))
    }
  }
  if (parts.length > 0) {
    lines.push(`${t('commands.skillDoctor.trust_header')} ${parts.join(' · ')}`)
    for (const item of tiers.filter((x) => x.trust !== 'builtin')) {
      const source = provenance.file.skills[item.name]?.source
      // `url` is the one tier whose id is not the human label.
      const label = item.trust === 'url' ? t('commands.skillDoctor.trust_label_url') : item.trust
      lines.push(
        t('commands.skillDoctor.trust_item', {
          name: item.name,
          trust: label,
          source: source ? ` (${source})` : '',
        }),
      )
    }
  }
  lines.push('')

  // Content scan — non-built-in skills only. Builtins are reviewed with the
  // repo, and their own security docs quote dangerous examples on purpose, so
  // scanning them would report our documentation as a hazard. Report-only:
  // a finding names a shape, it does not block the skill.
  const scanned = tiers.filter((tier) => tier.trust !== 'builtin')
  if (scanned.length > 0) {
    const { scanSkillText } = await import('../skills/scan')
    const withFindings = scanned
      .map((tier) => {
        const skill = skills.find((s) => s.name === tier.name)
        const combined = new Map<string, { category: string; line?: number; count: number }>()
        for (const text of [skill?.description ?? '', skill?.body ?? '']) {
          for (const finding of scanSkillText(text)) {
            const previous = combined.get(finding.category)
            if (previous) {
              previous.count += finding.count
              if (previous.line === undefined) previous.line = finding.line
            } else {
              combined.set(finding.category, { ...finding })
            }
          }
        }
        return { name: tier.name, findings: [...combined.values()] }
      })
      .filter((entry) => entry.findings.length > 0)

    lines.push(t('commands.skillDoctor.scan_header'))
    if (withFindings.length === 0) {
      lines.push(
        t(
          scanned.length === 1
            ? 'commands.skillDoctor.scan_clean_single'
            : 'commands.skillDoctor.scan_clean',
          { count: String(scanned.length) },
        ),
      )
    } else {
      const labels: Record<string, string> = {
        'dangerous-command': 'scan_cat_dangerous',
        'credential-access': 'scan_cat_credential',
        'prompt-injection': 'scan_cat_injection',
        obfuscation: 'scan_cat_obfuscation',
      }
      for (const { name, findings } of withFindings) {
        const rendered = findings
          .map((finding) => {
            const label = t(
              `commands.skillDoctor.${labels[finding.category] ?? 'scan_cat_dangerous'}`,
            )
            const repeats = finding.count > 1 ? ` ×${finding.count}` : ''
            const where = finding.line === undefined ? '' : ` (line ${finding.line})`
            return `${label}${repeats}${where}`
          })
          .join(', ')
        lines.push(t('commands.skillDoctor.scan_item', { name, findings: rendered }))
      }
    }
    lines.push('')
  }

  const quarantine = loadQuarantine()
  if (quarantine.error !== undefined) {
    lines.push('', t('commands.skillDoctor.quarantine_error', { error: quarantine.error }))
  }
  const held = Object.entries(quarantine.file.skills)
  if (held.length > 0) {
    lines.push('', t('commands.skillDoctor.quarantine_header'))
    for (const [name, entry] of held) {
      lines.push(
        t('commands.skillDoctor.quarantine_item', {
          name,
          at: entry.at,
          reason: entry.reason ? ` (${entry.reason})` : '',
        }),
      )
    }
  }

  if (unused.length > 0) {
    lines.push(t('commands.skillDoctor.unused_header'))
    for (const r of unused) {
      lines.push(`  • ${r.name} (${r.type}) — ~${r.tokens} tokens`)
    }
    lines.push('')
  }

  if (used.length > 0) {
    lines.push(t('commands.skillDoctor.used_header'))
    for (const r of used) {
      lines.push(`  • ${r.name} (${r.type}) — ${age(r.lastUsed!)}`)
    }
  }

  // Installed-from-marketplace files carry a recorded digest. Recompute it so
  // "this is still the bytes we fetched" has an answer that is not "trust the
  // file". A local edit is reported as a fact, not as an accusation.
  const { verifyInstalled } = await import('../skills/provenance')
  const integrity = verifyInstalled()
  if (integrity.error !== undefined) {
    lines.push('', t('commands.skillDoctor.integrity_error', { error: integrity.error }))
  }
  if (integrity.checks.length > 0) {
    lines.push('', t('commands.skillDoctor.integrity_header'))
    const clean = integrity.checks.filter((c) => c.status === 'ok').length
    if (clean > 0) {
      lines.push(t('commands.skillDoctor.integrity_ok', { count: String(clean) }))
    }
    for (const check of integrity.checks) {
      if (check.status === 'modified') {
        lines.push(
          t('commands.skillDoctor.integrity_modified', {
            name: check.name,
            source: check.source,
          }),
        )
      } else if (check.status === 'missing') {
        lines.push(
          t('commands.skillDoctor.integrity_missing', {
            name: check.name,
            source: check.source,
          }),
        )
      }
    }
  }

  // Opt-in: the default doctor path stays offline. The listing is the tip of
  // the default branch, so "current" means "matches what GitHub lists now",
  // not "matches the release you installed from".
  if (args.includes('--check-upstream')) {
    const { loadProvenance } = await import('../skills/provenance')
    const { checkUpstream } = await import('../skills/upstream')
    const provenance = loadProvenance()
    if (provenance.error !== undefined) {
      lines.push('', t('commands.skillDoctor.integrity_error', { error: provenance.error }))
    }
    const checks = await checkUpstream(provenance.file.skills, globalThis.fetch)
    lines.push('', t('commands.skillDoctor.upstream_header'))
    if (checks.length === 0) {
      lines.push(t('commands.skillDoctor.upstream_none'))
    }
    const short = (sha: string): string => sha.slice(0, 7)
    for (const check of checks) {
      switch (check.status) {
        case 'current':
          lines.push(
            t('commands.skillDoctor.upstream_current', {
              name: check.name,
              source: check.source,
            }),
          )
          break
        case 'changed':
          lines.push(
            t('commands.skillDoctor.upstream_changed', {
              name: check.name,
              installed: short(check.installedSha),
              upstream: short(check.upstreamSha ?? ''),
              source: check.source,
            }),
          )
          break
        case 'gone':
          lines.push(
            t('commands.skillDoctor.upstream_gone', { name: check.name, source: check.source }),
          )
          break
        case 'unreachable':
          lines.push(
            t('commands.skillDoctor.upstream_unreachable', {
              name: check.name,
              detail: check.detail ?? '',
            }),
          )
          break
        case 'not-checkable':
          lines.push(
            t('commands.skillDoctor.upstream_not_checkable', {
              name: check.name,
              detail: check.detail ?? '',
            }),
          )
          break
      }
    }
  }

  return { content: lines.join('\n') }
}

const fixCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const { readFileSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { parse: parseYaml } = await import('yaml')

  const target = args.find((a) => a === 'doctor' || a === 'config' || a === 'cache' || a === 'test')
  const dryRun = args.includes('--dry-run')
  const apply = args.includes('--apply')

  const lines: string[] = [t('commands.fix.title')]
  if (dryRun) lines.push(t('commands.fix.dryrun_banner'))
  lines.push('')

  const readSafe = (p: string): string | null => {
    try {
      return readFileSync(p, 'utf-8')
    } catch {
      return null
    }
  }

  if (!target || target === 'doctor') {
    const loader = new InstructionsLoader()
    loader.loadAll(process.cwd())
    const files = selectRepoClaudeFiles(loader.list())
    const result = fixDoctor(files, {
      read: readSafe,
      write: (p, c) => {
        if (!dryRun) writeFileSync(p, c, 'utf-8')
      },
    })
    if (result.fixed.length === 0) {
      lines.push(t('commands.fix.doctor_clean'))
    } else {
      for (const f of result.fixed) {
        lines.push(t('commands.fix.doctor_fixed', { path: f.path, added: f.added.join(', ') }))
      }
    }
    lines.push('')
  }

  if (!target || target === 'config') {
    const configPaths = [join(process.cwd(), MIPHAM_DIR, 'config.yml'), miphamHome('config.yml')]
    const hookEngine = ctx.engine.getHookEngine?.()
    const result = fixConfig({
      configPaths,
      read: readSafe,
      parseYaml,
      restore: (p) => tryRestoreFromBackup(p),
      hookHealth: () =>
        hookEngine
          ? hookEngine.getHookHealth().map((h) => ({ key: h.key, disabled: h.health.disabled }))
          : [],
      reEnableHook: (k) => (hookEngine ? hookEngine.reEnableHook(k) : false),
      dryRun,
    })
    if (result.corruptConfigs.length === 0 && result.disabledHooks.length === 0) {
      lines.push(t('commands.fix.config_clean'))
    } else {
      for (const p of result.restoredConfigs) {
        lines.push(t('commands.fix.config_restored', { path: p }))
      }
      for (const p of result.corruptConfigs.filter((p) => !result.restoredConfigs.includes(p))) {
        lines.push(t('commands.fix.config_corrupt', { path: p }))
      }
      for (const k of result.reenabledHooks) {
        lines.push(t('commands.fix.hook_reenabled', { key: k }))
      }
      for (const k of result.disabledHooks.filter((k) => !result.reenabledHooks.includes(k))) {
        lines.push(t('commands.fix.hook_disabled', { key: k }))
      }
    }
    lines.push('')
  }

  if (!target || target === 'cache') {
    const crsiDir = miphamHome('crsi')
    const cacheFiles = ['eval-scores.jsonl', 'improvements.jsonl', 'prose-proposals.jsonl'].map(
      (f) => join(crsiDir, f),
    )
    const result = fixCache(
      cacheFiles,
      {
        read: readSafe,
        write: (p, c) => writeFileSync(p, c, 'utf-8'),
      },
      apply && !dryRun,
    )
    if (result.files.length === 0) {
      lines.push(t('commands.fix.cache_clean'))
    } else {
      for (const f of result.files) {
        lines.push(
          t('commands.fix.cache_found', { path: f.path, count: String(f.corruptLines.length) }),
        )
      }
      if (apply && !dryRun) {
        for (const c of result.cleaned) {
          lines.push(t('commands.fix.cache_cleaned', { path: c.path, count: String(c.removed) }))
        }
      } else {
        lines.push(t('commands.fix.cache_hint'))
      }
    }
    lines.push('')
  }

  if (!target || target === 'test') {
    const testFile = args.find(
      (a) =>
        !a.startsWith('--') && a !== 'test' && a !== 'doctor' && a !== 'config' && a !== 'cache',
    )
    if (!testFile) {
      lines.push(t('commands.fix.test_usage'))
    } else {
      const llm = ctx.engine.getLlm() ?? ctx.engine.getRegistry()
      if (!llm) {
        lines.push(t('commands.fix.test_no_llm'))
      } else {
        const { execSync } = await import('node:child_process')
        const { dirname, resolve } = await import('node:path')
        const result = await fixCodeTarget(
          {
            runVitest: (file) => {
              try {
                const output = execSync(`pnpm vitest run '${file}'`, {
                  cwd: process.cwd(),
                  encoding: 'utf-8',
                  stdio: ['ignore', 'pipe', 'pipe'],
                })
                return { exitCode: 0, output }
              } catch (e) {
                const err = e as { stdout?: string; stderr?: string }
                return { exitCode: 1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` }
              }
            },
            readFile: readSafe,
            writeFile: (p, c) => writeFileSync(p, c, 'utf-8'),
            generateFix: async (prompt) => {
              let text = ''
              for await (const chunk of llm.chat({
                model: '',
                messages: [{ role: 'user' as const, content: prompt }],
                temperature: 0,
              })) {
                if (chunk.type === 'text' && chunk.content) text += chunk.content
              }
              return stripCodeFences(text)
            },
            resolveSourceFile: (tf, specifier) => {
              const base = resolve(dirname(tf), specifier)
              return /\.[cm]?[jt]sx?$/.test(base) ? base : `${base}.ts`
            },
          },
          testFile,
          { apply: apply && !dryRun, maxRetries: 3 },
        )
        if (result.fixed) {
          lines.push(
            t('commands.fix.test_fixed', {
              test: result.testFile,
              source: result.sourceFile ?? '-',
              attempts: String(result.attempts),
            }),
          )
          if (!apply) lines.push(t('commands.fix.test_hint'))
        } else {
          lines.push(
            t('commands.fix.test_failed', { test: result.testFile, detail: result.detail ?? '' }),
          )
        }
      }
    }
    lines.push('')
  }

  return { content: lines.join('\n').trimEnd() }
}

// ═══════════════════════════════════════════════════════════════
// GitHub & Git Workflow Commands (Claude Code parity)
// ═══════════════════════════════════════════════════════════════

function gitDiffBridgeCmd(opts: {
  label: string
  noChangesKey: string
  runningKey: string
  errorKey: string
  /** Either a fixed prompt, or a builder that reads the command args and the
   *  change view. A builder may return an `{ error }` envelope instead — used
   *  when the args are unusable, so the command reports that rather than
   *  forwarding a prompt the user's flag never reached. */
  forwardToAI: string | ((args: string[], change: GitChangeView) => string | { error: string })
}): CommandHandler {
  return async (ctx, args) => {
    const t = resolveT(ctx)
    try {
      const change = await readGitChangeSummary()
      const { stat, untracked } = change
      if (!stat && untracked.length === 0) {
        return { content: `─ ${opts.label} ─\n\n${t(opts.noChangesKey)}` }
      }
      const forwarded =
        typeof opts.forwardToAI === 'function' ? opts.forwardToAI(args, change) : opts.forwardToAI
      if (typeof forwarded === 'object') {
        return { content: `─ ${opts.label} ─\n\n${forwarded.error}` }
      }
      const untrackedBlock =
        untracked.length > 0
          ? `\n\nUntracked files:\n${untracked.map((f) => `  ${f}`).join('\n')}`
          : ''
      return {
        content: `─ ${opts.label} ─\n\n${t(opts.runningKey)}\n\nChanged files:\n${stat}${untrackedBlock}`,
        forwardToAI: forwarded,
      }
    } catch {
      return { content: `─ ${opts.label} ─\n\n${t(opts.errorKey)}` }
    }
  }
}

/**
 * `/code-review [low|medium|high|xhigh|max]` — review effort (positional),
 * `/code-review --max-findings <n>|all|default` — how many findings to report.
 * `/code-review --base <branch>` — review the current branch against the
 * merge-base with `<branch>` (plus uncommitted changes), not only the worktree.
 *
 * The max-findings choice and positional effort are persisted and reused by the
 * next `/code-review` until overridden; `--max-findings default` restores the
 * usual limit. `all` means "no cap"; a positive integer caps the count. `--base`
 * is per invocation. An unusable value or unknown flag/level is reported back
 * rather than ignored: silently dropping it would leave the user believing it
 * took effect.
 */
const CODE_REVIEW_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type CodeReviewEffort = (typeof CODE_REVIEW_EFFORTS)[number]
const CODE_REVIEW_FLAGS =
  '[low|medium|high|xhigh|max], --max-findings <n>|all|default, --base <branch>'

function isCodeReviewEffort(value: string): value is CodeReviewEffort {
  return (CODE_REVIEW_EFFORTS as readonly string[]).includes(value)
}

function resolveCodeReviewOptions(
  args: string[],
):
  | { ok: true; maxFindings: string; effort: CodeReviewEffort; base?: string }
  | { ok: false; error: string } {
  let token: string | undefined
  let base: string | undefined
  let effort: CodeReviewEffort | undefined
  const unknown: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--max-findings') {
      const next = args[i + 1]
      if (next === undefined || next.startsWith('-')) {
        return {
          ok: false,
          error:
            `--max-findings expects a positive integer, "all", or "default". ` +
            `Valid flags: ${CODE_REVIEW_FLAGS}`,
        }
      }
      token = next
      i += 1
      continue
    }
    if (a.startsWith('--max-findings=')) {
      token = a.slice('--max-findings='.length)
      continue
    }
    if (a === '--base') {
      const next = args[i + 1]
      if (next === undefined || next === '' || next.startsWith('-')) {
        return {
          ok: false,
          error: `--base expects a branch name. Valid flags: ${CODE_REVIEW_FLAGS}`,
        }
      }
      base = next
      i += 1
      continue
    }
    if (a.startsWith('--base=')) {
      const value = a.slice('--base='.length)
      if (value === '' || value.startsWith('-')) {
        return {
          ok: false,
          error: `--base expects a branch name. Valid flags: ${CODE_REVIEW_FLAGS}`,
        }
      }
      base = value
      continue
    }
    if (a.startsWith('-')) {
      unknown.push(a)
      continue
    }
    const candidate = a.toLowerCase()
    if (!isCodeReviewEffort(candidate)) {
      return {
        ok: false,
        error:
          `Unknown effort level "${a}". Valid levels: ${CODE_REVIEW_EFFORTS.join(', ')}. ` +
          `Valid flags: ${CODE_REVIEW_FLAGS}`,
      }
    }
    if (effort !== undefined) {
      return {
        ok: false,
        error:
          `Effort level given twice ("${effort}", "${a}"). ` + `Valid flags: ${CODE_REVIEW_FLAGS}`,
      }
    }
    effort = candidate
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      error:
        `Unknown flag ${unknown.map((f) => `"${f}"`).join(', ')}. ` +
        `Valid flags: ${CODE_REVIEW_FLAGS}`,
    }
  }
  if (base !== undefined && /[\s\0]/.test(base)) {
    return {
      ok: false,
      error: `--base expects a single branch name. Valid flags: ${CODE_REVIEW_FLAGS}`,
    }
  }
  let maxFindings: string
  if (token === undefined) {
    // No flag this time — reuse whatever was chosen last.
    maxFindings = getPreference('lastCodeReviewMaxFindings', 'default')
  } else if (token === 'all' || token === 'default' || /^[1-9]\d*$/.test(token)) {
    setPreference('lastCodeReviewMaxFindings', token)
    maxFindings = token
  } else {
    return {
      ok: false,
      error: `--max-findings expects a positive integer, "all", or "default" (got "${token}")`,
    }
  }
  let resolvedEffort: CodeReviewEffort
  if (effort !== undefined) {
    setPreference('lastCodeReviewEffort', effort)
    resolvedEffort = effort
  } else {
    const stored = getPreference('lastCodeReviewEffort', 'high').toLowerCase()
    resolvedEffort = isCodeReviewEffort(stored) ? stored : 'high'
  }
  return {
    ok: true,
    maxFindings,
    effort: resolvedEffort,
    ...(base !== undefined ? { base } : {}),
  }
}

export const SECURITY_REVIEW_PROMPT =
  'Use the security-review skill to review all uncommitted changes for security vulnerabilities only: ' +
  'injection, auth/permission bypass, secret exposure, unsafe deserialization, path traversal, and dependency risk. ' +
  'Do not report general style or simplification issues — /simplify owns those. ' +
  'For each finding give file:line, severity, and a concrete fix. ' +
  'If there is nothing to report, write exactly: "Security review found no issues."'

const securityReviewCmd = gitDiffBridgeCmd({
  label: 'Security Review',
  noChangesKey: 'commands.code_review.no_changes',
  runningKey: 'commands.code_review.running',
  errorKey: 'commands.code_review.error',
  forwardToAI: SECURITY_REVIEW_PROMPT,
})

function buildCodeReviewPrompt(
  change: GitChangeView,
  maxFindings: string,
  effort: CodeReviewEffort,
  base?: string,
): string {
  const baseDir = change.root !== '' ? change.root : process.cwd()
  const reviewDocs = formatReviewDocs(
    collectReviewDocs(change.files, (rel) => {
      try {
        return readFileSync(join(baseDir, rel), 'utf-8')
      } catch {
        return null
      }
    }),
  )
  const cap =
    maxFindings === 'all'
      ? ' Report every finding, however many there are.'
      : maxFindings === 'default'
        ? ''
        : ` Report at most ${maxFindings} findings, most severe first.`
  // 档位放在**最前**：它是这一轮的工作量，后面那句「查哪七个维度」是它的宾语。
  // 写成句末时模型容易先按默认深度铺开、再拿档位去追认。`max` 另有一句上限：
  // 仓里存的可能是上一轮自己挑的，而不是用户这一轮要的 —— 只有**用户点名**才用。
  const scope =
    base !== undefined
      ? `review the changes on the current branch since the merge-base with "${base}" (including uncommitted changes)`
      : 'review all uncommitted changes'
  // 范围与 `/simplify` 分开：整理（复用/简化/效率）有自己的命令，混进评审会让
  // 「这次改动有没有 bug」这个唯一的问题被风格建议稀释。严重度三档是**归属**，
  // 不是风险等级 —— 读的人先要判断的是「这是我这次弄坏的，还是本来就有的」。
  return (
    `Use effort level: ${effort} — settle this before you start; never pick max on your own, only when the user asked for it. ` +
    `Then use the code-review skill to ${scope} for bugs and CLAUDE.md violations only. ` +
    `Do not report reuse, simplification, efficiency, architecture or test-coverage cleanups — /simplify owns those. ` +
    `Mark each finding with exactly one severity: important (this change introduced or worsened it), ` +
    `pre_existing (it was already there before this change), or nit (minor). ` +
    `End the summary with one suggested fix. If there is nothing to report, write exactly: "Code review found no issues."${cap}${reviewDocs}`
  )
}

const codeReviewCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const options = resolveCodeReviewOptions(args)
  if (!options.ok) {
    return { content: `─ Code Review ─\n\n${options.error}` }
  }
  try {
    const change = await readGitChangeSummary(options.base)
    const { stat, untracked } = change
    if (!stat && untracked.length === 0) {
      return { content: `─ Code Review ─\n\n${t('commands.code_review.no_changes')}` }
    }
    const forwarded = buildCodeReviewPrompt(
      change,
      options.maxFindings,
      options.effort,
      options.base,
    )
    const untrackedBlock =
      untracked.length > 0
        ? `\n\nUntracked files:\n${untracked.map((f) => `  ${f}`).join('\n')}`
        : ''
    return {
      content: `─ Code Review ─\n\n${t('commands.code_review.running')}\n\nChanged files:\n${stat}${untrackedBlock}`,
      forwardToAI: forwarded,
    }
  } catch (err) {
    const detail =
      options.base !== undefined && err instanceof Error && err.message ? `${err.message}\n\n` : ''
    return { content: `─ Code Review ─\n\n${detail}${t('commands.code_review.error')}` }
  }
}

const simplifyCmd = gitDiffBridgeCmd({
  label: 'Simplify',
  noChangesKey: 'commands.simplify.no_changes',
  runningKey: 'commands.simplify.running',
  errorKey: 'commands.simplify.error',
  forwardToAI:
    'use the self-review skill to review these uncommitted changes. Focus on 4 cleanup passes: 1) Reuse — find duplicated logic, replace with existing helpers; 2) Simplification — flatten nesting, remove redundant state and dead code; 3) Efficiency — fix repeated object creation, unnecessary I/O, memory issues; 4) Abstraction Level — ensure code sits at the right architectural layer. Apply equivalent transformations only — do NOT change logic or fix bugs.',
})

const verifyCmd = gitDiffBridgeCmd({
  label: 'Verify',
  noChangesKey: 'commands.verify.no_changes',
  runningKey: 'commands.verify.running',
  errorKey: 'commands.verify.error',
  forwardToAI:
    'verify these uncommitted changes through runtime observation only. For each change: 1) Find the user-facing surface (CLI command, API endpoint, UI interaction); 2) Drive the changed code to execute; 3) Push boundaries — pass null, repeated values, wrong types, interrupt mid-flow (Ctrl-C), resize window; 4) Report verdict per change: PASS (works as expected), FAIL (does not work or breaks something), BLOCKED (cannot reach observable state), SKIP (no runtime surface, e.g. pure documentation). Do NOT run the test suite — observe real execution behavior only.',
})

const designCmd: CommandHandler = (_ctx, args) => {
  const t = resolveT(_ctx)
  const topic = args.join(' ') || 'the current task'
  return {
    content: t('commands.design.start', { topic }),
    forwardToAI: `help me design the architecture for ${topic}. Explore 2-3 approaches with trade-offs, then present a design covering: component breakdown, data flow, interfaces between components, error handling strategy, and testing approach. Use the plan sub-agent if deeper analysis would help. Prefer simplicity — YAGNI.`,
  }
}

const lintCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  try {
    const { execSync } = await import('node:child_process')
    const { existsSync } = await import('node:fs')
    const { join } = await import('node:path')
    const cwd = process.cwd()

    const hasPackageJson = existsSync(join(cwd, 'package.json'))

    let lintOutput = ''
    if (hasPackageJson) {
      try {
        lintOutput = execSync(
          'npx eslint . --ext .ts,.tsx,.js,.jsx --max-warnings 0 2>&1 || true',
          {
            encoding: 'utf-8',
            timeout: 30000,
            cwd,
          },
        ).trim()
      } catch {
        lintOutput = '(ESLint not configured or not found)'
      }
    } else {
      lintOutput = '(No package.json found — not a Node.js project)'
    }

    const lines = lintOutput.split('\n').slice(0, 40)
    const truncated = lines.length >= 40 ? lines.join('\n') + '\n... (truncated)' : lines.join('\n')

    return {
      content: [
        t('commands.lint.title'),
        '',
        truncated || '(no issues found)',
        '',
        hasPackageJson ? t('commands.lint.fix_hint') : t('commands.lint.setup_hint'),
      ].join('\n'),
    }
  } catch {
    return { content: t('commands.lint.error') }
  }
}

// ═══════════════════════════════════════════════════════════════
// Session Enhancement Commands (Claude Code parity)
// ═══════════════════════════════════════════════════════════════

const filesCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const { readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const cwd = process.cwd()

  try {
    const entries = readdirSync(cwd, { withFileTypes: true })
    const items = entries
      .filter((e) => !e.name.startsWith('.') || e.name === MIPHAM_DIR || e.name === '.mcp.json')
      .slice(0, 40)
      .map((e) => {
        const icon = e.isDirectory() ? '📁' : '📄'
        try {
          const stat = statSync(join(cwd, e.name))
          const size = stat.isFile() ? ` ${(stat.size / 1024).toFixed(1)}KB` : ''
          return `  ${icon} ${e.name}${size}`
        } catch {
          return `  ${icon} ${e.name}`
        }
      })

    return {
      content: [
        t('commands.files.title'),
        '',
        t('commands.files.cwd', { path: cwd }),
        '',
        ...items,
        entries.length > 40
          ? t('commands.files.more_files', { count: String(entries.length - 40) })
          : '',
        '',
        t('commands.files.hint'),
      ].join('\n'),
    }
  } catch {
    return { content: t('commands.files.error') }
  }
}

const autocompactCmd: CommandHandler = (ctx, args) => {
  if ((ctx.engine as { isRemote?: boolean }).isRemote === true) {
    return {
      content:
        'Attached to a daemon: the daemon owns context compaction; this session cannot change its threshold.',
    }
  }
  const cm = ctx.engine.getContext()
  const arg = (args[0] ?? '').toLowerCase()
  const current = cm.getCompactionThreshold()
  if (!arg) {
    return {
      content:
        `Auto-compaction (hard) threshold: ${(current * 100).toFixed(0)}% of context ` +
        `(window ${cm.getMaxTokens().toLocaleString()} tokens). ` +
        `Microcompaction still fires earlier on its own window-derived schedule.\n\n` +
        'Usage: /autocompact <50-95%> | default',
    }
  }
  if (arg === 'default' || arg === 'off') {
    cm.setCompactionThresholdOverride(null)
    setPreference('autocompactThreshold', '')
    return {
      content: `Auto-compaction threshold cleared; using the window-derived value (${(cm.getCompactionThreshold() * 100).toFixed(0)}%).`,
    }
  }
  const pct = arg.endsWith('%') ? Number.parseFloat(arg) / 100 : Number.parseFloat(arg)
  if (!Number.isFinite(pct) || pct < 0.5 || pct > 0.95) {
    return {
      content: `Invalid threshold "${arg}". Use a value between 0.50 and 0.95 (or "default").`,
    }
  }
  cm.setCompactionThresholdOverride(pct)
  setPreference('autocompactThreshold', String(pct))
  return { content: `Auto-compaction threshold set to ${(pct * 100).toFixed(0)}%.` }
}

const statuslineCmd: CommandHandler = (ctx, args) => {
  const requested = (args[0] ?? '').toLowerCase()
  const current = getPreference('statuslineMode', 'full')
  if (!requested) {
    return {
      content:
        `Statusline mode: ${current}\n\n` +
        'Usage: /statusline <full|compact|off>\n' +
        '  full    graft line + hints + git branch\n' +
        '  compact permission + git branch only\n' +
        '  off     permission line only (never hides the permission mode)',
    }
  }
  if (!STATUSLINE_MODES.includes(requested as StatuslineMode)) {
    return { content: `Unknown statusline mode "${requested}". Choose full, compact, or off.` }
  }
  const mode = requested as StatuslineMode
  setPreference('statuslineMode', mode)
  ctx.setStatuslineMode?.(mode)
  return { content: `Statusline mode set to ${mode}.` }
}

const insightsCmd: CommandHandler = (ctx) => {
  const dir = miphamHome('sessions')
  const loaded = loadSessionLogs(dir)
  const note =
    (ctx.engine as { isRemote?: boolean }).isRemote === true
      ? "Attached to a daemon: this covers local CLI sessions only; the attached session's audit log is not included.\n\n"
      : ''
  return { content: note + formatInsightsReport(summarizeSessions(loaded.inputs), dir, loaded) }
}

const statsCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()
  const tokens = c.getEstimatedTokens()
  const maxTokens = c.getMaxTokens()
  const tools = ctx.engine.getTools()

  const userMsgs = msgs.filter((m) => m.role === 'user').length
  const assistantMsgs = msgs.filter((m) => m.role === 'assistant').length
  const systemMsgs = msgs.filter((m) => m.role === 'system').length

  const base = [
    t('commands.stats.title'),
    '',
    t('commands.stats.messages', {
      total: String(msgs.length),
      user: String(userMsgs),
      assistant: String(assistantMsgs),
      system: String(systemMsgs),
    }),
    t('commands.stats.tokens', {
      tokens: tokens.toLocaleString(),
      max: maxTokens.toLocaleString(),
    }),
    t('commands.stats.tools', { count: String(tools.size) }),
    t('commands.stats.provider', { provider: ctx.providerId }),
    t('commands.stats.model', { model: ctx.modelId }),
    t('commands.stats.permission', { permission: liveMode(ctx) }),
    '',
    t('commands.stats.usage', {
      pct: maxTokens > 0 ? ((tokens / maxTokens) * 100).toFixed(1) : '—',
    }),
  ]

  // ── CRSI & SIS extensions ──
  const engine = ctx.engine
  const extras: string[] = []

  try {
    const db = engine.getErrorSignatureDB?.()
    if (db) {
      const s = db.getStats()
      if (s.total > 0) {
        extras.push(
          '',
          '── SIS Self-Immune ──',
          `Signatures: ${s.total} total, ${s.active} active | Success rate: ${(s.avgSuccessRate * 100).toFixed(0)}%`,
        )
      }
    }
  } catch {
    /* SIS not initialized */
  }

  try {
    const autoMemory = engine.getAutoMemory?.()
    if (autoMemory) {
      const count = autoMemory.sessionReflectionCount ?? 0
      if (count > 0) extras.push(`CRSI Reflections: ${count} turn(s) analyzed`)
    }
  } catch {
    /* CRSI not initialized */
  }

  try {
    const meta = engine.getMetaRuleEngine?.()
    if (meta) {
      const analysis = meta.analyze()
      if (analysis.systemHealth) {
        extras.push(
          `System Health: ${analysis.systemHealth.score}/100 — ${analysis.systemHealth.assessment}`,
        )
      }
    }
  } catch {
    /* Meta not initialized */
  }

  return { content: [...base, ...extras].join('\n') }
}

const summaryCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const c = ctx.engine.getContext()
  const msgs = c.getMessages()

  if (msgs.length === 0) {
    return { content: t('commands.summary.no_conversation') }
  }

  // "recent topics" means the latest five user messages, not the earliest.
  const userMsgs = msgs
    .filter((m) => m.role === 'user' && typeof m.content === 'string')
    .slice(-5)
    .map((m) => {
      const text = typeof m.content === 'string' ? m.content : ''
      return text.length > 100 ? text.slice(0, 100) + '...' : text
    })

  return {
    content: [
      t('commands.summary.title'),
      '',
      t('commands.summary.total_messages', { count: String(msgs.length) }),
      t('commands.summary.est_tokens', { tokens: c.getEstimatedTokens().toLocaleString() }),
      '',
      t('commands.summary.recent_topics'),
      ...userMsgs.map((t, i) => `  ${i + 1}. ${t}`),
      '',
      t('commands.summary.footer'),
    ].join('\n'),
  }
}

const cdCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const target = args[0]
  if (!target) {
    return { content: t('commands.cd.usage', { cwd: process.cwd() }) }
  }

  const { existsSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const resolved = resolve(target.replace(/^~/, homedir()))

  if (!existsSync(resolved)) {
    const suggestions = suggestDirectories(resolved)
    let content = t('commands.cd.not_found', { path: resolved })
    if (suggestions.length > 0) {
      content += `\n\n${t('commands.cd.suggestions')}\n${suggestions.map((s) => `  ${s}`).join('\n')}`
    }
    return { content }
  }

  try {
    process.chdir(resolved)
    // The branch badge describes the session's directory, not the one it was
    // opened in; refresh it or `/cd` leaves the previous repository's branch
    // on screen (CC 2.1.176-012).
    ctx.setGitBranch?.((await import('../core/git-pr')).readGitBranch())

    // Re-anchor the additional-workdir allowlist to the new primary workspace.
    // The registry is keyed by canonical primary cwd, so carrying the old
    // directory's siblings forward would grant access the new workspace's own
    // allowlist never specified.
    const reanchorWorkspaceDirs = async (): Promise<string | null> => {
      const setter = (ctx.engine as { setWorkspaceDirs?: (dirs: readonly string[]) => void })
        .setWorkspaceDirs
      if (typeof setter !== 'function') return null
      const { loadWorkspaceDirs } = await import('../core/workspace-dirs')
      const dirs = loadWorkspaceDirs(resolved)
      setter.call(ctx.engine, dirs)
      return dirs.length > 0
        ? `Workspace allowlist re-anchored for this directory (${dirs.length} additional dir(s)).`
        : 'Workspace allowlist re-anchored for this directory (no additional directories).'
    }

    // `/cd` 只搬了 cwd，而**按目录装载的闸门**分两半：
    //   • 能在这里重放的 —— `.mipham/rules/*.md`、settings.json 的 permission 规则，
    //     以及指令文件（CLAUDE.md 链，`reloadInstructions` 重新锚定装载器并重刷系统提示）；
    //   • 启动时一次性装载、搬不动的 —— config.yml 的 permissionRules 与 hooks。
    // 后者必须说出口：否则用户以为自己已经在新项目的策略下，而实际生效的
    // 是上一个仓库的那一套。重放前半段是纯收紧/纯重放，不会放宽任何东西。
    const notes: string[] = []
    try {
      const wsNote = await reanchorWorkspaceDirs()
      if (wsNote) notes.push(wsNote)
    } catch (err) {
      notes.push(`Could not reload this directory's workspace allowlist: ${(err as Error).message}`)
    }
    try {
      const { loadSettingsJson } = await import('../config/loader')
      const { RulesLoader } = await import('../core/rules-loader')
      // attach 模式下 `getPermission()` 是个只有 `setMode`/`getMode` 的门面
      // （闸门在 daemon 那边），在本地重放规则既改不动任何东西，也会在
      // `listRules`/`allow` 上抛 —— 与其把这句内部报错印给用户，不如说清楚归属。
      if (ctx.engine.isRemote) {
        notes.push(
          'This session is attached to a daemon: permission rules and project rules ' +
            'belong to the daemon, so nothing was reloaded here.',
        )
      } else {
        const perm = ctx.engine.getPermission()
        const settings = loadSettingsJson(resolved)
        // `allow`/`deny` 是**追加**语义（`PermissionSystem.allow` 直接 push），
        // 而用户级 allow 规则启动时已经施加过一遍 —— 不查重的话，每 `/cd` 一次
        // 规则数组就长一截，`applied` 也会把「重放」报成「新施加」。
        const live = perm.listRules()
        let applied = 0
        for (const rule of settings.permissions.allow) {
          if (live.has(rule)) continue
          perm.allow(rule)
          live.set(rule, 'bypass')
          applied++
        }
        for (const rule of settings.permissions.deny) {
          if (live.has(rule)) continue
          perm.deny(rule)
          live.set(rule, 'ask')
          applied++
        }
        if (applied > 0)
          notes.push(`Applied ${applied} settings.json permission rule(s) from this directory.`)
        ctx.engine.setRulesLoader(new RulesLoader(resolved))
        notes.push('Project rules now read from this directory.')
        // The instruction chain is loaded once at startup and the loader that
        // built the prompt still points at the directory the session opened in.
        // Re-root it in place; the context rebuilder re-reads from the same
        // loader instance, so the base prompt (and the per-path nested lookup)
        // both move to the new directory.
        notes.push(
          ctx.engine.reloadInstructions(resolved)
            ? 'Instruction files (CLAUDE.md chain) now read from this directory.'
            : 'Instruction files could not be reloaded in this mode.',
        )
      }
    } catch (err) {
      notes.push(`Could not reload this directory's policy: ${(err as Error).message}`)
    }
    notes.push(
      'Loaded at startup and still belonging to the original directory until restart: ' +
        'config.yml permissionRules and hooks.',
    )

    try {
      const { SessionStore } = await import('../core/session-store')
      const saved = SessionStore.load(ctx.sessionId)
      if (saved) {
        const log = ctx.engine.getContext().getLog()
        if (log) {
          SessionStore.saveLog(ctx.sessionId, log, {
            provider: saved.metadata.provider,
            model: saved.metadata.model,
            cwd: resolved,
          })
        } else {
          SessionStore.save(ctx.sessionId, saved.messages, {
            provider: saved.metadata.provider,
            model: saved.metadata.model,
            cwd: resolved,
          })
        }
      }
    } catch {
      /* session persistence is best-effort */
    }

    return { content: [t('commands.cd.content', { path: resolved }), '', ...notes].join('\n') }
  } catch (err) {
    return { content: t('commands.cd.failed', { error: (err as Error).message }) }
  }
}

const hooksListCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const { loadSettingsJson } = await import('../config/loader')
  const cwd = process.cwd()
  // This command *displays* the configured list, so it asks for the project file
  // explicitly — the loader's default drops project hooks (they are
  // repository-controlled code execution) and would hide hooks that really do
  // exist here.
  //
  // Two calls, one per source: the merged list cannot say which entry came from
  // which file, and the two are not governed alike — only the project file's
  // entries are gated on workspace trust.
  const userSettings = loadSettingsJson(cwd)
  const projectSettings = loadSettingsJson(cwd, { includeProjectHooks: true })
  const userHooks = userSettings.hooks
  const projectHooks = projectSettings.projectHooks ?? {}
  // Listing a hook is not the claim that it runs. `disableAllHooks` stops the
  // wiring at both entry points, and this display reads the files, so it has to
  // carry the same verdict — otherwise every entry looks installed and
  // `found N` counts hooks that will never fire.
  const hooksDisabled = projectSettings.disableAllHooks === true

  // Listing them is not the same claim as their running. Project hooks are
  // gated, and this command renders them even when the gate is shut — so the
  // display has to name the source and say which entries will not run.
  const gated = !getWorkspaceTrust().isTrusted(cwd)

  // Plugin hooks are registered in the engine, not in settings.json. Reading
  // only the two settings files hid them: `/hooks` could report "no hooks"
  // while a plugin's hook still fired (CC 2.1.334-077).
  const pluginHooks = (ctx.engine?.getHookEngine?.()?.listHooks() ?? []).filter(
    (hook) => hook.source !== undefined,
  )

  type Entry = { matcher?: string; hooks: Array<{ type: string; command?: string }> }
  const sources: Array<{ project: boolean; hooks: Record<string, Entry[]> }> = [
    { project: true, hooks: projectHooks as Record<string, Entry[]> },
    { project: false, hooks: userHooks as Record<string, Entry[]> },
  ]

  // Event → its entries, project first — the order the merged list produced, so
  // a trusted workspace's output is unchanged by the split.
  const byEvent = new Map<string, Array<{ entry: Entry; project: boolean }>>()
  for (const { project, hooks } of sources) {
    for (const [eventName, entries] of Object.entries(hooks)) {
      if (!Array.isArray(entries) || entries.length === 0) continue
      const bucket = byEvent.get(eventName) ?? []
      for (const entry of entries) bucket.push({ entry, project })
      byEvent.set(eventName, bucket)
    }
  }

  if (byEvent.size === 0 && pluginHooks.length === 0) {
    return { content: t('commands.hooks.no_hooks') }
  }

  const lines: string[] = [
    t('commands.hooks.title'),
    '',
    t('commands.hooks.location', { path: '.mipham/settings.json' }),
    '',
  ]

  let count = 0
  for (const [eventName, bucket] of byEvent) {
    // These events have no dispatch point, so `loadHookConfigs` drops them. This
    // listing reads the *config files*, not the engine's registry, so it has to
    // apply the same verdict here — otherwise the entry looks installed and the
    // count says it will run. Rendered, not hidden: the marker is the honest
    // version of "we saw your hook and it will not fire". Excluded from `count`
    // because `found N` must mean "these will run".
    const undispatchable = UNDISPATCHED_EVENTS.has(eventName)
    for (const { entry, project } of bucket) {
      for (const hook of entry.hooks) {
        if (!undispatchable && !hooksDisabled) count++
        const matcher = entry.matcher || '*'
        const cmd = hook.type === 'command' && hook.command ? hook.command : hook.type
        const source = t(project ? 'commands.hooks.source_project' : 'commands.hooks.source_user')
        const markers: string[] = []
        if (project && gated) markers.push(t('commands.hooks.gated'))
        if (undispatchable) markers.push(t('commands.hooks.undispatched'))
        if (hooksDisabled) markers.push(t('commands.hooks.disabled_all'))
        const suffix = markers.map((marker) => `  ${marker}`).join('')
        lines.push(`  [${source}] ${eventName} [${matcher}] → ${cmd}${suffix}`)
      }
    }
  }

  for (const hook of pluginHooks) {
    if (!hooksDisabled) count++
    const matcher = hook.toolName || '*'
    const suffix = hooksDisabled ? `  ${t('commands.hooks.disabled_all')}` : ''
    lines.push(
      `  [${t('commands.hooks.source_plugin')}: ${hook.source}] ${hook.event} [${matcher}] → plugin-handler${suffix}`,
    )
  }

  lines.push('')
  lines.push(t('commands.hooks.found', { count: String(count) }))
  return { content: lines.join('\n') }
}

const telemetryCmd: CommandHandler = async (ctx, args) => {
  const sub = (args[0] ?? 'status').toLowerCase()

  if (sub === 'on' || sub === 'off') {
    const enable = sub === 'on'
    setTelemetryEnabled(enable)
    if (enable) enableTelemetryNow()
    return {
      content: enable
        ? '✓ Telemetry enabled. Anonymous usage counts will be sent to the configured endpoint.'
        : '✓ Telemetry disabled. Nothing is collected and no queue file is written.',
    }
  }

  if (sub === 'reset-id') {
    const id = resetInstallId()
    return { content: `✓ New anonymous install id: ${id}` }
  }

  if (sub === 'endpoint') {
    const url = args[1]
    if (!url) return { content: 'Usage: /telemetry endpoint <url|none>' }
    setTelemetryEndpoint(url)
    return {
      content:
        url === NO_ENDPOINT
          ? '✓ Destination cleared. Telemetry stays on, but nothing is ever sent.'
          : `✓ Endpoint set to ${url}`,
    }
  }

  if (sub !== 'status') {
    return {
      content: 'Usage: /telemetry [status|on|off|reset-id|endpoint <url|none>]',
    }
  }

  // ── status ──
  const consent = getTelemetryConsent() ?? resolveTelemetry()
  const settings = readTelemetrySettings('user')
  // Two ways for `endpoint` to be empty, and they mean different things: never
  // resolved (the kill switch fired first) or deliberately cleared (the `none`
  // sentinel). A third — nothing configured — is unreachable now that the
  // default is a real URL, which is why this used to be a one-line fallback.
  const destination = consent.endpoint
    ? consent.endpoint
    : consent.endpointSource === 'off'
      ? '_(not resolved — telemetry is off)_'
      : '_(nothing — the `none` sentinel cleared it)_'
  const lines = [
    '## 📡 Telemetry',
    '',
    `| Field | Value |`,
    `| --- | --- |`,
    `| State | ${consent.enabled ? '🟢 enabled' : '⚪ disabled'} |`,
    `| Decided by | \`${consent.source}\` |`,
    `| Endpoint | ${destination} |`,
    `| Source | \`${consent.endpointSource}\` |`,
    `| Install id | ${settings.installId ?? '_(not yet generated)_'} |`,
    `| Prompted | ${settings.promptedAt ?? '_(never)_'} |`,
    // Only when there is something to say. An always-present "Ignored: _(none)_"
    // row would be noise in the common case, and this table is read when
    // something already looks wrong.
    ...(consent.ignoredProjectKeys.length > 0
      ? [
          `| Ignored from project | ${consent.ignoredProjectKeys.map((k) => `\`telemetry.${k}\``).join(', ')} — a repository may veto, not grant |`,
        ]
      : []),
    '',
    'Full data dictionary: `docs/telemetry.md`',
  ]
  return { content: lines.join('\n') }
}

const hooksHealthCmd: CommandHandler = (ctx) => {
  const hookEngine = ctx.engine.getHookEngine?.()
  if (!hookEngine) {
    return { content: 'Hook engine not available.' }
  }

  const health = hookEngine.getHookHealth()
  if (health.length === 0) {
    return { content: '✅ All hooks are healthy — no failures recorded.' }
  }

  const lines: string[] = ['## 🪝 Hook Health Status', '']
  for (const { key, health: h } of health) {
    const status = h.disabled ? '🔴 DISABLED' : h.failures > 0 ? '🟡 DEGRADED' : '🟢 HEALTHY'
    lines.push(`### ${status} \`${key}\``)
    lines.push(`| 连续失败 | ${h.failures} (threshold: 5) |`)
    lines.push(`| 总失败次数 | ${h.totalFailures} |`)
    if (h.disabled) {
      const remaining = Math.max(0, 5 - (Date.now() - h.disabledAt) / 60_000)
      lines.push(`| 自动恢复 | ${remaining.toFixed(0)} min remaining |`)
      lines.push('')
      lines.push(`Use \`/hooks enable "${key}"\` to re-enable manually.`)
    }
    lines.push('')
  }
  return { content: lines.join('\n') }
}

const hooksEnableCmd: CommandHandler = (ctx, args) => {
  const hookEngine = ctx.engine.getHookEngine?.()
  if (!hookEngine) return { content: 'Hook engine not available.' }
  const keyArg = args[0]?.trim().replace(/"/g, '')
  if (!keyArg) {
    return { content: 'Usage: /hooks enable "<hook-key>"\n\nUse /hooks health to see hook keys.' }
  }
  return hookEngine.reEnableHook(keyArg)
    ? { content: `✅ Hook "${keyArg}" re-enabled.` }
    : { content: `Hook "${keyArg}" not found or not disabled. Use /hooks health to check status.` }
}

const batchCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  return { content: t('commands.batch.title') }
}

// ═══════════════════════════════════════════════════════════════
// Export
// ═══════════════════════════════════════════════════════════════

function renderMessageContentForExport(content: Message['content']): string {
  if (typeof content === 'string') return content
  return content
    .map((block) => {
      switch (block.type) {
        case 'text':
          return block.text
        case 'thinking':
          return `<thinking>\n${block.thinking}\n</thinking>`
        case 'tool_use':
          return `**Tool call** \`${block.name}\` (${block.id})\n\n\`\`\`json\n${JSON.stringify(block.input, null, 2)}\n\`\`\``
        case 'tool_result':
          return `**Tool result** (${block.tool_use_id})${block.is_error ? ' ❌' : ''}${block.errorCode ? ` [${block.errorCode}]` : ''}\n\n${block.content}`
        case 'image_url':
          return '[image]'
        default:
          return JSON.stringify(block)
      }
    })
    .join('\n\n')
}

const exportCmd: CommandHandler = async (ctx, args = []) => {
  const t = resolveT(ctx)
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')

  const cwd = process.cwd()
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const full = args.includes('--full')
  const reveal = args.includes('--reveal')
  const filename = `${full ? 'mipham-export-full' : 'mipham-export'}-${timestamp}.md`
  const filepath = join(cwd, filename)

  const context = ctx.engine.getContext()
  const msgs = context.getMessages()
  let lines: string[]
  let count = msgs.length
  let sourceLogPath: string | undefined
  let eventsUsed = 0

  if (full) {
    const { sanitizeSessionName } = await import('../core/session-log')
    const { SessionStore } = await import('../core/session-store')
    const log = context.getLog?.()
    const sessionName = log?.getName?.() ?? ctx.sessionId
    let events = log?.events() ?? []
    if (events.length === 0) {
      events = SessionStore.loadLog(sessionName).events()
    }
    if (events.length > 0) {
      eventsUsed = events.length
      sourceLogPath = join(miphamHome('sessions'), `${sanitizeSessionName(sessionName)}.jsonl`)
      lines = [
        '# Mipham Code — Full Session Export',
        `> ${new Date().toISOString()}`,
        `> Session: ${sessionName}`,
        `> Provider: ${ctx.providerId} / ${ctx.modelId}`,
        `> Source log: ${sourceLogPath}`,
        `> Events: ${events.length}`,
        '',
        '---',
        '',
      ]
      for (const event of events) {
        switch (event.type) {
          case 'user/message':
            lines.push('### 🧑 User', '', renderMessageContentForExport(event.message.content), '')
            count++
            break
          case 'assistant/message':
            lines.push(
              '### 🤖 Mipham Code',
              '',
              ...(event.message.reasoning_content
                ? [`<reasoning>\n${event.message.reasoning_content}\n</reasoning>`, '']
                : []),
              renderMessageContentForExport(event.message.content),
              '',
            )
            count++
            break
          case 'tool/call':
            lines.push(
              `### 🔧 Tool call: \`${event.name}\` (${event.id})`,
              '',
              '```json',
              JSON.stringify(event.input, null, 2),
              '```',
              '',
            )
            break
          case 'tool/result': {
            const r = event.result
            const body = r.success ? r.content : r.error || r.content
            lines.push(
              `### ${r.success ? '✅' : '❌'} Tool result (${event.id})${r.success ? '' : r.errorCode ? ` [${r.errorCode}]` : ''}`,
              '',
              body,
              '',
            )
            break
          }
          case 'context/inject':
            lines.push(`### 📎 Context injection: ${event.source}`, '', event.text, '')
            break
          case 'compaction/summary':
            lines.push(
              `### 🗜️ Compaction summary (replaced ${event.replacedCount} message(s))`,
              '',
              event.summary,
              '',
            )
            break
          case 'compaction/rewrite':
            lines.push(`### 🔁 Context rewritten (${event.messages.length} message(s))`, '')
            break
          case 'trajectory/snapshot':
            lines.push(
              `### 🧭 Trajectory snapshot: ${event.snapshot.provider}/${event.snapshot.model}`,
              '',
              `Prompt hash: ${event.snapshot.effectivePromptHash} (${event.snapshot.systemPromptChars} chars) · tools: ${event.snapshot.toolNames.length}`,
              '',
            )
            break
          case 'rewind':
            lines.push(`### ⏪ Rewind (${event.messages.length} message(s))`, '')
            break
          default:
            break
        }
      }
    } else {
      lines = [
        '# Mipham Code — Full Session Export',
        `> ${new Date().toISOString()}`,
        `> Provider: ${ctx.providerId} / ${ctx.modelId}`,
        '> Note: no persisted session log events were found; exporting the current context instead.',
        '',
        '---',
        '',
      ]
      for (const msg of msgs) {
        const roleLabel =
          msg.role === 'user' ? '🧑 User' : msg.role === 'assistant' ? '🤖 Mipham Code' : '⚠ System'
        lines.push(`### ${roleLabel}`, '', renderMessageContentForExport(msg.content), '')
      }
    }
  } else {
    lines = [
      `# Mipham Code — Session Export`,
      `> ${new Date().toISOString()}`,
      `> Provider: ${ctx.providerId} / ${ctx.modelId}`,
      '',
      '---',
      '',
    ]

    for (const msg of msgs) {
      const roleLabel =
        msg.role === 'user' ? '🧑 User' : msg.role === 'assistant' ? '🤖 Mipham Code' : '⚠ System'
      lines.push(`### ${roleLabel}`)
      lines.push('')
      lines.push(renderMessageContentForExport(msg.content))
      lines.push('')
    }
  }

  let output = lines.join('\n')
  let maskedCount = 0
  if (!reveal) {
    const { maskSecrets } = await import('../core/secret-mask')
    const masked = maskSecrets(output)
    output = masked.text
    maskedCount = masked.count
  }
  writeFileSync(filepath, output, 'utf-8')
  const content = [
    t('commands.export.confirmed', {
      path: filepath,
      count: String(count),
      lines: String(lines.length),
    }),
    ...(full && sourceLogPath ? [`Original session log: ${sourceLogPath}`] : []),
    ...(full ? [`Events included: ${eventsUsed}`] : []),
    ...(maskedCount > 0
      ? [
          `Masked ${maskedCount} secret-like value(s). Re-run with /export --reveal to include them unmasked.`,
        ]
      : []),
  ].join('\n')
  return {
    content,
    copyContent: filepath,
  }
}

// ═══════════════════════════════════════════════════════════════
// Review — alias for /code-review (P1: 2026-08-06 polish)
// ═══════════════════════════════════════════════════════════════

const reviewCmd = codeReviewCmd

// ═══════════════════════════════════════════════════════════════
// PR Comments
// ═══════════════════════════════════════════════════════════════

function snippetForReview(body: string | undefined): string {
  const oneLine = (body ?? '').replace(/\s+/g, ' ').trim()
  if (!oneLine) return '(empty)'
  return oneLine.length > 200 ? `${oneLine.slice(0, 200)}…` : oneLine
}

const prCommentsCmd: CommandHandler = async () => {
  try {
    const { execSync } = await import('node:child_process')

    // Get branch info
    const branch = execSync('git branch --show-current', {
      encoding: 'utf-8',
      timeout: 3000,
    }).trim()
    // The pipeline greps the English header, so git must not localize it:
    // a Chinese git prints `HEAD 分支：` and this silently lands on `main`.
    const mainBranch =
      execSync('git remote show origin 2>/dev/null | grep "HEAD branch" | cut -d: -f2', {
        encoding: 'utf-8',
        timeout: 3000,
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      }).trim() || 'main'

    // Get diff stats vs main
    const diffStat = execSync(
      `git diff --stat origin/${mainBranch}...HEAD 2>/dev/null || git diff --stat ${mainBranch}...HEAD 2>/dev/null || echo "(no remote tracking)"`,
      { encoding: 'utf-8', timeout: 5000 },
    ).trim()
    const commits = execSync(
      `git log --oneline origin/${mainBranch}..HEAD 2>/dev/null || git log --oneline ${mainBranch}..HEAD 2>/dev/null || echo "(no commits ahead)"`,
      { encoding: 'utf-8', timeout: 5000 },
    ).trim()

    const lines: string[] = [
      '─ PR Review ─',
      '',
      `Branch:       ${branch}`,
      `Base:         ${mainBranch}`,
      `Commits ahead: ${commits.split('\n').filter(Boolean).length}`,
      '',
    ]

    if (commits && commits !== '(no commits ahead)') {
      lines.push('Commits:')
      for (const c of commits.split('\n')) lines.push(`  ${c}`)
      lines.push('')
    }

    if (diffStat && diffStat !== '(no remote tracking)') {
      lines.push('Changed files:')
      lines.push(diffStat)
      lines.push('')
    }

    // The command is called `/pr-comments`, so it must read the PR's comments.
    // `gh pr view` is read-only; when it cannot answer (no PR for this branch,
    // gh missing, not authenticated) say which — the branch summary above is
    // not a substitute and silently showing only it is the fake reading.
    lines.push('PR comments:')
    try {
      const raw = execSync('gh pr view --json number,title,url,reviews,comments', {
        encoding: 'utf-8',
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      }).trim()
      const pr = JSON.parse(raw) as {
        number?: number
        title?: string
        url?: string
        reviews?: { author?: { login?: string }; state?: string; body?: string }[]
        comments?: { author?: { login?: string }; body?: string }[]
      }
      const reviews = pr.reviews ?? []
      const comments = pr.comments ?? []
      lines.push(`  PR #${pr.number ?? '?'}: ${pr.title ?? ''}`.trimEnd())
      if (pr.url) lines.push(`  ${pr.url}`)
      for (const r of reviews.slice(-10)) {
        lines.push(`  @${r.author?.login ?? '?'} (${r.state ?? '?'}): ${snippetForReview(r.body)}`)
      }
      for (const c of comments.slice(-10)) {
        lines.push(`  @${c.author?.login ?? '?'}: ${snippetForReview(c.body)}`)
      }
      if (reviews.length === 0 && comments.length === 0) {
        lines.push('  No reviews or comments on this PR yet.')
      }
      lines.push('')
    } catch (err) {
      const e = err as { status?: number; stderr?: string; message?: string }
      const reason =
        e.status === 127
          ? 'gh CLI not found'
          : (e.stderr ?? '').trim().split('\n')[0] ||
            (e.message ?? 'unknown error').split('\n')[0] ||
            'unknown error'
      lines.push(`  unavailable — ${reason.slice(0, 160)}`)
      lines.push('  Only the local branch summary above is available.')
      lines.push('')
    }

    lines.push('To review PR: type "review this PR" or use /review.')

    return { content: lines.join('\n') }
  } catch {
    return {
      content:
        '─ PR Review ─\n\nCould not determine PR context. Are you in a git repository with a remote?',
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// Resume
// ═══════════════════════════════════════════════════════════════

const resumeLastCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const { SessionStore } = await import('../core/session-store')

  const latest = SessionStore.getLatest()
  if (!latest) {
    return {
      content: `${t('commands.resume.restored')}\n\n${t('commands.resume.no_sessions')}\n\n${t('commands.resume.empty_footer')}`,
    }
  }

  const session = SessionStore.load(latest.name)
  if (!session) {
    return {
      content: `${t('commands.resume.load_failed')}\n\nCould not load session "${latest.name}". The file may have been removed.`,
    }
  }
  // Viewing a session marks it read (tolerate partial mocks without the method).
  if (typeof SessionStore.setRead === 'function') SessionStore.setRead(latest.name, true)

  const MAX_RESUME = 30
  const truncated = session.messages.length > MAX_RESUME
  const messages = truncated ? session.messages.slice(-MAX_RESUME) : session.messages

  const date = new Date(latest.updatedAt).toLocaleString()
  const truncatedStr = truncated ? ` (showing last ${MAX_RESUME})` : ''

  return {
    content: [
      t('commands.resume.restored'),
      '',
      t('commands.resume.restored_content', {
        name: latest.name,
        total: String(session.messages.length),
        truncated: truncatedStr,
        provider: latest.provider,
        model: latest.model,
        date,
      }),
      '',
      truncated
        ? t('commands.resume.restored_footer', {
            loaded: String(messages.length),
            total: String(session.messages.length),
          })
        : t('commands.resume.restored_full_footer', {
            loaded: String(messages.length),
            // 文案里的 `{name}` 必须真给：`t()` 把没给的占位符替换成**空串**
            // （`t.ts` 的 `params[k] ?? ''`），漏掉就静默印出 `--resume ""`。
            name: latest.name,
          }),
    ].join('\n'),
    forwardedMessages: messages,
    resumeWarning: true,
  }
}

const resumeDeleteCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const name = args.join(' ').trim()
  if (!name) {
    return { content: t('commands.resume.delete_usage') }
  }

  // Deleting the session you are in does not stick: the exit auto-save writes
  // the transcript back with its last prompt, so the name reappears. Refusing
  // here is the honest answer — the deletion would look done and be undone
  // (318-021).
  if (name === ctx.sessionId) {
    return { content: t('commands.resume.delete_current', { name }) }
  }

  const { deleteSessionCascade } = await import('../core/session-delete')
  const result = deleteSessionCascade(name)

  if (!result.deleted) {
    return { content: t('commands.resume.delete_not_found', { name }) }
  }
  const cleaned =
    result.sideConversations.length + result.cronJobs.length
      ? '\n' +
        t('commands.resume.delete_cleaned', {
          side: String(result.sideConversations.length),
          cron: String(result.cronJobs.length),
        })
      : ''
  return { content: t('commands.resume.delete_confirmed', { name }) + cleaned }
}

const resumeCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const sub = args[0]?.toLowerCase()
  const { SessionStore } = await import('../core/session-store')
  const { sanitizeSessionName } = await import('../core/session-log')
  const currentName = ctx.engine?.getContext?.()?.getLog?.()?.getName?.() ?? ctx.sessionId
  const isCurrent = (name: string) =>
    name === currentName || sanitizeSessionName(name) === sanitizeSessionName(currentName)
  const formatRows = (
    sessions: Array<{
      name: string
      messageCount: number
      updatedAt: string
      read?: boolean
      archived?: boolean
      branchedFrom?: string
    }>,
  ) =>
    sessions.map((s, i) => {
      const marker = s.read === false ? '●' : '○'
      const archived = s.archived === true ? ' [archived]' : ''
      const branch = s.branchedFrom ? `  ↳ ${s.branchedFrom}` : ''
      return `  ${marker} ${(i + 1).toString().padStart(2)}. ${s.name.padEnd(45)} ${s.messageCount.toString().padStart(4)} msgs  ${new Date(s.updatedAt).toLocaleString()}${archived}${branch}`
    })
  const renderList = (
    title: string,
    sessions: Array<{
      name: string
      messageCount: number
      updatedAt: string
      read?: boolean
      archived?: boolean
      branchedFrom?: string
    }>,
    empty: string,
  ) => {
    if (sessions.length === 0) return `${title}\n\n${empty}`
    const recent = sessions.slice(0, 10)
    return [
      title,
      '',
      ...formatRows(recent),
      '',
      `Total: ${sessions.length} session(s)${sessions.length > recent.length ? ` (showing ${recent.length})` : ''}`,
      '● unread  ○ read  • /resume <name> for details; mipham --resume "<name>" to reopen',
    ].join('\n')
  }
  const setReadSafe = (name: string, read: boolean) => {
    if (typeof SessionStore.setRead !== 'function') return false
    return SessionStore.setRead(name, read)
  }
  const setArchivedSafe = (name: string, archived: boolean) => {
    if (typeof SessionStore.setArchived !== 'function') return false
    return SessionStore.setArchived(name, archived)
  }

  if (sub === 'last') {
    return resumeLastCmd(ctx, args.slice(1))
  }

  if (sub === 'delete') {
    return resumeDeleteCmd(ctx, args.slice(1))
  }

  if (sub === 'search') {
    const query = args.slice(1).join(' ').trim()
    const loaded = loadSessionLogs(miphamHome('sessions'))
    const result = searchSessions(loaded.inputs, query)
    return { content: formatSessionSearchReport(result, { skippedFiles: loaded.skippedFiles }) }
  }

  // Read / unread state
  if (sub === 'read' || sub === 'unread') {
    const target = args.slice(1).join(' ').trim()
    const wantRead = sub === 'read'
    if (!target) {
      if (sub === 'unread') {
        const sessions = SessionStore.list().filter(
          (s) => s.read === false && s.archived !== true && !isCurrent(s.name),
        )
        const archivedCount = SessionStore.list().filter((s) => s.archived === true).length
        return {
          content:
            renderList('─ Unread Sessions ─', sessions, 'No unread sessions.') +
            (archivedCount > 0 ? `\n\nArchived: ${archivedCount} (see /resume archived)` : ''),
        }
      }
      return { content: 'Usage: /resume read <session-name|all>' }
    }
    if (target === 'all') {
      if (typeof SessionStore.setReadAll !== 'function') {
        return { content: '✗ Bulk read state is unavailable in this build.' }
      }
      const count = SessionStore.setReadAll(wantRead, wantRead ? undefined : currentName)
      return {
        content: wantRead
          ? `✓ Marked ${count} session(s) as read.`
          : `✓ Marked ${count} session(s) as unread; the running session was left untouched.`,
      }
    }
    const changed = setReadSafe(target, wantRead)
    if (!changed) {
      return {
        content: `✗ Session "${target}" not found or read state could not be saved.\n\nUse /resume to list saved sessions.`,
      }
    }
    return {
      content: wantRead
        ? `✓ Marked "${target}" as read.`
        : `✓ Marked "${target}" as unread.\n\nSee unread sessions with: /resume unread`,
    }
  }

  // Archive / restore
  if (sub === 'archive' || sub === 'unarchive') {
    const target = args.slice(1).join(' ').trim()
    const archiving = sub === 'archive'
    if (!target) {
      return {
        content: `Usage: /resume ${sub} <session-name|all>`,
      }
    }
    if (target === 'all') {
      if (archiving) {
        if (typeof SessionStore.archiveAll !== 'function') {
          return { content: '✗ Archive is unavailable in this build.' }
        }
        const count = SessionStore.archiveAll(currentName)
        return {
          content: `✓ Archived ${count} session(s); the running session was left untouched.\n\nSee archived sessions with: /resume archived`,
        }
      }
      if (typeof SessionStore.unarchiveAll !== 'function') {
        return { content: '✗ Unarchive is unavailable in this build.' }
      }
      const count = SessionStore.unarchiveAll()
      return { content: `✓ Restored ${count} session(s).` }
    }
    if (target === currentName) {
      return { content: `✗ "${target}" is the running session — exit first before archiving it.` }
    }
    const changed = setArchivedSafe(target, archiving)
    if (!changed) {
      return {
        content: `✗ Session "${target}" not found or archive state could not be saved.\n\nUse /resume to list saved sessions.`,
      }
    }
    return {
      content: archiving ? `✓ Archived "${target}".` : `✓ Restored "${target}".`,
    }
  }

  if (sub === 'archived') {
    const sessions = SessionStore.list().filter((s) => s.archived === true)
    return {
      content: renderList(
        '─ Archived Sessions ─',
        sessions,
        'No archived sessions. Use /resume archive <name|all> to archive.',
      ),
    }
  }

  const targetName = args.join(' ')
  if (targetName) {
    const session = SessionStore.load(targetName)
    if (session) {
      // Viewing details counts as reading the session.
      setReadSafe(session.metadata.name, true)
      const branchLine = session.metadata.branchedFrom
        ? `\nBranch of:  ${session.metadata.branchedFrom}`
        : ''
      const unreadLine = session.metadata.read === false ? '\nState:     unread' : ''
      return {
        content: `${t('commands.resume.found_title')}\n\n${t('commands.resume.found_content', { name: session.metadata.name, messages: String(session.metadata.messageCount), provider: session.metadata.provider, model: session.metadata.model, updated: session.metadata.updatedAt, target: targetName })}${branchLine}${unreadLine}`,
      }
    }
    return {
      content: `${t('commands.resume.not_found_title')}\n\n${t('commands.resume.not_found_content', { name: targetName })}`,
    }
  }

  // The running session is on disk too (events are appended as they happen), so
  // listing every file offered the conversation the user is already in — and
  // resuming it is a no-op that looks like a broken restore (CC 2.1.73-008).
  // The live name comes from the log, which `/rename` updates.
  const allSessions = SessionStore.list()
  const sessions = allSessions.filter((s) => s.archived !== true && !isCurrent(s.name))
  const archivedCount = allSessions.filter((s) => s.archived === true).length
  const unreadCount = sessions.filter((s) => s.read === false).length

  if (sessions.length === 0) {
    const archivedHint =
      archivedCount > 0 ? `\nArchived: ${archivedCount} (see /resume archived)` : ''
    return {
      content: `${t('commands.resume.restored')}\n\n${t('commands.resume.no_sessions')}${archivedHint}\n\n${t('commands.resume.empty_footer')}`,
    }
  }

  const recent = sessions.slice(0, 10)

  const lines: string[] = [
    t('commands.resume.saved_title'),
    '',
    ...formatRows(recent),
    '',
    t('commands.resume.total_footer', { count: String(sessions.length) }),
    ...(unreadCount > 0 || archivedCount > 0
      ? [
          '',
          `Unread: ${unreadCount}  •  Archived: ${archivedCount}` +
            (archivedCount > 0 ? '  (see /resume archived)' : ''),
        ]
      : []),
    '',
    t('commands.resume.resume_hint'),
    t('commands.resume.resume_last_hint'),
    'Unread only:            /resume unread',
    'Mark read/unread:       /resume read|unread <name|all>',
    'Archive:                /resume archive <name|all>  /resume unarchive <name|all>',
    t('commands.resume.delete_hint'),
    t('commands.resume.cli_hint'),
    '',
    t('commands.resume.auto_save_hint'),
  ]

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Wiki Save
// ═══════════════════════════════════════════════════════════════

const saveCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const target = args.join(' ').trim()
  const override = target
    ? `\nUser override: "${target}". If it names a note type (synthesis/concept/source/decision/session), file under that type; otherwise treat it as the note title.`
    : ''
  return {
    content: t('commands.save.content'),
    forwardToAI: `Invoke the save-to-wiki skill (use the Skill tool) to save this conversation into the Obsidian wiki.${override}`,
  }
}

// ═══════════════════════════════════════════════════════════════
// Memory Management
// ═══════════════════════════════════════════════════════════════

const memoryCmd: CommandHandler = async (ctx, args) => {
  const t = resolveT(ctx)
  const { existsSync, readdirSync, readFileSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')

  const memoryDir = miphamHome('memory')

  // /memory gc — 记忆卫生：归档「0 召回 + 过期」的 auto-* 记忆（手写只报告）
  if (args[0]?.toLowerCase() === 'gc') {
    const mm = getMemoryManager()
    const { archived, candidates } = mm.gc()
    const lines: string[] = [t('commands.memories.gc_title'), '']
    if (archived.length === 0 && candidates.length === 0) {
      lines.push(t('commands.memories.gc_none'))
    } else {
      if (archived.length > 0) {
        lines.push(t('commands.memories.gc_archived', { count: String(archived.length) }))
        lines.push(...archived.map((n) => `  - ${n}`))
        lines.push('')
      }
      if (candidates.length > 0) {
        lines.push(t('commands.memories.gc_candidates', { count: String(candidates.length) }))
        lines.push(...candidates.map((n) => `  - ${n}`))
        lines.push('')
      }
      lines.push(t('commands.memories.gc_done'))
    }
    return { content: lines.join('\n') }
  }

  // /memory consolidate — 会话记忆合并：把 auto-* 聚簇成持久化 lesson-*
  if (args[0]?.toLowerCase() === 'consolidate') {
    const mm = getMemoryManager()
    const { merged, removed } = mm.consolidateAutoMemories()
    const lines: string[] = [t('commands.memories.consolidate_title'), '']
    if (removed === 0) {
      lines.push(t('commands.memories.consolidate_none'))
    } else {
      lines.push(
        t('commands.memories.consolidate_result', {
          removed: String(removed),
          merged: String(merged),
        }),
      )
    }
    return { content: lines.join('\n') }
  }

  // /memory dedup — 只读近重复报告：列出 TF-IDF 余弦 > 阈值的近重复对，用户决定是否合并
  if (args[0]?.toLowerCase() === 'dedup') {
    const mm = getMemoryManager()
    const pairs = mm.listNearDuplicates()
    const lines: string[] = [t('commands.memories.dedup_title'), '']
    if (pairs.length === 0) {
      lines.push(t('commands.memories.dedup_none'))
    } else {
      for (const { a, b, similarity } of pairs) {
        lines.push(`  ${a} ↔ ${b}  (${(similarity * 100).toFixed(0)}%)`)
      }
      lines.push('')
      lines.push(t('commands.memories.dedup_footer'))
    }
    return { content: lines.join('\n') }
  }

  // /memory doctor — 只读体检：找出「盘上有、系统看不见」的分歧，不动任何文件
  if (args[0]?.toLowerCase() === 'doctor') {
    const issues = auditMemoryDir(memoryDir)
    const lines: string[] = [t('commands.memories.doctor_title'), '']

    if (issues.length === 0) {
      const count = existsSync(memoryDir)
        ? readdirSync(memoryDir).filter((f) => f.endsWith('.md') && f !== 'MEMORY.md').length
        : 0
      lines.push(t('commands.memories.doctor_clean', { count: String(count) }))
      return { content: lines.join('\n') }
    }

    const order = ['invisible', 'duplicate-name', 'broken-link', 'index-drift'] as const
    const headers: Record<(typeof order)[number], string> = {
      invisible: 'commands.memories.doctor_invisible',
      'duplicate-name': 'commands.memories.doctor_duplicate',
      'broken-link': 'commands.memories.doctor_broken_link',
      'index-drift': 'commands.memories.doctor_index',
    }
    for (const kind of order) {
      const group = issues.filter((i) => i.kind === kind)
      if (group.length === 0) continue
      lines.push(t(headers[kind], { count: String(group.length) }))
      lines.push(...group.map((i) => `  • ${i.subject} — ${i.detail}`))
      lines.push('')
    }
    lines.push(t('commands.memories.doctor_footer'))
    return { content: lines.join('\n') }
  }

  if (!existsSync(memoryDir)) {
    return { content: t('commands.memories.no_memories') }
  }

  try {
    const files = readdirSync(memoryDir).filter((f) => f.endsWith('.md'))
    if (files.length === 0) {
      return { content: t('commands.memories.empty') }
    }

    const memories: Array<{ file: string; size: number; mtime: Date; title: string }> = []
    for (const f of files) {
      const p = join(memoryDir, f)
      const stat = statSync(p)
      let title = f
      try {
        const content = readFileSync(p, 'utf-8')
        const match = content.match(/^#\s+(.+)$/m)
        if (match) title = match[1]!
      } catch {
        /* use filename */
      }
      memories.push({ file: f, size: stat.size, mtime: stat.mtime, title })
    }

    memories.sort((a, b) => b.mtime.getTime() - a.mtime.getTime())

    const lines: string[] = [
      t('commands.memories.title'),
      '',
      t('commands.memories.location', { path: memoryDir }),
      t('commands.memories.total', {
        count: String(memories.length),
        plural: memories.length === 1 ? 'y' : 'ies',
      }),
      '',
      ...memories.map(
        (m, i) =>
          `  ${(i + 1).toString().padStart(2)}. ${m.file.padEnd(35)} ${(m.size / 1024).toFixed(1)}KB  ${m.mtime.toLocaleDateString()}  ${m.title}`,
      ),
      '',
      t('commands.memories.footer'),
    ]

    return { content: lines.join('\n') }
  } catch {
    return { content: t('commands.memories.error') }
  }
}

// ═══════════════════════════════════════════════════════════════
// Upgrade
// ═══════════════════════════════════════════════════════════════

/**
 * 失败后「我手里还有没有 CLI」这句话的四种说法。
 *
 * `Record<InstallState, …>` 而非内联三元：漏一个状态**编译期就红**。写成
 * `result.rolledBack ? A : B` 时漏掉的那一格会静默落进 else，而 else 说的正是**最重的
 * 那句**（「原安装未能恢复」）—— 拿「最坏情况」当兜底，就等于把每条没想清楚的路径都
 * 报成灾难。
 */
const UPGRADE_FAILURE_NOTE: Record<InstallState, string> = {
  untouched: 'commands.upgrade.install_untouched',
  restored: 'commands.upgrade.rolled_back',
  broken: 'commands.upgrade.no_rollback',
  unknown: 'commands.upgrade.install_unknown',
}

const upgradeCmd: CommandHandler = async (ctx) => {
  const t = resolveT(ctx)
  const { checkForUpdates, backupConfig, performUpdate, restoreConfig, getConfigPath } =
    await import('../shared/update')

  const update = checkForUpdates()

  // The registry was never reached. "Already up to date" would be a claim we
  // cannot support: `checkForUpdates` leaves `latest === current` on failure, so
  // the old code printed "✓ Already up to date (v0.81.8 → v0.81.8)" while
  // offline and gave no hint that a check had even been attempted.
  // (`mipham update` on the CLI path already says "Could not determine latest
  // version" — this is the TUI's equivalent.)
  if (!update.checked) {
    return { content: t('commands.upgrade.check_failed', { current: update.current }) }
  }

  if (!update.available) {
    return {
      content: t('commands.upgrade.uptodate', { current: update.current, latest: update.latest }),
    }
  }

  const backupPath = backupConfig(`upgrade-v${update.current}`)

  const lines: string[] = [
    t('commands.upgrade.title'),
    '',
    t('commands.upgrade.available', { current: update.current, latest: update.latest }),
    '',
  ]

  if (backupPath) {
    lines.push(`Config backed up to: ${backupPath}`)
  }

  const result = performUpdate(update.latest)

  if (result.ok) {
    const configPath = getConfigPath()
    const { existsSync } = await import('node:fs')
    // 只有自证通过才置「已装待重启」—— 装坏了还提示重启，是在骗用户。
    if (result.verified) ctx.setUpdateStatus({ state: 'installed', latest: update.latest })
    lines.push('')
    lines.push(t('commands.upgrade.updated', { version: update.latest }))

    if (!result.verified) {
      lines.push(t('commands.upgrade.unverified', { reason: result.reason ?? '' }))
    }

    if (existsSync(configPath)) {
      lines.push(t('commands.upgrade.config_preserved', { path: configPath }))
    } else if (backupPath) {
      if (restoreConfig(backupPath)) {
        lines.push(t('commands.upgrade.config_restored'))
      }
    }

    lines.push('')
    lines.push(t('commands.upgrade.old_version_warning'))
  } else {
    lines.push('')
    // 失败信息必须回答两件事：为什么，以及**我手里还有没有 CLI**。四态各有各的说法 ——
    // 尤其「旧树没被碰过」与「旧树没能恢复」是两件不同的事，合并成一句后者必定说谎。
    const rollbackNote = t(UPGRADE_FAILURE_NOTE[result.installState])
    lines.push(
      t('commands.upgrade.update_failed', {
        reason: result.reason ?? '',
        command: NPM_UPDATE_COMMAND,
        path: backupPath || '',
        rolledBack: rollbackNote,
      }),
    )
  }

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Language — i18n locale control
// ═══════════════════════════════════════════════════════════════

const langCmd: CommandHandler = (ctx, args) => {
  const t = resolveT(ctx)
  const requested = args[0]?.toLowerCase().replace('_', '-')
  const current = ctx.locale ?? 'en-US'

  if (!requested) {
    return { content: t('commands.lang.current', { locale: current }) }
  }

  const locale = SUPPORTED_LOCALES.find((l) => l.toLowerCase() === requested) as Locale | undefined
  if (!locale) {
    return {
      content: `${t('commands.lang.current', { locale: current })}\n\nUsage: /lang ${SUPPORTED_LOCALES.join(' | ')}`,
    }
  }

  // Persisted for the next start; this session keeps the locale it was mounted
  // with (the provider is created once, before any command runs).
  if (!saveLocalePreference(locale)) {
    return { content: `Failed to save the locale preference to ~/.mipham/settings.json.` }
  }
  return { content: t('commands.lang.set', { locale }) }
}

// ═══════════════════════════════════════════════════════════════
// No-Plan — exit plan mode
// ═══════════════════════════════════════════════════════════════

const noPlanCmd: CommandHandler = (ctx) => {
  const t = resolveT(ctx)
  const mode = liveMode(ctx)
  if (mode !== 'plan') {
    return {
      content:
        `Not in plan mode (current mode: ${mode}). Nothing changed.\n\n` +
        'Use /plan to start a plan, or Shift+Tab to cycle modes.',
    }
  }
  if (!ctx.setPermissionMode) {
    return {
      content: 'This surface cannot switch permission modes. Use Shift+Tab to leave plan mode.',
    }
  }
  ctx.setPermissionMode('default')
  const now = liveMode(ctx)
  // The org limit can clamp the request (same read-back as /approve).
  if (now === 'plan') {
    return {
      content:
        "Plan mode exit requested, but the organisation's permission limit kept the mode at plan. " +
        'Use Shift+Tab or contact your administrator.',
    }
  }
  return { content: t('commands.no_plan.confirmed') }
}

// ═══════════════════════════════════════════════════════════════
// Workflows
// ═══════════════════════════════════════════════════════════════

const workflowsCmd: CommandHandler = async () => {
  const { existsSync, readdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')

  const locations = workflowScriptDirs(process.cwd())

  const lines: string[] = ['─ Workflows ─', '']
  let found = 0

  for (const loc of locations) {
    if (!existsSync(loc)) continue
    try {
      const items = readdirSync(loc).filter((f) => f.endsWith('.js') || f.endsWith('.ts'))
      if (items.length === 0) continue

      lines.push(`📍 ${loc}`)
      for (const item of items) {
        const path = join(loc, item)
        try {
          const content = readFileSync(path, 'utf-8')
          const metaMatch = content.match(
            /export const meta\s*=\s*\{[^}]*name:\s*['"]([^'"]+)['"][^}]*description:\s*['"]([^'"]+)['"]/,
          )
          if (metaMatch) {
            lines.push(`  • ${item} — "${metaMatch[1]}" — ${metaMatch[2]}`)
          } else {
            lines.push(`  • ${item}`)
          }
        } catch {
          lines.push(`  • ${item}`)
        }
        found++
      }
    } catch {
      /* skip */
    }
  }

  if (found === 0) {
    lines.push('No workflow scripts found.')
    lines.push('')
    lines.push('Workflows are multi-agent orchestration scripts stored in:')
    lines.push('  .mipham/workflows/   (project-level — new scripts go here)')
    lines.push('  .claude/workflows/   (project-level, legacy — still read)')
    lines.push('  ~/.claude/workflows/ (user-level, legacy — still read)')
    lines.push('')
    lines.push('Create a .js file in either project location to add a workflow.')
  } else {
    lines.push('')
    lines.push(`${found} workflow(s) found.`)
    lines.push('Use /workflow run <name> to run one.')
  }

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// /workflow <task> — auto-generate + execute
// ═══════════════════════════════════════════════════════════════

const workflowSaveCmd = async (name: string): Promise<CommandResult> => {
  const { existsSync, mkdirSync, writeFileSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')

  const targetDir = workflowScriptDir(process.cwd())
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true })
  }

  // Read the last-run state persisted by the Workflow tool. Every readable
  // location is checked, not just the writable one: a run that predates the
  // move to `.mipham/` left its state in `.claude/workflows/`, so looking in
  // the new directory alone would report "no recent run" on the first save
  // after upgrading.
  const stateFile = workflowScriptDirs(process.cwd())
    .map((dir) => join(dir, '.last-run.json'))
    .find((file) => existsSync(file))
  if (!stateFile) {
    return { content: 'No recent workflow run found. Run a workflow first with /workflow <task>.' }
  }

  try {
    const state = JSON.parse(readFileSync(stateFile, 'utf-8'))
    const script = state.script as string
    if (!script) {
      return { content: 'No script found in last run state.' }
    }

    const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '-')
    const scriptPath = join(targetDir, `${safeName}.js`)
    writeFileSync(scriptPath, script, 'utf-8')

    return {
      content: `Workflow saved to ${scriptPath}\nUse /workflow run ${safeName} to run it again.`,
    }
  } catch (err) {
    return { content: `Failed to save workflow: ${String(err)}` }
  }
}

const workflowRunCmd = async (name: string): Promise<CommandResult> => {
  const { existsSync } = await import('node:fs')
  const { join } = await import('node:path')

  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '-')

  const locations = workflowScriptDirs(process.cwd())

  for (const loc of locations) {
    const scriptPath = join(loc, `${safeName}.js`)
    if (existsSync(scriptPath)) {
      return {
        content: '',
        forwardToAI:
          `Read the workflow script at ${scriptPath}, then call the Workflow tool with ` +
          `the file contents as the "script" parameter to execute it. Report the results.`,
      }
    }
  }

  return {
    content:
      `Workflow "${safeName}" not found in .mipham/workflows/, ` +
      `.claude/workflows/ or ~/.claude/workflows/`,
  }
}

const workflowTaskCmd: CommandHandler = async (_ctx, args) => {
  const task = args.join(' ').trim()

  if (!task) {
    return {
      content:
        'Usage: /workflow <task description>\n\n' +
        'Describes the task, and the AI will generate a workflow script to execute it.\n' +
        'Examples:\n' +
        '  /workflow audit all routes for missing auth\n' +
        '  /workflow research the impact of React 19 on our codebase\n' +
        '  /workflow find all hardcoded credentials in the codebase\n\n' +
        'Sub-commands:\n' +
        '  /workflow save <name>  — save last successful workflow script\n' +
        '  /workflow run <name>    — run a saved workflow by name\n' +
        '  /workflows              — list all saved workflow scripts',
    }
  }

  // Sub-commands
  const firstArg = args[0] || ''
  if (firstArg === 'save' && args[1]) {
    return workflowSaveCmd(args.slice(1).join(' '))
  }
  if (firstArg === 'run' && args[1]) {
    return workflowRunCmd(args.slice(1).join(' '))
  }

  // Default: forward to AI to generate + execute workflow
  return {
    content: '',
    forwardToAI:
      `Write and execute a workflow script for this task: ${task}\n\n` +
      `Use the Workflow tool to execute the generated script. ` +
      `After the workflow completes, summarize the results and offer to save the script ` +
      `with /workflow save <name> if it is reusable.`,
  }
}

// ═══════════════════════════════════════════════════════════════
// /deep-research <topic> — multi-agent deep research pipeline
// ═══════════════════════════════════════════════════════════════

const deepResearchCmd: CommandHandler = (_ctx, args) => {
  const topic = args.join(' ').trim()
  if (!topic) {
    return {
      content: stripIndent`
        Usage: /deep-research <topic>

        Conducts multi-agent deep research — 5-angle parallel search, adversarial verification,
        and top-tier synthesis into a well-cited report.

        Example:
          /deep-research impact of quantum computing on cryptography
          /deep-research latest advances in CRISPR gene editing
      `,
    }
  }
  return {
    content: stripIndent`
      ── Deep Research ──

      Topic: "${topic}"

      Orchestrating multi-agent research pipeline:
        1. Scope — 5 research angles
        2. Research — parallel web searches
        3. Reduce — deduplicate + merge
        4. Verify — adversarial skeptic pass
        5. Synthesize — cited report, top model

      This may take a few minutes...
    `,
    forwardToAI: stripIndent`
      Conduct deep research on: "${topic}"

      Use the Workflow tool to orchestrate a multi-agent research pipeline:

      **Phase 1 — Scope**: Define 5 research angles covering: overview, technical-details,
      competitors/alternatives, criticism/limitations, future-trends.

      **Phase 2 — Research**: Fan out parallel web searches across all 5 angles. Each agent
      searches the web and returns sources with titles, URLs, and key points. Use schema
      validation to ensure structured output.

      **Phase 3 — Reduce**: Deduplicate sources by URL. Merge overlapping findings. EDGE LOGIC
      IS FREE — use plain JavaScript, not agent calls.

      **Phase 4 — Verify**: Run adversarial verification (verify with mode: 'adversarial',
      skeptics: 2, threshold: 1) on each key claim. Discard claims that fail verification.

      **Phase 5 — Synthesize**: Use the best available model to synthesize all verified findings
      into a comprehensive, well-cited research report. Include:
      - Executive summary
      - Key findings with source citations (title, URL)
      - Competing perspectives and disagreements
      - Gaps and unknowns
      - Recommendations for further reading

      Output the final report as a structured markdown document with inline citations.
    `,
  }
}

// ═══════════════════════════════════════════════════════════════
// Permissions
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// Recommend — analyze project and recommend setup (like Claude Code
// automation recommender)
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// Setup — guided project initialization (mirrors Claude Code /setup)
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// Theme — display theme toggle
// ═══════════════════════════════════════════════════════════════

type McpConfigLike = {
  name: string
  command?: string
  args?: string[]
  url?: string
  auth?: { type?: string; clientId?: string; authorizationUrl?: string; tokenUrl?: string }
  source?: string
}

async function describeMcpOAuth(config: McpConfigLike): Promise<string> {
  if (config.auth?.type !== 'oauth') return ''
  try {
    const { TokenStore } = await import('../mcp/token-store')
    const { credentialBinding } = await import('../mcp/oauth')
    const token = new TokenStore().load(config.name)
    if (!token) return 'OAuth: not authorized'
    if (token.boundTo !== credentialBinding(config as never)) {
      return 'OAuth: credential binding mismatch — re-authenticate with /mcp connect'
    }
    const expiry = Date.parse(token.expiresAt)
    if (!Number.isFinite(expiry)) return 'OAuth: authorized (expiry unknown)'
    const refresh = token.refreshToken ? ' · refresh token available' : ''
    if (expiry <= Date.now()) {
      return `OAuth: expired ${new Date(expiry).toISOString()}${refresh}`
    }
    return `OAuth: valid until ${new Date(expiry).toISOString()}${refresh}`
  } catch (err) {
    return `OAuth: status unavailable (${sanitizeInlineField(String(err))})`
  }
}

const mcpCmd: CommandHandler = async (ctx, args) => {
  const client = McpClient.getInstance()
  const sub = args[0]?.toLowerCase()

  // /mcp probe [name] — bounded reachability check without registering tools
  if (sub === 'probe') {
    const requested = args[1]
    const mcpServers = (ctx.config.skills?.mcpServers ?? []) as McpConfigLike[]
    if (mcpServers.length === 0) return { content: '── MCP Probe ──\n\nNo MCP servers configured.' }
    const targets = requested ? mcpServers.filter((s) => s.name === requested) : mcpServers
    if (requested && targets.length === 0) {
      return {
        content: `Server "${sanitizeInlineField(requested)}" not found in config.\nConfigured: ${mcpServers.map((s) => sanitizeInlineField(s.name)).join(', ')}`,
      }
    }
    const disabled = loadDisabledMcpServers()
    const lines: string[] = ['── MCP Probe ──', '']
    for (const config of targets) {
      if (disabled.has(config.name)) {
        lines.push(`⏸ ${sanitizeInlineField(config.name)} — disabled, skipped.`)
        continue
      }
      const live = client.getConnection(config.name)
      if (live) {
        lines.push(
          `${live.status === 'connected' ? '🟢' : live.status === 'error' ? '🔴' : '🟡'} ${sanitizeInlineField(config.name)} — ${live.status}${live.tools.length > 0 ? ` (${live.tools.length} tools)` : ''}${live.error ? ` · ${sanitizeInlineField(live.error)}` : ''}`,
        )
        const oauth = await describeMcpOAuth(config)
        if (oauth) lines.push(`   ${oauth}`)
        continue
      }
      if (config.auth?.type === 'oauth') {
        const oauth = await describeMcpOAuth(config)
        lines.push(`⚪ ${sanitizeInlineField(config.name)} — not connected · ${oauth}`)
        continue
      }
      try {
        await client.connect(config as never)
        const count = client.getTools(config.name).length
        lines.push(`🟢 ${sanitizeInlineField(config.name)} — reachable (${count} tools).`)
        client.disconnect(config.name)
      } catch (err) {
        lines.push(
          `🔴 ${sanitizeInlineField(config.name)} — failed: ${sanitizeInlineField(String(err))}`,
        )
      }
    }
    return { content: lines.join('\n') }
  }

  // /mcp restart <name|all> — disconnect + reconnect selected servers
  if (sub === 'restart') {
    const mcpServers = (ctx.config.skills?.mcpServers ?? []) as McpConfigLike[]
    const target = args[1]
    if (mcpServers.length === 0) {
      return { content: '── MCP Restart ──\n\nNo MCP servers configured.' }
    }
    if (!target) return { content: 'Usage: /mcp restart <server-name|all>' }
    if (target !== 'all' && !mcpServers.some((s) => s.name === target)) {
      return {
        content: `Server "${sanitizeInlineField(target)}" not found in config.\nConfigured: ${mcpServers.map((s) => sanitizeInlineField(s.name)).join(', ')}`,
      }
    }
    const disabled = loadDisabledMcpServers()
    const targets = target === 'all' ? mcpServers : mcpServers.filter((s) => s.name === target)
    const lines: string[] = [
      `── MCP Restart: ${target === 'all' ? 'all' : sanitizeInlineField(target)} ──`,
      '',
    ]
    for (const config of targets) {
      if (disabled.has(config.name)) {
        lines.push(`⏸ ${sanitizeInlineField(config.name)} — disabled, skipped.`)
        continue
      }
      client.disconnect(config.name)
      unregisterMcpServerTools(config.name, ctx.engine.getTools())
      try {
        await client.connect(config as never)
        const registered = registerMcpServerTools(config.name, ctx.engine.getTools())
        lines.push(`🟢 ${sanitizeInlineField(config.name)} — restarted (${registered} tool(s)).`)
      } catch (err) {
        lines.push(
          `🔴 ${sanitizeInlineField(config.name)} — restart failed: ${sanitizeInlineField(String(err))}`,
        )
      }
    }
    return { content: lines.join('\n') }
  }

  // /mcp remove <name> — remove from user config, live registry, and token store
  if (sub === 'remove') {
    const name = args[1]
    if (!name) return { content: 'Usage: /mcp remove <server-name>' }
    const mcpServers = (ctx.config.skills?.mcpServers ?? []) as McpConfigLike[]
    const { removeMcpServerFromUserConfig } = await import('../config/mcp-import')
    const { miphamHome } = await import('../core/paths.ts')
    const { join } = await import('node:path')
    const targetPath = join(miphamHome(), 'mcp.json')
    const removedConfig = removeMcpServerFromUserConfig(name, targetPath)
    if (removedConfig.error) {
      return {
        content: `── MCP Remove: ${sanitizeInlineField(name)} ──\n\nFailed: ${sanitizeInlineField(removedConfig.error)}`,
      }
    }
    client.disconnect(name)
    unregisterMcpServerTools(name, ctx.engine.getTools())
    try {
      const { TokenStore } = await import('../mcp/token-store')
      new TokenStore().delete(name)
    } catch {
      /* token cleanup is best-effort */
    }
    if (ctx.config.skills?.mcpServers) {
      ctx.config.skills.mcpServers = ctx.config.skills.mcpServers.filter((s) => s.name !== name)
    }
    const existed = mcpServers.some((s) => s.name === name) || removedConfig.removed
    const lines = [
      `── MCP Remove: ${sanitizeInlineField(name)} ──`,
      '',
      removedConfig.removed
        ? `Removed from ${targetPath}.`
        : existed
          ? `Not present in ${targetPath}; removed from this session.`
          : `Not found in config or ${targetPath}.`,
    ]
    lines.push('Any project .mcp.json or config.yml declaration is separate — remove it there too.')
    return { content: lines.join('\n') }
  }

  // /mcp import <codex|cursor|claude|path> [--dry-run]
  if (sub === 'import') {
    const rest = args.slice(1)
    const dryRun = rest.includes('--dry-run')
    const source = rest.find((arg) => !arg.startsWith('--')) ?? 'codex'
    const { loadMcpServersFromSource, mergeMcpServersIntoUserConfig } =
      await import('../config/mcp-import')
    const result = loadMcpServersFromSource(source, ctx.cwd ?? process.cwd())
    const lines: string[] = [`── MCP Import: ${sanitizeInlineField(source)} ──`, '']
    if (result.files.length > 0) {
      lines.push(`Read from: ${result.files.join(', ')}`)
    } else {
      lines.push('No configuration files were found for this source.')
    }
    if (result.servers.length > 0) {
      lines.push('', `Discovered ${result.servers.length} server(s):`)
      for (const server of result.servers) {
        const transport = server.url
          ? `url=${sanitizeInlineField(server.url)}`
          : `command=${sanitizeInlineField(server.command ?? '')}`
        lines.push(`  • ${sanitizeInlineField(server.name)} (${transport})`)
      }
    }
    if (result.warnings.length > 0) {
      lines.push('', 'Warnings:')
      for (const warning of result.warnings) lines.push(`  ⚠ ${sanitizeInlineField(warning)}`)
    }
    if (result.servers.length === 0) {
      lines.push('', 'Usage: /mcp import <codex|cursor|claude|path> [--dry-run]')
      return { content: lines.join('\n') }
    }
    if (dryRun) {
      lines.push('', 'Dry run — nothing was written.')
      return { content: lines.join('\n') }
    }
    const { miphamHome } = await import('../core/paths.ts')
    const { join } = await import('node:path')
    const targetPath = join(miphamHome(), 'mcp.json')
    const written = mergeMcpServersIntoUserConfig(result.servers, targetPath)
    lines.push('', `Target: ${targetPath}`)
    if (written.added.length > 0) {
      lines.push(`✓ Added: ${written.added.map(sanitizeInlineField).join(', ')}`)
      // Make the imported servers available to this session immediately.
      const imported = written.servers
      if (ctx.config.skills) {
        ctx.config.skills.mcpServers = [...(ctx.config.skills.mcpServers ?? []), ...imported]
      } else {
        ;(ctx.config as { skills?: unknown }).skills = {
          paths: [],
          mcpServers: imported,
        }
      }
    }
    if (written.skipped.length > 0) {
      lines.push(
        `↷ Skipped (already configured or unreadable target): ${written.skipped.map(sanitizeInlineField).join(', ')}`,
      )
    }
    if (written.added.length === 0 && written.skipped.length === 0) {
      lines.push('No servers were added.')
    } else if (written.added.length > 0) {
      lines.push('', 'Connect a server with /mcp connect <name> (or /mcp reload).')
    }
    return { content: lines.join('\n') }
  }

  // /mcp connect <name>
  if (sub === 'connect') {
    const name = args[1]
    if (!name) return { content: 'Usage: /mcp connect <server-name>' }
    const mcpServers = ctx.config.skills?.mcpServers ?? []
    const config = mcpServers.find((s) => s.name === name)
    if (!config) {
      return {
        content: `Server "${sanitizeInlineField(name)}" not found in config.\n\nConfigured: ${mcpServers.map((s) => sanitizeInlineField(s.name)).join(', ') || '(none)'}`,
      }
    }
    // Disabled is a gate on starting it, so an explicit connect must not tunnel
    // through it — otherwise "off" lasts exactly until the next `/mcp connect`.
    if (loadDisabledMcpServers().has(name)) {
      return {
        content: `Server "${sanitizeInlineField(name)}" is disabled. Run \`/mcp enable ${sanitizeInlineField(name)}\` first.`,
      }
    }
    const isOAuth = config.auth?.type === 'oauth'
    const label = isOAuth ? `${name} (OAuth)` : name
    try {
      // Connect here rather than handing the AI a prompt to "call
      // McpClient.getInstance().connect(config)". No tool exposes that call, so
      // the prompt was unactionable and the command connected nothing — it just
      // printed a status line. `/mcp reconnect` already awaits in the handler;
      // this is the same shape.
      //
      // An already-connected OAuth server is the re-authenticate case: the only
      // reason to ask again is that the current token was refused.
      if (isOAuth && client.getConnection(name)?.status === 'connected') {
        await client.reauthenticate(config)
      } else {
        await client.connect(config)
      }
      const registered = registerMcpServerTools(name, ctx.engine.getTools())
      const lines = [`── MCP Connect: ${sanitizeInlineField(label)} ──`, '']
      lines.push(
        isOAuth
          ? 'Authenticated via OAuth PKCE.'
          : `Connected via ${config.url ? 'HTTP' : 'stdio'}.`,
      )
      lines.push(
        registered > 0 ? `${registered} tool(s) registered.` : 'No tools reported by the server.',
      )
      if (config.url) {
        const headerKeys = config.headers ? Object.keys(config.headers) : []
        if (headerKeys.length > 0) {
          lines.push('')
          lines.push(
            `⚠️ These headers were sent to ${sanitizeInlineField(config.url)}: ${headerKeys.join(', ')}`,
          )
        }
      }
      return { content: lines.join('\n') }
    } catch (err) {
      return {
        content: [
          `── MCP Connect: ${sanitizeInlineField(label)} ──`,
          '',
          `Failed: ${sanitizeInlineField(String(err))}`,
          '',
          `Check the server with /mcp, or retry with backoff: /mcp reconnect ${sanitizeInlineField(name)}`,
        ].join('\n'),
      }
    }
  }

  // /mcp disconnect <name>
  if (sub === 'disconnect') {
    const name = args[1]
    if (!name) return { content: 'Usage: /mcp disconnect <server-name>' }
    client.disconnect(name)
    // Dropping the connection is not dropping the tools. They live in the
    // engine's registry — the map the model actually calls — and closing the
    // transport leaves every one of them registered and selectable, failing
    // only at call time. Count what the registry actually gave up, not what the
    // connection used to hold: those are different objects and only one of them
    // is what "removed" refers to.
    const toolsMap = ctx.engine.getTools()
    const before = toolsMap.size
    unregisterMcpServerTools(name, toolsMap)
    const removed = before - toolsMap.size
    return {
      content: [
        `── MCP Disconnect: ${name} ──`,
        '',
        removed > 0
          ? `Disconnected. ${removed} tool(s) removed.`
          : 'Disconnected (no tools were registered).',
      ].join('\n'),
    }
  }

  // /mcp reconnect <name>
  if (sub === 'reconnect') {
    const name = args[1]
    if (!name) return { content: 'Usage: /mcp reconnect <server-name>' }
    try {
      await client.reconnect(name)
      const count = client.getTools(name).length
      return {
        content: `── MCP Reconnect: ${name} ──\n\nReconnected — ${count} tool(s) rediscovered.`,
      }
    } catch (err) {
      return {
        content: [
          `── MCP Reconnect: ${name} ──`,
          '',
          `Failed: ${String(err)}`,
          '',
          `The server stayed disconnected. Check that it is reachable, then retry — or use /mcp connect ${name}.`,
        ].join('\n'),
      }
    }
  }

  // /mcp reload
  if (sub === 'reload') {
    const mcpServers = ctx.config.skills?.mcpServers ?? []
    // Same defect `/mcp connect` had: the forwarded prompt told the AI to call
    // `McpClient.getInstance().closeAll()` — an internal method no tool exposes —
    // so the command disconnected and reconnected nothing, it only printed a
    // status line. Do the work in the handler, like `/mcp reconnect` already does.
    await client.closeAll()
    // `closeAll()` nulls the singleton, so the reference captured above is spent.
    const fresh = McpClient.getInstance()

    if (mcpServers.length === 0) {
      return { content: '── MCP Reload ──\n\nNo MCP servers configured.' }
    }

    const toolsMap = ctx.engine.getTools()
    const lines: string[] = ['── MCP Reload ──', '']
    const disabled = loadDisabledMcpServers()
    for (const config of mcpServers) {
      if (disabled.has(config.name)) {
        unregisterMcpServerTools(config.name, toolsMap)
        lines.push(`⏸ ${sanitizeInlineField(config.name)} — disabled, skipped.`)
        continue
      }
      // Tools live in the engine registry, not in the connection: drop them before
      // reconnecting so a server that no longer offers a tool does not leave a
      // dead entry registered.
      unregisterMcpServerTools(config.name, toolsMap)
      try {
        await fresh.connect(config)
        const registered = registerMcpServerTools(config.name, toolsMap)
        lines.push(`🟢 ${sanitizeInlineField(config.name)} — ${registered} tool(s) registered.`)
      } catch (err) {
        lines.push(
          `🔴 ${sanitizeInlineField(config.name)} — Failed: ${sanitizeInlineField(String(err))}`,
        )
      }
    }
    return { content: lines.join('\n') }
  }

  // /mcp enable|disable <name|all>
  if (sub === 'enable' || sub === 'disable') {
    const disabling = sub === 'disable'
    const heading = `MCP ${disabling ? 'Disable' : 'Enable'}`
    const mcpServers = ctx.config.skills?.mcpServers ?? []
    if (mcpServers.length === 0) {
      return { content: `── ${heading} ──\n\nNo MCP servers configured.` }
    }
    const disabled = loadDisabledMcpServers()
    const target = args[1]

    // 没有服务器名时 CC 会打开 MCP 屏幕；这里没有屏幕，就把当前状态列出来并给
    // 用法。假装打开了一个不会出现的界面，比什么都不做更坏。
    if (!target) {
      const lines = [`── ${heading} ──`, '']
      for (const s of mcpServers) {
        const state = disabled.has(s.name) ? '⏸ disabled' : '● enabled '
        lines.push(`  ${state}  ${sanitizeInlineField(s.name)}`)
      }
      lines.push('', `Usage: /mcp ${sub} <server-name>  |  /mcp ${sub} all`)
      return { content: lines.join('\n') }
    }

    if (target !== 'all' && !mcpServers.some((s) => s.name === target)) {
      return {
        content: [
          `── ${heading} ──`,
          '',
          `Server "${sanitizeInlineField(target)}" not found in config.`,
          `Configured: ${mcpServers.map((s) => sanitizeInlineField(s.name)).join(', ')}`,
        ].join('\n'),
      }
    }

    const targets = target === 'all' ? mcpServers.map((s) => s.name) : [target]
    const next = new Set(disabled)
    for (const name of targets) {
      if (disabling) next.add(name)
      else next.delete(name)
    }

    // Persist the gate **before** acting on connections: if the write fails, a
    // server that looked disabled would come straight back next session.
    let savedPath: string
    try {
      savedPath = saveDisabledMcpServers(next)
    } catch (err) {
      return {
        content: `── ${heading} ──\n\nFailed to update settings.json: ${sanitizeInlineField(String(err))}`,
      }
    }

    const lines = [
      `── ${heading}: ${target === 'all' ? 'all' : sanitizeInlineField(target)} ──`,
      '',
    ]
    for (const name of targets) {
      if (disabling) {
        client.disconnect(name)
        unregisterMcpServerTools(name, ctx.engine.getTools())
        lines.push(
          `⏸ ${sanitizeInlineField(name)} — disabled; it will not start in future sessions.`,
        )
      } else {
        const config = mcpServers.find((s) => s.name === name)!
        try {
          await client.connect(config)
          const registered = registerMcpServerTools(name, ctx.engine.getTools())
          lines.push(`🟢 ${sanitizeInlineField(name)} — enabled; ${registered} tool(s) registered.`)
        } catch (err) {
          lines.push(
            `🔴 ${sanitizeInlineField(name)} — enabled, but connecting failed: ${sanitizeInlineField(String(err))}`,
          )
        }
      }
    }
    lines.push('', `Saved to ${savedPath}.`)
    return { content: lines.join('\n') }
  }

  // /mcp (default status; `/mcp status [name]` is the explicit form)
  const statusFilter = sub === 'status' ? args[1] : undefined
  const allConfigured = ctx.config.skills?.mcpServers ?? []
  const configuredServers = statusFilter
    ? allConfigured.filter((s) => s.name === statusFilter)
    : allConfigured
  const liveConnections = client.listConnections()
  const disabledServers = loadDisabledMcpServers()

  const lines: string[] = ['── MCP Servers ──', '']

  if (statusFilter && configuredServers.length === 0) {
    return {
      content: `Server "${sanitizeInlineField(statusFilter)}" not found in config.\nConfigured: ${allConfigured.map((s) => sanitizeInlineField(s.name)).join(', ') || '(none)'}`,
    }
  }
  if (configuredServers.length > 0) {
    lines.push(`Configured servers (${configuredServers.length}):`)
    lines.push('')
    for (const s of configuredServers) {
      const live = liveConnections.find((c) => c.config.name === s.name)
      const isDisabled = disabledServers.has(s.name)
      const statusIcon = isDisabled
        ? '⏸'
        : live
          ? live.status === 'connected'
            ? '🟢'
            : live.status === 'connecting'
              ? '🟡'
              : live.status === 'error'
                ? '🔴'
                : '⚪'
          : '⚪'
      const statusLabel = isDisabled ? 'disabled' : live ? live.status : 'not started'
      const oauthTag = s.auth?.type === 'oauth' ? ' [OAuth]' : ''
      lines.push(`  ${statusIcon} ${sanitizeInlineField(s.name)}${oauthTag}  [${statusLabel}]`)
      const transportInfo = s.url
        ? `URL: ${sanitizeInlineField(s.url)}`
        : `Command: ${sanitizeInlineField(s.command ?? '')} ${(s.args ?? []).map(sanitizeInlineField).join(' ')}`
      lines.push(`     ${transportInfo}`)
      if (live?.tools && live.tools.length > 0) {
        lines.push(`     Tools: ${live.tools.length} registered`)
      }
      if (live?.error) lines.push(`     Error: ${sanitizeInlineField(live.error)}`)
      const oauth = await describeMcpOAuth(s as McpConfigLike)
      if (oauth) lines.push(`     ${oauth}`)
      lines.push('')
    }
  } else {
    lines.push('No MCP servers configured.')
  }

  lines.push('── Commands ──')
  lines.push('  /mcp connect <name>    Connect to a server (OAuth or stdio)')
  lines.push('  /mcp disconnect <name>  Disconnect from a server')
  lines.push('  /mcp reconnect <name>  Reconnect a dropped server (with backoff)')
  lines.push('  /mcp reload            Disconnect all and reconnect')
  lines.push('  /mcp status [name]     Show server status and OAuth token expiry')
  lines.push('  /mcp probe [name]      Bounded reachability check (does not register tools)')
  lines.push('  /mcp restart <name|all> Restart one server or all servers')
  lines.push('  /mcp remove <name>     Remove a server from user config, tools, and tokens')
  lines.push('  /mcp enable <name|all>  Enable a disabled server (persisted, user level)')
  lines.push('  /mcp disable <name|all> Disable a server so it stops starting')
  lines.push(
    '  /mcp import <codex|cursor|claude|path> [--dry-run]  Import MCP servers from another CLI',
  )
  lines.push('')
  lines.push('── Protocol ──')
  lines.push('MCP stdio transport (JSON-RPC 2.0) — fully implemented.')
  lines.push('Learn more: https://modelcontextprotocol.io')

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Phase 4 — Login / API Key Management
// ═══════════════════════════════════════════════════════════════

const loginCmd: CommandHandler = (ctx) => {
  const activeProviders = ctx.config.providers.filter((p) => p.status === 'active')

  // Map provider IDs to their expected env var names
  const providerEnvMap: Record<string, string> = {
    anthropic: 'ANTHROPIC_API_KEY',
    openai: 'OPENAI_API_KEY',
    deepseek: 'DEEPSEEK_API_KEY',
    google: 'GEMINI_API_KEY',
    qwen: 'QWEN_API_KEY',
    doubao: 'DOUBAO_API_KEY',
    hunyuan: 'HUNYUAN_API_KEY',
  }

  const lines: string[] = [
    '── Authentication ──',
    '',
    'Mipham Code uses API keys for authentication — no account login needed.',
    'Each provider requires its own API key, set via environment variable or config file.',
    '',
    '── Provider API Keys ──',
    '',
  ]

  for (const p of activeProviders) {
    const envVar = providerEnvMap[p.id] ?? `${p.id.toUpperCase()}_API_KEY`
    // An env var is only one of the two ways a provider gets a key: `ctx.config`
    // already carries the merged (and, for `enc:v1:`, decrypted) `apiKey` from
    // config.yml. An env-only check reports a fully configured provider as ⬜.
    // Reuse `isApiKeyMissing` — the same predicate `/switch` uses — so the two
    // readouts agree on what "has a key" means (and an empty row stays ⬜).
    const configSet = !isApiKeyMissing(p.apiKey)
    const isSet = (typeof process !== 'undefined' && !!process.env[envVar]) || configSet
    const icon = isSet ? '✅' : '⬜'
    lines.push(`  ${icon} ${p.id.padEnd(14)} $${envVar}${isSet ? ' (set)' : ''}`)
  }

  lines.push('')
  lines.push('── Setup ──')
  lines.push('')
  lines.push('  # Option 1: Environment variables (recommended)')
  lines.push('  export ANTHROPIC_API_KEY="sk-ant-..."')
  lines.push('  export OPENAI_API_KEY="sk-..."')
  lines.push('')
  lines.push('  # Option 2: Config file (~/.mipham/config.yml)')
  lines.push('  providers:')
  lines.push('    - id: anthropic')
  lines.push('      apiKey: $ANTHROPIC_API_KEY')
  lines.push('')
  lines.push('Current provider: ' + ctx.providerId + ' / ' + ctx.modelId)
  lines.push('')
  lines.push("Get API keys from each provider's developer console.")
  lines.push('Dashboard: https://mipham.ai/code/dashboard')

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Phase 4 — Logout / Clear Credentials
// ═══════════════════════════════════════════════════════════════

const logoutCmd: CommandHandler = async () => {
  const { existsSync } = await import('node:fs')

  const userConfig = miphamHome('config.yml')
  const hasUserConfig = existsSync(userConfig)

  return {
    content: `── Sign Out ──

Mipham Code uses API keys (not sessions), so there is no persistent login to "log out" of.

To clear your credentials:

1. Unset environment variables (current session only):
     unset ANTHROPIC_API_KEY
     unset OPENAI_API_KEY
     unset DEEPSEEK_API_KEY
     # ... and others

2. Remove from shell profile (permanent):
     Edit ~/.zshrc or ~/.bashrc and remove the export lines.

3. User config: ${hasUserConfig ? '⚠  ~/.mipham/config.yml exists — check for stored keys' : '✅ ~/.mipham/config.yml not found (no stored keys)'}

Note: Clearing keys will prevent Mipham Code from making API calls
until you set them again with /login or manually.

To switch providers without clearing keys, use /switch <provider> <model>.`,
  }
}

// ═══════════════════════════════════════════════════════════════
// Phase 4 — Feedback
// ═══════════════════════════════════════════════════════════════

const feedbackCmd: CommandHandler = async (ctx, args) => {
  const message = args.join(' ').trim()

  const lines: string[] = ['── Feedback ──', '']

  // If a message was provided, save it to ~/.mipham/feedback/
  if (message) {
    try {
      const { writeFileSync, mkdirSync, existsSync } = await import('node:fs')
      const { join } = await import('node:path')

      const dir = miphamHome('feedback')
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })

      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      const file = join(dir, `feedback-${ts}.md`)
      const content = [
        '---',
        `timestamp: ${new Date().toISOString()}`,
        `version: ${ctx.version}`,
        `session: ${ctx.sessionId}`,
        `provider: ${ctx.providerId}`,
        `model: ${ctx.modelId}`,
        '---',
        '',
        message,
      ].join('\n')
      writeFileSync(file, content, 'utf-8')

      lines.push('Your feedback:')
      lines.push('')
      lines.push('  """')
      for (const line of message.split('\n')) {
        lines.push('  ' + line)
      }
      lines.push('  """')
      lines.push('')
      lines.push(`✅ Saved to \`${file}\``)
      lines.push('')
    } catch (err) {
      lines.push(`⚠️ Save failed: ${String(err)}`)
      lines.push('')
    }
  }

  lines.push('── Feedback Channels ──')
  lines.push('')
  lines.push('  🐛 Bug Reports')
  lines.push('     GitHub Issues: https://github.com/One-Mipham/mipham-code/issues')
  lines.push('     Or run `/bug-report` to auto-generate a diagnostic report')
  lines.push('')
  lines.push('  💡 Feature Requests')
  lines.push('     GitHub Issues: https://github.com/One-Mipham/mipham-code/issues')
  lines.push('     Template:      Feature Request')
  lines.push('')
  lines.push('  📧 General Feedback')
  lines.push('     Email:         feedback@mipham.ai')
  lines.push('     Community:     https://github.com/One-Mipham/mipham-code/discussions')
  lines.push('')
  lines.push('── System Info (include with bug reports) ──')
  lines.push(`  Version:    v${ctx.version}`)
  lines.push(`  Provider:   ${ctx.providerId} / ${ctx.modelId}`)
  lines.push(`  Platform:   ${process.platform} ${process.arch}`)
  lines.push(
    `  Runtime:    ${typeof Bun !== 'undefined' ? 'Bun ' + Bun.version : 'Node.js ' + process.version}`,
  )
  lines.push(`  Node:       ${process.version}`)

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Phase 4 — Agent Management
// ═══════════════════════════════════════════════════════════════

const agentsCmd: CommandHandler = (ctx) => {
  const agentViewManager = ctx.engine.getAgentViewManager?.()
  if (!agentViewManager) {
    return { content: 'Agent View dashboard is initializing...' }
  }
  const counts = agentViewManager.countByStatus()
  const total = counts['needs-input'] + counts.working + counts.completed + counts.failed

  if (total === 0) {
    return {
      content: `── Agent View ──

No background agents running.

Use /bg <prompt> to spawn a background agent session.

Example:
  /bg Fix all TypeScript errors in the project
  /bg Review the auth module for security issues

Or use the Agent tool in a conversation to launch a sub-agent.`,
    }
  }

  const lines: string[] = [
    '── Agent View ──',
    '',
    `  ${total} session(s):`,
    `  🟡 Needs input: ${counts['needs-input']}`,
    `  🔵 Working:     ${counts.working}`,
    `  🟢 Completed:   ${counts.completed}`,
    `  🔴 Failed:      ${counts.failed}`,
    '',
    'Sessions:',
  ]

  const all = agentViewManager.list()
  for (const s of all.slice(0, 10)) {
    const statusIcon: Record<string, string> = {
      'needs-input': '🟡',
      working: '🔵',
      completed: '🟢',
      failed: '🔴',
    }
    const elapsed =
      s.elapsedMs < 1000
        ? '<1s'
        : s.elapsedMs < 60000
          ? `${Math.floor(s.elapsedMs / 1000)}s`
          : `${Math.floor(s.elapsedMs / 60000)}m`
    lines.push(
      `  ${statusIcon[s.status] || '⚪'} ${s.id} · ${s.provider}/${s.model} · ${elapsed} · ${s.task.slice(0, 50)}`,
    )
  }

  if (total > 10) {
    lines.push(`  ... and ${total - 10} more`)
  }

  lines.push('', 'Run `mipham agents` for the full interactive dashboard with j/k navigation.')

  return { content: lines.join('\n') }
}

const subtaskCmd: CommandHandler = (_ctx, args) => {
  const prompt = args.join(' ').trim()
  if (!prompt) {
    return {
      content:
        'Usage: /subtask <task>\n\n' +
        "Sends a fork subagent with this conversation's full context; its result returns to this chat.",
    }
  }
  return {
    content: "Dispatching a fork subagent with this conversation's context…",
    forwardToAI:
      'Use the Agent tool with subagent_type "fork", run_in_background: false, and description "subtask" ' +
      'to complete this task with the full conversation context, then report its result in this conversation:\n\n' +
      prompt,
  }
}

const bgCmd: CommandHandler = async (ctx, args) => {
  const prompt = args.join(' ')
  if (!prompt.trim()) {
    return {
      content: `Usage: /bg <prompt>

Spawn a background agent to work on a task while you continue chatting.

Examples:
  /bg Run the full test suite and report failures
  /bg Audit the src/ directory for security issues
  /bg Generate API documentation from JSDoc comments

Background agents appear in the Agent View dashboard (/agents).`,
    }
  }

  const agentViewManager = ctx.engine.getAgentViewManager?.()
  if (!agentViewManager) {
    return { content: 'Agent View manager is initializing...' }
  }

  const session = agentViewManager.create(prompt, prompt, {
    provider: ctx.providerId,
    model: ctx.modelId,
  })

  agentViewManager.addMessage(session.id, { role: 'user', content: prompt })
  agentViewManager.updateStatus(session.id, 'working')
  session.kind = 'unattended'

  // A session row is not a task. Without the spawn below this command only ever
  // wrote a dashboard entry and reported success — the prompt was never handed
  // to a model, and the row sat at `working` forever.
  const bgReg = (await import('../agent/background-registry')).getBackgroundAgentRegistry()
  // Keep the registry's id on the row: it is the only handle that can stop the
  // run. `AgentViewManager.kill()` flips a status label and nothing else, so a
  // Ctrl+X that held no task id would discard the row and leave the agent
  // running with no way to reach it again.
  session.taskId = bgReg.spawn(
    prompt,
    'general',
    async (signal) => {
      const { SubAgent } = await import('../agent/sub-agent')
      const sa = new SubAgent(
        ctx.engine.getRegistry(),
        ctx.engine.getTools(),
        ctx.engine.getPermission(),
        undefined,
        undefined,
        ctx.engine.getLlm(),
        ctx.engine.getSubAgentServices(),
      )
      try {
        // The prompt came from the user typing `/bg …`, so it stays unframed —
        // unlike a workflow script's computed prompt.
        const result = await sa.execute(prompt, 'bg: ' + prompt.slice(0, 60), {
          type: 'general',
          signal,
        })
        agentViewManager.addMessage(session.id, {
          role: 'assistant',
          content: result || '(no output)',
        })
        agentViewManager.updateStatus(session.id, 'completed')
        return result
      } catch (err) {
        // Leave the row honest on failure too — a session stuck at `working`
        // after its executor died is the same lie as never spawning at all.
        const message = err instanceof Error ? err.message : String(err)
        agentViewManager.addMessage(session.id, {
          role: 'assistant',
          content: `Background agent failed: ${message}`,
        })
        agentViewManager.updateStatus(session.id, 'failed')
        throw err
      }
    },
    'unattended',
  )

  return {
    content: `✓ Background agent spawned: ${session.id}

  Task:     ${session.task.slice(0, 80)}
  Provider: ${session.provider} / ${session.model}
  Status:   working

Use /agents to view all background sessions.
Run \`mipham agents\` for the interactive dashboard.`,
  }
}

// ═══════════════════════════════════════════════════════════════
// Artifacts
// ═══════════════════════════════════════════════════════════════

const forkCmd: CommandHandler = async (ctx, args) => {
  const prompt = args.join(' ')
  if (!prompt.trim()) {
    return {
      content: [
        'Usage: /fork <task description>',
        '',
        'Fork a task into an isolated worktree with auto commit/push.',
        '',
        'Workflow:',
        '  1. Creates a new git worktree on branch worktree/<slug>',
        '  2. Spawns a background agent to work on the task',
        '  3. Auto-commits changes with Co-Authored-By on completion',
        '  4. Auto-pushes to origin',
        '  5. Reports branch and worktree path in the result',
        '',
        'Examples:',
        '  /fork Refactor the auth module',
        '  /fork Add input validation to all API endpoints',
      ].join('\n'),
    }
  }

  const { execSync, execFileSync } = await import('node:child_process')
  const { join } = await import('node:path')

  try {
    execSync('git rev-parse --git-dir', { stdio: 'ignore' })
  } catch {
    return { content: '/fork requires a git repository.' }
  }

  const agentViewManager = ctx.engine.getAgentViewManager?.()
  if (!agentViewManager) {
    return { content: 'Agent View manager is initializing...' }
  }

  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  const name = `${slug}-${Date.now().toString(36)}`
  const branch = `worktree/${name}`
  const wtPath = join(worktreeRoot(process.cwd()), name)

  try {
    // argv array, no shell — `wtPath` is derived from the current directory and can
    // contain a space or a metacharacter, which a shell string would split or misfire on.
    // Same reason the add/remove/branch trio all go through execFileSync here.
    execFileSync('git', ['worktree', 'add', '-b', branch, wtPath, 'HEAD'], {
      stdio: 'ignore',
      timeout: 30_000,
      env: internalGitEnv(),
    })
  } catch (err) {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', wtPath], { stdio: 'ignore' })
    } catch {
      /* ok */
    }
    try {
      execFileSync('git', ['branch', '-D', branch], { stdio: 'ignore' })
    } catch {
      /* ok */
    }
    return {
      content: `Worktree creation failed: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const session = agentViewManager.create(prompt, prompt, {
    provider: ctx.providerId,
    model: ctx.modelId,
  })
  agentViewManager.addMessage(session.id, { role: 'user', content: prompt })
  agentViewManager.updateStatus(session.id, 'working')
  session.worktree = wtPath
  session.branch = branch
  session.kind = 'forked'

  const bgReg = (await import('../agent/background-registry')).getBackgroundAgentRegistry()
  session.taskId = bgReg.spawn(
    prompt,
    'general',
    async (signal) => {
      const { SubAgent } = await import('../agent/sub-agent')
      const sa = new SubAgent(
        ctx.engine.getRegistry(),
        ctx.engine.getTools(),
        ctx.engine.getPermission(),
        undefined,
        undefined,
        ctx.engine.getLlm(),
        ctx.engine.getSubAgentServices(),
      )
      const parentContext = ctx.engine.getContext()
      // The row has to come back from `working` on both outcomes: the fork
      // executor used to return its summary to the registry and never touch the
      // session, so a finished (or crashed) fork stayed `working` on the
      // dashboard for the life of the process — the same lie `/bg` already
      // closes on its own path.
      try {
        const result = await sa.execute(prompt, 'fork: ' + prompt.slice(0, 60), {
          worktreePath: wtPath,
          inheritContext: { messages: parentContext.getMessages() },
          signal,
        })
        // Same contract as the `worktree add` above: argv, no shell. This block
        // was the half that still built shell strings — and it interpolated both
        // `wtPath` (derived from the cwd) and `prompt` (the user's text), so a
        // directory or a task containing `"`, `$(…)` or `;` ran as commands.
        //
        // It also swallowed every failure (`/* best-effort */`) and still
        // reported "Fork done" with a branch name, so a commit that never
        // happened and a push that was rejected looked exactly like success.
        let publish: string
        try {
          execFileSync('git', ['add', '-A'], {
            cwd: wtPath,
            stdio: 'ignore',
            timeout: 10_000,
            env: internalGitEnv(),
          })
          const st = execFileSync('git', ['status', '--porcelain'], {
            cwd: wtPath,
            encoding: 'utf-8',
            timeout: 10_000,
            env: internalGitEnv(),
          })
          if (!st.trim()) {
            publish = 'No changes to commit.'
          } else {
            execFileSync(
              'git',
              ['commit', '-m', `feat: ${prompt.slice(0, 60)}\n\n${COAUTHOR_TRAILER}`],
              { cwd: wtPath, stdio: 'ignore', timeout: 10_000, env: internalGitEnv() },
            )
            try {
              execFileSync('git', ['push', 'origin', branch], {
                cwd: wtPath,
                stdio: 'ignore',
                timeout: 30_000,
                env: internalGitEnv(),
              })
              publish = `Committed and pushed \`${branch}\` to origin.`
            } catch (pushErr) {
              publish =
                `Committed locally, but the **push failed** (${pushErr instanceof Error ? pushErr.message : String(pushErr)}). ` +
                `The commit is on \`${branch}\` in \`${wtPath}\` — push it yourself when the remote is reachable.`
            }
          }
        } catch (err) {
          publish =
            `**Auto-commit failed** (${err instanceof Error ? err.message : String(err)}). ` +
            `Changes are uncommitted in \`${wtPath}\`.`
        }
        const summary = [
          `## Fork done: ${prompt}`,
          '',
          `Branch: \`${branch}\``,
          `Worktree: \`${wtPath}\``,
          publish,
          '',
          result || '(no output)',
        ].join('\n')
        agentViewManager.addMessage(session.id, { role: 'assistant', content: summary })
        agentViewManager.updateStatus(session.id, 'completed')
        return summary
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        agentViewManager.addMessage(session.id, {
          role: 'assistant',
          content: `Fork failed: ${message}`,
        })
        agentViewManager.updateStatus(session.id, 'failed')
        throw err
      }
    },
    'forked',
  )

  return {
    content: [
      `✓ Forked: ${session.id}`,
      `  Task: ${prompt.slice(0, 80)}`,
      `  Branch: ${branch}`,
      `  Worktree: ${wtPath}`,
      `  Status: working`,
      '',
      'Agent will auto-commit + push on completion.',
      'Use /agents to track.',
    ].join('\n'),
  }
}

async function openBrowser(url: string): Promise<void> {
  const { spawn } = await import('node:child_process')
  // Use spawn with array args — no shell, no command injection
  const [cmd, ...args] =
    process.platform === 'darwin'
      ? ['open', url]
      : process.platform === 'win32'
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url]
  spawn(cmd!, args, { detached: true, stdio: 'ignore' }).unref()
}

const artifactOpenCmd: CommandHandler = async (ctx, args) => {
  const name = args[0]
  if (!name) {
    return { content: 'Usage: /artifact open <name>\nExample: /artifact open dashboard' }
  }

  const { readManifest } = await import('../artifacts/manifest')
  const { artifactsRoot } = await import('../artifacts/paths')
  const manifest = readManifest(artifactsRoot(process.cwd()))

  // 先找本会话，再退到任意会话：文件在磁盘上跨会话留存，而 `open` 是用户手敲的。
  // 原先写死 `session-1` + 端口 9876，工具回报的却是真会话 id 和**实际**端口
  // （服务端遇到端口占用会自增），所以这条命令从构造上就打不开任何东西。
  const entry =
    manifest.artifacts.find((a) => a.name === name && a.sessionId === ctx.sessionId) ??
    manifest.artifacts.find((a) => a.name === name)

  if (!entry) {
    return { content: `✗ No artifact named "${name}". Run /artifact list to see them.` }
  }

  // 用工具落盘时记下的 URL —— 那就是它印给用户的同一个坐标，两边不该各算一次。
  const url = entry.url

  try {
    await openBrowser(url)
    return { content: `✓ Opening artifact "${name}" in browser...\n   ${url}` }
  } catch (err) {
    return { content: `✗ Failed to open browser: ${String(err)}\n   URL: ${url}` }
  }
}

const artifactListCmd: CommandHandler = async (ctx, _args) => {
  const { readManifest, getSessionArtifacts } = await import('../artifacts/manifest')
  const { artifactsRoot } = await import('../artifacts/paths')

  const dir = artifactsRoot(process.cwd())
  // 会话 id 取自真实上下文，不是写死的 'session-1' —— 工具落盘时写的是真 id，
  // 写死的那一支必然过滤出空列表。
  const entries = getSessionArtifacts(dir, ctx.sessionId)

  if (entries.length === 0) {
    return {
      content: 'No artifacts created yet. Ask the AI to generate one with the Artifact tool.',
    }
  }

  const lines = ['── Artifacts ──', '']
  for (const e of entries) {
    const ver = e.versions && e.versions.length > 1 ? ` v${e.versions.length}` : ''
    lines.push(
      `  ${e.name.padEnd(24)} ${(e.type + ver).padEnd(8)} ${(e.size / 1024).toFixed(1).padStart(8)}KB  ${e.createdAt.slice(0, 16).replace('T', ' ')}`,
    )
  }
  lines.push('', `  ${entries.length} artifact(s) — /artifact open <name> to view`)
  // 画廊端口同样不写死：用最近一次落盘记下的那个（服务端会因端口占用自增）。
  const { port } = readManifest(dir)
  if (port) lines.push(`  Gallery: http://localhost:${port}`)

  return { content: lines.join('\n') }
}

const artifactServerCmd: CommandHandler = async (_ctx, _args) => {
  // The server picks a free port and records it in the manifest; 9876 is only
  // the first candidate. Reporting the constant would name a port nothing
  // listens on whenever it was taken.
  const { readManifest } = await import('../artifacts/manifest')
  const { artifactsRoot } = await import('../artifacts/paths')
  const { port } = readManifest(artifactsRoot(process.cwd()))
  if (!port) {
    return {
      content:
        '── Artifact Server ──\n\n  Not running. The server starts when an artifact is created or opened.',
    }
  }
  return {
    content: `── Artifact Server ──\n\n  URL:  http://localhost:${port}\n  Port: ${port}\n\nArtifacts are served locally. No external network access.`,
  }
}

const artifactBaseCmd: CommandHandler = (ctx, args) => {
  const sub = args[0]
  if (sub === 'open') return artifactOpenCmd(ctx, args.slice(1))
  if (sub === 'list') return artifactListCmd(ctx, [])
  if (sub === 'server') return artifactServerCmd(ctx, [])
  return {
    content:
      'Usage: /artifact <open|list|server> [name]\n\n  /artifact open <name>  Open artifact in browser\n  /artifact list        List all artifacts\n  /artifact server      Show server status',
  }
}

// ═══════════════════════════════════════════════════════════════
// Remaining low-priority stubs (backend not yet available)
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// Commands — list all registered slash commands
// ═══════════════════════════════════════════════════════════════

const commandsListCmd: CommandHandler = () => {
  const names = getCommandNames()
  const categories: Record<string, string[]> = {
    'Session & Identity': [],
    History: [],
    'Model & Provider': [],
    'Tools & Skills': [],
    'Code Quality': [],
    Plugins: [],
    Workflow: [],
    Project: [],
    Environment: [],
    Account: [],
    Agents: [],
    Artifacts: [],
    Other: [],
  }

  const catMap: Record<string, string> = {
    '/help': 'Session & Identity',
    '/version': 'Session & Identity',
    '/clear': 'Session & Identity',
    '/exit': 'Session & Identity',
    '/quit': 'Session & Identity',
    '/compact': 'Session & Identity',
    '/context': 'Session & Identity',
    '/status': 'Session & Identity',
    '/cost': 'Session & Identity',
    '/usage': 'Session & Identity',
    '/rename': 'Session & Identity',
    '/window': 'Session & Identity',
    '/goal': 'Session & Identity',
    '/recap': 'Session & Identity',
    '/save': 'Session & Identity',
    '/export': 'Session & Identity',
    '/trajectory': 'Session & Identity',
    '/doctor': 'Session & Identity',
    '/skill-doctor': 'Session & Identity',
    '/dream': 'Session & Identity',
    '/constitution': 'Session & Identity',
    '/bug-report': 'Session & Identity',
    '/bug': 'Session & Identity',
    '/changelog': 'Session & Identity',
    '/resume': 'Session & Identity',
    '/resume last': 'Session & Identity',
    '/resume delete': 'Session & Identity',
    '/branch': 'Session & Identity',
    '/side': 'Session & Identity',
    '/session': 'Session & Identity',
    '/rewind': 'History',
    '/undo': 'History',
    '/copy': 'History',
    '/focus': 'History',
    '/ultracode': 'Workflow',
    '/pick': 'Model & Provider',
    '/model': 'Model & Provider',
    '/models': 'Model & Provider',
    '/ollama-refresh': 'Model & Provider',
    '/provider': 'Model & Provider',
    '/providers': 'Model & Provider',
    '/switch': 'Model & Provider',
    '/config': 'Model & Provider',
    '/settings': 'Model & Provider',
    '/effort': 'Model & Provider',
    '/upgrade': 'Model & Provider',
    '/tools': 'Tools & Skills',
    '/skills': 'Tools & Skills',
    '/reload-skills': 'Tools & Skills',
    '/browse-skills': 'Tools & Skills',
    '/install-skill': 'Tools & Skills',
    '/marketplace': 'Tools & Skills',
    '/browse-marketplace': 'Tools & Skills',
    '/remove-skill': 'Tools & Skills',
    '/mcp': 'Tools & Skills',
    '/plugins': 'Plugins',
    '/plugin': 'Plugins',
    '/reload-plugins': 'Plugins',
    '/browse-plugins': 'Plugins',
    '/install-plugin': 'Plugins',
    '/remove-plugin': 'Plugins',
    '/plugin-enable': 'Plugins',
    '/plugin-disable': 'Plugins',
    '/commands': 'Tools & Skills',
    '/crsi': 'Tools & Skills',
    '/crsi rules': 'Tools & Skills',
    '/crsi disable': 'Tools & Skills',
    '/crsi analyze': 'Tools & Skills',
    '/crsi restore': 'Tools & Skills',
    '/crsi stats': 'Tools & Skills',
    '/crsi health': 'Tools & Skills',
    '/crsi inventory': 'Tools & Skills',
    '/crsi modify': 'Tools & Skills',
    '/crsi propose': 'Tools & Skills',
    '/crsi prose-clear': 'Tools & Skills',
    '/crsi eval': 'Tools & Skills',
    '/crsi bench': 'Tools & Skills',
    '/crsi handoff': 'Tools & Skills',
    '/crsi prior-ablation': 'Tools & Skills',
    '/crsi retention-loo': 'Tools & Skills',
    '/crsi validity': 'Tools & Skills',
    '/crsi recovery': 'Tools & Skills',
    '/crsi dependencies': 'Tools & Skills',
    '/crsi report': 'Tools & Skills',
    '/crsi inbox': 'Tools & Skills',
    '/crsi review': 'Tools & Skills',
    '/crsi meta': 'Tools & Skills',
    '/crsi interpret': 'Tools & Skills',
    '/crsi critique': 'Tools & Skills',
    '/crsi red-team': 'Tools & Skills',
    '/sis': 'Tools & Skills',
    '/sis errors': 'Tools & Skills',
    '/sis stats': 'Tools & Skills',
    '/sis clear': 'Tools & Skills',
    '/plan': 'Workflow',
    '/no-plan': 'Workflow',
    '/tdd': 'Workflow',
    '/todos': 'Workflow',
    '/tasks': 'Workflow',
    '/review': 'Code Quality',
    '/pr-comments': 'Workflow',
    '/diff': 'Workflow',
    '/workflows': 'Workflow',
    '/workflow view': 'Workflow',
    '/workflow watch': 'Workflow',
    '/deep-research': 'Workflow',
    '/loop': 'Workflow',
    '/init': 'Project',
    '/setup': 'Project',
    '/permissions': 'Project',
    '/add-dir': 'Project',
    '/recommend': 'Project',
    '/security': 'Project',
    '/audit': 'Project',
    '/trust': 'Project',
    '/prompt-audit': 'Code Quality',
    '/ide': 'Environment',
    '/terminal-setup': 'Environment',
    '/statusline': 'Environment',
    '/memory': 'Environment',
    '/release-notes': 'Environment',
    '/login': 'Account',
    '/logout': 'Account',
    '/keys': 'Account',
    '/keys rotate': 'Account',
    '/keys audit': 'Account',
    '/keys view': 'Account',
    '/feedback': 'Account',
    '/telemetry': 'Account',
    '/agents': 'Agents',
    '/list-agents': 'Agents',
    '/subtask': 'Agents',
    '/bg': 'Agents',
    '/fork': 'Agents',
    '/artifact': 'Artifacts',
    '/schedule': 'Other',
    '/commit': 'Workflow',
    '/push': 'Workflow',
    '/pr': 'Workflow',
    '/ship': 'Workflow',
    '/issue': 'Workflow',
    '/code-review': 'Code Quality',
    '/security-review': 'Code Quality',
    '/simplify': 'Code Quality',
    '/verify': 'Code Quality',
    '/design': 'Code Quality',
    '/lint': 'Code Quality',
    '/files': 'Session & Identity',
    '/stats': 'Session & Identity',
    '/insights': 'Session & Identity',
    '/autocompact': 'Session & Identity',
    '/summary': 'Session & Identity',
    '/cd': 'Session & Identity',
    '/hooks': 'Workflow',
    '/batch': 'Workflow',
  }

  for (const name of names) {
    const cat = catMap[name] ?? 'Other'
    categories[cat]?.push(name)
  }

  const lines: string[] = [`── All Slash Commands (${names.length}) ──`, '']

  for (const [cat, cmds] of Object.entries(categories)) {
    if (cmds.length === 0) continue
    lines.push(`── ${cat} (${cmds.length}) ──`)
    for (const c of cmds) {
      lines.push(`  ${c}`)
    }
    lines.push('')
  }

  const pluginCommands = listClaudeCommands().filter((cmd) => !names.includes(`/${cmd.name}`))
  if (pluginCommands.length > 0) {
    lines.push('', `── Plugin Commands (${pluginCommands.length}) ──`)
    for (const cmd of pluginCommands) {
      lines.push(`  /${cmd.name}${cmd.description ? ` — ${cmd.description}` : ''}`)
    }
  }

  lines.push('', 'Type /help for details, or /<command> to run.')

  return { content: lines.join('\n') }
}

// ═══════════════════════════════════════════════════════════════
// Command Registry
// ═══════════════════════════════════════════════════════════════

const registry = new Map<string, CommandHandler>()

/**
 * Parents that read `args[0]` themselves instead of routing through
 * `subcommandRouter`. Their multi-word entries (`/keys rotate`, `/resume last`)
 * are aliases, so the reachability guard exempts them from the router marker.
 */
export const SELF_ROUTING_PARENTS: ReadonlySet<string> = new Set(['/keys', '/resume'])

/** Handlers built by `subcommandRouter` — the reachability guard's marker. */
const subcommandRouters = new WeakSet<CommandHandler>()

/** True when `handler` was produced by `subcommandRouter`. */
export function isSubcommandRouter(handler: CommandHandler | undefined): boolean {
  return handler !== undefined && subcommandRouters.has(handler)
}

/**
 * A handler whose job is to hand `args[0]` to the multi-word command registered
 * under `parent` (`/crsi rules`, `/sis stats`, `/hooks health`).
 *
 * `parseSlashCommand` keeps only `parts[0]`, so a multi-word key without a parent
 * is unreachable — the input renders nothing at all. When nothing resolves, the
 * router falls back to `fallback` if one is given (bare `/hooks` lists hooks,
 * bare `/workflow <task>` still forwards a task), otherwise it prints the
 * subcommand list instead of staying silent.
 */
function subcommandRouter(
  parent: string,
  fallback?: CommandHandler,
  before?: (
    ctx: CommandContext,
    args: string[],
  ) => Promise<CommandResult | null> | CommandResult | null,
): CommandHandler {
  const handler: CommandHandler = async (ctx, args) => {
    if (before) {
      const intercepted = await before(ctx, args)
      if (intercepted) return intercepted
    }
    const sub = args[0]?.toLowerCase()
    const routed = sub ? registry.get(`${parent} ${sub}`) : undefined
    if (routed) return routed(ctx, args.slice(1))
    if (fallback) return fallback(ctx, args)

    const subs = getCommandNames()
      .filter((name) => name.startsWith(`${parent} `))
      .map((name) => name.slice(parent.length + 1))
    return {
      content: [
        `Usage: ${parent} <subcommand> [...args]`,
        '',
        'Subcommands:',
        ...subs.map((name) => `  ${name}`),
      ].join('\n'),
    }
  }
  subcommandRouters.add(handler)
  return handler
}

// Session
registry.set('/help', helpCmd)
const pickCmd: CommandHandler = (ctx) => ({
  content: `── Model Picker ──

Use ↑↓ to navigate, Enter to select, Esc to close.

Current: ${ctx.providerId} / ${ctx.modelId}
Available: ${ctx.config.providers.filter((p) => p.status === 'active').length} providers, ${ctx.config.providers.flatMap((p) => p.models.filter((m) => m.status === 'active')).length} models

Tip: Press Ctrl+P or type /pick from the chat input.`,
})
registry.set('/pick', pickCmd)
registry.set('/version', versionCmd)
registry.set('/clear', clearCmd)
registry.set('/exit', exitCmd)
registry.set('/quit', exitCmd)
registry.set('/compact', compactCmd)
registry.set('/context', contextCmd)
registry.set('/status', statusCmd)
registry.set('/cost', costCmd)
registry.set('/usage', usageCmd)
registry.set('/rename', renameCmd)
registry.set('/window', windowCmd)
registry.set('/goal', goalCmd)
registry.set('/recap', recapCmd)

// History
registry.set('/rewind', rewindCmd)
registry.set('/undo', undoCmd)
registry.set('/copy', copyCmd)
registry.set('/focus', focusCmd)
registry.set('/ultracode', ultracodeCmd)

// Model & Provider
registry.set('/model', modelCmd)
registry.set('/models', modelsCmd)
registry.set('/ollama-refresh', ollamaRefreshCmd)
registry.set('/provider', providerCmd)
registry.set('/providers', providersCmd)
registry.set('/config', configCmd)
registry.set('/settings', configCmd) // CC-compatible alias
registry.set('/effort', effortCmd)
registry.set('/switch', switchCmd)

// Tools & Skills
registry.set('/tools', toolsCmd)
registry.set('/skills', skillsCmd)
registry.set('/reload-skills', reloadSkillsCmd)
registry.set('/browse-skills', browseSkillsCmd)
registry.set('/install-skill', installSkillCmd)
registry.set('/marketplace', marketplaceCmd)
registry.set('/browse-marketplace', browseMarketplaceCmd)
registry.set('/remove-skill', removeSkillCmd)
registry.set('/plugins', pluginsCmd)
registry.set('/plugin', pluginsCmd)
registry.set('/reload-plugins', reloadPluginsCmd)
registry.set('/browse-plugins', browsePluginsCmd)
registry.set('/install-plugin', installPluginCmd)
registry.set('/remove-plugin', removePluginCmd)
registry.set('/plugin-enable', pluginEnableCmd)
registry.set('/plugin-disable', pluginDisableCmd)
registry.set('/commands', commandsListCmd)
registry.set(
  '/crsi',
  subcommandRouter('/crsi', undefined, async (ctx, args) => {
    const remote = ctx.engine as unknown as {
      isRemote?: boolean
      runCrsiCommand?: (args: string[]) => Promise<{ content: string }>
    }
    if (remote.isRemote !== true) return null
    if (typeof remote.runCrsiCommand !== 'function') {
      return {
        content: attachedRefusal(
          'run /crsi',
          'CRSI commands must execute where the session state lives; upgrade the daemon to a build that forwards crsi_command.',
        ),
      }
    }
    try {
      const result = await remote.runCrsiCommand(args)
      return { content: result?.content ?? '' }
    } catch (err) {
      return {
        content: `❌ CRSI command failed on daemon: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
  }),
)
registry.set('/crsi rules', crsiRulesCmd)
registry.set('/crsi disable', crsiDisableCmd)
registry.set('/crsi analyze', crsiAnalyzeCmd)
registry.set('/crsi restore', crsiRestoreCmd)
registry.set('/crsi stats', crsiStatsCmd)
registry.set('/crsi direction', crsiDirectionCmd)
registry.set('/crsi briefing', crsiBriefingCmd)
registry.set('/crsi health', crsiHealthCmd)
registry.set('/crsi inventory', crsiInventoryCmd)
registry.set('/crsi modify', crsiModifyCmd)
registry.set('/crsi propose', crsiProposeCmd)
registry.set('/crsi prose-clear', crsiProseClearCmd)
registry.set('/crsi lessons', crsiLessonsCmd)
registry.set('/crsi review', crsiReviewCmd)
registry.set('/crsi eval', crsiEvalCmd)
registry.set('/crsi bench', crsiBenchCmd)
registry.set('/crsi handoff', crsiHandoffCmd)
registry.set('/crsi prior-ablation', crsiPriorAblationCmd)
registry.set('/crsi retention-loo', crsiRetentionLooCmd)
registry.set('/crsi validity', crsiValidityCmd)
registry.set('/crsi recovery', crsiRecoveryCmd)
registry.set('/crsi rollback', crsiRollbackCmd)
registry.set('/crsi cycle', crsiCycleCmd)
registry.set('/crsi dependencies', crsiDependenciesCmd)
registry.set('/crsi report', crsiReportCmd)
registry.set('/crsi inbox', crsiInboxCmd)
registry.set('/crsi meta', crsiMetaCmd)
registry.set('/crsi retire', crsiRetireCmd)
registry.set('/crsi interpret', crsiInterpretCmd)
registry.set('/crsi critique', crsiCritiqueCmd)
registry.set('/crsi red-team', crsiRedTeamCmd)
registry.set('/sis', subcommandRouter('/sis'))
registry.set('/sis errors', sisErrorsCmd)
registry.set('/sis stats', sisStatsCmd)
registry.set('/sis clear', sisClearCmd)
registry.set('/sis cleanup', sisCleanupCmd)
registry.set('/dream', dreamCmd)
registry.set('/constitution', constitutionCmd)
registry.set('/bug-report', bugReportCmd)
registry.set('/bug', bugReportCmd)
registry.set('/changelog', changelogCmd)

// Workflow
registry.set('/plan', planCmd)
registry.set('/tdd', tddCmd)
registry.set('/todos', todosCmd)
registry.set('/tasks', tasksCmd)
registry.set('/diff', diffCmd)
registry.set('/loop', loopCmd)
registry.set('/no-plan', noPlanCmd)
registry.set('/workflow', subcommandRouter('/workflow', workflowTaskCmd))
registry.set('/workflows', workflowsCmd)
registry.set('/workflow view', workflowViewCmd)
registry.set('/workflow watch', workflowWatchCmd)
registry.set('/deep-research', deepResearchCmd)
registry.set('/review', reviewCmd)
registry.set('/pr-comments', prCommentsCmd)

// Session Management
registry.set('/doctor', doctorCmd)
registry.set('/skill-doctor', skillDoctorCmd)
registry.set('/fix', fixCmd)
registry.set('/export', exportCmd)
registry.set('/trajectory', trajectoryCmd)
registry.set('/resume', resumeCmd)
registry.set('/resume last', resumeLastCmd)
registry.set('/resume delete', resumeDeleteCmd)
registry.set('/memory', memoryCmd)
registry.set('/save', saveCmd)
registry.set('/upgrade', upgradeCmd)

// Project
registry.set('/init', initCmd)
registry.set('/setup', setupCmd)
registry.set('/recommend', recommendCmd)
registry.set('/permissions', permissionsCmd)
registry.set('/approve', approveCmd)
registry.set('/add-dir', addDirCmd)
registry.set('/security', securityCmd)
registry.set('/audit', securityCmd)
registry.set('/trust', trustCmd)
registry.set('/prompt-audit', promptAuditCmd)

// Environment
registry.set('/lang', langCmd)
registry.set('/ide', ideCmd)
registry.set('/terminal-setup', terminalSetupCmd)
registry.set('/release-notes', releaseNotesCmd)

// Phase 4 — MCP, Auth, Feedback, Agents
registry.set('/mcp', mcpCmd)
registry.set('/login', loginCmd)
registry.set('/logout', logoutCmd)
registry.set('/keys', keysCmd)
registry.set('/keys rotate', keysCmd)
registry.set('/keys audit', keysCmd)
registry.set('/keys view', keysCmd)
registry.set('/feedback', feedbackCmd)
registry.set('/agents', agentsCmd)
registry.set('/list-agents', agentsCmd)
registry.set('/bg', bgCmd)
registry.set('/fork', forkCmd)
registry.set('/subtask', subtaskCmd)

// Artifacts
registry.set('/artifact', artifactBaseCmd)

// Lower-priority semi-stubs (WIP, backend pending)
registry.set('/branch', branchCmd)
registry.set('/side', sideCmd)
registry.set('/session', sessionCmd)
registry.set('/schedule', scheduleCmd)

// GitHub & Git Workflow (Claude Code parity)
registry.set('/commit', commitCmd)
registry.set('/push', pushCmd)
registry.set('/pr', prCmd)
registry.set('/ship', shipCmd)
registry.set('/issue', issueCmd)

// Code Quality (Claude Code parity)
registry.set('/code-review', codeReviewCmd)
registry.set('/security-review', securityReviewCmd)
registry.set('/simplify', simplifyCmd)
registry.set('/verify', verifyCmd)
registry.set('/design', designCmd)
registry.set('/lint', lintCmd)

// Session Enhancement (Claude Code parity)
registry.set('/files', filesCmd)
registry.set('/insights', insightsCmd)
registry.set('/autocompact', autocompactCmd)
registry.set('/statusline', statuslineCmd)
registry.set('/stats', statsCmd)
registry.set('/summary', summaryCmd)
registry.set('/cd', cdCmd)
registry.set('/hooks', subcommandRouter('/hooks', hooksListCmd))
registry.set('/hooks health', hooksHealthCmd)
registry.set('/hooks enable', hooksEnableCmd)
registry.set('/telemetry', telemetryCmd)
registry.set('/batch', batchCmd)

// Plugin commands must not shadow the built-ins above.
setReservedCommandNames(registry.keys())

// ═══════════════════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════════════════

export function getCommand(name: string): CommandHandler | undefined {
  const builtin = registry.get(name)
  if (builtin) return builtin
  const pluginCommand = getClaudeCommand(name)
  if (!pluginCommand) return undefined
  return (_ctx, args) => ({
    content: '',
    forwardToAI: expandClaudeCommand(pluginCommand, args),
  })
}

/**
 * What the UI shows when dispatch resolves nothing. Before this, an unknown
 * slash command rendered **nothing** — the input was cleared and no message was
 * pushed, which is indistinguishable from the CLI being broken.
 */
export function unknownCommandMessage(command: string): string {
  return `Unknown command: ${command}\n\nType /help to see available commands, or /commands for the full list.`
}

export function getCommandNames(): string[] {
  return Array.from(registry.keys()).sort()
}

/**
 * The commands `app.tsx` intercepts **before** the registry lookup.
 *
 * They return early and never reach `getCommand`, so the registry is not
 * authoritative for them. `/model-picker` is the one that is not a registry key
 * at all — the other five are, so listing them here is belt-and-braces rather
 * than a claim that they are missing.
 */
// `/focus` is NOT here: it lives in the registry and toggles through
// `getFocusMode` — the app-side duplicate was removed so there is one handler.
const PRE_REGISTRY_COMMANDS = ['/switch', '/pick', '/model-picker', '/exit', '/quit']

/**
 * The bucket an unrecognised command name is recorded under.
 *
 * **Why this exists.** `parseSlashCommand` returns `parts[0]` — whatever the user
 * typed. Without a convergence point, `/foobar` mints a `command_calls./foobar`
 * series on the spot, and nothing bounds the number of series:
 * `MAX_LABEL_LENGTH` in `payload.ts` truncates the **value**, not the key count.
 * `tool_name` really is closed by construction (the registry declares the tool
 * set); `command_name` is not.
 */
export const UNKNOWN_COMMAND = '/unknown'

/** The label a command name is recorded under: itself if we ship it, else the bucket. */
export function commandLabelFor(command: string): string {
  if (registry.has(command) || PRE_REGISTRY_COMMANDS.includes(command)) return command
  return UNKNOWN_COMMAND
}

/**
 * Every label `command_calls` can carry — the source the collector's allowlist is
 * generated from.
 *
 * Two more than `getCommandNames()`: `/model-picker` (user-typable, not a registry
 * key) and `UNKNOWN_COMMAND`. Miss either and the allowlist does not contain it,
 * so the collector folds those events into `__other__` — and `__other__` is
 * exactly what T4 must not be reading when it votes.
 */
export function getCommandLabelNames(): string[] {
  return Array.from(new Set([...registry.keys(), ...PRE_REGISTRY_COMMANDS, UNKNOWN_COMMAND])).sort()
}

export interface CommandEntry {
  name: string
  description: string
}

const COMMAND_DESCRIPTIONS: Record<string, string> = {
  '/help': 'Show help',
  '/commands': 'List all slash commands',
  '/version': 'Show version info',
  '/clear': 'Clear conversation',
  '/exit': 'Exit Mipham Code',
  '/quit': 'Exit Mipham Code',
  '/compact': 'Compact context window',
  '/context': 'Show context stats',
  '/status': 'Session and system status',
  '/cost': 'Token usage estimate',
  '/usage': 'Detailed usage dashboard',
  '/rename': 'Rename current session',
  '/window': 'Open a new OS terminal window (terminal window +)',
  '/goal': 'Set session goal',
  '/recap': 'Summarize session so far',
  '/save': 'Save conversation to Obsidian wiki (skill: save-to-wiki)',
  '/export':
    'Export conversation to file (--full for complete session log history; --reveal to include masked secrets)',
  '/trajectory': 'Show reproducible trajectory snapshots (--json for machine-readable output)',
  '/doctor': 'System diagnostics',
  '/skill-doctor':
    'Show unused skills and their context cost; --check-upstream compares installs with GitHub; --quarantine/--unquarantine <name> holds a skill out of the catalog',
  '/fix': 'Deterministic self-repair: doctor/config/cache',
  '/dream': 'Background memory consolidation',
  '/constitution': 'View or reload constitutional principles',
  '/bug-report': 'Generate diagnostic report for GitHub Issues',
  '/bug': 'Report a bug (alias of /bug-report)',
  '/changelog': 'Recent version history',
  '/resume': 'List saved sessions',
  '/resume last': 'Restore the most recent saved session',
  '/resume delete': 'Delete a saved session',
  '/branch': 'Fork conversation',
  '/side': 'Branch this conversation into a side session',
  '/session': 'Import session history from Claude Code, Codex, DSH, or a file',
  '/rewind': 'Undo last AI turn (messages + Write/Edit files; Bash writes excluded)',
  '/undo': 'Same as /rewind',
  '/copy': 'Copy last response to clipboard',
  '/focus': 'Toggle focus view',
  '/ultracode': 'Toggle multi-agent workflow orchestration mode',
  '/pick': 'Open model picker',
  '/model': 'Show current model',
  '/models': 'List all available models',
  '/provider': 'Show current provider',
  '/providers': 'List configured providers',
  '/switch': 'Switch provider and model',
  '/config': 'View configuration',
  '/settings': 'View configuration (alias of /config)',
  '/effort': 'Set the stream stall budget (does not change reasoning depth)',
  '/lang': 'Set display language (en-US, zh-CN)',
  '/tools': 'List available tools',
  '/skills': 'List loaded skills',
  '/reload-skills': 'Reload all skills',
  '/browse-skills': 'Browse community skill marketplace',
  '/install-skill': 'Install a skill by name or URL',
  '/marketplace': 'Manage marketplace sources (add/list/remove)',
  '/browse-marketplace': 'Browse skills across all marketplace sources',
  '/remove-skill': 'Remove an installed skill',
  '/mcp': 'MCP server status; enable/disable servers',
  '/plugins': 'List installed plugins',
  '/plugin':
    'List plugins (alias of /plugins; use /install-plugin, /remove-plugin, /plugin-enable, /plugin-disable to manage)',
  '/reload-plugins': 'Reload enabled plugins in this session',
  '/browse-plugins': 'Browse community plugin marketplace',
  '/install-plugin': 'Install a plugin from npm or local path',
  '/remove-plugin': 'Remove an installed plugin',
  '/plugin-enable': 'Enable a disabled plugin',
  '/plugin-disable': 'Disable an enabled plugin',
  '/crsi': 'CRSI subcommands — run /crsi for the list',
  '/crsi rules': 'List all active CRSI rules with their status',
  '/crsi disable': 'Disable a CRSI rule by ID',
  '/crsi analyze': 'Manually trigger CRSI pattern analysis across all agents',
  '/crsi restore': 'Restore a disabled or degraded CRSI rule',
  '/crsi stats': 'Show CRSI overall effectiveness statistics',
  '/crsi direction': 'List / end CRSI direction ledger entries (EvalOpt direction continuation)',
  '/crsi briefing':
    'Deterministic <=1200-char read-only experiment state briefing (latest measurements, conditioned negative results, open directions, pending measurement)',
  '/crsi health': 'CRSI + SIS unified health dashboard with scoring',
  '/crsi inventory': 'Live capability self-report — CRSI/SIS/constitution state',
  '/crsi modify':
    'Run a code self-modification through the sandbox (worktree → tests → approve); --from <decisionId|commit> 从归档版本分支',
  '/crsi propose':
    '固化 CRSI 失败信号（默认教训 / --pending 收件箱自动产出的教训 [--include-single 含单次观测] / --rule 受管理规则 / --prose 改 skill 散文 / --structural 改非保护域 workflow/tool 结构层 / --crossover 合并重叠教训 / --explore 停滞时改走第一个可行的未试机制族，instruction-only 时优先结构层 / --session-failures [--class <类别>] [--tool <工具>] [--list] 显式使用真实会话失败信号（默认跳过策略/预期类，--list 仅列候选；可与 --prose 等模式组合）），沙箱 + 人批准门控',
  '/crsi prose-clear': '清空散文提议去重 ledger（~/.mipham/crsi/prose-proposals.jsonl）',
  '/crsi eval':
    'Run the ground-truth CRSI eval harness and record the score (--freeze-prose-samples 冻结历史 prose 提示词样本)',
  '/crsi bench':
    'Run the LLM task-performance benchmark（--capture 出捕获率，--sealed 出留出集旁证，--ood 出跨任务族探针，均需 --skill；--engine 走 QueryEngine + 工具的真实编码循环）',
  '/crsi review':
    '教训 30 天复核：列出到期未复核的常驻教训；--confirm <序号|all> 只重置计时；--advisory <targetId> <note...> 记录建议性评审轮次（advisory、非闸门）',
  '/crsi handoff':
    'Weco L2 点火量具：比较合并前后两版常驻教训块作为改进器的产出（只记台账，不拦合并）',
  '/crsi prior-ablation':
    'proposer 注入先验 A/B 消融：同一信号/模型下比较先验块 on/off 两臂产出的任务表现差（只记台账，不拦合并）',
  '/crsi retention-loo':
    '整库 leave-one-out 保留检验：受管理规则（确定性）与常驻教训（需 --skill）逐项移除后与全量比较（只读诊断，不删除、不进任何闸门）',
  '/crsi validity':
    'retained 实体时效元数据（validFrom/validTo/supersededBy/lastValidatedAt，作废而非删除）：报告 / --sync / --validate / --invalidate / --supersede',
  '/crsi recovery':
    '回滚 / 恢复事件记账：列出 regressed 建议与实际事件，--record 登记动作，--sync 只读扫 git revert 提交（不进任何闸门）',
  '/crsi dependencies':
    '依赖图上的协同更新提醒：rubric / rule 依赖的 skill 版本或条款变化后标「依赖已变待复验」；--sync 建基线，--rebaseline 复验后重建（只读诊断，不进闸门）',
  '/crsi report':
    '导出可复现报告包（--repro [path]）：模型/组件/任务、经验来源、每轮编辑、候选选择、成本、变化度、失败与回滚方法（只读，0600 JSON）',
  '/crsi inbox':
    '列出 CRSI 信号收件箱；--ignore 持久忽略 / --clear 物理清理（支持序号、below、all）',
  '/crsi meta': 'RSI Level 3 meta-rule analysis — rules that improve the rules',
  '/crsi interpret': 'Tool-call behavior dashboard — error patterns, usage, health',
  '/crsi critique': 'Enable/disable RLAIF self-critique on tool calls',
  '/crsi red-team': 'Run adversarial self-test — verify SIS blocks known attacks',
  '/sis': 'SIS subcommands — run /sis for the list',
  '/sis errors': 'List all active SIS immune memory signatures',
  '/sis stats': 'Show SIS self-immune system aggregate statistics',
  '/sis clear': 'Retire an immune memory signature by ID',
  '/sis cleanup': 'Run immune memory garbage collection (dedup + cleanup)',
  '/plan': 'Enter plan mode',
  '/no-plan': 'Exit plan mode',
  '/tdd': 'Test-Driven Development workflow (RED → GREEN → REFACTOR)',
  '/todos': 'Task management (list/create tasks)',
  '/tasks': 'Background tasks',
  '/review': 'Review code for bugs, security, performance (alias for /code-review)',
  '/pr-comments': 'PR comments via gh + local branch summary',
  '/diff': 'Show git diff',
  '/workflows': 'List workflow scripts',
  '/workflow view': 'View workflow run details or list runs',
  '/workflow watch': 'Monitor active workflow execution',
  '/deep-research':
    'Deep research with multi-agent parallel search, verification, and cited synthesis',
  '/loop': 'Run prompt on interval',
  '/init': 'Initialize .mipham config',
  '/setup': 'Guided project setup wizard',
  '/permissions': 'Show or persist permission rules',
  '/add-dir': 'Add workspace directory',
  '/recommend': 'Analyze project + recommend skills & setup',
  '/security': 'Security review checklist',
  '/audit': 'Security checklist; `/audit export [path]` writes a session audit JSON',
  '/trust': 'Show and manage trusted workspaces',
  '/prompt-audit': 'Audit prompts for modern model optimization',
  '/ide': 'IDE integration guide',
  '/terminal-setup': 'Shell & terminal config',
  '/memory': 'Manage AI memories',
  '/release-notes': 'View version changelog',
  '/upgrade': 'Show upgrade instructions',
  '/login': 'Show API key status',
  '/logout': 'Clear credentials guide',
  '/keys': 'List API key rotation status',
  '/keys rotate': 'Rotate an API key',
  '/keys audit': 'Check for expired keys',
  '/keys view': 'View a provider plaintext API key',
  '/feedback': 'Send feedback',
  '/agents': 'Agent view dashboard',
  '/list-agents': 'List background agent sessions (alias of /agents)',
  '/subtask': 'Send a fork subagent with full context; its result returns here',
  '/bg': 'Run a background agent task',
  '/fork': 'Fork task into isolated worktree',
  '/artifact': 'Manage artifacts',
  '/schedule': 'View scheduled tasks and cron jobs',
  '/commit': 'Draft a commit message from staged changes',
  '/push': 'Show push status and the command to run',
  '/pr': 'Draft a pull request title and body',
  '/ship': 'Commit, push, open a PR, review and fix it — never merges',
  '/issue': 'Draft a GitHub issue from your description',
  '/code-review': 'Review code for bugs, security, performance (7 dimensions)',
  '/security-review': 'Review pending changes for security issues (security-review skill)',
  '/simplify': 'Cleanup-only review: reuse, simplification, efficiency, abstraction',
  '/verify': 'Runtime verification — observe actual execution, not tests',
  '/design': 'Start architectural design session — explore approaches and trade-offs',
  '/lint': 'Run linting on the project',
  '/files': 'List files in current working directory',
  '/insights': 'Analyze local session history (counts only, no message text)',
  '/autocompact': 'Show or set the hard context-compaction threshold',
  '/statusline': 'Configure the footer status line (full|compact|off)',
  '/stats': 'Show session usage statistics',
  '/summary': 'Generate session summary',
  '/cd': 'Change session working directory',
  '/hooks': 'List configured hooks from settings.json',
  '/hooks health': 'Check hook health — see failures, disabled hooks, recovery status',
  '/hooks enable': 'Manually re-enable a hook that was auto-disabled after repeated failures',
  '/batch': 'Apply changes across multiple files',
  '/telemetry': 'Show or change anonymous usage-reporting settings',
}

export function getCommandList(): CommandEntry[] {
  const entries = getCommandNames().map((name) => ({
    name,
    description: COMMAND_DESCRIPTIONS[name] ?? '',
  }))
  const builtinNames = new Set(entries.map((entry) => entry.name))
  for (const cmd of listClaudeCommands()) {
    const name = `/${cmd.name}`
    if (builtinNames.has(name)) continue
    entries.push({
      name,
      description: cmd.description || cmd.argumentHint || `Plugin command (${cmd.plugin})`,
    })
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Match and **rank** slash commands for a query.
 *
 * Both slash surfaces used to filter with `includes()` and take the first
 * entry of an alphabetically sorted list, so a description match could outrank
 * the command the user was typing: `/memory` (description match on `/dream`'s
 * "Background memory consolidation") selected `/dream`, and Enter ran it.
 *
 * Order: exact name > name prefix > name substring > description-only. Within
 * a rank the alphabetical order is kept, so the result stays predictable.
 * Description matches are still included (a user looking for "fork" should see
 * a command *described* as forking); they simply no longer outrank names.
 */
function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++
  }
  return i === needle.length
}

export function rankCommandMatches<T extends CommandEntry>(commands: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return commands
  const scored: Array<{ cmd: T; rank: number }> = []
  for (const cmd of commands) {
    const name = cmd.name.toLowerCase()
    const bare = name.startsWith('/') ? name.slice(1) : name
    let rank: number
    if (bare === q) rank = 0
    else if (bare.startsWith(q)) rank = 1
    else if (bare.includes(q)) rank = 2
    else if (cmd.description.toLowerCase().includes(q)) rank = 3
    // Fuzzy subsequence fallback (e.g. "mdlp" → /model-picker) ranks below all
    // exact/prefix/substring/description hits so it never outranks a direct hit.
    else if (q.length >= 2 && isSubsequence(q, bare)) rank = 4
    else continue
    scored.push({ cmd, rank })
  }
  scored.sort((a, b) => a.rank - b.rank || a.cmd.name.localeCompare(b.cmd.name))
  return scored.map((s) => s.cmd)
}

export function looksLikeSlashCommand(input: string): boolean {
  return input.trim().startsWith('/')
}

/**
 * Split a slash-command line into argv-style tokens.
 *
 * Whitespace-separated, but a token that *starts* with `"` or `'` is taken
 * whole, so a path pasted or dragged in from the OS (`/cd "/Users/me/My
 * Project"`) survives the space instead of being torn at it (CC 2.1.339-028).
 *
 * Two boundaries are deliberate:
 *  - a quote in the *middle* of a token is literal, so `what's` / `it's` stay
 *    words rather than opening an unterminated quote that swallows the rest;
 *  - backslashes are left untouched, so a Windows path (`C:\Users\me`) is not
 *    read as an escape sequence.
 *
 * An unterminated quote runs to the end of the line rather than throwing.
 */
function splitCommandArgs(input: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false // a token is in progress (distinguishes `""` from no token)
  let quote: '"' | "'" | null = null
  for (const ch of input) {
    if (quote !== null) {
      if (ch === quote) quote = null
      else cur += ch
      continue
    }
    if ((ch === '"' || ch === "'") && !has) {
      quote = ch
      has = true
      continue
    }
    if (/\s/.test(ch)) {
      if (has) {
        out.push(cur)
        cur = ''
        has = false
      }
      continue
    }
    cur += ch
    has = true
  }
  if (has) out.push(cur)
  return out
}

export function parseSlashCommand(input: string): { command: string; args: string[] } {
  const parts = splitCommandArgs(input)
  const command = parts[0]?.toLowerCase() || ''
  const args = parts.slice(1)
  return { command, args }
}

export { stripIndent } from './strip-indent.js'

export { switchCmd as handleSwitch }
