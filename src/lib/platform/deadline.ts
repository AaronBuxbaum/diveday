/** A controller that aborts itself once `ms` have passed; `cancel` when the work settles first. */
export function abortAfter(ms: number): { controller: AbortController; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { controller, cancel: () => clearTimeout(timer) };
}

/**
 * Settles with `work`, or rejects with `late()` once `ms` have passed, whether the work ignores
 * its signal or fails because of it. The signal aborts at the deadline and again once the work settles.
 */
export async function failAfter<T>(
  ms: number,
  late: () => Error,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(late());
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } catch (error) {
    throw controller.signal.aborted ? late() : error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** Runs `task` after `ms` without keeping the process alive for it. */
export function runLaterWithoutHoldingExit(ms: number, task: () => void): void {
  const timer = setTimeout(task, ms);
  if (typeof timer === "object" && "unref" in timer) timer.unref();
}
