import type { StreamChunk } from '../shared/types'

/**
 * Start one conversation turn, in goal mode when the session has a goal.
 *
 * Goal mode is a property of the session, not of a separate command: `/goal`
 * only stored the goal, and every turn kept calling `process()`, so the goal
 * loop (`processWithGoal` — execute → verify → repeat, or run `--verify-script`)
 * never ran. Routing here is what makes the stored goal influence anything.
 *
 * The goal members are optional so `RemoteEngine` (attach) keeps working: it
 * has no goal state and no goal loop, so those turns stay single-pass instead
 * of pretending to verify a goal it cannot see.
 */
export interface TurnEngine {
  process(input: string, signal?: AbortSignal): AsyncGenerator<StreamChunk>
  getGoalState?(): { goal?: string }
  processWithGoal?(input: string, signal?: AbortSignal): AsyncGenerator<StreamChunk>
}

export function startTurn(
  engine: TurnEngine,
  input: string,
  signal?: AbortSignal,
): AsyncGenerator<StreamChunk> {
  const goal = engine.getGoalState?.().goal
  if (goal && engine.processWithGoal) return engine.processWithGoal(input, signal)
  return engine.process(input, signal)
}
