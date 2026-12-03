import { homedir } from 'node:os'
import type { CredentialMaskingConfig, CredentialFileRule } from '../../shared/index.ts'

/**
 * Check if a file path matches any credential file rule.
 * Returns the matching rule, or null if no match.
 */
export function matchCredentialFile(
  filePath: string,
  config: CredentialMaskingConfig,
): CredentialFileRule | null {
  if (!config.enabled || config.files.length === 0) return null

  const expanded = expandHome(filePath)
  for (const rule of config.files) {
    if (matchPath(expanded, rule.path)) {
      return rule
    }
  }
  return null
}

// ── Internal helpers ──

/**
 * Expand ~ to the user's home directory.
 */
export function expandHome(p: string): string {
  if (p.startsWith('~')) {
    return homedir() + p.slice(1)
  }
  return p
}

/**
 * Match a file path against a glob-like pattern.
 * Supports:
 * - ** globstar (matches any number of path segments)
 * - * wildcard within a single path segment
 * - ? single char
 * - ~ home directory expansion
 * - basename-only matching (e.g. ".env*" matches any .env file)
 */
export function matchPath(filePath: string, pattern: string): boolean {
  const expandedPattern = expandHome(pattern)
  const normalizedFile = filePath.replace(/\\/g, '/')
  const normalizedPattern = expandedPattern.replace(/\\/g, '/')

  if (normalizedFile === normalizedPattern) return true

  // File ends with pattern (for relative basename matching like ".env*")
  if (normalizedFile.endsWith('/' + normalizedPattern)) return true

  const regex = globToRegex(normalizedPattern)
  if (regex.test(normalizedFile)) return true

  // Basename-only matching: patterns without path separators match
  // against the last component of the file path (e.g. ".env*" matches any .env file)
  if (!normalizedPattern.includes('/')) {
    const basename = normalizedFile.split('/').pop() || normalizedFile
    if (regex.test(basename)) return true
  }

  return false
}

/**
 * Translate a glob pattern to an un-anchored RegExp source (no `^` or `$`).
 * This is the shared path-glob core, reused by both credential-file matching
 * (full-path anchored via `globToRegex`) and `.mipham/rules/` path scoping
 * (suffix anchored in RulesLoader). Semantics:
 * - ** → .*     (matches any number of path segments, crosses `/`)
 * - *  → [^/]*  (matches within a single segment, does not cross `/`)
 * - ?  → .      (single char)
 * - regex specials are escaped (treated literally)
 */
export function globToRegexSource(pattern: string): string {
  let regexStr = ''
  let i = 0
  while (i < pattern.length) {
    const ch = pattern[i]!
    if (ch === '*' && pattern[i + 1] === '*') {
      // ** — match zero or more path segments
      regexStr += '.*'
      i += 2
      // Skip trailing slash after **
      if (pattern[i] === '/') i++
      continue
    }
    if (ch === '*') {
      regexStr += '[^/]*'
      i++
      continue
    }
    if (ch === '?') {
      regexStr += '.'
      i++
      continue
    }
    if (ch === '{') {
      // Brace alternation, nesting included: `src/{a,b/{c,d}}/*.ts`. Escaped
      // literally before, so a rule's `paths:` silently matched none of the
      // files it named (CC 2.1.334-101).
      let depth = 1
      let j = i + 1
      while (j < pattern.length && depth > 0) {
        if (pattern[j] === '{') depth++
        else if (pattern[j] === '}') depth--
        j++
      }
      if (depth === 0) {
        const inner = pattern.slice(i + 1, j - 1)
        const alternatives = splitBraceAlternatives(inner)
        regexStr += '(?:' + alternatives.map((p) => globToRegexSource(p)).join('|') + ')'
        i = j
        continue
      }
      // Unbalanced `{` — fall through and treat it literally.
    }
    // Escape regex special chars
    if ('\\^$.|+()[]{}'.includes(ch)) {
      regexStr += '\\' + ch
    } else {
      regexStr += ch
    }
    i++
  }
  return regexStr
}

/** Split a brace alternation's body on commas that are not inside nested braces. */
function splitBraceAlternatives(inner: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === '{') depth++
    else if (ch === '}') depth--
    else if (ch === ',' && depth === 0) {
      out.push(inner.slice(start, i))
      start = i + 1
    }
  }
  out.push(inner.slice(start))
  return out
}

/**
 * Convert a glob pattern to a full-path-anchored RegExp (see `globToRegexSource`
 * for the `*`/`**`/`?` translation and escaping rules).
 */
export function globToRegex(pattern: string): RegExp {
  return new RegExp('^' + globToRegexSource(pattern) + '$')
}
