import type { CredentialMaskingConfig, ToolDefinition } from '../../shared/index.ts'
import { replaceNullBytes } from '../../shared/sanitize.ts'
import { DEFAULT_CREDENTIAL_MASKING_CONFIG } from '../../config/defaults'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'
import { MAX_OUTPUT_CHARS, readBackgroundShell, stopBackgroundShell } from './background-shells'

/**
 * Read (or stop) a shell started with `Bash({ run_in_background: true })`.
 *
 * Scratch output gets the same credential scrubbing the foreground `Bash`
 * applies: a backgrounded command echoing an API key must not reach the model
 * unmasked just because it left through a different door. Masking happens at
 * read time, on the chunk handed over — a secret split across two reads can
 * still be split, but each half is masked as it goes out.
 */

async function scrubOutput(
  text: string,
  config: CredentialMaskingConfig | undefined,
): Promise<string> {
  if (!config?.enabled || !config.output_scrubbing.enabled) return text
  const { maskOutput } = await import('../../core/credential-masker')
  return maskOutput(text, config)
}

export function createBashOutputTool(
  credentialConfig: CredentialMaskingConfig = DEFAULT_CREDENTIAL_MASKING_CONFIG,
): ToolDefinition {
  return {
    name: 'BashOutput',
    description:
      'Read output from a background Bash shell, or stop it. Output is everything written ' +
      'since the previous read (stdout and stderr combined, most recent ' +
      `${MAX_OUTPUT_CHARS} characters kept). Completion is not announced — poll with this tool. ` +
      'Use kill:true to stop the whole process group. Shells die with the CLI process.',
    category: 'exec',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        task_id: {
          type: 'string',
          description: 'The id returned by Bash with run_in_background (starts with "bg-")',
        },
        kill: {
          type: 'boolean',
          description:
            'Stop the shell instead of reading. Sends SIGTERM, then SIGKILL after 3 seconds.',
        },
      },
      required: ['task_id'],
    },
    async execute(params, ctx) {
      const id = params.task_id as string

      if (params.kill === true) {
        const stopped = stopBackgroundShell(id, ctx.sessionId)
        if (!stopped.ok) return { success: false, content: '', error: stopped.error }
        if (stopped.status === 'exited') {
          return {
            success: true,
            content: `[${id}] already exited (code ${stopped.exitCode ?? 'unknown'}).`,
          }
        }
        return {
          success: true,
          content: `[${id}] stop requested (SIGTERM; SIGKILL after 3s if still running).`,
        }
      }

      const read = readBackgroundShell(id, ctx.sessionId)
      if (!read.ok) return { success: false, content: '', error: read.error }

      const head =
        read.status === 'exited'
          ? `[${id}] exited with code ${read.exitCode ?? 'unknown'}`
          : `[${id}] running${read.pid !== undefined ? ` (pid ${read.pid})` : ''}`
      const body = replaceNullBytes(
        await scrubOutput(read.output || 'No new output.', credentialConfig),
      )
      const truncatedNote = read.truncated
        ? `\n[output truncated: kept the most recent ${MAX_OUTPUT_CHARS} characters]`
        : ''

      return { success: true, content: `${head}\n${body}${truncatedNote}` }
    },
  }
}

/** Registry entry with the same credential masking as Bash. */
export const bashOutputToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('BashOutput'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(
      toolKey('BashOutput'),
      withValidation(createBashOutputTool(credentialConfig)),
    )
  },
}

/** Unwrapped tool for callers that build a registry by hand (tests). */
export const bashOutputTool: ToolDefinition = createBashOutputTool()
