/**
 * The interactive approval prompt — the other half of Claude Code parity.
 *
 * Mipham's `default` mode has always behaved like CC's `dontAsk`: there is no
 * prompt behind the gate, so an `ask` is a flat refusal and the user has to
 * either switch modes (Shift+Tab) or pre-approve the tool with
 * `/permissions allow`. CC's `default` instead *asks*. This module is the seam
 * that lets the CLI do the same, and it is deliberately only a seam: the
 * engine, the Ink UI and the tests each own one side of it.
 *
 * ## What may be prompted
 *
 * Only an ordinary `ask` in a prompting mode. A decision a human already wrote
 * down (`deny-rule`) is never negotiable, the structural gates
 * (`dangerous-rm`, `dangerous-find`, `world-writable-chmod`) refuse an *outcome* no allow rule can
 * bound, and `plan` / `auto` / `bypassPermissions` keep their existing meaning.
 * The allowlist lives here so the engine and any future caller cannot drift.
 *
 * ## What "always allow" writes
 *
 * The narrowest rule that still covers the call. For Bash that means an
 * **exact command** — and only for a simple command: `Bash(cat:*)` does not
 * cover `cat x | jq .` (an allow rule must match every segment), and a
 * full-line pattern matches no segment at all. When no honest rule exists we
 * offer no standing option rather than persist one that can never fire.
 */

import type { PermissionDenialReason } from './permission'
import type { PermissionMode, ToolDefinition } from '../shared/index.ts'
import { validateRulePattern } from './permission-rules'

export type ApprovalChoice = 'allow-once' | 'allow-always' | 'deny'

export interface ApprovalRequest {
  tool: string
  input: Record<string, unknown>
  mode: PermissionMode
  reason: PermissionDenialReason
  /** The exact user-level rule "always allow" would persist, when one can be derived. */
  rule?: string
  /** Directory the command runs in — shown for cwd-relative destructive commands. */
  cwd?: string
}

/**
 * A plain recursive `rm` whose targets are all relative paths, e.g. `rm -rf build`.
 *
 * The command text alone does not say what `build` refers to; the prompt shows
 * the directory it will run in so the user can judge the deletion. Anything
 * compound, substituted, variable-led, absolute or home-anchored already names
 * (or hides) its own target and is left to the existing structural guards.
 */
export function isRelativeRecursiveRm(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed) return false
  if (/[;&|<>`\n\r$()]/.test(trimmed)) return false
  const tokens = trimmed.split(/\s+/)
  if (tokens[0] !== 'rm') return false
  let recursive = false
  let endOfOpts = false
  const targets: string[] = []
  for (const token of tokens.slice(1)) {
    if (!endOfOpts && token === '--') {
      endOfOpts = true
      continue
    }
    if (!endOfOpts && token.startsWith('-') && token.length > 1) {
      if (token === '--recursive' || /^-[A-Za-z]*[rR]/.test(token)) recursive = true
      continue
    }
    targets.push(token)
  }
  if (!recursive || targets.length === 0) return false
  return targets.every((target) => {
    const unquoted = target.replace(/^['"]|['"]$/g, '')
    return (
      unquoted.length > 0 &&
      !unquoted.startsWith('/') &&
      !unquoted.startsWith('~') &&
      !unquoted.startsWith('$')
    )
  })
}

export type ApprovalPrompter = (request: ApprovalRequest) => Promise<ApprovalChoice>

/**
 * Reasons that are a *refusal*, not an approval request.
 *
 * `deny-rule` — a human wrote it; overriding it from a prompt would make the
 * one rule that outranks every mode negotiable.
 * `dangerous-rm` / `dangerous-find` / `world-writable-chmod` — the call does not name what it will
 * affect, so no allow rule can bound the outcome.
 * `classifier-deny` — `auto` mode's ruling; `auto` never prompts.
 */
const NON_PROMPTABLE: ReadonlySet<PermissionDenialReason> = new Set<PermissionDenialReason>([
  'deny-rule',
  'dangerous-rm',
  'dangerous-find',
  'world-writable-chmod',
  'classifier-deny',
])

/** Modes in which a human is present to answer. */
const PROMPTING_MODES: ReadonlySet<PermissionMode> = new Set<PermissionMode>([
  'default',
  'acceptEdits',
])

export function isPromptable(
  mode: PermissionMode,
  reason: PermissionDenialReason | undefined,
): boolean {
  if (!reason) return false
  return PROMPTING_MODES.has(mode) && !NON_PROMPTABLE.has(reason)
}

/**
 * Constructs that make a shell line more than one command. An exact-command
 * allow rule cannot cover them (see the module header), so no standing rule is
 * offered. Conservative on purpose: a false positive costs one extra prompt,
 * a false negative writes a rule that never fires.
 */
const SHELL_COMPOUND = /[;&|<>`\n\r]|\$\(|\(|\)/

function valid(rule: string, knownTools: ReadonlySet<string> | undefined): boolean {
  return validateRulePattern(rule, knownTools) === null
}

/**
 * The rule "always allow" should persist, or `undefined` when no honest one
 * exists.
 *
 * `knownTools` is passed through to the validator so a rule naming a tool the
 * permission system does not know is rejected here rather than persisted as a
 * silent no-op.
 */
export function deriveAllowRule(
  tool: Pick<ToolDefinition, 'name'>,
  input: Record<string, unknown>,
  knownTools?: ReadonlySet<string>,
): string | undefined {
  if (tool.name === 'Bash') {
    if (typeof input.command !== 'string') return undefined
    const command = input.command
    if (!command.trim()) return undefined
    // A simple command only: a compound line's allow rule must match every
    // segment, and a full-line pattern matches none of them.
    if (SHELL_COMPOUND.test(command)) return undefined
    const rule = `Bash(${command})`
    return valid(rule, knownTools) ? rule : undefined
  }

  if (tool.name === 'Edit' || tool.name === 'Write') {
    const filePath = input.file_path
    if (typeof filePath === 'string' && filePath.trim()) {
      const scoped = `${tool.name}(${filePath})`
      if (valid(scoped, knownTools)) return scoped
    }
    return valid(tool.name, knownTools) ? tool.name : undefined
  }

  // MCP tools are advertised by exact name; a server-wide grant
  // (`mcp__server__*`) is deliberately not derived from one call.
  return valid(tool.name, knownTools) ? tool.name : undefined
}
