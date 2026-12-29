import { describe, it, expect } from 'vitest'
import {
  formatStaleTaskReminder,
  resolveStaleTaskReminderTurns,
  shouldEmitStaleTaskReminder,
} from '../../src/core/task-reminder'

describe('stale task reminder', () => {
  it('is default-off and clamps the threshold', () => {
    expect(
      shouldEmitStaleTaskReminder({ enabled: false, turnsSinceTaskUpdate: 99, openTasks: 3 }),
    ).toBe(false)
    expect(resolveStaleTaskReminderTurns(undefined)).toBe(5)
    expect(resolveStaleTaskReminderTurns('4')).toBe(5)
    expect(resolveStaleTaskReminderTurns(0)).toBe(1)
    expect(resolveStaleTaskReminderTurns(999)).toBe(50)
    expect(resolveStaleTaskReminderTurns(2.9)).toBe(2)
  })

  it('fires only when enabled, open tasks exist, and rounds reach the threshold', () => {
    expect(
      shouldEmitStaleTaskReminder({ enabled: true, turnsSinceTaskUpdate: 4, openTasks: 1 }),
    ).toBe(false)
    expect(
      shouldEmitStaleTaskReminder({ enabled: true, turnsSinceTaskUpdate: 5, openTasks: 0 }),
    ).toBe(false)
    expect(
      shouldEmitStaleTaskReminder({ enabled: true, turnsSinceTaskUpdate: 5, openTasks: 1 }),
    ).toBe(true)
    expect(
      shouldEmitStaleTaskReminder({
        enabled: true,
        turnsSinceTaskUpdate: 2,
        openTasks: 1,
        threshold: 2,
      }),
    ).toBe(true)
  })

  it('renders a bounded reminder with open tasks only', () => {
    const text = formatStaleTaskReminder(
      [
        { id: '1', subject: 'inspect repo', status: 'in_progress' },
        { id: '2', subject: 'done thing', status: 'completed' },
        { id: '3', subject: 'write tests', status: 'pending' },
      ],
      4,
    )
    expect(text).toContain('[Task list reminder] 2 task(s)')
    expect(text).toContain('updated for 4 round(s)')
    expect(text).toContain('#1 [in_progress] inspect repo')
    expect(text).toContain('#3 [pending] write tests')
    expect(text).not.toContain('done thing')
  })

  it('caps the task preview to five items and 1200 chars', () => {
    const tasks = Array.from({ length: 8 }, (_, i) => ({
      id: String(i + 1),
      subject: `task ${i + 1}`,
      status: 'pending',
    }))
    const text = formatStaleTaskReminder(tasks, 3)
    expect(text).toContain('… and 3 more')
    expect(text).not.toContain('#6 [pending]')
    const huge = formatStaleTaskReminder(
      [{ id: '1', subject: 'x'.repeat(5000), status: 'pending' }],
      1,
    )
    expect(huge.length).toBeLessThanOrEqual(1200)
  })
})
