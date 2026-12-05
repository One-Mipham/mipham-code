import type { ToolDefinition } from '../../shared/index.ts'
import { listsWorktree, worktreeRoots } from '../../core/paths.ts'

/** Queries (`status`, `rev-parse`, `rev-list`, `worktree list`) must answer fast. */
const GIT_QUERY_TIMEOUT_MS = 10_000

/**
 * How long a pipe may stay open after the child exited (or was killed) before
 * the read is abandoned. SIGKILL ends the direct child, but a descendant that
 * inherited stdout/stderr keeps EOF from arriving — without this the timeout
 * is defeated by the pipe it was meant to escape.
 */
const PIPE_DRAIN_GRACE_MS = 2_000

async function boundedDrain<T>(
  promise: Promise<T>,
  fallback: T,
  ms: number = PIPE_DRAIN_GRACE_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    clearTimeout(timer)
  }
}
/** Removing a large worktree can take a while; it still must not hang forever. */
const GIT_MUTATE_TIMEOUT_MS = 60_000

interface GitRun {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
}

/**
 * Run git with a wall-clock bound.
 *
 * Exiting a worktree used to `await` these calls with no limit: a git that was
 * slow or stuck (a network mount, a lock, an index being rewritten) left the
 * session on a blank prompt for as long as git took. The kill is SIGKILL on the
 * direct child; a descendant holding a pipe is the caller's problem, which is
 * why the timed-out branch reads what it can instead of awaiting `exited` again.
 */
export async function runGit(
  args: string[],
  cwd: string,
  timeoutMs: number = GIT_QUERY_TIMEOUT_MS,
): Promise<GitRun> {
  const proc = Bun.spawn(args, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const stdoutPromise = new Response(proc.stdout).text()
  const stderrPromise = new Response(proc.stderr).text()

  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = await new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), timeoutMs)
    void proc.exited.then(() => resolve(false))
  })
  clearTimeout(timer)

  if (timedOut) {
    try {
      proc.kill('SIGKILL')
    } catch {
      // Already gone.
    }
    const [stdout, stderr] = await Promise.all([
      boundedDrain(stdoutPromise, ''),
      boundedDrain(stderrPromise, ''),
    ])
    return { code: -1, stdout, stderr, timedOut: true }
  }

  const code = await proc.exited
  const [stdout, stderr] = await Promise.all([
    boundedDrain(stdoutPromise, ''),
    boundedDrain(stderrPromise, ''),
  ])
  return { code, stdout, stderr, timedOut: false }
}

export const exitWorktreeTool: ToolDefinition = {
  name: 'ExitWorktree',
  description:
    'Remove a git worktree created by EnterWorktree. ' +
    'Use action "remove" to delete the worktree and its branch, ' +
    'or "keep" to leave it intact on disk.',
  category: 'exec',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description:
          'Absolute path to the worktree to exit. Must be under .mipham/worktrees/ (or the legacy .claude/worktrees/).',
      },
      action: {
        type: 'string',
        enum: ['keep', 'remove'],
        description:
          '"keep" leaves the worktree and branch on disk. "remove" deletes both the worktree directory and its branch.',
      },
      discard_changes: {
        type: 'boolean',
        description:
          'Required true when action is "remove" and the worktree has uncommitted files or unmerged commits. The tool will refuse and list them otherwise.',
      },
    },
    required: ['path', 'action'],
  },
  async execute(params, ctx) {
    const worktreePath = params.path as string
    const action = params.action as string
    const discardChanges = params.discard_changes === true

    // Validate the path is under a worktree root（新目录优先，兼容历史 .claude/）
    const cwd = ctx.cwd
    const { resolve } = await import('node:path')
    // 基数必须是 `cwd`（= ctx.cwd）：下面每一个 `Bun.spawn` 都带 `cwd: ctx.cwd`，
    // 单参数 `resolve()` 却拿 `process.cwd()` 当归宿 —— 相对路径于是「校验的是 A、
    // 执行的是 B」。两者在 daemon（ctx.cwd 是会话工作区、不是进程启动目录）下分叉。
    const resolvedPath = resolve(cwd, worktreePath)
    const roots = worktreeRoots(cwd).map((root) => resolve(root))
    const inWorktree = roots.some(
      (root) => resolvedPath === root || resolvedPath.startsWith(root + '/'),
    )

    if (!inWorktree) {
      return {
        success: false,
        content: '',
        error:
          `Path "${worktreePath}" is not under .mipham/worktrees/ or .claude/worktrees/. ` +
          `Only worktrees created by EnterWorktree can be managed here.`,
      }
    }

    try {
      // Verify the worktree exists in git's worktree list
      const list = await runGit(['git', 'worktree', 'list', '--porcelain'], cwd)
      if (list.timedOut) {
        return {
          success: false,
          content: '',
          error:
            `git worktree list did not answer within ${GIT_QUERY_TIMEOUT_MS / 1000}s — ` +
            `cannot verify that "${worktreePath}" is a worktree. Nothing was removed.`,
        }
      }
      const listOutput = list.stdout

      if (!listsWorktree(listOutput, resolvedPath)) {
        return {
          success: false,
          content: '',
          error:
            `Worktree not found: ${worktreePath}\n\n` +
            `This path is not in git's worktree list. It may have already been removed, ` +
            `or it was created outside of EnterWorktree.\n\n` +
            `Use "git worktree list" to see active worktrees.`,
        }
      }

      if (action === 'keep') {
        return {
          success: true,
          content:
            `── Worktree Kept ──\n\n` +
            `Path:   ${worktreePath}\n\n` +
            `The worktree and its branch are preserved on disk.\n` +
            `To remove later: ExitWorktree with action="remove".`,
        }
      }

      // action === 'remove' — check for uncommitted changes
      if (!discardChanges) {
        const status = await runGit(['git', '-C', worktreePath, 'status', '--porcelain'], cwd)
        if (status.timedOut || status.code !== 0) {
          // We could not prove the worktree is clean, so we do not destroy it.
          // A non-zero exit (corrupt index, permission denied, vanished tree)
          // leaves stdout empty — reading that as "zero changed files" would
          // remove a tree whose cleanliness was never established.
          return {
            success: false,
            content: '',
            error:
              (status.timedOut
                ? `git status did not answer within ${GIT_QUERY_TIMEOUT_MS / 1000}s`
                : `git status failed (exit ${status.code})`) +
              ` — cannot prove this worktree is clean, so nothing was removed.\n\n` +
              `Set discard_changes: true to force removal.`,
          }
        }
        const statusOutput = status.stdout
        const changedFiles = statusOutput.trim().split('\n').filter(Boolean)

        if (changedFiles.length > 0) {
          const preview = changedFiles.slice(0, 10).join('\n')
          const extra =
            changedFiles.length > 10 ? `\n... and ${changedFiles.length - 10} more files` : ''
          return {
            success: false,
            content: '',
            error:
              `Worktree has ${changedFiles.length} uncommitted file(s):\n\n` +
              `${preview}${extra}\n\n` +
              `Set discard_changes: true to force removal and discard these changes.\n` +
              `Or commit the changes first, then retry.`,
          }
        }
      }

      // Get the branch name from worktree metadata
      let branchName = ''
      try {
        const branch = await runGit(
          ['git', '-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD'],
          cwd,
        )
        branchName = branch.timedOut ? '' : branch.stdout.trim()
      } catch {
        // Branch detection is best-effort
      }

      // Unmerged-commit guard. `status --porcelain` above only sees the working
      // tree: a clean worktree whose branch holds commits that exist nowhere
      // else passes it, and `git worktree remove` succeeds too — then the
      // `git branch -D` below silently destroys those commits. Ask git what the
      // branch has that HEAD and every remote do not.
      let branchSafeToDelete = true
      if (!discardChanges && branchName && branchName !== 'HEAD') {
        try {
          const count = await runGit(
            ['git', 'rev-list', '--count', branchName, '--not', 'HEAD', '--remotes'],
            cwd,
          )
          const countText = count.stdout.trim()
          const countExit = count.timedOut ? -1 : count.code
          if (countExit !== 0) {
            // Can't prove it is safe ⇒ keep the branch (never delete blind).
            branchSafeToDelete = false
          } else {
            const unmerged = Number.parseInt(countText, 10)
            if (Number.isFinite(unmerged) && unmerged > 0) {
              return {
                success: false,
                content: '',
                error:
                  `Branch "${branchName}" has ${unmerged} commit(s) not on HEAD or any remote:\n\n` +
                  `Removing the worktree would delete them (git branch -D).\n\n` +
                  `Set discard_changes: true to force removal and discard these commits.\n` +
                  `Or merge/push the branch first, then retry.`,
              }
            }
          }
        } catch {
          branchSafeToDelete = false
        }
      }

      // Remove the worktree
      const removeArgs = discardChanges
        ? ['git', 'worktree', 'remove', '--force', worktreePath]
        : ['git', 'worktree', 'remove', worktreePath]

      const remove = await runGit(removeArgs, cwd, GIT_MUTATE_TIMEOUT_MS)

      if (remove.timedOut) {
        return {
          success: false,
          content: '',
          error:
            `git worktree remove did not finish within ${GIT_MUTATE_TIMEOUT_MS / 1000}s. ` +
            `The command was killed; the worktree may be partially removed.`,
        }
      }
      if (remove.code !== 0) {
        return {
          success: false,
          content: '',
          error: `Failed to remove worktree: ${remove.stderr.slice(0, 1000)}`,
        }
      }

      // Clean up the branch if we have its name and proved it is safe to delete
      let branchDeleted = false
      if (branchSafeToDelete && branchName && branchName !== 'HEAD') {
        try {
          const deletion = await runGit(['git', 'branch', '-D', branchName], cwd)
          branchDeleted = !deletion.timedOut && deletion.code === 0
          // Best-effort — branch cleanup failure is not fatal
        } catch {
          // Ignore branch cleanup failures
        }
      }

      const branchLine = branchName
        ? `Branch:  ${branchName} (${branchDeleted ? 'deleted' : 'kept — could not prove it is safe to delete'})\n`
        : ''

      return {
        success: true,
        content:
          `── Worktree Removed ──\n\n` +
          `Path:    ${worktreePath}\n` +
          branchLine +
          `\nThe worktree has been removed.`,
      }
    } catch (err) {
      return {
        success: false,
        content: '',
        error: `Worktree removal failed: ${String(err)}`,
      }
    }
  },
}
