import type { ToolErrorCode } from '../shared/types'

/**
 * Stable, machine-readable tool failure categories.
 *
 * The human-readable `error` text is for the model and the operator; this token
 * is what a log query, a UI badge, or a retry policy switches on. Classification
 * is deliberately deterministic (no model calls) and conservative: unknown
 * failures land in `execution_failed` rather than being guessed into a category
 * that would change retry behaviour.
 */

const OUTSIDE_WORKSPACE =
  /outside (?:the )?(?:project |allowed )?workspace|outside allowed workspace/i
const PATH_BLOCKED =
  /protected system director|UNC or device-namespace|symbolic link|symlink|no existing parent directory/i
const PERMISSION =
  /permission denied|not allowed|requires (?:user )?approval|denied by|blocked in auto mode|permission mode|approval/i
const TOOL_UNKNOWN = /unknown tool\b|tool .* is not registered/i
const CANCELLED = /\bcancell?ed\b|aborted|abort ?error/i
const TIMEOUT = /timed? ?out|timeout|ETIMEDOUT/i
const NOT_FOUND = /\bENOENT\b|not found|does not exist|no such file/i
const INVALID =
  /invalid|required|must be|must not|usage:|expected |missing |too large|empty |unsupported/i

export interface ClassifyToolErrorOptions {
  /** Set when the call never ran (permission/hook refusal, unregistered tool). */
  notRun?: boolean
  /** `'unknown'` when execution may have happened but its effect is unconfirmed. */
  outcome?: 'unknown'
  /** Tool name — used for the unregistered-tool hint only. */
  toolName?: string
}

/**
 * Map a failure message onto a stable code.
 *
 * Order matters: an "outside the workspace" message contains "not found" in some
 * phrasings, and an abort during a timeout can match both timeout and cancelled.
 * The most specific category wins.
 */
export function classifyToolError(
  error: string,
  opts: ClassifyToolErrorOptions = {},
): ToolErrorCode {
  if (opts.outcome === 'unknown') return 'unknown_outcome'
  const text = error || ''
  if (TOOL_UNKNOWN.test(text)) return 'tool_not_found'
  if (OUTSIDE_WORKSPACE.test(text)) return 'path_outside_workspace'
  if (PATH_BLOCKED.test(text)) return 'path_blocked'
  if (PERMISSION.test(text)) return 'permission_denied'
  if (CANCELLED.test(text)) return 'cancelled'
  if (TIMEOUT.test(text)) return 'timeout'
  if (NOT_FOUND.test(text)) return 'not_found'
  if (INVALID.test(text)) return 'invalid_input'
  if (opts.notRun) return 'not_run'
  return 'execution_failed'
}

/**
 * Fill in a missing code on a failed ToolResult without overwriting a code the
 * tool itself supplied. Successful results are returned untouched.
 */
export function withInferredErrorCode<
  T extends {
    success: boolean
    content: string
    error?: string
    errorCode?: ToolErrorCode
    notRun?: boolean
    outcome?: 'unknown'
  },
>(result: T, toolName?: string): T {
  if (result.success || result.errorCode) return result
  return {
    ...result,
    errorCode: classifyToolError(result.error || result.content || '', {
      notRun: result.notRun === true,
      outcome: result.outcome,
      toolName,
    }),
  }
}

/** Provider-visible suffix so the model sees the code the protocol carries. */
export function appendErrorCode(content: string, code: ToolErrorCode | undefined): string {
  if (!code) return content
  if (new RegExp(`\\[errorCode: ${code}\\]`).test(content)) return content
  return content ? `${content}\n[errorCode: ${code}]` : `[errorCode: ${code}]`
}
