import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ToolDefinition } from '../../shared/index.ts'
import type { BackgroundAgentRegistry, BackgroundTask } from '../../agent/background-registry'
import { supportedEvidenceSince } from '../../core/working-memory'
import { atomicWriteFileSync } from '../../shared/atomic-write'
import { miphamHome } from '../../core/paths'

export interface Task {
  id: string
  subject: string
  description: string
  status: 'pending' | 'in_progress' | 'completed' | 'deleted' | 'failed'
  activeForm?: string
  metadata?: Record<string, unknown>
  blocks: string[]
  blockedBy: string[]
  owner?: string
  createdAt: string
  /** Last time this task entered `in_progress` — the anchor for completion evidence. */
  startedAt?: string
  /**
   * 完成证据：completed 时是否有 supported 决策接地。`warn`（默认）只标记
   * `unverified`；`block` 会拒绝没有证据的完成；`off` 不写该字段。
   */
  completionEvidence?: 'supported' | 'unverified'
  /** 支撑 completed 的检查器来源（`Bash:bash-exit` 之类），供输出与审计引用。 */
  completionEvidenceSources?: string[]
  /** Set by the `stop` action on a running task ("Task stopped by user."). */
  outputError?: string
}

/**
 * Task lists are **per session and on disk**.
 *
 * The list used to be one process-global Map with nothing behind it. That made a
 * resumed conversation (`--resume` / `--continue` / `/resume`) start with no tasks
 * at all — the work plan the user just watched being made simply vanished — while a
 * `/clear` kept the *old* list alive in the same process. Both are the same defect
 * seen from two sides: the store's lifetime was "this process", not "this session".
 *
 * Keyed by session id and cached per process (the daemon runs several sessions at
 * once — a single global "current" map would leak one session's tasks into another).
 * Readers without a session id (the TUI's goal panel, the memory tool) use the
 * last session the tool touched, which **is** the session on screen.
 */
const stores = new Map<string, Map<string, Task>>()
let activeSessionId = ''
let taskCounter = 0

function storePath(sessionId: string): string {
  // Hashed: the id is operator input (`--resume <id>`), and a `../` must not walk
  // out of the tasks directory.
  const name = createHash('sha256').update(sessionId).digest('hex').slice(0, 32)
  return miphamHome('tasks', `${name}.json`)
}

/** The session's map, loading it from disk the first time it is asked for. */
function storeFor(sessionId: string): Map<string, Task> {
  activeSessionId = sessionId
  const cached = stores.get(sessionId)
  if (cached) return cached

  const map = new Map<string, Task>()
  const path = storePath(sessionId)
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf-8')) as { tasks?: Task[] }
      for (const t of parsed.tasks ?? []) {
        if (!t || typeof t.id !== 'string') continue
        // Dependency walks index these fields unconditionally.
        map.set(t.id, { ...t, blocks: t.blocks ?? [], blockedBy: t.blockedBy ?? [] })
        const n = Number(t.id)
        if (Number.isFinite(n)) taskCounter = Math.max(taskCounter, n)
      }
    } catch {
      // An unreadable store reads as empty — a corrupt file must not make the
      // tool throw on a session that otherwise works.
    }
  }
  stores.set(sessionId, map)
  return map
}

/** Persist the session's map. A failed write must not fail the tool call. */
function saveStore(sessionId: string): void {
  const map = stores.get(sessionId)
  if (!map) return
  try {
    const path = storePath(sessionId)
    mkdirSync(dirname(path), { recursive: true })
    atomicWriteFileSync(path, `${JSON.stringify({ tasks: [...map.values()] }, null, 2)}\n`, {
      mode: 0o600,
    })
  } catch {
    /* the in-memory list is still correct for this process */
  }
}

/** Make `sessionId` the one that session-less readers see, loading its tasks. */
export function setActiveTaskSession(sessionId: string): void {
  if (!sessionId) return
  storeFor(sessionId)
}

/** The map a reader means: the named session's, or the one on screen. */
function resolveStore(sessionId?: string): Map<string, Task> {
  if (sessionId !== undefined) return storeFor(sessionId)
  return stores.get(activeSessionId) ?? new Map()
}

/**
 * Read accessor for a session's task store — returns all non-deleted tasks.
 * Without an id: the session the Task tool last touched.
 */
export function getTasks(sessionId?: string): Task[] {
  return Array.from(resolveStore(sessionId).values()).filter((t) => t.status !== 'deleted')
}

/**
 * Drop a session's task list — the store and the file behind it.
 *
 * `/clear` means "start this conversation over"; leaving the old plan in place is
 * how a fresh context came back showing tasks nobody had asked for in it.
 */
export function clearTasks(sessionId: string): void {
  if (!sessionId) return
  stores.delete(sessionId)
  try {
    const path = storePath(sessionId)
    if (existsSync(path)) unlinkSync(path)
  } catch {
    /* a file we cannot remove is still not in this process's list */
  }
}

function formatTask(t: Task): string {
  const meta = t.metadata ? ` ${JSON.stringify(t.metadata)}` : ''
  const blocks = t.blocks.length ? ` blocks:[${t.blocks.join(',')}]` : ''
  const blocked = t.blockedBy.length ? ` waits:[${t.blockedBy.join(',')}]` : ''
  const owner = t.owner ? ` @${t.owner}` : ''
  return `[${t.status}] #${t.id}: ${t.subject}${owner}${blocks}${blocked}${meta}`
}

/**
 * Render a **background agent** the way the `output` action renders a session task.
 *
 * Background agents are not in the local `tasks` map: BackgroundAgentRegistry mints
 * their ids in a separate space (`bg-<n>-<base36>`) and keeps results on the registry
 * itself. The Agent tool hands those ids to the model with an explicit
 * `Use Task output taskId="bg-…"` line, so this action has to answer for them —
 * without this path the advertised call can only return `Task #bg-… not found`.
 */
function formatBackgroundOutput(bg: BackgroundTask): {
  success: boolean
  content: string
  error?: string
} {
  const head = `Background task ${bg.id}`
  const meta = `Status: ${bg.status}\nAgent type: ${bg.agentType}\nTask: ${bg.description}`

  if (bg.status === 'running') {
    return {
      success: true,
      content: `${head} is still running — output not yet available.\n${meta}\n\nUse Task output again once it completes.`,
    }
  }

  if (bg.status === 'failed') {
    return {
      success: false,
      content: '',
      error: `${head} failed: ${bg.error ?? '(no error recorded)'}`,
    }
  }

  return {
    success: true,
    content: `── ${head} Output ──\n${meta}\n\n${(bg.result ?? '(no output recorded)').slice(0, 5000)}`,
  }
}

/** Stop a running background agent through the registry that owns it. */
function stopBackgroundTask(
  bg: BackgroundTask,
  registry: BackgroundAgentRegistry,
): { success: boolean; content: string; error?: string } {
  if (bg.status !== 'running') {
    return {
      success: true,
      content: `Background task ${bg.id} is already ${bg.status}. Nothing to stop.`,
    }
  }
  // `stop()` also returns false when the task is no longer running (it completed
  // between the lookup above and this call), so the message must not claim why.
  const aborted = registry.stop(bg.id)
  return {
    success: true,
    content: aborted
      ? `Background task ${bg.id} stopped.\nTask: ${bg.description}`
      : `Background task ${bg.id} was not stopped — it is no longer running.`,
  }
}

/**
 * Check if a task is blocked — has unresolved dependencies.
 *
 * The map is passed in rather than read from a module global: dependencies only
 * mean anything **within one session's list**, and resolving them against
 * whichever session happened to be active would let one session's ids answer
 * for another's.
 */
/** Ids in `ids` that name no task in this session. `null` when not an array. */
function findMissingTaskIds(ids: unknown, tasks: Map<string, Task>): string[] | null {
  if (!Array.isArray(ids)) return null
  const missing = ids.map((id) => String(id)).filter((id) => !tasks.has(id))
  return missing.length > 0 ? missing : null
}

function formatMissingTaskIds(missing: string[]): string {
  const names = missing.map((id) => `#${id}`).join(', ')
  return `Task ${names} not found — dependency was not recorded`
}

function isBlocked(task: Task, tasks: Map<string, Task>): boolean {
  if (task.blockedBy.length === 0) return false
  return task.blockedBy.some((depId) => {
    const dep = tasks.get(depId)
    return dep && dep.status !== 'completed' && dep.status !== 'deleted'
  })
}

/** Get the list of blocking task IDs (unresolved dependencies). */
function getBlockingIds(task: Task, tasks: Map<string, Task>): string[] {
  return task.blockedBy.filter((depId) => {
    const dep = tasks.get(depId)
    return dep && dep.status !== 'completed' && dep.status !== 'deleted'
  })
}

/**
 * Render the session's task list: status-grouped, availability-sorted, blockers marked.
 *
 * **One renderer, two readers.** The `list` action answers the model, and the
 * `/tasks` panel answers the human — both show the same session registry, so
 * both go through here. A second renderer for the panel would be the "two
 * paths, one wired" mistake this repo has already paid for once.
 */
export function formatTaskList(sessionId?: string): string {
  const map = resolveStore(sessionId)
  const all = Array.from(map.values()).filter((t) => t.status !== 'deleted')
  if (all.length === 0) return '(no tasks)'

  // Sort by availability: in_progress → pending(available) → pending(blocked) → completed
  const sortOrder: Record<string, number> = {
    in_progress: 0,
    pending: 1,
    completed: 2,
    failed: 3,
  }

  const sorted = [...all].sort((a, b) => {
    const orderA = sortOrder[a.status] ?? 3
    const orderB = sortOrder[b.status] ?? 3
    if (orderA !== orderB) return orderA - orderB
    // Within same status: available before blocked
    if (a.status === 'pending' && b.status === 'pending') {
      const aBlocked = isBlocked(a, map)
      const bBlocked = isBlocked(b, map)
      if (aBlocked !== bBlocked) return aBlocked ? 1 : -1
    }
    return 0
  })

  const lines: string[] = []
  const statusLabels: Record<string, { emoji: string; label: string }> = {
    in_progress: { emoji: '🔄', label: 'In Progress' },
    pending: { emoji: '📋', label: 'Pending' },
    completed: { emoji: '✅', label: 'Completed' },
    failed: { emoji: '❌', label: 'Failed' },
  }

  let currentStatus = ''
  for (const t of sorted) {
    const statusInfo = statusLabels[t.status]
    if (!statusInfo) continue

    if (statusInfo.label !== currentStatus) {
      currentStatus = statusInfo.label
      // Count tasks in this status group
      const count = sorted.filter((s) => statusLabels[s.status]?.label === currentStatus).length
      lines.push(`${statusInfo.emoji} ${currentStatus} (${count}):`)
    }

    const blocked = isBlocked(t, map)
    const prefix = blocked && t.status === 'pending' ? '🚫 ' : '  '
    const blockingNote = blocked ? ` 🚫 阻塞中 (等待: ${getBlockingIds(t, map).join(', ')})` : ''
    lines.push(`${prefix}${formatTask(t)}${blockingNote}`)
  }

  // Summary footer
  const available = all.filter((t) => t.status === 'pending' && !isBlocked(t, map)).length
  const blockedCount = all.filter((t) => t.status === 'pending' && isBlocked(t, map)).length
  if (blockedCount > 0) {
    lines.push('')
    lines.push(
      `📊 ${available} available · ${blockedCount} blocked · ${all.filter((t) => t.status === 'completed').length} done`,
    )
  }

  return lines.join('\n')
}

export const taskTool: ToolDefinition = {
  name: 'Task',
  description:
    'Create and manage structured task lists for tracking progress. ' +
    'Supports CRUD, dependencies (blocks/blockedBy), metadata, owner assignment, ' +
    'background task output/stop, and status workflow: pending → in_progress → completed. ' +
    'Use for complex multi-step tasks, session tracking, and organizing work.',
  category: 'exec',
  permission: 'self',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['create', 'list', 'update', 'get', 'delete', 'output', 'stop'],
        description:
          'Action: create a task, list all, update status/fields, get one by ID, delete, view output of background task, or stop a running task.',
      },
      subject: { type: 'string', description: 'A brief, actionable title (for create/update).' },
      description: { type: 'string', description: 'What needs to be done (for create/update).' },
      activeForm: {
        type: 'string',
        description: 'Present continuous form shown during work (for create/update).',
      },
      taskId: { type: 'string', description: 'Task ID (for update/get/delete/output/stop).' },
      status: {
        type: 'string',
        enum: ['pending', 'in_progress', 'completed', 'deleted', 'failed'],
        description:
          'New status. "deleted" permanently removes the task, "failed" marks as failed.',
      },
      addBlocks: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Task IDs that this task blocks (they depend on this one). Use for create or update.',
      },
      addBlockedBy: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Task IDs that block this task (this one depends on them). Use for create or update.',
      },
      owner: { type: 'string', description: 'Agent or user name assigned to this task.' },
      metadata: {
        type: 'object',
        description: 'Arbitrary key-value metadata to attach to the task.',
      },
    },
    required: ['action'],
  },

  async execute(params, _ctx) {
    const action = params.action as string
    // The list this call works on. A sub-agent reports to its parent's list —
    // `sessionId` is the literal 'sub-agent' one level down, so keying off it
    // alone would put every nested task, from every session, in one bucket that
    // no session panel reads.
    // `|| … || 'default'` rather than `??`: a context assembled without a
    // session id (tests, embedders) must still get a working list, and hashing
    // `undefined` would throw instead.
    const sid = _ctx.parentSessionId || _ctx.sessionId || 'default'
    const tasks = storeFor(sid)

    // ── CREATE ──
    if (action === 'create') {
      // A dependency id that names no task is recorded and later reported as
      // "all resolved": `isBlocked` treats a missing dep as not blocking. Refuse
      // before creating anything, so the caller can correct the id instead of
      // getting a phantom edge back (CC 2.1.335-019).
      const missing = [
        ...(findMissingTaskIds(params.addBlocks, tasks) ?? []),
        ...(findMissingTaskIds(params.addBlockedBy, tasks) ?? []),
      ]
      if (missing.length > 0) {
        return {
          success: false,
          content: '',
          error: formatMissingTaskIds(missing),
        }
      }
      const id = String(++taskCounter)
      const subject = (params.subject as string) || 'Untitled'
      const task: Task = {
        id,
        subject,
        description: (params.description as string) || '',
        status: 'pending',
        activeForm: (params.activeForm as string) || undefined,
        metadata: (params.metadata as Record<string, unknown>) || undefined,
        blocks: [],
        blockedBy: [],
        owner: (params.owner as string) || undefined,
        createdAt: new Date().toISOString(),
      }

      // Accept initial dependencies at creation time
      if (Array.isArray(params.addBlocks)) {
        for (const bid of params.addBlocks as string[]) {
          if (!task.blocks.includes(bid)) task.blocks.push(bid)
        }
      }
      if (Array.isArray(params.addBlockedBy)) {
        for (const bid of params.addBlockedBy as string[]) {
          if (!task.blockedBy.includes(bid)) task.blockedBy.push(bid)
        }
      }

      tasks.set(id, task)
      saveStore(sid)
      const blockedNote = isBlocked(task, tasks)
        ? ` (blocked — waiting on: ${getBlockingIds(task, tasks).join(', ')})`
        : ''
      return { success: true, content: `Task #${id} created: ${subject}${blockedNote}` }
    }

    // ── LIST ──
    if (action === 'list') {
      return { success: true, content: formatTaskList(sid) }
    }

    // ── GET ──
    if (action === 'get') {
      const taskId = params.taskId as string
      const task = tasks.get(taskId)
      if (!task) return { success: false, content: '', error: `Task #${taskId} not found` }

      const lines = [
        `── Task #${task.id} ──`,
        `Subject: ${task.subject}`,
        `Status: ${task.status}`,
        `Description: ${task.description || '(none)'}`,
      ]
      if (task.completionEvidence) {
        const sources = task.completionEvidenceSources?.length
          ? ` (${task.completionEvidenceSources.join(', ')})`
          : ''
        lines.push(`Completion evidence: ${task.completionEvidence}${sources}`)
      }
      if (task.activeForm) lines.push(`Active form: ${task.activeForm}`)
      if (task.owner) lines.push(`Owner: ${task.owner}`)
      if (task.blocks.length) lines.push(`Blocks: ${task.blocks.join(', ')}`)
      if (task.blockedBy.length) {
        const blocking = getBlockingIds(task, tasks)
        if (blocking.length > 0) {
          lines.push(
            `Blocked by: ${task.blockedBy.join(', ')} (active blockers: ${blocking.join(', ')})`,
          )
        } else {
          lines.push(`Blocked by: ${task.blockedBy.join(', ')} (all resolved ✓)`)
        }
      }
      if (task.metadata) lines.push(`Metadata: ${JSON.stringify(task.metadata)}`)
      if (task.outputError) {
        lines.push('')
        lines.push(`── Error ──`)
        lines.push(task.outputError)
      }

      return { success: true, content: lines.join('\n') }
    }

    // ── UPDATE ──
    if (action === 'update') {
      const taskId = params.taskId as string
      const task = tasks.get(taskId)
      if (!task) return { success: false, content: '', error: `Task #${taskId} not found` }

      // Validate first: a rejected update must not leave `subject`/`status`
      // already changed (CC 2.1.335-019).
      const missing = [
        ...(findMissingTaskIds(params.addBlocks, tasks) ?? []),
        ...(findMissingTaskIds(params.addBlockedBy, tasks) ?? []),
      ]
      if (missing.length > 0) {
        return {
          success: false,
          content: '',
          error: formatMissingTaskIds(missing),
        }
      }

      // 完成证据闸：在改**任何**字段之前裁决 —— 被拒的完成必须什么都没动。
      // 锚点是「最近一次进入 in_progress」（没有就开始于创建时刻）：一条证据只能
      // 支撑它之后开始的那段工作，否则「本会话开过一次 Bash」就能证明任何任务完成。
      const nextStatus = params.status as Task['status'] | undefined
      const gateMode = _ctx.completionEvidenceGate ?? 'warn'
      let completion: { verdict: 'supported' | 'unverified'; sources?: string[] } | undefined
      if (nextStatus === 'completed' && gateMode !== 'off') {
        const anchor = Date.parse(task.startedAt ?? task.createdAt)
        const evidence = supportedEvidenceSince(anchor)
        if (evidence.length === 0 && gateMode === 'block') {
          return {
            success: false,
            content: '',
            error:
              `Task #${taskId} cannot be completed: no supported tool evidence since it ` +
              `started (${task.startedAt ?? task.createdAt}). Do the work and let a tool ` +
              `verify it — a Bash that exits 0, a Write whose file exists, an Edit that ` +
              `applied — then mark it completed. (Set harness.completionEvidence to ` +
              `"warn" or "off" to relax this gate.)`,
          }
        }
        completion =
          evidence.length > 0
            ? {
                verdict: 'supported',
                sources: [...new Set(evidence.map((e) => `${e.toolName}:${e.checkerId}`))].sort(),
              }
            : { verdict: 'unverified' }
      }

      if (params.subject !== undefined) task.subject = params.subject as string
      if (params.description !== undefined) task.description = params.description as string
      if (params.activeForm !== undefined) task.activeForm = params.activeForm as string
      if (nextStatus !== undefined) {
        task.status = nextStatus
        if (nextStatus === 'in_progress') task.startedAt = new Date().toISOString()
        if (nextStatus === 'completed') {
          if (completion) {
            task.completionEvidence = completion.verdict
            if (completion.sources) task.completionEvidenceSources = completion.sources
            else delete task.completionEvidenceSources
          } else {
            // `off`: do not leave a stale marker from an earlier completion.
            delete task.completionEvidence
            delete task.completionEvidenceSources
          }
        } else {
          delete task.completionEvidence
          delete task.completionEvidenceSources
        }
      }
      if (params.owner !== undefined) task.owner = params.owner as string

      // Merge dependency arrays
      if (Array.isArray(params.addBlocks)) {
        for (const bid of params.addBlocks as string[]) {
          if (!task.blocks.includes(bid)) task.blocks.push(bid)
        }
      }
      if (Array.isArray(params.addBlockedBy)) {
        for (const bid of params.addBlockedBy as string[]) {
          if (!task.blockedBy.includes(bid)) task.blockedBy.push(bid)
        }
      }

      // Merge metadata
      if (params.metadata && typeof params.metadata === 'object') {
        task.metadata = {
          ...(task.metadata || {}),
          ...(params.metadata as Record<string, unknown>),
        }
      }

      saveStore(sid)
      const blockedNote = isBlocked(task, tasks)
        ? ` (blocked — waiting on: ${getBlockingIds(task, tasks).join(', ')})`
        : ''
      const unverifiedNote =
        task.status === 'completed' && task.completionEvidence === 'unverified'
          ? '\n⚠ completed without verified evidence (no supported tool decision since task start)'
          : ''
      const supportedNote =
        task.status === 'completed' && task.completionEvidence === 'supported'
          ? `\nCompletion evidence: supported${
              task.completionEvidenceSources?.length
                ? ` (${task.completionEvidenceSources.join(', ')})`
                : ''
            }`
          : ''

      return {
        success: true,
        content: `Task #${taskId} updated.\n${formatTask(task)}${blockedNote}${supportedNote}${unverifiedNote}`,
      }
    }

    // ── DELETE ──
    if (action === 'delete') {
      const taskId = params.taskId as string
      const task = tasks.get(taskId)
      if (!task) return { success: false, content: '', error: `Task #${taskId} not found` }
      task.status = 'deleted'
      saveStore(sid)
      return { success: true, content: `Task #${taskId} deleted.` }
    }

    // ── OUTPUT ──
    if (action === 'output') {
      const taskId = params.taskId as string
      const task = tasks.get(taskId)
      if (!task) {
        // Not a session task — it may be a background agent id (`bg-…`), which is
        // the id space this action is advertised for. The registry is wired onto
        // the tool context by the engine (`engine.ts` defaultToolContext).
        const bg = _ctx.backgroundAgentRegistry?.get(taskId)
        if (bg) return formatBackgroundOutput(bg)
        return { success: false, content: '', error: `Task #${taskId} not found` }
      }

      if (task.status === 'pending') {
        return {
          success: true,
          content: `Task #${taskId} is still pending — no output yet.\nStatus: ${task.status}\nSubject: ${task.subject}`,
        }
      }

      if (task.status === 'in_progress') {
        return {
          success: true,
          content: `Task #${taskId} is still running — output not yet available.\nStatus: in_progress\nSubject: ${task.subject}\n\nUse Task output again once the task completes.`,
        }
      }

      if (task.status === 'failed' && task.outputError) {
        return {
          success: false,
          content: '',
          error: `Task #${taskId} failed: ${task.outputError}`,
        }
      }

      return {
        success: true,
        content: `Task #${taskId} — Status: ${task.status}\nSubject: ${task.subject}\n\n(no output recorded)`,
      }
    }

    // ── STOP ──
    if (action === 'stop') {
      const taskId = params.taskId as string
      const task = tasks.get(taskId)
      if (!task) {
        // Background agent id (`bg-…`) — the other id space. The local branch
        // below only marks a status; an actual running agent is aborted through
        // the registry that owns it.
        const registry = _ctx.backgroundAgentRegistry
        const bg = registry?.get(taskId)
        if (registry && bg) return stopBackgroundTask(bg, registry)
        return { success: false, content: '', error: `Task #${taskId} not found` }
      }

      if (task.status === 'completed' || task.status === 'deleted') {
        return {
          success: true,
          content: `Task #${taskId} is already ${task.status}. Nothing to stop.`,
        }
      }

      if (task.status === 'pending') {
        // Cancel a pending task
        task.status = 'deleted'
        saveStore(sid)
        return { success: true, content: `Task #${taskId} cancelled (was pending).` }
      }

      // For in_progress session tasks: mark as failed. There is no process behind
      // one — a *background agent* is aborted by stopBackgroundTask() above, which
      // the registry owns.
      task.status = 'failed'
      task.outputError = 'Task stopped by user.'
      saveStore(sid)

      return { success: true, content: `Task #${taskId} stopped.` }
    }

    return { success: false, content: '', error: `Unknown action: ${action}` }
  },
}
