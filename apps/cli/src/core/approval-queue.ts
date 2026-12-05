/**
 * Serialize a class of async tasks — used for approval prompts.
 *
 * Parallel tool execution must never put two questions on screen at once. Tool
 * calls that can prompt are already excluded from a parallel batch by the
 * engine's static `self` check, but a PreToolUse hook can rewrite a batched
 * read into an input that an ask rule covers, which re-opens the prompt on the
 * recheck. One queue in front of the prompter keeps that edge closed — and it
 * costs nothing when there is only one caller.
 *
 * A failed task does not wedge the queue: the next one still runs.
 */
export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
}
