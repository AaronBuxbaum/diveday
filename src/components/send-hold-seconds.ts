/** Seconds still to count, from a hold's length and how much of it has run. */
export function heldSendSecondsLeft(holdMs: number, elapsedMs: number): number {
  return Math.max(0, Math.ceil((holdMs - elapsedMs) / 1000));
}
