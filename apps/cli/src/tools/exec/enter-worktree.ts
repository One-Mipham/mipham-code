import type { ToolDefinition } from '../../shared/index.ts'
import { internalGitEnv } from '../../shared/git-env'
import { listsWorktree, worktreeRoot } from '../../core/paths.ts'

/** Upper bound for `git worktree add` — a hung fetch must not hang the tool. */
const WORKTREE_ADD_TIMEOUT_MS = 60_000

/**
 * How long a pipe may stay open after the child exited (or was killed) before
 * the read is abandoned. SIGKILL ends the direct child, but a descendant that
 * inherited stdout/stderr keeps EOF from arriving; without this bound the
 * wall-clock timeout would be defeated by the pipe.
 */
const PIPE_DRAIN_GRACE_MS = 2_000

/** Await a drain, but never longer than `ms`; resolves to `fallback` on timeout. */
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

/** Read a pipe, but never wait longer than `ms`; `null` means "did not answer". */
async function boundedText(
  stream: ReadableStream<Uint8Array>,
  ms: number = PIPE_DRAIN_GRACE_MS,
): Promise<string | null> {
  const text = new Response(stream).text().catch(() => '')
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([text, timeout])
  } finally {
    clearTimeout(timer)
  }
}

export const enterWorktreeTool: ToolDefinition = {
  name: 'EnterWorktree',
  description:
    'Create an isolated git worktree for parallel development. ' +
    'Creates a new worktree at .mipham/worktrees/<name> on its own branch. ' +
    'Use this when you need to work on a separate task without affecting the main workspace. ' +
    'Pair with ExitWorktree to clean up when done.',
  category: 'exec',
  permission: 'ask',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description:
          'Name for the new worktree. Each "/"-separated segment may contain only letters, digits, dots, underscores, and dashes; max 64 chars total.',
      },
      baseRef: {
        type: 'string',
        description:
          'Base branch or ref to create from. Default: the current HEAD. Use "origin/main" or a branch name to start from a specific point.',
      },
    },
    required: ['name'],
  },
  async execute(params, ctx) {
    const name = params.name as string
    const baseRef = (params.baseRef as string) || 'HEAD'

    // Validate name
    if (name.length > 64) {
      return {
        success: false,
        content: '',
        error: 'Worktree name must be 64 characters or fewer.',
      }
    }
    if (!/^[a-zA-Z0-9._/-]+$/.test(name)) {
      return {
        success: false,
        content: '',
        error:
          'Worktree name may only contain letters, digits, dots, underscores, dashes, and slashes.',
      }
    }
    // Prevent path traversal via .. segments
    if (name.includes('..')) {
      return {
        success: false,
        content: '',
        error: 'Worktree name may not contain ".." path segments.',
      }
    }

    const cwd = ctx.cwd
    const { resolve } = await import('node:path')
    const worktreePath = resolve(worktreeRoot(cwd), name)
    const allowedPrefix = resolve(worktreeRoot(cwd))

    // Defense-in-depth: verify resolved path stays within the worktree root
    if (
      !worktreePath.startsWith(allowedPrefix + '/') &&
      worktreePath !== allowedPrefix.slice(0, -1)
    ) {
      return {
        success: false,
        content: '',
        error: 'Worktree path must be within .mipham/worktrees/.',
      }
    }

    try {
      // Validate we're in a git repo
      const gitCheck = Bun.spawn(['git', 'rev-parse', '--git-dir'], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: internalGitEnv(),
      })
      const gitCheckExit = await gitCheck.exited
      if (gitCheckExit !== 0) {
        return {
          success: false,
          content: '',
          error: 'Not in a git repository. EnterWorktree requires a git working directory.',
        }
      }

      // Check if worktree already exists
      const checkProc = Bun.spawn(['git', 'worktree', 'list', '--porcelain'], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: internalGitEnv(),
      })
      const existingWorktrees = await boundedText(checkProc.stdout)
      if (existingWorktrees === null) {
        return {
          success: false,
          content: '',
          error:
            'git worktree list did not answer — cannot tell whether this worktree already exists.',
        }
      }
      if (listsWorktree(existingWorktrees, worktreePath)) {
        return {
          success: true,
          content:
            `── Worktree Already Exists ──\n\n` +
            `Path:    ${worktreePath}\n` +
            `Name:    ${name}\n\n` +
            `This worktree already exists. To use it:\n` +
            `  cd ${worktreePath}\n\n` +
            `To remove it, use ExitWorktree.`,
        }
      }

      // Determine base ref
      let resolvedBaseRef = baseRef
      if (baseRef === 'HEAD') {
        try {
          const branchProc = Bun.spawn(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], {
            cwd,
            stdout: 'pipe',
            stderr: 'pipe',
            env: internalGitEnv(),
          })
          const branch = (await boundedText(branchProc.stdout)) ?? ''
          resolvedBaseRef = branch.trim() || 'HEAD'
        } catch {
          resolvedBaseRef = 'HEAD'
        }
      }

      // Create worktree with new branch
      const branchName = `worktree/${name}`
      // `--` ends git's option parsing. `baseRef` comes from the model and is
      // otherwise unvalidated, so without it a ref spelled `--force` is read as
      // an *option*: measured on this machine, `git worktree add -b b <path>
      // --force` succeeds, while a bogus ref in that same slot is `fatal:
      // invalid reference`. After `--` git reads it as a ref and rejects
      // nonsense, which is what a bad base ref should do.
      const proc = Bun.spawn(
        ['git', 'worktree', 'add', '-b', branchName, worktreePath, '--', resolvedBaseRef],
        { cwd, stdout: 'pipe', stderr: 'pipe', env: internalGitEnv() },
      )
      // Drain both pipes concurrently, but never *wait* on them to decide the
      // outcome: a hung git keeps stdout open and `Response.text()` would never
      // resolve — arming the timeout after that await made it unreachable.
      const stdoutPromise = new Response(proc.stdout).text().catch(() => '')
      const stderrPromise = new Response(proc.stderr).text().catch(() => '')
      // A worktree that cannot be created (a promisor remote that is gone, a
      // lock from a crashed run) otherwise hangs this tool with no answer at all.
      let timer: ReturnType<typeof setTimeout> | undefined
      const exitCode = await Promise.race([
        proc.exited,
        new Promise<number>((resolve) => {
          timer = setTimeout(() => resolve(-1), WORKTREE_ADD_TIMEOUT_MS)
        }),
      ])
      clearTimeout(timer)
      if (exitCode === -1) {
        proc.kill()
        return {
          success: false,
          content: '',
          error: `git worktree add did not finish within ${WORKTREE_ADD_TIMEOUT_MS / 1000}s.`,
        }
      }

      // stdout is not used below; drain it so a grandchild cannot keep the pipe
      // (and the event loop) open.
      await boundedDrain(stdoutPromise, '')
      if (exitCode !== 0) {
        const stderr = await boundedDrain(stderrPromise, '')
        return {
          success: false,
          content: '',
          error: `Failed to create worktree: ${stderr.slice(0, 1000)}`,
        }
      }

      return {
        success: true,
        content:
          `── Worktree Created ──\n\n` +
          `Path:      ${worktreePath}\n` +
          `Branch:    ${branchName}\n` +
          `Base:      ${resolvedBaseRef}\n\n` +
          `The worktree is ready. To switch to it:\n` +
          `  cd ${worktreePath}\n\n` +
          `Work in the worktree is isolated — changes on "${branchName}" won't affect your main branch.\n` +
          `When done, use ExitWorktree to clean up.`,
      }
    } catch (err) {
      return {
        success: false,
        content: '',
        error: `Worktree creation failed: ${String(err)}`,
      }
    }
  },
}
