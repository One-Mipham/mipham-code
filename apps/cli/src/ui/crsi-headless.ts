/**
 * Headless `/crsi` execution for surfaces other than the interactive TUI
 * (daemon WebSocket/REST, channel bots).
 *
 * The CRSI command handlers are normally driven by `app.tsx` with an interactive
 * CommandContext. That context carries the session engine, cwd and skills loader;
 * this adapter supplies those from a daemon session so every `/crsi` subcommand
 * remains reachable remotely without duplicating the command implementations.
 */
import type { QueryEngine } from '../core/engine'
import type { MiphamConfig } from '../shared/index.ts'
import type { SkillsLoader } from '../skills/loader'
import { PACKAGE_VERSION } from '../shared/index.ts'
import { loadConfig } from '../config/loader'
import { getCommand, runCommandHandler, type CommandContext } from './commands'

export interface HeadlessCrsiOptions {
  engine: QueryEngine
  sessionId: string
  cwd: string
  providerId?: string
  modelId?: string
  config?: MiphamConfig
  skillsLoader?: SkillsLoader
  version?: string
  t?: CommandContext['t']
}

export type HeadlessCrsiResult = { ok: true; content: string } | { ok: false; error: string }

export async function runCrsiHeadless(
  args: string[],
  opts: HeadlessCrsiOptions,
): Promise<HeadlessCrsiResult> {
  const handler = getCommand('/crsi')
  if (!handler) return { ok: false, error: '/crsi is not registered' }

  let config: MiphamConfig
  try {
    config = opts.config ?? loadConfig(opts.cwd)
  } catch (err) {
    return {
      ok: false,
      error: `cannot load config for ${opts.cwd}: ${err instanceof Error ? err.message : String(err)}`,
    }
  }

  const ctx: CommandContext = {
    engine: opts.engine,
    config,
    providerId: opts.providerId ?? '',
    modelId: opts.modelId ?? '',
    version: opts.version ?? PACKAGE_VERSION,
    sessionId: opts.sessionId,
    cwd: opts.cwd,
    setSessionTitle: () => {},
    setEffort: () => {},
    setFocusMode: () => {},
    setGoal: () => {},
    setUltracodeMode: () => {},
    setUpdateStatus: () => {},
    t: opts.t ?? ((key: string) => key),
    ...(opts.skillsLoader ? { skillsLoader: opts.skillsLoader } : {}),
  }

  const outcome = await runCommandHandler(handler, ctx, args)
  if (!outcome.ok) return { ok: false, error: outcome.message }
  return { ok: true, content: outcome.result.content ?? '' }
}
