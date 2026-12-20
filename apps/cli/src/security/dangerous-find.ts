/**
 * `find` combining `-prune` with `-delete`.
 *
 * The two flags contradict each other across implementations: GNU find's
 * `-delete` implies `-depth`, which disables `-prune`'s effect, so files inside
 * a directory the user explicitly pruned can still be deleted (macOS and Linux
 * both exhibit the misfire). The command text reads as "descend except here",
 * while what runs is "delete what was supposed to be skipped" — the outcome is
 * not bounded by what the command says.
 *
 * Treated like `dangerous-rm` / `world-writable-chmod`: decided structurally,
 * ahead of allow rules and every mode baseline, because reading the same text
 * again cannot resolve the contradiction.
 */

import { flattenCommandGroups } from '../core/permission-rules'

export interface DangerousFind {
  /** The offending command segment as written. */
  target: string
}

/**
 * Split a segment into operands, keeping quoted runs whole so a quoted
 * `'-delete'` (a filename or pattern, not a flag) stays distinct from the flag.
 */
function splitOperands(segment: string): string[] {
  const out: string[] = []
  const re = /"(?:[^"\\]|\\.)*"|'[^']*'|`[^`]*`|\S+/g
  let match: RegExpExecArray | null
  while ((match = re.exec(segment)) !== null) out.push(match[0])
  return out
}

/** Return the first `find` with both `-prune` and `-delete`, or `null`. */
export function detectDangerousFind(command: string): DangerousFind | null {
  for (const group of flattenCommandGroups(command)) {
    // A normalized variant tells us whether this segment really runs `find`
    // (it strips wrappers such as `sudo`); the raw spelling is what decides
    // whether a token *is* a flag — normalization also strips quotes, and
    // `find . -name '-delete' -prune` is an argument, not the -delete flag.
    const runsFind = group.variants.some((v) => v === 'find' || v.startsWith('find '))
    if (!runsFind) continue
    const tokens = splitOperands(group.raw)
    const findIndex = tokens.indexOf('find')
    if (findIndex === -1) continue
    const args = tokens.slice(findIndex + 1)
    if (args.includes('-prune') && args.includes('-delete')) {
      return { target: group.raw.trim() }
    }
  }
  return null
}
