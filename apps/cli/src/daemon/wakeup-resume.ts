/**
 * Re-arm the scheduled wakeups a previous daemon process left on disk.
 *
 * Timers live in memory; the entries live in `~/.mipham/wakeups`. A daemon
 * restart therefore left every armed wakeup dead on disk: the model believed a
 * loop iteration was coming, and nothing was going to run it. The CLI resumes
 * the one session it just attached to; the daemon owns every session, so it
 * resumes them all at boot:
 *
 * - still in the future → re-armed, and the session's handler rewired to the
 *   worker pool (no engine captured — the engine may not exist yet);
 * - came due while we were down → **handed to the model**, not blind-run: the
 *   delay measured from when it was chosen, so it is not the iteration that was
 *   asked for, and only the model can decide to re-time or stop;
 * - session missing or closed → the entry is discarded, not kept for next boot.
 */

import {
  discardPersistedWakeup,
  missedWakeupNotice,
  readPersistedWakeups,
  registerWakeupHandler,
  resumeWakeups,
} from '../tools/scheduling/schedule-wakeup'

/** What a wakeup needs from a worker, structurally (tests need no daemon). */
export interface WakeupTarget {
  requestWake(prompt: string): void
}

/** The handler a session's wakeups route to: rebuild a worker on demand. */
export function wakeupHandlerFor(
  spawnWorker: (sessionId: string) => WakeupTarget | null,
): (sessionId: string, prompt: string) => void {
  return (sessionId, prompt) => {
    spawnWorker(sessionId)?.requestWake(prompt)
  }
}

export interface WakeupResumeDeps {
  sessionExists(sessionId: string): boolean
  spawnWorker(sessionId: string): WakeupTarget | null
  /** Test seam; production passes nothing. */
  now?: Date
}

export interface WakeupResumeResult {
  rearmed: number
  missed: number
  discarded: number
  /** Entries that could not be resumed (unreadable file, arming threw). */
  failed: number
}

export function resumeDaemonWakeups(deps: WakeupResumeDeps): WakeupResumeResult {
  const result: WakeupResumeResult = { rearmed: 0, missed: 0, discarded: 0, failed: 0 }
  // One entry per session (the store is keyed by session id), but group anyway —
  // the file layout is not this module's contract.
  const sessions = new Set(readPersistedWakeups().map((entry) => entry.sessionId))

  for (const sessionId of sessions) {
    // One session's unreadable entry must not keep the others unarmed.
    try {
      if (!deps.sessionExists(sessionId)) {
        discardPersistedWakeup(sessionId)
        result.discarded++
        continue
      }
      // Registered before arming: a timer must find a handler when it fires.
      registerWakeupHandler(sessionId, wakeupHandlerFor(deps.spawnWorker))
      const lost = resumeWakeups({ sessionId, ...(deps.now ? { now: deps.now } : {}) })
      if (lost.length > 0) {
        // The session may have no worker yet — the pool builds one on demand.
        deps.spawnWorker(sessionId)?.requestWake(lost.map(missedWakeupNotice).join('\n\n'))
        result.missed += lost.length
      } else {
        result.rearmed++
      }
    } catch {
      result.failed++
    }
  }
  return result
}
