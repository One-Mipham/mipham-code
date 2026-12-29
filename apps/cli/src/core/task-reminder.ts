/**
 * Stale Task-list reminder (DSH harness behaviour, default off).
 *
 * A long session can leave a Task list with open items while the model moves
 * on — the list still renders in `/tasks` and the footer, but the model stops
 * consulting it. When `harness.staleTaskReminder` is enabled, the engine counts
 * assistant/tool rounds since the last successful Task-tool call and injects a
 * bounded, non-blocking reminder once the threshold is crossed.
 *
 * This is a harness nudge, not a gate: it never blocks a tool, never changes
 * `success`, and is off unless the user opts in.
 */

export const STALE_TASK_REMINDER_SOURCE = 'task-reminder'
export const STALE_TASK_REMINDER_DEFAULT_TURNS = 5
export const STALE_TASK_REMINDER_MAX_TURNS = 50

export interface StaleTaskReminderOptions {
  enabled: boolean
  /** Rounds since the last successful Task-tool call. */
  turnsSinceTaskUpdate: number
  /** Number of pending/in_progress tasks in this session. */
  openTasks: number
  /** Override for the default threshold (clamped 1..50). */
  threshold?: number
}

export function resolveStaleTaskReminderTurns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return STALE_TASK_REMINDER_DEFAULT_TURNS
  }
  return Math.max(1, Math.min(STALE_TASK_REMINDER_MAX_TURNS, Math.trunc(value)))
}

export function shouldEmitStaleTaskReminder(opts: StaleTaskReminderOptions): boolean {
  if (!opts.enabled) return false
  if (opts.openTasks <= 0) return false
  const threshold = resolveStaleTaskReminderTurns(opts.threshold)
  return opts.turnsSinceTaskUpdate >= threshold
}

export interface ReminderTaskLike {
  id: string
  subject: string
  status: string
}

/**
 * Render the reminder. Bounded to 5 items / 1200 chars — a long list must not
 * turn every stale-check into a context dump; the model can call `Task list`
 * for the full view.
 */
export function formatStaleTaskReminder(
  tasks: ReadonlyArray<ReminderTaskLike>,
  turns: number,
): string {
  const open = tasks.filter((t) => t.status === 'pending' || t.status === 'in_progress')
  const shown = open.slice(0, 5)
  const lines = [
    `[Task list reminder] ${open.length} task(s) are still open and the Task tool has not been ` +
      `updated for ${turns} round(s).`,
    ...shown.map((t) => `- #${t.id} [${t.status}] ${t.subject.slice(0, 100)}`),
    ...(open.length > shown.length ? [`- … and ${open.length - shown.length} more`] : []),
    'If the plan changed, update it with the Task tool (update/list). If it is still accurate, continue.',
  ]
  const text = lines.join('\n')
  return text.length > 1200 ? `${text.slice(0, 1190)}… [truncated]` : text
}
