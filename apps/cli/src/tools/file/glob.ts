import { Glob } from 'bun'
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import type { ToolDefinition, CredentialMaskingConfig } from '../../shared/index.ts'
import { resolveSafe } from '../../security/path'
import { TOOL_SERVICE } from '../../vajra'
import type { Service } from '../../vajra'
import { toolKey, alignmentForTool } from '../seam'
import { withValidation } from '../validation'
import { maskGlobOutput } from '../../core/credential-masker'

/** 结果上限：超过则显式截断并附标记（不能静默丢内容——模型会误以为看全了，
 *  与 Grep 的 `truncateGrepOutput` 同一约定）。 */
const GLOB_MAX_RESULTS = 500

/** 每批向 `git check-ignore` 询问的路径数（一次进程，摊薄启动成本）。 */
const GLOB_IGNORE_BATCH = 500

/**
 * Drop the paths git would ignore.
 *
 * `Bun.Glob` knows nothing about `.gitignore`, so `Glob **\/*` in a repository
 * returned `node_modules/…` and build output alongside real sources. This asks
 * git itself (`check-ignore --stdin -z`, paths echoed verbatim), so the answer
 * is the repository's own rule set — nested `.gitignore` files, negations,
 * core.excludesFile and all.
 *
 * Fail-open by design: outside a work tree, when git is missing, or when the
 * call errors (status 1 = "nothing ignored", 128 = fatal), every path is kept.
 * Filtering is a convenience; silently returning *nothing* because git could
 * not answer would be indistinguishable from "no matches".
 */
/**
 * Jujutsu (`.jj`) and Sapling (`.sl`) keep repository metadata in those
 * directories — the equivalent of `.git`. ripgrep and `Bun.Glob` only know the
 * older VCS names, so without this a search descends into a second copy of the
 * worktree (CC 2.1.86-002).
 */
export function isVcsMetadataPath(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment === '.jj' || segment === '.sl')
}

export function filterGitIgnored(paths: string[], cwd: string): string[] {
  if (paths.length === 0) return paths
  const ignored = new Set<string>()
  for (let i = 0; i < paths.length; i += GLOB_IGNORE_BATCH) {
    const batch = paths.slice(i, i + GLOB_IGNORE_BATCH)
    const res = spawnSync('git', ['check-ignore', '--stdin', '-z'], {
      cwd,
      input: batch.join('\0') + '\0',
      maxBuffer: 16 * 1024 * 1024,
    })
    // status 0 = at least one ignored; 1 = none; null/128 = not a repo or no git.
    if (res.status !== 0 || !res.stdout) continue
    for (const p of res.stdout.toString().split('\0')) if (p) ignored.add(p)
  }
  return paths.filter((p) => !ignored.has(p))
}

/**
 * Split a pattern at its first metacharacter when the literal head names a path.
 *
 * A pattern that starts with a folder name means "under that folder" — so the
 * walk can start there instead of visiting every file in the repository and
 * matching each path. Returns `null` whenever pruning would change the meaning
 * (nothing literal to prune, a fully literal pattern, or a rooted/absolute
 * pattern whose base is not the tool's cwd).
 */
export function splitStaticGlobPrefix(pattern: string): { dir: string; rest: string } | null {
  if (!pattern) return null
  if (pattern.startsWith('/') || /^[A-Za-z]:[\\/]/.test(pattern)) return null

  const parts = pattern.split('/')
  const literal: string[] = []
  for (const part of parts) {
    // An empty segment is a leading/trailing/double slash — leave those untouched
    // rather than guess which directory the caller meant.
    if (part === '') return null
    if (/[*?[\]{}]/.test(part)) break
    literal.push(part)
  }
  if (literal.length === 0 || literal.length === parts.length) return null
  return { dir: literal.join('/'), rest: parts.slice(literal.length).join('/') }
}

/** Pick the narrowest cwd that provably answers the same pattern. */
function resolveScanBase(pattern: string, basePath: string): { cwd: string; pattern: string } {
  const split = splitStaticGlobPrefix(pattern)
  if (!split) return { cwd: basePath, pattern }
  try {
    const dir = resolveSafe(basePath, split.dir)
    if (existsSync(dir) && statSync(dir).isDirectory()) return { cwd: dir, pattern: split.rest }
  } catch {
    // The prefix escapes the sandbox or cannot be resolved — scan as before.
  }
  return { cwd: basePath, pattern }
}

/** Bun.Glob 对不存在的扫描基准抛 ENOENT（code 或消息前缀）；仅这类错误按无匹配处理。 */
function isEnoentScanError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const e = error as { code?: unknown; message?: unknown }
    if (e.code === 'ENOENT') return true
    if (typeof e.message === 'string' && e.message.startsWith('ENOENT:')) return true
  }
  return false
}

export function createGlobTool(credentialConfig?: CredentialMaskingConfig): ToolDefinition {
  return {
    name: 'Glob',
    description:
      'Find files matching a glob pattern. Inside a git repository, files ignored by .gitignore are excluded.',
    category: 'file',
    permission: 'self',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern (e.g., "src/**/*.ts")' },
        path: { type: 'string', description: 'Base directory' },
      },
      required: ['pattern'],
    },
    async execute(params, ctx) {
      const pattern = params.pattern as string
      const basePath = resolveSafe(ctx.cwd, (params.path as string) || '.', ctx.workspaceDirs)
      const scan = resolveScanBase(pattern, basePath)
      const glob = new Glob(scan.pattern)
      const results: string[] = []
      let truncated = false
      let incomplete = false
      let incompleteDetail = ''
      let pending: string[] = []
      // 过滤放在**取满 500 之前**：先收 500 个再过滤，忽略项多的树会只剩几十条
      // 却仍报「截断到 500」；反过来先过滤再数，截断标记描述的才是真实结果集。
      const keep = (batch: string[]) => {
        if (batch.length === 0) return
        const visible = batch.filter((p) => !isVcsMetadataPath(p))
        for (const p of filterGitIgnored(visible, basePath)) results.push(p)
      }
      try {
        for await (const file of glob.scan({ cwd: scan.cwd, absolute: true })) {
          pending.push(file)
          if (pending.length >= GLOB_IGNORE_BATCH) {
            keep(pending)
            pending = []
            if (results.length > GLOB_MAX_RESULTS) {
              // 只有真的还有第 501 个**未被忽略**的匹配时才叫截断 —— 恰好 500 个是完整结果。
              truncated = true
              break
            }
          }
        }
      } catch (e) {
        // Bun.Glob 在扫描基准不存在时抛 ENOENT（真实会话信号里出现过 13 次：
        // 旧版绝对模式 `.../.github/workflows/*` 指向不存在目录，open 路径末尾还带 NUL）。
        // 「没有匹配」是一次成功的观察，不是工具故障；其余错误（如 EACCES）不再
        // 把已找到的结果一并丢掉——返回部分结果并明确标注搜索不完整（DSH parity）。
        if (!isEnoentScanError(e)) {
          incomplete = true
          incompleteDetail = String(e instanceof Error ? e.message : e)
            .replace(/\s+/g, ' ')
            .slice(0, 160)
        }
      }
      if (!truncated) {
        keep(pending)
        truncated = results.length > GLOB_MAX_RESULTS
      }
      results.length = Math.min(results.length, GLOB_MAX_RESULTS)
      // 先掩码正文、再拼注解：`maskGlobOutput` 是**逐行当路径**去比对的
      // （每行都过 `matchCredentialFile`），注解不是路径，不该喂给它。
      const content = maskGlobOutput(results.join('\n') || '(no matches)', credentialConfig)
      const notes: string[] = []
      if (truncated) {
        notes.push(`... (truncated at ${GLOB_MAX_RESULTS} matches — narrow the pattern or "path")`)
      }
      if (incomplete) {
        notes.push(
          `... (search incomplete — some paths could not be read${incompleteDetail ? `: ${incompleteDetail}` : ''})`,
        )
      }
      return {
        success: true,
        content: notes.length > 0 ? `${content}\n\n${notes.join('\n')}` : content,
      }
    },
  }
}

export const globToolService: Service = {
  [TOOL_SERVICE]: true,
  inject: ['credentials'],
  align: alignmentForTool('Glob'),
  apply(ctx) {
    const credentialConfig = ctx.get<CredentialMaskingConfig>('credentials')
    return ctx.provide(toolKey('Glob'), withValidation(createGlobTool(credentialConfig)))
  },
}
