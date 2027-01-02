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
  /** 远程/渠道路径默认不允许写入型子命令（approve/reject/integrate/rollback）。 */
  allowWrite?: boolean
}

export type HeadlessCrsiResult = { ok: true; content: string } | { ok: false; error: string }

/**
 * 会改变仓库/规则/合并状态的 `/crsi` 子命令。远端（WS/REST/渠道）默认拒绝，
 * 需本地 CLI 人工执行；WS/REST 若已通过 bearer 鉴权可显式 allowWrite。
 */
export function isCrsiWriteCommand(args: string[]): boolean {
  const sub = args[0]?.toLowerCase()
  if (
    sub === 'rollback' ||
    sub === 'cycle' ||
    sub === 'propose' ||
    sub === 'restore' ||
    sub === 'analyze' ||
    sub === 'disable' ||
    sub === 'prose-clear' ||
    sub === 'retire'
  ) {
    return true
  }
  if (sub === 'modify') {
    return args.includes('--approve') || args.includes('--reject') || args.includes('--integrate')
  }
  if (sub === 'meta') return args.includes('--apply')
  if (sub === 'inbox') return args.includes('--ignore') || args.includes('--clear')
  if (sub === 'review') return args.includes('--confirm') || args.includes('--advisory')
  return false
}

export async function runCrsiHeadless(
  args: string[],
  opts: HeadlessCrsiOptions,
): Promise<HeadlessCrsiResult> {
  if (isCrsiWriteCommand(args) && opts.allowWrite !== true) {
    return {
      ok: false,
      error:
        `/crsi ${args[0]} is a write command and is not allowed over remote/channel surfaces; ` +
        'run it locally in the CLI (WS/REST may set allowWrite after bearer auth)',
    }
  }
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
