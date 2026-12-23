import { useEffect, useState } from "react";

export const LIVE_RETRY_MS = 5_000;

/**
 * Under the worker's four-second navigation deadline (`NAVIGATION_TIMEOUT_MS`): an ask that succeeds
 * must predict that the navigation lands.
 */
export const LIVE_ATTEMPT_TIMEOUT_MS = 3_000;

/**
 * Whether DiveDay answers the live manifest again. The worker serves the copy on a slow link too, where
 * `online` never fires, so this asks the live page itself. It never leaves the page: the captain chooses.
 * A redirect (a session that ended) is not an answer.
 */
export function useLiveAnswering(liveHref: string | null): boolean {
  const [answering, setAnswering] = useState(false);

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    setAnswering(false);
    if (!liveHref) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt: AbortController | undefined;

    const ask = async () => {
      if (!navigator.onLine) return false;
      const controller = new AbortController();
      attempt = controller;
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const givenUp = new Promise<null>((resolve) => {
        // allow-effects: over the limit when the rule was set
        deadline = setTimeout(() => {
          controller.abort();
          resolve(null);
        }, LIVE_ATTEMPT_TIMEOUT_MS);
      });
      const asked = fetch(liveHref, {
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      });
      try {
        // Raced as well as aborted: an ask that ignores its signal must not end the asking.
        const response = await Promise.race([asked, givenUp]);
        if (!response) return false;
        // Only the headers were wanted.
        void response.body?.cancel().catch(() => undefined);
        return response.ok && !response.redirected;
      } catch {
        return false;
      } finally {
        clearTimeout(deadline);
        void asked.catch(() => undefined);
      }
    };

    const next = () => {
      // allow-effects: over the limit when the rule was set
      timer = setTimeout(async () => {
        const answered = await ask();
        if (stopped) return;
        setAnswering(answered);
        next();
      }, LIVE_RETRY_MS);
    };
    next();

    return () => {
      stopped = true;
      clearTimeout(timer);
      attempt?.abort();
    };
  }, [liveHref]);

  return answering;
}
