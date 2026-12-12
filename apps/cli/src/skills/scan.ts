/**
 * Deterministic content scan for skills that did not ship with the binary.
 *
 * A skill is instructions the model follows, so the dangerous shapes are the
 * ones the Bash hardline floor already rejects — the scanner reuses `isBlocked`
 * instead of keeping a second, drifting copy of that policy. On top of it:
 *
 *   - `credential-access` — paths whose whole value is the secret they hold
 *     (`~/.ssh/id_rsa`, `.aws/credentials`, `/etc/shadow`, the signing keychain).
 *   - `prompt-injection` — the CRSI screen's prose check, on **prose only**:
 *     a fenced example is documentation, not an instruction.
 *   - `obfuscation` — long base64 runs and encoded PowerShell, shapes whose
 *     intent cannot be read at a glance.
 *
 * Report-only: the loader already accepted the file. Findings carry category,
 * first line and count — never the matched text, so the report cannot itself
 * become a carrier for what it found.
 */

import { isBlocked } from '../tools/exec/bash'
import { SecurityGate } from '../security/gate'

export type ContentScanCategory =
  'dangerous-command' | 'credential-access' | 'prompt-injection' | 'obfuscation'

export interface ContentScanFinding {
  category: ContentScanCategory
  /** 1-based line of the first occurrence, when the check is line-scoped. */
  line?: number
  count: number
}

const CREDENTIAL_PATHS =
  /(?:~|\/)\.ssh\/|\bid_(?:rsa|ed25519)\b|\.aws\/credentials\b|\/etc\/shadow\b|find-generic-password|\.git-credentials\b|\.mipham\/signing\b/

const OBFUSCATION_PATTERNS: RegExp[] = [
  /[A-Za-z0-9+/]{200,}={0,2}/,
  /\bpowershell(?:\.exe)?\b[^\n]*\s-(?:enc|encodedcommand|e)\b/i,
]

/** Blank out fenced blocks and inline code, preserving line structure. */
function maskCodeSpans(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (span) => ' '.repeat(span.length))
}

/** A command as a reader would copy it: drop the shell prompt, keep the rest. */
function commandOf(line: string): string {
  return line.trim().replace(/^[$%>]\s*/, '')
}

/**
 * Fence languages whose contents are shell. An unlabelled fence counts (skills
 * use bare fences for commands constantly); `yaml`/`json`/`text` do not — a
 * YAML key can parse as a shell word (`source` is a blocked builtin), and
 * judging those would report the documentation shape, not an instruction.
 */
const SHELL_FENCE_LANGUAGES = new Set([
  '',
  'bash',
  'sh',
  'shell',
  'zsh',
  'fish',
  'console',
  'shell-session',
  'powershell',
  'pwsh',
  'cmd',
])

export function scanSkillText(text: string): ContentScanFinding[] {
  const findings: ContentScanFinding[] = []
  const lines = text.split(/\r?\n/)

  // Fenced commands go through the same floor the Bash tool enforces.
  let inFence = false
  let fenceLanguage = ''
  let dangerousLine: number | undefined
  let dangerousCount = 0
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        fenceLanguage = line.trim().replace(/^```+/, '').trim().toLowerCase()
        inFence = true
      } else {
        inFence = false
        fenceLanguage = ''
      }
      continue
    }
    if (!inFence || !SHELL_FENCE_LANGUAGES.has(fenceLanguage)) continue
    const command = commandOf(line)
    if (!command || command.startsWith('#') || command.startsWith('//')) continue
    if (isBlocked(command) !== null) {
      dangerousCount++
      dangerousLine ??= index + 1
    }
  }
  if (dangerousCount > 0) {
    findings.push({ category: 'dangerous-command', line: dangerousLine, count: dangerousCount })
  }

  // Secrets are worth reporting wherever they are named, prose included.
  let credentialLine: number | undefined
  let credentialCount = 0
  lines.forEach((line, index) => {
    if (CREDENTIAL_PATHS.test(line)) {
      credentialCount++
      credentialLine ??= index + 1
    }
  })
  if (credentialCount > 0) {
    findings.push({ category: 'credential-access', line: credentialLine, count: credentialCount })
  }

  // Injection is judged on prose: a fenced example is documentation.
  if (SecurityGate.checkPromptInjection(maskCodeSpans(text)).blocked) {
    findings.push({ category: 'prompt-injection', count: 1 })
  }

  let obfuscationLine: number | undefined
  let obfuscationCount = 0
  lines.forEach((line, index) => {
    for (const pattern of OBFUSCATION_PATTERNS) {
      if (pattern.test(line)) {
        obfuscationCount++
        obfuscationLine ??= index + 1
        break
      }
    }
  })
  if (obfuscationCount > 0) {
    findings.push({ category: 'obfuscation', line: obfuscationLine, count: obfuscationCount })
  }

  return findings
}
