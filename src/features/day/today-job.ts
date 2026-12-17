/**
 * A batched row acts on divers already counted. Structural, so the digest and pulse count as the queue
 * does without importing it.
 */
export function countsAsJob(action: { batch?: unknown }): boolean {
  return !action.batch;
}
